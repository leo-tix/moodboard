"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Clock, CloudOff, Loader2, LogIn, RotateCw, Trash2, TriangleAlert, UploadCloud, X, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { bandeDock, TRAME_DOCK } from "@/components/visits/bento/DockCapture";
import { idContenuCapture } from "@/lib/capture/types";
import { discardOutboxItem, estBloque, estEnAttente, retryOutbox } from "@/lib/offline/outbox";
import { useModifs, useOutbox } from "@/lib/offline/useOutbox";

// État de la visite, toujours au même endroit : à droite de la barre de
// capture. Un seul état à la fois, le plus utile :
//   session expirée > refus > hors ligne > lecture des photos > serveur muet > envoi
//   > enregistré
// « Hors ligne » n'est pas une alerte : rien n'est perdu, et c'est écrit. Seuls
// le refus et la session expirée demandent un geste, eux seuls sont en couleur.
// Un toucher déplie l'explication et les actions.

type Etat = "session" | "refus" | "hors-ligne" | "lecture" | "attente" | "envoi" | "enregistre";

const ICONES: Record<Etat, LucideIcon> = {
  session: LogIn, refus: TriangleAlert, "hors-ligne": CloudOff, lecture: Loader2, attente: Clock, envoi: UploadCloud, enregistre: Check,
};
const s = (n: number) => (n > 1 ? "s" : "");

export function OutboxIndicator({ visitId, seule }: { visitId: string; /** cf. VisitCaptureFab */ seule?: boolean }) {
  const { items, count: captures, online, sessionExpiree } = useOutbox(visitId);
  const modifs = useModifs(visitId);
  // Une modification part en une seconde : n'en parler que si elle tarde.
  const retenues = modifs.filter((m) => !online || m.lastError);
  const count = captures + retenues.length;
  const [detail, setDetail] = useState(false);
  const [relance, setRelance] = useState(false);
  const boutonRef = useRef<HTMLButtonElement>(null);
  const bloques = items.filter(estBloque);
  const aLire = items.filter((i) => i.kind === "capture" && !i.note && !i.analyse && !estBloque(i)).length;
  const refus = bloques.length + retenues.filter((m) => m.lastError && online).length;

  const etat: Etat =
    count > 0 && online && sessionExpiree ? "session"
    : refus > 0 ? "refus"
    : !online ? "hors-ligne"
    : aLire > 0 ? "lecture"
    // Rien ne passe : ne pas laisser croire que l'envoi avance.
    : items.length > 0 && items.every(estEnAttente) ? "attente"
    : count > 0 ? "envoi"
    : "enregistre";

  const [titre, suite] = ({
    session: ["Session expirée", "Se reconnecter"],
    refus: [`${refus} refusée${s(refus)}`, "Voir pourquoi"],
    "hors-ligne": ["Hors ligne", captures > 0 ? `${captures} gardée${s(captures)} ici` : count > 0 ? "Tout est gardé ici" : null],
    lecture: ["Lecture…", `${aLire} photo${s(aLire)}`],
    attente: ["En attente", `${captures} gardée${s(captures)} ici`],
    envoi: ["Envoi…", `${count} restante${s(count)}`],
    enregistre: ["Enregistré", null],
  } satisfies Record<Etat, [string, string | null]>)[etat];

  // Annonce : le changement d'état, jamais le décompte. Lecture et envoi
  // alternent à chaque photo, une seule phrase pour les deux.
  const annonce = {
    session: "Session expirée. Tout est gardé sur l'appareil, reconnecte-toi pour envoyer.",
    refus: "Le serveur a refusé un élément. Il est gardé sur l'appareil.",
    "hors-ligne": "Hors ligne. Tout est gardé sur l'appareil et partira tout seul.",
    lecture: "Traitement des prises en cours.",
    attente: "Le serveur ne répond pas. Tout est gardé sur l'appareil, nouvel essai automatique.",
    envoi: "Traitement des prises en cours.",
    enregistre: "Tout est enregistré.",
  }[etat];

  const deplie = detail && etat !== "enregistre";
  const fermer = () => { setDetail(false); boutonRef.current?.focus({ preventScroll: true }); };
  useEffect(() => {
    if (!deplie) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector('[aria-modal="true"]')) return;
      setDetail(false);
      boutonRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [deplie]);

  const motifs = Array.from(new Set([...bloques, ...retenues].map((i) => i.lastError).filter((m): m is string => !!m)));

  const reessayer = async () => {
    setRelance(true);
    try { await retryOutbox(visitId); } finally { setRelance(false); }
  };

  const abandonner = async () => {
    const n = bloques.length;
    const ok = window.confirm(
      `Abandonner ${n} capture${n > 1 ? "s" : ""} refusée${n > 1 ? "s" : ""} par le serveur ?\n\n` +
      `${n > 1 ? "Elles seront supprimées" : "Elle sera supprimée"} de ce téléphone et ne ${n > 1 ? "seront" : "sera"} jamais ${n > 1 ? "envoyées" : "envoyée"}. Cette action est définitive.`,
    );
    if (!ok) return;
    for (const i of bloques) await discardOutboxItem(i.id);
    setDetail(false);
  };

  const montrer = () => {
    const tuile = bloques.map((i) => document.querySelector(`[data-tuile$="-${idContenuCapture(i.id)}"]`)).find(Boolean);
    setDetail(false);
    tuile?.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };

  const Icone = ICONES[etat];
  const alerte = etat === "refus" || etat === "session";
  const contenu = (
    <>
      <Icone
        size={15} strokeWidth={2} aria-hidden
        className={cn("shrink-0", alerte ? "text-red-400" : "text-[var(--text-secondary)]", etat === "lecture" && "animate-spin")}
      />
      <span className="min-w-0 text-left leading-tight">
        <span className={cn("block truncate text-xs", etat === "enregistre" ? "text-[var(--text-secondary)]" : "font-medium text-[var(--text-primary)]")}>{titre}</span>
        {suite && <span className="block truncate text-[11px] text-[var(--text-secondary)] tabular-nums">{suite}</span>}
      </span>
    </>
  );
  const action = "w-full min-h-11 flex items-center gap-2.5 px-2 -mx-2 rounded-lg text-[13px] text-left hover:bg-[var(--bg-surface)] transition-colors disabled:opacity-50";

  return (
    <div className={cn(bandeDock(seule), "pointer-events-none")}>
      <span role="status" className="sr-only">{annonce}</span>
      <div className={cn(TRAME_DOCK, "relative")}>
        <div className="col-start-3 min-w-0 flex justify-end">
          {etat === "enregistre" ? (
            <span className="flex items-center gap-1.5 min-w-0">{contenu}</span>
          ) : (
            <button
              ref={boutonRef}
              type="button"
              onClick={() => setDetail((d) => !d)}
              aria-expanded={deplie}
              className="pointer-events-auto min-w-0 min-h-11 -mr-2 px-2 flex items-center gap-2 rounded-lg hover:bg-[var(--bg-elevated)] transition-colors touch-manipulation"
            >
              {contenu}
            </button>
          )}
        </div>
        {/* La colonne du milieu garde la largeur du bouton photo. */}
        <span className="col-start-2 row-start-1 w-14 [@media(max-height:500px)]:w-12" aria-hidden />

        {deplie && (
          <div className="pointer-events-auto absolute right-4 md:right-6 bottom-full mb-2 w-72 max-w-[calc(100vw-2rem)] max-h-[60dvh] overflow-y-auto rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-xl px-3.5 pb-2">
            <div className="flex items-center justify-between">
              <p className="text-[13px] font-medium text-[var(--text-primary)]">{titre}</p>
              <button type="button" onClick={fermer} aria-label="Fermer" className="-mr-3 w-11 h-11 flex items-center justify-center text-[var(--text-secondary)]">
                <X size={15} strokeWidth={2} />
              </button>
            </div>
            <p className="pb-1.5 text-[13px] leading-relaxed text-[var(--text-secondary)]">
              {etat === "hors-ligne" ? "Continue normalement : tout est gardé sur cet appareil et partira tout seul au retour du réseau."
                : etat === "lecture" ? "Chaque photo est déjà gardée. Elle est recadrée, et son texte lu, avant d'être envoyée."
                : etat === "attente" ? "Le serveur ne répond pas comme prévu. Tout est gardé sur cet appareil, et l'envoi est retenté automatiquement."
                : etat === "envoi" ? "Tout est gardé sur cet appareil jusqu'à l'arrivée dans le carnet en ligne."
                : etat === "session" ? "Tout est gardé sur cet appareil. L'envoi reprendra une fois reconnecté."
                : "Refusé par le serveur, toujours gardé sur cet appareil."}
            </p>
            {etat === "refus" && motifs.length > 0 && (
              <ul className="pb-1.5 space-y-1 text-[13px] leading-snug text-red-400">
                {motifs.slice(0, 3).map((m) => <li key={m}>{m}</li>)}
              </ul>
            )}
            {etat === "session" && (
              <a href={`/login?callbackUrl=${encodeURIComponent(`/visites/${visitId}`)}`} className={cn(action, "text-[var(--text-primary)]")}>
                <LogIn size={15} strokeWidth={1.75} aria-hidden /> Se reconnecter
              </a>
            )}
            {(etat === "refus" || etat === "attente") && (
              <>
                <button type="button" onClick={() => void reessayer()} disabled={relance || !online} className={cn(action, "text-[var(--text-primary)]")}>
                  <RotateCw size={15} strokeWidth={1.75} className={relance ? "animate-spin" : undefined} aria-hidden /> Réessayer l&apos;envoi
                </button>
                {bloques.length > 0 && (
                  <>
                    <button type="button" onClick={montrer} className={cn(action, "text-[var(--text-primary)]")}>
                      <TriangleAlert size={15} strokeWidth={1.75} aria-hidden /> Voir dans le carnet
                    </button>
                    <button type="button" onClick={() => void abandonner()} className={cn(action, "text-red-400")}>
                      <Trash2 size={15} strokeWidth={1.75} aria-hidden />
                      Abandonner {bloques.length > 1 ? `les ${bloques.length} captures refusées` : "la capture refusée"}
                    </button>
                  </>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
