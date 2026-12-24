// Vision sur l'appareil, hors ligne : façade client du worker (docs/capture-visite.md).
//
// Un seul worker, créé au premier besoin. S'il plante, les demandes en cours
// sont rejouées une fois dans un worker neuf, puis sur le thread principal.
// S'il ne sait pas décoder (Safari < 16.4 : pas d'OffscreenCanvas), le thread
// principal décode et lui confie seulement le calcul.
import type { Cadre } from "./types";
import { cadreValide } from "./geometrie";
import { encoder, executer, pixels, type Demande, type Detection, type ImageRGBA, type Resultat } from "./vision.noyau";
import type { Reponse } from "./vision.worker";

export { StabilisateurCadre } from "./stabilisateur";
export type { Detection } from "./vision.noyau";

const RIEN: Detection = { cadre: null, confiance: 0 };
const DELAIS: Record<Demande["op"], number> = { detecter: 10_000, video: 1_500, redresser: 25_000, scoreTexte: 10_000 };
/** Premier message : le worker doit d'abord télécharger et compiler son code. */
const DELAI_DEMARRAGE = 8_000;
/** Après un worker en échec répété, on attend avant de lui redonner sa chance. */
const REPOS_MS = 60_000;

class DelaiDepasse extends Error {}
class WorkerPerdu extends Error {}
class WorkerSansRaster extends Error {}

interface Attente { ok: (r: Resultat) => void; ko: (e: Error) => void; minuterie: ReturnType<typeof setTimeout> }

let worker: Worker | null = null;
let demarre = false;
let pannes = 0;
let reposJusqua = 0;
let rasterWorker = true;
let seq = 0;
const attentes = new Map<number, Attente>();

function abandonner(w: Worker, erreur: Error) {
  if (worker !== w) return; // déjà remplacé
  worker = null;
  try { w.terminate(); } catch { /* déjà mort */ }
  if (++pannes >= 3) { reposJusqua = Date.now() + REPOS_MS; pannes = 0; }
  const enCours = [...attentes.values()];
  attentes.clear();
  for (const a of enCours) { clearTimeout(a.minuterie); a.ko(erreur); }
}

function obtenirWorker(): Worker | null {
  if (worker) return worker;
  if (typeof Worker === "undefined" || Date.now() < reposJusqua) return null;
  try {
    const w = new Worker(new URL("./vision.worker.ts", import.meta.url), { type: "module" });
    demarre = false;
    w.onmessage = (e: MessageEvent<Reponse>) => {
      demarre = true;
      const r = e.data, a = attentes.get(r.id);
      if (!a) return; // réponse arrivée après son délai
      attentes.delete(r.id);
      clearTimeout(a.minuterie);
      if (r.ok) { pannes = 0; a.ok(r.resultat); }
      else a.ko(r.sansRaster ? new WorkerSansRaster(r.message) : new Error(r.message));
    };
    w.onerror = (e) => { e.preventDefault?.(); abandonner(w, new WorkerPerdu(e.message)); };
    w.onmessageerror = () => abandonner(w, new WorkerPerdu("message illisible"));
    worker = w;
    return w;
  } catch {
    reposJusqua = Infinity; // environnement sans module workers
    return null;
  }
}

function envoyer(w: Worker, d: Demande): Promise<Resultat> {
  const id = ++seq;
  return new Promise((ok, ko) => {
    const minuterie = setTimeout(() => {
      // Calcul bloqué : seul un worker neuf libère la file.
      attentes.delete(id);
      ko(new DelaiDepasse(d.op));
      abandonner(w, new WorkerPerdu("worker bloqué"));
    }, DELAIS[d.op] + (demarre ? 0 : DELAI_DEMARRAGE));
    attentes.set(id, { ok, ko, minuterie });
    try { w.postMessage({ ...d, id }); }
    catch (e) { clearTimeout(minuterie); attentes.delete(id); ko(e instanceof Error ? e : new Error(String(e))); }
  });
}

async function traiter(demande: Demande): Promise<Resultat> {
  let d = demande;
  for (let essai = 0; essai < 3; essai++) {
    const w = obtenirWorker();
    if (!w) break;
    if (!rasterWorker && d.source instanceof Blob) {
      d = { ...d, source: await pixels(d) } as Demande;
      if (worker !== w) continue;
    }
    try {
      const r = await envoyer(w, d);
      return typeof r === "object" && "data" in r ? await encoder(r) : r;
    } catch (e) {
      if (e instanceof DelaiDepasse) throw e;       // ne pas figer l'interface à son tour
      if (e instanceof WorkerSansRaster) { rasterWorker = false; continue; }
      if (!(e instanceof WorkerPerdu)) break;       // erreur de calcul ou de décodage
    }
  }
  // Repli : laisse d'abord l'interface se peindre.
  await new Promise((r) => setTimeout(r, 0));
  return executer(d);
}

/** Charge le worker à l'avance (appareil photo ouvert, réseau encore là). */
export function preparerVision(): void { obtenirWorker(); }

/** Cadre de l'œuvre dans une photo. Ne lève jamais : dans le doute, cadre null. */
export async function detecterCadre(blob: Blob): Promise<Detection> {
  try { return (await traiter({ op: "detecter", source: blob })) as Detection; }
  catch { return RIEN; }
}

let videoEnCours: Promise<Detection> | null = null;
/**
 * Détection sur une image du viseur (320 à 640 px de grand côté suffisent).
 * Appelable à volonté : tant qu'une image est en cours d'analyse, l'appel
 * suivant partage son résultat au lieu de s'empiler. Ne lève jamais.
 */
export function detecterCadreVideo(image: ImageData | ImageRGBA): Promise<Detection> {
  videoEnCours ??= traiter({ op: "video", source: { data: image.data, width: image.width, height: image.height } })
    .then((r) => r as Detection, () => RIEN)
    .finally(() => { videoEnCours = null; });
  return videoEnCours;
}

/** Image redressée en JPEG. Lève si l'image est illisible ou le cadre invalide. */
export async function redresser(blob: Blob, cadre: Cadre, opts: { maxDim?: number } = {}): Promise<Blob> {
  if (!cadreValide(cadre)) throw new Error("cadre invalide");
  return (await traiter({ op: "redresser", source: blob, cadre, maxDim: opts.maxDim ?? 2400 })) as Blob;
}

/** Vraisemblance (0..1) que l'image, ou le cadre donné, soit surtout du texte. Ne lève jamais. */
export async function scoreTexte(blob: Blob, cadre?: Cadre | null): Promise<number> {
  try { return (await traiter({ op: "scoreTexte", source: blob, cadre: cadre ?? undefined })) as number; }
  catch { return 0; }
}
