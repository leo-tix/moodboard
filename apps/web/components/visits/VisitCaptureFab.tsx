"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Images, Mic, X, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { enqueueCapture, OUTBOX_SYNCED_EVENT } from "@/lib/offline/outbox";
import { ajouterCapture } from "@/lib/capture/file";
import { preparerOcr } from "@/lib/capture/ocr";
import { preparerVision } from "@/lib/capture/vision";
import { VideoTrimModal } from "@/components/upload/VideoTrimModal";
import { notifyVisitTilesDirty } from "@/lib/visits/events";
import { VoiceMemoRecorder } from "@/components/visits/VoiceMemoRecorder";
import { useBackgroundMemo } from "@/components/visits/BackgroundMemoProvider";
import { BOUTON_DOCK, DockCapture } from "@/components/visits/bento/DockCapture";
import { AppareilVisite } from "@/components/visits/capture/AppareilVisite";
import { estAnimee, instantsDePrise } from "@/components/visits/capture/galerie";

const LONG_PRESS_MS = 450;

const clesTuiles = () => Array.from(document.querySelectorAll<HTMLElement>("[data-tuile]"));

/** Amène à l'écran la dernière tuile apparue depuis `avant` : après une prise,
 *  on voit où elle s'est rangée sans la chercher. */
function montrerNouvelle(avant: ReadonlySet<string>) {
  window.setTimeout(() => {
    const neuve = clesTuiles().filter((t) => !avant.has(t.dataset.tuile!)).pop();
    const calme = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    neuve?.scrollIntoView({ block: "center", behavior: calme ? "auto" : "smooth" });
  }, 250);
}

// Capture depuis le carnet, avec le moins de gestes possible :
// - **Tap** → l'appareil photo de visite, DIRECTEMENT. C'est le geste de très
//   loin le plus fréquent ; il passait par un menu à trois choix (2026-07-13).
// - **Appui long** → INCHANGÉ, raccourci vers le mémo vocal.
// - Galerie et micro restent visibles, en deux petits boutons à côté : rien à
//   découvrir, rien à déplier. À GAUCHE, car la droite du bouton est la place
//   de l'état de la file (OutboxIndicator).
//
// Aucun envoi ici : tout est d'abord écrit sur l'appareil (lib/capture/file.ts),
// en ligne comme hors ligne, puis part tout seul.
export function VisitCaptureFab({ visitId, visitTitle, visitDate, seule }: {
  visitId: string;
  visitTitle?: string;
  /** Jour de la visite (ISO) : range à leur heure les photos de la galerie. */
  visitDate?: string;
  /** Coquille hors ligne : pas de barre d'onglets sous la nôtre. */
  seule?: boolean;
}) {
  const router = useRouter();
  // Pipeline de fond des mémos (transcription + envoi) : on continue de
  // photographier pendant qu'il tourne, seul le bouton micro le signale.
  const bg = useBackgroundMemo();
  const memoProcessing = (bg?.activeCount ?? 0) > 0;
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const [appareilOuvert, setAppareilOuvert] = useState(false);
  const [memoOpen, setMemoOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Message neutre — distinct de `error`.
  const [info, setInfo] = useState<string | null>(null);
  // Vidéos en attente de recadrage/conversion en GIF, une à la fois.
  const [videoQueue, setVideoQueue] = useState<File[]>([]);
  const activeVideo = videoQueue[0] ?? null;

  const longPressTimer = useRef<number | null>(null);
  const longPressFired = useRef(false);

  useEffect(() => () => {
    if (longPressTimer.current) window.clearTimeout(longPressTimer.current);
  }, []);

  // Une capture vient d'atterrir côté serveur → rafraîchir le carnet.
  // `router.refresh()` seul peut rejouer un payload RSC mis en cache jusqu'à
  // 30 s : notifyVisitTilesDirty double d'un `fetch` direct.
  useEffect(() => {
    const onSynced = (e: Event) => {
      const detail = (e as CustomEvent<{ visitId: string }>).detail;
      if (!detail || detail.visitId === visitId) {
        router.refresh();
        notifyVisitTilesDirty(visitId);
      }
    };
    window.addEventListener(OUTBOX_SYNCED_EVENT, onSynced);
    return () => window.removeEventListener(OUTBOX_SYNCED_EVENT, onSynced);
  }, [visitId, router]);

  // Tout ce qui sert en salle est installé d'avance, dès que le carnet s'ouvre
  // avec du réseau : date des photos, recadrage, lecture des cartels. Attendre
  // la première ouverture de l'appareil photo laissait sans lecture celui qui
  // entre au musée hors réseau. Une fois par session : le moteur, déjà en
  // cache, serait sinon démarré à chaque retour sur la page.
  useEffect(() => {
    const t = window.setTimeout(() => {
      void import("exifr").catch(() => {});
      if (navigator.onLine === false) return;
      try {
        if (sessionStorage.getItem("mb-capture-prete")) return;
        sessionStorage.setItem("mb-capture-prete", "1");
      } catch { /* stockage interdit : on prépare quand même */ }
      preparerVision();
      void preparerOcr();
    }, 3000);
    return () => window.clearTimeout(t);
  }, []);

  // Auto-effacement du message neutre.
  useEffect(() => {
    if (!info) return;
    const t = window.setTimeout(() => setInfo(null), 4000);
    return () => window.clearTimeout(t);
  }, [info]);

  /** Tuiles présentes avant la prise en cours. */
  const avantRef = useRef<ReadonlySet<string>>(new Set());
  const retenirTuiles = () => { avantRef.current = new Set(clesTuiles().map((t) => t.dataset.tuile!)); };

  // ── Galerie ──
  const onGalerie = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const liste = Array.from(e.target.files ?? []);
    // Libéré TOUT DE SUITE : sans ça, rechoisir la même photo ne déclencherait
    // aucun `change`.
    e.target.value = "";
    if (liste.length === 0) return;
    setError(null);

    const videos = liste.filter((f) => f.type.startsWith("video/"));
    if (videos.length) {
      // La conversion appelle le service VPS en direct : pas de file hors ligne
      // possible pour une vidéo (contrairement aux photos).
      if (navigator.onLine === false) setInfo("Connexion requise pour convertir une vidéo en GIF — réessaie une fois en ligne.");
      else setVideoQueue((prev) => [...prev, ...videos]);
    }
    const photos = liste.filter((f) => !f.type.startsWith("video/"));
    if (photos.length === 0) return;

    retenirTuiles();
    const instants = await instantsDePrise(photos, visitDate);
    const titre = visitTitle?.trim() || undefined;
    let gardees = 0;
    const motifs = new Set<string>();
    // Une par une : tout charger d'un coup ferait tuer l'onglet sur iPhone.
    for (const [i, f] of photos.entries()) {
      try {
        if (await estAnimee(f)) await enqueueCapture({ kind: "photo", visitId, blob: f, filename: f.name || "animation.gif", title: titre });
        else await ajouterCapture({ cible: { visitId }, blob: f, mode: "auto", prisLe: instants[i], titre });
        gardees++;
      } catch (err) {
        motifs.add(err instanceof Error && err.message ? err.message : "Le téléphone a refusé l'enregistrement.");
      }
    }
    const perdues = photos.length - gardees;
    if (perdues > 0) setError(`${perdues} photo${perdues > 1 ? "s" : ""} pas ajoutée${perdues > 1 ? "s" : ""} au carnet (toujours dans ta galerie). ${[...motifs].join(" ")}`);
    // Pas de message de succès : la photo est à l'écran et l'état est écrit
    // dans la barre.
    if (gardees > 0) montrerNouvelle(avantRef.current);
  };

  const ouvrirMemo = () => setMemoOpen(true);
  const ouvrirAppareil = () => { setInfo(null); retenirTuiles(); setAppareilOuvert(true); };

  // ── Tap vs appui long ──
  const onFabPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    longPressFired.current = false;
    longPressTimer.current = window.setTimeout(() => {
      longPressFired.current = true;
      navigator.vibrate?.(15);
      ouvrirMemo();
    }, LONG_PRESS_MS);
  };
  // iOS peut interrompre la séquence (geste système) : sans désarmement, un
  // mémo fantôme s'ouvrirait après coup.
  const desarmer = () => { if (longPressTimer.current) window.clearTimeout(longPressTimer.current); };
  // L'ouverture passe par `click` : il couvre aussi le clavier et les lecteurs
  // d'écran, et iOS y accorde l'activation utilisateur pour la caméra.
  const onFabClick = () => {
    if (longPressFired.current) { longPressFired.current = false; return; }
    if (!memoOpen) ouvrirAppareil();
  };

  const message = error ?? bg?.error ?? null;

  return (
    <>
      {/* Pas de `capture` : on choisit des photos (ou une courte vidéo,
          convertie en GIF) déjà sur l'appareil. */}
      <input
        ref={galleryInputRef}
        type="file"
        accept="image/*,video/mp4,video/quicktime,video/webm,video/x-m4v"
        multiple
        className="hidden"
        onChange={onGalerie}
      />

      <DockCapture
        seule={seule}
        gauche={
          <>
            <button type="button" onClick={() => galleryInputRef.current?.click()} aria-label="Ajouter depuis la galerie" title="Galerie" className={BOUTON_DOCK}>
              <Images size={18} strokeWidth={1.75} aria-hidden />
            </button>
            <button type="button" onClick={ouvrirMemo} aria-label={memoProcessing ? "Mémo vocal (un mémo est en cours de transcription)" : "Mémo vocal"} title="Mémo vocal" className={BOUTON_DOCK}>
              <Mic size={18} strokeWidth={1.75} aria-hidden />
              {memoProcessing && <Loader2 size={42} strokeWidth={1} className="absolute inset-0 m-auto animate-spin text-[var(--text-secondary)]" aria-hidden />}
            </button>
          </>
        }
        photo={{
          onPointerDown: onFabPointerDown,
          onPointerUp: desarmer,
          onPointerLeave: desarmer,
          onPointerCancel: desarmer,
          onClick: onFabClick,
          "aria-label": "Ouvrir l'appareil photo de la visite (appui long : mémo vocal)",
          title: "Photographier (appui long : mémo vocal)",
        }}
      />

      {(message || info) && !memoOpen && !appareilOuvert && (
        <div className="fixed inset-x-4 z-[65] md:left-auto md:right-6 md:w-80 bottom-[calc(8.5rem+env(safe-area-inset-bottom))] md:bottom-[calc(5rem+env(safe-area-inset-bottom))]">
          <div
            role={message ? "alert" : "status"}
            className={cn(
              "rounded-xl bg-[var(--bg-elevated)] border pl-3.5 pr-1 py-1 text-[13px] leading-snug shadow-xl flex items-center gap-1",
              message ? "border-red-500/40 text-red-300" : "border-[var(--border-default)] text-[var(--text-primary)]",
            )}
          >
            <span className="flex-1 py-1.5">{message ?? info}</span>
            <button onClick={() => { if (message) { setError(null); bg?.clearError(); } else setInfo(null); }} aria-label="Fermer le message" className="w-11 h-11 flex-shrink-0 flex items-center justify-center text-[var(--text-secondary)]"><X size={15} strokeWidth={2} /></button>
          </div>
        </div>
      )}

      {/* Toujours monté : une photo refusée par le stockage du téléphone doit
          rester signalée même appareil refermé. */}
      <AppareilVisite open={appareilOuvert} onClose={() => { setAppareilOuvert(false); montrerNouvelle(avantRef.current); }} cible={{ visitId }} titre={visitTitle} />

      <VoiceMemoRecorder
        // Traitement de fond : la feuille se ferme dès « Terminer », le mémo
        // est transcrit + envoyé en tâche de fond (voir BackgroundMemoProvider).
        onRecorded={bg?.processMemo}
        // Repli aperçu si (improbablement) hors provider.
        uploadUrl={`/api/visits/${visitId}/audio`}
        offlineQueue={{ visitId }}
        open={memoOpen}
        onClose={() => setMemoOpen(false)}
        onCreated={() => router.refresh()}
        onInfo={setInfo}
      />

      {activeVideo && (
        <VideoTrimModal
          file={activeVideo}
          onCancel={() => setVideoQueue((prev) => prev.slice(1))}
          onConverted={(gifFile) => {
            setVideoQueue((prev) => prev.slice(1));
            // File « photo » et non `ajouterCapture` : le recadrage aplatirait
            // l'animation à sa première image.
            enqueueCapture({ kind: "photo", visitId, blob: gifFile, filename: gifFile.name, title: visitTitle?.trim() || undefined })
              .then(() => setInfo("GIF ajouté au carnet."), (err) => setError(err instanceof Error ? err.message : "GIF non enregistré."));
          }}
        />
      )}
    </>
  );
}
