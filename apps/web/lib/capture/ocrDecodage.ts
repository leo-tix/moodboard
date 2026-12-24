// Photo → pixels pour l'OCR, dans la page comme dans un worker.

/** Au-delà, la mémoire d'un téléphone souffre sans que la lecture y gagne. */
export const COTE_MAX = 2600;

export async function decoderPhoto(blob: Blob): Promise<{ data: Uint8ClampedArray; width: number; height: number }> {
  const img = await createImageBitmap(blob, { imageOrientation: "from-image" });
  try {
    const k = Math.min(1, COTE_MAX / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * k)), h = Math.max(1, Math.round(img.height * k));
    let ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
    let toile: OffscreenCanvas | HTMLCanvasElement;
    if (typeof OffscreenCanvas !== "undefined") {
      toile = new OffscreenCanvas(w, h);
      ctx = toile.getContext("2d", { willReadFrequently: true });
    } else {
      toile = document.createElement("canvas");
      toile.width = w; toile.height = h;
      ctx = toile.getContext("2d", { willReadFrequently: true });
    }
    if (!ctx) throw new Error("canvas indisponible");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);
    toile.width = 0; toile.height = 0; // libère la surface sans attendre le GC (iOS)
    return { data, width: w, height: h };
  } finally {
    img.close();
  }
}
