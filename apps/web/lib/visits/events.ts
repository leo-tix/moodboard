import type { BentoTile } from "@/lib/visits/bentoTypes";

// Événement partagé "la grille d'une visite a peut-être de nouvelles tuiles
// côté serveur" — même pattern que TRIAGE_COUNT_CHANGED_EVENT
// (lib/triage/events.ts) et OUTBOX_SYNCED_EVENT (lib/offline/outbox.ts).
// VisitCaptureFab et VisitJournal ne se voient pas dans l'arbre React : cet
// événement DOM global les relie pour une resynchronisation immédiate via
// `fetch` (jamais soumis au cache du routeur Next.js, contrairement à
// router.refresh() — voir le commentaire dans VisitJournal.tsx).
export const VISIT_TILES_DIRTY_EVENT = "moodboard-visit-tiles-dirty";

export function notifyVisitTilesDirty(visitId: string) {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(VISIT_TILES_DIRTY_EVENT, { detail: { visitId } }));
  }
}

// Une tuile a changé de CONTENU côté serveur (recadrage, photo ↔ texte) sans
// bouger de place. `ancienneCle` = `tileKey` d'avant : une conversion change le
// type, donc la clé. Émis par les réglages de tuile, traité par VisitJournal.
export const VISIT_TILE_REPLACED_EVENT = "moodboard-visit-tile-replaced";

export interface VisitTileReplacedDetail {
  visitId: string;
  ancienneCle: string;
  tile: BentoTile;
}

export function notifyVisitTileReplaced(detail: VisitTileReplacedDetail) {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<VisitTileReplacedDetail>(VISIT_TILE_REPLACED_EVENT, { detail }));
  }
}
