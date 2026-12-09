"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { ExternalLink, Replace, Sparkles } from "lucide-react";

/**
 * Conteneur du panneau Bibliothèque de l'éditeur.
 *
 * - ≥ sm (tablette, iPad 11" compris, desktop) : barre latérale à gauche du
 *   canvas, un peu plus large qu'avant (vignettes réglables).
 * - < sm (téléphone) : bottom-sheet fixe sur ~60 % de la hauteur, le haut de
 *   la planche reste visible pour y déposer (appui long + glisser) ; un tap
 *   insère au centre de la vue.
 */
export function LibraryDock({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  return (
    <div
      data-library-panel
      className="flex flex-col bg-[var(--bg-base)] flex-shrink-0 sm:w-72 lg:w-80 sm:border-r sm:border-[var(--border-subtle)] max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:h-[62dvh] max-sm:z-[400] max-sm:rounded-t-2xl max-sm:border-t max-sm:border-[var(--border-default)] max-sm:shadow-2xl"
    >
      {/* Poignée de la bottom-sheet (mobile) : un tap la ferme. */}
      <button
        className="sm:hidden flex-shrink-0 flex justify-center pt-2 pb-1"
        onClick={onClose}
        aria-label="Fermer la bibliothèque"
      >
        <span className="block w-10 h-1 rounded-full bg-[var(--border-strong,var(--border-default))]" />
      </button>
      <div className="flex-1 min-h-0">{children}</div>
    </div>
  );
}

/**
 * Raccourcis du panneau Bibliothèque :
 * - « / » : ouvre le panneau et place le curseur dans la recherche ;
 * - Ctrl/⌘ + K : bascule (ouvre + recherche, ou ferme — y compris depuis le
 *   champ de recherche du panneau).
 * Ignorés pendant la saisie ailleurs (texte du canvas, champs).
 */
export function useLibraryShortcut(
  open: boolean,
  setOpen: (open: boolean) => void,
  requestFocus: () => void,
) {
  const openRef = useRef(open);
  useEffect(() => { openRef.current = open; }, [open]);
  const setOpenRef = useRef(setOpen);
  const focusRef = useRef(requestFocus);
  useEffect(() => { setOpenRef.current = setOpen; focusRef.current = requestFocus; }, [setOpen, requestFocus]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const isSlash = e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey;
      const isCmdK = (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k";
      if (!isSlash && !isCmdK) return;
      const t = e.target as HTMLElement | null;
      const inField = !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
      const inPanel = !!t?.closest?.("[data-library-panel]");
      if (inField && !(isCmdK && inPanel)) return;
      e.preventDefault();
      if (isCmdK && openRef.current) {
        setOpenRef.current(false);
        return;
      }
      if (!openRef.current) setOpenRef.current(true);
      focusRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}

/**
 * Entrées « bibliothèque » du menu contextuel d'une image de la planche.
 * Rendues seulement si une image unique est sélectionnée (le parent décide).
 */
export function ImageLibraryMenuItems({
  itemClass,
  canOpen,
  onOpen,
  onReplace,
  onSimilar,
}: {
  itemClass: string;
  /** La fiche n'est accessible qu'au propriétaire de l'image. */
  canOpen: boolean;
  onOpen: () => void;
  onReplace?: () => void;
  onSimilar?: () => void;
}) {
  const icon = { size: 13, strokeWidth: 1.75 } as const;
  return (
    <>
      {canOpen && (
        <button className={itemClass} onClick={onOpen}>
          <span className="flex items-center gap-2"><ExternalLink {...icon} />Ouvrir dans la bibliothèque</span>
        </button>
      )}
      {onReplace && (
        <button className={itemClass} onClick={onReplace}>
          <span className="flex items-center gap-2"><Replace {...icon} />Remplacer l&apos;image…</span>
        </button>
      )}
      {canOpen && onSimilar && (
        <button className={itemClass} onClick={onSimilar}>
          <span className="flex items-center gap-2"><Sparkles {...icon} />Images proches</span>
        </button>
      )}
    </>
  );
}
