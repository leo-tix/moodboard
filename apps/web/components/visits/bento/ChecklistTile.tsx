"use client";

import { CheckCircle2, Circle, ListChecks } from "lucide-react";
import { cn } from "@/lib/utils";
import type { JournalTileContent } from "@/lib/visits/bentoTypes";

type ChecklistContent = Extract<JournalTileContent, { type: "checklist" }>;

// Tuile checklist interactive — « œuvres à revoir », « expos à voir »…
// Auto-hauteur : la tuile s'étend pour afficher tous les items. Cocher une
// case bascule l'état immédiatement (onToggle) sans ouvrir le pop-up ; le
// reste du corps ouvre l'édition (via le clic corps de BentoTile).
export function ChecklistTile({
  content,
  editable,
  onToggle,
}: {
  content: ChecklistContent;
  editable: boolean;
  onToggle?: (itemId: string) => void;
}) {
  const done = content.items.filter((i) => i.done).length;
  const total = content.items.length;

  return (
    <div className="w-full px-4 py-3">
      <div className="flex items-center gap-2 mb-2">
        <ListChecks size={15} strokeWidth={2} className="text-[var(--accent)] flex-shrink-0" />
        <p className="text-sm font-medium text-[var(--text-primary)] truncate flex-1">
          {content.title || "Checklist"}
        </p>
        {total > 0 && (
          <span className="text-[11px] text-[var(--text-secondary)] tabular-nums flex-shrink-0">
            {done}/{total}
          </span>
        )}
      </div>

      {total === 0 ? (
        <p className="text-xs text-[var(--text-secondary)] italic">Liste vide — appuie pour ajouter des éléments</p>
      ) : (
        // Toute la LIGNE est la cible de tap (≥ 44px de haut), et non plus la
        // seule case de 16px — quasi impossible à viser au doigt en visite.
        // stopPropagation : cocher ne doit pas ouvrir les réglages de la tuile.
        // touch-action: manipulation supprime le délai de double-tap zoom
        // (audit 2026-12-08). En lecture seule : simple liste, pas de bouton.
        <ul className={editable ? "-mx-2" : "space-y-1.5"}>
          {content.items.map((item) => {
            const icon = item.done ? (
              <CheckCircle2 size={16} strokeWidth={2} className="text-[var(--accent)]" />
            ) : (
              <Circle size={16} strokeWidth={2} className="text-[var(--text-secondary)]" />
            );
            const label = (
              <span
                className={cn(
                  "text-sm leading-snug break-words",
                  item.done ? "text-[var(--text-secondary)] line-through" : "text-[var(--text-primary)]"
                )}
              >
                {item.text || "…"}
              </span>
            );
            return (
              <li key={item.id}>
                {editable ? (
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={item.done}
                    onClick={(e) => { e.stopPropagation(); onToggle?.(item.id); }}
                    className="w-full min-h-11 flex items-center gap-2 px-2 py-1.5 rounded-lg text-left cursor-pointer transition-colors hover:bg-[var(--bg-surface)]/60 active:bg-[var(--bg-surface)] [touch-action:manipulation]"
                  >
                    <span className="flex-shrink-0">{icon}</span>
                    {label}
                  </button>
                ) : (
                  <div className="flex items-start gap-2">
                    <span className="mt-0.5 flex-shrink-0">{icon}</span>
                    {label}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
