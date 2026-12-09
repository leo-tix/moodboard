import type { ImageElement } from "@/lib/moodboard/types";
import { disposerEnGrille, placerAuPremierCreux, type Boite } from "@/lib/moodboard/placement";

/** Image de la bibliothèque prête à être posée sur une planche. */
export type LibraryAddPayload = {
  inspirationId: string;
  storageKey: string;
  thumbnailKey?: string;
  title: string;
  width?: number | null;
  height?: number | null;
  isAnimated?: boolean;
};

/** Type MIME du glisser-déposer panneau → canvas (souris). */
export const LIBRARY_DRAG_MIME = "application/moodboard-item";

/**
 * Lit la charge d'un glisser-déposer : un objet (format historique, une seule
 * image) ou un tableau (sélection multiple). Tolérant : entrée invalide → [].
 */
export function parseLibraryDragData(raw: string): LibraryAddPayload[] {
  try {
    const data: unknown = JSON.parse(raw);
    const list = Array.isArray(data) ? data : [data];
    return list.filter(
      (d): d is LibraryAddPayload =>
        !!d && typeof d === "object" &&
        typeof (d as LibraryAddPayload).inspirationId === "string" &&
        typeof (d as LibraryAddPayload).storageKey === "string",
    );
  } catch {
    return [];
  }
}

/**
 * Taille d'une image posée. Seule : même règle qu'avant (largeur native bornée
 * 160–480). En lot : largeur commune, pour une grille régulière.
 */
export function tailleImage(item: LibraryAddPayload, enLot: boolean): { w: number; h: number; ratio: number } {
  const ratio = item.width && item.height ? item.width / item.height : 16 / 9;
  // Les images très verticales, à largeur commune, deviendraient immenses :
  // on borne aussi la hauteur.
  let w = enLot ? 320 : Math.min(480, Math.max(160, item.width ?? 320));
  if (enLot && w / ratio > 480) w = Math.max(120, Math.round(480 * ratio));
  return { w, h: Math.round(w / ratio), ratio };
}

/**
 * Construit les éléments image d'une insertion depuis la bibliothèque.
 *
 * - `auCurseur` : l'utilisateur a désigné l'endroit (dépôt) → le bloc est
 *   centré dessus, même s'il chevauche.
 * - sinon : autour de `centre` (centre de la vue), au premier creux libre,
 *   pour ne pas empiler les ajouts successifs.
 */
export function construireImagesBibliotheque(
  items: LibraryAddPayload[],
  opts: {
    centre: { x: number; y: number };
    auCurseur: boolean;
    occupees: Boite[];
    nextZ: () => number;
    makeId: () => string;
  },
): ImageElement[] {
  if (items.length === 0) return [];
  const enLot = items.length > 1;
  const tailles = items.map((it) => tailleImage(it, enLot));

  let positions: { x: number; y: number }[];
  if (!enLot) {
    const t = tailles[0];
    positions = [
      opts.auCurseur
        ? { x: opts.centre.x - t.w / 2, y: opts.centre.y - t.h / 2 }
        : placerAuPremierCreux(opts.occupees, t, opts.centre),
    ];
  } else {
    positions = disposerEnGrille(tailles, opts.centre, opts.auCurseur ? undefined : opts.occupees);
  }

  return items.map((item, i) => ({
    id: opts.makeId(),
    type: "image" as const,
    x: Math.round(positions[i].x),
    y: Math.round(positions[i].y),
    w: tailles[i].w,
    h: tailles[i].h,
    zIndex: opts.nextZ(),
    inspirationId: item.inspirationId,
    storageKey: item.storageKey,
    thumbnailKey: item.thumbnailKey,
    title: item.title,
    aspectRatio: tailles[i].ratio,
    isAnimated: item.isAnimated ?? false,
  }));
}

/**
 * Remplace l'image d'un élément en gardant sa place : même largeur, même coin
 * haut-gauche, hauteur recalculée sur le ratio de la nouvelle image (une image
 * déformée serait pire qu'un léger changement de hauteur).
 */
export function remplacerImage(el: ImageElement, item: LibraryAddPayload): ImageElement {
  const ratio = item.width && item.height ? item.width / item.height : el.aspectRatio ?? 16 / 9;
  return {
    ...el,
    inspirationId: item.inspirationId,
    storageKey: item.storageKey,
    thumbnailKey: item.thumbnailKey,
    title: item.title,
    aspectRatio: ratio,
    isAnimated: item.isAnimated ?? false,
    h: Math.round(el.w / ratio),
    crop: undefined, // un recadrage ne vaut que pour l'image d'origine
  };
}
