"use client";

import { useMemo, useState } from "react";
import { ChevronRight, Folder, FolderOpen, LayoutGrid } from "lucide-react";
import type { MoodboardFolderData } from "@/lib/moodboard/types";
import { childrenIndex, folderPath } from "@/lib/moodboard/folderTree";
import { cn } from "@/lib/utils";
import { ROOT_DROP } from "./useFinderDrag";

/**
 * Arborescence des dossiers — panneau latéral (desktop / iPad paysage) et
 * sélecteur du dialogue « Déplacer vers… ».
 * - `dropTargets` : chaque nœud devient une cible de glisser-déposer.
 * - `disabledIds` : nœuds non sélectionnables (dossier déplacé et ses
 *   descendants → anti-cycle côté client).
 */
export function FolderTree({
  folders,
  selectedId,
  onSelect,
  rootLabel = "Planches",
  disabledIds,
  dropTargets = false,
  hoverTarget,
  counts,
  sortFolders,
  dense = false,
}: {
  folders: MoodboardFolderData[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  rootLabel?: string;
  disabledIds?: Set<string>;
  dropTargets?: boolean;
  hoverTarget?: string | null;
  counts?: Map<string, number>;
  sortFolders: (list: MoodboardFolderData[]) => MoodboardFolderData[];
  dense?: boolean;
}) {
  const idx = useMemo(() => childrenIndex(folders), [folders]);
  // Repliés explicitement par l'utilisateur ; tout le reste est déplié s'il est
  // sur le chemin du dossier courant, sinon replié par défaut.
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [closed, setClosed] = useState<Set<string>>(() => new Set());
  const pathIds = useMemo(() => new Set(folderPath(folders, selectedId).map((f) => f.id)), [folders, selectedId]);

  const isOpen = (id: string) => !closed.has(id) && (open.has(id) || (pathIds.has(id) && id !== selectedId) );

  const toggle = (id: string) => {
    if (isOpen(id)) {
      setClosed((s) => new Set(s).add(id));
      setOpen((s) => { const n = new Set(s); n.delete(id); return n; });
    } else {
      setOpen((s) => new Set(s).add(id));
      setClosed((s) => { const n = new Set(s); n.delete(id); return n; });
    }
  };

  const rowCls = (active: boolean, disabled: boolean, hovered: boolean) =>
    cn(
      "group/node flex items-center gap-1.5 w-full rounded-md text-left transition-colors outline-none",
      dense ? "py-1 pointer-coarse:py-2" : "py-1.5 pointer-coarse:py-2.5",
      "text-xs pointer-coarse:text-sm",
      disabled && "opacity-35 cursor-not-allowed",
      !disabled && !active && "text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]",
      active && "bg-[var(--bg-surface)] text-[var(--text-primary)]",
      hovered && "ring-1 ring-[var(--text-primary)] bg-[var(--bg-surface)] text-[var(--text-primary)]",
      "focus-visible:ring-1 focus-visible:ring-[var(--border-strong)]",
    );

  const render = (parent: string, depth: number, seen: Set<string>): React.ReactNode => {
    const list = sortFolders(idx.get(parent) ?? []);
    if (!list.length) return null;
    return (
      <ul role="group">
        {list.map((f) => {
          if (seen.has(f.id)) return null; // garde anti-cycle (données corrompues)
          const nextSeen = new Set(seen).add(f.id);
          const hasKids = (idx.get(f.id)?.length ?? 0) > 0;
          const expanded = hasKids && isOpen(f.id);
          const disabled = disabledIds?.has(f.id) ?? false;
          const active = selectedId === f.id;
          const Icon = active || expanded ? FolderOpen : Folder;
          return (
            <li key={f.id} role="treeitem" aria-expanded={hasKids ? expanded : undefined} aria-selected={active}>
              <div
                className={rowCls(active, disabled, dropTargets && hoverTarget === f.id)}
                style={{ paddingLeft: 4 + depth * 14 }}
                {...(dropTargets ? { "data-drop-folder": f.id } : {})}
              >
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={expanded ? "Replier" : "Déplier"}
                  onClick={() => hasKids && toggle(f.id)}
                  className={cn("w-4 h-4 pointer-coarse:w-6 pointer-coarse:h-6 flex items-center justify-center flex-shrink-0 text-[var(--text-tertiary)]", !hasKids && "invisible")}
                >
                  <ChevronRight size={12} strokeWidth={2} className={cn("transition-transform", expanded && "rotate-90")} />
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onSelect(f.id)}
                  className="flex-1 min-w-0 flex items-center gap-1.5 outline-none"
                  title={f.name}
                >
                  <Icon size={14} strokeWidth={1.75} className="flex-shrink-0" />
                  <span className="truncate">{f.name}</span>
                  {counts && (counts.get(f.id) ?? 0) > 0 && (
                    <span className="ml-auto pr-1.5 text-[10px] tabular-nums text-[var(--text-tertiary)]">{counts.get(f.id)}</span>
                  )}
                </button>
              </div>
              {expanded && render(f.id, depth + 1, nextSeen)}
            </li>
          );
        })}
      </ul>
    );
  };

  return (
    <div role="tree" className="select-none">
      <div
        className={rowCls(selectedId === null, false, dropTargets && hoverTarget === ROOT_DROP)}
        style={{ paddingLeft: 4 }}
        {...(dropTargets ? { "data-drop-folder": ROOT_DROP } : {})}
      >
        <span className="w-4 h-4 pointer-coarse:w-6 flex-shrink-0" />
        <button type="button" onClick={() => onSelect(null)} className="flex-1 min-w-0 flex items-center gap-1.5 outline-none">
          <LayoutGrid size={14} strokeWidth={1.75} className="flex-shrink-0" />
          <span className="truncate">{rootLabel}</span>
        </button>
      </div>
      {render("", 1, new Set())}
    </div>
  );
}
