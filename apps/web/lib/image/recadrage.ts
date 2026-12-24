// Recadrage (perspective comprise) d'une image de la bibliothèque, toujours
// calculé depuis l'ORIGINAL : recadrer dix fois ne dégrade rien, et tout est
// réversible. Voir docs/capture-visite.md.

import sharp from "sharp";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { CADRE_PLEIN, cadreValide, dimensionsRedressees, redresserPixels } from "@/lib/capture/geometrie";
import type { Cadre } from "@/lib/capture/types";
import { extractColors } from "@/lib/image/colors";
import { ConflitImage, RefusImage } from "@/lib/image/erreurs";
import { envoyerFichiers, lignesCouleurs } from "@/lib/image/persistImport";
import { exigerPixelsRaisonnables, ouvrirBorne, processImage, processPixels, type ProcessedImage } from "@/lib/image/process";
import { ecrireMeta, lireAnnexes, lireRecadrage, type Annexe, type Recadrage } from "@/lib/image/metadonnees";
import { annulerEnvoi, clesCiteesParPlanches, supprimerObjets, supprimerOriginaux } from "@/lib/storage/nettoyage";
import { checkUploadAllowed } from "@/lib/storage/quota";
import { readFromR2, uploadToR2 } from "@/lib/storage/r2";

const MAX_DIM = 2400; // même plafond que l'original (lib/image/process.ts)
/** Pixels dépliés en mémoire pour le redressement : 24 M × 3 octets ≈ 72 Mo. */
export const MAX_PIXELS_BRUTS = 24_000_000;

/** null = image entière (cadre absent ou confondu avec les bords). */
export function normaliserCadre(cadre: Cadre | null | undefined): Cadre | null {
  if (!cadre) return null;
  const plein = cadre.every((p, i) => Math.abs(p.x - CADRE_PLEIN[i].x) < 0.002 && Math.abs(p.y - CADRE_PLEIN[i].y) < 0.002);
  return plein ? null : cadre;
}

/** Redresse le cadre et produit image + vignette + blurhash. */
export async function recadrerTampon(source: Buffer, cadre: Cadre): Promise<ProcessedImage> {
  await exigerPixelsRaisonnables(source);
  const m = await ouvrirBorne(source).metadata();
  const [w, h] = (m.orientation ?? 1) >= 5 ? [m.height!, m.width!] : [m.width!, m.height!];
  // Réduire AVANT de déplier les pixels : on ne garde que la définition utile
  // au résultat (le cadre sortira à MAX_DIM au plus), bornée en mémoire.
  const utile = dimensionsRedressees(cadre, w, h);
  const k = Math.min(1, MAX_DIM / Math.max(utile.width, utile.height), Math.sqrt(MAX_PIXELS_BRUTS / (w * h)));
  const { data, info } = await ouvrirBorne(source)
    .rotate() // le cadre a été posé sur l'image telle qu'AFFICHÉE (orientation EXIF appliquée)
    .resize(k < 1 ? Math.max(1, Math.round(w * k)) : undefined)
    .toColourspace("srgb")
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return processPixels(
    redresserPixels({ data, width: info.width, height: info.height, channels: 3 }, cadre, { maxDim: MAX_DIM }),
  );
}

const PRINCIPALE = [{ isMain: "desc" as const }, { order: "asc" as const }];

async function imagePrincipale(inspirationId: string, userId: string) {
  const image = await db.image.findFirst({
    where: { inspirationId, inspiration: { userId } },
    orderBy: PRINCIPALE,
  });
  if (!image) throw new RefusImage("Image introuvable", 404);
  if (image.isAnimated) throw new RefusImage("Une image animée (GIF) ne peut pas être recadrée.", 422);
  return image;
}

export async function etatRecadrage(inspirationId: string, userId: string) {
  const image = await imagePrincipale(inspirationId, userId);
  const r = lireRecadrage(image.exifData);
  return r
    ? { originalKey: r.originalKey, width: r.width, height: r.height, cadre: r.cadre }
    : { originalKey: image.storageKey, width: image.width, height: image.height, cadre: null };
}

/** Applique (ou retire : `null`) un recadrage. */
export async function recadrerInspiration(inspirationId: string, userId: string, demande: Cadre | null) {
  const image = await imagePrincipale(inspirationId, userId);
  const cadre = normaliserCadre(demande);
  if (cadre && !cadreValide(cadre)) {
    throw new RefusImage("Cadre impossible : les quatre coins doivent former un quadrilatère, sans se croiser.", 400);
  }
  const avant = lireRecadrage(image.exifData);
  const reponse = (i: { storageKey: string; thumbnailKey: string | null; width: number | null; height: number | null }) =>
    ({ storageKey: i.storageKey, thumbnailKey: i.thumbnailKey, width: i.width, height: i.height });
  if (!cadre && !avant) return reponse(image);

  const originalKey = avant?.originalKey ?? image.storageKey;
  const original = await readFromR2(originalKey);
  if (!original) throw new RefusImage("La photo d'origine n'est plus disponible.", 410);

  let processed: ProcessedImage;
  let dims: { width: number; height: number };
  if (cadre) {
    processed = await recadrerTampon(original, cadre);
    const m = await sharp(original).metadata();
    dims = { width: m.width!, height: m.height! };
  } else {
    // Retour à l'original : ses octets tels quels, sans nouvelle compression.
    const p = await processImage(original);
    const m = await sharp(original).metadata();
    dims = { width: m.width!, height: m.height! };
    processed = { ...p, original, size: original.length, ...dims };
  }

  const delta = processed.size + processed.thumbnail.length - (avant ? image.size : 0);
  const quota = await checkUploadAllowed(userId, Math.max(0, delta));
  if (delta > 0 && !quota.allowed) throw new RefusImage(quota.reason ?? "Quota dépassé", 413);

  // L'original d'une photo de la bibliothèque EST son ancien fichier : le
  // retour s'y rebranche. Celui d'une capture (originals/) est recopié sous
  // images/ — seul préfixe admis pour une couverture de visite.
  const rebranche = !cadre && originalKey.startsWith("images/");
  let cles: { storageKey: string; thumbnailKey: string };
  if (rebranche) {
    cles = { storageKey: originalKey, thumbnailKey: `thumbs/${randomUUID()}.webp` };
    await uploadToR2(cles.thumbnailKey, processed.thumbnail, "image/webp");
  } else {
    cles = await envoyerFichiers(processed);
  }

  try {
    const couleurs = await extractColors(processed.original).catch(() => []);
    const aSupprimer = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "images" WHERE "id" = ${image.id} FOR UPDATE`;
      const frais = await tx.image.findUnique({ where: { id: image.id } });
      if (!frais) throw new RefusImage("Image introuvable", 404);
      const recadrage = lireRecadrage(frais.exifData);
      if ((recadrage?.originalKey ?? frais.storageKey) !== originalKey) throw new ConflitImage();

      // Fichiers devenus inutiles — sauf ceux qu'une planche montre encore,
      // gardés en annexe : comptés dans le quota, supprimés avec l'image.
      const annexes = lireAnnexes(frais.exifData);
      const poidsVignette = frais.thumbnailSize - (recadrage?.originalSize ?? 0) - annexes.reduce((s, a) => s + a.size, 0);
      const remplaces: Annexe[] = [
        ...(recadrage ? [{ key: frais.storageKey, size: frais.size }] : []),
        ...(frais.thumbnailKey ? [{ key: frais.thumbnailKey, size: Math.max(0, poidsVignette) }] : []),
        ...annexes,
      ].filter((a) => a.key !== cles.storageKey && a.key !== originalKey);
      const citees = await clesCiteesParPlanches(tx, remplaces.map((a) => a.key));
      const gardees = remplaces.filter((a) => citees.has(a.key));

      const nouveau: Recadrage | null = cadre
        ? { originalKey, cadre, originalSize: recadrage?.originalSize || original.length, ...dims }
        : null;
      await tx.image.update({
        where: { id: image.id },
        data: {
          ...cles,
          filename: cles.storageKey.split("/").pop()!,
          mimeType: processed.mimeType,
          size: processed.size,
          thumbnailSize: processed.thumbnail.length + (nouveau?.originalSize ?? 0) + gardees.reduce((s, a) => s + a.size, 0),
          width: processed.width,
          height: processed.height,
          blurHash: processed.blurHash,
          exifData: ecrireMeta(frais.exifData, { recadrage: nouveau, annexes: gardees }),
        },
      });
      await tx.inspirationColor.deleteMany({ where: { inspirationId } });
      if (couleurs.length) {
        await tx.inspirationColor.createMany({ data: lignesCouleurs(couleurs).map((c) => ({ ...c, inspirationId })) });
      }
      // L'image a changé : l'analyse IA (mots-clés, ressemblance) est à refaire.
      await tx.inspiration.update({ where: { id: inspirationId }, data: { aiStatus: "PENDING" }, select: { id: true } });
      // Les couvertures désignent l'image par sa clé : elles suivent.
      await tx.visit.updateMany({ where: { coverKey: frais.storageKey }, data: { coverKey: cles.storageKey } });
      await tx.collection.updateMany({ where: { coverImageKey: frais.storageKey }, data: { coverImageKey: cles.storageKey } });
      return remplaces.filter((a) => !citees.has(a.key)).map((a) => a.key);
    }, { maxWait: 10_000, timeout: 20_000 });

    await supprimerObjets(aSupprimer);
    if (!cadre && !rebranche) await supprimerOriginaux([inspirationId]);
    return { ...cles, width: processed.width, height: processed.height };
  } catch (error) {
    await annulerEnvoi(rebranche ? [cles.thumbnailKey] : [cles.storageKey, cles.thumbnailKey]);
    throw error;
  }
}
