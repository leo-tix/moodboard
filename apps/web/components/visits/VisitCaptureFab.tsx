"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import { Image as ImageIcon, Mic, Camera, X, Plus } from "lucide-react";
import { cn } from "@/lib/utils";
import { compressImageForUpload } from "@/lib/image/clientResize";
import { enqueueCapture, OUTBOX_SYNCED_EVENT } from "@/lib/offline/outbox";
import { fetchAvecDelai } from "@/lib/offline/http";
import { serverReachable } from "@/lib/offline/useServerReachable";
import { VideoTrimModal } from "@/components/upload/VideoTrimModal";
import { notifyVisitTilesDirty } from "@/lib/visits/events";
import { VoiceMemoRecorder } from "@/components/visits/VoiceMemoRecorder";
import { useBackgroundMemo } from "@/components/visits/BackgroundMemoProvider";

const LONG_PRESS_MS = 450;

// FAB de capture "friction zéro" (Phase 1 mobile du plan Assistant de Visite) :
// - **Tap** → ouvre un petit menu à 3 choix (galerie / micro / appareil
//   photo) — zoning UI du 2026-07-13, remplace l'ancien tap = appareil
//   photo direct.
// - **Appui long** → INCHANGÉ, raccourci direct vers le mémo vocal (ne passe
//   pas par le menu) : ouvre VoiceMemoRecorder (waveform + transcription en
//   direct + repli local + file hors ligne — composant partagé avec TOUS
//   les autres points d'entrée audio du carnet, voir VoiceMemoRecorder.tsx).
export function VisitCaptureFab({ visitId, visitTitle }: { visitId: string; visitTitle?: string }) {
  const router = useRouter();
  // Pipeline de fond (transcription + timings + upload) — le mémo se traite tout
  // seul après « Terminer », le FAB affiche un spinner tant que ça tourne.
  const bg = useBackgroundMemo();
  const memoProcessing = (bg?.activeCount ?? 0) > 0;
  // Deux inputs distincts : la galerie (pas de `capture`, l'utilisateur
  // choisit des photos existantes) et l'appareil photo (`capture="environment"`,
  // force la prise de vue) — même pipeline d'upload derrière les deux.
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  // COMPTEUR, pas un booléen : plusieurs photos peuvent être en vol en même
  // temps, puisque la capture n'attend plus la fin de l'envoi. `uploadingPhoto`
  // ne sert donc plus à BLOQUER le bouton — seulement à afficher l'activité.
  const [enVol, setEnVol] = useState(0);
  const [actionMenuOpen, setActionMenuOpen] = useState(false);
  const actionMenuRef = useRef<HTMLDivElement>(null);
  const fabButtonRef = useRef<HTMLButtonElement>(null);
  const [memoOpen, setMemoOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Message neutre (capture mise en file hors ligne) — distinct de `error`.
  const [info, setInfo] = useState<string | null>(null);
  // Vidéos en attente de recadrage/conversion (galerie uniquement, voir
  // handlePhotoFiles) — une à la fois dans la modale, converties en GIF
  // puis réinjectées dans le pipeline photo classique (retour utilisateur
  // 2026-10-16 : "permettre en visite d'uploader une vidéo aussi").
  const [videoQueue, setVideoQueue] = useState<File[]>([]);
  const activeVideo = videoQueue[0] ?? null;

  const longPressTimer = useRef<number | null>(null);
  const longPressFired = useRef(false);

  useEffect(() => () => {
    if (longPressTimer.current) window.clearTimeout(longPressTimer.current);
  }, []);

  // Ferme le menu d'actions au clic/tap en dehors (le bouton FAB lui-même
  // gère son propre toggle via onFabPointerUp, exclu ici pour ne pas
  // rouvrir immédiatement ce qu'il vient de fermer).
  useEffect(() => {
    if (!actionMenuOpen) return;
    const handler = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node;
      const insideMenu = actionMenuRef.current?.contains(target);
      const onFabButton = fabButtonRef.current?.contains(target);
      if (!insideMenu && !onFabButton) setActionMenuOpen(false);
    };
    document.addEventListener("mousedown", handler);
    document.addEventListener("touchstart", handler);
    return () => {
      document.removeEventListener("mousedown", handler);
      document.removeEventListener("touchstart", handler);
    };
  }, [actionMenuOpen]);

  // Une capture rejouée depuis la file hors ligne vient d'atterrir côté serveur
  // → rafraîchir le carnet pour la faire apparaître (offline-first Phase 4).
  // Même repli que plus bas (notifyVisitTilesDirty) : router.refresh() seul
  // peut rejouer un payload RSC mis en cache jusqu'à 30s.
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

  // Auto-effacement du message neutre "en attente de connexion".
  useEffect(() => {
    if (!info) return;
    const t = window.setTimeout(() => setInfo(null), 4000);
    return () => window.clearTimeout(t);
  }, [info]);

  // Le RATTACHEMENT est sérialisé, alors même que les envois sont parallèles :
  // le serveur calcule `nextBlockOrder` au moment du PATCH, et deux appels
  // concurrents en tireraient le même rang. Les photos ne seraient pas perdues
  // (chaque ligne est écrite indépendamment) mais leur ordre dans le carnet
  // deviendrait arbitraire. Une simple chaîne de promesses suffit.
  const chaineRattachement = useRef<Promise<unknown>>(Promise.resolve());
  const enSerie = <T,>(fn: () => Promise<T>): Promise<T> => {
    const suivant = chaineRattachement.current.then(fn, fn);
    chaineRattachement.current = suivant.catch(() => {});
    return suivant;
  };

  // ── Photo (tap) ──
  //
  // NE BLOQUE PAS la capture suivante. En visite on mitraille : attendre
  // l'aller-retour réseau entre deux photos faisait rater l'instant, surtout en
  // wifi de musée. On lit la sélection, on libère l'input aussitôt, et l'envoi
  // continue en arrière-plan (retour utilisateur 2026-08-05).
  const handlePhotoFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const liste = Array.from(files);
    // Libéré TOUT DE SUITE : sans ça, reprendre la même photo ne déclencherait
    // aucun `change`, et l'appareil resterait bloqué sur le cliché précédent.
    if (galleryInputRef.current) galleryInputRef.current.value = "";
    if (cameraInputRef.current) cameraInputRef.current.value = "";

    const videos = liste.filter((f) => f.type.startsWith("video/"));
    const photos = liste.filter((f) => !f.type.startsWith("video/"));
    if (photos.length) void traiterPhotos(photos);
    if (videos.length) {
      // La conversion appelle le service VPS en direct : pas de file
      // hors-ligne possible pour une vidéo (contrairement aux photos).
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        setInfo("Connexion requise pour convertir une vidéo en GIF — réessaie une fois en ligne.");
      } else {
        setVideoQueue((prev) => [...prev, ...videos]);
      }
    }
  };

  const traiterPhotos = async (liste: File[]) => {
    setEnVol((n) => n + liste.length);
    setError(null);
    const titre = visitTitle?.trim() || undefined;
    // Sonde EFFECTIVE une seule fois pour le lot (≤ 3 s) : sur un wifi captif,
    // `navigator.onLine` dit « en ligne » et chaque photo attendait le délai
    // maximal de sa requête avant de partir en file (audit 2026-12-08).
    const offline = !(await serverReachable());
    const ids: string[] = [];
    // Motifs de REFUS renvoyés par le serveur (format, quota…), à afficher tels
    // quels. Auparavant un `catch` unique confondait refus serveur et incident
    // réseau : le motif exact était perdu, l'utilisateur voyait « réseau
    // instable », et la photo partait dans la file de rejeu où elle échouait
    // indéfiniment pour la même raison (retour utilisateur 2026-08-05).
    const rejected: string[] = [];
    let enFile = 0;
    let restant = liste.length;
    try {
      // UNE PHOTO À LA FOIS, de la compression à l'envoi. Compresser tout le
      // lot en parallèle (Promise.all) décodait N photos de 12 Mpx en même
      // temps : sur iPhone, au-delà de quelques photos, Safari tuait l'onglet
      // faute de mémoire — et le lot entier était perdu (audit 2026-12-08).
      for (const [i, f] of liste.entries()) {
        // Une photo caméra brute dépasse souvent la limite serveur (10 Mo) —
        // compression/ré-encodage local AVANT tout (aussi bien pour l'envoi
        // direct que pour la mise en file, où l'on stocke le blob compressé).
        const uploadFile = await compressImageForUpload(f);
        const mettreEnFile = () => enqueueCapture({
          kind: "photo",
          visitId,
          blob: uploadFile,
          filename: `photo-${Date.now()}-${i}.jpg`,
          title: titre,
        });

        // Hors ligne : mettre en file, ne rien perdre. Le rejeu se fera au
        // retour du réseau (voir lib/offline/outbox.ts).
        if (offline) {
          await mettreEnFile();
          enFile++;
          restant--;
          setEnVol((n) => Math.max(0, n - 1));
          continue;
        }

        let res: Response;
        try {
          const fd = new FormData();
          fd.append("file", uploadFile);
          // Titre par défaut = nom de la visite (demande utilisateur 2026-07-19).
          if (titre) fd.append("title", titre);
          res = await fetchAvecDelai("/api/upload/image", { method: "POST", body: fd });
        } catch {
          // Pas de réponse du tout = incident RÉSEAU : le rejeu a du sens.
          await mettreEnFile();
          enFile++;
          restant--;
          setEnVol((n) => Math.max(0, n - 1));
          continue;
        }
        const data = (await res.json().catch(() => ({}))) as { inspirationId?: string; error?: string };
        restant--;
        setEnVol((n) => Math.max(0, n - 1));
        // ⚠ l'API renvoie `inspirationId`, pas `id` — lire le mauvais champ
        // affichait "Échec de l'upload" alors que l'image était bien créée
        // (retrouvée en triage), et le rattachement ne partait jamais.
        if (res.ok && data.inspirationId) { ids.push(data.inspirationId); continue; }
        // Le serveur a RÉPONDU un refus : le rejeu échouerait à l'identique, on
        // ne met donc pas en file et on remonte le motif exact.
        rejected.push(data.error || `Échec de l'envoi (erreur ${res.status}).`);
      }
    } catch (err) {
      // Échec LOCAL (compression impossible, stockage plein pour la file) :
      // le dire — sinon la photo semblait prise alors qu'elle n'existe nulle
      // part.
      rejected.push(err instanceof Error ? err.message : "Photo non enregistrée.");
    } finally {
      setEnVol((n) => Math.max(0, n - restant));
    }

    if (enFile > 0) {
      setInfo(
        offline
          ? `${enFile} photo${enFile > 1 ? "s" : ""} en attente de connexion — envoi automatique au retour du réseau.`
          : "Réseau instable — photo mise en file, envoi automatique dès que possible.",
      );
    }
    if (rejected.length > 0) {
      const uniques = Array.from(new Set(rejected));
      setError(
        rejected.length === 1
          ? uniques[0]
          : `${rejected.length} photos refusées — ${uniques.join(" · ")}`
      );
    }
    if (ids.length === 0) return;

    // L'image est déjà créée (visible en triage) à ce stade — sans vérifier
    // cette réponse, un échec réseau (fréquent en wifi musée) laissait
    // l'image orpheline : uploadée mais jamais rattachée à la visite,
    // invisible dans le carnet, seulement retrouvable en triage. Un essai de
    // secours avant de passer la main à la file.
    const attach = () =>
      fetchAvecDelai(`/api/visits/${visitId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ addInspirationIds: ids }),
      });
    let ok = false;
    for (let essai = 0; essai < 2 && !ok; essai++) {
      try {
        ok = (await enSerie(attach)).ok;
      } catch {
        // Le PATCH a LEVÉ (coupure) : auparavant il sortait du try/finally
        // sans catch — photo orpheline, sans le moindre message (audit
        // 2026-12-08).
      }
    }
    if (ok) {
      // `router.refresh()` peut rejouer un payload RSC mis en cache jusqu'à
      // 30s (staleTimes.dynamic) — la nouvelle tuile restait invisible malgré
      // un upload réussi (retour utilisateur 2026-10-16). L'événement
      // déclenche en plus une resynchronisation par `fetch` direct côté
      // VisitJournal, jamais soumis à ce cache.
      router.refresh();
      notifyVisitTilesDirty(visitId);
      return;
    }
    // Rattachement en FILE : seul lui sera rejoué (les images sont déjà
    // envoyées — pas de doublon), automatiquement au retour du réseau.
    try {
      await enqueueCapture({ kind: "attach", visitId, inspirationIds: ids });
      setInfo(
        `${ids.length > 1 ? "Photos envoyées" : "Photo envoyée"} — rattachement au carnet en attente, il se fera automatiquement.`,
      );
    } catch {
      setError(
        `${ids.length > 1 ? "Photos envoyées" : "Photo envoyée"} mais pas rattachée à la visite — elle${ids.length > 1 ? "s restent" : " reste"} disponible${ids.length > 1 ? "s" : ""} en triage.`
      );
    }
  };

  // ── Mémo vocal (appui long ou bouton micro du menu) ──
  // Repli (mode aperçu hors provider) : le mémo vient d'être créé côté serveur.
  const handleMemoCreated = () => {
    router.refresh();
  };

  // ── Gestion tap vs appui long sur le FAB ──
  // Tap → ouvre/ferme le petit menu (galerie/micro/appareil photo). Appui
  // long → INCHANGÉ, raccourci direct vers le mémo vocal, ne passe jamais
  // par le menu (démarre avant même que le tap n'ait eu la chance de
  // s'exécuter, via longPressFired).
  const onFabPointerDown = () => {
    longPressFired.current = false;
    longPressTimer.current = window.setTimeout(() => {
      longPressFired.current = true;
      navigator.vibrate?.(15);
      setActionMenuOpen(false);
      setMemoOpen(true);
    }, LONG_PRESS_MS);
  };
  const onFabPointerUp = () => {
    if (longPressTimer.current) window.clearTimeout(longPressTimer.current);
    if (!longPressFired.current && !memoOpen) {
      setActionMenuOpen((v) => !v);
    }
  };
  const onFabPointerLeave = () => {
    if (longPressTimer.current) window.clearTimeout(longPressTimer.current);
  };
  // CLAVIER : Entrée / Espace déclenchent un `click` sans aucun événement
  // pointer — le FAB, piloté uniquement par pointerdown/up, ne réagissait
  // donc pas (audit 2026-12-08). Un clic clavier a `detail === 0` ; les clics
  // souris/tactiles (detail ≥ 1) restent gérés par onFabPointerUp.
  const onFabClick = (e: React.MouseEvent) => {
    if (e.detail !== 0 || memoOpen) return;
    setActionMenuOpen((v) => !v);
  };

  // ── Actions du menu (galerie / micro / appareil photo) ──
  const openGallery = () => { setActionMenuOpen(false); galleryInputRef.current?.click(); };
  const openCamera = () => { setActionMenuOpen(false); cameraInputRef.current?.click(); };
  const openMicFromMenu = () => { setActionMenuOpen(false); setMemoOpen(true); };

  return (
    <>
      {/* Galerie : pas de `capture`, l'utilisateur choisit des photos (ou une
          courte vidéo, convertie en GIF) déjà existantes sur son appareil. */}
      <input
        ref={galleryInputRef}
        type="file"
        accept="image/*,video/mp4,video/quicktime,video/webm,video/x-m4v"
        multiple
        className="hidden"
        onChange={(e) => handlePhotoFiles(e.target.files)}
      />
      {/* Appareil photo : `capture` force la prise de vue native. */}
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        multiple
        className="hidden"
        onChange={(e) => handlePhotoFiles(e.target.files)}
      />

      {/* Menu d'actions (galerie / micro / appareil photo) — ouvert par un
          simple tap sur le FAB, zoning UI du 2026-07-13. L'appui long reste
          un raccourci direct vers le mémo vocal, sans jamais passer par ce
          menu (voir onFabPointerDown). */}
      <AnimatePresence>
        {actionMenuOpen && (
          <motion.div
            ref={actionMenuRef}
            initial={{ opacity: 0, y: 8, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.95 }}
            transition={{ type: "tween", duration: 0.15, ease: [0.2, 0, 0, 1] }}
            className="fixed left-1/2 -translate-x-1/2 z-[66] bottom-[calc(8.75rem+env(safe-area-inset-bottom))] md:bottom-[calc(10.25rem+env(safe-area-inset-bottom))] flex flex-col items-center gap-2.5"
          >
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={openGallery}
                title="Choisir dans la galerie"
                className="w-12 h-12 rounded-full flex items-center justify-center bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-xl text-[var(--text-primary)] active:scale-95 transition-transform"
              >
                <ImageIcon size={20} strokeWidth={1.75} />
              </button>
              <button
                type="button"
                onClick={openMicFromMenu}
                title="Mémo vocal"
                className="w-12 h-12 rounded-full flex items-center justify-center bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-xl text-[var(--text-primary)] active:scale-95 transition-transform"
              >
                <Mic size={20} strokeWidth={1.75} />
              </button>
              <button
                type="button"
                onClick={openCamera}
                title="Prendre une photo"
                className="w-12 h-12 rounded-full flex items-center justify-center bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-xl text-[var(--text-primary)] active:scale-95 transition-transform"
              >
                <Camera size={20} strokeWidth={1.75} />
              </button>
            </div>
            <button
              type="button"
              onClick={() => setActionMenuOpen(false)}
              title="Fermer"
              className="w-9 h-9 rounded-full flex items-center justify-center bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-xl text-[var(--text-tertiary)] hover:text-[var(--text-primary)] active:scale-95 transition-transform"
            >
              <X size={16} strokeWidth={2} />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* FAB — au-dessus de la BottomNav mobile (h-14) + safe area */}
      <button
        ref={fabButtonRef}
        type="button"
        onPointerDown={onFabPointerDown}
        onPointerUp={onFabPointerUp}
        onPointerLeave={onFabPointerLeave}
        // iOS peut interrompre la séquence pointer (gesture système) — sans
        // ça le timer d'appui long resterait armé et déclencherait un mémo
        // fantôme après coup.
        onPointerCancel={onFabPointerLeave}
        onClick={onFabClick}
        aria-haspopup="menu"
        aria-expanded={actionMenuOpen}
        aria-label={memoProcessing ? "Traitement du mémo en cours" : "Ajouter une capture (appui long : mémo vocal)"}
        onContextMenu={(e) => e.preventDefault()}
        className={cn(
          "fixed left-1/2 -translate-x-1/2 z-[65] w-14 h-14 rounded-full flex items-center justify-center",
          // Mobile : au-dessus de la BottomNav (h-14) + safe area ; desktop : bas-centre
          // (safe area aussi sur desktop/iPad : la barre d'accueil d'un iPad
          // en paysage passe sous un `bottom-6` nu — audit 2026-12-08)
          "bottom-[calc(4.5rem+env(safe-area-inset-bottom))] md:bottom-[calc(1.5rem+env(safe-area-inset-bottom))]",
          "bg-[var(--text-primary)] text-[var(--bg-base)] shadow-2xl shadow-black/50",
          "active:scale-95 transition-transform select-none touch-none",
          memoProcessing && "opacity-70 pointer-events-none"
        )}
        style={{ WebkitTouchCallout: "none" }}
        title={memoProcessing ? "Traitement du mémo en cours…" : "Ajouter (appui long : mémo vocal)"}
      >
        {/* Le « + » RESTE affiché pendant les envois : le bouton est utilisable,
            un spinner à sa place laisserait croire le contraire. L'activité se
            lit sur la pastille, qui compte les photos encore en vol. */}
        {memoProcessing ? (
          <span className="w-5 h-5 border-2 border-[var(--bg-base)] border-t-transparent rounded-full animate-spin" />
        ) : (
          <Plus size={24} strokeWidth={2} />
        )}
        {enVol > 0 && !memoProcessing && (
          <span
            className="absolute -top-1 -right-1 min-w-[1.15rem] h-[1.15rem] px-1 rounded-full bg-[var(--bg-base)] text-[var(--text-primary)] border border-[var(--text-primary)] text-[10px] font-medium flex items-center justify-center tabular-nums"
            title={`${enVol} photo${enVol > 1 ? "s" : ""} en cours d'envoi`}
          >
            {enVol}
          </span>
        )}
      </button>

      {/* Messages masqués tant que le menu du FAB est ouvert : ils occupent la
          même zone et le recouvraient à 375 px (audit 2026-12-08). */}
      {(error || bg?.error) && !memoOpen && !actionMenuOpen && (
        <div className="fixed inset-x-4 z-[65] md:left-auto md:right-6 md:w-72" style={{ bottom: "calc(11rem + env(safe-area-inset-bottom))" }}>
          <div className="rounded-lg bg-[var(--bg-elevated)] border border-red-500/30 px-3 py-2 text-xs text-red-400 shadow-xl flex items-start gap-2">
            <span className="flex-1">{error ?? bg?.error}</span>
            <button onClick={() => { setError(null); bg?.clearError(); }} aria-label="Fermer le message" className="text-[var(--text-tertiary)]"><X size={13} strokeWidth={2} /></button>
          </div>
        </div>
      )}

      {info && !memoOpen && !actionMenuOpen && (
        <div className="fixed inset-x-4 z-[65] md:left-auto md:right-6 md:w-72" style={{ bottom: "calc(11rem + env(safe-area-inset-bottom))" }}>
          <div className="rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-default)] px-3 py-2 text-xs text-[var(--text-secondary)] shadow-xl flex items-start gap-2">
            <span className="flex-1">{info}</span>
            <button onClick={() => setInfo(null)} aria-label="Fermer le message" className="text-[var(--text-tertiary)]"><X size={13} strokeWidth={2} /></button>
          </div>
        </div>
      )}

      <VoiceMemoRecorder
        // Traitement de fond : la feuille se ferme dès « Terminer », le mémo
        // est transcrit + uploadé en tâche de fond (voir BackgroundMemoProvider).
        onRecorded={bg?.processMemo}
        // Repli aperçu si (improbablement) hors provider.
        uploadUrl={`/api/visits/${visitId}/audio`}
        offlineQueue={{ visitId }}
        open={memoOpen}
        onClose={() => setMemoOpen(false)}
        onCreated={handleMemoCreated}
        onInfo={setInfo}
      />

      {activeVideo && (
        <VideoTrimModal
          file={activeVideo}
          onCancel={() => setVideoQueue((prev) => prev.slice(1))}
          onConverted={(gifFile) => {
            setVideoQueue((prev) => prev.slice(1));
            void traiterPhotos([gifFile]);
          }}
        />
      )}
    </>
  );
}
