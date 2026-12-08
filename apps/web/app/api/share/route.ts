import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { checkUploadAllowed, checkMimeType, QUOTA } from "@/lib/storage/quota";
import { decodeForImport, persistImportedImage } from "@/lib/image/persistImport";
import { fetchLinkPreview } from "@/lib/visits/linkPreviewFetch";

export const maxDuration = 60;

const ACCEPTED_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"];

// ── Aiguillage des liens partagés ────────────────────────────────────────────
// Doit rester aligné avec public/sw.js (handleShareTarget) : en PWA installée
// c'est le service worker qui intercepte le partage, cette route ne sert
// qu'en repli (SW pas encore actif, navigateur sans SW).

/**
 * Les applis Android (Instagram, YouTube, TikTok…) mettent le lien dans
 * `text` (« Regarde cette vidéo https://youtu.be/…?si=… »), parfois dans
 * `title`, rarement dans `url` : première URL http(s) trouvée dans l'ordre.
 */
function extractSharedUrl(...fields: string[]): string {
  for (const f of fields) {
    const m = (f || "").match(/https?:\/\/[^\s<>"']+/i);
    // Ponctuation finale collée au lien dans une phrase (« …?si=abc). »).
    if (m) return m[0].replace(/[),.;!?»]+$/, "");
  }
  return "";
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^(www|m)\./, "");
  } catch {
    return "";
  }
}

/** Route interne pour un lien de réseau social connu, sinon null. */
function routeSharedLink(url: string): string | null {
  const host = hostOf(url);
  const enc = encodeURIComponent(url);
  if (host === "youtu.be" || host === "youtube.com" || host.endsWith(".youtube.com")) {
    return `/import/youtube?url=${enc}`;
  }
  // Réels / vidéos Instagram (y compris ?igsh=…) et TikTok (liens courts
  // vm./vt. compris) : yt-dlp côté gif-worker sait les télécharger.
  // /p/ exclu : le plus souvent une PHOTO (partage Instagram le plus courant),
  // que yt-dlp ne sait pas récupérer → page d'explication ci-dessous.
  if (host === "instagram.com" && /^\/(reel|reels|tv)\//i.test(new URL(url).pathname)) {
    return `/import/video-link?url=${enc}`;
  }
  if (host === "tiktok.com" || host.endsWith(".tiktok.com")) {
    return `/import/video-link?url=${enc}`;
  }
  // Autre lien Instagram (profil, story…) : rien d'importable automatiquement.
  if (host === "instagram.com") return "/share/instagram";
  if (/(^|\.)pinterest\.[a-z.]{2,6}$/.test(host) || host === "pin.it") {
    return `/share/social?url=${enc}`;
  }
  return null;
}

function isHeicFile(f: File): boolean {
  return /^image\/hei[cf]/i.test(f.type) || /\.hei[cf]$/i.test(f.name);
}

async function processOneFile(
  file: File,
  title: string,
  userId: string,
): Promise<string | null> {
  if (!checkMimeType(file.type, file.name) && !ACCEPTED_TYPES.includes(file.type)) return null;

  // Limite "fichier reçu" (50 Mo), pas la limite "fichier stocké" (10 Mo) : un
  // Motion Photo/Live Photo (JPEG+vidéo embarquée) dépasse largement 10 Mo en
  // brut mais finit à ~1 Mo en WebP — même raison que /api/upload/image
  // (bug 2026-10-16 : photos "avec un mouvement" rejetées au partage depuis le téléphone).
  const quotaCheck = await checkUploadAllowed(userId, file.size, QUOTA.MAX_UPLOAD_SIZE_BYTES);
  if (!quotaCheck.allowed) return null;

  const buffer = Buffer.from(await file.arrayBuffer());
  const processed = await decodeForImport(buffer);

  const finalCheck = await checkUploadAllowed(userId, processed.size);
  if (!finalCheck.allowed) return null;

  // persistImportedImage nettoie (inspiration + R2) si une étape échoue :
  // plus d'inspiration fantôme bloquée en PROCESSING.
  const saved = await persistImportedImage({
    userId,
    processed,
    originalName: file.name,
    inspiration: { title: title || file.name.replace(/\.\w+$/, "") || "Import" },
  });
  return saved.inspirationId;
}

// Web Share Target — called by Android/iOS when user shares to the PWA
// Manifest declares: POST /api/share with multipart/form-data
// Redirections en 303 (comme sw.js) : le 307 par défaut REJOUE le POST sur la
// page cible, qui n'accepte que GET.
export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.redirect(new URL("/login", req.url), 303);
  }
  const userId = session.user.id;

  const formData = await req.formData();
  const sharedTitle = (formData.get("title") as string | null)?.trim() || "";
  const sharedText = (formData.get("text") as string | null)?.trim() || "";
  const sharedUrl = extractSharedUrl(
    (formData.get("url") as string | null) ?? "",
    sharedText,
    sharedTitle,
  );

  // ── Case 1: files shared (image or carousel) ─────────────────────────────
  const allFiles = formData.getAll("image").filter(
    (f): f is File => f instanceof File && f.size > 0,
  );
  // HEIC/HEIF (galeries iPhone, certains Android) : le sharp du serveur ne
  // sait pas les décoder → message explicite plutôt qu'un échec muet.
  const files = allFiles.filter((f) => !isHeicFile(f));
  if (allFiles.length > 0 && files.length === 0) {
    return NextResponse.redirect(new URL("/share/instagram?reason=heic", req.url), 303);
  }

  if (files.length > 0) {
    try {
      const results = await Promise.all(
        files.map((f) => processOneFile(f, sharedTitle, userId).catch(() => null)),
      );
      const saved = results.filter(Boolean).length;
      if (saved > 0) {
        return NextResponse.redirect(new URL(`/share/done?count=${saved}`, req.url), 303);
      }
    } catch (err) {
      console.error("[SHARE UPLOAD ERROR]", err);
    }
    return NextResponse.redirect(new URL("/upload?error=processing", req.url), 303);
  }

  // ── Case 2: lien de réseau social connu ───────────────────────────────────
  if (sharedUrl) {
    const target = routeSharedLink(sharedUrl);
    if (target) return NextResponse.redirect(new URL(target, req.url), 303);

    // ── Case 3: autre page web — ce n'est presque jamais un lien d'image
    // directe. On récupère son og:image pour l'aperçu ; /api/import/direct
    // sait de toute façon retomber sur l'og:image si on lui passe la page.
    let imageUrl = sharedUrl;
    let title = sharedTitle;
    if (!/\.(jpe?g|png|webp|gif|avif)(\?|$)/i.test(sharedUrl)) {
      const preview = await fetchLinkPreview(sharedUrl).catch(() => null);
      if (preview?.image) imageUrl = preview.image;
      if (!title && preview?.title) title = preview.title;
    }
    const params = new URLSearchParams({ imageUrl, sourceUrl: sharedUrl });
    if (title) params.set("title", title);
    return NextResponse.redirect(new URL(`/import/bookmarklet?${params}`, req.url), 303);
  }

  return NextResponse.redirect(new URL("/upload", req.url), 303);
}
