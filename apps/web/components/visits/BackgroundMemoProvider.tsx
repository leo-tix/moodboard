"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { transcribeBlobLocally } from "@/lib/audio/transcribe";
import { enqueueCapture } from "@/lib/offline/outbox";
import { delaiEnvoi, fetchAvecDelai, lireReponse } from "@/lib/offline/http";
import { CibleMemoContext, libererMemo } from "@/lib/offline/memos";
import { enregistrerModif } from "@/lib/offline/modifs";
import { idContenuCapture } from "@/lib/capture/types";
import { signaler } from "@/lib/offline/signal";
import { serverReachable } from "@/lib/offline/useServerReachable";
import { notifyVisitTilesDirty } from "@/lib/visits/events";

// Traitement de fond des mémos vocaux (2026-07-19). À la fin de l'enregistrement,
// le mémo est traité SANS bloquer l'utilisateur : écrit sur l'appareil → la tuile
// apparaît tout de suite (audio jouable), puis transcription + timings par mot dans un
// Web Worker (UI non figée, voir lib/audio/whisper.worker.ts), puis mise à jour
// de la tuile. L'utilisateur continue à manipuler le carnet pendant ce temps ;
// le FAB « + » affiche un spinner tant qu'au moins un mémo est en traitement.
interface BackgroundMemoCtx {
  /** Lance le pipeline de fond pour un clip fraîchement enregistré. */
  processMemo: (blob: Blob, durationSec: number) => void;
  /** Nombre de mémos en cours de traitement (0 = rien en fond). */
  activeCount: number;
  /** Dernier message d'erreur non bloquant (upload/transcription), ou null. */
  error: string | null;
  clearError: () => void;
}

const Ctx = createContext<BackgroundMemoCtx | null>(null);
export function useBackgroundMemo(): BackgroundMemoCtx | null {
  return useContext(Ctx);
}

// Le modèle Whisper (~200 Mo) est-il déjà sur l'appareil ? transformers.js le
// range dans le Cache Storage « transformers-cache » (nom par défaut).
async function modeleEnCache(): Promise<boolean> {
  try {
    if (typeof caches === "undefined" || !(await caches.has("transformers-cache"))) return false;
    const c = await caches.open("transformers-cache");
    return (await c.keys()).some((r) => /whisper/i.test(r.url));
  } catch {
    return false;
  }
}

/**
 * Peut-on lancer la transcription SANS que l'utilisateur l'ait demandée ?
 *
 * Le premier usage télécharge ~200 Mo. Déclenché d'office sur un forfait
 * mobile (ou en mode « économie de données »), cela vidait le forfait en
 * pleine visite sans prévenir (audit 2026-12-08). Modèle déjà en cache : pas
 * de téléchargement, on y va. Sinon, pas sur réseau cellulaire / économie de
 * données / sans réseau. NB : `navigator.connection` n'existe pas sur Safari
 * (iOS) — on y garde alors l'ancien comportement, faute de signal.
 */
async function transcriptionAutorisee(enLigne: boolean): Promise<boolean> {
  if (await modeleEnCache()) return true;
  if (!enLigne) return false; // téléchargement impossible de toute façon
  const c = (navigator as Navigator & {
    connection?: { saveData?: boolean; type?: string; effectiveType?: string };
  }).connection;
  if (!c) return true;
  if (c.saveData) return false;
  if (c.type === "cellular") return false;
  if (c.effectiveType && /(^|-)(2g|3g)$/.test(c.effectiveType)) return false;
  return true;
}

export function BackgroundMemoProvider({ visitId, children }: { visitId: string; children: React.ReactNode }) {
  const [activeCount, setActiveCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const clearError = useCallback(() => setError(null), []);

  // Transcriptions DIFFÉRÉES (réseau mobile) : en attente d'une connexion où le
  // téléchargement du modèle est raisonnable. En mémoire seulement — perdues au
  // rechargement, mais l'audio, lui, est à l'abri : seul son texte manque.
  const differees = useRef<{ captureId: string; blob: Blob }[]>([]);

  // Le texte suit son propre chemin, gardé sur l'appareil comme le reste, et
  // n'est envoyé qu'une fois le mémo arrivé (`attendre`).
  const transcrireEtRattacher = useCallback(async (captureId: string, blob: Blob) => {
    const { text, words } = await transcribeBlobLocally(blob);
    if (!text && words.length === 0) return;
    const id = idContenuCapture(captureId);
    await enregistrerModif({
      visitId, cible: `audio-${id}`, methode: "PATCH", url: `/api/visits/${visitId}/audio/${id}`,
      corps: { transcript: text || null, wordTimings: words }, attendre: captureId,
    });
  }, [visitId]);

  // Passage en wifi : on reprend les transcriptions mises de côté.
  useEffect(() => {
    const c = (navigator as Navigator & { connection?: EventTarget }).connection;
    if (!c?.addEventListener) return;
    const reprendre = async () => {
      if (differees.current.length === 0 || !(await transcriptionAutorisee(true))) return;
      const lot = differees.current.splice(0);
      for (const d of lot) {
        try { await transcrireEtRattacher(d.captureId, d.blob); } catch { /* best-effort */ }
      }
    };
    c.addEventListener("change", reprendre);
    return () => c.removeEventListener("change", reprendre);
  }, [transcrireEtRattacher]);

  const processMemo = useCallback(
    (blob: Blob, durationSec: number) => {
      setActiveCount((c) => c + 1);
      const ext = blob.type.split(";")[0].split("/")[1] || "webm";
      const filename = `memo-${Date.now()}.${ext}`;

      (async () => {
        // 1) À l'abri D'ABORD. La tuile apparaît aussitôt, jouable, et la file
        //    s'occupe de l'envoi — réseau ou pas. L'envoi direct qui précédait
        //    n'existait qu'en mémoire : app fermée pendant qu'il « pendait »,
        //    le mémo était perdu.
        let captureId: string;
        try {
          captureId = (await enqueueCapture({ kind: "memo", visitId, blob, filename, durationSec })).id;
        } catch (err) {
          // Stockage du téléphone plein ou indisponible : il ne reste que le
          // réseau.
          try {
            const fd = new FormData();
            fd.append("file", blob, filename);
            fd.append("durationSec", String(durationSec));
            const res = await fetchAvecDelai(`/api/visits/${visitId}/audio`, { method: "POST", body: fd }, delaiEnvoi(blob.size));
            await lireReponse(res, "Envoi du mémo");
            void libererMemo(blob);
            notifyVisitTilesDirty(visitId);
          } catch {
            // La copie de dictée, elle, est peut-être complète : elle sera
            // reproposée (RepriseMemo).
            setError(`Mémo NON enregistré : ${err instanceof Error ? err.message : String(err)}`);
            signaler("memos");
          }
          return;
        }

        // 2) Transcription + repères par mot dans le worker (UI non bloquée).
        if (!(await transcriptionAutorisee(await serverReachable()))) {
          differees.current.push({ captureId, blob });
          return;
        }
        try {
          await transcrireEtRattacher(captureId, blob);
        } catch {
          setError("La transcription du mémo a échoué — l'audio est bien dans le carnet.");
        }
      })().finally(() => setActiveCount((c) => Math.max(0, c - 1)));
    },
    [visitId, transcrireEtRattacher],
  );

  const cible = useMemo(() => ({ visitId }), [visitId]);
  return (
    <CibleMemoContext.Provider value={cible}>
      <Ctx.Provider value={{ processMemo, activeCount, error, clearError }}>{children}</Ctx.Provider>
    </CibleMemoContext.Provider>
  );
}
