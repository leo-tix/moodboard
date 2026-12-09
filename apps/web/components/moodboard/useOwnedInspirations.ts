"use client";

import { useEffect, useMemo, useState } from "react";

/** URL de la fiche d'une inspiration dans la bibliothèque. */
export function inspirationUrl(inspirationId: string): string {
  return `/library/${encodeURIComponent(inspirationId)}`;
}

/** Ouvre la fiche dans un nouvel onglet (la planche reste ouverte). */
export function openInspirationInLibrary(inspirationId: string): void {
  window.open(inspirationUrl(inspirationId), "_blank", "noopener");
}

// Cache de module : la réponse ne change pas pendant la session (une image
// n'appartient pas soudain à quelqu'un d'autre) et l'éditeur re-rend sans
// cesse — on ne redemande que les ids jamais vus.
const known = new Map<string, boolean>();

/**
 * Parmi `ids`, ceux qui appartiennent au visiteur (sa fiche /library/[id] lui
 * est accessible). `enabled=false` (visiteur anonyme) → ensemble vide, sans
 * requête. Lecture seule.
 */
export function useOwnedInspirations(ids: string[], enabled = true): Set<string> {
  // Clé stable : l'éditeur recrée le tableau à chaque rendu.
  const key = useMemo(() => [...new Set(ids)].sort().join(","), [ids]);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!enabled || !key) return;
    const missing = key.split(",").filter((id) => !known.has(id));
    if (missing.length === 0) return;
    let cancelled = false;
    fetch("/api/library/owned", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: missing.slice(0, 500) }),
    })
      .then((r) => (r.ok ? r.json() : { ids: [] }))
      .then((data: { ids?: string[] }) => {
        const owned = new Set(data.ids ?? []);
        for (const id of missing.slice(0, 500)) known.set(id, owned.has(id));
        if (!cancelled) setVersion((v) => v + 1);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [key, enabled]);

  return useMemo(() => {
    void version; // recalcul quand le cache a été complété
    if (!enabled) return new Set<string>();
    return new Set(key.split(",").filter((id) => known.get(id) === true));
  }, [key, enabled, version]);
}

/**
 * Marque des ids comme appartenant au visiteur sans requête : les images
 * insérées depuis SON panneau bibliothèque sont forcément les siennes.
 */
export function markOwnedInspirations(ids: string[]): void {
  for (const id of ids) known.set(id, true);
}
