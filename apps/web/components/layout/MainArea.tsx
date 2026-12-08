"use client";

import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { isBoardEditRoute } from "@/components/layout/BottomNav";

// Zone de contenu principale du shell (app)/layout.tsx. Le layout est un
// composant serveur : ce petit client lit la route pour adapter le <main>.
//
// - Partout : défilement vertical + réserve `pb-16` sous md pour dégager la
//   BottomNav fixe.
// - Éditeur de planche (/moodboards/<id>/edit) : la BottomNav est masquée (elle
//   recouvrait le canvas et les contrôles de zoom) → pas de réserve, et pas de
//   défilement : le canvas gère lui-même pan/zoom, un scroll parasite du <main>
//   décalerait toute la planche.
//
// PAS de overflow-x-hidden ici : sur iOS Safari, contraindre l'overflow du
// conteneur de défilement casse `position: sticky` des enfants (la barre du
// haut de visite disparaissait au scroll — retour 2026-07-18).
export function MainArea({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const boardEdit = isBoardEditRoute(pathname);
  return (
    // `[&>*]:h-full` : le wrapper de fondu de PageTransition doit transmettre
    // la hauteur au canvas (l'éditeur est en h-full, plus en h-screen).
    <main className={cn("flex-1 min-h-0", boardEdit ? "overflow-hidden [&>*]:h-full" : "overflow-y-auto pb-16 md:pb-0")}>
      {children}
    </main>
  );
}
