// Le cartel photographié juste après une œuvre dit son titre, son auteur, son
// année : on les reporte sur la photo. Règle prudente (docs/capture-visite.md) :
// voisins IMMÉDIATS, trois minutes au plus, et seulement une photo que personne
// n'a encore légendée.
//
// Les envois arrivant dans le désordre, la règle est appliquée des deux côtés :
// à l'arrivée du cartel, et à l'arrivée d'une photo que son cartel a devancée
// — auquel cas la photo d'avant, légendée à tort, retrouve son titre.

import type { Prisma } from "@prisma/client";
import { ecrireMeta, lireCapture } from "@/lib/image/metadonnees";
import type { JournalTile } from "@/lib/visits/bentoSpans";

type Tx = Prisma.TransactionClient;
type Cartel = NonNullable<JournalTile["cartel"]>;

const FENETRE_MS = 3 * 60_000;

/** Ce que les champs lus sur un cartel disent de l'œuvre, borné aux colonnes
 *  d'une inspiration. Rien d'exploitable → undefined. */
export function legendeDepuisChamps(champs: unknown): Cartel | undefined {
  if (!champs || typeof champs !== "object") return undefined;
  const c = champs as Record<string, unknown>;
  const texte = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 255) : undefined);
  // Date libre (« v. 1890 », « 1503-1519 ») → première année plausible.
  const an = texte(c.dateText)?.match(/(?<!\d)(1\d{3}|20\d{2})(?!\d)/)?.[1];
  const annee = an && Number(an) <= new Date().getFullYear() + 1 ? Number(an) : undefined;
  const titre = texte(c.artworkTitle), auteur = texte(c.artist);
  if (!titre && !auteur) return undefined; // une date seule ne légende rien
  return { ...(titre ? { titre } : {}), ...(auteur ? { auteur } : {}), ...(annee ? { annee } : {}) };
}

interface Voisin { id: string; type: "image" | "note"; le: number }

/** Captures (photos de l'auteur, textes) prises dans l'intervalle, triées. */
async function capturesEntre(tx: Tx, visitId: string, userId: string, de: number, a: number): Promise<Voisin[]> {
  const where = { visitId, id: { startsWith: "cap_" }, createdAt: { gte: new Date(de), lte: new Date(a) } };
  const select = { id: true, createdAt: true } as const;
  const images = await tx.inspiration.findMany({ where: { ...where, userId }, select });
  const notes = await tx.visitNote.findMany({ where, select });
  return [
    ...images.map((i): Voisin => ({ id: i.id, type: "image", le: i.createdAt.getTime() })),
    ...notes.map((n): Voisin => ({ id: n.id, type: "note", le: n.createdAt.getTime() })),
  ].sort((x, y) => x.le - y.le);
}

async function lireImage(tx: Tx, id: string) {
  return tx.inspiration.findUnique({
    where: { id },
    select: { title: true, author: true, year: true, images: { select: { id: true, exifData: true }, orderBy: [{ isMain: "desc" }, { order: "asc" }], take: 1 } },
  });
}

async function legender(tx: Tx, visitId: string, imageId: string, noteId: string, c: Cartel): Promise<void> {
  const insp = await lireImage(tx, imageId);
  const img = insp?.images[0];
  if (!insp || !img || insp.author || insp.year !== null) return;
  // « Titre par défaut » = le nom de la visite, posé à la capture.
  const v = await tx.visit.findUnique({ where: { id: visitId }, select: { exhibition: true, place: true } });
  const plat = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();
  if (![plat(v?.exhibition), plat(v?.place), "", "photo"].includes(plat(insp.title))) return;
  await tx.inspiration.update({
    where: { id: imageId },
    data: { title: c.titre ?? insp.title, author: c.auteur, year: c.annee },
  });
  await tx.image.update({
    where: { id: img.id },
    data: { exifData: ecrireMeta(img.exifData, { capture: { ...lireCapture(img.exifData), enrichi: { par: noteId, titre: insp.title } } }) },
  });
}

/** Retire la légende posée par ce cartel — champ par champ, et seulement ce que
 *  l'utilisateur n'a pas retouché depuis. */
async function delegender(tx: Tx, imageId: string, noteId: string, c: Cartel): Promise<void> {
  const insp = await lireImage(tx, imageId);
  const img = insp?.images[0];
  const memo = lireCapture(img?.exifData);
  if (!insp || !img || memo.enrichi?.par !== noteId) return;
  await tx.inspiration.update({
    where: { id: imageId },
    data: {
      ...(c.titre && insp.title === c.titre ? { title: memo.enrichi.titre } : {}),
      ...(c.auteur && insp.author === c.auteur ? { author: null } : {}),
      ...(c.annee && insp.year === c.annee ? { year: null } : {}),
    },
  });
  await tx.image.update({
    where: { id: img.id },
    data: { exifData: ecrireMeta(img.exifData, { capture: { ...memo, enrichi: undefined } }) },
  });
}

export async function enrichirVoisinage(
  tx: Tx,
  { visitId, userId }: { visitId: string; userId: string },
  arrivee: { type: "image" | "note"; id: string; prisLe: number; cartel?: Cartel },
  layout: JournalTile[],
): Promise<void> {
  if (arrivee.type === "note") {
    if (!arrivee.cartel) return;
    const avant = (await capturesEntre(tx, visitId, userId, arrivee.prisLe - FENETRE_MS, arrivee.prisLe)).filter((v) => v.id !== arrivee.id);
    const voisin = avant.at(-1);
    if (voisin?.type === "image") await legender(tx, visitId, voisin.id, arrivee.id, arrivee.cartel);
    return;
  }

  // Photo arrivée après son cartel ?
  const apres = (await capturesEntre(tx, visitId, userId, arrivee.prisLe, arrivee.prisLe + FENETRE_MS)).filter((v) => v.id !== arrivee.id);
  const suivant = apres[0];
  if (suivant?.type !== "note") return;
  const cartel = layout.find((t) => t.type === "note" && t.id === suivant.id)?.cartel;
  if (!cartel) return;
  for (const v of await capturesEntre(tx, visitId, userId, suivant.le - FENETRE_MS, arrivee.prisLe)) {
    if (v.type === "image" && v.id !== arrivee.id) await delegender(tx, v.id, suivant.id, cartel);
  }
  await legender(tx, visitId, arrivee.id, suivant.id, cartel);
}
