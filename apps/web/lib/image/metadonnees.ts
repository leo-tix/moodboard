// Ce que l'app range dans Image.exifData (Json libre, aucun changement de
// schéma) — lu ici de façon défensive, jamais ailleurs.
import type { Prisma } from "@prisma/client";
import { estCadre, type Cadre } from "@/lib/capture/types";

/** Recadrage appliqué : `storageKey` est une version dérivée de l'original. */
export interface Recadrage {
  originalKey: string;
  cadre: Cadre;
  /** Octets de l'original — comptés dans Image.thumbnailSize (quota exact). */
  originalSize: number;
  /** Dimensions de l'original. */
  width: number;
  height: number;
}
/** Ancien fichier dérivé gardé parce qu'une planche l'affiche encore. */
export interface Annexe { key: string; size: number }
/** Mémoire d'une capture de visite. */
export interface InfosCapture {
  /** Texte de la note remplacée par cette photo — rendu si on reconvertit. */
  texte?: string;
  /** Titre/auteur/année posés par ce cartel ; `titre` = titre d'avant. */
  enrichi?: { par: string; titre: string };
}

const objet = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

export function lireRecadrage(exif: unknown): Recadrage | null {
  const r = objet(objet(exif).recadrage);
  if (typeof r.originalKey !== "string" || !estCadre(r.cadre)) return null;
  return {
    originalKey: r.originalKey, cadre: r.cadre,
    originalSize: Number(r.originalSize) || 0, width: Number(r.width) || 0, height: Number(r.height) || 0,
  };
}

export function lireAnnexes(exif: unknown): Annexe[] {
  const a = objet(exif).annexes;
  return Array.isArray(a) ? a.filter((x): x is Annexe => typeof x?.key === "string" && typeof x?.size === "number") : [];
}

export function lireCapture(exif: unknown): InfosCapture {
  return objet(objet(exif).capture) as InfosCapture;
}

/** Nouvelle valeur d'exifData, les autres champs étant conservés ; un champ
 *  `null`, vide ou absent de contenu est retiré. */
export function ecrireMeta(
  exif: unknown,
  champs: { recadrage?: Recadrage | null; annexes?: Annexe[]; capture?: InfosCapture },
): Prisma.InputJsonValue {
  const out: Record<string, unknown> = { ...objet(exif) };
  for (const [k, v] of Object.entries(champs)) {
    if (v && Object.values(v).some((x) => x !== undefined)) out[k] = v;
    else delete out[k];
  }
  // Aller-retour JSON : retire les `undefined`, que Prisma refuse.
  return JSON.parse(JSON.stringify(out));
}
