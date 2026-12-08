"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CanvasElement } from "@/lib/moodboard/types";

/**
 * Synchronisation fiable d'une planche avec le serveur.
 *
 * Remplace l'ancien autosave « un seul payload en attente » qui perdait des
 * modifications (un changement de titre pendant le debounce écrasait le
 * déplacement d'image en attente, aucune erreur réseau n'était signalée, la
 * fermeture d'onglet perdait la dernière seconde, et le dernier écrivain
 * gagnait toujours contre l'extension Chrome / un co-éditeur).
 *
 * Principes :
 *  - on ne mémorise que QUELS champs sont sales ; le contenu est relu dans les
 *    refs de l'éditeur au moment de l'envoi (toujours l'état le plus récent) ;
 *  - un seul PATCH en vol à la fois (pas de réponses dans le désordre) ;
 *  - contrôle optimiste via `updatedAt` (sans migration) : le serveur refuse
 *    (409) si la planche a bougé depuis notre dernière version connue, nous
 *    renvoie son état, l'éditeur fusionne (ajouts distants conservés) et on
 *    renvoie ;
 *  - échec → statut « erreur » visible, nouvel essai espacé, reprise au retour
 *    du réseau ;
 *  - copie de secours en localStorage tant que des modifs ne sont pas
 *    confirmées par le serveur, proposée à la restauration au rechargement ;
 *  - envoi `keepalive` à la fermeture / mise en arrière-plan de l'onglet.
 */

export type SyncStatus = "saved" | "pending" | "saving" | "error" | "offline";

export interface BoardSnapshot {
  canvasData: CanvasElement[];
  title: string;
  background: string;
}

export interface ServerBoardState extends BoardSnapshot {
  updatedAt: string;
}

export interface LocalBackup extends BoardSnapshot {
  savedAt: number;
  base: string;
}

type Dirty = { canvas: boolean; title: boolean; background: boolean };
const CLEAN: Dirty = { canvas: false, title: false, background: false };
const isDirty = (d: Dirty) => d.canvas || d.title || d.background;
const orDirty = (a: Dirty, b: Dirty): Dirty => ({
  canvas: a.canvas || b.canvas,
  title: a.title || b.title,
  background: a.background || b.background,
});

const DEBOUNCE_MS = 1200;
const RETRY_DELAYS = [2000, 5000, 15000, 30000];
// Limite des requêtes `keepalive` (≈ 64 Ko cumulés côté navigateur).
const KEEPALIVE_MAX = 60_000;

const backupKey = (id: string) => `moodboard-unsaved:${id}`;

export function readLocalBackup(id: string): LocalBackup | null {
  try {
    const raw = localStorage.getItem(backupKey(id));
    if (!raw) return null;
    const b = JSON.parse(raw) as LocalBackup;
    return Array.isArray(b?.canvasData) ? b : null;
  } catch {
    return null;
  }
}

export function clearLocalBackup(id: string) {
  try { localStorage.removeItem(backupKey(id)); } catch { /* quota / mode privé */ }
}

interface Options {
  id: string;
  initialUpdatedAt: string;
  /** État courant de l'éditeur (lu au moment de l'envoi). */
  getSnapshot: () => BoardSnapshot;
  /**
   * Le serveur a une version plus récente. `hasLocalChanges` = des modifs
   * locales n'étaient pas encore enregistrées : l'éditeur doit FUSIONNER
   * (garder les siennes + ajouter les éléments distants inconnus). Sinon il
   * peut adopter l'état serveur tel quel. Renvoie true si le canvas local a
   * changé et doit être renvoyé.
   */
  onRemoteState: (server: ServerBoardState, hasLocalChanges: boolean) => boolean;
}

export function useBoardSync({ id, initialUpdatedAt, getSnapshot, onRemoteState }: Options) {
  const [status, setStatus] = useState<SyncStatus>("saved");
  const [lastError, setLastError] = useState<string | null>(null);

  const baseRef = useRef(initialUpdatedAt);
  const dirtyRef = useRef<Dirty>({ ...CLEAN });
  const inFlightRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryIdxRef = useRef(0);
  const getSnapshotRef = useRef(getSnapshot);
  const onRemoteRef = useRef(onRemoteState);
  useLayoutEffect(() => {
    getSnapshotRef.current = getSnapshot;
    onRemoteRef.current = onRemoteState;
  });

  const writeBackup = useCallback(() => {
    try {
      const snap = getSnapshotRef.current();
      const b: LocalBackup = { ...snap, savedAt: Date.now(), base: baseRef.current };
      localStorage.setItem(backupKey(id), JSON.stringify(b));
    } catch { /* quota dépassé : tant pis, le serveur reste la référence */ }
  }, [id]);

  const buildBody = useCallback((take: Dirty) => {
    const snap = getSnapshotRef.current();
    const body: Record<string, unknown> = { baseUpdatedAt: baseRef.current };
    if (take.canvas) body.canvasData = snap.canvasData;
    if (take.title) body.title = snap.title;
    if (take.background) body.background = snap.background;
    return body;
  }, []);

  const runRef = useRef<() => Promise<void>>(async () => {});

  const schedule = useCallback((delay: number) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => { timerRef.current = null; void runRef.current(); }, delay);
  }, []);

  const run = useCallback(async () => {
    if (inFlightRef.current) return; // relancé à la fin de l'envoi en cours
    const take = dirtyRef.current;
    if (!isDirty(take)) { setStatus("saved"); return; }
    dirtyRef.current = { ...CLEAN };
    inFlightRef.current = true;
    setStatus("saving");
    writeBackup();

    let retryAfter: number | null = null;
    try {
      const res = await fetch(`/api/moodboards/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildBody(take)),
      });
      if (res.status === 409) {
        // Conflit : quelqu'un (extension, co-éditeur, autre onglet) a écrit
        // entre-temps. On reprend sa version comme base et on refusionne.
        const server = (await res.json()) as ServerBoardState;
        baseRef.current = server.updatedAt;
        const changed = onRemoteRef.current(server, true);
        dirtyRef.current = orDirty(dirtyRef.current, { ...take, canvas: take.canvas || changed });
        retryAfter = 0;
      } else if (!res.ok) {
        const msg = res.status === 413
          ? "Planche trop lourde pour être enregistrée"
          : res.status === 401 ? "Session expirée — reconnectez-vous"
          : `Erreur serveur (${res.status})`;
        throw new Error(msg);
      } else {
        const json = (await res.json().catch(() => ({}))) as { updatedAt?: string };
        if (json.updatedAt) baseRef.current = json.updatedAt;
        retryIdxRef.current = 0;
        setLastError(null);
      }
    } catch (err) {
      dirtyRef.current = orDirty(dirtyRef.current, take);
      const offline = typeof navigator !== "undefined" && navigator.onLine === false;
      setLastError(err instanceof Error && !offline ? err.message : null);
      setStatus(offline ? "offline" : "error");
      retryAfter = RETRY_DELAYS[Math.min(retryIdxRef.current, RETRY_DELAYS.length - 1)];
      retryIdxRef.current++;
    } finally {
      inFlightRef.current = false;
    }

    if (retryAfter !== null) { schedule(retryAfter); return; }
    if (isDirty(dirtyRef.current)) {
      setStatus("pending");
      if (!timerRef.current) schedule(DEBOUNCE_MS);
    } else {
      setStatus("saved");
      clearLocalBackup(id);
    }
  }, [id, buildBody, schedule, writeBackup]);
  useLayoutEffect(() => { runRef.current = run; }, [run]);

  /** Signale des champs modifiés ; l'envoi part après le debounce. */
  const markDirty = useCallback((fields: Partial<Dirty>) => {
    dirtyRef.current = orDirty(dirtyRef.current, { ...CLEAN, ...fields });
    setStatus((s) => (s === "error" || s === "offline" ? s : "pending"));
    // Un nouvel essai déjà planifié (erreur) garde son délai ; sinon debounce.
    if (retryIdxRef.current === 0) schedule(DEBOUNCE_MS);
  }, [schedule]);

  /** Envoi immédiat (bouton Réessayer, sortie de l'éditeur). */
  const flushNow = useCallback(() => {
    retryIdxRef.current = 0;
    schedule(0);
  }, [schedule]);

  // Envoi « au mieux » quand la page disparaît : keepalive si le corps est
  // assez petit, sinon la copie locale prendra le relais au prochain passage.
  const flushOnHide = useCallback(() => {
    if (!isDirty(dirtyRef.current)) return;
    writeBackup();
    if (inFlightRef.current) return;
    const body = JSON.stringify(buildBody(dirtyRef.current));
    if (body.length > KEEPALIVE_MAX) { void runRef.current(); return; }
    try {
      fetch(`/api/moodboards/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body,
        keepalive: true,
      }).then(async (res) => {
        // La page a pu survivre (simple passage en arrière-plan) : on
        // consolide l'état comme après un envoi normal.
        if (res.ok) {
          const json = (await res.json().catch(() => ({}))) as { updatedAt?: string };
          if (json.updatedAt) baseRef.current = json.updatedAt;
          dirtyRef.current = { ...CLEAN };
          if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
          setStatus("saved");
          clearLocalBackup(id);
        } else if (res.status === 409) {
          schedule(0);
        }
      }).catch(() => { /* la copie locale reste */ });
    } catch { /* idem */ }
  }, [buildBody, id, schedule, writeBackup]);

  // Retour au premier plan : récupère les modifs distantes (image ajoutée par
  // l'extension, co-éditeur) si la planche a bougé côté serveur.
  const pullRemote = useCallback(async () => {
    if (inFlightRef.current) return;
    try {
      const res = await fetch(`/api/moodboards/${id}`, { cache: "no-store" });
      if (!res.ok) return;
      const server = (await res.json()) as ServerBoardState & Record<string, unknown>;
      if (!server.updatedAt || server.updatedAt === baseRef.current) return;
      if (inFlightRef.current) return; // un envoi est parti entre-temps
      const local = isDirty(dirtyRef.current);
      baseRef.current = server.updatedAt;
      const changed = onRemoteRef.current(
        {
          canvasData: (server.canvasData as CanvasElement[]) ?? [],
          title: server.title,
          background: server.background,
          updatedAt: server.updatedAt,
        },
        local,
      );
      if (local || changed) markDirty({ canvas: true });
    } catch { /* hors ligne : rien à faire */ }
  }, [id, markDirty]);

  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === "hidden") flushOnHide();
      else void pullRemote();
    };
    const onPageHide = () => flushOnHide();
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirty(dirtyRef.current) || inFlightRef.current) {
        flushOnHide();
        e.preventDefault();
        e.returnValue = "";
      }
    };
    const onOnline = () => { if (isDirty(dirtyRef.current)) flushNow(); };
    const onOffline = () => { if (isDirty(dirtyRef.current)) setStatus("offline"); };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [flushOnHide, flushNow, pullRemote]);

  // Sortie de l'éditeur par navigation interne : on n'attend pas le debounce.
  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    if (isDirty(dirtyRef.current) && !inFlightRef.current) void runRef.current();
  }, []);

  return { status, lastError, markDirty, flushNow };
}
