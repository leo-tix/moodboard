"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { X, MoreHorizontal } from "lucide-react";
import type { MoodboardData, MoodboardFolderData } from "@/lib/moodboard/types";
import { cn } from "@/lib/utils";
import { useSortableGrid, type SortableGrid } from "@/hooks/useSortableGrid";
import { DragHandle } from "@/components/ui/DragHandle";
import { BoardThumb } from "@/components/moodboard/BoardThumb";

interface Props {
  initialMoodboards: MoodboardData[];
  initialFolders: MoodboardFolderData[];
}

type FolderFilter = "all" | "none" | string;

export function MoodboardGrid({ initialMoodboards, initialFolders }: Props) {
  const router = useRouter();
  const [moodboards, setMoodboards] = useState(initialMoodboards);
  const [folders, setFolders] = useState(initialFolders);
  const [creating, setCreating] = useState(false);
  const [activeFolder, setActiveFolder] = useState<FolderFilter>("all");

  const [showNewFolder, setShowNewFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");

  const [dragOverFolder, setDragOverFolder] = useState<FolderFilter | null>(null);
  const moodboardsRef = useRef(moodboards);
  moodboardsRef.current = moodboards;
  const activeFolderRef = useRef(activeFolder);
  activeFolderRef.current = activeFolder;

  const filterSort = (list: MoodboardData[], folder: FolderFilter) =>
    list
      .filter((m) => {
        if (folder === "all") return true;
        if (folder === "none") return !m.folderId;
        return m.folderId === folder;
      })
      .sort((a, b) => a.order - b.order);

  const filtered = useMemo(() => filterSort(moodboards, activeFolder), [moodboards, activeFolder]);

  // ── Board CRUD ──────────────────────────────────────────────────────────────

  const handleCreate = async () => {
    setCreating(true);
    try {
      const res = await fetch("/api/moodboards", { method: "POST" });
      const data = await res.json().catch(() => null);
      // Avant : un échec envoyait vers /moodboards/undefined/edit.
      if (!res.ok || !data?.id) {
        alert("Impossible de créer la planche. Vérifie ta connexion et réessaie.");
        return;
      }
      router.push(`/moodboards/${data.id}/edit`);
    } catch {
      alert("Impossible de créer la planche. Vérifie ta connexion et réessaie.");
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Supprimer cette planche ?")) return;
    const res = await fetch(`/api/moodboards/${id}`, { method: "DELETE" }).catch(() => null);
    // On ne retire la carte que si le serveur a bien supprimé la planche.
    if (!res?.ok) { alert("La suppression a échoué. Réessaie."); return; }
    setMoodboards((prev) => prev.filter((m) => m.id !== id));
  };

  // ── Folder CRUD ─────────────────────────────────────────────────────────────

  const createFolder = async () => {
    const name = newFolderName.trim();
    setShowNewFolder(false);
    setNewFolderName("");
    if (!name) return;
    const res = await fetch("/api/moodboard-folders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    const folder = await res.json();
    setFolders((prev) => [...prev, folder]);
    setActiveFolder(folder.id);
  };

  const saveFolderName = async (id: string) => {
    const name = editingName.trim();
    setEditingFolderId(null);
    if (!name) return;
    setFolders((prev) => prev.map((f) => (f.id === id ? { ...f, name } : f)));
    await fetch(`/api/moodboard-folders/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
  };

  const deleteFolder = async (id: string) => {
    if (!confirm("Supprimer ce dossier ? Les planches qu'il contient ne seront pas supprimées.")) return;
    setFolders((prev) => prev.filter((f) => f.id !== id));
    setMoodboards((prev) => prev.map((m) => (m.folderId === id ? { ...m, folderId: null } : m)));
    if (activeFolder === id) setActiveFolder("all");
    await fetch(`/api/moodboard-folders/${id}`, { method: "DELETE" });
  };

  // ── Drag and drop ───────────────────────────────────────────────────────────

  const persistReorder = (items: { id: string; order: number; folderId?: string | null }[]) => {
    fetch("/api/moodboards/reorder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items }),
    }).catch(() => {});
  };

  const moveToFolder = (boardId: string, folderId: string | null) => {
    const board = moodboardsRef.current.find((m) => m.id === boardId);
    if (!board || board.folderId === folderId) return;
    setMoodboards((prev) => prev.map((m) => (m.id === boardId ? { ...m, folderId } : m)));
    persistReorder([{ id: boardId, order: board.order, folderId }]);
  };

  // ── Réordonnancement (overlay + fantôme, voir useSortableGrid) ──
  // La carte draguée est clonée dans un overlay flottant ; le fantôme et ses
  // voisins se réorganisent proprement via `layout` de Framer, sans conflit
  // avec le geste. `data-sortable-key` = id de carte ; `data-drop-key` reste
  // sur les pastilles de dossier pour la cible externe "déplacer dans dossier".
  const folderFromEl = (el: Element | null): FolderFilter | null => {
    const key = el?.closest<HTMLElement>("[data-drop-key]")?.getAttribute("data-drop-key");
    if (!key?.startsWith("folder-")) return null;
    return key === "folder-none" ? "none" : key.slice(7);
  };

  const sortable = useSortableGrid({
    onReorder: (draggedId, targetId) => {
      setMoodboards((prev) => {
        const f = filterSort(prev, activeFolderRef.current);
        const from = f.findIndex((m) => m.id === draggedId);
        const to = f.findIndex((m) => m.id === targetId);
        if (from === -1 || to === -1 || from === to) return prev;
        const arr = [...f];
        const [moved] = arr.splice(from, 1);
        arr.splice(to, 0, moved);
        const orderMap = new Map(arr.map((m, i) => [m.id, i]));
        return prev.map((m) => (orderMap.has(m.id) ? { ...m, order: orderMap.get(m.id)! } : m));
      });
    },
    onHover: (el) => setDragOverFolder(folderFromEl(el)),
    onDrop: (el, _x, _y, id) => {
      setDragOverFolder(null);
      const folder = folderFromEl(el);
      if (folder !== null) {
        moveToFolder(id, folder === "none" ? null : folder);
        return;
      }
      // Le réordonnancement a déjà été appliqué en direct — persister l'ordre final.
      const finalOrder = filterSort(moodboardsRef.current, activeFolderRef.current);
      persistReorder(finalOrder.map((m, i) => ({ id: m.id, order: i })));
    },
  });

  const draggedMoodboard = sortable.draggingKey
    ? moodboards.find((m) => m.id === sortable.draggingKey) ?? null
    : null;

  return (
    <div>
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-lg font-medium text-[var(--text-primary)]">Planches</h1>
        <button
          onClick={handleCreate}
          disabled={creating}
          className="px-3 py-1.5 text-sm bg-[var(--bg-elevated)] hover:bg-[var(--bg-surface)] border border-[var(--border-default)] rounded-md text-[var(--text-primary)] transition-colors disabled:opacity-50"
        >
          {creating ? "Création…" : "+ Nouvelle planche"}
        </button>
      </div>

      {/* Folder tabs */}
      <div className="flex flex-wrap items-center gap-1.5 mb-6">
        <FolderPill
          label="Toutes"
          active={activeFolder === "all"}
          onClick={() => setActiveFolder("all")}
        />
        <FolderPill
          label="Sans dossier"
          active={activeFolder === "none"}
          onClick={() => setActiveFolder("none")}
          dropKey="folder-none"
          dragOver={dragOverFolder === "none"}
        />
        {folders.map((f) =>
          editingFolderId === f.id ? (
            <input
              key={f.id}
              autoFocus
              value={editingName}
              onChange={(e) => setEditingName(e.target.value)}
              onBlur={() => saveFolderName(f.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter") saveFolderName(f.id);
                if (e.key === "Escape") setEditingFolderId(null);
              }}
              className="px-2.5 py-1 text-xs rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] text-[var(--text-primary)] outline-none w-28"
            />
          ) : (
            <FolderPill
              key={f.id}
              label={f.name}
              active={activeFolder === f.id}
              onClick={() => setActiveFolder(f.id)}
              onDoubleClick={() => { setEditingFolderId(f.id); setEditingName(f.name); }}
              onDelete={() => deleteFolder(f.id)}
              dropKey={`folder-${f.id}`}
              dragOver={dragOverFolder === f.id}
            />
          )
        )}

        {showNewFolder ? (
          <input
            autoFocus
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            onBlur={createFolder}
            onKeyDown={(e) => {
              if (e.key === "Enter") createFolder();
              if (e.key === "Escape") { setShowNewFolder(false); setNewFolderName(""); }
            }}
            placeholder="Nom du dossier"
            className="px-2.5 py-1 text-xs rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] text-[var(--text-primary)] outline-none w-28"
          />
        ) : (
          <button
            onClick={() => setShowNewFolder(true)}
            className="px-2.5 py-1 text-xs rounded-full border border-dashed border-[var(--border-default)] text-[var(--text-tertiary)] hover:text-[var(--text-secondary)] hover:border-[var(--border-strong)] transition-colors"
          >
            + Dossier
          </button>
        )}
      </div>

      {/* Grid */}
      {filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-24 text-center gap-3">
          <p className="text-[var(--text-tertiary)] text-sm">
            {moodboards.length === 0 ? "Aucune planche pour l'instant" : "Aucune planche dans ce dossier"}
          </p>
          {moodboards.length === 0 && (
            <button
              onClick={handleCreate}
              disabled={creating}
              className="text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
            >
              Créer ma première planche →
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {filtered.map((m) => (
            <MoodboardCard
              key={m.id}
              moodboard={m}
              folders={folders}
              onDelete={handleDelete}
              onMoveToFolder={moveToFolder}
              sortable={sortable}
              isDragging={sortable.draggingKey === m.id}
            />
          ))}
        </div>
      )}

      {/* Clone flottant suivant le pointeur pendant le drag (voir useSortableGrid) */}
      {draggedMoodboard && (
        <div ref={sortable.overlayRef} style={sortable.overlayStyle}>
          <div className="rounded-lg border border-[var(--border-default)] overflow-hidden bg-[var(--bg-elevated)] shadow-2xl shadow-black/50 rotate-[1.5deg]">
            <BoardThumb previewKey={draggedMoodboard.previewKey ?? null} title={draggedMoodboard.title} background={draggedMoodboard.background} />
            <div className="px-3 py-2.5">
              <p className="text-sm text-[var(--text-primary)] truncate">{draggedMoodboard.title}</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Folder pill ────────────────────────────────────────────────────────────────

function FolderPill({
  label,
  active,
  onClick,
  onDoubleClick,
  onDelete,
  dropKey,
  dragOver,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  onDoubleClick?: () => void;
  onDelete?: () => void;
  /** Identifiant de cible pour le hit-test au drag (voir MoodboardGrid.resolveDropTarget) */
  dropKey?: string;
  dragOver?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      data-drop-key={dropKey}
      className={cn(
        "group/pill flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-full border transition-colors",
        active
          ? "bg-[var(--bg-elevated)] border-[var(--border-strong)] text-[var(--text-primary)]"
          : "bg-transparent border-[var(--border-subtle)] text-[var(--text-tertiary)] hover:text-[var(--text-secondary)] hover:border-[var(--border-default)]",
        dragOver && "border-[var(--text-primary)] bg-[var(--bg-elevated)] text-[var(--text-primary)]"
      )}
    >
      {label}
      {onDelete && (
        <span
          role="button"
          onClick={(e) => { e.stopPropagation(); onDelete(); }}
          className="opacity-0 group-hover/pill:opacity-100 pointer-coarse:opacity-100 hover:text-red-400 transition-opacity inline-flex items-center"
        >
          <X size={12} strokeWidth={2} />
        </span>
      )}
    </button>
  );
}


// ── Moodboard card ────────────────────────────────────────────────────────────

function MoodboardCard({
  moodboard,
  folders,
  onDelete,
  onMoveToFolder,
  sortable,
  isDragging,
}: {
  moodboard: MoodboardData;
  folders: MoodboardFolderData[];
  onDelete: (id: string) => void;
  onMoveToFolder: (id: string, folderId: string | null) => void;
  sortable: SortableGrid;
  isDragging: boolean;
}) {
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const menuPopRef = useRef<HTMLDivElement>(null);
  const updatedAt = new Date(moodboard.updatedAt).toLocaleDateString("fr-FR", {
    day: "numeric", month: "short", year: "numeric",
  });

  useEffect(() => {
    if (!menuOpen) return;
    const handler = (e: MouseEvent | TouchEvent) => {
      const t = e.target as Node;
      // Le menu est rendu en portail : il n'est plus DANS menuRef, on teste les deux.
      if (menuRef.current?.contains(t) || menuPopRef.current?.contains(t)) return;
      setMenuOpen(false);
    };
    // Menu en position fixe : un défilement ou un redimensionnement le
    // décollerait de son bouton — on le referme plutôt que de le suivre.
    const close = () => setMenuOpen(false);
    document.addEventListener("mousedown", handler);
    document.addEventListener("touchstart", handler);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("mousedown", handler);
      document.removeEventListener("touchstart", handler);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [menuOpen]);

  // Placement du menu ⋯ : rendu en portail (la carte est overflow-hidden et le
  // coupait), positionné en `fixed` depuis le rect du bouton, au-dessus s'il y
  // a la place, sinon en dessous, et recadré dans l'écran (marge 8px).
  useLayoutEffect(() => {
    if (!menuOpen) return;
    const btn = menuBtnRef.current;
    const pop = menuPopRef.current;
    if (!btn || !pop) return;
    const M = 8;
    const b = btn.getBoundingClientRect();
    const w = pop.offsetWidth;
    const h = pop.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.min(Math.max(M, b.right - w), vw - w - M);
    let top = b.top - h - 4;
    if (top < M) top = b.bottom + 4;
    top = Math.min(Math.max(M, top), vh - h - M);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    pop.style.visibility = "visible";
  }, [menuOpen, folders.length]);

  return (
    <motion.div
      layout
      {...sortable.getContainerProps(moodboard.id)}
      className={cn(
        "group relative rounded-lg border border-[var(--border-subtle)] overflow-hidden bg-[var(--bg-elevated)] cursor-grab active:cursor-grabbing hover:border-[var(--border-default)] transition-colors",
        // Fantôme pendant le drag : la carte reste dans la grille (réserve la
        // place et s'anime via `layout`), le clone flottant suit le pointeur.
        isDragging && "opacity-40"
      )}
      onClick={() => { if (!sortable.wasDragging()) router.push(`/moodboards/${moodboard.id}/edit`); }}
    >
      {/* Aperçu précalculé (R2) — plus de lecture de canvasData */}
      <BoardThumb previewKey={moodboard.previewKey ?? null} title={moodboard.title} background={moodboard.background} />

      {/* Poignée de drag — tactile uniquement (souris : saisir n'importe où) */}
      <DragHandle {...sortable.getHandleProps(moodboard.id)} className="absolute bottom-2 right-2 z-20" title="Glisser vers un dossier ou pour réordonner" />

      {/* Info */}
      <div className="px-3 py-2.5 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm text-[var(--text-primary)] truncate">{moodboard.title}</p>
          <p className="text-[10px] text-[var(--text-tertiary)] mt-0.5">
            {updatedAt}
          </p>
        </div>
        <div className="flex items-center flex-shrink-0">
          {/* Menu ⋯ — alternative au drag pour classer/supprimer, toujours
              accessible même si on préfère ne pas glisser. */}
          <div className="relative" ref={menuRef}>
            <button
              ref={menuBtnRef}
              onClick={(e) => { e.stopPropagation(); setMenuOpen((v) => !v); }}
              aria-label="Options"
              aria-expanded={menuOpen}
              className="opacity-0 group-hover:opacity-100 pointer-coarse:opacity-100 w-6 h-6 pointer-coarse:w-11 pointer-coarse:h-11 pointer-coarse:-mr-2 flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-primary)] transition-all"
              title="Options"
            >
              <MoreHorizontal size={16} strokeWidth={2} />
            </button>
            {menuOpen && typeof document !== "undefined" && createPortal(
              <div
                ref={menuPopRef}
                // Caché jusqu'au placement (useLayoutEffect, avant peinture).
                style={{ position: "fixed", left: 0, top: 0, visibility: "hidden" }}
                className="z-[100] w-44 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-xl overflow-hidden"
                // Les événements React remontent l'arbre des composants même à
                // travers un portail : sans ces arrêts, un clic dans le menu
                // ouvrirait la planche ou démarrerait un glisser de la carte.
                onClick={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
              >
                <p className="px-3 pt-2 pb-1 text-[9px] text-[var(--text-tertiary)] uppercase tracking-widest">
                  Déplacer dans
                </p>
                <div className="max-h-40 pointer-coarse:max-h-56 overflow-y-auto">
                  <button
                    onClick={() => { onMoveToFolder(moodboard.id, null); setMenuOpen(false); }}
                    className={cn(
                      "w-full text-left px-3 py-1.5 pointer-coarse:py-2.5 text-[11px] pointer-coarse:text-xs transition-colors",
                      !moodboard.folderId
                        ? "text-[var(--text-primary)] bg-[var(--bg-surface)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-surface)]"
                    )}
                  >
                    Sans dossier
                  </button>
                  {folders.map((f) => (
                    <button
                      key={f.id}
                      onClick={() => { onMoveToFolder(moodboard.id, f.id); setMenuOpen(false); }}
                      className={cn(
                        "w-full text-left px-3 py-1.5 pointer-coarse:py-2.5 text-[11px] pointer-coarse:text-xs transition-colors truncate",
                        moodboard.folderId === f.id
                          ? "text-[var(--text-primary)] bg-[var(--bg-surface)]"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-surface)]"
                      )}
                    >
                      {f.name}
                    </button>
                  ))}
                </div>
                <button
                  onClick={() => { setMenuOpen(false); onDelete(moodboard.id); }}
                  className="w-full text-left px-3 py-2 pointer-coarse:py-3 text-[11px] pointer-coarse:text-xs text-red-400 hover:bg-[var(--bg-surface)] border-t border-[var(--border-subtle)] transition-colors"
                >
                  Supprimer la planche
                </button>
              </div>,
              document.body,
            )}
          </div>
          <button
            onClick={(e) => { e.stopPropagation(); onDelete(moodboard.id); }}
            className="opacity-0 group-hover:opacity-100 w-6 h-6 hidden md:flex items-center justify-center text-[var(--text-tertiary)] hover:text-red-400 transition-all"
            title="Supprimer"
          >
            <X size={14} strokeWidth={2} />
          </button>
        </div>
      </div>
    </motion.div>
  );
}
