"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import type { MoodboardFolderData } from "@/lib/moodboard/types";
import { cn } from "@/lib/utils";
import { FolderTree } from "./FolderTree";

// Dialogues de l'explorateur : confirmation (suppression) et « Déplacer vers… ».
// Feuille du bas sur mobile, fenêtre centrée à partir de sm.

function Shell({ title, onClose, children, footer }: { title: string; onClose: () => void; children: React.ReactNode; footer: React.ReactNode }) {
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; });
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onCloseRef.current(); }
    };
    document.addEventListener("keydown", key, true);
    return () => document.removeEventListener("keydown", key, true);
  }, []);
  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      className="fixed inset-0 z-[130] flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-[2px]"
      onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-full sm:max-w-md max-h-[85dvh] flex flex-col rounded-t-2xl sm:rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-2xl pb-[env(safe-area-inset-bottom)]"
      >
        <div className="flex items-center justify-between gap-3 px-4 pt-4 pb-2">
          <h2 className="text-sm font-medium text-[var(--text-primary)] truncate">{title}</h2>
          <button onClick={onClose} aria-label="Fermer" className="w-7 h-7 pointer-coarse:w-10 pointer-coarse:h-10 flex items-center justify-center rounded-md text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)]">
            <X size={16} strokeWidth={2} />
          </button>
        </div>
        <div className="px-4 pb-3 overflow-y-auto min-h-0">{children}</div>
        <div className="flex justify-end gap-2 px-4 py-3 border-t border-[var(--border-subtle)]">{footer}</div>
      </div>
    </div>,
    document.body,
  );
}

const btn = "px-3 py-1.5 pointer-coarse:py-2.5 text-xs pointer-coarse:text-sm rounded-md transition-colors disabled:opacity-40";
const btnGhost = cn(btn, "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)]");
const btnPrimary = cn(btn, "bg-[var(--text-primary)] text-[var(--bg-base,#0a0a0a)] hover:opacity-90 font-medium");
const btnDanger = cn(btn, "bg-red-500/90 text-white hover:bg-red-500 font-medium");

export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  danger,
  onConfirm,
  onClose,
}: {
  title: string;
  message: React.ReactNode;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { confirmRef.current?.focus(); }, []);
  return (
    <Shell
      title={title}
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose} className={btnGhost}>Annuler</button>
          <button ref={confirmRef} onClick={() => { onClose(); onConfirm(); }} className={danger ? btnDanger : btnPrimary}>
            {confirmLabel}
          </button>
        </>
      }
    >
      <div className="text-xs pointer-coarse:text-sm leading-relaxed text-[var(--text-secondary)] space-y-2">{message}</div>
    </Shell>
  );
}

export function MoveDialog({
  folders,
  count,
  currentParentId,
  disabledIds,
  sortFolders,
  onMove,
  onClose,
}: {
  folders: MoodboardFolderData[];
  /** Nombre d'éléments déplacés (titre). */
  count: number;
  /** Dossier où se trouvent actuellement les éléments (présélection). */
  currentParentId: string | null;
  /** Dossiers déplacés + leurs descendants : cibles interdites (anti-cycle). */
  disabledIds: Set<string>;
  sortFolders: (list: MoodboardFolderData[]) => MoodboardFolderData[];
  onMove: (targetId: string | null) => void;
  onClose: () => void;
}) {
  const [target, setTarget] = useState<string | null>(currentParentId);
  const unchanged = target === currentParentId;
  const targetName = useMemo(
    () => (target === null ? "Planches" : folders.find((f) => f.id === target)?.name ?? ""),
    [target, folders],
  );
  return (
    <Shell
      title={count > 1 ? `Déplacer ${count} éléments vers…` : "Déplacer vers…"}
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose} className={btnGhost}>Annuler</button>
          <button
            disabled={unchanged || (target !== null && disabledIds.has(target))}
            onClick={() => { onClose(); onMove(target); }}
            className={cn(btnPrimary, "max-w-[60vw] truncate")}
          >
            {unchanged ? "Déjà ici" : `Déplacer dans « ${targetName} »`}
          </button>
        </>
      }
    >
      <div className="rounded-lg border border-[var(--border-subtle)] p-1.5 max-h-[50dvh] overflow-y-auto">
        <FolderTree
          folders={folders}
          selectedId={target}
          onSelect={setTarget}
          rootLabel="Planches (racine)"
          disabledIds={disabledIds}
          sortFolders={sortFolders}
        />
      </div>
    </Shell>
  );
}
