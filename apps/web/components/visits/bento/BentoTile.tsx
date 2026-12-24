"use client";

import { useLayoutEffect, useRef } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { ChevronDown, ChevronUp, GripVertical, SlidersHorizontal } from "lucide-react";
import { cn } from "@/lib/utils";
import { NoteEditor } from "@/components/visits/NoteEditor";
import { FormatQuickBar } from "@/components/visits/bento/FormatPicker";
import { EtatCapture, type AttenteTuile } from "@/components/visits/bento/EtatCapture";
import { TileContent, type ImageNavItem } from "@/components/visits/bento/TileContent";
import { isAutoHeight, isFicheContent, isNoteType, isSeparator, spanStyle, tileKey, type TileWidth } from "@/lib/visits/bentoSpans";
import type { PlaceTuile } from "@/lib/visits/grilleOrdre";
import type { SortableGrid } from "@/hooks/useSortableGrid";
import type { BentoTile as BentoTileData } from "@/lib/visits/bentoTypes";

// Garde-fou de la mesure ; le serveur n'enregistre pas plus de 12 lignes.
const MAX_LIGNES = 80;
const MAX_LIGNES_ENREGISTREES = 12;

// Mesure le contenu d'une tuile texte et en déduit le nombre de lignes de
// grille (row-span) nécessaire pour tout afficher, sans jamais couper. La
// tuile s'étend par paliers entiers : la grille reste intacte (demande
// utilisateur 2026-07-18). scrollHeight reflète la hauteur naturelle du
// contenu même si la tuile le rogne (overflow hidden), d'où la convergence.
// `signal` : quand le CONTENU change (ex. notes du cartel éditées via le
// pop-up, texte collé), on force un recalcul — le ResizeObserver seul ne
// rattrape pas toujours un changement de hauteur « d'un bloc » (2026-07-19).
function useMesure(enabled: boolean, onLignes: (n: number) => void, signal?: unknown) {
  const innerRef = useRef<HTMLDivElement>(null);
  const tileRef = useRef<HTMLDivElement>(null);
  const onLignesRef = useRef(onLignes);
  useLayoutEffect(() => { onLignesRef.current = onLignes; });
  const vuesRef = useRef(0);

  // Avant la peinture : une tuile qui arrive est tout de suite à sa hauteur.
  useLayoutEffect(() => {
    if (!enabled) return;
    const inner = innerRef.current;
    const tile = tileRef.current;
    if (!inner || !tile) return;
    const compute = () => {
      const grid = tile.parentElement;
      if (!grid) return;
      const cs = getComputedStyle(grid);
      const rowH = parseFloat(cs.gridAutoRows) || 180;
      const gap = parseFloat(cs.rowGap) || 16;
      const H = inner.scrollHeight;
      let n = 1;
      while (n < MAX_LIGNES && n * rowH + (n - 1) * gap < H - 1) n++;
      if (n !== vuesRef.current) {
        vuesRef.current = n;
        onLignesRef.current(n);
      }
    };
    const ro = new ResizeObserver(compute);
    ro.observe(inner);
    // Deux frames pour laisser le DOM se peindre après un changement de contenu.
    compute();
    const raf = requestAnimationFrame(compute);
    return () => { ro.disconnect(); cancelAnimationFrame(raf); };
  }, [enabled, signal]);

  return { innerRef, tileRef };
}

/** « Lire la suite » dit combien il reste à lire. */
const compterMots = (html: string) => (html.replace(/<[^>]*>/g, " ").match(/[^\s\u00a0]{2,}/g) ?? []).length;

/** « Carré » est le format par défaut de toute prise ; les autres ont été
 *  choisis, l'image y remplit la tuile comme demandé. */
export const formatChoisi = (t: BentoTileData) => t.w !== 1 || t.h !== 1;

interface BentoTileProps {
  tile: BentoTileData;
  /** Largeur / hauteur de l'image, dès qu'on le connaît. */
  rapport?: number;
  onRapport?: (rapport: number) => void;
  /** Taille à l'écran — peut différer du format enregistré (cf. BentoGrid). */
  place: PlaceTuile;
  /** Texte long : replié, déplié, ou `null` s'il tient. */
  pli: "ferme" | "ouvert" | null;
  onDeplier: (cle: string, ouvert: boolean) => void;
  onMesure: (cle: string, lignes: number) => void;
  editable: boolean;
  /** Capture pas encore arrivée sur le serveur (cf. BentoGrid). */
  attente?: AttenteTuile;
  sortable?: SortableGrid;
  isDragging?: boolean;
  /** true si son pop-up de réglages est ouvert — surcouche de sélection. */
  selected?: boolean;
  isMobile?: boolean;
  imageNav?: ImageNavItem[];
  onOpenImage?: (id: string) => void;
  /** true si CE bloc texte est en cours d'édition inline (desktop). */
  editingInline?: boolean;
  onSetFormat?: (tile: BentoTileData, w: TileWidth, h: 1 | 2) => void;
  onOpenSettings?: (tile: BentoTileData) => void;
  onStartInlineEdit?: (tile: BentoTileData) => void;
  onEndInlineEdit?: () => void;
  onSaveText?: (tile: BentoTileData, value: string) => void;
  onPersistText?: (tile: BentoTileData, value: string) => Promise<void>;
  onPersistAudioTranscript?: (audioId: string, transcript: string) => Promise<void>;
  onToggleChecklistItem?: (checklistId: string, itemId: string) => void;
  onAutoRows?: (tile: BentoTileData, rows: number) => void;
}

// Types dont le clic sur le CORPS déclenche une action d'édition (les autres
// ont une action propre : image → visionneuse, lien → URL, audio → lecture).
const BODY_EDITS = new Set<BentoTileData["type"]>([
  "note",
  "map",
  "highlight",
  "cartel",
  "ticket",
  "checklist",
  "timeline",
  "palette",
  "sketch",
  "separator",
]);

const TYPE_LABELS: Partial<Record<BentoTileData["type"], string>> = {
  note: "texte", map: "carte", highlight: "coup de cœur", cartel: "cartel", ticket: "billet",
  checklist: "checklist", timeline: "frise", palette: "palette", sketch: "croquis", separator: "séparateur",
};

// "Widget Wrapper" (spec §3.1). Chrome commun : coins arrondis, hover public,
// drag, icônes de format au survol, bouton réglages. Contenu délégué à
// TileContent, sauf pour un bloc texte en édition inline (éditeur rendu ici).
export function BentoTile({
  tile,
  rapport,
  onRapport,
  place,
  pli,
  onDeplier,
  onMesure,
  editable: carnetEditable,
  attente,
  sortable: grille,
  isDragging,
  selected,
  isMobile,
  imageNav,
  onOpenImage,
  editingInline,
  onSetFormat,
  onOpenSettings,
  onStartInlineEdit,
  onEndInlineEdit,
  onSaveText,
  onPersistText,
  onPersistAudioTranscript,
  onToggleChecklistItem,
  onAutoRows,
}: BentoTileProps) {
  // Provisoire : elle n'a pas encore de place dans la disposition enregistrée,
  // donc ni déplaçable ni réglable. Un texte, lui, se corrige déjà.
  const fige = !!attente?.figee;
  const editable = carnetEditable && (!fige || isNoteType(tile.type));
  const sortable = fige ? undefined : grille;
  const key = tileKey(tile);
  // autoHeight : mesuré (note/checklist/frise + fiche wiki). note : Tiptap inline.
  const fiche = isFicheContent(tile.content);
  const autoHeight = isAutoHeight(tile.type) || fiche;
  const note = isNoteType(tile.type);
  const separator = isSeparator(tile.type); // bande pleine largeur, sans carte

  const reduit = useReducedMotion();

  const { innerRef, tileRef } = useMesure(
    autoHeight,
    (n) => {
      onMesure(key, n);
      // Élargie pour combler une rangée, ou dépliée : ce n'est pas la hauteur du
      // format choisi, elle ne s'enregistre pas.
      if (place.w === tile.w && pli !== "ouvert") onAutoRows?.(tile, Math.min(n, MAX_LIGNES_ENREGISTREES));
    },
    // Recalcule dès que le contenu change (notes cartel éditées, texte, items…).
    autoHeight ? JSON.stringify(tile.content) : null
  );

  // Pas de drag pendant l'édition inline (Tiptap est un contenteditable, non
  // exclu par le garde-fou pointerdown de useSortableGrid).
  const sortableProps = editable && sortable && !editingInline ? sortable.getContainerProps(key) : {};

  const bodyEdits = editable && BODY_EDITS.has(tile.type);

  const handleBodyClick = () => {
    if (!bodyEdits || editingInline) return;
    if (sortable?.wasDragging()) return;
    if (note && !isMobile) onStartInlineEdit?.(tile);
    else onOpenSettings?.(tile); // note mobile, ou autre module → pop-up central
  };

  // Corps éditable atteignable au CLAVIER (Tab, puis Entrée/Espace) — il
  // n'était cliquable qu'à la souris/au doigt (audit 2026-12-08). On ne réagit
  // qu'aux touches visant la tuile elle-même, pas un bouton interne (checklist).
  // `group` et non `button` : un bouton n'est lu que par son nom, les lecteurs
  // d'écran sautaient le texte de la note.
  const focusableBody = bodyEdits && !editingInline && !isDragging;
  const bodyA11y = focusableBody
    ? {
        tabIndex: 0,
        role: "group" as const,
        "aria-label": `Tuile ${TYPE_LABELS[tile.type] ?? ""}, Entrée pour modifier`,
        onKeyDown: (e: React.KeyboardEvent) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); handleBodyClick(); }
        },
      }
    : {};

  const replier = () => {
    onDeplier(key, false);
    // Replié depuis le bas d'un long texte : ne pas se retrouver plus loin dans
    // la visite sans savoir où.
    requestAnimationFrame(() => {
      const el = tileRef.current;
      if (el && el.getBoundingClientRect().top < 0) el.scrollIntoView({ block: "start" });
    });
  };
  const affichee = { ...tile, ...place, formatChoisi: formatChoisi(tile) };

  return (
    <motion.div
      // Pas d'animation `layout` sur le texte : elle traduit un changement de
      // hauteur par un scaleY transitoire (le texte « s'écrase » pendant la
      // transition), très visible quand la tuile grandit à la frappe en
      // auto-hauteur. Croissance instantanée à la place. Les médias gardent
      // l'animation (réordonnancement fluide).
      layout={!autoHeight && !editingInline && !reduit}
      ref={tileRef}
      id={separator ? `sep-${tile.id}` : undefined}
      data-tuile={key}
      {...sortableProps}
      {...bodyA11y}
      style={separator ? { gridColumn: "1 / -1", gridRow: "span 1" } : {
        ...spanStyle(place.w, place.h),
        // Entière, mais jamais plus haute que l'écran entre les deux barres : au-delà,
        // l'image est centrée sur le fond de la tuile.
        ...(place.entiere ? { width: "100%", aspectRatio: rapport ?? 1, minHeight: 120, maxHeight: "min(72svh, 100svh - 8.5rem)" } : null),
      }}
      className={cn(
        "group/tile relative rounded-[20px] overflow-hidden scroll-mt-20",
        autoHeight && "bg-[var(--bg-elevated)]",
        // Bloc texte = feuille de carnet : réglures/grain + ombre douce.
        note && "note-paper shadow-[0_6px_22px_-6px_rgba(0,0,0,0.55)]",
        editable && !editingInline && "cursor-grab active:cursor-grabbing",
        !carnetEditable && !separator && "transition-transform duration-300 ease-out hover:-translate-y-0.5 hover:scale-[1.02]",
        selected && "ring-2 ring-[var(--text-primary)] ring-offset-2 ring-offset-[var(--bg-base)]",
        focusableBody && "outline-none focus-visible:ring-2 focus-visible:ring-[var(--text-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-base)]"
      )}
      // Texte replié : la recherche du navigateur ou un lien atteint au clavier
      // peut faire défiler l'intérieur de la tuile — on ouvre plutôt.
      onScroll={(e) => {
        if (pli !== "ferme" || e.target !== e.currentTarget || e.currentTarget.scrollTop === 0) return;
        e.currentTarget.scrollTop = 0;
        onDeplier(key, true);
      }}
      onClickCapture={(e) => {
        if (sortable?.wasDragging()) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onClick={handleBodyClick}
    >
      {isDragging ? (
        <div className="w-full h-full rounded-[20px] border-2 border-dashed border-[var(--border-default)] bg-[var(--bg-surface)]/60" />
      ) : autoHeight ? (
        <div ref={innerRef} className={cn(note && "relative z-[1]")}>
          {editingInline && note ? (
            <div className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
              <InlineTextEditor
                tile={tile}
                onSave={(v) => { onSaveText?.(tile, v); onEndInlineEdit?.(); }}
                onPersist={(v) => onPersistText?.(tile, v) ?? Promise.resolve()}
              />
            </div>
          ) : (
            <TileContent tile={affichee} editable={editable} onOpenImage={onOpenImage} onToggleChecklistItem={onToggleChecklistItem} />
          )}
          {pli === "ouvert" && (
            <button
              type="button"
              aria-expanded
              onClick={(e) => { e.stopPropagation(); replier(); }}
              className="w-full min-h-11 mb-1 flex items-center justify-center gap-1.5 text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] touch-manipulation"
            >
              Replier <ChevronUp size={14} strokeWidth={2} aria-hidden />
            </button>
          )}
        </div>
      ) : (
        <TileContent
          tile={affichee}
          rapport={rapport}
          onRapport={onRapport}
          editable={editable}
          onPersistAudioTranscript={onPersistAudioTranscript}
          imageNav={imageNav}
          onOpenImage={onOpenImage}
        />
      )}

      {/* Réglures pleine hauteur DERRIÈRE le texte (affichage). Inset de 16px
          (= px-4 du contenu), calées sur la grille 28px : 1re réglure à 33px
          (12px py-3 + 21px ligne de base). En édition inline le texte est
          décalé (barre de scan) → l'overlay est masqué, les réglures viennent
          alors de .ProseMirror (CSS). z-0 sous le contenu (z-1). */}
      {note && !editingInline && !isDragging && (
        <span
          aria-hidden
          className="pointer-events-none absolute z-0"
          style={{
            // Démarre SOUS le sommet (20px) : sinon la trame répétée dessine
            // aussi une réglure au-dessus de la 1re ligne → « double trait ».
            top: 20,
            bottom: 0,
            left: 16,
            right: 16,
            backgroundImage:
              "repeating-linear-gradient(to bottom, rgba(255,255,255,0.045) 0, rgba(255,255,255,0.045) 1px, transparent 1px, transparent 28px)",
            backgroundPositionY: "13px",
          }}
        />
      )}

      {/* Grain papier (overlay inline — échappe à Lightning CSS). */}
      {note && !isDragging && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 z-0"
          style={{
            opacity: 0.16,
            backgroundSize: "160px 160px",
            backgroundImage:
              'url("data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMjAiIGhlaWdodD0iMTIwIj48ZmlsdGVyIGlkPSJuIj48ZmVUdXJidWxlbmNlIHR5cGU9ImZyYWN0YWxOb2lzZSIgYmFzZUZyZXF1ZW5jeT0iMC45IiBudW1PY3RhdmVzPSIyIiBzdGl0Y2hUaWxlcz0ic3RpdGNoIi8+PC9maWx0ZXI+PHJlY3Qgd2lkdGg9IjEwMCUiIGhlaWdodD0iMTAwJSIgZmlsdGVyPSJ1cmwoI24pIi8+PC9zdmc+")',
          }}
        />
      )}

      {/* Texte replié : il s'efface vers le bas, le bouton dit ce qui reste. */}
      {pli === "ferme" && !isDragging && tile.content.type === "note" && (
        <button
          type="button"
          aria-expanded={false}
          onClick={(e) => { e.stopPropagation(); if (!sortable?.wasDragging()) onDeplier(key, true); }}
          className="absolute inset-x-0 bottom-0 z-[5] h-20 flex items-end justify-center pb-3 text-[13px] font-medium text-[var(--text-primary)] touch-manipulation"
          style={{ background: "linear-gradient(to top, var(--bg-elevated) 55%, transparent)" }}
        >
          <span className="flex items-center gap-1.5">
            Lire la suite <span className="font-normal text-[var(--text-secondary)]">· {compterMots(tile.content.content)} mots</span>
            <ChevronDown size={14} strokeWidth={2} aria-hidden />
          </span>
        </button>
      )}

      {/* Coin corné (feuille de carnet) — petit triangle replié en bas à droite. */}
      {note && !isDragging && (
        <span
          aria-hidden
          className="pointer-events-none absolute bottom-0 right-0 z-10 w-6 h-6"
          style={{
            background:
              "linear-gradient(315deg, color-mix(in srgb, var(--text-primary) 15%, var(--bg-elevated)) 0 50%, transparent 50% 100%)",
            borderTopLeftRadius: 7,
            boxShadow: "-3px -3px 8px -3px rgba(0,0,0,0.45)",
          }}
        />
      )}

      {attente && !isDragging && <EtatCapture attente={attente} surTexte={autoHeight} />}

      {/* Les contrôles restent MONTÉS pendant le drag (simplement rendus
          invisibles) : la poignée était démontée au début d'un drag tactile,
          alors qu'elle porte le pointeur en cours — sous WebKit le drag pouvait
          rester figé (audit 2026-12-08). */}
      {editable && !editingInline && (
        <div className={cn("contents", isDragging && "[&>*]:opacity-0")} aria-hidden={isDragging || undefined}>
          {/* Icônes de format AU SURVOL (desktop) : clic = format appliqué
              directement. Masqué au tactile (pas de survol) où le pop-up
              central via le bouton réglages fait le même travail. Visibles
              aussi au focus clavier (focus-within). */}
          {onSetFormat && !separator && !isDragging && (
            <div className="absolute top-2 left-2 z-20 opacity-0 group-hover/tile:opacity-100 focus-within:opacity-100 transition-opacity hidden sm:[@media(hover:hover)]:block">
              <FormatQuickBar
                type={tile.type}
                w={tile.w}
                h={tile.h}
                autoHeight={autoHeight}
                onChange={(w, h) => onSetFormat(tile, w, h)}
              />
            </div>
          )}

          {/* Souris : au survol, la tuile se saisit n'importe où. */}
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onOpenSettings?.(tile); }}
            className="pointer-coarse:hidden absolute top-2 right-2 z-20 w-8 h-8 rounded-full bg-black/60 backdrop-blur-sm text-white/90 flex items-center justify-center opacity-0 group-hover/tile:opacity-100 focus-visible:opacity-100 transition-opacity"
            title="Réglages de la tuile"
            aria-label="Réglages de la tuile"
          >
            <SlidersHorizontal size={14} strokeWidth={2} />
          </button>
          {/* Doigt : UN seul bouton, toucher pour régler, glisser pour déplacer.
              La poignée et les réglages côte à côte couvraient la moitié d'une
              photo d'une colonne. Petit à l'œil, 44 px au toucher. */}
          <button
            type="button"
            {...(sortable ? sortable.getHandleProps(key) : null)}
            onClick={(e) => { e.stopPropagation(); if (!sortable?.wasDragging()) onOpenSettings?.(tile); }}
            className="hidden pointer-coarse:flex absolute top-0 right-0 z-20 w-11 h-11 items-center justify-center select-none"
            title={sortable ? "Toucher pour régler, glisser pour déplacer" : "Réglages de la tuile"}
            aria-label={sortable ? "Régler ou déplacer la tuile" : "Réglages de la tuile"}
          >
            <span className="w-7 h-7 rounded-full bg-black/55 text-white flex items-center justify-center">
              {sortable ? <GripVertical size={14} strokeWidth={2} aria-hidden /> : <SlidersHorizontal size={13} strokeWidth={2} aria-hidden />}
            </span>
          </button>
        </div>
      )}
    </motion.div>
  );
}

// Éditeur inline pour un bloc texte (desktop). Réutilise les éditeurs
// existants (déjà éprouvés en inline dans l'ancien carnet) ; onBlur sauvegarde
// et referme, onAutoSave persiste en continu.
function InlineTextEditor({
  tile,
  onSave,
  onPersist,
}: {
  tile: BentoTileData;
  onSave: (value: string) => void;
  onPersist: (value: string) => Promise<void>;
}) {
  if (tile.content.type === "note") {
    return (
      <NoteEditor
        content={tile.content.content}
        editable
        showToolbar
        onBlurSave={onSave}
        onAutoSave={onPersist}
        placeholder="Écris… (titre, paragraphe, citation via la barre)"
      />
    );
  }
  return null;
}
