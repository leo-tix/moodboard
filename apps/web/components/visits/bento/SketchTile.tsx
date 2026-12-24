"use client";

import { PenLine } from "lucide-react";
import { cn } from "@/lib/utils";
import { getThumbnailUrl } from "@/lib/storage/urls";
import type { JournalTileContent } from "@/lib/visits/bentoTypes";

type SketchContent = Extract<JournalTileContent, { type: "sketch" }>;

// Tuile croquis — affiche le PNG dessiné (fond papier inclus dans l'image).
export function SketchTile({ content, fitContain, entier }: { content: SketchContent; fitContain?: boolean; entier?: boolean }) {
  const key = content.thumbnailKey ?? content.storageKey;
  if (!key) {
    return (
      // État vide explicite (avant : une icône seule, peu parlante) — audit 2026-12-08.
      <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 p-2 bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
        <PenLine size={20} strokeWidth={1.75} aria-hidden />
        <span className="text-[11px] italic text-center leading-tight">Croquis indisponible</span>
      </div>
    );
  }
  if (fitContain) {
    // Ratio d'origine : croquis entier, marge + coins arrondis.
    return (
      <div className="w-full h-full flex items-center justify-center p-2 bg-[var(--bg-surface)]">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={getThumbnailUrl(key)} alt="Croquis dessiné pendant la visite" loading="lazy" draggable={false} className="max-w-full max-h-full w-auto h-auto object-contain rounded-xl bg-[#f7f5ef]" />
      </div>
    );
  }
  return (
    <div className="w-full h-full bg-[#f7f5ef]">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={getThumbnailUrl(key)} alt="Croquis dessiné pendant la visite" loading="lazy" draggable={false} className={cn("w-full h-full", entier ? "object-contain" : "object-cover")} />
    </div>
  );
}
