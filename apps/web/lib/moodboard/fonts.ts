// Polices proposées pour les textes des planches (texte, post-it, label de
// forme). Module PUR (aucune dépendance à next/font ni au DOM au chargement) :
// importable par l'éditeur, la visionneuse, l'export PNG et le validateur zod.
//
// Les fichiers de police sont déclarés par next/font :
//  - sans / serif / mono : app/layout.tsx (Geist, Fraunces, Geist Mono) ;
//  - hand / display / elegant : lib/moodboard/fontLoaders.ts (Caveat, Oswald,
//    Instrument Serif), en `preload: false`.
// Toutes sont exposées en variables CSS sur <html>, donc disponibles partout
// dans le document (portails, div de mesure hors canvas compris).

export type MoodboardFontId = "sans" | "serif" | "elegant" | "mono" | "hand" | "display";

export interface MoodboardFont {
  id: MoodboardFontId;
  /** Libellé court affiché dans le sélecteur. */
  label: string;
  /** Valeur CSS `font-family` (variable next/font + repli générique). */
  css: string;
  /** Variable CSS déclarée par next/font (pour résoudre la famille réelle). */
  cssVar: string;
  /** La police a-t-elle un vrai italique ? (sinon le navigateur le simule) */
  hasItalic: boolean;
}

export const DEFAULT_FONT_ID: MoodboardFontId = "sans";

export const MOODBOARD_FONTS: readonly MoodboardFont[] = [
  { id: "sans",    label: "Sans",       cssVar: "--font-geist-sans", css: "var(--font-geist-sans), system-ui, sans-serif", hasItalic: false },
  { id: "serif",   label: "Serif",      cssVar: "--font-serif",      css: "var(--font-serif), Georgia, serif",              hasItalic: true },
  { id: "elegant", label: "Élégante",   cssVar: "--font-mb-elegant", css: "var(--font-mb-elegant), Georgia, serif",         hasItalic: true },
  { id: "mono",    label: "Mono",       cssVar: "--font-geist-mono", css: "var(--font-geist-mono), ui-monospace, monospace", hasItalic: false },
  { id: "hand",    label: "Manuscrite", cssVar: "--font-mb-hand",    css: "var(--font-mb-hand), cursive",                   hasItalic: false },
  { id: "display", label: "Affiche",    cssVar: "--font-mb-display", css: "var(--font-mb-display), Impact, sans-serif",     hasItalic: false },
];

const BY_ID = new Map<string, MoodboardFont>(MOODBOARD_FONTS.map((f) => [f.id, f]));

export function isMoodboardFontId(v: unknown): v is MoodboardFontId {
  return typeof v === "string" && BY_ID.has(v);
}

/** Police d'un identifiant (inconnu / absent → police par défaut). */
export function getMoodboardFont(id: string | null | undefined): MoodboardFont {
  return (id && BY_ID.get(id)) || BY_ID.get(DEFAULT_FONT_ID)!;
}

/** Valeur CSS `font-family` pour un identifiant (absent → Sans, comme le <body>). */
export function fontFamilyCss(id: string | null | undefined): string {
  return getMoodboardFont(id).css;
}

// ── Résolution pour le canvas 2D (export PNG) ───────────────────────────────
// `ctx.font` ne comprend pas `var(--…)` : on lit la famille réelle calculée
// par le navigateur sur un élément sonde rattaché au document.

const resolvedCache = new Map<string, string>();

/** Famille réelle (ex. `"Caveat", "Caveat Fallback", cursive`) d'un identifiant. */
export function resolveFontFamilyForCanvas(id: string | null | undefined): string {
  const font = getMoodboardFont(id);
  const cached = resolvedCache.get(font.id);
  if (cached) return cached;
  let fam = "";
  if (typeof document !== "undefined" && document.body) {
    const probe = document.createElement("span");
    probe.style.fontFamily = font.css;
    probe.style.position = "absolute";
    probe.style.visibility = "hidden";
    document.body.appendChild(probe);
    try {
      fam = getComputedStyle(probe).fontFamily;
    } finally {
      probe.remove();
    }
  }
  // Repli : la partie après la variable (« Georgia, serif »…).
  if (!fam || fam.includes("var(")) fam = font.css.replace(/var\([^)]*\),\s*/, "");
  resolvedCache.set(font.id, fam);
  return fam;
}

/**
 * Garantit que les variantes utilisées d'une police sont téléchargées
 * (polices en `preload: false`) — à attendre avant de MESURER un texte dans
 * cette police ou de la dessiner sur un canvas, sinon la mesure se fait avec
 * la police de repli. Ne rejette jamais.
 */
export async function ensureMoodboardFontLoaded(
  id: string | null | undefined,
  variants: Array<{ bold?: boolean; italic?: boolean }> = [{}],
): Promise<void> {
  if (typeof document === "undefined" || !("fonts" in document)) return;
  const fam = resolveFontFamilyForCanvas(id);
  try {
    await Promise.all(
      variants.map((v) =>
        document.fonts.load(`${v.italic ? "italic " : ""}${v.bold ? "bold " : ""}16px ${fam}`),
      ),
    );
  } catch {
    // Pas bloquant : on fera avec la police disponible.
  }
}
