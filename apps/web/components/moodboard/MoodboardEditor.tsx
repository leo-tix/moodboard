"use client";

import {
  useState,
  useCallback,
  useRef,
  useEffect,
  useMemo,
} from "react";
import { Rnd } from "react-rnd";
import { useRouter } from "next/navigation";
import { Images, ArrowLeft, Mic, Orbit, MessageSquare, Check, AlertTriangle, WifiOff, History, ImageOff, PenTool, Loader2, Maximize, ImagePlus } from "lucide-react";
import { getImageUrl, getThumbnailUrl } from "@/lib/storage/urls";
import type {
  MoodboardData,
  CanvasElement,
  ImageElement,
  TextElement,
  ColorElement,
  StickyElement,
  ShapeElement,
  LinearElement,
  LinearPoint,
  AudioElement,
} from "@/lib/moodboard/types";
import { LibraryPanel } from "@/components/moodboard/LibraryPanel";
import { ImageCloudModal } from "@/components/moodboard/ImageCloudModal";
import { fusionnerSession } from "@/lib/moodboard/historySession";
import { LibraryDock, useLibraryShortcut, ImageLibraryMenuItems } from "@/components/moodboard/LibraryDock";
import { construireImagesBibliotheque, parseLibraryDragData, remplacerImage, LIBRARY_DRAG_MIME, type LibraryAddPayload } from "@/lib/moodboard/libraryInsert";
import { useOwnedInspirations, markOwnedInspirations, openInspirationInLibrary } from "@/components/moodboard/useOwnedInspirations";
import { ShareButton } from "@/components/social/ShareButton";
import { ContextualToolbar } from "@/components/moodboard/ContextualToolbar";
import { EditorToolbar, isShapeTool, DEFAULT_TOOL_EXTRAS, type EditorTool, type ToolExtras } from "@/components/moodboard/EditorToolbar";
import { EditorTopBarMenu } from "@/components/moodboard/EditorTopBarMenu";
import { useScrollFade } from "@/components/moodboard/useScrollFade";
import { LinearSvg, ShapeSvg } from "@/components/moodboard/shapes/ShapeRender";
import { ShapeLabelEditor } from "@/components/moodboard/shapes/ShapeLabelEditor";
import {
  arrowheadShape, commandsToD, dashArray, endAngles, linearCommands, pointsAttr, shapePolygon, snapAngle45,
  type ArrowheadKind,
} from "@/lib/moodboard/shapeGeometry";
import { PencilLayer, type Stroke, type PencilTool, type StrokeElement, type PencilLayerHandle } from "@/components/moodboard/PencilLayer";
import { PencilToolbar } from "@/components/moodboard/PencilToolbar";
import { exportMoodboardAsPng } from "@/lib/moodboard/export";
// Poignées de sélection + recadrage d'image (chantier « poignées »).
import { RND_HANDLE_CLASSES, LockBadge, SizeBadge, HandleVisual, HANDLE_CURSORS, SELECTION_COLOR_SOFT, rndHandleComponents, rndHandleStyles, selectionOutlineStyle, type HandleDir } from "@/components/moodboard/handles";
import { ImageCropOverlay, useDoubleTap } from "@/components/moodboard/ImageCropOverlay";
import { cropImgStyle, getImageCrop, imageLockRatio, resetCropPatch } from "@/lib/moodboard/imageCrop";
import { strokeToElement, eraseStrokeElement } from "@/lib/moodboard/pencil";
import { usePencilSettings } from "@/components/moodboard/usePencilSettings";
import { VoiceMemoRecorder, type CreatedAudioBlock } from "@/components/visits/VoiceMemoRecorder";
import { AudioBlockCard } from "@/components/audio/AudioBlockCard";
import { CommentsLayer, type CommentsLayerHandle } from "@/components/moodboard/comments/CommentsLayer";
import { CommentsPanel } from "@/components/moodboard/comments/CommentsPanel";
import { useMoodboardComments } from "@/components/moodboard/comments/useComments";
import { useBoardSync, readLocalBackup, clearLocalBackup, type LocalBackup, type SyncStatus } from "@/components/moodboard/useBoardSync";
import {
  computeFitView,
  isDoubleTap,
  primeVirtualKeyboard,
  useCanvasPageLock,
  useKeepEditableAboveKeyboard,
  type TapRecord,
} from "@/components/moodboard/mobile/useMobileCanvas";
import { KeyboardDoneButton } from "@/components/moodboard/mobile/KeyboardDoneButton";
import { measureTextElement } from "@/components/moodboard/textMeasure";
import { FontFamilySelect } from "@/components/moodboard/TextStyleControls";
import { useTextShortcuts } from "@/components/moodboard/useTextShortcuts";
import {
  TEXT_LAYOUT_KEYS, TEXT_PAD_X, TEXT_WRAP_SLACK, isAutoWidthText, scaleFontSizeForWidth,
  stepFontSize, textBoxStyle, textContentStyle, textFontStyle, textLineHeight,
} from "@/lib/moodboard/text";
import { fontFamilyCss, type MoodboardFontId } from "@/lib/moodboard/fonts";

interface Props {
  initialData: MoodboardData;
  /** Identité du visiteur pour les commentaires (il est toujours membre ici). */
  commenter: { name: string; isOwner: boolean };
}

// ── Constants ────────────────────────────────────────────────────────────────

/** Touches d'un TouchList hors Apple Pencil (touchType "stylus", iPadOS). */
function fingerTouches(list: TouchList): Touch[] {
  return Array.from(list).filter((t) => (t as Touch & { touchType?: string }).touchType !== "stylus");
}

const GRID_PX = 24;   // logical grid size (canvas coords)
/** Bouton de la barre du haut : 32 px à la souris, 44 px au doigt (cible iOS). */
const TOPBAR_BTN =
  "text-xs transition-colors px-1.5 py-1 rounded flex-shrink-0 flex items-center justify-center gap-1 min-h-8 min-w-8 pointer-coarse:min-h-11 pointer-coarse:min-w-11";
const SNAP_PX = 8;    // minimum shape size reference (snap disabled)
const ZOOM_MIN = 0.08;
const ZOOM_MAX = 5;
const HISTORY_MAX = 60;

function makeId() {
  return Math.random().toString(36).slice(2, 9);
}

// ── Custom canvas cursor (crosshair with ring, white with shadow underlay) ──
// Computed once — works on server (no window API needed, just string ops).
const CURSOR_CROSSHAIR_CSS = (() => {
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20">',
    // Shadow layer (dark, slightly offset)
    '<circle cx="10" cy="10" r="4.5" fill="none" stroke="rgba(0,0,0,0.5)" stroke-width="3"/>',
    '<circle cx="10" cy="10" r="1.5" fill="rgba(0,0,0,0.4)"/>',
    '<line x1="10" y1="1" x2="10" y2="5.5" stroke="rgba(0,0,0,0.5)" stroke-width="2.5"/>',
    '<line x1="10" y1="14.5" x2="10" y2="19" stroke="rgba(0,0,0,0.5)" stroke-width="2.5"/>',
    '<line x1="1" y1="10" x2="5.5" y2="10" stroke="rgba(0,0,0,0.5)" stroke-width="2.5"/>',
    '<line x1="14.5" y1="10" x2="19" y2="10" stroke="rgba(0,0,0,0.5)" stroke-width="2.5"/>',
    // White layer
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

// ── Main Component ───────────────────────────────────────────────────────────

export function MoodboardEditor({ initialData, commenter }: Props) {
  const router = useRouter();

  // ── Canvas state ──
  const [elements, setElements] = useState<CanvasElement[]>(initialData.canvasData);
  // pan and zoom are now refs-only — no React state.
  // displayZoom is only for the toolbar % display (updated at zoom settle).
  // rndScale is for react-rnd's scale prop (updated at zoom settle).
  const [displayZoom, setDisplayZoom] = useState(1);
  const [rndScale, setRndScale] = useState(1);

  // ── Commentaires épinglés ──
  // Côté édition, le panneau sert surtout à LIRE les retours laissés par les
  // invités du lien public ; le propriétaire peut aussi y répondre et résoudre
  // les fils. `shareToken` reste null : ici, c'est la session qui autorise.
  const commentsCtl = useMoodboardComments({
    moodboardId: initialData.id,
    shareToken: null,
    enabled: true,
  });
  const commentsLayerRef = useRef<CommentsLayerHandle>(null);
  const [showComments, setShowComments] = useState(false);
  const [placingComment, setPlacingComment] = useState(false);
  const [pendingPin, setPendingPin] = useState<{ x: number; y: number } | null>(null);
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  // Les gestionnaires souris/clavier de la planche sont mémoïsés sans
  // dépendances et lisent leur contexte dans des refs (motif du fichier) : on y
  // recopie l'état d'épinglage, qu'ils ne consultent que sur un geste ultérieur.
  const placingCommentRef = useRef(false);
  const pendingPinRef = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => { placingCommentRef.current = placingComment; }, [placingComment]);
  useEffect(() => { pendingPinRef.current = pendingPin; }, [pendingPin]);
  const openThreadCount = commentsCtl.threads.filter((t) => !t.resolved).length;
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const [shiftHeld, setShiftHeld] = useState(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [draggingId,    setDraggingId]    = useState<string | null>(null);
  const [dragAxisState, setDragAxisState] = useState<"both" | "x" | "y">("both");
  // Ghost copies shown during Alt+drag — rendered as non-interactive overlays at the
  // original positions so the user sees the duplication result in real time.
  // Kept in a separate state from `elements` so inserting them doesn't trigger a
  // re-render of the Rnd components (which would break the in-progress drag).
  const [altDragGhosts, setAltDragGhosts] = useState<CanvasElement[] | null>(null);

  // ── Rubber band ──
  const [rubberBand, setRubberBand] = useState<{
    sx: number; sy: number; ex: number; ey: number;
  } | null>(null);

  // ── Metadata ──
  const [title, setTitle] = useState(initialData.title);
  const [background, setBackground] = useState(initialData.background);

  // ── Panel visibility ──
  const [showLibrary, setShowLibrary] = useState(false);
  // Panneau Bibliothèque : focus de la recherche (raccourci), mode
  // « remplacer l'image » (id de l'élément visé), mode « images proches ».
  const [libraryFocusToken, setLibraryFocusToken] = useState(0);
  const [libraryReplaceId, setLibraryReplaceId] = useState<string | null>(null);
  const [librarySimilarTo, setLibrarySimilarTo] = useState<{ id: string; title: string } | null>(null);
  // Nuage 3D de la bibliothèque, en survol de la planche.
  const [nuageOuvert, setNuageOuvert] = useState(false);
  const [nuagePrecharge, setNuagePrecharge] = useState(false);
  const nuageOuvertRef = useRef(false); // lu par le gestionnaire clavier
  // Mémo audio (2026-07-14) — même popup d'enregistrement que le carnet de
  // visite (VoiceMemoRecorder généralisé), voir addAudio ci-dessous.
  const [showAudioRecorder, setShowAudioRecorder] = useState(false);

  // ── Context menu ──
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);

  // ── Status ──
  const [uploading, setUploading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportTransparent, setExportTransparent] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [cursor, setCursor] = useState("default");
  // Detected after mount — avoids SSR mismatch
  const [isTouchDevice, setIsTouchDevice] = useState(false);
  // Libellés de raccourcis : ⌘ sur Mac/iPad, Ctrl ailleurs.
  const [isMac, setIsMac] = useState(false);

  // ── Apple Pencil drawing mode ──
  const [drawingMode,  setDrawingMode]  = useState(false);
  // Outil, couleur, épaisseur/opacité par outil, mode de gomme : mémorisés
  // sur l'appareil (voir usePencilSettings).
  const pencil = usePencilSettings();
  const { tool: pencilTool, setTool: setPencilTool } = pencil;
  const eraserModeRef = useRef(pencil.eraserMode);
  useEffect(() => { eraserModeRef.current = pencil.eraserMode; }, [pencil.eraserMode]);
  // Rejet de paume : instant du dernier « pan à un doigt » démarré en mode dessin.
  const fingerPanStartRef = useRef(0);
  // Stable ref so native touch handlers can read drawingMode without being recreated
  const drawingModeRef = useRef(drawingMode);
  useEffect(() => { drawingModeRef.current = drawingMode; }, [drawingMode]);

  // ── Shape / Vector tool system ───────────────────────────────────────────────
  // EditorTool : "select" | forme (rectangle, ellipse, losange, triangle, étoile) | ligne | flèche | texte.
  type ActiveTool = EditorTool;
  const [activeTool, setActiveTool] = useState<ActiveTool>("select");
  const activeToolRef = useRef<ActiveTool>("select");
  useEffect(() => { activeToolRef.current = activeTool; }, [activeTool]);

  // Tool property defaults — persisted across placements (like Excalidraw)
  const [toolFillColor,   setToolFillColor]   = useState("transparent");
  const [toolStrokeColor, setToolStrokeColor] = useState("#ffffff");
  const [toolStrokeWidth, setToolStrokeWidth] = useState(2);
  const [toolStrokeStyle, setToolStrokeStyle] = useState<"solid"|"dashed"|"dotted">("solid");
  const [toolArrowStart,  setToolArrowStart]  = useState<ArrowheadKind>("none");
  const [toolArrowEnd,    setToolArrowEnd]    = useState<ArrowheadKind>("arrow");
  // Réglages ajoutés en 2026-12 (rayon des coins, tracé des lignes, opacité) —
  // regroupés pour limiter le nombre d'états ; ref miroir pour les handlers.
  const [toolExtras, setToolExtrasState] = useState<ToolExtras>(DEFAULT_TOOL_EXTRAS);
  const toolExtrasRef = useRef<ToolExtras>(DEFAULT_TOOL_EXTRAS);
  const setToolExtras = useCallback((patch: Partial<ToolExtras>) => {
    setToolExtrasState((prev) => {
      const next = { ...prev, ...patch };
      toolExtrasRef.current = next;
      return next;
    });
  }, []);
  const [toolFontSize,    setToolFontSize]    = useState(40);
  const [toolTextColor,   setToolTextColor]   = useState("#ffffff");
  const [toolTextAlign,   setToolTextAlign]   = useState<"left"|"center"|"right">("left");
  // Ref mirror so document-level handlers always see the latest values
  const toolPropsRef = useRef({
    fillColor: "transparent", strokeColor: "#ffffff", strokeWidth: 2,
    strokeStyle: "solid" as "solid"|"dashed"|"dotted",
    arrowStart: "none" as ArrowheadKind, arrowEnd: "arrow" as ArrowheadKind,
    fontSize: 40, textColor: "#ffffff", textAlign: "left" as "left"|"center"|"right",
  });
  useEffect(() => {
    toolPropsRef.current = {
      fillColor: toolFillColor, strokeColor: toolStrokeColor,
      strokeWidth: toolStrokeWidth, strokeStyle: toolStrokeStyle,
      arrowStart: toolArrowStart, arrowEnd: toolArrowEnd,
      fontSize: toolFontSize, textColor: toolTextColor, textAlign: toolTextAlign,
    };
  }, [toolFillColor, toolStrokeColor, toolStrokeWidth, toolStrokeStyle,
      toolArrowStart, toolArrowEnd, toolFontSize, toolTextColor, toolTextAlign]);

  // ── Drawing preview states ───────────────────────────────────────────────────
  const [shapeDrawing, setShapeDrawing] = useState<{
    startX: number; startY: number; endX: number; endY: number; shiftLock: boolean;
  } | null>(null);
  const shapeDrawingRef = useRef<typeof shapeDrawing>(null);

  const [linearInProgress, setLinearInProgress] = useState<{
    points: LinearPoint[]; cursor: LinearPoint;
  } | null>(null);
  const linearInProgressRef = useRef<typeof linearInProgress>(null);
  const linearLastClickRef  = useRef(0);
  // Linear point being dragged in the edit overlay (live preview only)
  const [linearDragPreview, setLinearDragPreview] = useState<LinearElement | null>(null);

  // ── Texte d'une forme (double-clic / bouton « Texte » de la barre contextuelle)
  const [shapeLabelEditingId, setShapeLabelEditingId] = useState<string | null>(null);

  // ── Text editing (Excalidraw-style floating textarea) ────────────────────────
  const [textEditingId, setTextEditingId] = useState<string | null>(null);
  // ── Recadrage d'image in-place (double-clic / double-tap, menu, barre) ──
  const [croppingId, setCroppingId] = useState<string | null>(null);
  const textEditingIdRef = useRef<string | null>(null);
  const textareaRef      = useRef<HTMLTextAreaElement | null>(null);
  /** Persistent hidden div for measuring text boxes (height at a width, or auto width). */
  const textMeasureDivRef = useRef<HTMLDivElement | null>(null);
  /**
   * Captures initial dimensions + fontSize at resize start. `mode` : "scale"
   * (coin → police proportionnelle, retours à la ligne inchangés) ou "width"
   * (côté gauche/droit → seule la largeur de boîte change, le texte se
   * ré-enroule). Maj sur un coin = "width".
   */
  const resizeStartRef   = useRef<{ id: string; w: number; h: number; fontSize: number; mode: "scale" | "width" } | null>(null);
  /** Police de l'outil texte (options de la barre d'outils). */
  const [toolFontFamily, setToolFontFamily] = useState<MoodboardFontId>("sans");
  const toolFontFamilyRef = useRef<MoodboardFontId>("sans");

  // ── Refs (avoid stale closures in event handlers) ──
  const viewportRef = useRef<HTMLDivElement>(null);
  const canvasWrapperRef = useRef<HTMLDivElement>(null);
  const overlayLayerRef  = useRef<HTMLDivElement>(null);
  const pencilLayerRef   = useRef<PencilLayerHandle | null>(null);
  const visMapRef        = useRef<Record<string, boolean>>({});
  const [visMap, setVisMap] = useState<Record<string, boolean>>({});
  const panRef = useRef({ x: 80, y: 60 });
  const zoomRef = useRef(1);
  const selectedIdsRef = useRef(selectedIds);
  const elementsRef = useRef(elements);

  const nextZRef = useRef(
    Math.max(100, ...initialData.canvasData.map((el) => el.zIndex), 0)
  );
  const isSpaceDown = useRef(false);
  const isPanningRef = useRef(false);
  const panStart = useRef({ x: 0, y: 0 });
  const panOrigin = useRef({ x: 0, y: 0 });
  const rubberBandActive = useRef(false);
  const rubberBandStart = useRef({ sx: 0, sy: 0 });
  const multiDragStartPositions = useRef<Map<string, { x: number; y: number }>>(new Map());
  const draggedElementStartPos = useRef({ x: 0, y: 0 });
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // ── Feature refs ──
  const altHeldRef = useRef(false);       // Alt key tracking
  const shiftHeldRef = useRef(false);     // Shift key (sync ref for drag handlers)
  const dragAxisRef = useRef<"h" | "v" | null>(null); // Shift+drag axis lock
  const altDuplicateRef = useRef(false);  // Alt+drag: duplicate was triggered
  const clipboardRef = useRef<CanvasElement[]>([]); // Ctrl+C clipboard

  // ── Touch gesture refs ──
  const touchPanRef   = useRef<{ startX: number; startY: number; originX: number; originY: number } | null>(null);
  const pinchRef      = useRef<{ startDist: number; startZoom: number; startMidViewX: number; startMidViewY: number; originPanX: number; originPanY: number } | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressPosRef   = useRef<{ clientX: number; clientY: number } | null>(null);
  // Touch rubber band (long-press + slide on empty canvas)
  const touchRubberBandRef      = useRef(false); // true while rubber band mode is active
  const touchRubberBandStartRef = useRef<{ vx: number; vy: number } | null>(null); // view coords of hold point
  const touchRubberBandRectRef  = useRef<{ sx: number; sy: number; ex: number; ey: number } | null>(null); // live rect (for onTouchEnd closure)
  // Touch tap vs pan tracking
  const touchStartedOnElementRef = useRef(false); // was the touch on an element?
  const touchDidPanRef           = useRef(false);  // did the touch produce a significant pan movement?
  // Multi-finger tap: 2 fingers = undo, 3 fingers = redo
  const multiTapRef = useRef<{ count: number; startTime: number; didMove: boolean } | null>(null);
  // Vrai dès qu'un 2ᵉ doigt s'est posé pendant le geste en cours.
  const multiGestureRef = useRef(false);
  // ── Téléphone : double-tap, édition au doigt, ajout de photos ──
  const touchHitIdRef      = useRef<string | null>(null);   // élément sous le doigt au touchstart
  const lastTapRef         = useRef<TapRecord | null>(null); // dernier tap franc (double-tap)
  const touchInEditableRef = useRef(false);                  // geste dans le champ en cours d'édition
  const longPressFiredRef  = useRef(false);                  // l'appui long a déjà agi (menu / sélection)
  const contextMenuCanvasPosRef = useRef<{ x: number; y: number } | null>(null);
  const photoInputRef      = useRef<HTMLInputElement | null>(null);
  const photoTargetPosRef  = useRef<{ x: number; y: number } | null>(null);
  const doubleTapZoomRef   = useRef<(vx: number, vy: number) => void>(() => {});

  // ── Smooth zoom (rAF lerp) ──
  // zoomTargetRef / panTargetRef hold the *desired* state.
  // A requestAnimationFrame loop lerps the visual state toward the target each frame,
  // giving buttery smooth zoom on mouse wheel and trackpad pinch.
  const zoomTargetRef  = useRef(1);
  const panTargetRef   = useRef<{ x: number; y: number }>({ x: 80, y: 60 });
  const zoomRafRef     = useRef<number | null>(null);
  // Throttle direct pan state updates (trackpad wheel) to rAF frequency.
  // panRef is updated immediately so the canvas always has the freshest value;
  // setPan is deferred so React re-renders at most once per frame (~60 Hz)
  // instead of at the wheel-event rate (120 Hz+ on modern trackpads).
  const panFlushRafRef = useRef<number | null>(null);
  // Holds the step function; re-assigned every render so the closure always
  // captures the latest React state setters — stale-closure safe ref wrapper pattern.
  const zoomStepFnRef = useRef<() => void>(() => {});
  // Ref wrapper for applyViewTransform — lets zoomStepFnRef call it before it's defined.
  const applyViewTransformRef = useRef<(px: number, py: number, z: number) => void>(() => {});

  // ── History ──
  const historyRef = useRef<CanvasElement[][]>([
    JSON.parse(JSON.stringify(initialData.canvasData)),
  ]);
  const historyIdxRef = useRef(0);

  // ── Smooth zoom step (reassigned every render — always captures latest setters) ──
  // L = lerp factor per 60 Hz frame. 0.22 → reaches ~95% of target in ~12 frames ≈ 200 ms.
  // Using the ref-wrapper pattern: rAF calls `() => zoomStepFnRef.current()` which
  // always dereferences the latest version of the function.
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
    applyViewTransformRef.current(fpx, fpy, fz);
    if (done) {
      setDisplayZoom(fz);
      setRndScale(fz);
    }
    zoomRafRef.current = done ? null : requestAnimationFrame(() => zoomStepFnRef.current());
  };

  // Sync refs
  useEffect(() => { selectedIdsRef.current = selectedIds; }, [selectedIds]);
  useEffect(() => { elementsRef.current = elements; }, [elements]);

  // Images déjà sur la planche : le nuage les assombrit pour qu'on ne les
  // rajoute pas sans s'en rendre compte (elles restent cliquables — on peut
  // vouloir un doublon).
  const dejaPosees = useMemo(
    () => new Set(elements.filter((e) => e.type === "image").map((e) => (e as ImageElement).inspirationId)),
    [elements],
  );
  // Images dont la fiche bibliothèque est accessible au visiteur (la sienne) :
  // « Ouvrir dans la bibliothèque » n'est proposé que pour elles.
  const inspirationIdsSurPlanche = useMemo(() => [...dejaPosees], [dejaPosees]);
  const ownedInspirations = useOwnedInspirations(inspirationIdsSurPlanche);

  // Detect touch device after mount (no SSR mismatch)
  useEffect(() => {
    setIsTouchDevice(navigator.maxTouchPoints > 1);
    setIsMac(/Mac|iPhone|iPad/.test(navigator.platform) || /Mac OS X/.test(navigator.userAgent));
  }, []);

  // ── Snap helper (snap disabled — always returns value as-is) ──
  const snap = useCallback((v: number) => v, []);

  // ── Auto-save (voir useBoardSync : fusion des champs sales, file d'envoi,
  // contrôle de version, nouvel essai, copie locale de secours) ──
  const titleRef = useRef(initialData.title);
  const backgroundRef = useRef(initialData.background);
  // Ids d'éléments déjà connus de ce client (chargés, créés ici ou reçus du
  // serveur) : en cas de conflit, un élément serveur inconnu = ajout distant à
  // conserver ; un élément connu absent localement = suppression locale.
  const knownIdsRef = useRef<Set<string>>(new Set(initialData.canvasData.map((e) => e.id)));
  const [remoteNotice, setRemoteNotice] = useState<string | null>(null);
  const sync = useBoardSync({
    id: initialData.id,
    initialUpdatedAt: initialData.updatedAt,
    getSnapshot: () => ({
      canvasData: elementsRef.current,
      title: titleRef.current,
      background: backgroundRef.current,
    }),
    onRemoteState: (server, hasLocalChanges) => {
      const serverEls = Array.isArray(server.canvasData) ? server.canvasData : [];
      if (!hasLocalChanges) {
        // Rien en attente ici : on adopte simplement la version serveur.
        const same = JSON.stringify(serverEls) === JSON.stringify(elementsRef.current);
        serverEls.forEach((e) => knownIdsRef.current.add(e.id));
        if (!same) {
          elementsRef.current = serverEls;
          setElements(serverEls);
          pushHistory(serverEls);
          nextZRef.current = Math.max(nextZRef.current, ...serverEls.map((e) => e.zIndex ?? 0));
          setRemoteNotice("Planche mise à jour depuis un autre appareil");
        }
        if (server.title !== titleRef.current) { titleRef.current = server.title; setTitle(server.title); }
        if (server.background !== backgroundRef.current) { backgroundRef.current = server.background; setBackground(server.background); }
        return false;
      }
      // Modifs locales en attente : on garde les nôtres et on ajoute les
      // éléments apparus côté serveur entre-temps.
      const localIds = new Set(elementsRef.current.map((e) => e.id));
      const added = serverEls.filter((e) => !localIds.has(e.id) && !knownIdsRef.current.has(e.id));
      serverEls.forEach((e) => knownIdsRef.current.add(e.id));
      if (added.length === 0) return false;
      const merged = [...elementsRef.current, ...added];
      elementsRef.current = merged;
      setElements(merged);
      pushHistory(merged);
      nextZRef.current = Math.max(nextZRef.current, ...added.map((e) => e.zIndex ?? 0));
      setRemoteNotice(added.length === 1 ? "1 élément ajouté depuis un autre appareil" : `${added.length} éléments ajoutés depuis un autre appareil`);
      return true;
    },
  });
  const syncMarkDirty = sync.markDirty;
  useEffect(() => {
    if (!remoteNotice) return;
    const t = setTimeout(() => setRemoteNotice(null), 4000);
    return () => clearTimeout(t);
  }, [remoteNotice]);

  // Copie locale de secours retrouvée (onglet fermé / plantage avant
  // l'enregistrement) : proposée à la restauration si plus récente que le serveur.
  const [localBackup, setLocalBackup] = useState<LocalBackup | null>(null);
  useEffect(() => {
    const b = readLocalBackup(initialData.id);
    if (!b) return;
    const serverTime = new Date(initialData.updatedAt).getTime();
    const differs =
      JSON.stringify(b.canvasData) !== JSON.stringify(initialData.canvasData) ||
      b.title !== initialData.title || b.background !== initialData.background;
    if (b.savedAt > serverTime && differs) {
      // Différé : lecture de localStorage possible seulement côté client.
      const t = setTimeout(() => setLocalBackup(b), 0);
      return () => clearTimeout(t);
    }
    clearLocalBackup(initialData.id);
  }, [initialData]);

  // Régénération de la VIGNETTE R2 (previewKey) — débouncée longuement pour ne
  // pas relancer sharp à chaque autosave. Sert les aperçus (feed/grille/…) sans
  // télécharger canvasData. `keepalive` pour survivre à une navigation.
  const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const regenPreview = useCallback(() => {
    fetch(`/api/moodboards/${initialData.id}/preview`, { method: "POST", keepalive: true }).catch(() => {});
  }, [initialData.id]);
  const schedulePreview = useCallback(() => {
    if (previewTimer.current) clearTimeout(previewTimer.current);
    previewTimer.current = setTimeout(regenPreview, 8000);
  }, [regenPreview]);

  // À la fermeture de l'éditeur : régénère une dernière fois si une modif était en attente.
  useEffect(() => () => {
    if (previewTimer.current) { clearTimeout(previewTimer.current); regenPreview(); }
  }, [regenPreview]);

  const scheduleSave = useCallback(
    (data: { title?: string; canvasData?: CanvasElement[]; background?: string }) => {
      if (data.canvasData !== undefined) {
        data.canvasData.forEach((e) => knownIdsRef.current.add(e.id));
      }
      syncMarkDirty({
        canvas: data.canvasData !== undefined,
        title: data.title !== undefined,
        background: data.background !== undefined,
      });
      if (data.canvasData !== undefined || data.background !== undefined) schedulePreview();
    },
    [syncMarkDirty, schedulePreview]
  );

  // ── History push ──
  const lastHistoryJsonRef = useRef(JSON.stringify(initialData.canvasData));
  // Regroupement des gestes continus (pipette couleur, curseur d'opacité,
  // flèches maintenues) en UNE entrée d'historique : sinon ils saturaient
  // les 60 entrées et Ctrl+Z n'annulait qu'un cran de couleur à la fois.
  const lastCoalesceRef = useRef<{ key: string; t: number } | null>(null);
  const pushHistory = useCallback((els: CanvasElement[], coalesceKey?: string) => {
    // Dédoublonnage : en StrictMode (dev) l'updater de setElements est appelé
    // deux fois — sans ce garde-fou chaque action créait deux entrées.
    const json = JSON.stringify(els);
    if (json === lastHistoryJsonRef.current) return;
    lastHistoryJsonRef.current = json;
    const now = Date.now();
    const prevCo = lastCoalesceRef.current;
    lastCoalesceRef.current = coalesceKey ? { key: coalesceKey, t: now } : null;
    if (coalesceKey && prevCo && prevCo.key === coalesceKey && now - prevCo.t < 700 && historyIdxRef.current > 0) {
      // Remplace l'entrée de tête au lieu d'en empiler une nouvelle.
      historyRef.current = historyRef.current.slice(0, historyIdxRef.current + 1);
      historyRef.current[historyIdxRef.current] = JSON.parse(json);
      return;
    }
    const slice = historyRef.current.slice(0, historyIdxRef.current + 1);
    const copy = JSON.parse(json);
    historyRef.current = [...slice, copy].slice(-HISTORY_MAX);
    historyIdxRef.current = historyRef.current.length - 1;
  }, []);

  // ── Update elements (with optional history push) ──
  const updateElements = useCallback(
    (
      updater: (prev: CanvasElement[]) => CanvasElement[],
      options: { history?: boolean; coalesce?: string } = {}
    ) => {
      const { history = true, coalesce } = options;
      setElements((prev) => {
        const next = updater(prev);
        scheduleSave({ canvasData: next });
        if (history) pushHistory(next, coalesce);
        return next;
      });
    },
    [scheduleSave, pushHistory]
  );

  // ── Undo / Redo ──
  const undo = useCallback(() => {
    if (historyIdxRef.current <= 0) return;
    historyIdxRef.current--;
    const prev = historyRef.current[historyIdxRef.current];
    lastHistoryJsonRef.current = JSON.stringify(prev);
    setElements(prev);
    scheduleSave({ canvasData: prev });
    setSelectedIds([]);
  }, [scheduleSave]);

  const redo = useCallback(() => {
    if (historyIdxRef.current >= historyRef.current.length - 1) return;
    historyIdxRef.current++;
    const next = historyRef.current[historyIdxRef.current];
    lastHistoryJsonRef.current = JSON.stringify(next);
    setElements(next);
    scheduleSave({ canvasData: next });
    setSelectedIds([]);
  }, [scheduleSave]);

  // Refs so the touch useEffect (empty dep array) always calls the latest undo/redo
  const undoRef       = useRef(undo);
  const redoRef       = useRef(redo);
  useEffect(() => { undoRef.current = undo; }, [undo]);
  useEffect(() => { redoRef.current = redo; }, [redo]);

  // Stable ref wrappers for tool callbacks used inside the [] touch useEffect.
  // Pattern: ref is created once, updated every render so the closure always gets
  // the latest function without the effect needing to re-register listeners.
  const commitShapeRef  = useRef<(sx: number, sy: number, ex: number, ey: number) => void>(() => {});
  const commitLinearRef = useRef<(pts: LinearPoint[]) => void>(() => {});
  const placeTextAtRef  = useRef<(cx: number, cy: number) => void>(() => {});
  /** Tracks the canvas-coord start of a touch-drag shape draw. */
  const touchShapeStartRef = useRef<{ x: number; y: number } | null>(null);

  // ── Pencil Pro eraser toggle ──
  // Remembers the last non-eraser tool so squeeze switches back to it.
  const prevPencilToolRef = useRef<Exclude<PencilTool, "eraser">>("pen");
  const handleToggleEraser = useCallback(() => {
    setPencilTool((prev) => {
      if (prev === "eraser") return prevPencilToolRef.current;
      prevPencilToolRef.current = prev as Exclude<PencilTool, "eraser">;
      return "eraser";
    });
  }, [setPencilTool]);

  // ── Delete selected ──
  const deleteSelected = useCallback(() => {
    const ids = selectedIdsRef.current;
    if (ids.length === 0) return;
    // Skip locked elements — they are immutable until explicitly unlocked
    const toDelete = ids.filter((id) => {
      const el = elementsRef.current.find((e) => e.id === id);
      return !el?.locked;
    });
    if (toDelete.length === 0) return;
    // Un bloc audio possède un VRAI upload R2 (contrairement à une image, qui
    // ne fait que référencer une image déjà existante de la bibliothèque) —
    // le retirer du canvas ne suffit pas, il faut aussi purger la ligne
    // MoodboardAudio + l'objet R2, sinon orphelin permanent (même filet que
    // le carnet de visite, voir lib/visits/fichiersVisite.ts).
    const audioIdsToDelete = toDelete
      .map((id) => elementsRef.current.find((e) => e.id === id))
      .filter((el): el is AudioElement => el?.type === "audio")
      .map((el) => el.audioId);
    // Purge DIFFÉRÉE : un Ctrl+Z doit pouvoir rendre un mémo intact (avant,
    // l'audio était effacé sur-le-champ et l'annulation restaurait un bloc
    // cassé). On purge à la sortie de l'éditeur les mémos toujours absents.
    for (const audioId of audioIdsToDelete) pendingAudioDeletesRef.current.add(audioId);
    updateElements((prev) => prev.filter((el) => !toDelete.includes(el.id)));
    setSelectedIds((prev) => prev.filter((id) => !toDelete.includes(id)));
  }, [updateElements]);

  const pendingAudioDeletesRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const purge = () => {
      const still = new Set(
        elementsRef.current
          .filter((el): el is AudioElement => el.type === "audio")
          .map((el) => el.audioId),
      );
      for (const audioId of pendingAudioDeletesRef.current) {
        if (still.has(audioId)) continue;
        fetch(`/api/moodboards/${initialData.id}/audio/${audioId}`, { method: "DELETE", keepalive: true }).catch(() => {});
      }
      pendingAudioDeletesRef.current.clear();
    };
    window.addEventListener("pagehide", purge);
    return () => { window.removeEventListener("pagehide", purge); purge(); };
  }, [initialData.id]);

  // ── Select element ──
  const handleSelect = useCallback((id: string, shift: boolean) => {
    // Compute next selection synchronously so selectedIdsRef is up-to-date
    // before any drag handler fires in the same mousedown event batch.
    const prev = selectedIdsRef.current;
    const clicked = elementsRef.current.find((el) => el.id === id);
    const gid = clicked?.groupId;

    let next: string[];
    if (shift) {
      next = prev.includes(id) ? prev.filter((s) => s !== id) : [...prev, id];
    } else {
      // Already selected among multiple — keep selection unchanged
      if (prev.includes(id) && prev.length > 1) {
        next = prev;
      } else {
        next = [id];
      }
    }
    // Auto-expand selection to all members of the clicked element's group
    if (gid) {
      const members = elementsRef.current
        .filter((el) => el.groupId === gid)
        .map((el) => el.id);
      next = [...new Set([...next, ...members])];
    }

    // Synchronously update the ref so drag/context handlers see the correct
    // selection immediately (setSelectedIds is async — ref would lag one render)
    selectedIdsRef.current = next;
    setSelectedIds(next);
    // Plus de passage automatique au premier plan au clic : cela rendait
    // impossible tout empilement volontaire (image de fond, calques) et
    // déclenchait une sauvegarde complète à chaque clic. L'ordre se règle
    // désormais explicitement (menu contextuel, Ctrl+] / Ctrl+[).
  }, []);

  // ── Smooth zoom helpers ──
  // All zoom mutations set targets and kick off the rAF loop (if not already running).
  // Pan mutations during zoom also update panTarget so the loop converges correctly.
  const kickZoomAnimation = useCallback(() => {
    if (zoomRafRef.current === null) {
      zoomRafRef.current = requestAnimationFrame(() => zoomStepFnRef.current());
    }
  }, []);

  // Ouvre le menu contextuel en le gardant dans le viewport (il était coupé
  // près des bords, surtout sur mobile / iPad).
  const openContextMenuAt = useCallback((clientX: number, clientY: number) => {
    const vp = viewportRef.current;
    if (!vp) return;
    const r = vp.getBoundingClientRect();
    const MENU_W = 220;
    const MENU_H = 340;
    const x = Math.max(4, Math.min(clientX - r.left, r.width - MENU_W - 4));
    const y = Math.max(4, Math.min(clientY - r.top, r.height - MENU_H - 4));
    // Point visé, en unités canvas : « Ajouter un texte / une photo ici ».
    contextMenuCanvasPosRef.current = {
      x: (clientX - r.left - panRef.current.x) / zoomRef.current,
      y: (clientY - r.top - panRef.current.y) / zoomRef.current,
    };
    setContextMenu({ x, y });
  }, []);

  const applyZoom = useCallback((newZoom: number, pivotX: number, pivotY: number) => {
    const cz = zoomRef.current;
    const cp = panRef.current;
    const clamped = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, newZoom));
    const canvasX = (pivotX - cp.x) / cz;
    const canvasY = (pivotY - cp.y) / cz;
    zoomTargetRef.current = clamped;
    panTargetRef.current  = {
      x: pivotX - canvasX * clamped,
      y: pivotY - canvasY * clamped,
    };
    kickZoomAnimation();
  }, [kickZoomAnimation]);

  const resetView = useCallback(() => {
    zoomTargetRef.current = 1;
    panTargetRef.current  = { x: 80, y: 60 };
    kickZoomAnimation();
  }, [kickZoomAnimation]);

  // ── Cancel smooth-zoom rAF on unmount ──
  useEffect(() => {
    return () => {
      if (zoomRafRef.current !== null) cancelAnimationFrame(zoomRafRef.current);
    };
  }, []);

  // ── Zoom-to-fit on first load ──
  // Give the browser one frame to measure the viewport before computing the fit.
  // If the canvas is empty the call is a no-op (zoomToFit guards against 0 elements).
  // Cadrage immédiat (sans animation depuis 100 %) : sur téléphone, la planche
  // apparaît directement cadrée sur tout son contenu.
  useEffect(() => {
    const t = setTimeout(() => zoomToFit(undefined, { instant: true }), 80);
    return () => clearTimeout(t);
    // zoomToFit is stable (useCallback with stable deps) — intentional empty dep array.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Touch gestures (iPad / iPhone) ──
  // Registered as non-passive native listeners so we can call preventDefault()
  // to stop the browser from synthesising duplicate mouse events.
  //
  // Gesture map:
  //  1 finger on empty canvas       → pan immediately
  //    + hold 600ms without moving  → cancel pan, enter rubber band mode
  //    + slide after hold           → draw rubber band rect, select on lift
  //  1 finger on element            → react-rnd handles (tap = select, drag only if already selected)
  //  2 fingers anywhere             → pinch-zoom + pan simultaneously
  //  600ms hold on element          → context menu (replaces right-click)
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    const clearLongPress = () => {
      if (longPressTimerRef.current) { clearTimeout(longPressTimerRef.current); longPressTimerRef.current = null; }
      longPressPosRef.current = null;
    };

    const clearTouchRubberBand = () => {
      touchRubberBandRef.current      = false;
      touchRubberBandStartRef.current = null;
      touchRubberBandRectRef.current  = null;
    };

    const onTouchStart = (e: TouchEvent) => {
      // Close context menu on any new touch outside the menu
      const target = e.target as HTMLElement;
      if (!target.closest('[data-role="context-menu"]')) setContextMenu(null);
      touchInEditableRef.current = false;

      // Doigt posé dans le champ en cours d'édition (mémo, texte) : geste natif
      // (placer le curseur, sélectionner), ni pan ni menu contextuel.
      const activeEl = document.activeElement as HTMLElement | null;
      if (
        e.touches.length === 1 && activeEl && activeEl !== document.body &&
        (activeEl.isContentEditable || activeEl.tagName === "TEXTAREA") && activeEl.contains(target)
      ) {
        touchInEditableRef.current = true;
        touchStartedOnElementRef.current = true;
        return;
      }

      // Toolbar buttons and any interface control laid over the canvas (zoom,
      // context menu, comment pins, panels): let React handlers run untouched.
      // Before, the preventDefault below swallowed their click on iPad/mobile.
      // Also set the "started on element" flag so onTouchEnd doesn't deselect.
      if (
        target.closest('[data-role="toolbar"]') || target.closest('[data-role="pencil-toolbar"]') ||
        target.closest('[data-role="ui"]') || target.closest('[data-role="context-menu"]') ||
        (target.closest('button, a, input, select, textarea') && !target.closest('.canvas-item'))
      ) {
        touchStartedOnElementRef.current = true;
        return;
      }

      // Resize handles manage their own touch event handlers — don't pan.
      if (target.closest('[data-role="resize-handle"]')) return;

      // ── Drawing mode touch handling ───────────────────────────────────────
      // The PencilLayer handles all pen (stylus) input via pointer events.
      // Finger gestures supported in drawing mode:
      //   1 finger → pan (Pencil is a separate pointer stream — no conflict)
      //   2 fingers → pinch-zoom + pan, or 2-finger tap = pencil undo
      //   3 fingers → 3-finger tap = redo
      if (drawingModeRef.current) {
        e.preventDefault();
        // Le Pencil émet aussi des touch (touchType "stylus") : on ne compte
        // que les doigts, sinon Pencil + 1 doigt = pinch / « annuler » parasite.
        const fingers = fingerTouches(e.touches);

        // Rejet de paume : tant que le stylet dessine (ou vient de lever),
        // les doigts posés n'ont aucun effet (ni pan, ni pinch, ni « annuler »).
        if (pencilLayerRef.current?.isPenBusy()) {
          pinchRef.current    = null;
          touchPanRef.current = null;
          multiTapRef.current = null;
          return;
        }

        if (fingers.length >= 3) {
          // 3-finger: clear pinch so move handler doesn't mistake it for 2-finger
          pinchRef.current    = null;
          touchPanRef.current = null;
          multiTapRef.current = { count: 3, startTime: Date.now(), didMove: false };
          return;
        }

        if (fingers.length === 2) {
          multiTapRef.current = { count: 2, startTime: Date.now(), didMove: false };
          touchPanRef.current = null;
          const t0 = fingers[0], t1 = fingers[1];
          const ddx = t0.clientX - t1.clientX, ddy = t0.clientY - t1.clientY;
          const dist = Math.sqrt(ddx * ddx + ddy * ddy);
          const rect = viewport.getBoundingClientRect();
          pinchRef.current = {
            startDist    : dist,
            startZoom    : zoomRef.current,
            startMidViewX: (t0.clientX + t1.clientX) / 2 - rect.left,
            startMidViewY: (t0.clientY + t1.clientY) / 2 - rect.top,
            originPanX   : panRef.current.x,
            originPanY   : panRef.current.y,
          };
          return;
        }

        if (fingers.length === 1) {
          // 1-finger pan — Apple Pencil uses pointer events (separate stream).
          // However, on some iPadOS/browser combinations the Pencil also fires
          // touch events with touchType === "stylus".  Skip pan for stylus
          // touches so drawing doesn't simultaneously move the canvas.
          const t = fingers[0];
          touchPanRef.current = {
            startX : t.clientX,
            startY : t.clientY,
            originX: panRef.current.x,
            originY: panRef.current.y,
          };
          fingerPanStartRef.current = Date.now();
          multiTapRef.current = null;
          return;
        }
        return;
      }

      clearLongPress();

      if (e.touches.length >= 2) multiGestureRef.current = true;

      // ── 3-finger: redo tap (track and wait for touchend) ──
      if (e.touches.length === 3) {
        e.preventDefault();
        multiTapRef.current = { count: 3, startTime: Date.now(), didMove: false };
        return;
      }

      // ── 2-finger: init pinch/zoom + pan ──
      if (e.touches.length === 2) {
        e.preventDefault();
        // Cancel any in-progress react-rnd drag so the selected element doesn't
        // jump when a second finger lands (react-rnd tracks finger 1 as a drag).
        document.dispatchEvent(new PointerEvent('pointerup', {
          bubbles: true, cancelable: true,
          clientX: e.touches[0].clientX, clientY: e.touches[0].clientY,
        }));
        // react-draggable n'écoute que touch*/mouse* : sans ce touchend
        // synthétique (même identifiant de doigt), l'élément continuait de
        // suivre le premier doigt pendant le pinch.
        try {
          document.dispatchEvent(new TouchEvent("touchend", {
            bubbles: true, cancelable: true,
            touches: [], targetTouches: [], changedTouches: [e.touches[0]],
          }));
        } catch { /* TouchEvent non constructible (desktop) */ }
        // Track for 2-finger undo tap
        multiTapRef.current = { count: 2, startTime: Date.now(), didMove: false };
        touchPanRef.current = null;
        // Cancel any in-progress shape draw (second finger interrupted)
        if (touchShapeStartRef.current) {
          touchShapeStartRef.current = null;
          shapeDrawingRef.current = null;
          setShapeDrawing(null);
        }
        clearTouchRubberBand();
        setRubberBand(null);
        const t0 = e.touches[0], t1 = e.touches[1];
        const dx = t0.clientX - t1.clientX, dy = t0.clientY - t1.clientY;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const rect = viewport.getBoundingClientRect();
        pinchRef.current = {
          startDist    : dist,
          startZoom    : zoomRef.current,
          startMidViewX: (t0.clientX + t1.clientX) / 2 - rect.left,
          startMidViewY: (t0.clientY + t1.clientY) / 2 - rect.top,
          originPanX   : panRef.current.x,
          originPanY   : panRef.current.y,
        };
        return;
      }

      // ── 1-finger ──
      if (e.touches.length === 1) {
        // Toucher la planche hors du champ en cours d'édition termine la saisie
        // (le preventDefault ci-dessous empêche le navigateur de retirer le
        // focus lui-même, contrairement au clic souris).
        if (
          activeEl && activeEl !== document.body && viewport.contains(activeEl) &&
          (activeEl.isContentEditable || activeEl.tagName === "TEXTAREA" || activeEl.tagName === "INPUT")
        ) {
          activeEl.blur();
        }
        pinchRef.current = null;
        touchDidPanRef.current = false;
        const touch = e.touches[0];
        const rect  = viewport.getBoundingClientRect();
        const viewX = touch.clientX - rect.left;
        const viewY = touch.clientY - rect.top;

        // Hit-test: find topmost canvas element under the touch
        const canvasX = (viewX - panRef.current.x) / zoomRef.current;
        const canvasY = (viewY - panRef.current.y) / zoomRef.current;
        const sorted = [...elementsRef.current].sort((a, b) => {
          const az = a.type === "sticky" ? a.zIndex + 100_000 : a.zIndex;
          const bz = b.type === "sticky" ? b.zIndex + 100_000 : b.zIndex;
          return bz - az;
        });
        const hitEl = sorted.find(
          (el) => canvasX >= el.x && canvasX <= el.x + el.w && canvasY >= el.y && canvasY <= el.y + el.h
        );
        touchHitIdRef.current = hitEl?.id ?? null;
        longPressFiredRef.current = false;

        if (!hitEl) {
          // ── Empty canvas — route by active tool ──
          touchStartedOnElementRef.current = false;
          e.preventDefault(); // always prevent scroll/zoom and synthetic mouse events

          const tool = activeToolRef.current;

          // ── Text tool: record position, commit placement in onTouchEnd ──
          if (tool === "text") {
            longPressPosRef.current = { clientX: touch.clientX, clientY: touch.clientY };
            // No pan, no rubber band — just wait for lift
            return;
          }

          // ── Shape tools: init touch-draw (move updates preview, lift commits) ──
          if (isShapeTool(tool)) {
            const sx = (viewX - panRef.current.x) / zoomRef.current;
            const sy = (viewY - panRef.current.y) / zoomRef.current;
            touchShapeStartRef.current = { x: sx, y: sy };
            const initState = { startX: sx, startY: sy, endX: sx, endY: sy, shiftLock: false };
            shapeDrawingRef.current = initState;
            setShapeDrawing(initState);
            return;
          }

          // ── Linear tools: tap-to-add-points, double-tap to commit (handled in onTouchEnd) ──
          if (tool === "line" || tool === "arrow") {
            longPressPosRef.current = { clientX: touch.clientX, clientY: touch.clientY };
            return;
          }

          // ── Default (select tool): pan + long-press rubber band ──
          touchPanRef.current = {
            startX : touch.clientX,
            startY : touch.clientY,
            originX: panRef.current.x,
            originY: panRef.current.y,
          };

          // Long-press on empty → rubber band mode (400ms, shorter than element menu)
          longPressPosRef.current = { clientX: touch.clientX, clientY: touch.clientY };
          longPressTimerRef.current = setTimeout(() => {
            longPressTimerRef.current = null;
            if (!longPressPosRef.current) return; // cancelled (finger moved > 10px)
            // Appui long sans glisser : si le doigt se relève sur place, le menu
            // contextuel de la planche s'ouvre (voir onTouchEnd) ; s'il glisse,
            // c'est un rectangle de sélection.
            longPressFiredRef.current = true;
            touchPanRef.current = null; // stop panning, switch to rubber band
            touchRubberBandRef.current = true;
            const r = viewport.getBoundingClientRect();
            const vx = longPressPosRef.current.clientX - r.left;
            const vy = longPressPosRef.current.clientY - r.top;
            touchRubberBandStartRef.current = { vx, vy };
            touchRubberBandRectRef.current  = { sx: vx, sy: vy, ex: vx, ey: vy };
            setRubberBand({ sx: vx, sy: vy, ex: vx, ey: vy });
            if (typeof navigator !== "undefined" && navigator.vibrate) navigator.vibrate(8);
            longPressPosRef.current = null;
          }, 400); // 400ms: snappy enough to not feel accidental

        } else {
          // ── On element ──
          touchStartedOnElementRef.current = true;

          // If the element is NOT selected, allow pan from this touch (lazy: only triggers
          // if the finger actually moves > 4px, so taps still select via synthetic mousedown).
          if (!selectedIdsRef.current.includes(hitEl.id)) {
            touchPanRef.current = {
              startX : touch.clientX,
              startY : touch.clientY,
              originX: panRef.current.x,
              originY: panRef.current.y,
            };
          }

          // Long-press → context menu (600ms, intentional delay)
          longPressPosRef.current = { clientX: touch.clientX, clientY: touch.clientY };
          longPressTimerRef.current = setTimeout(() => {
            longPressTimerRef.current = null;
            if (!longPressPosRef.current) return;
            const { clientX, clientY } = longPressPosRef.current;
            const r = viewport.getBoundingClientRect();
            if (!selectedIdsRef.current.includes(hitEl.id)) {
              selectedIdsRef.current = [hitEl.id];
              setSelectedIds([hitEl.id]);
            }
            touchPanRef.current = null; // don't pan after menu appears
            longPressFiredRef.current = true;
            void r;
            openContextMenuAt(clientX, clientY);
            if (typeof navigator !== "undefined" && navigator.vibrate) navigator.vibrate(8);
            longPressPosRef.current = null;
          }, 600);
        }
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      // Sélection de texte / déplacement du curseur dans le champ édité.
      if (touchInEditableRef.current && e.touches.length === 1) return;
      e.preventDefault();

      // Drawing mode: allow 1-finger pan and 2-finger pinch/pan
      if (drawingModeRef.current) {
        const fingers = fingerTouches(e.touches);
        // Paume posée pendant que le stylet dessine : on ne bouge pas la vue.
        if (pencilLayerRef.current?.isPenBusy()) return;
        if (fingers.length >= 3) {
          // 3-finger move invalidates the redo tap
          if (multiTapRef.current) multiTapRef.current.didMove = true;
        } else if (fingers.length === 2 && pinchRef.current) {
          if (multiTapRef.current) multiTapRef.current.didMove = true;
          const p   = pinchRef.current;
          const t0  = fingers[0], t1 = fingers[1];
          const ddx = t0.clientX - t1.clientX, ddy = t0.clientY - t1.clientY;
          const dist = Math.sqrt(ddx * ddx + ddy * ddy);
          const rect = viewport.getBoundingClientRect();
          const curMidX = (t0.clientX + t1.clientX) / 2 - rect.left;
          const curMidY = (t0.clientY + t1.clientY) / 2 - rect.top;
          const newZoom    = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, p.startZoom * (dist / p.startDist)));
          const canvasMidX = (p.startMidViewX - p.originPanX) / p.startZoom;
          const canvasMidY = (p.startMidViewY - p.originPanY) / p.startZoom;
          const newPanX    = curMidX - canvasMidX * newZoom;
          const newPanY    = curMidY - canvasMidY * newZoom;
          zoomRef.current       = newZoom;
          panRef.current        = { x: newPanX, y: newPanY };
          zoomTargetRef.current = newZoom;
          panTargetRef.current  = { x: newPanX, y: newPanY };
          applyViewTransformRef.current(newPanX, newPanY, newZoom);
          // Pas de setState par frame (re-rendu de tous les éléments) : le
          // % et l'échelle react-rnd sont mis à jour au relâcher.
        } else if (fingers.length === 1 && touchPanRef.current) {
          const touch = fingers[0];
          const p  = touchPanRef.current;
          const dx = touch.clientX - p.startX;
          const dy = touch.clientY - p.startY;
          const np = { x: p.originX + dx, y: p.originY + dy };
          panRef.current       = np;
          panTargetRef.current = np;
          applyViewTransformRef.current(np.x, np.y, zoomRef.current);
        }
        return;
      }

      // ── 2-finger: pinch-zoom + translate simultaneously ──
      if (e.touches.length === 2 && pinchRef.current) {
        // Any 2-finger movement = not a tap
        if (multiTapRef.current) multiTapRef.current.didMove = true;
        const p  = pinchRef.current;
        const t0 = e.touches[0], t1 = e.touches[1];
        const dx = t0.clientX - t1.clientX, dy = t0.clientY - t1.clientY;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const rect = viewport.getBoundingClientRect();
        const curMidX = (t0.clientX + t1.clientX) / 2 - rect.left;
        const curMidY = (t0.clientY + t1.clientY) / 2 - rect.top;
        const newZoom    = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, p.startZoom * (dist / p.startDist)));
        const canvasMidX = (p.startMidViewX - p.originPanX) / p.startZoom;
        const canvasMidY = (p.startMidViewY - p.originPanY) / p.startZoom;
        const newPanX = curMidX - canvasMidX * newZoom;
        const newPanY = curMidY - canvasMidY * newZoom;
        zoomRef.current      = newZoom;
        panRef.current       = { x: newPanX, y: newPanY };
        zoomTargetRef.current = newZoom;
        panTargetRef.current  = { x: newPanX, y: newPanY };
        applyViewTransformRef.current(newPanX, newPanY, newZoom);
        // setDisplayZoom / setRndScale au relâcher seulement (voir onTouchEnd).
        return;
      }

      if (e.touches.length === 1) {
        const touch = e.touches[0];

        // ── Shape drawing: live preview update ──
        if (touchShapeStartRef.current) {
          e.preventDefault();
          const rect = viewport.getBoundingClientRect();
          const vx = touch.clientX - rect.left;
          const vy = touch.clientY - rect.top;
          const cx = (vx - panRef.current.x) / zoomRef.current;
          const cy = (vy - panRef.current.y) / zoomRef.current;
          const prev = shapeDrawingRef.current;
          if (prev) {
            const s = { ...prev, endX: cx, endY: cy };
            shapeDrawingRef.current = s;
            setShapeDrawing(s);
          }
          return;
        }

        // ── Rubber band mode: update the selection rect ──
        if (touchRubberBandRef.current && touchRubberBandStartRef.current) {
          e.preventDefault();
          const rect = viewport.getBoundingClientRect();
          const vx = touch.clientX - rect.left;
          const vy = touch.clientY - rect.top;
          const { vx: sx, vy: sy } = touchRubberBandStartRef.current;
          const rb = { sx, sy, ex: vx, ey: vy };
          touchRubberBandRectRef.current = rb;
          setRubberBand(rb);
          return;
        }

        // ── Pan mode ──
        if (touchPanRef.current) {
          const p  = touchPanRef.current;
          const dx = touch.clientX - p.startX;
          const dy = touch.clientY - p.startY;
          const moved = Math.sqrt(dx * dx + dy * dy);

          // For element-started pans: require > 4px before panning so quick taps
          // still propagate as synthetic mousedown → select. Once the threshold is
          // crossed, e.preventDefault() suppresses the mousedown synthesis at touchend.
          // For empty-canvas pans: no threshold (mousedown already prevented in touchstart).
          if (!touchStartedOnElementRef.current || moved > 4) {
            e.preventDefault();
            touchDidPanRef.current = true;
            const np = { x: p.originX + dx, y: p.originY + dy };
            panRef.current       = np;
            panTargetRef.current  = np;
            applyViewTransformRef.current(np.x, np.y, zoomRef.current);
          }
        }

        // Cancel long-press if finger moves > 10px (allows free panning)
        if (longPressPosRef.current) {
          const ddx = touch.clientX - longPressPosRef.current.clientX;
          const ddy = touch.clientY - longPressPosRef.current.clientY;
          if (Math.sqrt(ddx * ddx + ddy * ddy) > 10) clearLongPress();
        }
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (touchInEditableRef.current) {
        if (e.touches.length === 0) {
          touchInEditableRef.current = false;
          touchStartedOnElementRef.current = false;
        }
        return;
      }
      // Fin d'un pinch : on synchronise enfin l'état React (zoom affiché,
      // échelle react-rnd) une seule fois.
      if (pinchRef.current && e.touches.length < 2) {
        setDisplayZoom(zoomRef.current);
        setRndScale(zoomRef.current);
      }
      // Drawing mode: handle 1-finger pan end + multi-finger taps (undo/redo)
      if (drawingModeRef.current) {
        if (fingerTouches(e.touches).length === 0 && multiTapRef.current && !multiTapRef.current.didMove
            && !pencilLayerRef.current?.isPenBusy()) {
          const elapsed = Date.now() - multiTapRef.current.startTime;
          if (elapsed < 350) {
            if (multiTapRef.current.count === 2) pencilUndoRef.current();
            else if (multiTapRef.current.count === 3) redoRef.current();
          }
        }
        if (fingerTouches(e.touches).length === 0) {
          multiTapRef.current = null;
          pinchRef.current    = null;
          touchPanRef.current = null;
        }
        return;
      }

      // ── Multi-finger tap: undo (2 fingers) / redo (3 fingers) ──
      // Evaluate when the last finger lifts.
      let wasMultiTap = false;
      if (e.touches.length === 0 && multiTapRef.current && !multiTapRef.current.didMove) {
        const elapsed = Date.now() - multiTapRef.current.startTime;
        if (elapsed < 350) {
          wasMultiTap = true;
          if (multiTapRef.current.count === 2) undoRef.current();
          else if (multiTapRef.current.count === 3) redoRef.current();
        }
      }
      if (e.touches.length === 0) multiTapRef.current = null;
      // Un geste à plusieurs doigts (pinch) n'est jamais un « tap » : avant,
      // relever les doigts désélectionnait, ou posait un texte / un point de
      // ligne avec l'outil actif.
      if (multiGestureRef.current && !wasMultiTap) {
        if (e.touches.length === 0) {
          multiGestureRef.current = false;
          clearTouchRubberBand();
          touchPanRef.current = null;
          pinchRef.current     = null;
          touchDidPanRef.current = false;
          touchStartedOnElementRef.current = false;
          clearLongPress();
        }
        return;
      }
      if (e.touches.length === 0) multiGestureRef.current = false;
      // If it was a multi-tap gesture, skip all other end-of-touch logic
      if (wasMultiTap) {
        clearTouchRubberBand();
        touchPanRef.current = null;
        pinchRef.current     = null;
        touchDidPanRef.current = false;
        touchStartedOnElementRef.current = false;
        clearLongPress();
        return;
      }

      // ── Shape tool: commit on finger lift ──
      if (touchShapeStartRef.current) {
        const sd = shapeDrawingRef.current;
        if (sd) {
          const minSz = 8 / zoomRef.current;
          if (Math.abs(sd.endX - sd.startX) > minSz || Math.abs(sd.endY - sd.startY) > minSz) {
            commitShapeRef.current(sd.startX, sd.startY, sd.endX, sd.endY);
          } else {
            // Tap with no drag → place default-sized shape centered on tap
            commitShapeRef.current(sd.startX - 80, sd.startY - 50, sd.startX + 80, sd.startY + 50);
          }
        }
        touchShapeStartRef.current = null;
        shapeDrawingRef.current = null;
        setShapeDrawing(null);
        clearLongPress();
        touchPanRef.current = null;
        touchDidPanRef.current = false;
        touchStartedOnElementRef.current = false;
        return;
      }

      // ── Text tool: place on tap (position from changedTouches) ──
      if (activeToolRef.current === "text" && !touchDidPanRef.current && e.changedTouches.length > 0) {
        const t = e.changedTouches[0];
        const r = viewport.getBoundingClientRect();
        const vx = t.clientX - r.left;
        const vy = t.clientY - r.top;
        const cx = (vx - panRef.current.x) / zoomRef.current;
        const cy = (vy - panRef.current.y) / zoomRef.current;
        // Ouvre le clavier iOS pendant le geste (le champ n'existe pas encore).
        primeVirtualKeyboard();
        placeTextAtRef.current(cx, cy);
        clearLongPress();
        touchPanRef.current = null;
        touchDidPanRef.current = false;
        touchStartedOnElementRef.current = false;
        return;
      }

      // ── Linear tool: tap to add point / double-tap to commit ──
      if ((activeToolRef.current === "line" || activeToolRef.current === "arrow")
          && !touchDidPanRef.current && e.changedTouches.length > 0) {
        const t = e.changedTouches[0];
        const r = viewport.getBoundingClientRect();
        const vx = t.clientX - r.left;
        const vy = t.clientY - r.top;
        const cx = (vx - panRef.current.x) / zoomRef.current;
        const cy = (vy - panRef.current.y) / zoomRef.current;
        const now = Date.now();
        const isDbl = now - linearLastClickRef.current < 500 && linearInProgressRef.current !== null;
        linearLastClickRef.current = now;
        if (isDbl && linearInProgressRef.current) {
          // Double-tap: commit, finalise at tap position
          const pts = linearInProgressRef.current.points;
          const finalPts = pts.length >= 3 ? pts.slice(0, -1) : [...pts];
          if (finalPts.length > 0) finalPts[finalPts.length - 1] = { x: cx, y: cy };
          commitLinearRef.current(finalPts);
        } else if (!linearInProgressRef.current) {
          // First tap: create initial point
          const state = { points: [{ x: cx, y: cy }], cursor: { x: cx, y: cy } };
          linearInProgressRef.current = state;
          setLinearInProgress(state);
        } else {
          // Subsequent tap: add waypoint
          const prev = linearInProgressRef.current;
          const newPts = [...prev.points, { x: cx, y: cy }];
          const state = { points: newPts, cursor: { x: cx, y: cy } };
          linearInProgressRef.current = state;
          setLinearInProgress({ ...state });
        }
        clearLongPress();
        touchPanRef.current = null;
        touchDidPanRef.current = false;
        touchStartedOnElementRef.current = false;
        return;
      }

      // ── Double-tap (téléphone / tablette) ──
      //   sur le vide        → zoom avant ×2 sous le doigt, ou « tout afficher »
      //                        si l'on est déjà zoomé ;
      //   sur un texte       → édition (clavier ouvert pendant le geste) ;
      //   sur un mémo        → édition de son contenu.
      const lifted = e.changedTouches[0];
      if (
        e.type === "touchend" && e.touches.length === 0 && lifted &&
        !touchDidPanRef.current && !touchRubberBandRef.current && !longPressFiredRef.current &&
        activeToolRef.current === "select"
      ) {
        const tap: TapRecord = { t: Date.now(), x: lifted.clientX, y: lifted.clientY, id: touchHitIdRef.current };
        if (isDoubleTap(lastTapRef.current, tap)) {
          lastTapRef.current = null;
          const hit = tap.id ? elementsRef.current.find((el) => el.id === tap.id) : undefined;
          if (!tap.id) {
            const r = viewport.getBoundingClientRect();
            doubleTapZoomRef.current(tap.x - r.left, tap.y - r.top);
          } else if (hit && !hit.locked && hit.type === "text") {
            primeVirtualKeyboard();
            selectedIdsRef.current = [hit.id];
            setSelectedIds([hit.id]);
            setTextEditingId(hit.id);
            textEditingIdRef.current = hit.id;
          } else if (hit && !hit.locked && hit.type === "sticky") {
            const ce = (e.target as HTMLElement | null)?.closest(".canvas-item")
              ?.querySelector<HTMLElement>('[contenteditable="true"]');
            if (ce) {
              ce.focus({ preventScroll: true });
              const range = document.createRange();
              range.selectNodeContents(ce);
              range.collapse(false);
              const sel = window.getSelection();
              sel?.removeAllRanges();
              sel?.addRange(range);
            }
          }
          clearTouchRubberBand();
          touchPanRef.current = null;
          pinchRef.current = null;
          touchDidPanRef.current = false;
          touchStartedOnElementRef.current = false;
          clearLongPress();
          return;
        }
        lastTapRef.current = tap;
      } else if (e.touches.length === 0) {
        lastTapRef.current = null;
      }

      // Finalise rubber band: select elements that intersect the rect
      if (touchRubberBandRef.current && touchRubberBandRectRef.current) {
        const { sx, sy, ex, ey } = touchRubberBandRectRef.current;
        const minVX = Math.min(sx, ex), maxVX = Math.max(sx, ex);
        const minVY = Math.min(sy, ey), maxVY = Math.max(sy, ey);
        if (maxVX - minVX <= 4 && maxVY - minVY <= 4) {
          // Appui long relâché sur place → menu contextuel de la planche
          // (coller, ajouter une photo / un texte ici, tout afficher…).
          const r = viewport.getBoundingClientRect();
          selectedIdsRef.current = [];
          setSelectedIds([]);
          openContextMenuAt(sx + r.left, sy + r.top);
        } else {
          const minCX = (minVX - panRef.current.x) / zoomRef.current;
          const maxCX = (maxVX - panRef.current.x) / zoomRef.current;
          const minCY = (minVY - panRef.current.y) / zoomRef.current;
          const maxCY = (maxVY - panRef.current.y) / zoomRef.current;
          const ids = elementsRef.current
            .filter(el => !el.locked &&
              el.x < maxCX && el.x + el.w > minCX &&
              el.y < maxCY && el.y + el.h > minCY)
            .map(el => el.id);
          selectedIdsRef.current = ids;
          setSelectedIds(ids);
        }
        setRubberBand(null);
      }

      // Tap on empty canvas (no rubber band, no significant pan, not on an element) → deselect
      if (!touchRubberBandRef.current && !touchDidPanRef.current && !touchStartedOnElementRef.current) {
        selectedIdsRef.current = [];
        setSelectedIds([]);
      }

      clearTouchRubberBand();
      touchPanRef.current            = null;
      pinchRef.current               = null;
      touchDidPanRef.current         = false;
      touchStartedOnElementRef.current = false;
      clearLongPress();
    };

    viewport.addEventListener("touchstart",  onTouchStart,  { passive: false });
    viewport.addEventListener("touchmove",   onTouchMove,   { passive: false });
    viewport.addEventListener("touchend",    onTouchEnd);
    viewport.addEventListener("touchcancel", onTouchEnd);
    return () => {
      viewport.removeEventListener("touchstart",  onTouchStart);
      viewport.removeEventListener("touchmove",   onTouchMove);
      viewport.removeEventListener("touchend",    onTouchEnd);
      viewport.removeEventListener("touchcancel", onTouchEnd);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // refs + stable setters — no reactive deps needed

  // ── Block native HTML5 drag inside the canvas viewport ──
  // react-rnd uses mouse events; if the browser enters native drag mode
  // (e.g. from an <img> inside a canvas element), mousemove stops firing
  // and the view freezes. Capturing dragstart and calling preventDefault
  // stops the browser from entering that mode entirely.
  // External drops (files from desktop, library panel items) are unaffected
  // because their dragstart fires OUTSIDE the viewport element.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const prevent = (e: DragEvent) => e.preventDefault();
    viewport.addEventListener("dragstart", prevent, true); // capture phase
    return () => viewport.removeEventListener("dragstart", prevent, true);
  }, []);

  // ── Wheel handler (non-passive) ──
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = viewport.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;

      if (e.ctrlKey || e.metaKey) {
        // Smooth zoom: accumulate into the target each wheel event so rapid scrolling
        // stacks correctly, then the rAF loop lerps the visual state toward the target.
        const factor = e.deltaY > 0 ? 0.92 : 1.08;
        const newTarget = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoomTargetRef.current * factor));
        // Compute new pan so the canvas point under the cursor stays fixed.
        // Use zoomRef (current visual zoom) as the pivot base so the anchor is correct
        // even when the animation hasn't finished yet.
        const cz = zoomRef.current;
        const cp = panRef.current;
        const canvasX = (px - cp.x) / cz;
        const canvasY = (py - cp.y) / cz;
        zoomTargetRef.current = newTarget;
        panTargetRef.current  = { x: px - canvasX * newTarget, y: py - canvasY * newTarget };
        kickZoomAnimation();
      } else {
        // Pan — no lerp (must feel instant). Apply imperatively — no React state update.
        const np = {
          x: panRef.current.x - e.deltaX,
          y: panRef.current.y - e.deltaY,
        };
        panTargetRef.current = np;
        panRef.current = np;
        applyViewTransformRef.current(np.x, np.y, zoomRef.current);
      }
    };

    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", onWheel);
  }, [applyZoom, kickZoomAnimation]);

  // ── Safari : gestes trackpad (Magic Keyboard iPad, Mac) ──
  // Safari n'émet pas de ctrl+molette pour le pinch trackpad mais des
  // `gesture*` propriétaires, qui zoomaient TOUTE la page (barres comprises).
  // On les neutralise partout dans l'éditeur ; sans doigt posé (trackpad), on
  // les traduit en zoom de la planche. Au doigt, les touch* font déjà le travail.
  useEffect(() => {
    let startZoom = 1;
    let touches = 0;
    const onTouch = (e: TouchEvent) => { touches = e.touches.length; };
    type GestureEv = Event & { scale: number; clientX: number; clientY: number };
    const onStart = (e: Event) => {
      e.preventDefault();
      startZoom = zoomTargetRef.current;
    };
    const onChange = (e: Event) => {
      e.preventDefault();
      if (touches > 0) return;
      const g = e as GestureEv;
      const vp = viewportRef.current;
      if (!vp || !g.scale) return;
      const r = vp.getBoundingClientRect();
      const px = (g.clientX ?? r.left + r.width / 2) - r.left;
      const py = (g.clientY ?? r.top + r.height / 2) - r.top;
      applyZoom(startZoom * g.scale, px, py);
    };
    const onEnd = (e: Event) => e.preventDefault();
    document.addEventListener("touchstart", onTouch, { passive: true });
    document.addEventListener("touchend", onTouch, { passive: true });
    document.addEventListener("gesturestart", onStart, { passive: false } as AddEventListenerOptions);
    document.addEventListener("gesturechange", onChange, { passive: false } as AddEventListenerOptions);
    document.addEventListener("gestureend", onEnd, { passive: false } as AddEventListenerOptions);
    return () => {
      document.removeEventListener("touchstart", onTouch);
      document.removeEventListener("touchend", onTouch);
      document.removeEventListener("gesturestart", onStart);
      document.removeEventListener("gesturechange", onChange);
      document.removeEventListener("gestureend", onEnd);
    };
  }, [applyZoom]);

  // ── Group / Ungroup (declared early — used by keyboard handler below) ──
  const handleGroup = useCallback(() => {
    const ids = selectedIdsRef.current;
    if (ids.length < 2) return;
    const groupId = makeId();
    updateElements((prev) =>
      prev.map((el) => (ids.includes(el.id) ? { ...el, groupId } : el))
    );
    setContextMenu(null);
  }, [updateElements]);

  const handleUngroup = useCallback(() => {
    const ids = selectedIdsRef.current;
    updateElements((prev) =>
      prev.map((el) =>
        ids.includes(el.id) ? { ...el, groupId: undefined } : el
      )
    );
    setContextMenu(null);
  }, [updateElements]);

  // ── Zoom-to-fit helper ──
  const zoomToFit = useCallback((targetIds?: string[], opts?: { instant?: boolean; zoomMax?: number }) => {
    const vp = viewportRef.current;
    if (!vp) return;
    const { width, height } = vp.getBoundingClientRect();
    const isSelection = !!targetIds && targetIds.length > 0;
    const targets = isSelection
      ? elementsRef.current.filter((el) => targetIds.includes(el.id))
      : elementsRef.current;
    // Marge adaptée à l'écran (cf. computeFitView). « Tout afficher » ne
    // grossit jamais au-delà de 100 % : une planche presque vide ne doit pas
    // s'ouvrir zoomée à 500 % sur un téléphone.
    const fit = computeFitView(targets, width, height, {
      zoomMin: ZOOM_MIN,
      zoomMax: opts?.zoomMax ?? (isSelection ? ZOOM_MAX : 1),
    });
    if (!fit) return;
    zoomTargetRef.current = fit.zoom;
    panTargetRef.current  = fit.pan;
    if (opts?.instant) {
      if (zoomRafRef.current !== null) { cancelAnimationFrame(zoomRafRef.current); zoomRafRef.current = null; }
      zoomRef.current = fit.zoom;
      panRef.current  = { ...fit.pan };
      applyViewTransformRef.current(fit.pan.x, fit.pan.y, fit.zoom);
      setDisplayZoom(fit.zoom);
      setRndScale(fit.zoom);
      return;
    }
    kickZoomAnimation();
  }, [kickZoomAnimation]);

  // Double-tap sur le vide : zoom ×2 sous le doigt, ou retour à « tout
  // afficher » quand on est déjà nettement plus zoomé que le cadrage global.
  useEffect(() => {
    doubleTapZoomRef.current = (vx: number, vy: number) => {
      const vp = viewportRef.current;
      if (!vp) return;
      const { width, height } = vp.getBoundingClientRect();
      const fit = computeFitView(elementsRef.current, width, height, { zoomMin: ZOOM_MIN, zoomMax: 1 });
      if (fit && zoomRef.current > fit.zoom * 1.25) zoomToFit();
      else applyZoom(Math.min(ZOOM_MAX, Math.max(zoomRef.current * 2, (fit?.zoom ?? 0.5) * 2)), vx, vy);
    };
  }, [zoomToFit, applyZoom]);

  // ── Téléphone : page figée, clavier virtuel ──
  useCanvasPageLock();
  // Translate la vue (px écran) pour garder le champ édité au-dessus du clavier.
  const panViewBy = useCallback((dx: number, dy: number) => {
    panTargetRef.current = { x: panRef.current.x + dx, y: panRef.current.y + dy };
    zoomTargetRef.current = zoomRef.current;
    kickZoomAnimation();
  }, [kickZoomAnimation]);
  useKeepEditableAboveKeyboard(viewportRef, panViewBy);

  /** Recentre la vue sur l'ancre d'un commentaire (bouton « cible » du panneau). */
  const focusPin = useCallback((x: number, y: number) => {
    const vp = viewportRef.current;
    if (!vp) return;
    const { width, height } = vp.getBoundingClientRect();
    const z = zoomTargetRef.current;
    panTargetRef.current = { x: width / 2 - x * z, y: height / 2 - y * z };
    kickZoomAnimation();
  }, [kickZoomAnimation]);

  // ── Duplicate helper (shared by Ctrl+D and Alt+drag) ──
  const duplicateElements = useCallback(
    (ids: string[], offsetX = 20, offsetY = 20): CanvasElement[] => {
      const toDup = elementsRef.current.filter((el) => ids.includes(el.id));
      const groupIdMap = new Map<string, string>();
      return toDup.map((el) => {
        let newGroupId = el.groupId;
        if (el.groupId) {
          if (!groupIdMap.has(el.groupId)) groupIdMap.set(el.groupId, makeId());
          newGroupId = groupIdMap.get(el.groupId)!;
        }
        return { ...el, id: makeId(), groupId: newGroupId,
          x: el.x + offsetX, y: el.y + offsetY,
          zIndex: ++nextZRef.current };
      });
    },
    []
  );

  // ── Ordre d'empilement explicite ──
  // front/back = tout devant / tout derrière ; up/down = un cran (échange avec
  // le voisin immédiat qui chevauche ou non — simple et prévisible).
  const reorderZ = useCallback((mode: "front" | "back" | "up" | "down") => {
    const ids = selectedIdsRef.current.filter((id) => {
      const el = elementsRef.current.find((e) => e.id === id);
      return el && !el.locked;
    });
    if (ids.length === 0) return;
    updateElements((prev) => {
      const sorted = [...prev].sort((a, b) => a.zIndex - b.zIndex);
      const sel = sorted.filter((e) => ids.includes(e.id));
      const rest = sorted.filter((e) => !ids.includes(e.id));
      let order: CanvasElement[];
      if (mode === "front") order = [...rest, ...sel];
      else if (mode === "back") order = [...sel, ...rest];
      else {
        order = [...sorted];
        const idxs = order.map((e, i) => (ids.includes(e.id) ? i : -1)).filter((i) => i >= 0);
        if (mode === "up") {
          for (let k = idxs.length - 1; k >= 0; k--) {
            const i = idxs[k];
            if (i < order.length - 1 && !ids.includes(order[i + 1].id)) [order[i], order[i + 1]] = [order[i + 1], order[i]];
          }
        } else {
          for (const i of idxs) {
            if (i > 0 && !ids.includes(order[i - 1].id)) [order[i], order[i - 1]] = [order[i - 1], order[i]];
          }
        }
      }
      // Renumérotation compacte à partir de 1 (garde les zIndex bornés).
      const zById = new Map(order.map((e, i) => [e.id, i + 1]));
      nextZRef.current = Math.max(nextZRef.current, order.length + 1);
      return prev.map((e) => ({ ...e, zIndex: zById.get(e.id) ?? e.zIndex }));
    });
    setContextMenu(null);
  }, [updateElements]);

  // ── Presse-papiers ──
  // Copie PROFONDE (copier → supprimer → coller fonctionne) + écriture dans le
  // presse-papiers système sous forme JSON marquée : le collage marche entre
  // planches / onglets, et une image copiée ensuite dans l'OS reprend la main.
  const CLIPBOARD_MARK = "__moodboard_elements_v1";
  const pasteCountRef = useRef(0);
  const [hasClipboard, setHasClipboard] = useState(false);
  const copySelection = useCallback(() => {
    const ids = selectedIdsRef.current;
    if (ids.length === 0) return false;
    const els = elementsRef.current.filter((el) => ids.includes(el.id));
    clipboardRef.current = JSON.parse(JSON.stringify(els));
    pasteCountRef.current = 0;
    setHasClipboard(true);
    try {
      void navigator.clipboard?.writeText(JSON.stringify({ [CLIPBOARD_MARK]: true, elements: els })).catch(() => {});
    } catch { /* contexte non sécurisé : presse-papiers interne seulement */ }
    return true;
  }, []);
  const pasteElements = useCallback((source: CanvasElement[]) => {
    if (source.length === 0) return;
    const n = ++pasteCountRef.current;
    const groupIdMap = new Map<string, string>();
    const sorted = [...source].sort((a, b) => a.zIndex - b.zIndex);
    const copies = sorted.map((el) => {
      let gid = el.groupId;
      if (gid) {
        if (!groupIdMap.has(gid)) groupIdMap.set(gid, makeId());
        gid = groupIdMap.get(gid)!;
      }
      return { ...JSON.parse(JSON.stringify(el)), id: makeId(), groupId: gid, locked: false,
        x: el.x + 20 * n, y: el.y + 20 * n, zIndex: ++nextZRef.current } as CanvasElement;
    });
    updateElements((prev) => [...prev, ...copies]);
    const newIds = copies.map((el) => el.id);
    selectedIdsRef.current = newIds;
    setSelectedIds(newIds);
  }, [updateElements]);
  const pasteHandledRef = useRef(false);
  const duplicateSelection = useCallback(() => {
    const copies = duplicateElements(selectedIdsRef.current);
    if (copies.length === 0) return;
    updateElements((prev) => [...prev, ...copies]);
    const ids = copies.map((c) => c.id);
    selectedIdsRef.current = ids;
    setSelectedIds(ids);
  }, [duplicateElements, updateElements]);
  const pasteInternalClipboard = useCallback(() => pasteElements(clipboardRef.current), [pasteElements]);

  // ── Keyboard shortcuts ──
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const inInput = target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable;

      // Track modifier keys (always, even in inputs)
      if (e.key === "Shift") { setShiftHeld(true); shiftHeldRef.current = true; }
      if (e.key === "Alt")   { altHeldRef.current = true; }

      // Nuage 3D ouvert en plein écran : ses propres touches (flèches, R, +/-)
      // ne doivent ni déplacer ni supprimer les images qu'il vient de poser
      // (elles sont sélectionnées), ni annuler en pleine session.
      if (nuageOuvertRef.current) return;

      if (e.code === "Space" && !inInput) {
        e.preventDefault();
        isSpaceDown.current = true;
        setSpaceHeld(true);
        if (!isPanningRef.current) setCursor("grab");
        return;
      }

      if (inInput) return;

      // ── Ctrl / Meta combos ──
      // Touche normalisée : avec Maj (ou Verr. Maj) `e.key` vaut "Z" et non "z"
      // — Ctrl+Maj+Z ne rétablissait rien sous Windows.
      const k = e.key.toLowerCase();
      if (e.ctrlKey || e.metaKey) {
        if (k === "z" && !e.shiftKey) { e.preventDefault(); undo(); return; }
        if (k === "z" &&  e.shiftKey) { e.preventDefault(); redo(); return; }
        if (k === "y") { e.preventDefault(); redo(); return; }

        // Zoom de la planche plutôt que celui du navigateur.
        if (e.key === "=" || e.key === "+" || e.code === "NumpadAdd") {
          e.preventDefault();
          const vp = viewportRef.current;
          if (vp) { const { width, height } = vp.getBoundingClientRect(); applyZoom(zoomTargetRef.current * 1.25, width / 2, height / 2); }
          return;
        }
        if (e.key === "-" || e.code === "NumpadSubtract") {
          e.preventDefault();
          const vp = viewportRef.current;
          if (vp) { const { width, height } = vp.getBoundingClientRect(); applyZoom(zoomTargetRef.current / 1.25, width / 2, height / 2); }
          return;
        }
        if (e.code === "Digit0" || e.code === "Numpad0") {
          e.preventDefault();
          zoomToFit();
          return;
        }

        // Ordre d'empilement : Ctrl+] / Ctrl+[ (+ Maj = tout devant / derrière).
        if (e.code === "BracketRight") { e.preventDefault(); reorderZ(e.shiftKey ? "front" : "up"); return; }
        if (e.code === "BracketLeft")  { e.preventDefault(); reorderZ(e.shiftKey ? "back" : "down"); return; }

        if (k === "a") {
          e.preventDefault();
          const all = elementsRef.current.map((el) => el.id);
          selectedIdsRef.current = all;
          setSelectedIds(all);
          return;
        }

        if (e.key.toLowerCase() === "g") {
          e.preventDefault();
          if (e.shiftKey) handleUngroup(); else handleGroup();
          return;
        }

        // Ctrl+C / Ctrl+X — copie (profonde) de la sélection
        if (k === "c" || k === "x") {
          if (!copySelection()) return;
          e.preventDefault();
          if (k === "x") deleteSelected();
          return;
        }

        // Ctrl+V — on NE bloque PAS l'événement : c'est le gestionnaire
        // `paste` (plus bas) qui décide entre image de l'OS, éléments copiés
        // (même planche ou autre onglet) et presse-papiers interne. Filet si
        // le navigateur n'émet pas `paste` hors champ éditable.
        if (k === "v") {
          if (e.repeat) { e.preventDefault(); return; }
          pasteHandledRef.current = false;
          setTimeout(() => {
            if (!pasteHandledRef.current && clipboardRef.current.length > 0) {
              pasteHandledRef.current = true;
              pasteElements(clipboardRef.current);
            }
          }, 120);
          return;
        }

        // Ctrl+D — duplicate in place
        if (k === "d") {
          e.preventDefault();
          if (e.repeat) return; // prevent runaway duplication on key hold
          const ids = selectedIdsRef.current;
          if (ids.length === 0) return;
          const copies = duplicateElements(ids);
          updateElements((prev) => [...prev, ...copies]);
          const newIds = copies.map((el) => el.id);
          selectedIdsRef.current = newIds;
          setSelectedIds(newIds);
          return;
        }

        // Ctrl+L — toggle lock on selected elements
        if (k === "l") {
          e.preventDefault();
          const ids = selectedIdsRef.current;
          if (ids.length === 0) return;
          const anyUnlocked = elementsRef.current
            .filter((el) => ids.includes(el.id))
            .some((el) => !el.locked);
          updateElements((prev) =>
            prev.map((el) => ids.includes(el.id) ? { ...el, locked: anyUnlocked } : el)
          );
          return;
        }

        return;
      }

      // ── Arrow keys — nudge ──
      if (e.key.startsWith("Arrow")) {
        const ids = selectedIdsRef.current;
        if (ids.length === 0) return;
        // Don't interfere with browser scroll on unrelated keys
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
        const dy = e.key === "ArrowUp"   ? -step : e.key === "ArrowDown"  ? step : 0;
        updateElements((prev) =>
          prev.map((el) =>
            ids.includes(el.id) && !el.locked
              ? { ...el, x: el.x + dx, y: el.y + dy }
              : el
          ),
          { coalesce: `nudge:${ids.join(",")}` }
        );
        return;
      }

      // ── F — zoom to fit (selection or all) ──
      if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        zoomToFit(selectedIdsRef.current.length > 0 ? selectedIdsRef.current : undefined);
        return;
      }

      // ── Shift+1 — zoom 100% at viewport center ──
      // Use e.code (layout-independent) — e.key varies: "!" on QWERTY, "1" on AZERTY, etc.
      if (e.shiftKey && e.code === "Digit1") {
        e.preventDefault();
        const vp = viewportRef.current;
        if (!vp) return;
        const { width, height } = vp.getBoundingClientRect();
        applyZoom(1, width / 2, height / 2);
        return;
      }

      // ── Delete / Backspace ──
      if (e.key === "Delete" || e.key === "Backspace") {
        deleteSelected();
        return;
      }

      // ── Escape ──
      if (e.key === "Escape") {
        // Annule d'abord un épinglage de commentaire en cours
        if (placingCommentRef.current || pendingPinRef.current) {
          setPlacingComment(false);
          setPendingPin(null);
          return;
        }
        // Commit any active text editing (safety net for stuck state)
        if (textEditingIdRef.current) {
          commitTextEdit();
          return;
        }
        // Cancel in-progress drawing first
        if (linearInProgressRef.current) {
          linearInProgressRef.current = null;
          setLinearInProgress(null);
          setActiveTool("select");
          activeToolRef.current = "select";
          return;
        }
        if (shapeDrawingRef.current) {
          shapeDrawingRef.current = null;
          setShapeDrawing(null);
          setActiveTool("select");
          activeToolRef.current = "select";
          return;
        }
        if (activeToolRef.current !== "select") {
          setActiveTool("select");
          activeToolRef.current = "select";
          return;
        }
        setSelectedIds([]);
        selectedIdsRef.current = [];
        setContextMenu(null);
        return;
      }

      // ── Tool shortcuts (only when not editing text) ──
      if (inInput) return;

      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const toolMap: Record<string, typeof activeToolRef.current> = {
          v: "select", r: "rectangle", e: "ellipse", d: "diamond",
          l: "line", a: "arrow", t: "text",
        };
        const mapped = toolMap[e.key.toLowerCase()];
        if (mapped) {
          e.preventDefault();
          // Cancel any in-progress drawing
          linearInProgressRef.current = null; setLinearInProgress(null);
          shapeDrawingRef.current = null; setShapeDrawing(null);
          setActiveTool(mapped);
          activeToolRef.current = mapped;
          return;
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        isSpaceDown.current = false;
        setSpaceHeld(false);
        if (!isPanningRef.current) setCursor("default");
      }
      if (e.key === "Shift") { setShiftHeld(false); shiftHeldRef.current = false; }
      if (e.key === "Alt")   { altHeldRef.current = false; }
    };

    // Alt+Tab / changement de fenêtre : le keyup n'arrive jamais → Alt, Maj
    // ou Espace restaient « coincés » (le glisser suivant dupliquait, etc.).
    const onBlur = () => {
      altHeldRef.current = false;
      shiftHeldRef.current = false;
      setShiftHeld(false);
      if (isSpaceDown.current) {
        isSpaceDown.current = false;
        setSpaceHeld(false);
        if (!isPanningRef.current) setCursor("default");
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [undo, redo, deleteSelected, handleGroup, handleUngroup, duplicateElements, updateElements, zoomToFit, applyZoom, reorderZ, copySelection, pasteElements]);

  // NOTE: textarea focus is handled via ref callback (see JSX below) — no useEffect needed.

  // ── Viewport mouse handlers (pan + rubber band) ──
  const handleViewportMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    // Ignore synthetic mouse events that originate from Apple Pencil in drawing mode
    if (drawingModeRef.current) return;
    // If a text element is being edited, commit it and swallow the click.
    // The user clicked away from the textarea — just finish the edit; don't
    // start a new action (even if the text tool is still active).
    // commitTextEdit() synchronously sets activeToolRef.current = "select", so
    // the rest of the handler (pan / rubber-band / placeTextAt) is skipped.
    if (textEditingIdRef.current) {
      // preventDefault: same reason as the text-tool placement case below —
      // prevents the browser from moving focus to body after the handler, which
      // would trigger a second onBlur → commitTextEdit call.
      e.preventDefault();
      commitTextEdit();
      return;
    }

    // Mode « épingler un commentaire » : le clic pose l'ancre, aucun outil de
    // dessin ni sélection ne s'applique. Lu dans une ref car ce gestionnaire
    // est mémoïsé sans dépendances.
    if (placingCommentRef.current && e.button === 0) {
      e.preventDefault();
      const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
      setPendingPin({
        x: (e.clientX - rect.left - panRef.current.x) / zoomRef.current,
        y: (e.clientY - rect.top - panRef.current.y) / zoomRef.current,
      });
      setPlacingComment(false);
      setSelectedThreadId(null);
      return;
    }

    if (e.button === 1 || (e.button === 0 && isSpaceDown.current)) {
      // Pan
      e.preventDefault();
      isPanningRef.current = true;
      panStart.current = { x: e.clientX, y: e.clientY };
      panOrigin.current = { ...panRef.current };
      setCursor("grabbing");

      const onMove = (ev: MouseEvent) => {
        if (!isPanningRef.current) return;
        const np = {
          x: panOrigin.current.x + (ev.clientX - panStart.current.x),
          y: panOrigin.current.y + (ev.clientY - panStart.current.y),
        };
        panRef.current = np;
        // Keep the smooth-zoom rAF target in sync — without this, any running
        // zoom animation would fight the manual pan and snap back to the old target.
        panTargetRef.current = np;
        applyViewTransformRef.current(np.x, np.y, zoomRef.current);
      };
      const onUp = () => {
        isPanningRef.current = false;
        setCursor(isSpaceDown.current ? "grab" : "default");
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
      return;
    }

    if (e.button === 0) {
      setContextMenu(null);
      const tool = activeToolRef.current;
      const viewport = e.currentTarget as HTMLDivElement;
      const rect = viewport.getBoundingClientRect();

      // ── Text tool: click to place ──
      if (tool === "text") {
        // preventDefault stops the browser's post-mousedown native focus management
        // (which would move focus to document.body, immediately blurring the textarea
        // we are about to create and triggering an unwanted commitTextEdit call).
        e.preventDefault();
        const pos = screenToCanvasRaw(e.clientX, e.clientY);
        placeTextAt(pos.x, pos.y);
        return;
      }

      // ── Shape tools: drag to draw ──
      if (isShapeTool(tool)) {
        e.preventDefault();
        const start = screenToCanvasRaw(e.clientX, e.clientY);
        const initState = { startX: start.x, startY: start.y, endX: start.x, endY: start.y, shiftLock: false };
        shapeDrawingRef.current = initState;
        setShapeDrawing(initState);

        const onMove = (ev: MouseEvent) => {
          const cur = screenToCanvasRaw(ev.clientX, ev.clientY);
          let endX = cur.x;
          let endY = cur.y;
          let shiftLock = false;
          if (ev.shiftKey) {
            // Shift = constrain to square
            const dx = Math.abs(endX - start.x);
            const dy = Math.abs(endY - start.y);
            const side = Math.max(dx, dy);
            endX = start.x + Math.sign(endX - start.x) * side;
            endY = start.y + Math.sign(endY - start.y) * side;
            shiftLock = true;
          }
          const s = { startX: start.x, startY: start.y, endX, endY, shiftLock };
          shapeDrawingRef.current = s;
          setShapeDrawing(s);
        };
        const onUp = (ev: MouseEvent) => {
          const cur = screenToCanvasRaw(ev.clientX, ev.clientY);
          let endX = cur.x;
          let endY = cur.y;
          if (ev.shiftKey) {
            const dx = Math.abs(endX - start.x);
            const dy = Math.abs(endY - start.y);
            const side = Math.max(dx, dy);
            endX = start.x + Math.sign(endX - start.x) * side;
            endY = start.y + Math.sign(endY - start.y) * side;
          }
          const minSz = 8 / zoomRef.current;
          if (Math.abs(endX - start.x) > minSz || Math.abs(endY - start.y) > minSz) {
            commitShape(start.x, start.y, endX, endY);
          } else {
            // Small click = place default-sized shape centered on click
            commitShape(start.x - 80, start.y - 50, start.x + 80, start.y + 50);
          }
          document.removeEventListener("mousemove", onMove);
          document.removeEventListener("mouseup", onUp);
        };
        document.addEventListener("mousemove", onMove);
        document.addEventListener("mouseup", onUp);
        return;
      }

      // ── Linear tools: click to add points, double-click to commit ──
      if (tool === "line" || tool === "arrow") {
        e.preventDefault();
        // Maj : le nouveau point s'aligne à 45° sur le précédent.
        const rawPos = screenToCanvasRaw(e.clientX, e.clientY);
        const prevPts = linearInProgressRef.current?.points;
        const pos = e.shiftKey && prevPts && prevPts.length > 0
          ? snapAngle45(prevPts[prevPts.length - 1], rawPos)
          : rawPos;
        const now = Date.now();
        // Double-click = second click within 500ms AND at least 2 points already placed.
        // Requiring ≥ 2 points prevents silently cancelling a fresh line when the user
        // clicks twice quickly to start (which was treated as double-click + commitLinear
        // with 1 point → silent failure → line disappeared).
        const isDbl = now - linearLastClickRef.current < 500
          && linearInProgressRef.current !== null
          && linearInProgressRef.current.points.length >= 2;
        linearLastClickRef.current = now;

        if (isDbl && linearInProgressRef.current) {
          // Double-click: commit — finalise at the exact click position
          const pts = linearInProgressRef.current.points;
          // Remove the last auto-waypoint added by the previous single click if ≥ 3 pts
          const finalPts = pts.length >= 3 ? pts.slice(0, -1) : [...pts];
          finalPts[finalPts.length - 1] = pos;
          commitLinear(finalPts);
          return;
        }

        if (!linearInProgressRef.current) {
          // First point
          const state = { points: [{ ...pos }], cursor: { ...pos } };
          linearInProgressRef.current = state;
          setLinearInProgress(state);

          const onMove = (ev: MouseEvent) => {
            const raw = screenToCanvasRaw(ev.clientX, ev.clientY);
            if (!linearInProgressRef.current) return;
            const placed = linearInProgressRef.current.points;
            const cur = ev.shiftKey && placed.length > 0 ? snapAngle45(placed[placed.length - 1], raw) : raw;
            // Replace the "ghost" last point with cursor
            const state = { points: linearInProgressRef.current.points, cursor: cur };
            linearInProgressRef.current = state;
            setLinearInProgress({ ...state });
          };
          const onEsc = (ev: KeyboardEvent) => {
            if (ev.key === "Escape") {
              linearInProgressRef.current = null;
              setLinearInProgress(null);
              setActiveTool("select");
              activeToolRef.current = "select";
              document.removeEventListener("mousemove", onMove);
              document.removeEventListener("keydown", onEsc);
            }
          };
          document.addEventListener("mousemove", onMove);
          document.addEventListener("keydown", onEsc);
        } else {
          // Add waypoint at clicked position
          const prev = linearInProgressRef.current;
          const newPts = [...prev.points, { ...pos }];
          const state = { points: newPts, cursor: { ...pos } };
          linearInProgressRef.current = state;
          setLinearInProgress({ ...state });
        }
        return;
      }

      // ── Select tool: rubber band ──
      if (!e.shiftKey) setSelectedIds([]);
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      rubberBandActive.current = true;
      rubberBandStart.current = { sx, sy };
      setRubberBand({ sx, sy, ex: sx, ey: sy });

      const onMove = (ev: MouseEvent) => {
        if (!rubberBandActive.current) return;
        const ex = ev.clientX - rect.left;
        const ey = ev.clientY - rect.top;
        setRubberBand({ sx, sy, ex, ey });
      };
      const onUp = (ev: MouseEvent) => {
        if (!rubberBandActive.current) return;
        rubberBandActive.current = false;
        const ex = ev.clientX - rect.left;
        const ey = ev.clientY - rect.top;
        const cp = panRef.current;
        const cz = zoomRef.current;
        const x1 = (Math.min(sx, ex) - cp.x) / cz;
        const y1 = (Math.min(sy, ey) - cp.y) / cz;
        const x2 = (Math.max(sx, ex) - cp.x) / cz;
        const y2 = (Math.max(sy, ey) - cp.y) / cz;
        const w = x2 - x1;
        const h = y2 - y1;
        if (w > 4 && h > 4) {
          const ids = elementsRef.current
            .filter((el) => el.x < x2 && el.x + el.w > x1 && el.y < y2 && el.y + el.h > y1)
            .map((el) => el.id);
          const nextIds = e.shiftKey ? [...new Set([...selectedIdsRef.current, ...ids])] : ids;
          selectedIdsRef.current = nextIds;
          setSelectedIds(nextIds);
        }
        setRubberBand(null);
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Element drag (multi-select, Shift+axis, Alt+duplicate) ──
  const handleElemDragStart = useCallback((id: string) => {
    const dragged = elementsRef.current.find((el) => el.id === id);
    if (!dragged || dragged.locked) return;
    draggedElementStartPos.current = { x: dragged.x, y: dragged.y };

    // Reset per-drag state
    dragAxisRef.current     = null;
    altDuplicateRef.current = false;
    setDraggingId(id);
    setDragAxisState("both");

    // Use ref (already synchronously updated by handleSelect) and defensively
    // expand to group members in case the group was just formed / ref lagged.
    let ids = selectedIdsRef.current;
    const gid = dragged.groupId;
    if (gid) {
      const members = elementsRef.current
        .filter((el) => el.groupId === gid)
        .map((el) => el.id);
      ids = [...new Set([...ids, ...members])];
    }

    if (ids.includes(id)) {
      const map = new Map<string, { x: number; y: number }>();
      elementsRef.current.forEach((el) => {
        if (ids.includes(el.id)) map.set(el.id, { x: el.x, y: el.y });
      });
      multiDragStartPositions.current = map;
    }

    // Alt+drag: flag intent and show ghost copies at the current positions.
    // Ghosts live in a separate state so they never re-render the Rnd components
    // (which would interrupt the in-progress drag and risk infinite duplication).
    // Real copies are only committed to `elements` at DragStop once a genuine drag
    // is confirmed (movement > 3px threshold).
    if (altHeldRef.current && ids.includes(id)) {
      altDuplicateRef.current = true;
      // Snapshot unlocked selected elements — these are what will be duplicated
      const ghosts = elementsRef.current.filter(
        (el) => ids.includes(el.id) && !el.locked
      );
      setAltDragGhosts(ghosts);
    }
  }, []);

  const handleElemDragStop = useCallback(
    (id: string, newX: number, newY: number) => {
      let dx = newX - draggedElementStartPos.current.x;
      let dy = newY - draggedElementStartPos.current.y;

      // Ignore accidental micro-drags (right-click, click-to-select, etc.)
      if (Math.abs(dx) < 3 && Math.abs(dy) < 3) {
        // Alt was held but no real move → clear flag and ghosts, do nothing
        altDuplicateRef.current = false;
        setAltDragGhosts(null);
        return;
      }

      // Shift+drag: constrain to dominant axis at stop time
      if (shiftHeldRef.current || dragAxisRef.current) {
        const axis = dragAxisRef.current ?? (Math.abs(dx) >= Math.abs(dy) ? "h" : "v");
        if (axis === "h") { dy = 0; newY = draggedElementStartPos.current.y; }
        else              { dx = 0; newX = draggedElementStartPos.current.x; }
      }

      // Reset visual axis constraint on the Rnd component
      setDraggingId(null);
      setDragAxisState("both");

      const ids = selectedIdsRef.current;

      // For multi-element drag: snap the leader's delta and apply it uniformly to all
      // followers so relative positions within the group are perfectly preserved.
      // (Snapping each element independently would round differently → group drifts.)
      const ldr = multiDragStartPositions.current.get(id);
      const sdx = (ids.length > 1 && ldr) ? snap(ldr.x + dx) - ldr.x : dx;
      const sdy = (ids.length > 1 && ldr) ? snap(ldr.y + dy) - ldr.y : dy;

      // Alt+drag duplicate — real drag confirmed.
      // Create copies at the drag-START positions (they stay put) while
      // moving the originals to their drag-END positions.
      // Everything is committed in a single updateElements call to avoid
      // triggering extra re-renders (which was the root cause of infinite duplication
      // when copies were inserted in onDragStart instead of here).
      if (altDuplicateRef.current) {
        altDuplicateRef.current = false;
        setAltDragGhosts(null); // ghosts replaced by real copies below
        const groupIdMap = new Map<string, string>();
        const elementsToDup = elementsRef.current.filter((el) => ids.includes(el.id));
        const copies = elementsToDup.map((el) => {
          let newGroupId = el.groupId;
          if (el.groupId) {
            if (!groupIdMap.has(el.groupId)) groupIdMap.set(el.groupId, makeId());
            newGroupId = groupIdMap.get(el.groupId)!;
          }
          // Copy stays at the original (pre-drag) position
          const start = multiDragStartPositions.current.get(el.id);
          return {
            ...el,
            id: makeId(),
            groupId: newGroupId,
            x: start?.x ?? el.x,
            y: start?.y ?? el.y,
            zIndex: ++nextZRef.current,
          };
        });
        // One atomic update: move originals (skip locked) + insert copies
        updateElements((prev) => {
          const moved = prev.map((el) => {
            if (!ids.includes(el.id)) return el;
            if (el.locked) return el; // locked elements never move
            const s = multiDragStartPositions.current.get(el.id);
            if (!s) return el;
            if (ids.length > 1) return { ...el, x: s.x + sdx, y: s.y + sdy };
            return el.id === id ? { ...el, x: snap(newX), y: snap(newY) } : el;
          });
          return [...moved, ...copies];
        });
        return;
      }

      if (ids.includes(id) && ids.length > 1) {
        updateElements((prev) =>
          prev.map((el) => {
            if (!ids.includes(el.id)) return el;
            if (el.locked) return el; // locked elements never move
            const s = multiDragStartPositions.current.get(el.id);
            if (!s) return el;
            return { ...el, x: s.x + sdx, y: s.y + sdy };
          })
        );
      } else {
        updateElements((prev) =>
          prev.map((el) =>
            el.id === id ? { ...el, x: snap(newX), y: snap(newY) } : el
          )
        );
      }
    },
    [updateElements, snap]
  );

  // Real-time visual update for followers during multi-drag
  // Uses setElements directly (no save, no history) — onDragStop applies snap + saves
  const handleElemDragMove = useCallback((id: string, newX: number, newY: number) => {
    const ids = selectedIdsRef.current;
    let dx = newX - draggedElementStartPos.current.x;
    let dy = newY - draggedElementStartPos.current.y;

    // Shift+drag: determine and lock axis once movement exceeds threshold.
    // Done BEFORE the early-return so single-element drags also lock their axis.
    // We also update dragAxisState so react-rnd's dragAxis prop physically constrains
    // the leader element's visual position in real-time (not just at drop time).
    if (shiftHeldRef.current) {
      if (!dragAxisRef.current && (Math.abs(dx) > 5 || Math.abs(dy) > 5)) {
        dragAxisRef.current = Math.abs(dx) >= Math.abs(dy) ? "h" : "v";
        // "h" = horizontal only → lock react-rnd to x-axis
        // "v" = vertical only   → lock react-rnd to y-axis
        setDragAxisState(dragAxisRef.current === "h" ? "x" : "y");
      }
    }

    if (dragAxisRef.current === "h") dy = 0;
    if (dragAxisRef.current === "v") dx = 0;

    // Update ALL selected elements (including the leader) so the group selection
    // overlay stays visually in sync during drag.  React-rnd also has position
    // controlled by element.x/y — since it already moved there visually, setting
    // the prop to the same value causes no stutter.
    if (!ids.includes(id) || ids.length <= 1) {
      // Single-element drag: just keep leader in sync for group overlay
      setElements((prev) => prev.map((el) =>
        el.id === id ? { ...el, x: newX, y: newY } : el
      ));
      return;
    }

    setElements((prev) =>
      prev.map((el) => {
        if (!ids.includes(el.id)) return el;
        if (el.locked) return el; // locked elements never move
        if (el.id === id) return { ...el, x: newX, y: newY }; // leader: sync state to rnd position
        const s = multiDragStartPositions.current.get(el.id);
        if (!s) return el;
        return { ...el, x: s.x + dx, y: s.y + dy };
      })
    );
  }, []);

  // ── Group resize (multi-select) ──
  type ResizePatch = { x: number; y: number; w: number; h: number; fontSize?: number; autoWidth?: boolean };

  /**
   * Boîte {w, h} d'un TextElement (largeur auto → w mesurée ; largeur fixe →
   * h à la largeur w). Div cachée persistante (textMeasureDivRef) : aucune
   * allocation DOM par appel — utilisable à chaque frame de redimensionnement.
   * Mêmes règles que le rendu (lib/moodboard/text.ts).
   */
  const measureText = useCallback(
    (el: TextElement): { w: number; h: number } => measureTextElement(textMeasureDivRef.current, el),
    []
  );

  /**
   * Applique un redimensionnement à un texte. "scale" : police mise à
   * l'échelle de la zone utile (sans arrondi) → mêmes retours à la ligne ;
   * "width" : police inchangée, largeur fixée (autoWidth → false), le texte
   * se ré-enroule. La hauteur vient toujours de la mesure.
   */
  const resizeTextElement = useCallback(
    (el: TextElement, x: number, y: number, rawW: number, mode: "scale" | "width", start: { w: number; fontSize: number } | null): TextElement => {
      const minW = TEXT_PAD_X * 2 + 4;
      if (mode === "width") {
        const w = Math.max(minW, Math.round(rawW));
        const next: TextElement = { ...el, x, y, w, autoWidth: false };
        return { ...next, h: measureText(next).h };
      }
      const w = Math.max(minW, rawW);
      const fontSize = start ? scaleFontSizeForWidth(start.fontSize, start.w, w) : el.fontSize;
      const next: TextElement = { ...el, x, y, w, fontSize };
      const m = measureText(next);
      return { ...next, w: m.w, h: m.h };
    },
    [measureText]
  );

  const handleGroupResizeUpdate = useCallback(
    (updates: Array<{ id: string; patch: ResizePatch }>) => {
      setElements((prev) =>
        prev.map((el) => {
          const u = updates.find((u) => u.id === el.id);
          if (!u) return el;
          if (el.type === "text" && u.patch.fontSize !== undefined) {
            // Largeur NON arrondie : la police a été calculée pour elle (un
            // arrondi par défaut ferait déborder la dernière lettre).
            const next: TextElement = {
              ...(el as TextElement), x: u.patch.x, y: u.patch.y, w: u.patch.w, fontSize: u.patch.fontSize,
              ...(u.patch.autoWidth === false ? { autoWidth: false } : {}),
            };
            const m = measureText(next);
            return { ...next, w: m.w, h: m.h };
          }
          return { ...el, ...u.patch };
        })
      );
    },
    [measureText]
  );

  const handleGroupResizeCommit = useCallback(
    (updates: Array<{ id: string; patch: ResizePatch }>) => {
      // Snap the group's top-left corner and apply the same delta to every element
      // so relative positions within the group are preserved (independent per-element
      // snapping would round differently and shift elements relative to each other).
      const minX = Math.min(...updates.map((u) => u.patch.x));
      const minY = Math.min(...updates.map((u) => u.patch.y));
      const snapDX = snap(minX) - minX;
      const snapDY = snap(minY) - minY;
      updateElements((prev) =>
        prev.map((el) => {
          const u = updates.find((u) => u.id === el.id);
          if (!u) return el;
          const newW = Math.max(20, Math.round(u.patch.w));
          const sx = u.patch.x + snapDX;
          const sy = u.patch.y + snapDY;
          if (el.type === "text" && u.patch.fontSize !== undefined) {
            const next: TextElement = {
              ...(el as TextElement), x: sx, y: sy, w: u.patch.w, fontSize: u.patch.fontSize,
              ...(u.patch.autoWidth === false ? { autoWidth: false } : {}),
            };
            const m = measureText(next);
            return { ...next, w: m.w, h: m.h };
          }
          return {
            ...el,
            x: sx,
            y: sy,
            // Match the same minimums used in the live preview (GroupResizeOverlay.compute)
            // so the committed state is identical to what the user saw during the drag.
            w: newW,
            h: Math.max(10, Math.round(u.patch.h)),
          };
        })
      );
    },
    [updateElements, snap, measureText]
  );

  const handleElemResize = useCallback(
    (id: string, x: number, y: number, w: number, h: number) => {
      // Lu HORS de l'updater : en StrictMode React rejoue l'updater, et un
      // ref remis à null dedans faisait passer la 2e exécution en mode
      // « largeur » (texte basculé en largeur fixe après un simple coin).
      const start = resizeStartRef.current && resizeStartRef.current.id === id ? resizeStartRef.current : null;
      const textMode: "scale" | "width" = start && start.mode === "scale" && !shiftHeldRef.current ? "scale" : "width";
      resizeStartRef.current = null;
      updateElements((prev) =>
        prev.map((el) => {
          if (el.id !== id) return el;
          const newW = Math.max(40, Math.round(w));
          const base = { ...el, x: snap(x), y: snap(y), w: newW };
          // Text: aspect-ratio resize → scale font; free resize (Shift) → keep font fixed.
          // Height always derived from text reflow at the new (width, fontSize).
          if (el.type === "text") {
            const mode = textMode;
            return resizeTextElement(el as TextElement, snap(x), snap(y), w, mode, start);
          }
          const newH = Math.max(24, Math.round(h));
          return { ...base, h: newH };
        })
      );
    },
    [updateElements, snap, resizeTextElement]
  );

  const handleElemChange = useCallback(
    (updated: CanvasElement) => {
      updateElements((prev) => prev.map((el) => (el.id === updated.id ? updated : el)));
    },
    [updateElements]
  );

  // ── Recadrage d'image (voir ImageCropOverlay / lib/moodboard/imageCrop) ──
  const startImageCrop = useCallback((id: string) => {
    const el = elementsRef.current.find((e) => e.id === id);
    if (!el || el.type !== "image" || el.locked) return;
    selectedIdsRef.current = [id];
    setSelectedIds([id]);
    setContextMenu(null);
    setCroppingId(id);
  }, []);
  // Un seul updateElements → une entrée d'historique (undo/redo) + sauvegarde.
  const commitImageCrop = useCallback(
    (id: string, patch: Partial<ImageElement>) => {
      updateElements((prev) =>
        prev.map((el) => (el.id === id && el.type === "image" ? { ...el, ...patch } : el))
      );
      setCroppingId(null);
    },
    [updateElements]
  );
  const resetImageCrop = useCallback(
    (id: string) => {
      updateElements((prev) =>
        prev.map((el) => (el.id === id && el.type === "image" ? { ...el, ...resetCropPatch(el) } : el))
      );
    },
    [updateElements]
  );

  /** Live resize — no history push, no save schedule (called every rAF during drag) */
  const handleElemResizeLive = useCallback(
    (id: string, x: number, y: number, w: number, h: number) => {
      setElements((prev) =>
        prev.map((el) => {
          if (el.id !== id) return el;
          const newW = Math.max(20, Math.round(w));
          if (el.type === "text") {
            // Coin (sans Maj) → police proportionnelle ; côté ou Maj → largeur seule.
            const start = resizeStartRef.current && resizeStartRef.current.id === id ? resizeStartRef.current : null;
            const mode = start && start.mode === "scale" && !shiftHeldRef.current ? "scale" : "width";
            return resizeTextElement(el as TextElement, x, y, w, mode, start);
          }
          return { ...el, x, y, w: newW, h: Math.max(10, Math.round(h)) };
        })
      );
    },
    [resizeTextElement]
  );

  // ── Toolbar update handler ──
  const handleUpdateMany = useCallback(
    (updates: Array<{ id: string; patch: Record<string, unknown> }>) => {
      // Une rafale de réglages identiques (pipette couleur, curseur
      // d'opacité, taille) = une seule entrée d'historique.
      const coalesce = "props:" + updates
        .map((u) => `${u.id}[${Object.keys(u.patch).sort().join(",")}]`)
        .join("|");
      updateElements((prev) =>
        prev.map((el) => {
          const upd = updates.find((u) => u.id === el.id);
          if (!upd) return el;
          const next = { ...el, ...upd.patch } as CanvasElement;
          // Texte : la hauteur du cadre suit la police (avant, changer la
          // taille / le gras laissait le texte déborder de son cadre).
          // (largeur auto : la largeur suit aussi — police, espacement…)
          if (next.type === "text" && TEXT_LAYOUT_KEYS.some((k) => k in upd.patch)) {
            const t = next as TextElement;
            const m = measureText(t);
            return { ...t, w: m.w, h: m.h };
          }
          return next;
        }),
        { coalesce }
      );
    },
    [updateElements, measureText]
  );

  // Ctrl+B / I / U et Ctrl+Maj+> / < sur les textes sélectionnés.
  useTextShortcuts({ elementsRef, selectedIdsRef, onUpdateMany: handleUpdateMany });

  // ── Pencil stroke handlers ──

  /**
   * Commit a finished stroke as a first-class canvas element.
   * Goes through the normal updateElements pipeline → undo/redo + auto-save for free.
   */
  const handleStrokeAdd = useCallback((stroke: Stroke) => {
    const el = strokeToElement(stroke, ++nextZRef.current);
    updateElements((prev) => [...prev, el]);
  }, [updateElements]);

  /**
   * Gomme : mode « trait » (le trait touché disparaît) ou « zone » (découpe).
   * Tient compte du déplacement/redimensionnement des traits et ignore les
   * éléments verrouillés (voir eraseStrokeElement). Les autres types
   * d'éléments ne sont jamais gommés.
   * History is NOT pushed here — call handleEraseEnd on pencil lift to commit one entry.
   */
  const handleEraseAt = useCallback((cx: number, cy: number, radius: number) => {
    setElements((prev) => {
      let changed = false;
      const next: CanvasElement[] = [];
      for (const el of prev) {
        if (el.type !== "stroke") { next.push(el); continue; }
        const replaced = eraseStrokeElement(el, cx, cy, radius, eraserModeRef.current);
        if (!replaced) { next.push(el); continue; }
        changed = true;
        next.push(...replaced);
      }
      if (!changed) return prev;
      scheduleSave({ canvasData: next });
      return next;
    });
  }, [scheduleSave]);

  /** Rejet de paume : un pan à un doigt démarré juste avant que le stylet se
   *  pose était la paume → on annule ce déplacement parasite. */
  const handlePenStart = useCallback(() => {
    const tp = touchPanRef.current;
    if (tp && Date.now() - fingerPanStartRef.current < 700) {
      const np = { x: tp.originX, y: tp.originY };
      panRef.current       = np;
      panTargetRef.current = np;
      applyViewTransformRef.current(np.x, np.y, zoomRef.current);
    }
    touchPanRef.current = null;
    pinchRef.current    = null;
    multiTapRef.current = null;
  }, []);

  /** Traits de la planche (mémoïsé : PencilLayer ne redessine que s'ils changent). */
  const strokeElements = useMemo(
    () => elements.filter((el): el is StrokeElement => el.type === "stroke"),
    [elements],
  );

  /** Push one history entry after an erasing gesture ends (called on pencil lift). */
  const handleEraseEnd = useCallback(() => {
    pushHistory(elementsRef.current);
  }, [pushHistory]);

  /** Pencil undo = regular canvas undo (strokes are canvas elements). */
  const handlePencilUndo = useCallback(() => undo(), [undo]);

  /** Clear all drawn strokes from the canvas. */
  const handlePencilClear = useCallback(() => {
    updateElements((prev) => prev.filter((el) => el.type !== "stroke"));
  }, [updateElements]);

  // Stable ref so native touch handler (empty dep array) always calls latest undo
  const pencilUndoRef = useRef(undo);
  useEffect(() => { pencilUndoRef.current = undo; }, [undo]);

  // ── Export PNG ──
  const handleExport = useCallback(async () => {
    setExporting(true);
    try {
      await exportMoodboardAsPng(elementsRef.current, background, title, {
        transparent: exportTransparent,
      });
    } finally {
      setExporting(false);
    }
  }, [background, title, exportTransparent]);

  // ── Add element helpers ──
  const getViewportCenter = useCallback((): { x: number; y: number } => {
    const viewport = viewportRef.current;
    if (!viewport) return { x: 400, y: 300 };
    const { width, height } = viewport.getBoundingClientRect();
    return {
      x: snap((width / 2 - panRef.current.x) / zoomRef.current),
      y: snap((height / 2 - panRef.current.y) / zoomRef.current),
    };
  }, [snap]);

  // (L'ancien `addImage` — ajout empilé au centre exact de la vue — est
  // remplacé par `insererDepuisBibliotheque`, plus bas, après screenToCanvas.)

  // (L'ajout depuis le nuage 3D passe lui aussi par `insererDepuisBibliotheque` :
  // voir « Nuage 3D : session d'ajouts », plus bas.)

  // ── Add audio memo (2026-07-14) — même carte carrée partout (300×300 par
  // défaut, redimensionnable comme tout élément du canvas). ──
  const addAudio = useCallback(
    (created: CreatedAudioBlock) => {
      const { x, y } = getViewportCenter();
      const W = 280;
      // Un peu plus haut que la première version (300) pour laisser de la
      // place à la transcription "karaoke" (2026-07-14) sans avoir à
      // redimensionner tout de suite — reste redimensionnable comme tout
      // élément du canvas.
      const H = 360;
      const el: AudioElement = {
        id: makeId(),
        type: "audio",
        x: snap(x - W / 2),
        y: snap(y - H / 2),
        w: W,
        h: H,
        zIndex: ++nextZRef.current,
        audioId: created.id,
        storageKey: created.storageKey,
        durationSec: created.durationSec,
        transcript: created.transcript,
        wordTimings: created.wordTimings ?? null,
        authorName: created.authorName,
        authorImage: created.authorImage,
      };
      updateElements((prev) => [...prev, el]);
      const nextIds = [el.id];
      selectedIdsRef.current = nextIds;
      setSelectedIds(nextIds);
    },
    [getViewportCenter, updateElements, snap]
  );

  // ── Shape commit helper ──
  const commitShape = useCallback(
    (startX: number, startY: number, rawEndX: number, rawEndY: number) => {
      const tool = activeToolRef.current;
      const shapeType: ShapeElement["shape"] = isShapeTool(tool) ? tool : "rectangle";
      const extras = toolExtrasRef.current;
      const x = snap(Math.min(startX, rawEndX));
      const y = snap(Math.min(startY, rawEndY));
      const w = snap(Math.max(SNAP_PX * 2, Math.abs(rawEndX - startX)));
      const h = snap(Math.max(SNAP_PX,     Math.abs(rawEndY - startY)));
      const tp = toolPropsRef.current;
      const el: ShapeElement = {
        id: makeId(), type: "shape", shape: shapeType,
        x, y, w, h,
        zIndex: ++nextZRef.current,
        fillColor: tp.fillColor, strokeColor: tp.strokeColor,
        strokeWidth: tp.strokeWidth, strokeStyle: tp.strokeStyle,
        ...(shapeType === "rectangle" && extras.cornerRadius > 0 ? { cornerRadius: extras.cornerRadius } : {}),
        ...(extras.opacity < 1 ? { opacity: extras.opacity } : {}),
      };
      updateElements((prev) => [...prev, el]);
      const nextIds = [el.id];
      selectedIdsRef.current = nextIds;
      setSelectedIds(nextIds);
      setShapeDrawing(null);
      shapeDrawingRef.current = null;
      setActiveTool("select");
      activeToolRef.current = "select";
    },
    [snap, updateElements]
  );
  useEffect(() => { commitShapeRef.current = commitShape; }, [commitShape]);

  // ── Linear commit helper ──
  const commitLinear = useCallback(
    (absPoints: LinearPoint[]) => {
      if (absPoints.length < 2) {
        setLinearInProgress(null);
        linearInProgressRef.current = null;
        setActiveTool("select");
        activeToolRef.current = "select";
        return;
      }
      const minX = Math.min(...absPoints.map((p) => p.x));
      const minY = Math.min(...absPoints.map((p) => p.y));
      const maxX = Math.max(...absPoints.map((p) => p.x));
      const maxY = Math.max(...absPoints.map((p) => p.y));
      const tp = toolPropsRef.current;
      const sub = activeToolRef.current === "arrow" ? "arrow" : "line";
      const el: LinearElement = {
        id: makeId(), type: "linear", subtype: sub,
        x: snap(minX), y: snap(minY),
        w: Math.max(4, snap(maxX - minX)),
        h: Math.max(4, snap(maxY - minY)),
        zIndex: ++nextZRef.current,
        points: absPoints.map((p) => ({ x: p.x - minX, y: p.y - minY })),
        strokeColor: tp.strokeColor, strokeWidth: tp.strokeWidth, strokeStyle: tp.strokeStyle,
        startArrowhead: sub === "arrow" ? tp.arrowStart : "none",
        endArrowhead:   sub === "arrow" ? tp.arrowEnd   : "none",
        ...(toolExtrasRef.current.route !== "straight" ? { route: toolExtrasRef.current.route } : {}),
        ...(toolExtrasRef.current.opacity < 1 ? { opacity: toolExtrasRef.current.opacity } : {}),
      };
      updateElements((prev) => [...prev, el]);
      const nextIds = [el.id];
      selectedIdsRef.current = nextIds;
      setSelectedIds(nextIds);
      setLinearInProgress(null);
      linearInProgressRef.current = null;
      setActiveTool("select");
      activeToolRef.current = "select";
    },
    [snap, updateElements]
  );
  useEffect(() => { commitLinearRef.current = commitLinear; }, [commitLinear]);

  // ── Text tool placement ──
  const placeTextAt = useCallback(
    (canvasX: number, canvasY: number) => {
      const tp = toolPropsRef.current;
      const lineH = Math.round(tp.fontSize * 1.4);
      const fontFamily = toolFontFamilyRef.current;
      const el: TextElement = {
        id: makeId(), type: "text",
        x: snap(canvasX), y: snap(canvasY),
        w: tp.fontSize + 8, // starts narrow; auto-sized immediately via ref callback
        h: lineH,
        zIndex: ++nextZRef.current,
        content: "",
        fontSize: tp.fontSize,
        color: tp.textColor,
        bold: false, italic: false,
        textAlign: tp.textAlign,
        // Largeur auto : pas de retour à la ligne automatique tant que
        // l'utilisateur n'a pas fixé une largeur (poignée latérale).
        autoWidth: true,
        ...(fontFamily !== "sans" ? { fontFamily } : {}),
      };
      updateElements((prev) => [...prev, el]);
      const nextIds = [el.id];
      selectedIdsRef.current = nextIds;
      setSelectedIds(nextIds);
      // Keep the text tool active while the user is typing — the tool switches to
      // "select" in commitTextEdit (on blur / Escape / click-away), not here.
      // Enter textarea edit mode immediately (Excalidraw-style)
      setTextEditingId(el.id);
      textEditingIdRef.current = el.id;
    },
    [snap, updateElements]
  );
  useEffect(() => { placeTextAtRef.current = placeTextAt; }, [placeTextAt]);

  // ── Commit text edit (called on blur / Escape) ──
  const commitTextEdit = useCallback(() => {
    const id = textEditingIdRef.current;
    if (!id) return;
    // Clear edit state synchronously so viewport handler won't re-enter
    setTextEditingId(null);
    textEditingIdRef.current = null;
    // Switch back to select tool (text tool was kept active during editing)
    setActiveTool("select");
    activeToolRef.current = "select";

    const ta = textareaRef.current;
    const content = ta?.value ?? "";

    if (!content.trim()) {
      // Empty text → delete the placeholder element
      updateElements((prev) => prev.filter((el) => el.id !== id));
      setSelectedIds((prev) => prev.filter((i) => i !== id));
      selectedIdsRef.current = selectedIdsRef.current.filter((i) => i !== id);
    } else {
      updateElements((prev) =>
        prev.map((el) => {
          if (el.id !== id || el.type !== "text") return el;
          // Boîte re-mesurée avec les règles du RENDU (et non lue sur la
          // textarea : offsetWidth arrondi parfois par défaut → la dernière
          // lettre ne tenait plus et passait à la ligne à l'affichage).
          // Largeur fixe : la largeur est conservée, seule la hauteur suit.
          const next: TextElement = { ...(el as TextElement), content };
          const m = measureText(next);
          return { ...next, w: m.w, h: m.h };
        })
      );
    }
  }, [updateElements, measureText]);

  /**
   * Ajuste la textarea d'édition à son contenu. Largeur auto : elle suit la
   * plus longue ligne (pas de retour automatique) ; largeur fixe : elle garde
   * la largeur du bloc et ré-enroule comme le rendu. Mesure = mêmes règles que
   * le rendu (div cachée hors transformation du canvas).
   */
  const autoSizeEditTextarea = useCallback((ta: HTMLTextAreaElement) => {
    const id = textEditingIdRef.current;
    const editEl = elementsRef.current.find((e) => e.id === id);
    if (!editEl || editEl.type !== "text") return;
    const m = measureTextElement(
      textMeasureDivRef.current,
      { ...editEl, content: ta.value || "\u200b" },
      { trailingLine: true },
    );
    // +2 px : place du caret en fin de ligne la plus longue.
    if (isAutoWidthText(editEl)) ta.style.width = Math.max(editEl.fontSize * 0.6 + TEXT_PAD_X * 2, m.w + 2) + "px";
    ta.style.height = Math.max(editEl.fontSize * textLineHeight(editEl), m.h) + "px";
  }, []);

  /** Ref callback STABLE de la textarea : focus + caret en fin une seule fois. */
  const attachEditTextarea = useCallback((ta: HTMLTextAreaElement | null) => {
    textareaRef.current = ta;
    if (!ta) return;
    // Auto-size immediately so the textarea never shows at wrong dimensions.
    autoSizeEditTextarea(ta);
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }, [autoSizeEditTextarea]);

  // Style modifié pendant la saisie (Ctrl+B, taille…) → ré-ajuster la textarea.
  useEffect(() => {
    if (textEditingId && textareaRef.current) autoSizeEditTextarea(textareaRef.current);
  }, [elements, textEditingId, autoSizeEditTextarea]);

  /** Raccourcis de la textarea : Échap, Ctrl+B / I / U, Ctrl+Maj+> / < (bloc entier). */
  const handleEditTextareaKeyDown = useCallback((e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    e.stopPropagation(); // prevent global shortcuts while typing
    if (e.key === "Escape") { e.preventDefault(); commitTextEdit(); return; }
    if (!(e.ctrlKey || e.metaKey)) return;
    const id = textEditingIdRef.current;
    const editEl = elementsRef.current.find((x) => x.id === id);
    if (!editEl || editEl.type !== "text") return;
    const apply = (patch: Partial<TextElement>) => handleUpdateMany([{ id: editEl.id, patch }]);
    const k = e.key.toLowerCase();
    if (k === "b") { e.preventDefault(); apply({ bold: !editEl.bold }); return; }
    if (k === "i") { e.preventDefault(); apply({ italic: !editEl.italic }); return; }
    if (k === "u") { e.preventDefault(); apply({ underline: !editEl.underline }); return; }
    // Ctrl+Maj+> / < (AZERTY : touche < ; QWERTY : Maj+. / Maj+,)
    const up = e.key === ">" || (e.shiftKey && e.code === "Period");
    const down = e.key === "<" || (e.shiftKey && e.code === "Comma");
    if (up || down) {
      e.preventDefault();
      apply({ fontSize: stepFontSize(editEl.fontSize, up ? 1 : -1) });
    }
  }, [commitTextEdit, handleUpdateMany]);

  // ── Drop position conversion ──
  const screenToCanvas = useCallback(
    (clientX: number, clientY: number) => {
      const viewport = viewportRef.current;
      if (!viewport) return { x: 80, y: 80 };
      const rect = viewport.getBoundingClientRect();
      return {
        x: snap((clientX - rect.left - panRef.current.x) / zoomRef.current),
        y: snap((clientY - rect.top - panRef.current.y) / zoomRef.current),
      };
    },
    [snap]
  );

  /** Raw version (no snapping) — used for live drawing preview */
  const screenToCanvasRaw = useCallback(
    (clientX: number, clientY: number) => {
      const viewport = viewportRef.current;
      if (!viewport) return { x: 80, y: 80 };
      const rect = viewport.getBoundingClientRect();
      return {
        x: (clientX - rect.left - panRef.current.x) / zoomRef.current,
        y: (clientY - rect.top - panRef.current.y) / zoomRef.current,
      };
    },
    []
  );

  // ── Upload file → library + canvas ──
  const uploadFile = useCallback(
    async (file: File, canvasX: number, canvasY: number, offsetIdx = 0) => {
      // Detect real dimensions before upload
      let naturalRatio = 16 / 9;
      let naturalW = 0;
      let naturalH = 0;
      try {
        const url = URL.createObjectURL(file);
        await new Promise<void>((resolve) => {
          const img = new window.Image();
          img.onload = () => {
            naturalW = img.naturalWidth;
            naturalH = img.naturalHeight;
            if (naturalW && naturalH) naturalRatio = naturalW / naturalH;
            URL.revokeObjectURL(url);
            resolve();
          };
          img.onerror = () => { URL.revokeObjectURL(url); resolve(); };
          img.src = url;
        });
      } catch { /* ignore */ }

      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/upload/image", { method: "POST", body: fd });
      if (!res.ok) {
        // Avant : échec silencieux (quota, fichier trop lourd…).
        const msg = await res.json().then((j: { error?: string }) => j?.error).catch(() => null);
        setRemoteNotice(msg ? `Import impossible : ${msg}` : res.status === 413 ? "Image trop lourde" : "Import de l'image impossible");
        return;
      }
      const data = (await res.json()) as {
        inspirationId: string;
        image: { storageKey: string; thumbnailKey?: string };
      };
      const title = file.name.replace(/\.[^.]+$/, "").replace(/[-_]/g, " ");
      const W = Math.min(480, Math.max(160, naturalW || 400));
      const H = Math.round(W / naturalRatio);
      const el: ImageElement = {
        id: makeId(),
        type: "image",
        x: snap(canvasX + offsetIdx * 24),
        y: snap(canvasY + offsetIdx * 24),
        w: W,
        h: H,
        zIndex: ++nextZRef.current,
        inspirationId: data.inspirationId,
        storageKey: data.image.storageKey,
        thumbnailKey: data.image.thumbnailKey,
        title,
        aspectRatio: naturalRatio,
      };
      updateElements((prev) => [...prev, el]);
    },
    [updateElements, snap]
  );

  // ── Photos de l'appareil (téléphone : photothèque / appareil photo) ──
  // input file accept="image/*" : iOS et Android proposent eux-mêmes
  // « Photothèque », « Prendre une photo » et « Fichiers ». `pos` = point
  // visé en unités canvas (menu contextuel), sinon centre de la vue.
  const openPhotoPicker = useCallback((pos?: { x: number; y: number } | null) => {
    photoTargetPosRef.current = pos ?? null;
    photoInputRef.current?.click();
  }, []);

  const handlePhotoInput = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []).filter((f) => !f.type || f.type.startsWith("image/"));
    e.target.value = ""; // même photo choisie deux fois de suite → nouvel événement
    if (files.length === 0) return;
    const target = photoTargetPosRef.current;
    photoTargetPosRef.current = null;
    const c = getViewportCenter();
    const pos = target ?? { x: c.x - 160, y: c.y - 110 };
    setUploading(true);
    try {
      const results = await Promise.allSettled(files.map((f, i) => uploadFile(f, pos.x, pos.y, i)));
      if (results.some((r) => r.status === "rejected")) setRemoteNotice("Une image n'a pas pu être importée");
    } finally {
      setUploading(false);
    }
  }, [uploadFile, getViewportCenter]);

  // Entrées « ajouter ici » / « tout sélectionner » du menu contextuel de la
  // planche (appui long sur le vide au doigt, clic droit à la souris).
  const menuAddPhotoHere = useCallback(() => {
    openPhotoPicker(contextMenuCanvasPosRef.current);
    setContextMenu(null);
  }, [openPhotoPicker]);
  const menuAddTextHere = useCallback(() => {
    const p = contextMenuCanvasPosRef.current;
    setContextMenu(null);
    if (!p) return;
    if (isTouchDevice) primeVirtualKeyboard();
    placeTextAt(p.x, p.y);
  }, [isTouchDevice, placeTextAt]);
  const menuSelectAll = useCallback(() => {
    const ids = elementsRef.current.map((el) => el.id);
    selectedIdsRef.current = ids;
    setSelectedIds(ids);
    setContextMenu(null);
  }, []);

  // ── Paste Ctrl+V ──
  useEffect(() => {
    const handler = async (e: ClipboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA") {
        pasteHandledRef.current = true;
        return;
      }
      const files = Array.from(e.clipboardData?.items ?? [])
        .filter((it) => it.type.startsWith("image/"))
        .map((it) => it.getAsFile())
        .filter((f): f is File => f !== null);
      if (files.length === 0) {
        // Éléments copiés depuis une planche (celle-ci ou une autre, via le
        // presse-papiers système), sinon presse-papiers interne.
        const text = e.clipboardData?.getData("text/plain") ?? "";
        if (text.includes(CLIPBOARD_MARK)) {
          try {
            const parsed = JSON.parse(text) as { elements?: unknown };
            const els = Array.isArray(parsed.elements)
              ? (parsed.elements as CanvasElement[]).filter((el) => el && typeof el.id === "string" && typeof el.type === "string")
              : [];
            if (els.length > 0) {
              e.preventDefault();
              pasteHandledRef.current = true;
              pasteElements(els);
              return;
            }
          } catch { /* texte quelconque */ }
        }
        if (clipboardRef.current.length > 0 && !pasteHandledRef.current) {
          e.preventDefault();
          pasteHandledRef.current = true;
          pasteElements(clipboardRef.current);
        }
        return;
      }
      e.preventDefault();
      pasteHandledRef.current = true;
      setUploading(true);
      const { x, y } = getViewportCenter();
      try {
        const results = await Promise.allSettled(files.map((f, i) => uploadFile(f, x - 160, y - 110, i)));
        if (results.some((r) => r.status === "rejected")) setRemoteNotice("Une image n'a pas pu être importée");
      } finally {
        setUploading(false);
      }
    };
    window.addEventListener("paste", handler);
    return () => window.removeEventListener("paste", handler);
  }, [uploadFile, getViewportCenter, pasteElements]);

  // ── Insertion depuis le panneau Bibliothèque (une ou plusieurs images) ──
  // `at` (coordonnées écran) : dépôt au curseur / au doigt, le bloc est centré
  // dessus. Sinon : autour du centre de la vue, au premier creux libre — en
  // grille propre s'il y en a plusieurs (lib/moodboard/placement.ts).
  // Les images posées sont sélectionnées : on peut les déplacer d'un geste.
  const insererDepuisBibliotheque = useCallback(
    (items: LibraryAddPayload[], at?: { clientX: number; clientY: number }): string[] => {
      if (items.length === 0) return [];
      let centre = at ? screenToCanvas(at.clientX, at.clientY) : getViewportCenter();
      // Mobile : la bottom-sheet masque le bas de la vue → on vise le centre
      // de la partie visible, au-dessus d'elle.
      if (!at) {
        const vp = viewportRef.current?.getBoundingClientRect();
        const sheet = document.querySelector("[data-library-panel]")?.getBoundingClientRect();
        if (vp && sheet && sheet.top > vp.top && sheet.top < vp.bottom && sheet.width >= vp.width - 1) {
          centre = screenToCanvas(vp.left + vp.width / 2, (vp.top + sheet.top) / 2);
        }
      }
      const els = construireImagesBibliotheque(items, {
        centre,
        auCurseur: !!at,
        occupees: elementsRef.current.map((e) => ({ x: e.x, y: e.y, w: e.w, h: e.h })),
        nextZ: () => ++nextZRef.current,
        makeId,
      });
      // Le panneau ne liste que la bibliothèque du visiteur : ces fiches lui
      // sont accessibles, inutile de le redemander au serveur.
      markOwnedInspirations(items.map((i) => i.inspirationId));
      updateElements((prev) => [...prev, ...els]);
      // Ajouts rapprochés (nuage 3D : plusieurs clics avant le prochain rendu) :
      // le suivant doit voir celui-ci comme occupé, sinon ils s'empilent.
      elementsRef.current = [...elementsRef.current, ...els];
      const ids = els.map((e) => e.id);
      selectedIdsRef.current = ids;
      setSelectedIds(ids);
      return ids;
    },
    [screenToCanvas, getViewportCenter, updateElements]
  );

  // ── Nuage 3D : session d'ajouts ──
  // Le nuage insère par le même chemin que le panneau Bibliothèque (taille,
  // grille, sélection, fiches possédées, bottom-sheet mobile). La session
  // entière — de l'ouverture à la fermeture — ne fait qu'UN cran d'annulation,
  // et à la fermeture la vue cadre ce qui vient d'être posé.
  const nuageAncreRef = useRef<CanvasElement[] | null>(null);
  const nuageAjoutsRef = useRef<string[]>([]);

  const ouvrirNuage = useCallback(() => {
    nuageAncreRef.current = historyRef.current[historyIdxRef.current] ?? null;
    nuageAjoutsRef.current = [];
    // Interdit au premier ajout de se fondre dans un geste précédent
    // (regroupement à 700 ms de pushHistory) : l'ancre doit rester intacte.
    lastCoalesceRef.current = null;
    nuageOuvertRef.current = true;
    setNuageOuvert(true);
  }, []);

  const ajouterDepuisNuage = useCallback(
    (items: LibraryAddPayload[]) => {
      nuageAjoutsRef.current.push(...insererDepuisBibliotheque(items));
    },
    [insererDepuisBibliotheque],
  );

  const fermerNuage = useCallback(() => {
    nuageOuvertRef.current = false;
    setNuageOuvert(false);
    const ancre = nuageAncreRef.current;
    nuageAncreRef.current = null;
    if (ancre) {
      const f = fusionnerSession(historyRef.current, historyIdxRef.current, ancre);
      if (f) {
        historyRef.current = f.historique;
        historyIdxRef.current = f.indice;
        lastCoalesceRef.current = null;
      }
    }
    // Seuls les ajouts encore présents (un Ctrl+Z pendant la session a pu en
    // retirer). Zoom plafonné au zoom courant : on recule et on recentre si
    // besoin, sans plonger sur une image seule.
    const presents = new Set(elementsRef.current.map((e) => e.id));
    const ids = nuageAjoutsRef.current.filter((id) => presents.has(id));
    nuageAjoutsRef.current = [];
    if (ids.length === 0) return;
    selectedIdsRef.current = ids;
    setSelectedIds(ids);
    // Après le démontage du nuage : le viewport a retrouvé sa taille.
    requestAnimationFrame(() => zoomToFit(ids, { zoomMax: zoomRef.current }));
  }, [zoomToFit]);

  // ── Remplacer l'image d'un élément (clic droit → « Remplacer l'image… ») ──
  const remplacerImageDepuisBibliotheque = useCallback(
    (item: LibraryAddPayload) => {
      const targetId = libraryReplaceId;
      if (!targetId) return;
      markOwnedInspirations([item.inspirationId]);
      updateElements((prev) =>
        prev.map((el) => (el.id === targetId && el.type === "image" ? remplacerImage(el as ImageElement, item) : el))
      );
      setLibraryReplaceId(null);
    },
    [libraryReplaceId, updateElements]
  );

  /** Ouvre le panneau Bibliothèque dans un mode donné (contexte image). */
  const ouvrirBibliotheque = useCallback((mode: { replaceId?: string; similarTo?: { id: string; title: string } } = {}) => {
    setLibraryReplaceId(mode.replaceId ?? null);
    if (mode.similarTo) setLibrarySimilarTo(mode.similarTo);
    setShowLibrary(true);
    setContextMenu(null);
  }, []);

  // Fermer le panneau sort aussi du mode « remplacer » (sinon il resurgirait
  // à la réouverture suivante).
  const basculerBibliotheque = useCallback((open: boolean) => {
    setShowLibrary(open);
    if (!open) setLibraryReplaceId(null);
  }, []);

  // Raccourcis « / » et Ctrl/⌘+K (voir LibraryDock).
  const demanderFocusBibliotheque = useCallback(() => setLibraryFocusToken((n) => n + 1), []);
  useLibraryShortcut(showLibrary, basculerBibliotheque, demanderFocusBibliotheque);

  // ── Drop handlers ──
  const handleLibraryDrop = useCallback(
    (e: React.DragEvent): boolean => {
      const raw = e.dataTransfer.getData(LIBRARY_DRAG_MIME);
      if (!raw) return false;
      insererDepuisBibliotheque(parseLibraryDragData(raw), { clientX: e.clientX, clientY: e.clientY });
      return true;
    },
    [insererDepuisBibliotheque]
  );

  const handleFileDrop = useCallback(
    async (e: React.DragEvent) => {
      const files = Array.from(e.dataTransfer.files).filter((f) =>
        f.type.startsWith("image/")
      );
      if (files.length === 0) return;
      setUploading(true);
      const { x, y } = screenToCanvas(e.clientX, e.clientY);
      try {
        const results = await Promise.allSettled(files.map((f, i) => uploadFile(f, x - 160, y - 110, i)));
        if (results.some((r) => r.status === "rejected")) setRemoteNotice("Une image n'a pas pu être importée");
      } finally {
        setUploading(false);
      }
    },
    [screenToCanvas, uploadFile]
  );

  const handleDrop = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault();
      setDragOver(false);
      const types = Array.from(e.dataTransfer.types);
      const isExternal = types.includes("Files") || types.includes("application/moodboard-item");
      if (!isExternal) return;
      if (handleLibraryDrop(e)) return;
      await handleFileDrop(e);
    },
    [handleLibraryDrop, handleFileDrop]
  );

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    // Only react to real external drops (files or library items)
    // — NOT to native drag events fired by <img> elements inside the canvas
    const types = Array.from(e.dataTransfer.types);
    const isExternal = types.includes("Files") || types.includes("application/moodboard-item");
    if (!isExternal) {
      e.dataTransfer.dropEffect = "none";
      return;
    }
    e.dataTransfer.dropEffect = "copy";
    setDragOver(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false);
  }, []);

  // ── Metadata changes ──
  const handleTitleChange = (v: string) => {
    setTitle(v);
    titleRef.current = v;
    scheduleSave({ title: v });
  };

  const handleBackgroundChange = (v: string) => {
    setBackground(v);
    backgroundRef.current = v;
    scheduleSave({ background: v });
  };

  // ── Imperative view transform ────────────────────────────────────────────────
  // Applied on every pan/zoom frame without touching React state.
  const applyViewTransform = useCallback((px: number, py: number, z: number) => {
    // 1. Canvas wrapper
    if (canvasWrapperRef.current) {
      canvasWrapperRef.current.style.transform = `translate(${px}px, ${py}px) scale(${z})`;
    }
    // Overlay layer — same transform as canvas so handles/toolbar track it automatically
    if (overlayLayerRef.current) {
      overlayLayerRef.current.style.transform = `translate(${px}px, ${py}px) scale(${z})`;
    }
    // 2. Grid background (backgroundSize + backgroundPosition only; other props stay in JSX)
    const gridSize = GRID_PX * z;
    const vp = viewportRef.current;
    if (vp) {
      vp.style.backgroundSize     = `${gridSize}px ${gridSize}px`;
      vp.style.backgroundPosition = `${px % gridSize}px ${py % gridSize}px`;
    }
    // 3. PencilLayer canvas transform
    pencilLayerRef.current?.notifyPanZoom({ x: px, y: py }, z);
    // 3 bis. Pastilles de commentaires (taille d'écran constante, cf. CommentsLayer)
    commentsLayerRef.current?.notifyPanZoom({ x: px, y: py }, z);
    // 4. Visibility map — only setState when a value actually flips
    if (vp) {
      const vpW = vp.clientWidth;
      const vpH = vp.clientHeight;
      const PAD = 120;
      const newMap: Record<string, boolean> = {};
      let changed = false;
      for (const el of elementsRef.current) {
        if (el.type !== "image") { newMap[el.id] = true; continue; }
        const sx  = px + el.x * z;
        const sy  = py + el.y * z;
        const vis = sx + el.w * z > -PAD && sx < vpW + PAD && sy + el.h * z > -PAD && sy < vpH + PAD;
        newMap[el.id] = vis;
        if (visMapRef.current[el.id] !== vis) changed = true;
      }
      if (changed) { visMapRef.current = newMap; setVisMap({ ...newMap }); }
    }
  }, []);

  // Keep the ref in sync so zoomStepFnRef can always call the latest version.
  applyViewTransformRef.current = applyViewTransform;

  // ── Initial transform on mount ──
  useEffect(() => {
    applyViewTransform(panRef.current.x, panRef.current.y, zoomRef.current);
  }, [applyViewTransform]);

  // ── Barre du haut : fondu sur le bord qui cache des boutons (défilement) ──
  const topBarRef = useRef<HTMLDivElement>(null);
  useScrollFade(topBarRef);

  // ── Dot grid background ──
  const gridStyle: React.CSSProperties = {
    backgroundColor: background,
    backgroundImage: `radial-gradient(circle, rgba(128,128,148,0.22) 1px, transparent 1px)`,
    // Default canvas cursor: custom crosshair SVG (hides OS cursor on empty canvas).
    // Canvas elements override this with their own cursor (react-rnd sets cursor:move).
    cursor: placingComment ? "copy" : cursor === "default" ? CURSOR_CROSSHAIR_CSS : cursor,
  };

  return (
    // h-full (et non h-screen) : l'éditeur remplit le <main> du shell, qui
    // tient compte de la barre d'URL mobile (dvh) et des zones de sécurité.
    <div className="h-full flex flex-col bg-[var(--bg-base)] overflow-hidden">

      {/* Photos de l'appareil — ouvert par openPhotoPicker (menu contextuel,
          barre d'outils). */}
      <input
        ref={photoInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        aria-hidden
        tabIndex={-1}
        onChange={handlePhotoInput}
      />

      {/* « OK » au-dessus du clavier virtuel pendant l'édition d'un texte / mémo. */}
      <KeyboardDoneButton containerRef={viewportRef} enabled={isTouchDevice} />

      {/* ── Notification ponctuelle (conflit fusionné, import en échec…) ── */}
      {remoteNotice && (
        <div
          role="status"
          className="fixed left-1/2 -translate-x-1/2 z-[400] px-3 py-2 rounded-lg text-xs bg-[var(--bg-elevated)] border border-[var(--border-default)] text-[var(--text-primary)] shadow-2xl max-w-[calc(100vw-24px)]"
          style={{ bottom: "calc(env(safe-area-inset-bottom) + 72px)" }}
        >
          {remoteNotice}
        </div>
      )}

      {/* ── Top bar ──
          Mise en page par largeur (sidebar de l'app déduite : 56 px de md à xl) :
          - < md (téléphone, Split View étroit) : retour, titre, état, Biblio,
            Retours, Partager (+ mode dessin dès sm) ; Nuage, Mémo, fond et
            export passent dans le menu « Plus » (EditorTopBarMenu) ;
          - md → lg (iPad portrait, ~778 px utiles) : tout en ligne, icônes seules ;
          - ≥ lg (iPad paysage, desktop) : icônes + libellés.
          Cibles de 44 px au doigt (pointer-coarse), zones de sécurité latérales.
          Filet de sécurité : défilement horizontal avec fondu (useScrollFade). */}
      <div
        ref={topBarRef}
        className="flex-shrink-0 h-11 pointer-coarse:h-14 border-b border-[var(--border-subtle)] flex items-center gap-1 sm:gap-1.5 lg:gap-2 select-none overflow-x-auto scrollbar-none pl-[max(0.5rem,env(safe-area-inset-left))] pr-[max(0.5rem,env(safe-area-inset-right))] sm:pl-[max(1rem,env(safe-area-inset-left))] sm:pr-[max(1rem,env(safe-area-inset-right))]"
        style={{ touchAction: "pan-x" }}
      >
        <button
          onClick={() => router.push(initialData.folderId ? `/moodboards?folder=${encodeURIComponent(initialData.folderId)}` : "/moodboards")}
          className={`${TOPBAR_BTN} text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]`}
          title="Retour aux planches"
          aria-label="Retour aux planches"
        >
          <ArrowLeft size={16} /> <span className="hidden lg:inline">Planches</span>
        </button>

        <span className="text-[var(--border-default)] text-xs flex-shrink-0 hidden lg:inline">|</span>

        <input
          value={title}
          onChange={(e) => handleTitleChange(e.target.value)}
          aria-label="Titre de la planche"
          maxLength={200}
          // min-w : sur téléphone le titre était écrasé à 0 px par les boutons.
          className="flex-1 min-w-[4.5rem] sm:min-w-[7rem] bg-transparent text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-tertiary)] text-ellipsis"
          placeholder="Sans titre"
        />

        <SyncIndicator
          uploading={uploading}
          status={sync.status}
          error={sync.lastError}
          onRetry={sync.flushNow}
        />

        <div className="hidden md:block w-px h-4 bg-[var(--border-subtle)] flex-shrink-0" />

        {/* Background color (dans le menu « Plus » sous md) */}
        <label className={`${TOPBAR_BTN} hidden md:flex cursor-pointer relative`} title="Couleur de fond">
          <span
            className="block w-5 h-5 pointer-coarse:w-7 pointer-coarse:h-7 rounded border border-[var(--border-default)]"
            style={{ backgroundColor: background }}
          />
          <input
            type="color"
            value={background}
            onChange={(e) => handleBackgroundChange(e.target.value)}
            aria-label="Couleur de fond"
            className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
          />
        </label>

        <div className="hidden md:block w-px h-4 bg-[var(--border-subtle)] flex-shrink-0" />

        <button
          onClick={() => basculerBibliotheque(!showLibrary)}
          className={`${TOPBAR_BTN} ${
            showLibrary
              ? "bg-[var(--bg-surface)] text-[var(--text-primary)]"
              : "text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)]"
          }`}
          title="Bibliothèque d'images ( / ou Ctrl+K )"
          aria-label="Bibliothèque d'images"
          aria-pressed={showLibrary}
        >
          <Images size={15} strokeWidth={1.75} /> <span className="hidden lg:inline">Biblio</span>
        </button>

        <button
          onClick={ouvrirNuage}
          // Le survol lance le chargement : la requête prend 2 s là où la
          // scène se monte en 100 ms, autant la couvrir par le geste.
          onMouseEnter={() => setNuagePrecharge(true)}
          onFocus={() => setNuagePrecharge(true)}
          className={`${TOPBAR_BTN} hidden md:flex text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)]`}
          title="Explorer la bibliothèque en nuage 3D"
          aria-label="Nuage 3D de la bibliothèque"
        >
          <Orbit size={15} strokeWidth={1.75} /> <span className="hidden lg:inline">Nuage</span>
        </button>

        <button
          onClick={() => setShowAudioRecorder(true)}
          className={`${TOPBAR_BTN} hidden md:flex text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)]`}
          title="Enregistrer un mémo audio"
          aria-label="Enregistrer un mémo audio"
        >
          <Mic size={15} strokeWidth={1.75} /> <span className="hidden lg:inline">Mémo</span>
        </button>

        <button
          onClick={() => openPhotoPicker()}
          className={`${TOPBAR_BTN} hidden md:flex text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)]`}
          title="Ajouter des photos depuis l'appareil"
          aria-label="Ajouter des photos depuis l'appareil"
        >
          <ImagePlus size={15} strokeWidth={1.75} /> <span className="hidden xl:inline">Photo</span>
        </button>

        <div className="hidden md:block w-px h-4 bg-[var(--border-subtle)] flex-shrink-0" />

        {/* Export group — split button: [↓ PNG | ◫ transparent toggle] (menu « Plus » sous md) */}
        <div className="hidden md:flex items-center flex-shrink-0 rounded-md border border-[var(--border-subtle)] overflow-hidden select-none">
          {/* Download button */}
          <button
            onClick={handleExport}
            disabled={exporting}
            className="flex items-center gap-1.5 px-2.5 py-1 pointer-coarse:min-h-11 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)] transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            title="Exporter en PNG haute résolution"
          >
            {exporting ? (
              <span className="w-3 h-3 border border-current border-t-transparent rounded-full animate-spin" />
            ) : (
              /* Arrow-down-to-tray icon */
              <svg width="11" height="11" viewBox="0 0 11 11" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M5.5 1v6M2.5 5l3 3 3-3"/>
                <path d="M1 9.5h9"/>
              </svg>
            )}
            PNG
          </button>

          {/* Divider */}
          <div className="w-px self-stretch bg-[var(--border-subtle)]" />

          {/* Transparency toggle */}
          <button
            onClick={() => setExportTransparent((v) => !v)}
            title={exportTransparent ? "Fond transparent — cliquer pour opaque" : "Fond opaque — cliquer pour transparent"}
            aria-label="Fond transparent à l'export"
            aria-pressed={exportTransparent}
            className={`px-2 py-1 pointer-coarse:min-h-11 pointer-coarse:min-w-11 flex items-center justify-center transition-colors ${
              exportTransparent
                ? "text-[var(--accent,#a78bfa)] bg-[var(--accent,#a78bfa)]/10 hover:bg-[var(--accent,#a78bfa)]/20"
                : "text-[var(--text-tertiary)] hover:text-[var(--text-secondary)] hover:bg-[var(--bg-surface)]"
            }`}
          >
            {/* Checkerboard — universal symbol for transparency */}
            <svg width="11" height="11" viewBox="0 0 10 10" aria-hidden>
              <rect x="0" y="0" width="5" height="5" fill="currentColor" opacity="0.75"/>
              <rect x="5" y="5" width="5" height="5" fill="currentColor" opacity="0.75"/>
              <rect x="5" y="0" width="5" height="5" fill="currentColor" opacity="0.2"/>
              <rect x="0" y="5" width="5" height="5" fill="currentColor" opacity="0.2"/>
            </svg>
          </button>
        </div>

        {/* Commentaires laissés sur la planche — d'abord ceux des invités du
            lien public, que le propriétaire vient lire ici. */}
        <button
          onClick={() => setShowComments((v) => !v)}
          title="Commentaires de la planche"
          aria-label={`Commentaires de la planche${openThreadCount > 0 ? ` (${openThreadCount} ouverts)` : ""}`}
          aria-pressed={showComments}
          className={`${TOPBAR_BTN} ${
            showComments
              ? "bg-[var(--bg-surface)] text-[var(--text-primary)]"
              : "text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)]"
          }`}
        >
          <MessageSquare size={15} strokeWidth={1.75} /> <span className="hidden lg:inline">Retours</span>
          {openThreadCount > 0 && (
            <span className="min-w-[15px] h-[15px] px-1 rounded-full bg-[var(--accent,#a78bfa)] text-[#1a1a1a] text-[9px] font-bold flex items-center justify-center tabular-nums">
              {openThreadCount}
            </span>
          )}
        </button>

        {/* Partage unifié (visibilité + membres + lien public) — remplace l'ancien
            SharePanel token-only pour n'avoir qu'UN seul bouton Partager. */}
        <div className="flex-shrink-0">
          {/* Seul le propriétaire gère le partage : un éditeur voyait un panneau
              vide dont toutes les actions échouaient en silence. */}
          <ShareButton
            resource="moodboards"
            id={initialData.id}
            allowEditor
            canManage={commenter.isOwner}
            labelClassName="hidden lg:inline"
            buttonClassName="px-2 lg:px-3 min-h-8 min-w-8 pointer-coarse:min-h-11 pointer-coarse:min-w-11"
          />
        </div>

        {/* Mode dessin — Apple Pencil, stylet ou souris (tous appareils ; menu « Plus » sous sm) */}
        {
          <button
            onClick={() => { setDrawingMode((v) => !v); }}
            title={drawingMode ? "Quitter le mode dessin" : "Mode dessin (Apple Pencil, stylet ou souris)"}
            aria-label={drawingMode ? "Quitter le mode dessin" : "Mode dessin"}
            aria-pressed={drawingMode}
            className={`hidden sm:flex flex-shrink-0 transition-colors px-2 py-1 rounded border text-xs pointer-coarse:min-h-11 pointer-coarse:min-w-11 items-center justify-center ${
              drawingMode
                ? "bg-[var(--accent,#a78bfa)]/15 border-[var(--accent,#a78bfa)]/50 text-[var(--accent,#a78bfa)]"
                : "border-[var(--border-subtle)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:border-[var(--border-default)]"
            }`}
          >
            <PenTool size={16} />
          </button>
        }

        {/* Menu « Plus » — sous md uniquement (voir EditorTopBarMenu). */}
        <EditorTopBarMenu
          background={background}
          onBackgroundChange={handleBackgroundChange}
          onExport={handleExport}
          exporting={exporting}
          exportTransparent={exportTransparent}
          onToggleTransparent={() => setExportTransparent((v) => !v)}
          onOpenCloud={ouvrirNuage}
          onPrefetchCloud={() => setNuagePrecharge(true)}
          onRecordMemo={() => setShowAudioRecorder(true)}
          onAddPhoto={() => openPhotoPicker()}
          drawingMode={drawingMode}
          onToggleDrawing={() => setDrawingMode((v) => !v)}
        />
      </div>

      {/* ── Copie locale non enregistrée retrouvée ── */}
      {localBackup && (
        <div className="flex-shrink-0 flex flex-wrap items-center gap-2 px-4 py-2 text-xs bg-amber-500/10 border-b border-amber-500/30 text-amber-200">
          <History size={14} className="flex-shrink-0" />
          <span className="flex-1 min-w-[12rem]">
            Des modifications non enregistrées ont été retrouvées sur cet appareil
            ({new Date(localBackup.savedAt).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })}).
          </span>
          <button
            type="button"
            className="px-2.5 py-1.5 rounded bg-amber-500/25 hover:bg-amber-500/35 text-amber-100"
            onClick={() => {
              const b = localBackup;
              b.canvasData.forEach((e) => knownIdsRef.current.add(e.id));
              elementsRef.current = b.canvasData;
              setElements(b.canvasData);
              pushHistory(b.canvasData);
              nextZRef.current = Math.max(nextZRef.current, ...b.canvasData.map((e) => e.zIndex ?? 0));
              titleRef.current = b.title; setTitle(b.title);
              backgroundRef.current = b.background; setBackground(b.background);
              setLocalBackup(null);
              scheduleSave({ canvasData: b.canvasData, title: b.title, background: b.background });
            }}
          >
            Restaurer
          </button>
          <button
            type="button"
            className="px-2.5 py-1.5 rounded hover:bg-white/10"
            onClick={() => { clearLocalBackup(initialData.id); setLocalBackup(null); }}
          >
            Ignorer
          </button>
        </div>
      )}

      {/* ── Body ── */}
      <div className="flex-1 flex overflow-hidden">

        {/* Nuage 3D — en survol de toute la planche (portail vers le body). */}
        <ImageCloudModal
          open={nuageOuvert}
          precharger={nuagePrecharge}
          onClose={fermerNuage}
          dejaPosees={dejaPosees}
          onAdd={ajouterDepuisNuage}
        />

        {/* Library panel */}
        {showLibrary && (
          <LibraryDock onClose={() => basculerBibliotheque(false)}>
            <LibraryPanel
              onAdd={(items) => insererDepuisBibliotheque(items)}
              onTouchDrop={isTouchDevice ? (items, clientX, clientY) => insererDepuisBibliotheque(items, { clientX, clientY }) : undefined}
              onBoard={dejaPosees}
              replaceTarget={(() => {
                const el = libraryReplaceId ? elements.find((e) => e.id === libraryReplaceId) : null;
                return el && el.type === "image" ? { title: (el as ImageElement).title } : null;
              })()}
              onReplace={remplacerImageDepuisBibliotheque}
              onCancelReplace={() => setLibraryReplaceId(null)}
              similarTo={librarySimilarTo}
              onClearSimilar={() => setLibrarySimilarTo(null)}
              focusToken={libraryFocusToken}
              onClose={() => basculerBibliotheque(false)}
            />
          </LibraryDock>
        )}

        {/* Viewport — infinite canvas */}
        <div
          ref={viewportRef}
          className="flex-1 relative overflow-hidden"
          // isolation: le canvas empile ses propres calques très haut (notes
          // jusqu'à 99999, menu contextuel à 300, pastilles de commentaires à
          // 160). Sans contexte d'empilement propre, ces valeurs concurrencent
          // celles de la page et passent par-dessus les fenêtres modales —
          // les pastilles s'affichaient ainsi au-dessus du panneau Partage.
          // WebkitTouchCallout : pas de menu natif iOS (« Copier », aperçu
          // d'image) à l'appui long — il sert au menu contextuel de l'éditeur.
          style={{ ...gridStyle, touchAction: "none", isolation: "isolate", WebkitTouchCallout: "none", overscrollBehavior: "none" }}
          onMouseDown={handleViewportMouseDown}
          onDragOver={handleDragOver}
          onDrop={handleDrop}
          onDragLeave={handleDragLeave}
        >
          {/* Persistent hidden div for measuring text height at a given width during resize.
              position:fixed removes it from document flow and avoids the canvas transform. */}
          <div
            ref={textMeasureDivRef}
            aria-hidden
            style={{
              position: "fixed", top: -99999, left: -99999,
              visibility: "hidden", pointerEvents: "none",
              whiteSpace: "pre-wrap", wordBreak: "break-word",
              lineHeight: 1.4, padding: "2px 4px", boxSizing: "border-box",
              fontFamily: "inherit",
            }}
          />

          {/* Canvas world (transformed imperatively via canvasWrapperRef) */}
          <div
            ref={canvasWrapperRef}
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              transformOrigin: "0 0",
              width: 0,
              height: 0,
              touchAction: "none",
            }}
          >
            {/* Alt+drag ghost copies — non-interactive overlays at original positions.
                Rendered BEFORE the live elements so they sit below them in z-order. */}
            {altDragGhosts?.map((el) => (
              <div
                key={`ghost-${el.id}`}
                style={{
                  position: "absolute",
                  left: el.x,
                  top: el.y,
                  width: el.w,
                  height: el.h,
                  zIndex: el.type === "sticky" ? el.zIndex + 100000 : el.zIndex,
                  opacity: 0.5,
                  pointerEvents: "none",
                  borderRadius: 8,
                  overflow: "hidden",
                  outline: "1.5px dashed rgba(255,255,255,0.6)",
                  outlineOffset: "0px",
                }}
              >
                <ElementContent element={el} selected={false} onChange={() => {}} zoom={rndScale} isVisible />
              </div>
            ))}

            {elements.map((el) => {
              // When a linear element's point is being dragged, pass the preview element
              // so both the line SVG and the bounding box update live (not just the handles).
              const displayEl = (linearDragPreview && el.id === linearDragPreview.id)
                ? linearDragPreview
                : el;
              return (
              <CanvasItem
                key={el.id}
                element={displayEl}
                selected={selectedIds.includes(el.id)}
                isMultiSelected={selectedIds.length > 1 && selectedIds.includes(el.id)}
                zoom={rndScale}
                isVisible={visMap[el.id] ?? true}
                shiftHeld={shiftHeld}
                spaceHeld={spaceHeld}
                dragAxis={el.id === draggingId ? dragAxisState : "both"}
                forceDragDisabled={isTouchDevice && !selectedIds.includes(el.id)}
                isTouchDevice={isTouchDevice}
                onSelect={(shift) => handleSelect(el.id, shift)}
                onContextMenu={(cx, cy) => {
                  // Le clic droit agit sur l'élément VISÉ : avant, il agissait
                  // sur l'ancienne sélection (clic droit sur B → « Supprimer »
                  // supprimait A).
                  if (!selectedIdsRef.current.includes(el.id)) handleSelect(el.id, false);
                  openContextMenuAt(cx, cy);
                }}
                onChange={handleElemChange}
                onDragStart={() => handleElemDragStart(el.id)}
                onDragMove={(x, y) => handleElemDragMove(el.id, x, y)}
                onDragStop={(x, y) => handleElemDragStop(el.id, x, y)}
                onResize={(x, y, w, h) => handleElemResize(el.id, x, y, w, h)}
                onResizeLive={(x, y, w, h) => handleElemResizeLive(el.id, x, y, w, h)}
                isEditing={(el.type === "text" && el.id === textEditingId) || el.id === shapeLabelEditingId}
                passThrough={activeTool !== "select" || placingComment}
                isCropping={el.id === croppingId}
                onImageCrop={el.type === "image" ? () => startImageCrop(el.id) : undefined}
                onDoubleClick={() => {
                  if (el.type === "text" && !el.locked) {
                    setTextEditingId(el.id);
                    textEditingIdRef.current = el.id;
                  } else if (el.type === "shape" && !el.locked) {
                    setShapeLabelEditingId(el.id);
                  }
                }}
                onResizeStart={(dir) => {
                  if (el.type === "text") {
                    // Coin → mise à l'échelle ; côté (left/right) → largeur seule.
                    const corner = /^(top|bottom)(Left|Right)$/.test(dir);
                    resizeStartRef.current = { id: el.id, w: el.w, h: el.h, fontSize: (el as TextElement).fontSize, mode: corner ? "scale" : "width" };
                  } else {
                    resizeStartRef.current = null;
                  }
                }}
              />
              );
            })}

            {/* ── Shape drawing live preview (canvas-space coords) ── */}
            {shapeDrawing && (() => {
              const x = Math.min(shapeDrawing.startX, shapeDrawing.endX);
              const y = Math.min(shapeDrawing.startY, shapeDrawing.endY);
              const w = Math.max(1, Math.abs(shapeDrawing.endX - shapeDrawing.startX));
              const h = Math.max(1, Math.abs(shapeDrawing.endY - shapeDrawing.startY));
              const sw = toolStrokeWidth;
              const fill = toolFillColor === "transparent" ? "none" : toolFillColor;
              const dash = dashArray(toolStrokeStyle, sw).join(",") || undefined;
              const poly = isShapeTool(activeTool) ? shapePolygon(activeTool, w, h, sw) : null;
              return (
                <div style={{ position: "absolute", left: x, top: y, width: w, height: h, pointerEvents: "none", zIndex: 99999, opacity: toolExtras.opacity }}>
                  <svg width="100%" height="100%" style={{ overflow: "visible", display: "block" }}>
                    {activeTool === "rectangle" && (
                      <rect x={sw/2} y={sw/2} width={`calc(100% - ${sw}px)`} height={`calc(100% - ${sw}px)`}
                        fill={fill} stroke={toolStrokeColor} strokeWidth={sw}
                        strokeDasharray={dash} strokeOpacity={0.75} rx={toolExtras.cornerRadius} />
                    )}
                    {activeTool === "ellipse" && (
                      <ellipse cx="50%" cy="50%"
                        rx={`calc(50% - ${sw/2}px)`} ry={`calc(50% - ${sw/2}px)`}
                        fill={fill} stroke={toolStrokeColor} strokeWidth={sw}
                        strokeDasharray={dash} strokeOpacity={0.75} />
                    )}
                    {poly && (
                      <polygon points={pointsAttr(poly)} fill={fill} stroke={toolStrokeColor}
                        strokeWidth={sw} strokeDasharray={dash} strokeOpacity={0.75} />
                    )}
                  </svg>
                </div>
              );
            })()}

            {/* ── Édition du texte d'une forme (canvas-space coords) ── */}
            {shapeLabelEditingId && (() => {
              const shapeEl = elements.find((e) => e.id === shapeLabelEditingId);
              if (!shapeEl || shapeEl.type !== "shape") return null;
              return (
                <ShapeLabelEditor
                  key={shapeEl.id}
                  element={shapeEl}
                  onCommit={(label) => {
                    setShapeLabelEditingId(null);
                    if ((shapeEl.label ?? "") !== label) {
                      handleElemChange({ ...shapeEl, label: label || undefined });
                    }
                  }}
                  onCancel={() => setShapeLabelEditingId(null)}
                />
              );
            })()}

            {/* ── Text editing overlay (Excalidraw-style, canvas-space coords) ── */}
            {textEditingId && (() => {
              const editEl = elements.find((e) => e.id === textEditingId) as TextElement | undefined;
              if (!editEl || editEl.type !== "text") return null;
              const autoWidth = isAutoWidthText(editEl);
              return (
                <>
                  <textarea
                    key={textEditingId}
                    ref={attachEditTextarea}
                    defaultValue={editEl.content}
                    style={{
                      ...textBoxStyle(editEl),
                      ...textFontStyle(editEl),
                      position: "absolute",
                      left: editEl.x,
                      top: editEl.y,
                      // Width and height are set dynamically by autoSizeTextarea;
                      // editEl.w/h are just the initial fallback before the first paint.
                      // Largeur fixe : + tolérance de retour à la ligne (cf. rendu).
                      width: autoWidth ? editEl.w : editEl.w + TEXT_WRAP_SLACK,
                      height: editEl.h,
                      color: editEl.color,
                      textAlign: editEl.textAlign ?? "left",
                      textDecoration: textContentStyle(editEl).textDecoration,
                      backgroundColor: textBoxStyle(editEl).backgroundColor ?? "transparent",
                      // Contour en outline (et non border) : une bordure de 2 px
                      // rétrécissait la zone de saisie → retours à la ligne
                      // différents du rendu pendant l'édition.
                      border: "none",
                      outline: "2px solid rgba(99,102,241,0.75)",
                      borderRadius: 0,
                      resize: "none",
                      overflow: "hidden",
                      caretColor: editEl.color,
                      whiteSpace: autoWidth ? "pre" : "pre-wrap",
                      overflowWrap: autoWidth ? "normal" : "break-word",
                      zIndex: 999999,
                      pointerEvents: "all",
                    }}
                    onInput={(e) => autoSizeEditTextarea(e.currentTarget)}
                    onBlur={() => commitTextEdit()}
                    onKeyDown={handleEditTextareaKeyDown}
                    onMouseDown={(e) => e.stopPropagation()}
                  />
                </>
              );
            })()}

          </div>

          {/* Rubber band selection rect */}
          {rubberBand &&
            Math.abs(rubberBand.ex - rubberBand.sx) > 3 &&
            Math.abs(rubberBand.ey - rubberBand.sy) > 3 && (
              <div
                className="absolute pointer-events-none border border-[var(--accent,#a78bfa)] bg-[var(--accent,#a78bfa)]/10 z-50"
                style={{
                  left: Math.min(rubberBand.sx, rubberBand.ex),
                  top: Math.min(rubberBand.sy, rubberBand.ey),
                  width: Math.abs(rubberBand.ex - rubberBand.sx),
                  height: Math.abs(rubberBand.ey - rubberBand.sy),
                }}
              />
            )}

          {/* ── Linear creation live preview — viewport-space overlay ── */}
          {linearInProgress && (() => {
            const zoom = zoomRef.current;
            const pan  = panRef.current;
            const toVP = (p: { x: number; y: number }) => ({
              vx: p.x * zoom + pan.x,
              vy: p.y * zoom + pan.y,
            });
            const allVP = [...linearInProgress.points, linearInProgress.cursor].map(toVP);
            // Même géométrie que le rendu final (tracé droit / courbe / coudé).
            const vpPts = allVP.map((p) => ({ x: p.vx, y: p.vy }));
            const previewCmds = linearCommands(vpPts, toolExtras.route);
            const pathD = commandsToD(previewCmds);
            const sw = toolStrokeWidth * zoom;
            return (
              <svg
                style={{
                  position: "absolute",
                  left: 0,
                  top: 0,
                  width: "100%",
                  height: "100%",
                  overflow: "visible",
                  pointerEvents: "none",
                  zIndex: 51,
                }}
              >
                <path
                  d={pathD}
                  fill="none"
                  stroke={toolStrokeColor}
                  strokeWidth={sw}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeOpacity={0.85}
                />
                {linearInProgress.points.map((p, i) => {
                  const vp = toVP(p);
                  return (
                    <circle
                      key={i}
                      cx={vp.vx}
                      cy={vp.vy}
                      r={Math.max(3, 4 * zoom)}
                      fill={toolStrokeColor}
                      stroke="white"
                      strokeWidth={1.5}
                    />
                  );
                })}
                {activeTool === "arrow" && allVP.length >= 2 && (() => {
                  const { start, end } = endAngles(previewCmds);
                  const heads = [
                    start !== null ? arrowheadShape(toolArrowStart, vpPts[0], start, sw) : null,
                    end !== null ? arrowheadShape(toolArrowEnd, vpPts[vpPts.length - 1], end, sw) : null,
                  ];
                  return heads.map((g, i) =>
                    !g ? null
                    : g.kind === "circle" ? <circle key={i} cx={g.cx} cy={g.cy} r={g.r} fill={toolStrokeColor} fillOpacity={0.85} />
                    : g.kind === "polygon" ? <polygon key={i} points={pointsAttr(g.points)} fill={toolStrokeColor} fillOpacity={0.85} />
                    : <polyline key={i} points={pointsAttr(g.points)} fill="none" stroke={toolStrokeColor} strokeWidth={sw}
                        strokeLinecap="round" strokeLinejoin="round" strokeOpacity={0.85} />,
                  );
                })()}
              </svg>
            );
          })()}

          {/* ── Barre d'outils latérale + options de l'outil actif ──
              Extraite dans components/moodboard/EditorToolbar.tsx (mêmes états,
              passés en props). Les options de l'outil texte restent ici. */}
          {!drawingMode && (
            <EditorToolbar
              activeTool={activeTool}
              onToolChange={(tool) => {
                // Cancel any in-progress drawing
                linearInProgressRef.current = null; setLinearInProgress(null);
                shapeDrawingRef.current = null; setShapeDrawing(null);
                setActiveTool(tool);
                activeToolRef.current = tool;
              }}
              isTouchDevice={isTouchDevice}
              toolFillColor={toolFillColor} setToolFillColor={setToolFillColor}
              toolStrokeColor={toolStrokeColor} setToolStrokeColor={setToolStrokeColor}
              toolStrokeWidth={toolStrokeWidth} setToolStrokeWidth={setToolStrokeWidth}
              toolStrokeStyle={toolStrokeStyle} setToolStrokeStyle={setToolStrokeStyle}
              toolArrowStart={toolArrowStart} setToolArrowStart={setToolArrowStart}
              toolArrowEnd={toolArrowEnd} setToolArrowEnd={setToolArrowEnd}
              toolExtras={toolExtras} setToolExtras={setToolExtras}
              textOptions={
                  /* Text color, size, alignment */
                    <>
                      <div className="flex items-center gap-1.5">
                        <span className="text-[10px] text-[var(--text-tertiary)] w-8">Police</span>
                        <div className="flex-1 min-w-0">
                          <FontFamilySelect
                            compact
                            value={toolFontFamily}
                            onChange={(id) => { setToolFontFamily(id); toolFontFamilyRef.current = id; }}
                          />
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-[10px] text-[var(--text-tertiary)] w-8">Coul.</span>
                        <label className="relative cursor-pointer">
                          <div className="w-5 h-5 rounded border border-[var(--border-default)]" style={{ backgroundColor: toolTextColor }} />
                          <input type="color" value={toolTextColor}
                            onChange={(e) => setToolTextColor(e.target.value)}
                            className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
                          />
                        </label>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-[10px] text-[var(--text-tertiary)] w-8">Taille</span>
                        <input type="number" value={toolFontSize} min={6} max={300}
                          onChange={(e) => setToolFontSize(Math.max(6, Number(e.target.value)))}
                          onMouseDown={(e) => e.stopPropagation()}
                          className="w-14 bg-transparent text-[10px] text-[var(--text-primary)] text-center outline-none border border-[var(--border-subtle)] rounded h-5"
                        />
                      </div>
                      {/* Text alignment */}
                      <div className="flex items-center gap-0.5">
                        {(["left", "center", "right"] as const).map((a) => (
                          <button key={a} title={a === "left" ? "Gauche" : a === "center" ? "Centré" : "Droite"}
                            onClick={() => setToolTextAlign(a)}
                            className={`flex-1 h-5 rounded text-[10px] border transition-colors ${
                              toolTextAlign === a
                                ? "border-[var(--accent,#a78bfa)] text-[var(--accent,#a78bfa)]"
                                : "border-[var(--border-subtle)] text-[var(--text-tertiary)] hover:border-[var(--border-default)]"
                            }`}
                          >
                            {a === "left" ? "L" : a === "center" ? "C" : "R"}
                          </button>
                        ))}
                      </div>
                    </>
              }
            />
          )}

          {/* Apple Pencil drawing layer — always mounted so canvas state persists */}
          <PencilLayer
            ref={pencilLayerRef}
            active={drawingMode}
            tool={pencilTool}
            color={pencil.color}
            width={pencil.size}
            opacity={pencil.opacity}
            eraserRadius={pencil.eraserRadius}
            strokeElements={strokeElements}
            onStrokeAdd={handleStrokeAdd}
            onEraseAt={handleEraseAt}
            onEraseEnd={handleEraseEnd}
            onToggleEraser={handleToggleEraser}
            onPenStart={handlePenStart}
            viewportRef={viewportRef}
          />

          {/* Pencil floating toolbar — only shown in drawing mode */}
          {drawingMode && (
            <PencilToolbar
              tool={pencilTool}
              color={pencil.color}
              size={pencil.tool === "eraser" ? pencil.eraserRadius : pencil.size}
              opacity={pencil.opacity}
              eraserMode={pencil.eraserMode}
              recentColors={pencil.recentColors}
              canUndo={strokeElements.length > 0}
              canClear={strokeElements.length > 0}
              onToolChange={setPencilTool}
              onColorChange={pencil.setColor}
              onSizeChange={pencil.setSize}
              onOpacityChange={pencil.setOpacity}
              onEraserModeChange={pencil.setEraserMode}
              onUndo={handlePencilUndo}
              onRedo={redo}
              onClear={handlePencilClear}
              onClose={() => setDrawingMode(false)}
            />
          )}

          {/* Context menu */}
          {contextMenu && (() => {
            const selEls = elements.filter((el) => selectedIds.includes(el.id));
            const hasGroup = selEls.some((el) => el.groupId);
            const canGroup = selectedIds.length > 1;
            const anyLocked = selEls.some((el) => el.locked);
            const allLocked = selEls.length > 0 && selEls.every((el) => el.locked);
            const mod = isMac ? "⌘" : "Ctrl+";
            const toggleLock = () => {
              updateElements((prev) =>
                prev.map((el) =>
                  selectedIds.includes(el.id) ? { ...el, locked: !allLocked } : el
                )
              );
              setContextMenu(null);
            };
            const item = "w-full flex items-center justify-between px-3 py-1.5 pointer-coarse:py-3 pointer-coarse:text-sm text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] transition-colors disabled:opacity-40 disabled:pointer-events-none";
            const kbd = "text-[10px] text-[var(--text-tertiary)] ml-3 pointer-coarse:hidden";
            const sep = <div className="my-1 border-t border-[var(--border-subtle)]" />;
            return (
              <div
                data-role="context-menu"
                className="absolute z-[300] min-w-[200px] max-h-[calc(100%-8px)] overflow-y-auto bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-lg shadow-2xl py-1 text-xs"
                style={{ left: contextMenu.x, top: contextMenu.y }}
                onMouseDown={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
                onContextMenu={(e) => e.preventDefault()}
              >
                {selEls.length > 0 && (
                  <>
                    <button className={item} onClick={() => { copySelection(); setContextMenu(null); }}>
                      <span>Copier</span><kbd className={kbd}>{mod}C</kbd>
                    </button>
                    <button className={item} onClick={() => { if (copySelection()) deleteSelected(); setContextMenu(null); }} disabled={allLocked}>
                      <span>Couper</span><kbd className={kbd}>{mod}X</kbd>
                    </button>
                    <button className={item} onClick={() => { duplicateSelection(); setContextMenu(null); }}>
                      <span>Dupliquer</span><kbd className={kbd}>{mod}D</kbd>
                    </button>
                  </>
                )}
                {hasClipboard && (
                  <button className={item} onClick={() => { pasteInternalClipboard(); setContextMenu(null); }}>
                    <span>Coller</span><kbd className={kbd}>{mod}V</kbd>
                  </button>
                )}
                {/* Image seule : fiche bibliothèque, remplacement, images proches */}
                {selEls.length === 1 && selEls[0].type === "image" && (() => {
                  const img = selEls[0] as ImageElement;
                  const owned = ownedInspirations.has(img.inspirationId);
                  return (
                    <>
                      {sep}
                      <ImageLibraryMenuItems
                        itemClass={item}
                        canOpen={owned}
                        onOpen={() => { openInspirationInLibrary(img.inspirationId); setContextMenu(null); }}
                        onReplace={img.locked ? undefined : () => ouvrirBibliotheque({ replaceId: img.id })}
                        onSimilar={() => ouvrirBibliotheque({ similarTo: { id: img.inspirationId, title: img.title } })}
                      />
                    </>
                  );
                })()}
                {/* Recadrage — image seule sélectionnée */}
                {selEls.length === 1 && selEls[0].type === "image" && (
                  <>
                    {sep}
                    <button className={item} onClick={() => { setContextMenu(null); setCroppingId(selEls[0].id); }} disabled={allLocked}>
                      <span>Recadrer</span><kbd className={kbd}>Double-clic</kbd>
                    </button>
                    {getImageCrop(selEls[0] as ImageElement) && (
                      <button className={item} onClick={() => { resetImageCrop(selEls[0].id); setContextMenu(null); }} disabled={allLocked}>
                        <span>Réinitialiser le recadrage</span>
                      </button>
                    )}
                  </>
                )}
                {selEls.length > 0 && (
                  <>
                    {sep}
                    <button className={item} onClick={() => reorderZ("front")} disabled={allLocked}>
                      <span>Premier plan</span><kbd className={kbd}>{mod}⇧]</kbd>
                    </button>
                    <button className={item} onClick={() => reorderZ("up")} disabled={allLocked}>
                      <span>Avancer</span><kbd className={kbd}>{mod}]</kbd>
                    </button>
                    <button className={item} onClick={() => reorderZ("down")} disabled={allLocked}>
                      <span>Reculer</span><kbd className={kbd}>{mod}[</kbd>
                    </button>
                    <button className={item} onClick={() => reorderZ("back")} disabled={allLocked}>
                      <span>Arrière-plan</span><kbd className={kbd}>{mod}⇧[</kbd>
                    </button>
                  </>
                )}
                {(canGroup || hasGroup) && sep}
                {canGroup && (
                  <button onClick={handleGroup} className={item}>
                    <span>Grouper la sélection</span><kbd className={kbd}>{mod}G</kbd>
                  </button>
                )}
                {hasGroup && (
                  <button onClick={handleUngroup} className={item}>
                    <span>Dégrouper</span><kbd className={kbd}>{mod}⇧G</kbd>
                  </button>
                )}
                {selEls.length > 0 && (
                  <>
                    {sep}
                    <button onClick={toggleLock} className={item}>
                      <span>{anyLocked ? "Déverrouiller" : "Verrouiller"}</span><kbd className={kbd}>{mod}L</kbd>
                    </button>
                    {sep}
                    <button
                      onClick={() => { deleteSelected(); setContextMenu(null); }}
                      disabled={allLocked}
                      className="w-full flex items-center justify-between px-3 py-1.5 pointer-coarse:py-3 pointer-coarse:text-sm text-red-400 hover:bg-red-500/10 hover:text-red-300 transition-colors disabled:opacity-40"
                    >
                      <span>Supprimer</span>
                      <kbd className="text-[10px] ml-3 pointer-coarse:hidden">⌦</kbd>
                    </button>
                  </>
                )}
                {selEls.length === 0 && (
                  <>
                    {/* Ajouts au point visé — surtout utiles au doigt (appui long). */}
                    <button className={item} onClick={menuAddPhotoHere}>
                      <span>Ajouter une photo…</span>
                    </button>
                    <button className={item} onClick={menuAddTextHere}>
                      <span>Ajouter un texte ici</span><kbd className={kbd}>T</kbd>
                    </button>
                    {elements.length > 0 && (
                      <>
                        {sep}
                        <button className={item} onClick={menuSelectAll}>
                          <span>Tout sélectionner</span><kbd className={kbd}>{mod}A</kbd>
                        </button>
                        <button className={item} onClick={() => { zoomToFit(); setContextMenu(null); }}>
                          <span>Tout afficher</span><kbd className={kbd}>F</kbd>
                        </button>
                      </>
                    )}
                  </>
                )}
              </div>
            );
          })()}

          {/* Overlay layer — same CSS transform as canvasWrapper.
              GroupResizeOverlay and ContextualToolbar live here so they track
              the canvas imperatively (zero lag during pan/zoom). */}
          <div
            ref={overlayLayerRef}
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              transformOrigin: "0 0",
              width: 0,
              height: 0,
              zIndex: 99999,
              pointerEvents: "none",
            }}
          >
            {/* GroupResizeOverlay — canvas coordinates, handles inverse-scaled */}
            {selectedIds.length > 0 && (selectedIds.length > 1 || isTouchDevice) && !croppingId && (
              <GroupResizeOverlay
                selectedElements={elements.filter((el) => selectedIds.includes(el.id))}
                zoom={rndScale}
                isTouchDevice={isTouchDevice}
                onUpdate={handleGroupResizeUpdate}
                onCommit={handleGroupResizeCommit}
              />
            )}

            {/* LinearEditOverlay — point handles for single selected linear element */}
            {selectedIds.length === 1 && (() => {
              const el = elements.find((e) => e.id === selectedIds[0] && e.type === "linear");
              if (!el) return null;
              const lin = (linearDragPreview ?? el) as LinearElement;
              return (
                <LinearEditOverlay
                  element={lin}
                  zoom={rndScale}
                  isTouch={isTouchDevice}
                  onChange={(updated) => setLinearDragPreview(updated)}
                  onCommit={(updated) => {
                    setLinearDragPreview(null);
                    handleElemChange(updated);
                  }}
                />
              );
            })()}

            {/* ContextualToolbar — canvas coordinates, inverse-scaled so it stays at
                constant screen size regardless of zoom level */}
            {selectedIds.length > 0 && !croppingId && (() => {
              const selected = elements.filter((el) => selectedIds.includes(el.id));
              if (selected.length === 0) return null;
              const minX = Math.min(...selected.map((el) => el.x));
              const maxX = Math.max(...selected.map((el) => el.x + el.w));
              const minY = Math.min(...selected.map((el) => el.y));
              const maxY = Math.max(...selected.map((el) => el.y + el.h));
              const canvasCenterX = (minX + maxX) / 2;
              // toolbarH in screen px (matches ContextualToolbar's internal constant)
              const toolbarH = isTouchDevice ? 56 : 36;
              // Wrapper placed toolbarH+8 screen-px above selection top (in canvas units)
              const wrapperTop = minY - (toolbarH + 8) / rndScale;
              return (
                <div
                  style={{
                    position: "absolute",
                    left: canvasCenterX,
                    top: wrapperTop,
                    // Counteract the parent's zoom so the toolbar always renders at its
                    // natural screen size, while still tracking the canvas position.
                    transform: `translateX(-50%) scale(${1 / rndScale})`,
                    transformOrigin: "center top",
                    pointerEvents: "all",
                  }}
                >
                  <ContextualToolbar
                    elements={elements}
                    selectedIds={selectedIds}
                    onUpdateMany={handleUpdateMany}
                    onDeleteSelected={deleteSelected}
                    posX={0}
                    posY={toolbarH + 4}
                    isTouchDevice={isTouchDevice}
                    // Si la barre sort par le haut, elle passe sous la sélection.
                    flipBelowOffset={(maxY - minY) * rndScale + toolbarH + 16}
                    imageLibrary={{
                      canOpen: (inspirationId) => ownedInspirations.has(inspirationId),
                      onOpen: openInspirationInLibrary,
                      onReplace: (elementId) => ouvrirBibliotheque({ replaceId: elementId }),
                    }}
                    onEditShapeLabel={(id) => setShapeLabelEditingId(id)}
                    onCropImage={startImageCrop}
                    onResetImageCrop={resetImageCrop}
                  />
                </div>
              );
            })()}

            {/* Mode recadrage d'image (in-place) */}
            {croppingId && (() => {
              const cropEl = elements.find((e) => e.id === croppingId);
              if (!cropEl || cropEl.type !== "image") return null;
              return (
                <ImageCropOverlay
                  key={cropEl.id}
                  element={cropEl}
                  zoom={rndScale}
                  isTouch={isTouchDevice}
                  onCommit={(patch) => commitImageCrop(cropEl.id, patch)}
                  onCancel={() => setCroppingId(null)}
                />
              );
            })()}
          </div>

          {/* Keyboard shortcuts panel — hidden on touch (no physical keyboard) */}
          {!isTouchDevice && <KeyboardShortcutsPanel isMac={isMac} />}

          {/* Zoom controls (bottom-right) — buttons are 40px on touch for easy tapping */}
          <div
            className="absolute z-50 flex items-center gap-1 bg-[var(--bg-elevated)]/90 backdrop-blur border border-[var(--border-default)] rounded-lg px-2 py-1 shadow select-none"
            style={{
              bottom: "max(1rem, env(safe-area-inset-bottom) + 0.5rem)",
              right: "max(1rem, env(safe-area-inset-right) + 0.5rem)",
            }}
          >
            <button
              onClick={() => {
                const vp = viewportRef.current;
                if (!vp) return;
                const r = vp.getBoundingClientRect();
                applyZoom(zoomRef.current * 0.8, r.width / 2, r.height / 2);
              }}
              className={`${isTouchDevice ? "w-11 h-11 text-lg" : "w-5 h-5 text-sm"} text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors`}
              title="Zoom arrière"
            >
              −
            </button>
            <button
              onClick={() => {
                const vp = viewportRef.current;
                if (!vp) return;
                applyZoom(1, vp.getBoundingClientRect().width / 2, vp.getBoundingClientRect().height / 2);
              }}
              className="text-[11px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] w-10 text-center transition-colors"
              title="Zoom 100 %"
            >
              {Math.round(displayZoom * 100)}%
            </button>
            <button
              onClick={() => {
                const vp = viewportRef.current;
                if (!vp) return;
                const r = vp.getBoundingClientRect();
                applyZoom(zoomRef.current * 1.25, r.width / 2, r.height / 2);
              }}
              className={`${isTouchDevice ? "w-11 h-11 text-lg" : "w-5 h-5 text-sm"} text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors`}
              title="Zoom avant"
            >
              +
            </button>
            <button
              onClick={() => zoomToFit()}
              className={`text-[10px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] px-1 transition-colors ${isTouchDevice ? "hidden" : ""}`}
              title="Ajuster à tout"
            >
              Ajuster
            </button>
            {/* Zoom-to-fit on touch */}
            {isTouchDevice && (
              <>
                <div className="w-px h-3 bg-[var(--border-subtle)]" />
                <button
                  onClick={() => zoomToFit()}
                  className="w-11 h-11 text-base text-[var(--text-tertiary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors"
                  title="Ajuster à tout (F)"
                  aria-label="Ajuster à tout"
                >
                  <Maximize size={16} strokeWidth={1.75} />
                </button>
              </>
            )}
          </div>

          {/* Grab cursor hint — desktop only */}
          {cursor === "grab" && !isTouchDevice && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 z-50 pointer-events-none text-[11px] text-[var(--text-tertiary)] bg-[var(--bg-elevated)]/80 px-2 py-1 rounded">
              Espace + glisser pour déplacer
            </div>
          )}

          {/* Drop overlay */}
          {dragOver && (
            <div className="pointer-events-none absolute inset-0 z-[60] flex items-center justify-center border-2 border-dashed border-[var(--accent,#a78bfa)] m-2 rounded-xl">
              <div className="bg-[var(--bg-elevated)]/90 backdrop-blur rounded-xl px-8 py-5 text-sm text-[var(--text-secondary)]">
                Déposer ici
              </div>
            </div>
          )}

          {/* Upload spinner */}
          {uploading && (
            <div className="pointer-events-none absolute top-3 right-3 z-[70] flex items-center gap-2 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-lg px-3 py-2 shadow-lg">
              <div className="w-3 h-3 border-2 border-[var(--accent,#a78bfa)] border-t-transparent rounded-full animate-spin" />
              <span className="text-xs text-[var(--text-secondary)]">Upload en cours…</span>
            </div>
          )}

          {/* Pastilles de commentaires — visibles seulement panneau ouvert, pour
              ne pas encombrer la planche pendant le travail de composition.
              Inertes en mode dessin (le stylet doit tracer, pas cliquer). */}
          {showComments && (
            <CommentsLayer
              ref={commentsLayerRef}
              threads={commentsCtl.threads}
              selectedId={selectedThreadId}
              onSelect={setSelectedThreadId}
              pendingPin={pendingPin}
              disabled={drawingMode}
              getView={() => ({ pan: panRef.current, zoom: zoomRef.current })}
            />
          )}

          {placingComment && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 z-[80] pointer-events-none text-[11px] text-[#1a1a1a] bg-[var(--accent,#a78bfa)] px-2.5 py-1 rounded shadow">
              Clique à l&apos;endroit à commenter — Échap pour annuler
            </div>
          )}
        </div>

        {showComments && (
          <CommentsPanel
            controller={commentsCtl}
            viewerName={commenter.name}
            isOwner={commenter.isOwner}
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

      {/* Mémo audio — même popup d'enregistrement que le carnet de visite
          (VoiceMemoRecorder généralisé, 2026-07-14), pas de file d'attente
          hors ligne côté planches (édition suppose déjà une connexion). */}
      <VoiceMemoRecorder
        uploadUrl={`/api/moodboards/${initialData.id}/audio`}
        open={showAudioRecorder}
        onClose={() => setShowAudioRecorder(false)}
        onCreated={(audio) => { addAudio(audio); setShowAudioRecorder(false); }}
        saveLabel="Ajouter à la planche"
      />
    </div>
  );
}

// ── Canvas Item (react-rnd wrapper) ──────────────────────────────────────────

interface CanvasItemProps {
  element: CanvasElement;
  selected: boolean;
  isMultiSelected: boolean;
  zoom: number;
  shiftHeld: boolean;
  spaceHeld: boolean;
  /** Axis constraint for react-rnd — "x", "y", or "both" (default). Applied to the
   *  leader element during Shift+drag so the constraint is visible in real-time. */
  dragAxis: "both" | "x" | "y";
  /** On touch devices, drag is disabled for unselected elements (tap first to select). */
  forceDragDisabled?: boolean;
  /** On touch devices react-rnd resize handles are replaced by GroupResizeOverlay. */
  isTouchDevice?: boolean;
  /** False when the element is outside the visible viewport — image content is skipped. */
  isVisible?: boolean;
  onSelect: (shift: boolean) => void;
  onContextMenu: (clientX: number, clientY: number) => void;
  onChange: (el: CanvasElement) => void;
  onDragStart: () => void;
  onDragMove: (x: number, y: number) => void;
  onDragStop: (x: number, y: number) => void;
  onResize: (x: number, y: number, w: number, h: number) => void;
  /** Fired during resize drag (no history) — used for live text font-size updates */
  onResizeLive?: (x: number, y: number, w: number, h: number) => void;
  /** True when this text element is currently being edited (hides static content) */
  isEditing?: boolean;
  /** Called on double-click — used to enter text edit mode */
  onDoubleClick?: () => void;
  /** Called when resize drag starts — used to capture initial state for proportional scaling */
  /** `dir` : poignée react-rnd ("right", "bottomLeft"…). */
  onResizeStart?: (dir: string) => void;
  /** Le clic traverse l'élément (outil de création, épinglage). */
  passThrough?: boolean;
  /** Image en cours de recadrage : masquée (l'overlay de recadrage la remplace). */
  isCropping?: boolean;
  /** Image : entrer en mode recadrage (double-clic souris / double-tap doigt). */
  onImageCrop?: () => void;
}

// Indicateur d'enregistrement de la barre du haut. L'état « erreur » est
// volontairement visible (rouge + Réessayer) : avant, un échec réseau ou une
// réponse 4xx/5xx affichait quand même « Sauvegardé ».
function SyncIndicator({ uploading, status, error, onRetry }: {
  uploading: boolean;
  status: SyncStatus;
  error: string | null;
  onRetry: () => void;
}) {
  if (uploading) {
    return (
      <span className="text-[10px] text-[var(--text-tertiary)] flex-shrink-0 flex items-center gap-1" title="Import en cours">
        <Loader2 size={12} className="animate-spin" /> <span className="hidden xl:inline">Import…</span>
      </span>
    );
  }
  if (status === "error" || status === "offline") {
    return (
      <button
        type="button"
        onClick={onRetry}
        title={error ?? (status === "offline" ? "Hors ligne — les modifications seront envoyées au retour du réseau" : "Échec de l'enregistrement")}
        className="flex-shrink-0 flex items-center gap-1 text-[10px] px-1.5 py-0.5 min-h-8 pointer-coarse:min-h-11 rounded bg-red-500/15 text-red-400 hover:bg-red-500/25"
      >
        {status === "offline" ? <WifiOff size={12} /> : <AlertTriangle size={12} />}
        <span className="hidden xl:inline">{status === "offline" ? "Hors ligne" : "Non enregistré"} ·</span> Réessayer
      </button>
    );
  }
  const label = status === "saving" ? "Enregistrement…" : status === "pending" ? "Modifié" : "Enregistré";
  return (
    <span className="text-[10px] text-[var(--text-tertiary)] flex-shrink-0 flex items-center gap-1" aria-live="polite" title={label}>
      {/* Sous xl : icône seule (libellé conservé pour les lecteurs d'écran). */}
      {status === "saved" && <Check size={12} />}
      {status === "saving" && <Loader2 size={12} className="animate-spin" />}
      {status === "pending" && <span aria-hidden className="w-1.5 h-1.5 rounded-full bg-current" />}
      <span className="sr-only xl:not-sr-only">{label}</span>
    </span>
  );
}

// Image d'un élément de planche, avec repli : l'original manquant retombe sur
// la vignette, et une image introuvable (inspiration supprimée de la
// bibliothèque, clé R2 purgée) affiche un bloc explicite au lieu d'une icône
// d'image cassée.
function BoardImage({ src, fallbackSrc, alt, className, style }: {
  src: string;
  fallbackSrc: string | null;
  alt: string;
  className: string;
  /** Placement d'une image recadrée (cropImgStyle). */
  style?: React.CSSProperties;
}) {
  // Remis à zéro par la clé `src` posée par l'appelant.
  const [stage, setStage] = useState<0 | 1 | 2>(0);
  if (stage === 2 || (stage === 1 && !fallbackSrc)) {
    return (
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-[var(--bg-surface)] text-[var(--text-tertiary)] text-[11px] text-center p-2">
        <ImageOff size={18} />
        <span>Image introuvable</span>
      </div>
    );
  }
  return (
    <img
      src={stage === 1 && fallbackSrc ? fallbackSrc : src}
      alt={alt}
      draggable={false}
      className={className}
      style={style}
      onError={() => setStage((s) => (s === 0 && fallbackSrc ? 1 : 2))}
    />
  );
}

function CanvasItem({
  element,
  selected,
  isMultiSelected,
  zoom,
  shiftHeld,
  spaceHeld,
  dragAxis,
  forceDragDisabled,
  isTouchDevice,
  isVisible = true,
  onSelect,
  onContextMenu,
  onChange,
  onDragStart,
  onDragMove,
  onDragStop,
  onResize,
  onResizeLive,
  isEditing = false,
  onDoubleClick,
  onResizeStart,
  passThrough = false,
  isCropping = false,
  onImageCrop,
}: CanvasItemProps) {
  // Contour de sélection fin et d'épaisseur écran constante (voir handles.tsx) ;
  // les éléments non sélectionnés n'ont qu'un contour de survol CSS.
  const outlineStyle = selectionOutlineStyle(zoom, {
    selected,
    multi: isMultiSelected,
    locked: !!element.locked,
  });
  const hoverable = !selected && !passThrough && !spaceHeld && !isTouchDevice;
  // Badge « L × H » pendant le redimensionnement (poignées react-rnd).
  const [liveSize, setLiveSize] = useState<{ w: number; h: number } | null>(null);
  // Double-tap doigt → recadrage (la souris passe par onDoubleClick).
  const onTouchPress = useDoubleTap(() => { if (onImageCrop && !element.locked) onImageCrop(); });

  const dragGrid: [number, number] = [1, 1];
  const resizeGrid: [number, number] = [1, 1];

  // Poignée en cours (texte) : un côté ne doit changer QUE la largeur, un coin
  // met à l'échelle. react-rnd lit lockAspectRatio à chaque mouvement.
  const [textResizeDir, setTextResizeDir] = useState<string | null>(null);

  // Aspect ratio lock: images, strokes, and text lock by default, Shift unlocks.
  // For text the lock just keeps the resize "feeling" proportional — the actual
  // height is always recomputed from text reflow in handleElemResizeLive/Resize.
  let lockAspectRatio: boolean | number = false;
  if (!shiftHeld) {
    if (element.type === "image") {
      // Image recadrée : ratio de la zone visible.
      lockAspectRatio = imageLockRatio(element as ImageElement);
    } else if (element.type === "stroke") {
      lockAspectRatio = element.w / element.h;
    } else if (element.type === "text" && !(textResizeDir === "left" || textResizeDir === "right")) {
      lockAspectRatio = element.w / element.h;
    }
  }
  const canResize = selected && !element.locked && !isTouchDevice && element.type !== "linear";
  // Texte : pas de poignées haut/bas (la hauteur découle du contenu).
  const enableResizing = canResize && element.type === "text"
    ? { top: false, bottom: false, left: true, right: true, topLeft: true, topRight: true, bottomLeft: true, bottomRight: true }
    : canResize;

  return (
    <Rnd
      position={{ x: element.x, y: element.y }}
      size={{ width: element.w, height: element.h }}
      style={{
        // Sticky notes always render above images/colors/text.
        // The offset is purely visual — stored zIndex is unchanged.
        zIndex: element.type === "sticky" ? element.zIndex + 100000 : element.zIndex,
        // Image en recadrage : remplacée par l'overlay de recadrage.
        opacity: isCropping ? 0 : element.opacity ?? 1,
        userSelect: "none",
        // Locked elements: indicate non-interactivity with a not-allowed cursor.
        cursor: element.locked ? "not-allowed" : undefined,
        ...outlineStyle,
      }}
      scale={zoom}
      dragGrid={dragGrid}
      resizeGrid={resizeGrid}
      lockAspectRatio={lockAspectRatio}
      // Poignées « friendly » : zones de saisie larges, visuel constant au zoom.
      resizeHandleStyles={rndHandleStyles(zoom, !!isTouchDevice)}
      resizeHandleClasses={RND_HANDLE_CLASSES}
      resizeHandleComponent={selected ? rndHandleComponents(zoom, element.w * zoom, element.h * zoom, !!isTouchDevice) : undefined}
      onDoubleClick={onImageCrop && !element.locked && !passThrough ? (e: React.MouseEvent) => { e.stopPropagation(); onImageCrop(); } : undefined}
      onMouseDown={(e: MouseEvent) => {
        // Double-tap doigt sur une image → recadrage (react-rnd relaie aussi
        // les touchstart ici ; ignoré pour la souris).
        if (onImageCrop && !passThrough) onTouchPress(e as unknown as TouchEvent);
        // Only handle left-click here.
        // Middle-click (button=1) must bubble up to the viewport so pan can start.
        // Right-click (button=2) bubbles to viewport but that handler only runs
        // rubber-band for button=0, so nothing bad happens.
        if (e.button !== 0) return;
        // Space + click → pan mode: let the event bubble to the viewport pan handler.
        // Without this check, the element would capture the click and start a drag
        // instead of letting the canvas pan.
        if (spaceHeld) return;
        // Outil de création actif (texte, forme, ligne) ou épinglage d'un
        // commentaire : le clic doit atteindre la planche, pour annoter PAR-
        // DESSUS une image au lieu de la sélectionner.
        if (passThrough) return;
        e.stopPropagation();
        onSelect(e.shiftKey);
      }}
      onContextMenu={(e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        // Selection is already handled by onMouseDown (fired first).
        // Don't call onSelect here — it would trigger a second drag-start
        // position snapshot and potentially snap elements on right-click.
        onContextMenu(e.clientX, e.clientY);
      }}
      onDragStart={() => onDragStart()}
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      onDrag={(_e: any, d: any) => onDragMove(d.x, d.y)}
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      onDragStop={(_e: any, d: any) => onDragStop(d.x, d.y)}
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      onResizeStart={(_e: any, dir: any) => {
        setLiveSize({ w: element.w, h: element.h });
        if (element.type === "text") setTextResizeDir(String(dir));
        if (onResizeStart) onResizeStart(String(dir));
      }}
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      onResize={(_e: any, _dir: any, ref: any, _delta: any, pos: any) => {
        setLiveSize({ w: ref.offsetWidth, h: ref.offsetHeight });
        if (onResizeLive) onResizeLive(pos.x, pos.y, ref.offsetWidth, ref.offsetHeight);
      }}
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      onResizeStop={(_e: any, _dir: any, ref: any, _delta: any, pos: any) => {
        if (textResizeDir !== null) setTextResizeDir(null);
        setLiveSize(null);
        onResize(pos.x, pos.y, ref.offsetWidth, ref.offsetHeight);
      }}
      dragAxis={dragAxis}
      enableResizing={enableResizing}
      // Espace maintenu = déplacement de la vue : l'élément ne doit pas bouger
      // en même temps ; idem avec un outil de création actif.
      disableDragging={!!element.locked || !!forceDragDisabled || spaceHeld || passThrough}
      // Mémo en cours d'édition : le doigt / la souris place le curseur dans
      // le texte au lieu de déplacer l'élément.
      cancel='[contenteditable="true"]:focus'
      className={`canvas-item group${hoverable ? " canvas-item--hover" : ""}`}
    >
      <ElementContent element={element} selected={selected} onChange={onChange} zoom={zoom} isVisible={isVisible} isEditing={isEditing} onDoubleClick={onDoubleClick} />
      {/* Verrou : pastille lisible (taille écran constante), visible au survol
          ou en permanence quand l'élément est sélectionné. */}
      {element.locked && <LockBadge zoom={zoom} selected={selected} />}
      {liveSize && selected && <SizeBadge w={liveSize.w} h={liveSize.h} zoom={zoom} />}
    </Rnd>
  );
}

// ── Keyboard shortcuts panel ─────────────────────────────────────────────────

type ShortcutGroup = {
  label: string;
  rows: [string, string][]; // [kbd, description]
};

const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    label: "Vue",
    rows: [
      ["Espace + glisser", "Déplacer la vue"],
      ["Clic molette + glisser", "Déplacer la vue"],
      ["Ctrl + scroll", "Zoom"],
      ["Ctrl + + / −", "Zoom avant / arrière"],
      ["F", "Ajuster à la sélection"],
      ["Ctrl + 0", "Tout afficher"],
      ["Shift + 1", "Zoom 100 %"],
    ],
  },
  {
    label: "Sélection",
    rows: [
      ["Clic", "Sélectionner"],
      ["Shift + clic", "Ajouter à la sélection"],
      ["Ctrl + A", "Tout sélectionner"],
      ["Glisser (vide)", "Rectangle de sélection"],
      ["Clic droit", "Menu de l'élément"],
    ],
  },
  {
    label: "Outils",
    rows: [
      ["V", "Sélection"],
      ["R / E", "Rectangle / ellipse"],
      ["L / A", "Ligne / flèche"],
      ["T", "Texte"],
      ["Double-clic", "Modifier un texte"],
    ],
  },
  {
    label: "Texte",
    rows: [
      ["Ctrl + B / I / U", "Gras / italique / souligné"],
      ["Ctrl + Shift + > / <", "Taille suivante / précédente"],
      ["Poignée d'angle", "Agrandir (même mise en ligne)"],
      ["Poignée latérale", "Largeur du bloc (retour à la ligne)"],
    ],
  },
  {
    label: "Déplacer",
    rows: [
      ["↑ ↓ ← →", "Déplacer 1 px"],
      ["Shift + ↑↓←→", "Déplacer 10 px"],
      ["Shift + glisser", "Contraindre axe H / V"],
      ["Alt + glisser", "Dupliquer en déplaçant"],
    ],
  },
  {
    label: "Éditer",
    rows: [
      ["Ctrl + Z", "Annuler"],
      ["Ctrl + Shift + Z / Y", "Rétablir"],
      ["Ctrl + C / X / V", "Copier / Couper / Coller"],
      ["Ctrl + D", "Dupliquer"],
      ["Suppr", "Supprimer"],
      ["Échap", "Désélectionner"],
    ],
  },
  {
    label: "Organiser",
    rows: [
      ["Ctrl + G", "Grouper"],
      ["Ctrl + Shift + G", "Dégrouper"],
      ["Ctrl + L", "Verrouiller / déverrouiller"],
      ["Ctrl + ] / [", "Avancer / reculer"],
      ["Ctrl + Shift + ] / [", "Premier plan / arrière-plan"],
    ],
  },
];

function KeyboardShortcutsPanel({ isMac = false }: { isMac?: boolean }) {
  const [open, setOpen] = useState(false);
  // ⌘ / ⌥ sur Mac au lieu de Ctrl / Alt.
  const fmt = (k: string) => (isMac ? k.replace(/Ctrl \+ /g, "⌘ ").replace(/Alt \+ /g, "⌥ ").replace(/Shift \+ /g, "⇧ ") : k);

  return (
    <div
      className="absolute right-4 z-50 flex flex-col items-end gap-2"
      style={{ bottom: "max(3.5rem, env(safe-area-inset-bottom) + 3rem)" }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {/* Panel */}
      {open && (
        <div className="bg-[var(--bg-elevated)]/95 backdrop-blur border border-[var(--border-default)] rounded-xl shadow-2xl overflow-hidden w-72">
          {/* Header */}
          <div className="flex items-center justify-between px-4 py-2.5 border-b border-[var(--border-subtle)]">
            <span className="text-[11px] font-medium text-[var(--text-secondary)] tracking-wide uppercase">
              Raccourcis clavier
            </span>
            <button
              onClick={() => setOpen(false)}
              className="text-[var(--text-tertiary)] hover:text-[var(--text-primary)] transition-colors text-xs"
            >
              ✕
            </button>
          </div>

          {/* Shortcut groups */}
          <div className="overflow-y-auto max-h-[70vh] py-1">
            {SHORTCUT_GROUPS.map((group, gi) => (
              <div key={gi}>
                {/* Category label */}
                <p className="px-4 pt-3 pb-1 text-[9px] uppercase tracking-widest text-[var(--text-tertiary)] font-semibold">
                  {group.label}
                </p>
                {group.rows.map(([kbd, desc], ri) => (
                  <div
                    key={ri}
                    className="flex items-center justify-between px-4 py-1 gap-3 hover:bg-[var(--bg-overlay)]/40 transition-colors"
                  >
                    <span className="text-[11px] text-[var(--text-secondary)] flex-1 min-w-0">
                      {desc}
                    </span>
                    <kbd className="flex-shrink-0 text-[10px] text-[var(--text-tertiary)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded px-1.5 py-0.5 font-mono whitespace-nowrap">
                      {fmt(kbd)}
                    </kbd>
                  </div>
                ))}
              </div>
            ))}
          </div>

          {/* Footer */}
          <div className="border-t border-[var(--border-subtle)] px-4 py-2 text-center">
            <span className="text-[10px] text-[var(--text-tertiary)]">
              Shift maintenu · Ratio libre sur les images
            </span>
          </div>
        </div>
      )}

      {/* Toggle button */}
      <button
        onClick={() => setOpen((v) => !v)}
        title="Raccourcis clavier"
        className={`w-7 h-7 rounded-full border shadow transition-all flex items-center justify-center text-[12px] font-semibold ${
          open
            ? "bg-[var(--bg-elevated)] border-[var(--border-strong)] text-[var(--text-primary)]"
            : "bg-[var(--bg-elevated)]/80 backdrop-blur border-[var(--border-default)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)]"
        }`}
      >
        ?
      </button>
    </div>
  );
}

// ── Element content renderer ─────────────────────────────────────────────────

function ElementContent({
  element,
  selected,
  onChange,
  zoom = 1,
  isVisible = true,
  isEditing = false,
  onDoubleClick,
}: {
  element: CanvasElement;
  selected: boolean;
  onChange: (el: CanvasElement) => void;
  zoom?: number;
  isVisible?: boolean;
  isEditing?: boolean;
  onDoubleClick?: () => void;
}) {
  const br = 8; // border radius (design constant)

  if (element.type === "image") {
    const el = element as ImageElement;
    const fit = el.objectFit ?? "cover";
    const cropStyle = cropImgStyle(el);

    // Off-screen: render an empty placeholder so the Rnd wrapper stays intact
    // but the browser never requests or decodes the image.
    if (!isVisible) {
      return <div className="w-full h-full" style={{ borderRadius: br }} />;
    }

    // LOD: use the 600 px WebP thumbnail when the element is small on screen,
    // switch to the full original once it needs more pixels.
    // Threshold: screen px (CSS) = el.w * zoom. Thumbnail is max 600 px wide.
    // Image recadrée : c'est l'image ENTIÈRE affichée qui compte (plus large).
    const screenPx = (el.w * zoom) / (getImageCrop(el)?.w ?? 1);
    const url =
      el.thumbnailKey && screenPx <= 600
        ? getThumbnailUrl(el.thumbnailKey)
        : getImageUrl(el.storageKey);

    return (
      // pointer-events:none on the visual layer — the Rnd wrapper handles all
      // mouse events. This prevents the browser from showing its native image
      // hover/selection highlight on non-selected elements.
      <div
        className="w-full h-full overflow-hidden relative pointer-events-none"
        style={{ borderRadius: br }}
      >
        <BoardImage
          key={url}
          src={url}
          fallbackSrc={el.thumbnailKey && url !== getThumbnailUrl(el.thumbnailKey) ? getThumbnailUrl(el.thumbnailKey) : null}
          alt={el.title}
          // Recadrage : il prime sur objectFit (cover de la zone recadrée).
          className={cropStyle ? "" : `absolute inset-0 w-full h-full ${fit === "contain" ? "object-contain" : "object-cover"}`}
          style={cropStyle}
        />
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
          // padding / fond : règles partagées (lib/moodboard/text.ts)
          ...textBoxStyle(el),
          // Hide static content while the floating textarea overlay is active
          visibility: isEditing ? "hidden" : "visible",
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          if (onDoubleClick) onDoubleClick();
        }}
      >
        <div
          style={{
            ...textContentStyle(el),
            userSelect: "none",
          }}
        >
          {el.content || " "}
        </div>
      </div>
    );
  }

  if (element.type === "color") {
    const el = element as ColorElement;
    return (
      <div
        className="w-full h-full"
        style={{ backgroundColor: el.color, borderRadius: br }}
      />
    );
  }

  if (element.type === "sticky") {
    const el = element as StickyElement;
    return (
      <div
        className="w-full h-full flex flex-col p-3 shadow-md"
        style={{
          backgroundColor: el.backgroundColor,
          borderRadius: br,
          // Subtle top-right fold effect
          boxShadow: "2px 3px 8px rgba(0,0,0,0.2)",
        }}
      >
        <div
          contentEditable={selected}
          suppressContentEditableWarning
          onMouseDown={(e) => { if (selected) e.stopPropagation(); }}
          onBlur={(e) =>
            onChange({ ...el, content: e.currentTarget.textContent ?? "" })
          }
          className="outline-none flex-1 break-words text-sm leading-relaxed"
          style={{
            color: el.textColor,
            fontFamily: el.fontFamily ? fontFamilyCss(el.fontFamily) : undefined,
            userSelect: selected ? "text" : "none",
          }}
        >
          {el.content}
        </div>
      </div>
    );
  }

  if (element.type === "audio") {
    const el = element as AudioElement;
    return (
      <div
        className="w-full h-full"
        // Même pattern que le bloc "sticky" : un premier clic sélectionne
        // l'élément (Rnd gère le drag), UNE FOIS sélectionné les clics
        // passent à la carte (lecture/seek au lieu de démarrer un drag).
        onMouseDown={(e) => { if (selected) e.stopPropagation(); }}
      >
        <AudioBlockCard
          storageKey={el.storageKey}
          durationSec={el.durationSec}
          transcript={el.transcript}
          wordTimings={el.wordTimings}
          authorName={el.authorName}
          authorImage={el.authorImage}
        />
      </div>
    );
  }

  if (element.type === "stroke") {
    // The visual is rendered by the PencilLayer canvas overlay.
    // This transparent div is the hit area for selection / drag / resize via react-rnd.
    return <div className="w-full h-full" />;
  }

  // Formes et lignes : rendu partagé avec la visionneuse
  // (components/moodboard/shapes/ShapeRender.tsx).
  if (element.type === "shape") {
    return (
      <div
        className="w-full h-full"
        onDoubleClick={(e) => {
          e.stopPropagation();
          if (onDoubleClick) onDoubleClick();
        }}
      >
        <ShapeSvg el={element as ShapeElement} hideLabel={isEditing} />
      </div>
    );
  }

  if (element.type === "linear") {
    return <LinearSvg el={element as LinearElement} />;
  }

  return null;
}

// ── Linear element point-edit overlay ───────────────────────────────────────
// Shown when exactly one LinearElement is selected.
// Renders draggable handles at each point (canvas-coordinate space, inside overlayLayerRef).

interface LinearEditOverlayProps {
  element: LinearElement;
  zoom: number;
  onChange: (updated: LinearElement) => void;
  onCommit: (updated: LinearElement) => void;
  /** Tactile : zone de saisie et point plus grands. */
  isTouch?: boolean;
}

function LinearEditOverlay({ element, zoom, onChange, onCommit, isTouch = false }: LinearEditOverlayProps) {
  // Zone de saisie à taille écran constante (le visuel est dans HandleVisual).
  const HANDLE = (isTouch ? 44 : 20) / zoom;

  const recompute = (newAbsPoints: Array<{ x: number; y: number }>): LinearElement => {
    const minX = Math.min(...newAbsPoints.map((p) => p.x));
    const minY = Math.min(...newAbsPoints.map((p) => p.y));
    const maxX = Math.max(...newAbsPoints.map((p) => p.x));
    const maxY = Math.max(...newAbsPoints.map((p) => p.y));
    return {
      ...element,
      x: minX, y: minY,
      w: Math.max(2, maxX - minX),
      h: Math.max(2, maxY - minY),
      points: newAbsPoints.map((p) => ({ x: p.x - minX, y: p.y - minY })),
    };
  };

  return (
    <>
      {element.points.map((pt, i) => {
        const absX = element.x + pt.x;
        const absY = element.y + pt.y;
        return (
          <div
            key={i}
            data-role="resize-handle"
            // Zone de saisie large (transparente) + point visuel à taille
            // écran constante ; pointeurs = souris, doigt et stylet.
            className="group/h"
            style={{
              position: "absolute",
              left: absX - HANDLE / 2,
              top:  absY - HANDLE / 2,
              width:  HANDLE,
              height: HANDLE,
              cursor: "move",
              pointerEvents: "all",
              zIndex: 99997,
              touchAction: "none",
            }}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.stopPropagation();
              e.preventDefault();
              const target = e.currentTarget;
              const pid = e.pointerId;
              try { target.setPointerCapture(pid); } catch { /* déjà relâché */ }
              const startMX = e.clientX;
              const startMY = e.clientY;

              const onMove = (ev: PointerEvent) => {
                if (ev.pointerId !== pid) return;
                const dx = (ev.clientX - startMX) / zoom;
                const dy = (ev.clientY - startMY) / zoom;
                const absPoints = element.points.map((p, j) =>
                  j === i ? { x: element.x + p.x + dx, y: element.y + p.y + dy } : { x: element.x + p.x, y: element.y + p.y }
                );
                onChange(recompute(absPoints));
              };

              const onUp = (ev: PointerEvent) => {
                if (ev.pointerId !== pid) return;
                const dx = (ev.clientX - startMX) / zoom;
                const dy = (ev.clientY - startMY) / zoom;
                const absPoints = element.points.map((p, j) =>
                  j === i ? { x: element.x + p.x + dx, y: element.y + p.y + dy } : { x: element.x + p.x, y: element.y + p.y }
                );
                onCommit(recompute(absPoints));
                target.removeEventListener("pointermove", onMove);
                target.removeEventListener("pointerup", onUp);
                target.removeEventListener("pointercancel", onUp);
              };

              target.addEventListener("pointermove", onMove);
              target.addEventListener("pointerup", onUp);
              target.addEventListener("pointercancel", onUp);
            }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <HandleVisual kind="point" zoom={zoom} isTouch={isTouch} />
          </div>
        );
      })}
    </>
  );
}

// ── Group/Selection Resize Overlay ──────────────────────────────────────────
// Renders a dashed bounding box with 8 resize handles around any selection.
// On desktop: shown for multi-selection only (react-rnd handles single elements).
// On touch: shown for single AND multi-selection (react-rnd handles don't work well).
// Handles are in viewport coords; drag deltas are converted to canvas units.

type ResizePatch = { x: number; y: number; w: number; h: number; fontSize?: number; autoWidth?: boolean };

interface GroupResizeOverlayProps {
  selectedElements: CanvasElement[];
  zoom: number;
  isTouchDevice: boolean;
  onUpdate: (updates: Array<{ id: string; patch: ResizePatch }>) => void;
  onCommit: (updates: Array<{ id: string; patch: ResizePatch }>) => void;
}

function GroupResizeOverlay({
  selectedElements,
  zoom,
  isTouchDevice,
  onUpdate,
  onCommit,
}: GroupResizeOverlayProps) {
  // Redimensionnement en cours → badge « L × H ».
  const [resizing, setResizing] = useState(false);
  if (selectedElements.length < 1) return null;

  const gx  = Math.min(...selectedElements.map((el) => el.x));
  const gy  = Math.min(...selectedElements.map((el) => el.y));
  const gx2 = Math.max(...selectedElements.map((el) => el.x + el.w));
  const gy2 = Math.max(...selectedElements.map((el) => el.y + el.h));
  const gw  = gx2 - gx;
  const gh  = gy2 - gy;

  // Zones de saisie (px écran → unités planche) : coins carrés, côtés
  // allongés le long du bord (hors coins), cf. handles.tsx.
  const HIT  = (isTouchDevice ? 44 : 18) / zoom;
  const EDGE = (isTouchDevice ? 28 : 10) / zoom;

  const singleText = selectedElements.length === 1 && selectedElements[0].type === "text";

  const handles: Array<{ dir: HandleDir; cx: number; cy: number; cursor: string }> = (
    [
      ["nw", 0, 0], ["n", gw / 2, 0], ["ne", gw, 0], ["e", gw, gh / 2],
      ["se", gw, gh], ["s", gw / 2, gh], ["sw", 0, gh], ["w", 0, gh / 2],
    ] as Array<[HandleDir, number, number]>
  ).map(([dir, cx, cy]) => ({ dir, cx, cy, cursor: HANDLE_CURSORS[dir] }))
   .filter((hd) => !(singleText && (hd.dir === "n" || hd.dir === "s")));

  // Shared resize logic — called by both mouse and touch handlers
  const startResize = (dir: string, startMX: number, startMY: number, isTouch: boolean) => {
    // Capture bounding box at drag-start time
    const origGx = gx, origGy = gy, origGw = gw, origGh = gh;
    const capturedZoom = zoom;

    const relData = selectedElements.map((el) => ({
      id: el.id,
      relX: origGw > 0 ? (el.x - origGx) / origGw : 0,
      relY: origGh > 0 ? (el.y - origGy) / origGh : 0,
      relW: origGw > 0 ? el.w / origGw : 1,
      relH: origGh > 0 ? el.h / origGh : 1,
      isText: el.type === "text",
      // Capture original fontSize so we can scale it proportionally during group resize.
      origFontSize: el.type === "text" ? (el as TextElement).fontSize : undefined,
      origW: el.w,
    }));
    const widthOnly = singleText && (dir === "e" || dir === "w");

    const AR = origGw / Math.max(1, origGh);

    // free = false → maintain aspect ratio; free = true → Shift held (mouse only)
    const compute = (clientX: number, clientY: number, free: boolean) => {
      const dx = (clientX - startMX) / capturedZoom;
      const dy = (clientY - startMY) / capturedZoom;

      let ngx  = origGx,          ngy  = origGy;
      let ngx2 = origGx + origGw, ngy2 = origGy + origGh;

      if (dir === "nw" || dir === "w" || dir === "sw") ngx  = origGx + dx;
      if (dir === "ne" || dir === "e" || dir === "se") ngx2 = origGx + origGw + dx;
      if (dir === "nw" || dir === "n" || dir === "ne") ngy  = origGy + dy;
      if (dir === "sw" || dir === "s" || dir === "se") ngy2 = origGy + origGh + dy;

      let ngw = Math.max(80, ngx2 - ngx);
      let ngh = Math.max(40, ngy2 - ngy);

      if (!free) {
        if (dir === "n" || dir === "s") {
          ngw = Math.max(80, ngh * AR);
          ngx = origGx + origGw / 2 - ngw / 2;
        } else if (dir === "e" || dir === "w") {
          ngh = Math.max(40, ngw / AR);
          ngy = origGy + origGh / 2 - ngh / 2;
        } else {
          ngh = Math.max(40, ngw / AR);
          if (dir === "nw" || dir === "ne") ngy = (origGy + origGh) - ngh;
          if (dir === "nw" || dir === "sw") ngx = (origGx + origGw) - ngw;
        }
      }

      if (widthOnly) {
        // Largeur seule : la hauteur (re-mesurée) suit le ré-enroulement.
        const { id, origFontSize } = relData[0];
        const w = Math.max(TEXT_PAD_X * 2 + 4, ngx2 - ngx);
        const x = dir === "w" ? origGx + origGw - w : origGx;
        return [{ id, patch: { x, y: origGy, w, h: origGh, fontSize: origFontSize, autoWidth: false } }];
      }

      return relData.map(({ id, relX, relY, relW, relH, isText, origFontSize, origW }) => {
        const patch: ResizePatch = {
          x: ngx + relX * ngw,
          y: ngy + relY * ngh,
          w: Math.max(20, relW * ngw),
          h: Math.max(10, relH * ngh),
        };
        // For text elements, scale font proportionally to the box width change
        // (zone utile, sans arrondi à l'entier — sinon les retours à la ligne
        // bougent). The parent handlers (handleGroupResizeUpdate/Commit) then
        // re-measure the box.
        if (isText && origFontSize !== undefined) {
          patch.fontSize = scaleFontSizeForWidth(origFontSize, origW, patch.w);
        }
        return { id, patch };
      });
    };

    setResizing(true);
    if (isTouch) {
      const onMove = (ev: TouchEvent) => {
        ev.preventDefault();
        if (ev.touches.length > 0)
          onUpdate(compute(ev.touches[0].clientX, ev.touches[0].clientY, false));
      };
      const onEnd = (ev: TouchEvent) => {
        document.removeEventListener("touchmove",  onMove);
        document.removeEventListener("touchend",   onEnd);
        document.removeEventListener("touchcancel", onEnd);
        setResizing(false);
        const t = ev.changedTouches[0];
        if (t) onCommit(compute(t.clientX, t.clientY, false));
      };
      document.addEventListener("touchmove",  onMove,  { passive: false });
      document.addEventListener("touchend",   onEnd);
      document.addEventListener("touchcancel", onEnd);
    } else {
      const onMove = (ev: MouseEvent) => onUpdate(compute(ev.clientX, ev.clientY, ev.shiftKey));
      const onUp   = (ev: MouseEvent) => {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup",   onUp);
        setResizing(false);
        onCommit(compute(ev.clientX, ev.clientY, ev.shiftKey));
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup",   onUp);
    }
  };

  const onHandleMouseDown = (dir: string, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    startResize(dir, e.clientX, e.clientY, false);
  };

  const onHandleTouchStart = (dir: string, e: React.TouchEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const t = e.touches[0];
    if (t) startResize(dir, t.clientX, t.clientY, true);
  };

  // Contour du groupe : fin et constant au zoom ; inutile pour un élément seul
  // (le contour de sélection de l'élément suffit).
  const multi = selectedElements.length > 1;
  const showPillH = gw * zoom >= 56;
  const showPillV = gh * zoom >= 56;

  return (
    <div
      className="absolute pointer-events-none"
      style={{ left: gx, top: gy, width: gw, height: gh, zIndex: 99998,
               outline: multi ? `${1 / zoom}px solid ${SELECTION_COLOR_SOFT}` : undefined }}
    >
      {handles.map(({ dir, cx, cy, cursor }) => {
        const corner = dir.length === 2;
        const horiz = dir === "n" || dir === "s";
        const hw = corner ? HIT : horiz ? Math.max(EDGE, gw - HIT) : EDGE;
        const hh = corner ? HIT : horiz ? EDGE : Math.max(EDGE, gh - HIT);
        const showVisual = corner || (horiz ? showPillH : showPillV);
        return (
          <div
            key={dir}
            data-role="resize-handle"
            className="group/h absolute pointer-events-auto"
            style={{
              left: cx - hw / 2,
              top:  cy - hh / 2,
              width: hw,
              height: hh,
              cursor,
              touchAction: "none",
              zIndex: corner ? 2 : 1,
            }}
            onMouseDown={(e) => onHandleMouseDown(dir, e)}
            onTouchStart={(e) => onHandleTouchStart(dir, e)}
          >
            {showVisual && (
              <HandleVisual kind={corner ? "corner" : "edge"} zoom={zoom} isTouch={isTouchDevice} horizontal={horiz} />
            )}
          </div>
        );
      })}
      {resizing && <SizeBadge w={gw} h={gh} zoom={zoom} />}
    </div>
  );
}
