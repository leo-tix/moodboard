// Préparation d'une photo de téléphone pour l'OCR (docs/capture-visite.md).
// PUR et isomorphe : des tableaux de pixels, aucun DOM.
//
// Une photo prise en salle cumule ce que Tesseract supporte mal : dégradé
// d'éclairage (spot au-dessus du cartel, ombre du visiteur), texte clair sur
// panneau sombre, texte trop petit. On ramène tout à « noir sur blanc, éclairé
// uniformément, hauteur de lettre confortable ».

export interface ImageGrise {
  data: Uint8Array;
  width: number;
  height: number;
}

/** Zone en pixels. */
export interface Zone { x0: number; y0: number; x1: number; y1: number }

export function versGris(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): ImageGrise {
  const n = width * height;
  const data = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    data[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
  }
  return { data, width, height };
}

const clamp = (v: number, min: number, max: number) => (v < min ? min : v > max ? max : v);

/** Contraste mesuré par tuile de `cote` pixels. */
export interface Tuiles { ecart: Float32Array; gw: number; gh: number; cote: number }

/** Médiane 3×3 : efface les tuiles aberrantes (gros titre, bord de cartel). */
function mediane3(src: Float32Array, gw: number, gh: number): Float32Array {
  const out = new Float32Array(src.length);
  const v: number[] = [];
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      v.length = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < gw && yy < gh) v.push(src[yy * gw + xx]);
        }
      }
      v.sort((a, b) => a - b);
      out[y * gw + x] = v[v.length >> 1];
    }
  }
  return out;
}

/** Amplitude du grain (bruit du capteur) : différence médiane entre voisins. */
function estimerGrain({ data, width: w, height: h }: ImageGrise): number {
  const histo = new Uint32Array(256);
  let n = 0;
  for (let y = 0; y < h; y += 7) {
    for (let x = 1; x < w; x += 3) { histo[Math.abs(data[y * w + x] - data[y * w + x - 1])]++; n++; }
  }
  let c = 0;
  for (let v = 0; v < 256; v++) { c += histo[v]; if (c * 2 >= n) return v; }
  return 0;
}

/**
 * Aplanit l'éclairage et ramène le texte en sombre sur blanc.
 *
 * Le fond est la MÉDIANE locale (le papier occupe toujours plus de surface que
 * l'encre) ; le résultat est l'ÉCART à ce fond, rapporté au contraste du coin
 * d'image. L'écart étant pris en valeur absolue, texte noir sur blanc et texte
 * blanc sur noir donnent la même chose — y compris dans une même photo.
 */
export function aplanir(img: ImageGrise): ImageGrise & { tuiles: Tuiles } {
  const { data, width: w, height: h } = img;
  const cote = Math.max(16, Math.round(Math.max(w, h) / 36));
  const gw = Math.max(1, Math.ceil(w / cote));
  const gh = Math.max(1, Math.ceil(h / cote));
  let fond = new Float32Array(gw * gh);
  const ecart = new Float32Array(gw * gh);
  const histo = new Uint32Array(256);
  for (let ty = 0; ty < gh; ty++) {
    for (let tx = 0; tx < gw; tx++) {
      histo.fill(0);
      let n = 0;
      const xFin = Math.min(w, (tx + 1) * cote), yFin = Math.min(h, (ty + 1) * cote);
      // Un pixel sur deux suffit largement à une médiane.
      for (let y = ty * cote; y < yFin; y += 2) {
        for (let x = tx * cote; x < xFin; x += 2) { histo[data[y * w + x]]++; n++; }
      }
      const rang = (p: number) => {
        let c = 0;
        for (let v = 0; v < 256; v++) { c += histo[v]; if (c >= p * n) return v; }
        return 255;
      };
      const med = rang(0.5);
      fond[ty * gw + tx] = med;
      ecart[ty * gw + tx] = Math.max(med - rang(0.02), rang(0.98) - med);
    }
  }
  fond = mediane3(fond, gw, gh) as Float32Array<ArrayBuffer>;

  // Contraste de référence : le plus fort du voisinage, jamais sous un plancher
  // (sinon le grain d'un mur vide serait amplifié en faux caractères).
  const tri = Float32Array.from(ecart).sort();
  const grain = estimerGrain(img);
  const plancher = Math.max(18, grain * 6, tri[Math.floor((tri.length - 1) * 0.95)] * 0.35);
  const contraste = new Float32Array(gw * gh);
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      let m = plancher;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < gw && yy < gh) m = Math.max(m, ecart[yy * gw + xx]);
        }
      }
      contraste[y * gw + x] = m;
    }
  }

  // Interpolation bilinéaire des grilles : pas de marche visible entre tuiles.
  const out = new Uint8Array(w * h);
  const gx0 = new Uint16Array(w), gx1 = new Uint16Array(w), fx = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    const g = clamp((x + 0.5) / cote - 0.5, 0, gw - 1);
    gx0[x] = Math.floor(g); gx1[x] = Math.min(gw - 1, gx0[x] + 1); fx[x] = g - gx0[x];
  }
  for (let y = 0; y < h; y++) {
    const g = clamp((y + 0.5) / cote - 0.5, 0, gh - 1);
    const l0 = Math.floor(g), l1 = Math.min(gh - 1, l0 + 1), fy = g - l0;
    const a = l0 * gw, b = l1 * gw;
    for (let x = 0; x < w; x++) {
      const p = gx0[x], q = gx1[x], f = fx[x];
      const bg = (fond[a + p] * (1 - f) + fond[a + q] * f) * (1 - fy) + (fond[b + p] * (1 - f) + fond[b + q] * f) * fy;
      const co = (contraste[a + p] * (1 - f) + contraste[a + q] * f) * (1 - fy) + (contraste[b + p] * (1 - f) + contraste[b + q] * f) * fy;
      // Zone morte proportionnelle au grain : le papier reste blanc.
      const e = (Math.abs(data[y * w + x] - bg) - grain) / (co - grain);
      out[y * w + x] = e >= 1 ? 0 : e <= 0 ? 255 : 255 - Math.round(255 * e);
    }
  }
  return { data: out, width: w, height: h, tuiles: { ecart, gw, gh, cote } };
}

interface Lettre extends Zone { h: number; /** voisine de droite */ d: Lettre | null; /** a une voisine à gauche */ g: boolean }

const englober = (z: Zone[]): Zone => ({
  x0: Math.min(...z.map((e) => e.x0)), y0: Math.min(...z.map((e) => e.y0)),
  x1: Math.max(...z.map((e) => e.x1)), y1: Math.max(...z.map((e) => e.y1)),
});

/** Pente des lignes de texte, qui varie avec la hauteur quand la photo est prise de biais. */
export interface Pente { a: number; b: number; xc: number }

export interface MesureTexte {
  /** Hauteur médiane des petites lettres (≈ x-height), en pixels. */
  hauteur: number;
  /** Nombre de lettres probables, rangées en lignes. */
  lettres: number;
  /** Nombre de suites d'au moins 5 lettres alignées. */
  lignes: number;
  pente: Pente;
  /** Rectangle englobant le texte UNE FOIS LES LIGNES REMISES À L'HORIZONTALE. */
  zone: Zone;
  /** Boîtes des lettres, dans le même repère redressé. */
  boites: Zone[];
  /** Boîte de chaque rangée d'au moins 4 lettres, même repère. */
  rangees: Zone[];
  /** Dessins à effacer, même repère. */
  pictos: Zone[];
}

const LETTRES_MIN = 6;

/**
 * Repère les taches qui ressemblent à des lettres dans une image APLANIE et en
 * mesure la taille. Sert à choisir l'agrandissement et à écarter le décor
 * (mur, cadre, bord de table) avant l'OCR. null = rien qui ressemble à du texte.
 */
export function mesurerTexte(img: ImageGrise, seuil = 140): MesureTexte | null {
  const { data, width: w, height: h } = img;
  // Union-find sur les segments horizontaux : une passe, mémoire proportionnelle
  // au nombre de segments et non au nombre de pixels.
  const parent: number[] = [];
  const bx0: number[] = [], by0: number[] = [], bx1: number[] = [], by1: number[] = [], aire: number[] = [];
  const racine = (i: number) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  let prec: number[] = []; // triplets début, fin, étiquette
  for (let y = 0; y < h; y++) {
    const cour: number[] = [];
    let k = 0;
    const base = y * w;
    for (let x = 0; x < w; x++) {
      if (data[base + x] >= seuil) continue;
      const x0 = x;
      while (x < w && data[base + x] < seuil) x++;
      let id = -1;
      while (k < prec.length && prec[k + 1] < x0) k += 3;
      for (let j = k; j < prec.length && prec[j] <= x; j += 3) {
        const r = racine(prec[j + 2]);
        if (id === -1) id = r;
        else if (r !== id) {
          parent[r] = id;
          bx0[id] = Math.min(bx0[id], bx0[r]); bx1[id] = Math.max(bx1[id], bx1[r]);
          by0[id] = Math.min(by0[id], by0[r]); by1[id] = Math.max(by1[id], by1[r]);
          aire[id] += aire[r];
        }
      }
      if (id === -1) {
        id = parent.length;
        parent.push(id); bx0.push(x0); bx1.push(x); by0.push(y); by1.push(y + 1); aire.push(x - x0);
      } else {
        bx0[id] = Math.min(bx0[id], x0); bx1[id] = Math.max(bx1[id], x);
        by1[id] = y + 1; aire[id] += x - x0;
      }
      cour.push(x0, x, id);
    }
    prec = cour;
  }

  const hMax = Math.min(w, h) * 0.12;
  const l: Lettre[] = [];
  const blocs: Zone[] = [];
  for (let i = 0; i < parent.length; i++) {
    if (parent[i] !== i) continue;
    const bw = bx1[i] - bx0[i], bh = by1[i] - by0[i];
    if (bh > 12 && bw > bh * 1.15 && aire[i] > bw * bh * 0.5) blocs.push({ x0: bx0[i], y0: by0[i], x1: bx1[i], y1: by1[i] });
    if (bh < 5 || bh > hMax || bw < 2 || bw > bh * 6 || bh > bw * 12) continue;
    const plein = aire[i] / (bw * bh);
    if (plein < 0.15 || plein > 0.95 && bw > bh * 0.5) continue;
    l.push({ x0: bx0[i], y0: by0[i], x1: bx1[i], y1: by1[i], h: bh, d: null, g: false });
  }
  if (l.length < LETTRES_MIN) return null;

  // Une lettre a des voisines : même taille à peu près, même ligne, tout près.
  // On chaîne chacune à sa plus proche voisine de droite → des lignes.
  l.sort((a, b) => a.x0 - b.x0);
  for (let i = 0; i < l.length; i++) {
    const a = l[i];
    let meilleure: Lettre | null = null, dMin = Infinity;
    for (let j = i + 1; j < l.length; j++) {
      const b = l[j];
      if (b.x0 > a.x1 + a.h * 2.5) break;
      if (b.h > a.h * 2.4 || a.h > b.h * 2.4 || b.x1 <= a.x1) continue;
      if (Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) < Math.min(a.h, b.h) * 0.45) continue;
      const d = Math.max(0, b.x0 - a.x1) + Math.abs(b.y1 - a.y1);
      if (d < dMin) { dMin = d; meilleure = b; }
    }
    if (meilleure && !meilleure.g) { a.d = meilleure; meilleure.g = true; }
  }
  let chaines: Lettre[][] = [];
  for (const a of l) {
    if (a.g) continue;
    const c: Lettre[] = [];
    for (let x: Lettre | null = a; x; x = x.d) c.push(x);
    if (c.length >= 3) chaines.push(c);
  }
  const toutes = chaines.flat().map((g) => g.h).sort((a, b) => a - b);
  const courante = toutes[toutes.length >> 1] ?? 0;
  // Pictogrammes : masse pleine, plus large que haute, bien plus grande que le
  // texte courant et sans voisine de même taille (un titre en a). Lus, ils
  // deviendraient des mots au début du paragraphe d'à côté.
  const dessins = blocs.filter((b) => {
    const bh = b.y1 - b.y0;
    if (bh < courante * 1.8 || bh > courante * 8) return false;
    return !l.some((g) => g.h > bh * 0.6 && g.h < bh * 1.7 && (g.x0 !== b.x0 || g.y0 !== b.y0)
      && Math.max(b.x0 - g.x1, g.x0 - b.x1) < bh && Math.min(b.y1, g.y1) - Math.max(b.y0, g.y0) > bh * 0.5);
  });
  const estDessin = new Set(dessins.map((b) => `${b.x0},${b.y0}`));
  chaines = chaines.map((c) => c.filter((g) => !estDessin.has(`${g.x0},${g.y0}`))).filter((c) => c.length >= 3);
  const pente = estimerPente(chaines, w, h);
  // Vers le repère redressé (inverse de la transformation appliquée par `extraireTexte`).
  const redresse = (x: number, y: number) => (y - pente.a * (x - pente.xc)) / (1 + pente.b * (x - pente.xc));
  const vraies = chaines.filter((c) => alignee(c, redresse));
  const gardees = vraies.flat();
  if (gardees.length < LETTRES_MIN) return null;
  const hs = gardees.map((g) => g.h).sort((a, b) => a - b);
  const hauteur = hs[Math.floor(hs.length * 0.4)];

  const droite = (g: Zone): Zone => {
    const xm = (g.x0 + g.x1) / 2;
    return { x0: g.x0, x1: g.x1, y0: redresse(xm, g.y0), y1: redresse(xm, g.y1) };
  };
  const boites = gardees.map(droite);
  const rangees = vraies.filter((c) => c.length >= 4).map((c) => englober(c.map(droite)));
  const pictos = dessins.map(droite);
  const m = hauteur * 2;
  return {
    hauteur,
    lettres: gardees.length,
    lignes: vraies.filter((c) => c.length >= 5).length,
    pente,
    boites,
    rangees,
    pictos,
    zone: {
      x0: Math.max(0, Math.floor(Math.min(...boites.map((g) => g.x0)) - m)),
      y0: Math.floor(Math.min(...boites.map((g) => g.y0)) - m),
      x1: Math.min(w, Math.ceil(Math.max(...boites.map((g) => g.x1)) + m)),
      y1: Math.ceil(Math.max(...boites.map((g) => g.y1)) + m),
    },
  };
}

/** De vraies lettres reposent sur une même ligne ; des taches de peinture, non. */
function alignee(c: Lettre[], redresse: (x: number, y: number) => number): boolean {
  const bas = c.map((g) => redresse((g.x0 + g.x1) / 2, g.y1));
  const h = c.map((g) => g.h).sort((a, b) => a - b)[c.length >> 1];
  let mieux = 0;
  for (const b of bas) mieux = Math.max(mieux, bas.filter((e) => Math.abs(e - b) < Math.max(1.5, h * 0.12)).length);
  return mieux >= Math.max(3, c.length * 0.45);
}

/**
 * Pente des lignes : droite ajustée sur le bas des lettres de chaque ligne,
 * puis évolution linéaire de cette pente du haut vers le bas de l'image (des
 * horizontales vues de biais convergent). Bien plus fiable que de laisser le
 * moteur chercher un angle unique.
 */
function estimerPente(chaines: Lettre[][], w: number, h: number): Pente {
  const xc = w / 2;
  const mesures: { y: number; s: number; p: number }[] = [];
  for (const c of chaines) {
    if (c.length < 6) continue;
    let pts = c.map((g) => ({ x: (g.x0 + g.x1) / 2, y: g.y1 }));
    let s = 0, y0 = 0;
    for (let tour = 0; tour < 3; tour++) {
      const n = pts.length;
      const mx = pts.reduce((t, p) => t + p.x, 0) / n, my = pts.reduce((t, p) => t + p.y, 0) / n;
      let sxy = 0, sxx = 0;
      for (const p of pts) { sxy += (p.x - mx) * (p.y - my); sxx += (p.x - mx) ** 2; }
      if (!sxx) break;
      s = sxy / sxx; y0 = my + s * (xc - mx);
      // Jambages (p, g, q, virgules) écartés : ils tirent la ligne vers le bas.
      const reste = pts.filter((p) => Math.abs(p.y - (y0 + s * (p.x - xc))) < c[0].h * (tour ? 0.15 : 0.3));
      if (reste.length < 5) break;
      pts = reste;
    }
    const long = pts[pts.length - 1].x - pts[0].x;
    if (Math.abs(s) < 0.4 && long > 0) mesures.push({ y: y0, s, p: long });
  }
  if (!mesures.length) return { a: 0, b: 0, xc };
  const mediane = (v: { v: number; p: number }[]) => {
    v.sort((a, b) => a.v - b.v);
    const tot = v.reduce((t, e) => t + e.p, 0);
    let c = 0;
    for (const e of v) { c += e.p; if (c * 2 >= tot) return e.v; }
    return 0;
  };
  // Médianes pondérées (Theil-Sen) : insensibles aux fausses lignes.
  const paires: { v: number; p: number }[] = [];
  for (let i = 0; i < mesures.length; i++) {
    for (let j = i + 1; j < mesures.length; j++) {
      const dy = mesures[j].y - mesures[i].y;
      if (Math.abs(dy) > h * 0.08) paires.push({ v: (mesures[j].s - mesures[i].s) / dy, p: Math.abs(dy) * Math.min(mesures[i].p, mesures[j].p) });
    }
  }
  const b = paires.length >= 3 ? clamp(mediane(paires), -0.5 / w, 0.5 / w) : 0;
  const a = mediane(mesures.map((m) => ({ v: m.s - b * m.y, p: m.p })));
  return { a, b, xc };
}

/** Hauteur de petite lettre visée : en dessous Tesseract confond, au-dessus il ralentit. */
export const HAUTEUR_CIBLE = 22;
/** Plafond de l'image confiée au moteur (≈ 1 octet par pixel, ×~10 dans le moteur). */
export const PIXELS_MAX = 5_000_000;

/** Échelle à appliquer à la zone de texte. 1 si l'image convient déjà. */
export function echelleOcr(hauteur: number, w: number, h: number): number {
  const e = clamp(HAUTEUR_CIBLE / hauteur, 0.5, 3);
  const max = Math.sqrt(PIXELS_MAX / (w * h));
  const voulue = e > 0.8 && e < 1.25 ? 1 : e;
  return Math.min(voulue, max);
}

/**
 * Extrait la zone de texte : lignes remises à l'horizontale, à la bonne échelle,
 * et tout ce qui n'est pas voisin d'une lettre effacé (bord du cartel, mur,
 * tableau d'à côté) — c'est ce décor qui fait inventer des mots au moteur.
 */
export function extraireTexte(img: ImageGrise, mesure: MesureTexte, echelle: number): ImageGrise {
  const { data, width: w, height: h } = img;
  const { zone, pente, boites, pictos, hauteur } = mesure;
  const ow = Math.max(1, Math.round((zone.x1 - zone.x0) * echelle));
  const oh = Math.max(1, Math.round((zone.y1 - zone.y0) * echelle));
  const out = new Uint8Array(ow * oh).fill(255);

  // Masque grossier : une case ≈ une demi-lettre.
  const c = Math.max(4, Math.round(hauteur * echelle * 0.5));
  const mw = Math.ceil(ow / c), mh = Math.ceil(oh / c);
  const masque = new Uint8Array(mw * mh);
  for (const b of boites) {
    const bh = Math.max(hauteur, b.y1 - b.y0);
    const X0 = clamp(Math.floor((b.x0 - zone.x0 - bh * 4) * echelle / c), 0, mw - 1), X1 = clamp(Math.floor((b.x1 - zone.x0 + bh * 7) * echelle / c), 0, mw - 1);
    const Y0 = clamp(Math.floor((b.y0 - zone.y0 - bh * 0.9) * echelle / c), 0, mh - 1), Y1 = clamp(Math.floor((b.y1 - zone.y0 + bh * 0.7) * echelle / c), 0, mh - 1);
    for (let y = Y0; y <= Y1; y++) masque.fill(1, y * mw + X0, y * mw + X1 + 1);
  }

  for (const b of pictos) {
    const X0 = clamp(Math.floor((b.x0 - zone.x0) * echelle / c), 0, mw), X1 = clamp(Math.ceil((b.x1 - zone.x0) * echelle / c), 0, mw);
    const Y0 = clamp(Math.floor((b.y0 - zone.y0) * echelle / c), 0, mh), Y1 = clamp(Math.ceil((b.y1 - zone.y0) * echelle / c), 0, mh);
    for (let y = Y0; y < Y1; y++) masque.fill(0, y * mw + X0, y * mw + X1);
  }

  // Une réduction moyenne plusieurs échantillons pour ne pas créneler les traits.
  const k = echelle < 0.75 ? 2 : 1;
  const inv = 1 / echelle;
  for (let y = 0; y < oh; y++) {
    const lm = Math.floor(y / c) * mw;
    for (let x = 0; x < ow; x++) {
      if (!masque[lm + Math.floor(x / c)]) continue;
      let s = 0;
      for (let j = 0; j < k; j++) {
        const Y = zone.y0 + (y + (j + 0.5) / k) * inv;
        for (let i = 0; i < k; i++) {
          const X = zone.x0 + (x + (i + 0.5) / k) * inv;
          const sy = Y + (pente.a + pente.b * Y) * (X - pente.xc) - 0.5, sx = X - 0.5;
          if (sy < 0 || sy > h - 1 || sx < 0 || sx > w - 1) { s += 255; continue; }
          const y0 = Math.floor(sy), x0 = Math.floor(sx), fy = sy - y0, fx = sx - x0;
          const p = y0 * w + x0, q = y0 + 1 < h ? p + w : p, d = x0 + 1 < w ? 1 : 0;
          s += (data[p] * (1 - fx) + data[p + d] * fx) * (1 - fy) + (data[q] * (1 - fx) + data[q + d] * fx) * fy;
        }
      }
      out[y * ow + x] = Math.round(s / (k * k));
    }
  }
  return { data: out, width: ow, height: oh };
}

/** Morceau d'image, réduit au besoin par moyenne de surface. */
export function rogner(img: ImageGrise, z: Zone, echelle = 1): ImageGrise {
  const zw = z.x1 - z.x0, zh = z.y1 - z.y0;
  const w = Math.max(1, Math.round(zw * echelle)), h = Math.max(1, Math.round(zh * echelle));
  const data = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const ya = z.y0 + Math.floor(y * zh / h), yb = Math.max(ya + 1, z.y0 + Math.floor((y + 1) * zh / h));
    for (let x = 0; x < w; x++) {
      const xa = z.x0 + Math.floor(x * zw / w), xb = Math.max(xa + 1, z.x0 + Math.floor((x + 1) * zw / w));
      let s = 0;
      for (let j = ya; j < yb; j++) for (let i = xa; i < xb; i++) s += img.data[j * img.width + i];
      data[y * w + x] = s / ((yb - ya) * (xb - xa));
    }
  }
  return { data, width: w, height: h };
}

/** PGM binaire : lu tel quel par le moteur, sans compression à payer. */
export function versPgm(img: ImageGrise): Uint8Array {
  const tete = new TextEncoder().encode(`P5\n${img.width} ${img.height}\n255\n`);
  const out = new Uint8Array(tete.length + img.data.length);
  out.set(tete); out.set(img.data, tete.length);
  return out;
}

export interface ImagePreparee {
  /** Image prête pour le moteur (PGM). */
  pgm: Uint8Array;
  width: number;
  height: number;
  /** Nombre de pixels de la photo d'origine. */
  surface: number;
  /** Pixels de cette image par pixel de photo. */
  echelle: number;
  /** Rangées de lettres repérées, en pixels de cette image. */
  rangees: Zone[];
  lettres: number;
  lignes: number;
  /** Part de la photo occupée par le texte (0..1). */
  couverture: number;
  /** Part de la photo occupée par autre chose que du texte ou un fond uni (0..1). */
  decor: number;
}

/** Chaîne complète : photo → image prête pour l'OCR, ou null si aucun texte visible. */
export function preparerImage(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): ImagePreparee | null {
  const plate = aplanir(versGris(rgba, width, height));
  const mesure = mesurerTexte(plate);
  if (!mesure) return null;
  const { zone } = mesure;
  const echelle = echelleOcr(mesure.hauteur, zone.x1 - zone.x0, zone.y1 - zone.y0);
  const prete = extraireTexte(plate, mesure, echelle);

  const { ecart, gw, gh, cote } = plate.tuiles;
  const texte = new Uint8Array(gw * gh);
  const contrastes: number[] = [];
  for (const b of mesure.boites) {
    // Repère d'origine : on refait le chemin inverse du redressement.
    const xm = (b.x0 + b.x1) / 2, ym = (b.y0 + b.y1) / 2;
    const yo = ym + (mesure.pente.a + mesure.pente.b * ym) * (xm - mesure.pente.xc);
    const tx = clamp(Math.floor(xm / cote), 0, gw - 1), ty = clamp(Math.floor(yo / cote), 0, gh - 1);
    contrastes.push(ecart[ty * gw + tx]);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const xx = tx + dx, yy = ty + dy;
        if (xx >= 0 && yy >= 0 && xx < gw && yy < gh) texte[yy * gw + xx] = 1;
      }
    }
  }
  contrastes.sort((a, b) => a - b);
  const seuil = Math.max(22, contrastes[contrastes.length >> 1] * 0.3);
  let nt = 0, nd = 0;
  for (let i = 0; i < texte.length; i++) {
    if (texte[i]) nt++;
    else if (ecart[i] > seuil) nd++;
  }
  return {
    pgm: versPgm(prete), width: prete.width, height: prete.height,
    surface: width * height, echelle,
    rangees: mesure.rangees.map((r) => ({
      x0: (r.x0 - zone.x0) * echelle, x1: (r.x1 - zone.x0) * echelle,
      y0: (r.y0 - zone.y0) * echelle, y1: (r.y1 - zone.y0) * echelle,
    })),
    lettres: mesure.lettres, lignes: mesure.lignes,
    couverture: nt / texte.length, decor: nd / texte.length,
  };
}
