// Opérations de vision communes au worker et au repli sur le thread principal :
// décodage, détection, redressement, score de texte. Aucun état global de page.
import type { Cadre } from "./types";
import { CADRE_PLEIN, cadreValide, dimensionsRedressees, redresserPixels } from "./geometrie";
import { detecterCadrePixels, scoreTextePixels, type ImageRGBA } from "./detection";

export type { ImageRGBA };
export interface Detection { cadre: Cadre | null; confiance: number }
export type Source = Blob | ImageRGBA;

export type Demande =
  | { op: "detecter"; source: Source }
  | { op: "video"; source: ImageRGBA }
  | { op: "redresser"; source: Source; cadre: Cadre; maxDim: number }
  | { op: "scoreTexte"; source: Source; cadre?: Cadre };
export type Resultat = Detection | Blob | ImageRGBA | number;

/** Le contexte (worker ancien…) ne sait pas décoder ou encoder : au thread principal de le faire. */
export class SansRaster extends Error {}

type Toile = HTMLCanvasElement | OffscreenCanvas;
type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Côté utile à la détection ; elle réduit ensuite elle-même par moyenne de surface. */
export const COTE_DETECTION = 960;
const COTE_TEXTE = 1100;
/** iOS refuse les canvas au-delà de 16,7 Mpx. */
const PIXELS_MAX = 12_500_000;
const QUALITE = 0.92;

function toile(w: number, h: number): { c: Toile; ctx: Ctx } {
  let c: Toile;
  if (typeof OffscreenCanvas !== "undefined") c = new OffscreenCanvas(w, h);
  else if (typeof document !== "undefined") {
    c = document.createElement("canvas");
    c.width = w; c.height = h;
  } else throw new SansRaster("canvas indisponible");
  const ctx = c.getContext("2d", { willReadFrequently: true }) as Ctx | null;
  if (!ctx) throw new SansRaster("contexte 2d indisponible");
  return { c, ctx };
}

/** Rend tout de suite la mémoire du canvas (iOS la garde sinon jusqu'au GC). */
const liberer = (c: Toile) => { c.width = 0; c.height = 0; };

// JPEG 2×1 portant l'orientation EXIF 6 : lu correctement, il mesure 1×2.
const JPEG_TOURNE =
  "/9j/4QAiRXhpZgAASUkqAAgAAAABABIBAwABAAAABgAAAAAAAAD/2wBDAFA3PEY8MlBGQUZaVVBfeMiCeG5uePWvuZHI////////////////////////////////////////////////////2wBDAVVaWnhpeOuCguv/////////////////////////////////////////////////////////////////////////wAARCAABAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAT/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/ALQAf//Z";
let exifRespecte: Promise<boolean> | null = null;
/** Certains Safari ignorent l'orientation EXIF dans createImageBitmap : on vérifie au lieu de supposer. */
function bitmapRespecteExif(): Promise<boolean> {
  exifRespecte ??= (async () => {
    try {
      const octets = Uint8Array.from(atob(JPEG_TOURNE), (c) => c.charCodeAt(0));
      const b = await createImageBitmap(new Blob([octets], { type: "image/jpeg" }), { imageOrientation: "from-image" });
      const ok = b.width === 1 && b.height === 2;
      b.close();
      return ok;
    } catch { return false; }
  })();
  return exifRespecte;
}

async function ouvrir(blob: Blob): Promise<{ src: CanvasImageSource; w: number; h: number; fermer: () => void }> {
  if (typeof createImageBitmap === "function" && (await bitmapRespecteExif())) {
    try {
      const b = await createImageBitmap(blob, { imageOrientation: "from-image" });
      return { src: b, w: b.width, h: b.height, fermer: () => b.close() };
    } catch (e) {
      // Format que seul <img> sait lire, ou mémoire : dernière chance plus bas.
      if (typeof document === "undefined") throw new SansRaster(String(e));
    }
  }
  if (typeof document === "undefined") throw new SansRaster("décodage indisponible");
  // <img> applique toujours l'orientation EXIF.
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return { src: img, w: img.naturalWidth, h: img.naturalHeight, fermer: () => URL.revokeObjectURL(url) };
  } catch (e) { URL.revokeObjectURL(url); throw e; }
}

/** Décode en pixels, à une échelle choisie d'après les dimensions réelles. */
async function decoder(blob: Blob, echelle: (w: number, h: number) => number): Promise<ImageRGBA> {
  const o = await ouvrir(blob);
  try {
    if (!o.w || !o.h) throw new Error("image vide");
    const k = Math.min(1, echelle(o.w, o.h), Math.sqrt(PIXELS_MAX / (o.w * o.h)));
    const W = Math.max(1, Math.round(o.w * k)), H = Math.max(1, Math.round(o.h * k));
    // Réductions successives par moitié : évite le crénelage des filtres bilinéaires.
    let src = o.src, w = o.w, h = o.h, avant: Toile | null = null;
    while (w > W * 2.2 && h > H * 2.2) {
      const nw = Math.max(W, Math.round(w / 2)), nh = Math.max(H, Math.round(h / 2));
      const t = toile(nw, nh);
      t.ctx.imageSmoothingQuality = "high";
      t.ctx.drawImage(src, 0, 0, w, h, 0, 0, nw, nh);
      if (avant) liberer(avant);
      avant = t.c; src = t.c; w = nw; h = nh;
    }
    const { c, ctx } = toile(W, H);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(src, 0, 0, w, h, 0, 0, W, H);
    if (avant) liberer(avant);
    const px = ctx.getImageData(0, 0, W, H);
    liberer(c);
    return { data: px.data, width: W, height: H };
  } finally { o.fermer(); }
}

const versGrandCote = (n: number) => (w: number, h: number) => n / Math.max(w, h);

/** Échelle de décodage par opération : jamais plus de pixels que nécessaire. */
function echelle(d: Demande): (w: number, h: number) => number {
  if (d.op === "redresser") return (w, h) => {
    const n = dimensionsRedressees(d.cadre, w, h);
    return (d.maxDim * 1.5) / Math.max(n.width, n.height);
  };
  if (d.op === "scoreTexte") return (w, h) => {
    const n = dimensionsRedressees(d.cadre ?? CADRE_PLEIN, w, h);
    return (COTE_TEXTE * 1.2) / Math.max(n.width, n.height);
  };
  return versGrandCote(COTE_DETECTION);
}

export async function pixels(d: Demande): Promise<ImageRGBA> {
  return d.source instanceof Blob ? decoder(d.source, echelle(d)) : d.source;
}

/** Encode en JPEG (Safari ne sait pas écrire le WebP : il rendrait un PNG énorme). */
export async function encoder(img: ImageRGBA): Promise<Blob> {
  const { c, ctx } = toile(img.width, img.height);
  ctx.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  try {
    if ("convertToBlob" in c) return await c.convertToBlob({ type: "image/jpeg", quality: QUALITE });
    return await new Promise<Blob>((ok, ko) =>
      (c as HTMLCanvasElement).toBlob((b) => (b ? ok(b) : ko(new Error("encodage impossible"))), "image/jpeg", QUALITE));
  } finally { liberer(c); }
}

/** Calcul pur ; `redresser` rend des pixels, à encoder par l'appelant. */
export function calculer(d: Demande, img: ImageRGBA): Detection | ImageRGBA | number {
  switch (d.op) {
    case "detecter":
    case "video":
      return detecterCadrePixels(img);
    case "redresser":
      return redresserPixels({ ...img, channels: 4 }, d.cadre, { maxDim: d.maxDim });
    case "scoreTexte": {
      const vise = d.cadre && cadreValide(d.cadre)
        ? redresserPixels({ ...img, channels: 4 }, d.cadre, { maxDim: COTE_TEXTE }) : img;
      return scoreTextePixels(vise);
    }
  }
}

/** Chaîne complète dans le contexte courant. */
export async function executer(d: Demande): Promise<Resultat> {
  const r = calculer(d, await pixels(d));
  return typeof r === "object" && "data" in r ? encoder(r) : r;
}
