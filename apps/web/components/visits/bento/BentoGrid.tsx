"use client";

import { useCallback, useMemo, useState } from "react";
import { ImmersiveViewer } from "@/components/library/ImmersiveViewer";
import { cn } from "@/lib/utils";
import { isAutoHeight, isFicheContent, tileKey, type TileWidth } from "@/lib/visits/bentoSpans";
import { placerDansLOrdre, rangeesDeGrille, type PlaceTuile } from "@/lib/visits/grilleOrdre";
import { BentoTile, formatChoisi } from "@/components/visits/bento/BentoTile";
import { TileContent, type ImageNavItem } from "@/components/visits/bento/TileContent";
import type { AttenteTuile } from "@/components/visits/bento/EtatCapture";
import { useApercusLocaux } from "@/components/visits/bento/PhotoTuile";
import { AddTileButton } from "@/components/visits/bento/AddTileButton";
import { TileErrorBoundary } from "@/components/visits/bento/TileErrorBoundary";
import type { SortableGrid } from "@/hooks/useSortableGrid";
import type { BentoTile as BentoTileData } from "@/lib/visits/bentoTypes";

interface BentoGridProps {
  tiles: BentoTileData[];
  editable: boolean;
  /** Captures encore sur l'appareil, par clé de tuile : elles sont à leur place
   *  dans `tiles`, mais ne se déplacent ni ne se règlent tant qu'elles ne sont
   *  pas arrivées. */
  enAttente?: Map<string, AttenteTuile>;
  /** Hors ligne : ouvrir les photos ici plutôt que dans la bibliothèque. */
  imagesSurPlace?: boolean;
  sortable?: SortableGrid;
  isMobile?: boolean;
  /** Clé de la tuile dont le pop-up de réglages est ouvert (surcouche de sélection). */
  selectedKey?: string | null;
  /** Clé du bloc texte en édition inline (desktop). */
  editingContentKey?: string | null;
  onSetFormat?: (tile: BentoTileData, w: TileWidth, h: 1 | 2) => void;
  onOpenSettings?: (tile: BentoTileData) => void;
  onStartInlineEdit?: (tile: BentoTileData) => void;
  onEndInlineEdit?: () => void;
  onSaveText?: (tile: BentoTileData, value: string) => void;
  onPersistText?: (tile: BentoTileData, value: string) => Promise<void>;
  onPersistAudioTranscript?: (audioId: string, transcript: string) => Promise<void>;
  onToggleChecklistItem?: (checklistId: string, itemId: string) => void;
  onAutoRows?: (tile: BentoTileData, rows: number) => void;
  onAddClick?: () => void;
}

// Grille dense façon Bento.me : 2 COLONNES PARTOUT (mobile → desktop), pour que
// la mise en page du carnet soit identique quel que soit l'écran — demande
// utilisateur 2026-08-05 (« faire 2 colonnes sur desktop comme sur mobile »).
// Sur grand écran les colonnes sont donc plus larges, et les lignes plus hautes
// pour garder des tuiles bien proportionnées.
// Les blocs texte s'étendent en hauteur automatiquement (row-span mesuré dans
// BentoTile).
//
// JAMAIS de `grid-auto-flow: dense` : il remontait une tuile dans le premier
// trou venu, et la 3e photo se lisait avant le cartel pris en 2e. L'ordre à
// l'écran est celui du carnet ; les trous sont comblés en étirant une tuile
// voisine, à l'affichage seulement (lib/visits/grilleOrdre.ts).

/** Texte de plus de N lignes de grille : replié à 2, la hauteur d'un « Grand ».
 *  Entre les deux, tout est montré — ne pas replier pour trois mots. */
const PLIER_AU_DELA = 3;
const LIGNES_REPLIE = 2;

export function BentoGrid({
  tiles,
  editable,
  enAttente,
  imagesSurPlace,
  sortable,
  isMobile,
  selectedKey,
  editingContentKey,
  onSetFormat,
  onOpenSettings,
  onStartInlineEdit,
  onEndInlineEdit,
  onSaveText,
  onPersistText,
  onPersistAudioTranscript,
  onToggleChecklistItem,
  onAutoRows,
  onAddClick,
}: BentoGridProps) {
  const draggedTile = sortable?.draggingKey ? tiles.find((t) => tileKey(t) === sortable.draggingKey) : undefined;

  // Visionneuse plein écran des images en LECTURE SEULE (carnet public partagé
  // par lien, et mode lecture). ImmersiveViewer est autonome — aucun routeur,
  // aucune session — donc utilisable par un visiteur anonyme, sans lui ouvrir
  // la visionneuse de la bibliothèque (demande utilisateur 2026-08-05).
  const [viewerId, setViewerId] = useState<string | null>(null);

  // Hauteur de contenu mesurée, en lignes de grille, et textes dépliés.
  const [mesures, setMesures] = useState<ReadonlyMap<string, number>>(new Map());
  const [deplies, setDeplies] = useState<ReadonlySet<string>>(new Set());
  const mesurer = useCallback((cle: string, lignes: number) => {
    setMesures((m) => (m.get(cle) === lignes ? m : new Map(m).set(cle, lignes)));
  }, []);
  const deplier = useCallback((cle: string, ouvert: boolean) => {
    setDeplies((d) => {
      if (d.has(cle) === ouvert) return d;
      const n = new Set(d);
      if (ouvert) n.add(cle); else n.delete(cle);
      return n;
    });
  }, []);
  // Rapport des images : celui du serveur, corrigé par l'image réellement
  // affichée (tuile encore locale, ou dimensions fausses en base). La marge évite
  // qu'un arrondi de vignette ne fasse bouger la page quand la tuile du serveur
  // remplace la locale.
  const [rapports, setRapports] = useState<ReadonlyMap<string, number>>(new Map());
  const rapportConnu = (t: BentoTileData) => {
    const c = t.content;
    return (c.type === "image" || c.type === "sketch") && c.width && c.height ? c.width / c.height : undefined;
  };
  const rapportDe = (t: BentoTileData) => rapports.get(tileKey(t)) ?? rapportConnu(t);
  const lireRapport = (t: BentoTileData, r: number) => {
    const connu = rapportDe(t);
    if (connu && Math.abs(r / connu - 1) < 0.02) return;
    setRapports((m) => new Map(m).set(tileKey(t), r));
  };
  const pleine = (t: BentoTileData) => mesures.get(tileKey(t)) ?? t.h;
  const pliable = (t: BentoTileData) => t.type === "note" && editingContentKey !== tileKey(t) && pleine(t) > PLIER_AU_DELA;

  const aPlacer = tiles.map((t) => {
    const autoHauteur = isAutoHeight(t.type) || isFicheContent(t.content);
    const h = !autoHauteur ? t.h : pliable(t) && !deplies.has(tileKey(t)) ? LIGNES_REPLIE : pleine(t);
    return { cle: tileKey(t), type: t.type, w: t.w, h, autoHauteur };
  });
  const signature = JSON.stringify(aPlacer);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `signature` résume `aPlacer`
  const places = useMemo(() => placerDansLOrdre(aPlacer), [signature]);
  // Pendant un glisser, chaque tuile garde la taille qu'elle avait à la prise :
  // des voisines qui s'étirent sous le doigt feraient osciller la cible.
  const enGlisse = !!sortable?.draggingKey;
  const [gelees, setGelees] = useState<ReadonlyMap<string, PlaceTuile> | null>(null);
  if (enGlisse && !gelees) setGelees(places);
  else if (!enGlisse && gelees) setGelees(null);
  const placeDe = (t: BentoTileData): PlaceTuile =>
    gelees?.get(tileKey(t)) ?? places.get(tileKey(t)) ?? { w: t.w, h: t.h };

  const rangees = rangeesDeGrille(tiles.map(placeDe));
  const lignes = rangees.includes("image")
    ? { gridTemplateRows: rangees.map((r) => (r === "image" ? "auto" : "var(--ligne)")).join(" ") }
    : undefined;

  const imageNav: ImageNavItem[] = tiles
    .filter((t) => t.content.type === "image")
    .map((t) => {
      const c = t.content as Extract<BentoTileData["content"], { type: "image" }>;
      return { id: c.id, title: c.title, thumbnailKey: c.thumbnailKey, storageKey: c.storageKey };
    });

  const apercus = useApercusLocaux();
  const viewerIdx = viewerId ? imageNav.findIndex((i) => i.id === viewerId) : -1;

  return (
    <>
      <div
        className={cn(
          "grid grid-cols-2 gap-4 md:gap-6",
          "[--ligne:150px] sm:[--ligne:190px] lg:[--ligne:230px] auto-rows-[var(--ligne)]"
        )}
        style={lignes}
      >
        {/* Chaque tuile a sa propre barrière d'erreur : une tuile qui plante
            n'emporte plus tout le carnet (audit 2026-12-08). */}
        {tiles.map((tile) => {
          const cle = tileKey(tile);
          const attente = enAttente?.get(cle);
          const place = placeDe(tile);
          return (
          <TileErrorBoundary key={cle} w={place.w} h={place.h} fullWidth={tile.content.type === "separator"}>
          <BentoTile
            tile={tile}
            place={place}
            rapport={rapportDe(tile)}
            onRapport={(r) => lireRapport(tile, r)}
            pli={pliable(tile) ? (deplies.has(cle) ? "ouvert" : "ferme") : null}
            onDeplier={deplier}
            onMesure={mesurer}
            editable={editable}
            attente={attente}
            sortable={sortable}
            isMobile={isMobile}
            isDragging={sortable?.draggingKey === cle}
            selected={selectedKey === cle}
            editingInline={editingContentKey === cle}
            imageNav={imageNav}
            onOpenImage={editable && !imagesSurPlace && !attente ? undefined : (id) => setViewerId(id)}
            onSetFormat={onSetFormat}
            onOpenSettings={onOpenSettings}
            onStartInlineEdit={onStartInlineEdit}
            onEndInlineEdit={onEndInlineEdit}
            onSaveText={onSaveText}
            onPersistText={onPersistText}
            onPersistAudioTranscript={onPersistAudioTranscript}
            onToggleChecklistItem={onToggleChecklistItem}
            onAutoRows={onAutoRows}
          />
          </TileErrorBoundary>
          );
        })}
      </div>

      {editable && <AddTileButton onClick={() => onAddClick?.()} />}

      {viewerIdx !== -1 && (
        <ImmersiveViewer
          storageKey={(imagesSurPlace ? apercus.url(imageNav[viewerIdx].id, imageNav[viewerIdx].thumbnailKey) : null) ?? imageNav[viewerIdx].storageKey}
          title={imageNav[viewerIdx].title}
          counter={`${viewerIdx + 1} / ${imageNav.length}`}
          onClose={() => setViewerId(null)}
          onPrev={viewerIdx > 0 ? () => setViewerId(imageNav[viewerIdx - 1].id) : null}
          onNext={viewerIdx < imageNav.length - 1 ? () => setViewerId(imageNav[viewerIdx + 1].id) : null}
          currentThumbKey={imageNav[viewerIdx].thumbnailKey}
          prevThumbKey={viewerIdx > 0 ? imageNav[viewerIdx - 1].thumbnailKey : null}
          nextThumbKey={viewerIdx < imageNav.length - 1 ? imageNav[viewerIdx + 1].thumbnailKey : null}
        />
      )}

      {editable && sortable && (
        <div ref={sortable.overlayRef} style={sortable.overlayStyle}>
          {draggedTile && (
            <div className="w-full h-full rounded-[20px] overflow-hidden shadow-2xl shadow-black/50 bg-[var(--bg-elevated)]">
              <TileContent tile={{ ...draggedTile, ...placeDe(draggedTile), formatChoisi: formatChoisi(draggedTile) }} rapport={rapportDe(draggedTile)} editable={false} />
            </div>
          )}
        </div>
      )}
    </>
  );
}
