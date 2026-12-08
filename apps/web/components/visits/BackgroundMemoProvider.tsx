"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { transcribeBlobLocally } from "@/lib/audio/transcribe";
import { enqueueCapture } from "@/lib/offline/outbox";
import { estRefusDefinitif, fetchAvecDelai, HttpError } from "@/lib/offline/http";
import { serverReachable } from "@/lib/offline/useServerReachable";
import { notifyVisitTilesDirty } from "@/lib/visits/events";

// Traitement de fond des mémos vocaux (2026-07-19). À la fin de l'enregistrement,
// le mémo est traité SANS bloquer l'utilisateur : upload → la tuile apparaît
// tout de suite (audio jouable), puis transcription + timings par mot dans un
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

type Mots = { word: string; start: number; end: number }[];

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
  const router = useRouter();
  const [activeCount, setActiveCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const clearError = useCallback(() => setError(null), []);
  // router.refresh() ré-rend toute la page ; on évite d'en déclencher trop
  // rapprochés quand plusieurs mémos finissent quasi ensemble.
  const refreshTimer = useRef<number | null>(null);
  const scheduleRefresh = useCallback(() => {
    if (refreshTimer.current) window.clearTimeout(refreshTimer.current);
    // router.refresh() seul peut rejouer un payload RSC mis en cache jusqu'à
    // 30s (staleTimes.dynamic) — notifyVisitTilesDirty déclenche en plus une
    // resynchronisation par `fetch` direct côté VisitJournal, jamais soumis
    // à ce cache (même bug que les photos/vidéos du FAB, 2026-10-16).
    refreshTimer.current = window.setTimeout(() => {
      router.refresh();
      notifyVisitTilesDirty(visitId);
    }, 120);
  }, [router, visitId]);

  // Transcriptions DIFFÉRÉES (réseau mobile) : mémos déjà dans le carnet, en
  // attente d'une connexion où le téléchargement du modèle est raisonnable.
  // En mémoire seulement — perdues au rechargement, mais l'audio, lui, est
  // déjà sur le serveur : seule la transcription manque.
  const differees = useRef<{ audioId: string; blob: Blob }[]>([]);

  const transcrireEtRattacher = useCallback(async (audioId: string, blob: Blob) => {
    const { text, words } = await transcribeBlobLocally(blob);
    if (text || words.length > 0) {
      await fetchAvecDelai(`/api/visits/${visitId}/audio/${audioId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transcript: text || null, wordTimings: words }),
      }).catch(() => {});
      scheduleRefresh();
    }
  }, [visitId, scheduleRefresh]);

  // Passage en wifi : on reprend les transcriptions mises de côté.
  useEffect(() => {
    const c = (navigator as Navigator & { connection?: EventTarget }).connection;
    if (!c?.addEventListener) return;
    const reprendre = async () => {
      if (differees.current.length === 0 || !(await transcriptionAutorisee(true))) return;
      const lot = differees.current.splice(0);
      for (const d of lot) {
        try { await transcrireEtRattacher(d.audioId, d.blob); } catch { /* best-effort */ }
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

      /** Met le mémo en file (rejeu automatique), transcrit si possible. */
      const mettreEnFile = async (enLigne: boolean) => {
        let transcript: string | undefined;
        let wordTimings: Mots | undefined;
        if (await transcriptionAutorisee(enLigne)) {
          try {
            const r = await transcribeBlobLocally(blob);
            transcript = r.text.trim() || undefined;
            wordTimings = r.words.length > 0 ? r.words : undefined;
          } catch { /* transcription best-effort */ }
        }
        await enqueueCapture({ kind: "memo", visitId, blob, filename, durationSec, transcript, wordTimings });
      };

      (async () => {
        let enFile = false;
        try {
          // Sonde EFFECTIVE plutôt que `navigator.onLine` (vrai sur un wifi
          // captif de musée, où l'envoi direct échouerait à coup sûr).
          if (!(await serverReachable())) {
            await mettreEnFile(false);
            enFile = true;
            setError("Hors ligne — mémo gardé en file, envoi automatique au retour du réseau.");
            return;
          }

          // 1) Upload de l'audio → la tuile apparaît (transcription à venir).
          const fd = new FormData();
          fd.append("file", blob, filename);
          fd.append("durationSec", String(durationSec));
          let res: Response;
          try {
            res = await fetchAvecDelai(`/api/visits/${visitId}/audio`, { method: "POST", body: fd });
          } catch {
            // Le fetch a LEVÉ (coupure, wifi captif, délai dépassé) : c'est
            // précisément le cas où le mémo était perdu — le `catch` global
            // affichait « l'audio reste enregistré » alors qu'il n'existait
            // plus nulle part (audit 2026-12-08). Mis en file, lui aussi.
            await mettreEnFile(false);
            enFile = true;
            setError("Réseau instable — mémo gardé en file, envoi automatique dès que possible.");
            return;
          }
          const data = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
          if (!res.ok || !data.id) {
            // Refusé (quota…) ou erreur serveur : en file quand même — rien ne
            // se perd ; un refus définitif apparaît en échec sur la pastille
            // de la file, avec son motif, réessayable ou abandonnable.
            await mettreEnFile(true);
            enFile = true;
            const definitif = estRefusDefinitif(new HttpError("", res.status));
            setError(
              definitif
                ? `Mémo refusé par le serveur${data.error ? ` (${data.error})` : ""} — gardé sur le téléphone, voir la pastille d'envoi.`
                : "Réseau instable — mémo gardé en file, envoi automatique dès que possible.",
            );
            return;
          }
          scheduleRefresh();

          // 2) Transcription + timings dans le worker (UI non bloquée) — sauf
          //    sur réseau mobile tant que le modèle n'est pas téléchargé.
          if (!(await transcriptionAutorisee(true))) {
            differees.current.push({ audioId: data.id, blob });
            setError("Mémo ajouté. Transcription différée (réseau mobile, modèle de ~200 Mo à télécharger) — elle se lancera en wifi.");
            return;
          }

          // 3) Rattache le résultat à la tuile déjà créée.
          try {
            await transcrireEtRattacher(data.id, blob);
          } catch {
            setError("La transcription du mémo a échoué — l'audio est bien dans le carnet.");
          }
        } catch (err) {
          // Échec AVANT que le mémo soit à l'abri (serveur ou file) : dernier
          // recours, la file ; si même elle échoue (stockage plein), le dire.
          if (!enFile) {
            try {
              await enqueueCapture({ kind: "memo", visitId, blob, filename, durationSec });
              setError("Envoi du mémo impossible — gardé en file, envoi automatique dès que possible.");
              return;
            } catch (e) {
              setError(`Mémo NON enregistré : ${e instanceof Error ? e.message : String(err)}`);
              return;
            }
          }
          setError("Le traitement du mémo a échoué — il reste en file d'envoi.");
        } finally {
          setActiveCount((c) => Math.max(0, c - 1));
        }
      })();
    },
    [visitId, scheduleRefresh, transcrireEtRattacher],
  );

  return <Ctx.Provider value={{ processMemo, activeCount, error, clearError }}>{children}</Ctx.Provider>;
}
