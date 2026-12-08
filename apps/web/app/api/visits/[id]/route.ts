import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { z } from "zod";
import { deleteAllAudioForVisit } from "@/lib/visits/audioCleanup";
import { deleteFromR2 } from "@/lib/storage/r2";
import { nextBlockOrder } from "@/lib/visits/blockOrder";
import { deleteGrantsFor, canEditResource } from "@/lib/access/resolve";

interface Params { params: Promise<{ id: string }> }

const patchSchema = z.object({
  place: z.string().min(1).max(255).optional(),
  exhibition: z.string().max(255).nullable().optional(),
  visitDate: z.string().optional(),
  notes: z.string().max(2000).nullable().optional(),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  address: z.string().max(500).nullable().optional(),
  // Rattacher / détacher des inspirations
  addInspirationIds: z.array(z.string()).max(500).optional(),
  removeInspirationIds: z.array(z.string()).max(500).optional(),
});

// PATCH /api/visits/[id]
export async function PATCH(req: NextRequest, { params }: Params) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const userId = session.user.id;

  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  // Propriétaire OU éditeur (co-édition des métadonnées de la visite).
  if (!(await canEditResource("VISIT", id, userId))) return NextResponse.json({ error: "Introuvable" }, { status: 404 });

  const { place, exhibition, visitDate, notes, latitude, longitude, address, addInspirationIds, removeInspirationIds } = parsed.data;

  const data: Record<string, unknown> = {};
  if (place !== undefined) data.place = place.trim();
  if (exhibition !== undefined) data.exhibition = exhibition?.trim() || null;
  if (notes !== undefined) data.notes = notes?.trim() || null;
  if (latitude !== undefined) data.latitude = latitude;
  if (longitude !== undefined) data.longitude = longitude;
  if (address !== undefined) data.address = address?.trim() || null;
  if (visitDate !== undefined) {
    const date = new Date(visitDate);
    if (isNaN(date.getTime())) {
      return NextResponse.json({ error: "Date invalide" }, { status: 400 });
    }
    data.visitDate = date;
  }

  // Audit 2026-12-08 : la ligne complète (shareToken, shareExpiry, userId…)
  // était renvoyée — y compris à un simple ÉDITEUR, qui récupérait ainsi le
  // jeton du lien public qu'il n'a pas le droit de gérer. On ne renvoie que les
  // métadonnées éditables.
  const select = {
    id: true, place: true, exhibition: true, visitDate: true, notes: true,
    latitude: true, longitude: true, address: true, coverKey: true,
  } as const;
  const visit = Object.keys(data).length > 0
    ? await db.visit.update({ where: { id }, data, select })
    : await db.visit.findUnique({ where: { id }, select });

  if (!visit) return NextResponse.json({ error: "Introuvable" }, { status: 404 });

  if (addInspirationIds && addInspirationIds.length > 0) {
    // Append en fin de carnet (même logique que POST /api/visits)
    const nextOrder = await nextBlockOrder(id);
    await db.inspiration.updateMany({
      where: { id: { in: addInspirationIds }, userId },
      data: { visitId: id, visitOrder: nextOrder },
    });
  }
  if (removeInspirationIds && removeInspirationIds.length > 0) {
    await db.inspiration.updateMany({
      where: { id: { in: removeInspirationIds }, visitId: id, userId },
      data: { visitId: null },
    });
  }

  return NextResponse.json(visit);
}

// DELETE /api/visits/[id]
// Les inspirations rattachées ne sont pas supprimées (visitId → null via SetNull).
export async function DELETE(_req: NextRequest, { params }: Params) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const { id } = await params;
  const owned = await db.visit.findFirst({ where: { id, userId: session.user.id }, select: { id: true } });
  if (!owned) return NextResponse.json({ error: "Introuvable" }, { status: 404 });

  // Le cascade Prisma nettoie les lignes VisitAudio, pas les objets R2 —
  // purger AVANT le delete (après, on n'a plus les storageKey).
  await deleteAllAudioForVisit(id).catch(() => {});
  // Audit 2026-12-08 : même filet pour les photos des modules musée (cartels,
  // billets, croquis, palettes) — seul l'audio était purgé, le reste devenait
  // orphelin sur R2 (et continuait de compter dans le stockage). Mêmes clés que
  // purgent les routes de suppression individuelles. Best effort : un échec R2
  // ne doit jamais bloquer la suppression de la visite.
  await deleteMuseumTileFilesForVisit(id).catch(() => {});
  await db.visit.delete({ where: { id } });
  await deleteGrantsFor("VISIT", id); // ACL polymorphe : pas de cascade DB
  return NextResponse.json({ ok: true });
}

// Clés R2 propres aux tuiles « musée » de la visite. Les images des
// inspirations NE sont PAS purgées : elles survivent à la visite (SetNull).
async function deleteMuseumTileFilesForVisit(visitId: string) {
  const [cartels, tickets, sketches, palettes, visit] = await Promise.all([
    db.visitCartel.findMany({ where: { visitId }, select: { storageKey: true, thumbnailKey: true } }),
    db.visitTicket.findMany({ where: { visitId }, select: { storageKey: true, thumbnailKey: true } }),
    db.visitSketch.findMany({ where: { visitId }, select: { storageKey: true, thumbnailKey: true } }),
    db.visitPalette.findMany({ where: { visitId }, select: { sourceKey: true } }),
    db.visit.findUnique({ where: { id: visitId }, select: { coverKey: true } }),
  ]);
  const keys = new Set<string>();
  for (const r of [...cartels, ...tickets, ...sketches]) {
    if (r.storageKey) keys.add(r.storageKey);
    if (r.thumbnailKey) keys.add(r.thumbnailKey);
  }
  for (const p of palettes) if (p.sourceKey) keys.add(p.sourceKey);

  // Couverture importée (POST /cover) : n'appartient à aucune inspiration, sa
  // seule référence est la visite. On ne la purge QUE si aucune image de la
  // bibliothèque ne pointe dessus (une couverture choisie parmi les photos de
  // la visite reste la propriété de son inspiration). Sa vignette suit le
  // format du pipeline (images/<uuid>.webp → thumbs/<uuid>.webp).
  const cover = visit?.coverKey;
  if (cover && !keys.has(cover)) {
    const usedByLibrary = await db.image.findFirst({ where: { storageKey: cover }, select: { id: true } });
    if (!usedByLibrary) {
      keys.add(cover);
      const m = /^images\/([A-Za-z0-9-]+)\.webp$/.exec(cover);
      if (m) keys.add(`thumbs/${m[1]}.webp`);
    }
  }

  await Promise.all([...keys].map((k) => deleteFromR2(k).catch(() => {})));
}
