"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export type FinderMenuEntry =
  | { kind: "item"; label: string; icon?: LucideIcon; onSelect: () => void; danger?: boolean; disabled?: boolean; hint?: string }
  | { kind: "separator" }
  | { kind: "label"; label: string };

/**
 * Menu contextuel de l'explorateur (clic droit, appui long, bouton ⋯).
 * Rendu en portail, en `fixed` au point demandé puis recadré dans l'écran.
 * Se ferme au clic extérieur, Échap, défilement ou redimensionnement.
 * Flèches haut/bas pour naviguer au clavier.
 */
export function FinderMenu({ x, y, entries, onClose }: { x: number; y: number; entries: FinderMenuEntry[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const M = 8;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const left = Math.min(Math.max(M, x), window.innerWidth - w - M);
    // Pas la place en dessous : on ouvre vers le haut depuis le point.
    let top = y + h + M > window.innerHeight ? y - h : y;
    top = Math.min(Math.max(M, top), window.innerHeight - h - M);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.style.visibility = "visible";
    el.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }, [x, y]);

  useEffect(() => {
    const close = () => onCloseRef.current();
    const outside = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); return; }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      const btns = [...(ref.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
      if (!btns.length) return;
      const i = btns.indexOf(document.activeElement as HTMLButtonElement);
      const n = e.key === "ArrowDown" ? (i + 1) % btns.length : (i - 1 + btns.length) % btns.length;
      btns[n].focus();
    };
    // Différé : le pointerdown/clic qui a ouvert le menu ne doit pas le refermer.
    const t = window.setTimeout(() => {
      document.addEventListener("pointerdown", outside, true);
    }, 0);
    document.addEventListener("keydown", key, true);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, []);

  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      ref={ref}
      role="menu"
      style={{ position: "fixed", left: 0, top: 0, visibility: "hidden" }}
      className="z-[120] min-w-52 max-w-[calc(100vw-16px)] py-1 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-xl shadow-black/40"
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      {entries.map((entry, i) => {
        if (entry.kind === "separator") return <div key={i} className="my-1 h-px bg-[var(--border-subtle)]" />;
        if (entry.kind === "label") {
          return (
            <p key={i} className="px-3 pt-1.5 pb-1 text-[10px] uppercase tracking-widest text-[var(--text-tertiary)] truncate">
              {entry.label}
            </p>
          );
        }
        const Icon = entry.icon;
        return (
          <button
            key={i}
            role="menuitem"
            disabled={entry.disabled}
            onClick={() => { onClose(); entry.onSelect(); }}
            className={cn(
              "w-full flex items-center gap-2.5 px-3 py-1.5 pointer-coarse:py-2.5 text-left text-xs pointer-coarse:text-sm outline-none transition-colors",
              "disabled:opacity-40 disabled:pointer-events-none",
              entry.danger
                ? "text-red-400 hover:bg-red-500/10 focus-visible:bg-red-500/10"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)] focus-visible:bg-[var(--bg-surface)] focus-visible:text-[var(--text-primary)]",
            )}
          >
            {Icon ? <Icon size={14} strokeWidth={1.75} className="flex-shrink-0" /> : <span className="w-3.5" />}
            <span className="flex-1 truncate">{entry.label}</span>
            {entry.hint && <span className="text-[10px] text-[var(--text-tertiary)] hidden pointer-fine:inline">{entry.hint}</span>}
          </button>
        );
      })}
    </div>,
    document.body,
  );
}
