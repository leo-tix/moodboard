// Repérage de l'œuvre dans une photo de musée, sur l'appareil et hors ligne
// (docs/capture-visite.md). PUR : ni DOM, ni dépendance.
//
// 1. Réduction à 320 px, gradients, droites de Hough quasi horizontales et
//    quasi verticales, mesurées une fois pour toutes par sommes cumulées.
// 2. Toutes les paires × paires forment des quadrilatères, notés en O(1) par
//    l'appui de leurs côtés ; les meilleurs sont examinés en surface (le
//    pourtour est-il bien le même mur ?).
// 3. Un petit réseau (detection.poids.ts) les classe face à l'option « rien à
//    recadrer » : la confiance est la probabilité du cadre retenu.
//
// CONVENTION : on vise le bord EXTÉRIEUR de l'encadrement (moulure comprise),
// ou de la toile, du tirage, du cartel s'il n'y en a pas. Un liseré de mur ou
// d'ombre en trop est bénin ; rogner l'œuvre ne l'est pas. Dans le doute —
// plusieurs œuvres comparables, œuvre coupée par le bord ou qui remplit déjà la
// photo, volume, texte à même le mur — cadre null.
import type { Cadre, Point } from "./types";
import { cadreValide } from "./geometrie";
import { POIDS } from "./detection.poids";

export interface ImageRGBA { data: Uint8Array | Uint8ClampedArray; width: number; height: number }
export interface OptionsDetection { grandCote?: number; seuil?: number }

const GRAND_COTE = 320;
const NB_DROITES = 26;
/** Droites examinées, et droites discrètes repêchées, par orientation. */
const NB_PICS = 60;
const NB_CALMES = 10;
const NB_FINALISTES = 40;
const NB_EBAUCHES = 1800;
/** Mesures prises le long des côtés (les suivantes portent sur les surfaces). */
const NB_LOCALES = 17;

/** Réduction par moyenne de surface vers `grandCote`, en RVB flottant. */
export function reduire(img: ImageRGBA, grandCote: number): { rvb: Float32Array; w: number; h: number } {
  const { data, width: W, height: H } = img;
  const k = Math.min(1, grandCote / Math.max(W, H));
  const w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k));
  const rvb = new Float32Array(w * h * 3);
  // Séparable : d'abord les colonnes de chaque ligne source, puis les lignes.
  const ligne = new Float32Array(w * 3);
  const x0 = new Int32Array(w), x1 = new Int32Array(w), pa = new Float32Array(w), pb = new Float32Array(w);
  const kx = W / w, ky = H / h;
  for (let x = 0; x < w; x++) {
    const a = x * kx, b = Math.min(W, (x + 1) * kx);
    x0[x] = Math.floor(a); x1[x] = Math.min(W - 1, Math.ceil(b) - 1);
    pa[x] = 1 - (a - x0[x]); pb[x] = b - x1[x];
  }
  const inv = 1 / (kx * ky);
  for (let y = 0; y < h; y++) {
    const a = y * ky, b = Math.min(H, (y + 1) * ky), j0 = Math.floor(a), j1 = Math.min(H - 1, Math.ceil(b) - 1);
    const o = y * w * 3;
    for (let j = j0; j <= j1; j++) {
      const p = (j0 === j1 ? b - a : j === j0 ? 1 - (a - j0) : j === j1 ? b - j1 : 1) * inv;
      for (let x = 0; x < w; x++) {
        let r = 0, v = 0, bl = 0;
        const i0 = x0[x], i1 = x1[x];
        for (let i = i0, q = (j * W + i0) * 4; i <= i1; i++, q += 4) {
          const pp = i0 === i1 ? kx : i === i0 ? pa[x] : i === i1 ? pb[x] : 1;
          r += data[q] * pp; v += data[q + 1] * pp; bl += data[q + 2] * pp;
        }
        ligne[x * 3] = r; ligne[x * 3 + 1] = v; ligne[x * 3 + 2] = bl;
      }
      for (let i = 0; i < ligne.length; i++) rvb[o + i] += ligne[i] * p;
    }
  }
  return { rvb, w, h };
}

/** Flou binomial 3×3 (séparable, bords répliqués), sur place. */
function lisser(b: Float32Array, w: number, h: number) {
  for (let y = 0; y < h; y++) {
    for (let k = 0; k < 3; k++) {
      let i = y * w * 3 + k, av = b[i];
      for (let x = 0; x < w; x++, i += 3) {
        const c = b[i], ap = x < w - 1 ? b[i + 3] : c;
        b[i] = (av + 2 * c + ap) * 0.25; av = c;
      }
    }
  }
  const pas = w * 3, avant = b.slice(0, pas);
  for (let y = 0; y < h; y++) {
    const o = y * pas, der = y === h - 1;
    for (let i = 0; i < pas; i++) {
      const c = b[o + i], ap = der ? c : b[o + i + pas];
      b[o + i] = (avant[i] + 2 * c + ap) * 0.25; avant[i] = c;
    }
  }
}

interface Champs { rvb: Float32Array; w: number; h: number; gx: Float32Array; gy: Float32Array; mag: Float32Array; seuil: number }

function champs(img: ImageRGBA, grandCote: number): Champs {
  const { rvb, w, h } = reduire(img, grandCote);
  // Exposition : une salle sombre doit se lire comme une salle claire.
  const n = w * h, hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) hist[Math.min(255, (rvb[i * 3] + rvb[i * 3 + 1] * 2 + rvb[i * 3 + 2]) >> 2)]++;
  let cum = 0, haut = 255;
  while (haut > 1 && (cum += hist[haut]) < n * 0.03) haut--;
  const gain = Math.min(3, 235 / haut);
  if (gain > 1.02) for (let i = 0; i < rvb.length; i++) rvb[i] *= gain;
  lisser(rvb, w, h);
  const gx = new Float32Array(n), gy = new Float32Array(n), mag = new Float32Array(n);
  const pas = w * 3, hm = new Uint32Array(256);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = (y * w + x) * 3;
      let mx = 0, my = 0, m = -1;
      for (let k = i; k < i + 3; k++) {
        const a = rvb[k - pas - 3], b = rvb[k - pas], c = rvb[k - pas + 3], d = rvb[k - 3], f = rvb[k + 3], g = rvb[k + pas - 3], e = rvb[k + pas], l = rvb[k + pas + 3];
        const dx = c + 2 * f + l - a - 2 * d - g, dy = g + 2 * e + l - a - 2 * b - c, mm = dx * dx + dy * dy;
        if (mm > m) { m = mm; mx = dx; my = dy; }
      }
      const j = y * w + x;
      gx[j] = mx / 8; gy[j] = my / 8; mag[j] = Math.sqrt(m) / 8;
      hm[Math.min(255, (mag[j] * 8) | 0)]++;
    }
  }
  // Bruit de fond (grain, trame du mur) : 35e centile des gradients.
  let c35 = 0, q = 0;
  while (q < 255 && (c35 += hm[q]) < n * 0.35) q++;
  const seuil = Math.min(6, Math.max(1.2, (q / 8) * 2.2));
  return { rvb, w, h, gx, gy, mag, seuil };
}

/** Droite « quasi horizontale » v = a + b·u, u courant sur l'axe principal
 *  (u = x pour les horizontales, u = y pour les verticales). */
interface Droite {
  a: number; b: number; vert: boolean; votes: number;
  /** Sommes cumulées le long de u (n+1). Côté 0 = v plus petit, 1 = v plus grand. */
  appui: Float32Array;
  calme: [Float32Array, Float32Array];
  coul: [Float32Array, Float32Array]; // r,v,b, r²+v²+b² entrelacés
  saut: Float32Array;
}

function droites(c: Champs, vert: boolean): Droite[] {
  const { w, h, gx, gy, mag, seuil } = c;
  const n = vert ? h : w, m = vert ? w : h;           // u ∈ [0,n[, v ∈ [0,m[
  // Hough (pente, ordonnée au centre). Pentes de ±0,84 (40°) par pas de 0,02.
  const NB = 85, dp = 0.02, marge = 0;
  const NA = Math.ceil((m + marge * 2) / 1.5) + 2;
  const acc = new Float32Array(NB * NA);
  const g1 = vert ? gx : gy, g2 = vert ? gy : gx;      // normale / tangente
  const du = vert ? w : 1, dv = vert ? 1 : w, cu = n / 2;
  const plafond = seuil * 3;
  for (let u = 1; u < n - 1; u++) {
    for (let v = 1; v < m - 1; v++) {
      const i = u * du + v * dv, mg = mag[i];
      if (mg < seuil || mg < mag[i - dv] || mg <= mag[i + dv]) continue;
      const gn = g1[i], gt = g2[i];
      const p = -gt / gn;                              // pente locale du contour
      if (!(p > -0.95 && p < 0.95)) continue;
      const poids = Math.min(mg, plafond) / plafond;
      const pc = Math.round(p / dp) + 42;
      for (let q = Math.max(0, pc - 5); q <= Math.min(NB - 1, pc + 5); q++) {
        const av = (v - (q - 42) * dp * (u - cu)) / 1.5;
        if (av < 0 || av >= NA - 2) continue;
        const k = av | 0, f = av - k;
        acc[q * NA + k] += poids * (1 - f); acc[q * NA + k + 1] += poids * f;
      }
    }
  }
  const out: Droite[] = [];
  const min = n * 0.07;
  for (let it = 0; it < NB_PICS && out.length < NB_PICS; it++) {
    let mieux = min, qi = -1;
    for (let i = 0; i < acc.length; i++) if (acc[i] > mieux) { mieux = acc[i]; qi = i; }
    if (qi < 0) break;
    const q = Math.floor(qi / NA), k = qi % NA;
    let b = (q - 42) * dp, a = k * 1.5 - b * cu;
    // Suppression du voisinage : mêmes pixels, droite presque confondue.
    for (let qq = Math.max(0, q - 4); qq <= Math.min(NB - 1, q + 4); qq++)
      for (let kk = Math.max(0, k - 2); kk <= Math.min(NA - 1, k + 2); kk++) acc[qq * NA + kk] = 0;
    // Affinage par moindres carrés pondérés.
    for (let pass = 0; pass < 3; pass++) {
      const tol = pass ? 1.6 : 2.5;
      let s = 0, su = 0, sv = 0, suu = 0, suv = 0;
      for (let u = 1; u < n - 1; u++) {
        const vc = a + b * u, v0 = Math.max(1, Math.ceil(vc - tol)), v1 = Math.min(m - 2, Math.floor(vc + tol));
        for (let v = v0; v <= v1; v++) {
          const i = u * du + v * dv, mg = mag[i];
          if (mg < seuil || Math.abs(g2[i] + b * g1[i]) > 0.3 * mg) continue;
          const p = Math.min(mg, plafond), uu = u - cu;
          s += p; su += p * uu; sv += p * v; suu += p * uu * uu; suv += p * uu * v;
        }
      }
      const det = s * suu - su * su;
      if (s <= 0 || det < s * s * 4) break;
      const nb = (s * suv - su * sv) / det;
      a = (sv - nb * su) / s - nb * cu; b = nb;
    }
    if (Math.abs(b) > 0.9) continue;
    if (out.some((d) => Math.abs(d.a + d.b * cu - a - b * cu) < 1.6 && Math.abs(d.b - b) < 0.02)) continue;
    out.push(profil(c, a, b, vert, mieux));
  }
  // Les plus marquées, puis quelques-unes choisies pour leur côté CALME : les
  // lignes d'un texte ou d'un décor évinceraient sinon le bord discret du cartel.
  const garde = out.slice(0, NB_DROITES);
  const interet = (d: Droite) => d.appui[n] * Math.max(d.calme[0][n], d.calme[1][n]);
  return garde.concat(out.slice(NB_DROITES).sort((x, y) => interet(y) - interet(x)).slice(0, NB_CALMES));
}

function profil(c: Champs, a: number, b: number, vert: boolean, votes: number): Droite {
  const { w, h, gx, gy, mag, seuil, rvb } = c;
  const n = vert ? h : w, m = vert ? w : h, du = vert ? w : 1, dv = vert ? 1 : w;
  const g1 = vert ? gx : gy, norme = 1 / Math.hypot(1, b), g2 = vert ? gy : gx;
  const appui = new Float32Array(n + 1), saut = new Float32Array(n + 1);
  const calme: [Float32Array, Float32Array] = [new Float32Array(n + 1), new Float32Array(n + 1)];
  const coul: [Float32Array, Float32Array] = [new Float32Array((n + 1) * 4), new Float32Array((n + 1) * 4)];
  for (let u = 0; u < n; u++) {
    const v = Math.round(a + b * u);
    let s = 0;
    if (u > 0 && u < n - 1) for (let d = -1; d <= 1; d++) {
      const vv = v + d;
      if (vv < 1 || vv > m - 2) continue;
      const i = u * du + vv * dv, mg = mag[i];
      if (mg < seuil * 0.6) continue;
      const al = Math.abs(g1[i] - b * g2[i]) * norme;
      if (al > mg * 0.9 && al > s) s = al;
    }
    appui[u + 1] = appui[u] + Math.min(1, s / (seuil * 1.6));
    saut[u + 1] = saut[u] + Math.min(40, s);
    for (let cote = 0; cote < 2; cote++) {
      const sg = cote ? 1 : -1, k = (u + 1) * 4, cc = coul[cote];
      let r = 0, g = 0, bl = 0, nn = 0, cal = 0;
      for (let d = 3; d <= 9; d += 2) {
        const vv = Math.min(m - 1, Math.max(0, v + sg * d));
        const i = u * du + vv * dv;
        r += rvb[i * 3]; g += rvb[i * 3 + 1]; bl += rvb[i * 3 + 2]; nn++;
        cal += Math.min(1, mag[i] / (seuil * 1.5));
      }
      r /= nn; g /= nn; bl /= nn;
      calme[cote][u + 1] = calme[cote][u] + 1 - cal / nn;
      cc[k] = cc[k - 4] + r; cc[k + 1] = cc[k - 3] + g; cc[k + 2] = cc[k - 2] + bl; cc[k + 3] = cc[k - 1] + r * r + g * g + bl * bl;
    }
  }
  return { a, b, vert, votes, appui, calme, coul, saut };
}

const moy = (t: Float32Array, i: number, j: number) => (j > i ? (t[j] - t[i]) / (j - i) : 0);

export interface Candidat { q: Point[]; f: number[]; score: number; aire: number; mur: number[][]; cotes: Droite[] }

/** Corps commun : meilleurs quadrilatères et leurs indices. */
export function candidats(img: ImageRGBA, grandCote = GRAND_COTE): { liste: Candidat[]; tous: Candidat[]; champ: Champs; H: Droite[]; V: Droite[]; w: number; h: number } {
  const c = champs(img, grandCote);
  const { w, h } = c;
  const H = droites(c, false), V = droites(c, true);
  const tol = 0.012;
  // Coins de chaque paire horizontale × verticale.
  const X = new Float32Array(H.length * V.length), Y = new Float32Array(X.length), ok = new Uint8Array(X.length);
  for (let i = 0; i < H.length; i++) for (let j = 0; j < V.length; j++) {
    const a = H[i], b = V[j], k = i * V.length + j;
    const x = (b.a + b.b * a.a) / (1 - a.b * b.b), y = a.a + a.b * x;
    X[k] = x; Y[k] = y;
    ok[k] = x > -tol * w && x < w * (1 + tol) && y > -tol * h && y < h * (1 + tol) ? 1 : 0;
  }
  const cotesMin = 0.1 * Math.min(w, h), nv = V.length;
  const bu = (t: number, n: number) => Math.min(n, Math.max(0, Math.round(t)));
  const liste: Candidat[] = [], ebauches: number[] = [], tri: number[] = [], histo = new Uint32Array(100);
  const mH = H.map((d) => d.a + (d.b * w) / 2), mV = V.map((d) => d.a + (d.b * h) / 2);
  for (let i = 0; i < H.length; i++) for (let j = 0; j < H.length; j++) {
    if (mH[j] - mH[i] < cotesMin) continue;
    for (let k = 0; k < nv; k++) {
      if (!ok[i * nv + k] || !ok[j * nv + k]) continue;
      const y0g = Y[i * nv + k], y1g = Y[j * nv + k];
      if (y1g - y0g < cotesMin) continue;
      const sg = moy(V[k].appui, bu(y0g, h), bu(y1g, h));
      if (sg < 0.45) continue;
      for (let l = 0; l < nv; l++) {
        if (mV[l] - mV[k] < cotesMin || !ok[i * nv + l] || !ok[j * nv + l]) continue;
        // Premier tri, sans allocation : l'appui des quatre côtés seulement.
        const sd = moy(V[l].appui, bu(Y[i * nv + l], h), bu(Y[j * nv + l], h));
        if (sd < 0.45) continue;
        const sh = moy(H[i].appui, bu(X[i * nv + k], w), bu(X[i * nv + l], w));
        if (sh < 0.45) continue;
        const sb = moy(H[j].appui, bu(X[j * nv + k], w), bu(X[j * nv + l], w));
        if (sb < 0.45) continue;
        const t = Math.min(sg, sd, sh, sb) + (sg + sd + sh + sb) / 4;
        ebauches.push(i, j, k, l); tri.push(t); histo[Math.min(99, (t * 50) | 0)]++;
      }
    }
  }
  let plancher = 99;
  for (let nb = 0; plancher > 0 && (nb += histo[plancher]) < NB_EBAUCHES; plancher--);
  for (let e = 0; e < tri.length; e++) {
    if (tri[e] * 50 < plancher) continue;
    const i = ebauches[e * 4], j = ebauches[e * 4 + 1], k = ebauches[e * 4 + 2], l = ebauches[e * 4 + 3];
    const cd = evaluer(H[i], H[j], V[k], V[l], X, Y, i * nv + k, i * nv + l, j * nv + l, j * nv + k, w, h);
    if (cd) liste.push(cd);
  }
  liste.sort((a, b) => b.score - a.score);
  // Écrème les quasi-doublons avant les mesures de surface.
  const garde: Candidat[] = [];
  for (const cd of liste) {
    if (garde.length >= NB_FINALISTES) break;
    if (garde.some((g) => cd.q.every((p, i) => Math.abs(p.x - g.q[i].x) < 3 && Math.abs(p.y - g.q[i].y) < 3))) continue;
    garde.push(cd);
  }
  for (const g of garde) surface(c, g);
  emboitement(garde);
  return { liste: garde, tous: liste, champ: c, H, V, w, h };
}

/** Plus longue interruption d'un côté (fraction de sa longueur) : le côté d'un
 *  GROUPE de cadres s'interrompt entre deux œuvres. */
function plusLongTrou(appui: Float32Array, a: number, b: number): number {
  let run = 0, max = 0;
  for (let u = a + 2; u < b - 2; u++) {
    if (appui[u + 1] - appui[u] < 0.3) { if (++run > max) max = run; } else run = 0;
  }
  return max / Math.max(1, b - a);
}

function evaluer(hh: Droite, hb: Droite, vg: Droite, vd: Droite, X: Float32Array, Y: Float32Array,
  hg: number, hd: number, bd: number, bg: number, w: number, h: number): Candidat | null {
  const q = [{ x: X[hg], y: Y[hg] }, { x: X[hd], y: Y[hd] }, { x: X[bd], y: Y[bd] }, { x: X[bg], y: Y[bg] }];
  const Lh = q[1].x - q[0].x, Lb = q[2].x - q[3].x, Lg = q[3].y - q[0].y, Ld = q[2].y - q[1].y;
  const min = 0.1 * Math.min(w, h);
  if (Lh < min || Lb < min || Lg < min || Ld < min) return null;
  if (Lh / Lb > 2 || Lb / Lh > 2 || Lg / Ld > 2 || Ld / Lg > 2) return null;
  const aire = ((q[2].x - q[0].x) * (q[3].y - q[1].y) - (q[3].x - q[1].x) * (q[2].y - q[0].y)) / 2 / (w * h);
  if (aire < 0.02) return null;
  const bu = (t: number, n: number) => Math.min(n, Math.max(0, Math.round(t)));
  // [droite, début, fin, côté extérieur, longueur de l'axe]
  const cotes: [Droite, number, number, 0 | 1, number][] = [
    [hh, bu(q[0].x, w), bu(q[1].x, w), 0, w], [vd, bu(q[1].y, h), bu(q[2].y, h), 1, h],
    [hb, bu(q[3].x, w), bu(q[2].x, w), 1, w], [vg, bu(q[0].y, h), bu(q[3].y, h), 0, h],
  ];
  let sMin = 1, sMoy = 0, trou = 0, coin = 1, coinM = 0, cMin = 1, cMoy = 0, prol = 0, prolMax = 0, sautMin = 99, sautMoy = 0, vMax = 0, dedans = 0;
  const C: number[][] = [];
  for (const [d, a, b, ext, n] of cotes) {
    const s = moy(d.appui, a, b);
    if (s < 0.45) return null;
    sMin = Math.min(sMin, s); sMoy += s / 4;
    const e = Math.max(4, (b - a) >> 3);
    for (const x of [moy(d.appui, a + 1, a + e), moy(d.appui, b - e, b - 1)]) { coin = Math.min(coin, x); coinM += x / 8; }
    const cal = moy(d.calme[ext], a, b); cMin = Math.min(cMin, cal); cMoy += cal / 4;
    trou = Math.max(trou, plusLongTrou(d.appui, a, b));
    dedans += moy(d.calme[1 - ext], a, b) / 4;
    // Prolongement au-delà des coins : une plinthe continue, un cadre s'arrête.
    const L = Math.max(8, (b - a) >> 2);
    for (const x of [a - 3 - L >= 0 ? moy(d.appui, a - 3 - L, a - 3) : 0, b + 3 + L <= n ? moy(d.appui, b + 3, b + 3 + L) : 0]) { prol += x / 8; prolMax = Math.max(prolMax, x); }
    const st = moy(d.saut, a, b); sautMin = Math.min(sautMin, st); sautMoy += st / 4;
    const cc = d.coul[ext], N = Math.max(1, b - a), m = [0, 1, 2].map((k) => (cc[b * 4 + k] - cc[a * 4 + k]) / N);
    const va = (cc[b * 4 + 3] - cc[a * 4 + 3]) / N - m[0] ** 2 - m[1] ** 2 - m[2] ** 2;
    vMax = Math.max(vMax, Math.sqrt(Math.max(0, va))); C.push(m);
  }
  // Le mur est le même tout autour (écart entre côtés opposés, à l'éclairage près).
  const ec = (a: number[], b: number[]) => Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
  const mur = Math.max(ec(C[0], C[2]), ec(C[1], C[3])), adj = Math.min(ec(C[0], C[1]) + ec(C[2], C[3]), ec(C[0], C[3]) + ec(C[1], C[2])) / 2;
  const bord = Math.min(q[0].x, q[3].x, w - q[1].x, w - q[2].x, q[0].y, q[1].y, h - q[2].y, h - q[3].y);
  const f = [sMin, sMoy, coin, coinM, cMin, cMoy, prol, prolMax, Math.log(1 + sautMin), Math.log(1 + sautMoy),
    vMax / 40, mur / 80, adj / 80, Math.sqrt(aire), Math.min(1, Math.max(0, bord) / 10), dedans, trou];
  const score = 2.2 * sMin + 1.6 * sMoy + 0.8 * coin + 0.8 * coinM + 0.9 * cMin + 0.9 * cMoy - 1.1 * prol - 0.5 * prolMax + 0.35 * f[8] - 0.5 * f[10] - 0.5 * f[11] - 0.4 * f[12] + 1.2 * f[13];
  return { q, f, score, aire, mur: C, cotes: [hh, vd, hb, vg] };
}

const NB_BANDES = 40;
/** Échantillonnage des surfaces : un pixel sur PAS². */
const PAS = 3;

/** Mesures de surface : tout ce qui entoure le cadre est-il bien du mur ? */
function surface(c: Champs, g: Candidat) {
  const { w, h, rvb, mag, seuil } = c, q = g.q;
  // Couleur du mur juste devant chaque côté, interpolée selon la distance :
  // l'éclairage varie, la teinte non.
  const tx: number[] = [], ty: number[] = [];
  for (let k = 0; k < 4; k++) {
    const a = q[k], b = q[(k + 1) % 4], L = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    tx.push((b.x - a.x) / L); ty.push((b.y - a.y) / L);
  }
  const [M0, M1, M2, M3] = g.mur;
  const cx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4, cy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4;
  const taille = Math.sqrt(g.aire * w * h), proche = 0.22 * taille, tolc = 16 + 1.2 * g.f[10] * 40;
  const cu = new Float32Array(NB_BANDES), cv = new Float32Array(NB_BANDES), nu = new Float32Array(NB_BANDES), nvv = new Float32Array(NB_BANDES);
  let nLoin = 0, eLoin = 0, nPres = 0, ePres = 0, aPres = 0, aLoin = 0, nIn = 0, diffIn = 0, aIn = 0;
  for (let y = 1; y < h - 1; y += PAS) for (let x = 1; x < w - 1; x += PAS) {
    // Distance signée à chaque côté (positive dehors).
    const e0 = (x - q[0].x) * ty[0] - (y - q[0].y) * tx[0], e1 = (x - q[1].x) * ty[1] - (y - q[1].y) * tx[1];
    const e2 = (x - q[2].x) * ty[2] - (y - q[2].y) * tx[2], e3 = (x - q[3].x) * ty[3] - (y - q[3].y) * tx[3];
    const d = Math.max(e0, e1, e2, e3);
    if (d > -3 && d < 3) continue;
    const p0 = 1 / (4 + Math.abs(e0)), p1 = 1 / (4 + Math.abs(e1)), p2 = 1 / (4 + Math.abs(e2)), p3 = 1 / (4 + Math.abs(e3));
    const sp = 1 / (p0 + p1 + p2 + p3), i = y * w + x;
    let r = rvb[i * 3] - (M0[0] * p0 + M1[0] * p1 + M2[0] * p2 + M3[0] * p3) * sp;
    let v = rvb[i * 3 + 1] - (M0[1] * p0 + M1[1] * p1 + M2[1] * p2 + M3[1] * p3) * sp;
    let b = rvb[i * 3 + 2] - (M0[2] * p0 + M1[2] * p1 + M2[2] * p2 + M3[2] * p3) * sp;
    // Écart de clarté toléré davantage que l'écart de teinte.
    const l = (r + v + b) / 3;
    r -= l; v -= l; b -= l;
    const dist = Math.sqrt(r * r + v * v + b * b) * 1.6 + Math.abs(l) * (d > 0 ? 0.7 : 1);
    const ar = mag[i] > seuil * 1.5 ? 1 : 0;
    if (d < 0) { nIn++; aIn += ar; if (dist > tolc) diffIn++;
      // Bandes parallèles aux côtés : un couloir de mur qui traverse le cadre
      // de part en part sépare deux œuvres.
      const iu = (NB_BANDES * e3 / (e3 + e1)) | 0, iv = (NB_BANDES * e0 / (e0 + e2)) | 0;
      const m = dist < tolc && !ar ? 1 : 0;
      nu[iu]++; cu[iu] += m; nvv[iv]++; cv[iv] += m;
      continue;
    }
    const ex = dist < tolc + 0.06 * d ? 1 : 0;
    if (d < proche) { nPres++; ePres += ex; aPres += ar; } else { nLoin++; eLoin += ex; aLoin += ar; }
  }
  let couloir = 0;
  for (let k = NB_BANDES * 0.2; k < NB_BANDES * 0.8; k++) {
    if (nu[k] > 6) couloir = Math.max(couloir, cu[k] / nu[k]);
    if (nvv[k] > 6) couloir = Math.max(couloir, cv[k] / nvv[k]);
  }
  const tot = nPres + nLoin;
  g.f.push(
    nPres > 10 ? ePres / nPres : 0.5, nPres > 10 ? aPres / nPres : 0.5,
    tot > 25 ? (eLoin + ePres) / tot : 0.5, tot > 25 ? (aLoin + aPres) / tot : 0.5,
    nIn ? diffIn / nIn : 0, nIn ? aIn / nIn : 0,
    Math.hypot(cx / w - 0.5, cy / h - 0.5) * 2, tot / ((w * h) / (PAS * PAS)), couloir,
  );
}

const contient = (g: Candidat, p: Candidat) => {
  const cx = (g.q[0].x + g.q[2].x) / 2;
  if (!(cx > p.q[0].x && cx < p.q[1].x) || p.aire < g.aire * 1.04) return false;
  for (let k = 0; k < 4; k++) {
    const a = p.q[k], b = p.q[(k + 1) % 4], L = Math.hypot(b.x - a.x, b.y - a.y);
    for (const s of g.q) if (((s.x - a.x) * (b.y - a.y) - (s.y - a.y) * (b.x - a.x)) / L > 3) return false;
  }
  return true;
};

/** Emboîtement : le cadre retenu doit être le bord EXTÉRIEUR. */
function emboitement(l: Candidat[]) {
  const s = l.map((g) => g.score);
  l.forEach((g, i) => {
    let ext = -3, inte = -3, extMur = 0;
    l.forEach((p, j) => {
      if (i === j) return;
      if (contient(g, p)) { if (s[j] - s[i] > ext) { ext = s[j] - s[i]; extMur = p.f[NB_LOCALES] - g.f[NB_LOCALES]; } }
      else if (contient(p, g)) inte = Math.max(inte, s[j] - s[i]);
    });
    g.f.push(Math.max(-3, Math.min(3, ext)), Math.max(-3, Math.min(3, inte)), extMur);
  });
}

export function versCadre(q: readonly Point[], w: number, h: number): Cadre {
  const b = (v: number) => Math.min(1, Math.max(0, v));
  return q.map((p) => ({ x: b((p.x + 0.5) / w), y: b((p.y + 0.5) / h) })) as unknown as Cadre;
}

// ── Classement ───────────────────────────────────────────────────────────────

const POIDS_LUS = POIDS as unknown as { moyenne: number[]; ecartType: number[]; caches: number[][]; sortie: number[]; direct: number[]; biais: number };

/** Score d'un candidat ; 0 = aussi vraisemblable que « rien à recadrer ». */
export function noter(f: readonly number[]): number {
  const { moyenne, ecartType, caches, sortie, direct, biais } = POIDS_LUS;
  const D = moyenne.length, x = f.map((v, i) => Math.max(-4, Math.min(4, (v - moyenne[i]) / ecartType[i])));
  let s = biais;
  for (let i = 0; i < D; i++) s += direct[i] * x[i];
  for (let k = 0; k < sortie.length; k++) {
    let a = caches[k][D];
    for (let i = 0; i < D; i++) a += caches[k][i] * x[i];
    s += sortie[k] * Math.tanh(a);
  }
  return s;
}

/** Une autre œuvre entière, d'au moins cette fraction du sujet, brouille le choix. */
const AIRE_RIVALE = 0.35;
const AIRE_PLEINE = 0.9;
/** Retrait de score (hors surfaces) toléré pour qu'un voisin soit un rival. */
const RETRAIT_RIVALE = 1.5;
/** Écart de coin, en fraction de la taille, entre deux variantes d'un même cadre. */
const TOL_VARIANTE = 0.075;
/** Sous ce seuil, photo entière. Sur les vraies photos de calibrage, les cadres
 *  justes sont au-dessus de 0,9 et tout le reste sous 0,2. */
export const SEUIL_CONFIANCE = 0.6;

const memeCadre = (a: Candidat, b: Candidat, tol: number) =>
  a.q.every((p, i) => Math.hypot(p.x - b.q[i].x, p.y - b.q[i].y) < tol);

export function detecterCadrePixels(img: ImageRGBA, opts: OptionsDetection = {}): { cadre: Cadre | null; confiance: number } {
  const { liste, tous, champ, H, V } = candidats(img, opts.grandCote);
  const { w, h } = champ;
  if (!liste.length) return { cadre: null, confiance: 0 };
  // Probabilité de chaque candidat face aux autres ET à « aucun cadre ».
  const z = liste.map((c) => noter(c.f)), haut = Math.max(0, ...z);
  const p = z.map((v) => Math.exp(v - haut)), total = Math.exp(-haut) + p.reduce((a, b) => a + b, 0);
  // Les variantes d'un même cadre (moulure, liseré d'ombre) ne s'opposent pas :
  // elles s'additionnent. On retient le groupe le plus lourd, puis son meilleur.
  const masse = (a: Candidat) => {
    const tol = Math.max(4, TOL_VARIANTE * Math.sqrt(a.aire * w * h));
    return liste.reduce((s, c, k) => s + (memeCadre(c, a, tol) ? p[k] : 0), 0) / total;
  };
  const m = liste.map(masse), pivot = liste[m.indexOf(Math.max(...m))];
  const tolP = Math.max(4, TOL_VARIANTE * Math.sqrt(pivot.aire * w * h));
  let best = pivot, zb = -Infinity;
  liste.forEach((c, k) => { if (z[k] > zb && memeCadre(c, pivot, tolP)) { zb = z[k]; best = c; } });
  let confiance = Math.max(...m);
  if (confiance >= 0.2 && (accrochage(champ, best, H, V) || rivale(best, tous))) confiance *= 0.1;

  // L'œuvre remplit déjà la photo : rogner un liseré n'apporterait rien.
  if (best.aire > AIRE_PLEINE) return { cadre: null, confiance: 0 };
  const cadre = versCadre(rognerOmbre(champ, bordExterieur(champ, best, H, V), best, H, V), w, h);
  if (confiance < (opts.seuil ?? SEUIL_CONFIANCE) || !cadreValide(cadre)) return { cadre: null, confiance };
  return { cadre, confiance };
}

/**
 * Le « cadre » entoure-t-il un ACCROCHAGE de plusieurs œuvres ? Vrai si une
 * bande de la couleur du mur, bordée de deux droites franches, le traverse de
 * part en part en laissant une vraie surface de chaque côté.
 */
function accrochage(c: Champs, g: Candidat, H: Droite[], V: Droite[]): boolean {
  const { w, rvb } = c, q = g.q;
  const murM = [0, 1, 2].map((k) => (g.mur[0][k] + g.mur[1][k] + g.mur[2][k] + g.mur[3][k]) / 4);
  for (const vert of [true, false]) {
    // Milieux des côtés qui bornent l'axe « v », et étendue commune sur « u ».
    const [a0, a1] = vert ? [(q[0].x + q[3].x) / 2, (q[1].x + q[2].x) / 2] : [(q[0].y + q[1].y) / 2, (q[3].y + q[2].y) / 2];
    const u0 = Math.ceil(vert ? Math.max(q[0].y, q[1].y) : Math.max(q[0].x, q[3].x)) + 3;
    const u1 = Math.floor(vert ? Math.min(q[2].y, q[3].y) : Math.min(q[1].x, q[2].x)) - 3;
    const L = a1 - a0, um = (u0 + u1) / 2;
    if (u1 - u0 < 10) continue;
    const l = (vert ? V : H).filter((d) => {
      const v = d.a + d.b * um;
      return v > a0 + 0.18 * L && v < a1 - 0.18 * L && moy(d.appui, u0, u1) > 0.75;
    });
    for (const d of l) for (const e of l) {
      const larg = e.a + e.b * um - d.a - d.b * um;
      if (larg < 2.5 || larg > 0.25 * L) continue;
      let ecart = 0, n = 0;
      for (let u = u0; u <= u1; u += 2) {
        // Le pixel de la bande le plus proche du mur : elle ne fait parfois
        // que quelques pixels, mêlés aux cadres et à leur ombre.
        const v0 = Math.round(d.a + d.b * u) + 1, v1 = Math.round(e.a + e.b * u) - 1;
        let min = 255;
        for (let v = v0; v <= v1; v++) {
          const i = (vert ? u * w + v : v * w + u) * 3;
          min = Math.min(min, Math.hypot(rvb[i] - murM[0], rvb[i + 1] - murM[1], rvb[i + 2] - murM[2]) / 1.73);
        }
        ecart += min; n++;
      }
      if (!n || ecart / n >= 40) continue;
      // Et les bords du cadre s'interrompent en la croisant : sur un cartel,
      // le blanc entre deux paragraphes ne coupe pas le bord de la feuille.
      let coupes = 0;
      for (const f of g.cotes.filter((x) => x.vert !== vert)) {
        const x0 = Math.max(0, Math.round(croise(f, d))), x1 = Math.min(f.appui.length - 1, Math.round(croise(f, e)) + 1);
        // Contraste du bord au cœur de la bande, rapporté à sa valeur courante.
        const [i0, i1] = vert ? [u2(q[0].x, q[3].x), u2(q[1].x, q[2].x)] : [u2(q[0].y, q[1].y), u2(q[2].y, q[3].y)];
        const tiers = Math.max(0, Math.floor((x1 - x0 - 1) / 3));
        if (moy(f.saut, x0 + tiers, x1 - tiers) < 0.5 * moy(f.saut, i0, i1)) coupes++;
      }
      if (coupes === 2) return true;
    }
  }
  return false;
}

/**
 * Repousse chaque côté jusqu'au bord EXTÉRIEUR de l'encadrement : si une droite
 * franche le longe de près au-dehors et que la bande qui les sépare n'est pas du
 * mur ombré (même teinte, plus sombre), cette bande est la moulure.
 */
function bordExterieur(c: Champs, g: Candidat, H: Droite[], V: Droite[]): Point[] {
  const { w, h, rvb } = c, q = g.q, max = 0.07 * Math.sqrt(g.aire * w * h);
  const cotes = g.cotes.map((d, k) => {
    const [p1, p2] = [[q[0], q[1]], [q[1], q[2]], [q[3], q[2]], [q[0], q[3]]][k];
    const u0 = Math.max(0, Math.round(d.vert ? p1.y : p1.x)), u1 = Math.min(d.vert ? h : w, Math.round(d.vert ? p2.y : p2.x));
    const ext = k === 1 || k === 2 ? 1 : 0, sens = ext ? 1 : -1, lim = d.vert ? w : h;
    let mieux = d, pres = max;
    for (const e of d.vert ? V : H) {
      const e0 = sens * (e.a + e.b * u0 - d.a - d.b * u0), e1 = sens * (e.a + e.b * u1 - d.a - d.b * u1);
      const larg = (e0 + e1) / 2;
      if (e0 < 1.5 || e1 < 1.5 || larg > pres || Math.abs(e0 - e1) > 0.5 * larg + 1) continue;
      if (moy(e.appui, u0, u1) < 0.85) continue;
      const mur = [0, 1, 2].map((i) => (e.coul[ext][u1 * 4 + i] - e.coul[ext][u0 * 4 + i]) / (u1 - u0));
      const bande = [0, 0, 0];
      let n = 0;
      for (let u = u0; u < u1; u += 2, n++) {
        const v = Math.min(lim - 1, Math.max(0, Math.round((d.a + d.b * u + e.a + e.b * u) / 2)));
        const i = (d.vert ? u * w + v : v * w + u) * 3;
        for (let j = 0; j < 3; j++) bande[j] += rvb[i + j];
      }
      const clair = (mur[0] + mur[1] + mur[2]) / 3 + 1, k2 = (bande[0] + bande[1] + bande[2]) / (3 * n) / clair;
      const teinte = Math.hypot(...bande.map((b, i) => b / n / k2 - mur[i])) / clair;
      if (teinte < 0.09 && k2 > 0.4 && k2 < 1.05) continue; // ombre portée
      mieux = e; pres = larg;
    }
    return mieux;
  });
  const [hh, vd, hb, vg] = cotes;
  const coin = (a: Droite, b: Droite): Point => { const x = (b.a + b.b * a.a) / (1 - a.b * b.b); return { x, y: a.a + a.b * x }; };
  const r = [coin(hh, vg), coin(hh, vd), coin(hb, vd), coin(hb, vg)];
  return r.every((p) => p.x > -3 && p.y > -3 && p.x < w + 3 && p.y < h + 3) ? r : q;
}

/** Écart d'un coin à l'angle droit (cosinus). */
function biais(q: Point[], i: number): number {
  const p = q[i], a = q[(i + 1) % 4], b = q[(i + 3) % 4];
  const ax = a.x - p.x, ay = a.y - p.y, bx = b.x - p.x, by = b.y - p.y;
  return Math.abs(ax * bx + ay * by) / (Math.hypot(ax, ay) * Math.hypot(bx, by) || 1);
}

/**
 * Resserre un côté posé EN BIAIS dans l'ombre portée (ou le halo d'un spot) :
 * parti du coin de l'œuvre, il finit au bord de l'ombre. Une droite franche,
 * partant du même coin, passe alors plus près de l'œuvre, et le triangle qui les
 * sépare est du mur assombri. Une moulure, elle, garde sa largeur d'un bout à
 * l'autre : on n'y touche pas.
 */
function rognerOmbre(c: Champs, q: Point[], g: Candidat, H: Droite[], V: Droite[]): Point[] {
  const { w, h, rvb } = c, max = 0.09 * Math.sqrt(g.aire * w * h), r = q.map((p) => ({ ...p }));
  const paires: [number, number, boolean, 1 | -1][] = [[0, 1, false, -1], [1, 2, true, 1], [3, 2, false, 1], [0, 3, true, -1]];
  paires.forEach(([i1, i2, vert, sens], k) => {
    const A = r[i1], B = r[i2], u = (p: Point) => (vert ? p.y : p.x), v = (p: Point) => (vert ? p.x : p.y);
    const u0 = Math.max(0, Math.round(u(A))), u1 = Math.min(vert ? h : w, Math.round(u(B))), lim = vert ? w : h;
    if (u1 - u0 < 12) return;
    let mieux: Droite | null = null, appui = 0.8;
    for (const e of vert ? V : H) {
      const e0 = sens * (v(A) - e.a - e.b * u(A)), e1 = sens * (v(B) - e.a - e.b * u(B));
      const petit = Math.min(e0, e1), grand = Math.max(e0, e1);
      if (petit < -2 || petit > 0.3 * grand || grand < 3 || grand > max) continue;
      const s = moy(e.appui, u0, u1);
      if (s < appui) continue;
      const mur = g.mur[k], clair = (mur[0] + mur[1] + mur[2]) / 3 + 1;
      let n = 0, ombre = 0;
      for (let x = u0; x < u1; x++) {
        const t = (x - u(A)) / (u(B) - u(A)), bord = v(A) + t * (v(B) - v(A)), dedans = e.a + e.b * x, ep = sens * (bord - dedans);
        if (ep < 3) continue;
        for (const f of [0.35, 0.65]) {
          const y = Math.min(lim - 1, Math.max(0, Math.round(dedans + sens * ep * f))), i = (vert ? x * w + y : y * w + x) * 3;
          const l = (rvb[i] + rvb[i + 1] + rvb[i + 2]) / 3 + 1, k2 = l / clair;
          const teinte = Math.hypot(rvb[i] / k2 - mur[0], rvb[i + 1] / k2 - mur[1], rvb[i + 2] / k2 - mur[2]) / clair;
          n++; if (teinte < 0.12 && k2 > 0.35 && k2 < 1.25) ombre++;
        }
      }
      if (n < 6 || ombre / n < 0.85) continue;
      mieux = e; appui = s;
    }
    if (!mieux) return;
    // Les deux coins glissent sur la nouvelle droite, le long des côtés voisins.
    const neuf = r.map((p) => ({ ...p }));
    for (const [i, j] of [[i1, vert ? 1 - i1 : 3 - i1], [i2, vert ? 5 - i2 : 3 - i2]]) {
      const p = r[i], o = r[j], du = u(o) - u(p), dv = v(o) - v(p);
      const t = (mieux.a + mieux.b * u(p) - v(p)) / (dv - mieux.b * du);
      if (Math.abs(t) > 0.2) return;
      neuf[i] = { x: p.x + t * (o.x - p.x), y: p.y + t * (o.y - p.y) };
    }
    // Un vrai redressement rend les coins plus droits ; une marge de papier de la
    // teinte du mur (photo sous passe-partout) ferait l'inverse.
    if (biais(neuf, i1) + biais(neuf, i2) > 0.65 * (biais(r, i1) + biais(r, i2))) return;
    r[i1] = neuf[i1]; r[i2] = neuf[i2];
  });
  return r;
}

const u2 = (a: number, b: number) => Math.max(0, Math.round((a + b) / 2));

/** Abscisse, le long de `f`, de son croisement avec `d` (d'orientation opposée). */
const croise = (f: Droite, d: Droite) => (d.a + d.b * f.a) / (1 - d.b * f.b);

/**
 * Une AUTRE œuvre entière, de taille comparable et aux bords aussi francs,
 * est-elle dans le champ ? On ne sait alors pas laquelle est visée.
 */
function rivale(sujet: Candidat, tous: Candidat[]): boolean {
  const b = boite(sujet);
  return tous.some((cd) => cd.aire >= AIRE_RIVALE * sujet.aire && cd.score > sujet.score - RETRAIT_RIVALE
    && cd.f[0] > 0.7 && cd.f[2] > 0.5 && cd.f[14] >= 0.1 && chevauche(boite(cd), b) < 0.1);
}

/** Part de la plus petite des deux boîtes recouverte par l'autre. */
function chevauche(a: number[], b: number[]): number {
  const x = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), y = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (x <= 0 || y <= 0) return 0;
  return (x * y) / Math.min((a[2] - a[0]) * (a[3] - a[1]), (b[2] - b[0]) * (b[3] - b[1]));
}

const boite = ({ q }: Candidat) => [Math.min(q[0].x, q[3].x), Math.min(q[0].y, q[1].y), Math.max(q[1].x, q[2].x), Math.max(q[2].y, q[3].y)];

// ── Texte ou œuvre ? ─────────────────────────────────────────────────────────

const COTE_TEXTE = 960;

/**
 * Vraisemblance (0..1) que l'image soit SURTOUT un texte (cartel, panneau),
 * filtre bon marché avant l'OCR : mieux vaut un faux positif qu'un texte raté.
 *
 * On isole l'encre (écart au fond local), on la découpe en taches, et on mesure
 * quelle part de cette encre se range en LIGNES de caractères de même corps.
 * Un texte y passe presque tout entier ; un tableau, presque pas.
 */
export function scoreTextePixels(img: ImageRGBA): number {
  const { rvb, w, h } = reduire(img, COTE_TEXTE);
  const n = w * h;
  if (w < 24 || h < 24) return 0;
  const g = new Float32Array(n);
  for (let i = 0; i < n; i++) g[i] = rvb[i * 3] * 0.3 + rvb[i * 3 + 1] * 0.59 + rvb[i * 3 + 2] * 0.11;
  // Image intégrale → moyenne locale.
  const W1 = w + 1, som = new Float64Array(W1 * (h + 1));
  for (let y = 0; y < h; y++) {
    let l = 0;
    for (let x = 0; x < w; x++) { l += g[y * w + x]; som[(y + 1) * W1 + x + 1] = som[y * W1 + x + 1] + l; }
  }
  const R = Math.max(8, Math.round(Math.max(w, h) / 40));
  const ecart = new Float32Array(n), hist = new Uint32Array(256);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - R), y1 = Math.min(h, y + R + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - R), x1 = Math.min(w, x + R + 1);
      const m = (som[y1 * W1 + x1] - som[y0 * W1 + x1] - som[y1 * W1 + x0] + som[y0 * W1 + x0]) / ((y1 - y0) * (x1 - x0));
      const e = g[y * w + x] - m;
      ecart[y * w + x] = e;
      hist[Math.min(255, Math.abs(e) | 0)]++;
    }
  }
  // Seuil d'encre : au-dessus du grain, sous le contraste des caractères.
  let cum = 0, p99 = 255;
  while (p99 > 0 && (cum += hist[p99]) < n * 0.01) p99--;
  if (p99 < 10) return 0;
  // Un bord très contrasté (feuille sur table noire) fausse ce repère : on
  // essaie alors aussi un seuil modéré.
  const seuil = Math.max(7, p99 * 0.35), seuils = seuil > 24 ? [seuil, 16] : [seuil];
  let score = 0;
  for (const v of seuils) for (const signe of [-1, 1] as const)
    if (score < 0.9) score = Math.max(score, lignesDeTexte(ecart, w, h, v, signe));
  return score;
}

interface Tache { x0: number; x1: number; y0: number; y1: number; n: number; ligne: number }

function lignesDeTexte(ecart: Float32Array, w: number, h: number, seuil: number, signe: 1 | -1): number {
  const vu = new Uint8Array(w * h), pile = new Int32Array(w * h);
  const taches: Tache[] = [];
  let encre = 0;
  for (let dep = 0; dep < vu.length; dep++) {
    if (vu[dep] || ecart[dep] * signe < seuil) continue;
    let t = 0, q = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
    pile[t++] = dep; vu[dep] = 1;
    while (q < t) {
      const i = pile[q++], x = i % w, y = (i / w) | 0;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0 && !vu[i - 1] && ecart[i - 1] * signe >= seuil) { vu[i - 1] = 1; pile[t++] = i - 1; }
      if (x < w - 1 && !vu[i + 1] && ecart[i + 1] * signe >= seuil) { vu[i + 1] = 1; pile[t++] = i + 1; }
      if (y > 0 && !vu[i - w] && ecart[i - w] * signe >= seuil) { vu[i - w] = 1; pile[t++] = i - w; }
      if (y < h - 1 && !vu[i + w] && ecart[i + w] * signe >= seuil) { vu[i + w] = 1; pile[t++] = i + w; }
    }
    if (t < 5) continue;
    const ht = y1 - y0 + 1, lt = x1 - x0 + 1;
    // Un contour de feuille ou de cadre n'est pas de l'encre.
    if (t > 0.25 * ht * lt || (ht < h * 0.35 && lt < w * 0.5)) encre += t;
    // Corps de caractère plausible ; les mots flous restent soudés (large).
    if (ht >= 4 && ht <= h * 0.12 && lt <= Math.min(w * 0.5, ht * 14) && ht <= lt * 9)
      taches.push({ x0, x1, y0, y1, n: t, ligne: taches.length });
  }
  if (taches.length < 6) return 0;
  // Chaînage de proche en proche vers la droite.
  taches.sort((a, b) => a.x0 - b.x0);
  taches.forEach((t, i) => { t.ligne = i; });
  const racine = (i: number): number => { while (taches[i].ligne !== i) i = taches[i].ligne = taches[taches[i].ligne].ligne; return i; };
  for (let i = 0; i < taches.length; i++) {
    const a = taches[i], ha = a.y1 - a.y0 + 1, ca = (a.y0 + a.y1) / 2;
    for (let j = i + 1; j < taches.length; j++) {
      const b = taches[j];
      if (b.x0 - a.x1 > ha * 1.6 + 2) { if (b.x0 - a.x0 > w * 0.5 + ha * 2) break; continue; }
      const hb = b.y1 - b.y0 + 1;
      if (hb > ha * 2.2 || ha > hb * 2.2) continue;
      if (Math.abs((b.y0 + b.y1) / 2 - ca) > 0.45 * Math.max(ha, hb) || b.x0 < a.x0 + 1) continue;
      taches[racine(j)].ligne = racine(i);
    }
  }
  const lignes = new Map<number, { n: number; nb: number; x0: number; x1: number; h: number }>();
  taches.forEach((t, i) => {
    const r = racine(i), l = lignes.get(r) ?? { n: 0, nb: 0, x0: w, x1: 0, h: 0 };
    l.n += t.n; l.nb++; l.x0 = Math.min(l.x0, t.x0); l.x1 = Math.max(l.x1, t.x1); l.h += t.y1 - t.y0 + 1;
    lignes.set(r, l);
  });
  let rangee = 0, nbL = 0, nbC = 0;
  for (const l of lignes.values()) {
    const corps = l.h / l.nb, long = (l.x1 - l.x0 + 1) / corps;
    if (long < 4 || l.nb < 3) continue;
    rangee += l.n; nbL++; nbC += l.nb;
  }
  const part = rangee / Math.max(1, encre);
  const s = (v: number, a: number, b: number) => Math.min(1, Math.max(0, (v - a) / (b - a)));
  return s(part, 0.25, 0.85) * s(nbL, 0.5, 4) * s(nbC, 8, 30);
}
