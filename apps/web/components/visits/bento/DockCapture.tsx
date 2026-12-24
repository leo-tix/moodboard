"use client";

import { Camera } from "lucide-react";
import { cn } from "@/lib/utils";

// Barre de capture, ancrée en bas : le pendant de VisitTopBar. Les boutons
// flottaient sur le carnet et cachaient des mots en pleine lecture ; ici le
// texte s'arrête net au-dessus de la barre, rien n'est posé dessus.
// Galerie et mémo à gauche, photo au centre, état de la visite à droite.

/** Position et trame de la barre. L'état (OutboxIndicator), rendu à part, s'y
 *  superpose avec la même trame. `seule` : hors de la coquille de l'app, donc
 *  sans barre d'onglets ni menu latéral. z-30 : sous la feuille « Plus ». */
export const bandeDock = (seule?: boolean) => cn(
  "fixed right-0 z-30",
  seule
    ? "left-0 bottom-0 pb-[env(safe-area-inset-bottom)]"
    : "left-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] md:left-14 xl:left-56 md:bottom-0 md:pb-[env(safe-area-inset-bottom)]",
);
export const TRAME_DOCK =
  "max-w-4xl mx-auto px-4 md:px-6 h-17 [@media(max-height:500px)]:h-14 grid grid-cols-[1fr_auto_1fr] items-center gap-2.5";

export const BOUTON_DOCK =
  "relative w-11 h-11 rounded-full flex items-center justify-center bg-[var(--bg-elevated)] border border-[var(--border-default)] text-[var(--text-primary)] active:scale-95 transition-transform touch-manipulation";

export function DockCapture({ seule, gauche, droite, photo }: {
  seule?: boolean;
  gauche: React.ReactNode;
  droite?: React.ReactNode;
  photo: React.ComponentProps<"button">;
}) {
  return (
    <div
      role="group"
      aria-label="Ajouter au carnet"
      className={bandeDock(seule)}
      // Style inline : même contrainte que VisitTopBar (color-mix + Tailwind).
      style={{
        backgroundColor: "color-mix(in srgb, var(--bg-base) 92%, transparent)",
        backdropFilter: "blur(12px)",
        WebkitBackdropFilter: "blur(12px)",
        borderTop: "1px solid var(--border-subtle)",
      }}
    >
      <div className={TRAME_DOCK}>
        <div className="flex items-center justify-end gap-2">{gauche}</div>
        <button
          type="button"
          {...photo}
          onContextMenu={(e) => e.preventDefault()}
          className="w-14 h-14 [@media(max-height:500px)]:w-12 [@media(max-height:500px)]:h-12 rounded-full flex items-center justify-center bg-[var(--text-primary)] text-[var(--bg-base)] active:scale-95 transition-transform select-none touch-none"
          style={{ WebkitTouchCallout: "none" }}
        >
          <Camera size={24} strokeWidth={1.9} aria-hidden />
        </button>
        <div className="flex items-center justify-start gap-2 min-w-0">{droite}</div>
      </div>
    </div>
  );
}
