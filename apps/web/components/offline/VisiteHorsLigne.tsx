"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, CloudOff, Loader2, Wifi } from "lucide-react";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { BackgroundMemoProvider } from "@/components/visits/BackgroundMemoProvider";
import { OutboxIndicator } from "@/components/visits/OutboxIndicator";
import { VisitCaptureFab } from "@/components/visits/VisitCaptureFab";
import { VisitJournal } from "@/components/visits/VisitJournal";
import { lireInstantane, type Instantane } from "@/lib/offline/instantanes";
import { flushModifs } from "@/lib/offline/modifs";
import { flushOutbox } from "@/lib/offline/outbox";

type Retour = "non" | "pret" | "session" | "absente";

// Dans la coquille hors ligne, l'adresse est celle de la visite mais la page est
// /hors-ligne : `router.refresh()` demanderait au serveur une page qui ne
// correspond pas à celle affichée, et Next rechargerait tout — en pleine saisie.
// Les changements de page, eux, passent par de vraies navigations.
const ROUTEUR: AppRouterInstance = {
  back: () => window.history.back(),
  forward: () => window.history.forward(),
  refresh: () => {},
  push: (href) => window.location.assign(href),
  replace: (href) => window.location.replace(href),
  prefetch: () => {},
};

/**
 * Une visite EN LIGNE, ouverte sans réseau depuis la copie de l'appareil : le
 * même carnet, le même appareil photo, les mêmes mémos que sur sa vraie page.
 */
export function VisiteHorsLigne({ visitId, onBack }: { visitId: string; onBack: () => void }) {
  // `undefined` = lecture en cours.
  const [copie, setCopie] = useState<Instantane | null | undefined>(undefined);
  const [retour, setRetour] = useState<Retour>("non");
  const [depart, setDepart] = useState(false);

  useEffect(() => {
    lireInstantane(visitId).then(setCopie, () => setCopie(null));
  }, [visitId]);

  // Le serveur répond-il, pour CETTE visite et avec notre session ?
  useEffect(() => {
    let vivant = true;
    const sonder = async () => {
      let r: Retour = "non";
      if (navigator.onLine !== false) {
        try {
          const res = await fetch(`/api/visits/${visitId}/tiles`, { cache: "no-store", signal: AbortSignal.timeout(8000) });
          const json = res.headers.get("content-type")?.includes("json");
          r = res.ok && json && !res.redirected ? "pret"
            : res.status === 401 || res.redirected ? "session"
            : res.status === 404 && json ? "absente" : "non";
        } catch { /* toujours sans réseau */ }
      }
      if (vivant) setRetour(r);
    };
    void sonder();
    const iv = window.setInterval(() => { if (document.visibilityState === "visible") void sonder(); }, 15_000);
    window.addEventListener("online", sonder);
    window.addEventListener("offline", sonder);
    return () => {
      vivant = false;
      window.clearInterval(iv);
      window.removeEventListener("online", sonder);
      window.removeEventListener("offline", sonder);
    };
  }, [visitId]);

  // Proposé, jamais imposé : on est peut-être au milieu d'une phrase ou d'une
  // photo, et le carnet marche tout aussi bien ici une fois en ligne.
  const revenir = async () => {
    setDepart(true);
    await Promise.race([
      Promise.allSettled([flushModifs({ force: true }), flushOutbox()]),
      new Promise((ok) => setTimeout(ok, 4000)),
    ]);
    const url = `/visites/${visitId}`;
    if (window.location.pathname === url) window.location.reload();
    else window.location.assign(url);
  };

  const titre = copie?.exhibition || copie?.place || "Visite";
  const tuiles = useMemo(() => copie?.tuiles ?? [], [copie]);

  return (
    <AppRouterContext.Provider value={ROUTEUR}>
      <main className="min-h-screen bg-[var(--bg-base)] max-w-4xl mx-auto px-4 pt-[calc(1rem+env(safe-area-inset-top))] pb-[calc(10rem+env(safe-area-inset-bottom))] md:px-6 md:pt-6">
        <button
          type="button"
          onClick={onBack}
          className="-ml-2 px-2 min-h-11 flex items-center gap-1.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
        >
          <ArrowLeft size={14} strokeWidth={2} /> Visites sur l&apos;appareil
        </button>
        <header className="mb-4">
          <h1 className="font-serif text-2xl text-[var(--text-primary)]">{titre}</h1>
          {copie && (
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              {[
                copie.exhibition ? copie.place : null,
                copie.visitDate && new Date(copie.visitDate).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" }),
              ].filter(Boolean).join(" · ")}
            </p>
          )}
        </header>

        <div role="status" className="mb-4 flex items-center gap-2.5 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] pl-3.5 pr-2 py-2 min-h-11 text-xs leading-snug text-[var(--text-secondary)]">
          {retour === "non" ? <CloudOff size={14} strokeWidth={2} className="shrink-0" aria-hidden /> : <Wifi size={14} strokeWidth={2} className="shrink-0 text-emerald-400" aria-hidden />}
          <span className="flex-1">
            {retour === "pret" ? "Connexion retrouvée, tout s'envoie."
              : retour === "session" ? "Connexion retrouvée, mais ta session a expiré. Tout est gardé ici."
              : retour === "absente" ? "Cette visite n'est plus accessible en ligne. Ce qui est sur l'appareil y reste."
              : "Sans réseau. Continue normalement : tout est gardé ici et partira tout seul."}
          </span>
          {retour === "pret" && (
            <button type="button" onClick={() => void revenir()} disabled={depart} className="shrink-0 min-h-11 px-3.5 rounded-full bg-[var(--text-primary)] text-[var(--bg-base)] font-medium flex items-center gap-1.5 disabled:opacity-60">
              {depart && <Loader2 size={12} strokeWidth={2} className="animate-spin" />} Page en ligne
            </button>
          )}
          {retour === "session" && (
            <a href={`/login?callbackUrl=${encodeURIComponent(`/visites/${visitId}`)}`} className="shrink-0 min-h-11 px-3.5 rounded-full bg-[var(--text-primary)] text-[var(--bg-base)] font-medium flex items-center">
              Se reconnecter
            </a>
          )}
        </div>

        {copie === null && (
          <p className="mb-4 text-xs leading-relaxed text-[var(--text-secondary)]">
            Ce carnet n&apos;a pas encore été ouvert sur cet appareil : son contenu apparaîtra au retour du réseau.
            Tu peux déjà y ajouter photos, mémos et notes.
          </p>
        )}

        {copie === undefined && (
          <p role="status" className="py-8 text-center text-xs text-[var(--text-secondary)]">Ouverture du carnet…</p>
        )}

        {copie !== undefined && (
          <BackgroundMemoProvider visitId={visitId}>
            <VisitJournal
              visitId={visitId}
              initialTiles={tuiles}
              origine={copie ? "instantane" : "inconnue"}
              authorName={copie?.auteur.nom}
              authorImage={copie?.auteur.image}
              visitPlace={copie?.place}
              visitExhibition={copie?.exhibition}
              visitDate={copie?.visitDate ?? undefined}
            />
            <VisitCaptureFab seule visitId={visitId} visitTitle={copie ? titre : undefined} visitDate={copie?.visitDate ?? undefined} />
            <OutboxIndicator seule visitId={visitId} />
          </BackgroundMemoProvider>
        )}
      </main>
    </AppRouterContext.Provider>
  );
}
