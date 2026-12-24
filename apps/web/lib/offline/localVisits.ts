// Visites créées HORS LIGNE, stockées sur l'appareil jusqu'à leur synchro.
//
// Modèle volontairement simple (cf. docs/carnet-hors-ligne.md §5) :
//  · une visite locale porte un `localId` préfixé `loc_` ;
//  · ses blocs sont une LISTE ORDONNÉE — l'ordre de capture fait foi.
//
// On ne stocke PAS de `journalLayout` hors ligne. La disposition bento est
// reconstruite à la synchro, une fois que chaque bloc possède son identifiant
// serveur. C'est ce qui supprime le risque décrit au §4 du document : une
// disposition ne peut pas référencer d'identifiants qui n'existent pas encore,
// puisqu'elle n'est fabriquée qu'à la toute fin.
//
// Une photo prise dans l'appareil de visite n'est PAS dans son bloc : la fiche
// et l'image vivent dans la file de captures (`captureId`), qui l'analyse. Le
// bloc n'en porte que la place et, si c'était un texte, le texte lu.

import { estAMoi, signature } from "./compte";
import { dansTransaction, openDb, STORE_CAPTURES, STORE_FICHIERS, STORE_VISITS, withStore } from "./db";
import { oublierFichier } from "./fichiers";
import { estQuotaDepasse, MESSAGE_STOCKAGE_PLEIN } from "./http";
import { idMemo, libererMemo } from "./memos";
import { notifierFile } from "./outbox";
import { avecPlace, Report } from "./place";
import { ecouter, signaler } from "./signal";
import type { JournalTileType } from "@/lib/visits/bentoSpans";

// Tous les types éditables hors ligne. Les types intrinsèquement distants
// (carte, lien/YouTube, fiche wiki) sont grisés dans le sélecteur et n'arrivent
// donc jamais ici.
export type LocalBlockType =
  | "photo" | "memo" | "note"
  | "highlight" | "checklist" | "timeline" | "cartel" | "ticket" | "palette" | "separator"
  | "sketch";

/**
 * Type de TUILE correspondant à un type de bloc local.
 *
 * Les deux vocabulaires diffèrent pour trois entrées : on capture une « photo »
 * et un « mémo », le carnet affiche une « image » et un « audio ». La table
 * vivait dans `pushLayout` ; elle est partagée depuis que l'interface hors
 * ligne édite elle aussi la disposition — les formats proposés dépendent du
 * type de tuile, et une divergence entre l'écran et la synchro produirait une
 * disposition refusée par le serveur.
 */
export const TYPE_TUILE: Record<LocalBlockType, JournalTileType> = {
  photo: "image", memo: "audio", note: "note", sketch: "sketch",
  highlight: "highlight", checklist: "checklist", timeline: "timeline",
  cartel: "cartel", ticket: "ticket", palette: "palette", separator: "separator",
};

export interface LocalBlock {
  localId: string;
  type: LocalBlockType;
  /** Identifiant de la prise : l'envoi du bloc peut être rejoué sans doublon.
   *  Pour une photo, c'est aussi celui de sa fiche dans la file de captures. */
  captureId?: string;
  /** Instant de la prise — sa place dans le carnet une fois en ligne. */
  prisLe?: number;
  /** Révision lors du premier envoi tenté : si le serveur l'avait reçu sans
   *  qu'on le sache, une correction faite depuis doit repartir à part. */
  revTentee?: number;
  /** Rempli au fil de la synchro — sert aussi de marqueur « déjà envoyé ». */
  serverId?: string;
  /** note */
  content?: string;
  /** photo / mémo */
  blob?: Blob;
  filename?: string;
  /** mémo */
  durationSec?: number;
  transcript?: string;
  wordTimings?: { word: string; start: number; end: number }[];
  /** Fichiers rattachés à un MODULE (photo de billet, image source d'une
   *  palette). Volontairement HORS de `payload` : celui-ci part en JSON à la
   *  synchro, et un Blob y serait sérialisé en `{}` — le fichier disparaîtrait
   *  en silence. Ces fichiers partent en FormData sur la sous-route du module,
   *  une fois celui-ci créé côté serveur. */
  files?: Record<string, { blob: Blob; filename: string }>;
  /** Modules de données (coup de cœur, checklist, frise, cartel, billet,
   *  palette, séparateur) : contenu libre, miroir des colonnes de la table
   *  correspondante. Envoyé tel quel à la sous-route API à la synchro. */
  payload?: Record<string, unknown>;
  /** Photo : identifiant de l'image déjà envoyée mais pas encore RATTACHÉE à
   *  la visite. Persisté entre les deux requêtes pour qu'une reprise ne
   *  ré-envoie pas l'image (doublon en bibliothèque) mais rejoue seulement le
   *  rattachement (audit 2026-12-08). */
  uploadedId?: string;
  /** Modifié sur l'appareil APRÈS avoir été confirmé par le serveur : la
   *  synchro doit envoyer la modification (PATCH). Sans ce drapeau, un bloc
   *  porteur d'un `serverId` était sauté et la modification perdue en silence
   *  (audit 2026-12-08). */
  dirty?: boolean;
  /** Révision locale, incrémentée à chaque modification par l'utilisateur.
   *  La synchro la compare avant/après une requête : si elle a bougé pendant
   *  l'envoi, ce qui est parti n'est plus à jour et le bloc est marqué `dirty`. */
  rev?: number;
  /** Refus DÉFINITIF du serveur pour CE bloc (quota, format…). Le bloc est
   *  écarté de la synchro automatique — il ne bloque plus le reste de la
   *  visite — et reste sur l'appareil, son motif affiché. Effacé dès que
   *  l'utilisateur le modifie ou relance l'envoi à la main. */
  syncError?: string;
  createdAt: number;
}

/** Bloc déjà confirmé par le serveur puis supprimé sur l'appareil : la
 *  suppression doit être rejouée côté serveur à la prochaine synchro. */
export interface PendingDelete {
  type: LocalBlockType;
  serverId: string;
}

export type SyncState = "local" | "syncing" | "synced" | "error";

export interface LocalVisit {
  localId: string;
  /** Rempli dès que la visite existe côté serveur. */
  serverId?: string;
  place: string;
  exhibition?: string | null;
  visitDate: string; // AAAA-MM-JJ
  latitude?: number | null;
  longitude?: number | null;
  address?: string | null;
  blocks: LocalBlock[];
  /** Disposition bento éditée hors ligne. Elle référence les identifiants
   *  LOCAUX des blocs ; ils sont remappés vers les identifiants serveur au
   *  moment de la synchro (cf. syncVisits.ts). */
  layout?: { type: string; id: string; w: number; h: number; [k: string]: unknown }[];
  createdAt: number;
  updatedAt: number;
  syncState: SyncState;
  lastError?: string;
  /** Suppressions de blocs déjà synchronisés, à rejouer côté serveur. */
  pendingDeletes?: PendingDelete[];
  /** Révision de la visite (cf. `LocalBlock.rev`) — permet à la synchro de
   *  savoir si l'utilisateur a modifié quelque chose pendant qu'elle tournait,
   *  auquel cas la visite ne doit PAS être déclarée « synchronisée ». */
  rev?: number;
  /** Compte auquel appartient la visite (lib/offline/compte.ts). */
  proprietaire?: string;
}

export const LOCAL_VISITS_EVENT = "moodboard-local-visits";

// Le signal couvre aussi les autres onglets ; il est relayé en événement DOM,
// que les écrans écoutent déjà.
if (typeof window !== "undefined") {
  ecouter("visites", () => window.dispatchEvent(new CustomEvent(LOCAL_VISITS_EVENT)));
}
function notify() {
  signaler("visites");
}

export function newLocalId(prefix = "loc"): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

/** Visites du compte courant. */
export async function listLocalVisits(): Promise<LocalVisit[]> {
  const db = await openDb();
  try {
    const rows = await new Promise<LocalVisit[]>((resolve, reject) => {
      const tx = db.transaction(STORE_VISITS, "readonly");
      const req = tx.objectStore(STORE_VISITS).getAll();
      req.onsuccess = () => resolve((req.result as LocalVisit[]) ?? []);
      req.onerror = () => reject(req.error);
    });
    return rows
      .map((v) => reports.appliquer(v.localId, v))
      .filter(estAMoi)
      .sort((a, b) => b.createdAt - a.createdAt);
  } finally {
    db.close();
  }
}

export async function getLocalVisit(localId: string): Promise<LocalVisit | null> {
  const v = await withStore<LocalVisit | undefined>(STORE_VISITS, "readonly", (s) => s.get(localId));
  return v ? reports.appliquer(localId, v) : null;
}

export async function putLocalVisit(visit: LocalVisit): Promise<void> {
  await avecPlace(() => withStore(STORE_VISITS, "readwrite", (s) => s.put(visit)));
  notify();
}

/**
 * LECTURE-MODIFICATION-ÉCRITURE d'une visite dans UNE SEULE transaction.
 *
 * C'est la seule façon sûre d'écrire : auparavant chaque fonction lisait la
 * visite, la modifiait en mémoire puis la réécrivait ENTIÈRE dans une seconde
 * transaction. Deux écrivains concurrents (la synchro qui tourne et l'écran qui
 * ajoute une photo) s'écrasaient alors mutuellement — la synchro réécrivait
 * son instantané après chaque bloc et effaçait tout ce qui avait été capturé
 * entre temps, blob compris (audit 2026-12-08). Dans une transaction
 * `readwrite`, IndexedDB sérialise : personne ne peut écrire entre notre
 * lecture et notre écriture.
 *
 * `mutate` modifie la visite en place ; renvoyer `false` annule l'écriture.
 * `parUtilisateur` (défaut) : modification faite par l'utilisateur — la
 * visite redevient « à synchroniser » et sa révision augmente. La synchro
 * passe `false` : ses écritures (identifiants serveur, libération des blobs)
 * ne sont pas des modifications du contenu.
 */
export async function updateLocalVisit(
  localId: string,
  mutate: (v: LocalVisit) => void | boolean,
  { parUtilisateur = true }: { parUtilisateur?: boolean } = {},
): Promise<LocalVisit | null> {
  const ecrire = () => dansTransaction<LocalVisit>([STORE_VISITS], "readwrite", (tx, rendre) => {
    const store = tx.objectStore(STORE_VISITS);
    const req = store.get(localId);
    req.onsuccess = () => {
      const visit = req.result as LocalVisit | undefined;
      if (!visit) return;
      if (mutate(reports.appliquer(localId, visit)) === false) return;
      if (parUtilisateur) {
        visit.updatedAt = Date.now();
        visit.rev = (visit.rev ?? 0) + 1;
        if (visit.syncState !== "syncing") visit.syncState = "local";
      }
      store.put(visit);
      rendre(visit);
    };
  });
  let resultat: LocalVisit | null;
  try {
    resultat = (await avecPlace(ecrire)) ?? null;
    if (resultat) reports.solder(localId);
  } catch (err) {
    // Appareil plein : la synchro continue de mémoire, ses envois libéreront la
    // place. Une modification de l'utilisateur, elle, doit échouer franchement.
    if (parUtilisateur || !estQuotaDepasse(err) || !(await getLocalVisit(localId))) throw err;
    reports.retenir(localId, mutate);
    resultat = await getLocalVisit(localId);
  }
  if (resultat) notify();
  return resultat;
}

const reports = new Report<LocalVisit>();

/** Marque un bloc comme modifié par l'utilisateur. */
function toucherBloc(b: LocalBlock) {
  b.rev = (b.rev ?? 0) + 1;
  // Modifier un bloc refusé, c'est le corriger : on lui redonne sa chance.
  b.syncError = undefined;
  // Déjà sur le serveur : la modification devra y être envoyée.
  if (b.serverId) b.dirty = true;
}

export async function deleteLocalVisit(localId: string): Promise<void> {
  await withStore(STORE_VISITS, "readwrite", (s) => { s.delete(localId); });
  reports.solder(localId);
  notify();
}

export async function createLocalVisit(input: {
  place: string;
  exhibition?: string | null;
  visitDate: string;
  latitude?: number | null;
  longitude?: number | null;
  address?: string | null;
}): Promise<LocalVisit> {
  const now = Date.now();
  const visit: LocalVisit = {
    localId: newLocalId(),
    place: input.place,
    exhibition: input.exhibition ?? null,
    visitDate: input.visitDate,
    latitude: input.latitude ?? null,
    longitude: input.longitude ?? null,
    address: input.address ?? null,
    blocks: [],
    layout: [],
    createdAt: now,
    updatedAt: now,
    syncState: "local",
    ...signature(),
  };
  await putLocalVisit(visit);
  return visit;
}

/**
 * Ajoute un bloc à une visite locale. Renvoie la visite mise à jour.
 *
 * Lève une erreur au message lisible (`MESSAGE_STOCKAGE_PLEIN`) si le stockage
 * de l'appareil est plein : l'appelant doit l'AFFICHER — sans quoi la photo
 * semblait prise alors qu'elle n'existait nulle part (audit 2026-12-08).
 */
export async function appendLocalBlock(
  localId: string,
  block: Omit<LocalBlock, "localId" | "createdAt">,
): Promise<LocalVisit | null> {
  const dictee = block.type === "memo" && block.blob ? block.blob : null;
  const captureId = block.captureId ?? (dictee && idMemo(dictee)) ?? crypto.randomUUID();
  try {
    // Toute visite qui reçoit un bloc redevient « à synchroniser » — y compris
    // une visite DÉJÀ synchronisée : on continue de capturer dedans après son
    // départ, ce qui est le cas d'usage réel en visite. Son `serverId` est
    // conservé, donc la synchro n'en recréera pas une seconde : elle se contente
    // d'envoyer les nouveaux blocs et de les AJOUTER à la disposition existante.
    const maj = await updateLocalVisit(localId, (visit) => {
      const createdAt = Date.now();
      if (dictee && visit.blocks.some((b) => b.captureId === captureId)) return; // déjà rangé
      visit.blocks.push({
        ...block,
        ...(block.type === "note" || block.type === "memo" ? { captureId } : {}),
        prisLe: block.prisLe ?? createdAt,
        localId: newLocalId("blk"),
        createdAt,
      });
    });
    if (maj && dictee) void libererMemo(dictee);
    return maj;
  } catch (err) {
    if (estQuotaDepasse(err)) throw new Error(MESSAGE_STOCKAGE_PLEIN);
    throw err;
  }
}

/** Remplace la disposition locale (ordre + formats). */
export async function setLocalLayout(
  localId: string,
  layout: NonNullable<LocalVisit["layout"]>,
): Promise<LocalVisit | null> {
  return updateLocalVisit(localId, (visit) => {
    visit.layout = layout;
  });
}

/** Met à jour le contenu d'un bloc local (édition d'un module). */
export async function patchLocalBlock(
  localId: string,
  blockLocalId: string,
  payload: Record<string, unknown>,
): Promise<LocalVisit | null> {
  return updateLocalVisit(localId, (visit) => {
    const b = visit.blocks.find((x) => x.localId === blockLocalId);
    if (!b) return false;
    b.payload = { ...(b.payload ?? {}), ...payload };
    toucherBloc(b);
  });
}

/** Met à jour le TEXTE d'une note. Distinct de `patchLocalBlock`, qui ne
 *  touche qu'au `payload` des modules : le texte d'une note vit dans
 *  `content`. */
export async function setLocalNote(
  localId: string,
  blockLocalId: string,
  content: string,
): Promise<LocalVisit | null> {
  return updateLocalVisit(localId, (visit) => {
    const b = visit.blocks.find((x) => x.localId === blockLocalId);
    if (!b) return false;
    if (b.content === content) return false;
    b.content = content;
    toucherBloc(b);
  });
}

/** Rattache un fichier à un bloc-module (photo de billet, source de palette). */
export async function attachLocalFile(
  localId: string,
  blockLocalId: string,
  cle: string,
  blob: Blob,
  filename: string,
): Promise<LocalVisit | null> {
  try {
    return await updateLocalVisit(localId, (visit) => {
      const b = visit.blocks.find((x) => x.localId === blockLocalId);
      if (!b) return false;
      b.files = { ...(b.files ?? {}), [cle]: { blob, filename } };
      // Pas de `dirty` ici : un fichier en attente est déjà repris par la
      // synchro (`block.files`), même sur un bloc confirmé.
      b.rev = (b.rev ?? 0) + 1;
      b.syncError = undefined;
    });
  } catch (err) {
    if (estQuotaDepasse(err)) throw new Error(MESSAGE_STOCKAGE_PLEIN);
    throw err;
  }
}

/** Supprime un bloc local (et sa tuile dans la disposition). Un bloc déjà
 *  confirmé par le serveur y est supprimé à la prochaine synchro. */
export async function removeLocalBlock(localId: string, blockLocalId: string): Promise<LocalVisit | null> {
  let captureId: string | undefined;
  const maj = await updateLocalVisit(localId, (visit) => {
    const b = visit.blocks.find((x) => x.localId === blockLocalId);
    captureId = b?.captureId;
    // Envoi tenté sans réponse : le serveur l'a peut-être. Son identifiant est
    // connu d'avance, on demande donc la suppression (sans effet s'il ne l'a pas).
    if (b && !b.serverId && b.captureId && b.revTentee !== undefined) {
      visit.pendingDeletes = [...(visit.pendingDeletes ?? []), { type: b.type, serverId: `cap_${b.captureId}` }];
    }
    // (Une photo seulement ENVOYÉE — `uploadedId` sans `serverId` — n'a
    // jamais été rattachée : rien à retirer du carnet, elle reste dans la
    // bibliothèque.)
    if (b?.serverId) {
      visit.pendingDeletes = [...(visit.pendingDeletes ?? []), { type: b.type, serverId: b.serverId }];
    }
    visit.blocks = visit.blocks.filter((x) => x.localId !== blockLocalId);
    visit.layout = (visit.layout ?? []).filter((t) => t.id !== blockLocalId);
  });
  if (captureId) await libererCapture(captureId);
  return maj;
}

/** Retire une capture de la file : confirmée par le serveur, ou supprimée par
 *  l'utilisateur. */
export async function libererCapture(captureId: string): Promise<void> {
  oublierFichier(captureId);
  await dansTransaction([STORE_CAPTURES, STORE_FICHIERS], "readwrite", (tx) => {
    tx.objectStore(STORE_CAPTURES).delete(captureId);
    tx.objectStore(STORE_FICHIERS).delete(captureId);
  });
  notifierFile();
}

/** Poids approximatif des blobs d'une visite — pour l'affichage du stockage. */
export function localVisitBytes(visit: LocalVisit): number {
  return visit.blocks.reduce(
    (n, b) => n + (b.blob?.size ?? 0)
      + Object.values(b.files ?? {}).reduce((m, f) => m + f.blob.size, 0),
    0,
  );
}

// ── Rétention ──────────────────────────────────────────────────────────────
// RÈGLE ABSOLUE : on ne supprime JAMAIS une donnée que le serveur n'a pas
// confirmée. Ni au bout d'un délai, ni sous pression de stockage — dans ce
// dernier cas on avertit l'utilisateur, on n'efface pas.
//
// Une fois la visite entièrement synchronisée, ses fichiers vivent sur R2 et
// ses blocs en base : la copie locale ne protège plus rien. Ses blobs ont déjà
// été libérés bloc par bloc à la synchro (voir syncVisits.ts) ; il ne reste
// qu'une fiche de quelques centaines d'octets, gardée un temps pour que
// l'utilisateur voie ce qui est parti, puis effacée.
const RETENTION_SYNCED_MS = 7 * 24 * 60 * 60 * 1000; // 7 jours

export async function pruneSyncedVisits(now = Date.now()): Promise<number> {
  const visites = await listLocalVisits();
  let supprimees = 0;
  for (const v of visites) {
    if (v.syncState !== "synced") continue;          // jamais si non confirmé
    if (now - v.updatedAt < RETENTION_SYNCED_MS) continue;
    await deleteLocalVisit(v.localId);
    supprimees++;
  }
  return supprimees;
}

/** Octets réellement retenus sur l'appareil (blobs non encore confirmés). */
export async function pendingLocalBytes(): Promise<number> {
  return (await listLocalVisits()).reduce((n, v) => n + localVisitBytes(v), 0);
}
