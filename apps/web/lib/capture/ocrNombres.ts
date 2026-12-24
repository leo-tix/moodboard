// Relecture des nombres à 4 chiffres — dans un cartel, des dates. PUR.
//
// Une lettre mal lue se devine au mot ; un chiffre faux ne se voit pas, et le
// moteur en est aussi sûr que d'un vrai (« 1975 » pour 1973, confiance 99). Chaque
// nombre est donc relu seul, déformé de plusieurs façons, et la confusion la plus
// fréquente (3/5) est tranchée sur le dessin du chiffre. Sans accord, on le DIT.
import { rogner, versPgm, type ImageGrise, type ImagePreparee, type Zone } from "./ocrImage";
import type { BlocBrut, Lecteur, MotBrut } from "./ocrLignes";

/**
 * Marque posée DEVANT un nombre douteux dans les textes intermédiaires. C'est un
 * blanc (espace tabulaire, que le moteur ne produit jamais) : l'analyse du
 * cartel, qui raisonne sur « ,\s*1973$ » ou « (1973 », n'y voit que du feu.
 */
export const DOUTE = "\u2007";
/** Ce que lit l'utilisateur : « 1973 ? », « 1920s ? ». */
export const montrerDoutes = (s: string) => s.replace(/\u2007(\d{4}s?)/g, "$1\u00a0?").replace(/\u2007/g, "");

const RE_NOMBRE = /(?<!\d)\d{4}(?!\d)/g;
const aUnNombre = (t: string) => /(?<!\d)\d{4}(?!\d)/.test(t);
/** Hauteur de chiffre, en pixels de la photo, sous laquelle un 3 et un 5 se confondent. */
const HAUTEUR_SURE = 13;
/** Au-delà, ce n'est plus une chronologie mais un tableau de chiffres : on borne le temps. */
const MAX_NOMBRES = 40;

// Étirer en largeur rend leur dessin aux chiffres vus de biais ; le flou léger
// efface les arêtes du redressement.
const VARIANTES = [
  { kx: 1.3, ky: 1, flou: false },
  { kx: 1.28, ky: 0.8, flou: true },
  { kx: 1.04, ky: 0.8, flou: true },
];
/** Seulement si les premières ne suffisent pas à s'accorder. */
const RENFORTS = [
  { kx: 1.95, ky: 1.5, flou: false },
  { kx: 1.6, ky: 1, flou: false },
];

/** Agrandit ou étire (interpolation bilinéaire), marge blanche autour. */
export function etirer(img: ImageGrise, kx: number, ky: number, flou: boolean, marge = 12): ImageGrise {
  const w = Math.max(1, Math.round(img.width * kx)), h = Math.max(1, Math.round(img.height * ky));
  const W = w + 2 * marge, H = h + 2 * marge;
  let data = new Uint8Array(W * H).fill(255);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(img.height - 1, Math.max(0, (y + 0.5) / ky - 0.5)), y0 = Math.floor(sy), y1 = Math.min(img.height - 1, y0 + 1), fy = sy - y0;
    for (let x = 0; x < w; x++) {
      const sx = Math.min(img.width - 1, Math.max(0, (x + 0.5) / kx - 0.5)), x0 = Math.floor(sx), x1 = Math.min(img.width - 1, x0 + 1), fx = sx - x0;
      const p = (j: number, i: number) => img.data[j * img.width + i];
      data[(y + marge) * W + x + marge] = (p(y0, x0) * (1 - fx) + p(y0, x1) * fx) * (1 - fy) + (p(y1, x0) * (1 - fx) + p(y1, x1) * fx) * fy;
    }
  }
  if (flou) {
    // Gaussienne 5 points (écart-type ≈ 1), une passe par axe.
    for (const pas of [1, W]) {
      const s = data;
      data = s.slice();
      for (let i = 2 * W; i < W * (H - 2); i++) {
        data[i] = (s[i - 2 * pas] + s[i + 2 * pas] + 4 * (s[i - pas] + s[i + pas]) + 6 * s[i]) / 16;
      }
    }
  }
  return { data, width: W, height: H };
}

/** Taches d'encre de la découpe, une par caractère ; null si le compte n'y est pas. */
function caracteres(img: ImageGrise, attendus: number): Zone[] | null {
  const { data, width: w, height: h } = img;
  // Seuil de plus en plus sévère : des chiffres qui se touchent finissent par se séparer.
  for (const seuil of [150, 120, 90, 60]) {
    const vu = new Uint8Array(w * h), taches: Zone[] = [];
    for (let i = 0; i < w * h; i++) {
      if (vu[i] || data[i] >= seuil) continue;
      const pile = [i], z = { x0: w, x1: 0, y0: h, y1: 0 };
      vu[i] = 1;
      while (pile.length) {
        const q = pile.pop()!, x = q % w, y = (q - x) / w;
        z.x0 = Math.min(z.x0, x); z.x1 = Math.max(z.x1, x + 1); z.y0 = Math.min(z.y0, y); z.y1 = Math.max(z.y1, y + 1);
        for (let Y = Math.max(0, y - 1); Y <= Math.min(h - 1, y + 1); Y++) {
          for (let X = Math.max(0, x - 1); X <= Math.min(w - 1, x + 1); X++) {
            const k = Y * w + X;
            if (!vu[k] && data[k] < seuil) { vu[k] = 1; pile.push(k); }
          }
        }
      }
      taches.push(z);
    }
    const haut = Math.max(0, ...taches.map((z) => z.y1 - z.y0));
    const lettres: Zone[] = [];
    for (const z of taches.filter((t) => (t.x1 - t.x0) * (t.y1 - t.y0) > haut).sort((a, b) => a.x0 - b.x0)) {
      const p = lettres[lettres.length - 1];
      // Barre du 5 détachée de sa panse : l'une au-dessus de l'autre.
      if (p && Math.min(p.x1, z.x1) - z.x0 > 0.3 * Math.min(p.x1 - p.x0, z.x1 - z.x0)) {
        p.x1 = Math.max(p.x1, z.x1); p.y0 = Math.min(p.y0, z.y0); p.y1 = Math.max(p.y1, z.y1);
      } else lettres.push(z);
    }
    const entiers = lettres.filter((z) => z.y1 - z.y0 > haut * 0.5 && z.x1 - z.x0 > 2 && z.x0 > 0 && z.x1 < w);
    if (entiers.length === attendus) return entiers;
  }
  return null;
}

/** Penchant de l'italique (décalage en x par ligne) : celui qui rend les fûts les plus nets. */
function penchant(img: ImageGrise): number {
  const { data, width: w, height: h } = img;
  let mieux = 0, score = -1;
  for (let s = 0; s <= 0.36; s += 0.06) {
    const col = new Float64Array(w + Math.ceil(h * 0.4) + 1);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) col[Math.round(x + s * y)] += 255 - data[y * w + x];
    const n = col.reduce((t, v) => t + v * v, 0) * (s === 0 ? 1.05 : 1);
    if (n > score) { score = n; mieux = s; }
  }
  return mieux;
}

/**
 * Où est l'encre entre la barre du haut et la taille du chiffre : à gauche pour
 * un 5 (< 0,42), à droite ou au centre pour un 3 (> 0,45), quelle que soit la police.
 */
function appui(img: ImageGrise, z: Zone, s: number): number {
  const h = z.y1 - z.y0;
  let g = Infinity, d = -Infinity, masse = 0, somme = 0;
  for (let y = z.y0; y < z.y1; y++) {
    const bande = y >= z.y0 + h * 0.25 && y < z.y0 + h * 0.4;
    for (let x = z.x0; x < z.x1; x++) {
      const e = 255 - img.data[y * img.width + x];
      const X = x + 0.5 + s * y;
      if (e > 105) { g = Math.min(g, X - 0.5); d = Math.max(d, X + 0.5); }
      if (bande) { masse += e; somme += e * X; }
    }
  }
  return masse && d > g ? (somme / masse - g) / (d - g) : NaN;
}

/** Chiffre par chiffre, 3 ou 5 d'après le dessin ; « ? » si le dessin n'est pas net. */
export function dessins35(img: ImageGrise, mot: string): string[] | null {
  const signes = [...mot].filter((c) => /[\p{L}\p{N}()[\]/]/u.test(c));
  const boites = caracteres(img, signes.length);
  if (!boites) return null;
  const s = penchant(img);
  return signes.flatMap((c, i) => {
    if (!/\d/.test(c)) return [];
    const a = appui(img, boites[i], s);
    return [a < 0.42 ? "5" : a > 0.46 ? "3" : "?"];
  });
}

/**
 * Accord entre la première lecture, les relectures (null : relecture inexploitable)
 * et le dessin des 3 et des 5. Le doute ne se tranche pas : il se signale.
 * `petit` : trop peu de pixels pour croire un 5 que le dessin ne confirme pas.
 */
export function trancher(lu: string, relus: (string | null)[], dessin: string[] | null, petit = false): { nombre: string; doute: boolean } {
  let nombre = "", doute = false;
  for (let i = 0; i < lu.length; i++) {
    const voix = [lu[i], ...relus.flatMap((r) => (r ? [r[i]] : []))];
    const compte = (c: string) => voix.filter((v) => v === c).length;
    const tete = [...new Set(voix)].sort((a, b) => compte(b) - compte(a))[0];
    if (voix.every((v): boolean => v === "3" || v === "5")) {
      const d = dessin?.[i] ?? "?";
      const unanime = compte(tete) === voix.length;
      nombre += d === "?" ? tete : d;
      doute ||= d === "?" ? !unanime || (petit && tete === "5") : !voix.includes(d);
    } else {
      nombre += tete;
      doute ||= compte(tete) < Math.max(2, voix.length * 0.75);
    }
  }
  return { nombre, doute };
}

/** Relit les nombres à 4 chiffres et corrige les mots en place, doutes marqués. */
export async function relireNombres(prep: ImagePreparee, blocs: BlocBrut[], lire: Lecteur): Promise<void> {
  const mots: MotBrut[] = blocs.flatMap((b) => b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words)))
    .filter((m) => m.confidence >= 30 && !m.text.includes(DOUTE) && aUnNombre(m.text));
  const image = { data: prep.pgm.subarray(prep.pgm.length - prep.width * prep.height), width: prep.width, height: prep.height };
  for (const m of mots.slice(0, MAX_NOMBRES)) {
    const marge = 8;
    const zone = {
      x0: Math.max(0, Math.round(m.bbox.x0 - marge)), y0: Math.max(0, Math.round(m.bbox.y0 - marge)),
      x1: Math.min(prep.width, Math.round(m.bbox.x1 + marge)), y1: Math.min(prep.height, Math.round(m.bbox.y1 + marge)),
    };
    if (zone.x1 - zone.x0 < 12 || zone.y1 - zone.y0 < 8) continue;
    const decoupe = rogner(image, zone);
    const lus = m.text.match(RE_NOMBRE)!;
    const decennie = /\d{3}0s(?!\p{L})/u.test(m.text);
    const relus: (string[] | null)[] = [];
    const relire = async (variantes: typeof VARIANTES) => {
      for (const v of variantes) {
        const b = await lire(versPgm(etirer(decoupe, v.kx, v.ky, v.flou)), 8) ?? [];
        const t = b.flatMap((x) => x.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words.map((w) => w.text)))).join(" ");
        // « 1920s » : seul, son « s » est relu comme un chiffre de plus.
        const n = (decennie ? t.replace(/(\d{3}0)[58S](?!\d)/g, "$1s") : t).match(RE_NOMBRE);
        // Un chiffre de plus ou de moins : relecture ratée, pas un avis contraire.
        relus.push(n && n.length === lus.length ? n : null);
      }
    };
    const dessin = dessins35(decoupe, m.text);
    // Rang de son premier chiffre parmi ceux du mot : « 12-1973 » → 2.
    const debuts = [...m.text.matchAll(RE_NOMBRE)].map((r) => (m.text.slice(0, r.index).match(/\d/g) ?? []).length);
    const petit = (m.bbox.y1 - m.bbox.y0) / prep.echelle < HAUTEUR_SURE;
    const juger = () => lus.map((n, i) => trancher(n, relus.map((r) => r && r[i]), dessin && dessin.slice(debuts[i], debuts[i] + 4), petit));
    await relire(VARIANTES);
    let avis = juger();
    if (avis.some((r) => r.doute)) { await relire(RENFORTS); avis = juger(); }
    let rang = 0;
    m.text = m.text.replace(RE_NOMBRE, () => { const r = avis[rang++]; return (r.doute ? DOUTE : "") + r.nombre; });
  }
}
