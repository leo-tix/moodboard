import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { z } from "zod";
import { releverFichiersVisites, supprimerFichiersVisites } from "@/lib/visits/fichiersVisite";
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

  // Le cascade Prisma nettoie les lignes, pas les objets R2 : on relève les
  // clés AVANT (après, on ne les a plus) et on supprime APRÈS — auparavant les
  // mémos partaient d'abord, et un échec en base laissait une visite muette.
  // Best effort : un échec R2 ne doit jamais bloquer la suppression.
  const fichiers = await releverFichiersVisites([id]).catch(() => null);
  await db.visit.delete({ where: { id } });
  if (fichiers) await supprimerFichiersVisites(fichiers);
  await deleteGrantsFor("VISIT", id); // ACL polymorphe : pas de cascade DB
  return NextResponse.json({ ok: true });
}
