import type { CSSProperties } from "react";
import type { TextElement } from "./types";
import { fontFamilyCss } from "./fonts";

// ── Mise en page des blocs texte — SOURCE UNIQUE ─────────────────────────────
//
// Le même bloc texte est rendu à 4 endroits : l'éditeur (ElementContent), la
// zone d'édition (textarea), la div de mesure (hauteur / largeur auto) et la
// visionneuse partagée — plus l'export PNG (canvas 2D, exportShapes.ts). Le
// bug « le redimensionnement fait des retours à la ligne inopinés » venait de
// petites divergences entre ces rendus et de la mise à l'échelle :
//  1. taille de police ARRONDIE à l'entier pendant le redimensionnement
//     proportionnel (40 → 20,6 → 21 : le texte grossit plus que sa boîte) ;
//  2. padding fixe (4 px) non mis à l'échelle : en réduisant, la zone utile
//     rétrécit plus vite que le texte ;
//  3. largeur mesurée en `offsetWidth` (entier arrondi, parfois PAR DÉFAUT)
//     à la fin de l'édition : la dernière lettre ne tenait plus → retour à la
//     ligne dès l'affichage ;
//  4. l'édition (textarea en `white-space: pre`) remplaçait la largeur d'un
//     paragraphe à largeur fixe par la largeur de sa plus longue ligne.
// Tout passe désormais par les helpers ci-dessous.

export const TEXT_PAD_X = 4;
export const TEXT_PAD_Y = 2;
export const DEFAULT_TEXT_LINE_HEIGHT = 1.4;
/**
 * Tolérance (px) ajoutée à la zone de retour à la ligne d'un texte à largeur
 * fixe : absorbe les arrondis sous-pixel (LayoutUnit 1/64 px, mise à
 * l'échelle de la police) qui faisaient basculer un mot qui tenait « pile ».
 * Appliquée à l'identique dans la mesure, le rendu DOM et l'export canvas.
 */
export const TEXT_WRAP_SLACK = 1;
export const MIN_TEXT_FONT_SIZE = 4;
export const MAX_TEXT_FONT_SIZE = 600;
/** Tailles proposées dans le sélecteur. */
export const TEXT_SIZE_PRESETS = [12, 16, 20, 24, 32, 40, 48, 64, 80, 96, 128, 160] as const;

/** Champs dont la modification change la taille du bloc (→ re-mesure). */
export const TEXT_LAYOUT_KEYS = [
  "content", "fontSize", "bold", "italic", "fontFamily", "lineHeight", "letterSpacing", "autoWidth",
] as const;

type TextStyleFields = Pick<
  TextElement,
  "fontSize" | "color" | "bold" | "italic" | "textAlign" | "fontFamily" | "autoWidth" |
  "lineHeight" | "letterSpacing" | "underline" | "strike" | "backgroundColor"
>;

export function textLineHeight(el: Pick<TextElement, "lineHeight">): number {
  const v = el.lineHeight;
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULT_TEXT_LINE_HEIGHT;
}

export function textLetterSpacingEm(el: Pick<TextElement, "letterSpacing">): number {
  const v = el.letterSpacing;
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

export function isAutoWidthText(el: Pick<TextElement, "autoWidth">): boolean {
  return el.autoWidth === true;
}

export function hasTextBackground(el: Pick<TextElement, "backgroundColor">): boolean {
  const b = el.backgroundColor;
  return !!b && b !== "transparent" && b !== "none";
}

export function textDecorationCss(el: Pick<TextElement, "underline" | "strike">): string | undefined {
  const parts = [el.underline ? "underline" : "", el.strike ? "line-through" : ""].filter(Boolean);
  return parts.length ? parts.join(" ") : undefined;
}

/** Police / taille / graisse / interlignage / espacement — partagés par tous les rendus. */
export function textFontStyle(el: TextStyleFields): CSSProperties {
  const ls = textLetterSpacingEm(el);
  return {
    fontFamily: fontFamilyCss(el.fontFamily),
    fontSize: el.fontSize,
    fontWeight: el.bold ? "bold" : "normal",
    fontStyle: el.italic ? "italic" : "normal",
    lineHeight: textLineHeight(el),
    letterSpacing: ls ? `${ls}em` : undefined,
  };
}

/** Boîte extérieure (dimensions w × h de l'élément) : padding + fond éventuel. */
export function textBoxStyle(el: TextStyleFields): CSSProperties {
  return {
    padding: `${TEXT_PAD_Y}px ${TEXT_PAD_X}px`,
    boxSizing: "border-box",
    backgroundColor: hasTextBackground(el) ? el.backgroundColor : undefined,
  };
}

/** Bloc de texte intérieur (contenu) — identique éditeur / visionneuse. */
export function textContentStyle(el: TextStyleFields): CSSProperties {
  const auto = isAutoWidthText(el);
  return {
    ...textFontStyle(el),
    color: el.color,
    textAlign: el.textAlign ?? "left",
    textDecoration: textDecorationCss(el),
    // Largeur auto : aucun retour à la ligne automatique (seuls les \n) — la
    // boîte suit le texte, un arrondi ne peut donc jamais faire basculer un mot.
    whiteSpace: auto ? "pre" : "pre-wrap",
    wordBreak: auto ? undefined : "break-word",
    // Largeur fixe : zone de retour à la ligne élargie de TEXT_WRAP_SLACK.
    width: auto ? undefined : `calc(100% + ${TEXT_WRAP_SLACK}px)`,
  };
}

// ── Mise à l'échelle ─────────────────────────────────────────────────────────

/**
 * Nouvelle taille de police quand la boîte passe de `startW` à `newW` en
 * redimensionnement PROPORTIONNEL. Mise à l'échelle de la zone UTILE
 * (largeur − padding fixe) et non de la boîte entière, sans arrondi à
 * l'entier (arrondi par défaut au centième) : le texte grossit au plus
 * exactement comme sa zone, les retours à la ligne ne bougent donc pas.
 */
export function scaleFontSizeForWidth(startFontSize: number, startW: number, newW: number): number {
  // Zone de retour à la ligne réelle = largeur − padding + tolérance : c'est
  // ELLE qui doit être mise à l'échelle exactement comme le texte.
  const inner0 = startW - TEXT_PAD_X * 2 + TEXT_WRAP_SLACK;
  const inner1 = newW - TEXT_PAD_X * 2 + TEXT_WRAP_SLACK;
  if (!(inner0 > 0) || !(inner1 > 0)) return startFontSize;
  const fs = Math.floor(startFontSize * (inner1 / inner0) * 100) / 100;
  return Math.max(MIN_TEXT_FONT_SIZE, Math.min(MAX_TEXT_FONT_SIZE, fs));
}

/** Taille affichable (1 décimale max). */
export function formatFontSize(fs: number): string {
  return String(Math.round(fs * 10) / 10);
}

/** Taille suivante / précédente dans les préréglages (Ctrl+Maj+> / <). */
export function stepFontSize(fs: number, dir: 1 | -1): number {
  const presets = TEXT_SIZE_PRESETS as readonly number[];
  if (dir > 0) {
    const next = presets.find((p) => p > fs + 0.01);
    return next ?? Math.min(MAX_TEXT_FONT_SIZE, Math.round(fs * 1.25));
  }
  const prev = [...presets].reverse().find((p) => p < fs - 0.01);
  return prev ?? Math.max(MIN_TEXT_FONT_SIZE, Math.round(fs / 1.25));
}
