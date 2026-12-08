import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getAuthUserId } from "@/lib/auth/withToken";

// Synchronisation automatique des cookies Instagram par l'extension Chrome
// (background.js, syncInstagramCookies) : l'extension lit la session
// instagram.com du navigateur et la dépose ici, qui la relaie au worker VPS
// (POST /admin/cookies, même chemin que Réglages → Import vidéo). Évite que
// l'import Instagram casse à chaque expiration de session (401).
//
// Sous /api/import : hors du proxy d'authentification par session (l'extension
// s'authentifie par jeton Bearer, voir getAuthUserId). Réservé à l'ADMIN —
// les cookies du worker sont partagés par tous les imports.
// Le contenu n'est JAMAIS journalisé ni stocké en base.
const MAX_BYTES = 200_000;

export async function POST(req: NextRequest) {
  const userId = await getAuthUserId(req);
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const user = await db.user.findUnique({ where: { id: userId }, select: { role: true } });
  if (user?.role !== "ADMIN") return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const body = (await req.json().catch(() => null)) as { platform?: unknown; content?: unknown } | null;
  if (body?.platform !== "instagram") {
    return NextResponse.json({ error: "bad_platform" }, { status: 400 });
  }
  const content = typeof body.content === "string" ? body.content : "";
  if (!content || content.length > MAX_BYTES) {
    return NextResponse.json({ error: "bad_content" }, { status: 400 });
  }
  // Session réellement connectée : sans sessionid, on écraserait des cookies
  // peut-être encore valides par une session anonyme inutile.
  const hasSession = content
    .split("\n")
    .some((line) => {
      const cols = line.split("\t");
      return cols.length >= 7 && /instagram\.com$/.test(cols[0]) && cols[5] === "sessionid" && cols[6].trim() !== "";
    });
  if (!hasSession) return NextResponse.json({ error: "no_session" }, { status: 400 });

  const workerUrl = process.env.GIF_WORKER_URL;
  const secret = process.env.GIF_WORKER_TOKEN;
  if (!workerUrl || !secret) return NextResponse.json({ error: "unavailable" }, { status: 503 });

  try {
    const res = await fetch(`${new URL(workerUrl).origin}/admin/cookies`, {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
      body: JSON.stringify({ platform: "instagram", content }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      console.error("[import/video-cookies] worker", res.status);
      return NextResponse.json({ error: "worker_error" }, { status: 502 });
    }
    return NextResponse.json({ ok: true, syncedAt: new Date().toISOString() });
  } catch {
    console.error("[import/video-cookies] worker injoignable");
    return NextResponse.json({ error: "unavailable" }, { status: 503 });
  }
}
