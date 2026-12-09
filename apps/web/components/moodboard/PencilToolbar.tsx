"use client";

/**
 * Palette flottante du mode dessin.
 *
 * Rail vertical à deux colonnes (≈ 430 px de haut au tactile) : tient en
 * portrait comme en paysage sur un iPad 11", déplaçable par la poignée et
 * toujours recadré dans l'écran. Cibles de 44 px au tactile (pointer-coarse),
 * 36 px à la souris.
 *
 *   [ poignée + nom de l'outil ]
 *   [ fermer ][ tout effacer ]
 *   [ annuler ][ rétablir ]
 *   [ stylo ][ stylo fin ]
 *   [ feutre ][ surligneur ]
 *   [ crayon ][ plume ]
 *   [ gomme trait ][ gomme zone ]
 *   [ couleur ][ S ]
 *   [ M ][ L ]
 *
 * Le bouton couleur ouvre un panneau latéral : couleurs, récentes,
 * personnalisée, pipette (si EyeDropper existe), opacité et épaisseur fine.
 */

import { useState, useRef, useEffect, useCallback, type ReactNode } from "react";
import {
  Pen, PenLine, Brush, Highlighter, Pencil, Feather, Eraser,
  Undo2, Redo2, Trash2, X, GripVertical, Pipette, TriangleAlert,
} from "lucide-react";
import type { EraserMode, PencilTool } from "@/lib/moodboard/types";
import { BRUSHES, BRUSH_ORDER, ERASER_SIZES, isBrushTool, type BrushTool } from "@/lib/moodboard/brushes";

// ── Preset palettes ─────────────────────────────────────────────────────────

const COLORS = [
  "#ffffff", // blanc
  "#f0e6d2", // beige chaud
  "#a78bfa", // violet accent
  "#60a5fa", // bleu
  "#34d399", // vert menthe
  "#fbbf24", // ambre
  "#f87171", // rouge corail
  "#000000", // noir
];

const BRUSH_ICONS: Record<BrushTool, ReactNode> = {
  pen:       <Pen size={17} strokeWidth={1.6} />,
  fineliner: <PenLine size={17} strokeWidth={1.6} />,
  felt:      <Brush size={17} strokeWidth={1.6} />,
  marker:    <Highlighter size={17} strokeWidth={1.6} />,
  pencil:    <Pencil size={17} strokeWidth={1.6} />,
  brush:     <Feather size={17} strokeWidth={1.6} />,
};

const SIZE_LABELS = ["S", "M", "L"] as const;

type EyeDropperCtor = new () => { open: () => Promise<{ sRGBHex: string }> };

// ── Component ───────────────────────────────────────────────────────────────

interface Props {
  tool: PencilTool;
  color: string;
  /** Épaisseur de l'outil courant (largeur de base, ou rayon écran pour la gomme) */
  size: number;
  /** Opacité du pinceau courant (undefined pour la gomme) */
  opacity?: number;
  eraserMode: EraserMode;
  recentColors: string[];
  canUndo: boolean;
  canRedo?: boolean;
  canClear: boolean;
  onToolChange: (t: PencilTool) => void;
  onColorChange: (c: string) => void;
  onSizeChange: (s: number) => void;
  onOpacityChange?: (o: number) => void;
  onEraserModeChange: (m: EraserMode) => void;
  onUndo: () => void;
  onRedo?: () => void;
  onClear: () => void;
  onClose: () => void;
}

const CELL = "w-9 h-9 pointer-coarse:w-11 pointer-coarse:h-11 flex items-center justify-center rounded-xl transition-colors touch-manipulation";
const IDLE = "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)]";
const ON   = "bg-[var(--accent,#a78bfa)]/20 text-[var(--accent,#a78bfa)]";

export function PencilToolbar({
  tool,
  color,
  size,
  opacity,
  eraserMode,
  recentColors,
  canUndo,
  canRedo = true,
  canClear,
  onToolChange,
  onColorChange,
  onSizeChange,
  onOpacityChange,
  onEraserModeChange,
  onUndo,
  onRedo,
  onClear,
  onClose,
}: Props) {
  const [confirmClear, setConfirmClear] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  // Côté d'ouverture des panneaux (confirmation, couleurs) : à droite par
  // défaut, à gauche si la palette est près du bord droit, au-dessus si
  // aucun des deux côtés n'a la place (téléphone étroit).
  const [side, setSide] = useState<"right" | "left" | "above">("right");
  const rootRef = useRef<HTMLDivElement>(null);
  const [hasEyeDropper, setHasEyeDropper] = useState(false);

  useEffect(() => {
    // Détection après montage (pas de différence serveur/client).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setHasEyeDropper(typeof window !== "undefined" && "EyeDropper" in window);
  }, []);

  const computeSide = (panelW: number) => {
    const r = rootRef.current?.getBoundingClientRect();
    if (!r) return;
    if (r.right + panelW <= window.innerWidth - 8) setSide("right");
    else if (r.left - panelW >= 8) setSide("left");
    else setSide("above");
  };

  const openConfirmClear = () => {
    if (!canClear) return;
    computeSide(208 + 12);
    setPanelOpen(false);
    setConfirmClear(true);
  };

  const togglePanel = () => {
    computeSide(232 + 12);
    setConfirmClear(false);
    setPanelOpen((v) => !v);
  };

  // Fermeture des panneaux au toucher hors de la palette.
  useEffect(() => {
    if (!panelOpen && !confirmClear) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current?.contains(e.target as Node)) return;
      setPanelOpen(false);
      setConfirmClear(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [panelOpen, confirmClear]);

  // ── Draggable position ──────────────────────────────────────────────────────
  const [pos, setPos] = useState({ x: 12, y: 80 });
  useEffect(() => {
    // Position initiale : bord gauche, centrée verticalement (après montage).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPos({ x: 12, y: Math.max(12, Math.round(window.innerHeight / 2) - 230) });
  }, []);

  const isDragging  = useRef(false);
  const dragStart   = useRef({ mx: 0, my: 0, tx: 0, ty: 0 });

  const clampToScreen = useCallback((x: number, y: number) => {
    const r = rootRef.current?.getBoundingClientRect();
    const maxX = r ? Math.max(0, window.innerWidth - r.width) : Infinity;
    const maxY = r ? Math.max(0, window.innerHeight - r.height) : Infinity;
    return { x: Math.min(maxX, Math.max(0, x)), y: Math.min(maxY, Math.max(0, y)) };
  }, []);

  // Rotation de l'iPad / redimensionnement : la palette reste visible.
  useEffect(() => {
    const onResize = () => setPos((p) => clampToScreen(p.x, p.y));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [clampToScreen]);

  const onGripPointerDown = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    isDragging.current = true;
    dragStart.current  = { mx: e.clientX, my: e.clientY, tx: pos.x, ty: pos.y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }, [pos]);

  const onGripPointerMove = useCallback((e: React.PointerEvent) => {
    if (!isDragging.current) return;
    e.preventDefault();
    e.stopPropagation();
    setPos(clampToScreen(
      dragStart.current.tx + e.clientX - dragStart.current.mx,
      dragStart.current.ty + e.clientY - dragStart.current.my,
    ));
  }, [clampToScreen]);

  const onGripPointerUp = useCallback((e: React.PointerEvent) => {
    isDragging.current = false;
    e.stopPropagation();
  }, []);

  // ── Dérivés ────────────────────────────────────────────────────────────────
  const brush = isBrushTool(tool) ? BRUSHES[tool] : null;
  const presets = brush ? brush.sizes : ERASER_SIZES;
  const toolLabel = brush ? brush.label : eraserMode === "stroke" ? "Gomme (trait)" : "Gomme (zone)";
  const sizeIdx = presets.indexOf(size);
  const extraRecent = recentColors.filter((c) => !COLORS.includes(c.toLowerCase())).slice(0, 6);

  const pickWithEyeDropper = async () => {
    const Ctor = (window as unknown as { EyeDropper?: EyeDropperCtor }).EyeDropper;
    if (!Ctor) return;
    try {
      const res = await new Ctor().open();
      onColorChange(res.sRGBHex);
    } catch { /* annulé */ }
  };

  const selectEraser = (mode: EraserMode) => {
    onEraserModeChange(mode);
    onToolChange("eraser");
  };

  /** Pastille d'aperçu d'épaisseur (diamètre ∝ taille, borné). */
  const dot = (v: number) => {
    const max = presets[2];
    const d = Math.round(4 + (v / max) * 14);
    return (
      <span
        className="block rounded-full"
        style={{
          width: d, height: d,
          backgroundColor: tool === "eraser" ? "transparent" : color,
          border: tool === "eraser" ? "1.5px solid currentColor" : "1px solid rgba(255,255,255,0.35)",
          opacity: tool === "eraser" ? 1 : Math.max(0.35, opacity ?? 1),
        }}
      />
    );
  };

  const swatch = (c: string) => (
    <button
      key={c}
      onClick={() => onColorChange(c)}
      title={c}
      aria-label={`Couleur ${c}`}
      aria-pressed={color.toLowerCase() === c.toLowerCase()}
      className="w-9 h-9 pointer-coarse:w-11 pointer-coarse:h-11 flex items-center justify-center flex-shrink-0 touch-manipulation group/swatch"
    >
      <span
        className="block w-6 h-6 pointer-coarse:w-7 pointer-coarse:h-7 rounded-full transition-transform group-hover/swatch:scale-110"
        style={{
          backgroundColor: c,
          border: color.toLowerCase() === c.toLowerCase()
            ? "2px solid var(--accent, #a78bfa)"
            : "1.5px solid rgba(255,255,255,0.2)",
          boxShadow: color.toLowerCase() === c.toLowerCase() ? "0 0 0 1px rgba(0,0,0,0.3)" : undefined,
        }}
      />
    </button>
  );

  const panelPos =
    side === "right" ? "left-full ml-3 top-0"
    : side === "left" ? "right-full mr-3 top-0"
    : "bottom-full mb-3 left-0";

  return (
    // z-index below ContextualToolbar (200) but above canvas elements.
    // onPointerDown stopPropagation: ensures the Apple Pencil can tap toolbar buttons
    // without the PencilLayer's viewport listener intercepting the event.
    <div
      ref={rootRef}
      className="absolute z-[160] flex flex-col items-center gap-1
                 bg-[var(--bg-elevated)]/95 backdrop-blur border border-[var(--border-default)]
                 rounded-2xl shadow-2xl p-1.5 select-none"
      style={{ left: pos.x, top: pos.y }}
      onMouseDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      data-role="pencil-toolbar"
      role="toolbar"
      aria-label="Outils de dessin"
    >
      {/* ── Poignée + outil courant ── */}
      <div
        className="w-full h-7 pointer-coarse:h-8 flex items-center justify-center gap-1 rounded-xl
                   text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]
                   hover:bg-[var(--bg-surface)] transition-colors cursor-grab active:cursor-grabbing touch-none"
        title="Déplacer la palette"
        onPointerDown={onGripPointerDown}
        onPointerMove={onGripPointerMove}
        onPointerUp={onGripPointerUp}
        onPointerCancel={onGripPointerUp}
      >
        <GripVertical size={13} strokeWidth={2} className="flex-shrink-0" />
        <span className="text-[10px] leading-none truncate max-w-[64px] pointer-coarse:max-w-[72px]">
          {toolLabel}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-0.5">
        {/* ── Fermer / tout effacer ── */}
        <button onClick={onClose} title="Quitter le mode dessin" aria-label="Quitter le mode dessin" className={`${CELL} ${IDLE}`}>
          <X size={16} strokeWidth={1.8} />
        </button>
        <button
          onClick={openConfirmClear}
          disabled={!canClear}
          title="Effacer tous les dessins"
          aria-label="Effacer tous les dessins"
          className={`${CELL} text-[var(--text-tertiary)] hover:text-red-400 hover:bg-red-500/10 disabled:opacity-30 disabled:cursor-not-allowed`}
        >
          <Trash2 size={15} strokeWidth={1.6} />
        </button>

        {/* ── Annuler / rétablir (un trait = une étape) ── */}
        <button
          onClick={onUndo}
          disabled={!canUndo}
          title="Annuler (ou tap à deux doigts)"
          aria-label="Annuler"
          className={`${CELL} ${IDLE} disabled:opacity-30 disabled:cursor-not-allowed`}
        >
          <Undo2 size={16} strokeWidth={1.6} />
        </button>
        <button
          onClick={onRedo}
          disabled={!onRedo || !canRedo}
          title="Rétablir (ou tap à trois doigts)"
          aria-label="Rétablir"
          className={`${CELL} ${IDLE} disabled:opacity-30 disabled:cursor-not-allowed`}
        >
          <Redo2 size={16} strokeWidth={1.6} />
        </button>
      </div>

      <div className="w-10 h-px bg-[var(--border-subtle)] my-0.5" />

      {/* ── Pinceaux + gommes ── */}
      <div className="grid grid-cols-2 gap-0.5">
        {BRUSH_ORDER.map((t) => (
          <button
            key={t}
            onClick={() => onToolChange(t)}
            title={BRUSHES[t].label}
            aria-label={BRUSHES[t].label}
            aria-pressed={tool === t}
            className={`${CELL} ${tool === t ? ON : IDLE}`}
          >
            {BRUSH_ICONS[t]}
          </button>
        ))}
        {(["stroke", "partial"] as const).map((m) => {
          const on = tool === "eraser" && eraserMode === m;
          const label = m === "stroke" ? "Gomme : trait entier" : "Gomme : zone (partielle)";
          return (
            <button
              key={m}
              onClick={() => selectEraser(m)}
              title={label}
              aria-label={label}
              aria-pressed={on}
              className={`${CELL} flex-col gap-0 ${on ? ON : IDLE}`}
            >
              <Eraser size={15} strokeWidth={1.6} />
              <span className="text-[8px] leading-none mt-0.5">{m === "stroke" ? "trait" : "zone"}</span>
            </button>
          );
        })}
      </div>

      <div className="w-10 h-px bg-[var(--border-subtle)] my-0.5" />

      {/* ── Couleur + épaisseurs ── */}
      <div className="grid grid-cols-2 gap-0.5">
        <button
          onClick={togglePanel}
          title="Couleur, opacité, épaisseur"
          aria-label="Couleur, opacité et épaisseur"
          aria-expanded={panelOpen}
          className={`${CELL} ${panelOpen ? ON : IDLE}`}
        >
          <span
            className="block w-6 h-6 pointer-coarse:w-7 pointer-coarse:h-7 rounded-full"
            style={{
              backgroundColor: color,
              opacity: tool === "eraser" ? 0.4 : Math.max(0.3, opacity ?? 1),
              border: "2px solid rgba(255,255,255,0.35)",
              boxShadow: "0 0 0 1px rgba(0,0,0,0.35)",
            }}
          />
        </button>
        {presets.map((v, i) => (
          <button
            key={`${tool}-${i}`}
            onClick={() => onSizeChange(v)}
            title={`Épaisseur ${SIZE_LABELS[i]}`}
            aria-label={`Épaisseur ${SIZE_LABELS[i]}`}
            aria-pressed={sizeIdx === i}
            className={`${CELL} ${sizeIdx === i ? ON : IDLE}`}
          >
            {dot(v)}
          </button>
        ))}
      </div>

      {/* ── Panneau couleur / opacité / épaisseur fine ── */}
      {panelOpen && (
        <div
          className={`absolute ${panelPos} w-[232px] max-w-[calc(100vw-16px)] max-h-[calc(100vh-24px)] overflow-y-auto
                      bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-2xl shadow-2xl p-2.5 z-[170]`}
        >
          <div className="grid grid-cols-5 gap-0.5 pointer-coarse:grid-cols-4">
            {COLORS.map(swatch)}
            {/* Couleur personnalisée */}
            <label
              className="w-9 h-9 pointer-coarse:w-11 pointer-coarse:h-11 flex items-center justify-center cursor-pointer relative touch-manipulation"
              title="Couleur personnalisée"
            >
              <span
                className="block w-6 h-6 pointer-coarse:w-7 pointer-coarse:h-7 rounded-full border border-[var(--border-default)]"
                style={{ background: "conic-gradient(#f87171, #fbbf24, #34d399, #60a5fa, #a78bfa, #f87171)" }}
              />
              <input
                type="color"
                value={/^#[0-9a-f]{6}$/i.test(color) ? color : "#ffffff"}
                onChange={(e) => onColorChange(e.target.value)}
                className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
                aria-label="Couleur personnalisée"
              />
            </label>
            {hasEyeDropper && (
              <button
                onClick={pickWithEyeDropper}
                title="Pipette : prendre une couleur à l'écran"
                aria-label="Pipette"
                className={`${CELL} ${IDLE}`}
              >
                <Pipette size={15} strokeWidth={1.6} />
              </button>
            )}
          </div>

          {extraRecent.length > 0 && (
            <>
              <p className="text-[10px] text-[var(--text-tertiary)] mt-2 mb-0.5 px-1">Récentes</p>
              <div className="flex flex-wrap gap-0.5">{extraRecent.map(swatch)}</div>
            </>
          )}

          {brush && onOpacityChange && (
            <label className="block mt-2 px-1">
              <span className="flex justify-between text-[10px] text-[var(--text-tertiary)]">
                <span>Opacité</span>
                <span>{Math.round((opacity ?? 1) * 100)} %</span>
              </span>
              <input
                type="range"
                min={5}
                max={100}
                step={5}
                value={Math.round((opacity ?? 1) * 100)}
                onChange={(e) => onOpacityChange(Number(e.target.value) / 100)}
                className="w-full h-8 accent-[var(--accent,#a78bfa)] touch-manipulation"
              />
            </label>
          )}

          <label className="block mt-1 px-1">
            <span className="flex justify-between text-[10px] text-[var(--text-tertiary)]">
              <span>{brush ? "Épaisseur" : "Taille de la gomme"}</span>
              <span>{size}</span>
            </span>
            <input
              type="range"
              min={brush ? Math.max(0.5, presets[0] / 2) : 4}
              max={brush ? presets[2] * 2 : 80}
              step={brush ? 0.5 : 1}
              value={size}
              onChange={(e) => onSizeChange(Number(e.target.value))}
              className="w-full h-8 accent-[var(--accent,#a78bfa)] touch-manipulation"
            />
          </label>
        </div>
      )}

      {/* ── Confirmation « Tout effacer » ── */}
      {confirmClear && (
        <div
          className={`absolute ${side === "above" ? "bottom-full mb-3 left-0" : side === "left" ? "right-full mr-3 top-16" : "left-full ml-3 top-16"}
                      max-w-[calc(100vw-16px)] bg-[var(--bg-elevated)] border border-red-500/30 rounded-2xl
                      shadow-2xl p-3 w-52 z-[170]`}
        >
          <div className="flex items-start gap-2 mb-3">
            <TriangleAlert size={16} strokeWidth={1.5} className="flex-shrink-0 mt-0.5 text-red-400" />
            <p className="text-xs text-[var(--text-primary)] leading-relaxed">
              Effacer <strong>tous les dessins</strong> ? Annulable avec « Annuler ».
            </p>
          </div>
          <div className="flex gap-2">
            <button
              onClick={() => { onClear(); setConfirmClear(false); }}
              className="flex-1 text-xs min-h-10 rounded-xl bg-red-500/20 text-red-400
                         hover:bg-red-500/30 active:bg-red-500/40 transition-colors font-medium"
            >
              Effacer
            </button>
            <button
              onClick={() => setConfirmClear(false)}
              className="flex-1 text-xs min-h-10 rounded-xl
                         bg-[var(--bg-surface)] text-[var(--text-secondary)]
                         hover:bg-[var(--bg-hover)] active:bg-[var(--border-subtle)]
                         transition-colors"
            >
              Annuler
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
