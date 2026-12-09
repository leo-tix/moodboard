import { Skeleton } from "@/components/ui/Skeleton";

// Squelette calqué sur la vraie page (page.tsx + MoodboardGrid) : même padding,
// onglets « Mes planches / Partagé », en-tête, pastilles de dossiers et grille
// 1 → 2 → 3 → 4 colonnes avec des cartes aperçu 16/9 + pied titre/date.
// Sinon la page « saute » à l'arrivée des données.
export default function MoodboardsLoading() {
  return (
    <div className="p-6">
      {/* Onglets (LibraryTabs) */}
      <div className="flex items-center gap-2 mb-5">
        <Skeleton className="h-8 w-28 rounded-full" />
        <Skeleton className="h-8 w-36 rounded-full" />
      </div>

      {/* En-tête : titre + « Nouvelle planche » */}
      <div className="flex items-center justify-between mb-4">
        <Skeleton className="h-6 w-24 rounded" />
        <Skeleton className="h-8 w-36 rounded-md" />
      </div>

      {/* Dossiers */}
      <div className="flex flex-wrap items-center gap-1.5 mb-6">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-6 w-20 rounded-full" />
        ))}
      </div>

      {/* Planches */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="rounded-lg border border-[var(--border-subtle)] overflow-hidden">
            <Skeleton className="w-full aspect-video rounded-none" />
            <div className="px-3 py-2.5 space-y-1.5">
              <Skeleton className="h-3.5 w-2/3 rounded" />
              <Skeleton className="h-2.5 w-1/3 rounded" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
