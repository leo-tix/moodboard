"use client";

import { useCallback, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Clock, Download, Loader2, RotateCw, Trash2, TriangleAlert, UploadCloud, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useBackToClose } from "@/hooks/useBackToClose";
import { useDialogue } from "@/components/visits/capture/useDialogue";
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

// Marque d'état dans le coin de la tuile. Le bruit suit le besoin : une prise
// en attente est à l'abri et l'état général est déjà écrit en bas de l'écran,
// une icône suffit ; seuls la lecture en cours (la tuile va changer) et le refus
// (il faut agir) s'écrivent. Les annonces aux lecteurs d'écran viennent d'un
// seul endroit, OutboxIndicator : une par tuile serait un vacarme.
export function EtatCapture({ attente, surTexte }: { attente: AttenteTuile; surTexte?: boolean }) {
  const [ouvert, setOuvert] = useState(false);
  const fermer = useCallback(() => setOuvert(false), []);
  const { etat } = attente;
  if (etat === "envoyee") return null;
  const refusee = etat === "refusee";

  const pastille = cn(
    "absolute z-20 h-6 flex items-center justify-center gap-1 rounded-full text-[11px] font-medium leading-none text-white",
    surTexte ? "bottom-1.5 left-1.5 bg-black" : "bottom-2 left-2 bg-black/60",
  );

  if (etat === "analyse" || etat === "envoi") {
    return (
      <span className={cn(pastille, "pointer-events-none", etat === "analyse" ? "px-2" : "w-6")}>
        {etat === "analyse"
          ? <><Loader2 size={12} strokeWidth={2.2} className="animate-spin" aria-hidden /> Lecture…</>
          : <><UploadCloud size={13} strokeWidth={2} aria-hidden /><span className="sr-only">Envoi en cours</span></>}
      </span>
    );
  }
  return (
    <>
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setOuvert(true); }}
        aria-haspopup="dialog"
        // Zone de touche élargie autour d'une pastille qui reste petite.
        className={cn(pastille, "after:absolute after:-inset-2.5 after:content-['']", refusee ? "px-2 bg-red-700" : "w-6")}
        aria-label={refusee ? "Refusée : voir pourquoi" : "Gardée sur l'appareil, en attente d'envoi : détails"}
      >
        {refusee ? <><TriangleAlert size={12} strokeWidth={2.2} aria-hidden /> Refusée</> : <Clock size={13} strokeWidth={2} aria-hidden />}
      </button>
      {ouvert && <Feuille attente={attente} onClose={fermer} />}
    </>
  );
}

// Motif et choix, en bas de l'écran : sous le pouce, et lisibles quelle que
// soit la taille de la tuile (une photo d'une colonne n'y suffisait pas).
function Feuille({ attente, onClose }: { attente: AttenteTuile; onClose: () => void }) {
  const boiteRef = useRef<HTMLDivElement>(null);
  const [confirme, setConfirme] = useState(false);
  const refusee = attente.etat === "refusee";
  useBackToClose(true, onClose);
  useDialogue(boiteRef, { actif: true, onEchap: onClose });
  const ligne = "w-full min-h-12 flex items-center gap-3 px-3 rounded-xl text-sm text-left hover:bg-[var(--bg-surface)] active:bg-[var(--bg-surface)] transition-colors";

  return createPortal(
    // Le portail reste enfant de la tuile pour React : sans cela, toucher la
    // feuille ouvrirait la photo dessous.
    <div className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div
        ref={boiteRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="etat-capture-titre"
        tabIndex={-1}
        className="relative w-full sm:max-w-sm rounded-t-2xl sm:rounded-2xl border border-[var(--border-default)] bg-[var(--bg-elevated)] shadow-2xl p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] outline-none"
      >
        <div className="flex items-center justify-between pl-3">
          <p id="etat-capture-titre" className="text-sm font-medium text-[var(--text-primary)]">
            {confirme ? "Effacer cette prise ?" : refusee ? "Prise refusée par le serveur" : "En attente d'envoi"}
          </p>
          <button type="button" onClick={onClose} aria-label="Fermer" className="w-11 h-11 flex items-center justify-center text-[var(--text-secondary)]">
            <X size={16} strokeWidth={2} />
          </button>
        </div>
        <p className="px-3 pb-3 text-[13px] leading-relaxed text-[var(--text-secondary)]">
          {confirme
            ? "Elle sera effacée de cet appareil et n'arrivera jamais dans le carnet."
            : refusee
              ? <>{attente.erreur ?? "Aucun motif n'a été donné."} Elle reste gardée sur cet appareil.</>
              : "Elle est gardée sur cet appareil et partira toute seule dès que le réseau le permet. Rien à faire."}
        </p>
        {confirme ? (
          <>
            <button type="button" onClick={() => { onClose(); attente.onAbandonner(); }} className={cn(ligne, "text-red-400")}>
              <Trash2 size={16} strokeWidth={1.75} aria-hidden /> Effacer définitivement
            </button>
            <button type="button" onClick={() => setConfirme(false)} className={cn(ligne, "text-[var(--text-primary)]")}>
              <X size={16} strokeWidth={1.75} aria-hidden /> La garder
            </button>
          </>
        ) : (
          <>
            <button type="button" onClick={() => { onClose(); attente.onRelancer(); }} className={cn(ligne, "text-[var(--text-primary)]")}>
              <RotateCw size={16} strokeWidth={1.75} aria-hidden /> {refusee ? "Réessayer" : "Essayer maintenant"}
            </button>
            {attente.onExporter && (
              <button type="button" onClick={attente.onExporter} className={cn(ligne, "text-[var(--text-primary)]")}>
                <Download size={16} strokeWidth={1.75} aria-hidden /> Enregistrer une copie sur l&apos;appareil
              </button>
            )}
            <button type="button" onClick={() => setConfirme(true)} className={cn(ligne, "text-red-400")}>
              <Trash2 size={16} strokeWidth={1.75} aria-hidden /> Effacer cette prise
            </button>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
