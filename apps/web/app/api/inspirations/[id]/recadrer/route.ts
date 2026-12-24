import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { estCadre } from "@/lib/capture/types";
import { etatRecadrage, recadrerInspiration } from "@/lib/image/recadrage";
import { reponseErreur } from "@/lib/visits/reponseErreur";

interface Params { params: Promise<{ id: string }> }

export const maxDuration = 60;

// GET /api/inspirations/[id]/recadrer — photo d'origine et cadre en vigueur.
export async function GET(_req: NextRequest, { params }: Params) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  try {
    return NextResponse.json(await etatRecadrage((await params).id, session.user.id));
  } catch (error) {
    return reponseErreur(error, "RECADRAGE");
  }
}

// POST { cadre: Cadre | null } — recadre depuis l'original ; null = le rétablit.
export async function POST(req: NextRequest, { params }: Params) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const cadre = ((await req.json().catch(() => null)) as { cadre?: unknown } | null)?.cadre;
  if (cadre !== null && !estCadre(cadre)) return NextResponse.json({ error: "Cadre invalide." }, { status: 400 });
  try {
    return NextResponse.json(await recadrerInspiration((await params).id, session.user.id, cadre));
  } catch (error) {
    return reponseErreur(error, "RECADRAGE");
  }
}
