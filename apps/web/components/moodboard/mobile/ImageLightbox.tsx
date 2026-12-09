"use client";

import { useEffect, useState } from "react";
import { X } from "lucide-react";

/**
 * Plein écran d'une image de la planche (visionneuse partagée, tap sur une
 * image). La vignette s'affiche tout de suite, l'original la remplace dès
 * qu'il est chargé. Fermeture : bouton, tap sur le fond, Échap.
 */
export function ImageLightbox({
  src,
  placeholderSrc,
  alt,
  onClose,
}: {
  src: string;
  placeholderSrc?: string | null;
  alt: string;
  onClose: () => void;
}) {
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={alt || "Image"}
      data-role="ui"
      className="fixed inset-0 z-[500] bg-black/92 flex items-center justify-center"
      style={{
        padding: "calc(env(safe-area-inset-top) + 48px) calc(env(safe-area-inset-right) + 8px) calc(env(safe-area-inset-bottom) + 40px) calc(env(safe-area-inset-left) + 8px)",
        touchAction: "none",
        overscrollBehavior: "contain",
      }}
      onClick={onClose}
    >
      {placeholderSrc && !loaded && (
        <img
          src={placeholderSrc}
          alt=""
          aria-hidden
          className="absolute max-w-[calc(100%-16px)] max-h-[calc(100%-96px)] object-contain blur-[2px]"
          draggable={false}
        />
      )}
      <img
        src={src}
        alt={alt}
        onLoad={() => setLoaded(true)}
        className={`relative max-w-full max-h-full object-contain select-none transition-opacity duration-200 ${loaded ? "opacity-100" : "opacity-0"}`}
        draggable={false}
        style={{ WebkitTouchCallout: "default" }}
        onClick={(e) => e.stopPropagation()}
      />
      {alt && (
        <p
          className="absolute left-4 right-4 text-center text-xs text-white/70 truncate pointer-events-none"
          style={{ bottom: "calc(env(safe-area-inset-bottom) + 12px)" }}
        >
          {alt}
        </p>
      )}
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); onClose(); }}
        aria-label="Fermer"
        className="absolute w-11 h-11 rounded-full bg-white/10 text-white flex items-center justify-center"
        style={{ top: "calc(env(safe-area-inset-top) + 4px)", right: "calc(env(safe-area-inset-right) + 4px)" }}
      >
        <X size={20} strokeWidth={2} />
      </button>
    </div>
  );
}
