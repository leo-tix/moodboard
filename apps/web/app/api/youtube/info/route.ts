import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";

export const maxDuration = 20;

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function extractVideoId(url: string): string | null {
  const patterns = [
    /[?&]v=([a-zA-Z0-9_-]{11})/,
    /youtu\.be\/([a-zA-Z0-9_-]{11})/,
    /\/embed\/([a-zA-Z0-9_-]{11})/,
    /\/shorts\/([a-zA-Z0-9_-]{11})/,
    /\/live\/([a-zA-Z0-9_-]{11})/,
  ];
  for (const p of patterns) {
    const m = url.match(p);
    if (m) return m[1];
  }
  return null;
}

/** Vrai si l'URL répond 200 — un simple `fetch` qui aboutit ne suffit pas (404 = placeholder gris). */
async function exists(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, {
      method: "HEAD",
      headers: { "User-Agent": BROWSER_UA },
      signal: AbortSignal.timeout(5_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

// ─── Route ────────────────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const { url } = await req.json();
  const videoId = extractVideoId(url ?? "");
  if (!videoId) {
    return NextResponse.json({ error: "URL YouTube invalide" }, { status: 400 });
  }

  // oEmbed — sans clé, mais avec délai : sans timeout, un YouTube lent
  // bloquait la route jusqu'à maxDuration puis renvoyait une erreur opaque.
  let title = "";
  let author = "";
  let oembedStatus = 0;
  try {
    const oembedRes = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`,
      { headers: { "User-Agent": BROWSER_UA }, signal: AbortSignal.timeout(8_000) },
    );
    oembedStatus = oembedRes.status;
    if (oembedRes.ok) {
      const oembed = (await oembedRes.json()) as { title?: string; author_name?: string };
      title = oembed.title ?? "";
      author = oembed.author_name ?? "";
    }
  } catch {
    // Délai dépassé / réseau : on tente quand même les miniatures ci-dessous.
  }

  // Miniature principale : maxres n'existe pas pour toutes les vidéos (404),
  // d'où la cascade maxres → sd → hq (hq existe pour toute vidéo publique).
  const mainCandidates = ["maxresdefault", "sddefault", "hqdefault"].map(
    (n) => `https://i.ytimg.com/vi/${videoId}/${n}.jpg`,
  );
  const checks = await Promise.all(mainCandidates.map(exists));
  const mainUrl = mainCandidates.find((_, i) => checks[i]) ?? null;

  if (!mainUrl) {
    // 401/403 = intégration désactivée par l'auteur : la vidéo existe, ce
    // n'est pas « introuvable ». Mais sans aucune miniature, rien à importer.
    return NextResponse.json(
      {
        error:
          oembedStatus === 401 || oembedStatus === 403
            ? "Miniatures indisponibles pour cette vidéo"
            : "Vidéo introuvable ou privée",
      },
      { status: 404 },
    );
  }

  // YouTube génère 3 captures automatiques (~25/50/75 %) : hq1/hq2/hq3 en
  // 480×360, plutôt que 1/2/3.jpg en 120×90, inexploitables en moodboard.
  const frameUrls = [
    mainUrl,
    `https://i.ytimg.com/vi/${videoId}/hq1.jpg`,
    `https://i.ytimg.com/vi/${videoId}/hq2.jpg`,
    `https://i.ytimg.com/vi/${videoId}/hq3.jpg`,
  ];
  const frameLabels = ["Thumbnail", "~25%", "~50%", "~75%"];

  return NextResponse.json({
    videoId,
    // 401 (intégration désactivée) ou oEmbed muet : titre de repli plutôt
    // qu'un échec — les miniatures, elles, restent publiques.
    title: title || `Vidéo YouTube ${videoId}`,
    author,
    thumbnailUrl: mainUrl,
    frameUrls,
    frameLabels,
  });
}
