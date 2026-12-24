"use client";

import { createContext, useContext, useEffect, useState } from "react";
import { estAMoi, signature, type Possede } from "./compte";
import { dansTransaction, STORE_ENREGISTREMENTS, STORE_MORCEAUX, toutLire, withStore } from "./db";
import { OCCUPE, sousVerrou } from "./http";
import { avecPlace } from "./place";
import { ecouter, signaler } from "./signal";

// Mémo vocal EN COURS, écrit sur l'appareil seconde par seconde. L'app fermée ou
// tuée en pleine dictée, tout ce qui a été dit jusque-là se retrouve au retour.
//
// Un morceau ne se lit pas seul : le premier porte l'en-tête du fichier (webm,
// ou mp4 fragmenté sur iPhone), les autres le prolongent. On les garde donc
// numérotés, et on recolle depuis le premier SANS TROU.

/** Où ranger le mémo. `envoi` : planche, sans file d'attente. */
export type CibleMemo = { visitId: string } | { localVisitId: string } | { envoi: string };

export const CibleMemoContext = createContext<CibleMemo | null>(null);
export const useCibleMemo = () => useContext(CibleMemoContext);

interface Enregistrement extends Possede {
  id: string;
  cible: CibleMemo;
  mime: string;
  debut: number;
  dureeSec: number;
}
interface Morceau { memo: string; n: number; son: ArrayBuffer }

export interface MemoInterrompu extends Enregistrement { blob: Blob }

const verrou = (id: string) => `moodboard-memo-${id}`;

/** Morceaux utilisables : depuis le premier, jusqu'au premier trou. Pure. */
export function sansTrou<T extends { n: number }>(morceaux: readonly T[]): T[] {
  const tries = [...morceaux].sort((a, b) => a.n - b.n);
  const trou = tries.findIndex((m, i) => m.n !== i);
  return trou === -1 ? tries : tries.slice(0, trou);
}

export interface Dictee {
  id: string;
  ajouter: (son: Blob) => void;
  /** Le clip complet est là : rattache la copie de l'appareil à ce blob, que
   *  `libererMemo` effacera une fois le mémo rangé. */
  terminer: (clip: Blob) => void;
  /** Jeté par l'utilisateur. */
  jeter: () => void;
}

const parClip = new WeakMap<Blob, string>();
/** Identifiant de la dictée d'où vient ce clip : le mémo le reprend, l'ajouter
 *  deux fois ne fait donc qu'un mémo. */
export const idMemo = (clip: Blob): string | undefined => parClip.get(clip);

export function commencerDictee(cible: CibleMemo, mime: string): Dictee {
  const fiche: Enregistrement = { id: crypto.randomUUID(), cible, mime, debut: Date.now(), dureeSec: 0, ...signature() };
  // Pris tant que la dictée dure : un autre onglet ne la croira pas interrompue.
  let lacher = () => {};
  const finie = new Promise<void>((ok) => { lacher = ok; });
  void sousVerrou(verrou(fiche.id), () => finie).catch(() => {});

  const dus: Blob[] = [];
  let ecrits = 0;
  let ferme = false;
  let suite: Promise<unknown> = Promise.resolve();
  const ecrire = async () => {
    const lot = dus.slice();
    if (lot.length === 0 || ferme) return;
    // En octets et non en Blob : un fichier par seconde sur le disque, sinon.
    const sons = await Promise.all(lot.map((b) => b.arrayBuffer()));
    await avecPlace(() => dansTransaction([STORE_ENREGISTREMENTS, STORE_MORCEAUX], "readwrite", (tx) => {
      tx.objectStore(STORE_ENREGISTREMENTS).put({ ...fiche, dureeSec: Math.max(1, Math.round((Date.now() - fiche.debut) / 1000)) });
      sons.forEach((son, i) => tx.objectStore(STORE_MORCEAUX).put({ memo: fiche.id, n: ecrits + i, son } satisfies Morceau));
    }));
    ecrits += lot.length;
    dus.splice(0, lot.length);
  };
  return {
    id: fiche.id,
    // Un échec (appareil plein) garde le morceau dû : il partira avec le suivant.
    ajouter: (son) => { dus.push(son); suite = suite.then(ecrire).catch(() => {}); },
    terminer: (clip) => { parClip.set(clip, fiche.id); void suite.finally(lacher); },
    jeter: () => { ferme = true; suite = suite.then(() => effacer(fiche.id)).catch(() => {}).finally(lacher); },
  };
}

async function effacer(id: string): Promise<void> {
  await dansTransaction([STORE_ENREGISTREMENTS, STORE_MORCEAUX], "readwrite", (tx) => {
    tx.objectStore(STORE_ENREGISTREMENTS).delete(id);
    tx.objectStore(STORE_MORCEAUX).delete(IDBKeyRange.bound([id, 0], [id, Infinity]));
  });
  signaler("memos");
}

/** Le mémo est rangé ailleurs (file, visite locale, serveur) : la copie de
 *  dictée n'a plus d'objet. */
export async function libererMemo(clip: Blob): Promise<void> {
  const id = parClip.get(clip);
  // Derrière la dernière écriture de la dictée, qui le tient encore peut-être.
  if (id) await attendreLibre(id).then(() => effacer(id)).catch(() => {});
}

async function attendreLibre(id: string): Promise<void> {
  for (let i = 0; i < 40; i++) {
    if ((await sousVerrou(verrou(id), async () => {})) !== OCCUPE) return;
    await new Promise((ok) => setTimeout(ok, 50));
  }
}

/** Dictées restées en plan, les plus anciennes d'abord. */
export async function listerInterrompus(): Promise<MemoInterrompu[]> {
  const res: MemoInterrompu[] = [];
  for (const e of (await toutLire<Enregistrement>(STORE_ENREGISTREMENTS)).filter(estAMoi)) {
    if ((await sousVerrou(verrou(e.id), async () => {})) === OCCUPE) continue; // en cours
    const tous = await withStore<Morceau[]>(STORE_MORCEAUX, "readonly", (s) => s.getAll(IDBKeyRange.bound([e.id, 0], [e.id, Infinity])));
    const bons = sansTrou(tous);
    if (bons.length === 0) { await effacer(e.id); continue; }
    const blob = new Blob(bons.map((m) => m.son), { type: e.mime });
    parClip.set(blob, e.id);
    res.push({ ...e, blob });
  }
  return res.sort((a, b) => a.debut - b.debut);
}

export function useInterrompus(): MemoInterrompu[] {
  const [memos, setMemos] = useState<MemoInterrompu[]>([]);
  useEffect(() => {
    let vivant = true;
    const relire = () => { listerInterrompus().then((l) => { if (vivant) setMemos(l); }).catch(() => {}); };
    // Laisse au mémo qui vient de se terminer le temps d'être rangé.
    const t = setTimeout(relire, 1500);
    const stop = ecouter("memos", relire);
    return () => { vivant = false; clearTimeout(t); stop(); };
  }, []);
  return memos;
}
