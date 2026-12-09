import type { CloudImage } from "@/app/api/library/cloud/route";

export type CloudMode =
  | "tags" | "ia" | "couleur" | "categorie" | "annee" | "format" | "usage" | "import";

export interface CloudPoint {
  x: number;
  y: number;
  z: number;
}

/** Repère visuel d'un mode (nom de groupe ou graduation), placé dans la scène. */
export interface CloudLabel {
  texte: string;
  x: number;
  y: number;
  z: number;
  /** Priorité d'affichage quand les libellés se chevauchent (plus grand = d'abord). */
  importance?: number;
}

export interface CloudLayout {
  points: CloudPoint[];
  labels: CloudLabel[];
}

const RAYON = 60;
/**
 * Distance minimale visée entre deux centres de vignettes. Une vignette
 * carrée mesure 7 unités : à 9, deux voisines gardent 2 unités d'air même
 * avec le léger désordre ajouté pour casser l'effet de grille.
 */
const PAS = 9;

// ── Hasard reproductible ────────────────────────────────────────────────────
//
// Le même id / tag donne TOUJOURS la même valeur, d'une session à l'autre et
// d'un appareil à l'autre. Sans ça, le nuage se réorganiserait à chaque
// ouverture et on ne pourrait rien y mémoriser spatialement.
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function direction(cle: string): CloudPoint {
  const a = hash(cle);
  const b = hash(cle + "#");
  // Répartition UNIFORME sur la sphère : tirer directement deux angles
  // tasserait les directions aux pôles.
  const u = (a % 10000) / 10000;
  const v = (b % 10000) / 10000;
  const theta = 2 * Math.PI * u;
  const phi = Math.acos(2 * v - 1);
  return {
    x: Math.sin(phi) * Math.cos(theta),
    y: Math.cos(phi),
    z: Math.sin(phi) * Math.sin(theta),
  };
}

function alea(cle: string, sel: string): number {
  return (hash(cle + sel) % 10000) / 10000;
}

/** Désordre de ±amp, propre à l'image : casse l'alignement sans rien chevaucher. */
function bruit(id: string, sel: string, amp = 0.7): number {
  return (alea(id, sel) - 0.5) * 2 * amp;
}

const parId = (a: CloudImage, b: CloudImage) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const parCle = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * k-ième point d'une spirale de Vogel (disque) de pas `c`. Le rang k est
 * attribué par id croissant : les ids (cuid) croissent avec le temps, donc une
 * image nouvelle prend la DERNIÈRE place et ne pousse personne.
 */
function vogel(k: number, c: number): [number, number] {
  const r = c * Math.sqrt(k + 0.5);
  const a = k * 2.399963229728653;
  return [Math.cos(a) * r, Math.sin(a) * r];
}
/** Pas de Vogel garantissant ~PAS entre voisins (mesuré : voisin le plus proche ≥ 1,6·c). */
const C_VOGEL = PAS / 1.55;
const rayonVogel = (n: number, c = C_VOGEL) => c * Math.sqrt(Math.max(1, n) + 0.5);

// ── Boules de réseau : amas sans chevauchement ──────────────────────────────

const cacheReseau = new Map<number, [number, number, number][]>();
/** Nœuds d'un réseau cubique de pas PAS, triés du centre vers le bord (ordre total). */
function noeuds(n: number): [number, number, number][] {
  let m = 1;
  for (const [cap, l] of cacheReseau) if (cap >= n) return l.slice(0, n);
  while ((4 / 3) * Math.PI * m ** 3 < n * 1.2 + 8) m++;
  const out: [number, number, number][] = [];
  for (let i = -m; i <= m; i++) for (let j = -m; j <= m; j++) for (let k = -m; k <= m; k++) {
    if (i * i + j * j + k * k <= m * m) out.push([i * PAS, j * PAS, k * PAS]);
  }
  out.sort((a, b) => (a[0] ** 2 + a[1] ** 2 + a[2] ** 2) - (b[0] ** 2 + b[1] ** 2 + b[2] ** 2)
    || a[1] - b[1] || a[0] - b[0] || a[2] - b[2]);
  cacheReseau.set(out.length, out);
  return out.slice(0, n);
}

/** Rayon d'une boule de n nœuds : croît comme ∛n (densité constante). */
function rayonBoule(n: number): number {
  const l = noeuds(n);
  let r = 0;
  for (const p of l) r = Math.max(r, Math.hypot(p[0], p[1], p[2]));
  return r + PAS * 0.6;
}

interface Amas { cle: string; membres: CloudImage[]; centre: CloudPoint; rayon: number }

/**
 * Pose des boules sans chevauchement : la première au centre, chacune des
 * suivantes au plus près de l'origine parmi 96 directions fixes, juste au-delà
 * de toutes les boules déjà posées. Déterministe (ordre par effectif, puis clé).
 */
function poserAmas(groupes: Map<string, CloudImage[]>, central?: string, marge = 12): Amas[] {
  const cles = [...groupes.keys()].sort((a, b) =>
    (a === central ? -1 : 0) - (b === central ? -1 : 0)
    || groupes.get(b)!.length - groupes.get(a)!.length || parCle(a, b));
  const dirs: CloudPoint[] = [];
  const ND = 96;
  for (let i = 0; i < ND; i++) {
    const y = 1 - (2 * (i + 0.5)) / ND;
    const r = Math.sqrt(1 - y * y);
    const a = i * 2.399963229728653;
    // Aplatit légèrement la pile : un amas posé « dessus » se lit mal à l'écran.
    dirs.push({ x: Math.cos(a) * r, y: y * 0.7, z: Math.sin(a) * r });
  }
  const poses: Amas[] = [];
  for (const cle of cles) {
    const membres = [...groupes.get(cle)!].sort(parId);
    const rayon = rayonBoule(membres.length);
    if (poses.length === 0) { poses.push({ cle, membres, centre: { x: 0, y: 0, z: 0 }, rayon }); continue; }
    let meilleur: CloudPoint | null = null, mt = Infinity;
    for (const d0 of dirs) {
      const nd = Math.hypot(d0.x, d0.y, d0.z);
      const u = { x: d0.x / nd, y: d0.y / nd, z: d0.z / nd };
      // Plus petit t tel que la boule posée en t·u soit hors de toutes les autres.
      let t = 0;
      for (let passe = 0; passe < 4; passe++) {
        for (const p of poses) {
          const min = rayon + p.rayon + marge;
          const dx = u.x * t - p.centre.x, dy = u.y * t - p.centre.y, dz = u.z * t - p.centre.z;
          if (dx * dx + dy * dy + dz * dz >= min * min) continue;
          const b = u.x * p.centre.x + u.y * p.centre.y + u.z * p.centre.z;
          const c2 = p.centre.x ** 2 + p.centre.y ** 2 + p.centre.z ** 2 - min * min;
          t = Math.max(t, b + Math.sqrt(Math.max(0, b * b - c2)) + 0.01);
        }
      }
      if (t < mt - 1e-9) { mt = t; meilleur = { x: u.x * t, y: u.y * t, z: u.z * t }; }
    }
    poses.push({ cle, membres, centre: meilleur!, rayon });
  }
  return poses;
}

/** Remplit chaque amas avec ses membres, par id croissant, du centre vers le bord. */
function remplirAmas(amas: Amas[], index: Map<string, number>, points: CloudPoint[]) {
  for (const a of amas) {
    const l = noeuds(a.membres.length);
    // Rotation propre à l'amas : un réseau cubique vu de face se lirait comme une grille.
    const ang = (hash("rot:" + a.cle) % 6283) / 1000;
    const c = Math.cos(ang), s = Math.sin(ang);
    a.membres.forEach((img, k) => {
      const [x, y, z] = l[k];
      points[index.get(img.id)!] = {
        x: a.centre.x + x * c - z * s + bruit(img.id, "x"),
        y: a.centre.y + y + bruit(img.id, "y"),
        z: a.centre.z + x * s + z * c + bruit(img.id, "z"),
      };
    });
  }
}

function indexer(images: CloudImage[]): Map<string, number> {
  return new Map(images.map((img, i) => [img.id, i]));
}

// ── Mode sémantique : nuage continu ─────────────────────────────────────────
//
// Chaque TAG reçoit une direction fixe ; une image se place à la moyenne des
// directions de ses tags. Deux images qui partagent des tags tombent donc
// naturellement près l'une de l'autre, et plus elles en partagent, plus elles
// sont proches — sans avoir à désigner un tag « principal ».
function dispositionTags(images: CloudImage[]): CloudLayout {
  const points = images.map((img) => {
    if (img.g.length === 0) {
      // Sans tag, une image n'a aucune raison d'être quelque part : on la met
      // en périphérie plutôt qu'au centre, où elle brouillerait les voisinages.
      const d = direction(img.id);
      const r = RAYON * (1.35 + 0.35 * alea(img.id, "r"));
      return { x: d.x * r, y: d.y * r, z: d.z * r };
    }
    let x = 0, y = 0, z = 0;
    for (const t of img.g) {
      const d = direction(t);
      x += d.x; y += d.y; z += d.z;
    }
    const n = Math.hypot(x, y, z) || 1;
    // Le rayon varie selon l'image pour que celles qui ont exactement les
    // mêmes tags ne se superposent pas en un seul point.
    const r = RAYON * (0.5 + 0.6 * alea(img.id, "r"));
    return { x: (x / n) * r, y: (y / n) * r, z: (z / n) * r };
  });

  const compte = new Map<string, number>();
  for (const img of images) for (const t of img.g) compte.set(t, (compte.get(t) ?? 0) + 1);
  const labels = [...compte.entries()]
    .sort((a, b) => b[1] - a[1] || parCle(a[0], b[0]))
    .slice(0, 12)
    .map(([t, n]) => {
      const d = direction(t);
      const r = RAYON * 1.55;
      return { texte: t, x: d.x * r, y: d.y * r, z: d.z * r, importance: n };
    });

  return { points: espacer(points, images), labels };
}

// ── Mode IA : groupes calculés côté serveur (embeddings SigLIP) ─────────────
//
// Les positions arrivent toutes faites (`img.ia`, voir lib/moodboard/cloudIa.ts) ;
// ici on ne fait que nommer les groupes et ranger les images pas encore
// analysées dans un anneau à part.

/**
 * Nom d'un groupe : ses 1 à 3 tags les plus CARACTÉRISTIQUES — fréquence dans
 * le groupe rapportée à la fréquence dans la bibliothèque. Un tag porté par
 * toute la bibliothèque ne dit rien d'un groupe ; un tag rare mais concentré
 * dans le groupe le décrit. Seuil de support : au moins 2 images et 10 % du
 * groupe, sans quoi une image isolée nommerait tout le groupe.
 */
export function nommerGroupes(groupes: CloudImage[][], toutes: CloudImage[]): string[] {
  const N = Math.max(1, toutes.length);
  const freqLib = new Map<string, number>();
  for (const img of toutes) for (const t of new Set(img.g)) freqLib.set(t, (freqLib.get(t) ?? 0) + 1);
  const freqCat = new Map<string, number>();
  for (const img of toutes) if (img.c) freqCat.set(img.c, (freqCat.get(img.c) ?? 0) + 1);

  const freqSug = new Map<string, number>();
  for (const img of toutes) for (const t of new Set(img.sg ?? [])) freqSug.set(t, (freqSug.get(t) ?? 0) + 1);

  const candidats = groupes.map((g) => {
    const n = Math.max(1, g.length);
    const classer = (valeurs: (img: CloudImage) => Iterable<string>, lib: Map<string, number>) => {
      const compte = new Map<string, number>();
      for (const img of g) for (const t of new Set(valeurs(img))) compte.set(t, (compte.get(t) ?? 0) + 1);
      return [...compte.entries()]
        .filter(([, c]) => c >= Math.max(2, Math.ceil(0.1 * n)) || (n < 4 && c >= 1))
        // Ratio de fréquences, pondéré par la racine du support pour qu'un tag
        // présent sur la moitié du groupe batte un tag présent sur deux images.
        .map(([t, c]) => ({ t, s: ((c / n) / ((lib.get(t) ?? c) / N)) * Math.sqrt(c / n) }))
        .sort((a, b) => b.s - a.s || parCle(a.t, b.t));
    };
    // Tags posés d'abord ; à défaut (groupe d'images non taguées), les
    // suggestions de l'analyse IA, puis la catégorie.
    const tags = classer((img) => img.g, freqLib);
    return {
      termes: tags.length ? tags : classer((img) => img.sg ?? [], freqSug),
      cats: classer((img) => (img.c ? [img.c] : []), freqCat),
    };
  });

  const noms: string[] = [];
  const pris = new Set<string>();
  candidats.forEach(({ termes, cats }, i) => {
    let nom = "";
    if (termes.length) {
      const meilleur = termes[0].s;
      const retenus = termes.filter((c) => c.s >= meilleur * 0.5).slice(0, 3).map((c) => c.t);
      // Deux groupes au même nom : on ajoute un terme de plus pour les distinguer.
      let k = Math.min(retenus.length, 2);
      nom = retenus.slice(0, Math.max(1, k)).join(" · ");
      // Libellé trop long pour l'écran : le terme le plus caractéristique suffit.
      if (nom.length > 34) { k = 1; nom = retenus[0]; }
      while (pris.has(nom) && k < Math.min(3, termes.length)) {
        k++;
        nom = termes.slice(0, k).map((c) => c.t).join(" · ");
      }
    }
    // Ni tag ni suggestion communs : la catégorie la plus caractéristique,
    // sinon un numéro — un groupe n'est jamais anonyme.
    if (!nom && cats.length) nom = cats[0].t;
    if (!nom || pris.has(nom)) nom = nom ? `${nom} (${i + 1})` : `Groupe ${i + 1}`;
    pris.add(nom);
    noms.push(nom);
  });
  return noms;
}

function dispositionIa(images: CloudImage[]): CloudLayout {
  const points: CloudPoint[] = new Array(images.length);
  const groupes = new Map<number, number[]>();
  const enAttente: number[] = [];
  images.forEach((img, i) => {
    if (img.ia) {
      points[i] = { x: img.ia[0], y: img.ia[1], z: img.ia[2] };
      const l = groupes.get(img.ia[3]);
      if (l) l.push(i); else groupes.set(img.ia[3], [i]);
    } else enAttente.push(i);
  });

  const ids = [...groupes.keys()].sort((a, b) => a - b);
  const noms = nommerGroupes(ids.map((c) => groupes.get(c)!.map((i) => images[i])), images);
  const labels: CloudLabel[] = [];
  let etendue = 0;
  ids.forEach((c, j) => {
    const m = groupes.get(c)!;
    let x = 0, y = 0, z = 0;
    for (const i of m) { x += points[i].x; y += points[i].y; z += points[i].z; }
    x /= m.length; y /= m.length; z /= m.length;
    let r = 0;
    for (const i of m) {
      r = Math.max(r, Math.hypot(points[i].x - x, points[i].y - y, points[i].z - z));
      etendue = Math.max(etendue, Math.hypot(points[i].x, points[i].y, points[i].z));
    }
    labels.push({ texte: noms[j], x, y: y + r + 6, z, importance: m.length });
  });

  // Anneau « En attente d'analyse » : autour du nuage, à plat, par id.
  if (enAttente.length) {
    enAttente.sort((a, b) => parId(images[a], images[b]));
    const R = Math.max(etendue + 30, (enAttente.length * PAS * 1.15) / (2 * Math.PI), 40);
    enAttente.forEach((i, k) => {
      const a = (2 * Math.PI * k) / enAttente.length;
      points[i] = { x: Math.cos(a) * R, y: bruit(images[i].id, "y", 1.5), z: Math.sin(a) * R };
    });
    labels.push({ texte: "En attente d'analyse", x: R, y: 10, z: 0, importance: enAttente.length });
  }
  return { points, labels };
}

// ── Mode couleur : roue des teintes, remplie du centre vers l'extérieur ─────
//
// Angle = teinte, hauteur = luminosité (valeurs ABSOLUES, par tranches fixes),
// et chaque case (secteur de teinte × tranche de luminosité) se remplit vers
// l'extérieur, une place par image, par id croissant. Conséquences :
//  - la position d'une image ne dépend que de sa couleur et des images PLUS
//    ANCIENNES de sa case : un import ne déplace aucune image existante ;
//  - deux cases voisines s'éloignent l'une de l'autre en grandissant (rayons
//    divergents) : aucun chevauchement possible, et la longueur d'un rayon
//    se lit comme un histogramme.
// Les images neutres ont leur propre secteur gris au lieu d'échouer dans le
// rouge (teinte 0 par défaut).

const SECTEURS = 12;
const ARC_TEINTES = (280 / 360) * 2 * Math.PI;
const DEBUT_GRIS = (290 / 360) * 2 * Math.PI;
const ARC_GRIS = (60 / 360) * 2 * Math.PI;
/** Teinte où la roue est coupée (violet-magenta, la moins peuplée). */
const COUPURE = 0.83;
const BANDES = 8;
const RANGEES = 2;
const H_BANDE = RANGEES * PAS + 4;
const R0_COULEUR = 30;
/** Chroma moyen pondéré sous lequel une image est neutre (mesuré : ~ 2/3 de la bibliothèque). */
const SEUIL_NEUTRE = 0.04;

interface Teinte { neutre: boolean; h: number; l: number }

/**
 * Teinte d'une image : moyenne circulaire des teintes de la palette, pondérée
 * par le POURCENTAGE de chaque couleur × son chroma (un gris n'a pas de teinte
 * à donner). La luminosité est la moyenne pondérée par le pourcentage.
 */
export function teinteImage(img: CloudImage): Teinte {
  let sw = 0, sc = 0, sl = 0, cx = 0, cy = 0;
  img.col.forEach((hex, i) => {
    const w = img.cp?.[i] ?? 1 / (i + 1);
    const c = hexToHsl(hex);
    const chroma = c.s * (1 - Math.abs(2 * c.l - 1));
    sw += w; sc += w * chroma; sl += w * c.l;
    cx += w * chroma * Math.cos(2 * Math.PI * c.h);
    cy += w * chroma * Math.sin(2 * Math.PI * c.h);
  });
  if (sw === 0) return { neutre: true, h: 0, l: 0.5 };
  const h = ((Math.atan2(cy, cx) / (2 * Math.PI)) % 1 + 1) % 1;
  return { neutre: sc / sw < SEUIL_NEUTRE, h, l: sl / sw };
}

const angleTeinte = (h: number) => ((((h - COUPURE) % 1) + 1) % 1) * ARC_TEINTES;

function dispositionCouleur(images: CloudImage[]): CloudLayout {
  const cases = new Map<string, number[]>();
  const info = images.map((img) => teinteImage(img));
  info.forEach((t, i) => {
    // Tranche de luminosité sur √l : la bibliothèque est très sombre (médiane
    // 0,04), une échelle linéaire mettrait presque tout dans la 1re tranche.
    const b = Math.min(BANDES - 1, Math.floor(Math.sqrt(Math.max(0, t.l)) * BANDES));
    const s = t.neutre ? -1 : Math.min(SECTEURS - 1, Math.floor((angleTeinte(t.h) / ARC_TEINTES) * SECTEURS));
    const k = `${s}:${b}`;
    const l = cases.get(k);
    if (l) l.push(i); else cases.set(k, [i]);
  });

  const points: CloudPoint[] = new Array(images.length);
  for (const [k, membres] of cases) {
    const [s, b] = k.split(":").map(Number);
    const debut = s < 0 ? DEBUT_GRIS : (s * ARC_TEINTES) / SECTEURS;
    const arc = s < 0 ? ARC_GRIS : ARC_TEINTES / SECTEURS;
    const yBande = (b - (BANDES - 1) / 2) * H_BANDE;
    membres.sort((a, c) => parId(images[a], images[c]));
    let couche = 0, reste = 0, cols = 0, r = 0;
    membres.forEach((i, rang) => {
      // Place n° rang : couches successives vers l'extérieur ; chaque couche
      // offre RANGEES × (arc·r / PAS) places, toujours la même géométrie.
      if (rang === 0 || reste === 0) {
        if (rang > 0) couche++;
        r = R0_COULEUR + couche * PAS;
        cols = Math.max(1, Math.floor((r * arc) / PAS));
        reste = cols * RANGEES;
      }
      const pos = cols * RANGEES - reste;
      reste--;
      const col = pos % cols, rangee = Math.floor(pos / cols);
      const a = debut + ((col + 0.5) * arc) / cols;
      const id = images[i].id;
      points[i] = {
        x: Math.cos(a) * r + bruit(id, "x"),
        y: yBande + (rangee - (RANGEES - 1) / 2) * PAS + bruit(id, "y"),
        z: Math.sin(a) * r + bruit(id, "z"),
      };
    });
  }

  const haut = ((BANDES - 1) / 2) * H_BANDE + PAS * 1.5;
  const labels: CloudLabel[] = [
    ["Rouge", 0], ["Orange", 1 / 12], ["Jaune", 1 / 6], ["Vert", 1 / 3],
    ["Cyan", 1 / 2], ["Bleu", 2 / 3], ["Violet", 0.76],
  ].map(([texte, h]) => {
    const a = angleTeinte(h as number);
    return { texte: texte as string, x: Math.cos(a) * (R0_COULEUR - 8), y: haut, z: Math.sin(a) * (R0_COULEUR - 8), importance: 2 };
  });
  const aG = DEBUT_GRIS + ARC_GRIS / 2;
  labels.push({ texte: "Neutres", x: Math.cos(aG) * (R0_COULEUR - 8), y: haut, z: Math.sin(aG) * (R0_COULEUR - 8), importance: 3 });
  labels.push({ texte: "Clair", x: 0, y: haut, z: 0, importance: 1 });
  labels.push({ texte: "Sombre", x: 0, y: -haut, z: 0, importance: 1 });
  return { points, labels };
}

// ── Mode format : axe log(ratio), une colonne par format ────────────────────
//
// Ratio largeur/hauteur quantifié en log (pas de 0,12, soit ~12 %), chaque
// valeur a une abscisse FIXE (table indépendante des données) et ses images
// forment un disque perpendiculaire à l'axe, rempli par id croissant — un
// import ne déplace personne. L'écart entre deux colonnes voisines suit la
// largeur réelle des vignettes à ce format, pour que les panoramiques ne
// débordent pas sur la colonne d'à côté.
const PAS_LOG = 0.12;
const Q_MAX = Math.ceil(Math.log(8) / PAS_LOG);
const X_FORMAT: number[] = (() => {
  const x = new Array<number>(2 * Q_MAX + 1).fill(0);
  for (let q = 1; q <= Q_MAX; q++) {
    const rm = Math.exp((q - 0.5) * PAS_LOG);
    x[Q_MAX + q] = x[Q_MAX + q - 1] + Math.max(PAS + 1, 7 * Math.sqrt(rm) + 3);
    x[Q_MAX - q] = x[Q_MAX - q + 1] - (PAS + 1);
  }
  return x;
})();
const xFormat = (r: number) => {
  const q = Math.max(-Q_MAX, Math.min(Q_MAX, Math.round(Math.log(r) / PAS_LOG)));
  return { q, x: X_FORMAT[Q_MAX + q] };
};
const X_INCONNU = X_FORMAT[0] - 40;

function dispositionFormat(images: CloudImage[]): CloudLayout {
  const colonnes = new Map<number, number[]>();
  images.forEach((img, i) => {
    const q = img.w && img.h ? xFormat(img.w / img.h).q : 9999;
    const l = colonnes.get(q);
    if (l) l.push(i); else colonnes.set(q, [i]);
  });
  const points: CloudPoint[] = new Array(images.length);
  let rMax = 0;
  for (const [q, membres] of colonnes) {
    membres.sort((a, b) => parId(images[a], images[b]));
    const r = q === 9999 ? 1 : Math.exp(q * PAS_LOG);
    // Vignettes en portrait plus hautes que larges : le disque s'élargit.
    const c = Math.max(C_VOGEL, (7 / Math.sqrt(r) + 2) / 1.55);
    const x = q === 9999 ? X_INCONNU : X_FORMAT[Q_MAX + q];
    rMax = Math.max(rMax, rayonVogel(membres.length, c));
    membres.forEach((i, k) => {
      const [u, v] = vogel(k, c);
      const id = images[i].id;
      points[i] = { x: x + bruit(id, "x", 0.5), y: u + bruit(id, "y"), z: v + bruit(id, "z") };
    });
  }
  const y = rMax + 10;
  const labels: CloudLabel[] = [
    ["Portrait", 0.7], ["Carré", 1], ["Paysage", 1.5], ["Panoramique", 2.8],
  ].map(([texte, r]) => ({ texte: texte as string, x: xFormat(r as number).x, y, z: 0, importance: 3 }));
  if (colonnes.has(9999)) labels.push({ texte: "Format inconnu", x: X_INCONNU, y, z: 0, importance: 1 });
  return { points, labels };
}

// ── Modes à amas : catégorie et utilisation ────────────────────────────────

function dispositionAmas(images: CloudImage[], cleDe: (img: CloudImage) => string, central?: string): CloudLayout {
  const groupes = new Map<string, CloudImage[]>();
  for (const img of images) {
    const k = cleDe(img);
    const l = groupes.get(k);
    if (l) l.push(img); else groupes.set(k, [img]);
  }
  const amas = poserAmas(groupes, central);
  const points: CloudPoint[] = new Array(images.length);
  remplirAmas(amas, indexer(images), points);
  const labels = amas.map((a) => ({
    texte: a.cle, x: a.centre.x, y: a.centre.y + a.rayon + 4, z: a.centre.z, importance: a.membres.length,
  }));
  return { points, labels };
}

const SANS_CATEGORIE = "Sans catégorie";
const JAMAIS = "Jamais utilisée";

// ── Mode année : frise par RANG, pas par valeur ─────────────────────────────
//
// Une échelle linéaire de 1600 à 2024 est inexploitable ici : la bibliothèque
// est massivement contemporaine. On classe donc les années PRÉSENTES par rang.
function dispositionAnnee(images: CloudImage[]): CloudLayout {
  const annees = [...new Set(images.map((i) => i.y).filter((y): y is number => y != null))]
    .sort((a, b) => a - b);
  const rang = new Map(annees.map((y, i) => [y, i]));
  const der = Math.max(1, annees.length - 1);
  const HAUT = 3.8 * RAYON;
  const hauteurDe = (y: number) => ((rang.get(y)! / der) - 0.5) * HAUT;
  const ySansDate = -HAUT / 2 - 40;

  const parAnnee = new Map<number | null, CloudImage[]>();
  for (const img of images) {
    const l = parAnnee.get(img.y);
    if (l) l.push(img); else parAnnee.set(img.y, [img]);
  }
  const index = indexer(images);
  const points: CloudPoint[] = new Array(images.length);
  for (const [annee, membres] of parAnnee) {
    // Rang dans la spirale par id : indépendant de l'ordre de la réponse.
    membres.sort(parId);
    const total = membres.length;
    membres.forEach((img, n) => {
      const i = index.get(img.id)!;
      if (annee == null) {
        // Sans date : un disque à part, nettement SOUS la frise.
        const [u, v] = vogel(n, C_VOGEL);
        points[i] = { x: u, y: ySansDate + bruit(img.id, "h", 1), z: v };
        return;
      }
      // Disque de Vogel de rayon proportionnel à √effectif (densité constante).
      const angle = n * 2.399963;
      const rMax = RAYON * 0.22 * Math.sqrt(total);
      const r = 4 + rMax * Math.sqrt((n + 0.5) / total);
      points[i] = {
        x: Math.cos(angle) * r,
        y: hauteurDe(annee) + (alea(img.id, "h") - 0.5) * (HAUT / Math.max(6, der)) * 0.33,
        z: Math.sin(angle) * r,
      };
    });
  }

  const pas = Math.max(1, Math.ceil(annees.length / 8));
  const labels: CloudLabel[] = [];
  for (let i = 0; i < annees.length; i += pas) {
    labels.push({ texte: String(annees[i]), x: RAYON * 1.05, y: hauteurDe(annees[i]), z: 0, importance: parAnnee.get(annees[i])!.length });
  }
  const sansDate = parAnnee.get(null)?.length ?? 0;
  if (sansDate) {
    // Aligné sur son disque : même hauteur, au bord.
    labels.push({ texte: "Sans date", x: rayonVogel(sansDate) + 8, y: ySansDate, z: 0, importance: sansDate });
  }
  return { points: espacer(points, images), labels };
}

// ── Mode import : chronologie par mois de createdAt ─────────────────────────
const MOIS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
const PAS_MOIS = 16;

function dispositionImport(images: CloudImage[]): CloudLayout {
  const parMois = new Map<string, CloudImage[]>();
  for (const img of images) {
    const k = img.cr ?? "";
    const l = parMois.get(k);
    if (l) l.push(img); else parMois.set(k, [img]);
  }
  const mois = [...parMois.keys()].filter((k) => k).sort();
  const num = (k: string) => { const [a, m] = k.split("-").map(Number); return a * 12 + m - 1; };
  // Abscisse proportionnelle au temps, mais un trou de plus de 3 mois est
  // ramené à 3 : une image importée il y a deux ans ne doit pas étirer la frise.
  const xDe = new Map<string, number>();
  let x = 0;
  mois.forEach((k, i) => {
    if (i > 0) x += Math.min(3, num(k) - num(mois[i - 1])) * PAS_MOIS;
    xDe.set(k, x);
  });
  const decal = x / 2;
  const index = indexer(images);
  const points: CloudPoint[] = new Array(images.length);
  let rMax = 0;
  const labels: CloudLabel[] = [];
  const poser = (membres: CloudImage[], xm: number) => {
    membres.sort(parId);
    rMax = Math.max(rMax, rayonVogel(membres.length));
    membres.forEach((img, k) => {
      const [u, v] = vogel(k, C_VOGEL);
      points[index.get(img.id)!] = { x: xm + bruit(img.id, "x", 0.5), y: u, z: v };
    });
  };
  for (const k of mois) poser(parMois.get(k)!, xDe.get(k)! - decal);
  if (parMois.has("")) poser(parMois.get("")!, -decal - 3 * PAS_MOIS);
  for (const k of mois) {
    const [a, m] = k.split("-").map(Number);
    labels.push({ texte: `${MOIS[m - 1]} ${a}`, x: xDe.get(k)! - decal, y: 0, z: 0, importance: parMois.get(k)!.length });
  }
  for (const l of labels) l.y = rMax + 8;
  if (parMois.has("")) labels.push({ texte: "Date inconnue", x: -decal - 3 * PAS_MOIS, y: rMax + 8, z: 0, importance: 0 });
  return { points, labels };
}

// Écarte les points trop proches (modes à placement continu : sémantique,
// année). Grille de voisinage : O(n) par passe au lieu de O(n²). L'ordre de
// traitement suit l'id pour que le résultat ne dépende pas de l'ordre reçu.
function espacer(points: CloudPoint[], images: CloudImage[], passes = 12, minDist = PAS): CloudPoint[] {
  const p = points.map((q) => ({ ...q }));
  const ordre = images.map((_, i) => i).sort((a, b) => parId(images[a], images[b]));
  const min2 = minDist * minDist;
  const cellule = minDist;
  for (let passe = 0; passe < passes; passe++) {
    const grille = new Map<string, number[]>();
    const cle = (q: CloudPoint) =>
      `${Math.floor(q.x / cellule)},${Math.floor(q.y / cellule)},${Math.floor(q.z / cellule)}`;
    for (const i of ordre) {
      const k = cle(p[i]);
      const l = grille.get(k);
      if (l) l.push(i); else grille.set(k, [i]);
    }
    let bouge = false;
    for (const i of ordre) {
      const a = p[i];
      const cx = Math.floor(a.x / cellule), cy = Math.floor(a.y / cellule), cz = Math.floor(a.z / cellule);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        for (const j of grille.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? []) {
          if (j === i) continue;
          const b = p[j];
          let ex = b.x - a.x, ey = b.y - a.y, ez = b.z - a.z;
          let d2 = ex * ex + ey * ey + ez * ez;
          if (d2 >= min2) continue;
          if (d2 === 0) {
            // Points confondus : direction tirée de la paire d'ids.
            const d = direction(images[i].id + images[j].id);
            ex = d.x; ey = d.y; ez = d.z; d2 = 1e-6;
          }
          const d = Math.sqrt(d2) || 1e-3;
          const pousse = (minDist - d) / 2;
          const ux = ex / d, uy = ey / d, uz = ez / d;
          a.x -= ux * pousse; a.y -= uy * pousse; a.z -= uz * pousse;
          b.x += ux * pousse; b.y += uy * pousse; b.z += uz * pousse;
          bouge = true;
        }
      }
    }
    if (!bouge) break;
  }
  return p;
}

export function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return { h: 0, s: 0, l: 0.5 };
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  else if (max === g) h = ((b - r) / d + 2) / 6;
  else h = ((r - g) / d + 4) / 6;
  return { h, s, l };
}

export function calculerDisposition(images: CloudImage[], mode: CloudMode): CloudLayout {
  switch (mode) {
    case "ia": return dispositionIa(images);
    case "couleur": return dispositionCouleur(images);
    case "categorie": return dispositionAmas(images, (i) => i.c ?? SANS_CATEGORIE);
    case "annee": return dispositionAnnee(images);
    case "format": return dispositionFormat(images);
    // La 1re planche est la plus récemment modifiée (ordre fixé par la route).
    case "usage": return dispositionAmas(images, (i) => i.pl?.[0] ?? JAMAIS, JAMAIS);
    case "import": return dispositionImport(images);
    default: return dispositionTags(images);
  }
}

export const MODES: { id: CloudMode; label: string }[] = [
  { id: "tags", label: "Sémantique" },
  { id: "ia", label: "IA" },
  { id: "couleur", label: "Couleur" },
  { id: "categorie", label: "Catégorie" },
  { id: "annee", label: "Année" },
  { id: "format", label: "Format" },
  { id: "usage", label: "Utilisation" },
  { id: "import", label: "Import" },
];
