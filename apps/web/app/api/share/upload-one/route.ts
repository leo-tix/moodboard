import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { checkUploadAllowed, checkMimeType, QUOTA } from "@/lib/storage/quota";
import {
  decodeForImport,
  persistImportedImage,
  ImportDecodeError,
  HEIC_MESSAGE,
} from "@/lib/image/persistImport";

export const maxDuration = 30;

const ACCEPTED_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"];

// Single-file counterpart to /api/share — called by the /share/upload
// client page once per file, so each request stays under Vercel's
// 4.5MB serverless payload limit even for multi-photo shares.
export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const userId = session.user.id;

  const formData = await req.formData();
  const file = formData.get("image") as File | null;
  const title = (formData.get("title") as string | null)?.trim() || "";

  if (!file || file.size === 0) {
    return NextResponse.json({ error: "no_file" }, { status: 400 });
  }

  // HEIC/HEIF : non décodable par le sharp du serveur (libheif sans HEVC) —
  // code dédié + message lisible plutôt qu'un « type » générique.
  if (/^image\/hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name)) {
    return NextResponse.json({ error: "heic", message: HEIC_MESSAGE }, { status: 415 });
  }

  if (!checkMimeType(file.type, file.name) && !ACCEPTED_TYPES.includes(file.type)) {
    return NextResponse.json({ error: "type" }, { status: 400 });
  }

  // Limite "fichier reçu" (50 Mo), pas "fichier stocké" (10 Mo) — voir
  // /api/upload/image. Le client recompresse déjà avant l'envoi (page
  // share/upload), mais on garde la même marge ici en filet de sécurité.
  const quotaCheck = await checkUploadAllowed(userId, file.size, QUOTA.MAX_UPLOAD_SIZE_BYTES);
  if (!quotaCheck.allowed) {
    return NextResponse.json({ error: "quota" }, { status: 400 });
  }

  // Décodage séparé : une image illisible est une erreur 422 explicite, pas
  // un 500 « processing ».
  let processed;
  try {
    processed = await decodeForImport(Buffer.from(await file.arrayBuffer()));
  } catch (e) {
    const message = e instanceof ImportDecodeError ? e.message : "Image illisible";
    return NextResponse.json({ error: "decode", message }, { status: 422 });
  }

  const finalCheck = await checkUploadAllowed(userId, processed.size);
  if (!finalCheck.allowed) {
    return NextResponse.json({ error: "quota" }, { status: 400 });
  }

  try {
    // persistImportedImage supprime l'inspiration et les objets R2 si une
    // étape échoue : plus d'inspiration fantôme bloquée en PROCESSING.
    const saved = await persistImportedImage({
      userId,
      processed,
      originalName: file.name,
      inspiration: { title: title || file.name.replace(/\.\w+$/, "") || "Import" },
    });
    return NextResponse.json({ ok: true, inspirationId: saved.inspirationId });
  } catch (err) {
    console.error("[SHARE UPLOAD-ONE ERROR]", err);
    return NextResponse.json({ error: "processing" }, { status: 500 });
  }
}
