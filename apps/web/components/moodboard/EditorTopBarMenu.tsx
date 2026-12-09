"use client";

// Menu « Plus » de la barre du haut de l'éditeur, affiché sous md (< 768 px :
// téléphones, iPad en Split View étroit). Il reprend les actions secondaires
// que la barre n'affiche plus en ligne à cette largeur — aucune fonction n'est
// retirée, elles changent juste de place. Rendu en portail (position fixe) :
// la barre du haut défile horizontalement et rognerait un menu absolu.

import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Download, ImagePlus, Mic, MoreHorizontal, Orbit, Palette, PenTool } from "lucide-react";

const EDGE = 8;

export function EditorTopBarMenu({
  background,
  onBackgroundChange,
  onExport,
  exporting,
  exportTransparent,
  onToggleTransparent,
  onOpenCloud,
  onPrefetchCloud,
  onRecordMemo,
  onAddPhoto,
  drawingMode,
  onToggleDrawing,
}: {
  background: string;
  onBackgroundChange: (v: string) => void;
  onExport: () => void;
  exporting: boolean;
  exportTransparent: boolean;
  onToggleTransparent: () => void;
  onOpenCloud: () => void;
  onPrefetchCloud: () => void;
  onRecordMemo: () => void;
  /** Importer des photos de l'appareil (photothèque / appareil photo). */
  onAddPhoto?: () => void;
  /** Mode dessin (appareils tactiles) — affiché dans le menu sous sm seulement. */
  drawingMode?: boolean;
  onToggleDrawing?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const btn = btnRef.current;
    const menu = menuRef.current;
    if (!btn || !menu) return;
    const place = () => {
      const b = btn.getBoundingClientRect();
      const vw = window.innerWidth;
      const w = menu.offsetWidth;
      menu.style.left = `${Math.max(EDGE, Math.min(b.right - w, vw - w - EDGE))}px`;
      menu.style.top = `${b.bottom + 6}px`;
      menu.style.visibility = "visible";
    };
    place();
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (menu.contains(t) || btn.contains(t)) return;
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

  const item =
    "w-full flex items-center gap-3 px-3 min-h-11 text-sm text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] transition-colors text-left disabled:opacity-40";
  const close = () => setOpen(false);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={() => { setOpen((v) => !v); onPrefetchCloud(); }}
        title="Plus d'actions"
        aria-label="Plus d'actions"
        aria-haspopup="menu"
        aria-expanded={open}
        className={`md:hidden flex-shrink-0 rounded min-w-9 min-h-9 pointer-coarse:min-w-11 pointer-coarse:min-h-11 flex items-center justify-center transition-colors ${
          open ? "bg-[var(--bg-surface)] text-[var(--text-primary)]" : "text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)]"
        }`}
      >
        <MoreHorizontal size={18} strokeWidth={1.75} />
      </button>
      {open && createPortal(
        <div
          ref={menuRef}
          role="menu"
          aria-label="Plus d'actions"
          style={{ position: "fixed", left: 0, top: 0, visibility: "hidden", zIndex: 400, maxWidth: `calc(100vw - ${EDGE * 2}px)` }}
          className="w-64 py-1 rounded-xl border border-[var(--border-default)] bg-[var(--bg-elevated)] shadow-2xl overflow-hidden"
        >
          <button role="menuitem" className={item} onClick={() => { close(); onOpenCloud(); }}>
            <Orbit size={16} strokeWidth={1.75} /> Nuage 3D de la bibliothèque
          </button>
          <button role="menuitem" className={item} onClick={() => { close(); onRecordMemo(); }}>
            <Mic size={16} strokeWidth={1.75} /> Enregistrer un mémo audio
          </button>
          {onAddPhoto && (
            <button role="menuitem" className={item} onClick={() => { close(); onAddPhoto(); }}>
              <ImagePlus size={16} strokeWidth={1.75} /> Ajouter une photo de l'appareil
            </button>
          )}
          {onToggleDrawing && (
            <button role="menuitemcheckbox" aria-checked={!!drawingMode} className={`${item} sm:hidden`} onClick={() => { close(); onToggleDrawing(); }}>
              <PenTool size={16} strokeWidth={1.75} /> {drawingMode ? "Quitter le mode dessin" : "Mode dessin"}
            </button>
          )}
          <div className="my-1 border-t border-[var(--border-subtle)]" />
          {/* Le sélecteur natif reste ouvert même si le menu se ferme : on garde le menu ouvert. */}
          <label role="menuitem" className={`${item} cursor-pointer relative`}>
            <Palette size={16} strokeWidth={1.75} />
            <span className="flex-1">Couleur de fond</span>
            <span className="w-6 h-6 rounded border border-[var(--border-default)]" style={{ backgroundColor: background }} />
            <input
              type="color"
              value={background}
              onChange={(e) => onBackgroundChange(e.target.value)}
              className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
              aria-label="Couleur de fond"
            />
          </label>
          <div className="my-1 border-t border-[var(--border-subtle)]" />
          <button role="menuitem" className={item} disabled={exporting} onClick={() => { close(); onExport(); }}>
            <Download size={16} strokeWidth={1.75} /> {exporting ? "Export en cours…" : "Exporter en PNG"}
          </button>
          <button role="menuitemcheckbox" aria-checked={exportTransparent} className={item} onClick={onToggleTransparent}>
            <span
              aria-hidden
              className="w-4 h-4 rounded-sm border border-[var(--border-default)]"
              style={{ backgroundImage: "repeating-conic-gradient(#999 0% 25%, transparent 0% 50%)", backgroundSize: "8px 8px" }}
            />
            <span className="flex-1">Fond transparent à l&apos;export</span>
            <span className={`w-8 h-5 rounded-full p-0.5 transition-colors ${exportTransparent ? "bg-[var(--accent,#a78bfa)]" : "bg-[var(--bg-surface)]"}`}>
              <span className={`block w-4 h-4 rounded-full bg-white transition-transform ${exportTransparent ? "translate-x-3" : ""}`} />
            </span>
          </button>
        </div>,
        document.body,
      )}
    </>
  );
}
