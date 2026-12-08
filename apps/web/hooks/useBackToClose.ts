"use client";

import { useEffect, useRef } from "react";

// Bouton « retour » (Android, geste iOS, touche du navigateur) qui FERME la
// modale ou la feuille ouverte au lieu de quitter la page — sans quoi on perdait
// la saisie en cours, voire un mémo vocal en plein enregistrement (audit
// mobile 2026-12-08).
//
// Principe : à l'ouverture, on empile une entrée d'historique (même URL, sans
// navigation Next.js) ; un retour la dépile et ferme la modale du dessus. Si la
// modale se ferme autrement (croix, Échap, enregistrement), on retire nous-mêmes
// l'entrée avec history.back(), en ignorant le popstate qu'il provoque.
// Une pile globale gère les modales imbriquées : seule la plus récente réagit.

interface Entry {
  close: () => void;
  popped: boolean;
  /** false dès que la modale s'est réellement fermée (cleanup de l'effet). */
  alive: boolean;
}

const stack: Entry[] = [];
let skipPops = 0;
let installed = false;

function onPopState() {
  if (skipPops > 0) {
    skipPops--;
    return;
  }
  const top = stack.pop();
  if (!top) return;
  top.popped = true;
  top.close();
  // La modale peut REFUSER de se fermer (ex. « Abandonner ce croquis ? » →
  // Annuler). Dans ce cas l'entrée d'historique est déjà consommée : on la
  // repose, sinon le retour suivant quitterait la page sans confirmation.
  setTimeout(() => {
    if (!top.alive) return;
    top.popped = false;
    stack.push(top);
    window.history.pushState({ __modalBack: true }, "");
  }, 60);
}

export function useBackToClose(open: boolean, onClose: () => void) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    if (!installed) {
      window.addEventListener("popstate", onPopState);
      installed = true;
    }
    const entry: Entry = { close: () => onCloseRef.current(), popped: false, alive: true };
    stack.push(entry);
    // Pas d'URL → Next.js n'y voit pas une navigation (cf. docs « Native History API »).
    window.history.pushState({ __modalBack: true }, "");

    return () => {
      entry.alive = false;
      const i = stack.indexOf(entry);
      if (i !== -1) stack.splice(i, 1);
      if (entry.popped) return;
      // Fermeture par l'UI : on retire l'entrée qu'on a posée — SAUF si une vraie
      // navigation a eu lieu entre-temps (l'entrée courante n'est plus la nôtre).
      const state = window.history.state as { __modalBack?: boolean } | null;
      if (state?.__modalBack) {
        skipPops++;
        window.history.back();
      }
    };
  }, [open]);
}
