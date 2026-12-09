// Types partagés pour le canvas moodboard

// ── Apple Pencil stroke types ──────────────────────────────────────────────

/**
 * Outils de dessin. "pen" et "marker" (surligneur) existent depuis l'origine ;
 * les autres pinceaux sont apparus avec le chantier « pinceaux » — un trait
 * dont l'outil est inconnu du client (version plus récente) est rendu comme
 * un stylo (voir brushFor dans lib/moodboard/brushes.ts).
 */
export type PencilTool =
  | "pen"        // stylo : sensible à la pression
  | "fineliner"  // stylo fin : largeur quasi constante
  | "felt"       // feutre : rond, semi-opaque
  | "marker"     // surligneur : large, translucide
  | "pencil"     // crayon : grain, réagit à l'inclinaison du Pencil
  | "brush"      // plume calligraphique : largeur selon la direction
  | "eraser";

/** Gomme : trait entier (supprime tout trait touché) ou partielle (découpe). */
export type EraserMode = "stroke" | "partial";

export interface StrokePoint {
  x: number;        // moodboard canvas coordinates
  y: number;
  pressure: number; // 0–1
  tiltX?: number;
  tiltY?: number;
}

export interface Stroke {
  id: string;
  tool: PencilTool;
  color: string;
  width: number;    // base width in canvas units
  points: StrokePoint[];
  // ── Champs optionnels (chantier pinceaux) — absents des anciens traits ──
  /** Opacité du pinceau 0–1 ; absent → opacité par défaut de l'outil. */
  opacity?: number;
  /** Saisie sans pression réelle (souris) : pression simulée par la vitesse. */
  simPressure?: boolean;
  /** Forme géométrique reconnue (maintien en fin de trait) : pas d'effilement. */
  snapped?: boolean;
}

export type CanvasElementBase = {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  zIndex: number;
  opacity?: number; // 0–1, default 1
  groupId?: string; // elements sharing a groupId form a logical group
  locked?: boolean; // true → drag/resize disabled; still selectable
};

export type ImageElement = CanvasElementBase & {
  type: "image";
  inspirationId: string;
  storageKey: string;
  /** WebP thumbnail (max 600 px wide) stored in the "thumbs/" prefix of R2. */
  thumbnailKey?: string;
  title: string;
  objectFit?: "cover" | "contain"; // default "cover"
  aspectRatio?: number; // naturalWidth / naturalHeight, used for lockAspectRatio
  isAnimated?: boolean; // true → use <img> instead of Next.js <Image>
  /**
   * Recadrage (optionnel) : zone VISIBLE de l'image source, normalisée 0–1.
   * x/y/w/h de l'élément = cette zone sur la planche. Prime sur objectFit
   * (rendu « cover » de la zone). Voir lib/moodboard/imageCrop.ts.
   */
  crop?: ImageCrop;
};

/** Zone d'une image source, normalisée 0–1 (voir ImageElement.crop). */
export type ImageCrop = { x: number; y: number; w: number; h: number };

export type TextElement = CanvasElementBase & {
  type: "text";
  content: string;
  fontSize: number;
  color: string;
  bold: boolean;
  italic: boolean;
  textAlign?: "left" | "center" | "right";
  /** Police (identifiant de lib/moodboard/fonts.ts) ; absent → "sans" (Geist). */
  fontFamily?: string;
  /**
   * Largeur automatique (texte créé depuis 2026-12) : pas de retour à la ligne
   * automatique, la boîte suit la ligne la plus longue. Passe à false dès que
   * l'utilisateur fixe une largeur (poignée latérale) → retour à la ligne à
   * la largeur `w`. Absent (anciens textes) → largeur fixe.
   */
  autoWidth?: boolean;
  /** Interlignage (multiplicateur de la taille), défaut 1.4. */
  lineHeight?: number;
  /** Espacement des lettres, en em (proportionnel à la taille), défaut 0. */
  letterSpacing?: number;
  underline?: boolean;
  strike?: boolean;
  /** Fond du bloc texte (surlignage) ; absent / "transparent" → aucun. */
  backgroundColor?: string;
};

export type ColorElement = CanvasElementBase & {
  type: "color";
  color: string;
};

export type StickyElement = CanvasElementBase & {
  type: "sticky";
  content: string;
  backgroundColor: string; // fond coloré
  textColor: string;
  /** Police (identifiant de lib/moodboard/fonts.ts) ; absent → "sans". */
  fontFamily?: string;
};

/**
 * A committed Apple Pencil stroke that behaves exactly like any other canvas element.
 *
 * The stroke points are stored in ORIGINAL canvas coordinates and never mutated
 * after commit.  Moving / resizing only updates x/y/w/h; the canvas renderer derives
 * the correct matrix transform from (x,y,w,h) vs (originX,originY,originW,originH).
 */
export type StrokeElement = CanvasElementBase & {
  type: "stroke";
  /** Raw stroke data — points in original canvas coords, never modified post-commit */
  stroke: Stroke;
  /** Bounding box at commit time — used to compute the render transform on move/resize */
  originX: number;
  originY: number;
  originW: number;
  originH: number;
};

/** A geometric shape drawn on the canvas (rectangle, ellipse, diamond, triangle, star). */
export type ShapeElement = CanvasElementBase & {
  type: "shape";
  /** triangle / star : ajoutés 2026-12 (géométrie dans lib/moodboard/shapeGeometry.ts). */
  shape: "rectangle" | "ellipse" | "diamond" | "triangle" | "star";
  fillColor: string;       // "transparent" = no fill
  strokeColor: string;
  strokeWidth: number;     // px in canvas units
  strokeStyle: "solid" | "dashed" | "dotted";
  cornerRadius?: number;   // for rectangles only
  label?: string;          // optional text inside the shape
  fontSize?: number;
  labelColor?: string;
  /** Police du label (identifiant de lib/moodboard/fonts.ts) ; absent → "sans". */
  fontFamily?: string;
};

export type LinearPoint = { x: number; y: number };

/**
 * A line or arrow drawn on the canvas.
 * Points are stored in canvas units, relative to (element.x, element.y).
 * element.x/y is the top-left of the bounding box of all points.
 * element.w/h is the size of that bounding box.
 */
export type LinearElement = CanvasElementBase & {
  type: "linear";
  subtype: "line" | "arrow";
  /** Relative to (element.x, element.y) */
  points: LinearPoint[];
  strokeColor: string;
  strokeWidth: number;
  strokeStyle: "solid" | "dashed" | "dotted";
  /** "triangle" (pleine) et "dot" ajoutés 2026-12 ; "bar" est désormais rendu. */
  startArrowhead: "none" | "arrow" | "triangle" | "bar" | "dot";
  endArrowhead: "none" | "arrow" | "triangle" | "bar" | "dot";
  /** Tracé entre les points (2026-12) — absent = "straight" (rétro-compat). */
  route?: "straight" | "curved" | "elbow";
};

/**
 * Mémo vocal enregistré directement sur la planche (2026-07-14) — reprend le
 * mécanisme du carnet de visite (VoiceMemoRecorder, AudioPlayer/waveform
 * réactive partagée). Le storageKey/durée/transcript vivent en base
 * (MoodboardAudio, cascade delete + purge R2 explicite) : l'élément canvas
 * ne référence que `audioId` + la position/taille, pas les données audio
 * elles-mêmes — cohérent avec le fait qu'un mémo est un NOUVEL upload R2
 * (contrairement à un ImageElement, qui référence une image déjà existante
 * de la bibliothèque).
 */
export type AudioElement = CanvasElementBase & {
  type: "audio";
  audioId: string; // MoodboardAudio.id
  storageKey: string;
  durationSec: number | null;
  transcript?: string | null;
  /** Timings par mot (Whisper) pour le karaoke synchronisé — dénormalisés dans
   *  le canvas comme le transcript ; null/absent → estimation. */
  wordTimings?: { word: string; start: number; end: number }[] | null;
  /** Auteur du mémo — dénormalisé au moment de la création pour l'avatar
   *  affiché sur le bloc, sans jointure supplémentaire à l'affichage. */
  authorName?: string | null;
  authorImage?: string | null; // storageKey R2 de l'avatar, comme User.image
};

export type CanvasElement = ImageElement | TextElement | ColorElement | StickyElement | StrokeElement | ShapeElement | LinearElement | AudioElement;

export interface MoodboardData {
  id: string;
  title: string;
  /** All canvas elements, including StrokeElements (converted from legacy pencilStrokes on load) */
  canvasData: CanvasElement[];
  /**
   * Legacy field — only present on boards created before the StrokeElement migration.
   * Converted to StrokeElements at load time in edit/page.tsx; never written to for new strokes.
   */
  pencilStrokes?: Stroke[];
  background: string;
  shareToken: string | null;
  shareExpiry: string | null;
  order: number;
  folderId: string | null;
  /** Vignette précalculée R2 — utilisée par la grille au lieu de rendre canvasData. */
  previewKey?: string | null;
  /** Total image count on the real board — canvasData above may be trimmed for preview */
  imageCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface MoodboardFolderData {
  id: string;
  name: string;
  order: number;
  /** Dossier parent (null = racine). Arborescence « façon Finder ». */
  parentId: string | null;
  /** ISO — tri « date de modification » de l'explorateur. */
  updatedAt?: string;
}
