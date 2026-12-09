"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowUpDown, Check, CheckSquare, ChevronLeft, ChevronRight, ExternalLink, Folder, FolderInput, FolderOpen,
  FolderPlus, LayoutGrid, List, PanelLeft, Pencil, Plus, Trash2, X,
} from "lucide-react";
import type { MoodboardData, MoodboardFolderData } from "@/lib/moodboard/types";
import { childrenIndex, folderPath, forbiddenTargets, wouldCreateCycle } from "@/lib/moodboard/folderTree";
import { BoardThumb } from "@/components/moodboard/BoardThumb";
import { cn } from "@/lib/utils";
import { useFinderDrag, ROOT_DROP } from "./finder/useFinderDrag";
import { usePersistentPref } from "./finder/usePersistentPref";
import { FinderMenu, type FinderMenuEntry } from "./finder/FinderMenu";
import { FolderTree } from "./finder/FolderTree";
import { ConfirmDialog, MoveDialog } from "./finder/FinderDialogs";
import { BoardCard, FolderCard, ListRow, countLabel, formatDate, type ItemBind } from "./finder/FinderItems";

/**
 * Explorateur des planches « façon Finder ».
 *
 * - Dossiers et sous-dossiers (MoodboardFolder.parentId), navigation par URL
 *   `?folder=<id>` (pushState natif intégré au routeur Next : partage, rafraî-
 *   chissement et bouton retour du navigateur), fil d'Ariane, panneau latéral
 *   arborescent (≥ lg).
 * - Clic = sélection, double-clic = ouvrir (souris) ; toucher = ouvrir,
 *   appui long = menu contextuel (tactile). Cmd/Ctrl+clic, Maj+clic, rectangle
 *   de sélection, raccourcis clavier.
 * - Glisser-déposer de la sélection sur un dossier, le fil d'Ariane, l'arbre
 *   latéral ou le fond du dossier courant ; dossiers « ressort ».
 * - Anti-cycle côté client (cibles désactivées) ET serveur (/move).
 */

interface Props {
  initialMoodboards: MoodboardData[];
  initialFolders: MoodboardFolderData[];
}

type SortMode = "manual" | "name" | "date";
type ViewMode = "grid" | "list";
type Dialog =
  | { type: "move"; keys: string[] }
  | { type: "delete"; keys: string[] }
  | null;

const fKey = (id: string) => `f:${id}`;
const bKey = (id: string) => `b:${id}`;
const isFolderKey = (k: string) => k.startsWith("f:");
const idOf = (k: string) => k.slice(2);

const collator = new Intl.Collator("fr", { numeric: true, sensitivity: "base" });
const LONG_PRESS_MS = 480;

async function api(url: string, method: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }).catch(() => null);
  if (!res?.ok) throw new Error((await res?.json().catch(() => null))?.error ?? "Erreur réseau");
  return res.json().catch(() => null);
}

export function MoodboardGrid({ initialMoodboards, initialFolders }: Props) {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [moodboards, setMoodboards] = useState(initialMoodboards);
  const [folders, setFolders] = useState(initialFolders);
  // Resynchronisation quand le serveur renvoie de nouvelles données
  // (router.refresh() après un échec) — motif « ajuster l'état sur un prop ».
  const [src, setSrc] = useState({ b: initialMoodboards, f: initialFolders });
  if (src.b !== initialMoodboards || src.f !== initialFolders) {
    setSrc({ b: initialMoodboards, f: initialFolders });
    setMoodboards(initialMoodboards);
    setFolders(initialFolders);
  }

  const [view, setView] = usePersistentPref<ViewMode>("moodboards.view", "grid", ["grid", "list"]);
  const [sort, setSort] = usePersistentPref<SortMode>("moodboards.sort", "manual", ["manual", "name", "date"]);
  const [sidebar, setSidebar] = usePersistentPref<"open" | "closed">("moodboards.sidebar", "open", ["open", "closed"]);

  const [selection, setSelection] = useState<Set<string>>(() => new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; entries: FinderMenuEntry[] } | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [creating, setCreating] = useState(false);

  // ── Arbre & dossier courant ────────────────────────────────────────────────

  const folderById = useMemo(() => new Map(folders.map((f) => [f.id, f])), [folders]);
  const requested = searchParams.get("folder");
  const currentId = requested && folderById.has(requested) ? requested : null;
  const current = currentId ? folderById.get(currentId)! : null;
  const path = useMemo(() => folderPath(folders, currentId), [folders, currentId]);

  // Planche dont le dossier n'existe plus (ou pas encore chargé) → racine.
  const boardParent = useCallback(
    (b: MoodboardData) => (b.folderId && folderById.has(b.folderId) ? b.folderId : null),
    [folderById],
  );

  const sortFolders = useCallback(
    (list: MoodboardFolderData[]) => {
      const arr = [...list];
      if (sort === "name") arr.sort((a, b) => collator.compare(a.name, b.name));
      else if (sort === "date") arr.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
      else arr.sort((a, b) => a.order - b.order || collator.compare(a.name, b.name));
      return arr;
    },
    [sort],
  );
  const sortBoards = useCallback(
    (list: MoodboardData[]) => {
      const arr = [...list];
      if (sort === "name") arr.sort((a, b) => collator.compare(a.title, b.title));
      else if (sort === "date") arr.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      else arr.sort((a, b) => a.order - b.order);
      return arr;
    },
    [sort],
  );

  const folderIdx = useMemo(() => childrenIndex(folders), [folders]);
  const boardsByParent = useMemo(() => {
    const m = new Map<string, MoodboardData[]>();
    for (const b of moodboards) {
      const k = boardParent(b) ?? "";
      const arr = m.get(k);
      if (arr) arr.push(b);
      else m.set(k, [b]);
    }
    return m;
  }, [moodboards, boardParent]);

  // Compteur d'éléments directs (sous-dossiers + planches) par dossier.
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const f of folders) m.set(f.id, (folderIdx.get(f.id)?.length ?? 0) + (boardsByParent.get(f.id)?.length ?? 0));
    return m;
  }, [folders, folderIdx, boardsByParent]);

  // Vignette de dossier : jusqu'à 4 planches, d'abord directes puis dans les
  // sous-dossiers (parcours en largeur, protégé contre les cycles).
  const previews = useCallback(
    (folderId: string) => {
      const out: MoodboardData[] = [];
      const seen = new Set<string>();
      const queue = [folderId];
      while (queue.length && out.length < 4) {
        const id = queue.shift()!;
        if (seen.has(id)) continue;
        seen.add(id);
        for (const b of sortBoards(boardsByParent.get(id) ?? [])) {
          if (out.length >= 4) break;
          out.push(b);
        }
        for (const c of folderIdx.get(id) ?? []) queue.push(c.id);
      }
      return out;
    },
    [boardsByParent, folderIdx, sortBoards],
  );

  const visibleFolders = useMemo(() => sortFolders(folderIdx.get(currentId ?? "") ?? []), [folderIdx, currentId, sortFolders]);
  const visibleBoards = useMemo(() => sortBoards(boardsByParent.get(currentId ?? "") ?? []), [boardsByParent, currentId, sortBoards]);
  const orderedKeys = useMemo(
    () => [...visibleFolders.map((f) => fKey(f.id)), ...visibleBoards.map((b) => bKey(b.id))],
    [visibleFolders, visibleBoards],
  );
  // La sélection ne vaut que pour ce qui est affiché (retour navigateur, etc.).
  const selected = useMemo(() => orderedKeys.filter((k) => selection.has(k)), [orderedKeys, selection]);

  // ── Navigation ─────────────────────────────────────────────────────────────

  const navigate = useCallback((folderId: string | null) => {
    const params = new URLSearchParams(window.location.search);
    if (folderId) params.set("folder", folderId);
    else params.delete("folder");
    const qs = params.toString();
    window.history.pushState(null, "", qs ? `?${qs}` : window.location.pathname);
    setSelection(new Set());
    setAnchor(null);
    setRenaming(null);
  }, []);

  const urlOf = (key: string) => (isFolderKey(key) ? `/moodboards?folder=${idOf(key)}` : `/moodboards/${idOf(key)}/edit`);

  const open = (key: string, newTab = false) => {
    if (newTab) { window.open(urlOf(key), "_blank", "noopener"); return; }
    if (isFolderKey(key)) navigate(idOf(key));
    else router.push(urlOf(key));
  };

  // Échec serveur : on prévient et on recharge l'état réel.
  const fail = (msg: string) => {
    alert(msg);
    router.refresh();
  };

  // ── Création ───────────────────────────────────────────────────────────────

  const createBoard = async () => {
    if (creating) return;
    setCreating(true);
    try {
      const data = await api("/api/moodboards", "POST", currentId ? { folderId: currentId } : {});
      if (!data?.id) throw new Error();
      router.push(`/moodboards/${data.id}/edit`);
    } catch {
      alert("Impossible de créer la planche. Vérifie ta connexion et réessaie.");
    } finally {
      setCreating(false);
    }
  };

  const createFolder = async (parentId: string | null = currentId) => {
    const siblings = new Set((folderIdx.get(parentId ?? "") ?? []).map((f) => f.name));
    let name = "Nouveau dossier";
    for (let i = 2; siblings.has(name); i++) name = `Nouveau dossier ${i}`;
    try {
      const f = await api("/api/moodboard-folders", "POST", { name, parentId });
      const folder: MoodboardFolderData = { id: f.id, name: f.name, order: f.order, parentId: f.parentId ?? null, updatedAt: f.updatedAt };
      setFolders((prev) => [...prev, folder]);
      if (parentId === currentId) {
        // Comme le Finder : le nouveau dossier est sélectionné et son nom édité.
        setSelection(new Set([fKey(folder.id)]));
        setAnchor(fKey(folder.id));
        setRenaming(fKey(folder.id));
      } else if (parentId) {
        navigate(parentId);
        setSelection(new Set([fKey(folder.id)]));
        setRenaming(fKey(folder.id));
      }
    } catch {
      alert("Impossible de créer le dossier. Réessaie.");
    }
  };

  // ── Renommage ──────────────────────────────────────────────────────────────

  const commitRename = async (key: string, raw: string | null) => {
    setRenaming(null);
    const name = raw?.trim().slice(0, 120);
    if (!name) return;
    const id = idOf(key);
    if (isFolderKey(key)) {
      const prev = folderById.get(id);
      if (!prev || prev.name === name) return;
      setFolders((list) => list.map((f) => (f.id === id ? { ...f, name } : f)));
      try { await api(`/api/moodboard-folders/${id}`, "PATCH", { name }); }
      catch { fail("Le renommage du dossier a échoué."); }
    } else {
      const prev = moodboards.find((m) => m.id === id);
      if (!prev || prev.title === name) return;
      setMoodboards((list) => list.map((m) => (m.id === id ? { ...m, title: name } : m)));
      try { await api(`/api/moodboards/${id}`, "PATCH", { title: name }); }
      catch { fail("Le renommage de la planche a échoué."); }
    }
  };

  // ── Déplacement ────────────────────────────────────────────────────────────

  /** Éléments réellement déplaçables vers `target` (sans cycle, pas déjà sur place). */
  const movable = useCallback(
    (keys: string[], target: string | null) =>
      keys.filter((k) => {
        const id = idOf(k);
        if (isFolderKey(k)) {
          const f = folderById.get(id);
          return !!f && f.parentId !== target && !wouldCreateCycle(folders, id, target);
        }
        const b = moodboards.find((m) => m.id === id);
        return !!b && boardParent(b) !== target;
      }),
    [folderById, folders, moodboards, boardParent],
  );

  const canDrop = useCallback(
    (target: string | null, keys: string[]) =>
      // Un seul dossier en cycle invalide toute la cible (comme le Finder).
      !keys.some((k) => isFolderKey(k) && wouldCreateCycle(folders, idOf(k), target)) && movable(keys, target).length > 0,
    [folders, movable],
  );

  const moveKeys = async (keys: string[], target: string | null) => {
    const ok = movable(keys, target);
    if (!ok.length) return;
    const folderIds = ok.filter(isFolderKey).map(idOf);
    const boardIds = ok.filter((k) => !isFolderKey(k)).map(idOf);
    // Optimiste : ajout en fin de cible (même règle que le serveur).
    setFolders((list) => {
      let next = Math.max(-1, ...list.filter((f) => f.parentId === target).map((f) => f.order)) + 1;
      const order = new Map(folderIds.map((id) => [id, next++]));
      return list.map((f) => (order.has(f.id) ? { ...f, parentId: target, order: order.get(f.id)! } : f));
    });
    setMoodboards((list) => {
      let next = Math.max(-1, ...list.filter((m) => (m.folderId ?? null) === target).map((m) => m.order)) + 1;
      const order = new Map(boardIds.map((id) => [id, next++]));
      return list.map((m) => (order.has(m.id) ? { ...m, folderId: target, order: order.get(m.id)! } : m));
    });
    setSelection(new Set());
    try {
      await api("/api/moodboard-folders/move", "POST", { folderIds, boardIds, targetId: target });
    } catch (e) {
      fail(e instanceof Error && e.message !== "Erreur réseau" ? e.message : "Le déplacement a échoué.");
    }
  };

  // ── Suppression ────────────────────────────────────────────────────────────

  const deleteKeys = async (keys: string[]) => {
    const folderIds = keys.filter(isFolderKey).map(idOf);
    const boardIds = keys.filter((k) => !isFolderKey(k)).map(idOf);
    // Optimiste : le contenu d'un dossier remonte dans son parent (cf. API).
    setFolders((list) => {
      let arr = list;
      for (const id of folderIds) {
        const f = arr.find((x) => x.id === id);
        if (!f) continue;
        arr = arr.filter((x) => x.id !== id).map((x) => (x.parentId === id ? { ...x, parentId: f.parentId } : x));
      }
      return arr;
    });
    setMoodboards((list) => {
      let arr = list.filter((m) => !boardIds.includes(m.id));
      let fl = folders;
      for (const id of folderIds) {
        const f = fl.find((x) => x.id === id);
        if (!f) continue;
        arr = arr.map((m) => (m.folderId === id ? { ...m, folderId: f.parentId } : m));
        fl = fl.filter((x) => x.id !== id).map((x) => (x.parentId === id ? { ...x, parentId: f.parentId } : x));
      }
      return arr;
    });
    setSelection(new Set());
    // Le dossier affiché fait partie des supprimés (menu de l'arbre) → parent.
    const firstDeleted = path.find((p) => folderIds.includes(p.id));
    if (firstDeleted) navigate(firstDeleted.parentId);
    try {
      // Séquentiel pour les dossiers : chacun remonte son contenu dans le parent
      // du moment (même résultat final que l'état optimiste).
      for (const id of folderIds) await api(`/api/moodboard-folders/${id}`, "DELETE");
      await Promise.all(boardIds.map((id) => api(`/api/moodboards/${id}`, "DELETE")));
    } catch {
      fail("La suppression a échoué en partie. L'affichage a été rechargé.");
    }
  };

  const requestDelete = (keys: string[]) => {
    if (!keys.length) return;
    const nonEmpty = keys.filter((k) => isFolderKey(k) && (counts.get(idOf(k)) ?? 0) > 0);
    const hasBoards = keys.some((k) => !isFolderKey(k));
    // Dossiers vides uniquement : rien à perdre, pas de confirmation.
    if (!nonEmpty.length && !hasBoards) { void deleteKeys(keys); return; }
    setDialog({ type: "delete", keys });
  };

  // ── Tri manuel (planches) ──────────────────────────────────────────────────

  // Ordre des planches au début du geste : on ne persiste que s'il a changé.
  const [orderBefore, setOrderBefore] = useState("");
  const reorder = (dragged: string, target: string) => {
    if (sort !== "manual" || isFolderKey(dragged) || isFolderKey(target)) return;
    setMoodboards((prev) => {
      const list = sortBoards(prev.filter((m) => boardParent(m) === currentId));
      const from = list.findIndex((m) => m.id === idOf(dragged));
      const to = list.findIndex((m) => m.id === idOf(target));
      if (from === -1 || to === -1 || from === to) return prev;
      const [moved] = list.splice(from, 1);
      list.splice(to, 0, moved);
      const order = new Map(list.map((m, i) => [m.id, i]));
      return prev.map((m) => (order.has(m.id) ? { ...m, order: order.get(m.id)! } : m));
    });
  };
  const persistOrder = () => {
    const before = orderBefore;
    setOrderBefore("");
    const list = visibleBoards;
    if (sort !== "manual" || !before || before === list.map((m) => m.id).join()) return;
    api("/api/moodboards/reorder", "POST", { items: list.map((m, i) => ({ id: m.id, order: i })) }).catch(() =>
      fail("L'ordre n'a pas pu être enregistré."),
    );
  };

  // ── Glisser-déposer ────────────────────────────────────────────────────────

  const { setOverlayEl, overlayStyle, ...dnd } = useFinderDrag({
    beginDrag: (key) => {
      setMenu(null);
      setRenaming(null);
      setOrderBefore(visibleBoards.map((m) => m.id).join());
      if (selection.has(key)) return orderedKeys.filter((k) => selection.has(k));
      setSelection(new Set([key]));
      setAnchor(key);
      return [key];
    },
    canDrop,
    onDrop: (target, keys) => { setOrderBefore(""); void moveKeys(keys, target); },
    onReorder: sort === "manual" ? reorder : undefined,
    onReorderEnd: () => persistOrder(),
    onSpringOpen: (folderId) => { if (folderId !== currentId) navigate(folderId); },
  });

  // ── Sélection ──────────────────────────────────────────────────────────────

  const selectOnly = (key: string) => { setSelection(new Set([key])); setAnchor(key); };
  const toggle = (key: string) => {
    setSelection((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
    setAnchor(key);
  };
  const selectRange = (key: string, additive: boolean) => {
    const a = anchor && orderedKeys.includes(anchor) ? anchor : key;
    const i = orderedKeys.indexOf(a);
    const j = orderedKeys.indexOf(key);
    const range = orderedKeys.slice(Math.min(i, j), Math.max(i, j) + 1);
    setSelection((s) => new Set(additive ? [...s, ...range] : range));
  };

  // ── Menus contextuels ──────────────────────────────────────────────────────

  const coarse = () => typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;

  const itemEntries = (key: string): FinderMenuEntry[] => {
    // Clic droit hors sélection : on sélectionne d'abord l'élément (Finder).
    const keys = selection.has(key) ? orderedKeys.filter((k) => selection.has(k)) : [key];
    if (!selection.has(key)) selectOnly(key);
    if (keys.length > 1) {
      return [
        { kind: "label", label: `${keys.length} éléments sélectionnés` },
        { kind: "item", label: "Déplacer vers…", icon: FolderInput, onSelect: () => setDialog({ type: "move", keys }) },
        { kind: "separator" },
        { kind: "item", label: `Supprimer ${keys.length} éléments`, icon: Trash2, danger: true, onSelect: () => requestDelete(keys) },
      ];
    }
    const folder = isFolderKey(key);
    const entries: FinderMenuEntry[] = [
      { kind: "item", label: "Ouvrir", icon: folder ? FolderOpen : ChevronRight, onSelect: () => open(key) },
      { kind: "item", label: "Ouvrir dans un nouvel onglet", icon: ExternalLink, onSelect: () => open(key, true) },
      { kind: "separator" },
      { kind: "item", label: "Renommer", icon: Pencil, hint: "Entrée", onSelect: () => setRenaming(key) },
      { kind: "item", label: "Déplacer vers…", icon: FolderInput, onSelect: () => setDialog({ type: "move", keys: [key] }) },
    ];
    if (folder) entries.push({ kind: "item", label: "Nouveau sous-dossier", icon: FolderPlus, onSelect: () => void createFolder(idOf(key)) });
    if (coarse()) entries.push({ kind: "item", label: "Sélectionner", icon: CheckSquare, onSelect: () => { setSelectionMode(true); selectOnly(key); } });
    entries.push({ kind: "separator" }, { kind: "item", label: "Supprimer", icon: Trash2, danger: true, hint: "⌫", onSelect: () => requestDelete([key]) });
    return entries;
  };

  const backgroundEntries = (): FinderMenuEntry[] => [
    { kind: "item", label: "Nouveau dossier", icon: FolderPlus, onSelect: () => void createFolder() },
    { kind: "item", label: "Nouvelle planche", icon: Plus, onSelect: () => void createBoard() },
    { kind: "separator" },
    { kind: "item", label: "Tout sélectionner", icon: CheckSquare, disabled: !orderedKeys.length, onSelect: () => { setSelection(new Set(orderedKeys)); if (coarse()) setSelectionMode(true); } },
    { kind: "item", label: view === "grid" ? "Afficher en liste" : "Afficher en grille", icon: view === "grid" ? List : LayoutGrid, onSelect: () => setView(view === "grid" ? "list" : "grid") },
  ];

  const sortEntries = (): FinderMenuEntry[] =>
    ([["manual", "Manuel"], ["name", "Nom"], ["date", "Date de modification"]] as const).map(([v, label]) => ({
      kind: "item" as const,
      label,
      icon: sort === v ? Check : undefined,
      onSelect: () => setSort(v),
    }));

  // Menu de l'arbre latéral (clic droit sur un nœud).
  const treeEntries = (id: string | null): FinderMenuEntry[] =>
    id === null
      ? [{ kind: "item", label: "Nouveau dossier", icon: FolderPlus, onSelect: () => void createFolder(null) }]
      : [
          { kind: "item", label: "Ouvrir", icon: FolderOpen, onSelect: () => navigate(id) },
          { kind: "item", label: "Ouvrir dans un nouvel onglet", icon: ExternalLink, onSelect: () => open(fKey(id), true) },
          { kind: "separator" },
          { kind: "item", label: "Nouveau sous-dossier", icon: FolderPlus, onSelect: () => void createFolder(id) },
          { kind: "item", label: "Déplacer vers…", icon: FolderInput, onSelect: () => setDialog({ type: "move", keys: [fKey(id)] }) },
          { kind: "separator" },
          { kind: "item", label: "Supprimer", icon: Trash2, danger: true, onSelect: () => requestDelete([fKey(id)]) },
        ];

  // ── Liaison des éléments (souris, tactile, clavier) ────────────────────────

  const pointerType = useRef<string>("mouse");
  const longPress = useRef<{ timer: number; x: number; y: number; fired: boolean } | null>(null);
  const lpFired = useRef(false);
  const cancelLongPress = () => {
    if (longPress.current) window.clearTimeout(longPress.current.timer);
    longPress.current = null;
  };

  const bind = (key: string): ItemBind => {
    const isFolder = isFolderKey(key);
    const id = idOf(key);
    return {
      container: {
        "data-item-key": key,
        "data-drop-folder": isFolder ? id : undefined,
        "data-reorder-key": !isFolder && sort === "manual" ? key : undefined,
        "aria-selected": selection.has(key),
        onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
          pointerType.current = e.pointerType;
          if (e.pointerType === "mouse") { dnd.armMouse(key, e); return; }
          if ((e.target as HTMLElement).closest("button, input")) return;
          cancelLongPress();
          lpFired.current = false;
          const { clientX: x, clientY: y } = e;
          longPress.current = {
            x, y, fired: false,
            timer: window.setTimeout(() => {
              lpFired.current = true;
              longPress.current = null;
              navigator.vibrate?.(12);
              setMenu({ x, y, entries: itemEntries(key) });
            }, LONG_PRESS_MS),
          };
        },
        onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => {
          const lp = longPress.current;
          if (lp && Math.hypot(e.clientX - lp.x, e.clientY - lp.y) > 10) cancelLongPress();
        },
        onPointerUp: cancelLongPress,
        onPointerCancel: cancelLongPress,
        onClick: (e: React.MouseEvent<HTMLDivElement>) => {
          if (dnd.wasDragging() || renaming === key) return;
          if (lpFired.current) { lpFired.current = false; return; }
          if (pointerType.current !== "mouse") {
            if (selectionMode) toggle(key);
            else open(key);
            return;
          }
          if (e.shiftKey) selectRange(key, e.metaKey || e.ctrlKey);
          else if (e.metaKey || e.ctrlKey) toggle(key);
          else selectOnly(key);
        },
        onDoubleClick: () => {
          if (pointerType.current === "mouse" && renaming !== key) open(key);
        },
        onAuxClick: (e: React.MouseEvent<HTMLDivElement>) => {
          if (e.button === 1) { e.preventDefault(); open(key, true); }
        },
        onContextMenu: (e: React.MouseEvent<HTMLDivElement>) => {
          e.preventDefault();
          e.stopPropagation();
          if (pointerType.current !== "mouse") return; // l'appui long s'en charge
          setMenu({ x: e.clientX, y: e.clientY, entries: itemEntries(key) });
        },
      },
      handleProps: dnd.getHandleProps(key),
      selected: selection.has(key),
      dropHover: isFolder && dnd.hoverTarget === id,
      dragging: !!dnd.drag?.keys.includes(key),
      renaming: renaming === key,
      selectionMode,
      onRenameStart: () => { selectOnly(key); setRenaming(key); },
      onRenameCommit: (v) => void commitRename(key, v),
      onMenuButton: (e) => {
        const r = e.currentTarget.getBoundingClientRect();
        setMenu({ x: r.left, y: r.bottom + 4, entries: itemEntries(key) });
      },
    };
  };

  // ── Rectangle de sélection (souris, sur le fond) ───────────────────────────

  const contentRef = useRef<HTMLDivElement>(null);
  const marqueeRef = useRef<HTMLDivElement>(null);
  const onBackgroundPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse" || e.button !== 0) return;
    const t = e.target as HTMLElement;
    if (t.closest("[data-item-key], button, input, a")) return;
    const additive = e.metaKey || e.ctrlKey || e.shiftKey;
    const base = additive ? new Set(selection) : new Set<string>();
    const x0 = e.clientX, y0 = e.clientY;
    let moved = false;
    let last = "";
    const items = [...(contentRef.current?.querySelectorAll<HTMLElement>("[data-item-key]") ?? [])];
    const move = (ev: PointerEvent) => {
      const x1 = ev.clientX, y1 = ev.clientY;
      if (!moved && Math.hypot(x1 - x0, y1 - y0) < 4) return;
      moved = true;
      document.body.style.userSelect = "none";
      const l = Math.min(x0, x1), r = Math.max(x0, x1), tp = Math.min(y0, y1), bt = Math.max(y0, y1);
      const m = marqueeRef.current;
      if (m) Object.assign(m.style, { display: "block", left: `${l}px`, top: `${tp}px`, width: `${r - l}px`, height: `${bt - tp}px` });
      const hit = new Set(base);
      for (const el of items) {
        const b = el.getBoundingClientRect();
        if (b.right > l && b.left < r && b.bottom > tp && b.top < bt) hit.add(el.dataset.itemKey!);
      }
      const sig = [...hit].sort().join();
      if (sig !== last) { last = sig; setSelection(hit); }
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      document.body.style.userSelect = "";
      if (marqueeRef.current) marqueeRef.current.style.display = "none";
      if (!moved && !additive) { setSelection(new Set()); setAnchor(null); }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  // ── Raccourcis clavier ─────────────────────────────────────────────────────

  const keyHandler = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    keyHandler.current = (e: KeyboardEvent) => {
      if (menu || dialog || renaming || dnd.drag) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.closest("input, textarea, select, [contenteditable=true]") || t.isContentEditable)) return;
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === "Escape") {
        if (selection.size || selectionMode) { setSelection(new Set()); setSelectionMode(false); e.preventDefault(); }
        return;
      }
      if (mod && e.key.toLowerCase() === "a") { e.preventDefault(); setSelection(new Set(orderedKeys)); return; }
      if (mod && e.key === "ArrowUp") { e.preventDefault(); if (currentId) navigate(current?.parentId ?? null); return; }
      if ((mod && e.key === "ArrowDown") || (mod && e.key.toLowerCase() === "o")) {
        if (selected.length === 1) { e.preventDefault(); open(selected[0]); }
        return;
      }
      if ((e.key === "Enter" || e.key === "F2") && selected.length === 1) { e.preventDefault(); setRenaming(selected[0]); return; }
      if ((e.key === "Delete" || e.key === "Backspace") && selected.length) { e.preventDefault(); requestDelete(selected); return; }
      if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key) && !mod && orderedKeys.length) {
        e.preventDefault();
        // Colonnes de la grille déduites du DOM (éléments sur la 1re ligne).
        const els = [...(contentRef.current?.querySelectorAll<HTMLElement>("[data-item-key]") ?? [])];
        const top0 = els[0]?.getBoundingClientRect().top ?? 0;
        const cols = view === "list" ? 1 : Math.max(1, els.filter((el) => Math.abs(el.getBoundingClientRect().top - top0) < 4).length);
        const step = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" ? -cols : cols;
        const from = anchor ? orderedKeys.indexOf(anchor) : -1;
        const to = from === -1 ? 0 : Math.min(orderedKeys.length - 1, Math.max(0, from + step));
        const k = orderedKeys[to];
        if (e.shiftKey) { setSelection((s) => new Set(s).add(k)); setAnchor(k); }
        else selectOnly(k);
        contentRef.current?.querySelector(`[data-item-key="${CSS.escape(k)}"]`)?.scrollIntoView({ block: "nearest" });
      }
    };
  });
  useEffect(() => {
    const h = (e: KeyboardEvent) => keyHandler.current(e);
    document.addEventListener("keydown", h);
    return () => document.removeEventListener("keydown", h);
  }, []);

  // ── Rendu ──────────────────────────────────────────────────────────────────

  const dialogKeysFolders = dialog ? dialog.keys.filter(isFolderKey).map(idOf) : [];
  const parentName = (id: string | null) => (id ? folderById.get(id)?.name ?? "Planches" : "Planches");

  const dragged = dnd.drag;
  const draggedPrimary = dragged ? dragged.primary : null;
  const isEmpty = orderedKeys.length === 0;
  const sortLabel = sort === "manual" ? "Manuel" : sort === "name" ? "Nom" : "Date";

  const iconBtn = "h-8 min-w-8 pointer-coarse:h-10 pointer-coarse:min-w-10 px-2 inline-flex items-center justify-center gap-1.5 rounded-md text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] transition-colors disabled:opacity-40";

  return (
    <div className="flex gap-6">
      {/* Panneau latéral arborescent — desktop et iPad paysage */}
      {sidebar === "open" && (
        <aside className="hidden lg:block w-56 flex-shrink-0">
          <div
            className="sticky top-4 max-h-[calc(100dvh-6rem)] overflow-y-auto pr-1"
            onContextMenu={(e) => {
              const node = (e.target as HTMLElement).closest<HTMLElement>("[data-drop-folder]");
              if (!node) return;
              e.preventDefault();
              const v = node.dataset.dropFolder!;
              setMenu({ x: e.clientX, y: e.clientY, entries: treeEntries(v === ROOT_DROP ? null : v) });
            }}
          >
            <FolderTree
              folders={folders}
              selectedId={currentId}
              onSelect={navigate}
              dropTargets
              hoverTarget={dnd.hoverTarget}
              counts={counts}
              sortFolders={sortFolders}
              dense
            />
          </div>
        </aside>
      )}

      <div className="flex-1 min-w-0">
        {/* Barre d'outils : retour + fil d'Ariane | actions */}
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 mb-4">
          <div className="flex items-center gap-1 min-w-0 flex-1">
            <button
              onClick={() => navigate(current?.parentId ?? null)}
              disabled={!currentId}
              className={cn(iconBtn, "flex-shrink-0")}
              aria-label="Dossier parent"
              title="Dossier parent (⌘↑)"
            >
              <ChevronLeft size={16} strokeWidth={2} />
            </button>
            <nav aria-label="Fil d'Ariane" className="min-w-0 flex-1 overflow-x-auto [scrollbar-width:none]">
              <ol className="flex items-center gap-0.5 whitespace-nowrap">
                {[null, ...path.map((p) => p.id)].map((id, i, arr) => {
                  const last = i === arr.length - 1;
                  const label = id ? folderById.get(id)?.name ?? "" : "Planches";
                  const dropKey = id ?? ROOT_DROP;
                  return (
                    <li key={dropKey} className="flex items-center gap-0.5 min-w-0">
                      {i > 0 && <ChevronRight size={14} className="flex-shrink-0 text-[var(--text-tertiary)]" />}
                      <button
                        data-drop-folder={dropKey}
                        onClick={() => !last && navigate(id)}
                        aria-current={last ? "page" : undefined}
                        className={cn(
                          "px-1.5 py-1 pointer-coarse:py-2 rounded-md transition-colors max-w-[40vw] sm:max-w-56 truncate",
                          last ? "text-lg font-medium text-[var(--text-primary)] cursor-default" : "text-sm text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]",
                          dnd.hoverTarget === dropKey && !last && "ring-1 ring-[var(--text-primary)] text-[var(--text-primary)] bg-[var(--bg-elevated)]",
                        )}
                      >
                        {label}
                      </button>
                    </li>
                  );
                })}
              </ol>
            </nav>
          </div>

          <div className="flex items-center gap-0.5 flex-shrink-0">
            <button
              onClick={() => setSidebar(sidebar === "open" ? "closed" : "open")}
              className={cn(iconBtn, "hidden lg:inline-flex", sidebar === "open" && "text-[var(--text-primary)]")}
              aria-label="Panneau des dossiers"
              title="Afficher / masquer les dossiers"
            >
              <PanelLeft size={16} strokeWidth={1.75} />
            </button>
            <div className="flex items-center rounded-md border border-[var(--border-subtle)] p-0.5" role="group" aria-label="Affichage">
              {([["grid", LayoutGrid, "Grille"], ["list", List, "Liste"]] as const).map(([v, Icon, label]) => (
                <button
                  key={v}
                  onClick={() => setView(v)}
                  aria-pressed={view === v}
                  title={label}
                  aria-label={label}
                  className={cn(
                    "h-7 w-7 pointer-coarse:h-9 pointer-coarse:w-9 inline-flex items-center justify-center rounded transition-colors",
                    view === v ? "bg-[var(--bg-elevated)] text-[var(--text-primary)]" : "text-[var(--text-tertiary)] hover:text-[var(--text-primary)]",
                  )}
                >
                  <Icon size={14} strokeWidth={1.75} />
                </button>
              ))}
            </div>
            <button
              onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left, y: r.bottom + 4, entries: sortEntries() }); }}
              className={iconBtn}
              title="Trier"
              aria-label={`Trier (actuel : ${sortLabel})`}
            >
              <ArrowUpDown size={14} strokeWidth={1.75} />
              <span className="hidden sm:inline">{sortLabel}</span>
            </button>
            <button
              onClick={() => { setSelectionMode((v) => !v); setSelection(new Set()); }}
              className={cn(iconBtn, "hidden pointer-coarse:inline-flex", selectionMode && "text-[var(--text-primary)] bg-[var(--bg-elevated)]")}
              aria-pressed={selectionMode}
              title="Sélectionner"
            >
              <CheckSquare size={15} strokeWidth={1.75} />
              <span className="hidden sm:inline">Sélectionner</span>
            </button>
            <button onClick={() => void createFolder()} className={iconBtn} title="Nouveau dossier" aria-label="Nouveau dossier">
              <FolderPlus size={15} strokeWidth={1.75} />
              <span className="hidden md:inline">Dossier</span>
            </button>
            <button
              onClick={() => void createBoard()}
              disabled={creating}
              className="ml-1 h-8 pointer-coarse:h-10 px-3 inline-flex items-center gap-1.5 text-xs sm:text-sm bg-[var(--bg-elevated)] hover:bg-[var(--bg-surface)] border border-[var(--border-default)] rounded-md text-[var(--text-primary)] transition-colors disabled:opacity-50"
            >
              <Plus size={14} strokeWidth={2} />
              <span className="hidden sm:inline">{creating ? "Création…" : "Nouvelle planche"}</span>
              <span className="sm:hidden">{creating ? "…" : "Planche"}</span>
            </button>
          </div>
        </div>

        {/* Barre de sélection multiple / mode sélection tactile */}
        {(selected.length > 1 || selectionMode) && (
          <div className="sticky top-2 z-30 mb-3 flex items-center gap-1 px-2 py-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-lg shadow-black/30">
            <span className="px-1.5 text-xs text-[var(--text-secondary)] tabular-nums flex-1 truncate">
              {selected.length === 0 ? "Touchez des éléments pour les sélectionner" : `${selected.length} sélectionné${selected.length > 1 ? "s" : ""}`}
            </span>
            <button className={iconBtn} disabled={!selected.length} onClick={() => setDialog({ type: "move", keys: selected })} title="Déplacer vers…">
              <FolderInput size={15} strokeWidth={1.75} /><span className="hidden sm:inline">Déplacer</span>
            </button>
            <button className={cn(iconBtn, "hover:text-red-400")} disabled={!selected.length} onClick={() => requestDelete(selected)} title="Supprimer">
              <Trash2 size={15} strokeWidth={1.75} /><span className="hidden sm:inline">Supprimer</span>
            </button>
            <button className={iconBtn} onClick={() => { setSelection(new Set()); setSelectionMode(false); }} title="Terminer la sélection" aria-label="Terminer la sélection">
              <X size={15} strokeWidth={2} />
            </button>
          </div>
        )}

        {/* Contenu du dossier courant — le fond est lui-même une cible de dépôt */}
        <div
          ref={contentRef}
          data-drop-folder={currentId ?? ROOT_DROP}
          onPointerDown={onBackgroundPointerDown}
          onContextMenu={(e) => {
            if ((e.target as HTMLElement).closest("[data-item-key]")) return;
            e.preventDefault();
            setMenu({ x: e.clientX, y: e.clientY, entries: backgroundEntries() });
          }}
          className={cn(
            "relative min-h-[55dvh] rounded-xl -m-2 p-2 transition-shadow",
            dnd.hoverTarget === (currentId ?? ROOT_DROP) && "outline-2 outline-dashed outline-[var(--border-strong)] bg-[var(--bg-elevated)]/40",
          )}
        >
          {isEmpty ? (
            <div className="flex flex-col items-center justify-center py-24 text-center gap-3 select-none">
              <FolderOpen size={36} strokeWidth={1.25} className="text-[var(--text-tertiary)] opacity-60" />
              <p className="text-[var(--text-tertiary)] text-sm">
                {moodboards.length === 0 && folders.length === 0 ? "Aucune planche pour l'instant" : "Ce dossier est vide"}
              </p>
              <p className="text-[var(--text-tertiary)] text-xs opacity-70 max-w-64">
                {currentId ? "Glisse des planches ou des dossiers ici, ou crée-en une." : "Crée ta première planche ou un dossier pour t'organiser."}
              </p>
              <button onClick={() => void createBoard()} disabled={creating} className="text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors">
                Créer une planche ici →
              </button>
            </div>
          ) : view === "grid" ? (
            <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3 sm:gap-4" role="listbox" aria-multiselectable="true" aria-label="Dossiers et planches">
              {visibleFolders.map((f) => (
                <FolderCard key={f.id} folder={f} count={counts.get(f.id) ?? 0} previews={previews(f.id)} bind={bind(fKey(f.id))} />
              ))}
              {visibleBoards.map((b) => (
                <BoardCard key={b.id} board={b} bind={bind(bKey(b.id))} />
              ))}
            </div>
          ) : (
            <div role="listbox" aria-multiselectable="true" aria-label="Dossiers et planches" className="flex flex-col">
              <div className="hidden sm:flex items-center gap-3 px-2 pb-1.5 mb-1 border-b border-[var(--border-subtle)] text-[10px] uppercase tracking-widest text-[var(--text-tertiary)] select-none">
                <span className="w-14 pointer-coarse:w-16" />
                <span className="flex-1">Nom</span>
                <span className="w-28">Type</span>
                <span className="hidden md:block w-28">Modifié</span>
                <span className="w-6 pointer-coarse:w-8" />
              </div>
              {visibleFolders.map((f) => (
                <ListRow key={f.id} kind="folder" name={f.name} meta={`Dossier · ${countLabel(counts.get(f.id) ?? 0)}`} date={formatDate(f.updatedAt)} bind={bind(fKey(f.id))} />
              ))}
              {visibleBoards.map((b) => (
                <ListRow key={b.id} kind="board" name={b.title} meta="Planche" date={formatDate(b.updatedAt)} board={b} bind={bind(bKey(b.id))} />
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Rectangle de sélection (piloté par ref, aucun re-rendu par frame) */}
      <div ref={marqueeRef} className="fixed z-40 hidden pointer-events-none rounded-sm border border-[var(--accent,#3b82f6)] bg-[var(--accent,#3b82f6)]/10" />

      {/* Clone flottant pendant le glisser */}
      {dragged && draggedPrimary && (
        <div ref={setOverlayEl} style={overlayStyle}>
          <DragGhost
            primary={draggedPrimary}
            count={dragged.keys.length}
            folder={folderById.get(idOf(draggedPrimary))}
            board={moodboards.find((m) => m.id === idOf(draggedPrimary))}
          />
        </div>
      )}

      {menu && <FinderMenu x={menu.x} y={menu.y} entries={menu.entries} onClose={() => setMenu(null)} />}

      {dialog?.type === "move" && (
        <MoveDialog
          folders={folders}
          count={dialog.keys.length}
          currentParentId={(() => {
            const k = dialog.keys[0];
            if (!k) return currentId;
            if (isFolderKey(k)) return folderById.get(idOf(k))?.parentId ?? null;
            const b = moodboards.find((m) => m.id === idOf(k));
            return b ? boardParent(b) : currentId;
          })()}
          disabledIds={forbiddenTargets(folders, dialogKeysFolders)}
          sortFolders={sortFolders}
          onMove={(target) => void moveKeys(dialog.keys, target)}
          onClose={() => setDialog(null)}
        />
      )}

      {dialog?.type === "delete" && (() => {
        const boardsN = dialog.keys.filter((k) => !isFolderKey(k)).length;
        const nonEmpty = dialogKeysFolders.map((id) => folderById.get(id)!).filter((f) => f && (counts.get(f.id) ?? 0) > 0);
        const foldersN = dialogKeysFolders.length;
        const parts = [boardsN ? `${boardsN} planche${boardsN > 1 ? "s" : ""}` : "", foldersN ? `${foldersN} dossier${foldersN > 1 ? "s" : ""}` : ""].filter(Boolean);
        return (
          <ConfirmDialog
            title={`Supprimer ${parts.join(" et ")} ?`}
            danger
            confirmLabel="Supprimer"
            onConfirm={() => void deleteKeys(dialog.keys)}
            onClose={() => setDialog(null)}
            message={
              <>
                {boardsN > 0 && <p>{boardsN > 1 ? "Ces planches seront supprimées" : "Cette planche sera supprimée"} définitivement. Action irréversible.</p>}
                {nonEmpty.map((f) => (
                  <p key={f.id}>
                    Le contenu de « {f.name} » ({countLabel(counts.get(f.id) ?? 0).toLowerCase()}) sera déplacé dans « {parentName(f.parentId)} ».
                  </p>
                ))}
              </>
            }
          />
        );
      })()}
    </div>
  );
}

function DragGhost({ primary, count, folder, board }: { primary: string; count: number; folder?: MoodboardFolderData; board?: MoodboardData }) {
  const title = folder?.name ?? board?.title ?? "";
  return (
    <div className="relative w-full h-full">
      {count > 1 && <div className="absolute inset-0 translate-x-1.5 translate-y-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-elevated)] rotate-[3deg]" />}
      <div className="relative rounded-lg border border-[var(--border-default)] overflow-hidden bg-[var(--bg-elevated)] shadow-2xl shadow-black/50 rotate-[1.5deg]">
        {isFolderKey(primary) ? (
          <div className="w-full aspect-video flex items-center justify-center bg-[var(--bg-surface)] text-[var(--text-tertiary)]">
            <Folder size={36} strokeWidth={1.25} />
          </div>
        ) : board ? (
          <BoardThumb previewKey={board.previewKey ?? null} title={board.title} background={board.background} />
        ) : null}
        <div className="px-3 py-2">
          <p className="text-sm text-[var(--text-primary)] truncate">{title}</p>
        </div>
      </div>
      {count > 1 && (
        <span className="absolute -top-2 -right-2 min-w-6 h-6 px-1.5 rounded-full bg-[var(--accent,#3b82f6)] text-white text-xs font-medium flex items-center justify-center shadow">
          {count}
        </span>
      )}
    </div>
  );
}
