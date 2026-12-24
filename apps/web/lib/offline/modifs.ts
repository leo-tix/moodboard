// Modifications d'une visite EN LIGNE, gardées sur l'appareil jusqu'à ce que
// le serveur les confirme.
//
// Écrire d'abord ici, envoyer ensuite : corriger une note ou déplacer une tuile
// au milieu d'un musée sans réseau affichait « non enregistré », et le travail
// disparaissait au rechargement.
//
// UNE ligne par cible (la disposition, ou le contenu d'une tuile) : seule la
// dernière version compte. La révision `rev` dit si la version partie est
// encore la bonne — sinon la ligne reste, et repart. Un seul envoi à la fois,
// donc jamais deux versions qui se doublent en route.

import type { BentoTile, JournalTileContent } from "@/lib/visits/bentoTypes";
import type { JournalTile } from "@/lib/visits/bentoSpans";
import { tileKey } from "@/lib/visits/bentoSpans";
import { compteVerifie, estA, estAMoi, signature } from "./compte";
import { dansTransaction, STORE_CAPTURES, STORE_MODIFS, toutLire, withStore } from "./db";
import {
  estQuotaDepasse, estRefusDefinitif, estSessionExpiree, fetchAvecDelai, HttpError, lireReponse, MESSAGE_SESSION, OCCUPE, sousVerrou,
} from "./http";
import { insererToutes } from "./ordre";
import { avecPlace } from "./place";
import { signaler } from "./signal";
import { serverReachable } from "./useServerReachable";

/** Cible spéciale : ordre et formats des tuiles. */
export const DISPOSITION = "disposition";

export interface Modif {
  /** `<visite>|<cible>` */
  cle: string;
  visitId: string;
  /** `tileKey` de la tuile concernée, ou `DISPOSITION`. */
  cible: string;
  url: string;
  methode: "PATCH" | "DELETE";
  corps?: Record<string, unknown>;
  /** Capture dont l'envoi doit précéder celui-ci (transcription d'un mémo
   *  encore sur l'appareil). */
  attendre?: string;
  /** Compte auquel appartient la modification (lib/offline/compte.ts). */
  proprietaire?: string;
  rev: string;
  majLe: number;
  /** Refus du serveur. */
  refus?: number;
  /** Échecs passagers consécutifs. */
  echecs?: number;
  nextAttemptAt?: number;
  lastError?: string;
  /** Suppression encore annulable : à ne pas envoyer avant, même en forçant. */
  pasAvant?: number;
}

export type NouvelleModif = Pick<Modif, "visitId" | "cible" | "url" | "methode" | "corps" | "attendre">;

/** Refus définitif d'une modification : le carnet doit le dire. */
export const MODIF_REFUSEE_EVENT = "moodboard-modif-refusee";

/** Disposition enregistrée : porte celle que le serveur a RETENUE. */
export const DISPOSITION_ENREGISTREE_EVENT = "moodboard-disposition-enregistree";

/**
 * Fond une écriture dans celle qui attendait déjà pour la même cible : elles
 * sont partielles (`{ items }` après `{ title }`), les champs s'ajoutent, le
 * plus récent gagne. (`undefined` retire un champ : corriger une transcription
 * annule ses repères par mot, et l'envoyer sans eux les efface aussi en base.)
 *
 * Les intertitres connus, eux, se CUMULENT : après un rechargement, le carnet
 * ne connaît plus celui qu'on avait supprimé sans réseau — l'oublier ici le
 * ferait revenir. Pure.
 */
export function fondreCorps(
  avant: Record<string, unknown> | undefined, corps: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const connus = [avant?.separateursConnus, corps?.separateursConnus].flatMap((l) => (Array.isArray(l) ? l as string[] : []));
  return { ...avant, ...corps, ...(connus.length ? { separateursConnus: [...new Set(connus)].slice(-1000) } : {}) };
}

/** Enregistre sur l'appareil, puis envoie en tâche de fond. Résolue dès que
 *  c'est à l'abri. */
export async function enregistrerModif(m: NouvelleModif): Promise<void> {
  // Retirer une photo du carnet ne doit pas annuler la correction de son titre :
  // elle reste dans la bibliothèque.
  const retrait = m.methode === "DELETE" && m.cible.startsWith("image-");
  const cle = `${m.visitId}|${m.cible}${retrait ? "|retrait" : ""}`;
  await avecPlace(() => dansTransaction([STORE_MODIFS], "readwrite", (tx) => {
    const s = tx.objectStore(STORE_MODIFS);
    const req = s.get(cle);
    req.onsuccess = () => {
      const avant = req.result as Modif | undefined;
      // Contenu supprimé : plus rien à y modifier.
      if (avant?.methode === "DELETE" && m.methode === "PATCH") return;
      s.put({
        ...m,
        cle,
        corps: m.methode === "PATCH" ? fondreCorps(avant?.corps, m.corps) : undefined,
        ...signature(),
        rev: crypto.randomUUID(),
        majLe: Date.now(),
      } satisfies Modif);
    };
    if (m.methode === "DELETE") s.delete(cleSursis(m));
  }));
  signaler("modifs");
  void flushModifs();
}

// Fiche à part : écrite par-dessus une correction en attente de la même tuile,
// elle la ferait perdre en cas d'annulation.
const cleSursis = (m: { visitId: string; cible: string }) => `${m.visitId}|${m.cible}|sursis`;

/** Suppression encore annulable, écrite TOUT DE SUITE : l'app fermée sans réseau
 *  pendant le délai d'annulation ne doit pas faire revenir la tuile.
 *  `enregistrerModif` la remplace, `annulerSuppression` l'efface. */
export async function poserSuppression(m: Omit<NouvelleModif, "methode" | "corps">, delaiMs: number): Promise<void> {
  await avecPlace(() => withStore(STORE_MODIFS, "readwrite", (s) => {
    s.put({
      ...m, methode: "DELETE", cle: cleSursis(m), ...signature(),
      rev: crypto.randomUUID(), majLe: Date.now(), pasAvant: Date.now() + delaiMs,
    } satisfies Modif);
  }));
  signaler("modifs");
}

export const annulerSuppression = (visitId: string, cible: string) => abandonnerModif(cleSursis({ visitId, cible }));

export async function listerModifs(visitId?: string): Promise<Modif[]> {
  const tout = await toutLire<Modif>(STORE_MODIFS);
  return tout.filter((m) => estAMoi(m) && (!visitId || m.visitId === visitId)).sort((a, b) => a.majLe - b.majLe);
}

export async function abandonnerModif(cle: string): Promise<void> {
  await withStore(STORE_MODIFS, "readwrite", (s) => { s.delete(cle); });
  signaler("modifs");
}

/** Change la ligne si elle n'a pas été remplacée depuis (`rev`). */
async function siInchangee(m: Modif, suite: (x: Modif) => Modif | null): Promise<void> {
  await avecPlace(() => dansTransaction([STORE_MODIFS], "readwrite", (tx) => {
    const s = tx.objectStore(STORE_MODIFS);
    const req = s.get(m.cle);
    req.onsuccess = () => {
      const x = req.result as Modif | undefined;
      if (!x || x.rev !== m.rev) return;
      const apres = suite(x);
      if (apres) s.put(apres);
      else s.delete(m.cle);
    };
    // Compteurs d'essais seulement : appareil plein, on s'en passe.
  })).catch((err) => { if (!estQuotaDepasse(err)) throw err; });
}

const attente = (n: number, base: number, max: number) => Math.min(max, base * 2 ** Math.max(0, n - 1));

async function envoyer(m: Modif): Promise<unknown> {
  const body = m.corps ? JSON.stringify(m.corps) : undefined;
  const res = await fetchAvecDelai(m.url, {
    method: m.methode,
    // Survit à la fermeture de la page — dans la limite de 64 ko que le
    // navigateur impose, au-delà de laquelle il refuserait d'envoyer.
    keepalive: (body?.length ?? 0) < 60_000,
    ...(body ? { headers: { "Content-Type": "application/json" }, body } : {}),
  }, 20_000);
  // Déjà supprimé, ou transcription d'un mémo qui n'existe plus : c'est fait.
  if (res.status === 404 && (m.methode === "DELETE" || m.attendre)) return null;
  return lireReponse(res, m.methode === "DELETE" ? "Suppression" : "Enregistrement");
}

let repasse: ReturnType<typeof setTimeout> | null = null;

/** Envoie ce qui attend. Ne sonde PAS le réseau d'abord : une modification part
 *  aussitôt quand tout va bien. */
export async function flushModifs({ force = false }: { force?: boolean } = {}): Promise<void> {
  const r = await sousVerrou("moodboard-modifs", () => tour(force)).catch(() => undefined);
  if (r === OCCUPE) {
    repasse ??= setTimeout(() => { repasse = null; void flushModifs(); }, 1_500);
  } else if (r === "encore") {
    void flushModifs();
  } else {
    // Suppression en sursis retrouvée après un rechargement : la renvoyer à terme.
    const fin = Math.min(...(await listerModifs().catch(() => [])).map((m) => (m.pasAvant ?? 0) > Date.now() ? m.pasAvant! : Infinity));
    if (fin < Infinity) repasse ??= setTimeout(() => { repasse = null; void flushModifs(); }, fin - Date.now() + 50);
  }
}

async function prochaine(vues: Set<string>, force: boolean, compte: string | null): Promise<Modif | undefined> {
  const modifs = (await listerModifs()).filter((m) => !compte || estA(m, compte));
  if (modifs.length === 0) return undefined;
  const fiches = modifs.some((m) => m.attendre)
    ? await toutLire<{ id: string; envoyeLe?: number }>(STORE_CAPTURES) : [];
  const enFile = new Set(fiches.filter((f) => !f.envoyeLe).map((f) => f.id));
  return modifs.find((m) =>
    !vues.has(m.rev) &&
    !(m.attendre && enFile.has(m.attendre)) &&
    !((m.pasAvant ?? 0) > Date.now()) &&
    (force || !m.nextAttemptAt || m.nextAttemptAt <= Date.now()));
}

async function tour(force: boolean): Promise<"fini" | "encore" | "arret"> {
  // Par RÉVISION : une version plus récente, écrite pendant l'envoi de la
  // précédente, repart dans la foulée.
  const vues = new Set<string>();
  let envoyees = 0;
  try {
    for (;;) {
      if (!(await prochaine(vues, force, null))) return "fini";
      const session = await compteVerifie();
      if (session.etat === "inconnue") return "arret";
      const m = await prochaine(vues, force, session.etat === "ok" ? session.id : null);
      if (!m) return "fini";
      vues.add(m.rev);
      try {
        if (session.etat === "aucune") throw new HttpError(MESSAGE_SESSION, 401);
        const reponse = await envoyer(m) as { journalLayout?: unknown } | null;
        await siInchangee(m, () => null);
        if (m.cible === DISPOSITION && Array.isArray(reponse?.journalLayout)
          // Rangé de nouveau pendant l'envoi : la nôtre est plus récente.
          && !(await listerModifs(m.visitId)).some((x) => x.cible === DISPOSITION)) {
          window.dispatchEvent(new CustomEvent(DISPOSITION_ENREGISTREE_EVENT, {
            detail: { visitId: m.visitId, layout: reponse.journalLayout },
          }));
        }
        envoyees++;
      } catch (err) {
        const lastError = err instanceof Error ? err.message.slice(0, 160) : String(err);
        if (err instanceof HttpError && err.status === 404) {
          // Supprimé depuis un autre appareil : plus rien à modifier. On le dit
          // une fois et on n'y revient pas.
          await siInchangee(m, () => null);
          window.dispatchEvent(new CustomEvent(MODIF_REFUSEE_EVENT, { detail: { visitId: m.visitId, cible: m.cible, message: lastError, disparue: true } }));
          continue;
        }
        if (estRefusDefinitif(err)) {
          await siInchangee(m, (x) => ({
            ...x, lastError, refus: (x.refus ?? 0) + 1,
            nextAttemptAt: Date.now() + attente((x.refus ?? 0) + 1, 60_000, 6 * 60 * 60_000),
          }));
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent(MODIF_REFUSEE_EVENT, { detail: { visitId: m.visitId, cible: m.cible, message: lastError } }));
          }
          continue;
        }
        const coupure = !(err instanceof HttpError);
        await siInchangee(m, (x) => ({
          ...x, echecs: (x.echecs ?? 0) + 1,
          lastError: coupure ? undefined : lastError,
          nextAttemptAt: coupure ? undefined : Date.now() + attente((x.echecs ?? 0) + 1, 10_000, 5 * 60_000),
        }));
        // Rien ne passera pour les autres non plus.
        if (estSessionExpiree(err) || (coupure && !(await serverReachable()))) return "arret";
      }
    }
  } finally {
    if (envoyees || vues.size) signaler("modifs");
  }
}

/**
 * Remet dans des tuiles venues du serveur (ou d'un instantané) ce que
 * l'utilisateur a changé et que le serveur ne sait pas encore. Pure.
 */
export function appliquerModifs(tuiles: readonly BentoTile[], modifs: readonly Modif[]): BentoTile[] {
  const supprimees = new Set(modifs.filter((m) => m.methode === "DELETE").map((m) => m.cible));
  const corps = new Map(modifs.filter((m) => m.methode === "PATCH").map((m) => [m.cible, m.corps ?? {}]));
  const parCle = new Map<string, BentoTile>();
  for (const t of tuiles) {
    const k = tileKey(t);
    if (supprimees.has(k)) continue;
    let c = corps.get(k);
    if (c && "transcript" in c && !c.wordTimings) c = { ...c, wordTimings: null };
    parCle.set(k, c ? { ...t, content: { ...t.content, ...c } as JournalTileContent } : t);
  }
  const { layout, separateursConnus } = (corps.get(DISPOSITION) ?? {}) as { layout?: JournalTile[]; separateursConnus?: string[] };
  if (!layout) return [...parCle.values()];
  const rangees = layout.flatMap((l): BentoTile[] => {
    const k = tileKey(l);
    const t = parCle.get(k);
    parCle.delete(k);
    if (t) return [{ ...l, content: l.type === "separator" ? { type: "separator", id: l.id, label: l.label ?? "" } : t.content }];
    // Un séparateur n'existe que dans la disposition : créé hors ligne, le
    // serveur ne le connaît pas.
    return l.type === "separator" ? [{ ...l, content: { type: "separator", id: l.id, label: l.label ?? "" } }] : [];
  });
  // Arrivées depuis. Un séparateur absent de la disposition a été supprimé —
  // sauf si elle dit ne pas le connaître : il vient d'un autre appareil.
  const reste = [...parCle.values()];
  const tout = insererToutes(rangees, reste.filter((t) => t.type !== "separator"));
  for (const sep of separateursConnus ? reste : []) {
    if (sep.type !== "separator" || separateursConnus!.includes(sep.id)) continue;
    // Devant la tuile qu'il introduisait, comme le fera le serveur.
    const suivantes = tuiles.slice(tuiles.findIndex((t) => t === sep || tileKey(t) === tileKey(sep)) + 1);
    const ou = suivantes.map((s) => tout.findIndex((t) => tileKey(t) === tileKey(s))).find((i) => i !== -1);
    tout.splice(ou ?? tout.length, 0, sep);
  }
  return tout;
}
