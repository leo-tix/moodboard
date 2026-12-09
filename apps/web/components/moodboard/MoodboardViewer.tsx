"use client";

import { useState, useCallback, useRef, useEffect, useImperativeHandle, forwardRef } from "react";
import { X, MessageSquare, ImageOff } from "lucide-react";
import { getImageUrl, getThumbnailUrl } from "@/lib/storage/urls";
import type {
  CanvasElement,
  ImageElement,
  TextElement,
  ColorElement,
  StickyElement,
  StrokeElement,
  ShapeElement,
  LinearElement,
  AudioElement,
} from "@/lib/moodboard/types";
import { buildCachedStroke, drawCachedStroke } from "@/lib/moodboard/pencil";
import { AudioBlockCard } from "@/components/audio/AudioBlockCard";
import { CommentsLayer, type CommentsLayerHandle } from "@/components/moodboard/comments/CommentsLayer";
import { CommentsPanel } from "@/components/moodboard/comments/CommentsPanel";
import { useMoodboardComments } from "@/components/moodboard/comments/useComments";
import { useViewerLibraryMenu } from "@/components/moodboard/ViewerLibraryMenu";
import {
  computeFitView,
  isDoubleTap,
  useCanvasPageLock,
  DOUBLE_TAP_MS,
  type TapRecord,
} from "@/components/moodboard/mobile/useMobileCanvas";
import { ImageLightbox } from "@/components/moodboard/mobile/ImageLightbox";

interface Props {
  data: {
    id: string;
    title: string;
    canvasData: CanvasElement[];
    background: string;
  };
  /**
   * Commentaires épinglés. Absent → visionneuse strictement en lecture (l'état
   * d'origine). `shareToken` n'est renseigné que pour un invité arrivé par le
   * lien public : c'est ce qui l'autorise auprès de l'API. Un membre qui voit
   * la planche via un partage nominatif le laisse à null et s'authentifie par
   * sa session.
   */
  comments?: {
    shareToken: string | null;
    allowComments: boolean;
    /** Nom du membre connecté ; null → invité, il saisira le sien. */
    viewerName: string | null;
    isOwner: boolean;
  };
  /**
   * Visiteur connecté : peut-il avoir une bibliothèque ? Active le clic droit
   * « Ouvrir dans la bibliothèque » sur SES images (contrôlé côté serveur par
   * /api/library/owned). Absent/false → aucune requête, menu natif.
   */
  libraryAccess?: boolean;
}

// ── Constants ─────────────────────────────────────────────────────────────────

const GRID_PX = 24;
const ZOOM_MIN = 0.05;
const ZOOM_MAX = 5;

// Custom crosshair cursor — same visual as the editor so external users see a
// consistent, design-tool-like cursor on the canvas background.
const CURSOR_CROSSHAIR_CSS = (() => {
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20">',
    '<circle cx="10" cy="10" r="4.5" fill="none" stroke="rgba(0,0,0,0.5)" stroke-width="3"/>',
    '<circle cx="10" cy="10" r="1.5" fill="rgba(0,0,0,0.4)"/>',
    '<line x1="10" y1="1" x2="10" y2="5.5" stroke="rgba(0,0,0,0.5)" stroke-width="2.5"/>',
    '<line x1="10" y1="14.5" x2="10" y2="19" stroke="rgba(0,0,0,0.5)" stroke-width="2.5"/>',
    '<line x1="1" y1="10" x2="5.5" y2="10" stroke="rgba(0,0,0,0.5)" stroke-width="2.5"/>',
    '<line x1="14.5" y1="10" x2="19" y2="10" stroke="rgba(0,0,0,0.5)" stroke-width="2.5"/>',
    '<circle cx="10" cy="10" r="4.5" fill="none" stroke="white" stroke-width="1.4"/>',
    '<circle cx="10" cy="10" r="1.5" fill="white"/>',
    '<line x1="10" y1="1" x2="10" y2="5.5" stroke="white" stroke-width="1.2"/>',
    '<line x1="10" y1="14.5" x2="10" y2="19" stroke="white" stroke-width="1.2"/>',
    '<line x1="1" y1="10" x2="5.5" y2="10" stroke="white" stroke-width="1.2"/>',
    '<line x1="14.5" y1="10" x2="19" y2="10" stroke="white" stroke-width="1.2"/>',
    '</svg>',
  ].join('');
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 10 10, crosshair`;
})();

// ── Navigation guide content ──────────────────────────────────────────────────

const GUIDE_ROWS: [string, string][] = [
  ["1 doigt · Glisser", "Déplacer la vue"],
  ["2 doigts · Pincer", "Zoom avant / arrière"],
  ["2 doigts · Glisser", "Déplacer la vue"],
  ["Double-tap", "Zoom avant · tout afficher"],
  ["Tap sur une image", "Plein écran"],
  ["Molette / Trackpad", "Déplacer · Ctrl+molette = zoom"],
  ["F", "Tout afficher"],
];

// ── Navigation Guide ──────────────────────────────────────────────────────────

function NavigationGuide({ onClose }: { onClose: () => void }) {
  return (
    <div
      data-role="ui"
      className="absolute bottom-16 left-4 z-[200] w-72 max-w-[calc(100%-2rem)] bg-[var(--bg-elevated)]/96 backdrop-blur border border-[var(--border-default)] rounded-xl shadow-2xl overflow-hidden"
      onMouseDown={(e) => e.stopPropagation()}
    >
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-[var(--border-subtle)]">
        <div className="flex items-center gap-2">
          {/* Compass icon */}
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" className="text-[var(--accent,#a78bfa)]">
            <circle cx="7" cy="7" r="6" stroke="currentColor" strokeWidth="1.3"/>
            <path d="M7 4L8.5 7H5.5L7 4Z" fill="currentColor"/>
            <path d="M7 10L5.5 7H8.5L7 10Z" fill="currentColor" opacity="0.4"/>
          </svg>
          <span className="text-[11px] font-medium text-[var(--text-secondary)] tracking-wide uppercase">
            Navigation
          </span>
        </div>
        <button
          onClick={onClose}
          className="text-[var(--text-tertiary)] hover:text-[var(--text-primary)] transition-colors leading-none pointer-coarse:w-10 pointer-coarse:h-10 pointer-coarse:-mr-3 flex items-center justify-center"
          title="Fermer"
        >
          <X size={16} strokeWidth={2} />
        </button>
      </div>

      {/* Rows */}
      <div className="py-1">
        {GUIDE_ROWS.map(([kbd, desc], i) => (
          <div key={i} className="flex items-center justify-between px-4 py-1.5 gap-3">
            <span className="text-[11px] text-[var(--text-secondary)] flex-1 min-w-0">{desc}</span>
            <kbd className="flex-shrink-0 text-[10px] text-[var(--text-tertiary)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded px-1.5 py-0.5 font-mono whitespace-nowrap">
              {kbd}
            </kbd>
          </div>
        ))}
      </div>

      {/* Footer hint */}
      <div className="border-t border-[var(--border-subtle)] px-4 py-2 flex items-center justify-between">
        <span className="text-[10px] text-[var(--text-tertiary)]">Vue en lecture seule</span>
        <button
          onClick={onClose}
          className="text-[10px] pointer-coarse:text-xs pointer-coarse:min-h-10 pointer-coarse:px-2 pointer-coarse:-mr-2 text-[var(--accent,#a78bfa)] hover:opacity-80 transition-opacity"
        >
          Compris →
        </button>
      </div>
    </div>
  );
}

// ── Stroke canvas overlay ─────────────────────────────────────────────────────
// Renders all StrokeElements onto an offscreen canvas positioned over the
// viewport. Exposes an imperative notifyPanZoom() (same pattern as the
// editor's PencilLayer) so pan/zoom updates redraw directly without going
// through React state/props — avoids a full parent re-render per frame.

interface StrokeCanvasHandle {
  notifyPanZoom: (pan: { x: number; y: number }, zoom: number) => void;
}

const StrokeCanvas = forwardRef<StrokeCanvasHandle, { strokeElements: StrokeElement[] }>(
  function StrokeCanvas({ strokeElements }, ref) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const cacheRef  = useRef(new Map<string, ReturnType<typeof buildCachedStroke>>());
    const stateRef  = useRef({ pan: { x: 0, y: 0 }, zoom: 1 });

    const draw = useCallback(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      const dpr = window.devicePixelRatio || 1;
      const { pan, zoom } = stateRef.current;

      const sorted = [...strokeElements].sort((a, b) => a.zIndex - b.zIndex);
      for (const el of sorted) {
        const sid = el.stroke.id;
        if (!cacheRef.current.has(sid)) {
          cacheRef.current.set(sid, buildCachedStroke(el.stroke));
        }
        const cached = cacheRef.current.get(sid)!;

        const sx = el.originW > 0 ? el.w / el.originW : 1;
        const sy = el.originH > 0 ? el.h / el.originH : 1;
        const tx = el.x - el.originX * sx;
        const ty = el.y - el.originY * sy;

        ctx.save();
        ctx.globalAlpha = el.opacity ?? 1;
        ctx.setTransform(
          zoom * dpr * sx, 0,
          0, zoom * dpr * sy,
          (pan.x + tx * zoom) * dpr,
          (pan.y + ty * zoom) * dpr,
        );
        drawCachedStroke(ctx, cached);
        ctx.restore();
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }, [strokeElements]);

    useImperativeHandle(ref, () => ({
      notifyPanZoom: (pan, zoom) => {
        stateRef.current = { pan, zoom };
        draw();
      },
    }), [draw]);

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const parent = canvas.parentElement;
      if (!parent) return;

      const dpr = window.devicePixelRatio || 1;
      const resize = () => {
        const w = parent.clientWidth;
        const h = parent.clientHeight;
        canvas.width  = w * dpr;
        canvas.height = h * dpr;
        canvas.style.width  = `${w}px`;
        canvas.style.height = `${h}px`;
        draw();
      };

      const ro = new ResizeObserver(resize);
      ro.observe(parent);
      resize();

      return () => ro.disconnect();
    }, [draw]);

    return (
      <canvas
        ref={canvasRef}
        className="absolute inset-0 pointer-events-none"
        style={{ zIndex: 148 }}
      />
    );
  }
);

// ── Main component ─────────────────────────────────────────────────────────────

export function MoodboardViewer({ data, comments, libraryAccess }: Props) {
  const viewportRef      = useRef<HTMLDivElement>(null);
  const canvasWrapperRef = useRef<HTMLDivElement>(null);
  const strokeCanvasRef  = useRef<StrokeCanvasHandle>(null);
  const commentsLayerRef = useRef<CommentsLayerHandle>(null);

  // ── Commentaires épinglés ──
  // Le panneau n'existe que si la planche les a ouverts, ou s'il y en a déjà
  // (un fil reste lisible même après refermeture des retours).
  const commentsOn = !!comments;
  const commentsCtl = useMoodboardComments({
    moodboardId: data.id,
    shareToken: comments?.shareToken ?? null,
    enabled: commentsOn,
  });
  const [showComments, setShowComments] = useState(false);
  const [placingComment, setPlacingComment] = useState(false);
  const [pendingPin, setPendingPin] = useState<{ x: number; y: number } | null>(null);
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  // Copie de l'état d'épinglage pour les gestionnaires tactiles natifs, montés
  // une seule fois (ils ne doivent pas capturer une valeur périmée).
  const placingCommentRef = useRef(false);
  useEffect(() => { placingCommentRef.current = placingComment; }, [placingComment]);
  const openThreadCount = commentsCtl.threads.filter((t) => !t.resolved).length;
  // Les pastilles restent visibles panneau fermé : elles signalent qu'il y a
  // des retours, et un clic ouvre le fil correspondant.
  const showPins = commentsOn && (showComments || commentsCtl.threads.length > 0);

  // ── Display-only state — updated at interaction "settle", never mid-gesture.
  // Pan/zoom themselves live in refs and are applied straight to the DOM
  // (see applyViewTransform) so dragging/pinching never triggers a React
  // re-render of the element tree — this is what makes the editor feel fluid
  // and was missing here, causing the read-only share view to lag.
  const [displayZoom, setDisplayZoom] = useState(1);
  const [cursor, setCursor] = useState("default");
  const [showGuide, setShowGuide] = useState(true);
  const [isTouchDevice, setIsTouchDevice] = useState(false);
  const [vpSize, setVpSize] = useState({ w: 0, h: 0 });

  // Off-screen culling map — only images are tracked (text/color/etc. are
  // cheap divs). Diffed: setState only fires when a value actually flips.
  const visMapRef = useRef<Record<string, boolean>>({});
  const [visMap, setVisMap] = useState<Record<string, boolean>>({});

  // ── Stable refs (event handlers must not capture stale state) ──
  const panRef  = useRef({ x: 80, y: 60 });
  const zoomRef = useRef(1);
  const isSpaceDown   = useRef(false);
  const isPanningRef  = useRef(false);
  const panStart      = useRef({ x: 0, y: 0 });
  const panOrigin     = useRef({ x: 0, y: 0 });

  // ── Smooth zoom (identical rAF lerp system as the editor) ──
  const zoomTargetRef = useRef(1);
  const panTargetRef  = useRef<{ x: number; y: number }>({ x: 80, y: 60 });
  const zoomRafRef    = useRef<number | null>(null);
  const zoomStepFnRef = useRef<() => void>(() => {});

  // Track viewport size for off-screen culling below (same PAD-margin
  // visibility check the editor uses to avoid requesting/decoding images
  // that aren't on screen).
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const ro = new ResizeObserver(() => {
      setVpSize({ w: vp.clientWidth, h: vp.clientHeight });
    });
    ro.observe(vp);
    setVpSize({ w: vp.clientWidth, h: vp.clientHeight });
    return () => ro.disconnect();
  }, []);

  // ── Direct-DOM transform application (no React re-render) ──
  // Mirrors the editor's applyViewTransform: mutates the canvas wrapper's
  // CSS transform and the grid background via refs, and only touches React
  // state for the (diffed) visibility map — the actual pan/zoom values never
  // flow through setState during interaction.
  const applyViewTransform = useCallback((px: number, py: number, z: number) => {
    if (canvasWrapperRef.current) {
      canvasWrapperRef.current.style.transform = `translate(${px}px, ${py}px) scale(${z})`;
    }
    const vp = viewportRef.current;
    if (vp) {
      const gridSize = GRID_PX * z;
      vp.style.backgroundSize     = `${gridSize}px ${gridSize}px`;
      vp.style.backgroundPosition = `${px % gridSize}px ${py % gridSize}px`;
    }
    strokeCanvasRef.current?.notifyPanZoom({ x: px, y: py }, z);
    commentsLayerRef.current?.notifyPanZoom({ x: px, y: py }, z);

    if (vp) {
      const vpW = vp.clientWidth;
      const vpH = vp.clientHeight;
      const PAD = 120;
      const newMap: Record<string, boolean> = {};
      let changed = false;
      for (const el of data.canvasData) {
        if (el.type !== "image") continue;
        const sx  = px + el.x * z;
        const sy  = py + el.y * z;
        const vis = sx + el.w * z > -PAD && sx < vpW + PAD && sy + el.h * z > -PAD && sy < vpH + PAD;
        newMap[el.id] = vis;
        if (visMapRef.current[el.id] !== vis) changed = true;
      }
      if (changed) { visMapRef.current = newMap; setVisMap({ ...newMap }); }
    }
  }, [data.canvasData]);

  // Re-assigned every render so rAF always calls the latest version.
  zoomStepFnRef.current = () => {
    const L  = 0.22;
    const tz = zoomTargetRef.current;
    const tp = panTargetRef.current;
    const cz = zoomRef.current;
    const cp = panRef.current;
    const nz  = cz + (tz - cz) * L;
    const npx = cp.x + (tp.x - cp.x) * L;
    const npy = cp.y + (tp.y - cp.y) * L;
    const done = Math.abs(nz - tz) < 0.0008 && Math.abs(npx - tp.x) < 0.2 && Math.abs(npy - tp.y) < 0.2;
    const fz  = done ? tz : nz;
    const fpx = done ? tp.x : npx;
    const fpy = done ? tp.y : npy;
    zoomRef.current = fz;
    panRef.current  = { x: fpx, y: fpy };
    applyViewTransform(fpx, fpy, fz);
    if (done) setDisplayZoom(fz); // settle: sync display-only state (toolbar %, LOD)
    zoomRafRef.current = done ? null : requestAnimationFrame(() => zoomStepFnRef.current());
  };

  const kickZoomAnimation = useCallback(() => {
    if (zoomRafRef.current === null) {
      zoomRafRef.current = requestAnimationFrame(() => zoomStepFnRef.current());
    }
  }, []);

  const applyZoom = useCallback((newZoom: number, pivotX: number, pivotY: number) => {
    const cz = zoomRef.current;
    const cp = panRef.current;
    const clamped = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, newZoom));
    const canvasX = (pivotX - cp.x) / cz;
    const canvasY = (pivotY - cp.y) / cz;
    zoomTargetRef.current = clamped;
    panTargetRef.current  = { x: pivotX - canvasX * clamped, y: pivotY - canvasY * clamped };
    kickZoomAnimation();
  }, [kickZoomAnimation]);

  // Cadrage « tout afficher » : marge adaptée à l'écran (téléphone compris) et
  // jamais au-delà de 100 % (une planche presque vide ne s'ouvre pas à 500 %).
  const computeFit = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp) return null;
    const { width, height } = vp.getBoundingClientRect();
    return computeFitView(data.canvasData, width, height, { zoomMin: ZOOM_MIN, zoomMax: 1 });
  }, [data.canvasData]);

  const zoomToFit = useCallback(() => {
    const fit = computeFit();
    if (!fit) return;
    zoomTargetRef.current = fit.zoom;
    panTargetRef.current  = fit.pan;
    kickZoomAnimation();
  }, [computeFit, kickZoomAnimation]);

  // ── Plein écran d'une image (tap sur une image) ──
  const [lightbox, setLightbox] = useState<ImageElement | null>(null);
  const closeLightbox = useCallback(() => setLightbox(null), []);
  // Appelés par les gestionnaires tactiles natifs (montés une fois) : refs.
  const doubleTapZoomRef = useRef<(vx: number, vy: number) => void>(() => {});
  const openImageAtRef   = useRef<(vx: number, vy: number) => void>(() => {});
  useEffect(() => {
    // Double-tap : zoom ×2 sous le doigt, ou retour au cadrage global si l'on
    // est déjà nettement plus zoomé que lui.
    doubleTapZoomRef.current = (vx, vy) => {
      const fit = computeFit();
      if (fit && zoomRef.current > fit.zoom * 1.25) zoomToFit();
      else applyZoom(Math.max(zoomRef.current * 2, (fit?.zoom ?? 0.5) * 2), vx, vy);
    };
    // Tap simple : l'image la plus haute sous le doigt passe en plein écran
    // (un mémo posé dessus la masque, comme à l'écran).
    openImageAtRef.current = (vx, vy) => {
      const cx = (vx - panRef.current.x) / zoomRef.current;
      const cy = (vy - panRef.current.y) / zoomRef.current;
      const z = (el: CanvasElement) => (el.type === "sticky" ? el.zIndex + 100000 : el.zIndex);
      const top = data.canvasData
        .filter((el) => el.type !== "stroke" && cx >= el.x && cx <= el.x + el.w && cy >= el.y && cy <= el.y + el.h)
        .sort((a, b) => z(b) - z(a))[0];
      if (top?.type === "image") setLightbox(top as ImageElement);
    };
  }, [computeFit, zoomToFit, applyZoom, data.canvasData]);

  // ── Cancel rAF on unmount ──
  useEffect(() => {
    return () => { if (zoomRafRef.current !== null) cancelAnimationFrame(zoomRafRef.current); };
  }, []);

  // ── Touch device detection ──
  useEffect(() => {
    setIsTouchDevice(navigator.maxTouchPoints > 1);
  }, []);

  // ── Block native HTML5 drag on images (prevents freeze) ──
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const prevent = (e: DragEvent) => e.preventDefault();
    vp.addEventListener("dragstart", prevent, true);
    return () => vp.removeEventListener("dragstart", prevent, true);
  }, []);

  // ── Auto zoom-to-fit on mount ──
  const didFitRef = useRef(false);
  useEffect(() => {
    if (didFitRef.current) return;
    didFitRef.current = true;
    // Wait one tick so getBoundingClientRect() returns actual dimensions.
    // Cadrage immédiat (pas d'animation depuis 100 %) : sur téléphone la
    // planche apparaît directement en entier.
    const t = setTimeout(() => {
      const fit = computeFit();
      if (!fit) return;
      zoomRef.current = fit.zoom;
      panRef.current = { ...fit.pan };
      zoomTargetRef.current = fit.zoom;
      panTargetRef.current = { ...fit.pan };
      applyViewTransform(fit.pan.x, fit.pan.y, fit.zoom);
      setDisplayZoom(fit.zoom);
    }, 60);
    return () => clearTimeout(t);
  }, [computeFit, applyViewTransform]);

  // Page figée pendant la consultation : pas de zoom auto iOS sur les champs
  // de commentaire, pas de rebond / rafraîchissement au glisser.
  useCanvasPageLock();

  // ── Wheel handler (must be non-passive to call preventDefault) ──
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = viewport.getBoundingClientRect();
      const px   = e.clientX - rect.left;
      const py   = e.clientY - rect.top;

      if (e.ctrlKey || e.metaKey) {
        // Pinch-to-zoom (trackpad) or Ctrl+scroll (mouse wheel)
        const factor   = e.deltaY > 0 ? 0.92 : 1.08;
        const newTarget = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoomTargetRef.current * factor));
        const cz = zoomRef.current;
        const cp = panRef.current;
        const canvasX  = (px - cp.x) / cz;
        const canvasY  = (py - cp.y) / cz;
        zoomTargetRef.current = newTarget;
        panTargetRef.current  = { x: px - canvasX * newTarget, y: py - canvasY * newTarget };
        kickZoomAnimation();
      } else {
        // Scroll → pan (direct, no lerp for trackpad responsiveness)
        const np = { x: panRef.current.x - e.deltaX, y: panRef.current.y - e.deltaY };
        panTargetRef.current = np;
        panRef.current = np;
        applyViewTransform(np.x, np.y, zoomRef.current);
      }
    };

    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", onWheel);
  }, [kickZoomAnimation, applyViewTransform]);

  // ── Touch gestures (iPad / iPhone) ──
  // Viewer is read-only: every 1-finger drag pans, 2-finger pinch zooms + translates.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    const touchPanRef   = { current: null as { startX: number; startY: number; originX: number; originY: number } | null };
    const pinchRef      = { current: null as { startDist: number; startZoom: number; startMidViewX: number; startMidViewY: number; originPanX: number; originPanY: number } | null };
    // Geste multi-doigts en cours : dès qu'un 2e doigt s'est posé, le relâcher
    // final ne doit pas être lu comme un tap. Remis à zéro quand plus aucun
    // doigt ne touche l'écran.
    const multiTouchRef = { current: false };
    // Point de départ du tap à un doigt + a-t-il bougé au-delà du seuil ?
    const tapRef        = { current: null as { x: number; y: number; moved: boolean } | null };
    const TAP_SLOP = 8;
    // Double-tap vs tap simple (plein écran d'image) : le tap simple attend
    // DOUBLE_TAP_MS pour s'assurer qu'aucun second tap ne suit.
    const lastTapRef    = { current: null as TapRecord | null };
    let singleTapTimer: ReturnType<typeof setTimeout> | null = null;

    const onTouchStart = (e: TouchEvent) => {
      // Un nouveau contact annule le plein écran en attente (2ᵉ tap d'un
      // double-tap, ou début d'un glisser).
      if (singleTapTimer) { clearTimeout(singleTapTimer); singleTapTimer = null; }
      // Les contrôles (zoom, commentaires, guide, pastilles…) vivent dans le
      // viewport : sans cette sortie, le preventDefault ci-dessous annulerait
      // le clic synthétique et les rendrait intapables.
      const target = e.target as Element | null;
      if (
        e.touches.length === 1 &&
        target?.closest?.('button, a, input, textarea, select, [contenteditable="true"], [data-role="ui"]')
      ) {
        return;
      }
      if (e.touches.length >= 2) multiTouchRef.current = true;
      if (e.touches.length === 2) {
        tapRef.current = null;
        e.preventDefault();
        touchPanRef.current = null;
        const t0 = e.touches[0], t1 = e.touches[1];
        const dx = t0.clientX - t1.clientX, dy = t0.clientY - t1.clientY;
        const rect = viewport.getBoundingClientRect();
        pinchRef.current = {
          startDist    : Math.sqrt(dx * dx + dy * dy),
          startZoom    : zoomRef.current,
          startMidViewX: (t0.clientX + t1.clientX) / 2 - rect.left,
          startMidViewY: (t0.clientY + t1.clientY) / 2 - rect.top,
          originPanX   : panRef.current.x,
          originPanY   : panRef.current.y,
        };
        return;
      }
      if (e.touches.length === 1) {
        e.preventDefault();
        pinchRef.current = null;
        const touch = e.touches[0];
        tapRef.current = multiTouchRef.current ? null : { x: touch.clientX, y: touch.clientY, moved: false };
        touchPanRef.current = {
          startX : touch.clientX,
          startY : touch.clientY,
          originX: panRef.current.x,
          originY: panRef.current.y,
        };
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && pinchRef.current) {
        e.preventDefault();
        const p  = pinchRef.current;
        const t0 = e.touches[0], t1 = e.touches[1];
        const dx = t0.clientX - t1.clientX, dy = t0.clientY - t1.clientY;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const rect = viewport.getBoundingClientRect();
        const curMidX = (t0.clientX + t1.clientX) / 2 - rect.left;
        const curMidY = (t0.clientY + t1.clientY) / 2 - rect.top;

        const newZoom  = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, p.startZoom * (dist / p.startDist)));
        const canvasMidX = (p.startMidViewX - p.originPanX) / p.startZoom;
        const canvasMidY = (p.startMidViewY - p.originPanY) / p.startZoom;
        const newPanX = curMidX - canvasMidX * newZoom;
        const newPanY = curMidY - canvasMidY * newZoom;

        zoomRef.current       = newZoom;
        panRef.current        = { x: newPanX, y: newPanY };
        zoomTargetRef.current  = newZoom;
        panTargetRef.current   = { x: newPanX, y: newPanY };
        applyViewTransform(newPanX, newPanY, newZoom);
        return;
      }
      if (e.touches.length === 1 && touchPanRef.current) {
        e.preventDefault();
        const touch = e.touches[0];
        const p  = touchPanRef.current;
        const tap = tapRef.current;
        if (tap && !tap.moved && Math.hypot(touch.clientX - tap.x, touch.clientY - tap.y) > TAP_SLOP) {
          tap.moved = true;
        }
        const np = { x: p.originX + (touch.clientX - p.startX), y: p.originY + (touch.clientY - p.startY) };
        panRef.current       = np;
        panTargetRef.current  = np;
        applyViewTransform(np.x, np.y, zoomRef.current);
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      const tap = tapRef.current;
      // Tap franc (un seul doigt, pas de déplacement, jamais de pincement) en
      // mode épinglage : pose l'ancre du commentaire, comme le clic souris.
      if (
        e.type === "touchend" &&
        e.touches.length === 0 &&
        tap && !tap.moved && !multiTouchRef.current &&
        placingCommentRef.current
      ) {
        const rect = viewport.getBoundingClientRect();
        setPendingPin({
          x: (tap.x - rect.left - panRef.current.x) / zoomRef.current,
          y: (tap.y - rect.top - panRef.current.y) / zoomRef.current,
        });
        setPlacingComment(false);
        setSelectedThreadId(null);
      } else if (
        e.type === "touchend" &&
        e.touches.length === 0 &&
        tap && !tap.moved && !multiTouchRef.current
      ) {
        const rect = viewport.getBoundingClientRect();
        const rec: TapRecord = { t: Date.now(), x: tap.x, y: tap.y, id: null };
        if (isDoubleTap(lastTapRef.current, rec)) {
          lastTapRef.current = null;
          if (singleTapTimer) { clearTimeout(singleTapTimer); singleTapTimer = null; }
          doubleTapZoomRef.current(rec.x - rect.left, rec.y - rect.top);
        } else {
          lastTapRef.current = rec;
          if (singleTapTimer) clearTimeout(singleTapTimer);
          singleTapTimer = setTimeout(() => {
            singleTapTimer = null;
            openImageAtRef.current(rec.x - rect.left, rec.y - rect.top);
          }, DOUBLE_TAP_MS);
        }
      } else if (e.touches.length === 0 && (tap?.moved || multiTouchRef.current)) {
        lastTapRef.current = null;
      }
      tapRef.current = null;
      touchPanRef.current = null;
      pinchRef.current = null;
      if (e.touches.length === 0) multiTouchRef.current = false;
      setDisplayZoom(zoomRef.current); // settle: sync toolbar % / LOD after a pinch
    };

    viewport.addEventListener("touchstart",  onTouchStart,  { passive: false });
    viewport.addEventListener("touchmove",   onTouchMove,   { passive: false });
    viewport.addEventListener("touchend",    onTouchEnd);
    viewport.addEventListener("touchcancel", onTouchEnd);
    return () => {
      if (singleTapTimer) clearTimeout(singleTapTimer);
      viewport.removeEventListener("touchstart",  onTouchStart);
      viewport.removeEventListener("touchmove",   onTouchMove);
      viewport.removeEventListener("touchend",    onTouchEnd);
      viewport.removeEventListener("touchcancel", onTouchEnd);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applyViewTransform]);

  // ── Keyboard shortcuts ──
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const inInput = (e.target as HTMLElement).tagName === "INPUT"
        || (e.target as HTMLElement).tagName === "TEXTAREA"
        || (e.target as HTMLElement).isContentEditable;
      if (inInput) return;

      // Space → grab mode
      if (e.code === "Space") {
        e.preventDefault();
        isSpaceDown.current = true;
        if (!isPanningRef.current) setCursor("grab");
        return;
      }

      // F → zoom to fit
      if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        zoomToFit();
        return;
      }

      // Arrow keys → pan
      if (e.key.startsWith("Arrow")) {
        e.preventDefault();
        const step = e.shiftKey ? 120 : 30;
        const dx = e.key === "ArrowLeft" ? step : e.key === "ArrowRight" ? -step : 0;
        const dy = e.key === "ArrowUp"   ? step : e.key === "ArrowDown"  ? -step : 0;
        const np = { x: panRef.current.x + dx, y: panRef.current.y + dy };
        panTargetRef.current = np;
        panRef.current = np;
        applyViewTransform(np.x, np.y, zoomRef.current);
        return;
      }

      // Escape → annule l'épinglage en cours, sinon ferme le guide
      if (e.key === "Escape") {
        if (placingComment || pendingPin) {
          setPlacingComment(false);
          setPendingPin(null);
          return;
        }
        setShowGuide(false);
        return;
      }

      // +/= → zoom in; - → zoom out (without Ctrl, for convenience)
      if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        const vp = viewportRef.current;
        if (!vp) return;
        const r = vp.getBoundingClientRect();
        applyZoom(zoomTargetRef.current * 1.25, r.width / 2, r.height / 2);
        return;
      }
      if (e.key === "-") {
        e.preventDefault();
        const vp = viewportRef.current;
        if (!vp) return;
        const r = vp.getBoundingClientRect();
        applyZoom(zoomTargetRef.current * 0.8, r.width / 2, r.height / 2);
        return;
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        isSpaceDown.current = false;
        if (!isPanningRef.current) setCursor("default");
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [zoomToFit, applyZoom, applyViewTransform, placingComment, pendingPin]);

  // ── Viewport pan (left-click drag = pan, middle-click = pan) ──
  // In read-only view every click-drag pans — there is no selection / rubber-band.
  const handleViewportMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.button !== 1) return;
    e.preventDefault();

    // Mode « épingler » : le clic pose l'ancre du futur commentaire au lieu de
    // déplacer la vue. Les coordonnées sont converties en unités canvas, comme
    // pour un élément — la pastille reste donc collée au contenu.
    if (placingComment && e.button === 0) {
      const vp = viewportRef.current;
      if (vp) {
        const rect = vp.getBoundingClientRect();
        setPendingPin({
          x: (e.clientX - rect.left - panRef.current.x) / zoomRef.current,
          y: (e.clientY - rect.top - panRef.current.y) / zoomRef.current,
        });
        setPlacingComment(false);
        setSelectedThreadId(null);
      }
      return;
    }

    isPanningRef.current = true;
    panStart.current  = { x: e.clientX, y: e.clientY };
    panOrigin.current = { ...panRef.current };
    setCursor("grabbing");

    const onMove = (ev: MouseEvent) => {
      if (!isPanningRef.current) return;
      const np = {
        x: panOrigin.current.x + (ev.clientX - panStart.current.x),
        y: panOrigin.current.y + (ev.clientY - panStart.current.y),
      };
      panTargetRef.current = np;
      panRef.current = np;
      applyViewTransform(np.x, np.y, zoomRef.current);
    };
    const onUp = () => {
      isPanningRef.current = false;
      setCursor(isSpaceDown.current ? "grab" : "default");
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  }, [applyViewTransform, placingComment]);

  /** Recentre la vue sur une ancre de commentaire (bouton « cible » du panneau). */
  const focusPin = useCallback((x: number, y: number) => {
    const vp = viewportRef.current;
    if (!vp) return;
    const { width, height } = vp.getBoundingClientRect();
    const z = zoomTargetRef.current;
    panTargetRef.current = { x: width / 2 - x * z, y: height / 2 - y * z };
    kickZoomAnimation();
  }, [kickZoomAnimation]);

  // ── Grid style (initial paint only — pan/zoom-driven updates go through
  // applyViewTransform directly on the DOM, not through this React style) ──
  const gridStyle: React.CSSProperties = {
    backgroundColor: data.background,
    backgroundImage: `radial-gradient(circle, rgba(128,128,148,0.18) 1px, transparent 1px)`,
    backgroundSize: `${GRID_PX * zoomRef.current}px ${GRID_PX * zoomRef.current}px`,
    backgroundPosition: `${panRef.current.x % (GRID_PX * zoomRef.current)}px ${panRef.current.y % (GRID_PX * zoomRef.current)}px`,
    cursor: placingComment ? "copy" : cursor === "default" ? CURSOR_CROSSHAIR_CSS : cursor,
  };

  // Clic droit « Ouvrir dans la bibliothèque » — visiteur connecté et
  // propriétaire de l'image uniquement (voir ViewerLibraryMenu).
  const libraryMenu = useViewerLibraryMenu({
    elements: data.canvasData,
    enabled: !!libraryAccess,
    viewportRef,
    panRef,
    zoomRef,
  });

  return (
    <div className="flex flex-col h-dvh overflow-hidden bg-[var(--bg-base)]">

      {/* ── Top bar ── */}
      <div className="flex-shrink-0 h-11 pointer-coarse:h-12 border-b border-[var(--border-subtle)] flex items-center gap-2 sm:gap-3 px-3 sm:px-4 select-none">
        <p className="flex-1 min-w-0 text-sm font-medium text-[var(--text-primary)] truncate">
          {data.title}
        </p>
        {/* Badge texte au-dessus de sm ; sous sm, le titre a besoin de la place. */}
        <span className="hidden sm:inline flex-shrink-0 text-[10px] text-[var(--text-tertiary)] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-2 py-0.5 rounded">
          Lecture seule
        </span>
        {/* Commentaires — bouton présent dès que la planche en porte, même si
            les retours ont été refermés depuis (les fils restent lisibles). */}
        {commentsOn && (commentsCtl.canWrite || commentsCtl.threads.length > 0) && (
          <button
            onClick={() => setShowComments((v) => !v)}
            title="Commentaires"
            aria-label="Commentaires"
            className={`flex-shrink-0 flex items-center justify-center gap-1.5 px-2 py-1 pointer-coarse:min-h-10 pointer-coarse:min-w-10 rounded border text-[11px] transition-colors ${
              showComments
                ? "bg-[var(--accent,#a78bfa)]/15 border-[var(--accent,#a78bfa)]/40 text-[var(--accent,#a78bfa)]"
                : "border-[var(--border-subtle)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:border-[var(--border-default)]"
            }`}
          >
            <MessageSquare size={12} strokeWidth={2} className="pointer-coarse:w-4 pointer-coarse:h-4" />
            <span className="hidden sm:inline">Commentaires</span>
            {openThreadCount > 0 && (
              <span className="min-w-[15px] h-[15px] px-1 rounded-full bg-[var(--accent,#a78bfa)] text-[#1a1a1a] text-[9px] font-bold flex items-center justify-center tabular-nums">
                {openThreadCount}
              </span>
            )}
          </button>
        )}

        {/* Guide toggle */}
        <button
          onClick={() => setShowGuide((v) => !v)}
          title="Raccourcis de navigation"
          aria-label="Raccourcis de navigation"
          className={`flex-shrink-0 w-6 h-6 pointer-coarse:w-10 pointer-coarse:h-10 pointer-coarse:text-sm rounded-full border flex items-center justify-center text-[11px] font-semibold transition-colors ${
            showGuide
              ? "bg-[var(--accent,#a78bfa)]/15 border-[var(--accent,#a78bfa)]/40 text-[var(--accent,#a78bfa)]"
              : "border-[var(--border-subtle)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:border-[var(--border-default)]"
          }`}
        >
          ?
        </button>
      </div>

      {/* ── Corps : canvas + panneau de commentaires ── */}
      <div className="flex-1 flex overflow-hidden">

      {/* ── Canvas viewport ── */}
      <div
        ref={viewportRef}
        className="flex-1 relative overflow-hidden"
        // isolation : même raison que dans l'éditeur — les calques du canvas
        // restent empilés entre eux et jamais au-dessus du reste de la page.
        style={{ ...gridStyle, touchAction: "none", isolation: "isolate", WebkitTouchCallout: "none", overscrollBehavior: "none" }}
        onMouseDown={handleViewportMouseDown}
        onContextMenu={libraryMenu.onContextMenu}
      >
        {libraryMenu.menuNode}
        {/* Canvas world (transformed directly via ref — see applyViewTransform) */}
        <div
          ref={canvasWrapperRef}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            transform: `translate(${panRef.current.x}px, ${panRef.current.y}px) scale(${zoomRef.current})`,
            transformOrigin: "0 0",
            width: 0,
            height: 0,
          }}
        >
          {data.canvasData
            .filter((el) => el.type !== "stroke")
            .map((el) => (
              <div
                key={el.id}
                // Lecture seule sauf pour l'audio : play/pause + seek sur la
                // waveform doivent rester cliquables (contrairement aux
                // autres types, purement visuels dans le viewer).
                className={el.type === "audio" ? "absolute pointer-events-auto" : "absolute pointer-events-none"}
                style={{
                  left:    el.x,
                  top:     el.y,
                  width:   el.w,
                  height:  el.h,
                  // Sticky notes always render above images/colors/text (purely visual).
                  zIndex:  el.type === "sticky" ? el.zIndex + 100000 : el.zIndex,
                  opacity: el.opacity ?? 1,
                }}
              >
                <ViewerElement
                  element={el}
                  zoom={displayZoom}
                  isVisible={el.type === "image" ? (visMap[el.id] ?? true) : true}
                />
              </div>
            ))}
        </div>

        {/* Stroke canvas overlay — pencil drawings, redrawn imperatively via ref */}
        {data.canvasData.some((el) => el.type === "stroke") && (
          <StrokeCanvas
            ref={strokeCanvasRef}
            strokeElements={data.canvasData.filter((el) => el.type === "stroke") as StrokeElement[]}
          />
        )}

        {/* Space-hold hint — hidden on touch (no keyboard). z-[200]: must sit
            above StrokeCanvas (zIndex 148), otherwise hand-drawn strokes
            paint over this UI. */}
        {cursor === "grab" && !isTouchDevice && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 z-[200] pointer-events-none text-[11px] text-[var(--text-tertiary)] bg-[var(--bg-elevated)]/80 px-2 py-1 rounded">
            Espace + glisser pour déplacer
          </div>
        )}

        {/* Navigation guide (auto-open for external users) */}
        {showGuide && <NavigationGuide onClose={() => setShowGuide(false)} />}

        {/* Zoom controls (bottom-right, matching editor style) */}
        <div
          data-role="ui"
          className="absolute z-[200] flex items-center gap-1 bg-[var(--bg-elevated)]/90 backdrop-blur border border-[var(--border-default)] rounded-lg px-2 py-1 shadow select-none"
          // Marge de sécurité : barre d'accueil iOS / encoche en paysage.
          style={{
            bottom: "calc(env(safe-area-inset-bottom) + 1rem)",
            right: "calc(env(safe-area-inset-right) + 1rem)",
          }}
        >
          <button
            onClick={() => {
              const vp = viewportRef.current;
              if (!vp) return;
              const r = vp.getBoundingClientRect();
              applyZoom(zoomTargetRef.current * 0.8, r.width / 2, r.height / 2);
            }}
            className={`${isTouchDevice ? "w-10 h-10 text-lg" : "w-5 h-5 text-sm"} text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center`}
            title="Zoom arrière (−)"
          >
            −
          </button>
          <span className="text-[11px] text-[var(--text-tertiary)] w-10 text-center">
            {Math.round(displayZoom * 100)}%
          </span>
          <button
            onClick={() => {
              const vp = viewportRef.current;
              if (!vp) return;
              const r = vp.getBoundingClientRect();
              applyZoom(zoomTargetRef.current * 1.25, r.width / 2, r.height / 2);
            }}
            className={`${isTouchDevice ? "w-10 h-10 text-lg" : "w-5 h-5 text-sm"} text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center`}
            title="Zoom avant (+)"
          >
            +
          </button>
          <button
            onClick={zoomToFit}
            className={`${isTouchDevice ? "h-10 px-3 text-sm" : "text-[10px] px-1"} text-[var(--text-tertiary)] hover:text-[var(--text-primary)] transition-colors`}
            title="Tout afficher (F)"
          >
            Tout afficher
          </button>
        </div>

        {/* Pastilles de commentaires — hors du conteneur transformé pour
            garder une taille d'écran constante (voir CommentsLayer). */}
        {showPins && (
          <CommentsLayer
            ref={commentsLayerRef}
            threads={commentsCtl.threads}
            selectedId={selectedThreadId}
            onSelect={(id) => { setSelectedThreadId(id); setShowComments(true); }}
            pendingPin={pendingPin}
            getView={() => ({ pan: panRef.current, zoom: zoomRef.current })}
          />
        )}

        {/* Rappel du mode épinglage */}
        {placingComment && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 z-[200] pointer-events-none text-[11px] text-[#1a1a1a] bg-[var(--accent,#a78bfa)] px-2.5 py-1 rounded shadow">
            Clique à l&apos;endroit à commenter — Échap pour annuler
          </div>
        )}
      </div>

      {commentsOn && showComments && (
        <CommentsPanel
          controller={commentsCtl}
          viewerName={comments!.viewerName}
          isOwner={comments!.isOwner}
          selectedId={selectedThreadId}
          onSelect={setSelectedThreadId}
          pendingPin={pendingPin}
          onCancelPending={() => setPendingPin(null)}
          placing={placingComment}
          onTogglePlacing={() => { setPendingPin(null); setPlacingComment((v) => !v); }}
          onFocusThread={focusPin}
          onClose={() => { setShowComments(false); setPlacingComment(false); setPendingPin(null); }}
        />
      )}

      </div>

      {lightbox && (
        <ImageLightbox
          src={getImageUrl(lightbox.storageKey)}
          placeholderSrc={lightbox.thumbnailKey ? getThumbnailUrl(lightbox.thumbnailKey) : null}
          alt={lightbox.title ?? ""}
          onClose={closeLightbox}
        />
      )}
    </div>
  );
}

// ── Image avec repli ─────────────────────────────────────────────────────────
// Image supprimée du stockage, lien expiré, réseau coupé : plutôt qu'une icône
// d'image cassée du navigateur, un bloc neutre qui garde l'emprise de l'élément.

function ViewerImage({ src, alt, fit }: { src: string; alt: string; fit: "cover" | "contain" }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-tertiary)] text-[11px] text-center p-2">
        <ImageOff size={18} strokeWidth={1.75} />
        <span>Image introuvable</span>
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={alt}
      draggable={false}
      onError={() => setFailed(true)}
      className={`absolute inset-0 w-full h-full ${fit === "contain" ? "object-contain" : "object-cover"}`}
    />
  );
}

// ── Element renderer (read-only, no editing controls) ────────────────────────

function ViewerElement({
  element,
  zoom = 1,
  isVisible = true,
}: {
  element: CanvasElement;
  zoom?: number;
  isVisible?: boolean;
}) {
  const br = 8;

  if (element.type === "image") {
    const el  = element as ImageElement;
    const fit = el.objectFit ?? "cover";

    // Off-screen: skip the image request/decode entirely — same as the editor.
    if (!isVisible) {
      return <div className="w-full h-full" style={{ borderRadius: br }} />;
    }

    // LOD: same threshold as the editor — thumbnail while small on screen,
    // full original once it needs more pixels. `zoom` here is the display-only
    // value (frozen mid-gesture, synced at settle) — matches the editor exactly.
    const screenPx = el.w * zoom;
    const url =
      el.thumbnailKey && screenPx <= 600
        ? getThumbnailUrl(el.thumbnailKey)
        : getImageUrl(el.storageKey);

    return (
      <div className="w-full h-full overflow-hidden relative" style={{ borderRadius: br }}>
        {/* key=url : un changement de LOD (vignette ↔ original) repart d'un état sain. */}
        <ViewerImage key={url} src={url} alt={el.title} fit={fit} />
      </div>
    );
  }

  if (element.type === "text") {
    const el = element as TextElement;
    return (
      <div
        className="w-full h-full"
        style={{
          borderRadius: br,
          padding: "2px 4px",
          boxSizing: "border-box",
        }}
      >
        <div
          style={{
            fontSize:   el.fontSize,
            color:      el.color,
            fontWeight: el.bold   ? "bold"   : "normal",
            fontStyle:  el.italic ? "italic" : "normal",
            lineHeight: 1.4,
            textAlign:  el.textAlign ?? "left",
            whiteSpace: "pre-wrap",
            wordBreak:  "break-word",
          }}
        >
          {el.content || " "}
        </div>
      </div>
    );
  }

  if (element.type === "color") {
    const el = element as ColorElement;
    return (
      <div className="w-full h-full" style={{ backgroundColor: el.color, borderRadius: br }} />
    );
  }

  if (element.type === "sticky") {
    const el = element as StickyElement;
    return (
      <div
        className="w-full h-full flex flex-col p-3"
        style={{
          backgroundColor: el.backgroundColor,
          borderRadius: br,
          boxShadow: "2px 3px 8px rgba(0,0,0,0.18)",
        }}
      >
        <p className="text-sm leading-relaxed break-words" style={{ color: el.textColor }}>
          {el.content}
        </p>
      </div>
    );
  }

  if (element.type === "audio") {
    const el = element as AudioElement;
    return (
      <AudioBlockCard
        storageKey={el.storageKey}
        durationSec={el.durationSec}
        transcript={el.transcript}
        wordTimings={el.wordTimings}
        authorName={el.authorName}
        authorImage={el.authorImage}
      />
    );
  }

  if (element.type === "shape") {
    const el = element as ShapeElement;
    const sw = el.strokeWidth;
    const half = sw / 2;
    const fill = el.fillColor === "transparent" ? "none" : el.fillColor;
    const dash =
      el.strokeStyle === "dashed" ? `${sw * 4},${sw * 2}` :
      el.strokeStyle === "dotted" ? `${sw},${sw * 2}` : undefined;

    return (
      <div className="w-full h-full pointer-events-none" style={{ overflow: "visible" }}>
        <svg width="100%" height="100%" style={{ overflow: "visible", display: "block" }}>
          {el.shape === "rectangle" && (
            <rect
              x={half} y={half}
              width={`calc(100% - ${sw}px)`} height={`calc(100% - ${sw}px)`}
              fill={fill} stroke={el.strokeColor} strokeWidth={sw}
              strokeDasharray={dash} rx={el.cornerRadius ?? 0}
            />
          )}
          {el.shape === "ellipse" && (
            <ellipse
              cx="50%" cy="50%"
              rx={`calc(50% - ${half}px)`} ry={`calc(50% - ${half}px)`}
              fill={fill} stroke={el.strokeColor} strokeWidth={sw}
              strokeDasharray={dash}
            />
          )}
          {el.shape === "diamond" && (
            <polygon
              points="50%,0 100%,50% 50%,100% 0,50%"
              fill={fill} stroke={el.strokeColor} strokeWidth={sw}
              strokeDasharray={dash}
              style={{ vectorEffect: "non-scaling-stroke" }}
            />
          )}
        </svg>
        {el.label && (
          <div
            className="absolute inset-0 flex items-center justify-center pointer-events-none"
            style={{
              fontSize: el.fontSize ?? 14,
              color: el.labelColor ?? "#ffffff",
              padding: "4px 8px",
              textAlign: "center",
              wordBreak: "break-word",
              userSelect: "none",
            }}
          >
            {el.label}
          </div>
        )}
      </div>
    );
  }

  if (element.type === "linear") {
    const el = element as LinearElement;
    const sw = el.strokeWidth;
    const dash =
      el.strokeStyle === "dashed" ? `${sw * 4},${sw * 2}` :
      el.strokeStyle === "dotted" ? `${sw},${sw * 2}` : undefined;
    const pts = el.points;
    if (pts.length < 2) return <div className="w-full h-full" />;

    const pathD = pts.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");
    const markerId = `arrow-end-${el.id}`;
    const markerStartId = `arrow-start-${el.id}`;

    const arrowW = sw * 3.5;
    const arrowH = sw * 3;

    return (
      <div className="w-full h-full pointer-events-none" style={{ overflow: "visible" }}>
        <svg
          width={el.w || 1}
          height={el.h || 1}
          style={{ overflow: "visible", position: "absolute", left: 0, top: 0 }}
        >
          <defs>
            {el.endArrowhead === "arrow" && (
              <marker
                id={markerId}
                markerWidth={arrowW} markerHeight={arrowH}
                refX={arrowW - 0.5} refY={arrowH / 2}
                orient="auto"
              >
                <path
                  d={`M0,0 L${arrowW},${arrowH/2} L0,${arrowH}`}
                  fill="none" stroke={el.strokeColor} strokeWidth={sw * 0.85}
                  strokeLinecap="round" strokeLinejoin="round"
                />
              </marker>
            )}
            {el.startArrowhead === "arrow" && (
              <marker
                id={markerStartId}
                markerWidth={arrowW} markerHeight={arrowH}
                refX={0.5} refY={arrowH / 2}
                orient="auto-start-reverse"
              >
                <path
                  d={`M${arrowW},0 L0,${arrowH/2} L${arrowW},${arrowH}`}
                  fill="none" stroke={el.strokeColor} strokeWidth={sw * 0.85}
                  strokeLinecap="round" strokeLinejoin="round"
                />
              </marker>
            )}
          </defs>
          <path
            d={pathD}
            fill="none"
            stroke={el.strokeColor}
            strokeWidth={sw}
            strokeDasharray={dash}
            strokeLinecap="round"
            strokeLinejoin="round"
            markerEnd={el.endArrowhead === "arrow" ? `url(#${markerId})` : undefined}
            markerStart={el.startArrowhead === "arrow" ? `url(#${markerStartId})` : undefined}
          />
        </svg>
      </div>
    );
  }

  return null;
}
