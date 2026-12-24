// Contrat commun de la capture de visite (docs/capture-visite.md).
// Isomorphe : importable côté client, worker et serveur. Aucune dépendance.
import type { CartelFields } from "@/lib/visits/cartelOcr";

/** Point en FRACTIONS de l'image (0..1). */
export interface Point { x: number; y: number }
/** Quadrilatère : haut-gauche, haut-droit, bas-droit, bas-gauche. */
export type Cadre = [Point, Point, Point, Point];

/** Choix de l'utilisateur dans l'appareil photo. */
export type ModeCapture = "auto" | "oeuvre" | "texte";
/** Ce que la capture devient dans le carnet. */
export type NatureCapture = "oeuvre" | "texte";

export interface TexteExtrait {
  /** HTML prêt pour une tuile « note » (balises de sanitizeRichText). */
  html: string;
  brut: string;
  genre: "cartel" | "panneau";
  champs?: CartelFields;
  /** 0..1 */
  confiance: number;
}

export interface AnalyseCapture {
  nature: NatureCapture;
  /** Recadrage retenu ; null = image entière (détection trop incertaine). */
  cadre: Cadre | null;
  confianceCadre: number;
  /** Présent si et seulement si nature === "texte". */
  texte?: TexteExtrait;
}

/** Identifiant serveur du contenu issu d'une capture (rend l'envoi idempotent). */
export const idContenuCapture = (captureId: string) => `cap_${captureId}`;
export const estContenuCapture = (id: string) => id.startsWith("cap_");
/** Photo d'origine, jamais recadrée, d'une capture. */
export const cleOriginalCapture = (captureId: string) => `originals/cap_${captureId}.webp`;

export function estCadre(v: unknown): v is Cadre {
  return Array.isArray(v) && v.length === 4 && v.every((p) =>
    !!p && typeof p === "object" &&
    [(p as Point).x, (p as Point).y].every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1));
}

/** Ce que l'utilisateur change à la décision automatique. */
export type Correction =
  | { vers: "texte" }
  /** `auto` : chercher le cadre ; `null` : photo entière. */
  | { vers: "oeuvre"; cadre: Cadre | null | "auto" };
