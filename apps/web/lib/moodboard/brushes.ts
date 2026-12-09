/**
 * Définitions des pinceaux de dessin des planches.
 *
 * Un trait (Stroke) ne stocke que l'outil, la couleur, la largeur de base,
 * l'opacité éventuelle et les points bruts (x, y, pression, inclinaison).
 * Toute la géométrie est recalculée au rendu à partir de ces paramètres :
 * éditeur, visionneuse, export PNG et carnet (SketchPad) partagent donc
 * exactement le même rendu (lib/moodboard/pencil.ts).
 *
 * Rétro-compatibilité : "pen" et "marker" gardent leurs facteurs de taille
 * historiques (×2 et ×5) pour que les anciens traits ne changent pas
 * d'épaisseur.
 */

import type { PencilTool } from "./types";

export type BrushTool = Exclude<PencilTool, "eraser">;

export interface BrushDef {
  tool: BrushTool;
  /** Libellé affiché (français). */
  label: string;
  /** Trois préréglages d'épaisseur (largeur de base, unités canvas). */
  sizes: [number, number, number];
  /** Opacité par défaut (absente du trait → celle-ci). */
  defaultOpacity: number;
  /** Diamètre perfect-freehand = width × sizeFactor. */
  sizeFactor: number;
  /** Effet de la pression sur la largeur (0 = constante). */
  thinning: number;
  /** Lissage du contour. */
  smoothing: number;
  /** Lissage de la trajectoire (plus haut = plus doux mais plus de « traîne »). */
  streamline: number;
  /**
   * Source de la « pression » transmise à perfect-freehand :
   *  - pressure  : pression réelle du stylet
   *  - constant  : largeur fixe
   *  - tilt      : pression + inclinaison du Pencil (crayon couché = plus large)
   *  - direction : orientation du trait vs angle de la plume (calligraphie)
   */
  pressureMode: "pressure" | "constant" | "tilt" | "direction";
  /** Effilement (en multiples du diamètre) quand la pression est simulée (souris). */
  taperSim: number;
  /** Texture appliquée au remplissage. */
  texture?: "grain";
  /** Marge de la boîte englobante, en multiples de width. */
  bboxPad: number;
}

export const BRUSHES: Record<BrushTool, BrushDef> = {
  pen: {
    tool: "pen", label: "Stylo",
    sizes: [2, 5, 12], defaultOpacity: 1,
    sizeFactor: 2, thinning: 0.6, smoothing: 0.5, streamline: 0.4,
    pressureMode: "pressure", taperSim: 1.5, bboxPad: 4,
  },
  fineliner: {
    tool: "fineliner", label: "Stylo fin",
    sizes: [1, 2, 4], defaultOpacity: 1,
    sizeFactor: 1.2, thinning: 0.15, smoothing: 0.6, streamline: 0.45,
    pressureMode: "pressure", taperSim: 0, bboxPad: 4,
  },
  felt: {
    tool: "felt", label: "Feutre",
    sizes: [3, 6, 12], defaultOpacity: 0.85,
    sizeFactor: 2.4, thinning: 0.2, smoothing: 0.6, streamline: 0.45,
    pressureMode: "pressure", taperSim: 0, bboxPad: 4,
  },
  marker: {
    tool: "marker", label: "Surligneur",
    sizes: [2, 5, 12], defaultOpacity: 0.38,
    sizeFactor: 5, thinning: 0, smoothing: 0.5, streamline: 0.5,
    pressureMode: "constant", taperSim: 0, bboxPad: 8,
  },
  pencil: {
    tool: "pencil", label: "Crayon",
    sizes: [2, 4, 8], defaultOpacity: 0.9,
    sizeFactor: 2, thinning: 0.85, smoothing: 0.5, streamline: 0.35,
    pressureMode: "tilt", taperSim: 1, texture: "grain", bboxPad: 4,
  },
  brush: {
    tool: "brush", label: "Plume",
    sizes: [3, 6, 12], defaultOpacity: 1,
    sizeFactor: 2.4, thinning: 0.95, smoothing: 0.55, streamline: 0.4,
    pressureMode: "direction", taperSim: 0.5, bboxPad: 4,
  },
};

export const BRUSH_ORDER: BrushTool[] = ["pen", "fineliner", "felt", "marker", "pencil", "brush"];

/** Pinceau d'un outil ; un outil inconnu (donnée future/corrompue) → stylo. */
export function brushFor(tool: PencilTool | string | undefined): BrushDef {
  return (tool && tool !== "eraser" && BRUSHES[tool as BrushTool]) || BRUSHES.pen;
}

export function isBrushTool(tool: unknown): tool is BrushTool {
  return typeof tool === "string" && tool in BRUSHES;
}

/** Rayons de gomme (pixels ÉCRAN) des trois préréglages. */
export const ERASER_SIZES: [number, number, number] = [8, 18, 36];
