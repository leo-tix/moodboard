import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getAuthUserId } from "@/lib/auth/withToken";
import { checkUploadAllowed, QUOTA } from "@/lib/storage/quota";
import { fetchRemoteImage, expandImageCandidates, RemoteImageError } from "@/lib/image/remoteImage";
import { decodeForImport, persistImportedImage, ImportDecodeError } from "@/lib/image/persistImport";
import { fetchLinkPreview } from "@/lib/visits/linkPreviewFetch";

// Téléchargement distant + décodage sharp + éventuel détour par l'og:image
// d'une page : le délai par défaut coupait les grosses images en plein vol.
export const maxDuration = 60;

function refererFor(imageUrl: string): string {
  if (imageUrl.includes("cdninstagram.com") || imageUrl.includes("fbcdn.net"))
    return "https://www.instagram.com/";
  if (imageUrl.includes("pinimg.com"))
    return "https://www.pinterest.com/";
  try {
    const u = new URL(imageUrl);
    return u.origin + "/";
  } catch {
    return "";
  }
}

export async function POST(req: NextRequest) {
  const userId = await getAuthUserId(req);
  if (!userId) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const body = await req.json() as {
    imageUrl: string;
    title?: string;
    author?: string;
    sourceUrl?: string;
    description?: string;
    year?: string;
    tags?: string[];
    categories?: { categoryId: string; subcategoryId: string | null }[];
  };

  const { imageUrl, title, author, sourceUrl, description, year, tags, categories } = body;

  if (!imageUrl || typeof imageUrl !== "string") {
    return NextResponse.json({ error: "imageUrl manquant" }, { status: 400 });
  }

  // Validate it looks like an image URL (basic check)
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(imageUrl);
    if (!["http:", "https:"].includes(parsedUrl.protocol)) throw new Error();
  } catch {
    return NextResponse.json({ error: "URL invalide" }, { status: 400 });
  }

  // ── Téléchargement ────────────────────────────────────────────────────────
  // fetchRemoteImage passe par safeFetch : l'URL vient du client (extension
  // Chrome / bookmarklet / partage), elle ne doit pas pouvoir viser le réseau
  // interne de l'hébergeur. Plafond BRUT = 50 Mo (MAX_UPLOAD_SIZE_BYTES), le
  // plafond de stockage s'applique plus bas, après recompression.
  let imageBuffer: Buffer;
  let ogTitle = "";
  try {
    try {
      ({ buffer: imageBuffer } = await fetchRemoteImage(expandImageCandidates(imageUrl), {
        referer: refererFor(imageUrl),
      }));
    } catch (e) {
      // Lien de PAGE (partage mobile, bookmarklet sur un article…) au lieu
      // d'un lien d'image : on prend l'image de partage déclarée par la page.
      if (!(e instanceof RemoteImageError) || !e.sawHtml) throw e;
      const preview = await fetchLinkPreview(imageUrl);
      if (!preview.image) {
        throw new RemoteImageError("Aucune image trouvée sur cette page", "html");
      }
      ogTitle = preview.title ?? "";
      ({ buffer: imageBuffer } = await fetchRemoteImage([preview.image], {
        referer: refererFor(imageUrl),
      }));
    }
  } catch (e) {
    const err = e as RemoteImageError;
    return NextResponse.json(
      { error: `Impossible de télécharger l'image : ${err.message}` },
      { status: err.kind === "too_large" ? 413 : 422 }
    );
  }

  // Contrôle d'entrée (quota global / ops) avec le plafond BRUT.
  const quotaCheck = await checkUploadAllowed(userId, imageBuffer.byteLength, QUOTA.MAX_UPLOAD_SIZE_BYTES);
  if (!quotaCheck.allowed) {
    return NextResponse.json({ error: quotaCheck.reason }, { status: 413 });
  }

  // ── Décodage : un échec ici est une image illisible, pas une panne serveur.
  let processed;
  try {
    processed = await decodeForImport(imageBuffer);
  } catch (e) {
    const message = e instanceof ImportDecodeError ? e.message : "Image illisible";
    return NextResponse.json({ error: message }, { status: 422 });
  }

  // Vrai contrôle de quota : taille réelle après compression.
  const finalCheck = await checkUploadAllowed(userId, processed.size);
  if (!finalCheck.allowed) {
    return NextResponse.json({ error: finalCheck.reason }, { status: 413 });
  }

  try {
    const defaultTitle = title?.trim() || ogTitle.trim() || parsedUrl.hostname;

    const saved = await persistImportedImage({
      userId,
      processed,
      inspiration: {
        title: defaultTitle,
        author: author?.trim() || undefined,
        description: description?.trim() || undefined,
        year: year?.trim() ? parseInt(year.trim(), 10) || undefined : undefined,
        sourceUrl: sourceUrl?.trim() || imageUrl,
      },
      // Tags et catégories DANS la transaction logique : s'ils échouent,
      // l'inspiration est supprimée plutôt que laissée en PROCESSING.
      extra: async (inspirationId) => {
        // Dédoublonnés : un tag répété violait l'unicité inspirationTag et,
        // désormais, annulerait tout l'import.
        const tagNames = Array.isArray(tags)
          ? [...new Set(tags.map((t) => String(t).trim()).filter(Boolean))]
          : [];
        if (tagNames.length > 0) {
          for (const name of tagNames) {
            const tag = await db.tag.upsert({
              where: { userId_name: { userId, name } },
              update: {},
              create: { userId, name, slug: name.toLowerCase().replace(/\s+/g, "-") },
            });
            await db.inspirationTag.create({
              data: { inspirationId, tagId: tag.id },
            });
          }
        }
        if (categories && categories.length > 0) {
          await db.inspirationCategory.createMany({
            data: categories.map((c) => ({
              inspirationId,
              categoryId: c.categoryId,
              subcategoryId: c.subcategoryId ?? null,
            })),
            skipDuplicates: true,
          });
        }
      },
    });

    return NextResponse.json({
      success: true,
      inspirationId: saved.inspirationId,
      storageKey: saved.storageKey,
      thumbnailKey: saved.thumbnailKey,
      width: processed.width,
      height: processed.height,
      title: defaultTitle,
    });
  } catch (error) {
    console.error("[IMPORT DIRECT ERROR]", error);
    return NextResponse.json({ error: "Erreur lors de l'enregistrement" }, { status: 500 });
  }
}
