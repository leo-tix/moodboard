import Link from 'next/link';
import { Share2 } from 'lucide-react';

// Page d'explication quand un partage ne peut pas être importé tel quel.
// - défaut : lien Instagram qui n'est ni un réel ni une publication (profil,
//   story…) — les réels partent désormais vers l'import vidéo ; les publications /p/
//   (souvent des photos) arrivent ici ;
// - ?reason=heic : photo HEIC (iPhone) que le serveur ne sait pas décoder.
export default async function ShareInstagramPage({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string }>;
}) {
  const { reason } = await searchParams;
  const isHeic = reason === 'heic';

  return (
    <div className="flex flex-col items-center justify-center min-h-[60vh] gap-6 px-6">
      <div className="flex flex-col items-center gap-3 text-center max-w-xs">
        <div className="w-12 h-12 rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] flex items-center justify-center">
          <Share2 size={20} strokeWidth={1.75} className="text-[var(--text-secondary)]" />
        </div>
        <p className="text-sm font-medium text-[var(--text-primary)]">
          {isHeic ? 'Format HEIC non pris en charge' : 'Import automatique indisponible pour ce lien Instagram'}
        </p>
        <p className="text-xs text-[var(--text-tertiary)]">
          {isHeic ? (
            <>
              Les photos HEIC de l&apos;iPhone ne peuvent pas encore être converties. Dans Réglages → Appareil photo →
              Formats, choisis « Le plus compatible », ou partage une capture d&apos;écran de la photo.
            </>
          ) : (
            <>
              Partage directement un réel ou une publication (lien instagram.com/reel/… ou /p/…) pour l&apos;importer
              en GIF. Pour une photo : utilise l&apos;extension Moodboard sur ordinateur, ou partage une capture
              d&apos;écran (l&apos;image, pas le lien).
            </>
          )}
        </p>
        <Link
          href="/upload"
          className="mt-2 text-xs text-[var(--text-secondary)] underline hover:text-[var(--text-primary)] transition-colors"
        >
          Retour
        </Link>
      </div>
    </div>
  );
}
