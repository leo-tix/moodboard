"use client";

// Poignées de sélection / redimensionnement de l'éditeur de planches.
//
// Principes (inspirés de Figma / Freeform / tldraw) :
//   - visuel à TAILLE ÉCRAN CONSTANTE quel que soit le zoom : toutes les
//     dimensions sont exprimées en px écran puis divisées par le zoom, car les
//     poignées vivent dans des calques mis à l'échelle (react-rnd, overlay) ;
//   - zone de saisie plus large que le visuel (surtout en tactile) ;
//   - coins = carrés arrondis blancs à bord accent + ombre douce, côtés =
//     pilules ; curseurs diagonaux / axiaux adaptés.

import React from "react";
import { Lock } from "lucide-react";

/** Couleur d'accent de la sélection (bleu doux, lisible sur fond sombre et sur images). */
export const SELECTION_COLOR = "#5b9dff";
export const SELECTION_COLOR_SOFT = "rgba(91, 157, 255, 0.55)";

export type HandleDir = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

/** Dimensions en px ÉCRAN (à diviser par le zoom). */
export function handleMetrics(isTouch: boolean) {
  return isTouch
    ? { cornerHit: 44, cornerSize: 14, edgeHit: 28, pillLong: 22, pillShort: 7, outline: 2 }
    : { cornerHit: 18, cornerSize: 10, edgeHit: 10, pillLong: 16, pillShort: 5, outline: 1.5 };
}

export const HANDLE_CURSORS: Record<HandleDir, string> = {
  nw: "nwse-resize",
  se: "nwse-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
};

/**
 * Visuel d'une poignée, centré dans sa zone de saisie (le parent doit être
 * positionné). `group/h` sur le parent → léger grossissement au survol.
 */
export function HandleVisual({
  kind,
  zoom,
  isTouch = false,
  horizontal = true,
}: {
  kind: "corner" | "edge" | "point";
  zoom: number;
  isTouch?: boolean;
  /** Pour les pilules : orientation le long d'un bord haut/bas (true) ou gauche/droite. */
  horizontal?: boolean;
}) {
  const m = handleMetrics(isTouch);
  const z = zoom > 0 ? zoom : 1;
  let w: number;
  let h: number;
  let radius: number;
  if (kind === "corner") {
    w = h = m.cornerSize;
    radius = 3;
  } else if (kind === "point") {
    w = h = m.cornerSize;
    radius = m.cornerSize;
  } else {
    w = horizontal ? m.pillLong : m.pillShort;
    h = horizontal ? m.pillShort : m.pillLong;
    radius = m.pillLong;
  }
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 transition-[scale] duration-100 group-hover/h:scale-125 group-active/h:scale-110"
      style={{
        width: w / z,
        height: h / z,
        borderRadius: radius / z,
        background: "#ffffff",
        border: `${1.5 / z}px solid ${SELECTION_COLOR}`,
        boxShadow: `0 ${1 / z}px ${3 / z}px rgba(0,0,0,0.35), 0 0 0 ${0.5 / z}px rgba(0,0,0,0.12)`,
        boxSizing: "border-box",
      }}
    />
  );
}

// ── react-rnd ─────────────────────────────────────────────────────────────────

type RndDir = "top" | "right" | "bottom" | "left" | "topRight" | "bottomRight" | "bottomLeft" | "topLeft";

const RND_TO_DIR: Record<RndDir, HandleDir> = {
  top: "n", right: "e", bottom: "s", left: "w",
  topRight: "ne", bottomRight: "se", bottomLeft: "sw", topLeft: "nw",
};

/**
 * Styles des zones de saisie react-rnd (fusionnés par re-resizable avec ses
 * styles par défaut : toutes les propriétés de position sont donc posées).
 * Les côtés s'arrêtent avant les coins pour que ceux-ci restent prioritaires.
 */
export function rndHandleStyles(zoom: number, isTouch: boolean): Record<RndDir, React.CSSProperties> {
  const m = handleMetrics(isTouch);
  const z = zoom > 0 ? zoom : 1;
  const c = m.cornerHit / z;
  const e = m.edgeHit / z;
  const corner = (dir: HandleDir, top: boolean, left: boolean): React.CSSProperties => ({
    width: c,
    height: c,
    top: top ? -c / 2 : undefined,
    bottom: top ? undefined : -c / 2,
    left: left ? -c / 2 : undefined,
    right: left ? undefined : -c / 2,
    cursor: HANDLE_CURSORS[dir],
    zIndex: 2,
    touchAction: "none",
  });
  const row = (top: boolean): React.CSSProperties => ({
    width: `calc(100% - ${c}px)`,
    height: e,
    left: c / 2,
    right: undefined,
    top: top ? -e / 2 : undefined,
    bottom: top ? undefined : -e / 2,
    cursor: HANDLE_CURSORS.n,
    zIndex: 1,
    touchAction: "none",
  });
  const col = (left: boolean): React.CSSProperties => ({
    width: e,
    height: `calc(100% - ${c}px)`,
    top: c / 2,
    bottom: undefined,
    left: left ? -e / 2 : undefined,
    right: left ? undefined : -e / 2,
    cursor: HANDLE_CURSORS.e,
    zIndex: 1,
    touchAction: "none",
  });
  return {
    topLeft: corner("nw", true, true),
    topRight: corner("ne", true, false),
    bottomLeft: corner("sw", false, true),
    bottomRight: corner("se", false, false),
    top: row(true),
    bottom: row(false),
    left: col(true),
    right: col(false),
  };
}

/** Classes des zones de saisie (groupe Tailwind pour le survol du visuel). */
export const RND_HANDLE_CLASSES: Record<RndDir, string> = {
  top: "group/h", right: "group/h", bottom: "group/h", left: "group/h",
  topRight: "group/h", bottomRight: "group/h", bottomLeft: "group/h", topLeft: "group/h",
};

/**
 * Visuels des poignées react-rnd. Les pilules latérales sont masquées quand
 * le côté correspondant est trop court à l'écran (elles chevaucheraient les
 * coins) — la zone de saisie, elle, reste active.
 */
export function rndHandleComponents(
  zoom: number,
  screenW: number,
  screenH: number,
  isTouch = false,
): Partial<Record<RndDir, React.ReactElement>> {
  const showH = screenW >= 56;
  const showV = screenH >= 56;
  const out: Partial<Record<RndDir, React.ReactElement>> = {};
  (Object.keys(RND_TO_DIR) as RndDir[]).forEach((k) => {
    const dir = RND_TO_DIR[k];
    if (dir.length === 2) out[k] = <HandleVisual kind="corner" zoom={zoom} isTouch={isTouch} />;
    else if ((dir === "n" || dir === "s") && showH) out[k] = <HandleVisual kind="edge" zoom={zoom} isTouch={isTouch} horizontal />;
    else if ((dir === "e" || dir === "w") && showV) out[k] = <HandleVisual kind="edge" zoom={zoom} isTouch={isTouch} horizontal={false} />;
  });
  return out;
}

// ── Contour de sélection ─────────────────────────────────────────────────────

/**
 * Contour net et fin, d'épaisseur écran constante. Les éléments non
 * sélectionnés n'ont pas de contour inline : le survol est géré en CSS
 * (`.canvas-item--hover`, variable `--mb-hover-w`, voir globals.css).
 */
export function selectionOutlineStyle(
  zoom: number,
  { selected, multi, locked }: { selected: boolean; multi: boolean; locked: boolean },
): React.CSSProperties {
  const z = zoom > 0 ? zoom : 1;
  if (!selected) return { ["--mb-hover-w" as string]: `${1.5 / z}px` } as React.CSSProperties;
  if (locked) {
    return {
      outline: `${1.5 / z}px dashed rgba(255,255,255,0.65)`,
      outlineOffset: 0,
    };
  }
  return {
    outline: `${(multi ? 1 : 1.5) / z}px solid ${multi ? SELECTION_COLOR_SOFT : SELECTION_COLOR}`,
    outlineOffset: 0,
  };
}

// ── Badges ───────────────────────────────────────────────────────────────────

/**
 * Pastille de verrou, en haut à droite de l'élément, taille écran constante.
 * Toujours visible quand l'élément est sélectionné, au survol sinon.
 */
export function LockBadge({ zoom, selected }: { zoom: number; selected: boolean }) {
  const z = zoom > 0 ? zoom : 1;
  return (
    <div
      aria-label="Calque verrouillé"
      className={`absolute pointer-events-none flex items-center gap-1 rounded-full bg-black/65 text-white/90 px-1.5 py-0.5 text-[10px] font-medium transition-opacity duration-150 ${
        selected ? "opacity-100" : "opacity-0 group-hover:opacity-100"
      }`}
      style={{
        top: 6 / z,
        right: 6 / z,
        transform: `scale(${1 / z})`,
        transformOrigin: "top right",
        boxShadow: "0 1px 3px rgba(0,0,0,0.4)",
        backdropFilter: "blur(4px)",
        whiteSpace: "nowrap",
      }}
    >
      <Lock size={10} strokeWidth={2.25} />
      {selected && <span>Verrouillé</span>}
    </div>
  );
}

/**
 * Badge « L × H » affiché sous la sélection pendant un redimensionnement.
 * À placer dans un parent positionné qui couvre la sélection.
 */
export function SizeBadge({ w, h, zoom }: { w: number; h: number; zoom: number }) {
  const z = zoom > 0 ? zoom : 1;
  return (
    <div
      className="absolute pointer-events-none rounded-md px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-white"
      style={{
        left: "50%",
        top: `calc(100% + ${10 / z}px)`,
        transform: `translateX(-50%) scale(${1 / z})`,
        transformOrigin: "top center",
        background: SELECTION_COLOR,
        boxShadow: "0 1px 4px rgba(0,0,0,0.35)",
        whiteSpace: "nowrap",
        zIndex: 3,
      }}
    >
      {Math.round(w)} × {Math.round(h)}
    </div>
  );
}
