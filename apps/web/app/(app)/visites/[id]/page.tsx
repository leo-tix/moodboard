import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth/current";
import { resolveAccess } from "@/lib/access/resolve";
import { VISIT_READONLY_INCLUDE } from "@/lib/visits/readOnlyInclude";
import { VisitReadOnlyView } from "@/components/visits/VisitReadOnlyView";
import { VisitJournal } from "@/components/visits/VisitJournal";
import { VisitMap } from "@/components/visits/VisitMap";
import { VisitCoverCarousel } from "@/components/visits/VisitCoverCarousel";
import { VisitCoverEditor } from "@/components/visits/VisitCoverEditor";
import { VisitHeaderEditable } from "@/components/visits/VisitHeaderEditable";
import { VisitCaptureFab } from "@/components/visits/VisitCaptureFab";
import { BackgroundMemoProvider } from "@/components/visits/BackgroundMemoProvider";
import { OutboxIndicator } from "@/components/visits/OutboxIndicator";
import { VisitTopBar } from "@/components/visits/VisitTopBar";
import { ShareButton } from "@/components/social/ShareButton";
import { buildBentoLayout } from "@/lib/visits/journalItems";
import { ChevronLeft, FolderOpen, Globe } from "lucide-react";

export const revalidate = 0;

interface Props { params: Promise<{ id: string }> }

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const user = await getCurrentUser();
  // Titre pour TOUT accès autorisé (propriétaire, éditeur, lecteur) — avant,
  // seul le propriétaire avait le nom de la visite dans l'onglet (audit
  // 2026-12-08). Même résolution ACL que la page : sans accès, titre neutre
  // (ne divulgue pas le lieu d'une visite privée).
  const access = user ? await resolveAccess("VISIT", id, user.id) : null;
  const visit = access
    ? await db.visit.findUnique({ where: { id }, select: { place: true, exhibition: true } })
    : null;
  return { title: visit ? `Visite — ${visit.exhibition || visit.place}` : "Visite" };
}

export default async function VisiteDetailPage({ params }: Props) {
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  // Accès partagé : propriétaire ET éditeur (grant EDITOR) co-éditent la visite ;
  // un simple lecteur (public / connexions / grant VIEWER) la voit en LECTURE
  // SEULE. Aucun accès → 404.
  const access = await resolveAccess("VISIT", id, user.id);
  if (!access) notFound();
  const isOwner = access === "owner";
  if (access === "viewer") {
    const roVisit = await db.visit.findUnique({ where: { id }, include: VISIT_READONLY_INCLUDE });
    if (!roVisit) notFound();
    return (
      <div className="max-w-4xl mx-auto px-4 md:px-6 md:pt-6 pb-10">
        <div className="pt-4 md:pt-0 mb-1">
          <Link href="/feed" className="inline-flex items-center gap-0.5 text-xs text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]"><ChevronLeft size={13} strokeWidth={2} aria-hidden /> Retour</Link>
        </div>
        <VisitReadOnlyView visit={roVisit} />
      </div>
    );
  }

  // Propriétaire ou éditeur : rendu éditable complet (findUnique — l'éditeur
  // n'est pas propriétaire donc pas de filtre userId).
  const visit = await db.visit.findUnique({
    where: { id },
    include: {
      user: { select: { name: true, image: true } },
      inspirations: {
        // Une image archivée (masquée de la bibliothèque via le triage) reste
        // visible dans le carnet — l'archivage est une action "bibliothèque
        // de travail", pas un détachement de la visite.
        where: { status: "READY" },
        select: {
          id: true,
          title: true,
          author: true,
          year: true,
          visitOrder: true,
          createdAt: true,
          images: {
            select: { storageKey: true, thumbnailKey: true, width: true, height: true },
            orderBy: [{ isMain: "desc" }, { order: "asc" }],
            take: 1,
          },
        },
      },
      noteBlocks: true,
      audioClips: true,
      embeds: true,
      mapBlocks: true,
      cartels: true,
      palettes: true,
      tickets: true,
      sketches: true,
      highlights: true,
      checklists: true,
      timelines: true,
    },
  });

  if (!visit) notFound();

  // Résout Visit.journalLayout vers son contenu réel — grille bento
  // (logique partagée avec la page publique, voir lib/visits/journalItems.ts).
  const tiles = buildBentoLayout(visit);

  const hasMap = visit.latitude !== null && visit.longitude !== null;

  const orderedInspirations = [...visit.inspirations].sort(
    (a, b) => a.visitOrder - b.visitOrder || a.createdAt.getTime() - b.createdAt.getTime()
  );
  const carouselImages = orderedInspirations
    .slice(0, 12)
    .map((i) => ({ id: i.id, storageKey: i.images[0]?.storageKey, thumbnailKey: i.images[0]?.thumbnailKey ?? null, width: i.images[0]?.width ?? null, height: i.images[0]?.height ?? null }))
    .filter((i): i is { id: string; storageKey: string; thumbnailKey: string | null; width: number | null; height: number | null } => Boolean(i.storageKey));
  // Couverture personnalisée (une image fixe) si définie, sinon le carrousel.
  const coverImages = visit.coverKey
    ? [{ id: "custom-cover", storageKey: visit.coverKey, thumbnailKey: null, width: null as number | null, height: null as number | null }]
    : carouselImages;
  // Toutes les photos de la visite — sélecteur de couverture personnalisée.
  const pickerImages = orderedInspirations
    .map((i) => ({ id: i.id, storageKey: i.images[0]?.storageKey ?? "", thumbnailKey: i.images[0]?.thumbnailKey ?? null }))
    .filter((i) => i.storageKey);
  // Même première image que la couverture, mais en vignette pour le pin de carte.
  const mapThumbnailKey = orderedInspirations[0]?.images[0]?.thumbnailKey ?? null;

  const hasCover = coverImages.length > 0;
  const coverEditor = (
    <VisitCoverEditor visitId={visit.id} currentCoverKey={visit.coverKey} images={pickerImages} />
  );
  // Le partage (visibilité + membres) reste une prérogative du propriétaire.
  const shareButton = isOwner ? <ShareButton resource="visits" id={visit.id} allowEditor buttonClassName="relative after:absolute after:-inset-x-1 after:-inset-y-2 after:content-['']" /> : null;
  // Lien public actif (non expiré) : le propriétaire peut ouvrir la page
  // /carnet telle qu'un visiteur la verra (audit 2026-12-08 — rien ne
  // permettait de vérifier le rendu public). Calculé au rendu serveur : un lien
  // créé à l'instant via ShareButton n'apparaît qu'après rafraîchissement.
  const publicHref =
    isOwner && visit.shareToken && !(visit.shareExpiry && visit.shareExpiry < new Date())
      ? `/carnet/${visit.shareToken}`
      : null;
  const pillCls =
    // `after` : 44 px de zone de touche autour d'une pastille de 32.
    "relative after:absolute after:-inset-x-[5px] after:-inset-y-[7px] after:content-[''] flex items-center justify-center gap-1.5 h-8 rounded-full px-2.5 md:px-3 text-xs bg-[var(--bg-elevated)] border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors";
  const topBarActions = (
    <div className="flex items-center gap-2">
      {publicHref && (
        <a href={publicHref} target="_blank" rel="noopener" className={pillCls} title="Ouvrir la page publique (vue visiteur)" aria-label="Ouvrir la page publique">
          <Globe size={14} strokeWidth={2} aria-hidden /> <span className="hidden sm:inline">Page publique</span>
        </a>
      )}
      {/* « Dossier » (FolderLab, export image façon dossier macOS) : n'était
          accessible que depuis VisitShareButton, composant importé nulle part
          → module introuvable (audit 2026-12-08). */}
      <Link href={`/visites/${visit.id}/dossier`} className={pillCls} title="Partager en dossier (image)" aria-label="Partager en dossier (image)">
        <FolderOpen size={14} strokeWidth={2} aria-hidden /> <span className="hidden sm:inline">Dossier</span>
      </Link>
      {shareButton}
    </div>
  );
  const editableHeader = (
    <VisitHeaderEditable
      visitId={visit.id}
      place={visit.place}
      exhibition={visit.exhibition}
      visitDate={visit.visitDate.toISOString()}
      imageCount={visit.inspirations.length}
      variant={hasCover ? "cover" : "default"}
    />
  );

  return (
    // Largeur limitée + centrée, à l'image du carnet public (carnet/[token]) —
    // demande utilisateur 2026-07-14 : "ce sera + classe" + réduit
    // naturellement le nombre de colonnes d'images visibles. Élargie ensuite
    // à max-w-4xl (retour "rendre un petit peu plus large l'ensemble").
    // Pas de padding-top sur mobile : VisitTopBar y est `fixed` et fournit son
    // propre intercalaire de 56px (la barre ne réserve plus d'espace en flux).
    // Grande marge basse sur mobile : le FAB de capture est `fixed` au-dessus
    // de la BottomNav (~128px + safe area) et chevauchait sinon le bouton
    // « Ajouter une tuile » en bas de grille (retour utilisateur 2026-07-19).
    // Même problème en desktop : le FAB (56px, md:bottom-6) recouvrait ce
    // bouton avec l'ancien md:pb-6 → md:pb-28 (audit 2026-12-08).
    <div className="max-w-4xl mx-auto px-4 pb-[calc(7rem+env(safe-area-inset-bottom))] md:pb-28 md:px-6 md:pt-6">
      {/* Retour + Partager ancrés en haut (sticky) : accessibles pendant tout
          le défilement du carnet (demande utilisateur 2026-07-14). */}
      <VisitTopBar backHref="/visites">{topBarActions}</VisitTopBar>

      {/* Cover premium : le titre/lieu/date (éditables) superposés SUR la
          couverture — plus de bloc d'infos dupliqué en dessous. Détachée +
          arrondie + halo lumineux : tout le style vit désormais dans les
          classes par défaut de VisitCoverCarousel (partagées avec la page
          publique), plus besoin d'override ici. */}
      {hasCover ? (
        <VisitCoverCarousel images={coverImages} topRight={coverEditor}>
          {editableHeader}
        </VisitCoverCarousel>
      ) : (
        <header className="mb-5 flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">{editableHeader}</div>
          {coverEditor}
        </header>
      )}

      {(visit.address || visit.notes) && (
        <div className="mb-5">
          {visit.address && (
            <p className="text-xs text-[var(--text-tertiary)]">{visit.address}</p>
          )}
          {visit.notes && (
            <p className="text-xs text-[var(--text-tertiary)] mt-2 max-w-xl whitespace-pre-wrap">
              {visit.notes}
            </p>
          )}
        </div>
      )}

      {/* Carte pleine largeur juste après le titre/lieu — pin avec vignette
          mise en avant. Cadrée sur le PAYS avec son contour (comme les tuiles
          carte du carnet, 2026-07-18) ; reste interactive (zoom pour explorer).
          `zoom` sert de repli si le contour ne se charge pas. */}
      {hasMap && (
        <div className="mb-6 rounded-xl overflow-hidden border border-[var(--border-subtle)]">
          <VisitMap
            latitude={visit.latitude!}
            longitude={visit.longitude!}
            label={visit.place}
            thumbnailKey={mapThumbnailKey}
            zoom={5}
            countryOutline
            className="h-64 md:h-80 w-full"
          />
        </div>
      )}

      {/* Traitement de fond des mémos vocaux : le FAB et la grille partagent le
          même pipeline (upload → transcription/timings en Web Worker → maj de
          la tuile), l'utilisateur continue à manipuler le carnet pendant ce temps. */}
      <BackgroundMemoProvider visitId={visit.id}>
        <VisitJournal
          visitId={visit.id}
          initialTiles={tiles}
          authorName={visit.user.name}
          authorImage={visit.user.image}
          visitPlace={visit.place}
          visitExhibition={visit.exhibition}
          visitDate={visit.visitDate.toISOString()}
        />

        {/* Capture friction zéro : tap = photo native, appui long = mémo vocal */}
        <VisitCaptureFab visitId={visit.id} visitTitle={visit.exhibition || visit.place || undefined} visitDate={visit.visitDate.toISOString()} />
        {/* File hors ligne (Phase 4) : captures en attente de synchronisation */}
        <OutboxIndicator visitId={visit.id} />
      </BackgroundMemoProvider>
    </div>
  );
}
