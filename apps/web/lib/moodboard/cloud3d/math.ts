// MATHÉMATIQUES DU NUAGE 3D — sans DOM ni three.js.
//
// Tout ce qui se mesure (format des vignettes, projection écran, caméra en
// orbite, temps des animations, opacité de focus) vit ici, en fonctions
// pures : la scène et les vérifications hors navigateur utilisent EXACTEMENT
// le même code. Une projection recopiée à deux endroits finit toujours par
// diverger — c'est ce qui faisait dériver les libellés en rotation.
//
// Syntaxe volontairement « effaçable » (ni enum, ni namespace) : le fichier
// s'exécute tel quel sous `node --experimental-strip-types`.

/** Plafond de format : au-delà, l'image est recadrée au centre, jamais étirée. */
export const RATIO_MAX = 8;

export function ratioBorne(r: number): number {
  if (!Number.isFinite(r) || r <= 0) return 1;
  return Math.max(1 / RATIO_MAX, Math.min(RATIO_MAX, r));
}

/** Demi-axes du quad pour une aire constante : [√r, 1/√r]. */
export function formatQuad(r: number): [number, number] {
  const k = Math.sqrt(ratioBorne(r));
  return [k, 1 / k];
}

/**
 * Rectangle de l'image DANS sa case d'atlas, en pixels flottants : l'image
 * est calée (letterbox) dans la case moins une gouttière, sans déformation.
 * Les coordonnées flottantes gardent le ratio exact — arrondir la hauteur
 * d'un 8:1 (31,5 px) coûtait 1,6 % d'erreur.
 */
export function rectLetterbox(r: number, cell: number, gouttiere: number) {
  const rb = ratioBorne(r);
  const inner = cell - 2 * gouttiere;
  const w = rb >= 1 ? inner : inner * rb;
  const h = rb >= 1 ? inner / rb : inner;
  return { x: (cell - w) / 2, y: (cell - h) / 2, w, h };
}

/** Recadrage centré de la source quand son ratio dépasse le plafond. */
export function recadrageSource(sw: number, sh: number) {
  const r = sw / Math.max(1, sh);
  const rb = ratioBorne(r);
  if (Math.abs(rb - r) < 1e-9) return { sx: 0, sy: 0, sw, sh };
  if (r > rb) { const w = sh * rb; return { sx: (sw - w) / 2, sy: 0, sw: w, sh }; }
  const h = sw / rb;
  return { sx: 0, sy: (sh - h) / 2, sw, sh: h };
}

// ── Temps ────────────────────────────────────────────────────────────────
// Toutes les constantes sont exprimées « par frame à 60 Hz » puis converties
// selon le temps réellement écoulé : le geste a la même inertie à 120 Hz.

/** Facteur d'amortissement sur `dt` secondes, pour `parFrame60` par frame à 60 Hz. */
export function amortissement(parFrame60: number, dt: number): number {
  return Math.pow(parFrame60, dt * 60);
}

export function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/** Avance d'une transition de `duree` secondes. Renvoie le nouveau curseur 0..1. */
export function avancer(curseur: number, dt: number, duree: number): number {
  return Math.min(1, curseur + Math.min(dt, 0.25) / duree);
}

// ── Projection ───────────────────────────────────────────────────────────

export interface PointEcran { x: number; y: number; z: number }

/**
 * Projette un point du nuage à l'écran (px CSS), EXACTEMENT comme le shader :
 * matrice du monde, puis matrice de vue, puis focale. `z` = profondeur (>0).
 * Renvoie false derrière la caméra.
 */
export function projeter(
  x: number, y: number, z: number,
  monde: ArrayLike<number>, vue: ArrayLike<number>,
  w: number, h: number, fovDeg: number, out: PointEcran,
): boolean {
  const m = monde;
  const wx = m[0] * x + m[4] * y + m[8] * z + m[12];
  const wy = m[1] * x + m[5] * y + m[9] * z + m[13];
  const wz = m[2] * x + m[6] * y + m[10] * z + m[14];
  const v = vue;
  const vx = v[0] * wx + v[4] * wy + v[8] * wz + v[12];
  const vy = v[1] * wx + v[5] * wy + v[9] * wz + v[13];
  const vz = v[2] * wx + v[6] * wy + v[10] * wz + v[14];
  if (vz > -0.05) return false;
  const f = h / (2 * Math.tan((fovDeg * Math.PI) / 360));
  out.x = w / 2 + (vx * f) / -vz;
  out.y = h / 2 - (vy * f) / -vz;
  out.z = -vz;
  return true;
}

/** Pixels écran par unité monde à la profondeur `z`. */
export function pxParUnite(h: number, fovDeg: number, z: number): number {
  return h / (2 * Math.tan((fovDeg * Math.PI) / 360)) / z;
}

// ── Caméra en orbite ─────────────────────────────────────────────────────
// La caméra tourne autour du POINT REGARDÉ (la cible), pas de l'origine : on
// peut se déplacer dans un amas puis le faire pivoter sur lui-même.

export interface Orbite { cx: number; cy: number; cz: number; d: number; theta: number; phi: number }

export const PHI_MIN = 0.08;
export const PHI_MAX = Math.PI - 0.08;

export function oeil(o: Orbite): [number, number, number] {
  const s = Math.sin(o.phi);
  return [o.cx + o.d * s * Math.sin(o.theta), o.cy + o.d * Math.cos(o.phi), o.cz + o.d * s * Math.cos(o.theta)];
}

/** Axes écran (droite, haut) de la caméra, dans le repère du monde. */
export function axes(o: Orbite) {
  const ct = Math.cos(o.theta), st = Math.sin(o.theta), cp = Math.cos(o.phi), sp = Math.sin(o.phi);
  return {
    droite: [ct, 0, -st] as [number, number, number],
    haut: [-cp * st, sp, -cp * ct] as [number, number, number],
  };
}

export function tourner(o: Orbite, dTheta: number, dPhi: number): Orbite {
  return { ...o, theta: o.theta + dTheta, phi: Math.max(PHI_MIN, Math.min(PHI_MAX, o.phi + dPhi)) };
}

/** Déplacement : le contenu suit le doigt, au pixel près sur le plan de la cible. */
export function deplacer(o: Orbite, dxPx: number, dyPx: number, hPx: number, fovDeg: number): Orbite {
  const upp = (2 * o.d * Math.tan((fovDeg * Math.PI) / 360)) / hPx;
  const { droite, haut } = axes(o);
  return {
    ...o,
    cx: o.cx - droite[0] * dxPx * upp + haut[0] * dyPx * upp,
    cy: o.cy - droite[1] * dxPx * upp + haut[1] * dyPx * upp,
    cz: o.cz - droite[2] * dxPx * upp + haut[2] * dyPx * upp,
  };
}

/**
 * Zoom VERS LE CURSEUR : le point du plan de la cible situé sous le curseur
 * reste sous le curseur. `nx`, `ny` en coordonnées normalisées (-1..1, y vers
 * le haut). `facteur` < 1 rapproche.
 */
export function zoomerVers(
  o: Orbite, facteur: number, nx: number, ny: number,
  aspect: number, fovDeg: number, dMin: number, dMax: number,
): Orbite {
  const d2 = Math.max(dMin, Math.min(dMax, o.d * facteur));
  const s = d2 / o.d;
  const t = Math.tan((fovDeg * Math.PI) / 360);
  const ox = nx * t * aspect * o.d, oy = ny * t * o.d;
  const { droite, haut } = axes(o);
  const k = 1 - s;
  return {
    ...o, d: d2,
    cx: o.cx + (droite[0] * ox + haut[0] * oy) * k,
    cy: o.cy + (droite[1] * ox + haut[1] * oy) * k,
    cz: o.cz + (droite[2] * ox + haut[2] * oy) * k,
  };
}

/** Interpolation de deux orbites (cible linéaire, distance logarithmique). */
export function interpolerOrbite(a: Orbite, b: Orbite, t: number): Orbite {
  return {
    cx: a.cx + (b.cx - a.cx) * t, cy: a.cy + (b.cy - a.cy) * t, cz: a.cz + (b.cz - a.cz) * t,
    d: Math.exp(Math.log(a.d) + (Math.log(b.d) - Math.log(a.d)) * t),
    theta: a.theta + (b.theta - a.theta) * t,
    phi: a.phi + (b.phi - a.phi) * t,
  };
}

/** Distance qui fait tenir une sphère de rayon `r` dans le champ (vertical ET horizontal). */
export function distanceCadrage(r: number, fovDeg: number, aspect: number): number {
  const v = (fovDeg * Math.PI) / 360;
  const hz = Math.atan(Math.tan(v) * aspect);
  return (r / Math.sin(Math.min(v, hz))) * 1.05;
}

/**
 * Distance de focus : l'image occupe `fracH` de la hauteur, sauf si elle
 * déborderait alors en largeur (panoramique sur écran étroit) — dans ce cas
 * elle est cadrée à `fracWMax` de la largeur.
 */
export function distanceFocus(
  largeur: number, hauteur: number, fovDeg: number, aspect: number, fracH = 0.72, fracWMax = 0.94,
): number {
  const t = 2 * Math.tan((fovDeg * Math.PI) / 360);
  return Math.max(hauteur / (fracH * t), largeur / (fracWMax * t * aspect));
}

// ── Opacité de focus (A10) ───────────────────────────────────────────────
// Nette autour du point regardé, estompée au loin. Les rayons suivent la
// distance de la caméra (on se rapproche → la zone nette se resserre) et la
// taille du nuage (dézoomé, tout le nuage est net).

export const OPACITE_LOIN = 0.3;

export function rayonsFocus(d: number, rayonNuage: number): [number, number] {
  const r0 = 0.35 * d;
  return [r0, r0 + Math.max(0.9 * d, 0.6 * rayonNuage)];
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** Même formule que le vertex shader (`vAlpha`). */
export function opaciteFocus(distAuFocus: number, r0: number, r1: number): number {
  return 1 + (OPACITE_LOIN - 1) * smoothstep(r0, r1, distAuFocus);
}

// ── Libellés : masquage des chevauchements ───────────────────────────────

export interface RectLibelle { x: number; y: number; w: number; h: number; priorite: number }

/** Glouton par priorité décroissante : renvoie, pour chaque libellé, s'il est affiché. */
export function libellesVisibles(rects: (RectLibelle | null)[], marge = 4): boolean[] {
  const ordre = rects.map((_, i) => i).filter((i) => rects[i]).sort((a, b) => rects[b]!.priorite - rects[a]!.priorite);
  const gardes: RectLibelle[] = [];
  const out = rects.map(() => false);
  for (const i of ordre) {
    const r = rects[i]!;
    const touche = gardes.some((g) =>
      Math.abs(g.x - r.x) * 2 < g.w + r.w + marge * 2 && Math.abs(g.y - r.y) * 2 < g.h + r.h + marge * 2);
    if (!touche) { gardes.push(r); out[i] = true; }
  }
  return out;
}
