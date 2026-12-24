"use client";

import { useState } from "react";
import { Clock, Download, Loader2, RotateCw, ScanText, Trash2, TriangleAlert, UploadCloud, X } from "lucide-react";
import { cn } from "@/lib/utils";
import type { CaptureVue } from "@/lib/capture/file";

/** Une capture affichée dans la grille avant d'être arrivée sur le serveur. */
export interface AttenteTuile {
  etat: CaptureVue["etat"];
  erreur?: string;
  /** Ni déplaçable ni réglable pour l'instant. */
  figee: boolean;
  onRelancer: () => void;
  onAbandonner: () => void;
  /** Copier la photo ou le son dans les fichiers du téléphone. */
  onExporter?: () => void;
}

const ETATS = {
  analyse: { libelle: "Lecture…", Icone: ScanText },
  attente: { libelle: "En attente", Icone: Clock },
  envoi: { libelle: "Envoi…", Icone: UploadCloud },
  refusee: { libelle: "Refusée", Icone: TriangleAlert },
} as const;

// Pastille d'état dans le coin de la tuile. Discrète tant que tout va bien : la
// capture est à l'abri, il n'y a rien à faire. En attente ou refusée, elle se
// touche : motif, nouvel essai, ou abandon (photo ratée).
export function EtatCapture({ attente }: { attente: AttenteTuile }) {
  const [ouvert, setOuvert] = useState(false);
  const [confirme, setConfirme] = useState(false);
  if (attente.etat === "envoyee") return null;
  const { libelle, Icone } = ETATS[attente.etat];
  const refusee = attente.etat === "refusee";
  const touchable = refusee || attente.etat === "attente";
  const fermer = () => { setOuvert(false); setConfirme(false); };

  if (touchable && ouvert) {
    return (
      <div
        role="group"
        aria-label={refusee ? "Capture refusée" : "Capture en attente"}
        onClick={(e) => e.stopPropagation()}
        className="absolute inset-0 z-30 flex flex-col gap-2 rounded-[20px] bg-[var(--bg-elevated)] p-3 pr-10"
      >
        <button type="button" onClick={fermer} aria-label="Fermer" className="absolute top-0 right-0 w-11 h-11 flex items-center justify-center text-[var(--text-tertiary)]">
          <X size={14} strokeWidth={2} />
        </button>
        <p className="min-h-0 flex-1 overflow-y-auto text-[11px] leading-snug text-[var(--text-secondary)]">
          {confirme
            ? "Elle sera effacée de ce téléphone et n'arrivera jamais dans le carnet."
            : attente.erreur ?? (refusee ? "Le serveur n'a pas accepté cette capture." : "Gardée sur ce téléphone. Elle part toute seule dès que le réseau le permet.")}
        </p>
        <div className="flex flex-wrap gap-1.5 -mr-7">
          {confirme ? (
            <button type="button" onClick={attente.onAbandonner} className="min-h-9 flex items-center gap-1.5 rounded-full bg-red-500/15 px-3 text-[11px] font-medium text-red-400">
              <Trash2 size={12} strokeWidth={2} /> Effacer
            </button>
          ) : (
            <>
              <button type="button" onClick={() => { fermer(); attente.onRelancer(); }} className="min-h-9 flex items-center gap-1.5 rounded-full bg-[var(--text-primary)] px-3 text-[11px] font-medium text-[var(--bg-base)]">
                <RotateCw size={12} strokeWidth={2} /> Réessayer
              </button>
              {refusee && attente.onExporter && (
                <button type="button" onClick={attente.onExporter} aria-label="Enregistrer sur le téléphone" title="Enregistrer sur le téléphone" className="w-9 h-9 flex items-center justify-center rounded-full border border-[var(--border-default)] text-[var(--text-secondary)]">
                  <Download size={13} strokeWidth={2} />
                </button>
              )}
              <button type="button" onClick={() => setConfirme(true)} className="min-h-9 rounded-full px-2 text-[11px] text-[var(--text-tertiary)]">
                Abandonner
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  const pastille = "absolute bottom-2 left-2 z-20 flex items-center gap-1 rounded-full bg-black/60 px-2 py-1 text-[10px] font-medium leading-none text-white/90 backdrop-blur-sm";
  if (touchable) {
    return (
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setOuvert(true); }}
        // Zone de touche élargie autour d'une pastille qui reste petite.
        className={cn(pastille, refusee && "bg-red-600/85 text-white", "after:absolute after:-inset-3 after:content-['']")}
        aria-label={`${libelle} — détails`}
      >
        <Icone size={11} strokeWidth={2.2} aria-hidden /> {libelle}
      </button>
    );
  }
  return (
    <span role="status" className={cn(pastille, "pointer-events-none")}>
      {attente.etat === "analyse"
        ? <Loader2 size={11} strokeWidth={2.2} className="animate-spin" aria-hidden />
        : <Icone size={11} strokeWidth={2.2} aria-hidden />}
      {libelle}
    </span>
  );
}
