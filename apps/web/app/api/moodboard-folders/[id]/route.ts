import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { folderPatchSchema } from "@/lib/validators/moodboardFolders";

interface Params { params: Promise<{ id: string }> }

// PATCH /api/moodboard-folders/[id] — body { name?, order? }
// Le changement de parent passe par POST /api/moodboard-folders/move (contrôle
// des cycles + déplacement groupé).
export async function PATCH(req: NextRequest, { params }: Params) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const { id } = await params;
  const parsed = folderPatchSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "Données invalides" }, { status: 400 });

  const owned = await db.moodboardFolder.findFirst({
    where: { id, userId: session.user.id },
    select: { id: true },
  });
  if (!owned) return NextResponse.json({ error: "Introuvable" }, { status: 404 });

  const data: { name?: string; order?: number } = {};
  if (parsed.data.name !== undefined) data.name = parsed.data.name;
  if (parsed.data.order !== undefined) data.order = parsed.data.order;

  const folder = await db.moodboardFolder.update({ where: { id }, data });
  return NextResponse.json(folder);
}

// DELETE /api/moodboard-folders/[id]
// Le contenu n'est JAMAIS supprimé : sous-dossiers et planches remontent dans
// le dossier parent (ou à la racine), puis le dossier vide est supprimé — le
// tout dans une transaction. La confirmation (dossier non vide) est demandée
// côté client. Réponse : { ok, parentId, movedFolders, movedBoards }.
export async function DELETE(_req: NextRequest, { params }: Params) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const userId = session.user.id;

  const { id } = await params;
  const folder = await db.moodboardFolder.findFirst({ where: { id, userId }, select: { id: true, parentId: true } });
  if (!folder) return NextResponse.json({ error: "Introuvable" }, { status: 404 });
  const parentId = folder.parentId;

  const [movedFolders, movedBoards] = await db.$transaction([
    db.moodboardFolder.updateMany({ where: { parentId: id, userId }, data: { parentId } }),
    db.moodboard.updateMany({ where: { folderId: id, userId }, data: { folderId: parentId } }),
    db.moodboardFolder.deleteMany({ where: { id, userId } }),
  ]);

  return NextResponse.json({ ok: true, parentId, movedFolders: movedFolders.count, movedBoards: movedBoards.count });
}
