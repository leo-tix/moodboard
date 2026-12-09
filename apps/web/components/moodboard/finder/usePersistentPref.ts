"use client";

import { useCallback, useSyncExternalStore } from "react";

// Préférence d'affichage persistée en localStorage (vue grille/liste, tri,
// panneau latéral). useSyncExternalStore : rendu serveur = valeur par défaut,
// puis valeur stockée à l'hydratation, sans setState dans un effet ni écart
// d'hydratation.

const EVENT = "moodboard-finder-pref";

function subscribe(cb: () => void) {
  window.addEventListener(EVENT, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener("storage", cb);
  };
}

export function usePersistentPref<T extends string>(key: string, fallback: T, allowed: readonly T[]): [T, (v: T) => void] {
  const read = () => {
    try {
      const v = window.localStorage.getItem(key) as T | null;
      return v && allowed.includes(v) ? v : fallback;
    } catch {
      return fallback;
    }
  };
  const value = useSyncExternalStore(subscribe, read, () => fallback);
  const set = useCallback(
    (v: T) => {
      try { window.localStorage.setItem(key, v); } catch { /* navigation privée */ }
      window.dispatchEvent(new Event(EVENT));
    },
    [key],
  );
  return [value, set];
}
