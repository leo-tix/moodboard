// Suppression des fichiers R2 — UN seul endroit qui sait tout ce qu'une ligne
// possède. Depuis le recadrage, une image ne se réduit plus à deux clés
// (image + vignette) : elle garde aussi son original, et parfois une ancienne
// version encore affichée sur une planche. Chaque route de suppression listait
// ses clés à la main ; la première oubliée laissait des orphelins payants.
//
// Toujours APRÈS la suppression en base : un échec R2 laisse au pire un
// orphelin, jamais une ligne qui pointe sur un fichier disparu.

import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { deleteFromR2 } from "@/lib/storage/r2";
import { lireAnnexes, lireRecadrage } from "@/lib/image/metadonnees";
import { cleOriginalCapture, estContenuCapture } from "@/lib/capture/types";

/** Colonnes d'Image à sélectionner pour pouvoir supprimer ses fichiers. */
export const SELECT_FICHIERS = { storageKey: true, thumbnailKey: true, exifData: true } as const;
export interface FichiersImage { storageKey: string; thumbnailKey: string | null; exifData?: unknown }

/** Best effort : ne lève jamais. */
export async function supprimerObjets(cles: Iterable<string | null | undefined>): Promise<void> {
  const uniques = new Set([...cles].filter((k): k is string => !!k));
  await Promise.allSettled([...uniques].map((k) => deleteFromR2(k)));
}

/** Toutes les clés R2 possédées par une image. */
export function clesImage(img: FichiersImage): string[] {
  const cles = [img.storageKey, img.thumbnailKey, lireRecadrage(img.exifData)?.originalKey, ...lireAnnexes(img.exifData).map((a) => a.key)];
  return [...new Set(cles.filter((k): k is string => !!k))];
}

/** Fichiers d'images dont les lignes viennent d'être supprimées. */
export async function supprimerFichiersImages(images: FichiersImage[]): Promise<number> {
  const cles = images.flatMap(clesImage);
  // La photo d'origine d'une capture peut servir AUSSI à la note qui en a été
  // lue (conversion photo ↔ texte) : partagée, elle passe par son propre contrôle.
  const originaux = cles.filter((k) => idDepuisOriginal(k));
  await Promise.all([
    supprimerObjets(cles.filter((k) => !idDepuisOriginal(k))),
    supprimerOriginaux(originaux.map((k) => idDepuisOriginal(k)!)),
  ]);
  return cles.length;
}

/** `originals/cap_<uuid>.webp` → `cap_<uuid>` */
const idDepuisOriginal = (cle: string) => /^originals\/(cap_.+)\.webp$/.exec(cle)?.[1] ?? null;
export const cleOriginal = (id: string) => cleOriginalCapture(id.replace(/^cap_/, ""));

/** Photos d'origine de contenus supprimés (ids `cap_…` ; les autres sont
 *  ignorés). Conservées si une note ou une image s'en sert encore. */
export async function supprimerOriginaux(ids: string[]): Promise<void> {
  const caps = [...new Set(ids.filter(estContenuCapture))];
  if (caps.length === 0) return;
  try {
    const [notes, images] = await Promise.all([
      db.visitNote.findMany({ where: { id: { in: caps } }, select: { id: true } }),
      db.image.findMany({ where: { inspirationId: { in: caps } }, select: { inspirationId: true, storageKey: true, exifData: true } }),
    ]);
    const utilises = new Set(notes.map((n) => n.id));
    for (const i of images) {
      const cle = cleOriginal(i.inspirationId);
      if (i.storageKey === cle || lireRecadrage(i.exifData)?.originalKey === cle) utilises.add(i.inspirationId);
    }
    await supprimerObjets(caps.filter((id) => !utilises.has(id)).map(cleOriginal));
  } catch (error) {
    // Contrôle impossible → on garde : un orphelin vaut mieux qu'un original perdu.
    console.error("[ORIGINAUX] nettoyage reporté", error);
  }
}

/**
 * Fichiers envoyés pour une image dont l'écriture en base a ÉCHOUÉ. Une coupure
 * au moment du commit peut le faire échouer côté client alors qu'il a réussi :
 * on vérifie donc que personne ne les référence avant de supprimer.
 */
export async function annulerEnvoi(cles: string[]): Promise<void> {
  try {
    const ecrite = await db.image.findFirst({
      where: { OR: [{ storageKey: { in: cles } }, { thumbnailKey: { in: cles } }] },
      select: { id: true },
    });
    if (ecrite) return;
  } catch {
    return;
  }
  await supprimerObjets(cles);
}

/** Parmi ces clés, celles qu'une planche affiche encore. Les planches recopient
 *  storageKey/thumbnailKey dans leur contenu (canvasData) : supprimer l'ancien
 *  fichier y laisserait une image cassée. */
export async function clesCiteesParPlanches(client: Prisma.TransactionClient, cles: string[]): Promise<Set<string>> {
  const citees = new Set<string>();
  for (const cle of new Set(cles)) {
    const r = await client.$queryRaw<{ n: number }[]>`
      SELECT 1 AS n FROM "moodboards" WHERE position(${cle} IN "canvasData"::text) > 0 LIMIT 1`;
    if (r.length > 0) citees.add(cle);
  }
  return citees;
}
