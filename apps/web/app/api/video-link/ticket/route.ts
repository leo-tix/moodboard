import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import crypto from "crypto";
import { assertPublicUrl, BlockedUrlError } from "@/lib/security/safeFetch";
import {
  VIDEO_LINK,
  checkDailyVideoLinkQuota,
  detectPlatform,
  sourceLabelFor,
  formatDuration,
  formatBytesMb,
} from "@/lib/video/videoLink";

// Émet un ticket signé à courte durée de vie pour la route /fetch-url du
// worker VPS (apps/gif-worker) — même mécanisme que /api/gif/ticket (voir ce
// fichier) : le navigateur télécharge la vidéo DIRECTEMENT depuis le worker,
// jamais via une fonction Vercel (payload/réponse bien au-delà de ce
// qu'une fonction serverless peut gérer).
//
// Tout le travail de validation se fait ICI, avant d'émettre le ticket :
// session, URL publique (garde-fou SSRF, cf. lib/security/safeFetch),
// plafond quotidien par profil, puis métadonnées de la vidéo (durée, poids
// estimé — yt-dlp -J côté worker, SANS téléchargement, appelé en
// server-à-serveur avec le jeton statique partagé, jamais exposé au
// navigateur).
const TICKET_TTL_S = 300;
const META_FETCH_TIMEOUT_MS = 45_000;

// Appel /meta-url (jusqu'à 45s) + auth + quota : au-delà des 10-15s par
// défaut d'une fonction Vercel.
export const maxDuration = 60;

interface YtDlpMeta {
  title?: string | null;
  durationS?: number;
  approxBytes?: number | null;
  error?: string;
  message?: string;
  detail?: string;
}

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }
  const userId = session.user.id;
  const role = session.user.role ?? "USER";
  const isAdmin = role === "ADMIN";

  const body = await req.json().catch(() => null);
  const rawUrl = typeof body?.url === "string" ? body.url.trim() : "";
  if (!rawUrl) {
    return NextResponse.json({ error: "Lien manquant." }, { status: 400 });
  }

  try {
    await assertPublicUrl(rawUrl);
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof BlockedUrlError ? e.message : "URL invalide." },
      { status: 400 },
    );
  }

  // YouTube a son propre sous-flux (#7, /api/video-link/section-ticket) :
  // sélection d'une plage AVANT tout téléchargement — jamais le
  // téléchargement complet géré ici (une vidéo YouTube peut être longue).
  const platform = detectPlatform(rawUrl);
  if (platform === "youtube") {
    // Le client aiguille normalement YouTube vers le sélecteur de section ;
    // on n'arrive ici que si l'identifiant de vidéo n'a pas pu être lu
    // (lien de chaîne, playlist, format inconnu) — message actionnable.
    return NextResponse.json(
      {
        error:
          "Lien YouTube non reconnu : colle le lien d'une vidéo précise (youtube.com/watch?v=…, youtu.be/…, ou /shorts/…), pas d'une chaîne ou d'une playlist.",
        code: "youtube_unrecognized",
      },
      { status: 400 },
    );
  }

  const quota = await checkDailyVideoLinkQuota(userId, role);
  if (!quota.allowed) {
    return NextResponse.json({ error: quota.reason }, { status: 429 });
  }

  const workerUrl = process.env.GIF_WORKER_URL;
  const secret = process.env.GIF_WORKER_TOKEN;
  if (!workerUrl || !secret) {
    return NextResponse.json(
      { error: "Service de conversion GIF non configuré." },
      { status: 503 },
    );
  }
  // GIF_WORKER_URL pointe historiquement sur l'endpoint /convert (voir
  // /api/gif/ticket) — on n'a besoin ici que de l'origine, le reverse proxy
  // du VPS route tout le domaine vers le même conteneur.
  const workerOrigin = new URL(workerUrl).origin;

  // Métadonnées AVANT tout téléchargement — rejet immédiat si la vidéo
  // source dépasse les plafonds, sans consommer de bande passante.
  //
  // SAUF Instagram/TikTok : leurs vidéos sont courtes par nature, et ce
  // pré-contrôle doublait l'extraction (une fois ici, une fois au
  // téléchargement) — deux passages rapprochés suffisaient à déclencher
  // limitation de débit et murs de connexion (bug "import par lien
  // instable"). Le worker applique de toute façon lui-même durée et poids
  // max (--match-filter / --max-filesize) au téléchargement.
  let meta: YtDlpMeta = {};
  if (platform !== "instagram" && platform !== "tiktok") try {
    const metaRes = await fetch(`${workerOrigin}/meta-url`, {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
      body: JSON.stringify({ url: rawUrl }),
      // 45s : le worker s'autorise 30s (META_TIMEOUT) + une file d'attente
      // dédiée ; couper à 25s comme avant faisait échouer des métadonnées
      // qui seraient arrivées, avec un "service indisponible" trompeur.
      signal: AbortSignal.timeout(META_FETCH_TIMEOUT_MS),
    });
    meta = ((await metaRes.json().catch(() => null)) ?? {}) as YtDlpMeta;
    if (!metaRes.ok) {
      // Le worker classe désormais l'erreur (login_required, private,
      // geo_blocked…) avec un message français destiné à l'utilisateur :
      // on le relaie tel quel à TOUS, au lieu d'un message générique qui
      // laissait croire à un lien cassé. `detail` (ligne yt-dlp brute)
      // reste réservé aux admins.
      const friendly =
        meta.message ||
        "Impossible de lire cette vidéo (lien invalide, privé, géo-bloqué, ou plateforme non prise en charge).";
      const status = metaRes.status >= 400 && metaRes.status < 600 ? metaRes.status : 422;
      return NextResponse.json(
        { error: friendly, code: meta.error ?? null, ...(isAdmin && meta.detail ? { detail: meta.detail } : {}) },
        { status },
      );
    }
  } catch (err) {
    const timedOut = (err as Error)?.name === "TimeoutError" || (err as Error)?.name === "AbortError";
    return NextResponse.json(
      {
        error: timedOut
          ? "La plateforme met trop de temps à répondre. Réessaie dans un instant."
          : "Service de téléchargement vidéo injoignable. Réessaie plus tard.",
        code: timedOut ? "timeout" : "network",
        ...(isAdmin ? { detail: String((err as Error)?.message || err) } : {}),
      },
      { status: timedOut ? 504 : 503 },
    );
  }

  const durationS = Number(meta.durationS) || 0;
  if (durationS > VIDEO_LINK.MAX_SOURCE_DURATION_S) {
    return NextResponse.json(
      {
        error: `Vidéo trop longue (${formatDuration(durationS)}, max ${formatDuration(VIDEO_LINK.MAX_SOURCE_DURATION_S)}).`,
      },
      { status: 422 },
    );
  }
  if (meta.approxBytes && meta.approxBytes > VIDEO_LINK.MAX_SOURCE_BYTES) {
    return NextResponse.json(
      {
        error: `Vidéo trop lourde (~${formatBytesMb(meta.approxBytes)}, max ${formatBytesMb(VIDEO_LINK.MAX_SOURCE_BYTES)}).`,
      },
      { status: 422 },
    );
  }

  const exp = Math.floor(Date.now() / 1000) + TICKET_TTL_S;
  const mac = crypto.createHmac("sha256", secret).update(String(exp)).digest("hex");

  return NextResponse.json({
    url: `${workerOrigin}/fetch-url`,
    token: `${exp}.${mac}`,
    expiresAt: exp,
    platform,
    sourceLabel: sourceLabelFor(platform),
    sourceUrl: rawUrl,
    title: meta.title ?? null,
    durationS,
    maxDurationS: VIDEO_LINK.MAX_SOURCE_DURATION_S,
    maxUploadBytes: VIDEO_LINK.MAX_SOURCE_BYTES,
    isAdmin,
  });
}
