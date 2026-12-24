// Générateur de photos de musée SYNTHÉTIQUES à vérité terrain connue.
// Un mur plan (cadres, cartels, ombres, éclairage) vu par une caméra à sténopé,
// puis flou, bruit, reflets. Tout est déterminé par la graine.
import type { Point } from "../../lib/capture/types";

export type Genre =
  | "encadre" | "toile" | "cartel" | "panneau"      // un quadrilatère attendu
  | "tronque"                                        // œuvre partiellement hors champ
  | "mural"                                          // texte imprimé à même le mur
  | "multi"                                          // plusieurs œuvres, aucune n'est LE sujet
  | "remplie" | "sculpture" | "vide" | "interieur";  // rien à recadrer

export interface Scene {
  genre: Genre;
  width: number; height: number;
  data: Uint8ClampedArray;
  /** Bord EXTÉRIEUR (cadre compris), en fractions ; peut sortir de 0..1. null = aucun. */
  verite: Point[] | null;
  /** Surface peinte / imprimée, pour vérifier qu'on ne la coupe jamais. */
  contenu: Point[] | null;
  /** Bords de toutes les œuvres du mur (le sujet en tête). */
  toutes: Point[][];
  /** Une autre œuvre entière rivalise en taille : s'abstenir est aussi juste. */
  ambigu: boolean;
  rapport: number;
  notes: string;
}
export interface Texture { data: Uint8Array | Uint8ClampedArray; width: number; height: number; channels: number }

type RVB = [number, number, number];
type Peintre = (u: number, v: number) => RVB;

export function alea(graine: number) {
  let s = (graine * 2654435761) >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const hash = (x: number, y: number, s: number) => {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(s | 0, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
/** Bruit de valeur lissé, 0..1. */
function bruit(x: number, y: number, s: number) {
  const ix = Math.floor(x), iy = Math.floor(y);
  let fx = x - ix, fy = y - iy;
  fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
  const a = hash(ix, iy, s), b = hash(ix + 1, iy, s), c = hash(ix, iy + 1, s), d = hash(ix + 1, iy + 1, s);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}
const fbm = (x: number, y: number, s: number) =>
  bruit(x, y, s) * 0.55 + bruit(x * 2.1, y * 2.1, s + 1) * 0.3 + bruit(x * 4.3, y * 4.3, s + 2) * 0.15;
const mix = (a: RVB, b: RVB, t: number): RVB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const fois = (a: RVB, k: number): RVB => [a[0] * k, a[1] * k, a[2] * k];

type R = () => number;
const entre = (r: R, a: number, b: number) => a + (b - a) * r();
const choix = <T,>(r: R, t: readonly T[]): T => t[Math.floor(r() * t.length)];
const couleur = (r: R, clair = 230): RVB => [r() * clair, r() * clair, r() * clair];

/** Peintures procédurales, dont plusieurs PLEINES de droites et de rectangles. */
function peinture(r: R, rapport: number, textures?: Texture[]): Peintre {
  if (textures?.length && r() < 0.75) {
    const t = choix(r, textures), k = t.channels;
    const miroir = r() < 0.5;
    return (u, v) => {
      const x = Math.min(t.width - 1, Math.max(0, Math.floor((miroir ? 1 - u : u) * t.width)));
      const i = (Math.min(t.height - 1, Math.max(0, Math.floor(v * t.height))) * t.width + x) * k;
      return [t.data[i], t.data[i + 1], t.data[i + 2]];
    };
  }
  const s = Math.floor(r() * 1e6);
  const p = [couleur(r), couleur(r), couleur(r), couleur(r), couleur(r)];
  const type = choix(r, ["portrait", "paysage", "mondrian", "fenetres", "taches", "bandes", "rothko", "dessin", "mono"]);
  const grain = entre(r, 5, 40);
  switch (type) {
    case "portrait": return (u, v) => {
      let c = mix(p[0], p[1], fbm(u * 4, v * 4 / rapport, s));
      const d = ((u - 0.5) / 0.2) ** 2 + ((v - 0.35) / 0.2) ** 2;
      const b = ((u - 0.5) / 0.38) ** 2 + ((v - 1) / 0.45) ** 2;
      if (b < 1) c = mix(p[2], p[3], fbm(u * 8, v * 8, s + 5));
      if (d < 1) c = mix([224, 180, 150], [130, 80, 60], Math.min(1, d * 0.7 + u * 0.3));
      return fois(c, 1 - 0.25 * fbm(u * 40, v * 40, s));
    };
    case "paysage": { const hor = entre(r, 0.3, 0.7); return (u, v) => {
      const cr = hor - 0.15 * fbm(u * 5, 0.5, s);
      if (v < cr) return mix([120, 160, 210], [230, 220, 200], v / hor + 0.2 * fbm(u * 6, v * 9, s + 3));
      if (v < hor) return mix(p[0], p[1], fbm(u * 20, v * 20, s));
      return mix([50, 90, 40], p[2], fbm(u * 15, v * 30, s + 9));
    }; }
    case "mondrian": {
      const xs = [0, ...Array.from({ length: 4 }, r).sort(), 1], ys = [0, ...Array.from({ length: 4 }, r).sort(), 1];
      const e = entre(r, 0.006, 0.02);
      return (u, v) => {
        let i = 0, j = 0;
        while (i < 4 && u > xs[i + 1]) i++;
        while (j < 4 && v > ys[j + 1]) j++;
        if (Math.min(Math.abs(u - xs[i + 1]), Math.abs(u - xs[i])) < e || Math.min(Math.abs(v - ys[j + 1]), Math.abs(v - ys[j])) < e) return [20, 20, 22];
        const h = hash(i, j, s);
        return h < 0.6 ? [236, 232, 220] : h < 0.75 ? [200, 30, 30] : h < 0.88 ? [30, 50, 160] : [240, 210, 40];
      };
    }
    case "fenetres": {
      // Rectangle dans le tableau (fenêtre, porte) : le grand piège du recadrage.
      const x0 = entre(r, 0.1, 0.4), x1 = entre(r, 0.55, 0.9), y0 = entre(r, 0.08, 0.35), y1 = entre(r, 0.5, 0.9);
      return (u, v) => {
        if (u > x0 && u < x1 && v > y0 && v < y1) return mix(p[1], [230, 235, 240], fbm(u * 6, v * 6, s));
        return fois(p[0], 0.8 + 0.3 * fbm(u * grain, v * grain, s));
      };
    }
    case "taches": return (u, v) => p[Math.min(4, Math.floor(fbm(u * grain / 3, v * grain / 3, s) * 6))];
    case "bandes": { const n = entre(r, 4, 20), vert = r() < 0.5; return (u, v) => p[Math.floor((vert ? u : v) * n) % 5]; }
    case "rothko": return (u, v) => {
      const m = 0.07 + 0.015 * fbm(u * 12, v * 12, s);
      const dans = u > m && u < 1 - m;
      if (dans && v > 0.06 && v < 0.48) return fois(p[1], 0.9 + 0.2 * fbm(u * 9, v * 9, s));
      if (dans && v > 0.54 && v < 0.94) return fois(p[2], 0.9 + 0.2 * fbm(u * 9, v * 9, s));
      return p[0];
    };
    case "dessin": return (u, v) => {
      const t = fbm(u * 9, v * 9, s);
      return Math.abs(t - 0.5) < 0.012 || Math.abs(t - 0.4) < 0.008 ? [70, 60, 55] : [226, 216, 196];
    };
    default: return (u, v) => fois(p[0], 0.94 + 0.12 * fbm(u * grain, v * grain, s));
  }
}

/** Texte simulé : pavés de lettres (traits), alignés en lignes. */
function texte(r: R, fond: RVB, encre: RVB, lignes: number, rapport: number): Peintre {
  const s = Math.floor(r() * 1e6), marge = entre(r, 0.05, 0.1);
  const pasV = (1 - 2 * marge) / lignes, h = pasV * 0.55;
  const cw = (h * 0.62) / rapport;
  const titre = r() < 0.6 ? 1 + Math.floor(r() * 2) : 0;
  const remplies = Math.max(3, Math.floor(lignes * entre(r, 0.55, 1)));
  return (u, v) => {
    const l = Math.floor((v - marge) / pasV);
    if (l < 0 || l >= remplies || u < marge || u > 1 - marge) return fond;
    const fv = ((v - marge) / pasV - l) / 0.55;
    if (fv > 1) return fond;
    const col = Math.floor((u - marge) / cw), fu = ((u - marge) / cw - col) / 0.8;
    const fin = Math.floor((hash(l, 7, s) * 0.5 + 0.5) * ((1 - 2 * marge) / cw));
    if (fu > 1 || col > fin || hash(col, l, s) < 0.17) return fond;
    // Glyphe : grille 3×5 dont 2 ou 3 segments sont tracés.
    const e = l < titre ? 0.3 : 0.2, g = hash(col, l, s + 1);
    const plein = fu < e || (g > 0.4 && fu > 1 - e) || (g < 0.7 && fv < e * 0.8) || (g > 0.3 && Math.abs(fv - 0.5) < e * 0.4) || (g > 0.55 && fv > 1 - e * 0.8);
    if (hash(col, l, s + 2) < 0.5 && fv < 0.3) return fond; // bas de casse
    return plein ? encre : fond;
  };
}

interface Objet {
  x: number; y: number; w: number; h: number;     // plan du mur
  cadre: number;                                  // épaisseur de la moulure
  profil: Peintre; passe: number; passeC: RVB;
  fond: Peintre; ombre: number; ombreD: [number, number]; relief: number;
}

function objetOeuvre(r: R, w: number, h: number, nu: boolean, tex?: Texture[]): Objet {
  const m = Math.min(w, h);
  const baguette = !nu && r() < 0.3; // fin cadre de bois ou noir, marge blanche : l'accrochage moderne
  const cadre = nu ? 0 : m * (baguette ? entre(r, 0.015, 0.04) : entre(r, 0.02, 0.15));
  const base = choix<RVB>(r, [[176, 136, 60], [120, 84, 40], [36, 28, 24], [20, 20, 20], [236, 234, 228], [150, 110, 70], [190, 190, 192], [198, 164, 122]]);
  const s = Math.floor(r() * 1e6), orne = r() < 0.4 ? entre(r, 0.2, 0.6) : 0.06;
  const bandes = 1 + Math.floor(r() * 4), amp = entre(r, 0.05, 0.35);
  const passe = !nu && (baguette || r() < 0.3) ? m * entre(r, 0.05, 0.2) : 0;
  return {
    x: -w / 2, y: -h / 2, w, h, cadre, passe,
    passeC: choix<RVB>(r, [[240, 238, 230], [225, 215, 190], [60, 60, 62]]),
    // t : position dans l'épaisseur de la moulure (0 dehors, 1 dedans) ; l : le long
    profil: (t, l) => fois(base, 1 + amp * Math.cos(t * bandes * 6.28) + orne * (fbm(l * 40 / m, t * 5, s) - 0.5)),
    fond: peinture(r, w / h, tex),
    ombre: r() < 0.8 ? entre(r, 0.1, 0.6) : 0,
    ombreD: [entre(r, -0.03, 0.03) * m, entre(r, 0, 0.05) * m],
    relief: 1,
  };
}

function objetTexte(r: R, w: number, h: number, lignes: number, mur: RVB): Objet {
  const sombre = r() < 0.15;
  const fond: RVB = sombre ? [40, 42, 48] : r() < 0.35 ? (mur.map((c) => Math.min(250, c * 1.06 + 6)) as RVB) : choix<RVB>(r, [[246, 246, 244], [238, 234, 222], [220, 222, 224]]);
  const m = Math.min(w, h);
  return {
    x: -w / 2, y: -h / 2, w, h, cadre: 0, passe: 0, passeC: fond, profil: () => fond,
    fond: texte(r, fond, sombre ? [235, 235, 230] : choix<RVB>(r, [[25, 25, 28], [70, 70, 74]]), lignes, w / h),
    ombre: entre(r, 0.12, 0.5), ombreD: [entre(r, -0.02, 0.02) * m, entre(r, 0.004, 0.03) * m], relief: 0.3,
  };
}

/** Repère : laisser voir le mur à travers l'objet. */
const SUR_MUR: RVB = [-1, -1, -1];
const MURS: RVB[] = [[228, 226, 220], [240, 240, 240], [200, 196, 186], [120, 30, 34], [34, 60, 48], [40, 52, 84], [30, 30, 32], [150, 150, 152], [196, 176, 140], [92, 86, 84]];

function mur(r: R, base: RVB): Peintre {
  const s = Math.floor(r() * 1e6);
  const type = choix(r, ["lisse", "lisse", "lisse", "enduit", "tissu", "rayures", "briques", "planches", "marbre"]);
  const a = entre(r, 0.03, 0.12), n = entre(r, 6, 20);
  switch (type) {
    case "enduit": return (x, y) => fois(base, 1 + a * (fbm(x * 40, y * 40, s) - 0.5) * 2);
    case "tissu": return (x, y) => fois(base, 1 + a * (bruit(x * 220, y * 30, s) + bruit(x * 30, y * 220, s + 1) - 1));
    case "rayures": return (x) => fois(base, Math.floor(x * n) & 1 ? 1 : 1 - a);
    case "briques": return (x, y) => {
      const l = Math.floor(y * n), fy = y * n - l, xx = x * n * 0.4 + (l & 1) * 0.5, fx = xx - Math.floor(xx);
      return fois(base, fy < 0.08 || fx < 0.04 ? 1 - a * 1.5 : 1 + a * (hash(Math.floor(xx), l, s) - 0.5));
    };
    case "planches": return (x, y) => { const c = Math.floor(x * n * 0.5), f = x * n * 0.5 - c; return fois(base, f < 0.03 ? 1 - 2 * a : 1 + a * (hash(c, 0, s) - 0.5 + fbm(x * 30, y * 3, s) - 0.5)); };
    case "marbre": return (x, y) => fois(base, 1 + 1.6 * a * (fbm(x * 3 + 2 * fbm(x * 2, y * 2, s), y * 3, s) - 0.5) * 2);
    default: return () => base;
  }
}

export interface OptionsScene { genre?: Genre; textures?: Texture[]; grandCote?: number }

export function genererScene(graine: number, opts: OptionsScene = {}): Scene {
  const r = alea(graine + 1);
  const GC = opts.grandCote ?? 480;
  const paysage = r() < 0.45;
  const W = paysage ? GC : Math.round(GC * 0.75), H = paysage ? Math.round(GC * 0.75) : GC;
  const genre = opts.genre ?? choix<Genre>(r, ["encadre", "encadre", "encadre", "encadre", "toile", "toile", "cartel", "panneau", "tronque", "remplie", "sculpture", "vide", "interieur", "mural", "multi"]);
  const notes: string[] = [genre];

  // ── Mur et objets ──
  const base = choix(r, MURS);
  const murC = mur(r, base);
  const nu = genre === "toile" || (genre === "tronque" && r() < 0.3) || (genre === "remplie" && r() < 0.6);
  const rap = genre === "cartel" ? entre(r, 0.8, 2.2) : genre === "panneau" ? entre(r, 0.5, 1.4) : Math.exp(entre(r, -0.65, 0.65));
  const w = Math.sqrt(rap), h = 1 / w;
  const principal = genre === "cartel" ? objetTexte(r, w, h, 5 + Math.floor(r() * 7), base)
    : genre === "panneau" ? objetTexte(r, w, h, 14 + Math.floor(r() * 22), base)
    : objetOeuvre(r, w, h, nu, opts.textures);
  const avecOeuvre = !["sculpture", "vide", "interieur", "mural"].includes(genre);
  const objets: Objet[] = avecOeuvre ? [principal] : [];
  // Tirage ou feuille à marge claire, posé sur un fond presque de la même teinte.
  if (genre === "toile" && r() < 0.25) {
    principal.passe = Math.min(w, h) * entre(r, 0.02, 0.09);
    principal.passeC = base.map((c) => Math.min(252, Math.max(12, c + entre(r, 6, 22) * (r() < 0.7 ? -1 : 1)))) as RVB;
    notes.push("tirage");
  }
  const jumeau = (x: number, y: number) => {
    const o = r() < 0.7 ? { ...principal, fond: peinture(r, w / h, opts.textures) } : objetOeuvre(r, w, h, nu, opts.textures);
    o.x = x - w / 2; o.y = y - h / 2;
    objets.push(o);
  };
  const ecart = entre(r, 0.04, 0.35);
  if (genre === "multi") {
    // Rangée ou grille d'œuvres semblables, la première décentrée.
    const nx = 2 + Math.floor(r() * 2), ny = r() < 0.4 ? 2 : 1;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) if (i || j) jumeau(i * (w + ecart), j * (h + ecart));
    for (const o of objets) { o.x -= ((nx - 1) * (w + ecart)) / 2; o.y -= ((ny - 1) * (h + ecart)) / 2; }
  } else if (genre === "encadre" && r() < 0.2) {
    // Accrochage serré : des voisins semblables de tous côtés, coupés par le bord.
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) if (i || j) jumeau(i * (w + ecart), j * (h + ecart));
    notes.push("serre");
  } else if (genre === "mural") {
    const col = r() < 0.3 ? 2 : 1, lw = w / col;
    const encre: RVB = base[0] + base[1] + base[2] > 330 ? [28, 28, 30] : [238, 238, 234];
    for (let i = 0; i < col; i++) {
      const o = objetTexte(r, lw, h, 12 + Math.floor(r() * 24), base);
      const t = texte(r, SUR_MUR, encre, 12 + Math.floor(r() * 24), lw / h);
      o.x = -w / 2 + i * lw; o.fond = t; o.ombre = 0; o.passe = 0;
      objets.push(o);
    }
  } else if (avecOeuvre && genre !== "remplie") {
    const voisins = r() < 0.5 ? 1 + Math.floor(r() * 2) : 0;
    for (let i = 0; i < voisins; i++) {
      const k = entre(r, 0.35, 0.9), vw = k * Math.exp(entre(r, -0.4, 0.4)), vh = k * Math.exp(entre(r, -0.4, 0.4));
      const o = objetOeuvre(r, vw, vh, r() < 0.3, opts.textures), cote = i ? -1 : r() < 0.5 ? 1 : -1;
      if (r() < 0.75) { o.x = cote * (w / 2 + entre(r, 0.12, 0.5) + vw / 2) - vw / 2; o.y += entre(r, -0.3, 0.3); }
      else { o.y = cote * (h / 2 + entre(r, 0.12, 0.4) + vh / 2) - vh / 2; o.x += entre(r, -0.3, 0.3); }
      objets.push(o);
    }
    if (r() < 0.4 && genre !== "cartel" && genre !== "panneau") {
      const o = objetTexte(r, 0.22, 0.15, 6, base);
      o.x = w / 2 + entre(r, 0.06, 0.2); o.y = entre(r, 0, h / 2 - 0.15);
      if (objets.length < 2) objets.push(o);
    }
    if (voisins) notes.push(`voisins${voisins}`);
  }
  // Lignes d'architecture : plinthe, cimaise, angle de mur.
  const plinthe = r() < 0.2 && genre !== "remplie" ? h / 2 + entre(r, 0.15, 0.6) : Infinity;
  const angle = r() < 0.12 && genre !== "remplie" ? w / 2 + entre(r, 0.15, 0.6) : Infinity;
  const solC = couleur(r, 200);

  // ── Éclairage, dans le plan du mur ──
  const gx = entre(r, -0.25, 0.25), gy = entre(r, -0.25, 0.25), spot = r() < 0.35 ? entre(r, 0.2, 0.6) : 0;
  const sx = entre(r, -0.4, 0.4), sy = entre(r, -0.5, 0.2);
  const expo = r() < 0.2 ? entre(r, 0.35, 0.6) : entre(r, 0.75, 1.08);
  const teinte: RVB = [entre(r, 0.92, 1.05), 1, entre(r, 0.8, 1.02)];
  const reflet = avecOeuvre && r() < 0.25 ? { x: entre(r, -w / 2, w / 2), y: entre(r, -h / 2, h / 2), k: entre(r, 0.2, 0.7), t: entre(r, 0.05, 0.2) } : null;

  const eclair = (x: number, y: number) => {
    let l = 1 + gx * x + gy * y;
    if (spot) { const d = (x - sx) ** 2 + (y - sy) ** 2; l *= 1 - spot + spot * 1.3 * Math.exp(-d / 0.9); }
    return Math.max(0.12, l);
  };
  const couleurMur = (x: number, y: number): RVB => {
    let c = y > plinthe ? (y < plinthe + 0.08 ? fois(base, 0.8) : solC) : murC(x, y);
    if (x > angle) c = fois(c, 0.78);
    let k = 1;
    for (const o of objets) {
      if (!o.ombre) continue;
      // Ombre portée douce : distance au rectangle décalé.
      const dx = Math.max(o.x + o.ombreD[0] - x, x - o.x - o.w - o.ombreD[0], 0), dy = Math.max(o.y + o.ombreD[1] - y, y - o.y - o.h - o.ombreD[1], 0);
      k *= 1 - o.ombre * Math.exp(-Math.hypot(dx, dy) / 0.015);
    }
    return k < 0.999 ? fois(c, k) : c;
  };
  const dans = (o: Objet, x: number, y: number): RVB => {
    const dx = Math.min(x - o.x, o.x + o.w - x), dy = Math.min(y - o.y, o.y + o.h - y), d = Math.min(dx, dy);
    if (d < o.cadre) {
      // Moulure éclairée d'en haut : les quatre côtés n'ont pas la même clarté.
      const haut = dy < dx ? (y < o.y + o.h / 2 ? 1.12 : 0.85) : x < o.x + o.w / 2 ? 1.02 : 0.95;
      return fois(o.profil(d / o.cadre, dy < dx ? x : y), haut);
    }
    if (d < o.cadre + o.passe) return o.passeC;
    const b = o.cadre + o.passe;
    return o.fond((x - o.x - b) / (o.w - 2 * b), (y - o.y - b) / (o.h - 2 * b));
  };

  // Sculpture / intérieur : pas de rectangle.
  const forme = Math.floor(r() * 1e6), sc: RVB = choix<RVB>(r, [[210, 205, 196], [70, 60, 50], [120, 100, 70]]);
  const socle = r() < 0.6;
  const libre = (x: number, y: number): RVB | null => {
    if (genre === "sculpture") {
      const a = Math.atan2(y + 0.1, x), ray = Math.hypot(x * 1.5, y + 0.1);
      const R0 = 0.38 + 0.22 * (bruit(Math.cos(a) * 2 + 9, Math.sin(a) * 2 + 9, forme) - 0.5) * 2;
      if (ray < R0) return fois(sc, 0.35 + 0.8 * Math.max(0, 1 - ray / R0 * 0.7 - x * 0.6) * (0.8 + 0.4 * fbm(x * 9, y * 9, forme)));
      if (socle && y > 0.28 && Math.abs(x) < 0.25) return fois([200, 200, 196], x > 0.1 ? 0.7 : 1);
    }
    if (genre === "interieur") {
      // Salle vue de biais : lignes fuyantes, silhouettes, sol.
      if (y > 0.35 + 0.25 * Math.abs(x)) return fois(solC, 0.8 + 0.3 * fbm(x * 8, y * 20, forme));
      if (y < -0.5 - 0.2 * x) return [235, 235, 235];
      const p = Math.hypot((x - 0.3) * 4, (y + 0.1) * 6), b = Math.hypot((x - 0.3) * 2.6, (y - 0.5) * 1.1);
      if (p < 0.4) return [190, 150, 125];
      if (b < 0.45) return fois(sc, 0.5);
      if (Math.abs(x + 0.5 + y * 0.12) < 0.03) return [60, 60, 60];
    }
    return null;
  };

  // ── Caméra ──
  const foc = entre(r, 0.7, 1.1) * GC;
  const incl = r() < 0.25 ? 0.62 : 0.3;
  const lacet = entre(r, -1, 1) * incl, tang = entre(r, -1, 1) * incl * 0.8, roul = entre(r, -1, 1) * 0.07;
  const cl = Math.cos(lacet), sl = Math.sin(lacet), ct = Math.cos(tang), st = Math.sin(tang), cr = Math.cos(roul), sr = Math.sin(roul);
  // Rotation = Rz(roul)·Rx(tang)·Ry(lacet)
  const Rm = [cr * cl - sr * st * sl, -sr * ct, cr * sl + sr * st * cl, sr * cl + cr * st * sl, cr * ct, sr * sl - cr * st * cl, -ct * sl, st, ct * cl];
  // Surface de l'œuvre dans l'image.
  const couv = genre === "remplie" ? entre(r, 1.35, 1.9) : genre === "tronque" ? entre(r, 0.8, 1.15) : genre === "multi" ? entre(r, 0.28, 0.45) : genre === "mural" ? entre(r, 0.5, 1.4) : notes.includes("serre") ? entre(r, 0.55, 0.85) : genre === "cartel" && r() < 0.3 ? entre(r, 0.3, 0.45) : entre(r, 0.42, 0.88);
  const z = genre === "remplie" ? foc / (couv * Math.max(W / w, H / h)) : foc / (couv * Math.min(W / w, H / h));
  let dxC = entre(r, -1, 1) * (1 - couv) * W * 0.35, dyC = entre(r, -1, 1) * (1 - couv) * H * 0.35;
  if (genre === "remplie") { dxC = dyC = 0; }
  if (genre === "tronque") { const s = r() < 0.5 ? 1 : -1; if (r() < 0.5) dxC = s * W * entre(r, 0.2, 0.45); else dyC = s * H * entre(r, 0.2, 0.45); }
  const T = [(dxC / foc) * z, (dyC / foc) * z, z];
  const proj = (x: number, y: number): Point => {
    const X = Rm[0] * x + Rm[1] * y + T[0], Y = Rm[3] * x + Rm[4] * y + T[1], Z = Rm[6] * x + Rm[7] * y + T[2];
    return { x: ((foc * X) / Z + W / 2) / W, y: ((foc * Y) / Z + H / 2) / H };
  };
  // Inverse : plan → image est une homographie 3×3.
  const M = [foc * Rm[0] + (W / 2) * Rm[6], foc * Rm[1] + (W / 2) * Rm[7], foc * T[0] + (W / 2) * z, foc * Rm[3] + (H / 2) * Rm[6], foc * Rm[4] + (H / 2) * Rm[7], foc * T[1] + (H / 2) * z, Rm[6], Rm[7], z];
  const I = [M[4] * M[8] - M[5] * M[7], M[2] * M[7] - M[1] * M[8], M[1] * M[5] - M[2] * M[4], M[5] * M[6] - M[3] * M[8], M[0] * M[8] - M[2] * M[6], M[2] * M[3] - M[0] * M[5], M[3] * M[7] - M[4] * M[6], M[1] * M[6] - M[0] * M[7], M[0] * M[4] - M[1] * M[3]];

  // ── Rendu ──
  let buf = new Float32Array(W * H * 3);
  const S = 2;
  for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
    let R0 = 0, G0 = 0, B0 = 0;
    for (let k = 0; k < S * S; k++) {
      const X = px + ((k % S) + 0.5) / S, Y = py + (Math.floor(k / S) + 0.5) / S;
      const q = 1 / (I[6] * X + I[7] * Y + I[8]);
      const x = (I[0] * X + I[1] * Y + I[2]) * q, y = (I[3] * X + I[4] * Y + I[5]) * q;
      let c: RVB | null = libre(x, y);
      if (!c) for (const o of objets) if (x >= o.x && x <= o.x + o.w && y >= o.y && y <= o.y + o.h) { c = dans(o, x, y); if (c[0] < 0) c = null; break; }
      c ??= couleurMur(x, y);
      const l = eclair(x, y) * expo;
      let v = 0;
      if (reflet && Math.abs(x) < w / 2 && Math.abs(y) < h / 2) v = 255 * reflet.k * Math.exp(-((x - reflet.x) ** 2 + (y - reflet.y) ** 2) / reflet.t ** 2);
      R0 += Math.min(255, c[0] * l * teinte[0] + v); G0 += Math.min(255, c[1] * l * teinte[1] + v); B0 += Math.min(255, c[2] * l * teinte[2] + v);
    }
    const i = (py * W + px) * 3, n = 1 / (S * S), vi = 1 - 0.2 * ((px / W - 0.5) ** 2 + (py / H - 0.5) ** 2) * 2;
    buf[i] = R0 * n * vi; buf[i + 1] = G0 * n * vi; buf[i + 2] = B0 * n * vi;
  }
  // Flou (mise au point, bougé) puis bruit de capteur.
  const flou = r() < 0.3 ? 1 + Math.floor(r() * 2.5) : 0, bouge = r() < 0.15 ? 1 + Math.floor(r() * 3) : 0;
  for (let i = 0; i < flou; i++) buf = lisse(lisse(buf, W, H, 1, 0), W, H, 0, 1);
  if (bouge) for (let i = 0; i < bouge; i++) buf = lisse(buf, W, H, 1, 0);
  const sig = r() < 0.3 ? entre(r, 5, 12) : entre(r, 0.8, 4);
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0, j = 0; i < buf.length; i += 3, j += 4) {
    const n = (r() + r() + r() - 1.5) * 2 * sig;
    for (let k = 0; k < 3; k++) data[j + k] = buf[i + k] + n + (r() - 0.5) * sig;
    data[j + 3] = 255;
  }
  if (flou) notes.push(`flou${flou}`);
  if (incl > 0.5) notes.push("oblique");
  if (plinthe < 9) notes.push("plinthe");
  if (angle < 9) notes.push("angle");
  // Œuvres entières de taille comparable à celle du sujet.
  const coins = (o: Objet, e = 0) => [proj(o.x + e, o.y + e), proj(o.x + o.w - e, o.y + e), proj(o.x + o.w - e, o.y + o.h - e), proj(o.x + e, o.y + o.h - e)];
  const aireEntiere = (o: Objet, m: number) => (coins(o).every((p) => p.x > m && p.x < 1 - m && p.y > m && p.y < 1 - m) ? aire(coins(o)) : 0);
  let ambigu = avecOeuvre && objets.slice(1).some((o) => aireEntiere(o, -0.01) > 0.35 * aireEntiere(principal, -0.01));
  let sujet: Objet | null = avecOeuvre ? principal : null;
  if (genre === "multi") {
    // Une seule œuvre entière dans le champ : la prendre OU s'abstenir se défend.
    const entieres = objets.filter((o) => aireEntiere(o, 0.012) > 0);
    sujet = entieres.length === 1 ? entieres[0] : null;
    ambigu = true;
  }
  if (ambigu) notes.push("ambigu");
  const toutes = objets.filter((o) => o.ombre || o.cadre || genre !== "mural").map((o) => coins(o));
  return { genre, ambigu, toutes, width: W, height: H, data, rapport: w / h, notes: notes.join(" "),
    verite: sujet && coins(sujet), contenu: sujet && coins(sujet, sujet.cadre + sujet.passe) };
}

function lisse(b: Float32Array, W: number, H: number, dx: number, dy: number) {
  const o = new Float32Array(b.length);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const x0 = Math.max(0, x - dx), x1 = Math.min(W - 1, x + dx), y0 = Math.max(0, y - dy), y1 = Math.min(H - 1, y + dy);
    for (let k = 0; k < 3; k++) o[(y * W + x) * 3 + k] = (b[(y0 * W + x0) * 3 + k] + 2 * b[(y * W + x) * 3 + k] + b[(y1 * W + x1) * 3 + k]) / 4;
  }
  return o;
}

// ── Mesures ──────────────────────────────────────────────────────────────────

const aire = (p: readonly Point[]) => { let s = 0; for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += a.x * b.y - b.x * a.y; } return s / 2; };
/** Intersection de deux polygones convexes (Sutherland–Hodgman). */
export function intersection(a: readonly Point[], b: readonly Point[]): Point[] {
  let out = [...a];
  for (let i = 0; i < b.length && out.length; i++) {
    const p = b[i], q = b[(i + 1) % b.length], ent = out;
    const cote = (m: Point) => (q.x - p.x) * (m.y - p.y) - (q.y - p.y) * (m.x - p.x);
    out = [];
    for (let j = 0; j < ent.length; j++) {
      const c = ent[j], d = ent[(j + 1) % ent.length], sc = cote(c), sd = cote(d);
      if (sc >= 0) out.push(c);
      if (sc * sd < 0) { const t = sc / (sc - sd); out.push({ x: c.x + t * (d.x - c.x), y: c.y + t * (d.y - c.y) }); }
    }
  }
  return out;
}
export const IMAGE: Point[] = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
export function iou(a: readonly Point[], b: readonly Point[]): number {
  const i = Math.abs(aire(intersection(a, b)));
  return i / (Math.abs(aire(a)) + Math.abs(aire(b)) - i);
}
/** Part de `contenu` (visible) laissée hors du cadre. */
export function coupe(contenu: readonly Point[], cadre: readonly Point[]): number {
  const vis = intersection(contenu, IMAGE);
  return 1 - Math.abs(aire(intersection(vis, cadre))) / Math.abs(aire(vis));
}
