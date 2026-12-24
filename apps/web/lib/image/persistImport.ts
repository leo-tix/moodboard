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
//
// Utilisé par l'envoi de fichier (/api/upload/image), les imports par lien et
// partage, et — pour ses briques — la capture de visite (lib/visits/captures.ts).

import { randomUUID } from "crypto";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { uploadToR2 } from "@/lib/storage/r2";
import { annulerEnvoi, supprimerObjets } from "@/lib/storage/nettoyage";
import { extractColors, type DominantColor } from "@/lib/image/colors";
import { ImportDecodeError } from "@/lib/image/erreurs";
import { processImage, type ProcessedImage } from "@/lib/image/process";
import { checkImageFormat } from "@/lib/storage/quota";
import { sniffImageType } from "@/lib/image/remoteImage";

// Le sharp précompilé du projet décode l'AVIF mais PAS le HEIC (libheif livré
// sans décodeur HEVC, vérifié : sharp 0.33.5 / libheif 1.18.2). Les photos
// HEIC d'iPhone partagées telles quelles échouaient donc en « erreur de
// traitement » générique : on le dit clairement, avec la marche à suivre.
export const HEIC_MESSAGE =
  "Photo HEIC (iPhone) non prise en charge. Réglages → Appareil photo → Formats → « Le plus compatible », ou partage une capture d'écran.";

export { ImportDecodeError };

/** Décode l'image reçue ; lève ImportDecodeError (message prêt pour l'UI, à renvoyer en 422). */
export async function decodeForImport(buffer: Buffer): Promise<ProcessedImage> {
  let processed: ProcessedImage;
  try {
    processed = await processImage(buffer);
  } catch (error) {
    if (error instanceof ImportDecodeError) throw error; // motif précis (trop de pixels)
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

/** Bloc `images` + `colorPalette` d'une création d'inspiration : UNE seule
 *  écriture atomique, donc jamais d'inspiration sans son image. */
export function donneesImage(o: {
  processed: ProcessedImage;
  couleurs: DominantColor[];
  storageKey: string;
  thumbnailKey: string;
  originalName: string;
  exifData?: Prisma.InputJsonValue;
  /** Octets conservés en plus de l'image et de sa vignette (original). */
  poidsAnnexe?: number;
}) {
  const { processed } = o;
  return {
    images: {
      create: {
        filename: o.storageKey.split("/").pop()!,
        originalName: o.originalName,
        mimeType: processed.mimeType,
        size: processed.size,
        thumbnailSize: processed.thumbnail.length + (o.poidsAnnexe ?? 0),
        width: processed.width,
        height: processed.height,
        storageKey: o.storageKey,
        thumbnailKey: o.thumbnailKey,
        blurHash: processed.blurHash,
        isMain: true,
        isAnimated: processed.isAnimated,
        exifData: o.exifData,
      },
    },
    colorPalette: { create: lignesCouleurs(o.couleurs) },
  } satisfies Prisma.InspirationUpdateInput;
}

export const lignesCouleurs = (couleurs: DominantColor[]) =>
  couleurs.map((c, i) => ({ hex: c.hex, r: c.r, g: c.g, b: c.b, percentage: c.percentage, order: i }));

/** Envoie image + vignette sous des clés NEUVES (le CDN garde les anciennes en
 *  cache : on ne réécrit jamais une clé existante). Tout ou rien. */
export async function envoyerFichiers(processed: ProcessedImage): Promise<{ storageKey: string; thumbnailKey: string }> {
  const uuid = randomUUID();
  const cles = { storageKey: `images/${uuid}.webp`, thumbnailKey: `thumbs/${uuid}.webp` };
  const envois = await Promise.allSettled([
    uploadToR2(cles.storageKey, processed.original, "image/webp"),
    uploadToR2(cles.thumbnailKey, processed.thumbnail, "image/webp"),
  ]);
  const echec = envois.find((e): e is PromiseRejectedResult => e.status === "rejected");
  if (echec) {
    // Envois TERMINÉS avant le ménage : sinon une vignette encore en vol
    // atterrirait après la suppression et resterait orpheline.
    await supprimerObjets([cles.storageKey, cles.thumbnailKey]);
    throw echec.reason;
  }
  return cles;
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
  const cles = await envoyerFichiers(processed);
  let inspirationId: string | null = null;

  try {
    // Couleurs : purement décoratives — un échec ne doit pas faire perdre l'import.
    const couleurs = await extractColors(processed.original).catch(() => []);

    const inspiration = await db.inspiration.create({
      data: {
        userId,
        title: input.inspiration.title,
        author: input.inspiration.author || undefined,
        source: input.inspiration.source || undefined,
        sourceUrl: input.inspiration.sourceUrl || undefined,
        description: input.inspiration.description || undefined,
        year: input.inspiration.year ?? undefined,
        status: input.extra ? "PROCESSING" : "READY",
        mediaType: "IMAGE",
        ...donneesImage({
          processed,
          couleurs,
          ...cles,
          originalName: input.originalName || `import-${cles.storageKey.split("/").pop()}`,
        }),
      },
      select: { id: true },
    });
    inspirationId = inspiration.id;

    if (input.extra) {
      await input.extra(inspirationId);
      await db.inspiration.update({ where: { id: inspirationId }, data: { status: "READY" } });
    }
    return { inspirationId, ...cles };
  } catch (error) {
    // Nettoyage best-effort : on ne masque jamais l'erreur d'origine.
    if (inspirationId) {
      await db.inspiration.delete({ where: { id: inspirationId } }).catch(() => {});
    }
    await annulerEnvoi([cles.storageKey, cles.thumbnailKey]);
    throw error;
  }
}
