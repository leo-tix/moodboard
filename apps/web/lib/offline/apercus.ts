"use client";

import { useEffect, useMemo, useState } from "react";
import { idContenuCapture } from "@/lib/capture/types";
import { dansTransaction, STORE_APERCUS, STORE_CAPTURES, toutLire, withStore } from "./db";
import { ecouter, signaler } from "./signal";

// Petites vignettes de ce qui a été capturé SUR CET APPAREIL, rangées sous
// l'identifiant serveur de la capture (`cap_<uuid>`), connu dès la prise.
//
// Elles servent trois fois : montrer la photo aussitôt prise, éviter le
// clignotement quand la tuile du serveur prend le relais, et tenir lieu
// d'image quand le carnet est rouvert sans réseau (les photos du serveur sont
// sur un autre domaine, illisibles pour nous donc impossibles à recopier).
//
// Donnée DÉRIVÉE : on peut l'effacer sans rien perdre.

interface Apercu {
  id: string;
  blob: Blob;
  /** Vignette serveur correspondante, une fois envoyée. Recadrée depuis ? la
   *  clé a changé, et l'aperçu local ne vaut plus rien. */
  thumbnailKey?: string | null;
  creeLe: number;
}

const COTE_MAX = 720;
const GARDES = 400;

function dimensions(w: number, h: number, cote: number) {
  const k = Math.min(1, cote / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/** Réduit une image à la taille d'un aperçu. `null` si elle est indéchiffrable
 *  par ce navigateur — la capture, elle, reste entière. */
export async function reduire(blob: Blob, cote = COTE_MAX, qualite = 0.78): Promise<Blob | null> {
  try {
    const bitmap = await createImageBitmap(blob);
    const { w, h } = dimensions(bitmap.width, bitmap.height, cote);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx?.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();
    if (!ctx) return null;
    return await new Promise((ok) => canvas.toBlob(ok, "image/jpeg", qualite));
  } catch {
    return null;
  }
}

export async function ecrireApercu(captureId: string, blob: Blob): Promise<void> {
  const id = idContenuCapture(captureId);
  await withStore(STORE_APERCUS, "readwrite", (s) => s.put({ id, blob, creeLe: Date.now() } satisfies Apercu));
  oublierUrl(id);
  signaler("apercus");
}

/** Retient la vignette serveur que cet aperçu représente. */
export async function dater(id: string, thumbnailKey: string | null): Promise<void> {
  await dansTransaction([STORE_APERCUS], "readwrite", (tx) => {
    const s = tx.objectStore(STORE_APERCUS);
    const r = s.get(id);
    r.onsuccess = () => { if (r.result) s.put({ ...(r.result as Apercu), thumbnailKey }); };
  });
  const connu = urls.get(id);
  if (connu) connu.thumbnailKey = thumbnailKey;
  signaler("apercus");
}

export async function supprimerApercu(id: string): Promise<void> {
  await withStore(STORE_APERCUS, "readwrite", (s) => { s.delete(id); });
  oublierUrl(id);
  signaler("apercus");
}

/** Ne garde que les aperçus récents, plus ceux des captures encore en file.
 *  `garder` à 0 pour faire de la place quand l'appareil est plein. */
export async function purgerApercus(garder = GARDES): Promise<void> {
  await dansTransaction([STORE_APERCUS, STORE_CAPTURES], "readwrite", (tx) => {
    const enFile = tx.objectStore(STORE_CAPTURES).getAllKeys();
    const tous = tx.objectStore(STORE_APERCUS).getAll();
    tous.onsuccess = () => {
      const proteges = new Set((enFile.result as string[]).map(idContenuCapture));
      (tous.result as Apercu[])
        .filter((a) => !proteges.has(a.id))
        .sort((a, b) => b.creeLe - a.creeLe)
        .slice(garder)
        .forEach((a) => tx.objectStore(STORE_APERCUS).delete(a.id));
    };
  });
}

// ── URL d'objet ──
// Partagées par toute la page et stables : recréer l'URL d'un aperçu à chaque
// rendu ferait clignoter la grille. Un blob venu d'IndexedDB reste sur disque,
// l'URL ne retient donc presque rien en mémoire.
const urls = new Map<string, { url: string; thumbnailKey?: string | null }>();

function oublierUrl(id: string) {
  const u = urls.get(id);
  if (!u) return;
  urls.delete(id);
  // L'ancienne image est peut-être encore à l'écran.
  setTimeout(() => URL.revokeObjectURL(u.url), 10_000);
}

export interface ApercusLocaux {
  /** URL locale d'un contenu capturé ici. `thumbnailKey` : la vignette que le
   *  serveur annonce aujourd'hui — si elle a changé (recadrage), l'aperçu est
   *  périmé et n'est pas rendu. */
  url: (id: string, thumbnailKey?: string | null) => string | null;
}

export const AUCUN_APERCU: ApercusLocaux = { url: () => null };

export function useApercus(): ApercusLocaux {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let vivant = true;
    let enCours = false;
    let encore = false;
    const relire = async () => {
      if (enCours) { encore = true; return; }
      enCours = true;
      try {
        do {
          encore = false;
          const tous = await toutLire<Apercu>(STORE_APERCUS);
          for (const a of tous) {
            const connu = urls.get(a.id);
            if (connu) connu.thumbnailKey = a.thumbnailKey;
            else urls.set(a.id, { url: URL.createObjectURL(a.blob), thumbnailKey: a.thumbnailKey });
          }
        } while (encore);
      } catch { /* stockage indisponible : pas d'aperçu, rien d'autre */ }
      enCours = false;
      if (vivant) setVersion((v) => v + 1);
    };
    void relire();
    const stop = ecouter("apercus", () => void relire());
    return () => { vivant = false; stop(); };
  }, []);

  return useMemo(() => ({
    url: (id, thumbnailKey) => {
      const u = urls.get(id);
      if (!u) return null;
      if (thumbnailKey && u.thumbnailKey && thumbnailKey !== u.thumbnailKey) return null;
      return u.url;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [version]);
}
