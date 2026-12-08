"use client"; // Les error boundaries sont forcément des composants client.

import { useEffect } from "react";
import Link from "next/link";
import { AlertTriangle, RotateCw, ChevronLeft } from "lucide-react";

// Filet d'erreur des carnets de visite (liste, visite, carte, dossier) — audit
// 2026-12-08 : sans lui, une erreur serveur (base Neon en démarrage à froid,
// coupure réseau) remontait jusqu'à l'erreur générique de l'app, sans moyen de
// réessayer ni de revenir à la liste. `unstable_retry` (Next 16) re-récupère ET
// re-rend le segment, contrairement à `reset` qui ne fait que re-rendre.
export default function VisitesError({
  error,
  unstable_retry,
}: {
  error: Error & { digest?: string };
  unstable_retry: () => void;
}) {
  useEffect(() => {
    console.error("[VISITES]", error);
  }, [error]);

  const offline = typeof navigator !== "undefined" && navigator.onLine === false;

  return (
    <div role="alert" className="min-h-[60vh] flex flex-col items-center justify-center text-center gap-4 px-6 py-16">
      <AlertTriangle size={28} strokeWidth={1.5} className="text-[var(--text-tertiary)]" aria-hidden />
      <div className="space-y-1.5 max-w-sm">
        <h2 className="text-base font-medium text-[var(--text-primary)]">Impossible d&apos;afficher ce carnet</h2>
        <p className="text-sm text-[var(--text-tertiary)]">
          {offline
            ? "Tu sembles hors ligne. Reconnecte-toi puis réessaie."
            : "Une erreur est survenue pendant le chargement. Tes données ne sont pas perdues : réessaie dans un instant."}
        </p>
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => unstable_retry()}
          className="flex items-center gap-1.5 px-3.5 py-2 text-sm rounded-md bg-[var(--text-primary)] text-[var(--bg-base)] hover:opacity-90 transition-opacity"
        >
          <RotateCw size={14} strokeWidth={2} /> Réessayer
        </button>
        <Link
          href="/visites"
          className="flex items-center gap-1 px-3.5 py-2 text-sm rounded-md border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
        >
          <ChevronLeft size={14} strokeWidth={2} /> Mes visites
        </Link>
      </div>
      {error.digest && <p className="text-[10px] text-[var(--text-tertiary)]">Réf. {error.digest}</p>}
    </div>
  );
}
