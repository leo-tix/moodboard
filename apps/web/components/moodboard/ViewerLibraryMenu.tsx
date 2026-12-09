"use client";

import { useCallback, useEffect, useMemo, useState, type RefObject } from "react";
import { ExternalLink } from "lucide-react";
import type { CanvasElement, ImageElement } from "@/lib/moodboard/types";
import { useOwnedInspirations, openInspirationInLibrary } from "@/components/moodboard/useOwnedInspirations";

/**
 * Visionneuse (lecture seule) : clic droit sur une image → « Ouvrir dans la
 * bibliothèque », UNIQUEMENT si le visiteur est connecté et possède cette
 * image (la fiche /library/[id] est réservée au propriétaire). Les autres
 * visiteurs gardent le menu natif du navigateur.
 *
 * Les éléments de la visionneuse ne captent pas le pointeur : on teste donc
 * le point cliqué contre les boîtes des images (la plus haute gagne).
 */
export function useViewerLibraryMenu({
  elements,
  enabled,
  viewportRef,
  panRef,
  zoomRef,
}: {
  elements: CanvasElement[];
  enabled: boolean;
  viewportRef: RefObject<HTMLDivElement | null>;
  panRef: RefObject<{ x: number; y: number }>;
  zoomRef: RefObject<number>;
}) {
  const images = useMemo(
    () => elements.filter((e): e is ImageElement => e.type === "image"),
    [elements],
  );
  const ids = useMemo(() => images.map((i) => i.inspirationId), [images]);
  const owned = useOwnedInspirations(ids, enabled);
  const [menu, setMenu] = useState<{ x: number; y: number; inspirationId: string } | null>(null);

  const onContextMenu = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!enabled || owned.size === 0) return;
    const vp = viewportRef.current;
    if (!vp) return;
    const rect = vp.getBoundingClientRect();
    const z = zoomRef.current || 1;
    const cx = (e.clientX - rect.left - panRef.current.x) / z;
    const cy = (e.clientY - rect.top - panRef.current.y) / z;
    const hit = images
      .filter((im) => cx >= im.x && cx <= im.x + im.w && cy >= im.y && cy <= im.y + im.h)
      .sort((a, b) => b.zIndex - a.zIndex)[0];
    if (!hit || !owned.has(hit.inspirationId)) return;
    e.preventDefault();
    setMenu({ x: e.clientX - rect.left, y: e.clientY - rect.top, inspirationId: hit.inspirationId });
  }, [enabled, owned, images, viewportRef, panRef, zoomRef]);

  // Fermeture : clic ailleurs, Échap, molette (la vue bouge sous le menu).
  useEffect(() => {
    if (!menu) return;
    const close = (ev: Event) => {
      if (ev.target instanceof Element && ev.target.closest('[data-role="viewer-library-menu"]')) return;
      setMenu(null);
    };
    const onKey = (ev: KeyboardEvent) => { if (ev.key === "Escape") setMenu(null); };
    window.addEventListener("mousedown", close);
    window.addEventListener("wheel", close, { passive: true });
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("wheel", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const menuNode = menu ? (
    <div
      data-role="viewer-library-menu"
      className="absolute z-[300] min-w-[200px] bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-lg shadow-2xl py-1 text-xs"
      style={{ left: menu.x, top: menu.y }}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button
        className="w-full flex items-center gap-2 px-3 py-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] transition-colors"
        onClick={() => { openInspirationInLibrary(menu.inspirationId); setMenu(null); }}
      >
        <ExternalLink size={13} strokeWidth={1.75} />
        Ouvrir dans la bibliothèque
      </button>
    </div>
  ) : null;

  return { onContextMenu, menuNode };
}
