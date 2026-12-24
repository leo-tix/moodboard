"use client";

import { useEffect, useMemo, useState } from "react";
import { idContenuCapture, type ModeCapture, type NatureCapture } from "@/lib/capture/types";
import { ensureAnalyses, pomperAnalyses } from "@/lib/offline/analyses";
import { purgerApercus, useApercus } from "@/lib/offline/apercus";
import { dansTransaction, STORE_CAPTURES, STORE_FICHIERS, STORE_VISITS } from "@/lib/offline/db";
import { lireFichier } from "@/lib/offline/fichiers";
import { estQuotaDepasse, MESSAGE_STOCKAGE_PLEIN } from "@/lib/offline/http";
import { getLocalVisit, newLocalId, removeLocalBlock, type LocalVisit } from "@/lib/offline/localVisits";
import {
  discardOutboxItem, ensureAutoFlush, envoiEnCours, estBloque, flushOutbox, instantUnique,
  lireFiche, listerFiches, majFiche, notifierFile, relancerFiche, subscribeOutbox, type OutboxItem,
} from "@/lib/offline/outbox";
import { signaler } from "@/lib/offline/signal";
import { DEFAULT_SPAN } from "@/lib/visits/bentoSpans";
import type { BentoTile } from "@/lib/visits/bentoTypes";

// Porte d'entrée de la capture de visite (docs/capture-visite.md).
//
// Une promesse tenue ici, et nulle part ailleurs : quand `ajouterCapture` rend
// la main, l'image est sur le disque. Tout le reste — aperçu, recadrage,
// lecture, envoi — se fait ensuite en tâche de fond et peut être interrompu.

export type Cible = { visitId: string } | { localVisitId: string };

export interface CaptureVue {
  id: string;
  prisLe: number;
  apercuUrl: string | null;
  etat: "analyse" | "attente" | "envoi" | "envoyee" | "refusee";
  nature?: NatureCapture | "note" | "memo";
  texteHtml?: string;
  erreur?: string;
  /** Mémo : son, jouable depuis l'appareil. */
  sonUrl?: string | null;
  dureeSec?: number;
  /** Tuile renvoyée par le serveur (état « envoyee »). */
  tuile?: BentoTile | null;
}

/** Écrit la fiche, l'image et — pour une visite créée hors ligne — le bloc,
 *  dans UNE transaction : jamais d'image sans fiche, ni de bloc sans image. */
async function deposer(cible: Cible, fiche: OutboxItem, blob?: Blob): Promise<void> {
  const local = "localVisitId" in cible ? cible.localVisitId : null;
  const ecrire = () => dansTransaction<boolean>(
    [STORE_CAPTURES, STORE_FICHIERS, STORE_VISITS],
    "readwrite",
    (tx, rendre) => {
      const poser = () => {
        // La note d'une visite locale est tout entière dans son bloc.
        if (!local || blob) tx.objectStore(STORE_CAPTURES).put(fiche);
        if (blob) tx.objectStore(STORE_FICHIERS).put({ id: fiche.id, blob });
        rendre(true);
      };
      if (!local) return poser();
      const visites = tx.objectStore(STORE_VISITS);
      const req = visites.get(local);
      req.onsuccess = () => {
        const v = req.result as LocalVisit | undefined;
        if (!v) return;
        v.blocks.push({
          localId: newLocalId("blk"),
          type: blob ? "photo" : "note",
          captureId: fiche.id,
          prisLe: fiche.prisLe,
          content: fiche.html,
          createdAt: fiche.createdAt,
        });
        v.updatedAt = Date.now();
        v.rev = (v.rev ?? 0) + 1;
        if (v.syncState !== "syncing") v.syncState = "local";
        visites.put(v);
        poser();
      };
    },
    { strict: true },
  );
  let ok: boolean | undefined;
  try {
    ok = await ecrire();
  } catch (err) {
    if (!estQuotaDepasse(err)) throw err;
    // Plein : sacrifier les vignettes (dérivées) et réessayer une fois.
    try {
      await purgerApercus(0);
      ok = await ecrire();
    } catch {
      throw new Error(MESSAGE_STOCKAGE_PLEIN);
    }
  }
  if (!ok) throw new Error("Visite introuvable sur l'appareil.");
  notifierFile();
  if (local) signaler("visites");
}

const nouvelleFiche = (cible: Cible, prisLe: number): OutboxItem => ({
  id: crypto.randomUUID(),
  kind: "capture",
  visitId: "visitId" in cible ? cible.visitId : "",
  ...("localVisitId" in cible ? { localVisitId: cible.localVisitId } : {}),
  prisLe,
  createdAt: instantUnique(),
  attempts: 0,
});

/** Résolue dès que la photo est à l'abri sur l'appareil. */
export async function ajouterCapture(c: {
  cible: Cible; blob: Blob; mode: ModeCapture; prisLe: number; titre?: string;
}): Promise<string> {
  const base = nouvelleFiche(c.cible, c.prisLe);
  const fiche: OutboxItem = {
    ...base,
    captureId: base.id,
    mode: c.mode,
    title: c.titre?.trim() || undefined,
    filename: c.blob instanceof File ? c.blob.name : "capture.jpg",
  };
  await deposer(c.cible, fiche, c.blob);
  void pomperAnalyses();
  return fiche.id;
}

export async function ajouterNoteRapide(c: { cible: Cible; html: string; prisLe: number }): Promise<string> {
  const base = nouvelleFiche(c.cible, c.prisLe);
  await deposer(c.cible, { ...base, captureId: base.id, note: true, html: c.html });
  if ("visitId" in c.cible) void flushOutbox().catch(() => {});
  return base.id;
}

/** Corrige un texte pas encore envoyé. `false` : trop tard, il est parti. */
export async function modifierTexteCapture(id: string, html: string): Promise<boolean> {
  let fait = false;
  await majFiche(id, (i) => {
    if (i.envoyeLe) return;
    i.html = html;
    fait = true;
  });
  if (fait) notifierFile();
  return fait;
}

export const relancerCapture = (id: string): Promise<void> => relancerFiche(id);
/** Sur confirmation de l'utilisateur seulement. */
export async function abandonnerCapture(id: string): Promise<void> {
  const fiche = await lireFiche(id);
  const visite = fiche?.localVisitId ? await getLocalVisit(fiche.localVisitId) : null;
  const bloc = visite?.blocks.find((b) => b.captureId === id);
  if (visite && bloc) await removeLocalBlock(visite.localId, bloc.localId);
  else await discardOutboxItem(id);
}

/** Copie dans les fichiers du téléphone — dernier recours d'une capture
 *  refusée. La capture reste où elle est. */
export async function exporterCapture(id: string): Promise<void> {
  const fiche = await lireFiche(id);
  const blob = fiche?.blob ?? (await lireFichier(id));
  if (!blob) return;
  const quand = new Date(fiche?.prisLe ?? Date.now()).toISOString().slice(0, 19).replace(/[T:]/g, "-");
  const nom = fiche?.kind === "memo" ? fiche.filename ?? "memo.webm" : `visite-${quand}.jpg`;
  const fichier = new File([blob], nom, { type: blob.type });
  // iOS n'enregistre dans Photos que par la feuille de partage.
  if (navigator.canShare?.({ files: [fichier] })) {
    try { await navigator.share({ files: [fichier] }); return; } catch (e) {
      if ((e as Error).name === "AbortError") return;
    }
  }
  const url = URL.createObjectURL(fichier);
  Object.assign(document.createElement("a"), { href: url, download: nom }).click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

const natureDe = (i: OutboxItem): CaptureVue["nature"] =>
  i.kind === "memo" ? "memo" : i.note ? "note" : i.analyse?.nature;

const etatDe = (i: OutboxItem): CaptureVue["etat"] =>
  i.envoyeLe ? "envoyee"
  : envoiEnCours() === i.id ? "envoi"
  : estBloque(i) ? "refusee"
  : i.kind === "capture" && !i.note && !i.analyse ? "analyse"
  : "attente";

// Sons des mémos en attente : une URL stable par mémo, sinon la lecture
// s'arrêterait à chaque changement de la file.
const sons = new Map<string, string>();
function sonDe(i: OutboxItem): string | null {
  if (!i.blob) return sons.get(i.id) ?? null;
  if (!sons.has(i.id)) sons.set(i.id, URL.createObjectURL(i.blob));
  return sons.get(i.id)!;
}

/** Captures de cette visite encore sur l'appareil, dans l'ordre de la prise. */
export function useCapturesVisite(cible: Cible): CaptureVue[] {
  const visitId = "visitId" in cible ? cible.visitId : null;
  const localVisitId = "localVisitId" in cible ? cible.localVisitId : null;
  const [vues, setVues] = useState<CaptureVue[]>([]);
  const apercus = useApercus();

  useEffect(() => {
    let vivant = true;
    let version = 0;
    ensureAutoFlush();
    ensureAnalyses();
    const relire = () => {
      const v = ++version;
      listerFiches()
        .then((fiches) => {
          // Une lecture lancée plus tôt peut finir après : ne pas reculer.
          if (!vivant || v !== version) return;
          setVues(fiches
            .filter((i) => (i.kind === "capture" || (i.kind === "memo" && !!i.captureId))
              && (localVisitId ? i.localVisitId === localVisitId : !i.localVisitId && i.visitId === visitId))
            .map((i) => ({
              id: i.id,
              prisLe: i.prisLe ?? i.createdAt,
              apercuUrl: null,
              etat: etatDe(i),
              nature: natureDe(i),
              texteHtml: i.html,
              erreur: i.lastError,
              ...(i.kind === "memo" ? { sonUrl: sonDe(i), dureeSec: i.durationSec } : {}),
              tuile: i.tuile,
            })));
        })
        .catch(() => {});
    };
    relire();
    const stop = subscribeOutbox(relire);
    return () => { vivant = false; stop(); };
  }, [visitId, localVisitId]);

  return useMemo(
    () => vues.map((v) => ({ ...v, apercuUrl: apercus.url(idContenuCapture(v.id)) })),
    [vues, apercus],
  );
}

/** Tuile provisoire d'une capture. MÊME clé que la tuile du serveur : quand
 *  celle-ci prend le relais, l'écran ne bouge pas. */
export function tuileDeCapture(v: CaptureVue): BentoTile {
  const id = idContenuCapture(v.id);
  const base = { id, prisLe: v.prisLe };
  if (v.nature === "memo") {
    return {
      ...base, type: "audio", ...DEFAULT_SPAN.audio,
      content: { type: "audio", id, storageKey: v.sonUrl ?? "", durationSec: v.dureeSec ?? null, transcript: null, wordTimings: null },
    };
  }
  if (v.nature === "note" || v.nature === "texte") {
    return { ...base, type: "note", ...DEFAULT_SPAN.note, content: { type: "note", id, content: v.texteHtml ?? "" } };
  }
  return {
    ...base, type: "image", ...DEFAULT_SPAN.image,
    content: {
      type: "image", id, title: "", author: null, year: null,
      thumbnailKey: v.apercuUrl, storageKey: v.apercuUrl, width: null, height: null,
    },
  };
}
