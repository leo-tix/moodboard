/**
 * Rendu partagé des traits de dessin (pinceaux).
 * Utilisé par PencilLayer (éditeur), MoodboardViewer (page partagée),
 * l'export PNG (lib/moodboard/export.ts) et le carnet (SketchPad).
 *
 * ── Architecture ──────────────────────────────────────────────────────────────
 *
 *   1. Chaque trait est rendu comme UN polygone rempli (contour à largeur
 *      variable calculé par perfect-freehand, déjà dépendance du projet).
 *      Un seul ctx.fill() par trait : un pinceau semi-transparent (feutre,
 *      surligneur, crayon) n'a donc PAS de sur-opacité là où le trait se
 *      recoupe lui-même (règle de remplissage nonzero = une seule couche).
 *
 *   2. Le Path2D est calculé UNE fois au commit puis mis en cache
 *      (Map<strokeId, CachedStroke>) : pan/zoom = ctx.fill(cachedPath).
 *      Le cache garde une référence au Stroke source (`source`) : si l'objet
 *      change (couleur modifiée, gomme…), le chemin est recalculé.
 *
 *   3. Le trait en cours (live) passe par le MÊME constructeur, avec
 *      seulement l'effilement de fin désactivé (la pointe suit le stylet),
 *      et accepte des points « prédits » (getPredictedEvents) non stockés.
 *
 *   4. Le contour est tracé en courbes quadratiques passant par les milieux
 *      (pas de facettes visibles au zoom).
 */

import getStroke from "perfect-freehand";
import type { Stroke, StrokePoint, StrokeElement } from "./types";
import { brushFor, type BrushDef } from "./brushes";

function makeId() {
  return Math.random().toString(36).slice(2, 9);
}

function clamp01(v: number) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

// ── Ramer-Douglas-Peucker simplification ──────────────────────────────────────

/**
 * Reduce a polyline to fewer points while preserving its visual shape.
 * Points that deviate less than `epsilon` canvas units from the straight line
 * between their neighbours are dropped.
 *
 * Used for stroke LOD: higher epsilon at lower zoom → fewer GPU path commands.
 * epsilon = 0 disables simplification (full quality).
 */
function rdp(points: StrokePoint[], epsilon: number): StrokePoint[] {
  if (points.length <= 2) return points;
  const start = points[0];
  const end   = points[points.length - 1];
  let maxDist = 0;
  let maxIdx  = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const d = ptToSegDist(points[i].x, points[i].y, start.x, start.y, end.x, end.y);
    if (d > maxDist) { maxDist = d; maxIdx = i; }
  }
  if (maxDist > epsilon) {
    const left  = rdp(points.slice(0, maxIdx + 1), epsilon);
    const right = rdp(points.slice(maxIdx),         epsilon);
    return [...left.slice(0, -1), ...right];
  }
  return [start, end];
}

// ── Pression effective selon le pinceau ──────────────────────────────────────

/**
 * Inclinaison du stylet (0 = perpendiculaire à l'écran, 1 = très couché),
 * à partir de tiltX/tiltY (degrés, Pointer Events).
 */
function tiltAmount(p: StrokePoint): number {
  const tx = p.tiltX ?? 0, ty = p.tiltY ?? 0;
  if (tx === 0 && ty === 0) return 0;
  const rad = Math.PI / 180;
  const tanX = Math.tan(Math.max(-89, Math.min(89, tx)) * rad);
  const tanY = Math.tan(Math.max(-89, Math.min(89, ty)) * rad);
  const theta = Math.atan(Math.hypot(tanX, tanY)) / rad; // 0–90°
  return clamp01((theta - 25) / 45);
}

/** Angle de la plume calligraphique (canvas : y vers le bas → « / »). */
const NIB_ANGLE = -Math.PI / 4;

/**
 * Convertit les points d'un trait en entrée perfect-freehand [x, y, p] où p
 * encode la largeur voulue selon le pinceau (pression, inclinaison,
 * direction). Calculé au rendu : aucun champ supplémentaire n'est stocké.
 */
function brushInput(stroke: Stroke, brush: BrushDef, extra?: StrokePoint[]): [number, number, number][] {
  const pts = extra && extra.length ? [...stroke.points, ...extra] : stroke.points;
  const sim = !!stroke.simPressure;
  const n = pts.length;
  const out: [number, number, number][] = new Array(n);

  switch (brush.pressureMode) {
    case "tilt": {
      for (let i = 0; i < n; i++) {
        const p = pts[i];
        const pr = sim ? 0.5 : p.pressure;
        out[i] = [p.x, p.y, clamp01(0.2 + 0.45 * pr + 0.55 * tiltAmount(p))];
      }
      return out;
    }
    case "direction": {
      // Largeur = |sin(direction − angle de plume)| : fin dans l'axe de la
      // plume, large en travers. Direction mesurée sur une petite fenêtre et
      // lissée pour éviter le scintillement de largeur.
      let prev = 0.6;
      for (let i = 0; i < n; i++) {
        const a = pts[Math.max(0, i - 2)], b = pts[Math.min(n - 1, i + 2)];
        const dx = b.x - a.x, dy = b.y - a.y;
        let f = prev;
        if (dx * dx + dy * dy > 0.04) {
          const ang = Math.atan2(dy, dx);
          f = 0.12 + 0.88 * Math.abs(Math.sin(ang - NIB_ANGLE));
        }
        f = prev + (f - prev) * 0.5;
        prev = f;
        const pr = sim ? 1 : 0.55 + 0.45 * pts[i].pressure;
        out[i] = [pts[i].x, pts[i].y, clamp01(f * pr)];
      }
      return out;
    }
    default:
      for (let i = 0; i < n; i++) out[i] = [pts[i].x, pts[i].y, pts[i].pressure];
      return out;
  }
}

/** Diamètre perfect-freehand d'un trait. */
function strokeSize(stroke: Stroke, brush: BrushDef): number {
  let size = stroke.width * brush.sizeFactor;
  if (stroke.tool === "marker") {
    // Historique : le surligneur s'élargit avec l'inclinaison du 1er point.
    const tilt = stroke.points[0]?.tiltX ?? 0;
    size *= 1 + Math.abs(tilt) / 90;
  }
  return size;
}

/** Contour → Path2D lissé (quadratiques par les milieux). */
function outlineToPath(outline: number[][]): Path2D {
  const path = new Path2D();
  const n = outline.length;
  if (n < 2) return path;
  if (n < 4) {
    path.moveTo(outline[0][0], outline[0][1]);
    for (let i = 1; i < n; i++) path.lineTo(outline[i][0], outline[i][1]);
    path.closePath();
    return path;
  }
  const [x0, y0] = outline[0];
  const [x1, y1] = outline[1];
  path.moveTo((x0 + x1) / 2, (y0 + y1) / 2);
  for (let i = 1; i <= n; i++) {
    const a = outline[i % n];
    const b = outline[(i + 1) % n];
    path.quadraticCurveTo(a[0], a[1], (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
  }
  path.closePath();
  return path;
}

/**
 * Construit le Path2D rempli d'un trait.
 * @param live true pour le trait en cours : pas d'effilement de fin (la
 *             pointe reste sous le stylet), points prédits éventuels.
 */
export function buildStrokePath(
  stroke: Stroke,
  opts: { live?: boolean; predicted?: StrokePoint[] } = {},
): Path2D {
  const brush = brushFor(stroke.tool);
  if (stroke.points.length === 0) return new Path2D();
  const size = strokeSize(stroke, brush);
  const input = brushInput(stroke, brush, opts.predicted);

  // Effilement : avec un vrai stylet, la pression fait déjà s'affiner les
  // extrémités ; à la souris (pression simulée) on effile explicitement.
  // Jamais sur une forme reconnue (ligne / rectangle / ellipse nets).
  const taper = stroke.simPressure && !stroke.snapped ? brush.taperSim * size : 0;

  const outline = getStroke(input, {
    size,
    thinning:         brush.thinning,
    smoothing:        brush.smoothing,
    streamline:       stroke.snapped ? 0 : brush.streamline,
    simulatePressure: !!stroke.simPressure && brush.pressureMode === "pressure" && brush.thinning > 0,
    start: { cap: true, taper },
    end:   { cap: true, taper: opts.live ? 0 : taper },
    // `last` toujours vrai : le dernier point n'est pas « lissé en retard »,
    // la pointe colle au stylet (latence perçue minimale).
    last: true,
  });
  return outlineToPath(outline);
}

// ── Texture « grain » (crayon) ───────────────────────────────────────────────

const GRAIN_TILE = 96;
let grainAlpha: Uint8ClampedArray | null = null;
const grainTiles = new Map<string, HTMLCanvasElement>();
const grainPatterns = new WeakMap<CanvasRenderingContext2D, Map<string, CanvasPattern | null>>();

/** Bruit déterministe (mulberry32) : même grain partout (éditeur/export). */
function getGrainAlpha(): Uint8ClampedArray {
  if (grainAlpha) return grainAlpha;
  let s = 0x9e3779b9;
  const rnd = () => {
    s |= 0; s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const a = new Uint8ClampedArray(GRAIN_TILE * GRAIN_TILE);
  for (let i = 0; i < a.length; i++) {
    const r = rnd();
    // ~20 % de « trous » (papier non touché), le reste entre 55 et 100 %.
    a[i] = r < 0.2 ? 30 : Math.round((0.55 + 0.45 * rnd()) * 255);
  }
  grainAlpha = a;
  return a;
}

function getGrainTile(color: string): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  const hit = grainTiles.get(color);
  if (hit) return hit;
  const c = document.createElement("canvas");
  c.width = GRAIN_TILE;
  c.height = GRAIN_TILE;
  const g = c.getContext("2d");
  if (!g) return null;
  g.fillStyle = color;
  g.fillRect(0, 0, GRAIN_TILE, GRAIN_TILE);
  const img = g.getImageData(0, 0, GRAIN_TILE, GRAIN_TILE);
  const alpha = getGrainAlpha();
  for (let i = 0; i < alpha.length; i++) {
    img.data[i * 4 + 3] = Math.round((img.data[i * 4 + 3] * alpha[i]) / 255);
  }
  g.putImageData(img, 0, 0);
  if (grainTiles.size > 64) grainTiles.clear();
  grainTiles.set(color, c);
  return c;
}

function getGrainPattern(ctx: CanvasRenderingContext2D, color: string): CanvasPattern | null {
  let perCtx = grainPatterns.get(ctx);
  if (!perCtx) { perCtx = new Map(); grainPatterns.set(ctx, perCtx); }
  if (perCtx.has(color)) return perCtx.get(color) ?? null;
  const tile = getGrainTile(color);
  const pattern = tile ? ctx.createPattern(tile, "repeat") : null;
  if (pattern && typeof DOMMatrix !== "undefined") {
    // Un texel = 0,5 unité canvas : grain fin, attaché à la planche.
    pattern.setTransform(new DOMMatrix([0.5, 0, 0, 0.5, 0, 0]));
  }
  perCtx.set(color, pattern);
  return pattern;
}

// ── Public cache types ────────────────────────────────────────────────────────

/**
 * Pre-computed render data for a single stroke.
 * Built once at commit time; reused on every subsequent canvas redraw.
 */
export interface CachedStroke {
  /** Filled polygon outline (null for eraser/empty) */
  fillPath:   Path2D | null;
  /** Reserved for future stroke-based tools; currently always null */
  strokePath: Path2D | null;
  strokeStyle: string;
  globalAlpha: number;
  lineWidth: number;
  /** Texture de remplissage (crayon). */
  texture?: "grain";
  /** Trait source : si l'objet Stroke change, le cache doit être reconstruit. */
  source?: Stroke;
}

/** Opacité effective du pinceau d'un trait (champ optionnel, borné). */
export function strokeOpacity(stroke: Stroke): number {
  const o = stroke.opacity;
  if (typeof o === "number" && Number.isFinite(o)) return Math.max(0.05, Math.min(1, o));
  return brushFor(stroke.tool).defaultOpacity;
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Pre-compute the full-quality Path2D for a committed stroke.
 * Call once when a stroke is added; cache the result.
 */
export function buildCachedStroke(stroke: Stroke, epsilon = 0): CachedStroke {
  const { tool, color } = stroke;
  if (tool === "eraser" || stroke.points.length === 0) {
    return { fillPath: null, strokePath: null, strokeStyle: color, globalAlpha: 1, lineWidth: 0, source: stroke };
  }
  const src = epsilon > 0 && stroke.points.length > 2
    ? { ...stroke, points: rdp(stroke.points, epsilon) }
    : stroke;
  return {
    fillPath:    buildStrokePath(src),
    strokePath:  null,
    strokeStyle: color,
    globalAlpha: strokeOpacity(stroke),
    lineWidth:   0,
    texture:     brushFor(tool).texture,
    source:      stroke,
  };
}

/** Cache réutilisable tant que le Stroke source est le même objet. */
export function getCachedStroke(cache: Map<string, CachedStroke>, stroke: Stroke): CachedStroke {
  const hit = cache.get(stroke.id);
  if (hit && hit.source === stroke) return hit;
  const built = buildCachedStroke(stroke);
  cache.set(stroke.id, built);
  return built;
}

function fillStyleFor(ctx: CanvasRenderingContext2D, color: string, texture?: "grain"): string | CanvasPattern {
  if (texture === "grain") return getGrainPattern(ctx, color) ?? color;
  return color;
}

/**
 * Draw a pre-built CachedStroke onto a 2D context.
 * O(1) GPU draw call per stroke — the heavy geometry work was done in buildCachedStroke.
 * The context transform (pan/zoom) must already be applied by the caller.
 */
export function drawCachedStroke(ctx: CanvasRenderingContext2D, cached: CachedStroke): void {
  ctx.save();
  // Multiply rather than replace so that an element-level opacity set by the
  // caller (e.g. the export pipeline) is respected in addition to the tool alpha.
  ctx.globalAlpha *= cached.globalAlpha;
  ctx.strokeStyle  = cached.strokeStyle;
  ctx.fillStyle    = fillStyleFor(ctx, cached.strokeStyle, cached.texture);

  if (cached.fillPath) {
    ctx.fill(cached.fillPath);
  } else if (cached.strokePath) {
    ctx.lineCap    = "square";
    ctx.lineJoin   = "round";
    ctx.lineWidth  = cached.lineWidth;
    ctx.stroke(cached.strokePath);
  }

  ctx.restore();
}

/**
 * Trait en cours : même géométrie que le trait validé (pas de « saut » au
 * lever du stylet), sans effilement de fin, avec les points prédits
 * éventuels (affichés mais jamais stockés).
 */
export function drawStrokeLive(
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  predicted?: StrokePoint[],
): void {
  if (stroke.points.length === 0 || stroke.tool === "eraser") return;
  ctx.save();
  ctx.globalAlpha *= strokeOpacity(stroke);
  ctx.fillStyle = fillStyleFor(ctx, stroke.color, brushFor(stroke.tool).texture);
  ctx.fill(buildStrokePath(stroke, { live: true, predicted }));
  ctx.restore();
}

/**
 * Render a stroke directly onto a 2D context (no caching).
 * Used by one-shot renderers (SketchPad).
 */
export function drawStroke(ctx: CanvasRenderingContext2D, stroke: Stroke): void {
  drawCachedStroke(ctx, buildCachedStroke(stroke));
}

/**
 * Nettoie les points d'un trait avant enregistrement : supprime les
 * doublons quasi superposés (moins de `minDist` unités canvas) en gardant la
 * pression la plus forte (sauf pour le 1er point). Réduit le JSON sans
 * changer le rendu.
 */
export function dedupePoints(points: StrokePoint[], minDist: number): StrokePoint[] {
  if (points.length <= 2) return points;
  const out: StrokePoint[] = [points[0]];
  const d2 = minDist * minDist;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    const last = out[out.length - 1];
    const dx = p.x - last.x, dy = p.y - last.y;
    // Le 1er point garde sa pression (faible = attaque fine naturelle).
    if (dx * dx + dy * dy < d2) {
      if (out.length > 1 && p.pressure > last.pressure) out[out.length - 1] = { ...last, pressure: p.pressure };
      continue;
    }
    out.push(p);
  }
  out.push(points[points.length - 1]);
  return out;
}

// ── Shape detection (hold-to-snap) ────────────────────────────────────────────

export type SnappedShape =
  | { type: "line";    points: StrokePoint[] }
  | { type: "rect";    points: StrokePoint[] }
  | { type: "ellipse"; points: StrokePoint[] };

function ptToSegDist(
  px: number, py: number,
  ax: number, ay: number,
  bx: number, by: number,
): number {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function generateLinePoints(a: StrokePoint, b: StrokePoint): StrokePoint[] {
  return [
    { x: a.x, y: a.y, pressure: 1 },
    { x: b.x, y: b.y, pressure: 1 },
  ];
}

function generateRectPoints(minX: number, minY: number, maxX: number, maxY: number): StrokePoint[] {
  const w = maxX - minX, h = maxY - minY;
  // Very light border radius: 7% of the shorter side, max 14 px
  const r     = Math.min(14, Math.min(w, h) * 0.07);
  const STEPS = 10; // straight-edge interpolation points
  const ARC   = 4;  // points per quarter-circle corner arc
  const pts: StrokePoint[] = [];

  /** Append a quarter-circle arc (clockwise) centred at (cx,cy) from startAngle to startAngle+π/2 */
  const arc = (cx: number, cy: number, startAngle: number) => {
    for (let i = 0; i <= ARC; i++) {
      const a = startAngle + (Math.PI / 2) * (i / ARC);
      pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a), pressure: 1 });
    }
  };

  // Top edge →
  for (let i = 0; i <= STEPS; i++) pts.push({ x: minX + r + (w - 2 * r) * i / STEPS, y: minY, pressure: 1 });
  // Top-right corner  (arc center: maxX-r, minY+r)  -π/2 → 0
  arc(maxX - r, minY + r, -Math.PI / 2);
  // Right edge ↓
  for (let i = 1; i <= STEPS; i++) pts.push({ x: maxX, y: minY + r + (h - 2 * r) * i / STEPS, pressure: 1 });
  // Bottom-right corner  (maxX-r, maxY-r)  0 → π/2
  arc(maxX - r, maxY - r, 0);
  // Bottom edge ←
  for (let i = 1; i <= STEPS; i++) pts.push({ x: maxX - r - (w - 2 * r) * i / STEPS, y: maxY, pressure: 1 });
  // Bottom-left corner  (minX+r, maxY-r)  π/2 → π
  arc(minX + r, maxY - r, Math.PI / 2);
  // Left edge ↑
  for (let i = 1; i <= STEPS; i++) pts.push({ x: minX, y: maxY - r - (h - 2 * r) * i / STEPS, pressure: 1 });
  // Top-left corner  (minX+r, minY+r)  π → 3π/2
  arc(minX + r, minY + r, Math.PI);
  // Close
  pts.push({ x: minX + r, y: minY, pressure: 1 });
  return pts;
}

function generateEllipsePoints(cx: number, cy: number, rx: number, ry: number): StrokePoint[] {
  const N = 48;
  const pts: StrokePoint[] = [];
  for (let i = 0; i <= N; i++) {
    const a = (2 * Math.PI * i) / N;
    pts.push({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a), pressure: 1 });
  }
  return pts;
}

/**
 * Count the number of sharp direction changes (corners) in a stroke.
 * thresholdDeg: minimum angle (degrees) at which a bend is counted as a corner.
 * WIN: look-ahead/behind window as a fraction of the point array length.
 * A rectangle should produce 3–5 corners; a smooth curve should produce 0.
 */
function countCorners(points: StrokePoint[], thresholdDeg: number): number {
  if (points.length < 5) return 0;
  const WIN = Math.max(3, Math.floor(points.length / 25));
  // The vectors (i→i-WIN) and (i→i+WIN) form a "V" shape.
  // Straight line  → both vectors anti-parallel → angle ≈ 180°
  // Smooth curve   → angle ≈ 165–175° (barely off anti-parallel)
  // 90° corner     → vectors perpendicular       → angle ≈ 90°
  // A sharp corner is detected when this angle is small, i.e. < (180 - thresholdDeg).
  const limitAngle = 180 - thresholdDeg; // e.g. 125° for thresholdDeg=55°
  let corners = 0;
  let i = WIN;
  while (i < points.length - WIN) {
    const ax = points[i - WIN].x - points[i].x;
    const ay = points[i - WIN].y - points[i].y;
    const bx = points[i + WIN].x - points[i].x;
    const by = points[i + WIN].y - points[i].y;
    const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
    if (la > 4 && lb > 4) {
      const dot   = (ax * bx + ay * by) / (la * lb);
      const angle = Math.acos(Math.max(-1, Math.min(1, dot))) * (180 / Math.PI);
      if (angle < limitAngle) {
        corners++;
        i += WIN; // jump past the corner to avoid double-counting
        continue;
      }
    }
    i++;
  }
  return corners;
}

/**
 * Analyse a stroke and return a snapped geometric shape if one is clearly recognised.
 * Returns null if the stroke is ambiguous — the caller should commit it as-is.
 *
 * Detection order: line → ellipse → rectangle.
 * Thresholds are intentionally conservative so only clearly-intended shapes snap.
 */
export function detectShape(stroke: Stroke): SnappedShape | null {
  const { points } = stroke;
  if (points.length < 4) return null;

  const start = points[0];
  const end   = points[points.length - 1];

  const xs    = points.map((p) => p.x);
  const ys    = points.map((p) => p.y);
  const minX  = Math.min(...xs), maxX = Math.max(...xs);
  const minY  = Math.min(...ys), maxY = Math.max(...ys);
  const bboxW = maxX - minX,    bboxH = maxY - minY;

  let arcLen = 0;
  for (let i = 1; i < points.length; i++) {
    arcLen += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  if (arcLen < 30) return null;

  // ── Line ───────────────────────────────────────────────────────────────────
  const maxDev = Math.max(
    ...points.map((p) => ptToSegDist(p.x, p.y, start.x, start.y, end.x, end.y))
  );
  if (maxDev < Math.max(15, arcLen * 0.07)) {
    return { type: "line", points: generateLinePoints(start, end) };
  }

  // ── Closed shape check ─────────────────────────────────────────────────────
  const closeDist = Math.hypot(start.x - end.x, start.y - end.y);
  if (closeDist > Math.max(50, arcLen * 0.15) || bboxW < 30 || bboxH < 30) return null;

  // Corner count drives the detection order below.
  // Squares have std/mean ≈ 0.15–0.18 which would falsely trigger the ellipse
  // threshold (0.22), so the sharp-corner rectangle check must run before ellipse.
  // However the nearEdge fallback (for very rounded rects) must run AFTER ellipse,
  // because every point on a circle is within ~16% of its bounding box from some
  // edge — nearEdge would otherwise catch circles as rectangles.
  const perim   = 2 * (bboxW + bboxH);
  const corners = countCorners(points, 55);

  // ── Rectangle primary: 3–8 sharp corners ≥ 55° ────────────────────────────
  // Upper bound is 8 (not 5) to tolerate wobbly freehand strokes that may
  // produce a few extra fake corners along imperfect edges.
  if (corners >= 3 && corners <= 8 && arcLen > 0.55 * perim && arcLen < 3.0 * perim) {
    return { type: "rect", points: generateRectPoints(minX, minY, maxX, maxY) };
  }

  // ── Ellipse: smooth closed curve (no sharp corners) ────────────────────────
  if (corners < 3) {
    const cx    = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    const dists = points.map((p) => Math.hypot(p.x - cx, p.y - cy));
    const mean  = dists.reduce((a, b) => a + b) / dists.length;
    const std   = Math.sqrt(dists.reduce((s, d) => s + (d - mean) ** 2, 0) / dists.length);
    if (std / mean < 0.22) {
      return { type: "ellipse", points: generateEllipsePoints(cx, cy, bboxW / 2, bboxH / 2) };
    }
  }

  // ── Rectangle fallback: most points near the bounding-box edges ────────────
  // Catches rounded rects that missed the corner check (corners > 8 from wobble,
  // or very rounded corners). Upper bound is 3.0× perim so wobbly strokes pass.
  // Runs after ellipse so circles (all points near bbox edges too) are not caught.
  if (arcLen > 0.55 * perim && arcLen < 3.0 * perim) {
    const tol      = Math.max(22, Math.max(bboxW, bboxH) * 0.16);
    const nearEdge = points.filter(
      (p) =>
        Math.abs(p.x - minX) < tol || Math.abs(p.x - maxX) < tol ||
        Math.abs(p.y - minY) < tol || Math.abs(p.y - maxY) < tol,
    ).length;
    if (nearEdge / points.length > 0.62) {
      return { type: "rect", points: generateRectPoints(minX, minY, maxX, maxY) };
    }
  }

  return null;
}

// ── Gomme ─────────────────────────────────────────────────────────────────────

/**
 * Densifie les segments proches du centre de gomme (pas plus longs que
 * `step`) : sans cela, un segment long (ligne reconnue à 2 points, souris
 * rapide) disparaissait en entier dès qu'on gommait son milieu.
 */
function densifyNear(points: StrokePoint[], cx: number, cy: number, reach: number, step: number): StrokePoint[] {
  if (points.length < 2 || step <= 0) return points;
  const out: StrokePoint[] = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len > step && ptToSegDist(cx, cy, a.x, a.y, b.x, b.y) <= reach) {
      const n = Math.min(400, Math.ceil(len / step));
      for (let k = 1; k < n; k++) {
        const t = k / n;
        out.push({
          x: a.x + (b.x - a.x) * t,
          y: a.y + (b.y - a.y) * t,
          pressure: a.pressure + (b.pressure - a.pressure) * t,
          tiltX: a.tiltX,
          tiltY: a.tiltY,
        });
      }
    }
    out.push(b);
  }
  return out;
}

/**
 * Erase the portion of a stroke that falls within `radius` of (cx, cy).
 * Returns sub-strokes (0 or more) representing the surviving parts.
 * Each sub-stroke needs ≥ 2 points to be renderable.
 */
export function eraseStroke(stroke: Stroke, cx: number, cy: number, radius: number): Stroke[] {
  if (stroke.points.length === 0) return [];
  const points = densifyNear(stroke.points, cx, cy, radius * 2, Math.max(0.5, radius / 2));

  const erased = new Array<boolean>(points.length).fill(false);
  for (let i = 0; i < points.length; i++) {
    if (Math.hypot(points[i].x - cx, points[i].y - cy) <= radius) erased[i] = true;
  }

  if (!erased.some(Boolean)) return [stroke]; // nothing erased
  if (erased.every(Boolean)) return [];        // fully erased

  // Split into contiguous groups of surviving points
  const subStrokes: Stroke[] = [];
  let i = 0;
  while (i < points.length) {
    if (erased[i]) { i++; continue; }
    const subPoints: StrokePoint[] = [];
    while (i < points.length && !erased[i]) { subPoints.push(points[i]); i++; }
    if (subPoints.length >= 2) {
      // Une forme reconnue découpée n'est plus une forme fermée : on garde
      // `snapped` pour conserver des extrémités nettes.
      subStrokes.push({ ...stroke, id: makeId(), points: subPoints });
    }
  }
  return subStrokes;
}

/** Transformation (échelle + translation) d'un StrokeElement déplacé/redimensionné. */
function elementTransform(el: StrokeElement) {
  const sx = el.originW > 0 ? el.w / el.originW : 1;
  const sy = el.originH > 0 ? el.h / el.originH : 1;
  return { sx, sy, tx: el.x - el.originX * sx, ty: el.y - el.originY * sy };
}

/** Demi-largeur approximative du trait rendu (unités du trait). */
function strokeHalfWidth(stroke: Stroke): number {
  return (stroke.width * brushFor(stroke.tool).sizeFactor) / 2;
}

/** Le cercle (cx, cy, radius) — coordonnées planche — touche-t-il le trait ? */
export function strokeElementHit(el: StrokeElement, cx: number, cy: number, radius: number): boolean {
  if (cx < el.x - radius || cx > el.x + el.w + radius || cy < el.y - radius || cy > el.y + el.h + radius) return false;
  const { sx, sy, tx, ty } = elementTransform(el);
  const lx = (cx - tx) / sx, ly = (cy - ty) / sy;
  const scale = (Math.abs(sx) + Math.abs(sy)) / 2 || 1;
  const reach = radius / scale + strokeHalfWidth(el.stroke) * 0.8;
  const pts = el.stroke.points;
  if (pts.length === 1) return Math.hypot(pts[0].x - lx, pts[0].y - ly) <= reach;
  for (let i = 1; i < pts.length; i++) {
    if (ptToSegDist(lx, ly, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y) <= reach) return true;
  }
  return false;
}

/**
 * Applique la gomme à un StrokeElement.
 *  - mode "stroke"  : le trait touché disparaît en entier.
 *  - mode "partial" : la zone gommée est retirée, le reste est découpé.
 * Retourne null si l'élément n'est pas touché, sinon ses remplaçants
 * (tableau vide = supprimé). Les éléments verrouillés ne sont jamais gommés.
 *
 * Un élément déplacé/redimensionné est gommé à l'endroit où il est AFFICHÉ :
 * sa transformation est « cuite » dans les points des morceaux restants
 * (sinon ils reviendraient à leur position d'origine).
 */
export function eraseStrokeElement(
  el: StrokeElement,
  cx: number,
  cy: number,
  radius: number,
  mode: "stroke" | "partial",
): StrokeElement[] | null {
  if (el.locked) return null;
  if (!strokeElementHit(el, cx, cy, radius)) return null;
  if (mode === "stroke") return [];

  const { sx, sy, tx, ty } = elementTransform(el);
  const identity = Math.abs(sx - 1) < 1e-6 && Math.abs(sy - 1) < 1e-6 && Math.abs(tx) < 1e-6 && Math.abs(ty) < 1e-6;
  const scale = (Math.abs(sx) + Math.abs(sy)) / 2 || 1;
  const lx = (cx - tx) / sx, ly = (cy - ty) / sy;
  const localR = radius / scale + strokeHalfWidth(el.stroke) * 0.5;

  const subs = eraseStroke(el.stroke, lx, ly, localR);
  if (subs.length === 1 && subs[0] === el.stroke) return null;

  return subs.map((sub) => {
    const baked: Stroke = identity ? sub : {
      ...sub,
      width: sub.width * Math.sqrt(Math.abs(sx * sy)),
      points: sub.points.map((p) => ({ ...p, x: p.x * sx + tx, y: p.y * sy + ty })),
    };
    const fresh = strokeToElement(baked, el.zIndex);
    // Conserve les attributs d'élément (opacité, groupe…) du trait d'origine.
    return { ...el, ...fresh };
  });
}

// ── StrokeElement helpers ─────────────────────────────────────────────────────

/**
 * Compute the tight bounding box of a stroke, padded by the stroke width.
 * The padding ensures the drawn outline (which extends beyond the point coords
 * by ~strokeWidth/2) is fully enclosed.
 */
export function strokeBBox(stroke: Stroke): { x: number; y: number; w: number; h: number } {
  const { points, width, tool } = stroke;
  if (points.length === 0) return { x: 0, y: 0, w: 50, h: 50 };

  // Generous padding so round caps and thick markers are fully enclosed
  const pad = width * brushFor(tool).bboxPad;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return {
    x: minX - pad,
    y: minY - pad,
    w: Math.max(10, maxX - minX + pad * 2),
    h: Math.max(10, maxY - minY + pad * 2),
  };
}

/**
 * Convert a raw Stroke into a StrokeElement ready to be added to the canvas.
 * The bounding box is computed once and stored as the origin for future transforms.
 */
export function strokeToElement(stroke: Stroke, zIndex: number): StrokeElement {
  const { x, y, w, h } = strokeBBox(stroke);
  return {
    type:    "stroke",
    id:      stroke.id,
    x, y, w, h,
    originX: x,
    originY: y,
    originW: w,
    originH: h,
    zIndex,
    stroke,
  };
}
