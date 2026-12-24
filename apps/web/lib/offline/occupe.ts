"use client";

import { useEffect } from "react";

// « L'utilisateur est au milieu de quelque chose » : enregistrement, appareil
// photo, recadrage, saisie. Tant que c'est le cas, la page ne se recharge pas
// d'elle-même — une mise à jour de l'app détruisait un mémo en cours de dictée.
//
// Le registre est posé sur `window` : c'est le script de app/layout.tsx, exécuté
// avant tout module, qui le consulte. Il tient aussi pour occupé un dialogue
// ouvert (`aria-modal`) ou un champ de texte actif.

declare global { interface Window { __mbOccupe?: Record<string, number> } }

/** Prévenu quand une activité se termine : une mise à jour attend peut-être. */
export const LIBRE_EVENT = "moodboard-libre";

/** Déclare une activité ; appeler la fonction rendue quand elle se termine. */
export function occuper(quoi: string): () => void {
  if (typeof window === "undefined") return () => {};
  const registre = (window.__mbOccupe ??= {});
  registre[quoi] = (registre[quoi] ?? 0) + 1;
  let rendu = false;
  return () => {
    if (rendu) return;
    rendu = true;
    registre[quoi] -= 1;
    if (!registre[quoi]) delete registre[quoi];
    window.dispatchEvent(new Event(LIBRE_EVENT));
  };
}

/** `useOccupe("appareil-photo", ouvert)` */
export function useOccupe(quoi: string, actif = true): void {
  useEffect(() => (actif ? occuper(quoi) : undefined), [quoi, actif]);
}
