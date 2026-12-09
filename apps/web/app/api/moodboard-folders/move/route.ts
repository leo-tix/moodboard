import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { folderMoveSchema } from "@/lib/validators/moodboardFolders";
import { wouldCreateCycle } from "@/lib/moodboard/folderTree";

class MoveError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

// POST /api/moodboard-folders/move
// Body : { folderIds: string[], boardIds: string[], targetId: string | null }
//
// Déplacement groupé de dossiers ET de planches vers un dossier (null = racine).
// - Contrôle propriétaire sur la cible, chaque dossier et chaque planche.
// - Anti-cycle : un dossier ne peut pas aller dans lui-même ni dans un de ses
//   descendants (vérifié ici même si le client le filtre déjà).
// - Transaction SÉRIALISABLE : deux déplacements concurrents croisés (A dans B
//   pendant que B va dans A) ne peuvent pas créer de cycle — l'un échoue et
//   est rejoué une fois, puis se fait refuser par le contrôle anti-cycle.
// Les éléments déplacés sont ajoutés à la fin de la cible (ordre manuel).
export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const userId = session.user.id;

  const parsed = folderMoveSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Données invalides" }, { status: 400 });
  const folderIds = [...new Set(parsed.data.folderIds)];
  const boardIds = [...new Set(parsed.data.boardIds)];
  const targetId = parsed.data.targetId;

  const run = () =>
    db.$transaction(
      async (tx) => {
        const folders = await tx.moodboardFolder.findMany({ where: { userId }, select: { id: true, parentId: true } });
        const owned = new Set(folders.map((f) => f.id));
        if (targetId && !owned.has(targetId)) throw new MoveError(404, "Dossier cible introuvable");
        if (folderIds.some((f) => !owned.has(f))) throw new MoveError(404, "Dossier introuvable");
        for (const f of folderIds) {
          if (wouldCreateCycle(folders, f, targetId)) {
            throw new MoveError(400, "Impossible de déplacer un dossier dans lui-même ou dans un de ses sous-dossiers");
          }
        }
        const boards = boardIds.length > 0
          ? await tx.moodboard.findMany({ where: { id: { in: boardIds }, userId }, select: { id: true, updatedAt: true } })
          : [];
        if (boards.length !== boardIds.length) throw new MoveError(404, "Planche introuvable");
        const boardUpdatedAt = new Map(boards.map((b) => [b.id, b.updatedAt]));

        if (folderIds.length > 0) {
          const max = await tx.moodboardFolder.aggregate({ where: { userId, parentId: targetId }, _max: { order: true } });
          let next = (max._max.order ?? -1) + 1;
          for (const f of folderIds) {
            await tx.moodboardFolder.updateMany({ where: { id: f, userId }, data: { parentId: targetId, order: next++ } });
          }
        }
        if (boardIds.length > 0) {
          const max = await tx.moodboard.aggregate({ where: { userId, folderId: targetId }, _max: { order: true } });
          let next = (max._max.order ?? -1) + 1;
          for (const b of boardIds) {
            // updatedAt conservé (sinon @updatedAt le rafraîchit) : déplacer une
            // planche n'est pas l'éditer — le tri « date de modif » reste juste.
            await tx.moodboard.updateMany({
              where: { id: b, userId },
              data: { folderId: targetId, order: next++, updatedAt: boardUpdatedAt.get(b) },
            });
          }
        }
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15_000 },
    );

  try {
    try {
      await run();
    } catch (e) {
      // P2034 = conflit d'écriture / échec de sérialisation → on rejoue une fois.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2034") await run();
      else throw e;
    }
  } catch (e) {
    if (e instanceof MoveError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }

  return NextResponse.json({ ok: true });
}
