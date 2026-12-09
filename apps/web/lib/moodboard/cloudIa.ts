// Disposition « IA » du nuage 3D : regroupement par similarité visuelle.
//
// Calcul PUR (aucune dépendance, aucun accès base) pour pouvoir le mesurer
// hors de Next et le lancer côté serveur sur les embeddings SigLIP 1024-d :
//
//   1. normalisation des vecteurs (ils sont stockés bruts) ;
//   2. ACP à 50 dimensions (itération de sous-espace, graine fixe) ;
//   3. k-means, k = clamp(round(√(N/8)), 8, 20), init k-means++ à graine fixe ;
//   4. centroïdes posés par ACP 3D des centroïdes, mis à l'échelle sans
//      chevauchement des boules de groupe ;
//   5. dans chaque groupe, ACP 3D locale, rayon ∝ √effectif, puis calage sur
//      un réseau de pas ESPACEMENT : deux vignettes ne peuvent pas se
//      recouvrir, et la structure locale de l'ACP est conservée.
//
// Déterministe de bout en bout : entrées triées par id, graines fixes, signe
// des axes d'ACP fixé. Deux calculs sur les mêmes données donnent exactement
// les mêmes positions — sans quoi le nuage se réorganiserait à chaque ouverture.

/** Position IA d'une image : x, y, z, numéro de groupe. */
export type IaPosition = [number, number, number, number];

/** Pas du réseau sur lequel se calent les vignettes (vignette = 7 unités). */
export const ESPACEMENT = 9;
/** Rayon d'un groupe : A·√effectif (au minimum ce qu'exige le réseau). */
const A_RAYON = 3.6;
/** Vide entre deux boules de groupe. */
const MARGE_GROUPES = 10;
const DIM_ACP = 50;

// ── Hasard reproductible ────────────────────────────────────────────────────
function mulberry32(graine: number) {
  let a = graine >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussien(r: () => number): number {
  const u = Math.max(1e-12, r());
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
}

// ── Algèbre minimale ────────────────────────────────────────────────────────

/** Valeurs/vecteurs propres d'une matrice symétrique n×n (Jacobi cyclique), triés décroissants. */
function jacobi(M: Float64Array, n: number): { val: Float64Array; vec: Float64Array } {
  const a = Float64Array.from(M);
  const v = new Float64Array(n * n);
  for (let i = 0; i < n; i++) v[i * n + i] = 1;
  for (let balayage = 0; balayage < 60; balayage++) {
    let hors = 0;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) hors += a[p * n + q] * a[p * n + q];
    if (hors < 1e-22) break;
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = a[p * n + q];
        if (Math.abs(apq) < 1e-300) continue;
        const theta = (a[q * n + q] - a[p * n + p]) / (2 * apq);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < n; k++) {
          const akp = a[k * n + p], akq = a[k * n + q];
          a[k * n + p] = c * akp - s * akq;
          a[k * n + q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = a[p * n + k], aqk = a[q * n + k];
          a[p * n + k] = c * apk - s * aqk;
          a[q * n + k] = s * apk + c * aqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = v[k * n + p], vkq = v[k * n + q];
          v[k * n + p] = c * vkp - s * vkq;
          v[k * n + q] = s * vkp + c * vkq;
        }
      }
    }
  }
  const ordre = Array.from({ length: n }, (_, i) => i).sort((i, j) => a[j * n + j] - a[i * n + i] || i - j);
  const val = new Float64Array(n);
  const vec = new Float64Array(n * n);   // colonne j = j-ième vecteur propre
  ordre.forEach((o, j) => {
    val[j] = a[o * n + o];
    for (let k = 0; k < n; k++) vec[k * n + j] = v[k * n + o];
  });
  return { val, vec };
}

/** Orthonormalise les colonnes d'une matrice r×c (Gram-Schmidt modifié, deux passes). */
function orthonormaliser(Q: Float64Array, r: number, c: number) {
  for (let passe = 0; passe < 2; passe++) {
    for (let j = 0; j < c; j++) {
      for (let i = 0; i < j; i++) {
        let d = 0;
        for (let k = 0; k < r; k++) d += Q[k * c + i] * Q[k * c + j];
        for (let k = 0; k < r; k++) Q[k * c + j] -= d * Q[k * c + i];
      }
      let nrm = 0;
      for (let k = 0; k < r; k++) nrm += Q[k * c + j] * Q[k * c + j];
      nrm = Math.sqrt(nrm) || 1;
      for (let k = 0; k < r; k++) Q[k * c + j] /= nrm;
    }
  }
}

/**
 * Fixe le signe de chaque composante : la coordonnée de plus grande valeur
 * absolue est rendue positive. Sans ça, un axe d'ACP peut s'inverser d'un
 * calcul à l'autre au gré des arrondis, et le nuage se retourner.
 */
function fixerSignes(S: Float64Array, n: number, p: number) {
  for (let j = 0; j < p; j++) {
    let meilleur = 0;
    for (let i = 0; i < n; i++) if (Math.abs(S[i * p + j]) > Math.abs(meilleur) + 1e-12) meilleur = S[i * p + j];
    if (meilleur < 0) for (let i = 0; i < n; i++) S[i * p + j] = -S[i * p + j];
  }
}

/**
 * ACP de X (n×d, déjà centrée) vers p dimensions, par itération de sous-espace
 * randomisée (graine fixe). Retourne les scores n×p.
 */
function acp(X: Float64Array, n: number, d: number, p: number, graine: number): Float64Array {
  p = Math.max(1, Math.min(p, n, d));
  if (d <= 64) {
    // Petite dimension : covariance d×d exacte.
    const C = new Float64Array(d * d);
    for (let i = 0; i < n; i++) for (let a = 0; a < d; a++) {
      const xa = X[i * d + a];
      if (xa === 0) continue;
      for (let b = a; b < d; b++) C[a * d + b] += xa * X[i * d + b];
    }
    for (let a = 0; a < d; a++) for (let b = 0; b < a; b++) C[a * d + b] = C[b * d + a];
    const { vec } = jacobi(C, d);
    const S = new Float64Array(n * p);
    for (let i = 0; i < n; i++) for (let j = 0; j < p; j++) {
      let s = 0;
      for (let a = 0; a < d; a++) s += X[i * d + a] * vec[a * d + j];
      S[i * p + j] = s;
    }
    fixerSignes(S, n, p);
    return S;
  }
  const l = Math.min(n, d, p + 14);
  const r = mulberry32(graine);
  const Om = new Float64Array(d * l);
  for (let i = 0; i < Om.length; i++) Om[i] = gaussien(r);
  const Q = new Float64Array(n * l);
  const Z = new Float64Array(d * l);
  const XtimesB = (B: Float64Array, out: Float64Array) => {   // out (n×l) = X (n×d) · B (d×l)
    out.fill(0);
    for (let i = 0; i < n; i++) for (let a = 0; a < d; a++) {
      const x = X[i * d + a];
      const ob = i * l, bb = a * l;
      for (let j = 0; j < l; j++) out[ob + j] += x * B[bb + j];
    }
  };
  const XtTimesQ = (out: Float64Array) => {   // out (d×l) = Xᵀ · Q
    out.fill(0);
    for (let i = 0; i < n; i++) for (let a = 0; a < d; a++) {
      const x = X[i * d + a];
      const ob = a * l, qb = i * l;
      for (let j = 0; j < l; j++) out[ob + j] += x * Q[qb + j];
    }
  };
  XtimesB(Om, Q);
  orthonormaliser(Q, n, l);
  for (let it = 0; it < 3; it++) {
    XtTimesQ(Z);
    orthonormaliser(Z, d, l);
    XtimesB(Z, Q);
    orthonormaliser(Q, n, l);
  }
  // B = Qᵀ X (l×d) ; B Bᵀ = U Σ² Uᵀ ; scores = Q U Σ.
  XtTimesQ(Z);   // Z = Xᵀ Q = Bᵀ (d×l)
  const G = new Float64Array(l * l);
  for (let a = 0; a < d; a++) for (let i = 0; i < l; i++) {
    const zi = Z[a * l + i];
    for (let j = i; j < l; j++) G[i * l + j] += zi * Z[a * l + j];
  }
  for (let i = 0; i < l; i++) for (let j = 0; j < i; j++) G[i * l + j] = G[j * l + i];
  const { val, vec } = jacobi(G, l);
  const S = new Float64Array(n * p);
  for (let i = 0; i < n; i++) for (let j = 0; j < p; j++) {
    let s = 0;
    for (let k = 0; k < l; k++) s += Q[i * l + k] * vec[k * l + j];
    S[i * p + j] = s * Math.sqrt(Math.max(0, val[j]));
  }
  fixerSignes(S, n, p);
  return S;
}

// ── k-means ────────────────────────────────────────────────────────────────

function kmeans(S: Float64Array, n: number, p: number, k: number, graine: number) {
  let meilleur: { lab: Int32Array; inertie: number } | null = null;
  const d2 = (i: number, C: Float64Array, c: number) => {
    let s = 0;
    for (let j = 0; j < p; j++) { const e = S[i * p + j] - C[c * p + j]; s += e * e; }
    return s;
  };
  for (let essai = 0; essai < 8; essai++) {
    const r = mulberry32(graine + essai * 7919);
    const C = new Float64Array(k * p);
    // k-means++ : le premier centre au hasard (reproductible), les suivants
    // tirés proportionnellement à la distance² au centre le plus proche.
    const premier = Math.floor(r() * n);
    for (let j = 0; j < p; j++) C[j] = S[premier * p + j];
    const dmin = new Float64Array(n).fill(Infinity);
    for (let c = 1; c < k; c++) {
      let total = 0;
      for (let i = 0; i < n; i++) { dmin[i] = Math.min(dmin[i], d2(i, C, c - 1)); total += dmin[i]; }
      let cible = r() * total, choisi = n - 1;
      for (let i = 0; i < n; i++) { cible -= dmin[i]; if (cible <= 0) { choisi = i; break; } }
      for (let j = 0; j < p; j++) C[c * p + j] = S[choisi * p + j];
    }
    const lab = new Int32Array(n).fill(-1);
    let inertie = 0;
    for (let it = 0; it < 100; it++) {
      let change = false;
      inertie = 0;
      for (let i = 0; i < n; i++) {
        let bc = 0, bd = Infinity;
        for (let c = 0; c < k; c++) { const v = d2(i, C, c); if (v < bd) { bd = v; bc = c; } }
        if (lab[i] !== bc) { lab[i] = bc; change = true; }
        inertie += bd;
      }
      if (!change) break;
      const cnt = new Int32Array(k);
      C.fill(0);
      for (let i = 0; i < n; i++) { cnt[lab[i]]++; for (let j = 0; j < p; j++) C[lab[i] * p + j] += S[i * p + j]; }
      for (let c = 0; c < k; c++) {
        if (cnt[c] === 0) {
          // Groupe vidé : on le recentre sur le point le plus mal servi.
          let pire = 0, pd = -1;
          for (let i = 0; i < n; i++) { const v = d2(i, C, lab[i]); if (v > pd) { pd = v; pire = i; } }
          for (let j = 0; j < p; j++) C[c * p + j] = S[pire * p + j];
        } else for (let j = 0; j < p; j++) C[c * p + j] /= cnt[c];
      }
    }
    if (!meilleur || inertie < meilleur.inertie - 1e-9) meilleur = { lab: Int32Array.from(lab), inertie };
  }
  return meilleur!.lab;
}

// ── Placement ──────────────────────────────────────────────────────────────

/** 3 premières composantes d'un nuage de points (n×p, NON centré : centré ici). */
function acp3(P: Float64Array, n: number, p: number): Float64Array {
  const X = new Float64Array(n * p);
  for (let j = 0; j < p; j++) {
    let m = 0;
    for (let i = 0; i < n; i++) m += P[i * p + j];
    m /= Math.max(1, n);
    for (let i = 0; i < n; i++) X[i * p + j] = P[i * p + j] - m;
  }
  const q = Math.min(3, n, p);
  const S = acp(X, n, p, q, 12345);
  const out = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) for (let j = 0; j < q; j++) out[i * 3 + j] = S[i * q + j];
  return out;
}

/** Nœuds d'un réseau cubique (pas ESPACEMENT) contenus dans une boule, du centre vers le bord. */
function reseau(rayon: number): [number, number, number][] {
  const m = Math.ceil(rayon / ESPACEMENT);
  const out: [number, number, number][] = [];
  for (let i = -m; i <= m; i++) for (let j = -m; j <= m; j++) for (let k = -m; k <= m; k++) {
    const x = i * ESPACEMENT, y = j * ESPACEMENT, z = k * ESPACEMENT;
    if (x * x + y * y + z * z <= rayon * rayon) out.push([x, y, z]);
  }
  return out.sort((a, b) => (a[0] ** 2 + a[1] ** 2 + a[2] ** 2) - (b[0] ** 2 + b[1] ** 2 + b[2] ** 2)
    || a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
}

function rayonGroupe(n: number): number {
  // Capacité du réseau dans la boule ≈ (4/3)πR³/pas³ : on en veut ~30 % de
  // trop pour que le calage n'éloigne pas trop les points de leur place ACP.
  const besoin = ESPACEMENT * Math.cbrt((1.3 * n * 3) / (4 * Math.PI)) + ESPACEMENT * 0.6;
  return Math.max(A_RAYON * Math.sqrt(n), besoin);
}

export interface ResultatIa {
  positions: Map<string, IaPosition>;
  k: number;
  /** Diagnostic : rapport distance moyenne intra / inter (3D). */
  rapport: number;
}

/**
 * Calcule la disposition IA. `ids` et `vecteurs` vont de pair (même ordre,
 * quelconque : on retrie par id).
 */
export function calculerIa(ids: string[], vecteurs: ArrayLike<number>[]): ResultatIa {
  const ordre = ids.map((_, i) => i).sort((a, b) => (ids[a] < ids[b] ? -1 : ids[a] > ids[b] ? 1 : 0));
  const n = ordre.length;
  const positions = new Map<string, IaPosition>();
  if (n === 0) return { positions, k: 0, rapport: 0 };
  const d = vecteurs[ordre[0]].length;

  // 1. Normalisation puis centrage.
  const X = new Float64Array(n * d);
  ordre.forEach((o, i) => {
    const v = vecteurs[o];
    let nrm = 0;
    for (let a = 0; a < d; a++) nrm += v[a] * v[a];
    nrm = Math.sqrt(nrm) || 1;
    for (let a = 0; a < d; a++) X[i * d + a] = v[a] / nrm;
  });
  for (let a = 0; a < d; a++) {
    let m = 0;
    for (let i = 0; i < n; i++) m += X[i * d + a];
    m /= n;
    for (let i = 0; i < n; i++) X[i * d + a] -= m;
  }

  // 2. ACP 50.
  const p = Math.max(1, Math.min(DIM_ACP, n - 1, d));
  const S = acp(X, n, d, p, 20241209);

  // 3. k-means.
  const k = Math.max(1, Math.min(n, Math.min(20, Math.max(8, Math.round(Math.sqrt(n / 8))))));
  const labBrut = kmeans(S, n, p, k, 424242);

  // Numérotation stable des groupes : par effectif décroissant, puis par plus
  // petit id membre — indépendante de l'ordre de découverte des centres.
  const membres: number[][] = Array.from({ length: k }, () => []);
  for (let i = 0; i < n; i++) membres[labBrut[i]].push(i);
  const groupes = membres.filter((m) => m.length > 0)
    .sort((a, b) => b.length - a.length || a[0] - b[0]);
  const K = groupes.length;

  // 4. Centroïdes (espace ACP 50), ACP 3D, mise à l'échelle sans chevauchement.
  const C = new Float64Array(K * p);
  groupes.forEach((m, c) => {
    for (const i of m) for (let j = 0; j < p; j++) C[c * p + j] += S[i * p + j];
    for (let j = 0; j < p; j++) C[c * p + j] /= m.length;
  });
  const C3 = K >= 2 ? acp3(C, K, p) : new Float64Array(3);
  const R = groupes.map((m) => rayonGroupe(m.length));
  // Échelle : la plus petite qui sépare la majorité des paires ; les
  // quelques paires encore trop proches sont écartées ensuite.
  const ratios: number[] = [];
  for (let a = 0; a < K; a++) for (let b = a + 1; b < K; b++) {
    const dd = Math.hypot(C3[a * 3] - C3[b * 3], C3[a * 3 + 1] - C3[b * 3 + 1], C3[a * 3 + 2] - C3[b * 3 + 2]);
    ratios.push((R[a] + R[b] + MARGE_GROUPES) / Math.max(dd, 1e-9));
  }
  ratios.sort((a, b) => a - b);
  const f = ratios.length ? ratios[Math.floor(ratios.length * 0.5)] : 1;
  const centres = Array.from({ length: K }, (_, c) => [C3[c * 3] * f, C3[c * 3 + 1] * f, C3[c * 3 + 2] * f]);
  for (let it = 0; it < 500; it++) {
    let bouge = false;
    for (let a = 0; a < K; a++) for (let b = a + 1; b < K; b++) {
      const ex = centres[b][0] - centres[a][0], ey = centres[b][1] - centres[a][1], ez = centres[b][2] - centres[a][2];
      let dd = Math.hypot(ex, ey, ez);
      const min = R[a] + R[b] + MARGE_GROUPES;
      if (dd >= min) continue;
      bouge = true;
      let ux = ex, uy = ey, uz = ez;
      if (dd < 1e-6) { ux = 1; uy = (a - b) * 0.01; uz = 0; dd = Math.hypot(ux, uy, uz); }
      ux /= dd; uy /= dd; uz /= dd;
      const pousse = (min - dd) / 2 + 0.01;
      // Le petit groupe bouge plus que le gros : la carte globale reste stable.
      const wa = R[b] / (R[a] + R[b]), wb = R[a] / (R[a] + R[b]);
      centres[a][0] -= ux * pousse * 2 * wa; centres[a][1] -= uy * pousse * 2 * wa; centres[a][2] -= uz * pousse * 2 * wa;
      centres[b][0] += ux * pousse * 2 * wb; centres[b][1] += uy * pousse * 2 * wb; centres[b][2] += uz * pousse * 2 * wb;
    }
    if (!bouge) break;
  }
  // Recentrage sur l'origine (barycentre pondéré par l'effectif).
  {
    let mx = 0, my = 0, mz = 0;
    groupes.forEach((m, c) => { mx += centres[c][0] * m.length; my += centres[c][1] * m.length; mz += centres[c][2] * m.length; });
    mx /= n; my /= n; mz /= n;
    for (const c of centres) { c[0] -= mx; c[1] -= my; c[2] -= mz; }
  }

  // 5. Disposition locale : ACP 3D locale, rayon ∝ √effectif, calage réseau.
  const rnd = mulberry32(777);
  groupes.forEach((m, c) => {
    const nm = m.length;
    const P = new Float64Array(nm * p);
    m.forEach((i, r) => { for (let j = 0; j < p; j++) P[r * p + j] = S[i * p + j]; });
    const L = nm >= 2 ? acp3(P, nm, p) : new Float64Array(3);
    // Échelle : le 90e centile du rayon local tombe à 85 % du rayon du groupe.
    const rayons = Array.from({ length: nm }, (_, r) => Math.hypot(L[r * 3], L[r * 3 + 1], L[r * 3 + 2])).sort((a, b) => a - b);
    const r90 = rayons[Math.floor((nm - 1) * 0.9)] || 1;
    const echelle = (0.85 * R[c]) / r90;
    let slots = reseau(R[c]);
    while (slots.length < nm) slots = reseau((R[c] += ESPACEMENT / 2));
    const libre = new Uint8Array(slots.length).fill(1);
    // Les points proches du centre se placent d'abord : le cœur du groupe
    // garde sa forme, les extrêmes s'accommodent des places restantes.
    const ordreLocal = Array.from({ length: nm }, (_, r) => r)
      .sort((a, b) => Math.hypot(L[a * 3], L[a * 3 + 1], L[a * 3 + 2]) - Math.hypot(L[b * 3], L[b * 3 + 1], L[b * 3 + 2]) || m[a] - m[b]);
    // Rotation propre au groupe : un réseau cubique vu de face se lirait comme une grille.
    const ax = rnd() * Math.PI * 2, ay = rnd() * Math.PI * 2;
    const ca = Math.cos(ax), sa = Math.sin(ax), cb = Math.cos(ay), sb = Math.sin(ay);
    for (const r of ordreLocal) {
      const lx = L[r * 3] * echelle, ly = L[r * 3 + 1] * echelle, lz = L[r * 3 + 2] * echelle;
      let best = -1, bd = Infinity;
      for (let s = 0; s < slots.length; s++) {
        if (!libre[s]) continue;
        const e = (slots[s][0] - lx) ** 2 + (slots[s][1] - ly) ** 2 + (slots[s][2] - lz) ** 2;
        if (e < bd) { bd = e; best = s; }
      }
      libre[best] = 0;
      const [sx, sy, sz] = slots[best];
      // Rotation (x puis y) du nœud, puis léger désordre (≤ 0,8 : la distance
      // minimale reste ≥ pas − 1,6 > 7).
      const y1 = sy * ca - sz * sa, z1 = sy * sa + sz * ca;
      const x2 = sx * cb + z1 * sb, z2 = -sx * sb + z1 * cb;
      const i = m[r];
      const id = ids[ordre[i]];
      const j = (sel: number) => ((hash(id, sel) % 1000) / 1000 - 0.5) * 1.6;
      positions.set(id, [
        arrondi(centres[c][0] + x2 + j(1)),
        arrondi(centres[c][1] + y1 + j(2)),
        arrondi(centres[c][2] + z2 + j(3)),
        c,
      ]);
    }
  });

  return { positions, k: K, rapport: rapportIntraInter([...positions.values()]) };
}

function hash(s: string, sel: number): number {
  let h = 2166136261 ^ sel;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

function arrondi(v: number): number {
  return Math.round(v * 100) / 100;
}

/** Distance moyenne intra-groupe / distance moyenne inter-groupes (en 3D). */
export function rapportIntraInter(pos: IaPosition[]): number {
  let si = 0, ni = 0, se = 0, ne = 0;
  for (let a = 0; a < pos.length; a++) for (let b = a + 1; b < pos.length; b++) {
    const d = Math.hypot(pos[a][0] - pos[b][0], pos[a][1] - pos[b][1], pos[a][2] - pos[b][2]);
    if (pos[a][3] === pos[b][3]) { si += d; ni++; } else { se += d; ne++; }
  }
  return ni && ne ? si / ni / (se / ne) : 0;
}
