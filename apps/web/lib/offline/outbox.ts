// File d'attente de capture hors ligne ("outbox") — Phase 4 offline-first.
//
// Scénario cible : en visite (musée, wifi instable), l'utilisateur prend des
// photos et dicte des mémos. Sans réseau, on ne perd rien : chaque capture est
// stockée localement dans IndexedDB (le blob est cloné-structuré tel quel) puis
// rejouée automatiquement au retour de la connexion.
//
// ⚠ L'appareil réel de l'utilisateur est un iPhone : l'API Background Sync
// n'existe PAS en PWA iOS. La resync ne peut donc pas reposer dessus — elle est
// déclenchée depuis le contexte de la PAGE sur les événements `online`,
// `visibilitychange` (retour au premier plan) et au chargement. Ces trois
// déclencheurs fonctionnent partout, iOS compris. On ne délègue rien au Service
// Worker (qui devrait de toute façon dupliquer la logique upload+rattachement).

/**
 * · photo  — image à envoyer puis rattacher à la visite ;
 * · memo   — mémo vocal à envoyer ;
 * · attach — images DÉJÀ envoyées dont seul le rattachement a échoué (le
 *   rejouer ne ré-envoie rien : pas de doublon en bibliothèque).
 */
export type OutboxKind = "photo" | "memo" | "attach";

export interface OutboxItem {
  id: string;
  kind: OutboxKind;
  visitId: string;
  /** photo / memo — absent pour un simple rattachement. */
  blob?: Blob;
  filename?: string;
  /** Photo : titre par défaut de l'image (= nom de la visite). */
  title?: string;
  /** Mémo : durée en secondes (champ natif de VisitAudio). */
  durationSec?: number;
  /** Mémo : transcription éditée par l'utilisateur, optionnelle. */
  transcript?: string;
  /** Mémo : timings par mot (Whisper) pour le karaoke synchronisé, optionnels. */
  wordTimings?: { word: string; start: number; end: number }[];
  /** Photo : identifiant de l'image une fois ENVOYÉE, persisté avant le
   *  rattachement — une reprise ne rejoue que celui-ci (audit 2026-12-08).
   *  attach : images à rattacher. */
  inspirationIds?: string[];
  createdAt: number;
  /** Nombre de REFUS définitifs du serveur (4xx hors 408/429). Une coupure
   *  réseau ne compte pas : elle n'apprend rien sur la capture elle-même. */
  attempts: number;
  /** Échecs passagers consécutifs (5xx…) — servent au délai d'attente. */
  retries?: number;
  /** Pas de nouvel essai automatique avant cette date (backoff). */
  nextAttemptAt?: number;
  lastError?: string;
}

/** Entrée de mise en file : tout sauf les champs gérés en interne. */
export type OutboxInput = Omit<
  OutboxItem,
  "id" | "createdAt" | "attempts" | "retries" | "nextAttemptAt" | "lastError"
>;

// L'ouverture de la base est factorisée dans ./db : le mode hors ligne y ajoute
// un second magasin (`visits`), et deux modules qui ouvriraient IndexedDB avec
// des numéros de version différents se bloqueraient mutuellement.
import { openDb, STORE_CAPTURES as STORE } from "./db";
import {
  estQuotaDepasse,
  estRefusDefinitif,
  fetchAvecDelai,
  HttpError,
  MESSAGE_STOCKAGE_PLEIN,
  OCCUPE,
  sousVerrou,
} from "./http";
import { serverReachable } from "./useServerReachable";

export const OUTBOX_SYNCED_EVENT = "moodboard-outbox-synced";

async function putItem(item: OutboxItem): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

async function deleteItem(id: string): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

async function getAllItems(): Promise<OutboxItem[]> {
  const db = await openDb();
  try {
    const items = await new Promise<OutboxItem[]>((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).getAll();
      req.onsuccess = () => resolve((req.result as OutboxItem[]) ?? []);
      req.onerror = () => reject(req.error);
    });
    return items.sort((a, b) => a.createdAt - b.createdAt);
  } finally {
    db.close();
  }
}

// ── Abonnement (les vues React se re-rendent quand la file change) ──
type Listener = () => void;
const listeners = new Set<Listener>();

export function subscribeOutbox(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function notify() {
  listeners.forEach((l) => {
    try {
      l();
    } catch {
      /* un listener défaillant ne doit pas casser les autres */
    }
  });
}

/**
 * Met une capture en file. Lève une erreur au message lisible si le stockage
 * de l'appareil est plein — l'appelant doit l'afficher : c'est précisément le
 * cas où la capture n'existe plus nulle part (audit 2026-12-08).
 */
export async function enqueueCapture(input: OutboxInput): Promise<OutboxItem> {
  const item: OutboxItem = {
    ...input,
    id: crypto.randomUUID(),
    createdAt: Date.now(),
    attempts: 0,
  };
  try {
    await putItem(item);
  } catch (err) {
    if (estQuotaDepasse(err)) throw new Error(MESSAGE_STOCKAGE_PLEIN);
    throw err;
  }
  notify();
  // Tenter tout de suite (échec ponctuel plutôt que hors ligne franc) — la
  // sonde de `flushOutbox` décide ; sinon le prochain déclencheur (online /
  // retour au premier plan) s'en chargera.
  void flushOutbox();
  return item;
}

export async function listPending(visitId?: string): Promise<OutboxItem[]> {
  const items = await getAllItems();
  return visitId ? items.filter((i) => i.visitId === visitId) : items;
}

export async function countPending(visitId?: string): Promise<number> {
  return (await listPending(visitId)).length;
}

/** Message d'erreur d'une réponse, en gardant le code (refus définitif ?). */
async function echec(res: Response, quoi: string): Promise<never> {
  const data = (await res.json().catch(() => ({}))) as { error?: unknown };
  const motif = typeof data.error === "string" ? data.error : `${quoi} ${res.status}`;
  throw new HttpError(motif, res.status);
}

async function rattacher(visitId: string, ids: string[]): Promise<void> {
  const attach = await fetchAvecDelai(`/api/visits/${visitId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ addInspirationIds: ids }),
  });
  if (!attach.ok) await echec(attach, "rattachement");
}

// ── Rejeu d'une capture contre les mêmes API que le chemin en ligne ──
async function syncItem(item: OutboxItem): Promise<void> {
  if (item.kind === "attach") {
    if (item.inspirationIds?.length) await rattacher(item.visitId, item.inspirationIds);
    return;
  }
  if (item.kind === "photo") {
    let ids = item.inspirationIds;
    if (!ids?.length) {
      if (!item.blob) throw new HttpError("Fichier introuvable sur l'appareil", 410);
      const fd = new FormData();
      fd.append("file", item.blob, item.filename ?? "photo.jpg");
      if (item.title) fd.append("title", item.title);
      const up = await fetchAvecDelai("/api/upload/image", { method: "POST", body: fd });
      if (!up.ok) await echec(up, "upload");
      const data = (await up.json().catch(() => ({}))) as { inspirationId?: string };
      if (!data.inspirationId) throw new Error("upload sans identifiant");
      ids = [data.inspirationId];
      // Persisté AVANT le rattachement : si celui-ci échoue, le rejeu ne
      // renverra pas l'image une seconde fois (doublon en bibliothèque) — il
      // ne rejouera que le rattachement. Le blob n'a plus d'utilité.
      item.inspirationIds = ids;
      item.blob = undefined;
      await putItem(item);
    }
    await rattacher(item.visitId, ids);
    return;
  }
  if (!item.blob) throw new HttpError("Fichier introuvable sur l'appareil", 410);
  const fd = new FormData();
  fd.append("file", item.blob, item.filename ?? "memo.webm");
  fd.append("durationSec", String(item.durationSec ?? 1));
  if (item.transcript) fd.append("transcript", item.transcript);
  if (item.wordTimings?.length) fd.append("wordTimings", JSON.stringify(item.wordTimings));
  const res = await fetchAvecDelai(`/api/visits/${item.visitId}/audio`, { method: "POST", body: fd });
  if (!res.ok) await echec(res, "audio");
}

// Délais d'attente entre deux essais automatiques — au lieu de l'ancien
// plafond dur de 5 essais, au-delà duquel l'item n'était PLUS JAMAIS rejoué,
// même par le bouton « réessayer » qui ne faisait alors rien (audit
// 2026-12-08). Un refus définitif (quota plein, format) peut cesser de l'être
// (place libérée) : on espace les essais sans jamais renoncer seul.
const BASE_REFUS_MS = 60_000;          // 1 min, 2, 4… plafonné à 6 h
const MAX_REFUS_MS = 6 * 60 * 60_000;
const BASE_PASSAGER_MS = 15_000;       // 15 s, 30, 60… plafonné à 15 min
const MAX_PASSAGER_MS = 15 * 60_000;

const backoff = (base: number, max: number, n: number) => Math.min(max, base * 2 ** Math.max(0, n - 1));

/** Item bloqué par un refus du serveur — affiché comme tel, abandonnable. */
export const estBloque = (i: OutboxItem) => i.attempts > 0;

/**
 * Rejoue la file. `force` (relance manuelle) ignore les délais d'attente.
 */
export async function flushOutbox({ force = false }: { force?: boolean } = {}): Promise<{ synced: number; failed: number }> {
  // Sonde EFFECTIVE plutôt que `navigator.onLine`, qui vaut `true` sur un
  // wifi de musée sans accès réel : chaque passage aurait alors échoué.
  if (!(await serverReachable())) return { synced: 0, failed: 0 };
  // Verrou INTER-ONGLETS : deux onglets de la PWA ouverts au retour du réseau
  // rejouaient la même file en parallèle, chaque photo partant deux fois.
  const r = await sousVerrou("moodboard-outbox", () => flushSousVerrou(force));
  return r === OCCUPE ? { synced: 0, failed: 0 } : r;
}

async function flushSousVerrou(force: boolean): Promise<{ synced: number; failed: number }> {
  let synced = 0;
  let failed = 0;
  const items = await getAllItems();
  for (const item of items) {
    if (!force && item.nextAttemptAt && item.nextAttemptAt > Date.now()) continue;
    try {
      await syncItem(item);
      await deleteItem(item.id);
      synced++;
      notify();
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent(OUTBOX_SYNCED_EVENT, { detail: { visitId: item.visitId } }),
        );
      }
    } catch (err) {
      failed++;
      item.lastError = err instanceof Error ? err.message.slice(0, 140) : String(err);
      if (estRefusDefinitif(err)) {
        // Refus du serveur : seul cas compté comme un ESSAI.
        item.attempts += 1;
        item.nextAttemptAt = Date.now() + backoff(BASE_REFUS_MS, MAX_REFUS_MS, item.attempts);
      } else if (err instanceof HttpError) {
        // 5xx / 408 / 429 / 401 : passager, on espace sans le compter.
        item.retries = (item.retries ?? 0) + 1;
        item.nextAttemptAt = Date.now() + backoff(BASE_PASSAGER_MS, MAX_PASSAGER_MS, item.retries);
      } else {
        // Pas de réponse du tout (coupure, délai dépassé) : rien n'est compté,
        // et inutile d'insister sur les suivants — le prochain `online` ou
        // retour au premier plan relancera tout.
        await putItem(item).catch(() => {});
        notify();
        break;
      }
      await putItem(item).catch(() => {});
      notify();
    }
  }
  return { synced, failed };
}

/**
 * Relance MANUELLE (bouton « réessayer ») : remet les compteurs à zéro et
 * rejoue immédiatement, délais d'attente compris.
 */
export async function retryOutbox(visitId?: string): Promise<{ synced: number; failed: number }> {
  for (const item of await listPending(visitId)) {
    item.attempts = 0;
    item.retries = 0;
    item.nextAttemptAt = undefined;
    await putItem(item).catch(() => {});
  }
  notify();
  return flushOutbox({ force: true });
}

/**
 * Abandon VOLONTAIRE d'une capture bloquée — sur confirmation de
 * l'utilisateur uniquement (OutboxIndicator). Jamais automatique : la règle
 * reste de ne rien effacer que le serveur n'ait confirmé.
 */
export async function discardOutboxItem(id: string): Promise<void> {
  await deleteItem(id);
  notify();
}

// Installe une seule fois les déclencheurs de resync (idempotent). Appelé au
// montage du hook useOutbox — donc dès qu'une page qui suit la file est visible.
let autoFlushInstalled = false;

export function ensureAutoFlush(): void {
  if (autoFlushInstalled || typeof window === "undefined") return;
  autoFlushInstalled = true;
  window.addEventListener("online", () => void flushOutbox());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void flushOutbox();
  });
  // Échéance des délais d'attente : sans ce réveil, un item mis en attente
  // n'était repris qu'au prochain `online` / retour au premier plan — qui peut
  // ne jamais venir si l'on reste sur la page. Ne sonde le réseau que s'il y a
  // effectivement quelque chose d'échu à envoyer.
  window.setInterval(() => {
    if (document.visibilityState !== "visible") return;
    void getAllItems()
      .then((items) => {
        if (items.some((i) => !i.nextAttemptAt || i.nextAttemptAt <= Date.now())) void flushOutbox();
      })
      .catch(() => {});
  }, 60_000);
  // Au chargement : rattraper ce qui n'aurait pas été synchronisé lors d'une
  // session précédente fermée hors ligne.
  void flushOutbox();
}
