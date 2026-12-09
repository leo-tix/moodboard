"use client";

// Barre d'outils latérale de l'éditeur de planche (sélection, formes, ligne,
// flèche, texte) + panneau d'options de l'outil actif.
//
// Extraite de MoodboardEditor.tsx (2026-12) : mêmes états, toujours possédés
// par l'éditeur et passés en props. Différences avec l'ancienne barre :
// - les formes sont regroupées derrière UN bouton (menu déroulant latéral),
//   ce qui garde la colonne courte (iPad paysage, téléphone paysage) tout en
//   ajoutant losange, triangle et étoile ;
// - le panneau d'options s'ouvre À CÔTÉ de la colonne (et non en dessous), se
//   replie (fermé par défaut sur téléphone) et défile s'il est trop haut ;
// - cibles de 44 px au doigt, marge de zone de sécurité à gauche.
// Le bloc d'options du texte reste rendu par l'éditeur (prop `textOptions`).

import React, { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, MousePointer2, Type } from "lucide-react";
import {
  SHAPE_KINDS,
  type ArrowheadKind,
  type LinearRoute,
  type ShapeKind,
  type StrokeStyle,
} from "@/lib/moodboard/shapeGeometry";
import {
  ArrowheadPicker,
  ColorField,
  Field,
  RoutePicker,
  SHAPE_LABELS,
  ShapeIcon,
  SliderField,
  StrokeStylePicker,
  WidthPicker,
} from "@/components/moodboard/shapes/ShapeStyleControls";

export type EditorTool = "select" | ShapeKind | "line" | "arrow" | "text";

export function isShapeTool(t: string): t is ShapeKind {
  return (SHAPE_KINDS as readonly string[]).includes(t);
}

/** Valeurs par défaut des créations qui n'existaient pas dans l'ancienne barre. */
export interface ToolExtras {
  cornerRadius: number; // rectangles
  route: LinearRoute;   // lignes / flèches
  opacity: number;      // 0–1, formes et lignes
}
export const DEFAULT_TOOL_EXTRAS: ToolExtras = { cornerRadius: 0, route: "straight", opacity: 1 };

const SHAPE_SHORTCUT: Partial<Record<ShapeKind, string>> = { rectangle: "R", ellipse: "E", diamond: "D" };

interface Props {
  activeTool: EditorTool;
  onToolChange: (tool: EditorTool) => void;
  isTouchDevice: boolean;
  toolFillColor: string;
  setToolFillColor: (v: string) => void;
  toolStrokeColor: string;
  setToolStrokeColor: (v: string) => void;
  toolStrokeWidth: number;
  setToolStrokeWidth: (v: number) => void;
  toolStrokeStyle: StrokeStyle;
  setToolStrokeStyle: (v: StrokeStyle) => void;
  toolArrowStart: ArrowheadKind;
  setToolArrowStart: (v: ArrowheadKind) => void;
  toolArrowEnd: ArrowheadKind;
  setToolArrowEnd: (v: ArrowheadKind) => void;
  toolExtras: ToolExtras;
  setToolExtras: (patch: Partial<ToolExtras>) => void;
  /** Options de l'outil texte, rendues telles quelles dans le panneau. */
  textOptions?: React.ReactNode;
}

const LineIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
    <line x1="2.5" y1="13.5" x2="13.5" y2="2.5" />
  </svg>
);
const ArrowIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" fill="none" aria-hidden>
    <line x1="2.5" y1="13.5" x2="13.5" y2="2.5" />
    <path d="M7.5 2.5h6v6" />
  </svg>
);

export function EditorToolbar(p: Props) {
  const { activeTool, onToolChange, isTouchDevice: touch } = p;
  const [lastShape, setLastShape] = useState<ShapeKind>("rectangle");
  const [shapesOpen, setShapesOpen] = useState(false);
  // Panneau replié par défaut sur téléphone : il couvrirait la moitié de la planche.
  const [panelOpen, setPanelOpen] = useState(
    () => typeof window === "undefined" || !window.matchMedia("(max-width: 639px)").matches,
  );
  const shapesBtnRef = useRef<HTMLButtonElement>(null);
  const shapesMenuRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // Position verticale du menu des formes (alignée sur son bouton).
  const [menuTop, setMenuTop] = useState(0);

  const currentShape: ShapeKind = isShapeTool(activeTool) ? activeTool : lastShape;

  // Ferme le menu des formes sur un geste extérieur.
  useEffect(() => {
    if (!shapesOpen) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (shapesMenuRef.current?.contains(t) || shapesBtnRef.current?.contains(t)) return;
      setShapesOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setShapesOpen(false); };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [shapesOpen]);

  const btn = touch ? "w-11 h-11" : "w-8 h-8";
  const btnClass = (active: boolean) =>
    `${btn} rounded-lg flex items-center justify-center transition-colors flex-shrink-0 ${
      active
        ? "bg-[var(--accent,#a78bfa)]/20 text-[var(--accent,#a78bfa)]"
        : "text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
    }`;
  const sep = <div className={`${touch ? "w-8" : "w-6"} h-px bg-[var(--border-subtle)] my-0.5 flex-shrink-0`} />;

  const pick = (tool: EditorTool) => {
    if (isShapeTool(tool)) setLastShape(tool);
    setShapesOpen(false);
    onToolChange(tool);
  };

  const isShape = isShapeTool(activeTool);
  const isLinear = activeTool === "line" || activeTool === "arrow";

  return (
    <div
      ref={rootRef}
      className="absolute z-50 flex flex-row items-center gap-2 pointer-events-none"
      style={{
        left: "calc(env(safe-area-inset-left, 0px) + 0.75rem)",
        top: "50%",
        transform: "translateY(-50%)",
        // La colonne et le panneau défilent eux-mêmes si la planche est basse
        // (téléphone en paysage) au lieu de déborder sous la barre du haut.
        maxHeight: "calc(100% - 1rem)",
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
    >
      {/* ── Colonne d'outils ── */}
      <div
        role="toolbar"
        aria-label="Outils"
        aria-orientation="vertical"
        className="pointer-events-auto flex flex-col items-center gap-0.5 bg-[var(--bg-elevated)]/95 backdrop-blur border border-[var(--border-default)] rounded-xl shadow-xl p-1.5 max-h-full overflow-y-auto overscroll-contain scrollbar-none"
        style={{ touchAction: "pan-y" }}
      >
        <button type="button" title="Sélection (V)" aria-label="Sélection" aria-pressed={activeTool === "select"}
          onClick={() => pick("select")} className={btnClass(activeTool === "select")}>
          <MousePointer2 size={16} strokeWidth={1.75} />
        </button>
        {sep}

        {/* Formes : un bouton (dernière forme utilisée) + menu latéral. */}
        <div className="relative">
          <button
            ref={shapesBtnRef}
            type="button"
            title={`${SHAPE_LABELS[currentShape]}${SHAPE_SHORTCUT[currentShape] ? ` (${SHAPE_SHORTCUT[currentShape]})` : ""} — formes`}
            aria-label={`Formes : ${SHAPE_LABELS[currentShape]}`}
            aria-haspopup="menu"
            aria-expanded={shapesOpen}
            aria-pressed={isShape}
            onClick={() => {
              if (!isShape) onToolChange(currentShape);
              const b = shapesBtnRef.current?.getBoundingClientRect();
              const r = rootRef.current?.getBoundingClientRect();
              if (b && r) setMenuTop(b.top + b.height / 2 - r.top);
              setShapesOpen((v) => !v);
            }}
            className={`${btnClass(isShape)} relative`}
          >
            <ShapeIcon shape={currentShape} />
            {/* Coin indiquant le menu déroulant */}
            <span aria-hidden className="absolute right-0.5 bottom-0.5 w-0 h-0 border-l-[4px] border-l-transparent border-b-[4px] border-b-current opacity-60" />
          </button>
        </div>
        <button type="button" title="Ligne (L)" aria-label="Ligne" aria-pressed={activeTool === "line"}
          onClick={() => pick("line")} className={btnClass(activeTool === "line")}>
          <LineIcon />
        </button>
        <button type="button" title="Flèche (A)" aria-label="Flèche" aria-pressed={activeTool === "arrow"}
          onClick={() => pick("arrow")} className={btnClass(activeTool === "arrow")}>
          <ArrowIcon />
        </button>
        {sep}
        <button type="button" title="Texte (T)" aria-label="Texte" aria-pressed={activeTool === "text"}
          onClick={() => pick("text")} className={btnClass(activeTool === "text")}>
          <Type size={16} strokeWidth={1.75} />
        </button>
      </div>

      {/* Menu des formes — hors de la colonne (qui défile et rognerait le menu). */}
      {shapesOpen && (
        <div
          ref={shapesMenuRef}
          role="menu"
          aria-label="Formes"
          className="pointer-events-auto absolute flex items-center gap-0.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-xl shadow-xl p-1.5"
          style={{ left: touch ? 66 : 52, top: menuTop, transform: "translateY(-50%)" }}
        >
          {SHAPE_KINDS.map((s) => (
            <button
              key={s}
              type="button"
              role="menuitemradio"
              aria-checked={activeTool === s}
              title={`${SHAPE_LABELS[s]}${SHAPE_SHORTCUT[s] ? ` (${SHAPE_SHORTCUT[s]})` : ""}`}
              aria-label={SHAPE_LABELS[s]}
              onClick={() => pick(s)}
              className={btnClass(activeTool === s)}
            >
              <ShapeIcon shape={s} />
            </button>
          ))}
        </div>
      )}

      {/* ── Panneau d'options de l'outil actif ── */}
      {activeTool !== "select" && !shapesOpen && (
        <div
          className={`pointer-events-auto bg-[var(--bg-elevated)]/95 backdrop-blur border border-[var(--border-default)] rounded-xl shadow-xl max-h-full overflow-y-auto overscroll-contain scrollbar-none ${
            panelOpen ? (touch ? "p-2.5 w-[15.5rem]" : "p-2 w-[12.5rem]") : "p-1"
          }`}
          style={{ touchAction: "pan-y" }}
        >
          <div className="flex items-center justify-between gap-2">
            {panelOpen && (
              <p className="text-[10px] uppercase tracking-widest text-[var(--text-tertiary)] font-semibold pl-0.5">Style</p>
            )}
            <button
              type="button"
              onClick={() => setPanelOpen((v) => !v)}
              title={panelOpen ? "Replier les options" : "Options de l'outil"}
              aria-label={panelOpen ? "Replier les options" : "Options de l'outil"}
              aria-expanded={panelOpen}
              className={`${touch ? "w-11 h-11" : "w-6 h-6"} rounded-md flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)]`}
            >
              {panelOpen ? <ChevronLeft size={14} /> : <ChevronRight size={14} />}
            </button>
          </div>

          {panelOpen && (
            <div className="flex flex-col gap-3 mt-1">
              {isShape && (
                <>
                  <div className="flex items-end gap-3">
                    <Field label="Fond">
                      <ColorField title="Remplissage" allowNone touch={touch} value={p.toolFillColor} onChange={p.setToolFillColor} />
                    </Field>
                    <Field label="Contour">
                      <ColorField title="Couleur du contour" touch={touch} value={p.toolStrokeColor} onChange={p.setToolStrokeColor} />
                    </Field>
                  </div>
                  <Field label="Épaisseur">
                    <WidthPicker touch={touch} value={p.toolStrokeWidth} onChange={p.setToolStrokeWidth} />
                  </Field>
                  <Field label="Style">
                    <StrokeStylePicker touch={touch} value={p.toolStrokeStyle} onChange={p.setToolStrokeStyle} />
                  </Field>
                  {activeTool === "rectangle" && (
                    <SliderField touch={touch} label="Coins" min={0} max={64}
                      value={p.toolExtras.cornerRadius} onChange={(v) => p.setToolExtras({ cornerRadius: v })} />
                  )}
                </>
              )}

              {isLinear && (
                <>
                  <Field label="Couleur">
                    <ColorField title="Couleur du trait" touch={touch} value={p.toolStrokeColor} onChange={p.setToolStrokeColor} />
                  </Field>
                  <Field label="Épaisseur">
                    <WidthPicker touch={touch} value={p.toolStrokeWidth} onChange={p.setToolStrokeWidth} />
                  </Field>
                  <Field label="Style">
                    <StrokeStylePicker touch={touch} value={p.toolStrokeStyle} onChange={p.setToolStrokeStyle} />
                  </Field>
                  <Field label="Tracé">
                    <RoutePicker touch={touch} value={p.toolExtras.route} onChange={(v) => p.setToolExtras({ route: v })} />
                  </Field>
                  {activeTool === "arrow" && (
                    <>
                      <Field label="Départ">
                        <ArrowheadPicker side="start" touch={touch} value={p.toolArrowStart} onChange={p.setToolArrowStart} />
                      </Field>
                      <Field label="Arrivée">
                        <ArrowheadPicker side="end" touch={touch} value={p.toolArrowEnd} onChange={p.setToolArrowEnd} />
                      </Field>
                    </>
                  )}
                  <p className="text-[10px] leading-snug text-[var(--text-tertiary)]">
                    {touch
                      ? "Touchez pour poser les points, touchez deux fois pour terminer."
                      : "Cliquez pour poser les points, double-cliquez pour terminer. Maj : angles de 45°."}
                  </p>
                </>
              )}

              {(isShape || isLinear) && (
                <SliderField touch={touch} label="Opacité" min={0.1} max={1} step={0.05}
                  value={p.toolExtras.opacity} format={(v) => `${Math.round(v * 100)} %`}
                  onChange={(v) => p.setToolExtras({ opacity: v })} />
              )}

              {isShape && !touch && (
                <p className="text-[10px] leading-snug text-[var(--text-tertiary)]">
                  Maj : proportions égales. Double-clic sur une forme pour y écrire.
                </p>
              )}

              {activeTool === "text" && p.textOptions}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
