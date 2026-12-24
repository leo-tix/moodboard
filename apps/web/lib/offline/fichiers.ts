// Images des captures, à part de leur fiche (cf. db.ts).
import { STORE_FICHIERS, withStore } from "./db";

export interface Fichier { id: string; blob: Blob }

/** Versions réduites que l'appareil, plein, n'a pas pu écrire. */
const enMemoire = new Map<string, Blob>();
export const garderEnMemoire = (id: string, blob: Blob) => { enMemoire.set(id, blob); };
export const oublierFichier = (id: string) => { enMemoire.delete(id); };

/** `null` : absent, ou ILLISIBLE — un fichier abîmé sur le disque ne doit pas
 *  arrêter les suivants. */
export async function lireFichier(id: string): Promise<Blob | null> {
  const m = enMemoire.get(id);
  if (m) return m;
  try {
    const f = await withStore<Fichier | undefined>(STORE_FICHIERS, "readonly", (s) => s.get(id));
    return f?.blob && (await lisible(f.blob)) ? f.blob : null;
  } catch {
    return null;
  }
}

/** IndexedDB rend parfois un blob dont le fichier a disparu : l'erreur n'arrive
 *  qu'à la lecture. */
export async function lisible(blob: Blob): Promise<boolean> {
  try { return blob.size > 0 && (await blob.slice(0, 16).arrayBuffer()).byteLength > 0; } catch { return false; }
}
