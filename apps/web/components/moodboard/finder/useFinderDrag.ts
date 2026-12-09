"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { DragHandleProps } from "@/hooks/useDragHandle";

/**
 * Glisser-déposer de l'explorateur de planches (façon Finder).
 *
 * Même principe éprouvé que hooks/useSortableGrid (clone flottant piloté par
 * ref, hit-test `elementFromPoint`, auto-scroll en bord d'écran) mais avec ce
 * qu'il faut pour un gestionnaire de fichiers :
 * - plusieurs éléments à la fois (la sélection entière suit le pointeur) ;
 * - cibles de dépôt génériques `[data-drop-folder]` : cartes de dossier, fil
 *   d'Ariane, arbre latéral (valeur = id du dossier ou ROOT_DROP pour la racine) ;
 * - validation de la cible (`canDrop` : pas de cycle, pas de « sur place ») ;
 * - dossiers « ressort » : survoler une cible ~0,9 s l'ouvre sans lâcher ;
 * - réordonnancement live optionnel (tri manuel) via `[data-reorder-key]` ;
 * - Échap annule le geste.
 *
 * Saisie : souris = n'importe où sur l'élément ; tactile = poignée dédiée
 * (`touch-action:none`, voir useDragHandle) — l'appui long du doigt reste
 * réservé au menu contextuel.
 */

export const ROOT_DROP = "__root__";

const DRAG_THRESHOLD = 6;
const EDGE_ZONE = 72;
const EDGE_MAX_SPEED = 18;
const SPRING_DELAY = 900;

function findScrollParent(el: HTMLElement | null): HTMLElement | Window {
  let node = el?.parentElement ?? null;
  while (node) {
    const s = getComputedStyle(node);
    if (/(auto|scroll)/.test(s.overflowY + s.overflow) && node.scrollHeight > node.clientHeight + 1) return node;
    node = node.parentElement;
  }
  return window;
}

export interface FinderDragState {
  keys: string[];
  primary: string;
}

interface Options {
  /** Clés emportées quand on commence à glisser `key` (toute la sélection si `key` en fait partie). */
  beginDrag: (key: string) => string[];
  /** La cible (null = racine) accepte-t-elle ces éléments ? */
  canDrop: (folderId: string | null, keys: string[]) => boolean;
  onDrop: (folderId: string | null, keys: string[]) => void;
  /** Tri manuel : l'élément glissé passe à la place de `targetKey`. */
  onReorder?: (draggedKey: string, targetKey: string) => void;
  /** Fin d'un geste sans dépôt sur un dossier (persistance de l'ordre). */
  onReorderEnd?: (draggedKey: string) => void;
  /** Dossier « ressort » : ouverture après un survol prolongé. */
  onSpringOpen?: (folderId: string | null) => void;
}

interface Armed { key: string; rect: DOMRect; startX: number; startY: number }

function dropFolderOf(el: Element | null): string | null | undefined {
  const v = el?.closest<HTMLElement>("[data-drop-folder]")?.getAttribute("data-drop-folder");
  if (v == null) return undefined; // pas une cible
  return v === ROOT_DROP ? null : v;
}

export function useFinderDrag(opts: Options) {
  const [drag, setDrag] = useState<FinderDragState | null>(null);
  const [overlaySize, setOverlaySize] = useState<{ w: number; h: number } | null>(null);
  /** Cible survolée et VALIDE (id, ROOT_DROP) — pour la surbrillance. */
  const [hoverTarget, setHoverTarget] = useState<string | null>(null);

  const optsRef = useRef(opts);
  useEffect(() => { optsRef.current = opts; });

  const dragRef = useRef<FinderDragState | null>(null);
  const armedRef = useRef<Armed | null>(null);
  const grab = useRef({ x: 0, y: 0 });
  const pointer = useRef({ x: 0, y: 0 });
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const didDragRef = useRef(false);
  const scrollParentRef = useRef<HTMLElement | Window | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastReorderRef = useRef<string | null>(null);
  const hoverRef = useRef<string | null>(null);
  const springRef = useRef<{ target: string; timer: number } | null>(null);

  const moveImpl = useRef<(e: PointerEvent) => void>(() => {});
  const upImpl = useRef<(e: PointerEvent) => void>(() => {});
  const keyImpl = useRef<(e: KeyboardEvent) => void>(() => {});
  const [listeners] = useState(() => ({
    move: (e: PointerEvent) => moveImpl.current(e),
    up: (e: PointerEvent) => upImpl.current(e),
    key: (e: KeyboardEvent) => keyImpl.current(e),
  }));

  const removeListeners = () => {
    window.removeEventListener("pointermove", listeners.move);
    window.removeEventListener("pointerup", listeners.up);
    window.removeEventListener("pointercancel", listeners.up);
    window.removeEventListener("keydown", listeners.key, true);
  };

  const clearSpring = () => {
    if (springRef.current) window.clearTimeout(springRef.current.timer);
    springRef.current = null;
  };

  const setHover = (v: string | null) => {
    if (hoverRef.current === v) return;
    hoverRef.current = v;
    setHoverTarget(v);
  };

  const applyOverlay = () => {
    const el = overlayRef.current;
    if (el) el.style.transform = `translate3d(${pointer.current.x - grab.current.x}px, ${pointer.current.y - grab.current.y}px, 0)`;
  };

  const hitTest = (x: number, y: number) => {
    const d = dragRef.current;
    if (!d) return;
    const hitEl = document.elementFromPoint(x, y);
    const folder = dropFolderOf(hitEl);
    if (folder !== undefined && optsRef.current.canDrop(folder, d.keys)) {
      const k = folder ?? ROOT_DROP;
      setHover(k);
      // Dossier ressort : même cible survolée assez longtemps → on l'ouvre.
      if (optsRef.current.onSpringOpen && springRef.current?.target !== k) {
        clearSpring();
        springRef.current = {
          target: k,
          timer: window.setTimeout(() => {
            springRef.current = null;
            if (dragRef.current && hoverRef.current === k) optsRef.current.onSpringOpen?.(folder);
          }, SPRING_DELAY),
        };
      }
      return;
    }
    setHover(null);
    clearSpring();
    // Cible absente ou invalide (cycle, « sur place » — ex. la zone du dossier
    // courant qui contient déjà l'élément) : on tente le réordonnancement live
    // (un seul élément glissé, tri manuel).
    if (!optsRef.current.onReorder || d.keys.length !== 1) return;
    const target = hitEl?.closest<HTMLElement>("[data-reorder-key]")?.getAttribute("data-reorder-key") ?? null;
    if (target && target !== d.primary && target !== lastReorderRef.current) {
      lastReorderRef.current = target;
      optsRef.current.onReorder(d.primary, target);
    }
  };

  const autoScrollTick = () => {
    rafRef.current = null;
    if (!dragRef.current) return;
    const sp = scrollParentRef.current;
    const y = pointer.current.y;
    let top = 0, bottom = window.innerHeight;
    let scrollBy = (d: number) => window.scrollBy(0, d);
    if (sp instanceof HTMLElement) {
      const r = sp.getBoundingClientRect();
      top = r.top; bottom = r.bottom;
      scrollBy = (d) => { sp.scrollTop += d; };
    }
    let dy = 0;
    if (y < top + EDGE_ZONE) dy = -EDGE_MAX_SPEED * Math.min(1, (top + EDGE_ZONE - y) / EDGE_ZONE);
    else if (y > bottom - EDGE_ZONE) dy = EDGE_MAX_SPEED * Math.min(1, (y - (bottom - EDGE_ZONE)) / EDGE_ZONE);
    if (dy !== 0) {
      scrollBy(dy);
      hitTest(pointer.current.x, pointer.current.y);
    }
    rafRef.current = requestAnimationFrame(autoScrollTick);
  };

  const stopAutoScroll = () => {
    if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
  };

  const end = () => {
    removeListeners();
    stopAutoScroll();
    clearSpring();
    document.body.style.userSelect = "";
    armedRef.current = null;
    dragRef.current = null;
    lastReorderRef.current = null;
    setHover(null);
    setDrag(null);
    setOverlaySize(null);
    // didDrag reste vrai un court instant pour neutraliser le clic qui suit.
    window.setTimeout(() => { didDragRef.current = false; }, 160);
  };

  const activate = (a: Armed, e: PointerEvent) => {
    const keys = optsRef.current.beginDrag(a.key);
    grab.current = { x: a.startX - a.rect.left, y: a.startY - a.rect.top };
    pointer.current = { x: e.clientX, y: e.clientY };
    const state = { keys, primary: a.key };
    dragRef.current = state;
    didDragRef.current = true;
    armedRef.current = null;
    document.body.style.userSelect = "none";
    // Clone plafonné : une carte de liste pleine largeur ferait un fantôme énorme.
    setOverlaySize({ w: Math.min(a.rect.width, 260), h: Math.min(a.rect.height, 220) });
    grab.current = { x: Math.min(grab.current.x, 240), y: Math.min(grab.current.y, 200) };
    setDrag(state);
    window.addEventListener("keydown", listeners.key, true);
    if (rafRef.current == null) rafRef.current = requestAnimationFrame(autoScrollTick);
  };

  // Implémentations réassignées après chaque rendu (closures fraîches) ; les
  // écouteurs à identité stable ci-dessus y délèguent.
  useEffect(() => {
  moveImpl.current = (e) => {
    if (dragRef.current) {
      e.preventDefault();
      pointer.current = { x: e.clientX, y: e.clientY };
      applyOverlay();
      hitTest(e.clientX, e.clientY);
      return;
    }
    const a = armedRef.current;
    if (!a) return;
    if (Math.hypot(e.clientX - a.startX, e.clientY - a.startY) < DRAG_THRESHOLD) return;
    activate(a, e);
    applyOverlay();
    hitTest(e.clientX, e.clientY);
  };

  upImpl.current = (e) => {
    const d = dragRef.current;
    if (!d) { removeListeners(); armedRef.current = null; return; }
    const folder = dropFolderOf(document.elementFromPoint(e.clientX, e.clientY));
    const valid = folder !== undefined && optsRef.current.canDrop(folder, d.keys);
    end();
    if (valid) optsRef.current.onDrop(folder, d.keys);
    else optsRef.current.onReorderEnd?.(d.primary);
  };

  keyImpl.current = (e) => {
    if (e.key !== "Escape" || !dragRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    const primary = dragRef.current.primary;
    end();
    optsRef.current.onReorderEnd?.(primary);
  };
  });

  const arm = (key: string, el: HTMLElement | null, e: React.PointerEvent) => {
    if (!el) return;
    scrollParentRef.current = findScrollParent(el);
    armedRef.current = { key, rect: el.getBoundingClientRect(), startX: e.clientX, startY: e.clientY };
    window.addEventListener("pointermove", listeners.move, { passive: false });
    window.addEventListener("pointerup", listeners.up);
    window.addEventListener("pointercancel", listeners.up);
  };

  useEffect(() => () => {
    removeListeners();
    stopAutoScroll();
    clearSpring();
    document.body.style.userSelect = "";
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** À appeler depuis le onPointerDown (souris) de l'élément. */
  const armMouse = (key: string, e: React.PointerEvent) => {
    if (e.pointerType !== "mouse" || e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button, input, textarea, select, [data-no-drag]")) return;
    arm(key, e.currentTarget as HTMLElement, e);
  };

  /** Props de la poignée tactile (composant DragHandle). */
  const getHandleProps = (key: string): DragHandleProps => ({
    onPointerDown: (e: React.PointerEvent) => {
      e.stopPropagation();
      navigator.vibrate?.(10);
      arm(key, (e.currentTarget as HTMLElement).closest<HTMLElement>("[data-item-key]"), e);
    },
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    style: { touchAction: "none", WebkitTouchCallout: "none" },
  });

  // Réf « callback » : place le clone sous le pointeur dès son montage (sinon il
  // apparaîtrait un instant en haut à gauche, avant le pointermove suivant).
  const setOverlayEl = useCallback((el: HTMLDivElement | null) => {
    overlayRef.current = el;
    if (el) el.style.transform = `translate3d(${pointer.current.x - grab.current.x}px, ${pointer.current.y - grab.current.y}px, 0)`;
  }, []);

  const overlayStyle: React.CSSProperties = {
    position: "fixed",
    top: 0,
    left: 0,
    width: overlaySize?.w,
    height: overlaySize?.h,
    pointerEvents: "none",
    zIndex: 9999,
    willChange: "transform",
  };

  return {
    drag,
    hoverTarget,
    armMouse,
    getHandleProps,
    wasDragging: () => didDragRef.current,
    setOverlayEl,
    overlayStyle,
  };
}
