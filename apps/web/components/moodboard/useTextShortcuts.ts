"use client";

import { useEffect, useRef } from "react";
import type { CanvasElement, TextElement } from "@/lib/moodboard/types";
import { stepFontSize } from "@/lib/moodboard/text";

type Updates = Array<{ id: string; patch: Record<string, unknown> }>;

/**
 * Raccourcis de mise en forme sur les TEXTES SÉLECTIONNÉS (hors édition — la
 * textarea d'édition gère les siens) :
 *  - Ctrl/⌘+B : gras, Ctrl/⌘+I : italique, Ctrl/⌘+U : souligné
 *    (bascule : si tous l'ont déjà → retiré, sinon → appliqué à tous) ;
 *  - Ctrl/⌘+Maj+> / < : taille suivante / précédente des préréglages
 *    (AZERTY : touche < avec ou sans Maj ; QWERTY : Maj+. / Maj+,).
 * Écouteur séparé du gestionnaire global de l'éditeur (aucune de ces
 * combinaisons n'y est utilisée) ; refs lues à l'appel → pas de closure figée.
 */
export function useTextShortcuts({
  elementsRef,
  selectedIdsRef,
  onUpdateMany,
}: {
  elementsRef: React.RefObject<CanvasElement[]>;
  selectedIdsRef: React.RefObject<string[]>;
  onUpdateMany: (updates: Updates) => void;
}) {
  const updRef = useRef(onUpdateMany);
  useEffect(() => { updRef.current = onUpdateMany; }, [onUpdateMany]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;

      const k = e.key.toLowerCase();
      const up = e.key === ">" || (e.shiftKey && e.code === "Period");
      const down = e.key === "<" || (e.shiftKey && e.code === "Comma");
      const isStyle = !e.shiftKey && (k === "b" || k === "i" || k === "u");
      if (!isStyle && !up && !down) return;

      const sel = new Set(selectedIdsRef.current ?? []);
      const texts = (elementsRef.current ?? []).filter(
        (el): el is TextElement => el.type === "text" && sel.has(el.id) && !el.locked,
      );
      if (texts.length === 0) return;
      e.preventDefault();

      if (isStyle) {
        const key = k === "b" ? "bold" : k === "i" ? "italic" : "underline";
        const all = texts.every((t) => !!t[key]);
        updRef.current(texts.map((t) => ({ id: t.id, patch: { [key]: !all } })));
        return;
      }
      updRef.current(texts.map((t) => ({ id: t.id, patch: { fontSize: stepFontSize(t.fontSize, up ? 1 : -1) } })));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [elementsRef, selectedIdsRef]);
}
