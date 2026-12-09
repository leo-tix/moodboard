import type {
  AudioElement,
  LinearElement,
  ShapeElement,
  StickyElement,
  TextElement,
} from "./types";
import {
  applyCommands,
  arrowheadShape,
  dashArray,
  endAngles,
  linearCommands,
  shapePolygon,
  trimForArrowheads,
  type ArrowheadKind,
} from "./shapeGeometry";
import { resolveFontFamilyForCanvas } from "./fonts";
import {
  TEXT_PAD_X,
  TEXT_PAD_Y,
  TEXT_WRAP_SLACK,
  hasTextBackground,
  isAutoWidthText,
  textLetterSpacingEm,
  textLineHeight,
} from "./text";

// ── Rendu canvas 2D des éléments "vectoriels" de la planche ──────────────────
//
// Chaque fonction dessine en UNITÉS CANVAS (coordonnées de la planche) : c'est
// l'appelant (export.ts) qui pose la matrice planche → pixels d'export. Les
// épaisseurs de trait, tailles de police, rayons… s'écrivent donc avec les
// mêmes valeurs que dans le rendu SVG/DOM de l'éditeur (ElementContent dans
// MoodboardEditor.tsx), ce qui garantit un export fidèle à l'écran.
//
// Seules exceptions : les ombres (shadowBlur/shadowOffset) ne suivent PAS la
// matrice courante — l'appelant fournit `pxScale` pour les convertir.

/** Famille de police par défaut si celle du document est introuvable. */
export const FALLBACK_FONT_FAMILY = "system-ui, -apple-system, sans-serif";

/** Contexte partagé par les fonctions de dessin d'un export. */
export interface DrawCtx {
  ctx: CanvasRenderingContext2D;
  /** Famille de police résolue (celle du <body>, donc celle de l'éditeur). */
  fontFamily: string;
  /** Facteur unités canvas → pixels d'export (pour les ombres). */
  pxScale: number;
}

// ── Utilitaires ──────────────────────────────────────────────────────────────

/** Motif de pointillés identique au `strokeDasharray` de l'éditeur. */
export function dashFor(style: "solid" | "dashed" | "dotted", sw: number): number[] {
  return dashArray(style, sw);
}

/** Chaîne `ctx.font` (style, graisse, taille, famille). */
export function fontString(
  family: string,
  size: number,
  { bold = false, italic = false }: { bold?: boolean; italic?: boolean } = {},
): string {
  return `${italic ? "italic " : ""}${bold ? "bold " : ""}${size}px ${family}`;
}

/** Chemin de rectangle arrondi (rayon borné comme le `rx` SVG / CSS). */
export function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number, y: number, w: number, h: number, r: number,
) {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.arcTo(x + w, y, x + w, y + rad, rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.arcTo(x + w, y + h, x + w - rad, y + h, rad);
  ctx.lineTo(x + rad, y + h);
  ctx.arcTo(x, y + h, x, y + h - rad, rad);
  ctx.lineTo(x, y + rad);
  ctx.arcTo(x, y, x + rad, y, rad);
  ctx.closePath();
}

/**
 * Découpe un texte en lignes à la largeur `maxW`, à la manière de
 * `white-space: pre-wrap; word-break: break-word` : les \n sont respectés,
 * la coupure se fait aux espaces, et un mot plus large que la boîte est
 * cassé caractère par caractère. La police doit déjà être posée sur `ctx`.
 */
export function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const out: string[] = [];
  const fits = (s: string) => ctx.measureText(s).width <= maxW;

  for (const paragraph of text.split("\n")) {
    const words = paragraph.split(" ");
    let line = "";
    let first = true;
    for (const word of words) {
      const candidate = first ? word : `${line} ${word}`;
      if (fits(candidate)) {
        line = candidate;
        first = false;
        continue;
      }
      // Le mot ne tient pas sur la ligne courante : on la pousse.
      if (!first && line) out.push(line);
      // Mot isolé trop large → coupure par caractère.
      let rest = word;
      while (rest && !fits(rest)) {
        let n = 1;
        while (n < rest.length && fits(rest.slice(0, n + 1))) n++;
        out.push(rest.slice(0, n));
        rest = rest.slice(n);
      }
      line = rest;
      first = false;
    }
    out.push(line);
  }
  return out;
}

/**
 * Dessine des lignes déjà découpées dans une boîte, chaque ligne centrée
 * verticalement dans sa hauteur de ligne (comme le line-height CSS).
 */
function drawLines(
  ctx: CanvasRenderingContext2D,
  lines: string[],
  boxX: number, boxW: number, top: number, lineH: number,
  align: "left" | "center" | "right",
) {
  ctx.textBaseline = "middle";
  ctx.textAlign = align;
  const ax = align === "center" ? boxX + boxW / 2 : align === "right" ? boxX + boxW : boxX;
  lines.forEach((l, i) => {
    if (l) ctx.fillText(l, ax, top + i * lineH + lineH / 2);
  });
}

/** Famille réelle pour un identifiant de police d'élément (absent → police du document). */
function familyFor(d: DrawCtx, fontId: string | undefined): string {
  return fontId ? resolveFontFamilyForCanvas(fontId) : d.fontFamily;
}

// ── Texte ────────────────────────────────────────────────────────────────────

/**
 * Bloc texte — mêmes règles que le rendu DOM (lib/moodboard/text.ts) :
 * padding 2px 4px, interlignage, espacement des lettres (em), police,
 * largeur auto (retours uniquement aux \n) ou fixe (retour à la ligne à la
 * zone utile + TEXT_WRAP_SLACK), fond, souligné / barré.
 */
export function drawTextElement(d: DrawCtx, el: TextElement) {
  const { ctx } = d;
  const padX = TEXT_PAD_X, padY = TEXT_PAD_Y;

  if (hasTextBackground(el)) {
    ctx.fillStyle = el.backgroundColor!;
    roundRectPath(ctx, el.x, el.y, el.w, el.h, 8);
    ctx.fill();
  }

  ctx.font = fontString(familyFor(d, el.fontFamily), el.fontSize, { bold: el.bold, italic: el.italic });
  const ls = textLetterSpacingEm(el) * el.fontSize;
  // ctx.letterSpacing : Chrome 99+, Safari 18+, Firefox 115+ — ignoré ailleurs.
  const lsCtx = ctx as CanvasRenderingContext2D & { letterSpacing?: string };
  if (ls && "letterSpacing" in lsCtx) lsCtx.letterSpacing = `${ls}px`;
  ctx.fillStyle = el.color;

  const innerW = Math.max(1, el.w - padX * 2);
  const lines = isAutoWidthText(el)
    ? (el.content || "").split("\n")
    : wrapLines(ctx, el.content || "", innerW + TEXT_WRAP_SLACK);
  const lineH = el.fontSize * textLineHeight(el);
  const align = el.textAlign ?? "left";
  drawLines(ctx, lines, el.x + padX, innerW, el.y + padY, lineH, align);

  if (el.underline || el.strike) {
    // Traits à la manière de text-decoration : épaisseur ~ taille / 16.
    const thick = Math.max(1, el.fontSize / 16);
    lines.forEach((l, i) => {
      if (!l) return;
      const lw = ctx.measureText(l).width;
      const x0 = align === "center" ? el.x + padX + (innerW - lw) / 2
        : align === "right" ? el.x + padX + innerW - lw
        : el.x + padX;
      const mid = el.y + padY + i * lineH + lineH / 2;
      if (el.underline) ctx.fillRect(x0, mid + el.fontSize * 0.38, lw, thick);
      if (el.strike) ctx.fillRect(x0, mid - thick / 2, lw, thick);
    });
  }
  if (ls && "letterSpacing" in lsCtx) lsCtx.letterSpacing = "0px";
}

// ── Post-it ──────────────────────────────────────────────────────────────────

/** Post-it : fond arrondi + ombre, texte 14px leading-relaxed, padding 12px. */
export function drawStickyElement(d: DrawCtx, el: StickyElement) {
  const { ctx, pxScale } = d;
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.2)";
  ctx.shadowOffsetX = 2 * pxScale;
  ctx.shadowOffsetY = 3 * pxScale;
  ctx.shadowBlur = 8 * pxScale;
  ctx.fillStyle = el.backgroundColor;
  roundRectPath(ctx, el.x, el.y, el.w, el.h, 8);
  ctx.fill();
  ctx.restore();

  const pad = 12, fs = 14;
  ctx.save();
  roundRectPath(ctx, el.x, el.y, el.w, el.h, 8);
  ctx.clip();
  ctx.font = fontString(familyFor(d, el.fontFamily), fs);
  ctx.fillStyle = el.textColor;
  const innerW = Math.max(1, el.w - pad * 2);
  drawLines(ctx, wrapLines(ctx, el.content || "", innerW), el.x + pad, innerW, el.y + pad, fs * 1.625, "left");
  ctx.restore();
}

// ── Formes ───────────────────────────────────────────────────────────────────

/** Rectangle / ellipse / losange / triangle / étoile, avec remplissage, contour stylé et label. */
export function drawShapeElement(d: DrawCtx, el: ShapeElement) {
  const { ctx } = d;
  const sw = el.strokeWidth;
  const half = sw / 2;
  const { x, y, w, h } = el;

  const path = new Path2D();
  if (el.shape === "rectangle") {
    // SVG : <rect x=half y=half width=100%-sw height=100%-sw rx=cornerRadius>
    const rw = Math.max(0, w - sw), rh = Math.max(0, h - sw);
    const r = Math.max(0, Math.min(el.cornerRadius ?? 0, rw / 2, rh / 2));
    const rx = x + half, ry = y + half;
    if (r > 0) {
      path.moveTo(rx + r, ry);
      path.lineTo(rx + rw - r, ry);
      path.arcTo(rx + rw, ry, rx + rw, ry + r, r);
      path.lineTo(rx + rw, ry + rh - r);
      path.arcTo(rx + rw, ry + rh, rx + rw - r, ry + rh, r);
      path.lineTo(rx + r, ry + rh);
      path.arcTo(rx, ry + rh, rx, ry + rh - r, r);
      path.lineTo(rx, ry + r);
      path.arcTo(rx, ry, rx + r, ry, r);
      path.closePath();
    } else {
      path.rect(rx, ry, rw, rh);
    }
  } else if (el.shape === "ellipse") {
    // SVG : <ellipse cx=50% cy=50% rx=50%-half ry=50%-half>
    const erx = Math.max(0, w / 2 - half), ery = Math.max(0, h / 2 - half);
    path.ellipse(x + w / 2, y + h / 2, erx, ery, 0, 0, Math.PI * 2);
  } else {
    // Polygones (losange, triangle, étoile) : mêmes sommets que le SVG.
    const poly = shapePolygon(el.shape, w, h, sw) ?? [];
    poly.forEach((p, i) => (i === 0 ? path.moveTo(x + p.x, y + p.y) : path.lineTo(x + p.x, y + p.y)));
    path.closePath();
  }

  if (el.fillColor && el.fillColor !== "transparent" && el.fillColor !== "none") {
    ctx.fillStyle = el.fillColor;
    ctx.fill(path);
  }
  if (sw > 0 && el.strokeColor && el.strokeColor !== "transparent") {
    // Valeurs par défaut du SVG : linecap butt, linejoin miter.
    ctx.lineWidth = sw;
    ctx.strokeStyle = el.strokeColor;
    ctx.lineCap = "butt";
    ctx.lineJoin = el.shape !== "rectangle" && el.shape !== "ellipse" && (el.cornerRadius ?? 0) > 0 ? "round" : "miter";
    ctx.setLineDash(dashFor(el.strokeStyle, sw));
    ctx.stroke(path);
    ctx.setLineDash([]);
  }

  if (el.label) {
    // Label : flex centré, padding 4px 8px, text-align center, line-height 1.5
    // (hérité du preflight Tailwind), couleur par défaut blanche.
    const fs = el.fontSize ?? 14;
    const lh = fs * 1.5;
    ctx.font = fontString(familyFor(d, el.fontFamily), fs);
    ctx.fillStyle = el.labelColor ?? "#ffffff";
    const innerW = Math.max(1, w - 16);
    const lines = wrapLines(ctx, el.label, innerW);
    // Triangle : zone de texte limitée aux 65 % bas de la boîte (cf. ShapeSvg).
    const cy = el.shape === "triangle" ? y + h * 0.35 + (h * 0.65) / 2 : y + h / 2;
    const top = cy - (lines.length * lh) / 2;
    drawLines(ctx, lines, x + 8, innerW, top, lh, "center");
  }
}

// ── Lignes et flèches ────────────────────────────────────────────────────────

/** Pointe de flèche (géométrie partagée avec le SVG, lib/moodboard/shapeGeometry). */
function drawArrowhead(
  ctx: CanvasRenderingContext2D,
  kind: ArrowheadKind,
  tip: { x: number; y: number },
  angle: number | null,
  sw: number,
  color: string,
) {
  if (angle === null) return;
  const g = arrowheadShape(kind, tip, angle, sw);
  if (!g) return;
  ctx.save();
  ctx.setLineDash([]);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (g.kind === "circle") {
    ctx.beginPath();
    ctx.arc(g.cx, g.cy, g.r, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.beginPath();
    g.points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    if (g.kind === "polygon") {
      ctx.closePath();
      ctx.fill();
      ctx.lineWidth = sw * 0.5;
      ctx.stroke();
    } else {
      ctx.lineWidth = sw;
      ctx.stroke();
    }
  }
  ctx.restore();
}

/** Ligne / flèche multipoints (droite, courbe ou coudée), pointes identiques au SVG. */
export function drawLinearElement(d: DrawCtx, el: LinearElement) {
  const { ctx } = d;
  if (el.points.length < 2) return;
  const sw = el.strokeWidth;
  const trimmed = trimForArrowheads(el.points, el.startArrowhead, el.endArrowhead, sw);
  const { start, end } = endAngles(linearCommands(el.points, el.route));

  const path = new Path2D();
  applyCommands(path, linearCommands(trimmed, el.route), el.x, el.y);
  ctx.lineWidth = sw;
  ctx.strokeStyle = el.strokeColor;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.setLineDash(dashFor(el.strokeStyle, sw));
  ctx.stroke(path);
  ctx.setLineDash([]);

  const first = { x: el.x + el.points[0].x, y: el.y + el.points[0].y };
  const lastP = el.points[el.points.length - 1];
  const last = { x: el.x + lastP.x, y: el.y + lastP.y };
  drawArrowhead(ctx, el.startArrowhead, first, start, sw, el.strokeColor);
  drawArrowhead(ctx, el.endArrowhead, last, end, sw, el.strokeColor);
}

// ── Mémo audio ───────────────────────────────────────────────────────────────

function fmtDuration(s: number): string {
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
}

/** Pseudo-aléatoire déterministe (même waveform à chaque export). */
function seededRandom(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

/**
 * Mémo vocal : carte statique inspirée d'AudioBlockCard (fond sombre arrondi,
 * avatar/nom, waveform stylisée, transcription éventuelle, bouton lecture
 * dessiné + durée). `avatar` = image de l'auteur déjà chargée, ou null.
 */
export function drawAudioElement(d: DrawCtx, el: AudioElement, avatar: HTMLImageElement | null) {
  const { ctx, pxScale, fontFamily } = d;
  const { x, y, w, h } = el;
  const R = 20;

  // Fond + ombre (shadow-2xl shadow-black/40, approximée)
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.4)";
  ctx.shadowOffsetY = 18 * pxScale;
  ctx.shadowBlur = 40 * pxScale;
  const grad = ctx.createLinearGradient(0, y, 0, y + h);
  grad.addColorStop(0, "#17171b");
  grad.addColorStop(1, "#0c0c0e");
  ctx.fillStyle = grad;
  roundRectPath(ctx, x, y, w, h, R);
  ctx.fill();
  ctx.restore();

  ctx.save();
  roundRectPath(ctx, x, y, w, h, R);
  ctx.clip();

  // Bordure white/8 (dessinée à l'intérieur, comme une bordure CSS)
  ctx.strokeStyle = "rgba(255,255,255,0.08)";
  ctx.lineWidth = 1;
  roundRectPath(ctx, x + 0.5, y + 0.5, w - 1, h - 1, R - 0.5);
  ctx.stroke();

  const padX = 16;

  // ── En-tête : avatar 24px + nom ──
  const avX = x + padX, avY = y + 16, avS = 24;
  ctx.save();
  ctx.beginPath();
  ctx.arc(avX + avS / 2, avY + avS / 2, avS / 2, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255,255,255,0.1)";
  ctx.fill();
  ctx.clip();
  if (avatar) {
    const ir = avatar.naturalWidth / avatar.naturalHeight || 1;
    let sw = avatar.naturalWidth, sh = avatar.naturalHeight, sx = 0, sy = 0;
    if (ir > 1) { sw = sh; sx = (avatar.naturalWidth - sw) / 2; }
    else { sh = sw; sy = (avatar.naturalHeight - sh) / 2; }
    ctx.drawImage(avatar, sx, sy, sw, sh, avX, avY, avS, avS);
  } else if (el.authorName) {
    ctx.fillStyle = "rgba(255,255,255,0.7)";
    ctx.font = fontString(fontFamily, 10, { bold: true });
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(el.authorName[0]?.toUpperCase() ?? "", avX + avS / 2, avY + avS / 2);
  } else {
    // Micro simplifié
    ctx.strokeStyle = "rgba(255,255,255,0.5)";
    ctx.lineWidth = 1.5;
    ctx.lineCap = "round";
    const cx = avX + avS / 2, cy = avY + avS / 2;
    roundRectPath(ctx, cx - 2.5, cy - 6, 5, 8, 2.5);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy - 1, 4.5, 0.15 * Math.PI, 0.85 * Math.PI);
    ctx.moveTo(cx, cy + 3.5);
    ctx.lineTo(cx, cy + 6);
    ctx.stroke();
  }
  ctx.restore();

  ctx.font = fontString(fontFamily, 11);
  ctx.fillStyle = "rgba(255,255,255,0.45)";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const nameX = avX + avS + 8;
  const name = truncateToWidth(ctx, el.authorName || "Mémo vocal", x + w - padX - nameX);
  ctx.fillText(name, nameX, avY + avS / 2);

  // ── Zones : en-tête (pt-4 + 24 + pb-1 = 44) / transport (py-3 + 36 = 60) ──
  const headerBottom = y + 44;
  const transportH = 60;
  const transportTop = y + h - transportH;
  const transcript = el.transcript?.trim() || null;

  // ── Waveform (bande de 56px) ──
  const waveH = 56;
  const waveTop = transcript
    ? headerBottom
    : headerBottom + Math.max(0, (transportTop - headerBottom - waveH) / 2);
  const waveW = w - padX * 2;
  if (waveW > 4 && transportTop - headerBottom > 8) {
    const rnd = seededRandom(el.audioId || el.id);
    const barW = 2, gap = 2;
    const count = Math.max(1, Math.floor((waveW + gap) / (barW + gap)));
    const mid = waveTop + waveH / 2;
    ctx.fillStyle = "rgba(255,255,255,0.35)";
    for (let i = 0; i < count; i++) {
      // Enveloppe douce + bruit, pour évoquer une voix
      const env = 0.35 + 0.65 * Math.sin((i / count) * Math.PI) ** 0.6;
      const bh = Math.max(2, waveH * 0.9 * env * (0.25 + 0.75 * rnd()));
      roundRectPath(ctx, x + padX + i * (barW + gap), mid - bh / 2, barW, bh, 1);
      ctx.fill();
    }
  }

  // ── Transcription (13px, leading-relaxed) ──
  if (transcript) {
    const tTop = waveTop + waveH + 4;
    const tBottom = transportTop - 8;
    if (tBottom - tTop > 10) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(x + padX, tTop, waveW, tBottom - tTop);
      ctx.clip();
      ctx.font = fontString(fontFamily, 13);
      ctx.fillStyle = "rgba(255,255,255,0.7)";
      drawLines(ctx, wrapLines(ctx, transcript, Math.max(1, waveW)), x + padX, waveW, tTop, 13 * 1.625, "left");
      ctx.restore();
    }
    // Séparateur border-t white/6
    ctx.fillStyle = "rgba(255,255,255,0.06)";
    ctx.fillRect(x, transportTop, w, 1);
  }

  // ── Transport : bouton lecture blanc 36px + durée ──
  const btnR = 18;
  const bcx = x + padX + btnR, bcy = transportTop + transportH / 2;
  ctx.beginPath();
  ctx.arc(bcx, bcy, btnR, 0, Math.PI * 2);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  // Triangle lecture (icône 14px, décalée de 2px vers la droite)
  ctx.beginPath();
  ctx.moveTo(bcx - 4 + 1.5, bcy - 6);
  ctx.lineTo(bcx + 6 + 1.5, bcy);
  ctx.lineTo(bcx - 4 + 1.5, bcy + 6);
  ctx.closePath();
  ctx.fillStyle = "#000000";
  ctx.fill();

  ctx.font = fontString(fontFamily, 12);
  ctx.fillStyle = "rgba(255,255,255,0.45)";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const dur = el.durationSec != null ? fmtDuration(el.durationSec) : "0:00";
  ctx.fillText(`0:00 / ${dur}`, bcx + btnR + 12, bcy);

  ctx.restore();
}

/** Tronque avec "…" pour tenir dans `maxW` (équivalent de `truncate`). */
function truncateToWidth(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (maxW <= 0) return "";
  if (ctx.measureText(text).width <= maxW) return text;
  let s = text;
  while (s.length > 0 && ctx.measureText(`${s}…`).width > maxW) s = s.slice(0, -1);
  return s ? `${s}…` : "";
}
