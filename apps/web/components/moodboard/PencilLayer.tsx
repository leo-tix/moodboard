"use client";

/**
 * PencilLayer — calque de dessin de la planche (Apple Pencil, stylet, souris).
 *
 * Saisie (Pointer Events) :
 *  · pointerType "pen"   → Apple Pencil / stylet : pression, inclinaison
 *  · pointerType "mouse" → dessin à la souris sur ordinateur (pression simulée)
 *  · pointerType "touch" → IGNORÉ : les doigts restent au pan / pinch géré par
 *    l'éditeur. isPenBusy() permet à l'éditeur de rejeter la paume posée
 *    pendant que le stylet dessine.
 *  · getCoalescedEvents() → tous les échantillons (240 Hz sur iPad)
 *  · getPredictedEvents() → points prédits affichés (jamais stockés) pour
 *    réduire la latence perçue (Chrome ; ignoré si non supporté)
 *  · pressure === 0 (pen) / aucun bouton (mouse) → curseur de survol
 *
 * Rendu :
 *  · committedCanvas — tous les traits validés (Path2D en cache, 1 fill/trait,
 *    bitmap déplacé en CSS pendant pan/zoom puis redessiné net au repos).
 *  · liveCanvas — trait en cours, contexte `desynchronized` (faible latence),
 *    redessiné une fois par frame (rAF), même géométrie que le trait validé.
 *  · Curseur de survol piloté directement dans le DOM (aucun rendu React).
 *
 * Un trait = UNE modification : onStrokeAdd n'est appelé qu'au lever du
 * stylet (historique + sauvegarde côté éditeur).
 */

import { useRef, useEffect, useLayoutEffect, useCallback, forwardRef, useImperativeHandle } from "react";
import type { PencilTool, StrokePoint, Stroke, StrokeElement } from "@/lib/moodboard/types";
import {
  getCachedStroke,
  drawCachedStroke,
  drawStrokeLive,
  detectShape,
  dedupePoints,
  buildCachedStroke,
  type CachedStroke,
} from "@/lib/moodboard/pencil";
import { brushFor } from "@/lib/moodboard/brushes";

// Re-export for consumers that import from this file
export type { PencilTool, StrokePoint, Stroke, StrokeElement };

export interface PencilLayerHandle {
  notifyPanZoom: (pan: { x: number; y: number }, zoom: number) => void;
  /**
   * Vrai si le stylet touche l'écran ou l'a quitté il y a moins de ~400 ms :
   * l'éditeur ignore alors les doigts (paume posée) et les « taps » à deux
   * doigts (annuler parasite).
   */
  isPenBusy: () => boolean;
}

interface Props {
  /** Whether drawing mode is active (pen/mouse events are captured) */
  active: boolean;
  tool: PencilTool;
  color: string;
  /** Base stroke width in canvas units */
  width: number;
  /** Opacité du pinceau (0–1) ; undefined → opacité par défaut de l'outil */
  opacity?: number;
  /** Rayon de la gomme en pixels ÉCRAN */
  eraserRadius: number;
  /** All committed stroke elements */
  strokeElements: StrokeElement[];
  /** Called when a new stroke is committed — parent converts to StrokeElement */
  onStrokeAdd: (stroke: Stroke) => void;
  /** Called continuously while eraser moves over the canvas (canvas coords) */
  onEraseAt: (canvasX: number, canvasY: number, radius: number) => void;
  /** Called once when the erasing gesture ends (pencil lift) — use to push history */
  onEraseEnd?: () => void;
  /**
   * Called when the Apple Pencil Pro barrel button / squeeze is detected.
   * Use this to toggle between the active tool and the eraser.
   */
  onToggleEraser: () => void;
  /** Appelé quand le stylet se pose pour dessiner (rejet de paume côté éditeur). */
  onPenStart?: () => void;
  /** The viewport element to attach pointer listeners to */
  viewportRef: React.RefObject<HTMLDivElement | null>;
}

// ── Utilities ──────────────────────────────────────────────────────────────

/** Zones d'interface posées sur le canvas : jamais de dessin dessus. */
const UI_SELECTOR =
  '[data-role="pencil-toolbar"], [data-role="toolbar"], [data-role="ui"], [data-role="context-menu"]';

function makeId() {
  return Math.random().toString(36).slice(2, 9);
}

/**
 * Arrondi des points avant stockage (taille du JSON). La précision suit le
 * zoom : un trait fait à fort zoom garde des décimales, sinon il serait
 * crénelé (l'ancien arrondi à l'unité donnait des « marches » au zoom).
 */
function quantize(v: number, decimals: number) {
  const q = decimals === 0 ? 1 : decimals === 1 ? 10 : decimals === 2 ? 100 : 1000;
  return Math.round(v * q) / q;
}

/** Apply canvas transform (DPR + pan + zoom) to a 2D context. */
function applyCanvasTransform(
  ctx: CanvasRenderingContext2D,
  pan: { x: number; y: number },
  zoom: number,
  dpr: number,
) {
  ctx.setTransform(zoom * dpr, 0, 0, zoom * dpr, pan.x * dpr, pan.y * dpr);
}

/**
 * Redraw all committed stroke elements using pre-built Path2D cache.
 *
 * Each stroke element supports independent move/resize via a per-element
 * matrix transform derived from (x,y,w,h) vs (originX,originY,originW,originH).
 * L'opacité d'élément (el.opacity) est appliquée comme dans la visionneuse
 * et l'export (elle était ignorée ici auparavant).
 */
function redrawCommittedCanvas(
  canvas: HTMLCanvasElement,
  strokeElements: StrokeElement[],
  pan: { x: number; y: number },
  zoom: number,
  cache: Map<string, CachedStroke>,
) {
  const ctx = canvas.getContext("2d");
  if (!ctx || canvas.width === 0) return;
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // Prune stale cache entries (key = stroke id)
  if (cache.size > strokeElements.length) {
    const currentIds = new Set(strokeElements.map((el) => el.stroke.id));
    for (const key of cache.keys()) {
      if (!currentIds.has(key)) cache.delete(key);
    }
  }

  // Visible region in canvas coordinates — used for viewport culling below.
  const PAD   = 64;
  const vpW   = canvas.width  / dpr;
  const vpH   = canvas.height / dpr;
  const visX1 = (-pan.x - PAD) / zoom;
  const visY1 = (-pan.y - PAD) / zoom;
  const visX2 = (vpW - pan.x + PAD) / zoom;
  const visY2 = (vpH - pan.y + PAD) / zoom;

  // Sort by zIndex so strokes respect layering order
  const sorted = [...strokeElements].sort((a, b) => a.zIndex - b.zIndex);

  for (const el of sorted) {
    if (el.x + el.w < visX1 || el.x > visX2 || el.y + el.h < visY1 || el.y > visY2) continue;
    const opacity = el.opacity ?? 1;
    if (opacity <= 0) continue;

    const cached = getCachedStroke(cache, el.stroke);

    // Per-element transform: scale from origin bbox, then apply pan+zoom
    const sx = el.originW > 0 ? el.w / el.originW : 1;
    const sy = el.originH > 0 ? el.h / el.originH : 1;
    const tx = el.x - el.originX * sx;
    const ty = el.y - el.originY * sy;
    ctx.setTransform(
      zoom * dpr * sx,
      0,
      0,
      zoom * dpr * sy,
      (pan.x + tx * zoom) * dpr,
      (pan.y + ty * zoom) * dpr,
    );
    ctx.globalAlpha = opacity;
    drawCachedStroke(ctx, cached);
  }

  ctx.globalAlpha = 1;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

// ── Component ──────────────────────────────────────────────────────────────

export const PencilLayer = forwardRef<PencilLayerHandle, Props>(function PencilLayer({
  active,
  tool,
  color,
  width,
  opacity,
  eraserRadius,
  strokeElements,
  onStrokeAdd,
  onEraseAt,
  onEraseEnd,
  onToggleEraser,
  onPenStart,
  viewportRef,
}, ref) {
  const committedRef = useRef<HTMLCanvasElement>(null);
  const liveRef      = useRef<HTMLCanvasElement>(null);
  const liveCtxRef   = useRef<CanvasRenderingContext2D | null>(null);
  const hoverRef     = useRef<HTMLDivElement>(null);

  // Stable refs so event handlers always see the latest values without
  // being recreated (avoids removing/re-adding listeners on every render).
  const panRef     = useRef({ x: 80, y: 60 });
  const zoomRef    = useRef(1);
  const toolRef    = useRef(tool);
  const colorRef   = useRef(color);
  const widthRef   = useRef(width);
  const opacityRef = useRef(opacity);
  const eraserRadiusRef   = useRef(eraserRadius);
  const strokeElementsRef = useRef(strokeElements);
  const activeRef         = useRef(active);
  const onToggleEraserRef = useRef(onToggleEraser);
  const onEraseEndRef     = useRef(onEraseEnd);
  const onEraseAtRef      = useRef(onEraseAt);
  const onStrokeAddRef    = useRef(onStrokeAdd);
  const onPenStartRef     = useRef(onPenStart);

  useEffect(() => { toolRef.current             = tool;           }, [tool]);
  useEffect(() => { colorRef.current            = color;          }, [color]);
  useEffect(() => { widthRef.current            = width;          }, [width]);
  useEffect(() => { opacityRef.current          = opacity;        }, [opacity]);
  useEffect(() => { eraserRadiusRef.current     = eraserRadius;   }, [eraserRadius]);
  useEffect(() => { strokeElementsRef.current   = strokeElements; }, [strokeElements]);
  useEffect(() => { activeRef.current           = active;         }, [active]);
  useEffect(() => { onToggleEraserRef.current   = onToggleEraser; }, [onToggleEraser]);
  useEffect(() => { onEraseEndRef.current       = onEraseEnd;     }, [onEraseEnd]);
  useEffect(() => { onEraseAtRef.current        = onEraseAt;      }, [onEraseAt]);
  useEffect(() => { onStrokeAddRef.current      = onStrokeAdd;    }, [onStrokeAdd]);
  useEffect(() => { onPenStartRef.current       = onPenStart;     }, [onPenStart]);

  const currentStroke    = useRef<Stroke | null>(null);
  /** Points prédits du dernier pointermove (affichage seulement). */
  const predictedRef     = useRef<StrokePoint[]>([]);
  /** Pointeur qui dessine / gomme (un seul à la fois). */
  const activePointerRef = useRef<{ id: number; type: string } | null>(null);
  /** Pression du 1er point à corriger (iPad envoie parfois 0 au pointerdown). */
  const pendingFirstPressureRef = useRef(false);
  /** Dernière position de gomme (interpolation des mouvements rapides). */
  const lastErasePosRef  = useRef<{ x: number; y: number } | null>(null);
  const erasingRef       = useRef(false);
  /** Activité du stylet (rejet de paume). */
  const penDownRef       = useRef(false);
  const lastPenTimeRef   = useRef(0);
  const lastPointerTypeRef = useRef<string>("");
  /** Le trait vient d'être validé : effacer le live APRÈS le redessin du calque validé. */
  const clearLiveOnCommitRef = useRef(false);

  const rafId            = useRef<number | null>(null);   // live canvas rAF
  const committedRafRef  = useRef<number | null>(null);   // committed canvas rAF
  // Prevents the toggle firing multiple times per single Pencil Pro squeeze / double-tap
  const squeezeFiredRef = useRef(false);
  // Shape hold-to-snap : le minuteur repart dès que le stylet s'éloigne de
  // l'ancre de plus de 4 px écran ; il ne se déclenche qu'après 600 ms
  // réellement immobiles (l'ancien test « 2 derniers points < 3 px » se
  // déclenchait en plein trait lent, les échantillons à 240 Hz étant serrés).
  const shapeHoldTimerRef = useRef<number | null>(null);
  const holdAnchorRef     = useRef<{ x: number; y: number } | null>(null);
  const snappedRef        = useRef(false);
  // Toolbar tap via Pencil: track the element where pointerdown landed so we can
  // fire a synthetic click on pointerup (browser click synthesis can be unreliable
  // for pen events inside a viewport with touch-action:none / preventDefault calls).
  const penToolbarDownRef = useRef<HTMLElement | null>(null);

  /** Path2D cache: stroke.id → CachedStroke (reconstruit si le Stroke change). */
  const strokeCacheRef = useRef<Map<string, CachedStroke>>(new Map());

  // ── Canvas resize ────────────────────────────────────────────────────────

  const resizeToViewport = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const { width: w, height: h } = vp.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    for (const canvas of [committedRef.current, liveRef.current]) {
      if (!canvas) continue;
      canvas.width  = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width  = `${w}px`;
      canvas.style.height = `${h}px`;
    }
  }, [viewportRef]);

  const getLiveCtx = useCallback((): CanvasRenderingContext2D | null => {
    if (liveCtxRef.current) return liveCtxRef.current;
    const c = liveRef.current;
    if (!c) return null;
    // `desynchronized` : chemin d'affichage à faible latence (Chrome/Edge ;
    // ignoré ailleurs). Doit être passé au PREMIER getContext du canvas.
    liveCtxRef.current = c.getContext("2d", { desynchronized: true }) as CanvasRenderingContext2D | null;
    return liveCtxRef.current;
  }, []);

  const clearLive = useCallback(() => {
    const c = liveRef.current;
    const ctx = getLiveCtx();
    if (c && ctx) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, c.width, c.height);
    }
  }, [getLiveCtx]);

  // ── Live canvas (rAF-throttled) ──────────────────────────────────────────

  const redrawLive = useCallback(() => {
    rafId.current = null;
    const canvas = liveRef.current;
    if (!canvas || canvas.width === 0) return;
    const ctx = getLiveCtx();
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!currentStroke.current) return;
    applyCanvasTransform(ctx, panRef.current, zoomRef.current, dpr);
    drawStrokeLive(ctx, currentStroke.current, predictedRef.current);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }, [getLiveCtx]);

  const scheduleLiveRedraw = useCallback(() => {
    if (!rafId.current) {
      rafId.current = requestAnimationFrame(redrawLive);
    }
  }, [redrawLive]);

  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    resizeToViewport();
    const ro = new ResizeObserver(() => {
      resizeToViewport();
      if (committedRef.current) {
        redrawCommittedCanvas(committedRef.current, strokeElementsRef.current, panRef.current, zoomRef.current, strokeCacheRef.current);
      }
      if (currentStroke.current) scheduleLiveRedraw();
    });
    ro.observe(vp);
    return () => ro.disconnect();
  }, [viewportRef, resizeToViewport, scheduleLiveRedraw]);

  // ── Bitmap-cache pan + zoom (Excalidraw technique) ───────────────────────
  //
  // Pan et zoom appliquent instantanément une matrix() CSS au calque validé
  // (composition GPU), puis un vrai redessin net :
  //  • zoom → au repos (50 ms sans changement) ;
  //  • pan seul → à la frame suivante.
  //  • nouveau trait → redessin immédiat.
  const renderedZoomRef       = useRef(1);
  const renderedPanRef        = useRef({ x: 80, y: 60 });
  const zoomSettleRef         = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevStrokeElementsRef = useRef(strokeElements);

  // Helper: clear CSS transform, re-render at current pan/zoom, update refs.
  const doFullRedraw = useCallback(() => {
    if (committedRafRef.current !== null) cancelAnimationFrame(committedRafRef.current);
    committedRafRef.current = requestAnimationFrame(() => {
      committedRafRef.current = null;
      const c = committedRef.current;
      if (!c) return;
      c.style.transform       = "";
      c.style.transformOrigin = "";
      redrawCommittedCanvas(c, strokeElementsRef.current, panRef.current, zoomRef.current, strokeCacheRef.current);
      renderedZoomRef.current = zoomRef.current;
      renderedPanRef.current  = { x: panRef.current.x, y: panRef.current.y };
      // Le trait validé est maintenant visible sur le calque validé : on peut
      // effacer sa version « live » sans clignotement.
      if (clearLiveOnCommitRef.current) {
        clearLiveOnCommitRef.current = false;
        if (!currentStroke.current) clearLive();
      }
    });
  }, [clearLive]);

  // Stroke-only effect: fires when strokeElements changes (not on pan/zoom).
  useLayoutEffect(() => {
    const strokesChanged = strokeElements !== prevStrokeElementsRef.current;
    prevStrokeElementsRef.current = strokeElements;
    if (strokesChanged) {
      if (zoomSettleRef.current) { clearTimeout(zoomSettleRef.current); zoomSettleRef.current = null; }
      doFullRedraw();
    }
  }, [strokeElements, doFullRedraw]);

  useEffect(() => () => {
    if (committedRafRef.current !== null) cancelAnimationFrame(committedRafRef.current);
    if (rafId.current !== null) cancelAnimationFrame(rafId.current);
    if (zoomSettleRef.current) clearTimeout(zoomSettleRef.current);
    if (shapeHoldTimerRef.current !== null) clearTimeout(shapeHoldTimerRef.current);
  }, []);

  // ── Curseur de survol (DOM direct, pas d'état React) ─────────────────────

  const hoverSizeRef = useRef<() => { d: number; eraser: boolean }>(() => ({ d: 0, eraser: false }));
  useEffect(() => {
    hoverSizeRef.current = () => {
      if (tool === "eraser") return { d: eraserRadius * 2, eraser: true };
      const b = brushFor(tool);
      return { d: Math.max(3, width * b.sizeFactor * zoomRef.current), eraser: false };
    };
  }, [tool, width, eraserRadius]);

  const hideHover = useCallback(() => {
    const h = hoverRef.current;
    if (h) h.style.display = "none";
  }, []);

  const showHover = useCallback((vx: number, vy: number) => {
    const h = hoverRef.current;
    if (!h || !activeRef.current) return;
    const { d, eraser } = hoverSizeRef.current();
    h.style.display = "block";
    h.style.width  = `${d}px`;
    h.style.height = `${d}px`;
    h.style.transform = `translate(${vx - d / 2}px, ${vy - d / 2}px)`;
    if (eraser) {
      h.style.backgroundColor = "transparent";
      h.style.border = "1.5px solid rgba(255,255,255,0.8)";
      h.style.boxShadow = "0 0 0 1px rgba(0,0,0,0.45)";
      h.style.opacity = "1";
    } else {
      h.style.backgroundColor = colorRef.current;
      h.style.border = "1px solid rgba(255,255,255,0.55)";
      h.style.boxShadow = "0 0 0 1px rgba(0,0,0,0.35)";
      h.style.opacity = String(Math.min(0.85, opacityRef.current ?? brushFor(toolRef.current).defaultOpacity));
    }
  }, []);

  useEffect(() => { if (!active) hideHover(); }, [active, hideHover]);

  // Imperative handle: parent calls notifyPanZoom() on every pan/zoom frame
  // (no React re-render — direct DOM mutation via ref).
  useImperativeHandle(ref, () => ({
    notifyPanZoom(pan: { x: number; y: number }, zoom: number) {
      panRef.current = pan;
      zoomRef.current = zoom;
      const z0 = renderedZoomRef.current;
      const p0 = renderedPanRef.current;
      const s  = zoom / z0;
      const tx = pan.x - p0.x * s;
      const ty = pan.y - p0.y * s;
      const canvas = committedRef.current;
      if (canvas) {
        canvas.style.transformOrigin = "0 0";
        canvas.style.transform = `matrix(${s},0,0,${s},${tx},${ty})`;
      }
      const zoomChanged = Math.abs(zoom - z0) > 1e-6;
      if (zoomChanged) {
        if (zoomSettleRef.current) clearTimeout(zoomSettleRef.current);
        zoomSettleRef.current = setTimeout(() => { zoomSettleRef.current = null; doFullRedraw(); }, 50);
      } else {
        doFullRedraw();
      }
      // Trait en cours pendant un pan/zoom aux doigts : il suit la planche.
      if (currentStroke.current) scheduleLiveRedraw();
    },
    isPenBusy() {
      return penDownRef.current || performance.now() - lastPenTimeRef.current < 400;
    },
  }), [doFullRedraw, scheduleLiveRedraw]);

  // ── Pointer event listeners ──────────────────────────────────────────────

  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;

    /** Convert client coords → moodboard canvas coords */
    const toCanvas = (clientX: number, clientY: number) => {
      const rect = vp.getBoundingClientRect();
      return {
        x: (clientX - rect.left  - panRef.current.x) / zoomRef.current,
        y: (clientY - rect.top   - panRef.current.y) / zoomRef.current,
      };
    };

    const decimals = () => {
      const k = zoomRef.current * (window.devicePixelRatio || 1);
      return k >= 8 ? 2 : 1;
    };

    const makePoint = (ev: PointerEvent, isMouse: boolean): StrokePoint => {
      const pos = toCanvas(ev.clientX, ev.clientY);
      const d = decimals();
      const pt: StrokePoint = {
        x: quantize(pos.x, d),
        y: quantize(pos.y, d),
        pressure: isMouse ? 0.5 : Math.round(Math.min(1, Math.max(0, ev.pressure)) * 100) / 100,
      };
      if (!isMouse && (ev.tiltX || ev.tiltY)) {
        pt.tiltX = Math.round(ev.tiltX);
        pt.tiltY = Math.round(ev.tiltY);
      }
      return pt;
    };

    const fireToggleEraser = () => {
      if (squeezeFiredRef.current) return;
      squeezeFiredRef.current = true;
      onToggleEraserRef.current();
      // Reset debounce after 600ms so rapid re-fires are treated as new events
      setTimeout(() => { squeezeFiredRef.current = false; }, 600);
    };

    const cancelHoldTimer = () => {
      if (shapeHoldTimerRef.current !== null) {
        clearTimeout(shapeHoldTimerRef.current);
        shapeHoldTimerRef.current = null;
      }
    };

    /** (Re)lance le minuteur « maintenir pour une forme nette ». */
    const armHoldTimer = () => {
      cancelHoldTimer();
      shapeHoldTimerRef.current = window.setTimeout(() => {
        shapeHoldTimerRef.current = null;
        const stroke = currentStroke.current;
        if (!stroke || stroke.points.length < 4) return;
        const detected = detectShape(stroke);
        if (!detected) return; // ambiguous — let user lift normally
        const shaped: Stroke = { ...stroke, points: detected.points, snapped: true };
        delete shaped.simPressure;
        currentStroke.current = null;
        predictedRef.current = [];
        snappedRef.current = true;
        strokeCacheRef.current.set(shaped.id, buildCachedStroke(shaped));
        clearLiveOnCommitRef.current = true;
        onStrokeAddRef.current(shaped);
      }, 600);
    };

    const eraseTo = (ev: PointerEvent) => {
      const pos = toCanvas(ev.clientX, ev.clientY);
      const radius = eraserRadiusRef.current / zoomRef.current;
      const last = lastErasePosRef.current;
      // Interpolation : un geste rapide ne « saute » pas de traits.
      if (last) {
        const dist = Math.hypot(pos.x - last.x, pos.y - last.y);
        const step = Math.max(radius * 0.6, 0.5);
        const n = Math.min(50, Math.floor(dist / step));
        for (let k = 1; k <= n; k++) {
          const t = k / (n + 1);
          onEraseAtRef.current(last.x + (pos.x - last.x) * t, last.y + (pos.y - last.y) * t, radius);
        }
      }
      onEraseAtRef.current(pos.x, pos.y, radius);
      lastErasePosRef.current = pos;
    };

    const onPointerDown = (e: PointerEvent) => {
      const isPen = e.pointerType === "pen";
      const isMouse = e.pointerType === "mouse";
      if (!isPen && !isMouse) return;
      lastPointerTypeRef.current = e.pointerType;
      const target = e.target as HTMLElement;

      // ── Toolbar interaction: pencil tap on toolbar buttons ──────────────
      // Browser click synthesis for pen events inside a touch-action:none viewport
      // can be unreliable on iPadOS Safari. We take over: preventDefault to suppress
      // the native click, store the target, and fire a synthetic click on pointerup.
      if (isPen && target.closest('[data-role="pencil-toolbar"]')) {
        // Curseurs (opacité, épaisseur) et sélecteurs : interaction native.
        if (target.closest("input, select, textarea")) return;
        penToolbarDownRef.current = target;
        e.preventDefault();
        return;
      }
      penToolbarDownRef.current = null;
      // Autres interfaces (barres, menus, panneaux) : comportement normal.
      if (target.closest(UI_SELECTOR)) return;

      // ── Apple Pencil Pro barrel / squeeze / double-tap button ────────────
      if (isPen && e.button >= 1) {
        e.preventDefault();
        fireToggleEraser();
        return;
      }
      // Souris : seul le bouton principal dessine.
      if (isMouse && e.button !== 0) return;

      if (!activeRef.current) return;
      if (activePointerRef.current) return; // un seul pointeur dessine à la fois
      e.preventDefault();
      e.stopPropagation();
      try { vp.setPointerCapture(e.pointerId); } catch { /* pointeur déjà relâché */ }
      activePointerRef.current = { id: e.pointerId, type: e.pointerType };
      hideHover();

      if (isPen) {
        penDownRef.current = true;
        lastPenTimeRef.current = performance.now();
        onPenStartRef.current?.();
      }

      if (toolRef.current === "eraser") {
        erasingRef.current = true;
        lastErasePosRef.current = null;
        eraseTo(e);
        return;
      }

      const first = makePoint(e, isMouse);
      // iPadOS envoie parfois pressure = 0 au pointerdown : l'ancien repli à
      // 0,5 produisait un « pâté » en début de trait. On attend le 1er
      // échantillon réel pour fixer la pression de départ.
      pendingFirstPressureRef.current = isPen && first.pressure === 0;
      if (pendingFirstPressureRef.current) first.pressure = 0.1;

      const stroke: Stroke = {
        id: makeId(),
        tool:  toolRef.current,
        color: colorRef.current,
        width: widthRef.current,
        points: [first],
      };
      const op = opacityRef.current;
      if (typeof op === "number" && op !== brushFor(toolRef.current).defaultOpacity) stroke.opacity = op;
      if (isMouse) stroke.simPressure = true;
      currentStroke.current = stroke;
      predictedRef.current = [];
      snappedRef.current = false;
      holdAnchorRef.current = { x: e.clientX, y: e.clientY };
      armHoldTimer();
      scheduleLiveRedraw();
    };

    const onPointerMove = (e: PointerEvent) => {
      const isPen = e.pointerType === "pen";
      const isMouse = e.pointerType === "mouse";
      if (!isPen && !isMouse) return;
      if (!activeRef.current) return;
      const ap = activePointerRef.current;

      // ── Survol (aucun pointeur actif) ──────────────────────────────────
      if (!ap) {
        const target = e.target as HTMLElement;
        if (target.closest(UI_SELECTOR)) { hideHover(); return; }
        // Apple Pencil Pro double-tap (hover + side button) : certains iPadOS
        // envoient pointermove avec pressure 0 et un bouton secondaire.
        if (isPen && e.pressure === 0 && e.buttons > 1) {
          e.preventDefault();
          fireToggleEraser();
          return;
        }
        if ((isPen && e.pressure === 0) || (isMouse && e.buttons === 0)) {
          const rect = vp.getBoundingClientRect();
          showHover(e.clientX - rect.left, e.clientY - rect.top);
        }
        return;
      }
      if (e.pointerId !== ap.id) return;
      e.preventDefault();
      if (isPen) lastPenTimeRef.current = performance.now();

      if (erasingRef.current) {
        eraseTo(e);
        return;
      }

      const stroke = currentStroke.current;
      if (!stroke) return;

      // getCoalescedEvents() : tous les échantillons depuis la dernière frame.
      const coalesced = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
      const evts = coalesced.length ? coalesced : [e];
      for (const ev of evts) {
        const pt = makePoint(ev, isMouse);
        if (pendingFirstPressureRef.current && pt.pressure > 0) {
          stroke.points[0].pressure = pt.pressure;
          pendingFirstPressureRef.current = false;
        }
        const last = stroke.points[stroke.points.length - 1];
        if (last.x === pt.x && last.y === pt.y) {
          // Point immobile : on garde la pression max, sauf au 1er point
          // (sinon la montée en pression à l'attaque ferait un « pâté »).
          if (stroke.points.length > 1 && pt.pressure > last.pressure) last.pressure = pt.pressure;
          continue;
        }
        stroke.points.push(pt);
      }

      // getPredictedEvents() : affichage anticipé (jamais stocké).
      const predicted = typeof e.getPredictedEvents === "function" ? e.getPredictedEvents() : [];
      predictedRef.current = predicted.length
        ? predicted.slice(0, 3).map((ev) => makePoint(ev, isMouse))
        : [];

      scheduleLiveRedraw();

      // Maintien immobile → forme nette (ligne, rectangle, ellipse).
      const anchor = holdAnchorRef.current;
      if (!anchor || Math.hypot(e.clientX - anchor.x, e.clientY - anchor.y) > 4) {
        holdAnchorRef.current = { x: e.clientX, y: e.clientY };
        armHoldTimer();
      }
    };

    const finishPointer = (e: PointerEvent, cancelled: boolean) => {
      const isPen = e.pointerType === "pen";
      if (e.pointerType !== "pen" && e.pointerType !== "mouse") return;

      // ── Toolbar tap: fire synthetic click on the button/label ────────────
      const toolbarDown = penToolbarDownRef.current;
      if (isPen && toolbarDown) {
        penToolbarDownRef.current = null;
        if (!cancelled && (e.target as HTMLElement).closest('[data-role="pencil-toolbar"]')) {
          const interactive = toolbarDown.closest("button, label, input") as HTMLElement | null;
          if (interactive) interactive.click();
        }
        return;
      }

      const ap = activePointerRef.current;
      if (!ap || ap.id !== e.pointerId) return;
      activePointerRef.current = null;
      if (isPen) {
        penDownRef.current = false;
        lastPenTimeRef.current = performance.now();
      }
      cancelHoldTimer();
      try { vp.releasePointerCapture(e.pointerId); } catch { /* déjà relâché */ }
      if (e.pointerType === "mouse") {
        // Le « click » qui suit un trait à la souris ne doit pas sélectionner
        // l'élément situé sous la fin du trait.
        const swallow = (ev: MouseEvent) => { ev.stopPropagation(); ev.preventDefault(); };
        window.addEventListener("click", swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 60);
      }

      if (erasingRef.current) {
        erasingRef.current = false;
        lastErasePosRef.current = null;
        // Eraser gesture ended — signal parent to push one history entry
        onEraseEndRef.current?.();
        return;
      }

      // Shape was already committed during the hold — pencil-up is a no-op
      if (snappedRef.current) {
        snappedRef.current = false;
        return;
      }

      const stroke = currentStroke.current;
      currentStroke.current = null;
      predictedRef.current = [];

      if (!stroke || stroke.points.length === 0 || (cancelled && stroke.points.length < 2)) {
        clearLive();
        return;
      }
      // Points quasi superposés supprimés (JSON plus léger, rendu identique).
      const finalStroke: Stroke = {
        ...stroke,
        points: dedupePoints(stroke.points, 0.3 / zoomRef.current),
      };
      // Le calque live garde le trait jusqu'au redessin du calque validé.
      strokeCacheRef.current.set(finalStroke.id, buildCachedStroke(finalStroke));
      clearLiveOnCommitRef.current = true;
      onStrokeAddRef.current(finalStroke);
    };

    const onPointerUp = (e: PointerEvent) => finishPointer(e, false);
    const onPointerCancel = (e: PointerEvent) => finishPointer(e, true);
    const onPointerLeave = () => hideHover();

    // ── Apple Pencil Pro squeeze → contextmenu (Safari 17.4+) ───────────────
    // Uniquement si le dernier pointeur était le stylet : un clic droit souris
    // garde son comportement normal.
    const onContextMenuPen = (e: Event) => {
      if (!activeRef.current || lastPointerTypeRef.current !== "pen") return;
      e.preventDefault();
      fireToggleEraser();
    };

    vp.addEventListener("pointerdown",  onPointerDown,  { passive: false });
    vp.addEventListener("pointermove",  onPointerMove,  { passive: false });
    vp.addEventListener("pointerup",    onPointerUp);
    vp.addEventListener("pointercancel", onPointerCancel);
    vp.addEventListener("pointerleave", onPointerLeave);
    vp.addEventListener("contextmenu",  onContextMenuPen);

    return () => {
      vp.removeEventListener("pointerdown",  onPointerDown);
      vp.removeEventListener("pointermove",  onPointerMove);
      vp.removeEventListener("pointerup",    onPointerUp);
      vp.removeEventListener("pointercancel", onPointerCancel);
      vp.removeEventListener("pointerleave", onPointerLeave);
      vp.removeEventListener("contextmenu",  onContextMenuPen);
    };
  }, [viewportRef, scheduleLiveRedraw, clearLive, hideHover, showHover]);

  return (
    <>
      {/* Committed strokes — z-index 40 keeps them above canvas elements
          (which are inside a transform-isolated stacking context at z≈0)
          but below all UI overlays that start at z-50. */}
      <canvas
        ref={committedRef}
        className="absolute inset-0 pointer-events-none"
        style={{ zIndex: 40 }}
      />
      {/* Live (in-progress) stroke */}
      <canvas
        ref={liveRef}
        className="absolute inset-0 pointer-events-none"
        style={{ zIndex: 41 }}
      />
      {/* Curseur de survol (stylet au-dessus de l'écran ou souris) */}
      <div
        ref={hoverRef}
        className="absolute left-0 top-0 pointer-events-none rounded-full"
        style={{ zIndex: 42, display: "none" }}
      />
    </>
  );
});
