import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { canEditResource } from "@/lib/access/resolve";
import { enregistrerDisposition } from "@/lib/visits/placerTuile";
import { reponseErreur } from "@/lib/visits/reponseErreur";
import { z } from "zod";

interface Params { params: Promise<{ id: string }> }

const tileSchema = z.object({
  // Doit rester aligné sur JournalTileType (apps/web/lib/visits/bentoSpans.ts).
  // ⚠ Un type manquant ici fait échouer TOUT le PATCH (zod) → aucune
  // sauvegarde de layout (réordonnancement/format) sur les visites contenant
  // ce type — bug 2026-07-19 (les 7 modules « musée » manquaient).
  type: z.enum([
    "image", "note", "audio", "embed", "map",
    "cartel", "palette", "ticket", "sketch", "highlight", "checklist", "timeline", "separator",
  ]),
  id: z.string().min(1).max(64),
  w: z.union([z.literal(1), z.literal(2)]),
  // Les médias tiennent en 1|2 (format fixe) ; les blocs texte s'étendent en
  // hauteur automatique par paliers de grille — h peut donc dépasser 2 (borné
  // à 12 comme garde-fou). Voir apps/web/lib/visits/bentoSpans.ts.
  h: z.number().int().min(1).max(12),
  showTitle: z.boolean().optional(),
  hideImage: z.boolean().optional(),
  hideInfo: z.boolean().optional(),
  hideParagraph: z.boolean().optional(),
  // Texte du séparateur — TRONQUÉ au lieu d'être rejeté : un seul titre trop
  // long faisait refuser (400) TOUT le PATCH, et le client avalait l'erreur →
  // la grille entière cessait d'être sauvegardée (audit 2026-12-08).
  label: z.string().transform((s) => s.slice(0, 120)).optional(),
  fitContain: z.boolean().optional(), // image/croquis au ratio d'origine
  // Instant de la prise (captures). Illisible → ignoré : la version en base est
  // remise par la fusion, et rejeter ferait échouer TOUTE la sauvegarde.
  prisLe: z.number().finite().optional().catch(undefined),
});

// PATCH /api/visits/[id]/layout — remplace Visit.journalLayout (à ceci près que
// les captures inconnues du client y sont réinsérées, voir placerTuile.ts).
// Même pattern que canvasData sur Moodboard : le client renvoie le tableau
// complet (réordonné et/ou avec un format modifié), une seule écriture.
// Utilisé pour le drag-reorder, le cycle de redimensionnement, et le retrait
// d'une tuile de la grille (la suppression du CONTENU passe par la route
// dédiée au type — /notes/[id], /audio/[id], etc.).
export async function PATCH(req: NextRequest, { params }: Params) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  // Tableau borné (garde-fou contre un payload démesuré — audit 2026-12-08).
  const parsed = z.object({
    layout: z.array(tileSchema).max(500),
    // Intertitres que ce client a vus : les autres, absents de son envoi, ont
    // été ajoutés ailleurs et sont conservés (voir fusionnerDisposition).
    separateursConnus: z.array(z.string().min(1).max(64)).max(1000).optional(),
  }).safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }
  // Dédoublonnage par (type, id) : une même tuile présente deux fois (course
  // client, double ajout) s'afficherait en double et casserait les clés React.
  // On garde la première occurrence (audit 2026-12-08).
  const seen = new Set<string>();
  const layout = parsed.data.layout.filter((t) => {
    const k = `${t.type}:${t.id}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  if (!(await canEditResource("VISIT", id, session.user.id))) return NextResponse.json({ error: "Introuvable" }, { status: 404 });

  // Fusion sous verrou : les captures arrivées depuis que le client a chargé la
  // page sont conservées. La réponse porte la disposition EFFECTIVE.
  try {
    return NextResponse.json({ journalLayout: await enregistrerDisposition(id, layout, parsed.data.separateursConnus) });
  } catch (error) {
    return reponseErreur(error, "LAYOUT");
  }
}

// GET /api/visits/[id]/layout — disposition actuelle.
//
// Nécessaire à la synchro hors ligne : quand on AJOUTE des blocs à une visite
// déjà synchronisée, on ne doit surtout pas reconstruire la disposition depuis
// l'ordre local — l'utilisateur a pu réorganiser ses tuiles en ligne entre
// temps, et un PATCH complet écraserait son arrangement. On lit donc l'existant
// pour n'y APPENDRE que les nouvelles tuiles (cf. docs/carnet-hors-ligne.md §4).
export async function GET(_req: NextRequest, { params }: Params) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const { id } = await params;
  if (!(await canEditResource("VISIT", id, session.user.id))) {
    return NextResponse.json({ error: "Introuvable" }, { status: 404 });
  }

  const visit = await db.visit.findUnique({ where: { id }, select: { journalLayout: true } });
  if (!visit) return NextResponse.json({ error: "Introuvable" }, { status: 404 });

  return NextResponse.json({ layout: Array.isArray(visit.journalLayout) ? visit.journalLayout : [] });
}
