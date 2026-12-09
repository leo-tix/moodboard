"use client";

// Contrôles de mise en forme du texte des planches : police, taille (saisie +
// préréglages), options avancées (interlignage, espacement, fond). Utilisés
// par la barre contextuelle (élément sélectionné) et par les options de
// l'outil texte de la barre d'outils.

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Check, SlidersHorizontal, Ban } from "lucide-react";
import {
  MOODBOARD_FONTS,
  ensureMoodboardFontLoaded,
  getMoodboardFont,
  type MoodboardFontId,
} from "@/lib/moodboard/fonts";
import {
  DEFAULT_TEXT_LINE_HEIGHT,
  MAX_TEXT_FONT_SIZE,
  MIN_TEXT_FONT_SIZE,
  TEXT_SIZE_PRESETS,
  formatFontSize,
} from "@/lib/moodboard/text";

const EDGE = 8;

/** Popover en portail, en position fixe au-dessus (ou sous) de son bouton. */
function usePopover() {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);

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

  // Fermeture au clic / toucher hors du popover et de son bouton, et sur Échap.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: Event) => {
      const t = e.target as Node | null;
      if (!t) return;
      if (popRef.current?.contains(t) || btnRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("touchstart", onDown, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("touchstart", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return { open, setOpen, btnRef, popRef };
}

function Popover({
  popRef,
  children,
  className = "",
}: {
  popRef: React.RefObject<HTMLDivElement | null>;
  children: React.ReactNode;
  className?: string;
}) {
  return createPortal(
    <div
      ref={popRef}
      // data-role="toolbar" : l'éditeur ne désélectionne pas sur un geste parti
      // d'ici (le portail est hors de la barre dans le DOM).
      data-role="toolbar"
      style={{ position: "fixed", left: 0, top: 0, visibility: "hidden", zIndex: 300 }}
      className={`bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-lg shadow-xl ${className}`}
      onMouseDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
    >
      {children}
    </div>,
    document.body,
  );
}

// ── Police ──────────────────────────────────────────────────────────────────

/**
 * Sélecteur de police. Chaque entrée est affichée DANS sa police. La police
 * est téléchargée (document.fonts.load) AVANT d'appeler onChange : la
 * re-mesure du bloc qui suit se fait ainsi avec la vraie police.
 */
export function FontFamilySelect({
  value,
  onChange,
  isTouch = false,
  compact = false,
  bold,
  italic,
}: {
  value: string | undefined;
  onChange: (id: MoodboardFontId) => void;
  isTouch?: boolean;
  /** Variante étroite (options d'outil de la barre latérale). */
  compact?: boolean;
  bold?: boolean;
  italic?: boolean;
}) {
  const { open, setOpen, btnRef, popRef } = usePopover();
  const current = getMoodboardFont(value);

  const pick = async (id: MoodboardFontId) => {
    setOpen(false);
    await ensureMoodboardFontLoaded(id, [{}, { bold: !!bold, italic: !!italic }]);
    onChange(id);
  };

  return (
    <div className={`relative ${compact ? "w-full" : "flex-shrink-0"}`}>
      <button
        ref={(el) => { btnRef.current = el; }}
        type="button"
        title="Police"
        onClick={() => setOpen((v) => !v)}
        className={`rounded flex items-center gap-1 transition-colors text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)] border border-[var(--border-subtle)] ${
          isTouch ? "h-[40px] px-2.5 text-[13px]" : compact ? "h-5 px-1.5 text-[10px] w-full justify-between" : "h-[22px] px-1.5 text-[11px]"
        }`}
        style={{ fontFamily: current.css }}
      >
        <span className={compact ? "truncate" : "max-w-[72px] truncate"}>{current.label}</span>
        <ChevronDown size={isTouch ? 14 : 11} strokeWidth={1.75} className="opacity-60 flex-shrink-0" />
      </button>
      {open && (
        <Popover popRef={popRef} className="py-1 min-w-[150px]">
          {MOODBOARD_FONTS.map((f) => {
            const active = f.id === current.id;
            return (
              <button
                key={f.id}
                type="button"
                onClick={() => void pick(f.id)}
                className={`w-full flex items-center justify-between gap-3 text-left transition-colors ${
                  isTouch ? "px-3 py-2.5 text-[17px]" : "px-3 py-1.5 text-[15px]"
                } ${active ? "text-[var(--accent,#a78bfa)]" : "text-[var(--text-primary)] hover:bg-[var(--bg-surface)]"}`}
                style={{ fontFamily: f.css }}
              >
                <span>{f.label}</span>
                {active && <Check size={13} strokeWidth={2} />}
              </button>
            );
          })}
        </Popover>
      )}
    </div>
  );
}

// ── Taille ──────────────────────────────────────────────────────────────────

/** Saisie libre de la taille + liste de préréglages. */
export function FontSizeControl({
  value,
  onChange,
  isTouch = false,
  compact = false,
}: {
  value: number;
  onChange: (fs: number) => void;
  isTouch?: boolean;
  compact?: boolean;
}) {
  const { open, setOpen, btnRef, popRef } = usePopover();
  // Brouillon local : on ne pousse la valeur qu'à la validation (Entrée /
  // perte de focus) — avant, chaque frappe (« 1 » de « 120 ») redimensionnait
  // le bloc et créait une entrée d'historique.
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? formatFontSize(value);

  const commit = () => {
    if (draft === null) return;
    const n = Number(draft.replace(",", "."));
    setDraft(null);
    if (Number.isFinite(n) && n > 0) {
      onChange(Math.max(MIN_TEXT_FONT_SIZE, Math.min(MAX_TEXT_FONT_SIZE, Math.round(n * 10) / 10)));
    }
  };

  return (
    <div
      ref={(el) => { btnRef.current = el; }}
      className={`relative flex items-center flex-shrink-0 border border-[var(--border-subtle)] rounded ${
        isTouch ? "h-[40px]" : compact ? "h-5" : "h-[22px] mx-0.5"
      }`}
      title="Taille de police"
    >
      <input
        type="text"
        inputMode="decimal"
        value={shown}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") { commit(); (e.currentTarget as HTMLInputElement).blur(); }
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            const step = e.shiftKey ? 10 : 1;
            onChange(Math.max(MIN_TEXT_FONT_SIZE, Math.min(MAX_TEXT_FONT_SIZE, Math.round(value) + (e.key === "ArrowUp" ? step : -step))));
            setDraft(null);
          }
        }}
        onMouseDown={(e) => e.stopPropagation()}
        className={`bg-transparent text-[var(--text-primary)] text-center outline-none ${
          isTouch ? "w-12 text-[13px]" : compact ? "w-9 text-[10px]" : "w-9 text-[11px]"
        }`}
        aria-label="Taille de police"
      />
      <button
        type="button"
        title="Tailles prédéfinies"
        onClick={() => setOpen((v) => !v)}
        className={`h-full flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-primary)] border-l border-[var(--border-subtle)] ${
          isTouch ? "w-7" : "w-4"
        }`}
      >
        <ChevronDown size={isTouch ? 14 : 10} strokeWidth={1.75} />
      </button>
      {open && (
        <Popover popRef={popRef} className="py-1 max-h-[50vh] overflow-y-auto min-w-[64px]">
          {TEXT_SIZE_PRESETS.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => { setOpen(false); setDraft(null); onChange(p); }}
              className={`w-full text-right tabular-nums transition-colors ${
                isTouch ? "px-4 py-2 text-[14px]" : "px-3 py-1 text-[11px]"
              } ${Math.abs(p - value) < 0.05 ? "text-[var(--accent,#a78bfa)]" : "text-[var(--text-primary)] hover:bg-[var(--bg-surface)]"}`}
            >
              {p}
            </button>
          ))}
        </Popover>
      )}
    </div>
  );
}

// ── Options avancées (interlignage, espacement, fond) ───────────────────────

export function TextMoreOptions({
  lineHeight,
  letterSpacing,
  backgroundColor,
  onChange,
  isTouch = false,
}: {
  lineHeight: number | undefined;
  letterSpacing: number | undefined;
  backgroundColor: string | undefined;
  onChange: (patch: { lineHeight?: number; letterSpacing?: number; backgroundColor?: string }) => void;
  isTouch?: boolean;
}) {
  const { open, setOpen, btnRef, popRef } = usePopover();
  const lh = lineHeight ?? DEFAULT_TEXT_LINE_HEIGHT;
  const ls = letterSpacing ?? 0;
  const hasBg = !!backgroundColor && backgroundColor !== "transparent";
  const modified = lineHeight !== undefined || !!letterSpacing || hasBg;

  return (
    <div className="relative flex-shrink-0">
      <button
        ref={(el) => { btnRef.current = el; }}
        type="button"
        title="Interlignage, espacement, fond"
        onClick={() => setOpen((v) => !v)}
        className={`rounded transition-colors flex items-center justify-center ${
          isTouch ? "min-w-[40px] h-[40px] px-2.5" : "min-w-[22px] h-[22px] px-1"
        } ${
          open || modified
            ? "bg-[var(--accent,#a78bfa)]/20 text-[var(--accent,#a78bfa)]"
            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)]"
        }`}
      >
        <SlidersHorizontal size={13} strokeWidth={1.75} />
      </button>
      {open && (
        <Popover popRef={popRef} className="p-3 flex flex-col gap-2.5 w-52">
          <label className="flex flex-col gap-1">
            <span className="flex justify-between text-[10px] text-[var(--text-tertiary)]">
              <span>Interlignage</span>
              <span className="tabular-nums">{lh.toFixed(2)}</span>
            </span>
            <input
              type="range" min={0.8} max={2.5} step={0.05} value={lh}
              onChange={(e) => onChange({ lineHeight: Number(e.target.value) })}
              onDoubleClick={() => onChange({ lineHeight: DEFAULT_TEXT_LINE_HEIGHT })}
              className="w-full accent-[var(--accent,#a78bfa)]"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="flex justify-between text-[10px] text-[var(--text-tertiary)]">
              <span>Espacement des lettres</span>
              <span className="tabular-nums">{Math.round(ls * 100)}</span>
            </span>
            <input
              type="range" min={-0.1} max={0.5} step={0.01} value={ls}
              onChange={(e) => onChange({ letterSpacing: Number(e.target.value) })}
              onDoubleClick={() => onChange({ letterSpacing: 0 })}
              className="w-full accent-[var(--accent,#a78bfa)]"
            />
          </label>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] text-[var(--text-tertiary)]">Fond</span>
            <div className="flex items-center gap-1">
              <label className="relative cursor-pointer" title="Couleur de fond">
                <div
                  className="w-5 h-5 rounded border border-[var(--border-default)]"
                  style={{
                    background: hasBg
                      ? backgroundColor
                      : "repeating-conic-gradient(#888 0% 25%, transparent 0% 50%) 50% / 8px 8px",
                  }}
                />
                <input
                  type="color"
                  value={hasBg && /^#[0-9a-f]{6}$/i.test(backgroundColor!) ? backgroundColor : "#fde047"}
                  onChange={(e) => onChange({ backgroundColor: e.target.value })}
                  className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
                />
              </label>
              <button
                type="button"
                title="Sans fond"
                onClick={() => onChange({ backgroundColor: "transparent" })}
                className={`w-5 h-5 rounded flex items-center justify-center transition-colors ${
                  !hasBg ? "text-[var(--accent,#a78bfa)]" : "text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Ban size={12} strokeWidth={1.75} />
              </button>
            </div>
          </div>
        </Popover>
      )}
    </div>
  );
}
