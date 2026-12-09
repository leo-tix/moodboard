"use client";

// Mode recadrage d'image « in-place » (façon Keynote / Figma).
//
// Rendu dans le calque overlay de l'éditeur (même transformation que la
// planche → coordonnées planche, suit le pan/zoom sans délai) :
//   - voile sombre sur le reste de la planche (clic = valider) ;
//   - image ENTIÈRE en fantôme (déplaçable : l'image glisse sous le cadre) ;
//   - zone recadrée nette + cadre à poignées (redimensionnable, borné à
//     l'image ; Maj = proportions conservées sur les coins) ;
//   - barre : Réinitialiser / Annuler / Valider.
// Entrée ou double-clic dans le cadre = valider, Échap = annuler, flèches =
// décaler l'image (Maj = ×10).
//
// L'éditeur applique le patch renvoyé par onCommit via son pipeline habituel
// (updateElements → historique undo/redo + enregistrement).

import React, { useEffect, useRef, useState } from "react";
import { Check, RotateCcw, X } from "lucide-react";
import { getImageUrl, getThumbnailUrl } from "@/lib/storage/urls";
import type { ImageElement } from "@/lib/moodboard/types";
import {
  cropStateToPatch,
  getImageCrop,
  initialCropState,
  moveImageUnderFrame,
  resizeFrame,
  sourceAspect,
  type HandleDir,
  type Rect,
} from "@/lib/moodboard/imageCrop";
import { HANDLE_CURSORS, HandleVisual, SELECTION_COLOR, handleMetrics } from "./handles";

interface Props {
  element: ImageElement;
  zoom: number;
  isTouch: boolean;
  onCommit: (patch: Partial<ImageElement>) => void;
  onCancel: () => void;
}

/** Demi-étendue du voile (unités planche) — couvre toute vue raisonnable. */
const BACKDROP = 200_000;
/** Taille minimale du cadre, en px écran. */
const MIN_FRAME_PX = 24;

const DIRS: HandleDir[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

export function ImageCropOverlay({ element, zoom, isTouch, onCommit, onCancel }: Props) {
  const z = zoom > 0 ? zoom : 1;
  const crop = getImageCrop(element);
  // Ratio source connu d'avance (aspectRatio, ou déduit d'un recadrage) ;
  // sinon on attend le chargement de l'image pour le mesurer.
  const knownAspect =
    typeof element.aspectRatio === "number" && element.aspectRatio > 0
      ? element.aspectRatio
      : crop
        ? sourceAspect(element, crop)
        : null;

  const [aspect, setAspect] = useState<number | null>(knownAspect);
  const [state, setState] = useState<{ img: Rect; frame: Rect } | null>(() =>
    knownAspect ? initialCropState(element, knownAspect) : null,
  );
  const [active, setActive] = useState(false);

  // Refs pour les gestionnaires natifs (clavier) sans les ré-abonner.
  const stateRef = useRef(state);
  const aspectRef = useRef(aspect);
  const zoomRef = useRef(z);
  const cbRef = useRef({ onCommit, onCancel });
  useEffect(() => {
    stateRef.current = state;
    aspectRef.current = aspect;
    zoomRef.current = z;
    cbRef.current = { onCommit, onCancel };
  });

  const url = getImageUrl(element.storageKey);
  const fallback = element.thumbnailKey ? getThumbnailUrl(element.thumbnailKey) : null;
  const [src, setSrc] = useState(url);

  const commit = () => {
    const s = stateRef.current;
    const a = aspectRef.current;
    if (!s || !a) { cbRef.current.onCancel(); return; }
    cbRef.current.onCommit({ ...cropStateToPatch(s.img, s.frame), aspectRatio: a });
  };

  // Clavier : capturé AVANT les raccourcis de l'éditeur (Suppr, Ctrl+Z…), qui
  // ne doivent pas agir sur l'image pendant le recadrage. Espace (pan) et le
  // zoom clavier restent disponibles.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.key === " ") return;
      if ((e.ctrlKey || e.metaKey) && ["=", "+", "-", "0"].includes(e.key)) return;
      e.stopPropagation();
      if (e.key === "Escape") { e.preventDefault(); cbRef.current.onCancel(); return; }
      if (e.key === "Enter") { e.preventDefault(); commit(); return; }
      const arrows: Record<string, [number, number]> = {
        ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
      };
      const d = arrows[e.key];
      if (d) {
        e.preventDefault();
        const s = stateRef.current;
        if (!s) return;
        const step = (e.shiftKey ? 10 : 1) / zoomRef.current;
        setState({ ...s, img: moveImageUnderFrame(s.img, s.frame, d[0] * step, d[1] * step) });
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace" || e.ctrlKey || e.metaKey) e.preventDefault();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // commit lit tout via des refs : abonnement unique.
  }, []);

  /** Glisser générique (souris, doigt, stylet) avec capture du pointeur. */
  const beginDrag = (
    e: React.PointerEvent<HTMLElement>,
    onDelta: (dx: number, dy: number, ev: PointerEvent) => void,
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const target = e.currentTarget;
    const id = e.pointerId;
    try { target.setPointerCapture(id); } catch { /* pointeur déjà relâché */ }
    const sx = e.clientX;
    const sy = e.clientY;
    const zz = zoomRef.current;
    setActive(true);
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      onDelta((ev.clientX - sx) / zz, (ev.clientY - sy) / zz, ev);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      setActive(false);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };

  const startMove = (e: React.PointerEvent<HTMLElement>) => {
    const s0 = stateRef.current;
    if (!s0) return;
    beginDrag(e, (dx, dy) => {
      setState({ ...s0, img: moveImageUnderFrame(s0.img, s0.frame, dx, dy) });
    });
  };

  const startResize = (dir: HandleDir) => (e: React.PointerEvent<HTMLElement>) => {
    const s0 = stateRef.current;
    if (!s0) return;
    beginDrag(e, (dx, dy, ev) => {
      const frame = resizeFrame(s0.frame, s0.img, dir, dx, dy, ev.shiftKey, MIN_FRAME_PX / zoomRef.current);
      setState({ ...s0, frame });
    });
  };

  const reset = () => {
    const s = stateRef.current;
    if (!s) return;
    // Image entière visible, à sa taille actuelle.
    setState({ img: s.img, frame: { ...s.img } });
  };

  // Les clics dans l'overlay ne doivent atteindre ni la planche (sélection
  // au lasso, désélection) ni les éléments dessous.
  const stopMouse = (e: React.MouseEvent) => e.stopPropagation();

  const m = handleMetrics(isTouch);
  const hit = m.cornerHit / z;
  const edgeHit = m.edgeHit / z;

  const ghostImg = (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      draggable={false}
      onError={() => { if (fallback && src !== fallback) setSrc(fallback); }}
      onLoad={(e) => {
        if (aspectRef.current) return;
        const im = e.currentTarget;
        if (!im.naturalWidth || !im.naturalHeight) return;
        const a = im.naturalWidth / im.naturalHeight;
        setAspect(a);
        setState(initialCropState(element, a));
      }}
      style={{
        position: "absolute",
        left: state ? state.img.x : element.x,
        top: state ? state.img.y : element.y,
        width: state ? state.img.w : element.w,
        height: state ? state.img.h : element.h,
        maxWidth: "none",
        maxHeight: "none",
        opacity: state ? 0.38 : 0,
        pointerEvents: state ? "auto" : "none",
        cursor: "move",
        touchAction: "none",
        userSelect: "none",
      }}
      onPointerDown={startMove}
    />
  );

  return (
    <div
      data-role="ui"
      className="absolute"
      style={{ left: 0, top: 0, width: 0, height: 0, zIndex: 100000 }}
      onMouseDown={stopMouse}
      onClick={stopMouse}
      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
    >
      {/* Voile : clic extérieur = valider */}
      <div
        style={{
          position: "absolute",
          left: -BACKDROP,
          top: -BACKDROP,
          width: BACKDROP * 2,
          height: BACKDROP * 2,
          background: "rgba(0,0,0,0.55)",
          pointerEvents: "auto",
          touchAction: "none",
        }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.stopPropagation();
          e.preventDefault();
          commit();
        }}
      />

      {/* Image entière en fantôme */}
      {ghostImg}

      {state && (
        <>
          {/* Zone recadrée nette — glisser = déplacer l'image sous le cadre */}
          <div
            style={{
              position: "absolute",
              left: state.frame.x,
              top: state.frame.y,
              width: state.frame.w,
              height: state.frame.h,
              overflow: "hidden",
              pointerEvents: "auto",
              cursor: "move",
              touchAction: "none",
            }}
            onPointerDown={startMove}
            onDoubleClick={(e) => { e.stopPropagation(); commit(); }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={src}
              alt={element.title}
              draggable={false}
              style={{
                position: "absolute",
                left: state.img.x - state.frame.x,
                top: state.img.y - state.frame.y,
                width: state.img.w,
                height: state.img.h,
                maxWidth: "none",
                maxHeight: "none",
                pointerEvents: "none",
                userSelect: "none",
              }}
            />
            {/* Grille des tiers pendant la manipulation */}
            {active && (
              <div className="absolute inset-0 pointer-events-none">
                {[1, 2].map((i) => (
                  <React.Fragment key={i}>
                    <div style={{ position: "absolute", top: 0, bottom: 0, left: `${(i * 100) / 3}%`, width: 1 / z, background: "rgba(255,255,255,0.45)" }} />
                    <div style={{ position: "absolute", left: 0, right: 0, top: `${(i * 100) / 3}%`, height: 1 / z, background: "rgba(255,255,255,0.45)" }} />
                  </React.Fragment>
                ))}
              </div>
            )}
          </div>

          {/* Cadre + poignées */}
          <div
            style={{
              position: "absolute",
              left: state.frame.x,
              top: state.frame.y,
              width: state.frame.w,
              height: state.frame.h,
              outline: `${1.5 / z}px solid ${SELECTION_COLOR}`,
              pointerEvents: "none",
            }}
          >
            {DIRS.map((dir) => {
              const corner = dir.length === 2;
              const cx = dir.includes("w") ? 0 : dir.includes("e") ? state.frame.w : state.frame.w / 2;
              const cy = dir.includes("n") ? 0 : dir.includes("s") ? state.frame.h : state.frame.h / 2;
              // Côtés : zone allongée le long du bord (hors coins).
              const hw = corner ? hit : dir === "n" || dir === "s" ? Math.max(edgeHit, state.frame.w - hit) : edgeHit;
              const hh = corner ? hit : dir === "e" || dir === "w" ? Math.max(edgeHit, state.frame.h - hit) : edgeHit;
              const showPill = corner || (dir === "n" || dir === "s" ? state.frame.w * z >= 56 : state.frame.h * z >= 56);
              return (
                <div
                  key={dir}
                  className="group/h absolute"
                  style={{
                    left: cx - hw / 2,
                    top: cy - hh / 2,
                    width: hw,
                    height: hh,
                    cursor: HANDLE_CURSORS[dir],
                    pointerEvents: "auto",
                    touchAction: "none",
                    zIndex: corner ? 2 : 1,
                  }}
                  onPointerDown={startResize(dir)}
                >
                  {showPill && (
                    <HandleVisual
                      kind={corner ? "corner" : "edge"}
                      zoom={z}
                      isTouch={isTouch}
                      horizontal={dir === "n" || dir === "s"}
                    />
                  )}
                </div>
              );
            })}
          </div>

          {/* Barre d'actions, au-dessus du cadre, taille écran constante */}
          <div
            className="absolute flex items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-elevated)]/95 p-1 shadow-2xl backdrop-blur"
            style={{
              left: state.frame.x + state.frame.w / 2,
              top: Math.min(state.frame.y, state.img.y),
              transform: `translate(-50%, calc(-100% - ${10}px)) scale(${1 / z})`,
              transformOrigin: "bottom center",
              pointerEvents: "auto",
              whiteSpace: "nowrap",
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <CropBarButton onClick={reset} title="Afficher l'image entière">
              <RotateCcw size={isTouch ? 16 : 13} strokeWidth={1.9} />
              <span>Réinitialiser</span>
            </CropBarButton>
            <div className="mx-0.5 h-4 w-px bg-[var(--border-default)]" />
            <CropBarButton onClick={() => cbRef.current.onCancel()} title="Annuler (Échap)">
              <X size={isTouch ? 16 : 13} strokeWidth={1.9} />
              <span>Annuler</span>
            </CropBarButton>
            <CropBarButton onClick={commit} title="Valider (Entrée)" primary>
              <Check size={isTouch ? 16 : 13} strokeWidth={2.2} />
              <span>Valider</span>
            </CropBarButton>
          </div>
        </>
      )}
    </div>
  );
}

function CropBarButton({
  children,
  onClick,
  title,
  primary = false,
}: {
  children: React.ReactNode;
  onClick: () => void;
  title: string;
  primary?: boolean;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={(e) => { e.stopPropagation(); onClick(); }}
      className={`flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium transition-colors pointer-coarse:px-3 pointer-coarse:py-2 pointer-coarse:text-sm ${
        primary
          ? "bg-[#5b9dff] text-white hover:bg-[#4a8cf0]"
          : "text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
      }`}
    >
      {children}
    </button>
  );
}

// ── Double-tap tactile ────────────────────────────────────────────────────────

/**
 * Détecte un double-tap DOIGT à partir des appuis reçus par l'élément (le
 * `onMouseDown` de react-rnd reçoit aussi les touchstart). Les mousedown
 * synthétiques qui suivent un toucher sont ignorés ; la souris passe par le
 * vrai `dblclick`.
 */
export function useDoubleTap(onDoubleTap: () => void) {
  const ref = useRef({ t: 0, x: 0, y: 0 });
  const cb = useRef(onDoubleTap);
  useEffect(() => { cb.current = onDoubleTap; });
  return (e: MouseEvent | TouchEvent) => {
    if (!("touches" in e)) return;
    if (e.touches.length !== 1) { ref.current.t = 0; return; }
    const now = performance.now();
    const { clientX: x, clientY: y } = e.touches[0];
    const prev = ref.current;
    const isDouble = now - prev.t < 350 && Math.hypot(x - prev.x, y - prev.y) < 30;
    ref.current = isDouble ? { t: 0, x: 0, y: 0 } : { t: now, x, y };
    if (isDouble) cb.current();
  };
}
