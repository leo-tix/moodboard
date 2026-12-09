import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { folderCreateSchema } from "@/lib/validators/moodboardFolders";

// GET /api/moodboard-folders — tous les dossiers du compte (arbre à plat :
// chaque dossier porte son parentId, l'arbre est reconstruit côté client).
export async function GET() {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const folders = await db.moodboardFolder.findMany({
    where: { userId: session.user.id },
    orderBy: { order: "asc" },
  });
  return NextResponse.json(folders);
}

// POST /api/moodboard-folders — body { name?, parentId? }
// parentId : sous-dossier ; il doit appartenir au compte.
export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const userId = session.user.id;

  const parsed = folderCreateSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "Données invalides" }, { status: 400 });
  const name = parsed.data.name ?? "Sans titre";
  const parentId = parsed.data.parentId ?? null;

  if (parentId) {
    const parent = await db.moodboardFolder.findFirst({ where: { id: parentId, userId }, select: { id: true } });
    if (!parent) return NextResponse.json({ error: "Dossier parent introuvable" }, { status: 404 });
  }

  const maxOrder = await db.moodboardFolder.aggregate({
    where: { userId, parentId },
    _max: { order: true },
  });
  const folder = await db.moodboardFolder.create({
    data: { userId, name, parentId, order: (maxOrder._max.order ?? -1) + 1 },
  });

  return NextResponse.json(folder, { status: 201 });
}
