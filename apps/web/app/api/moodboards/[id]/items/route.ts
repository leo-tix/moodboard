import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getAuthUserId } from "@/lib/auth/withToken";
import { randomUUID } from "crypto";
import type { CanvasElement, ImageElement } from "@/lib/moodboard/types";
import { regenerateMoodboardPreview } from "@/lib/moodboard/savePreview";
import { resolveAccess, canEdit } from "@/lib/access/resolve";
import { moodboardItemCreateSchema } from "@/lib/validators/moodboard";

interface Params { params: Promise<{ id: string }> }

// POST /api/moodboards/[id]/items — ajoute une image au canvas (extension
// Chrome, auth par jeton). Propriétaire OU éditeur de la planche.
export async function POST(req: NextRequest, { params }: Params) {
  const userId = await getAuthUserId(req);
  if (!userId) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const { id } = await params;
  if (!canEdit(await resolveAccess("MOODBOARD", id, userId))) {
    return NextResponse.json({ error: "Planche introuvable" }, { status: 404 });
  }

  const parsed = moodboardItemCreateSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Données invalides" }, { status: 400 });
  }
  const { inspirationId, storageKey, thumbnailKey, width, height, title } = parsed.data;

  // Lecture préalable uniquement pour calculer le zIndex : une course avec
  // l'éditeur peut donner deux éléments au même zIndex, sans conséquence.
  const moodboard = await db.moodboard.findUnique({ where: { id }, select: { canvasData: true } });
  if (!moodboard) return NextResponse.json({ error: "Planche introuvable" }, { status: 404 });
  const existing = Array.isArray(moodboard.canvasData) ? (moodboard.canvasData as CanvasElement[]) : [];
  const maxZ = existing.reduce((m, e) => Math.max(m, Number.isFinite(e?.zIndex) ? e.zIndex : 0), 0);

  // Placement pseudo-aléatoire au centre du canvas
  const x = 200 + Math.round(Math.random() * 400);
  const y = 150 + Math.round(Math.random() * 300);
  const w = Math.min(300, width);
  const h = Math.max(1, Math.round(w * (height / width)));

  const element: ImageElement = {
    id: randomUUID(),
    type: "image",
    inspirationId,
    storageKey,
    ...(thumbnailKey ? { thumbnailKey } : {}),
    title,
    aspectRatio: width / height,
    x, y, w, h,
    zIndex: maxZ + 1,
  };

  // Ajout ATOMIQUE côté SQL : on concatène l'élément au tableau jsonb existant
  // au lieu de réécrire tout canvasData lu plus haut — sinon une sauvegarde
  // concurrente de l'éditeur (ou un second ajout) serait écrasée.
  // Table/colonnes réelles : @@map("moodboards"), Json Prisma → jsonb.
  const payload = JSON.stringify([element]);
  const updated = await db.$executeRaw`
    UPDATE moodboards
    SET "canvasData" = (
          CASE WHEN jsonb_typeof("canvasData") = 'array' THEN "canvasData" ELSE '[]'::jsonb END
        ) || ${payload}::jsonb,
        "updatedAt" = now()
    WHERE id = ${id}`;
  if (updated === 0) return NextResponse.json({ error: "Planche introuvable" }, { status: 404 });

  // La grille des planches n'affiche plus `canvasData` mais l'aperçu
  // précalculé (previewKey, voir moodboards/page.tsx) — contrairement à
  // l'éditeur (qui le régénère via son debounce schedulePreview), cette
  // route est appelée hors éditeur (extension Chrome) et doit régénérer
  // l'aperçu elle-même, sinon l'image ajoutée reste invisible sur la
  // planche tant que personne n'ouvre l'éditeur. Best-effort : une image
  // encore en triage (non acceptée) doit quand même apparaître — l'aperçu
  // compose `canvasData` tel quel, sans filtrer par statut.
  await regenerateMoodboardPreview(id).catch(() => {});

  return NextResponse.json({ ok: true, elementId: element.id });
}
