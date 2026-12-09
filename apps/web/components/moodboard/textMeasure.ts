import type { TextElement } from "@/lib/moodboard/types";
import {
  TEXT_PAD_X,
  TEXT_PAD_Y,
  TEXT_WRAP_SLACK,
  isAutoWidthText,
  textFontStyle,
  textLineHeight,
} from "@/lib/moodboard/text";

/**
 * Mesure un bloc texte dans la div cachée persistante de l'éditeur (hors
 * transformation du canvas, donc en unités canvas). Mêmes règles que le rendu
 * (lib/moodboard/text.ts) :
 *  - largeur auto : `white-space: pre`, largeur = plus longue ligne (arrondie
 *    au pixel SUPÉRIEUR — jamais par défaut) ;
 *  - largeur fixe : retour à la ligne à `w`, zone élargie de TEXT_WRAP_SLACK.
 * Renvoie la boîte {w, h} à stocker sur l'élément.
 */
export function measureTextElement(
  div: HTMLDivElement | null,
  el: Pick<TextElement, "content" | "w" | "fontSize" | "bold" | "italic" | "fontFamily" | "autoWidth" | "lineHeight" | "letterSpacing">,
  { trailingLine = false }: { trailingLine?: boolean } = {},
): { w: number; h: number } {
  const auto = isAutoWidthText(el);
  const lineH = el.fontSize * textLineHeight(el);
  if (!div) {
    return { w: el.w, h: Math.max(10, Math.ceil(lineH + TEXT_PAD_Y * 2)) };
  }
  const f = textFontStyle(el as TextElement);
  const s = div.style;
  s.fontFamily = String(f.fontFamily ?? "");
  s.fontSize = `${el.fontSize}px`;
  s.fontWeight = String(f.fontWeight ?? "normal");
  s.fontStyle = String(f.fontStyle ?? "normal");
  s.lineHeight = String(f.lineHeight ?? "");
  s.letterSpacing = f.letterSpacing ? String(f.letterSpacing) : "normal";
  s.padding = `${TEXT_PAD_Y}px ${TEXT_PAD_X}px`;
  s.boxSizing = "border-box";
  s.whiteSpace = auto ? "pre" : "pre-wrap";
  s.wordBreak = auto ? "normal" : "break-word";
  // Largeur fixe : la boîte de mesure = boîte rendue + tolérance (le rendu
  // élargit sa zone de contenu d'autant, cf. textContentStyle).
  s.width = auto ? "max-content" : `${el.w + TEXT_WRAP_SLACK}px`;

  let text = el.content || " ";
  // Textarea : un \n final ouvre une ligne vide (caret) qu'une div ignore.
  if (trailingLine && text.endsWith("\n")) text += "​";
  div.textContent = text;

  const r = div.getBoundingClientRect();
  const ceil = (v: number) => Math.ceil(v - 0.01);
  const h = Math.max(10, ceil(r.height));
  const w = auto ? Math.max(TEXT_PAD_X * 2 + 2, ceil(r.width)) : el.w;
  return { w, h };
}
