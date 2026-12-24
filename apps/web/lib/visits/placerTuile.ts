// Place des tuiles dans le carnet : à l'instant de la PRISE, pas de l'arrivée.
//
// Les captures partent d'un téléphone au réseau capricieux : elles arrivent
// dans le désordre, parfois à plusieurs, et pendant que l'utilisateur réorganise
// sa grille. Deux garanties ici :
//  · la disposition n'est jamais lue puis réécrite sans verrou de ligne — sinon
//    deux insertions simultanées s'effaçaient l'une l'autre ;
//  · une sauvegarde du client (qui remplace TOUTE la disposition) ne fait pas
//    disparaître une tuile arrivée entre-temps.

import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { DEFAULT_SPAN, type JournalTile } from "@/lib/visits/bentoSpans";

type Tx = Prisma.TransactionClient;

const cle = (t: { type: string; id: string }) => `${t.type}:${t.id}`;

// ── Règles pures (testées dans tests/serveur) ────────────────────────────────

/** Insère AVANT la première tuile prise plus tard, sinon à la fin. Déjà
 *  présente → inchangée : l'utilisateur a pu la déplacer ou la reformater. */
export function insererParPrise(layout: JournalTile[], tuile: JournalTile): JournalTile[] {
  if (layout.some((t) => cle(t) === cle(tuile))) return layout;
  const prise = tuile.prisLe;
  const i = prise === undefined ? -1 : layout.findIndex((t) => t.prisLe !== undefined && t.prisLe > prise);
  return i === -1 ? [...layout, tuile] : [...layout.slice(0, i), tuile, ...layout.slice(i)];
}

/**
 * Disposition envoyée par le client, complétée de ce qu'il ne connaissait pas :
 *  · champs gérés par le serveur (`prisLe`, `cartel`) absents de son envoi ;
 *  · capture convertie (photo ↔ texte) pendant qu'il avait l'ancien type sous
 *    les yeux : remplacée EN PLACE, là où il l'a posée ;
 *  · tuiles à `prisLe` arrivées entre-temps, si leur contenu existe toujours
 *    (`existe`) — une tuile retirée parce que supprimée ne revient pas.
 */
export function fusionnerDisposition(
  recue: JournalTile[],
  enBase: JournalTile[],
  existe: (t: JournalTile) => boolean,
): JournalTile[] {
  const base = new Map(enBase.map((t) => [cle(t), t]));
  const recues = new Set(recue.map(cle));
  const inconnues = enBase.filter((t) => t.prisLe !== undefined && !recues.has(cle(t)) && existe(t));

  let out = recue.map((t): JournalTile => {
    const connue = base.get(cle(t));
    if (connue) {
      return {
        ...t,
        ...(t.prisLe === undefined && connue.prisLe !== undefined ? { prisLe: connue.prisLe } : {}),
        ...(connue.cartel ? { cartel: connue.cartel } : {}),
      };
    }
    const i = inconnues.findIndex((n) => n.id === t.id);
    return i === -1 ? t : inconnues.splice(i, 1)[0];
  });
  for (const t of inconnues.sort((a, b) => a.prisLe! - b.prisLe!)) out = insererParPrise(out, t);
  return out;
}

// ── Base de données ──────────────────────────────────────────────────────────

/** Une visite supprimée entre la vérification des droits et l'écriture. */
export class VisiteIntrouvable extends Error {
  constructor() { super("Visite introuvable"); }
}

/**
 * Transaction avec la ligne de la visite VERROUILLÉE : tout ce qui touche à sa
 * disposition s'y exécute à la queue leu leu. `NO KEY UPDATE` et non `UPDATE` :
 * même exclusion entre nous, mais sans bloquer les insertions ordinaires
 * (notes, mémos…) dont la clé étrangère prend un verrou partagé sur la visite.
 */
export async function sousVerrouVisite<T>(
  visitId: string,
  fn: (tx: Tx, layout: JournalTile[]) => Promise<T>,
): Promise<T> {
  return db.$transaction(
    async (tx) => {
      const lignes = await tx.$queryRaw<{ journalLayout: unknown }[]>`
        SELECT "journalLayout" FROM "visits" WHERE "id" = ${visitId} FOR NO KEY UPDATE`;
      if (lignes.length === 0) throw new VisiteIntrouvable();
      const l = lignes[0].journalLayout;
      return fn(tx, Array.isArray(l) ? (l as JournalTile[]) : []);
    },
    // Une rafale de captures attend son tour sur ce verrou : les 5 s par défaut
    // de Prisma faisaient échouer les dernières.
    { maxWait: 10_000, timeout: 20_000 },
  );
}

export async function ecrireDisposition(tx: Tx, visitId: string, layout: JournalTile[]): Promise<void> {
  await tx.visit.update({
    where: { id: visitId },
    data: { journalLayout: layout as unknown as Prisma.InputJsonValue },
    select: { id: true },
  });
}

/** Insère une tuile à sa place chronologique et renvoie sa version enregistrée. */
export async function placerTuile(tx: Tx, visitId: string, layout: JournalTile[], tuile: JournalTile): Promise<JournalTile> {
  const suivant = insererParPrise(layout, tuile);
  if (suivant !== layout) await ecrireDisposition(tx, visitId, suivant);
  return suivant.find((t) => cle(t) === cle(tuile))!;
}

/** Parmi ces tuiles, celles dont le contenu existe encore dans la visite. Un
 *  séparateur n'a pas de contenu hors de la disposition : l'en retirer, c'est
 *  le supprimer. */
export async function tuilesAvecContenu(tx: Tx, visitId: string, tuiles: JournalTile[]): Promise<Set<string>> {
  const parType = new Map<string, string[]>();
  for (const t of tuiles) parType.set(t.type, [...(parType.get(t.type) ?? []), t.id]);
  const vivantes = new Set<string>();
  for (const [type, ids] of parType) {
    const q = { where: { visitId, id: { in: ids } }, select: { id: true } } as const;
    const lignes: { id: string }[] =
      type === "image" ? await tx.inspiration.findMany(q)
      : type === "note" ? await tx.visitNote.findMany(q)
      : type === "audio" ? await tx.visitAudio.findMany(q)
      : type === "embed" ? await tx.visitEmbed.findMany(q)
      : type === "map" ? await tx.visitMapBlock.findMany(q)
      : type === "cartel" ? await tx.visitCartel.findMany(q)
      : type === "palette" ? await tx.visitPalette.findMany(q)
      : type === "ticket" ? await tx.visitTicket.findMany(q)
      : type === "sketch" ? await tx.visitSketch.findMany(q)
      : type === "highlight" ? await tx.visitHighlight.findMany(q)
      : type === "checklist" ? await tx.visitChecklist.findMany(q)
      : type === "timeline" ? await tx.visitTimeline.findMany(q)
      : [];
    for (const l of lignes) vivantes.add(`${type}:${l.id}`);
  }
  return vivantes;
}

/** Sauvegarde de la disposition par le client, sans perdre les nouveautés. */
export async function enregistrerDisposition(visitId: string, recue: JournalTile[]): Promise<JournalTile[]> {
  return sousVerrouVisite(visitId, async (tx, enBase) => {
    const recues = new Set(recue.map(cle));
    const candidates = enBase.filter((t) => t.prisLe !== undefined && !recues.has(cle(t)));
    const vivantes = candidates.length ? await tuilesAvecContenu(tx, visitId, candidates) : new Set<string>();
    const layout = fusionnerDisposition(recue, enBase, (t) => vivantes.has(cle(t)));
    await ecrireDisposition(tx, visitId, layout);
    return layout;
  });
}

/** Instant de prise exploitable : une horloge folle (absente, en 1970, dans le
 *  futur) ne doit ni perdre la capture ni l'épingler à jamais en fin de carnet. */
export function normaliserPrise(v: unknown): number {
  const n = typeof v === "string" && v.trim() ? Number(v) : typeof v === "number" ? v : NaN;
  const maintenant = Date.now();
  if (!Number.isFinite(n) || n < Date.UTC(2000, 0, 1) || n > maintenant + 24 * 3600_000) return maintenant;
  return Math.round(n);
}

export function tuileParDefaut(type: "image" | "note" | "audio", id: string, prisLe?: number, cartel?: JournalTile["cartel"]): JournalTile {
  const { w, h } = DEFAULT_SPAN[type];
  return { type, id, w, h, ...(prisLe !== undefined ? { prisLe } : {}), ...(cartel ? { cartel } : {}) };
}
