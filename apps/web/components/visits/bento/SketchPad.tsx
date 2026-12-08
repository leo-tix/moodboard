"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, Undo2, Trash2, Pen, Highlighter, Check, Loader2, PenTool } from "lucide-react";
import { cn } from "@/lib/utils";
import { drawStroke, drawStrokeLive } from "@/lib/moodboard/pencil";
import type { Stroke, StrokePoint, PencilTool } from "@/lib/moodboard/types";
import { useBackToClose } from "@/hooks/useBackToClose";

// Bloc-notes de croquis à main levée pour le carnet de visite (Phase 8).
// RÉUTILISE le moteur de brosse des planches (lib/moodboard/pencil.ts) pour un
// rendu identique, mais en composant AUTONOME : pas de pan/zoom, et accepte
// TOUS les pointeurs (doigt / souris / stylet), pas seulement l'Apple Pencil.
// Le système Pencil des planches (PencilLayer) n'est pas modifié.
//
// Audit tactile 2026-12-08 :
// - UN SEUL pointeur trace à la fois (pointerId mémorisé). Avant, chaque
//   pointerdown remplaçait le trait en cours (perdu) et pointermove ajoutait les
//   points de N'IMPORTE QUEL pointeur → zigzags paume ↔ pointe à l'Apple Pencil.
// - Rejet de la paume : dès qu'un stylet ("pen") a été vu dans la session, le
//   mode « Stylet seul » s'active et les pointeurs "touch" sont ignorés (bascule
//   dans la barre d'outils pour redessiner au doigt).
// - Le papier a des dimensions de RÉFÉRENCE fixées à l'ouverture ; les traits
//   sont stockés dans ce repère et l'affichage est mis à l'échelle (ratio
//   conservé). Avant, les traits étaient en pixels écran absolus : à la rotation
//   de l'iPad le dessin sortait du cadre et l'export changeait de taille.

const PAPER = "#f7f5ef";
const COLORS = ["#1f1b16", "#c0392b", "#2c6e9b", "#27795b", "#b8860b", "#7d3c98", "#ffffff"];
const WIDTHS = [2, 4, 8];
const EXPORT_SCALE = 2;
const PAPER_MAX_W = 672; // = max-w-2xl, largeur maxi du papier à l'ouverture

function makeId() { return Math.random().toString(36).slice(2, 9); }

interface Size { w: number; h: number }

export function SketchPad({
  open,
  onClose,
  onSave,
  saving,
}: {
  open: boolean;
  onClose: () => void;
  onSave: (blob: Blob) => void;
  saving?: boolean;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const committedRef = useRef<HTMLCanvasElement>(null);
  const liveRef = useRef<HTMLCanvasElement>(null);
  const strokesRef = useRef<Stroke[]>([]);
  const currentRef = useRef<Stroke | null>(null);
  const rafRef = useRef<number | null>(null);
  // Repère de référence du papier (px CSS à l'ouverture) et facteur d'affichage.
  const refSizeRef = useRef<Size | null>(null);
  const scaleRef = useRef(1);
  // Pointeur qui trace actuellement (un seul à la fois) et son type.
  const activeIdRef = useRef<number | null>(null);
  const activeTypeRef = useRef<string | null>(null);

  const [tool, setTool] = useState<PencilTool>("pen");
  const [color, setColor] = useState(COLORS[0]);
  const [width, setWidth] = useState(WIDTHS[1]);
  const [hasStrokes, setHasStrokes] = useState(false);
  const [fit, setFit] = useState<Size | null>(null);
  const [penSeen, setPenSeen] = useState(false);
  const [stylusOnly, setStylusOnly] = useState(false);
  const toolRef = useRef(tool); toolRef.current = tool;
  const colorRef = useRef(color); colorRef.current = color;
  const widthRef = useRef(width); widthRef.current = width;
  // Miroir de stylusOnly pour les handlers natifs (mis à jour là où on le change).
  const stylusOnlyRef = useRef(false);
  const penSeenRef = useRef(false);

  const redrawCommitted = useCallback(() => {
    const c = committedRef.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const k = (window.devicePixelRatio || 1) * scaleRef.current;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.setTransform(k, 0, 0, k, 0, 0);
    for (const s of strokesRef.current) drawStroke(ctx, s);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }, []);

  const redrawLive = useCallback(() => {
    rafRef.current = null;
    const c = liveRef.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const k = (window.devicePixelRatio || 1) * scaleRef.current;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    if (!currentRef.current) return;
    ctx.setTransform(k, 0, 0, k, 0, 0);
    drawStrokeLive(ctx, currentRef.current);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }, []);

  // Ouverture : on repart d'une feuille vierge, on fixe le repère de référence
  // (place disponible à cet instant), puis on suit les redimensionnements
  // (rotation, clavier, fenêtre) en mettant le papier à l'échelle, ratio gardé.
  useEffect(() => {
    if (!open) return;
    strokesRef.current = [];
    currentRef.current = null;
    activeIdRef.current = null;
    activeTypeRef.current = null;
    refSizeRef.current = null;
    setHasStrokes(false);

    const stage = stageRef.current;
    if (!stage) return;
    const fitToStage = () => {
      const { width: cw, height: ch } = stage.getBoundingClientRect();
      if (cw <= 0 || ch <= 0) return;
      if (!refSizeRef.current) refSizeRef.current = { w: Math.min(cw, PAPER_MAX_W), h: ch };
      const ref = refSizeRef.current;
      const k = Math.min(cw / ref.w, ch / ref.h);
      scaleRef.current = k;
      setFit({ w: Math.floor(ref.w * k), h: Math.floor(ref.h * k) });
    };
    fitToStage();
    const ro = new ResizeObserver(fitToStage);
    ro.observe(stage);
    return () => ro.disconnect();
  }, [open]);

  // Taille des canvas = taille affichée du papier ; on retrace dans le repère.
  useEffect(() => {
    if (!open || !fit) return;
    const dpr = window.devicePixelRatio || 1;
    for (const c of [committedRef.current, liveRef.current]) {
      if (!c) continue;
      c.width = Math.round(fit.w * dpr);
      c.height = Math.round(fit.h * dpr);
      c.style.width = `${fit.w}px`;
      c.style.height = `${fit.h}px`;
    }
    redrawCommitted();
    redrawLive();
  }, [open, fit, redrawCommitted, redrawLive]);

  // Pointer handlers on the live canvas
  useEffect(() => {
    const c = liveRef.current;
    if (!c || !open) return;

    const toXY = (e: PointerEvent): StrokePoint => {
      const rect = c.getBoundingClientRect();
      const k = scaleRef.current || 1;
      return {
        x: (e.clientX - rect.left) / k,
        y: (e.clientY - rect.top) / k,
        pressure: e.pressure && e.pressure > 0 ? e.pressure : 0.5,
      };
    };

    const clearLive = () => {
      const lc = liveRef.current;
      if (lc) { const lx = lc.getContext("2d"); lx?.setTransform(1,0,0,1,0,0); lx?.clearRect(0,0,lc.width,lc.height); }
    };
    const release = (id: number) => { try { c.releasePointerCapture(id); } catch { /* ignore */ } };

    const down = (e: PointerEvent) => {
      if (e.pointerType === "pen" && !penSeenRef.current) {
        // Premier contact du stylet : on bascule en « Stylet seul » (rejet de la paume).
        penSeenRef.current = true;
        stylusOnlyRef.current = true;
        setPenSeen(true);
        setStylusOnly(true);
      }
      if (e.pointerType === "touch" && stylusOnlyRef.current) { e.preventDefault(); return; }
      if (activeIdRef.current !== null && activeIdRef.current !== e.pointerId) {
        // La paume s'est posée AVANT la pointe : le stylet prend la main et le
        // trait parasite du doigt est jeté. Sinon, second doigt → ignoré.
        if (e.pointerType === "pen" && activeTypeRef.current === "touch") {
          release(activeIdRef.current);
          currentRef.current = null;
          clearLive();
        } else {
          return;
        }
      }
      e.preventDefault();
      c.setPointerCapture(e.pointerId);
      activeIdRef.current = e.pointerId;
      activeTypeRef.current = e.pointerType;
      currentRef.current = { id: makeId(), tool: toolRef.current, color: colorRef.current, width: widthRef.current, points: [toXY(e)] };
      if (!rafRef.current) rafRef.current = requestAnimationFrame(redrawLive);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== activeIdRef.current || !currentRef.current) return;
      e.preventDefault();
      const evts = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ev of evts) currentRef.current.points.push(toXY(ev));
      if (!rafRef.current) rafRef.current = requestAnimationFrame(redrawLive);
    };
    const finish = (e: PointerEvent) => {
      if (e.pointerId !== activeIdRef.current) return;
      const s = currentRef.current;
      // Un pointercancel au doigt = le plus souvent une paume / un geste système :
      // on jette le trait. Au stylet ou à la souris, on garde ce qui a été tracé.
      const keep = e.type === "pointerup" || e.pointerType !== "touch";
      currentRef.current = null;
      activeIdRef.current = null;
      activeTypeRef.current = null;
      clearLive();
      if (keep && s && s.points.length > 0) {
        strokesRef.current = [...strokesRef.current, s];
        setHasStrokes(true);
        redrawCommitted();
      }
      release(e.pointerId);
    };

    c.addEventListener("pointerdown", down, { passive: false });
    c.addEventListener("pointermove", move, { passive: false });
    c.addEventListener("pointerup", finish);
    c.addEventListener("pointercancel", finish);
    return () => {
      c.removeEventListener("pointerdown", down);
      c.removeEventListener("pointermove", move);
      c.removeEventListener("pointerup", finish);
      c.removeEventListener("pointercancel", finish);
    };
  }, [open, redrawLive, redrawCommitted]);

  const undo = useCallback(() => {
    if (strokesRef.current.length === 0) return;
    strokesRef.current = strokesRef.current.slice(0, -1);
    setHasStrokes(strokesRef.current.length > 0);
    redrawCommitted();
  }, [redrawCommitted]);
  const clearAll = () => {
    strokesRef.current = [];
    setHasStrokes(false);
    redrawCommitted();
  };

  // Fermer sans enregistrer jette le dessin : on confirme s'il y a des traits
  // (avant, la croix / Échap / retour le perdaient sans prévenir — audit 2026-12-08).
  const requestClose = useCallback(() => {
    if (saving) return;
    if (strokesRef.current.length > 0 && !window.confirm("Abandonner ce croquis ? Le dessin sera perdu.")) return;
    onClose();
  }, [saving, onClose]);

  useBackToClose(open, requestClose);

  // Clavier (iPad avec clavier, ordinateur) : Échap ferme, Ctrl/⌘+Z annule le dernier trait.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        requestClose();
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z") {
        e.preventDefault();
        undo();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, requestClose, undo]);

  const save = () => {
    const ref = refSizeRef.current;
    if (!ref) return;
    // Export dans le repère de référence : même image quelle que soit
    // l'orientation au moment d'enregistrer.
    const ex = document.createElement("canvas");
    ex.width = Math.round(ref.w * EXPORT_SCALE);
    ex.height = Math.round(ref.h * EXPORT_SCALE);
    const ctx = ex.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, ex.width, ex.height);
    ctx.setTransform(EXPORT_SCALE, 0, 0, EXPORT_SCALE, 0, 0);
    for (const s of strokesRef.current) drawStroke(ctx, s);
    ex.toBlob((blob) => { if (blob) onSave(blob); }, "image/png");
  };

  if (typeof document === "undefined" || !open) return null;

  const toolBtn = "w-10 h-10 flex items-center justify-center rounded-full transition-colors touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70";

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Croquis"
      // Pas de sélection de texte ni de loupe / menu contextuel iOS sur appui
      // long pendant qu'on dessine (audit 2026-12-08).
      className="fixed inset-0 z-[90] bg-black/80 backdrop-blur-sm flex flex-col select-none [-webkit-touch-callout:none]"
    >
      {/* Barre du haut */}
      <div className="flex items-center justify-between px-4 py-3 flex-shrink-0">
        <button onClick={requestClose} className="w-11 h-11 flex items-center justify-center rounded-full bg-white/10 text-white/90 hover:bg-white/20 transition-colors touch-manipulation" aria-label="Fermer">
          <X size={18} strokeWidth={2} />
        </button>
        <p className="text-sm font-medium text-white/90">Croquis</p>
        <button onClick={save} disabled={!hasStrokes || saving} className="flex items-center gap-1.5 px-4 h-11 rounded-full bg-white text-black text-sm font-medium disabled:opacity-40 transition-opacity touch-manipulation">
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} strokeWidth={2.5} />}
          {saving ? "…" : "OK"}
        </button>
      </div>

      {/* Zone de dessin (papier) — touch-none sur toute la scène : une paume posée
          dans la marge ne fait ni défiler ni zoomer la page. */}
      <div className="flex-1 min-h-0 px-4 pb-3 touch-none">
        <div ref={stageRef} className="w-full h-full flex items-center justify-center">
          <div
            className="relative rounded-2xl overflow-hidden shadow-2xl"
            style={{ backgroundColor: PAPER, width: fit?.w ?? 0, height: fit?.h ?? 0 }}
          >
            <canvas ref={committedRef} className="absolute inset-0" style={{ touchAction: "none" }} />
            <canvas ref={liveRef} className="absolute inset-0" style={{ touchAction: "none" }} />
          </div>
        </div>
      </div>

      {/* Barre d'outils — cibles de 40px minimum au tactile. */}
      <div className="flex-shrink-0 px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-1 flex flex-col items-center gap-2">
        <div className="flex items-center">
          {COLORS.map((c) => (
            <button key={c} onClick={() => setColor(c)} className={cn(toolBtn)} aria-label={`Couleur ${c}`} aria-pressed={color === c}>
              <span className={cn("w-7 h-7 rounded-full border-2 transition-transform", color === c ? "border-white scale-110" : "border-white/20")} style={{ backgroundColor: c }} />
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <div className="flex items-center gap-1 bg-white/10 rounded-full p-1">
            <button onClick={() => setTool("pen")} className={cn(toolBtn, tool === "pen" ? "bg-white text-black" : "text-white/80")} aria-label="Stylo" aria-pressed={tool === "pen"}><Pen size={16} strokeWidth={2} /></button>
            <button onClick={() => setTool("marker")} className={cn(toolBtn, tool === "marker" ? "bg-white text-black" : "text-white/80")} aria-label="Marqueur" aria-pressed={tool === "marker"}><Highlighter size={16} strokeWidth={2} /></button>
          </div>
          <div className="flex items-center gap-1 bg-white/10 rounded-full p-1">
            {WIDTHS.map((wd) => (
              <button key={wd} onClick={() => setWidth(wd)} className={cn(toolBtn, width === wd ? "bg-white" : "")} aria-label={`Épaisseur ${wd}`} aria-pressed={width === wd}>
                <span className="rounded-full" style={{ width: wd + 3, height: wd + 3, backgroundColor: width === wd ? "#000" : "#fff" }} />
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1 bg-white/10 rounded-full p-1">
            <button onClick={undo} disabled={!hasStrokes} className={cn(toolBtn, "text-white/80 disabled:opacity-30")} aria-label="Annuler le dernier trait" title="Annuler (Ctrl/⌘+Z)"><Undo2 size={16} strokeWidth={2} /></button>
            <button onClick={clearAll} disabled={!hasStrokes} className={cn(toolBtn, "text-white/80 disabled:opacity-30")} aria-label="Tout effacer"><Trash2 size={16} strokeWidth={2} /></button>
          </div>
          {/* Bascule « Stylet seul » : n'apparaît qu'une fois un stylet détecté
              (inutile au doigt seul). Activée d'office → rejet de la paume. */}
          {penSeen && (
            <button
              onClick={() => { stylusOnlyRef.current = !stylusOnly; setStylusOnly(!stylusOnly); }}
              className={cn("h-12 px-3 flex items-center gap-1.5 rounded-full text-xs font-medium transition-colors touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70", stylusOnly ? "bg-white text-black" : "bg-white/10 text-white/80")}
              aria-pressed={stylusOnly}
              title={stylusOnly ? "Le doigt est ignoré (rejet de la paume)" : "Le doigt dessine aussi"}
            >
              <PenTool size={15} strokeWidth={2} />
              Stylet seul
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
