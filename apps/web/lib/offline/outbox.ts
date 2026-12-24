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

// CAPTURES DE VISITE (docs/capture-visite.md) — genre « capture ». Une photo
// n'est envoyée qu'une fois ANALYSÉE sur l'appareil (recadrage, texte lu), par
// la pompe de lib/offline/analyses.ts. Son image vit dans un magasin à part
// (lib/offline/fichiers.ts) ; ici, on ne garde que sa fiche. Une fiche envoyée
// reste marquée `envoyeLe` le temps que sa tuile soit à l'écran, puis disparaît.

/**
 * · capture — photo prise dans une visite (œuvre, cartel, panneau) ou note ;
 * · photo  — image à envoyer puis rattacher à la visite ;
 * · memo   — mémo vocal à envoyer ;
 * · attach — images DÉJÀ envoyées dont seul le rattachement a échoué (le
 *   rejouer ne ré-envoie rien : pas de doublon en bibliothèque).
 */
export type OutboxKind = "photo" | "memo" | "attach" | "capture";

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
  /** capture / memo : identifiant de la prise (= `id` de la fiche) — l'envoi
   *  peut être rejoué sans doublon — et instant de la prise, qui fixe la place
   *  dans le carnet. */
  captureId?: string;
  prisLe?: number;
  /** capture : visite créée HORS LIGNE. C'est alors sa synchro qui envoie
   *  (syncVisits.ts) ; la file ne fait que l'analyser. `visitId` est vide. */
  localVisitId?: string;
  mode?: ModeCapture;
  /** capture : note tapée, sans image. */
  note?: boolean;
  /** capture : texte à envoyer (note, ou texte lu sur la photo). */
  html?: string;
  /** Résultat de l'analyse ; absent = pas encore faite. */
  analyse?: AnalyseCapture;
  apercuPret?: boolean;
  /** Image déjà réduite au format d'envoi — APRÈS l'analyse, qui lit mieux
   *  l'original. */
  prete?: boolean;
  /** Essais de chaque étape, comptés AVANT de la commencer : une étape qui
   *  fait tuer l'application (mémoire) n'est pas retentée sans fin.
   *  `analyseReduite` : seconde chance, sur l'image réduite. */
  essais?: { apercu?: number; reduction?: number; analyse?: number; analyseReduite?: number; correction?: number };
  /** Correction demandée par l'utilisateur, pas encore appliquée : la capture ne
   *  part pas sans elle. Écrite ici pour survivre à une app tuée. */
  correction?: Correction & { id: string };
  /** Issue de la dernière correction. `echec` : rien n'a changé. */
  corrigee?: { id: string; echec?: "sans-texte" | "panne" };
  /** Compte auquel appartient la capture (lib/offline/compte.ts). */
  proprietaire?: string;
  /** Un envoi a été tenté : le serveur l'a peut-être reçu sans qu'on le sache.
   *  Garde le texte d'alors, pour repérer une correction faite depuis. */
  tente?: { html?: string };
  /** Confirmée par le serveur. */
  envoyeLe?: number;
  serverId?: string;
  tuile?: BentoTile | null;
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
  "id" | "createdAt" | "attempts" | "proprietaire" | "retries" | "nextAttemptAt" | "lastError"
>;

import type { BentoTile } from "@/lib/visits/bentoTypes";
import { idContenuCapture, type AnalyseCapture, type Correction, type ModeCapture } from "@/lib/capture/types";

// L'ouverture de la base est factorisée dans ./db : le mode hors ligne y ajoute
// un second magasin (`visits`), et deux modules qui ouvriraient IndexedDB avec
// des numéros de version différents se bloqueraient mutuellement.
import { dansTransaction, STORE_CAPTURES as STORE, STORE_FICHIERS, toutLire, withStore } from "./db";
import {
  delaiEnvoi,
  estQuotaDepasse,
  estRefusDefinitif,
  estSessionExpiree,
  fetchAvecDelai,
  HttpError,
  lireReponse,
  MESSAGE_SESSION,
  MESSAGE_STOCKAGE_PLEIN,
  OCCUPE,
  POIDS_MAX,
  POIDS_PHOTO_MAX,
  sousVerrou,
  verifierPoids,
} from "./http";
import { dater, supprimerApercu } from "./apercus";
import { compteVerifie, estA, estAMoi, signature } from "./compte";
import { envoyerCapture } from "./envoiCapture";
import { lireFichier, lisible, oublierFichier } from "./fichiers";
import { idMemo, libererMemo } from "./memos";
import { enregistrerModif, flushModifs } from "./modifs";
import { avecPlace, Report } from "./place";
import { ecouter, signaler } from "./signal";
import { serverReachable } from "./useServerReachable";

export const OUTBOX_SYNCED_EVENT = "moodboard-outbox-synced";

/**
 * SEULE façon de modifier une fiche existante : lecture-modification-écriture
 * dans une même transaction. L'analyse et l'envoi avancent en parallèle sur les
 * mêmes fiches ; réécrire une copie lue plus tôt effacerait le travail de
 * l'autre — et ferait revenir une capture abandonnée entre-temps. `null` si la
 * fiche n'existe plus.
 *
 * Appareil plein : le changement est retenu en mémoire et le travail continue —
 * l'envoi, lui, libérera de la place. Sauf `durable` : texte de l'utilisateur,
 * qu'on ne prétend pas avoir gardé.
 */
export async function majFiche(
  id: string,
  mutate: (i: OutboxItem) => void,
  { liberer = false, durable = false }: { liberer?: boolean; durable?: boolean } = {},
): Promise<OutboxItem | null> {
  const ecrire = () => dansTransaction<OutboxItem>([STORE, STORE_FICHIERS], "readwrite", (tx, rendre) => {
    const s = tx.objectStore(STORE);
    const req = s.get(id);
    req.onsuccess = () => {
      const item = req.result as OutboxItem | undefined;
      if (!item) return;
      mutate(reports.appliquer(id, item));
      s.put(item);
      if (liberer) tx.objectStore(STORE_FICHIERS).delete(id);
      rendre(item);
    };
  });
  try {
    const r = await avecPlace(ecrire);
    reports.solder(id);
    if (liberer) oublierFichier(id);
    return r ?? null;
  } catch (err) {
    if (durable && estQuotaDepasse(err)) throw new Error(MESSAGE_STOCKAGE_PLEIN);
    if (!estQuotaDepasse(err)) throw err;
    if (await lireFiche(id)) reports.retenir(id, mutate);
    return lireFiche(id);
  }
}

const reports = new Report<OutboxItem>();

async function deleteItem(id: string): Promise<void> {
  oublierFichier(id);
  reports.solder(id);
  await dansTransaction([STORE, STORE_FICHIERS], "readwrite", (tx) => {
    tx.objectStore(STORE).delete(id);
    tx.objectStore(STORE_FICHIERS).delete(id);
  });
}

/** Ordre de la prise ; à égalité, celui de la mise en file. */
export const parPrise = (a: OutboxItem, b: OutboxItem) =>
  (a.prisLe ?? a.createdAt) - (b.prisLe ?? b.createdAt) || a.createdAt - b.createdAt;

async function getAllItems(): Promise<OutboxItem[]> {
  return (await toutLire<OutboxItem>(STORE)).map((i) => reports.appliquer(i.id, i)).sort(parPrise);
}

/** Toutes les fiches de captures et mémos, envoyées comprises — de tous les
 *  comptes : à filtrer (`estAMoi`) avant d'afficher. */
export async function listerFiches(): Promise<OutboxItem[]> {
  return getAllItems();
}

export async function lireFiche(id: string): Promise<OutboxItem | null> {
  const i = await withStore<OutboxItem | undefined>(STORE, "readonly", (s) => s.get(id));
  return i ? reports.appliquer(id, i) : null;
}

// ── Abonnement (les vues React se re-rendent quand la file change) ──
export const subscribeOutbox = (fn: () => void): (() => void) => ecouter("file", fn);
export const notifierFile = () => signaler("file");
const notify = notifierFile;

/** Dernière horloge utilisée : deux mises en file dans la même milliseconde
 *  gardent leur ordre. */
let dernierInstant = 0;
export const instantUnique = () => (dernierInstant = Math.max(Date.now(), dernierInstant + 1));

/**
 * Met une capture en file. Lève une erreur au message lisible si le stockage
 * de l'appareil est plein — l'appelant doit l'afficher : c'est précisément le
 * cas où la capture n'existe plus nulle part (audit 2026-12-08).
 */
export async function enqueueCapture(input: OutboxInput): Promise<OutboxItem> {
  // Un mémo garde l'identifiant de sa dictée : la copie qu'en a l'appareil et
  // lui ne font qu'un (lib/offline/memos.ts).
  const dictee = input.kind === "memo" && input.blob ? input.blob : null;
  const id = input.captureId ?? (dictee && idMemo(dictee)) ?? crypto.randomUUID();
  const createdAt = instantUnique();
  const item: OutboxItem = {
    ...input,
    // Un mémo se rejoue lui aussi sans doublon, et garde sa place.
    ...(input.kind === "memo" ? { captureId: id, prisLe: input.prisLe ?? createdAt } : {}),
    id,
    createdAt,
    attempts: 0,
    ...signature(),
  };
  try {
    await avecPlace(() => withStore(STORE, "readwrite", (s) => s.put(item)));
  } catch (err) {
    if (estQuotaDepasse(err)) throw new Error(MESSAGE_STOCKAGE_PLEIN);
    throw err;
  }
  if (dictee) void libererMemo(dictee);
  notify();
  // Tenter tout de suite (échec ponctuel plutôt que hors ligne franc) — la
  // sonde de `flushOutbox` décide ; sinon le prochain déclencheur (online /
  // retour au premier plan) s'en chargera.
  void flushOutbox();
  return item;
}

/** Ce qui attend encore d'être envoyé PAR LA FILE (les captures d'une visite
 *  créée hors ligne partent avec elle). */
const enAttente = (i: OutboxItem) => !i.envoyeLe && !i.localVisitId;

/** Prêt à partir : une photo de visite doit d'abord être analysée, puis réduite. */
const envoyable = (i: OutboxItem) => enAttente(i) && (i.kind !== "capture" || !!i.note || (!!i.analyse && !!i.prete && !i.correction));

export async function listPending(visitId?: string): Promise<OutboxItem[]> {
  const items = (await getAllItems()).filter((i) => enAttente(i) && estAMoi(i));
  return visitId ? items.filter((i) => i.visitId === visitId) : items;
}

export async function countPending(visitId?: string): Promise<number> {
  return (await listPending(visitId)).length;
}

async function rattacher(visitId: string, ids: string[]): Promise<void> {
  const res = await fetchAvecDelai(`/api/visits/${visitId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ addInspirationIds: ids }),
  });
  await lireReponse(res, "Rattachement");
}

const fichierPerdu = () => new HttpError("Fichier introuvable sur l'appareil", 410);

// ── Rejeu d'une capture contre les mêmes API que le chemin en ligne ──
interface Envoyee { serverId?: string; tuile?: BentoTile | null }

async function syncItem(item: OutboxItem): Promise<Envoyee> {
  if (item.kind === "capture") {
    const fichier = item.note ? undefined : (await lireFichier(item.id)) ?? undefined;
    if (!item.note && !fichier) throw fichierPerdu();
    if (fichier) verifierPoids(fichier, POIDS_PHOTO_MAX);
    const { analyse } = item;
    const texte = analyse?.nature === "texte" ? analyse.texte : undefined;
    const r = await envoyerCapture(item.visitId, {
      captureId: item.id,
      prisLe: item.prisLe ?? item.createdAt,
      nature: item.note ? "note" : texte ? "texte" : "oeuvre",
      fichier,
      filename: item.filename,
      cadre: analyse?.cadre,
      titre: item.title,
      html: item.note || texte ? item.html : undefined,
      genre: texte?.genre,
      champs: texte?.champs,
    });
    return { serverId: r.id, tuile: r.tile ?? null };
  }
  if (item.kind === "attach") {
    if (item.inspirationIds?.length) await rattacher(item.visitId, item.inspirationIds);
    return {};
  }
  if (item.kind === "photo") {
    let ids = item.inspirationIds;
    if (!ids?.length) {
      if (!item.blob || !(await lisible(item.blob))) throw fichierPerdu();
      verifierPoids(item.blob, POIDS_PHOTO_MAX);
      const fd = new FormData();
      fd.append("file", item.blob, item.filename ?? "photo.jpg");
      if (item.title) fd.append("title", item.title);
      const up = await fetchAvecDelai("/api/upload/image", { method: "POST", body: fd }, delaiEnvoi(item.blob.size));
      const data = await lireReponse<{ inspirationId?: string }>(up, "Envoi de la photo");
      if (!data.inspirationId) throw new Error("upload sans identifiant");
      ids = [data.inspirationId];
      const envoyees = ids;
      // Persisté AVANT le rattachement : si celui-ci échoue, le rejeu ne
      // renverra pas l'image une seconde fois (doublon en bibliothèque) — il
      // ne rejouera que le rattachement. Le blob n'a plus d'utilité.
      await majFiche(item.id, (i) => { i.inspirationIds = envoyees; i.blob = undefined; });
    }
    await rattacher(item.visitId, ids);
    return {};
  }
  if (!item.blob || !(await lisible(item.blob))) throw fichierPerdu();
  verifierPoids(item.blob, POIDS_MAX);
  const fd = new FormData();
  fd.append("file", item.blob, item.filename ?? "memo.webm");
  fd.append("durationSec", String(item.durationSec ?? 1));
  if (item.captureId) fd.append("captureId", item.captureId);
  if (item.prisLe) fd.append("prisLe", String(item.prisLe));
  if (item.transcript) fd.append("transcript", item.transcript);
  if (item.wordTimings?.length) fd.append("wordTimings", JSON.stringify(item.wordTimings));
  const res = await fetchAvecDelai(
    `/api/visits/${item.visitId}/audio`, { method: "POST", body: fd }, delaiEnvoi(item.blob.size),
  );
  const a = await lireReponse<{ id?: string; tile?: BentoTile }>(res, "Envoi du mémo");
  if (!a.id) throw new Error("Le serveur n'a pas confirmé le mémo.");
  return { serverId: a.id, tuile: a.tile ?? null };
}

/** Supprime côté serveur le contenu d'une capture abandonnée. */
const retirerDuServeur = (i: OutboxItem, rendu?: BentoTile | null) => {
  // Le serveur a le dernier mot sur le type (un « texte » vide devient photo).
  const type = rendu ? rendu.type
    : i.kind === "memo" ? "audio" : i.note || i.analyse?.nature === "texte" ? "note" : "image";
  const route = type === "audio" ? "audio" : type === "note" ? "notes" : "inspirations";
  const id = idContenuCapture(i.id);
  return enregistrerModif({
    visitId: i.visitId, cible: `${type}-${id}`, methode: "DELETE", url: `/api/visits/${i.visitId}/${route}/${id}`,
  });
};

/** Le serveur a confirmé : l'image locale ne protège plus rien, la fiche reste
 *  jusqu'à ce que la tuile soit à l'écran (`oublierCapture`). */
async function confirmer(envoye: OutboxItem, r: Envoyee): Promise<void> {
  if (envoye.kind !== "capture" && envoye.kind !== "memo") return deleteItem(envoye.id);
  const fiche = await majFiche(envoye.id, (i) => {
    i.envoyeLe = Date.now();
    i.serverId = r.serverId;
    i.tuile = r.tuile;
    i.blob = undefined;
    i.lastError = undefined;
    i.attempts = 0;
  }, { liberer: true });
  // Abandonnée PENDANT l'envoi : elle existe maintenant sur le serveur.
  if (!fiche) return void (await retirerDuServeur(envoye, r.tuile));
  if (envoye.kind !== "capture") return;
  const premier = envoye.tente ? envoye.tente.html : envoye.html;
  if (r.tuile?.content.type === "image") await dater(r.tuile.id, r.tuile.content.thumbnailKey).catch(() => {});
  // Texte corrigé après un premier envoi dont on n'a jamais su qu'il avait
  // abouti : le serveur a pu garder l'ancien.
  if (r.tuile?.content.type === "note" && fiche.html && fiche.html !== premier) {
    await enregistrerModif({
      visitId: envoye.visitId, cible: `note-${r.tuile.id}`, methode: "PATCH",
      url: `/api/visits/${envoye.visitId}/notes/${r.tuile.id}`, corps: { content: fiche.html },
    });
  }
}

/** La tuile est à l'écran : la fiche n'a plus d'objet. */
export async function oublierCapture(id: string): Promise<void> {
  const fiche = await lireFiche(id);
  if (!fiche?.envoyeLe) return; // jamais une capture non confirmée
  await deleteItem(id);
  notify();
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

const VISITE_DISPARUE = "Cette visite a été supprimée depuis un autre appareil. La capture reste sur celui-ci.";

/** Item bloqué par un refus du serveur — affiché comme tel, abandonnable. */
export const estBloque = (i: OutboxItem) => i.attempts > 0;

// ── État de l'envoi en cours, pour l'affichage (cet onglet seulement) ──
let enCours: string | null = null;
export const envoiEnCours = (): string | null => enCours;

// Session expirée : tout échouerait de la même façon. On suspend la file au
// lieu de l'user capture par capture, et on le dit.
const PAUSE_SESSION_MS = 60_000;
let pauseSession = 0;
let sessionPerdue = false;
export const sessionExpiree = (): boolean => sessionPerdue;

let repasse: ReturnType<typeof setTimeout> | null = null;

/**
 * Rejoue la file. `force` (relance manuelle) ignore les délais d'attente.
 */
export async function flushOutbox({ force = false }: { force?: boolean } = {}): Promise<{ synced: number; failed: number }> {
  let synced = 0;
  let failed = 0;
  if (!force && Date.now() < pauseSession) return { synced, failed };
  if (!(await getAllItems().catch(() => [])).some((i) => envoyable(i) && estAMoi(i))) return { synced, failed };
  // Sonde EFFECTIVE plutôt que `navigator.onLine`, qui vaut `true` sur un
  // wifi de musée sans accès réel : chaque passage aurait alors échoué.
  if (!(await serverReachable())) return { synced, failed };
  const vus = new Set<string>();
  for (;;) {
    // Verrou INTER-ONGLETS : deux onglets de la PWA ouverts au retour du réseau
    // rejouaient la même file en parallèle, chaque photo partant deux fois.
    const r = await sousVerrou("moodboard-outbox", () => flushSousVerrou(force, vus));
    if (r === OCCUPE) {
      // Celui qui tient le verrou relit la file à chaque tour, mais peut être
      // en train de conclure : on repasse, au cas où.
      repasse ??= setTimeout(() => { repasse = null; void flushOutbox(); }, 3_000);
      break;
    }
    synced += r.synced;
    failed += r.failed;
    // Une capture arrivée juste avant la libération du verrou attendrait sinon
    // le prochain réveil.
    if (r.arret || !(await getAllItems()).some((i) => estAMoi(i) && suivante(i, force, vus))) break;
  }
  return { synced, failed };
}

const suivante = (i: OutboxItem, force: boolean, vus: Set<string>) =>
  envoyable(i) && !vus.has(i.id) && (force || !i.nextAttemptAt || i.nextAttemptAt <= Date.now());

async function flushSousVerrou(force: boolean, vus: Set<string>): Promise<{ synced: number; failed: number; arret: boolean }> {
  let synced = 0;
  let failed = 0;
  try {
    // UNE capture à la fois, dans l'ordre de la prise, en relisant la file à
    // chaque tour : ce qui vient d'être pris ou analysé part dans la foulée.
    for (;;) {
      // Relu à chaque capture : la session peut changer de main en cours de route.
      const session = await compteVerifie();
      if (session.etat === "inconnue") return { synced, failed, arret: true };
      let item = (await getAllItems()).find((i) =>
        suivante(i, force, vus) && (session.etat === "ok" ? estA(i, session.id) : estAMoi(i)));
      if (!item) return { synced, failed, arret: false };
      vus.add(item.id);
      enCours = item.id;
      if (item.kind === "capture") {
        // Relue : abandonnée ou corrigée depuis la lecture de la file ?
        const fraiche = await majFiche(item.id, (i) => { if (envoyable(i)) i.tente ??= { html: i.html }; });
        if (!fraiche || !envoyable(fraiche)) { vus.delete(item.id); continue; }
        item = fraiche;
      }
      notify();
      try {
        if (session.etat === "aucune") throw new HttpError(MESSAGE_SESSION, 401);
        const r = await syncItem(item);
        await confirmer(item, r);
        synced++;
        sessionPerdue = false;
        if (typeof window !== "undefined") {
          window.dispatchEvent(
            new CustomEvent(OUTBOX_SYNCED_EVENT, { detail: { visitId: item.visitId } }),
          );
        }
      } catch (err) {
        failed++;
        const message = err instanceof Error ? err.message.slice(0, 160) : String(err);
        if (estSessionExpiree(err)) {
          sessionPerdue = true;
          pauseSession = Date.now() + PAUSE_SESSION_MS;
          await majFiche(item.id, (i) => { i.lastError = message; });
          return { synced, failed, arret: true };
        }
        if (estRefusDefinitif(err)) {
          // Refus du serveur : seul cas compté comme un ESSAI. 404 : la visite
          // a été supprimée ailleurs, insister ne la fera pas revenir. La
          // capture reste ici, à enregistrer ou à abandonner.
          // 413 : elle pèsera toujours autant.
          const { status } = err as HttpError;
          const disparue = status === 404;
          await majFiche(item.id, (i) => {
            i.attempts += 1;
            i.nextAttemptAt = disparue || status === 413 ? Infinity : Date.now() + backoff(BASE_REFUS_MS, MAX_REFUS_MS, i.attempts);
            i.lastError = disparue ? VISITE_DISPARUE : message;
          });
          continue;
        }
        // Pas de réponse du tout alors que le serveur est injoignable : rien à
        // reprocher à la capture, et inutile d'insister sur les suivantes.
        if (!(err instanceof HttpError) && !(await serverReachable())) {
          return { synced, failed, arret: true };
        }
        // 5xx, 408, 429, ou délai dépassé pour CETTE capture seulement : on
        // l'écarte un moment et on passe à la suivante. Une photo trop lourde
        // pour le réseau du moment bloquait sinon toutes celles d'après.
        await majFiche(item.id, (i) => {
          i.retries = (i.retries ?? 0) + 1;
          i.nextAttemptAt = Date.now() + backoff(BASE_PASSAGER_MS, MAX_PASSAGER_MS, i.retries);
          i.lastError = err instanceof HttpError ? message : "Réseau trop lent — nouvel essai automatique.";
        });
      }
    }
  } finally {
    enCours = null;
    notify();
  }
}

/** Remet les compteurs à zéro : tout redevient envoyable immédiatement. */
const reprendre = (i: OutboxItem) => {
  i.attempts = 0;
  i.retries = 0;
  i.nextAttemptAt = undefined;
  i.lastError = undefined;
};

/** Le serveur tarde ou plante : la capture attend son prochain essai, sans que
 *  rien ne lui soit reproché. */
export const estEnAttente = (i: OutboxItem) => !estBloque(i) && !!i.retries;

/** Retour du réseau ou au premier plan : inutile d'attendre la fin d'un délai
 *  (jusqu'à 15 min) posé pendant une panne sans doute finie. Un REFUS du serveur,
 *  lui, garde le sien. */
async function leverAttentes(): Promise<void> {
  for (const i of await listPending()) {
    if (estEnAttente(i) && i.nextAttemptAt) await majFiche(i.id, (f) => { if (estEnAttente(f)) f.nextAttemptAt = undefined; });
  }
}

/**
 * Relance MANUELLE (bouton « réessayer ») : remet les compteurs à zéro et
 * rejoue immédiatement, délais d'attente compris.
 */
export async function retryOutbox(visitId?: string): Promise<{ synced: number; failed: number }> {
  for (const item of await listPending(visitId)) await majFiche(item.id, reprendre).catch(() => {});
  notify();
  void flushModifs({ force: true });
  return flushOutbox({ force: true });
}

export async function relancerFiche(id: string): Promise<void> {
  await majFiche(id, reprendre);
  pauseSession = 0;
  notify();
  await flushOutbox();
}

/**
 * Abandon VOLONTAIRE d'une capture — sur confirmation de l'utilisateur
 * uniquement. Jamais automatique : la règle reste de ne rien effacer que le
 * serveur n'ait confirmé.
 */
export async function discardOutboxItem(id: string): Promise<void> {
  const item = await lireFiche(id);
  await deleteItem(id);
  await supprimerApercu(idContenuCapture(id)).catch(() => {});
  // Un envoi a peut-être abouti sans qu'on le sache : l'abandon vaut partout.
  if (item?.tente && !item.localVisitId) await retirerDuServeur(item);
  notify();
}

/** Fiches envoyées dont aucun carnet n'a pris le relais (page fermée). */
const GARDE_ENVOYEE_MS = 10 * 60_000;
export async function purgerEnvoyees(maintenant = Date.now()): Promise<void> {
  const vieilles = (await getAllItems()).filter((i) => i.envoyeLe && maintenant - i.envoyeLe > GARDE_ENVOYEE_MS);
  for (const i of vieilles) await deleteItem(i.id);
  if (vieilles.length) notify();
}

// Installe une seule fois les déclencheurs de resync (idempotent). Appelé au
// montage du hook useOutbox — donc dès qu'une page qui suit la file est visible.
let autoFlushInstalled = false;
const REVEIL_MS = 20_000;

export function ensureAutoFlush(): void {
  if (autoFlushInstalled || typeof window === "undefined") return;
  autoFlushInstalled = true;
  const tout = () => {
    // Une reconnexion a pu avoir lieu ailleurs : on retente sans attendre.
    pauseSession = 0;
    void leverAttentes().catch(() => {}).then(() => flushOutbox()).catch(() => {});
    void flushModifs();
  };
  window.addEventListener("online", tout);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") tout();
  });
  // Échéance des délais d'attente : sans ce réveil, un item mis en attente
  // n'était repris qu'au prochain `online` / retour au premier plan — qui peut
  // ne jamais venir si l'on reste sur la page. Ne sonde le réseau que s'il y a
  // effectivement quelque chose à envoyer.
  window.setInterval(() => {
    if (document.visibilityState !== "visible") return;
    void purgerEnvoyees().catch(() => {});
    void flushOutbox().catch(() => {});
    void flushModifs().catch(() => {});
  }, REVEIL_MS);
  // Au chargement : rattraper ce qui n'aurait pas été synchronisé lors d'une
  // session précédente fermée hors ligne.
  tout();
}
