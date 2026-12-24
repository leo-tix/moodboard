import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { canEditResource } from "@/lib/access/resolve";
import { estCadre, type Cadre } from "@/lib/capture/types";
import { convertirCapture } from "@/lib/visits/captures";
import { reponseErreur, UUID } from "@/lib/visits/reponseErreur";

interface Params { params: Promise<{ id: string; captureId: string }> }

export const maxDuration = 60;

const schema = z.object({
  vers: z.enum(["image", "note"]),
  html: z.string().max(100_000).optional(),
  cadre: z.custom<Cadre>(estCadre).nullish(),
});

// POST /api/visits/[id]/captures/[captureId]/convertir — la décision
// automatique (œuvre ou texte) était mauvaise : on change la nature de la
// tuile, sur place. `captureId` : l'uuid, ou l'identifiant `cap_<uuid>`.
export async function POST(req: NextRequest, { params }: Params) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const userId = session.user.id;
  const { id: visitId, captureId } = await params;

  if (!UUID.test(captureId.replace(/^cap_/, ""))) {
    return NextResponse.json({ error: "Seul un élément pris avec l'appareil photo de la visite peut être converti." }, { status: 400 });
  }
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Demande de conversion invalide." }, { status: 400 });

  try {
    if (!(await canEditResource("VISIT", visitId, userId))) return NextResponse.json({ error: "Visite introuvable" }, { status: 404 });
    return NextResponse.json(await convertirCapture({ userId, visitId, captureId, ...parsed.data }));
  } catch (error) {
    return reponseErreur(error, "CONVERSION");
  }
}
