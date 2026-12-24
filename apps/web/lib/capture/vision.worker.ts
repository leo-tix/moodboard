/// <reference lib="webworker" />
// Worker de vision : décode, détecte et redresse hors du thread principal, pour
// que l'appareil photo reste fluide (docs/capture-visite.md).
import { calculer, encoder, pixels, SansRaster, type Demande, type Resultat } from "./vision.noyau";

export type Reponse =
  | { id: number; ok: true; resultat: Resultat }
  | { id: number; ok: false; sansRaster: boolean; message: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = async (e: MessageEvent<Demande & { id: number }>) => {
  const d = e.data, id = d.id;
  const repondre = (r: Reponse, transfert: Transferable[] = []) => scope.postMessage(r, transfert);
  try {
    const r = calculer(d, await pixels(d));
    if (typeof r === "object" && "data" in r) {
      let blob: Blob | null = null;
      // Pas d'encodeur ici (Safari < 16.4) : le thread principal finira.
      try { blob = await encoder(r); } catch { /* pixels rendus tels quels */ }
      if (blob) repondre({ id, ok: true, resultat: blob });
      else repondre({ id, ok: true, resultat: r }, [r.data.buffer as ArrayBuffer]);
      return;
    }
    repondre({ id, ok: true, resultat: r });
  } catch (err) {
    repondre({ id, ok: false, sansRaster: err instanceof SansRaster, message: err instanceof Error ? err.message : String(err) });
  }
};
