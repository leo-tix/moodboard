"use client";

// Outils partagés éditeur / visionneuse pour l'usage au doigt sur téléphone :
// cadrage « tout afficher » adapté aux petits écrans, double-tap, clavier
// virtuel (visualViewport), verrouillage du zoom automatique iOS.

import { useEffect, useState, type RefObject } from "react";

type Rect = { x: number; y: number; w: number; h: number };

/**
 * Calcule le zoom + la translation qui cadrent `rects` dans un viewport
 * `width`×`height`. La marge s'adapte à la taille de l'écran (80 px sur
 * ordinateur, ~20 px sur téléphone : avec 80 px de chaque côté, un iPhone de
 * 375 px ne gardait que 215 px utiles).
 */
export function computeFitView(
  rects: Rect[],
  width: number,
  height: number,
  opts: { zoomMin: number; zoomMax: number },
): { zoom: number; pan: { x: number; y: number } } | null {
  if (rects.length === 0 || width <= 0 || height <= 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const r of rects) {
    if (r.x < minX) minX = r.x;
    if (r.y < minY) minY = r.y;
    if (r.x + r.w > maxX) maxX = r.x + r.w;
    if (r.y + r.h > maxY) maxY = r.y + r.h;
  }
  const bw = Math.max(1, maxX - minX);
  const bh = Math.max(1, maxY - minY);
  const pad = Math.min(80, Math.max(12, Math.min(width, height) * 0.06));
  const zoom = Math.min(opts.zoomMax, Math.max(opts.zoomMin,
    Math.min((width - pad * 2) / bw, (height - pad * 2) / bh),
  ));
  return {
    zoom,
    pan: {
      x: (width - bw * zoom) / 2 - minX * zoom,
      y: (height - bh * zoom) / 2 - minY * zoom,
    },
  };
}

/** Délai / distance max entre deux taps pour former un double-tap. */
export const DOUBLE_TAP_MS = 320;
export const DOUBLE_TAP_SLOP = 30;

export type TapRecord = { t: number; x: number; y: number; id: string | null };

/** Vrai si `next` complète un double-tap commencé par `prev` (même cible). */
export function isDoubleTap(prev: TapRecord | null, next: TapRecord): boolean {
  return !!prev
    && next.t - prev.t < DOUBLE_TAP_MS
    && Math.hypot(next.x - prev.x, next.y - prev.y) < DOUBLE_TAP_SLOP
    && prev.id === next.id;
}

/**
 * Pendant que le canvas est monté :
 *  - `maximum-scale=1` sur la balise viewport : iOS ne zoome plus toute la
 *    page quand on donne le focus à un champ dont la police fait < 16 px (le
 *    texte en cours d'édition est à l'échelle du canvas, souvent plus petit) ;
 *    le pincement est de toute façon géré par le canvas lui-même ;
 *  - `overscroll-behavior: none` sur html/body : pas de rebond ni de
 *    « tirer pour rafraîchir » parasite pendant un pan au doigt.
 * Tout est restauré au démontage.
 */
export function useCanvasPageLock() {
  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
    const prevContent = meta?.getAttribute("content") ?? null;
    if (meta && prevContent !== null && !/maximum-scale/i.test(prevContent)) {
      meta.setAttribute("content", `${prevContent}, maximum-scale=1`);
    }
    const html = document.documentElement;
    const body = document.body;
    const prevHtml = html.style.overscrollBehavior;
    const prevBody = body.style.overscrollBehavior;
    html.style.overscrollBehavior = "none";
    body.style.overscrollBehavior = "none";
    return () => {
      if (meta && prevContent !== null) meta.setAttribute("content", prevContent);
      html.style.overscrollBehavior = prevHtml;
      body.style.overscrollBehavior = prevBody;
    };
  }, []);
}

export type KeyboardViewport = {
  /** Hauteur masquée en bas de l'écran par le clavier virtuel (px CSS). */
  inset: number;
  /** Zone réellement visible (coordonnées du layout viewport). */
  top: number;
  height: number;
};

/** Hauteur du clavier virtuel (0 si fermé / pas de visualViewport). */
export function useKeyboardViewport(): KeyboardViewport {
  const [state, setState] = useState<KeyboardViewport>({ inset: 0, top: 0, height: 0 });
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    let raf = 0;
    const update = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const inset = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
        // < 60 px : barre d'URL qui se replie, pas un clavier.
        const next = { inset: inset < 60 ? 0 : inset, top: Math.round(vv.offsetTop), height: Math.round(vv.height) };
        setState((prev) =>
          prev.inset === next.inset && prev.top === next.top && prev.height === next.height ? prev : next,
        );
      });
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      cancelAnimationFrame(raf);
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, []);
  return state;
}

function isEditableEl(el: Element | null): el is HTMLElement {
  if (!el || !(el instanceof HTMLElement)) return false;
  return el.isContentEditable || el.tagName === "TEXTAREA"
    || (el.tagName === "INPUT" && !/^(button|checkbox|color|file|radio|range|submit)$/i.test((el as HTMLInputElement).type));
}

/** Champ éditable du canvas ayant le focus (texte, mémo…), sinon null. */
export function focusedCanvasEditable(container: HTMLElement | null): HTMLElement | null {
  const a = typeof document !== "undefined" ? document.activeElement : null;
  if (!container || !a || !container.contains(a) || !isEditableEl(a)) return null;
  return a as HTMLElement;
}

/**
 * Garde le champ du canvas en cours d'édition visible au-dessus du clavier
 * virtuel : à chaque redimensionnement du visualViewport (ouverture du
 * clavier), à la prise de focus et à chaque frappe (le texte grandit), on
 * translate la VUE du canvas (`panBy`, en px écran) juste assez pour que le
 * champ tienne dans la zone visible. À la fermeture du clavier on ne revient
 * pas en arrière (pas de saut) ; on remet seulement à zéro un éventuel
 * défilement de la page ou du viewport provoqué par le navigateur.
 */
export function useKeepEditableAboveKeyboard(
  containerRef: RefObject<HTMLElement | null>,
  panBy: (dx: number, dy: number) => void,
  opts: { bottomReserve?: number } = {},
) {
  const bottomReserve = opts.bottomReserve ?? 64;
  useEffect(() => {
    const vv = window.visualViewport;
    let raf = 0;
    const check = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const container = containerRef.current;
        if (!container) return;
        // Le navigateur fait parfois défiler un conteneur overflow:hidden pour
        // montrer le champ focalisé : le canvas « saute ». On annule.
        if (container.scrollTop !== 0) container.scrollTop = 0;
        if (container.scrollLeft !== 0) container.scrollLeft = 0;
        if (!vv) return;
        const keyboardOpen = window.innerHeight - vv.height - vv.offsetTop > 60 || vv.height < window.innerHeight - 120;
        if (!keyboardOpen) {
          // Clavier refermé : la page ne doit jamais rester décalée.
          if (window.scrollY !== 0 || window.scrollX !== 0) window.scrollTo(0, 0);
          return;
        }
        const field = focusedCanvasEditable(container);
        if (!field) return;
        const r = field.getBoundingClientRect();
        const cr = container.getBoundingClientRect();
        const top = Math.max(cr.top, vv.offsetTop) + 12;
        const bottom = Math.min(cr.bottom, vv.offsetTop + vv.height) - bottomReserve;
        const left = Math.max(cr.left, vv.offsetLeft) + 12;
        const right = Math.min(cr.right, vv.offsetLeft + vv.width) - 12;
        let dy = 0;
        if (r.bottom > bottom) dy = bottom - r.bottom;
        if (r.top + dy < top) dy = top - r.top; // champ plus haut que la zone : on montre son début
        let dx = 0;
        if (r.width < right - left) {
          if (r.right > right) dx = right - r.right;
          if (r.left + dx < left) dx = left - r.left;
        } else if (r.left < left || r.left > right) {
          dx = left - r.left;
        }
        if (Math.abs(dx) > 1 || Math.abs(dy) > 1) panBy(dx, dy);
      });
    };
    const containerEl = containerRef.current;
    vv?.addEventListener("resize", check);
    vv?.addEventListener("scroll", check);
    document.addEventListener("focusin", check);
    document.addEventListener("input", check, true);
    containerEl?.addEventListener("scroll", check);
    return () => {
      cancelAnimationFrame(raf);
      vv?.removeEventListener("resize", check);
      vv?.removeEventListener("scroll", check);
      document.removeEventListener("focusin", check);
      document.removeEventListener("input", check, true);
      containerEl?.removeEventListener("scroll", check);
    };
  }, [containerRef, panBy, bottomReserve]);
}

/**
 * iOS n'ouvre le clavier que si `focus()` est appelé PENDANT le geste de
 * l'utilisateur. Or le champ d'un nouveau texte n'existe qu'après le rendu
 * React. On donne donc d'abord le focus (synchrone, dans le gestionnaire du
 * tap) à un champ caché de 16 px : le clavier s'ouvre, et le vrai champ, monté
 * juste après, récupère le focus sans que le clavier se referme.
 */
export function primeVirtualKeyboard() {
  if (typeof document === "undefined") return;
  let proxy = document.getElementById("mb-keyboard-proxy") as HTMLTextAreaElement | null;
  if (!proxy) {
    proxy = document.createElement("textarea");
    proxy.id = "mb-keyboard-proxy";
    proxy.setAttribute("aria-hidden", "true");
    proxy.tabIndex = -1;
    Object.assign(proxy.style, {
      position: "fixed", top: "0", left: "0", width: "1px", height: "1px",
      opacity: "0", fontSize: "16px", border: "0", padding: "0",
      pointerEvents: "none", zIndex: "-1",
    } satisfies Partial<CSSStyleDeclaration>);
    document.body.appendChild(proxy);
  }
  try { proxy.focus({ preventScroll: true }); } catch { proxy.focus(); }
  // Filet : si le vrai champ n'a pas pris le relais, on referme proprement.
  const p = proxy;
  window.setTimeout(() => { if (document.activeElement === p) p.blur(); }, 800);
}
