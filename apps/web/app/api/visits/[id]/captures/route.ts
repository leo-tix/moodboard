import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { canEditResource } from "@/lib/access/resolve";
import { estCadre, type Cadre } from "@/lib/capture/types";
import { QUOTA } from "@/lib/storage/quota";
import { enregistrerCapture } from "@/lib/visits/captures";
import { normaliserPrise } from "@/lib/visits/placerTuile";
import { legendeDepuisChamps } from "@/lib/visits/enrichissement";
import { lireFormulaire, reponseErreur, UUID } from "@/lib/visits/reponseErreur";

interface Params { params: Promise<{ id: string }> }

export const maxDuration = 60;

// Un grand panneau de salle, balises comprises, tient très largement dedans.
const HTML_MAX = 100_000;

const refus = (error: string, status = 400) => NextResponse.json({ error }, { status });

function json(v: FormDataEntryValue | null): unknown {
  if (typeof v !== "string" || !v) return null;
  try { return JSON.parse(v); } catch { return null; }
}

// POST /api/visits/[id]/captures — une photo d'œuvre, un texte lu ou une note
// rapide, rangés dans le carnet à l'heure de leur prise. Idempotent : voir
// docs/capture-visite.md et lib/visits/captures.ts.
export async function POST(req: NextRequest, { params }: Params) {
  const session = await auth();
  if (!session?.user?.id) return refus("Non autorisé", 401);
  const userId = session.user.id;
  const { id: visitId } = await params;

  try {
    if (!(await canEditResource("VISIT", visitId, userId))) return refus("Visite introuvable", 404);

    const form = await lireFormulaire(req);
    if (form instanceof NextResponse) return form;
    const chaine = (k: string) => { const v = form.get(k); return typeof v === "string" ? v : ""; };

    const captureId = chaine("captureId");
    if (!UUID.test(captureId)) return refus("Identifiant de capture invalide.");
    const nature = chaine("nature");
    if (nature !== "oeuvre" && nature !== "texte" && nature !== "note") return refus("Nature de capture inconnue.");
    const file = form.get("file");
    const fichier = file instanceof File && file.size > 0 ? file : null;
    if (fichier && fichier.size > QUOTA.MAX_UPLOAD_SIZE_BYTES) return refus("Photo trop lourde.", 413);
    const html = chaine("html");
    if (html.length > HTML_MAX) return refus("Texte trop long.", 413);
    const cadre = json(form.get("cadre"));

    const res = await enregistrerCapture({
      userId, visitId, captureId, nature, html,
      prisLe: normaliserPrise(chaine("prisLe")),
      fichier: fichier && nature !== "note" ? Buffer.from(await fichier.arrayBuffer()) : null,
      nomFichier: fichier?.name?.slice(0, 255),
      cadre: estCadre(cadre) ? (cadre as Cadre) : null,
      titre: chaine("titre"),
      cartel: nature === "texte" && chaine("genre") === "cartel" ? legendeDepuisChamps(json(form.get("champs"))) : undefined,
      placer: chaine("placer") !== "0",
    });
    return NextResponse.json(res);
  } catch (error) {
    return reponseErreur(error, "CAPTURE");
  }
}
