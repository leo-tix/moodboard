// Enregistrement d'une image importée (déjà décodée par processImage) :
// envoi R2 + inspiration + image + couleurs, avec nettoyage en cas d'échec.
//
// Pourquoi ce module : les routes d'import faisaient `inspiration.create`
// (status PROCESSING) EN PARALLÈLE des envois R2, puis enchaînaient image,
// couleurs, tags… sans filet. La moindre erreur après la création (R2 qui
// expire, contrainte DB, extraction de couleurs) laissait une inspiration
// bloquée en PROCESSING, sans image, visible dans la bibliothèque. Ici on
// envoie d'abord les fichiers, puis on écrit en base ; si quoi que ce soit
// échoue on supprime l'inspiration (cascade sur image/couleurs/tags) et les
// objets R2 déjà écrits.

import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { uploadToR2, deleteFromR2 } from "@/lib/storage/r2";
import { extractColors } from "@/lib/image/colors";
import { processImage, type ProcessedImage } from "@/lib/image/process";
import { checkImageFormat } from "@/lib/storage/quota";
import { sniffImageType } from "@/lib/image/remoteImage";

// Le sharp précompilé du projet décode l'AVIF mais PAS le HEIC (libheif livré
// sans décodeur HEVC, vérifié : sharp 0.33.5 / libheif 1.18.2). Les photos
// HEIC d'iPhone partagées telles quelles échouaient donc en « erreur de
// traitement » générique : on le dit clairement, avec la marche à suivre.
export const HEIC_MESSAGE =
  "Photo HEIC (iPhone) non prise en charge. Réglages → Appareil photo → Formats → « Le plus compatible », ou partage une capture d'écran.";

export class ImportDecodeError extends Error {}

/** Décode l'image reçue ; lève ImportDecodeError (message prêt pour l'UI, à renvoyer en 422). */
export async function decodeForImport(buffer: Buffer): Promise<ProcessedImage> {
  let processed: ProcessedImage;
  try {
    processed = await processImage(buffer);
  } catch {
    if (sniffImageType(buffer) === "image/heif") throw new ImportDecodeError(HEIC_MESSAGE);
    throw new ImportDecodeError("Image illisible ou format non pris en charge.");
  }
  // Contrôle qui fait autorité : le format réellement décodé (le type MIME
  // annoncé par le serveur distant n'est qu'un indice).
  if (!checkImageFormat(processed.sourceFormat)) {
    throw new ImportDecodeError(`Format d'image non pris en charge (${processed.sourceFormat}).`);
  }
  return processed;
}

export interface PersistImportInput {
  userId: string;
  processed: ProcessedImage;
  originalName?: string;
  inspiration: {
    title: string;
    author?: string;
    source?: string;
    sourceUrl?: string;
    description?: string;
    year?: number;
  };
  /** Étapes complémentaires (tags, catégories…) exécutées AVANT le passage en READY. */
  extra?: (inspirationId: string) => Promise<void>;
}

export interface PersistImportResult {
  inspirationId: string;
  storageKey: string;
  thumbnailKey: string;
}

export async function persistImportedImage(input: PersistImportInput): Promise<PersistImportResult> {
  const { userId, processed } = input;
  const uuid = randomUUID();
  const storageKey = `images/${uuid}.webp`;
  const thumbnailKey = `thumbs/${uuid}.webp`;
  let inspirationId: string | null = null;

  try {
    await Promise.all([
      uploadToR2(storageKey, processed.original, "image/webp"),
      uploadToR2(thumbnailKey, processed.thumbnail, "image/webp"),
    ]);

    const inspiration = await db.inspiration.create({
      data: {
        userId,
        title: input.inspiration.title,
        author: input.inspiration.author || undefined,
        source: input.inspiration.source || undefined,
        sourceUrl: input.inspiration.sourceUrl || undefined,
        description: input.inspiration.description || undefined,
        year: input.inspiration.year ?? undefined,
        status: "PROCESSING",
        mediaType: "IMAGE",
      },
    });
    inspirationId = inspiration.id;

    // Couleurs : purement décoratives — un échec ne doit pas faire perdre l'import.
    const colors = await extractColors(processed.original).catch(() => []);

    await db.image.create({
      data: {
        inspirationId,
        filename: `${uuid}.webp`,
        originalName: input.originalName || `import-${uuid}.webp`,
        mimeType: processed.mimeType,
        size: processed.size,
        thumbnailSize: processed.thumbnail.length,
        width: processed.width,
        height: processed.height,
        storageKey,
        thumbnailKey,
        blurHash: processed.blurHash,
        isMain: true,
        isAnimated: processed.isAnimated,
      },
    });

    if (colors.length > 0) {
      await db.inspirationColor.createMany({
        data: colors.map((c, i) => ({
          inspirationId: inspirationId!,
          hex: c.hex, r: c.r, g: c.g, b: c.b,
          percentage: c.percentage, order: i,
        })),
      });
    }

    if (input.extra) await input.extra(inspirationId);

    await db.inspiration.update({ where: { id: inspirationId }, data: { status: "READY" } });
    return { inspirationId, storageKey, thumbnailKey };
  } catch (error) {
    // Nettoyage best-effort : on ne masque jamais l'erreur d'origine.
    if (inspirationId) {
      await db.inspiration.delete({ where: { id: inspirationId } }).catch(() => {});
    }
    await Promise.all([
      deleteFromR2(storageKey).catch(() => {}),
      deleteFromR2(thumbnailKey).catch(() => {}),
    ]);
    throw error;
  }
}
