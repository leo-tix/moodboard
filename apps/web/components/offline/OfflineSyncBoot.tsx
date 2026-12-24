"use client";

import { useEffect, useLayoutEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { CloudOff, TriangleAlert, X } from "lucide-react";
import { ensureAnalyses } from "@/lib/offline/analyses";
import { purgerApercus } from "@/lib/offline/apercus";
import { annoncerCompte } from "@/lib/offline/compte";
import { countPending, ensureAutoFlush, subscribeOutbox } from "@/lib/offline/outbox";
import { demanderPersistance, useStockage } from "@/lib/offline/stockage";
import { ensureAutoSyncVisits, VISITS_SYNCED_EVENT } from "@/lib/offline/syncVisits";
import { RepriseMemo } from "@/components/offline/RepriseMemo";
import { listLocalVisits, LOCAL_VISITS_EVENT } from "@/lib/offline/localVisits";

/**
 * Amorce hors ligne de TOUTE l'application.
 *
 * Les deux mécanismes de rattrapage existaient déjà mais n'étaient armés que
 * par des composants de page :
 *  · l'outbox des captures, par `useOutbox` — donc uniquement sur la page
 *    d'une visite précise ;
 *  · la synchro des visites locales, par la coquille /hors-ligne — donc
 *    jamais si l'on rouvrait l'application connectée.
 *
 * Conséquence : on éditait sans réseau, on fermait la PWA, on la rouvrait
 * connecté… et rien ne repartait, sans le moindre signe. Monté dans le layout,
 * ce composant arme les deux quelle que soit la page ouverte. Il prévient aussi
 * quand le téléphone n'a bientôt plus de place.
 */
export function OfflineSyncBoot({ compte, rendu }: {
  /** Compte connecté, et heure du serveur au moment du rendu. */
  compte: string; rendu: number;
}) {
  const router = useRouter();
  const [enAttente, setEnAttente] = useState(0);
  const [enEchec, setEnEchec] = useState(0);
  const [captures, setCaptures] = useState(0);
  const [alerteVue, setAlerteVue] = useState(false);
  const stockage = useStockage();
  // Sur une visite, la grille et sa pastille disent déjà tout.
  const surVisite = /^\/visites\/[^/]+/.test(usePathname() ?? "");

  // Avant tous les autres effets de la page : ce qu'ils lisent est filtré par
  // compte (lib/offline/compte.ts).
  useLayoutEffect(() => { void annoncerCompte(compte, rendu); }, [compte, rendu]);

  useEffect(() => {
    ensureAutoFlush();
    ensureAutoSyncVisits();
    ensureAnalyses();
    void demanderPersistance();
    void purgerApercus().catch(() => {});
  }, []);

  // Prépare la lecture des cartels et le recadrage sur téléphone et tablette dès
  // qu'on ouvre l'app avec du réseau, sur n'importe quelle page : entrer au
  // musée sans avoir rouvert une visite en ligne laissait sinon les cartels non
  // lus. Même clé que VisitCaptureFab, donc une seule fois par session ; pas en
  // économie de données (6,7 Mo la première fois), l'ouverture d'une visite s'en
  // chargera.
  useEffect(() => {
    const t = window.setTimeout(() => {
      const reseau = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
      if (navigator.onLine === false || reseau?.saveData || !window.matchMedia("(pointer: coarse)").matches) return;
      try {
        if (sessionStorage.getItem("mb-capture-prete")) return;
        sessionStorage.setItem("mb-capture-prete", "1");
      } catch { return; }
      void Promise.all([import("@/lib/capture/vision"), import("@/lib/capture/ocr")])
        .then(([vision, ocr]) => { vision.preparerVision(); return ocr.preparerOcr(); })
        .catch(() => {});
    }, 8000);
    return () => window.clearTimeout(t);
  }, []);

  // Compte ce qui n'est pas encore parti, pour ne plus laisser l'utilisateur
  // dans l'ignorance — c'est l'absence de signal qui a fait croire à une perte.
  useEffect(() => {
    let vivant = true;
    const relire = async () => {
      try {
        const visites = await listLocalVisits();
        if (!vivant) return;
        setEnAttente(visites.filter((v) => v.syncState === "local" || v.syncState === "syncing").length);
        setEnEchec(visites.filter((v) => v.syncState === "error").length);
      } catch {
        // Magasin indisponible (navigation privée, quota) : on n'affiche rien
        // plutôt que d'inventer un état.
      }
    };
    void relire();
    window.addEventListener(LOCAL_VISITS_EVENT, relire);
    return () => { vivant = false; window.removeEventListener(LOCAL_VISITS_EVENT, relire); };
  }, []);

  useEffect(() => {
    let vivant = true;
    const relire = () => { countPending().then((n) => { if (vivant) setCaptures(n); }).catch(() => {}); };
    relire();
    const stop = subscribeOutbox(relire);
    return () => { vivant = false; stop(); };
  }, []);

  // Une visite vient d'arriver côté serveur → la faire apparaître tout de suite.
  useEffect(() => {
    const onSynced = () => router.refresh();
    window.addEventListener(VISITS_SYNCED_EVENT, onSynced);
    return () => window.removeEventListener(VISITS_SYNCED_EVENT, onSynced);
  }, [router]);

  const pluriel = (n: number) => (n > 1 ? "s" : "");
  const enRoute = surVisite ? 0 : captures;
  const alerte = !!stockage?.presquePlein && !alerteVue && (
    <div role="alert" className="fixed inset-x-4 z-[66] top-[calc(4rem+env(safe-area-inset-top))] md:left-auto md:right-6 md:w-96 flex items-start gap-2 rounded-xl border border-amber-500/40 bg-[var(--bg-elevated)] pl-3.5 pr-1 py-2 text-[13px] leading-snug text-[var(--text-primary)] shadow-xl">
      <TriangleAlert size={15} strokeWidth={2} className="mt-1.5 shrink-0 text-amber-400" aria-hidden />
      <span className="flex-1 py-1">
        {stockage?.plein ? "Stockage plein : une nouvelle photo pourrait ne pas être gardée." : "Il ne reste presque plus de place pour de nouvelles photos."} Libère de l&apos;espace sur l&apos;appareil
        {captures + enAttente > 0 ? ", ou retrouve du réseau pour envoyer ce qui attend" : ""}. Rien de ce qui attend ne sera effacé.
      </span>
      <button type="button" onClick={() => setAlerteVue(true)} aria-label="Fermer" className="w-11 h-9 shrink-0 flex items-center justify-center text-[var(--text-secondary)]"><X size={15} strokeWidth={2} /></button>
    </div>
  );
  if (enAttente + enEchec + enRoute === 0) return <>{alerte}<RepriseMemo /></>;
  const libelle = enEchec > 0
    ? `${enEchec} visite${pluriel(enEchec)} en échec d'envoi`
    : [
        enAttente > 0 && `${enAttente} visite${pluriel(enAttente)}`,
        enRoute > 0 && `${enRoute} capture${pluriel(enRoute)}`,
      ].filter(Boolean).join(" et ") + " à envoyer";

  return (
    <>
    {alerte}
    <RepriseMemo />
    {/* MOBILE : pastille réduite à son icône. En toutes lettres elle s'étendait
        jusque sous le FAB de capture d'une visite (centré, même hauteur) à
        375 px ; le libellé reste lisible par les lecteurs d'écran et en
        infobulle, et s'affiche à partir de md (audit 2026-12-08). */}
    <Link
      href="/hors-ligne"
      aria-label={libelle}
      title={libelle}
      className="fixed left-4 z-[64] flex items-center gap-2 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-xl p-2 md:px-3 md:py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] transition-colors"
      style={{ bottom: "calc(4.75rem + env(safe-area-inset-bottom))" }}
    >
      {enEchec > 0 ? (
        <TriangleAlert size={13} strokeWidth={2} className="text-red-400 shrink-0" />
      ) : (
        <CloudOff size={13} strokeWidth={2} className="text-amber-400 shrink-0" />
      )}
      <span className="hidden md:inline">{libelle}</span>
    </Link>
    </>
  );
}
