"use client";

import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  Search, X, Check, ListChecks, Minus, Plus, ChevronDown, ChevronRight,
  Loader2, Replace, Sparkles, ImagePlus,
} from "lucide-react";
import { getThumbnailUrl } from "@/lib/storage/urls";
import { LIBRARY_DRAG_MIME, type LibraryAddPayload } from "@/lib/moodboard/libraryInsert";

interface LibraryItem {
  id: string;
  title: string;
  storageKey: string;
  thumbnailKey: string;
  width: number | null;
  height: number | null;
  isAnimated?: boolean;
  /** Hors bibliothèque (filtre « Tous les imports ») : archivée ou en triage. */
  etat?: "archive" | "triage";
}

interface Category {
  id: string;
  name: string;
  icon?: string | null;
}

interface Tag {
  name: string;
  slug: string;
  count: number;
}

type Sort = "recent" | "oldest" | "title";

interface Props {
  /** Insertion « au centre de la vue » (clic, tap, « Insérer la sélection »). */
  onAdd: (items: LibraryAddPayload[]) => void;
  /**
   * Dépôt tactile après appui long + glisser (iPad / mobile) : coordonnées
   * écran du point de dépôt. Absent → pas de glisser tactile.
   */
  onTouchDrop?: (items: LibraryAddPayload[], clientX: number, clientY: number) => void;
  /** Inspirations déjà posées sur la planche (pastille + filtre « non posées »). */
  onBoard?: Set<string>;
  /** Mode « remplacer l'image » : un clic remplace au lieu d'insérer. */
  replaceTarget?: { title: string } | null;
  onReplace?: (item: LibraryAddPayload) => void;
  onCancelReplace?: () => void;
  /** Mode « images proches » d'une inspiration (embeddings SigLIP). */
  similarTo?: { id: string; title: string } | null;
  onClearSimilar?: () => void;
  /** Change de valeur → focus du champ de recherche (raccourci clavier). */
  focusToken?: number;
  onClose?: () => void;
}

const PAGE_SIZE = 60;
const COLS_KEY = "moodboard:library-cols";
const COLS_MIN = 1;
const COLS_MAX = 4;

// Mêmes presets que FilterPanel (/search), pour une UX cohérente entre les
// deux points d'entrée de recherche couleur du site.
const COLOR_PRESETS = [
  "#E8E0D4", "#1a1a1a", "#4a3728", "#8B4513", "#D2691E",
  "#2F4F4F", "#1C3A5E", "#4169E1", "#9370DB", "#C71585",
  "#DC143C", "#FF6347", "#FFA500", "#FFD700", "#90EE90",
];

const SORTS: { id: Sort; label: string }[] = [
  { id: "recent", label: "Récentes" },
  { id: "oldest", label: "Anciennes" },
  { id: "title",  label: "A–Z" },
];

function buildMasonryColumns(items: LibraryItem[], colCount: number): LibraryItem[][] {
  const cols: LibraryItem[][] = Array.from({ length: colCount }, () => []);
  const heights = new Array<number>(colCount).fill(0);
  for (const item of items) {
    const ar = item.height && item.width ? item.height / item.width : 9 / 16;
    const shortest = heights.indexOf(Math.min(...heights));
    cols[shortest].push(item);
    heights[shortest] += ar;
  }
  return cols;
}

function toPayload(item: LibraryItem): LibraryAddPayload {
  return {
    inspirationId: item.id,
    storageKey:    item.storageKey,
    thumbnailKey:  item.thumbnailKey,
    title:         item.title,
    width:         item.width,
    height:        item.height,
    isAnimated:    item.isAnimated ?? false,
  };
}

/** Garde les entrées exploitables (image principale présente). */
function cleanItems(raw: unknown): LibraryItem[] {
  const list: unknown[] = Array.isArray(raw) ? raw : [];
  return list.filter(
    (i): i is LibraryItem => !!i && typeof i === "object" && !!(i as LibraryItem).storageKey && !!(i as LibraryItem).thumbnailKey,
  );
}

function readCols(): number {
  if (typeof window === "undefined") return 2;
  const v = Number(window.localStorage.getItem(COLS_KEY));
  return Number.isFinite(v) && v >= COLS_MIN && v <= COLS_MAX ? v : 2;
}

const chip = (active: boolean) =>
  `text-[10px] pointer-coarse:text-xs px-2 py-0.5 pointer-coarse:py-1.5 rounded-full border transition-colors whitespace-nowrap flex-shrink-0 ${
    active
      ? "bg-[var(--text-primary)] text-[var(--bg-base)] border-[var(--text-primary)]"
      : "border-[var(--border-default)] text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]"
  }`;

const iconBtn =
  "p-1 pointer-coarse:p-2 rounded text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)] transition-colors disabled:opacity-30 disabled:pointer-events-none";

// ── Main component ────────────────────────────────────────────────────────────

export function LibraryPanel({
  onAdd, onTouchDrop, onBoard, replaceTarget, onReplace, onCancelReplace,
  similarTo, onClearSimilar, focusToken, onClose,
}: Props) {
  const rootRef   = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef  = useRef<HTMLInputElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  const [search,       setSearch]       = useState("");
  const [debouncedQ,   setDebouncedQ]   = useState("");
  const [categories,   setCategories]   = useState<Category[]>([]);
  const [activeCat,    setActiveCat]    = useState<string>("");
  const [sort,         setSort]         = useState<Sort>("recent");
  const [hideOnBoard,  setHideOnBoard]  = useState(false);
  const [includeAll,   setIncludeAll]   = useState(false);
  const [cols,         setCols]         = useState<number>(readCols);
  // Panneau monté côté client seulement (ouvert par l'utilisateur) : lecture
  // directe du media query, figée pour la durée du montage.
  const [coarsePointer] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches,
  );

  // Filtres avancés — parité avec /search (FilterPanel) : tags, année.
  // Repliés par défaut pour ne pas noyer le panneau.
  const [filtersOpen,  setFiltersOpen]  = useState(false);
  const [popularTags,  setPopularTags]  = useState<Tag[]>([]);
  const [activeTags,   setActiveTags]   = useState<string[]>([]);
  const [yearFrom,     setYearFrom]     = useState("");
  const [yearTo,       setYearTo]       = useState("");
  const [activeColor,  setActiveColor]  = useState("");

  // Sélection multiple — Map pour garder l'ordre des clics (ordre de la grille
  // insérée).
  const [selectMode, setSelectMode] = useState(false);
  const [selected,   setSelected]   = useState<Map<string, LibraryItem>>(() => new Map());

  // Aperçu au survol (souris uniquement).
  const [preview, setPreview] = useState<{ item: LibraryItem; top: number; left: number } | null>(null);
  const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Retour visuel bref après un ajout (utile en bottom-sheet mobile, où le
  // canvas est en partie masqué).
  const [flash, setFlash] = useState<string | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    try { window.localStorage.setItem(COLS_KEY, String(cols)); } catch { /* stockage indisponible */ }
  }, [cols]);

  // ── Focus demandé par le raccourci clavier ──
  useEffect(() => {
    if (!focusToken) return;
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [focusToken]);

  // ── Catégories + tags populaires ──
  useEffect(() => {
    fetch("/api/categories")
      .then((r) => r.json())
      .then((data: Category[]) => { if (Array.isArray(data)) setCategories(data); })
      .catch(() => {});
    fetch("/api/tags/popular")
      .then((r) => r.json())
      .then((data: Tag[]) => { if (Array.isArray(data)) setPopularTags(data); })
      .catch(() => {});
  }, []);

  // ── Debounce de la recherche texte ──
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);

  // ── Requête (sans pagination) — clé de cache des résultats ──
  const queryKey = useMemo(() => {
    const params = new URLSearchParams({ limit: String(PAGE_SIZE), sort });
    if (debouncedQ)        params.set("q", debouncedQ);
    if (activeCat)         params.set("categoryId", activeCat);
    if (activeTags.length) params.set("tags", activeTags.join(","));
    if (yearFrom)          params.set("yearFrom", yearFrom);
    if (yearTo)            params.set("yearTo", yearTo);
    if (activeColor)       params.set("color", activeColor);
    if (similarTo)         params.set("similarTo", similarTo.id);
    if (includeAll)        params.set("include", "all");
    return params.toString();
  }, [debouncedQ, activeCat, activeTags, yearFrom, yearTo, activeColor, sort, similarTo, includeAll]);

  // Résultats rattachés à la clé qui les a produits : « chargement » se
  // déduit d'un décalage de clé, sans setState synchrone dans l'effet.
  const [res, setRes] = useState<{ key: string; items: LibraryItem[]; raw: number; hasMore: boolean }>(
    { key: "", items: [], raw: 0, hasMore: false },
  );
  const loading = res.key !== queryKey;
  const [loadingMore, setLoadingMore] = useState(false);
  const loadingMoreRef = useRef(false);

  useEffect(() => {
    const ctrl = new AbortController();
    fetch(`/api/library/strip?${queryKey}&offset=0`, { signal: ctrl.signal })
      .then((r) => r.json())
      .then((data: { items?: unknown[]; hasMore?: boolean }) => {
        const raw = data.items ?? [];
        setRes({ key: queryKey, items: cleanItems(raw), raw: raw.length, hasMore: !!data.hasMore });
        scrollRef.current?.scrollTo({ top: 0 });
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setRes({ key: queryKey, items: [], raw: 0, hasMore: false });
      });
    return () => ctrl.abort();
  }, [queryKey]);

  const loadMore = useCallback(() => {
    if (loadingMoreRef.current || res.key !== queryKey || !res.hasMore) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    const key = res.key;
    fetch(`/api/library/strip?${key}&offset=${res.raw}`)
      .then((r) => r.json())
      .then((data: { items?: unknown[]; hasMore?: boolean }) => {
        const raw = data.items ?? [];
        setRes((prev) => {
          if (prev.key !== key) return prev;
          const seen = new Set(prev.items.map((i) => i.id));
          return {
            key,
            items: [...prev.items, ...cleanItems(raw).filter((i) => !seen.has(i.id))],
            raw: prev.raw + raw.length,
            hasMore: !!data.hasMore,
          };
        });
      })
      .catch(() => {})
      .finally(() => {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      });
  }, [res, queryKey]);

  // ── Défilement infini : sentinelle en bas de la liste ──
  useEffect(() => {
    const root = scrollRef.current;
    const target = sentinelRef.current;
    if (!root || !target) return;
    const io = new IntersectionObserver(
      (entries) => { if (entries.some((e) => e.isIntersecting)) loadMore(); },
      { root, rootMargin: "600px 0px" },
    );
    io.observe(target);
    return () => io.disconnect();
  }, [loadMore]);

  const items = useMemo(
    () => (hideOnBoard && onBoard ? res.items.filter((i) => !onBoard.has(i.id)) : res.items),
    [res.items, hideOnBoard, onBoard],
  );
  const columns = useMemo(() => buildMasonryColumns(items, cols), [items, cols]);

  const toggleTag = useCallback((slug: string) => {
    setActiveTags((prev) => (prev.includes(slug) ? prev.filter((t) => t !== slug) : [...prev, slug]));
  }, []);

  const advancedCount = activeTags.length + (yearFrom || yearTo ? 1 : 0);
  const anyFilter = !!debouncedQ || !!activeCat || advancedCount > 0 || !!activeColor || !!similarTo || hideOnBoard;

  const resetAll = () => {
    setSearch("");
    setDebouncedQ("");
    setActiveCat("");
    setActiveTags([]);
    setYearFrom("");
    setYearTo("");
    setActiveColor("");
    setHideOnBoard(false);
    onClearSimilar?.();
  };

  // ── Sélection ──
  const toggleSelected = useCallback((item: LibraryItem) => {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(item.id)) next.delete(item.id); else next.set(item.id, item);
      return next;
    });
  }, []);
  const clearSelection = useCallback(() => setSelected(new Map()), []);

  /** Ce qu'emporte un glisser qui part de `item` : la sélection s'il en fait partie. */
  const dragPayload = useCallback(
    (item: LibraryItem): LibraryAddPayload[] =>
      selected.has(item.id) && selected.size > 1 ? [...selected.values()].map(toPayload) : [toPayload(item)],
    [selected],
  );

  const notify = useCallback((msg: string) => {
    if (flashTimer.current) clearTimeout(flashTimer.current);
    setFlash(msg);
    flashTimer.current = setTimeout(() => setFlash(null), 1400);
  }, []);
  useEffect(() => () => {
    if (flashTimer.current) clearTimeout(flashTimer.current);
    if (previewTimer.current) clearTimeout(previewTimer.current);
  }, []);

  const insertSelection = () => {
    if (selected.size === 0) return;
    onAdd([...selected.values()].map(toPayload));
    notify(`${selected.size} image${selected.size > 1 ? "s" : ""} ajoutée${selected.size > 1 ? "s" : ""}`);
    clearSelection();
    setSelectMode(false);
  };

  const handleItemClick = (item: LibraryItem, e: React.MouseEvent) => {
    if (replaceTarget && onReplace) {
      onReplace(toPayload(item));
      return;
    }
    if (selectMode || e.shiftKey || e.metaKey || e.ctrlKey) {
      toggleSelected(item);
      return;
    }
    onAdd([toPayload(item)]);
    notify("Image ajoutée");
  };

  // ── Aperçu au survol ──
  const hidePreview = useCallback(() => {
    if (previewTimer.current) { clearTimeout(previewTimer.current); previewTimer.current = null; }
    setPreview(null);
  }, []);
  const schedulePreview = (item: LibraryItem, target: HTMLElement) => {
    if (typeof window === "undefined" || !window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    if (previewTimer.current) clearTimeout(previewTimer.current);
    previewTimer.current = setTimeout(() => {
      const r = target.getBoundingClientRect();
      const panel = rootRef.current?.getBoundingClientRect();
      const left = (panel?.right ?? r.right) + 10;
      const top = Math.max(8, Math.min(window.innerHeight - 340, r.top + r.height / 2 - 160));
      setPreview({ item, top, left });
    }, 450);
  };

  // ── Glisser tactile (appui long) ───────────────────────────────────────────
  const [dragGhost, setDragGhost] = useState<{ item: LibraryItem; count: number; x: number; y: number } | null>(null);

  type DragState = {
    item: LibraryItem;
    payload: LibraryAddPayload[];
    startX: number;
    startY: number;
    currentX: number;
    currentY: number;
    isActive: boolean;
    cleanup: (() => void) | null;
  };
  const dragRef      = useRef<DragState | null>(null);
  const longPressRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelDrag = useCallback(() => {
    if (longPressRef.current) { clearTimeout(longPressRef.current); longPressRef.current = null; }
    if (dragRef.current?.cleanup) dragRef.current.cleanup();
    dragRef.current = null;
    setDragGhost(null);
  }, []);

  useEffect(() => cancelDrag, [cancelDrag]);

  const handleItemTouchStart = useCallback((item: LibraryItem, e: React.TouchEvent) => {
    if (!onTouchDrop || replaceTarget) return;
    const t = e.touches[0];
    dragRef.current = {
      item,
      payload: dragPayload(item),
      startX: t.clientX, startY: t.clientY,
      currentX: t.clientX, currentY: t.clientY,
      isActive: false, cleanup: null,
    };

    longPressRef.current = setTimeout(() => {
      const state = dragRef.current;
      if (!state) return;
      state.isActive = true;
      if (typeof navigator !== "undefined" && navigator.vibrate) navigator.vibrate(10);
      setDragGhost({ item: state.item, count: state.payload.length, x: state.currentX, y: state.currentY });

      const onMove = (ev: TouchEvent) => {
        ev.preventDefault();
        const touch = ev.touches[0];
        if (!touch || !dragRef.current) return;
        dragRef.current.currentX = touch.clientX;
        dragRef.current.currentY = touch.clientY;
        setDragGhost((prev) => prev ? { ...prev, x: touch.clientX, y: touch.clientY } : null);
      };

      const onEnd = (ev: TouchEvent) => {
        const s = dragRef.current;
        if (s?.isActive) {
          const touch = ev.changedTouches[0];
          // Relâché au-dessus du panneau (ou de la bottom-sheet) : annulation,
          // pas d'image posée « sous » le panneau à l'aveugle.
          const panel = rootRef.current?.parentElement?.getBoundingClientRect();
          const overPanel = !!touch && !!panel &&
            touch.clientX >= panel.left && touch.clientX <= panel.right &&
            touch.clientY >= panel.top && touch.clientY <= panel.bottom;
          if (touch && !overPanel) {
            onTouchDrop(s.payload, touch.clientX, touch.clientY);
            if (s.payload.length > 1) clearSelection();
          }
        }
        cleanup();
      };

      const cleanup = () => {
        document.removeEventListener("touchmove",   onMove);
        document.removeEventListener("touchend",    onEnd);
        document.removeEventListener("touchcancel", cleanup);
        dragRef.current = null;
        setDragGhost(null);
      };

      if (dragRef.current) dragRef.current.cleanup = cleanup;
      document.addEventListener("touchmove",   onMove,   { passive: false });
      document.addEventListener("touchend",    onEnd,    { passive: false });
      document.addEventListener("touchcancel", cleanup);
    }, 400);
  }, [onTouchDrop, replaceTarget, dragPayload, clearSelection]);

  const handleItemTouchMove = useCallback((e: React.TouchEvent) => {
    const state = dragRef.current;
    if (!state || state.isActive) return;
    const t = e.touches[0];
    const dx = t.clientX - state.startX;
    const dy = t.clientY - state.startY;
    if (Math.sqrt(dx * dx + dy * dy) > 10) {
      if (longPressRef.current) { clearTimeout(longPressRef.current); longPressRef.current = null; }
      dragRef.current = null;
    }
  }, []);

  const handleItemTouchEnd = useCallback((e: React.TouchEvent) => {
    // Un glisser abouti ne doit pas aussi déclencher le clic (= 2e insertion).
    if (dragRef.current?.isActive) { e.preventDefault(); return; }
    cancelDrag();
  }, [cancelDrag]);

  // ── Clavier dans le champ de recherche ──
  const onSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      setDebouncedQ(search.trim());
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (search) setSearch("");
      else inputRef.current?.blur();
    }
  };

  const resultLabel = loading
    ? "Recherche…"
    : `${items.length}${res.hasMore ? "+" : ""} image${items.length !== 1 ? "s" : ""}`;

  return (
    <div ref={rootRef} className="relative flex flex-col h-full min-h-0">

      {/* ── En-tête ── */}
      <div className="flex-shrink-0 px-3 py-2.5 border-b border-[var(--border-subtle)] space-y-2">
        <div className="flex items-center gap-1">
          <p className="text-xs font-medium text-[var(--text-secondary)] flex-1 min-w-0 truncate">
            Bibliothèque
            <span className="ml-1.5 font-normal text-[var(--text-tertiary)]">{resultLabel}</span>
          </p>
          <button
            className={iconBtn}
            onClick={() => setCols((c) => Math.min(COLS_MAX, c + 1))}
            disabled={cols >= COLS_MAX}
            title="Vignettes plus petites"
          >
            <Minus size={13} strokeWidth={1.75} />
          </button>
          <button
            className={iconBtn}
            onClick={() => setCols((c) => Math.max(COLS_MIN, c - 1))}
            disabled={cols <= COLS_MIN}
            title="Vignettes plus grandes"
          >
            <Plus size={13} strokeWidth={1.75} />
          </button>
          {!replaceTarget && (
            <button
              className={`${iconBtn} ${selectMode ? "!text-[var(--text-primary)] bg-[var(--bg-surface)]" : ""}`}
              onClick={() => {
                setSelectMode((v) => !v);
                if (selectMode) clearSelection();
              }}
              title="Sélection multiple (ou Ctrl/Maj + clic)"
              aria-pressed={selectMode}
            >
              <ListChecks size={13} strokeWidth={1.75} />
            </button>
          )}
          {onClose && (
            <button className={iconBtn} onClick={onClose} title="Fermer la bibliothèque">
              <X size={13} strokeWidth={1.75} />
            </button>
          )}
        </div>

        {/* Bandeau de mode : remplacement */}
        {replaceTarget && (
          <div className="flex items-center gap-2 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1.5">
            <Replace size={12} strokeWidth={1.75} className="flex-shrink-0 text-[var(--text-secondary)]" />
            <p className="text-[10px] pointer-coarse:text-xs text-[var(--text-secondary)] flex-1 min-w-0">
              Choisir l&apos;image qui remplace <span className="text-[var(--text-primary)]">« {replaceTarget.title || "Sans titre"} »</span>
            </p>
            <button className={iconBtn} onClick={onCancelReplace} title="Annuler le remplacement">
              <X size={12} strokeWidth={1.75} />
            </button>
          </div>
        )}

        {/* Bandeau de mode : images proches */}
        {similarTo && (
          <div className="flex items-center gap-2 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1.5">
            <Sparkles size={12} strokeWidth={1.75} className="flex-shrink-0 text-[var(--text-secondary)]" />
            <p className="text-[10px] pointer-coarse:text-xs text-[var(--text-secondary)] flex-1 min-w-0 truncate">
              Proches de <span className="text-[var(--text-primary)]">« {similarTo.title || "Sans titre"} »</span>
            </p>
            <button className={iconBtn} onClick={onClearSimilar} title="Revenir à toute la bibliothèque">
              <X size={12} strokeWidth={1.75} />
            </button>
          </div>
        )}

        {/* Recherche */}
        <div className="relative">
          <Search size={12} strokeWidth={1.75} className="absolute left-2 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)] pointer-events-none" />
          <input
            ref={inputRef}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={onSearchKeyDown}
            placeholder="Titre, tag, auteur, catégorie…"
            enterKeyHint="search"
            className="w-full text-xs pointer-coarse:text-base bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded pl-7 pr-12 py-1.5 pointer-coarse:py-2 text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] outline-none focus:border-[var(--border-default)]"
          />
          {search ? (
            <button
              className="absolute right-1 top-1/2 -translate-y-1/2 p-1 text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
              onClick={() => { setSearch(""); inputRef.current?.focus(); }}
              title="Effacer"
            >
              <X size={12} strokeWidth={1.75} />
            </button>
          ) : (
            <kbd className="absolute right-2 top-1/2 -translate-y-1/2 text-[9px] text-[var(--text-tertiary)] border border-[var(--border-subtle)] rounded px-1 pointer-coarse:hidden">/</kbd>
          )}
        </div>

        {/* Filtres rapides : tri + non posées */}
        <div className="flex gap-1 overflow-x-auto scrollbar-none -mx-0.5 px-0.5">
          {SORTS.map((s) => (
            <button key={s.id} onClick={() => setSort(s.id)} className={chip(sort === s.id && !similarTo)} disabled={!!similarTo}>
              {s.label}
            </button>
          ))}
          <button
            onClick={() => setIncludeAll((v) => !v)}
            className={chip(includeAll)}
            title="Inclure les images en triage et archivées"
          >
            + Triage & archives
          </button>
          {onBoard && (
            <button onClick={() => setHideOnBoard((v) => !v)} className={chip(hideOnBoard)} title="Masquer les images déjà sur la planche">
              Non posées
            </button>
          )}
        </div>

        {/* Catégories — une ligne défilante plutôt qu'un bloc qui pousse la grille */}
        {categories.length > 0 && (
          <div className="flex gap-1 overflow-x-auto scrollbar-none -mx-0.5 px-0.5">
            <button onClick={() => setActiveCat("")} className={chip(!activeCat)}>Tout</button>
            {categories.map((cat) => (
              <button
                key={cat.id}
                onClick={() => setActiveCat(activeCat === cat.id ? "" : cat.id)}
                className={chip(activeCat === cat.id)}
              >
                {cat.name}
              </button>
            ))}
          </div>
        )}

        {/* Couleur dominante — accès direct */}
        <div className="flex items-center gap-1 overflow-x-auto scrollbar-none -mx-0.5 px-0.5 py-0.5">
          {COLOR_PRESETS.map((c) => {
            const hex = c.replace("#", "");
            const active = activeColor.toLowerCase() === hex.toLowerCase();
            return (
              <button
                key={c}
                title={`Couleur ${c}`}
                onClick={() => setActiveColor(active ? "" : hex)}
                className={`w-4 h-4 pointer-coarse:w-6 pointer-coarse:h-6 flex-shrink-0 rounded-sm border transition-transform hover:scale-110 ${
                  active ? "border-[var(--text-primary)] scale-110" : "border-[var(--border-subtle)]"
                }`}
                style={{ backgroundColor: c }}
              />
            );
          })}
          <input
            type="color"
            value={activeColor ? `#${activeColor}` : "#888888"}
            onChange={(e) => setActiveColor(e.target.value.replace("#", ""))}
            className="w-4 h-4 pointer-coarse:w-6 pointer-coarse:h-6 flex-shrink-0 rounded-sm cursor-pointer border border-[var(--border-subtle)] bg-transparent p-0"
            title="Couleur personnalisée"
          />
        </div>

        {/* Filtres avancés — tags / période, parité avec /search */}
        <div className="flex items-center justify-between">
          <button
            onClick={() => setFiltersOpen((v) => !v)}
            className={`flex items-center gap-0.5 text-[10px] pointer-coarse:text-xs transition-colors ${
              advancedCount > 0 ? "text-[var(--text-primary)]" : "text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]"
            }`}
          >
            {filtersOpen ? <ChevronDown size={11} strokeWidth={1.75} /> : <ChevronRight size={11} strokeWidth={1.75} />}
            Tags et période{advancedCount > 0 ? ` (${advancedCount})` : ""}
          </button>
          {anyFilter && (
            <button
              onClick={resetAll}
              className="text-[10px] pointer-coarse:text-xs text-[var(--text-tertiary)] hover:text-[var(--text-secondary)] transition-colors"
            >
              Tout effacer
            </button>
          )}
        </div>

        {filtersOpen && (
          <div className="space-y-2.5 pt-0.5">
            <div>
              <p className="text-[9px] text-[var(--text-tertiary)] uppercase tracking-widest mb-1.5">Période</p>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  inputMode="numeric"
                  placeholder="1990"
                  value={yearFrom}
                  onChange={(e) => setYearFrom(e.target.value)}
                  className="w-full text-[10px] pointer-coarse:text-base bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded px-1.5 py-1 text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] outline-none focus:border-[var(--border-default)]"
                />
                <span className="text-[var(--text-tertiary)] text-[10px] flex-shrink-0">—</span>
                <input
                  type="number"
                  inputMode="numeric"
                  placeholder="2024"
                  value={yearTo}
                  onChange={(e) => setYearTo(e.target.value)}
                  className="w-full text-[10px] pointer-coarse:text-base bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded px-1.5 py-1 text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] outline-none focus:border-[var(--border-default)]"
                />
              </div>
            </div>

            {popularTags.length > 0 && (
              <div>
                <p className="text-[9px] text-[var(--text-tertiary)] uppercase tracking-widest mb-1.5">Tags</p>
                <div className="flex flex-wrap gap-1 max-h-28 overflow-y-auto">
                  {popularTags.map((tag) => (
                    <button key={tag.slug} onClick={() => toggleTag(tag.slug)} className={chip(activeTags.includes(tag.slug))}>
                      {tag.name}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── Grille (maçonnerie) à défilement infini ── */}
      <div
        ref={scrollRef}
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-2"
        onScroll={preview ? hidePreview : undefined}
      >
        {loading ? (
          <div className="flex gap-1.5">
            {Array.from({ length: cols }, (_, ci) => (
              <div key={ci} className="flex-1 flex flex-col gap-1.5">
                {[9/16, 4/3, 1, 9/16, 3/4].map((ar, i) => (
                  <div
                    key={i}
                    className="w-full rounded bg-[var(--bg-surface)] animate-pulse"
                    style={{ aspectRatio: `1/${ci % 2 ? 1.5 - ar / 2 : ar}` }}
                  />
                ))}
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="text-center py-8 space-y-2">
            <p className="text-xs text-[var(--text-tertiary)]">
              {similarTo ? "Aucune image proche trouvée" : "Aucun résultat"}
            </p>
            {anyFilter && (
              <button onClick={resetAll} className="text-[10px] pointer-coarse:text-xs underline text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]">
                Effacer la recherche et les filtres
              </button>
            )}
          </div>
        ) : (
          <div className="flex gap-1.5">
            {columns.map((col, ci) => (
              <div key={ci} className="flex-1 min-w-0 flex flex-col gap-1.5">
                {col.map((item) => {
                  const ar = item.height && item.width ? item.height / item.width : 9 / 16;
                  const isSelected = selected.has(item.id);
                  const isOnBoard = !!onBoard?.has(item.id);
                  return (
                    <button
                      key={item.id}
                      // Glisser HTML5 quand le pointeur principal est une
                      // souris : sur iPad (pointeur « coarse »), le glisser
                      // natif doublerait l'appui long tactile. Un PC tactile
                      // avec souris garde le glisser souris.
                      draggable={!coarsePointer && !replaceTarget}
                      onDragStart={(e) => {
                        hidePreview();
                        e.dataTransfer.effectAllowed = "copy";
                        e.dataTransfer.setData(LIBRARY_DRAG_MIME, JSON.stringify(dragPayload(item)));
                      }}
                      onDragEnd={(e) => {
                        if (e.dataTransfer.dropEffect !== "none" && selected.has(item.id) && selected.size > 1) clearSelection();
                      }}
                      onClick={(e) => handleItemClick(item, e)}
                      onMouseEnter={(e) => schedulePreview(item, e.currentTarget)}
                      onMouseLeave={hidePreview}
                      onTouchStart={(e) => handleItemTouchStart(item, e)}
                      onTouchMove={handleItemTouchMove}
                      onTouchEnd={handleItemTouchEnd}
                      onTouchCancel={cancelDrag}
                      // Appui long tactile : pas de menu/loupe natifs par-dessus le glisser.
                      onContextMenu={(e) => { if (coarsePointer) e.preventDefault(); }}
                      className={`relative w-full bg-[var(--bg-surface)] transition-all group select-none [-webkit-touch-callout:none] ${
                        replaceTarget ? "cursor-pointer" : "cursor-grab active:cursor-grabbing"
                      } ${
                        isSelected
                          ? "ring-2 ring-[var(--accent,#a78bfa)]"
                          : "hover:ring-2 hover:ring-[var(--accent,#a78bfa)]"
                      }`}
                      style={{
                        aspectRatio: `1 / ${ar}`,
                        borderRadius: 8,
                        overflow: "hidden",
                        transform: "translateZ(0)",
                      }}
                      title={
                        replaceTarget
                          ? `${item.title} — cliquer pour remplacer`
                          : `${item.title} — glisser ou cliquer pour ajouter${isOnBoard ? " (déjà sur la planche)" : ""}`
                      }
                      aria-pressed={selectMode ? isSelected : undefined}
                    >
                      <img
                        src={getThumbnailUrl(item.thumbnailKey)}
                        alt={item.title}
                        loading="lazy"
                        decoding="async"
                        draggable={false}
                        className={`absolute inset-0 w-full h-full object-cover ${isOnBoard && !isSelected ? "opacity-60" : ""}`}
                      />
                      {item.etat && (
                        <span className="absolute bottom-1 left-1 px-1.5 py-0.5 rounded text-[9px] font-medium uppercase tracking-wide bg-black/65 text-white/90 pointer-events-none">
                          {item.etat === "archive" ? "Archivée" : "Triage"}
                        </span>
                      )}

                      {/* Case de sélection : visible en mode sélection, au survol sinon */}
                      {!replaceTarget && (
                        <span
                          role="checkbox"
                          aria-checked={isSelected}
                          aria-label="Sélectionner"
                          onClick={(e) => { e.stopPropagation(); toggleSelected(item); }}
                          className={`absolute top-1 left-1 w-5 h-5 pointer-coarse:w-6 pointer-coarse:h-6 rounded-full border flex items-center justify-center transition-opacity ${
                            isSelected
                              ? "bg-[var(--accent,#a78bfa)] border-[var(--accent,#a78bfa)] text-white opacity-100"
                              : `bg-black/30 border-white/80 text-transparent ${selectMode ? "opacity-100" : "opacity-0 group-hover:opacity-100 pointer-coarse:hidden"}`
                          }`}
                        >
                          <Check size={12} strokeWidth={2.5} />
                        </span>
                      )}

                      {/* Déjà sur la planche */}
                      {isOnBoard && (
                        <span
                          className="absolute top-1 right-1 px-1.5 py-0.5 rounded-full bg-black/60 text-white text-[8px] pointer-coarse:text-[10px] leading-none flex items-center gap-0.5"
                          title="Déjà sur la planche"
                        >
                          <Check size={9} strokeWidth={2.5} /> posée
                        </span>
                      )}

                      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/60 to-transparent px-1.5 py-1 opacity-0 group-hover:opacity-100 pointer-coarse:opacity-100 transition-opacity">
                        <p className="text-[9px] pointer-coarse:text-[10px] text-white truncate text-left">{item.title}</p>
                      </div>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        )}

        {/* Sentinelle du défilement infini */}
        <div ref={sentinelRef} className="h-px" />
        {loadingMore && (
          <div className="flex justify-center py-3 text-[var(--text-tertiary)]">
            <Loader2 size={14} strokeWidth={1.75} className="animate-spin" />
          </div>
        )}
      </div>

      {/* ── Pied : sélection multiple ── */}
      {selected.size > 0 && !replaceTarget && (
        <div className="flex-shrink-0 border-t border-[var(--border-subtle)] px-2 py-2 flex items-center gap-2 bg-[var(--bg-base)] pb-[max(0.5rem,env(safe-area-inset-bottom))]">
          <button
            onClick={insertSelection}
            className="flex-1 flex items-center justify-center gap-1.5 text-xs pointer-coarse:text-sm font-medium rounded-md px-2 py-1.5 pointer-coarse:py-2.5 bg-[var(--text-primary)] text-[var(--bg-base)] hover:opacity-90 transition-opacity"
          >
            <ImagePlus size={13} strokeWidth={1.75} />
            Insérer la sélection ({selected.size})
          </button>
          <button
            onClick={() => { clearSelection(); setSelectMode(false); }}
            className="text-[10px] pointer-coarse:text-xs text-[var(--text-tertiary)] hover:text-[var(--text-secondary)] px-1.5"
          >
            Vider
          </button>
        </div>
      )}

      {/* Retour d'ajout */}
      {flash && (
        <div className="pointer-events-none absolute left-1/2 -translate-x-1/2 bottom-16 z-10 text-[11px] pointer-coarse:text-xs text-[var(--bg-base)] bg-[var(--text-primary)] rounded-full px-3 py-1 shadow-lg">
          {flash}
        </div>
      )}

      {/* Aperçu au survol — à droite du panneau */}
      {preview && (
        <div
          className="fixed pointer-events-none rounded-lg overflow-hidden shadow-2xl border border-[var(--border-default)] bg-[var(--bg-elevated)]"
          style={{ left: preview.left, top: preview.top, zIndex: 9000, width: 320 }}
        >
          <img
            src={getThumbnailUrl(preview.item.thumbnailKey)}
            alt=""
            className="block w-full h-auto max-h-[300px] object-contain bg-black/20"
          />
          <p className="text-[11px] text-[var(--text-secondary)] px-2 py-1.5 truncate">{preview.item.title}</p>
        </div>
      )}

      {/* Fantôme du glisser tactile */}
      {dragGhost && (
        <div
          className="fixed pointer-events-none"
          style={{
            left:      dragGhost.x - 48,
            top:       dragGhost.y - 40,
            width:     96,
            height:    80,
            zIndex:    9999,
            borderRadius: 8,
            overflow:  "hidden",
            opacity:   0.88,
            boxShadow: "0 8px 24px rgba(0,0,0,0.45)",
            transform: "translateZ(0)",
          }}
        >
          <img
            src={getThumbnailUrl(dragGhost.item.thumbnailKey)}
            alt=""
            className="w-full h-full object-cover"
          />
          {dragGhost.count > 1 && (
            <span className="absolute top-1 right-1 min-w-5 h-5 px-1 rounded-full bg-[var(--accent,#a78bfa)] text-white text-[10px] font-medium flex items-center justify-center">
              {dragGhost.count}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
