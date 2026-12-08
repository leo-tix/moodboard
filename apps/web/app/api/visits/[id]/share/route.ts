import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { randomUUID } from "crypto";
import { z } from "zod";

interface Params { params: Promise<{ id: string }> }

// Audit 2026-12-08 : `expiry` n'était pas validé — une valeur inconnue
// (« foo ») tombait dans la branche « jeton sans expiration », et un corps vide
// faisait planter req.json() en 500. Enum strict + corps illisible → 400.
const bodySchema = z.object({ expiry: z.enum(["7d", "30d", "never"]).nullable() });

// POST /api/visits/[id]/share
// body: { expiry: "7d" | "30d" | "never" | null }  — null = révoquer
// Même pattern que /api/moodboards/[id]/share (Phase 5, carnet public).
export async function POST(req: NextRequest, { params }: Params) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const { id } = await params;
  const parsed = bodySchema.safeParse(await req.json().catch(() => undefined));
  if (!parsed.success) return NextResponse.json({ error: "Expiration invalide" }, { status: 400 });
  const { expiry } = parsed.data;

  const owned = await db.visit.findFirst({
    where: { id, userId: session.user.id },
    select: { id: true },
  });
  if (!owned) return NextResponse.json({ error: "Introuvable" }, { status: 404 });

  let shareToken: string | null = null;
  let shareExpiry: Date | null = null;

  if (expiry !== null) {
    shareToken = randomUUID();
    if (expiry === "7d") {
      shareExpiry = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    } else if (expiry === "30d") {
      shareExpiry = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    }
    // "never" → shareExpiry reste null
  }

  const visit = await db.visit.update({
    where: { id },
    data: { shareToken, shareExpiry },
    select: { shareToken: true, shareExpiry: true },
  });

  return NextResponse.json(visit);
}
