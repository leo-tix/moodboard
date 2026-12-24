// Synchronisation d'une visite créée HORS LIGNE (cf. docs/carnet-hors-ligne.md §4).
//
// ORDRE NON NÉGOCIABLE :
//   1. créer la visite               → on obtient son identifiant serveur
//   2. créer CHAQUE bloc             → on note son identifiant serveur au fur et à mesure
//   3. EN DERNIER, la disposition    → construite avec les identifiants serveur
//
// Si l'étape 3 partait avant que tous les blocs aient un identifiant, la
// disposition référencerait des identifiants inexistants et les tuiles
// DISPARAÎTRAIENT de la grille — le contenu resterait en base mais sortirait du
// carnet. C'est le risque principal du chantier.
//
// REPRISE : chaque identifiant obtenu est persisté immédiatement. Une synchro
// interrompue (appli tuée, réseau coupé) reprend là où elle s'était arrêtée, et
// un bloc déjà porteur d'un `serverId` n'est jamais renvoyé — donc pas de
// doublon. La visite n'est marquée `synced` QUE si l'étape 3 a abouti.
//
// ÉCRITURES CIBLÉES (audit 2026-12-08) : la synchro ne réécrit JAMAIS la
// visite entière. Elle gardait autrefois un instantané et le reposait après
// chaque bloc — tout ce que l'utilisateur capturait PENDANT l'envoi (photo,
// note, disposition) était effacé, blob compris. Chaque écriture passe
// désormais par `updateLocalVisit` (lecture-modification-écriture dans une
// seule transaction) et ne touche qu'aux champs de la synchro : `serverId`,
// `uploadedId`, libération des blobs, `syncError`.

import { DEFAULT_SPAN } from "@/lib/visits/bentoSpans";
import {
  getLocalVisit,
  libererCapture,
  listLocalVisits,
  updateLocalVisit,
  TYPE_TUILE,
  type LocalBlock,
  type LocalVisit,
  type PendingDelete,
} from "./localVisits";
import { serverReachable } from "./useServerReachable";
import {
  chacunSonTour, delaiEnvoi, estRefusDefinitif, estSessionExpiree, fetchAvecDelai, HttpError, lireReponse as jsonOrThrow, MESSAGE_SESSION, OCCUPE,
  POIDS_MAX, POIDS_PHOTO_MAX, sousVerrou, verifierPoids,
} from "./http";
import { ANALYSE_LOCALE_EVENT } from "./analyses";
import { dater } from "./apercus";
import { compteVerifie, estA } from "./compte";
import { envoyerCapture } from "./envoiCapture";
import { lireFichier } from "./fichiers";
import { fondreDisposition, insererParPrisLe } from "./ordre";
import { lireFiche } from "./outbox";

export interface SyncResult {
  ok: boolean;
  serverId?: string;
  error?: string;
  /** Une autre synchro de CETTE visite tournait déjà (autre onglet, autre
   *  déclencheur) : rien n'a été tenté, ce n'est pas un échec. */
  occupe?: boolean;
}

/** Bloc impossible à envoyer pour une raison locale (fichier disparu de
 *  l'appareil) : traité comme un refus définitif, il ne doit pas bloquer les
 *  autres. */
class BlocIrrecuperable extends Error {}

/** La session est-elle bien celle du propriétaire ? Redemandé au serveur. */
async function aMoiEncore(proprietaire?: string): Promise<boolean> {
  const s = await compteVerifie({ frais: true });
  return s.etat === "ok" && estA({ proprietaire }, s.id);
}

/** Lève tant que la session n'est pas celle du propriétaire. */
async function exigerCompte(proprietaire?: string): Promise<void> {
  const s = await compteVerifie();
  if (s.etat === "aucune") throw new HttpError(MESSAGE_SESSION, 401);
  if (s.etat === "inconnue") throw new Error("Connexion interrompue — l'envoi reprendra tout seul.");
  if (!estA({ proprietaire }, s.id)) throw new HttpError("Cette visite appartient à un autre compte. Elle partira quand il se reconnectera.", 401);
}

/** Écriture de la synchro : ciblée, sans toucher à la révision utilisateur. */
const ecrire = (localId: string, mutate: (v: LocalVisit) => void | boolean) =>
  updateLocalVisit(localId, mutate, { parUtilisateur: false });

const trouver = (v: LocalVisit, blockId: string) => v.blocks.find((b) => b.localId === blockId);

/**
 * La visite visée par `serverId` existe-t-elle ENCORE et m'appartient-elle ?
 *
 * Une visite locale déjà synchronisée garde l'identifiant serveur obtenu. Si
 * cette visite est supprimée côté serveur entre temps, chaque tentative
 * suivante tape dans le vide : les routes répondent 404 « Introuvable » et la
 * visite locale reste bloquée POUR TOUJOURS, avec son contenu prisonnier
 * (constaté le 2026-08-06 : « Envoi d'un module ticket — 404 »).
 *
 * `null` = on ne sait pas (réseau) : dans le doute on ne touche à rien.
 */
async function visiteEncoreLa(serverId: string, proprietaire?: string): Promise<boolean | null> {
  try {
    const res = await fetchAvecDelai(`/api/visits/${serverId}/layout`, {}, 15_000);
    // Connecté avec un AUTRE compte, la visite est tout aussi introuvable : la
    // croire supprimée la recréerait chez lui.
    if (res.status === 404) return (await aMoiEncore(proprietaire)) ? false : null;
    if (res.ok) return true;
    return null;                       // 401, 500… : indécidable
  } catch {
    return null;                       // hors ligne : indécidable
  }
}

/**
 * La visite distante a disparu : on oublie tous les identifiants serveur pour
 * que la synchro la RECRÉE au lieu de s'acharner. Aucun risque de doublon —
 * la visite d'origine n'existe plus.
 *
 * Une photo déjà envoyée existe toujours dans la bibliothèque (supprimer une
 * visite ne détruit pas ses inspirations) : on la RATTACHE simplement à la
 * nouvelle visite. Un mémo ou un croquis dont le fichier a déjà été libéré ne
 * peut plus être renvoyé ; on garde son identifiant mort pour qu'il soit
 * sauté, et on le compte.
 */
function oublierLeServeur(visit: LocalVisit): number {
  visit.serverId = undefined;
  // Les suppressions visaient l'ancienne visite : sans objet désormais.
  visit.pendingDeletes = undefined;
  let irrecuperables = 0;
  for (const b of visit.blocks) {
    b.dirty = undefined;
    b.syncError = undefined;
    b.revTentee = undefined;
    if (b.type === "photo" && b.serverId) {
      b.uploadedId = b.serverId;
      b.serverId = undefined;
      continue;
    }
    const aFichier = b.type === "photo" || b.type === "memo" || b.type === "sketch";
    const renvoyable = aFichier ? !!b.blob || !!b.uploadedId : true;
    if (renvoyable) b.serverId = undefined;
    else if (b.serverId) irrecuperables++;
  }
  return irrecuperables;
}

/** Étape 1 — la visite. Idempotente : ne recrée rien si `serverId` existe. */
async function ensureVisit(localId: string): Promise<string> {
  const visit = await getLocalVisit(localId);
  if (!visit) throw new Error("Visite introuvable sur l'appareil.");
  if (visit.serverId) return visit.serverId;

  const res = await fetchAvecDelai("/api/visits", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      place: visit.place,
      ...(visit.exhibition ? { exhibition: visit.exhibition } : {}),
      visitDate: visit.visitDate,
      ...(visit.latitude != null ? { latitude: visit.latitude } : {}),
      ...(visit.longitude != null ? { longitude: visit.longitude } : {}),
      ...(visit.address ? { address: visit.address } : {}),
    }),
  });
  const created = await jsonOrThrow(res, "Création de la visite");
  const serverId = String(created.id ?? "");
  if (!serverId) throw new Error("Le serveur n'a pas renvoyé d'identifiant de visite.");

  // Persisté AVANT toute autre requête : si l'application meurt juste après,
  // la reprise réutilisera cette visite au lieu d'en créer une seconde.
  await ecrire(localId, (v) => { v.serverId = serverId; });
  return serverId;
}

// Modules de DONNÉES : une sous-route par type, même contrat (POST → { id },
// PATCH / DELETE sur `/<module>/<id>`). Au niveau du module car
// `pushBlockFiles` s'en sert aussi pour composer l'adresse de la sous-route
// fichier `/<module>/<id>/photo`.
const SOUS_ROUTE: Partial<Record<string, string>> = {
  highlight: "highlight", checklist: "checklist", timeline: "timeline",
  cartel: "cartel", ticket: "ticket", palette: "palette",
};

function fichierOuErreur(block: LocalBlock): Blob {
  if (!block.blob?.size) throw new BlocIrrecuperable("Fichier introuvable sur l'appareil — impossible de l'envoyer.");
  verifierPoids(block.blob, block.type === "photo" ? POIDS_PHOTO_MAX : POIDS_MAX);
  return block.blob;
}

/** Étape 2 — création d'un bloc (hors photo). Renvoie son identifiant serveur. */
async function creerBloc(visitServerId: string, block: LocalBlock): Promise<string> {
  if (block.type === "note") {
    const res = await fetchAvecDelai(`/api/visits/${visitServerId}/notes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: block.content ?? "" }),
    });
    const note = await jsonOrThrow(res, "Envoi d'une note");
    return String(note.id ?? "");
  }

  if (block.type === "memo") {
    const fd = new FormData();
    fd.append("file", fichierOuErreur(block), block.filename ?? "memo.webm");
    fd.append("durationSec", String(block.durationSec ?? 1));
    if (block.captureId) fd.append("captureId", block.captureId);
    if (block.prisLe) fd.append("prisLe", String(block.prisLe));
    if (block.transcript) fd.append("transcript", block.transcript);
    if (block.wordTimings?.length) fd.append("wordTimings", JSON.stringify(block.wordTimings));
    const res = await fetchAvecDelai(
      `/api/visits/${visitServerId}/audio`, { method: "POST", body: fd }, delaiEnvoi(block.blob?.size ?? 0),
    );
    const audio = await jsonOrThrow(res, "Envoi d'un mémo vocal");
    return String(audio.id ?? "");
  }

  const route = SOUS_ROUTE[block.type];
  if (route) {
    // Les champs NULS sont OMIS, pas envoyés à null : plusieurs schémas de
    // création déclarent un champ `.optional()` sans `.nullable()` (ainsi
    // `note` du coup de cœur), et un null y provoque un rejet de validation —
    // donc un échec d'envoi bloquant. Omettre est toujours accepté, envoyer
    // null ne l'est pas systématiquement (constaté le 2026-08-06).
    const corps = Object.fromEntries(
      Object.entries(block.payload ?? {}).filter(([, v]) => v !== null && v !== undefined),
    );
    const res = await fetchAvecDelai(`/api/visits/${visitServerId}/${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(corps),
    });
    const cree = await jsonOrThrow(res, `Envoi d'un module ${block.type}`);
    return String(cree.id ?? "");
  }

  // Croquis : dessin réalisé sur place, envoyé comme fichier (même contrat que
  // les photos et les mémos : FormData + champ `file`).
  if (block.type === "sketch") {
    const fd = new FormData();
    fd.append("file", fichierOuErreur(block), block.filename ?? "croquis.png");
    const res = await fetchAvecDelai(`/api/visits/${visitServerId}/sketch`, { method: "POST", body: fd });
    const cree = await jsonOrThrow(res, "Envoi d'un croquis");
    return String(cree.id ?? "");
  }

  // Séparateur : pas de table dédiée, son libellé vit DANS la disposition.
  // Il n'a donc rien à créer côté serveur ; son identifiant local fait foi.
  return block.localId;
}

/** La photo d'un bloc est encore en cours d'analyse : elle partira ensuite. */
class PasEncore extends Error {}

/**
 * Capture (photo, texte lu) ou note : un seul envoi, rejouable. `placer: false`
 * — la disposition est écrite à l'étape 3, avec tout le reste.
 */
async function envoyerBlocCapture(visitServerId: string, block: LocalBlock, titre: string): Promise<string> {
  const captureId = block.captureId!;
  const prisLe = block.prisLe ?? block.createdAt;
  const fiche = await lireFiche(captureId);
  if (!fiche) {
    // Note tapée : tout est dans le bloc.
    if (block.type !== "note") throw new BlocIrrecuperable("Fichier introuvable sur l'appareil — impossible de l'envoyer.");
    return (await envoyerCapture(visitServerId, { captureId, prisLe, nature: "note", html: block.content ?? "" }, { placer: false })).id;
  }
  if (!fiche.analyse || !fiche.prete || fiche.correction) throw new PasEncore();
  const fichier = await lireFichier(captureId);
  if (!fichier) throw new BlocIrrecuperable("Fichier introuvable sur l'appareil — impossible de l'envoyer.");
  verifierPoids(fichier, POIDS_PHOTO_MAX);
  const texte = block.type === "note" ? fiche.analyse.texte : undefined;
  const legende = typeof block.payload?.title === "string" ? block.payload.title.trim() : "";
  const r = await envoyerCapture(visitServerId, {
    captureId, prisLe, fichier,
    nature: texte ? "texte" : "oeuvre",
    cadre: fiche.analyse.cadre,
    titre: legende || titre || undefined,
    // Le texte du bloc, pas celui de la lecture : il a pu être corrigé.
    html: texte ? block.content : undefined,
    genre: texte?.genre,
    champs: texte?.champs,
  }, { placer: false });
  // Le serveur a le dernier mot : un texte vidé de son texte y est une photo.
  if (r.type === "image" && block.type === "note") block.type = "photo";
  if (r.tile?.content.type === "image") await dater(r.id, r.tile.content.thumbnailKey).catch(() => {});
  return r.id;
}

const parCapture = (b: LocalBlock) => !!b.captureId && !b.uploadedId && (b.type === "photo" || b.type === "note");

/** Photo, temps 1 : envoi de l'image. Renvoie l'identifiant d'inspiration. */
async function envoyerPhoto(block: LocalBlock, visitTitle: string): Promise<string> {
  const fd = new FormData();
  fd.append("file", fichierOuErreur(block), block.filename ?? "photo.jpg");
  // Titre saisi dans les réglages de la tuile hors ligne, sinon le nom de la
  // visite (comportement par défaut en ligne). Sans cette priorité, une
  // légende écrite pendant la visite serait perdue à l'envoi.
  const titrePhoto = typeof block.payload?.title === "string" && block.payload.title.trim()
    ? block.payload.title.trim()
    : visitTitle;
  if (titrePhoto) fd.append("title", titrePhoto);
  const up = await fetchAvecDelai("/api/upload/image", { method: "POST", body: fd }, delaiEnvoi(block.blob?.size ?? 0));
  const img = await jsonOrThrow(up, "Envoi d'une photo");
  const inspirationId = String(img.inspirationId ?? "");
  if (!inspirationId) throw new Error("Le serveur n'a pas renvoyé d'identifiant d'image.");
  return inspirationId;
}

/** Photo, temps 2 : rattachement à la visite. Rejouable seul. */
async function rattacherPhoto(visitServerId: string, inspirationId: string): Promise<void> {
  const attach = await fetchAvecDelai(`/api/visits/${visitServerId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ addInspirationIds: [inspirationId] }),
  });
  await jsonOrThrow(attach, "Rattachement d'une photo");
}

/**
 * Bloc DÉJÀ synchronisé puis modifié hors ligne : envoi de la modification.
 * Auparavant la synchro sautait tout bloc porteur d'un `serverId` — la
 * modification restait sur l'appareil et n'arrivait jamais (audit 2026-12-08).
 * Les séparateurs sont traités avec la disposition (leur libellé y vit) ; les
 * mémos et croquis ne sont pas modifiables hors ligne.
 */
async function modifierBloc(block: LocalBlock, visitServerId: string): Promise<void> {
  const id = block.serverId!;
  if (block.type === "note") {
    const res = await fetchAvecDelai(`/api/visits/${visitServerId}/notes/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: block.content ?? "" }),
    });
    await jsonOrThrow(res, "Modification d'une note");
    return;
  }
  const route = SOUS_ROUTE[block.type];
  if (route) {
    // Les schémas de MODIFICATION acceptent null sur les champs facultatifs :
    // c'est même ce qui permet de VIDER un champ. On envoie donc tel quel.
    const res = await fetchAvecDelai(`/api/visits/${visitServerId}/${route}/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(block.payload ?? {}),
    });
    await jsonOrThrow(res, `Modification d'un module ${block.type}`);
    return;
  }
  if (block.type === "photo") {
    // Légende de la photo (titre / auteur / année) — portée par l'inspiration.
    // Le schéma refuse null et un titre vide : on n'envoie que le valide.
    const p = block.payload ?? {};
    const corps: Record<string, unknown> = {};
    if (typeof p.title === "string" && p.title.trim()) corps.title = p.title.trim();
    if (p.author !== undefined) corps.author = typeof p.author === "string" ? p.author : "";
    if (typeof p.year === "number" && Number.isInteger(p.year)) corps.year = p.year;
    if (Object.keys(corps).length === 0) return;
    const res = await fetchAvecDelai(`/api/inspirations/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(corps),
    });
    await jsonOrThrow(res, "Modification d'une photo");
  }
}

/** Suppression, côté serveur, d'un bloc supprimé hors ligne. 404 = déjà fait. */
async function supprimerCoteServeur(visitServerId: string, d: PendingDelete): Promise<void> {
  const route =
    d.type === "note" ? "notes"
    : d.type === "memo" ? "audio"
    : d.type === "sketch" ? "sketch"
    // Photo : DÉTACHÉE du carnet, pas détruite — elle reste en bibliothèque,
    // exactement comme une suppression en ligne.
    : d.type === "photo" ? "inspirations"
    : SOUS_ROUTE[d.type];
  if (!route) return; // séparateur : traité avec la disposition
  const res = await fetchAvecDelai(`/api/visits/${visitServerId}/${route}/${d.serverId}`, { method: "DELETE" });
  if (res.status === 404) return;
  await jsonOrThrow(res, "Suppression d'un élément");
}

/**
 * Fichiers d'un module (photo de billet, source de palette) — envoyés sur la
 * sous-route `/<module>/<id>/photo`, donc seulement une fois le module créé.
 */
async function pushBlockFiles(visitServerId: string, block: LocalBlock): Promise<void> {
  const route = SOUS_ROUTE[block.type];
  const fichiers = Object.entries(block.files ?? {});
  if (!route || !block.serverId || fichiers.length === 0) return;

  for (const [, f] of fichiers) {
    const fd = new FormData();
    fd.append("file", f.blob, f.filename);
    const res = await fetchAvecDelai(
      `/api/visits/${visitServerId}/${route}/${block.serverId}/photo`,
      { method: "POST", body: fd },
    );
    await jsonOrThrow(res, "Envoi de la photo d'un module");
  }
}

/** Reste-t-il quelque chose à envoyer pour ce bloc ? */
function aEnvoyer(b: LocalBlock): boolean {
  if (!b.serverId) return true;
  if (b.files && Object.keys(b.files).length > 0) return true;
  // Séparateur modifié : traité par la disposition, pas bloc par bloc.
  return !!b.dirty && b.type !== "separator";
}

/**
 * Étape 2 pour UN bloc, relu frais depuis la base. Chaque résultat est
 * persisté AUSSITÔT obtenu, par une écriture ciblée :
 *  · l'identifiant serveur dès la création — AVANT les fichiers du module.
 *    Persisté après, un échec sur le fichier faisait relire au `catch` une
 *    copie sans identifiant, et la reprise recréait le module : doublon ;
 *  · pour une photo, l'identifiant d'image dès l'envoi — AVANT le
 *    rattachement. Une reprise ne rejoue alors que le rattachement, au lieu
 *    de ré-envoyer l'image (audit 2026-12-08).
 */
async function traiterBloc(localId: string, visitServerId: string, blockId: string, titre: string): Promise<void> {
  const v = await getLocalVisit(localId);
  const b = v ? trouver(v, blockId) : undefined;
  if (!b) return;
  // Révision au départ : si l'utilisateur modifie le bloc pendant l'envoi, ce
  // qui est parti est périmé — on le marque alors `dirty` pour la suite.
  const rev = b.rev ?? 0;

  if (!b.serverId) {
    let serverId: string;
    if (parCapture(b)) {
      // Avant de noter un envoi : tant que rien n'est parti, la photo se corrige.
      const f = await lireFiche(b.captureId!);
      if (f && (!f.analyse || !f.prete || f.correction)) throw new PasEncore();
    }
    if (b.captureId && b.revTentee === undefined) {
      await ecrire(localId, (x) => {
        const blk = trouver(x, blockId);
        if (!blk) return false;
        blk.revTentee = rev;
      });
    }
    if (parCapture(b)) {
      serverId = await envoyerBlocCapture(visitServerId, b, titre);
    } else if (b.type === "photo") {
      let inspirationId = b.uploadedId;
      if (!inspirationId) {
        inspirationId = await envoyerPhoto(b, titre);
        const id = inspirationId;
        await ecrire(localId, (x) => {
          const blk = trouver(x, blockId);
          if (!blk) return false;
          blk.uploadedId = id;
          // L'image est sur R2 : le blob local ne protège plus rien.
          blk.blob = undefined;
        });
      }
      await rattacherPhoto(visitServerId, inspirationId);
      serverId = inspirationId;
    } else {
      serverId = await creerBloc(visitServerId, b);
    }
    if (!serverId) throw new Error("Le serveur n'a pas renvoyé d'identifiant.");

    await ecrire(localId, (x) => {
      const blk = trouver(x, blockId);
      if (!blk) {
        if ((x.pendingDeletes ?? []).some((p) => p.serverId === serverId)) return false;
        // Supprimé sur l'appareil PENDANT l'envoi : il existe maintenant côté
        // serveur, il faut donc l'y supprimer aussi.
        x.pendingDeletes = [...(x.pendingDeletes ?? []), { type: b.type, serverId }];
        return;
      }
      blk.serverId = serverId;
      blk.uploadedId = undefined;
      blk.syncError = undefined;
      // LIBÉRATION IMMÉDIATE DU BLOB — dès que le serveur a confirmé le bloc,
      // le fichier existe sur R2 : le garder en double sur l'appareil ne
      // protège plus rien et sature le téléphone (une visite = 50-100 Mo de
      // photos).
      blk.blob = undefined;
      // Modifié pendant l'envoi — ou depuis un premier envoi resté sans réponse,
      // dont le serveur a pu garder l'ancienne version.
      if ((blk.rev ?? 0) !== (b.revTentee ?? rev)) blk.dirty = true;
      blk.type = b.type;
      // L'envoi d'une capture ne porte que son titre.
      if (parCapture(b) && b.type === "photo" && (b.payload?.author || b.payload?.year)) blk.dirty = true;
    });
    if (b.captureId) await libererCapture(b.captureId);
    b.serverId = serverId;
  } else if (b.dirty && b.type !== "separator") {
    await modifierBloc(b, visitServerId);
    await ecrire(localId, (x) => {
      const blk = trouver(x, blockId);
      if (!blk) return false;
      blk.syncError = undefined;
      if ((blk.rev ?? 0) === rev) blk.dirty = undefined;
    });
  }

  // Fichiers d'un module : APRÈS la création, et l'identifiant est déjà
  // persisté — un échec ici ne recréera donc pas le module à la reprise.
  if (b.files && Object.keys(b.files).length > 0 && SOUS_ROUTE[b.type]) {
    await pushBlockFiles(visitServerId, b);
    await ecrire(localId, (x) => {
      const blk = trouver(x, blockId);
      if (!blk) return false;
      // Un fichier joint pendant l'envoi n'est pas encore parti : on le garde.
      if ((blk.rev ?? 0) === rev) blk.files = undefined;
    });
  }
}

/** Rejoue les suppressions de blocs déjà synchronisés. Renvoie le nombre de
 *  suppressions refusées (abandonnées : les rejouer ne changerait rien). */
async function rejouerSuppressions(localId: string, visitServerId: string): Promise<number> {
  const v = await getLocalVisit(localId);
  let refusees = 0;
  for (const d of v?.pendingDeletes ?? []) {
    if (d.type === "separator") continue; // retiré avec la disposition
    try {
      await supprimerCoteServeur(visitServerId, d);
    } catch (err) {
      if (!estRefusDefinitif(err)) throw err;
      refusees++;
    }
    await ecrire(localId, (x) => {
      x.pendingDeletes = (x.pendingDeletes ?? []).filter((p) => !(p.serverId === d.serverId && p.type === d.type));
    });
  }
  return refusees;
}

type TuileServeur = { type: string; id: string; label?: unknown; prisLe?: number; [k: string]: unknown };

/** Étape 3 — la disposition, construite à partir des identifiants SERVEUR.
 *
 *  FUSION, pas remplacement. Quand on ajoute des blocs à une visite déjà
 *  synchronisée, l'utilisateur a pu réorganiser ses tuiles en ligne entre
 *  temps : reconstruire la disposition depuis l'ordre local écraserait son
 *  arrangement. On lit donc l'existant et on n'y AJOUTE que les tuiles absentes
 *  — plus, pour les séparateurs (dont le libellé vit dans la disposition), les
 *  libellés modifiés et les séparateurs supprimés hors ligne.
 */
const pushLayout = (visitServerId: string, visit: LocalVisit): Promise<void> =>
  // Lecture puis réécriture : deux visites hors ligne du même lieu et du même
  // jour deviennent UNE visite côté serveur, et leurs synchros peuvent se
  // croiser. À tour de rôle, sinon l'une efface les tuiles de l'autre.
  chacunSonTour(`moodboard-disposition-${visitServerId}`, () => fondreEtEnvoyer(visitServerId, visit));

async function fondreEtEnvoyer(visitServerId: string, visit: LocalVisit): Promise<void> {
  const tuileDe = (t: string) => TYPE_TUILE[t as keyof typeof TYPE_TUILE] ?? t;
  // Blocs refusés : pas d'identifiant serveur valable, pas de tuile.
  const blocks = visit.blocks.filter((b) => b.serverId && !b.syncError);
  const parLocal = new Map(blocks.map((b) => [b.localId, b]));

  // Libellé d'un séparateur : il vit dans `payload.label` côté appareil, dans
  // la tuile côté serveur. Sans le recopier ici, un séparateur créé hors ligne
  // arrivait sans texte.
  const libelle = (b: LocalBlock | undefined): { label?: string } =>
    b?.type === "separator" && typeof b.payload?.label === "string" ? { label: b.payload.label } : {};
  const parDefaut = (b: LocalBlock) => {
    const type = tuileDe(b.type);
    const span = DEFAULT_SPAN[type as keyof typeof DEFAULT_SPAN] ?? { w: 2, h: 1 };
    return { type, id: b.serverId!, w: span.w, h: span.h, prisLe: b.prisLe ?? b.createdAt, ...libelle(b) };
  };

  // REMAPPAGE : la disposition éditée hors ligne référence les identifiants
  // LOCAUX. On les traduit en identifiants serveur ici, à la toute fin, quand
  // chaque bloc en possède un. Une tuile dont le bloc n'a pas été confirmé est
  // ÉCARTÉE plutôt que référencée à vide — c'est ce qui ferait disparaître des
  // tuiles de la grille (docs/carnet-hors-ligne.md §4).
  const layoutLocal = visit.layout ?? [];
  const placesLocalement = new Set(layoutLocal.map((t) => String(t.id)));
  let locales: TuileServeur[] = [
    // Disposition explicitement éditée hors ligne : on la respecte.
    ...layoutLocal.flatMap((t) => {
      const b = parLocal.get(String(t.id));
      return b
        ? [{ ...t, prisLe: b.prisLe ?? b.createdAt, id: b.serverId!, type: tuileDe(b.type), ...libelle(b) }]
        : [];
    }),
  ];
  // Puis les blocs sans tuile, à leur date de prise — un bloc capturé après la
  // dernière édition de la disposition n'en aurait sinon jamais.
  for (const b of blocks) {
    if (!placesLocalement.has(b.localId)) locales = insererParPrisLe(locales, parDefaut(b));
  }

  const sepSupprimes = new Set(
    (visit.pendingDeletes ?? []).filter((d) => d.type === "separator").map((d) => d.serverId),
  );
  const sepModifies = new Map(
    blocks.filter((b) => b.type === "separator" && b.dirty).map((b) => [b.serverId!, libelle(b).label]),
  );
  if (locales.length === 0 && sepSupprimes.size === 0 && sepModifies.size === 0) return;

  // Disposition déjà en place côté serveur (vide pour une visite neuve). Une
  // lecture impossible ou en erreur ARRÊTE la synchro : continuer avec une
  // liste vide écraserait l'arrangement existant, et se taire déclarerait la
  // visite « synchronisée » sans que les nouvelles tuiles soient placées
  // (audit 2026-12-08).
  const lu = await jsonOrThrow(
    await fetchAvecDelai(`/api/visits/${visitServerId}/layout`),
    "Lecture de la mise en page",
  );
  const existante: TuileServeur[] = Array.isArray(lu.layout) ? (lu.layout as TuileServeur[]) : [];

  let change = false;
  const fusion = existante
    .filter((t) => {
      const garde = !(t.type === "separator" && sepSupprimes.has(t.id));
      if (!garde) change = true;
      return garde;
    })
    .map((t) => {
      const label = t.type === "separator" ? sepModifies.get(t.id) : undefined;
      if (label === undefined || label === t.label) return t;
      change = true;
      return { ...t, label };
    });

  const finale = fondreDisposition(fusion, locales, (t) => `${t.type}:${t.id}`);
  if (finale.length === fusion.length && !change) return; // rien de neuf à placer

  const res = await fetchAvecDelai(`/api/visits/${visitServerId}/layout`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      layout: finale,
      // Un intertitre ajouté ailleurs entre notre lecture et cet envoi reste.
      separateursConnus: [...existante, ...finale].filter((t) => t.type === "separator").map((t) => t.id),
    }),
  });
  await jsonOrThrow(res, "Mise en page du carnet");
}

/**
 * Synchronise UNE visite locale. Sûre à rappeler : reprend où elle en était.
 *
 * `relancerRefus` (défaut : oui) — renvoie aussi les blocs précédemment
 * refusés. C'est le cas d'une relance MANUELLE ; la synchro automatique passe
 * `false` pour ne pas renvoyer en boucle un bloc voué à l'échec (quota…).
 */
export async function syncLocalVisit(
  localId: string,
  { relancerRefus = true }: { relancerRefus?: boolean } = {},
): Promise<SyncResult> {
  // Verrou PAR VISITE, inter-onglets : la relance manuelle de /hors-ligne et
  // la synchro automatique pouvaient tourner en même temps sur la même
  // visite et créer chaque bloc deux fois (audit 2026-12-08).
  const r = await sousVerrou(`moodboard-sync-visit-${localId}`, () => syncSousVerrou(localId, relancerRefus));
  return r === OCCUPE ? { ok: false, occupe: true, error: "Envoi déjà en cours." } : r;
}

async function syncSousVerrou(localId: string, relancerRefus: boolean): Promise<SyncResult> {
  const depart = await getLocalVisit(localId);
  if (!depart) return { ok: false, error: "Visite introuvable sur l'appareil." };
  if (depart.syncState === "synced" && depart.serverId) return { ok: true, serverId: depart.serverId };
  const revDepart = depart.rev ?? 0;
  const titre = depart.exhibition?.trim() || depart.place;

  // Réseau tombé entre-temps : rien n'est tenté, ce n'est pas un échec.
  if ((await compteVerifie()).etat === "inconnue") return { ok: false, occupe: true, error: "Pas de connexion." };

  await ecrire(localId, (v) => { v.syncState = "syncing"; v.lastError = undefined; });

  try {
    await exigerCompte(depart.proprietaire);
    // Visite déjà synchronisée : vérifier qu'elle EXISTE toujours avant de lui
    // envoyer quoi que ce soit. Sinon on retape indéfiniment sur un identifiant
    // mort et rien ne repart jamais.
    let perdus = 0;
    if (depart.serverId && (await visiteEncoreLa(depart.serverId, depart.proprietaire)) === false) {
      await ecrire(localId, (v) => { perdus = oublierLeServeur(v); });
    }

    const serverId = await ensureVisit(localId);
    const suppressionsRefusees = await rejouerSuppressions(localId, serverId);

    // Un bloc REFUSÉ (quota, format…) ne bloque plus toute la visite : il est
    // marqué en échec, motif à l'appui, et l'on passe aux suivants. Seul un
    // incident passager (réseau, session, 5xx) arrête la synchro — reprendre
    // plus tard a alors du sens (audit 2026-12-08).
    //
    // Plusieurs passes : un bloc ajouté PENDANT l'envoi est pris dans la
    // suivante, au lieu d'attendre la prochaine synchro.
    const refusesIci = new Set<string>();
    let passager: string | undefined;
    for (let passe = 0; passe < 3; passe++) {
      const v = await getLocalVisit(localId);
      if (!v) break;
      const aTraiter = v.blocks.filter(
        (b) => aEnvoyer(b) && !refusesIci.has(b.localId) && (relancerRefus || !b.syncError),
      );
      if (aTraiter.length === 0) break;
      for (const b of aTraiter) {
        try {
          await exigerCompte(depart.proprietaire);
          await traiterBloc(localId, serverId, b.localId, titre);
        } catch (err) {
          if (err instanceof PasEncore) { refusesIci.add(b.localId); continue; }
          const definitif = estRefusDefinitif(err) || err instanceof BlocIrrecuperable;
          if (!definitif) {
            // Session perdue ou réseau tombé : les suivants échoueraient
            // pareil. Sinon c'est CET élément qui coince (trop lourd pour le
            // réseau du moment, erreur du serveur) : les autres continuent.
            if (estSessionExpiree(err) || !(await serverReachable())) throw err;
            refusesIci.add(b.localId);
            passager = (err as Error).message.slice(0, 200);
            continue;
          }
          // 404 : soit le bloc, soit la VISITE a disparu. Dans le second cas
          // tous les blocs seraient marqués refusés à tort — on arrête, la
          // prochaine synchro recréera la visite (cf. `visiteEncoreLa`).
          if (err instanceof HttpError && err.status === 404 && (await visiteEncoreLa(serverId, depart.proprietaire)) !== true) {
            throw err;
          }
          refusesIci.add(b.localId);
          const motif = (err as Error).message.slice(0, 200);
          await ecrire(localId, (x) => {
            const blk = trouver(x, b.localId);
            if (!blk) return false;
            blk.syncError = motif;
          });
        }
      }
    }

    // Étape 3 — avec les blocs CONFIRMÉS uniquement.
    const avantMiseEnPage = await getLocalVisit(localId);
    if (avantMiseEnPage) {
      await pushLayout(serverId, avantMiseEnPage);
      // Séparateurs : leurs modifications et suppressions sont parties avec
      // la disposition.
      const sepEnvoyes = new Set(
        (avantMiseEnPage.pendingDeletes ?? []).filter((d) => d.type === "separator").map((d) => d.serverId),
      );
      await ecrire(localId, (x) => {
        for (const blk of x.blocks) {
          const avant = trouver(avantMiseEnPage, blk.localId);
          if (blk.type === "separator" && blk.dirty && avant && (blk.rev ?? 0) === (avant.rev ?? 0)) {
            blk.dirty = undefined;
          }
        }
        x.pendingDeletes = (x.pendingDeletes ?? []).filter(
          (d) => !(d.type === "separator" && sepEnvoyes.has(d.serverId)),
        );
      });
    }

    let resultat: SyncResult = { ok: true, serverId };
    await ecrire(localId, (v) => {
      v.updatedAt = Date.now();
      const refuses = v.blocks.filter((b) => b.syncError);
      const avertissements: string[] = [];
      // Pas un échec — la visite est bien partie — mais l'utilisateur doit
      // savoir que N éléments d'une visite supprimée n'ont pas pu suivre.
      if (perdus > 0) {
        avertissements.push(`Visite recréée (l'ancienne avait été supprimée). ${perdus} élément${perdus > 1 ? "s" : ""} déjà envoyé${perdus > 1 ? "s" : ""} n'${perdus > 1 ? "ont" : "a"} pas pu être repris — retrouve-les dans la bibliothèque.`);
      }
      if (suppressionsRefusees > 0) {
        avertissements.push(`${suppressionsRefusees} suppression${suppressionsRefusees > 1 ? "s" : ""} refusée${suppressionsRefusees > 1 ? "s" : ""} par le serveur — vérifie le carnet en ligne.`);
      }
      if (refuses.length > 0) {
        // Le reste est parti ; les blocs refusés restent sur l'appareil, avec
        // leur motif, jusqu'à correction ou relance manuelle.
        v.syncState = "error";
        v.lastError = [
          `${refuses.length} élément${refuses.length > 1 ? "s" : ""} refusé${refuses.length > 1 ? "s" : ""} — ${refuses[0].syncError}`,
          ...avertissements,
        ].join(" ").slice(0, 400);
        resultat = { ok: false, serverId, error: v.lastError };
        return;
      }
      // Modifiée PENDANT la synchro (photo prise, note éditée…) : pas
      // « synchronisée » — la passe suivante enverra ce qui manque.
      // De même s'il reste une photo en cours d'analyse.
      v.syncState = (v.rev ?? 0) !== revDepart || v.blocks.some(aEnvoyer) ? "local" : "synced";
      if (passager) avertissements.push(`Nouvel essai automatique — ${passager}`);
      v.lastError = avertissements.length > 0 ? avertissements.join(" ") : undefined;
    });
    return resultat;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // On NE SUPPRIME RIEN : la visite reste intacte sur l'appareil, prête pour
    // une nouvelle tentative. Les blocs déjà envoyés ne repartiront pas.
    await ecrire(localId, (v) => {
      v.syncState = "error";
      v.lastError = message.slice(0, 200);
    }).catch(() => {});
    return { ok: false, error: message };
  }
}

let enCours = false;

/**
 * Synchronise toutes les visites locales en attente. Le verrou évite qu'un
 * `online` et un retour au premier plan déclenchent deux passes concurrentes,
 * qui créeraient des doublons.
 */
export async function syncAllLocalVisits(): Promise<{ synced: number; failed: number }> {
  if (enCours) return { synced: 0, failed: 0 };
  if (typeof navigator !== "undefined" && navigator.onLine === false) return { synced: 0, failed: 0 };
  enCours = true;
  let synced = 0;
  let failed = 0;
  try {
    // Deux tours au plus : une visite modifiée PENDANT son envoi repasse à
    // « local » et doit repartir aussitôt, pas au prochain déclencheur.
    const traitees = new Set<string>();
    for (let tour = 0; tour < 2; tour++) {
      const aFaire = (await listLocalVisits()).filter((v) =>
        tour === 0 ? v.syncState !== "synced" : v.syncState === "local" && traitees.has(v.localId),
      );
      if (aFaire.length === 0) break;
      for (const v of aFaire) {
        traitees.add(v.localId);
        // Synchro AUTOMATIQUE : les blocs déjà refusés ne sont pas renvoyés en
        // boucle — seule une relance manuelle (ou leur modification) le fait.
        const r = await syncLocalVisit(v.localId, { relancerRefus: false });
        if (r.occupe) continue;
        if (r.ok) synced++;
        else failed++;
      }
    }
  } finally {
    enCours = false;
  }
  return { synced, failed };
}

/** Événement émis quand des visites locales viennent d'être envoyées. */
export const VISITS_SYNCED_EVENT = "moodboard-visits-synced";

let autoSyncInstalle = false;

/**
 * Arme la synchro AUTOMATIQUE des visites locales, pour toute l'application.
 *
 * Sans ça, `syncAllLocalVisits` n'était appelé que depuis /hors-ligne : une
 * visite éditée sans réseau ne repartait JAMAIS si l'on rouvrait ensuite
 * l'application connectée, puisqu'on atterrit alors sur les pages normales et
 * que la coquille hors ligne n'est jamais montée. Les modifications restaient
 * en base locale indéfiniment, sans que rien ne l'indique (2026-08-06).
 *
 * Même forme qu'`ensureAutoFlush` de l'outbox : installation unique, au
 * chargement, au retour du réseau, et au retour au premier plan — c'est ce
 * dernier cas qui couvre la réouverture de la PWA.
 */
export function ensureAutoSyncVisits(): void {
  if (autoSyncInstalle || typeof window === "undefined") return;
  autoSyncInstalle = true;

  let enCours = false;
  const tenter = async () => {
    if (enCours) return;
    // Sonde EFFECTIVE : `navigator.onLine` ment sur un wifi captif, et lancer
    // la synchro dans le vide marquerait toutes les visites « en échec ».
    if (!(await serverReachable())) return;
    enCours = true;
    try {
      const { synced } = await syncAllLocalVisits();
      if (synced > 0) {
        window.dispatchEvent(new CustomEvent(VISITS_SYNCED_EVENT, { detail: { synced } }));
      }
    } finally {
      enCours = false;
    }
  };

  window.addEventListener("online", () => void tenter());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void tenter();
  });
  // Une rafale analysée part en une fois, pas photo par photo.
  let bientot: number | undefined;
  window.addEventListener(ANALYSE_LOCALE_EVENT, () => {
    window.clearTimeout(bientot);
    bientot = window.setTimeout(() => void tenter(), 1500);
  });
  // Rester sur la même page suffit : sans ce réveil, un échec passager
  // attendait le prochain changement de réseau. Les visites dont il ne reste
  // que des éléments REFUSÉS n'y participent pas.
  window.setInterval(() => {
    if (document.visibilityState !== "visible") return;
    void listLocalVisits().then((l) => {
      if (l.some((v) => v.syncState !== "synced" && (v.syncState !== "error" || !v.blocks.some((b) => b.syncError)))) void tenter();
    }).catch(() => {});
  }, 45_000);
  void tenter();
}
