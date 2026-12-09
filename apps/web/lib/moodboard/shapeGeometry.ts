import type { LinearElement, LinearPoint, ShapeElement } from "./types";

// ── Géométrie partagée des formes et des lignes/flèches ──────────────────────
//
// Source UNIQUE de vérité pour les trois rendus d'une planche : l'éditeur et
// la visionneuse (SVG, via components/moodboard/shapes/ShapeRender.tsx) et
// l'export PNG (canvas 2D, lib/moodboard/exportShapes.ts). Tout est exprimé en
// unités canvas, relatif au coin haut-gauche de l'élément : les rendus
// n'ont plus qu'à traduire des points / commandes de chemin.

export type ShapeKind = ShapeElement["shape"];
export type ArrowheadKind = LinearElement["startArrowhead"];
export type LinearRoute = NonNullable<LinearElement["route"]>;
export type StrokeStyle = "solid" | "dashed" | "dotted";

/** Ordre d'affichage dans la palette d'outils. */
export const SHAPE_KINDS: readonly ShapeKind[] = ["rectangle", "ellipse", "diamond", "triangle", "star"];
export const ARROWHEAD_KINDS: readonly ArrowheadKind[] = ["none", "arrow", "triangle", "bar", "dot"];
export const LINEAR_ROUTES: readonly LinearRoute[] = ["straight", "curved", "elbow"];
export const STROKE_STYLES: readonly StrokeStyle[] = ["solid", "dashed", "dotted"];

export function isShapeKind(v: unknown): v is ShapeKind {
  return typeof v === "string" && (SHAPE_KINDS as readonly string[]).includes(v);
}
export function isArrowheadKind(v: unknown): v is ArrowheadKind {
  return typeof v === "string" && (ARROWHEAD_KINDS as readonly string[]).includes(v);
}
export function isLinearRoute(v: unknown): v is LinearRoute {
  return typeof v === "string" && (LINEAR_ROUTES as readonly string[]).includes(v);
}

/** Motif de tirets (SVG strokeDasharray / canvas setLineDash). */
export function dashArray(style: StrokeStyle | undefined, sw: number): number[] {
  if (style === "dashed") return [sw * 4, sw * 2];
  if (style === "dotted") return [sw, sw * 2];
  return [];
}

// ── Formes ───────────────────────────────────────────────────────────────────

/**
 * Sommets d'une forme polygonale (losange, triangle, étoile) dans une boîte
 * w × h, rentrés d'une demi-épaisseur de trait pour que le contour reste dans
 * la boîte (comme le rectangle). null pour rectangle / ellipse (primitives).
 */
export function shapePolygon(shape: ShapeKind, w: number, h: number, sw: number): LinearPoint[] | null {
  const i = Math.min(sw / 2, w / 2, h / 2);
  const l = i, t = i, r = w - i, b = h - i;
  const cx = w / 2, cy = h / 2;
  if (shape === "rectangle" || shape === "ellipse") return null;
  if (shape === "diamond") {
    return [{ x: cx, y: t }, { x: r, y: cy }, { x: cx, y: b }, { x: l, y: cy }];
  }
  if (shape === "triangle") {
    return [{ x: cx, y: t }, { x: r, y: b }, { x: l, y: b }];
  }
  if (shape === "star") {
    // Étoile à 5 branches (rayon intérieur 0,5) calculée sur un cercle unité,
    // puis étirée pour remplir exactement la boîte : les branches basses
    // n'atteignent pas le bas du cercle, sans recadrage l'étoile flotterait.
    const raw: LinearPoint[] = [];
    for (let k = 0; k < 10; k++) {
      const a = -Math.PI / 2 + (k * Math.PI) / 5;
      const f = k % 2 === 0 ? 1 : 0.5;
      raw.push({ x: Math.cos(a) * f, y: Math.sin(a) * f });
    }
    const minX = Math.min(...raw.map((p) => p.x)), maxX = Math.max(...raw.map((p) => p.x));
    const minY = Math.min(...raw.map((p) => p.y)), maxY = Math.max(...raw.map((p) => p.y));
    return raw.map((p) => ({
      x: l + ((p.x - minX) / (maxX - minX)) * (r - l),
      y: t + ((p.y - minY) / (maxY - minY)) * (b - t),
    }));
  }
  return null;
}

/** Points d'un polygone au format de l'attribut SVG `points`. */
export function pointsAttr(pts: LinearPoint[]): string {
  return pts.map((p) => `${round(p.x)},${round(p.y)}`).join(" ");
}

// ── Lignes / flèches : tracé ────────────────────────────────────────────────

export type PathCmd =
  | { c: "M"; x: number; y: number }
  | { c: "L"; x: number; y: number }
  | { c: "C"; x1: number; y1: number; x2: number; y2: number; x: number; y: number };

function dedupe(points: LinearPoint[]): LinearPoint[] {
  const out: LinearPoint[] = [];
  for (const p of points) {
    const q = out[out.length - 1];
    if (!q || q.x !== p.x || q.y !== p.y) out.push(p);
  }
  return out;
}

/**
 * Commandes de chemin d'une ligne selon son tracé :
 * - straight : polyligne ;
 * - curved   : spline de Catmull-Rom passant par tous les points (2 points →
 *              arc doux, la courbe ne serait sinon qu'une droite) ;
 * - elbow    : segments orthogonaux (horizontal → vertical → horizontal, ou
 *              l'inverse si le segment est plutôt vertical).
 */
export function linearCommands(points: LinearPoint[], route: LinearRoute = "straight"): PathCmd[] {
  const pts = dedupe(points);
  if (pts.length < 2) return pts.length ? [{ c: "M", ...pts[0] }] : [];
  const cmds: PathCmd[] = [{ c: "M", x: pts[0].x, y: pts[0].y }];

  if (route === "elbow") {
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const dx = b.x - a.x, dy = b.y - a.y;
      if (dx === 0 || dy === 0) { cmds.push({ c: "L", x: b.x, y: b.y }); continue; }
      if (Math.abs(dx) >= Math.abs(dy)) {
        const mx = a.x + dx / 2;
        cmds.push({ c: "L", x: mx, y: a.y }, { c: "L", x: mx, y: b.y }, { c: "L", x: b.x, y: b.y });
      } else {
        const my = a.y + dy / 2;
        cmds.push({ c: "L", x: a.x, y: my }, { c: "L", x: b.x, y: my }, { c: "L", x: b.x, y: b.y });
      }
    }
    return cmds;
  }

  if (route === "curved") {
    if (pts.length === 2) {
      // Arc : points de contrôle décalés perpendiculairement (≈ 20 % de la longueur).
      const [a, b] = pts;
      const dx = b.x - a.x, dy = b.y - a.y;
      const nx = -dy * 0.2, ny = dx * 0.2;
      cmds.push({
        c: "C",
        x1: a.x + dx / 3 + nx, y1: a.y + dy / 3 + ny,
        x2: a.x + (2 * dx) / 3 + nx, y2: a.y + (2 * dy) / 3 + ny,
        x: b.x, y: b.y,
      });
      return cmds;
    }
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] ?? pts[i];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[i + 2] ?? p2;
      cmds.push({
        c: "C",
        x1: p1.x + (p2.x - p0.x) / 6, y1: p1.y + (p2.y - p0.y) / 6,
        x2: p2.x - (p3.x - p1.x) / 6, y2: p2.y - (p3.y - p1.y) / 6,
        x: p2.x, y: p2.y,
      });
    }
    return cmds;
  }

  for (let i = 1; i < pts.length; i++) cmds.push({ c: "L", x: pts[i].x, y: pts[i].y });
  return cmds;
}

export function commandsToD(cmds: PathCmd[], ox = 0, oy = 0): string {
  return cmds
    .map((k) =>
      k.c === "C"
        ? `C ${round(k.x1 + ox)} ${round(k.y1 + oy)} ${round(k.x2 + ox)} ${round(k.y2 + oy)} ${round(k.x + ox)} ${round(k.y + oy)}`
        : `${k.c} ${round(k.x + ox)} ${round(k.y + oy)}`,
    )
    .join(" ");
}

/** Rejoue des commandes sur un Path2D / CanvasRenderingContext2D. */
export function applyCommands(
  p: Pick<Path2D, "moveTo" | "lineTo" | "bezierCurveTo">,
  cmds: PathCmd[],
  ox = 0,
  oy = 0,
) {
  for (const k of cmds) {
    if (k.c === "M") p.moveTo(k.x + ox, k.y + oy);
    else if (k.c === "L") p.lineTo(k.x + ox, k.y + oy);
    else p.bezierCurveTo(k.x1 + ox, k.y1 + oy, k.x2 + ox, k.y2 + oy, k.x + ox, k.y + oy);
  }
}

/**
 * Direction SORTANTE aux deux extrémités du tracé (radians) : à la fin, le
 * sens de parcours ; au début, le sens inverse. C'est l'orientation de la
 * pointe de flèche (la pointe « regarde » vers l'extérieur de la ligne).
 */
export function endAngles(cmds: PathCmd[]): { start: number | null; end: number | null } {
  if (cmds.length < 2) return { start: null, end: null };
  const pts: LinearPoint[] = [];
  for (const k of cmds) {
    if (k.c === "C") pts.push({ x: k.x1, y: k.y1 }, { x: k.x2, y: k.y2 });
    pts.push({ x: k.x, y: k.y });
  }
  const first = pts[0];
  const last = pts[pts.length - 1];
  let start: number | null = null;
  for (let i = 1; i < pts.length; i++) {
    const dx = first.x - pts[i].x, dy = first.y - pts[i].y;
    if (Math.hypot(dx, dy) > 1e-6) { start = Math.atan2(dy, dx); break; }
  }
  let end: number | null = null;
  for (let i = pts.length - 2; i >= 0; i--) {
    const dx = last.x - pts[i].x, dy = last.y - pts[i].y;
    if (Math.hypot(dx, dy) > 1e-6) { end = Math.atan2(dy, dx); break; }
  }
  return { start, end };
}

// ── Pointes de flèche ───────────────────────────────────────────────────────

/** Longueur d'une pointe (croissance linéaire avec l'épaisseur du trait). */
export function arrowheadLength(sw: number): number {
  return 4 + sw * 4;
}

export type ArrowheadShape =
  | { kind: "polyline"; points: LinearPoint[] }   // chevron ouvert, tracé au trait
  | { kind: "polygon"; points: LinearPoint[] }    // triangle plein
  | { kind: "circle"; cx: number; cy: number; r: number } // point plein
  | null;

/**
 * Géométrie d'une pointe posée en `tip`, orientée selon `angle` (direction
 * sortante, voir endAngles). Les points sont dans le même repère que `tip`.
 */
export function arrowheadShape(kind: ArrowheadKind, tip: LinearPoint, angle: number, sw: number): ArrowheadShape {
  if (kind === "none") return null;
  const len = arrowheadLength(sw);
  const cos = Math.cos(angle), sin = Math.sin(angle);
  // Repère local : u = sens de la pointe, v = perpendiculaire.
  const at = (u: number, v: number): LinearPoint => ({ x: tip.x + u * cos - v * sin, y: tip.y + u * sin + v * cos });
  if (kind === "arrow") {
    const half = len * 0.5;
    return { kind: "polyline", points: [at(-len, -half), at(0, 0), at(-len, half)] };
  }
  if (kind === "triangle") {
    const half = len * 0.45;
    return { kind: "polygon", points: [at(0, 0), at(-len, -half), at(-len, half)] };
  }
  if (kind === "bar") {
    const half = len * 0.5;
    return { kind: "polyline", points: [at(0, -half), at(0, half)] };
  }
  // dot
  const r = Math.max(2.5, sw * 1.6);
  const c = at(-r * 0.6, 0);
  return { kind: "circle", cx: c.x, cy: c.y, r };
}

/**
 * Raccourcit les extrémités du tracé sous une pointe pleine (triangle) pour que
 * l'arrondi du trait ne dépasse pas de la pointe. Renvoie une copie.
 */
export function trimForArrowheads(
  points: LinearPoint[],
  start: ArrowheadKind,
  end: ArrowheadKind,
  sw: number,
): LinearPoint[] {
  const pts = dedupe(points).map((p) => ({ ...p }));
  if (pts.length < 2) return pts;
  const trim = (i: number, j: number) => {
    const d = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
    const t = Math.min(arrowheadLength(sw) * 0.6, d * 0.45);
    if (d <= 0) return;
    pts[i] = { x: pts[i].x + ((pts[j].x - pts[i].x) / d) * t, y: pts[i].y + ((pts[j].y - pts[i].y) / d) * t };
  };
  if (end === "triangle") trim(pts.length - 1, pts.length - 2);
  if (start === "triangle") trim(0, 1);
  return pts;
}

/** Contrainte Maj : aligne `p` sur l'angle multiple de 45° le plus proche autour de `from`. */
export function snapAngle45(from: LinearPoint, p: LinearPoint): LinearPoint {
  const dx = p.x - from.x, dy = p.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) return { ...p };
  const step = Math.PI / 4;
  const a = Math.round(Math.atan2(dy, dx) / step) * step;
  // Projection de la longueur sur la direction retenue (suit mieux le curseur).
  const proj = dx * Math.cos(a) + dy * Math.sin(a);
  return { x: from.x + Math.cos(a) * proj, y: from.y + Math.sin(a) * proj };
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}
