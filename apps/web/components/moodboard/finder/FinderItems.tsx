"use client";

import { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { Check, Folder, LayoutTemplate, MoreHorizontal } from "lucide-react";
import type { MoodboardData, MoodboardFolderData } from "@/lib/moodboard/types";
import type { DragHandleProps } from "@/hooks/useDragHandle";
import { DragHandle } from "@/components/ui/DragHandle";
import { BoardThumb } from "@/components/moodboard/BoardThumb";
import { cn } from "@/lib/utils";

/** Gestionnaires posés sur le conteneur (sous-ensemble compatible motion.div). */
export interface ItemContainerProps {
  "data-item-key": string;
  "data-drop-folder"?: string;
  "data-reorder-key"?: string;
  "aria-selected": boolean;
  onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
  onClick: (e: React.MouseEvent<HTMLDivElement>) => void;
  onDoubleClick: () => void;
  onAuxClick: (e: React.MouseEvent<HTMLDivElement>) => void;
  onContextMenu: (e: React.MouseEvent<HTMLDivElement>) => void;
}

/** Tout ce que l'explorateur branche sur un élément (dossier ou planche). */
export interface ItemBind {
  /** Props à spreader sur le conteneur de l'élément. */
  container: ItemContainerProps;
  handleProps: DragHandleProps;
  selected: boolean;
  /** Dossier survolé par un glisser valide. */
  dropHover: boolean;
  /** Élément en cours de glisser (fantôme). */
  dragging: boolean;
  renaming: boolean;
  /** Mode sélection tactile : coche visible. */
  selectionMode: boolean;
  onRenameStart: () => void;
  onRenameCommit: (name: string | null) => void;
  onMenuButton: (e: React.MouseEvent<HTMLButtonElement>) => void;
}

export const formatDate = (iso?: string) =>
  iso ? new Date(iso).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" }) : "";

export const countLabel = (n: number) => (n === 0 ? "Vide" : n === 1 ? "1 élément" : `${n} éléments`);

function InlineRename({ initial, onCommit, className }: { initial: string; onCommit: (v: string | null) => void; className?: string }) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const commit = (v: string | null) => {
    if (done.current) return;
    done.current = true;
    onCommit(v);
  };
  return (
    <input
      ref={ref}
      value={value}
      maxLength={120}
      aria-label="Nouveau nom"
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => commit(value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") commit(value);
        if (e.key === "Escape") commit(null);
      }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      className={cn(
        "w-full min-w-0 px-1.5 py-0.5 -mx-1.5 rounded bg-[var(--bg-base)] border border-[var(--border-strong)] text-[var(--text-primary)] outline-none",
        className,
      )}
    />
  );
}

function Name({ bind, name, className }: { bind: ItemBind; name: string; className?: string }) {
  if (bind.renaming) return <InlineRename initial={name} onCommit={bind.onRenameCommit} className={className} />;
  return (
    <p
      className={cn("truncate", className)}
      title={name}
      // Double-clic sur le NOM = renommer (le double-clic ailleurs ouvre).
      onDoubleClick={(e) => { e.stopPropagation(); bind.onRenameStart(); }}
    >
      {name}
    </p>
  );
}

function SelectTick({ bind }: { bind: ItemBind }) {
  if (!bind.selectionMode && !bind.selected) return null;
  return (
    <span
      className={cn(
        "absolute top-2 left-2 z-20 w-5 h-5 pointer-coarse:w-6 pointer-coarse:h-6 rounded-full flex items-center justify-center border transition-colors",
        bind.selected ? "bg-[var(--accent,#3b82f6)] border-transparent text-white" : "bg-black/40 border-white/70",
      )}
      aria-hidden
    >
      {bind.selected && <Check size={12} strokeWidth={3} />}
    </span>
  );
}

function MenuButton({ bind, className }: { bind: ItemBind; className?: string }) {
  return (
    <button
      onClick={(e) => { e.stopPropagation(); bind.onMenuButton(e); }}
      onDoubleClick={(e) => e.stopPropagation()}
      aria-label="Options"
      title="Options"
      className={cn(
        "flex-shrink-0 w-6 h-6 pointer-coarse:w-10 pointer-coarse:h-10 pointer-coarse:-mr-2 flex items-center justify-center rounded text-[var(--text-tertiary)] hover:text-[var(--text-primary)] transition-opacity",
        "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
        bind.selected && "opacity-100",
        className,
      )}
    >
      <MoreHorizontal size={16} strokeWidth={2} />
    </button>
  );
}

const cardCls = (bind: ItemBind) =>
  cn(
    "group relative rounded-lg border overflow-hidden bg-[var(--bg-elevated)] transition-[border-color,box-shadow,opacity] select-none",
    "cursor-default [-webkit-touch-callout:none]",
    bind.selected
      ? "border-[var(--accent,#3b82f6)] ring-1 ring-[var(--accent,#3b82f6)]"
      : "border-[var(--border-subtle)] hover:border-[var(--border-default)]",
    bind.dropHover && "border-[var(--text-primary)] ring-2 ring-[var(--text-primary)]",
    bind.dragging && "opacity-40",
  );

/** Aperçu de dossier : mosaïque des premières planches contenues. */
function FolderThumb({ previews, dropHover }: { previews: MoodboardData[]; dropHover: boolean }) {
  return (
    <div className="relative w-full aspect-video bg-[var(--bg-surface)] overflow-hidden">
      {previews.length === 0 ? (
        <div className="absolute inset-0 flex items-center justify-center text-[var(--text-tertiary)]">
          <Folder size={40} strokeWidth={1.25} className={cn("transition-transform", dropHover && "scale-110")} />
        </div>
      ) : (
        <div className={cn("absolute inset-0 grid gap-px", previews.length === 1 ? "grid-cols-1" : "grid-cols-2", previews.length > 2 && "grid-rows-2")}>
          {previews.slice(0, 4).map((b, i) => (
            <div key={b.id} className={cn("overflow-hidden", previews.length === 3 && i === 0 && "row-span-2")}>
              <BoardThumb previewKey={b.previewKey ?? null} title={b.title} background={b.background} className="w-full h-full object-cover" />
            </div>
          ))}
        </div>
      )}
      {/* Pastille « dossier » : distingue la vignette d'une planche. */}
      <span className="absolute bottom-1.5 left-1.5 flex items-center justify-center w-6 h-6 rounded-md bg-black/60 backdrop-blur-sm text-white">
        <Folder size={13} strokeWidth={2} />
      </span>
    </div>
  );
}

export function FolderCard({ folder, count, previews, bind }: { folder: MoodboardFolderData; count: number; previews: MoodboardData[]; bind: ItemBind }) {
  return (
    <motion.div layout="position" {...bind.container} className={cardCls(bind)}>
      <SelectTick bind={bind} />
      <FolderThumb previews={previews} dropHover={bind.dropHover} />
      <DragHandle {...bind.handleProps} className="absolute top-2 right-2 z-20" title="Glisser pour déplacer" />
      <div className="px-3 py-2.5 pointer-coarse:py-1.5 flex items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <Name bind={bind} name={folder.name} className="text-sm text-[var(--text-primary)]" />
          <p className="text-[10px] text-[var(--text-tertiary)] mt-0.5">{countLabel(count)}</p>
        </div>
        <MenuButton bind={bind} />
      </div>
    </motion.div>
  );
}

export function BoardCard({ board, bind }: { board: MoodboardData; bind: ItemBind }) {
  return (
    <motion.div layout="position" {...bind.container} className={cardCls(bind)}>
      <SelectTick bind={bind} />
      <BoardThumb previewKey={board.previewKey ?? null} title={board.title} background={board.background} />
      <DragHandle {...bind.handleProps} className="absolute top-2 right-2 z-20" title="Glisser vers un dossier ou pour réordonner" />
      <div className="px-3 py-2.5 pointer-coarse:py-1.5 flex items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <Name bind={bind} name={board.title} className="text-sm text-[var(--text-primary)]" />
          <p className="text-[10px] text-[var(--text-tertiary)] mt-0.5">{formatDate(board.updatedAt)}</p>
        </div>
        <MenuButton bind={bind} />
      </div>
    </motion.div>
  );
}

/** Ligne de la vue liste (dossier ou planche). */
export function ListRow({
  kind,
  name,
  meta,
  date,
  board,
  bind,
}: {
  kind: "folder" | "board";
  name: string;
  meta: string;
  date: string;
  board?: MoodboardData;
  bind: ItemBind;
}) {
  return (
    <motion.div
      layout="position"
      {...bind.container}
      role="row"
      className={cn(
        "group relative flex items-center gap-3 px-2 py-1.5 pointer-coarse:py-2 rounded-md border select-none [-webkit-touch-callout:none]",
        bind.selected
          ? "bg-[var(--accent,#3b82f6)]/15 border-[var(--accent,#3b82f6)]/60"
          : "border-transparent hover:bg-[var(--bg-surface)]",
        bind.dropHover && "ring-2 ring-[var(--text-primary)] bg-[var(--bg-surface)]",
        bind.dragging && "opacity-40",
      )}
    >
      {bind.selectionMode && (
        <span className={cn("w-5 h-5 rounded-full flex-shrink-0 flex items-center justify-center border", bind.selected ? "bg-[var(--accent,#3b82f6)] border-transparent text-white" : "border-[var(--border-strong)]")}>
          {bind.selected && <Check size={12} strokeWidth={3} />}
        </span>
      )}
      <div className="w-14 h-8 pointer-coarse:w-16 pointer-coarse:h-9 flex-shrink-0 rounded overflow-hidden bg-[var(--bg-surface)] flex items-center justify-center text-[var(--text-tertiary)]">
        {kind === "folder" ? (
          <Folder size={18} strokeWidth={1.5} />
        ) : board ? (
          <BoardThumb previewKey={board.previewKey ?? null} title={board.title} background={board.background} className="w-full h-full object-cover" />
        ) : (
          <LayoutTemplate size={16} strokeWidth={1.5} />
        )}
      </div>
      <div className="flex-1 min-w-0">
        <Name bind={bind} name={name} className="text-sm text-[var(--text-primary)]" />
      </div>
      <span className="hidden sm:block w-28 flex-shrink-0 text-[11px] text-[var(--text-tertiary)] truncate">{meta}</span>
      <span className="hidden md:block w-28 flex-shrink-0 text-[11px] text-[var(--text-tertiary)] tabular-nums">{date}</span>
      <DragHandle {...bind.handleProps} className="flex-shrink-0 !static" title="Glisser pour déplacer" />
      <MenuButton bind={bind} />
    </motion.div>
  );
}
