// Images des captures, à part de leur fiche (cf. db.ts).
import { STORE_FICHIERS, withStore } from "./db";

export interface Fichier { id: string; blob: Blob }

export async function lireFichier(id: string): Promise<Blob | null> {
  const f = await withStore<Fichier | undefined>(STORE_FICHIERS, "readonly", (s) => s.get(id));
  return f?.blob ?? null;
}
