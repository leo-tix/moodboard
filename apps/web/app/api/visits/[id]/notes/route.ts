import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { canEditResource } from "@/lib/access/resolve";
import { z } from "zod";
import { nextBlockOrder } from "@/lib/visits/blockOrder";
import { sanitizeRichText } from "@/lib/security/sanitizeHtml";

interface Params { params: Promise<{ id: string }> }

const createSchema = z.object({
  // HTML (sortie de l'éditeur Tiptap) — plafond relevé pour absorber la
  // verbosité des balises par rapport au texte brut d'origine. Assaini à
  // l'écriture (liste blanche de balises) : ce HTML est réinjecté par
  // dangerouslySetInnerHTML dans le carnet, page publique /carnet/<token>
  // comprise, donc on ne fait jamais confiance à ce qui arrive ici.
  // 100 000 : un grand panneau de salle lu automatiquement doit rester modifiable.
  content: z.string().max(100_000).default("").transform(sanitizeRichText),
  // Position dans le carnet ; si absent → fin de séquence
  order: z.number().int().optional(),
});

// POST /api/visits/[id]/notes — crée un bloc de note dans le carnet
export async function POST(req: NextRequest, { params }: Params) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  if (!(await canEditResource("VISIT", id, session.user.id))) return NextResponse.json({ error: "Introuvable" }, { status: 404 });

  const order = parsed.data.order ?? (await nextBlockOrder(id));

  const note = await db.visitNote.create({
    data: { visitId: id, content: parsed.data.content, order },
  });

  return NextResponse.json(note, { status: 201 });
}
