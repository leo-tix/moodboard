"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ChevronLeft } from "lucide-react";

// Barre d'actions ancrée EN HAUT de la page de visite : le bouton Retour et
// les actions (Dossier, Partager…) restent accessibles pendant tout le
// défilement du carnet, sans devoir remonter à la cover. Transparente
// par-dessus la cover (les pastilles opaques restent lisibles sur la photo),
// elle prend un fond dépoli dès qu'on scrolle — façon barre de navigation iOS.
//
// `fixed` PARTOUT (mobile ET desktop), plus de `sticky` :
// - sur iOS/iPadOS tous les navigateurs tournent sous WebKit, où `position:
//   sticky` dans un conteneur `overflow:auto` imbriqué (ici le <main> défilant)
//   DÉCROCHE pendant le rebond élastique tout en bas — la barre disparaissait
//   « arrivé en bas » (retour utilisateur 2026-07-18). Le `md:sticky` gardé
//   pour le desktop touchait aussi l'iPad (≥ md) : même bug (audit 2026-12-08).
// - un `fixed` pleine largeur chevaucherait la sidebar et la barre de
//   défilement du <main> → on MESURE le <main> (position gauche + largeur
//   intérieure hors scrollbar) et on cale la barre exactement dessus. Avant
//   hydratation, les classes de repli (md:left-14 xl:left-56 = largeurs de la
//   Sidebar) donnent déjà une position correcte.
// - `top: env(safe-area-inset-top)` : la PWA est en status-bar
//   black-translucent ; le shell décale bien son contenu sous la barre d'état,
//   mais un élément `fixed` se positionne par rapport au viewport → Retour et
//   Partager passaient SOUS l'heure de l'iPhone (audit 2026-12-08).
export function VisitTopBar({ backHref, children }: { backHref: string; children?: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrolled, setScrolled] = useState(false);
  const [box, setBox] = useState<{ left: number; width: number } | null>(null);

  useEffect(() => {
    // Le conteneur défilant est le <main> du layout applicatif (voir
    // app/(app)/layout.tsx) — pas la fenêtre. On part du conteneur racine,
    // resté dans le flux (la barre elle-même est `fixed`).
    const scroller = ref.current?.closest("main") ?? null;
    const target: HTMLElement | Window = scroller ?? window;
    const read = () => {
      const y = scroller ? scroller.scrollTop : window.scrollY;
      setScrolled(y > 24);
    };
    const measure = () => {
      if (!scroller) return setBox(null);
      const r = scroller.getBoundingClientRect();
      // clientWidth exclut la barre de défilement (desktop Windows/Linux) ;
      // vaut la largeur totale avec des scrollbars en surimpression (mobile, macOS).
      setBox({ left: r.left, width: scroller.clientWidth });
    };
    read();
    measure();
    target.addEventListener("scroll", read, { passive: true });
    window.addEventListener("resize", measure);
    const ro = scroller && typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    if (ro && scroller) ro.observe(scroller);
    return () => {
      target.removeEventListener("scroll", read);
      window.removeEventListener("resize", measure);
      ro?.disconnect();
    };
  }, []);

  return (
    <div ref={ref}>
      <div
        className="fixed inset-x-0 md:left-14 xl:left-56 z-40 h-14"
        // Fond dépoli piloté en style inline (color-mix + backdrop-filter) :
        // les utilitaires Tailwind v4 à valeur arbitraire + opacité
        // (bg-[var(--x)]/80) ne génèrent pas de couleur fiable. NB : PAS de
        // `transition-colors` ici — Chromium échoue à interpoler vers une valeur
        // color-mix() posée via CSSOM et laisse le fond transparent.
        style={{
          top: "env(safe-area-inset-top)",
          ...(box ? { left: box.left, width: box.width, right: "auto" } : null),
          ...(scrolled
            ? {
                backgroundColor: "color-mix(in srgb, var(--bg-base) 82%, transparent)",
                backdropFilter: "blur(12px)",
                WebkitBackdropFilter: "blur(12px)",
                borderBottom: "1px solid var(--border-subtle)",
              }
            : { borderBottom: "1px solid transparent" }),
        }}
      >
        {/* Contenu aligné sur la colonne du carnet (max-w-4xl centrée), comme
            l'était l'ancienne barre sticky interne à la page. */}
        <div className="max-w-4xl mx-auto h-full px-4 md:px-6 flex items-center justify-between gap-3">
          <Link
            href={backHref}
            className="relative after:absolute after:-inset-x-2 after:-inset-y-[7px] after:content-[''] flex items-center gap-1 h-8 rounded-full pl-2 pr-3 text-xs bg-[var(--bg-elevated)] border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
            title="Retour au carnet de visite"
          >
            <ChevronLeft size={14} strokeWidth={2} aria-hidden /> Retour
          </Link>
          {children}
        </div>
      </div>
      {/* Intercalaire : la barre étant `fixed` (hors flux), on réserve sa
          hauteur pour que la cover/carte ne passent pas dessous. En desktop la
          page a un md:pt-6 que l'ancienne barre sticky absorbait (md:-mt-6) :
          même compensation ici pour garder la cover à la même hauteur. */}
      <div className="h-14 md:-mt-6" aria-hidden />
    </div>
  );
}
