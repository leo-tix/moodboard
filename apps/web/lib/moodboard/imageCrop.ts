// Recadrage d'image (ImageElement.crop) — géométrie partagée par l'éditeur,
// la visionneuse, l'export PNG et l'aperçu serveur.
//
// Modèle :
//   - `crop` = zone VISIBLE de l'image source, normalisée 0–1 (x, y, w, h)
//     dans le repère de l'image d'origine (même valeur pour la vignette,
//     qui a le même ratio).
//   - L'élément garde x/y/w/h = la zone visible sur la planche.
//   - Le recadrage PRIME sur objectFit : une image recadrée est toujours
//     rendue en « cover » de la zone recadrée (centrée). Tant que la boîte a
//     le ratio du recadrage (cas normal : redimensionnement proportionnel),
//     on voit exactement la zone ; si la boîte est déformée (Maj + resize),
//     la zone est rognée symétriquement au lieu d'être étirée.
//   - Sans `crop`, le comportement historique est inchangé (cover/contain).
//
// Pas d'import React à l'exécution : ce module est aussi utilisé côté
// serveur (generatePreview, validateur zod).

import type { ImageCrop, ImageElement } from "./types";

export type { ImageCrop };

/** Taille minimale d'un recadrage (fraction de l'image source). */
const MIN_FRACTION = 0.005;
/** En deçà, un recadrage est considéré comme « image entière ». */
const FULL_EPS = 0.001;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/**
 * Valide et normalise une valeur de recadrage venue du JSON (tolérant :
 * renvoie `undefined` au lieu de lever si la valeur est absente/invalide,
 * ou si elle couvre l'image entière).
 */
export function sanitizeCrop(v: unknown): ImageCrop | undefined {
  if (!v || typeof v !== "object") return undefined;
  const r = v as Record<string, unknown>;
  if (!isNum(r.x) || !isNum(r.y) || !isNum(r.w) || !isNum(r.h)) return undefined;
  const x = clamp(r.x, 0, 1);
  const y = clamp(r.y, 0, 1);
  const w = clamp(r.w, 0, 1 - x);
  const h = clamp(r.h, 0, 1 - y);
  if (w < MIN_FRACTION || h < MIN_FRACTION) return undefined;
  if (isFullCrop({ x, y, w, h })) return undefined;
  return { x, y, w, h };
}

export function isFullCrop(c: ImageCrop): boolean {
  return c.x <= FULL_EPS && c.y <= FULL_EPS && c.w >= 1 - FULL_EPS && c.h >= 1 - FULL_EPS;
}

/** Recadrage effectif d'un élément image (undefined = pas de recadrage). */
export function getImageCrop(el: Pick<ImageElement, "crop">): ImageCrop | undefined {
  return sanitizeCrop(el.crop);
}

/**
 * Ratio largeur/hauteur de l'image SOURCE. `aspectRatio` est renseigné à
 * l'ajout de l'image ; à défaut (anciennes planches), on le déduit de la
 * boîte en supposant qu'elle respecte le ratio du recadrage.
 */
export function sourceAspect(
  el: Pick<ImageElement, "aspectRatio" | "w" | "h">,
  crop: ImageCrop | undefined,
): number {
  if (isNum(el.aspectRatio) && el.aspectRatio > 0) return el.aspectRatio;
  const boxAr = el.w > 0 && el.h > 0 ? el.w / el.h : 1;
  return crop ? (boxAr * crop.h) / crop.w : boxAr;
}

/**
 * Ratio à verrouiller pendant le redimensionnement : celui de la zone
 * visible (recadrage), sinon le ratio source historique.
 */
export function imageLockRatio(el: ImageElement): number {
  const crop = getImageCrop(el);
  if (!crop) return isNum(el.aspectRatio) && el.aspectRatio > 0 ? el.aspectRatio : el.w / Math.max(1, el.h);
  return (sourceAspect(el, crop) * crop.w) / crop.h;
}

export type Box = { left: number; top: number; width: number; height: number };

/**
 * Placement de l'image source ENTIÈRE dans la boîte de l'élément (mêmes
 * unités que boxW/boxH) : « cover » de la zone recadrée, centrée.
 * `aspect` = largeur/hauteur de l'image source.
 */
export function cropLayout(crop: ImageCrop, aspect: number, boxW: number, boxH: number): Box {
  // Repère : image source de taille (aspect × 1). s = facteur d'échelle.
  const cw = crop.w * aspect;
  const ch = crop.h;
  const s = Math.max(boxW / cw, boxH / ch);
  const width = aspect * s;
  const height = s;
  const left = boxW / 2 - (crop.x + crop.w / 2) * width;
  const top = boxH / 2 - (crop.y + crop.h / 2) * height;
  return { left, top, width, height };
}

/**
 * Style CSS (pourcentages de la boîte → indépendant du zoom et du conteneur)
 * de l'<img> d'un élément recadré, ou `undefined` sans recadrage.
 */
export function cropImgStyle(el: ImageElement): {
  position: "absolute";
  left: string;
  top: string;
  width: string;
  height: string;
  maxWidth: "none";
  maxHeight: "none";
} | undefined {
  const crop = getImageCrop(el);
  if (!crop || el.w <= 0 || el.h <= 0) return undefined;
  const b = cropLayout(crop, sourceAspect(el, crop), el.w, el.h);
  const pct = (v: number, base: number) => `${(v / base) * 100}%`;
  return {
    position: "absolute",
    left: pct(b.left, el.w),
    top: pct(b.top, el.h),
    width: pct(b.width, el.w),
    height: pct(b.height, el.h),
    maxWidth: "none",
    maxHeight: "none",
  };
}

/**
 * Rectangle SOURCE (pixels de l'image chargée) effectivement visible dans une
 * boîte boxW×boxH — pour `drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh)` ou
 * `sharp().extract()`. Utilise les dimensions réelles de l'image chargée.
 */
export function cropSourceRect(
  crop: ImageCrop,
  natW: number,
  natH: number,
  boxW: number,
  boxH: number,
): { sx: number; sy: number; sw: number; sh: number } {
  const b = cropLayout(crop, natW / natH, boxW, boxH);
  const kx = natW / b.width;
  const ky = natH / b.height;
  const sx = clamp(-b.left * kx, 0, natW);
  const sy = clamp(-b.top * ky, 0, natH);
  const sw = clamp(boxW * kx, 1, natW - sx);
  const sh = clamp(boxH * ky, 1, natH - sy);
  return { sx, sy, sw, sh };
}

/**
 * Patch « Réinitialiser le recadrage » hors mode recadrage : retire `crop`
 * et redonne à la boîte le ratio de l'image entière (largeur conservée,
 * haut-gauche conservé).
 */
export function resetCropPatch(el: ImageElement): Partial<ImageElement> {
  const crop = getImageCrop(el);
  const aspect = sourceAspect(el, crop);
  return { crop: undefined, h: Math.max(1, el.w / aspect) };
}

// ── Géométrie du mode recadrage (coordonnées planche) ─────────────────────────

export type Rect = { x: number; y: number; w: number; h: number };
export type HandleDir = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

/**
 * État initial du mode recadrage : position de l'image entière (`img`) et du
 * cadre visible (`frame`), en coordonnées planche.
 */
export function initialCropState(el: ImageElement, aspect: number): { img: Rect; frame: Rect } {
  const crop = getImageCrop(el);
  if (crop) {
    const b = cropLayout(crop, aspect, el.w, el.h);
    const img = { x: el.x + b.left, y: el.y + b.top, w: b.width, h: b.height };
    return { img, frame: intersect({ x: el.x, y: el.y, w: el.w, h: el.h }, img) };
  }
  const contain = el.objectFit === "contain";
  const s = contain ? Math.min(el.w / aspect, el.h) : Math.max(el.w / aspect, el.h);
  const iw = aspect * s;
  const ih = s;
  const img = { x: el.x + (el.w - iw) / 2, y: el.y + (el.h - ih) / 2, w: iw, h: ih };
  // contain : le cadre épouse l'image (zones vides exclues) ; cover : la boîte.
  return { img, frame: intersect({ x: el.x, y: el.y, w: el.w, h: el.h }, img) };
}

function intersect(a: Rect, b: Rect): Rect {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  return { x, y, w: Math.max(1, x2 - x), h: Math.max(1, y2 - y) };
}

/** Déplace l'image sous le cadre, qui doit rester entièrement couvert. */
export function moveImageUnderFrame(img: Rect, frame: Rect, dx: number, dy: number): Rect {
  const x = clamp(img.x + dx, frame.x + frame.w - img.w, frame.x);
  const y = clamp(img.y + dy, frame.y + frame.h - img.h, frame.y);
  return { ...img, x, y };
}

/**
 * Redimensionne le cadre depuis une poignée, borné à l'image. `keepRatio`
 * (Maj) conserve les proportions du cadre pour les poignées de coin.
 */
export function resizeFrame(
  fr: Rect,
  img: Rect,
  dir: HandleDir,
  dx: number,
  dy: number,
  keepRatio: boolean,
  minSize: number,
): Rect {
  const minW = Math.min(minSize, img.w);
  const minH = Math.min(minSize, img.h);
  const hasW = dir.includes("w");
  const hasE = dir.includes("e");
  const hasN = dir.includes("n");
  const hasS = dir.includes("s");

  if (keepRatio && dir.length === 2 && fr.w > 0 && fr.h > 0) {
    // Coin opposé fixe, facteur d'échelle borné par l'image.
    const ax = hasW ? fr.x + fr.w : fr.x;
    const ay = hasN ? fr.y + fr.h : fr.y;
    const kx = (fr.w + (hasW ? -dx : dx)) / fr.w;
    const ky = (fr.h + (hasN ? -dy : dy)) / fr.h;
    let k = Math.max(kx, ky);
    const availW = hasW ? ax - img.x : img.x + img.w - ax;
    const availH = hasN ? ay - img.y : img.y + img.h - ay;
    k = Math.min(k, availW / fr.w, availH / fr.h);
    k = Math.max(k, minW / fr.w, minH / fr.h);
    const w = fr.w * k;
    const h = fr.h * k;
    return { x: hasW ? ax - w : ax, y: hasN ? ay - h : ay, w, h };
  }

  let x1 = fr.x;
  let y1 = fr.y;
  let x2 = fr.x + fr.w;
  let y2 = fr.y + fr.h;
  if (hasW) x1 = clamp(fr.x + dx, img.x, x2 - minW);
  if (hasE) x2 = clamp(x2 + dx, x1 + minW, img.x + img.w);
  if (hasN) y1 = clamp(fr.y + dy, img.y, y2 - minH);
  if (hasS) y2 = clamp(y2 + dy, y1 + minH, img.y + img.h);
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/** Convertit l'état du mode recadrage en patch d'élément (undo via l'appelant). */
export function cropStateToPatch(img: Rect, frame: Rect): Pick<ImageElement, "x" | "y" | "w" | "h" | "crop"> {
  const crop = sanitizeCrop({
    x: (frame.x - img.x) / img.w,
    y: (frame.y - img.y) / img.h,
    w: frame.w / img.w,
    h: frame.h / img.h,
  });
  return { x: frame.x, y: frame.y, w: frame.w, h: frame.h, crop };
}
