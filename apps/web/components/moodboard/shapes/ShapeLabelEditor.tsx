"use client";

import { useEffect, useRef } from "react";
import type { ShapeElement } from "@/lib/moodboard/types";

// Édition du texte d'une forme (double-clic sur la forme, ou bouton « Texte »
// de la barre contextuelle). Superposé à la forme en coordonnées canvas, dans
// le même calque que l'éditeur de bloc texte. Entrée valide, Maj+Entrée va à
// la ligne, Échap annule ; un clic ailleurs (blur) valide.

import { fontFamilyCss } from "@/lib/moodboard/fonts";

export function ShapeLabelEditor({
  element,
  onCommit,
  onCancel,
}: {
  element: ShapeElement;
  onCommit: (label: string) => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // Garde-fou : Échap puis blur ne doivent pas valider après annulation.
  const doneRef = useRef(false);
  const fs = element.fontSize ?? 14;

  const autosize = (ta: HTMLTextAreaElement) => {
    ta.style.height = "0px";
    ta.style.height = `${Math.min(Math.max(fs * 1.5, ta.scrollHeight), Math.max(fs * 1.5, element.h))}px`;
  };

  useEffect(() => {
    const ta = ref.current;
    if (!ta) return;
    autosize(ta);
    // Focus différé : le double-clic qui ouvre l'éditeur finit sur la forme.
    const t = setTimeout(() => {
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    }, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const finish = (commit: boolean) => {
    if (doneRef.current) return;
    doneRef.current = true;
    if (commit) onCommit((ref.current?.value ?? "").replace(/\s+$/, ""));
    else onCancel();
  };

  return (
    <div
      data-role="toolbar"
      style={{
        position: "absolute",
        left: element.x,
        top: element.shape === "triangle" ? element.y + element.h * 0.35 : element.y,
        width: element.w,
        height: element.shape === "triangle" ? element.h * 0.65 : element.h,
        zIndex: 999999,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "4px 8px",
        boxSizing: "border-box",
        pointerEvents: "all",
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
    >
      <textarea
        ref={ref}
        defaultValue={element.label ?? ""}
        aria-label="Texte de la forme"
        rows={1}
        maxLength={2000}
        onInput={(e) => autosize(e.currentTarget)}
        onBlur={() => finish(true)}
        onKeyDown={(e) => {
          e.stopPropagation(); // pas de raccourcis globaux pendant la saisie
          if (e.key === "Escape") { e.preventDefault(); finish(false); }
          else if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); finish(true); }
        }}
        style={{
          width: "100%",
          fontSize: fs,
          lineHeight: 1.5,
          color: element.labelColor ?? "#ffffff",
          caretColor: element.labelColor ?? "#ffffff",
          background: "transparent",
          border: "none",
          outline: "2px solid rgba(99,102,241,0.75)",
          outlineOffset: 2,
          borderRadius: 4,
          resize: "none",
          overflow: "hidden",
          textAlign: "center",
          fontFamily: element.fontFamily ? fontFamilyCss(element.fontFamily) : "inherit",
          padding: 0,
        }}
      />
    </div>
  );
}
