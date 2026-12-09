import sharp from "sharp";
import { getImageUrl } from "@/lib/storage/urls";
import { cropSourceRect, getImageCrop } from "@/lib/moodboard/imageCrop";
import type { CanvasElement, StrokeElement } from "@/lib/moodboard/types";
import { brushFor } from "@/lib/moodboard/brushes";

// Génère une VIGNETTE (webp) d'une planche côté serveur, sans navigateur ni
// canvas : on récupère les miniatures R2 et on les composite avec sharp. Le
// résultat est stocké sur R2 (previewKey) → les listes affichent l'aperçu via
// une simple <img> au lieu de télécharger tout `canvasData` (economie d'egress).
//
// La mise en page reproduit MoodboardPreview : boîte englobante de tous les
// éléments, mise à l'échelle pour tenir dans le cadre 16:9 avec une marge.

const OUT_W = 800;
const OUT_H = 450;
const PAD = OUT_W * 0.05;
const MAX_ELEMENTS = 80;

type RGBA = { r: number; g: number; b: number; alpha: number };

function hexToRgba(hex: string, alpha = 1): RGBA {
  let h = (hex || "").trim().replace(/^#/, "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  if (h.length === 8) {
    const a = parseInt(h.slice(6, 8), 16) / 255;
    h = h.slice(0, 6);
    alpha = a;
  }
  if (h.length !== 6 || /[^0-9a-fA-F]/.test(h)) return { r: 20, g: 20, b: 20, alpha };
  return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), alpha };
}

async function fetchBuffer(url: string): Promise<Buffer | null> {
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    return Buffer.from(await r.arrayBuffer());
  } catch {
    return null;
  }
}

const SAFE_COLOR_RE = /^(#[0-9a-f]{3,8}|rgba?\([\d.,%\s/]+\))$/i;

/**
 * Trait de dessin → SVG plein cadre (polyligne arrondie, épaisseur moyenne
 * du pinceau, opacité du pinceau × opacité d'élément). Approximation légère
 * du rendu canvas (pas de pression) suffisante pour une vignette.
 */
function strokeSvg(
  el: StrokeElement,
  toPreview: (x: number, y: number) => [number, number],
  scale: number,
): Buffer | null {
  const st = el.stroke;
  const pts = Array.isArray(st?.points) ? st.points : [];
  if (pts.length === 0) return null;
  const sx = el.originW > 0 ? el.w / el.originW : 1;
  const sy = el.originH > 0 ? el.h / el.originH : 1;
  const tx = el.x - el.originX * sx;
  const ty = el.y - el.originY * sy;
  const step = Math.max(1, Math.ceil(pts.length / 400));
  const coords: string[] = [];
  const push = (px: number, py: number) => {
    const [x, y] = toPreview(px * sx + tx, py * sy + ty);
    if (Number.isFinite(x) && Number.isFinite(y)) coords.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  };
  for (let i = 0; i < pts.length; i += step) {
    const p = pts[i];
    if (typeof p?.x === "number" && typeof p?.y === "number") push(p.x, p.y);
  }
  const last = pts[pts.length - 1];
  if (step > 1 && typeof last?.x === "number" && typeof last?.y === "number") push(last.x, last.y);
  if (coords.length === 0) return null;
  if (coords.length === 1) coords.push(coords[0]);
  const brush = brushFor(st.tool);
  const width = Math.max(0.6, (st.width || 1) * brush.sizeFactor * 0.75 * Math.sqrt(Math.abs(sx * sy)) * scale);
  const color = typeof st.color === "string" && SAFE_COLOR_RE.test(st.color.trim()) ? st.color.trim() : "#ffffff";
  const brushOpacity = typeof st.opacity === "number" && Number.isFinite(st.opacity) ? st.opacity : brush.defaultOpacity;
  const opacity = Math.max(0, Math.min(1, brushOpacity * (el.opacity ?? 1)));
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${OUT_W}" height="${OUT_H}">` +
    `<polyline points="${coords.join(" ")}" fill="none" stroke="${color}" stroke-opacity="${opacity.toFixed(2)}" ` +
    `stroke-width="${width.toFixed(2)}" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  return Buffer.from(svg);
}

/** Retourne le webp de l'aperçu, ou null si la planche est vide / échec total. */
export async function generateBoardPreview(canvasData: CanvasElement[], background: string): Promise<Buffer | null> {
  const els = (canvasData ?? []).filter((e) => e && typeof e.x === "number");
  if (els.length === 0) return null;

  const minX = Math.min(...els.map((e) => e.x));
  const minY = Math.min(...els.map((e) => e.y));
  const maxX = Math.max(...els.map((e) => e.x + e.w));
  const maxY = Math.max(...els.map((e) => e.y + e.h));
  const bw = Math.max(1, maxX - minX);
  const bh = Math.max(1, maxY - minY);
  const scale = Math.min((OUT_W - PAD * 2) / bw, (OUT_H - PAD * 2) / bh);
  const offsetX = (OUT_W - bw * scale) / 2;
  const offsetY = (OUT_H - bh * scale) / 2;

  const sorted = [...els]
    .sort((a, b) => {
      const az = a.type === "sticky" ? a.zIndex + 100000 : a.zIndex;
      const bz = b.type === "sticky" ? b.zIndex + 100000 : b.zIndex;
      return az - bz;
    })
    .slice(0, MAX_ELEMENTS);

  const box = (el: CanvasElement) => {
    let px = Math.round((el.x - minX) * scale + offsetX);
    let py = Math.round((el.y - minY) * scale + offsetY);
    let pw = Math.round(el.w * scale);
    let ph = Math.round(el.h * scale);
    px = Math.max(0, Math.min(px, OUT_W - 1));
    py = Math.max(0, Math.min(py, OUT_H - 1));
    pw = Math.max(1, Math.min(pw, OUT_W - px));
    ph = Math.max(1, Math.min(ph, OUT_H - py));
    return { px, py, pw, ph };
  };

  // Construit chaque calque EN PARALLÈLE (les fetch R2 des images dominent la
  // durée sur Vercel — les enchaîner en série est le vrai coût). L'ordre z est
  // préservé car on garde l'index et on trie les composites ensuite.
  const layers = await Promise.all(
    sorted.map(async (el, i): Promise<(sharp.OverlayOptions & { z: number }) | null> => {
      const { px, py, pw, ph } = box(el);
      if (el.type === "stroke") {
        const svg = strokeSvg(
          el,
          (x, y) => [(x - minX) * scale + offsetX, (y - minY) * scale + offsetY],
          scale,
        );
        return svg ? { input: svg, left: 0, top: 0, z: i } : null;
      }
      if (el.type === "image") {
        const buf = await fetchBuffer(getImageUrl(el.thumbnailKey ?? el.storageKey));
        if (!buf) return null;
        try {
          // Recadrage : on extrait d'abord la zone visible (prime sur objectFit).
          const crop = getImageCrop(el);
          if (crop) {
            // Décodage brut, orientation EXIF appliquée avant mesure.
            const { info, data } = await sharp(buf).rotate().raw().toBuffer({ resolveWithObject: true });
            const r = cropSourceRect(crop, info.width, info.height, el.w, el.h);
            const left = Math.max(0, Math.min(info.width - 1, Math.round(r.sx)));
            const top = Math.max(0, Math.min(info.height - 1, Math.round(r.sy)));
            const width = Math.max(1, Math.min(info.width - left, Math.round(r.sw)));
            const height = Math.max(1, Math.min(info.height - top, Math.round(r.sh)));
            const resized = await sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } })
              .extract({ left, top, width, height })
              .resize(pw, ph, { fit: "cover" })
              .png()
              .toBuffer();
            return { input: resized, left: px, top: py, z: i };
          }
          const resized = await sharp(buf).resize(pw, ph, { fit: el.objectFit === "contain" ? "contain" : "cover", background: { r: 0, g: 0, b: 0, alpha: 0 } }).toBuffer();
          return { input: resized, left: px, top: py, z: i };
        } catch { return null; }
      }
      let fill: RGBA | null = null;
      if (el.type === "color") fill = hexToRgba(el.color);
      else if (el.type === "sticky") fill = hexToRgba(el.backgroundColor);
      else if (el.type === "shape" && el.fillColor && el.fillColor !== "transparent") fill = hexToRgba(el.fillColor);
      else if (el.type === "text") fill = { ...hexToRgba(el.color), alpha: 0.15 };
      if (!fill) return null;
      try {
        const rect = await sharp({ create: { width: pw, height: ph, channels: 4, background: fill } }).png().toBuffer();
        return { input: rect, left: px, top: py, z: i };
      } catch { return null; }
    }),
  );

  const composites: sharp.OverlayOptions[] = layers
    .filter((l): l is sharp.OverlayOptions & { z: number } => l !== null)
    .sort((a, b) => a.z - b.z)
    .map(({ z, ...rest }) => { void z; return rest; });

  const bg = hexToRgba(background || "#0a0a0a", 1);
  return sharp({ create: { width: OUT_W, height: OUT_H, channels: 4, background: bg } })
    .composite(composites)
    .webp({ quality: 72 })
    .toBuffer();
}
