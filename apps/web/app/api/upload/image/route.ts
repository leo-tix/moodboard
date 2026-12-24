import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { ImportDecodeError } from "@/lib/image/erreurs";
import { processImage } from "@/lib/image/process";
import { persistImportedImage } from "@/lib/image/persistImport";
import { checkUploadAllowed, checkMimeType, checkImageFormat, QUOTA } from "@/lib/storage/quota";
import path from "path";

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const userId = session.user.id;

  const formData = await req.formData();
  const file = formData.get("file") as File | null;
  const title = (formData.get("title") as string | null) ?? "";
  // Posés par l'import vidéo par lien (TikTok/Instagram/générique → GIF,
  // voir VideoLinkImportClient) : lien source + plateforme détectée,
  // conservés en métadonnée sur l'inspiration — pas affichés par défaut.
  // Absents pour un upload de fichier local classique (undefined ci-dessous).
  const source = (formData.get("source") as string | null) ?? "";
  const sourceUrl = (formData.get("sourceUrl") as string | null) ?? "";

  if (!file) return NextResponse.json({ error: "Fichier manquant" }, { status: 400 });

  // Le nom du fichier sert de repli : Windows ne fournit pas toujours de type
  // MIME pour .webp / .avif, `file.type` arrive alors vide et l'upload était
  // refusé à tort. Le format réel est revalidé après décodage, plus bas.
  if (!checkMimeType(file.type, file.name)) {
    return NextResponse.json(
      { error: "Type non supporté. Acceptés : JPG, PNG, WebP, GIF, AVIF" },
      { status: 400 }
    );
  }

  // Contrôle d'ENTRÉE large : l'image est recompressée juste après (WebP
  // redimensionné), donc la taille brute n'a pas à être jugée avec le plafond
  // de stockage. Seul le plafond d'entrée (RAM/bande passante) s'applique ici ;
  // le vrai contrôle de quota se fait plus bas, sur la taille APRÈS traitement.
  const quotaCheck = await checkUploadAllowed(userId, file.size, QUOTA.MAX_UPLOAD_SIZE_BYTES);
  if (!quotaCheck.allowed) {
    return NextResponse.json({ error: quotaCheck.reason }, { status: 413 });
  }

  let processed;
  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    processed = await processImage(buffer);
  } catch (error) {
    if (error instanceof ImportDecodeError) return NextResponse.json({ error: error.message }, { status: 400 });
    // Décodage impossible : format exotique (HEIC non converti par le client,
    // RAW…) ou fichier corrompu. Message EXPLICITE — un 500 générique laissait
    // l'utilisateur sans piste (retour 2026-08-05).
    console.error("[UPLOAD ERROR] decode", error);
    return NextResponse.json(
      { error: "Image illisible ou format non pris en charge (HEIC, RAW…). Réessaie en JPG ou PNG." },
      { status: 400 }
    );
  }

  // Contrôle qui fait autorité : le format réellement décodé. Bloque un
  // fichier dont l'extension mentait, maintenant que le type MIME déclaré
  // n'est plus la seule barrière.
  if (!checkImageFormat(processed.sourceFormat)) {
    return NextResponse.json(
      { error: "Type non supporté. Acceptés : JPG, PNG, WebP, GIF, AVIF" },
      { status: 400 }
    );
  }

  try {
    // Vrai contrôle de quota : taille réelle après compression.
    const finalCheck = await checkUploadAllowed(userId, processed.size);
    if (!finalCheck.allowed) {
      return NextResponse.json({ error: finalCheck.reason }, { status: 413 });
    }

    // Titre par défaut = nom du fichier sans extension
    const defaultTitle =
      title.trim() ||
      path.basename(file.name, path.extname(file.name)).replace(/[-_]/g, " ");

    const { inspirationId, storageKey, thumbnailKey } = await persistImportedImage({
      userId,
      processed,
      originalName: file.name,
      inspiration: { title: defaultTitle, source: source.trim(), sourceUrl: sourceUrl.trim() },
    });

    return NextResponse.json({
      success: true,
      inspirationId,
      image: { storageKey, thumbnailKey, blurHash: processed.blurHash },
    });
  } catch (error) {
    console.error("[UPLOAD ERROR]", error);
    return NextResponse.json(
      { error: "Erreur serveur pendant l'enregistrement de l'image. Réessaie." },
      { status: 500 }
    );
  }
}
