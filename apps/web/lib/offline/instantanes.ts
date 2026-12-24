// Dernier état connu des visites EN LIGNE, pour les rouvrir sans réseau.
// Copie dérivée : la perdre ne perd aucune donnée.

import type { BentoTile } from "@/lib/visits/bentoTypes";
import { estAMoi, signature } from "./compte";
import { dansTransaction, STORE_INSTANTANES, toutLire, withStore } from "./db";
import { signaler } from "./signal";

export interface Instantane {
  visitId: string;
  place: string;
  exhibition: string | null;
  /** ISO */
  visitDate: string | null;
  auteur: { nom: string | null; image: string | null };
  tuiles: BentoTile[];
  majLe: number;
  proprietaire?: string;
}

const GARDES = 60;

export async function ecrireInstantane(i: Omit<Instantane, "majLe" | "proprietaire">): Promise<void> {
  await dansTransaction([STORE_INSTANTANES], "readwrite", (tx) => {
    const s = tx.objectStore(STORE_INSTANTANES);
    s.put({ ...i, majLe: Date.now(), ...signature() } satisfies Instantane);
    const req = s.getAll();
    req.onsuccess = () => {
      (req.result as Instantane[])
        .sort((a, b) => b.majLe - a.majLe)
        .slice(GARDES)
        .forEach((v) => s.delete(v.visitId));
    };
  });
  signaler("instantanes");
}

export async function lireInstantane(visitId: string): Promise<Instantane | null> {
  const i = await withStore<Instantane | undefined>(STORE_INSTANTANES, "readonly", (s) => s.get(visitId));
  return i && estAMoi(i) ? i : null;
}

export async function listerInstantanes(): Promise<Instantane[]> {
  return (await toutLire<Instantane>(STORE_INSTANTANES)).filter(estAMoi).sort((a, b) => b.majLe - a.majLe);
}

/** Visite supprimée côté serveur : inutile de la proposer encore. */
export async function supprimerInstantane(visitId: string): Promise<void> {
  await withStore(STORE_INSTANTANES, "readwrite", (s) => { s.delete(visitId); });
  signaler("instantanes");
}
