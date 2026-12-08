"use client";

import { useEffect, useState } from "react";

// Zone RÉELLEMENT visible au-dessus du clavier virtuel, pour les pop-ups du
// carnet sur écran tactile (téléphone, iPad). Une modale centrée verticalement
// (top 50 %, 85vh) passait en partie SOUS le clavier dès qu'un champ prenait le
// focus : on ne voyait plus ce qu'on tapait (audit 2026-12-08). Même technique
// que MobileFormatBar : la VisualViewport API est le seul moyen fiable de
// suivre la hauteur du clavier, iOS compris.
//
// Renvoie null sur un appareil à pointeur fin (souris) → la modale garde son
// centrage habituel.
export function useKeyboardSafeViewport(): { top: number; height: number } | null {
  const [vp, setVp] = useState<{ top: number; height: number } | null>(null);

  useEffect(() => {
    const coarse = window.matchMedia?.("(pointer: coarse)").matches;
    const vv = window.visualViewport;
    if (!coarse || !vv) return;
    const update = () => setVp({ top: vv.offsetTop, height: vv.height });
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, []);

  return vp;
}
