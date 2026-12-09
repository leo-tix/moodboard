import type { CanvasElement } from "./types";
import { buildCachedStroke, drawCachedStroke } from "./pencil";
import { ensureMoodboardFontLoaded } from "./fonts";
import { cropSourceRect, getImageCrop } from "./imageCrop";
import {
  FALLBACK_FONT_FAMILY,
  drawAudioElement,
  drawLinearElement,
  drawShapeElement,
  drawStickyElement,
  drawTextElement,
  fontString,
  roundRectPath,
  type DrawCtx,
} from "./exportShapes";

// ── Constants ─────────────────────────────────────────────────────────────────

const PAD         = 48;    // canvas-unit padding around the content bounding box
const PIXEL_RATIO = 2;     // output resolution multiplier (2× = "retina" quality)
const MAX_DIM     = 4096;  // hard cap (px) to avoid OOM on very large boards
const BORDER_R    = 8;     // canvas-unit border radius matching the editor

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Renders all canvas elements (including StrokeElements) onto an offscreen
 * HTMLCanvasElement and triggers a PNG download in the browser.
 *
 * Images are fetched through /api/proxy-image so that `drawImage` never
 * taints the canvas (same-origin fetch, no CORS headers needed on R2).
 *
 * Stroke elements use the same Path2D cache + per-element matrix transform
 * as the live editor, so exported strokes are pixel-identical to what the
 * user sees on screen.
 */
export async function exportMoodboardAsPng(
  elements: CanvasElement[],
  background: string,
  title: string,
  { transparent = false }: { transparent?: boolean } = {},
): Promise<void> {
  if (typeof window === "undefined") return;

  if (elements.length === 0) {
    const c = makeCanvas(800, 600);
    if (!transparent) {
      const ctx = c.getContext("2d")!;
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, 800, 600);
    }
    triggerDownload(c, title);
    return;
  }

  // ── Bounding box (union of all elements) ──────────────────────────────────
  const allXs = elements.flatMap((e) => [e.x, e.x + e.w]);
  const allYs = elements.flatMap((e) => [e.y, e.y + e.h]);

  const minX = Math.min(...allXs) - PAD;
  const minY = Math.min(...allYs) - PAD;
  const maxX = Math.max(...allXs) + PAD;
  const maxY = Math.max(...allYs) + PAD;
  const bw = maxX - minX;
  const bh = maxY - minY;

  // Scale: try PIXEL_RATIO but clamp so neither dimension exceeds MAX_DIM
  const scale = Math.min(PIXEL_RATIO, MAX_DIM / Math.max(bw, bh));

  const canvas = makeCanvas(Math.round(bw * scale), Math.round(bh * scale));
  const ctx = canvas.getContext("2d")!;

  // ── Background ────────────────────────────────────────────────────────────
  if (!transparent) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  // ── Police : celle du <body> (Geist via next/font), comme l'éditeur ──────
  const fontFamily = resolveFontFamily();
  await ensureFontsLoaded(fontFamily);
  // Polices choisies par élément (texte, post-it, label de forme) : chargées
  // à la demande (preload: false) → attendre leurs fichiers avant de dessiner,
  // sinon le canvas retombe silencieusement sur la police de repli.
  const fontJobs = new Map<string, Array<{ bold?: boolean; italic?: boolean }>>();
  for (const el of elements) {
    if ((el.type === "text" || el.type === "sticky" || el.type === "shape") && el.fontFamily) {
      const v = fontJobs.get(el.fontFamily) ?? [{}];
      if (el.type === "text") v.push({ bold: el.bold, italic: el.italic });
      fontJobs.set(el.fontFamily, v);
    }
  }
  await Promise.all([...fontJobs].map(([id, variants]) => ensureMoodboardFontLoaded(id, variants)));

  // ── Images : chargées en parallèle, un échec ne bloque pas l'export ───────
  const images = new Map<string, HTMLImageElement | null>();
  const keysToLoad = new Set<string>();
  for (const el of elements) {
    if (el.type === "image") keysToLoad.add(el.storageKey);
    else if (el.type === "audio" && el.authorImage) keysToLoad.add(el.authorImage);
  }
  await Promise.all(
    [...keysToLoad].map(async (key) => {
      try {
        images.set(key, await loadProxiedImage(key));
      } catch {
        images.set(key, null);
      }
    }),
  );

  // ── Elements (sorted by effective z-order) ────────────────────────────────
  // Même ordre que l'éditeur : les post-it passent au-dessus (+100 000).
  // Tri stable → à zIndex égal, l'ordre du tableau est conservé.
  const sorted = [...elements].sort((a, b) => {
    const az = a.type === "sticky" ? a.zIndex + 100_000 : a.zIndex;
    const bz = b.type === "sticky" ? b.zIndex + 100_000 : b.zIndex;
    return az - bz;
  });

  // Per-export stroke cache (Path2D is built once per stroke, reused if the
  // export function is called multiple times in the same session).
  const strokeCache = new Map<string, ReturnType<typeof buildCachedStroke>>();

  const d: DrawCtx = { ctx, fontFamily, pxScale: scale };

  for (const el of sorted) {
    const opacity = el.opacity ?? 1;
    if (opacity <= 0 || el.w < 0 || el.h < 0) continue;

    ctx.save();
    ctx.globalAlpha = opacity;

    if (el.type === "stroke") {
      // Per-element matrix: scale + translate from origin bbox to current bbox,
      // then convert moodboard coords → export pixel coords.
      const sid = el.stroke.id;
      if (!strokeCache.has(sid)) strokeCache.set(sid, buildCachedStroke(el.stroke));
      const cached = strokeCache.get(sid)!;

      const sx = el.originW > 0 ? el.w / el.originW : 1;
      const sy = el.originH > 0 ? el.h / el.originH : 1;
      const tx = el.x - el.originX * sx;
      const ty = el.y - el.originY * sy;

      ctx.setTransform(
        scale * sx, 0, 0, scale * sy,
        (tx - minX) * scale,
        (ty - minY) * scale,
      );
      drawCachedStroke(ctx, cached);
      ctx.restore();
      continue;
    }

    // Tous les autres types se dessinent en unités canvas : la matrice
    // ci-dessous convertit planche → pixels d'export (traits, polices et
    // rayons suivent donc automatiquement l'échelle).
    ctx.setTransform(scale, 0, 0, scale, -minX * scale, -minY * scale);

    try {
      switch (el.type) {
        case "color":
          ctx.fillStyle = el.color;
          roundRectPath(ctx, el.x, el.y, el.w, el.h, BORDER_R);
          ctx.fill();
          break;
        case "sticky":
          drawStickyElement(d, el);
          break;
        case "text":
          drawTextElement(d, el);
          break;
        case "shape":
          drawShapeElement(d, el);
          break;
        case "linear":
          drawLinearElement(d, el);
          break;
        case "audio":
          drawAudioElement(d, el, el.authorImage ? images.get(el.authorImage) ?? null : null);
          break;
        case "image": {
          const img = images.get(el.storageKey) ?? null;
          roundRectPath(ctx, el.x, el.y, el.w, el.h, BORDER_R);
          if (img) {
            ctx.clip();
            const crop = getImageCrop(el);
            if (crop && img.naturalWidth > 0 && img.naturalHeight > 0) {
              // Recadrage : rectangle source = zone visible (prime sur objectFit).
              const { sx, sy, sw, sh } = cropSourceRect(crop, img.naturalWidth, img.naturalHeight, el.w, el.h);
              ctx.drawImage(img, sx, sy, sw, sh, el.x, el.y, el.w, el.h);
            } else {
              drawImageCover(ctx, img, el.x, el.y, el.w, el.h, el.objectFit ?? "cover");
            }
          } else {
            // Image indisponible — bloc gris pour que l'export aboutisse
            ctx.fillStyle = "rgba(120,120,140,0.3)";
            ctx.fill();
          }
          break;
        }
      }
    } catch (err) {
      // Un élément mal formé ne doit pas faire échouer tout l'export.
      console.warn(`[export] élément ${el.id} (${el.type}) ignoré`, err);
    }

    ctx.restore();
  }

  // Reset transform after all strokes (which may have set non-identity transforms)
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  triggerDownload(canvas, title);
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width  = w;
  c.height = h;
  return c;
}

function drawImageCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  dx: number, dy: number, dw: number, dh: number,
  fit: "cover" | "contain",
) {
  if (fit === "contain") {
    ctx.drawImage(img, dx, dy, dw, dh);
    return;
  }
  // object-fit: cover — crop to fill
  const ir = img.naturalWidth / img.naturalHeight;
  const dr = dw / dh;
  let sx = 0, sy = 0, sw = img.naturalWidth, sh = img.naturalHeight;
  if (ir > dr) {
    sw = sh * dr;
    sx = (img.naturalWidth  - sw) / 2;
  } else {
    sh = sw / dr;
    sy = (img.naturalHeight - sh) / 2;
  }
  ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
}

/** Famille de police effective du document (celle héritée par l'éditeur). */
function resolveFontFamily(): string {
  try {
    const fam = getComputedStyle(document.body).fontFamily;
    return fam && fam.trim() ? fam : FALLBACK_FONT_FAMILY;
  } catch {
    return FALLBACK_FONT_FAMILY;
  }
}

/**
 * Garantit que les variantes utilisées (normal / gras / italique) sont
 * chargées avant de dessiner — sinon le canvas retombe silencieusement sur
 * la police de secours.
 */
async function ensureFontsLoaded(family: string) {
  if (typeof document === "undefined" || !("fonts" in document)) return;
  try {
    await Promise.all([
      document.fonts.load(fontString(family, 16)),
      document.fonts.load(fontString(family, 16, { bold: true })),
      document.fonts.load(fontString(family, 16, { italic: true })),
      document.fonts.load(fontString(family, 16, { bold: true, italic: true })),
    ]);
    await document.fonts.ready;
  } catch {
    // Pas bloquant : on dessinera avec ce qui est disponible.
  }
}

/**
 * Loads an image for use in canvas drawImage (no CORS tainting).
 *
 * Strategy:
 *  1. Try R2 CDN directly with crossOrigin="anonymous" — zero Vercel bandwidth
 *     when the R2 bucket has CORS configured for the current origin.
 *  2. On failure (local dev, missing CORS header, network error) fall back to
 *     the same-origin proxy /api/proxy-image which always works.
 *
 * This means the function is transparent to environment — no config change
 * needed between local dev and production.
 */
function loadProxiedImage(storageKey: string): Promise<HTMLImageElement> {
  const base     = process.env.NEXT_PUBLIC_R2_PUBLIC_URL ?? "";
  const directUrl = `${base}/${storageKey}`;
  const proxyUrl  = `/api/proxy-image?key=${encodeURIComponent(storageKey)}`;

  return new Promise((resolve, reject) => {
    // Attempt 1 — direct R2 with CORS
    const direct = new Image();
    direct.crossOrigin = "anonymous";
    direct.onload  = () => resolve(direct);
    direct.onerror = () => {
      // Attempt 2 — same-origin proxy (local dev, CORS not yet configured, etc.)
      console.warn(`[export] CORS failed for ${storageKey}, falling back to proxy`);
      const proxy = new Image();
      proxy.onload  = () => resolve(proxy);
      proxy.onerror = () => reject(new Error(`Failed to load image: ${storageKey}`));
      proxy.src = proxyUrl;
    };
    direct.src = directUrl;
  });
}

function triggerDownload(canvas: HTMLCanvasElement, title: string) {
  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a   = document.createElement("a");
    a.href     = url;
    a.download = `${title.replace(/[^\w\s-]/g, "").trim().replace(/\s+/g, "-") || "planche"}.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, "image/png");
}
