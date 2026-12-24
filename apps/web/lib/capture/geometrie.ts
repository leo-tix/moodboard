// Géométrie du recadrage : quadrilatère → rectangle (docs/capture-visite.md).
// Isomorphe et PUR (client, worker, serveur sur tampon sharp brut).
import type { Cadre, Point } from "./types";

export interface ImagePixels {
  data: Uint8Array | Uint8ClampedArray;
  width: number;
  height: number;
  channels: 3 | 4;
}

/** Image entière. */
export const CADRE_PLEIN: Cadre = [
  { x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 },
];

/** Surface minimale d'un cadre, en fraction de l'image. */
const AIRE_MIN = 0.004;
/** Plus petit côté admis, en fraction de l'image. */
const COTE_MIN = 0.02;
/** Focale par défaut d'un téléphone (équiv. 26 mm), rapportée au grand côté. */
const FOCALE_TYPE = 0.75;

const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** Aire signée (positive dans le sens haut-gauche → haut-droit → bas-droit → bas-gauche). */
export function aireCadre(c: readonly Point[]): number {
  let s = 0;
  for (let i = 0; i < c.length; i++) {
    const p = c[i], q = c[(i + 1) % c.length];
    s += p.x * q.y - q.x * p.y;
  }
  return s / 2;
}

/**
 * Cadre exploitable : dans l'image, convexe, coins dans l'ordre du contrat,
 * ni minuscule ni dégénéré (coin presque plat ou presque replié).
 */
export function cadreValide(cadre: Cadre): boolean {
  if (!Array.isArray(cadre) || cadre.length !== 4) return false;
  for (const p of cadre) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
    if (p.x < -1e-6 || p.x > 1 + 1e-6 || p.y < -1e-6 || p.y > 1 + 1e-6) return false;
  }
  if (aireCadre(cadre) < AIRE_MIN) return false;
  for (let i = 0; i < 4; i++) {
    const a = cadre[(i + 3) % 4], b = cadre[i], c = cadre[(i + 1) % 4];
    const l1 = dist(a, b), l2 = dist(b, c);
    if (l2 < COTE_MIN) return false;
    // Même signe partout = convexe ; sinus borné = pas de coin écrasé.
    const sin = ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)) / (l1 * l2);
    if (sin < 0.17) return false;
  }
  // Ordre : le premier coin est bien en haut à gauche, pas un cadre tourné.
  const [hg, hd, bd, bg] = cadre;
  return hg.x + bg.x < hd.x + bd.x && hg.y + hd.y < bg.y + bd.y;
}

// ── Homographie ──────────────────────────────────────────────────────────────

/** Homographie carré unité → quadrilatère : [a,b,c,d,e,f,g,h] (h33 = 1). */
export function homographieCarre(q: readonly Point[]): number[] {
  const [p0, p1, p2, p3] = q;
  const sx = p0.x - p1.x + p2.x - p3.x, sy = p0.y - p1.y + p2.y - p3.y;
  const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, dy1 = p1.y - p2.y, dy2 = p3.y - p2.y;
  const det = dx1 * dy2 - dx2 * dy1 || 1e-12;
  const g = (sx * dy2 - dx2 * sy) / det, h = (dx1 * sy - sx * dy1) / det;
  return [
    p1.x - p0.x + g * p1.x, p3.x - p0.x + h * p3.x, p0.x,
    p1.y - p0.y + g * p1.y, p3.y - p0.y + h * p3.y, p0.y,
    g, h,
  ];
}

/**
 * Rapport largeur/hauteur RÉEL de l'œuvre, déduit de la perspective.
 *
 * Avec H = K·[λr1 μr2 t], les deux colonnes ramenées dans le repère de la
 * caméra sont les côtés de l'œuvre : leur rapport de normes est le format
 * cherché, mais il dépend de la focale. Celle-ci n'est mesurable (r1 ⟂ r2) que
 * si l'œuvre fuit dans les DEUX directions ; de face ou en simple plongée, la
 * formule fermée explose. On cherche donc la focale qui rend les côtés
 * perpendiculaires tout en restant proche de celle d'un téléphone : l'a priori
 * domine quand la perspective ne dit rien, la mesure quand elle parle.
 */
export function rapportReel(cadre: Cadre, w: number, h: number): number {
  const gc = Math.max(w, h);
  // Centré sur le point principal, en unités de grand côté.
  const q = cadre.map((p) => ({ x: ((p.x - 0.5) * w) / gc, y: ((p.y - 0.5) * h) / gc }));
  const moyen = (dist(q[0], q[1]) + dist(q[3], q[2])) / Math.max(1e-9, dist(q[0], q[3]) + dist(q[1], q[2]));
  const m = homographieCarre(q);
  const [a, b, , d, e, , g, k] = m;
  let mieux = Infinity, focale = FOCALE_TYPE;
  for (let i = -24; i <= 24; i++) {
    const f = FOCALE_TYPE * Math.exp(i * 0.05);
    const n1 = Math.hypot(a / f, d / f, g), n2 = Math.hypot(b / f, e / f, k);
    const cos = ((a * b + d * e) / (f * f) + g * k) / (n1 * n2);
    const cout = (cos / 0.02) ** 2 + ((i * 0.05) / 0.35) ** 2;
    if (cout < mieux) { mieux = cout; focale = f; }
  }
  const r = Math.hypot(a / focale, d / focale, g) / Math.hypot(b / focale, e / focale, k);
  // Garde-fou : une perspective aberrante (coins mal posés à la main) ne doit
  // pas étirer l'image au-delà du plausible.
  if (!Number.isFinite(r) || r <= 0 || r / moyen > 2.2 || moyen / r > 2.2) return moyen;
  return r;
}

/** Dimensions naturelles (sans agrandir) de l'image redressée. */
export function dimensionsRedressees(
  cadre: Cadre, w: number, h: number, maxDim = Infinity,
): { width: number; height: number } {
  const px = cadre.map((p) => ({ x: p.x * w, y: p.y * h }));
  let L = Math.max(dist(px[0], px[1]), dist(px[3], px[2]));
  let H = Math.max(dist(px[0], px[3]), dist(px[1], px[2]));
  const r = rapportReel(cadre, w, h);
  // On étire le côté raccourci par la fuite, on ne sacrifie jamais de détail.
  if (r > L / H) L = H * r; else H = L / r;
  const k = Math.min(1, maxDim / Math.max(L, H));
  return { width: Math.max(1, Math.round(L * k)), height: Math.max(1, Math.round(H * k)) };
}

// ── Rééchantillonnage ────────────────────────────────────────────────────────

/** Réduction par moyenne de blocs entiers n×n. */
function reduireEntier(src: ImagePixels, n: number): ImagePixels {
  const { data, width, height, channels: c } = src;
  const w = Math.max(1, Math.floor(width / n)), h = Math.max(1, Math.floor(height / n));
  const out = new Uint8ClampedArray(w * h * c);
  const inv = 1 / (n * n);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let k = 0; k < c; k++) {
        let s = 0;
        for (let j = 0; j < n; j++) {
          let i = ((y * n + j) * width + x * n) * c + k;
          for (let l = 0; l < n; l++, i += c) s += data[i];
        }
        out[(y * w + x) * c + k] = s * inv;
      }
    }
  }
  return { data: out, width: w, height: h, channels: c };
}

/**
 * Redresse le quadrilatère en rectangle. Bilinéaire ; en réduction, moyenne de
 * blocs puis suréchantillonnage 2×2, pour ne jamais moirer une toile ou un
 * texte. Jamais d'agrandissement.
 */
export function redresserPixels(
  src: ImagePixels, cadre: Cadre, opts: { maxDim?: number } = {},
): { data: Uint8ClampedArray; width: number; height: number; channels: 3 | 4 } {
  const nat = dimensionsRedressees(cadre, src.width, src.height);
  const { width: W, height: H } = dimensionsRedressees(cadre, src.width, src.height, opts.maxDim ?? Infinity);
  const facteur = Math.max(nat.width / W, nat.height / H);
  const n = Math.max(1, Math.floor(facteur + 0.02));
  const s = n > 1 ? reduireEntier(src, n) : src;
  // Le bloc réduit ignore le reliquat (< n px) du bord : échelle exacte en 1/n.
  const ex = src.width / n, ey = src.height / n;
  const q = cadre.map((p) => ({ x: p.x * ex, y: p.y * ey }));
  const sous = facteur / n > 1.2 ? 2 : 1;
  const { data, width: sw, height: sh, channels: c } = s;
  const [a, b, tx, d, e, ty, g, k] = homographieCarre(q);
  const out = new Uint8ClampedArray(W * H * c);
  const acc = [0, 0, 0, 0];
  const poids = 1 / (sous * sous);
  const maxX = sw - 1, maxY = sh - 1, pas = sw * c;

  for (let y = 0; y < H; y++) {
    let o = y * W * c;
    for (let x = 0; x < W; x++) {
      acc[0] = acc[1] = acc[2] = acc[3] = 0;
      for (let j = 0; j < sous; j++) {
        const v = (y + (j + 0.5) / sous) / H;
        for (let i = 0; i < sous; i++) {
          const u = (x + (i + 0.5) / sous) / W;
          const z = 1 / (g * u + k * v + 1);
          let fx = (a * u + b * v + tx) * z - 0.5, fy = (d * u + e * v + ty) * z - 0.5;
          fx = fx < 0 ? 0 : fx > maxX ? maxX : fx;
          fy = fy < 0 ? 0 : fy > maxY ? maxY : fy;
          const ix = fx | 0, iy = fy | 0;
          const dx = fx - ix, dy = fy - iy;
          const p0 = iy * pas + ix * c;
          const p1 = ix < maxX ? p0 + c : p0;
          const p2 = iy < maxY ? p0 + pas : p0;
          const p3 = p2 + (p1 - p0);
          const w3 = dx * dy, w2 = dy - w3, w1 = dx - w3, w0 = 1 - dx - w2;
          acc[0] += data[p0] * w0 + data[p1] * w1 + data[p2] * w2 + data[p3] * w3;
          acc[1] += data[p0 + 1] * w0 + data[p1 + 1] * w1 + data[p2 + 1] * w2 + data[p3 + 1] * w3;
          acc[2] += data[p0 + 2] * w0 + data[p1 + 2] * w1 + data[p2 + 2] * w2 + data[p3 + 2] * w3;
          if (c === 4) acc[3] += data[p0 + 3] * w0 + data[p1 + 3] * w1 + data[p2 + 3] * w2 + data[p3 + 3] * w3;
        }
      }
      // Uint8ClampedArray arrondit lui-même.
      out[o++] = acc[0] * poids;
      out[o++] = acc[1] * poids;
      out[o++] = acc[2] * poids;
      if (c === 4) out[o++] = acc[3] * poids;
    }
  }
  return { data: out, width: W, height: H, channels: c };
}
