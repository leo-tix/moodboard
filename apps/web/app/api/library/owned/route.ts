import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { db } from "@/lib/db";

const MAX_IDS = 500;

/**
 * POST /api/library/owned — { ids: string[] } → { ids: string[] }
 *
 * Lecture seule : parmi les inspirations demandées, lesquelles appartiennent
 * au profil courant. Sert à n'afficher « Ouvrir dans la bibliothèque » que
 * pour les images dont la fiche (/library/[id], réservée au propriétaire)
 * s'ouvrira vraiment — une planche partagée peut mêler les images de
 * plusieurs comptes. POST plutôt que GET : la liste peut être longue.
 */
export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ ids: [] }, { status: 401 });

  const body = (await req.json().catch(() => null)) as { ids?: unknown } | null;
  const ids = Array.isArray(body?.ids)
    ? [...new Set(body.ids.filter((v): v is string => typeof v === "string" && v.length > 0 && v.length < 64))].slice(0, MAX_IDS)
    : [];
  if (ids.length === 0) return NextResponse.json({ ids: [] });

  const rows = await db.inspiration.findMany({
    where: { id: { in: ids }, userId: session.user.id },
    select: { id: true },
  });
  return NextResponse.json({ ids: rows.map((r) => r.id) });
}
