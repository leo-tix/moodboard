import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { VISIT_READONLY_INCLUDE } from "@/lib/visits/readOnlyInclude";
import { VisitReadOnlyView } from "@/components/visits/VisitReadOnlyView";
import { visitCoverUrl } from "@/lib/social/previewCover";

interface Props { params: Promise<{ token: string }> }

// Aperçu du lien partagé (audit 2026-12-08) : sans titre ni image, le lien
// collé dans une messagerie s'affichait « Moodboard » nu. On expose UNIQUEMENT
// ce que la page publique montre déjà en tête (lieu/expo, date, couverture) —
// pas de notes, pas d'auteur, pas d'identifiant. Lien inconnu ou expiré →
// métadonnées neutres (ne confirme pas l'existence de la visite). `noindex`
// conservé dans tous les cas : un carnet partagé n'a pas à finir dans Google.
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { token } = await params;
  const robots = { index: false, follow: false };
  const visit = await db.visit.findUnique({
    where: { shareToken: token },
    select: { id: true, place: true, exhibition: true, visitDate: true, coverKey: true, shareExpiry: true },
  });
  if (!visit || (visit.shareExpiry && visit.shareExpiry < new Date())) {
    return { title: "Carnet de visite", robots };
  }
  const title = visit.exhibition || visit.place;
  const date = visit.visitDate.toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris" });
  const description = `Carnet de visite — ${visit.exhibition ? `${visit.place}, ` : ""}${date}`;
  const cover = await visitCoverUrl(visit.id, visit.coverKey).catch(() => null);
  // Une URL de couverture non absolue (R2 public non configuré en local) ne
  // servirait à rien aux robots d'aperçu.
  const images = cover && /^https?:\/\//.test(cover) ? [{ url: cover }] : undefined;
  return {
    title,
    description,
    robots,
    openGraph: { title, description, type: "article", images },
    twitter: { card: images ? "summary_large_image" : "summary", title, description, images: images?.map((i) => i.url) },
  };
}

// Carnet de visite public en LECTURE SEULE (Phase 5). Accessible sans session
// via un shareToken. Aucune donnée propriétaire exposée au-delà du carnet
// lui-même — pas de scoping userId (l'accès EST le token).
export default async function PublicCarnetPage({ params }: Props) {
  const { token } = await params;

  const visit = await db.visit.findUnique({
    where: { shareToken: token },
    include: VISIT_READONLY_INCLUDE,
  });

  if (!visit) notFound();
  // Lien expiré → 404 (même comportement que le partage des planches).
  if (visit.shareExpiry && visit.shareExpiry < new Date()) notFound();

  return (
    <div className="min-h-screen bg-[var(--bg-base)]">
      <VisitReadOnlyView visit={visit} />
      <footer className="max-w-4xl mx-auto px-4 md:px-6 pb-10 pt-2 text-center">
        <p className="text-[11px] text-[var(--text-tertiary)] border-t border-[var(--border-subtle)] pt-6">Carnet de visite partagé — Moodboard</p>
      </footer>
    </div>
  );
}
