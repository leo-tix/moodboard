"use client";

import { useEffect, useState, type RefObject } from "react";
import { Check } from "lucide-react";
import { focusedCanvasEditable, useKeyboardViewport } from "@/components/moodboard/mobile/useMobileCanvas";

/**
 * Bouton « OK » flottant, posé juste au-dessus du clavier virtuel tant qu'un
 * champ du canvas (texte, mémo…) est en cours d'édition au doigt. Il retire
 * simplement le focus : chaque champ valide déjà sa saisie au `blur`.
 * Rendu seulement sur appareil tactile (le clavier physique a Échap).
 */
export function KeyboardDoneButton({
  containerRef,
  enabled,
}: {
  containerRef: RefObject<HTMLElement | null>;
  enabled: boolean;
}) {
  const kb = useKeyboardViewport();
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    const sync = () => {
      // focusin/focusout arrivent avant que activeElement ne soit à jour.
      window.setTimeout(() => setEditing(!!focusedCanvasEditable(containerRef.current)), 0);
    };
    sync();
    document.addEventListener("focusin", sync);
    document.addEventListener("focusout", sync);
    return () => {
      document.removeEventListener("focusin", sync);
      document.removeEventListener("focusout", sync);
    };
  }, [enabled, containerRef]);

  if (!enabled || !editing) return null;

  // Clavier ouvert : juste au-dessus ; sinon (clavier matériel, Android en
  // redimensionnement) : en bas de la zone visible.
  const bottomOfVisible = kb.height > 0 ? kb.top + kb.height : window.innerHeight;
  const top = bottomOfVisible - 52;

  return (
    <button
      type="button"
      data-role="ui"
      aria-label="Terminer la saisie"
      // Garde le focus sur le champ jusqu'au clic (sinon le blur démonte le
      // bouton avant que le clic n'arrive).
      onPointerDown={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        const field = focusedCanvasEditable(containerRef.current);
        field?.blur();
        setEditing(false);
      }}
      className="fixed z-[400] right-3 h-10 px-4 rounded-full bg-[var(--accent,#a78bfa)] text-[#1a1a1a] text-sm font-medium shadow-xl flex items-center gap-1.5"
      style={{ top, right: "calc(env(safe-area-inset-right) + 12px)" }}
    >
      <Check size={16} strokeWidth={2.5} />
      OK
    </button>
  );
}
