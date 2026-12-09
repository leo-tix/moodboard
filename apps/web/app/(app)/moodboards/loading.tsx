import { Skeleton } from "@/components/ui/Skeleton";

// Squelette calqué sur la vraie page (page.tsx + MoodboardGrid, explorateur
// « façon Finder ») : onglets, panneau des dossiers (≥ lg), barre fil
// d'Ariane / actions, puis grille 2 → 3 → 4 colonnes de cartes aperçu 16/9.
// Sinon la page « saute » à l'arrivée des données.
export default function MoodboardsLoading() {
  return (
    <div className="p-6">
      {/* Onglets (LibraryTabs) */}
      <div className="flex items-center gap-2 mb-5">
        <Skeleton className="h-8 w-28 rounded-full" />
        <Skeleton className="h-8 w-36 rounded-full" />
      </div>

      <div className="flex gap-6">
        {/* Panneau des dossiers */}
        <div className="hidden lg:block w-56 flex-shrink-0 space-y-2 pt-1">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-5 rounded" style={{ width: `${60 + ((i * 17) % 35)}%` }} />
          ))}
        </div>

        <div className="flex-1 min-w-0">
          {/* Fil d'Ariane + actions */}
          <div className="flex items-center justify-between mb-4">
            <Skeleton className="h-7 w-32 rounded" />
            <Skeleton className="h-8 w-48 rounded-md" />
          </div>

          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3 sm:gap-4">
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
      </div>
    </div>
  );
}
