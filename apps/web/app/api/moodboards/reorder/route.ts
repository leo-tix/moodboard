import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { boardReorderSchema } from "@/lib/validators/moodboardFolders";

// POST /api/moodboards/reorder
// Body: { items: [{ id, order, folderId? }] } — bulk-persists drag-and-drop
// position and/or folder assignment in one transaction.
export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const userId = session.user.id;

  const parsed = boardReorderSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: "items manquant ou invalide" }, { status: 400 });
  }
  const items = parsed.data.items;

  // Chaque dossier cible doit appartenir à l'utilisateur : sans ce contrôle, on
  // pourrait rattacher sa planche au dossier (id deviné) d'un autre compte.
  const folderIds = [
    ...new Set(
      items
        .map((i) => i.folderId)
        .filter((f): f is string => typeof f === "string" && f.length > 0),
    ),
  ];
  if (folderIds.length > 0) {
    const owned = await db.moodboardFolder.count({ where: { id: { in: folderIds }, userId } });
    if (owned !== folderIds.length) {
      return NextResponse.json({ error: "Dossier invalide" }, { status: 400 });
    }
  }

  // updateMany scoped par userId : n'affecte que les planches du profil
  await db.$transaction(
    items.map((item) =>
      db.moodboard.updateMany({
        where: { id: item.id, userId },
        data: {
          order: item.order,
          ...(item.folderId !== undefined ? { folderId: item.folderId } : {}),
        },
      }),
    ),
  );

  return NextResponse.json({ ok: true });
}
