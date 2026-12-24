import { NextRequest, NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { moodboardPatchSchema } from "@/lib/validators/moodboard";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { deleteFromR2 } from "@/lib/storage/r2";
import { resolveAccess, canEdit, canView, deleteGrantsFor } from "@/lib/access/resolve";

interface Params { params: Promise<{ id: string }> }

// GET /api/moodboards/[id] — accessible à quiconque a un accès (lecture partagée).
// Sélection explicite : le jeton du lien public et les réglages de partage ne
// sont renvoyés qu'au propriétaire (un lecteur retiré gardait sinon le jeton et
// continuait de voir la planche via /share/<token>).
export async function GET(_req: NextRequest, { params }: Params) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const { id } = await params;
  const access = await resolveAccess("MOODBOARD", id, session.user.id);
  if (!canView(access)) {
    return NextResponse.json({ error: "Introuvable" }, { status: 404 });
  }
  const moodboard = await db.moodboard.findUnique({
    where: { id },
    select: {
      id: true, title: true, canvasData: true, background: true, previewKey: true,
      order: true, folderId: true, createdAt: true, updatedAt: true,
      shareToken: true, shareExpiry: true, allowComments: true, visibility: true,
    },
  });
  if (!moodboard) return NextResponse.json({ error: "Introuvable" }, { status: 404 });
  if (access !== "owner") {
    return NextResponse.json({ ...moodboard, shareToken: undefined, shareExpiry: undefined, visibility: undefined });
  }
  return NextResponse.json(moodboard);
}

// PATCH /api/moodboards/[id] — propriétaire OU éditeur (co-édition planche).
//
// Contrôle de concurrence optimiste SANS migration : si le client envoie
// `baseUpdatedAt` (la version sur laquelle il a travaillé), l'écriture ne
// passe que si la planche n'a pas bougé depuis ; sinon 409 + état serveur, et
// le client fusionne (ajouts distants conservés) avant de renvoyer. Évite
// qu'une image ajoutée par l'extension Chrome ou un co-éditeur soit écrasée
// en silence. Sans `baseUpdatedAt` : écriture directe (anciens clients).
export async function PATCH(req: NextRequest, { params }: Params) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const { id } = await params;
  const raw = await req.json().catch(() => null);
  const parsed = moodboardPatchSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Données invalides" }, { status: 400 });
  }
  const body = parsed.data;

  if (!canEdit(await resolveAccess("MOODBOARD", id, session.user.id))) {
    return NextResponse.json({ error: "Introuvable" }, { status: 404 });
  }

  const data: Prisma.MoodboardUpdateManyMutationInput = {};
  if (body.title !== undefined) data.title = body.title;
  if (body.background !== undefined) data.background = body.background;
  if (body.canvasData !== undefined) {
    data.canvasData = body.canvasData as Prisma.InputJsonValue;
    // Les anciens traits `pencilStrokes` sont fusionnés dans canvasData à
    // l'ouverture de l'éditeur (voir edit/page.tsx) : dès qu'un canvas est
    // enregistré, on vide l'ancien champ — sinon des traits effacés
    // réapparaissaient au chargement suivant.
    data.pencilStrokes = [];
  }
  data.updatedAt = new Date();

  if (body.baseUpdatedAt) {
    const res = await db.moodboard.updateMany({
      where: { id, updatedAt: new Date(body.baseUpdatedAt) },
      data,
    });
    if (res.count === 0) {
      const current = await db.moodboard.findUnique({
        where: { id },
        select: { canvasData: true, title: true, background: true, updatedAt: true },
      });
      if (!current) return NextResponse.json({ error: "Introuvable" }, { status: 404 });
      return NextResponse.json(current, { status: 409 });
    }
  } else {
    await db.moodboard.updateMany({ where: { id }, data });
  }

  const after = await db.moodboard.findUnique({ where: { id }, select: { id: true, updatedAt: true } });
  if (!after) return NextResponse.json({ error: "Introuvable" }, { status: 404 });
  return NextResponse.json(after);
}

// DELETE /api/moodboards/[id]
export async function DELETE(_req: NextRequest, { params }: Params) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const { id } = await params;
  // Récupère les storageKey des mémos audio AVANT la suppression — le
  // cascade delete Prisma nettoie les lignes MoodboardAudio mais jamais les
  // objets R2 sous-jacents (même filet que la suppression d'une visite,
  // voir lib/visits/fichiersVisite.ts).
  const audioClips = await db.moodboardAudio.findMany({
    where: { moodboardId: id, moodboard: { userId: session.user.id } },
    select: { storageKey: true },
  });

  const res = await db.moodboard.deleteMany({ where: { id, userId: session.user.id } });
  if (res.count === 0) return NextResponse.json({ error: "Introuvable" }, { status: 404 });

  await deleteGrantsFor("MOODBOARD", id); // ACL polymorphe : pas de cascade DB
  await Promise.allSettled(audioClips.map((a) => deleteFromR2(a.storageKey)));
  return NextResponse.json({ ok: true });
}
