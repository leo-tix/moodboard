import { NextResponse } from "next/server";
import { ImportDecodeError } from "@/lib/image/persistImport";
import { ConflitImage, RefusImage } from "@/lib/image/erreurs";
import { VisiteIntrouvable } from "@/lib/visits/placerTuile";

// Le téléphone décide sur le CODE : 4xx = refus définitif (il cesse de
// réessayer et montre le message), 5xx = passager (il garde et réessaie). Tout
// ce qui n'est pas un refus explicite doit donc sortir en 5xx.
export function reponseErreur(error: unknown, contexte: string): NextResponse {
  if (error instanceof RefusImage) return NextResponse.json({ error: error.message }, { status: error.status });
  if (error instanceof ImportDecodeError) return NextResponse.json({ error: error.message }, { status: 422 });
  if (error instanceof VisiteIntrouvable) return NextResponse.json({ error: error.message }, { status: 404 });
  if (error instanceof ConflitImage) {
    return NextResponse.json({ error: "Photo en cours de modification — réessaie dans un instant." }, { status: 503 });
  }
  console.error(`[${contexte}]`, error);
  return NextResponse.json({ error: "Erreur passagère du serveur. Réessaie." }, { status: 500 });
}

/** Corps multipart. Un corps illisible est presque toujours un envoi coupé en
 *  route : 408, que le téléphone sait rejouable. */
export async function lireFormulaire(req: Request): Promise<FormData | NextResponse> {
  try {
    return await req.formData();
  } catch {
    return NextResponse.json({ error: "Envoi interrompu." }, { status: 408 });
  }
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
