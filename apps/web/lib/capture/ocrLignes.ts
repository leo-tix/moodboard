// Sortie brute de Tesseract → lignes fiables, dans l'ordre de lecture. PUR.
import { rogner, versPgm, type ImagePreparee, type Zone } from "./ocrImage";
import { DOUTE, relireNombres } from "./ocrNombres";

/** Sous-ensemble utilisé du JSON du moteur. */
export interface MotBrut { text: string; confidence: number; bbox: Zone }
export interface LigneBrute {
  words: MotBrut[];
  bbox: Zone;
  rowAttributes?: { rowHeight: number; descenders: number; ascenders: number };
}
export interface BlocBrut { paragraphs: { lines: LigneBrute[] }[] }

export interface LigneOcr extends Zone {
  texte: string;
  /** 0..100, pondérée par la longueur des mots. */
  confiance: number;
  /** Corps du texte (hauteur de rangée du moteur), pour repérer les titres. */
  corps: number;
  /** Colonne de lecture : un paragraphe ne s'interrompt pas entre deux colonnes. */
  colonne: number;
}

export const RE_DIMENSIONS = /\d[\d.,/ ]*\s*[x×X]\s*\d[\d.,/ ]*\s*(?:[x×X]\s*\d[\d.,/ ]*\s*)?(?:cm|mm|m)\b/;

const alnum = (s: string) => (s.match(/[\p{L}\p{N}]/gu) ?? []).length;

/** Suite de lettres plausible : le bruit donne « rrr », « xvq », « AiHbL »… */
function motPlausible(t: string): boolean {
  const m = t.replaceAll(DOUTE, "").replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  if (!m) return false;
  if (/^[\p{N}.,:x×/°-]+(cm|mm|m|e|er|ère|ème)?$/iu.test(m)) return true;
  if (/^\p{Lu}{1,6}[-./ ]?\d[\d./-]*$/u.test(m) || /^\p{Lu}{2,5}$/u.test(m)) return true; // cote, sigle
  if (/(\p{L})\1\1/u.test(m) && !/^[IVXLCDM]+(e|er)?$/.test(m)) return false;
  if (m.length >= 4 && !/[aeiouyàâäéèêëîïôöùûüœæ]/iu.test(m) && !/^[IVXLCDM]+(e|er)?$/.test(m)) return false;
  // Majuscules au milieu d'un mot en minuscules (hors « McCarthy », « d'Orsay »).
  if (/\p{Ll}\p{Lu}+\p{Ll}*\p{Lu}/u.test(m)) return false;
  return true;
}

/**
 * Gouttières entre colonnes que le moteur a fusionnées en lignes uniques :
 * le même blanc se retrouve à la même abscisse sur plusieurs lignes, et aucun
 * mot ne le traverse à cette hauteur.
 */
function gouttieresFusionnees(lignes: LigneBrute[]): Zone[] {
  const blancs: Zone[] = [];
  for (const l of lignes) {
    const h = l.bbox.y1 - l.bbox.y0;
    for (let i = 1; i < l.words.length; i++) {
      const a = l.words[i - 1].bbox, b = l.words[i].bbox;
      if (b.x0 - a.x1 > h * 0.7) blancs.push({ x0: a.x1, x1: b.x0, y0: l.bbox.y0, y1: l.bbox.y1 });
    }
  }
  const mots = lignes.flatMap((l) => l.words).filter((m) => m.confidence > 40);
  const out: Zone[] = [];
  for (const g of blancs) {
    const x = (g.x0 + g.x1) / 2;
    if (out.some((o) => x > o.x0 && x < o.x1 && g.y0 < o.y1 && g.y1 > o.y0)) continue;
    const memes = blancs.filter((o) => x > o.x0 && x < o.x1);
    if (memes.length < 3) continue;
    const y0 = Math.min(...memes.map((o) => o.y0)), y1 = Math.max(...memes.map((o) => o.y1));
    const traverse = mots.filter((m) => m.bbox.y1 > y0 && m.bbox.y0 < y1 && m.bbox.x0 < x && m.bbox.x1 > x).length;
    if (traverse > memes.length * 0.15) continue;
    out.push({ x0: Math.max(...memes.map((o) => o.x0)), x1: Math.min(...memes.map((o) => o.x1)), y0, y1 });
  }
  return out;
}

function decouper(l: LigneBrute, gouttieres: Zone[]): MotBrut[][] {
  const h = l.bbox.y1 - l.bbox.y0;
  const out: MotBrut[][] = [];
  let cour: MotBrut[] = [];
  for (const m of l.words) {
    const p = cour[cour.length - 1];
    if (p) {
      const x = (g: Zone) => (g.x0 + g.x1) / 2;
      const coupe = gouttieres.some((g) => p.bbox.x1 <= x(g) && m.bbox.x0 >= x(g) && l.bbox.y1 > g.y0 && l.bbox.y0 < g.y1);
      if (coupe || m.bbox.x0 - p.bbox.x1 > h * 2.5) { out.push(cour); cour = []; }
    }
    cour.push(m);
  }
  if (cour.length) out.push(cour);
  return out;
}

export function lignesFiables(blocs: BlocBrut[] | null, indulgent = false): LigneOcr[] {
  const lignes: LigneOcr[] = [];
  const gouttieres = gouttieresFusionnees((blocs ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines)));
  for (const b of blocs ?? []) {
    for (const p of b.paragraphs) {
      for (const l of p.lines) {
        for (const groupe of decouper(l, gouttieres)) {
          const total = groupe.reduce((t, m) => t + alnum(m.text), 0);
          if (total < 2) continue;
          const conf = groupe.reduce((t, m) => t + m.confidence * alnum(m.text), 0) / total;
          const plausibles = groupe.reduce((t, m) => t + (motPlausible(m.text) ? alnum(m.text) : 0), 0) / total;
          // Des dimensions sont lues avec peu d'assurance (« 92,1 » → « 92/1 »)
          // mais leur forme ne trompe pas : on ne les jette pas.
          const mesures = conf >= 30 && (indulgent || RE_DIMENSIONS.test(groupe.map((m) => m.text).join(" ")));
          if (!mesures && (conf < 50 || plausibles < 0.6)) continue;
          if (!mesures && conf < 65 && total < 12) continue;
          if (total < 4 && conf < 80) continue;
          // Dans une bonne ligne, seuls les débris des extrémités sont retirés :
          // un mot douteux au milieu d'une phrase vaut mieux qu'un trou.
          let mots = groupe;
          const debris = (m: MotBrut) => (m.confidence < 45 && (alnum(m.text) < 3 || !motPlausible(m.text)))
            || (alnum(m.text) === 0 && (m.confidence < 60 || !/^[-–—«»:;!?.()'"’“”…•]+$/.test(m.text))) || /^[|_~=\\]+$/.test(m.text);
          while (mots.length && debris(mots[0])) mots = mots.slice(1);
          while (mots.length && debris(mots[mots.length - 1])) mots = mots.slice(0, -1);
          mots = mots.filter((m) => alnum(m.text) > 0 || m.confidence >= 60 || /^[-–—«»:;!?/×&+=.,()'"’“”]+$/.test(m.text));
          if (!mots.length) continue;
          const r = l.rowAttributes;
          const hBoite = Math.max(...mots.map((m) => m.bbox.y1)) - Math.min(...mots.map((m) => m.bbox.y0));
          const corps = r && r.rowHeight > 0 && r.rowHeight < hBoite * 3 ? r.rowHeight : hBoite;
          lignes.push({
            texte: mots.map((m) => m.text).join(" ").replace(/[ \t\n]+/g, " ").replace(/^ | $/g, ""), // garde DOUTE
            confiance: conf, corps, colonne: 0,
            x0: mots[0].bbox.x0, x1: mots[mots.length - 1].bbox.x1,
            y0: Math.min(...mots.map((m) => m.bbox.y0)), y1: Math.max(...mots.map((m) => m.bbox.y1)),
          });
        }
      }
    }
  }
  return ordonner(lignes);
}

/**
 * Rangées de lettres repérées sur la photo mais absentes de la lecture : le
 * moteur saute parfois une ligne courte. À relire une par une.
 */
export function rangeesOubliees(rangees: Zone[], lues: LigneOcr[]): Zone[] {
  if (lues.length < 2) return [];
  const corps = lues.map((l) => l.y1 - l.y0).sort((a, b) => a - b)[lues.length >> 1];
  const x0 = Math.min(...lues.map((l) => l.x0)), x1 = Math.max(...lues.map((l) => l.x1));
  const manque = rangees.filter((r) => {
    const h = r.y1 - r.y0, ym = (r.y0 + r.y1) / 2;
    if (h < corps * 0.4 || h > corps * 3 || r.x1 - r.x0 < h * 1.2) return false;
    // À l'aplomb du texte lu : ailleurs, c'est un bord ou un détail d'image.
    if (r.x1 < x0 || r.x0 > x1) return false;
    return !lues.some((l) => ym > l.y0 - h * 0.2 && ym < l.y1 + h * 0.2 && r.x0 < l.x1 + h && r.x1 > l.x0 - h);
  });
  // Mots d'une même ligne → une seule relecture.
  const out: Zone[] = [];
  for (const r of manque.sort((a, b) => a.x0 - b.x0)) {
    const meme = out.find((o) => Math.min(o.y1, r.y1) - Math.max(o.y0, r.y0) > (r.y1 - r.y0) * 0.5 && r.x0 - o.x1 < (r.y1 - r.y0) * 3);
    if (meme) { meme.x1 = Math.max(meme.x1, r.x1); meme.y0 = Math.min(meme.y0, r.y0); meme.y1 = Math.max(meme.y1, r.y1); }
    else out.push({ ...r });
  }
  // Les plus longues d'abord : ce sont les plus sûrement du texte.
  return out.sort((a, b) => (b.x1 - b.x0) - (a.x1 - a.x0)).slice(0, 8);
}

/** Abscisse d'une gouttière verticale séparant deux vraies colonnes, sinon null. */
function gouttiere(l: LigneOcr[]): number | null {
  if (l.length < 4) return null;
  const tri = [...l].sort((a, b) => a.x0 - b.x0);
  const h = [...l].map((e) => e.corps).sort((a, b) => a - b)[l.length >> 1];
  let droite = tri[0].x1;
  for (let i = 1; i < tri.length; i++) {
    if (tri[i].x0 - droite > h * 0.8) {
      const g = tri.slice(0, i), d = tri.slice(i);
      // Deux colonnes se lisent côte à côte : elles se recouvrent en hauteur.
      const y0 = Math.max(Math.min(...g.map((e) => e.y0)), Math.min(...d.map((e) => e.y0)));
      const y1 = Math.min(Math.max(...g.map((e) => e.y1)), Math.max(...d.map((e) => e.y1)));
      if (g.length >= 2 && d.length >= 2 && y1 - y0 > h * 2) return (droite + tri[i].x0) / 2;
    }
    droite = Math.max(droite, tri[i].x1);
  }
  return null;
}

/** Ordre de lecture : colonnes de gauche à droite, titre commun au-dessus d'abord. */
export function ordonner(lignes: LigneOcr[]): LigneOcr[] {
  let colonne = 0;
  const parHauteur = (l: LigneOcr[]) => [...l].sort((a, b) => {
    const recouvre = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    return recouvre > Math.min(a.y1 - a.y0, b.y1 - b.y0) * 0.6 ? a.x0 - b.x0 : a.y0 - b.y0;
  });
  const lire = (l: LigneOcr[]): LigneOcr[] => {
    const x = gouttiere(l);
    if (x !== null) return [...lire(l.filter((e) => e.x0 < x)), ...lire(l.filter((e) => e.x0 >= x))];
    const tri = parHauteur(l);
    // Bandeau pleine largeur au-dessus (titre) ou au-dessous (crédits) des colonnes.
    for (let bord = 1; bord <= Math.min(12, tri.length - 4); bord++) {
      for (const haut of [bord, 0]) {
        const milieu = tri.slice(haut, tri.length - (bord - haut));
        if (gouttiere(milieu) !== null) {
          return [...lire(tri.slice(0, haut)), ...lire(milieu), ...lire(tri.slice(tri.length - (bord - haut)))];
        }
      }
    }
    if (!tri.length) return tri;
    colonne++;
    return tri.map((e) => ({ ...e, colonne }));
  };
  return lire(lignes);
}

/** Lecture d'un PGM par le moteur ; `psm` : 3 = page (défaut), 6 = bloc, 7 = une ligne, 8 = un nombre. */
export type Lecteur = (pgm: Uint8Array, psm?: 3 | 6 | 7 | 8) => Promise<BlocBrut[] | null>;

/** Lit un morceau de l'image, à l'échelle donnée, en coordonnées de l'image entière. */
async function lireZone(prep: ImagePreparee, z: Zone, marge: number, echelle: number, psm: 6 | 7, lire: Lecteur): Promise<BlocBrut[]> {
  const zone = {
    x0: Math.max(0, Math.round(z.x0 - marge)), y0: Math.max(0, Math.round(z.y0 - marge)),
    x1: Math.min(prep.width, Math.round(z.x1 + marge)), y1: Math.min(prep.height, Math.round(z.y1 + marge)),
  };
  if (zone.x1 - zone.x0 < 8 || zone.y1 - zone.y0 < 8) return [];
  const image = { data: prep.pgm.subarray(prep.pgm.length - prep.width * prep.height), width: prep.width, height: prep.height };
  const blocs = await lire(versPgm(rogner(image, zone, echelle)), psm) ?? [];
  const bbox = (b: Zone): Zone => ({
    x0: b.x0 / echelle + zone.x0, x1: b.x1 / echelle + zone.x0,
    y0: b.y0 / echelle + zone.y0, y1: b.y1 / echelle + zone.y0,
  });
  return blocs.map((b) => ({
    paragraphs: b.paragraphs.map((p) => ({
      lines: p.lines.map((l) => ({
        bbox: bbox(l.bbox),
        words: l.words.map((m) => ({ ...m, bbox: bbox(m.bbox) })),
        rowAttributes: l.rowAttributes && {
          rowHeight: l.rowAttributes.rowHeight / echelle, descenders: l.rowAttributes.descenders / echelle, ascenders: l.rowAttributes.ascenders / echelle,
        },
      })),
    })),
  }));
}

const PETITS_MOTS = new Set("le la les l un une des du de d au aux et en à the a an of and in on to".split(" "));
const cle = (m: string) => m.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
const motsDe = (t: string) => cle(t).match(/[\p{L}]+/gu) ?? [];

/**
 * Lettres de titre, énormes à côté du texte courant : le moteur les lit mal à
 * cette taille. On les relit à deux échelles et on garde la version la plus
 * crédible — confiance du moteur, plus un avantage aux mots que le texte
 * courant emploie aussi (« LA PEINTURE » plutôt que « LAPEINTURE »).
 */
async function relireTitres(prep: ImagePreparee, lignes: LigneOcr[], lire: Lecteur): Promise<LigneOcr[]> {
  const tri = lignes.map((l) => l.corps).sort((a, b) => a - b);
  const courant = tri[tri.length >> 1];
  const grandes = lignes.filter((l) => l.corps > courant * 1.9);
  if (lignes.length < 5 || !grandes.length || grandes.length > 4 || grandes.every((l) => l.confiance > 93)) return lignes;
  const reste = lignes.filter((l) => !grandes.includes(l));
  const lexique = new Set(reste.flatMap((l) => motsDe(l.texte)));
  const note = (ls: LigneOcr[]) => {
    const mots = ls.flatMap((l) => motsDe(l.texte));
    const n = mots.reduce((t, m) => t + m.length, 0);
    if (!n) return 0;
    const connus = mots.reduce((t, m) => t + (lexique.has(m) || PETITS_MOTS.has(m) ? m.length : 0), 0);
    return ls.reduce((t, l) => t + l.confiance * alnum(l.texte), 0) / ls.reduce((t, l) => t + alnum(l.texte), 0) + 50 * connus / n;
  };
  const zone = {
    x0: Math.min(...grandes.map((l) => l.x0)), y0: Math.min(...grandes.map((l) => l.y0)),
    x1: Math.max(...grandes.map((l) => l.x1)), y1: Math.max(...grandes.map((l) => l.y1)),
  };
  // Titres épars dans la page : le bloc commun engloberait du texte courant.
  if (reste.some((l) => l.y0 < zone.y1 && l.y1 > zone.y0 && l.x0 < zone.x1 && l.x1 > zone.x0)) return lignes;
  const corps = Math.max(...grandes.map((l) => l.corps));
  const lettres = grandes.reduce((t, l) => t + alnum(l.texte), 0);
  let mieux = grandes, score = note(grandes);
  for (const echelle of [1, Math.min(0.8, courant * 1.4 / corps)]) {
    const relu = await lireZone(prep, zone, corps * 0.25, echelle, 6, lire);
    await relireNombres(prep, relu, lire);
    const lus = lignesFiables(relu, true)
      .map((l) => ({ ...l, colonne: grandes[0].colonne }));
    // Une relecture qui perd des lettres n'est pas meilleure, même plus sûre d'elle.
    if (lus.reduce((t, l) => t + alnum(l.texte), 0) < lettres * 0.85) continue;
    const s = note(lus);
    if (s > score) { mieux = lus; score = s; }
  }
  const place = lignes.indexOf(grandes[0]);
  return [...lignes.slice(0, place).filter((l) => !grandes.includes(l)), ...mieux, ...lignes.slice(place).filter((l) => !grandes.includes(l))];
}

/** Lit l'image préparée, puis relit ce que le moteur a sauté ou mal vu. */
export async function lirePreparee(prep: ImagePreparee, lire: Lecteur): Promise<LigneOcr[]> {
  const blocs = await lire(prep.pgm) ?? [];
  const lignes = lignesFiables(blocs);
  for (const r of rangeesOubliees(prep.rangees, lignes)) {
    const relu = await lireZone(prep, r, (r.y1 - r.y0) * 0.5, 1, 7, lire);
    if (lignesFiables(relu).length) blocs.push(...relu);
  }
  await relireNombres(prep, blocs, lire);
  return relireTitres(prep, lignesFiables(blocs), lire);
}
