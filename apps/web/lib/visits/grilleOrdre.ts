import type { JournalTileType, TileWidth } from "@/lib/visits/bentoSpans";

// Place des tuiles À L'ÉCRAN, dans l'ordre du carnet.
//
// La grille est posée sans `dense` : le navigateur ne remonte jamais une tuile
// avant la précédente, l'ordre lu (gauche → droite, haut → bas) est celui du
// carnet. Le prix à payer serait un trou devant chaque bloc pleine largeur qui
// arrive sur deux colonnes inégales. Une tuile sans voisine prend donc toute la
// rangée ; sinon la plus courte des deux s'allonge.
//
// Une image seule sur sa rangée est montrée ENTIÈRE : la photo est déjà
// recadrée au bord de l'œuvre, la retailler amputerait l'œuvre. Sa rangée prend
// la hauteur de l'image au lieu d'un nombre de lignes (cf. rangeesDeGrille).
//
// À L'AFFICHAGE SEULEMENT : la disposition enregistrée garde le format choisi,
// et la tuile le retrouve dès qu'elle a de nouveau une voisine.

export interface TuileAPlacer {
  cle: string;
  type: JournalTileType;
  w: TileWidth;
  /** Lignes réellement occupées (texte : hauteur mesurée, replié ou non). */
  h: number;
  /** Hauteur dictée par le contenu : la largeur seule peut changer. */
  autoHauteur: boolean;
}

export interface PlaceTuile {
  w: TileWidth;
  h: number;
  /** Image seule sur sa rangée : hauteur tirée de son rapport, rien n'est coupé. */
  entiere?: true;
}

/** Au-delà, une photo étirée n'est plus qu'une bande : mieux vaut un blanc. */
const MAX_LIGNES_MEDIA = 3;

/** Seule sur sa rangée : pleine largeur, et une image entière. */
function seule(t: TuileAPlacer): PlaceTuile {
  return t.type === "image" || t.type === "sketch" ? { w: 2, h: 1, entiere: true } : { w: 2, h: t.h };
}

/** Rangées de la grille, dans l'ordre : `image` = hauteur de l'image qui l'occupe
 *  seule, `ligne` = hauteur normale. */
export function rangeesDeGrille(places: readonly PlaceTuile[]): ("ligne" | "image")[] {
  const fin = [0, 0];
  const images = new Set<number>();
  for (const p of places) {
    if (p.w === 2) {
      const debut = Math.max(fin[0], fin[1]);
      if (p.entiere) images.add(debut);
      fin[0] = fin[1] = debut + p.h;
    } else {
      fin[fin[0] <= fin[1] ? 0 : 1] += p.h;
    }
  }
  return Array.from({ length: Math.max(fin[0], fin[1]) }, (_, i) => (images.has(i) ? "image" : "ligne"));
}

/** Part de l'image perdue si elle remplissait un cadre d'un autre rapport. */
export function perteAuRemplissage(rapportImage: number, rapportCadre: number): number {
  return 1 - Math.min(rapportImage / rapportCadre, rapportCadre / rapportImage);
}

export function placerDansLOrdre(tuiles: readonly TuileAPlacer[]): Map<string, PlaceTuile> {
  const places = new Map<string, PlaceTuile>();
  // Tuiles d'une colonne posées depuis le dernier bloc pleine largeur.
  let rangee: TuileAPlacer[] = [];

  const combler = (tuilesRangee: TuileAPlacer[]) => {
    if (tuilesRangee.length === 0) return;
    const fin = [0, 0];
    const derniere: (TuileAPlacer | null)[] = [null, null];
    let debut = 0;
    for (const t of tuilesRangee) {
      // Même choix que le navigateur : la colonne la moins remplie, la gauche à
      // égalité.
      const col = fin[0] <= fin[1] ? 0 : 1;
      debut = fin[col];
      fin[col] += t.h;
      derniere[col] = t;
      places.set(t.cle, { w: 1, h: t.h });
    }
    const queue = tuilesRangee[tuilesRangee.length - 1];
    const courte = fin[0] < fin[1] ? 0 : 1;
    const voisine = derniere[courte];
    const manque = Math.abs(fin[0] - fin[1]);
    if (manque === 0) return;
    // Rien à côté de la dernière : elle prend la rangée, plutôt que d'étirer sa
    // voisine du dessus en une bande qui couperait l'œuvre. La décision ne
    // dépend pas de SA hauteur : celle d'un texte change avec sa largeur, la
    // mesure et le placement se relanceraient sans fin.
    if (!voisine || (voisine !== queue && debut >= fin[courte])) {
      places.set(queue.cle, seule(queue));
      combler(tuilesRangee.slice(0, -1));
      return;
    }
    const max = voisine.autoHauteur ? Infinity : Math.max(MAX_LIGNES_MEDIA, voisine.h);
    places.set(voisine.cle, { w: 1, h: Math.min(voisine.h + manque, max) });
  };

  for (const t of tuiles) {
    if (t.w === 2 || t.type === "separator") {
      combler(rangee);
      rangee = [];
      places.set(t.cle, { w: 2, h: t.h });
    } else {
      rangee.push(t);
      places.set(t.cle, { w: 1, h: t.h });
    }
  }
  // Fin du carnet : rien à combler, la prochaine prise viendra s'y poser.
  return places;
}
