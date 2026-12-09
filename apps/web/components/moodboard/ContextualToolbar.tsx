"use client";

import React, { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Lock, LockOpen, Trash2, LayoutGrid, LayoutPanelTop,
  AlignStartVertical, AlignCenterVertical, AlignEndVertical,
  AlignStartHorizontal, AlignCenterHorizontal, AlignEndHorizontal,
  AlignLeft, AlignCenter, AlignRight, ArrowLeft, ArrowRight,
  Underline, Strikethrough,
} from "lucide-react";
import { FontFamilySelect, FontSizeControl, TextMoreOptions } from "@/components/moodboard/TextStyleControls";
import type {
  CanvasElement,
  ImageElement,
  TextElement,
  ColorElement,
  StickyElement,
  ShapeElement,
  LinearElement,
} from "@/lib/moodboard/types";

interface Patch {
  [key: string]: unknown;
}

interface Props {
  elements: CanvasElement[];
  selectedIds: string[];
  onUpdateMany: (updates: Array<{ id: string; patch: Patch }>) => void;
  onDeleteSelected: () => void;
  /** Center-X of selection in viewport coordinates */
  posX: number;
  /** Top-Y of selection in viewport coordinates (toolbar renders above) */
  posY: number;
  /** Enlarge buttons/hit areas for touch devices */
  isTouchDevice?: boolean;
  /**
   * Optionnel : décalage vertical (px écran) qui fait passer la barre SOUS la
   * sélection quand elle sortirait par le haut de la zone visible (en général
   * hauteur de la barre + hauteur de la sélection à l'écran + marges). Absent →
   * simple recadrage vertical contre le bord haut.
   */
  flipBelowOffset?: number;
}

// ── Recadrage dans la zone visible ──────────────────────────────────────────
// L'éditeur positionne la barre en coordonnées canvas (centrée au-dessus de la
// sélection), sans savoir si elle tient à l'écran : une sélection près d'un
// bord la faisait sortir (whiteSpace nowrap). On mesure donc son rect réel et
// celui du premier ancêtre qui rogne (le viewport du canvas), puis on applique
// un décalage correctif via des variables CSS — hors du contrôle de React, pour
// ne pas provoquer de re-rendu. Le pan/zoom de l'éditeur passant directement
// par le DOM (sans rendu React), la mesure tourne à chaque frame tant que la
// barre est montée ; elle n'écrit que si la correction change.

const EDGE = 8;

function findClipRect(el: HTMLElement): { left: number; right: number; top: number } {
  let node = el.parentElement;
  while (node && node !== document.body) {
    const cs = getComputedStyle(node);
    if (cs.overflowX !== "visible" || cs.overflowY !== "visible") {
      const r = node.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top };
    }
    node = node.parentElement;
  }
  return { left: 0, right: window.innerWidth, top: 0 };
}

function useKeepInView(ref: React.RefObject<HTMLDivElement | null>, flipBelowOffset?: number) {
  const flipRef = useRef(flipBelowOffset);
  useLayoutEffect(() => { flipRef.current = flipBelowOffset; }, [flipBelowOffset]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let dx = 0;
    let dy = 0;
    let raf = 0;
    let clip: { left: number; right: number; top: number } | null = null;
    let frame = 0;

    const tick = () => {
      // Le conteneur bouge rarement (redimensionnement) : re-mesuré ~2×/s.
      if (!clip || frame++ % 30 === 0) clip = findClipRect(el);
      const r = el.getBoundingClientRect();
      // Position « naturelle » = mesurée moins la correction déjà appliquée.
      const left = r.left - dx;
      const right = r.right - dx;
      const top = r.top - dy;
      const minL = clip.left + EDGE;
      const maxR = clip.right - EDGE;

      let ndx = 0;
      if (r.width > maxR - minL || left < minL) ndx = minL - left;
      else if (right > maxR) ndx = maxR - right;

      let ndy = 0;
      if (top < clip.top + EDGE) {
        const flip = flipRef.current;
        ndy = flip !== undefined ? flip : clip.top + EDGE - top;
      }

      if (Math.abs(ndx - dx) > 0.5 || Math.abs(ndy - dy) > 0.5) {
        dx = ndx;
        dy = ndy;
        el.style.setProperty("--ctb-dx", `${Math.round(dx)}px`);
        el.style.setProperty("--ctb-dy", `${Math.round(dy)}px`);
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [ref]);
}

// ── Primitives ──────────────────────────────────────────────────────────────

// Context passed down to all primitives so they can adapt to touch without
// prop-drilling through every call site.
const TouchCtx = React.createContext(false);

function ToolBtn({
  title,
  onClick,
  children,
  active,
  danger,
}: {
  title: string;
  onClick: () => void;
  children: React.ReactNode;
  active?: boolean;
  danger?: boolean;
}) {
  const isTouch = React.useContext(TouchCtx);
  return (
    <button
      title={title}
      onClick={onClick}
      className={`rounded transition-colors flex items-center justify-center gap-0.5 flex-shrink-0 ${
        isTouch
          ? "min-w-[40px] h-[40px] px-2.5 text-[13px]"
          : "min-w-[22px] h-[22px] px-1 text-[11px]"
      } ${
        active
          ? "bg-[var(--accent,#a78bfa)]/20 text-[var(--accent,#a78bfa)]"
          : danger
          ? "text-red-400 hover:bg-red-500/10 hover:text-red-300"
          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)]"
      }`}
    >
      {children}
    </button>
  );
}

function Sep() {
  const isTouch = React.useContext(TouchCtx);
  return (
    <div
      className={`bg-[var(--border-subtle)] flex-shrink-0 ${
        isTouch ? "w-px h-6 mx-1" : "w-px h-3 mx-0.5"
      }`}
    />
  );
}

// Mini lock/unlock icons for the toolbar
const LockClosedIcon = () => <Lock size={13} strokeWidth={1.75} />;
const LockOpenIcon = () => <LockOpen size={13} strokeWidth={1.75} />;

function ColorSwatch({
  value,
  onChange,
  title,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  title: string;
  label?: string;
}) {
  const isTouch = React.useContext(TouchCtx);
  // Local state for instant swatch preview; committed to parent with ~30 ms debounce
  // so dragging the color picker doesn't trigger a heavy React re-render on every frame.
  const [local, setLocal] = useState(value);
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastExternal = React.useRef(value);

  // Sync when the selected element changes (external value update)
  React.useEffect(() => {
    if (value !== lastExternal.current) {
      lastExternal.current = value;
      setLocal(value);
    }
  }, [value]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const v = e.target.value;
    setLocal(v); // instant local preview
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      onChange(v);           // debounced canvas update (~33 fps max)
      lastExternal.current = v;
    }, 30);
  };

  // Ensure final value is committed even if the timer hasn't fired yet
  const handleBlur = () => {
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    if (local !== lastExternal.current) {
      onChange(local);
      lastExternal.current = local;
    }
  };

  return (
    <label className="relative cursor-pointer flex items-center flex-shrink-0" title={title}>
      <div
        className={`rounded border border-[var(--border-default)] flex items-center justify-center overflow-hidden ${
          isTouch ? "w-9 h-9 text-[10px]" : "w-5 h-5 text-[8px]"
        } font-bold`}
        style={{ backgroundColor: local }}
      >
        {label && <span style={{ color: local === "#ffffff" ? "#000" : "#fff", mixBlendMode: "difference" }}>{label}</span>}
      </div>
      <input
        type="color"
        value={local}
        onChange={handleChange}
        onBlur={handleBlur}
        className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
        onMouseDown={(e) => e.stopPropagation()}
      />
    </label>
  );
}

function OpacitySlider({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const [open, setOpen] = useState(false);
  const isTouch = React.useContext(TouchCtx);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  // Le curseur est rendu en portail, en position fixe au-dessus du bouton : la
  // barre peut défiler horizontalement sur petit écran (overflow-x-auto), ce
  // qui rognerait un popover en position absolue. Recadré dans l'écran.
  useLayoutEffect(() => {
    if (!open) return;
    const btn = btnRef.current;
    const pop = popRef.current;
    if (!btn || !pop) return;
    const b = btn.getBoundingClientRect();
    const w = pop.offsetWidth;
    const h = pop.offsetHeight;
    const left = Math.min(Math.max(EDGE, b.left + b.width / 2 - w / 2), window.innerWidth - w - EDGE);
    let top = b.top - h - 8;
    if (top < EDGE) top = b.bottom + 8;
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    pop.style.visibility = "visible";
  }, [open]);

  return (
    <div className="relative flex-shrink-0">
      <button
        ref={btnRef}
        title="Opacité"
        onClick={() => setOpen((v) => !v)}
        className={`rounded transition-colors text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)] ${
          isTouch ? "h-[40px] px-3 text-[13px]" : "h-[22px] px-1.5 text-[11px]"
        }`}
      >
        {Math.round(value * 100)}%
      </button>
      {open && createPortal(
        <div
          ref={popRef}
          // data-role="toolbar" : l'éditeur ne désélectionne pas sur un geste
          // parti d'ici (le portail est hors de la barre dans le DOM).
          data-role="toolbar"
          style={{ position: "fixed", left: 0, top: 0, visibility: "hidden", zIndex: 300 }}
          className="bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-lg shadow-xl p-3 flex flex-col items-center gap-1.5"
          onMouseDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
        >
          <span className="text-[10px] text-[var(--text-tertiary)]">{Math.round(value * 100)}%</span>
          <input
            type="range"
            min={0.05}
            max={1}
            step={0.05}
            value={value}
            onChange={(e) => onChange(Number(e.target.value))}
            className="w-24 accent-[var(--accent,#a78bfa)]"
          />
        </div>,
        document.body,
      )}
    </div>
  );
}

// ── Layout unit helpers ───────────────────────────────────────────────────────
// A "unit" is the atom of layout: either a group (all elements sharing a groupId,
// treated as a single bounding-box) or a standalone element.

type Unit = {
  ids: string[];
  elements: CanvasElement[];
  /** Bounding box of the unit in canvas coordinates */
  x: number;
  y: number;
  w: number;
  h: number;
};

/** Partition selected elements into units (one per group + one per standalone). */
function buildUnits(els: CanvasElement[]): Unit[] {
  const groupMap = new Map<string, CanvasElement[]>();
  const singles: CanvasElement[] = [];

  for (const el of els) {
    if (el.groupId) {
      const g = groupMap.get(el.groupId) ?? [];
      g.push(el);
      groupMap.set(el.groupId, g);
    } else {
      singles.push(el);
    }
  }

  const units: Unit[] = [];

  for (const [, members] of groupMap) {
    const x = Math.min(...members.map((e) => e.x));
    const y = Math.min(...members.map((e) => e.y));
    const w = Math.max(...members.map((e) => e.x + e.w)) - x;
    const h = Math.max(...members.map((e) => e.y + e.h)) - y;
    units.push({ ids: members.map((e) => e.id), elements: members, x, y, w, h });
  }

  for (const el of singles) {
    units.push({ ids: [el.id], elements: [el], x: el.x, y: el.y, w: el.w, h: el.h });
  }

  return units;
}

/**
 * Build the patch list to move a unit's top-left to (newX, newY).
 *
 * - Single element → move + resize to (newW, newH) when provided.
 * - Group          → translate only (preserve internal layout).
 *                    Scaling would produce a "grid inside the group" effect,
 *                    so groups always keep their actual member sizes.
 *                    Pass (newW, newH) here to influence nothing for groups —
 *                    the caller should use (unit.w, unit.h) for spacing instead.
 */
function unitPatches(
  unit: Unit,
  newX: number,
  newY: number,
  newW?: number,
  newH?: number,
): Array<{ id: string; patch: Patch }> {
  if (unit.ids.length === 1) {
    const el = unit.elements[0];
    return [
      {
        id: el.id,
        patch: { x: newX, y: newY, w: newW ?? el.w, h: newH ?? el.h },
      },
    ];
  }

  // Group: translate every member by the same delta — do NOT scale.
  // Scaling members to fit a "cell" creates a nested grid effect and breaks
  // the user's intentional internal arrangement.
  const dx = newX - unit.x;
  const dy = newY - unit.y;
  return unit.elements.map((el) => ({
    id: el.id,
    patch: { x: el.x + dx, y: el.y + dy },
  }));
}

// ── Layout / Arrangement SVG icons ──────────────────────────────────────────

const ICON = { size: 13, strokeWidth: 1.75 } as const;
const LayoutIcons = {
  grid: <LayoutGrid size={ICON.size} strokeWidth={ICON.strokeWidth} />,
  masonry: <LayoutPanelTop size={ICON.size} strokeWidth={ICON.strokeWidth} />,
};

// ── Alignment icons (lucide) ─────────────────────────────────────────────────

const AlignIcons = {
  left: <AlignStartVertical size={ICON.size} strokeWidth={ICON.strokeWidth} />,
  centerH: <AlignCenterVertical size={ICON.size} strokeWidth={ICON.strokeWidth} />,
  right: <AlignEndVertical size={ICON.size} strokeWidth={ICON.strokeWidth} />,
  top: <AlignStartHorizontal size={ICON.size} strokeWidth={ICON.strokeWidth} />,
  centerV: <AlignCenterHorizontal size={ICON.size} strokeWidth={ICON.strokeWidth} />,
  bottom: <AlignEndHorizontal size={ICON.size} strokeWidth={ICON.strokeWidth} />,
};

// ── Main toolbar ─────────────────────────────────────────────────────────────

export function ContextualToolbar({
  elements,
  selectedIds,
  onUpdateMany,
  onDeleteSelected,
  posX,
  posY,
  isTouchDevice = false,
  flipBelowOffset,
}: Props) {
  // Hooks avant tout retour anticipé (règles des hooks).
  const rootRef = useRef<HTMLDivElement>(null);
  useKeepInView(rootRef, flipBelowOffset);

  const selected = elements.filter((el) => selectedIds.includes(el.id));
  if (selected.length === 0) return null;

  const isMulti = selected.length > 1;
  const single = !isMulti ? selected[0] : null;

  const upd = (id: string, patch: Patch) => onUpdateMany([{ id, patch }]);

  // Lock helpers — computed from current selection
  const anyLocked = selected.some((el) => el.locked);
  const allLocked = selected.length > 0 && selected.every((el) => el.locked);
  const toggleLock = () =>
    onUpdateMany(selected.map((el) => ({ id: el.id, patch: { locked: !allLocked } })));

  // ── Grid arrangement ──
  // Positions units in a grid without resizing anything.
  // Column widths = max unit width per column, row heights = max unit height per row,
  // so no unit ever overlaps its neighbour regardless of size differences.
  const applyGrid = () => {
    if (selected.length < 2) return;
    const units = buildUnits(selected);
    if (units.length < 2) return;

    // Choose cols to minimise empty cells in the last row.
    // ceil(sqrt(n)) gives a near-square grid but can leave the last row half-empty
    // (e.g. 3 items → 2 cols → row 0 full, row 1 has 1 item + 1 empty cell).
    // If the empty count ≥ half the row, switch to one fewer row (= more cols),
    // which often eliminates the gap entirely (3 items → 3 cols → 1 full row).
    const sqrtCols  = Math.ceil(Math.sqrt(units.length));
    const sqrtRows  = Math.ceil(units.length / sqrtCols);
    const lastEmpty = sqrtCols * sqrtRows - units.length;
    const cols = (lastEmpty >= sqrtCols / 2 && sqrtRows > 1)
      ? Math.min(units.length, Math.ceil(units.length / (sqrtRows - 1)))
      : Math.max(2, sqrtCols);

    const gap    = 12;
    const startX = Math.min(...units.map((u) => u.x));
    const startY = Math.min(...units.map((u) => u.y));

    // Sort by height descending so tall units cluster in the first rows.
    // This minimises per-row height variance and the resulting vertical gaps:
    // a row of similarly-tall units leaves no dead space below shorter neighbours.
    const sorted = [...units].sort((a, b) => b.h - a.h);

    // Per-column max width & per-row max height based on actual unit sizes
    const rows = Math.ceil(sorted.length / cols);
    const colWidths  = Array<number>(cols).fill(0);
    const rowHeights = Array<number>(rows).fill(0);
    sorted.forEach((u, i) => {
      colWidths[i % cols]              = Math.max(colWidths[i % cols],              u.w);
      rowHeights[Math.floor(i / cols)] = Math.max(rowHeights[Math.floor(i / cols)], u.h);
    });

    // Prefix sums → absolute x/y origin of each column/row
    const colX = colWidths.reduce<number[]>((acc, w, i) => {
      acc.push(i === 0 ? 0 : acc[i - 1] + colWidths[i - 1] + gap);
      return acc;
    }, []);
    const rowY = rowHeights.reduce<number[]>((acc, h, i) => {
      acc.push(i === 0 ? 0 : acc[i - 1] + rowHeights[i - 1] + gap);
      return acc;
    }, []);

    const updates: Array<{ id: string; patch: Patch }> = [];
    sorted.forEach((unit, i) => {
      updates.push(...unitPatches(unit, startX + colX[i % cols], startY + rowY[Math.floor(i / cols)]));
    });
    onUpdateMany(updates);
  };

  // ── Masonry arrangement ──
  // Fills columns shortest-first without resizing anything.
  // Column stride = max unit width so wider units never bleed into adjacent columns.
  const applyMasonry = () => {
    if (selected.length < 2) return;
    const units = buildUnits(selected);
    if (units.length < 2) return;

    // Same cols heuristic as grid: avoid leaving the last slots empty
    const sqrtCols  = Math.ceil(Math.sqrt(units.length));
    const sqrtRows  = Math.ceil(units.length / sqrtCols);
    const lastEmpty = sqrtCols * sqrtRows - units.length;
    const cols = (lastEmpty >= sqrtCols / 2 && sqrtRows > 1)
      ? Math.min(units.length, Math.ceil(units.length / (sqrtRows - 1)))
      : Math.max(2, sqrtCols);

    const gap    = 12;
    const startX = Math.min(...units.map((u) => u.x));
    const startY = Math.min(...units.map((u) => u.y));

    // Sort left→right, top→bottom for a natural fill order
    const sorted = [...units].sort((a, b) => a.x - b.x || a.y - b.y);

    // Pass 1 — assign each unit to a column (shortest-column-first).
    // We use a temporary uniform stride to drive column assignment only;
    // actual x positions are computed in pass 2 from real per-column widths.
    const colHtmp = Array<number>(cols).fill(0);
    const assignments: Array<{ unit: Unit; col: number; relY: number }> = [];
    for (const unit of sorted) {
      const col = colHtmp.indexOf(Math.min(...colHtmp));
      assignments.push({ unit, col, relY: colHtmp[col] });
      colHtmp[col] += unit.h + gap;
    }

    // Pass 2 — per-column max width → tight x positions with no wasted space.
    // A column of narrow images no longer inherits the stride of a wide group
    // sitting in another column (which was the source of the "empty column" look).
    const colWidths = Array<number>(cols).fill(0);
    for (const { unit, col } of assignments) {
      colWidths[col] = Math.max(colWidths[col], unit.w);
    }
    const colX = colWidths.reduce<number[]>((acc, w, i) => {
      acc.push(i === 0 ? 0 : acc[i - 1] + colWidths[i - 1] + gap);
      return acc;
    }, []);

    const updates: Array<{ id: string; patch: Patch }> = [];
    for (const { unit, col, relY } of assignments) {
      updates.push(...unitPatches(unit, startX + colX[col], startY + relY));
    }
    onUpdateMany(updates);
  };

  const align = (type: "left" | "centerH" | "right" | "top" | "centerV" | "bottom") => {
    const minX = Math.min(...selected.map((el) => el.x));
    const minY = Math.min(...selected.map((el) => el.y));
    const maxX = Math.max(...selected.map((el) => el.x + el.w));
    const maxY = Math.max(...selected.map((el) => el.y + el.h));
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    onUpdateMany(
      selected.map((el) => {
        let patch: Patch = {};
        if (type === "left") patch = { x: minX };
        else if (type === "centerH") patch = { x: cx - el.w / 2 };
        else if (type === "right") patch = { x: maxX - el.w };
        else if (type === "top") patch = { y: minY };
        else if (type === "centerV") patch = { y: cy - el.h / 2 };
        else if (type === "bottom") patch = { y: maxY - el.h };
        return { id: el.id, patch };
      })
    );
  };

  // Height of the toolbar bar: ~44px on touch, ~32px on desktop
  const toolbarH = isTouchDevice ? 52 : 36;

  return (
    <TouchCtx.Provider value={isTouchDevice}>
    <div
      ref={rootRef}
      data-role="toolbar"
      // Petits écrans (< 480px) : la barre ne tient pas sur une ligne → elle
      // défile horizontalement (barre de défilement masquée) au lieu de déborder.
      className="absolute z-[200] flex items-center gap-0.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-xl shadow-xl px-2 py-1 max-w-[calc(100vw-16px)] max-[480px]:overflow-x-auto max-[480px]:scrollbar-none max-[480px]:overscroll-x-contain"
      style={{
        left: posX,
        top: Math.max(4, posY - toolbarH - 4),
        // --ctb-dx / --ctb-dy : correction de recadrage (voir useKeepInView).
        transform: "translate(calc(-50% + var(--ctb-dx, 0px)), var(--ctb-dy, 0px))",
        // Défilement horizontal au doigt autorisé dans la barre même si le
        // canvas bloque les gestes natifs (touch-action: none).
        touchAction: "pan-x",
        pointerEvents: "all",
        whiteSpace: "nowrap",
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
    >
      {/* ── Multi-select: alignment ── */}
      {isMulti && (
        <>
          <ToolBtn title="Aligner à gauche" onClick={() => align("left")}>{AlignIcons.left}</ToolBtn>
          <ToolBtn title="Centrer horizontalement" onClick={() => align("centerH")}>{AlignIcons.centerH}</ToolBtn>
          <ToolBtn title="Aligner à droite" onClick={() => align("right")}>{AlignIcons.right}</ToolBtn>
          <Sep />
          <ToolBtn title="Aligner en haut" onClick={() => align("top")}>{AlignIcons.top}</ToolBtn>
          <ToolBtn title="Centrer verticalement" onClick={() => align("centerV")}>{AlignIcons.centerV}</ToolBtn>
          <ToolBtn title="Aligner en bas" onClick={() => align("bottom")}>{AlignIcons.bottom}</ToolBtn>
          <Sep />
          <ToolBtn title="Agencer en grille uniforme" onClick={applyGrid}>{LayoutIcons.grid}</ToolBtn>
          <ToolBtn title="Agencer en maçonnerie (masonry)" onClick={applyMasonry}>{LayoutIcons.masonry}</ToolBtn>
          <Sep />
        </>
      )}

      {/* ── Single: type-specific ── */}
      {single && (
        <>
          {/* Image */}
          {single.type === "image" && (
            <>
              <ToolBtn
                title="Couvrir (rogner pour remplir)"
                active={(single as ImageElement).objectFit !== "contain"}
                onClick={() => upd(single.id, { objectFit: "cover" })}
              >
                Cover
              </ToolBtn>
              <ToolBtn
                title="Adapter (afficher entièrement)"
                active={(single as ImageElement).objectFit === "contain"}
                onClick={() => upd(single.id, { objectFit: "contain" })}
              >
                Fit
              </ToolBtn>
              <Sep />
            </>
          )}

          {/* Text */}
          {single.type === "text" && (
            <>
              {/* Alignment — L / C / R */}
              {(["left", "center", "right"] as const).map((align) => (
                <ToolBtn
                  key={align}
                  title={align === "left" ? "Gauche" : align === "center" ? "Centré" : "Droite"}
                  active={((single as TextElement).textAlign ?? "left") === align}
                  onClick={() => upd(single.id, { textAlign: align })}
                >
                  {align === "left" && <AlignLeft size={13} strokeWidth={1.75} />}
                  {align === "center" && <AlignCenter size={13} strokeWidth={1.75} />}
                  {align === "right" && <AlignRight size={13} strokeWidth={1.75} />}
                </ToolBtn>
              ))}
              <Sep />
              <ToolBtn
                title="Gras (Ctrl+B)"
                active={(single as TextElement).bold}
                onClick={() => upd(single.id, { bold: !(single as TextElement).bold })}
              >
                <strong className="font-bold">B</strong>
              </ToolBtn>
              <ToolBtn
                title="Italique (Ctrl+I)"
                active={(single as TextElement).italic}
                onClick={() => upd(single.id, { italic: !(single as TextElement).italic })}
              >
                <em>I</em>
              </ToolBtn>
              <ToolBtn
                title="Souligné (Ctrl+U)"
                active={!!(single as TextElement).underline}
                onClick={() => upd(single.id, { underline: !(single as TextElement).underline })}
              >
                <Underline size={13} strokeWidth={1.75} />
              </ToolBtn>
              <ToolBtn
                title="Barré"
                active={!!(single as TextElement).strike}
                onClick={() => upd(single.id, { strike: !(single as TextElement).strike })}
              >
                <Strikethrough size={13} strokeWidth={1.75} />
              </ToolBtn>
              <Sep />
              <FontFamilySelect
                value={(single as TextElement).fontFamily}
                bold={(single as TextElement).bold}
                italic={(single as TextElement).italic}
                isTouch={isTouchDevice}
                onChange={(id) => upd(single.id, { fontFamily: id })}
              />
              <FontSizeControl
                value={(single as TextElement).fontSize}
                isTouch={isTouchDevice}
                onChange={(fs) => upd(single.id, { fontSize: fs })}
              />
              <ColorSwatch
                value={(single as TextElement).color}
                onChange={(v) => upd(single.id, { color: v })}
                title="Couleur du texte"
              />
              <TextMoreOptions
                lineHeight={(single as TextElement).lineHeight}
                letterSpacing={(single as TextElement).letterSpacing}
                backgroundColor={(single as TextElement).backgroundColor}
                isTouch={isTouchDevice}
                onChange={(patch) => upd(single.id, patch)}
              />
              <Sep />
            </>
          )}

          {/* Color block */}
          {single.type === "color" && (
            <>
              <ColorSwatch
                value={(single as ColorElement).color}
                onChange={(v) => upd(single.id, { color: v })}
                title="Couleur du bloc"
              />
              <Sep />
            </>
          )}

          {/* Sticky */}
          {single.type === "sticky" && (
            <>
              <ColorSwatch
                value={(single as StickyElement).backgroundColor}
                onChange={(v) => upd(single.id, { backgroundColor: v })}
                title="Couleur de fond"
              />
              <ColorSwatch
                value={(single as StickyElement).textColor}
                onChange={(v) => upd(single.id, { textColor: v })}
                title="Couleur du texte"
                label="A"
              />
              <FontFamilySelect
                value={(single as StickyElement).fontFamily}
                isTouch={isTouchDevice}
                onChange={(id) => upd(single.id, { fontFamily: id })}
              />
              <Sep />
            </>
          )}

          {/* Shape */}
          {single.type === "shape" && (
            <>
              <ColorSwatch
                value={(single as ShapeElement).fillColor === "transparent" ? "#000000" : (single as ShapeElement).fillColor}
                onChange={(v) => upd(single.id, { fillColor: v })}
                title="Couleur de remplissage"
                label="F"
              />
              <button
                title="Pas de remplissage"
                onClick={() => upd(single.id, { fillColor: "transparent" })}
                className={`rounded text-[10px] px-1 h-[22px] flex-shrink-0 transition-colors ${
                  (single as ShapeElement).fillColor === "transparent"
                    ? "bg-[var(--accent,#a78bfa)]/20 text-[var(--accent,#a78bfa)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-surface)]"
                }`}
              >
                ∅
              </button>
              <ColorSwatch
                value={(single as ShapeElement).strokeColor}
                onChange={(v) => upd(single.id, { strokeColor: v })}
                title="Couleur de bordure"
                label="S"
              />
              <input
                type="number"
                value={(single as ShapeElement).strokeWidth}
                min={0}
                max={40}
                onChange={(e) => upd(single.id, { strokeWidth: Math.max(0, Number(e.target.value)) })}
                onMouseDown={(e) => e.stopPropagation()}
                className="w-9 bg-transparent text-[11px] text-[var(--text-primary)] text-center outline-none border border-[var(--border-subtle)] rounded h-[22px] mx-0.5"
                title="Épaisseur de bordure"
              />
              {(["solid", "dashed", "dotted"] as const).map((s) => (
                <button
                  key={s}
                  title={s}
                  onClick={() => upd(single.id, { strokeStyle: s })}
                  className={`rounded px-1.5 h-[22px] flex-shrink-0 text-[10px] transition-colors ${
                    (single as ShapeElement).strokeStyle === s
                      ? "bg-[var(--accent,#a78bfa)]/20 text-[var(--accent,#a78bfa)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-surface)]"
                  }`}
                >
                  {s === "solid" ? "—" : s === "dashed" ? "╌" : "·····"}
                </button>
              ))}
              {(single as ShapeElement).shape === "rectangle" && (
                <input
                  type="number"
                  value={(single as ShapeElement).cornerRadius ?? 0}
                  min={0}
                  max={200}
                  onChange={(e) => upd(single.id, { cornerRadius: Math.max(0, Number(e.target.value)) })}
                  onMouseDown={(e) => e.stopPropagation()}
                  className="w-9 bg-transparent text-[11px] text-[var(--text-primary)] text-center outline-none border border-[var(--border-subtle)] rounded h-[22px] mx-0.5"
                  title="Rayon des coins"
                />
              )}
              {(single as ShapeElement).label && (
                <FontFamilySelect
                  value={(single as ShapeElement).fontFamily}
                  isTouch={isTouchDevice}
                  onChange={(id) => upd(single.id, { fontFamily: id })}
                />
              )}
              <Sep />
            </>
          )}

          {/* Linear (line / arrow) */}
          {single.type === "linear" && (
            <>
              <ColorSwatch
                value={(single as LinearElement).strokeColor}
                onChange={(v) => upd(single.id, { strokeColor: v })}
                title="Couleur du trait"
              />
              <input
                type="number"
                value={(single as LinearElement).strokeWidth}
                min={1}
                max={40}
                onChange={(e) => upd(single.id, { strokeWidth: Math.max(1, Number(e.target.value)) })}
                onMouseDown={(e) => e.stopPropagation()}
                className="w-9 bg-transparent text-[11px] text-[var(--text-primary)] text-center outline-none border border-[var(--border-subtle)] rounded h-[22px] mx-0.5"
                title="Épaisseur"
              />
              {(["solid", "dashed", "dotted"] as const).map((s) => (
                <button
                  key={s}
                  title={s}
                  onClick={() => upd(single.id, { strokeStyle: s })}
                  className={`rounded px-1.5 h-[22px] flex-shrink-0 text-[10px] transition-colors ${
                    (single as LinearElement).strokeStyle === s
                      ? "bg-[var(--accent,#a78bfa)]/20 text-[var(--accent,#a78bfa)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-surface)]"
                  }`}
                >
                  {s === "solid" ? "—" : s === "dashed" ? "╌" : "·····"}
                </button>
              ))}
              <Sep />
              {/* Arrowhead toggles */}
              {(single as LinearElement).subtype === "arrow" && (
                <>
                  <button
                    title="Pointe de départ"
                    onClick={() =>
                      upd(single.id, {
                        startArrowhead: (single as LinearElement).startArrowhead === "none" ? "arrow" : "none",
                      })
                    }
                    className={`rounded px-1.5 h-[22px] flex-shrink-0 text-[11px] transition-colors ${
                      (single as LinearElement).startArrowhead !== "none"
                        ? "bg-[var(--accent,#a78bfa)]/20 text-[var(--accent,#a78bfa)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-surface)]"
                    }`}
                  >
                    <ArrowLeft size={13} strokeWidth={1.75} />
                  </button>
                  <button
                    title="Pointe de fin"
                    onClick={() =>
                      upd(single.id, {
                        endArrowhead: (single as LinearElement).endArrowhead === "none" ? "arrow" : "none",
                      })
                    }
                    className={`rounded px-1.5 h-[22px] flex-shrink-0 text-[11px] transition-colors ${
                      (single as LinearElement).endArrowhead !== "none"
                        ? "bg-[var(--accent,#a78bfa)]/20 text-[var(--accent,#a78bfa)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-surface)]"
                    }`}
                  >
                    <ArrowRight size={13} strokeWidth={1.75} />
                  </button>
                  <Sep />
                </>
              )}
            </>
          )}

          {/* Opacity (single only) */}
          <OpacitySlider
            value={single.opacity ?? 1}
            onChange={(v) => upd(single.id, { opacity: v })}
          />
          <Sep />
        </>
      )}

      {/* Lock / Unlock */}
      <Sep />
      <ToolBtn
        title={allLocked ? "Déverrouiller (Ctrl+L)" : "Verrouiller (Ctrl+L)"}
        onClick={toggleLock}
        active={anyLocked}
      >
        {allLocked ? <LockClosedIcon /> : <LockOpenIcon />}
      </ToolBtn>

      {/* Delete */}
      <Sep />
      <ToolBtn title="Supprimer (Suppr)" onClick={onDeleteSelected} danger>
        <Trash2 size={13} strokeWidth={1.75} />
      </ToolBtn>
    </div>
    </TouchCtx.Provider>
  );
}
