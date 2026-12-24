// Envoi d'une capture au serveur (docs/capture-visite.md, « API »). Commun aux
// visites en ligne (file d'attente) et aux visites créées hors ligne (synchro).
// Rejouable sans risque : l'identifiant du contenu dérive de celui de la
// capture, le serveur renvoie ce qu'il a déjà.

import type { Cadre } from "@/lib/capture/types";
import type { BentoTile } from "@/lib/visits/bentoTypes";
import { delaiEnvoi, fetchAvecDelai, lireReponse } from "./http";

export interface CaptureAEnvoyer {
  captureId: string;
  prisLe: number;
  nature: "oeuvre" | "texte" | "note";
  fichier?: Blob;
  filename?: string;
  cadre?: Cadre | null;
  titre?: string;
  html?: string;
  genre?: string;
  champs?: unknown;
}

export interface CaptureEnvoyee {
  type: "image" | "note";
  id: string;
  tile?: BentoTile;
}

/** `placer: false` — la disposition sera écrite par l'appelant. */
export async function envoyerCapture(
  visitId: string,
  c: CaptureAEnvoyer,
  { placer = true }: { placer?: boolean } = {},
): Promise<CaptureEnvoyee> {
  const fd = new FormData();
  fd.append("captureId", c.captureId);
  fd.append("prisLe", String(c.prisLe));
  fd.append("nature", c.nature);
  if (c.fichier) fd.append("file", c.fichier, c.filename ?? "capture.jpg");
  if (c.cadre) fd.append("cadre", JSON.stringify(c.cadre));
  if (c.titre) fd.append("titre", c.titre);
  if (c.html) fd.append("html", c.html);
  if (c.genre) fd.append("genre", c.genre);
  if (c.champs) fd.append("champs", JSON.stringify(c.champs));
  if (!placer) fd.append("placer", "0");
  const res = await fetchAvecDelai(
    `/api/visits/${visitId}/captures`,
    { method: "POST", body: fd },
    delaiEnvoi(c.fichier?.size ?? 0),
  );
  const rep = await lireReponse<Partial<CaptureEnvoyee>>(res, "Envoi de la capture");
  if (!rep.id || !rep.type) throw new Error("Le serveur n'a pas confirmé la capture.");
  return rep as CaptureEnvoyee;
}
