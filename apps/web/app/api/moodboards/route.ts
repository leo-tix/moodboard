import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getAuthUserId } from "@/lib/auth/withToken";
import { defaultVisibilityFor } from "@/lib/access/share";
import { boardCreateSchema } from "@/lib/validators/moodboardFolders";

// GET /api/moodboards
export async function GET(req: NextRequest) {
  const userId = await getAuthUserId(req);
  if (!userId) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const moodboards = await db.moodboard.findMany({
    where: { userId },
    orderBy: { updatedAt: "desc" },
    select: {
      id: true,
      title: true,
      background: true,
      canvasData: true,
      shareToken: true,
      shareExpiry: true,
      createdAt: true,
      updatedAt: true,
    },
  });

  return NextResponse.json(moodboards);
}

// POST /api/moodboards
export async function POST(req: NextRequest) {
  const userId = await getAuthUserId(req);
  if (!userId) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  // Body optionnel { folderId } : « Nouvelle planche » depuis un dossier de
  // l'explorateur. Sans body (extension Chrome, anciens clients) → racine.
  const parsed = boardCreateSchema.safeParse(await req.json().catch(() => ({})));
  let folderId: string | null = null;
  let order = 0;
  if (parsed.success && parsed.data.folderId) {
    const folder = await db.moodboardFolder.findFirst({ where: { id: parsed.data.folderId, userId }, select: { id: true } });
    if (!folder) return NextResponse.json({ error: "Dossier introuvable" }, { status: 404 });
    folderId = folder.id;
    // Ajoutée en fin de dossier (ordre manuel).
    const max = await db.moodboard.aggregate({ where: { userId, folderId }, _max: { order: true } });
    order = (max._max.order ?? -1) + 1;
  }

  const moodboard = await db.moodboard.create({
    data: { userId, title: "Sans titre", canvasData: [], background: "#0a0a0a", folderId, order, visibility: await defaultVisibilityFor(userId, "MOODBOARD") },
  });

  return NextResponse.json(moodboard, { status: 201 });
}
