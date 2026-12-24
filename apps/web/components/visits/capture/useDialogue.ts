"use client";

import { useEffect, useRef } from "react";

const FOCALISABLES =
  'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Comportement commun des plein-écrans de capture (appareil photo, coup d'œil,
 * recadrage) : focus à l'ouverture et rendu à la fermeture, Tab qui tourne en
 * rond dedans, Échap qui ne ferme QUE la couche du dessus.
 */
export function useDialogue(
  ref: React.RefObject<HTMLElement | null>,
  { actif, suspendu = false, onEchap }: {
    actif: boolean;
    /** Une feuille sans `aria-modal` est posée par-dessus : ne rien intercepter. */
    suspendu?: boolean;
    onEchap: () => void;
  },
) {
  const onEchapRef = useRef(onEchap);
  const suspenduRef = useRef(suspendu);
  useEffect(() => { onEchapRef.current = onEchap; suspenduRef.current = suspendu; });

  useEffect(() => {
    if (!actif) return;
    const avant = document.activeElement as HTMLElement | null;
    const raf = requestAnimationFrame(() => {
      if (ref.current && !ref.current.contains(document.activeElement)) ref.current.focus({ preventScroll: true });
    });
    const onKey = (e: KeyboardEvent) => {
      const boite = ref.current;
      if (!boite || suspenduRef.current) return;
      // Une autre couche modale est posée par-dessus : c'est à elle de réagir.
      const couches = document.querySelectorAll('[aria-modal="true"]');
      if (couches[couches.length - 1] !== boite) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        onEchapRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const liste = Array.from(boite.querySelectorAll<HTMLElement>(FOCALISABLES)).filter((n) => n.getClientRects().length > 0);
      if (liste.length === 0) return;
      const premier = liste[0], dernier = liste[liste.length - 1];
      const ici = document.activeElement;
      if (e.shiftKey && (ici === premier || ici === boite || !boite.contains(ici))) { e.preventDefault(); dernier.focus(); }
      else if (!e.shiftKey && (ici === dernier || !boite.contains(ici))) { e.preventDefault(); premier.focus(); }
    };
    // En CAPTURE sur window : avant les écouteurs des modales du dessous.
    window.addEventListener("keydown", onKey, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKey, true);
      if (avant?.isConnected) avant.focus({ preventScroll: true });
    };
  }, [actif, ref]);
}
