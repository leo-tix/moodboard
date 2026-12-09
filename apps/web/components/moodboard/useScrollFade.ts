"use client";

import { useEffect, type RefObject } from "react";

/**
 * Fondu sur les bords d'une barre qui défile horizontalement, uniquement du
 * côté où du contenu est caché : signale qu'il reste des boutons à faire
 * défiler sans rogner la barre quand tout tient. Écrit directement le style
 * (mask-image) — pas de rendu React à chaque défilement.
 */
export function useScrollFade(ref: RefObject<HTMLElement | null>, fade = 20) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const max = el.scrollWidth - el.clientWidth;
      const left = el.scrollLeft > 1;
      const right = el.scrollLeft < max - 1;
      const mask = !left && !right
        ? ""
        : `linear-gradient(to right, ${left ? "transparent" : "#000"} 0, #000 ${left ? fade : 0}px, #000 calc(100% - ${right ? fade : 0}px), ${right ? "transparent" : "#000"} 100%)`;
      el.style.maskImage = mask;
      el.style.setProperty("-webkit-mask-image", mask);
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    // Le contenu change de largeur (libellés, badge, état d'enregistrement).
    const mo = new MutationObserver(update);
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      el.removeEventListener("scroll", update);
      ro.disconnect();
      mo.disconnect();
    };
  }, [ref, fade]);
}
