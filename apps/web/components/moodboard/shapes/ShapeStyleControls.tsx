"use client";

// Primitives de réglage des formes et des lignes/flèches, partagées par :
// - le panneau d'options de l'outil actif (EditorToolbar — valeurs par défaut
//   des prochaines créations) ;
// - la barre contextuelle (ContextualToolbar — forme/ligne sélectionnée).
// Icônes : SVG dessinés (aperçu fidèle du trait / de la pointe) ou lucide.

import React, { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Ban } from "lucide-react";
import {
  ARROWHEAD_KINDS,
  LINEAR_ROUTES,
  SHAPE_KINDS,
  STROKE_STYLES,
  arrowheadShape,
  pointsAttr,
  shapePolygon,
  type ArrowheadKind,
  type LinearRoute,
  type ShapeKind,
  type StrokeStyle,
} from "@/lib/moodboard/shapeGeometry";

// ── Libellés ────────────────────────────────────────────────────────────────

export const SHAPE_LABELS: Record<ShapeKind, string> = {
  rectangle: "Rectangle",
  ellipse: "Ellipse",
  diamond: "Losange",
  triangle: "Triangle",
  star: "Étoile",
};
export const STROKE_STYLE_LABELS: Record<StrokeStyle, string> = {
  solid: "Trait plein",
  dashed: "Tirets",
  dotted: "Pointillés",
};
export const ARROWHEAD_LABELS: Record<ArrowheadKind, string> = {
  none: "Aucune",
  arrow: "Flèche",
  triangle: "Triangle plein",
  bar: "Barre",
  dot: "Point",
};
export const ROUTE_LABELS: Record<LinearRoute, string> = {
  straight: "Droite",
  curved: "Courbe",
  elbow: "Coudée",
};

export const WIDTH_PRESETS = [1, 2, 4, 8] as const;

// ── Icônes ──────────────────────────────────────────────────────────────────

export function ShapeIcon({ shape, size = 16 }: { shape: ShapeKind; size?: number }) {
  const s = size;
  const sw = 1.5;
  const common = { fill: "none", stroke: "currentColor", strokeWidth: sw, strokeLinejoin: "round" as const };
  if (shape === "rectangle") return <svg width={s} height={s} viewBox={`0 0 ${s} ${s}`} aria-hidden><rect x={1.5} y={2.5} width={s - 3} height={s - 5} rx={1.5} {...common} /></svg>;
  if (shape === "ellipse") return <svg width={s} height={s} viewBox={`0 0 ${s} ${s}`} aria-hidden><ellipse cx={s / 2} cy={s / 2} rx={s / 2 - 1.5} ry={s / 2 - 1.5} {...common} /></svg>;
  const pts = shapePolygon(shape, s, s, 3) ?? [];
  return <svg width={s} height={s} viewBox={`0 0 ${s} ${s}`} aria-hidden><polygon points={pointsAttr(pts)} {...common} /></svg>;
}

export function StrokeStyleIcon({ style, width = 22 }: { style: StrokeStyle; width?: number }) {
  return (
    <svg width={width} height={10} viewBox={`0 0 ${width} 10`} aria-hidden>
      <line
        x1={2} y1={5} x2={width - 2} y2={5}
        stroke="currentColor" strokeWidth={2} strokeLinecap="round"
        strokeDasharray={style === "dashed" ? "5,3" : style === "dotted" ? "0.1,4" : undefined}
      />
    </svg>
  );
}

export function WidthIcon({ width: sw }: { width: number }) {
  return (
    <svg width={22} height={14} viewBox="0 0 22 14" aria-hidden>
      <line x1={3} y1={7} x2={19} y2={7} stroke="currentColor" strokeWidth={Math.min(sw, 8)} strokeLinecap="round" />
    </svg>
  );
}

/** Pointe dessinée côté `side` d'un court segment horizontal. */
export function ArrowheadIcon({ kind, side }: { kind: ArrowheadKind; side: "start" | "end" }) {
  const W = 26, y = 8, sw = 1.5;
  const tip = side === "end" ? { x: W - 3, y } : { x: 3, y };
  const angle = side === "end" ? 0 : Math.PI;
  const g = arrowheadShape(kind, tip, angle, sw);
  return (
    <svg width={W} height={16} viewBox={`0 0 ${W} 16`} aria-hidden>
      <line x1={side === "end" ? 3 : 7} y1={y} x2={side === "end" ? W - 7 : W - 3} y2={y} stroke="currentColor" strokeWidth={sw} strokeLinecap="round" />
      {g?.kind === "circle" && <circle cx={g.cx} cy={g.cy} r={g.r} fill="currentColor" />}
      {g?.kind === "polygon" && <polygon points={pointsAttr(g.points)} fill="currentColor" />}
      {g?.kind === "polyline" && <polyline points={pointsAttr(g.points)} fill="none" stroke="currentColor" strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" />}
    </svg>
  );
}

export function RouteIcon({ route }: { route: LinearRoute }) {
  const d =
    route === "curved" ? "M3 13 C 6 3, 14 3, 19 5" :
    route === "elbow" ? "M3 13 L11 13 L11 4 L19 4" :
    "M3 13 L19 4";
  return (
    <svg width={22} height={16} viewBox="0 0 22 16" aria-hidden>
      <path d={d} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

// ── Contrôles ───────────────────────────────────────────────────────────────

/** Rangée de boutons à choix unique. `touch` → cibles de 44 px. */
export function Segmented<T extends string | number>({
  options, value, onChange, render, label, touch = false,
}: {
  options: readonly T[];
  value: T;
  onChange: (v: T) => void;
  render: (v: T) => { icon: React.ReactNode; title: string };
  label: string;
  touch?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex items-center gap-0.5 flex-wrap">
      {options.map((o) => {
        const { icon, title } = render(o);
        const active = o === value;
        return (
          <button
            key={String(o)}
            type="button"
            role="radio"
            aria-checked={active}
            title={title}
            aria-label={title}
            onClick={() => onChange(o)}
            className={`flex items-center justify-center rounded-md transition-colors ${
              touch ? "min-w-11 h-11 px-1.5" : "min-w-8 h-7 px-1"
            } ${
              active
                ? "bg-[var(--accent,#a78bfa)]/20 text-[var(--accent,#a78bfa)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
            }`}
          >
            {icon}
          </button>
        );
      })}
    </div>
  );
}

export function StrokeStylePicker({ value, onChange, touch }: { value: StrokeStyle; onChange: (v: StrokeStyle) => void; touch?: boolean }) {
  return (
    <Segmented
      label="Style de trait"
      options={STROKE_STYLES}
      value={value}
      onChange={onChange}
      touch={touch}
      render={(s) => ({ icon: <StrokeStyleIcon style={s} />, title: STROKE_STYLE_LABELS[s] })}
    />
  );
}

/** Épaisseur : préréglages visuels + champ numérique (1–40). */
export function WidthPicker({
  value, onChange, touch, min = 1,
}: { value: number; onChange: (v: number) => void; touch?: boolean; min?: number }) {
  return (
    <div className="flex items-center gap-1 flex-wrap">
      <Segmented
        label="Épaisseur"
        options={WIDTH_PRESETS}
        // Hors préréglage : aucun bouton actif (la comparaison stricte échoue).
        value={value as (typeof WIDTH_PRESETS)[number]}
        onChange={onChange}
        touch={touch}
        render={(w) => ({ icon: <WidthIcon width={w} />, title: `Épaisseur ${w}` })}
      />
      <input
        type="number"
        inputMode="numeric"
        aria-label="Épaisseur (px)"
        title="Épaisseur (px)"
        value={value}
        min={min}
        max={40}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (Number.isFinite(n)) onChange(Math.max(min, Math.min(40, Math.round(n))));
        }}
        onMouseDown={(e) => e.stopPropagation()}
        className={`bg-transparent text-[var(--text-primary)] text-center outline-none border border-[var(--border-subtle)] focus:border-[var(--border-default)] rounded-md ${
          touch ? "w-14 h-11 text-sm" : "w-10 h-7 text-[11px]"
        }`}
      />
    </div>
  );
}

export function ArrowheadPicker({
  side, value, onChange, touch,
}: { side: "start" | "end"; value: ArrowheadKind; onChange: (v: ArrowheadKind) => void; touch?: boolean }) {
  return (
    <Segmented
      label={side === "start" ? "Pointe de départ" : "Pointe d'arrivée"}
      options={ARROWHEAD_KINDS}
      value={value}
      onChange={onChange}
      touch={touch}
      render={(k) => ({
        icon: k === "none" ? <Ban size={14} strokeWidth={1.75} /> : <ArrowheadIcon kind={k} side={side} />,
        title: `${side === "start" ? "Départ" : "Arrivée"} : ${ARROWHEAD_LABELS[k]}`,
      })}
    />
  );
}

export function RoutePicker({ value, onChange, touch }: { value: LinearRoute; onChange: (v: LinearRoute) => void; touch?: boolean }) {
  return (
    <Segmented
      label="Tracé"
      options={LINEAR_ROUTES}
      value={value}
      onChange={onChange}
      touch={touch}
      render={(r) => ({ icon: <RouteIcon route={r} />, title: `Tracé : ${ROUTE_LABELS[r]}` })}
    />
  );
}

export function ShapeKindPicker({ value, onChange, touch }: { value: ShapeKind; onChange: (v: ShapeKind) => void; touch?: boolean }) {
  return (
    <Segmented
      label="Forme"
      options={SHAPE_KINDS}
      value={value}
      onChange={onChange}
      touch={touch}
      render={(s) => ({ icon: <ShapeIcon shape={s} />, title: SHAPE_LABELS[s] })}
    />
  );
}

/**
 * Pastille de couleur + bouton « aucun » optionnel. La couleur est poussée
 * avec un léger anti-rebond : glisser dans le sélecteur natif ne déclenche
 * pas un rendu complet de la planche à chaque image.
 */
export function ColorField({
  value, onChange, title, allowNone = false, touch = false,
}: {
  value: string;
  onChange: (v: string) => void;
  title: string;
  allowNone?: boolean;
  touch?: boolean;
}) {
  const isNone = !value || value === "transparent";
  const [local, setLocal] = useState(isNone ? "#000000" : value);
  const [lastExternal, setLastExternal] = useState(value);
  if (value !== lastExternal) {
    // Valeur externe changée (autre élément sélectionné) : resynchronise.
    setLastExternal(value);
    if (!isNone) setLocal(value);
  }
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const size = touch ? "w-11 h-11" : "w-7 h-7";

  return (
    <div className="flex items-center gap-1 flex-shrink-0">
      <label className={`relative cursor-pointer flex items-center justify-center ${size}`} title={title}>
        <span
          className={`block rounded-md border border-[var(--border-default)] ${touch ? "w-8 h-8" : "w-5 h-5"}`}
          style={
            isNone
              ? { backgroundImage: "repeating-conic-gradient(#999 0% 25%, transparent 0% 50%)", backgroundSize: "8px 8px" }
              : { backgroundColor: local }
          }
        />
        <input
          type="color"
          aria-label={title}
          value={local}
          onChange={(e) => {
            const v = e.target.value;
            setLocal(v);
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(() => onChange(v), 30);
          }}
          onMouseDown={(e) => e.stopPropagation()}
          className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
        />
      </label>
      {allowNone && (
        <button
          type="button"
          title="Aucun remplissage"
          aria-label="Aucun remplissage"
          aria-pressed={isNone}
          onClick={() => onChange("transparent")}
          className={`flex items-center justify-center rounded-md transition-colors ${touch ? "w-11 h-11" : "w-7 h-7"} ${
            isNone
              ? "bg-[var(--accent,#a78bfa)]/20 text-[var(--accent,#a78bfa)]"
              : "text-[var(--text-tertiary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Ban size={14} strokeWidth={1.75} />
        </button>
      )}
    </div>
  );
}

/** Ligne libellé + contrôle, pour les panneaux et popovers. */
export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[10px] uppercase tracking-wider text-[var(--text-tertiary)] font-medium">{label}</span>
      {children}
    </div>
  );
}

/** Curseur 0–max avec valeur affichée (rayon des coins, opacité…). */
export function SliderField({
  label, value, min, max, step = 1, onChange, format, touch,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  format?: (v: number) => string;
  touch?: boolean;
}) {
  return (
    <Field label={`${label} · ${format ? format(value) : value}`}>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        onMouseDown={(e) => e.stopPropagation()}
        className={`w-full accent-[var(--accent,#a78bfa)] ${touch ? "h-11" : "h-5"}`}
      />
    </Field>
  );
}

// ── Popover de barre d'outils ───────────────────────────────────────────────

const EDGE = 8;

/**
 * Bouton qui ouvre un petit panneau flottant (portail, position fixe) : la
 * barre contextuelle est mise à l'échelle et peut défiler horizontalement, un
 * panneau en position absolue y serait déformé ou rogné. Recadré dans l'écran
 * (zones de sécurité comprises), fermé par un clic/tap à l'extérieur ou Échap.
 */
export function ToolbarPopover({
  icon, title, children, touch = false, active = false,
}: {
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
  touch?: boolean;
  active?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const btn = btnRef.current;
    const pop = popRef.current;
    if (!btn || !pop) return;
    const place = () => {
      const b = btn.getBoundingClientRect();
      const vw = window.visualViewport?.width ?? window.innerWidth;
      const vh = window.visualViewport?.height ?? window.innerHeight;
      const w = Math.min(pop.offsetWidth, vw - EDGE * 2);
      const h = pop.offsetHeight;
      const left = Math.min(Math.max(EDGE, b.left + b.width / 2 - w / 2), vw - w - EDGE);
      let top = b.top - h - 8;
      if (top < EDGE) top = Math.min(b.bottom + 8, vh - h - EDGE);
      pop.style.left = `${left}px`;
      pop.style.top = `${Math.max(EDGE, top)}px`;
      pop.style.visibility = "visible";
    };
    place();
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (pop.contains(t) || btn.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", place);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", place);
    };
  }, [open]);

  return (
    <div className="relative flex-shrink-0">
      <button
        ref={btnRef}
        type="button"
        title={title}
        aria-label={title}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
        className={`rounded transition-colors flex items-center justify-center gap-0.5 ${
          touch ? "min-w-[44px] h-[44px] px-2" : "min-w-[22px] h-[22px] px-1"
        } ${
          open || active
            ? "bg-[var(--accent,#a78bfa)]/20 text-[var(--accent,#a78bfa)]"
            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)]"
        }`}
      >
        {icon}
      </button>
      {open && createPortal(
        <div
          ref={popRef}
          role="dialog"
          aria-label={title}
          // data-role="toolbar" : l'éditeur ne désélectionne pas sur un geste
          // parti d'ici (le portail est hors de la barre dans le DOM).
          data-role="toolbar"
          style={{ position: "fixed", left: 0, top: 0, visibility: "hidden", zIndex: 300, maxWidth: `calc(100vw - ${EDGE * 2}px)` }}
          className="bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-xl shadow-xl p-3 flex flex-col gap-3 whitespace-normal"
          onMouseDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
        >
          {children}
        </div>,
        document.body,
      )}
    </div>
  );
}
