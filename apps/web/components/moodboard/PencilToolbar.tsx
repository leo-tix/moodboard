"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import { Pen, Highlighter, Eraser, Undo2, Trash2, X, GripVertical } from "lucide-react";
import type { PencilTool } from "./PencilLayer";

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

const SIZES: { label: string; value: number }[] = [
  { label: "S",  value: 2  },
  { label: "M",  value: 5  },
  { label: "L",  value: 12 },
];

// ── Icons ───────────────────────────────────────────────────────────────────

const PenIcon = () => <Pen size={16} strokeWidth={1.6} />;
const MarkerIcon = () => <Highlighter size={16} strokeWidth={1.6} />;
const EraserIcon = () => <Eraser size={16} strokeWidth={1.6} />;
const UndoIcon = () => <Undo2 size={13} strokeWidth={1.6} />;
const TrashIcon = () => <Trash2 size={13} strokeWidth={1.6} />;
const CloseIcon = () => <X size={12} strokeWidth={1.6} />;
const GripIcon = () => <GripVertical size={14} strokeWidth={2} />;

// ── Component ───────────────────────────────────────────────────────────────

interface Props {
  tool: PencilTool;
  color: string;
  size: number;
  canUndo: boolean;
  canClear: boolean;
  onToolChange: (t: PencilTool) => void;
  onColorChange: (c: string) => void;
  onSizeChange: (s: number) => void;
  onUndo: () => void;
  onClear: () => void;
  onClose: () => void;
}

export function PencilToolbar({
  tool,
  color,
  size,
  canUndo,
  canClear,
  onToolChange,
  onColorChange,
  onSizeChange,
  onUndo,
  onClear,
  onClose,
}: Props) {
  const [confirmClear, setConfirmClear] = useState(false);
  // Côté d'ouverture de la confirmation « Tout effacer » : à droite par défaut,
  // à gauche si la palette a été glissée près du bord droit, au-dessus si
  // aucun des deux côtés n'a la place (téléphone étroit).
  const [confirmSide, setConfirmSide] = useState<"right" | "left" | "above">("right");
  const rootRef = useRef<HTMLDivElement>(null);

  const openConfirmClear = () => {
    if (!canClear) return;
    const CONFIRM_W = 208 + 12; // w-52 + marge
    const r = rootRef.current?.getBoundingClientRect();
    if (r) {
      if (r.right + CONFIRM_W <= window.innerWidth - 8) setConfirmSide("right");
      else if (r.left - CONFIRM_W >= 8) setConfirmSide("left");
      else setConfirmSide("above");
    }
    setConfirmClear(true);
  };

  // ── Draggable position ──────────────────────────────────────────────────────
  // Initial position: left edge, vertically centered (adjusted on mount)
  const [pos, setPos] = useState({ x: 12, y: 200 });
  useEffect(() => {
    setPos({ x: 12, y: Math.max(12, Math.round(window.innerHeight / 2) - 220) });
  }, []);

  const isDragging  = useRef(false);
  const dragStart   = useRef({ mx: 0, my: 0, tx: 0, ty: 0 });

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
    // Recadrée dans l'écran : on ne doit jamais pouvoir perdre la palette
    // (et son bouton de sortie du mode dessin) hors champ.
    const r = rootRef.current?.getBoundingClientRect();
    const maxX = r ? Math.max(0, window.innerWidth - r.width) : Infinity;
    const maxY = r ? Math.max(0, window.innerHeight - r.height) : Infinity;
    const newX = Math.min(maxX, Math.max(0, dragStart.current.tx + e.clientX - dragStart.current.mx));
    const newY = Math.min(maxY, Math.max(0, dragStart.current.ty + e.clientY - dragStart.current.my));
    setPos({ x: newX, y: newY });
  }, []);

  const onGripPointerUp = useCallback((e: React.PointerEvent) => {
    isDragging.current = false;
    e.stopPropagation();
  }, []);

  return (
    // Floating palette — positioned via drag state, defaults to left side vertically centered.
    // z-index below ContextualToolbar (200) but above canvas elements.
    // onPointerDown stopPropagation: ensures the Apple Pencil can tap toolbar buttons
    // without the PencilLayer's viewport listener intercepting the event.
    <div
      ref={rootRef}
      className="absolute z-[160] flex flex-col items-center gap-1.5
                 bg-[var(--bg-elevated)]/95 backdrop-blur border border-[var(--border-default)]
                 rounded-2xl shadow-2xl px-2 py-2 select-none"
      style={{ left: pos.x, top: pos.y }}
      onMouseDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      data-role="pencil-toolbar"
    >
      {/* ── Drag handle ── */}
      <div
        className="w-9 h-6 flex items-center justify-center rounded-xl
                   text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]
                   hover:bg-[var(--bg-surface)] transition-colors cursor-grab active:cursor-grabbing touch-none"
        title="Déplacer la palette"
        onPointerDown={onGripPointerDown}
        onPointerMove={onGripPointerMove}
        onPointerUp={onGripPointerUp}
        onPointerCancel={onGripPointerUp}
      >
        <GripIcon />
      </div>

      {/* ── Close drawing mode ── */}
      <button
        onClick={onClose}
        title="Quitter le mode dessin"
        className="w-9 h-9 flex items-center justify-center rounded-xl
                   text-[var(--text-tertiary)] hover:text-[var(--text-primary)]
                   hover:bg-[var(--bg-surface)] transition-colors"
      >
        <CloseIcon />
      </button>

      <div className="w-5 h-px bg-[var(--border-subtle)]" />

      {/* ── Tools ── */}
      {(
        [
          { t: "pen"    as PencilTool, icon: <PenIcon />,    label: "Stylo"    },
          { t: "marker" as PencilTool, icon: <MarkerIcon />, label: "Surligneur" },
          { t: "eraser" as PencilTool, icon: <EraserIcon />, label: "Gomme"    },
        ] as const
      ).map(({ t, icon, label }) => (
        <button
          key={t}
          onClick={() => onToolChange(t)}
          title={label}
          className={`w-9 h-9 flex items-center justify-center rounded-xl transition-colors ${
            tool === t
              ? "bg-[var(--accent,#a78bfa)]/20 text-[var(--accent,#a78bfa)]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)]"
          }`}
        >
          {icon}
        </button>
      ))}

      <div className="w-5 h-px bg-[var(--border-subtle)]" />

      {/* ── Colors ── */}
      {/* Tactile : zone de frappe 36px autour de la pastille de 24px, sur deux
          colonnes pour que la palette ne devienne pas plus haute que l'écran. */}
      <div className="flex flex-col gap-1 pointer-coarse:grid pointer-coarse:grid-cols-2 pointer-coarse:gap-0">
        {COLORS.map((c) => (
          <button
            key={c}
            onClick={() => onColorChange(c)}
            title={c}
            aria-label={`Couleur ${c}`}
            className="group/swatch w-6 h-6 pointer-coarse:w-9 pointer-coarse:h-9 flex items-center justify-center flex-shrink-0"
          >
          <span
            className="block w-6 h-6 rounded-full transition-transform group-hover/swatch:scale-110"
            style={{
              backgroundColor: c,
              border: color === c
                ? "2px solid var(--accent, #a78bfa)"
                : c === "#ffffff"
                ? "1.5px solid rgba(255,255,255,0.2)"
                : "1.5px solid transparent",
              boxShadow: color === c ? "0 0 0 1px rgba(0,0,0,0.3)" : undefined,
              outline: c === "#000000" ? "1px solid rgba(255,255,255,0.12)" : undefined,
            }}
          />
          </button>
        ))}
        {/* Custom color picker */}
        <label
          className="w-6 h-6 pointer-coarse:w-8 pointer-coarse:h-8 pointer-coarse:m-0.5 rounded-full cursor-pointer flex items-center justify-center
                     bg-[var(--bg-surface)] border border-[var(--border-default)]
                     hover:border-[var(--border-strong)] transition-colors relative overflow-hidden"
          title="Couleur personnalisée"
        >
          <span className="text-[8px] text-[var(--text-tertiary)] font-bold leading-none">+</span>
          <input
            type="color"
            value={color}
            onChange={(e) => onColorChange(e.target.value)}
            className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
          />
        </label>
      </div>

      <div className="w-5 h-px bg-[var(--border-subtle)]" />

      {/* ── Size ── */}
      {SIZES.map(({ label, value }) => (
        <button
          key={value}
          onClick={() => onSizeChange(value)}
          title={`Taille ${label}`}
          className={`w-9 h-9 flex items-center justify-center rounded-xl text-[10px] font-medium transition-colors ${
            size === value
              ? "bg-[var(--accent,#a78bfa)]/20 text-[var(--accent,#a78bfa)]"
              : "text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)]"
          }`}
        >
          {label}
        </button>
      ))}

      <div className="w-5 h-px bg-[var(--border-subtle)]" />

      {/* ── Undo ── */}
      <button
        onClick={onUndo}
        disabled={!canUndo}
        title="Annuler le dernier trait"
        className="w-9 h-9 flex items-center justify-center rounded-xl transition-colors
                   text-[var(--text-secondary)] hover:text-[var(--text-primary)]
                   hover:bg-[var(--bg-surface)] disabled:opacity-30 disabled:cursor-not-allowed"
      >
        <UndoIcon />
      </button>

      {/* ── Clear all ── */}
      <div className="relative">
        <button
          onClick={openConfirmClear}
          disabled={!canClear}
          title="Tout effacer"
          className="w-9 h-9 flex items-center justify-center rounded-xl transition-colors
                     text-[var(--text-tertiary)] hover:text-red-400 hover:bg-red-500/10
                     disabled:opacity-30 disabled:cursor-not-allowed"
        >
          <TrashIcon />
        </button>

        {/* Confirmation — du côté où elle tient à l'écran (voir openConfirmClear).
            Alignée sur le BAS du bouton (le bouton est en pied de palette) :
            elle s'étend vers le haut et ne sort pas par le bas de l'écran. */}
        {confirmClear && (
          <div
            className={`absolute ${
              confirmSide === "right" ? "left-full ml-3 bottom-0"
              : confirmSide === "left" ? "right-full mr-3 bottom-0"
              : "bottom-full mb-3 left-0"
            } max-w-[calc(100vw-16px)]
                       bg-[var(--bg-elevated)] border border-red-500/30 rounded-2xl
                       shadow-2xl p-3 w-52 z-[170]`}
            onMouseDown={(e) => e.stopPropagation()}
            onTouchStart={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-2 mb-3">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="flex-shrink-0 mt-0.5 text-red-400" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M8 2L14.5 13.5H1.5L8 2z"/>
                <path d="M8 6.5v3"/>
                <circle cx="8" cy="11.5" r="0.5" fill="currentColor"/>
              </svg>
              <p className="text-xs text-[var(--text-primary)] leading-relaxed">
                Effacer <strong>tous les dessins</strong> ? Cette action est irréversible.
              </p>
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => { onClear(); setConfirmClear(false); }}
                className="flex-1 text-xs py-2 rounded-xl bg-red-500/20 text-red-400
                           hover:bg-red-500/30 active:bg-red-500/40 transition-colors font-medium"
              >
                Effacer
              </button>
              <button
                onClick={() => setConfirmClear(false)}
                className="flex-1 text-xs py-2 rounded-xl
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
    </div>
  );
}
