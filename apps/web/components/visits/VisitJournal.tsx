"use client";

import { useEffect, useRef, useState } from "react";
import { BookOpen, Pencil, TriangleAlert, Undo2, X } from "lucide-react";
import { useSortableGrid } from "@/hooks/useSortableGrid";
import { BentoGrid } from "@/components/visits/bento/BentoGrid";
import { SectionNav } from "@/components/visits/bento/SectionNav";
import { TileSettingsModal, type CartelFormValues, type TicketFormValues } from "@/components/visits/bento/TileSettingsModal";
import { BlockTypeModal } from "@/components/visits/BlockTypeModal";
import { SketchPad } from "@/components/visits/bento/SketchPad";
import { VoiceMemoRecorder, type CreatedAudioBlock } from "@/components/visits/VoiceMemoRecorder";
import { useBackgroundMemo } from "@/components/visits/BackgroundMemoProvider";
import { JournalAuthorProvider } from "@/components/visits/JournalAuthorContext";
import { DEFAULT_SPAN, isAutoHeight, isFicheContent, isNoteType, tileKey, type TileWidth } from "@/lib/visits/bentoSpans";
import type { BentoTile } from "@/lib/visits/bentoTypes";
import { VISIT_TILES_DIRTY_EVENT } from "@/lib/visits/events";

// ── Carnet de visite — grille modulaire façon Bento.me ──────────────────────
// Blocs texte : largeur choisie, hauteur automatique (paliers de grille),
// édition inline (desktop) ou pop-up central (mobile). Médias : 4 formats
// uniformes. Format via icônes au survol (desktop) / pop-up central (mobile).

interface VisitJournalProps {
  visitId: string;
  initialTiles: BentoTile[];
  authorName?: string | null;
  authorImage?: string | null;
  /** Infos de la visite — servent à pré-remplir certains modules (billet). */
  visitPlace?: string;
  visitExhibition?: string | null;
  visitDate?: string; // ISO
}

const isEmptyHtml = (html: string) => !html.replace(/<[^>]*>/g, "").trim();

// Limite serveur du contenu d'un bloc texte (HTML compris) — cf.
// app/api/visits/[id]/notes/[noteId]/route.ts. Au-delà, le PATCH était rejeté
// (400) sans que l'utilisateur sache pourquoi (audit 2026-12-08).
const NOTE_MAX_CHARS = 20000;
const NOTE_TOO_LONG_MSG =
  "Ce bloc de texte dépasse la limite de 20 000 caractères (mise en forme comprise) : raccourcissez-le ou répartissez-le sur plusieurs blocs.";
const SAVE_FAILED_MSG = "Modification non enregistrée. Vérifiez votre connexion, puis réessayez.";
// Délai pendant lequel une suppression reste annulable (toast « Annuler »).
const UNDO_DELAY_MS = 6000;
// Titre de séparateur : même borne que le serveur (layout/route.ts).
const SEPARATOR_MAX_CHARS = 120;

// Message serveur exploitable (`{ error: "…" }`), sinon null. Les messages
// génériques d'autorisation ne disent rien d'utile à l'utilisateur.
async function serverMessage(res: Response): Promise<string | null> {
  const data = (await res.json().catch(() => null)) as { error?: unknown } | null;
  const msg = typeof data?.error === "string" ? data.error : null;
  return msg && msg !== "Introuvable" && msg !== "Non autorisé" ? msg : null;
}

// Suppression différée (annulable) : la tuile a déjà quitté la grille, le
// DELETE serveur part à l'expiration du délai.
// File de sauvegarde d'une note (cf. persistText).
type NoteWaiter = { resolve: () => void; reject: (e: unknown) => void };
interface NoteQueue {
  running: boolean;
  pending: { value: string; waiters: NoteWaiter[] } | null;
}

interface PendingDelete {
  key: string;
  tile: BentoTile;
  /** Position d'origine — l'annulation la remet au même endroit. */
  index: number;
  timer: number;
}

export function VisitJournal({ visitId, initialTiles, authorName, authorImage, visitPlace, visitExhibition, visitDate }: VisitJournalProps) {
  const [tiles, setTiles] = useState<BentoTile[]>(initialTiles);
  const tilesRef = useRef(tiles);
  tilesRef.current = tiles;

  const [settingsKey, setSettingsKey] = useState<string | null>(null);
  const [editingContentKey, setEditingContentKey] = useState<string | null>(null);
  const settingsTile = tiles.find((t) => tileKey(t) === settingsKey) ?? null;
  const [pickerOpen, setPickerOpen] = useState(false);
  const [voiceMemoOpen, setVoiceMemoOpen] = useState(false);
  const bg = useBackgroundMemo();
  const [sketchPadOpen, setSketchPadOpen] = useState(false);
  const [sketchReplaceId, setSketchReplaceId] = useState<string | null>(null);
  const [sketchSaving, setSketchSaving] = useState(false);
  // Message d'échec de sauvegarde (bandeau discret) — cf. persistModule.
  const [saveError, setSaveError] = useState<string | null>(null);
  // Échec quelconque → bandeau. Plus AUCUN échec silencieux dans le carnet
  // (audit 2026-12-08) : création, enregistrement, envoi de photo, suppression.
  const reportError = (e: unknown, fallback = SAVE_FAILED_MSG) =>
    setSaveError(e instanceof Error && e.message ? e.message : fallback);
  // Suppressions en attente (toast « Tuile supprimée · Annuler »).
  const pendingDeletesRef = useRef<PendingDelete[]>([]);
  const [pendingDeletes, setPendingDeletes] = useState<PendingDelete[]>([]);
  // Séparateur tout juste créé : fermé sans titre, il est retiré (cf. closeSettings).
  const freshSeparatorIdRef = useRef<string | null>(null);
  // Mode LECTURE : parcourir le carnet sans pouvoir le modifier (bascule ci-dessous).
  const [readOnly, setReadOnly] = useState(false);

  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639px)");
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  // Clés des tuiles dont le CONTENU a été édité localement (cf. patchTileContent).
  const dirtyKeysRef = useRef<Set<string>>(new Set());

  // ── Synchronisation serveur → local ────────────────────────────────────────
  // `initialTiles` est ré-alloué à CHAQUE rendu serveur : router.refresh() après
  // ajout de photo/mémo, mais aussi retour depuis la visionneuse — et là le
  // routeur rejoue un payload mis en cache AVANT les modifications (staleTimes).
  // L'ancienne version écrasait l'état local avec ce payload PUIS le
  // re-persistait : les modifications étaient perdues à l'écran, puis effacées
  // en base à l'édition suivante (retour utilisateur 2026-08-05).
  //
  // Désormais : FUSION additive, l'utilisateur est la source de vérité.
  //  • l'ORDRE local est conservé (c'est lui que l'utilisateur manipule) ;
  //  • le CONTENU local est conservé pour les tuiles éditées localement, sinon
  //    on adopte celui du serveur (transcription de mémo, co-édition…) ;
  //  • les tuiles nouvelles côté serveur (photo ajoutée) sont ajoutées à la fin ;
  //  • les tuiles supprimées côté serveur disparaissent.
  // Et surtout : cet effet ne persiste PLUS JAMAIS un état venu du serveur.
  // Fusion additive réutilisable (voir commentaire ci-dessus) — factorisée pour
  // être appelée aussi bien par l'effet de synchro `initialTiles` que par un
  // refetch direct (voir `refetchTiles`), qui lui N'EST PAS soumis au cache du
  // routeur Next.js.
  const mergeServerTiles = (serverTiles: BentoTile[]) => {
    const serverByKey = new Map(serverTiles.map((t) => [tileKey(t), t] as const));
    const localKeys = new Set(tilesRef.current.map(tileKey));
    // Une tuile en cours de suppression (toast « Annuler ») existe encore en
    // base : sans ce filtre, un refetch la ferait réapparaître en fin de grille
    // (filet « contenu absent du layout » de journalItems.ts).
    for (const p of pendingDeletesRef.current) localKeys.add(p.key);

    const kept = tilesRef.current
      .filter((t) => serverByKey.has(tileKey(t)))
      .map((t) => {
        const k = tileKey(t);
        if (dirtyKeysRef.current.has(k)) return t; // édité localement → intouchable
        const srv = serverByKey.get(k)!;
        // Contenu serveur adopté, mais on garde la disposition locale (w/h/flags).
        return { ...t, content: srv.content } as BentoTile;
      });
    const added = serverTiles.filter((t) => !localKeys.has(tileKey(t)));
    const merged = [...kept, ...added];

    // Rien de neuf (cas le plus fréquent) → on ne touche à rien, ce qui évite
    // aussi toute boucle de rendu.
    const sameShape =
      merged.length === tilesRef.current.length &&
      merged.every((t, i) => t === tilesRef.current[i]);
    if (sameShape) return;

    tilesRef.current = merged;
    setTiles(merged);
  };

  const isFirstSync = useRef(true);
  useEffect(() => {
    if (isFirstSync.current) {
      isFirstSync.current = false; // l'état initial vient déjà de useState(initialTiles)
      return;
    }
    mergeServerTiles(initialTiles);
  }, [initialTiles]);

  // Un ajout depuis le FAB de capture (photo ou vidéo→GIF) appelle déjà
  // router.refresh(), mais celui-ci peut rejouer un payload RSC mis en cache
  // jusqu'à 30s (staleTimes.dynamic, voir next.config.ts) — la tuile restait
  // alors invisible malgré un upload réussi (retour utilisateur 2026-10-16).
  // Un `fetch` client ordinaire, lui, n'est JAMAIS soumis à ce cache : on
  // l'utilise ici pour une resynchronisation immédiate et fiable.
  useEffect(() => {
    const onDirty = (e: Event) => {
      const detail = (e as CustomEvent<{ visitId: string }>).detail;
      if (detail?.visitId !== visitId) return;
      fetch(`/api/visits/${visitId}/tiles`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { tiles?: BentoTile[] } | null) => { if (data?.tiles) mergeServerTiles(data.tiles); })
        .catch(() => {});
    };
    window.addEventListener(VISIT_TILES_DIRTY_EVENT, onDirty);
    return () => window.removeEventListener(VISIT_TILES_DIRTY_EVENT, onDirty);
  }, [visitId]);

  // Envoi brut d'un layout. `keepalive` : la requête survit au démontage /
  // changement de page — sans ça, un réordonnancement suivi d'un clic immédiat
  // sur une image pouvait être annulé en vol (retour utilisateur 2026-08-05).
  const sendLayout = (list: BentoTile[]) =>
    fetch(`/api/visits/${visitId}/layout`, {
      method: "PATCH",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        layout: list.map((t) => ({
          type: t.type, id: t.id, w: t.w, h: t.h,
          ...(t.showTitle ? { showTitle: true } : {}),
          ...(t.hideImage ? { hideImage: true } : {}),
          ...(t.hideInfo ? { hideInfo: true } : {}),
          ...(t.hideParagraph ? { hideParagraph: true } : {}),
          // Tronqué ici aussi : le serveur REJETAIT tout le layout au-delà de
          // 120 caractères (il tronque désormais — audit 2026-12-08).
          ...(t.type === "separator"
            ? { label: (t.content.type === "separator" ? t.content.label : (t.label ?? "")).slice(0, SEPARATOR_MAX_CHARS) }
            : {}),
          ...(t.fitContain ? { fitContain: true } : {}),
        })),
      }),
    });

  // File SÉRIALISÉE « une requête en vol, la plus récente gagne » : chaque
  // PATCH remplace TOUT le layout, et deux PATCH concurrents peuvent arriver
  // dans le désordre — un état ancien arrivé en dernier écrasait le plus récent
  // (audit 2026-12-08). Pendant qu'une requête est en vol, on ne retient que le
  // DERNIER état demandé, envoyé dès la fin de la précédente.
  const layoutInFlightRef = useRef(false);
  const layoutQueuedRef = useRef<BentoTile[] | null>(null);
  const persistLayout = (list: BentoTile[]) => {
    if (layoutInFlightRef.current) { layoutQueuedRef.current = list; return; }
    layoutInFlightRef.current = true;
    sendLayout(list)
      .then((res) => { if (!res.ok) throw new Error(String(res.status)); })
      // Auparavant `.catch(() => {})` : un rejet laissait la grille entière
      // sans sauvegarde, en silence.
      .catch(() => setSaveError("La disposition du carnet n'a pas été enregistrée. Vérifiez votre connexion, puis réessayez."))
      .finally(() => {
        layoutInFlightRef.current = false;
        const queued = layoutQueuedRef.current;
        layoutQueuedRef.current = null;
        if (queued) persistLayout(queued);
      });
  };

  // Écriture d'un module du carnet (avis, checklist, frise, cartel, billet,
  // palette…). Auparavant chaque appel finissait par `.catch(() => {})` : un
  // rejet serveur (ex. cartel dépassant la limite de longueur) était invisible,
  // l'écran affichait le texte, et il disparaissait au rechargement. On vérifie
  // désormais la réponse et on PRÉVIENT l'utilisateur (retour 2026-08-05).
  const persistModule = (path: string, body: unknown) => {
    fetch(`/api/visits/${visitId}/${path}`, {
      method: "PATCH",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
      .then((res) => { if (!res.ok) throw new Error(String(res.status)); })
      .catch(() => setSaveError("Modification non enregistrée. Vérifiez votre connexion, puis réessayez."));
  };

  // `tilesRef` est la source de vérité SYNCHRONE du layout : chaque mutation de
  // disposition la met à jour AVANT le re-render React, pour que le drop, la
  // persistance et les mutations suivantes lisent toujours l'état final. Sans
  // ça, un drag/resize suivi de trop près par un autre (ou par le drop)
  // repartait de l'état d'avant → réordonnancement/redimensionnement perdus par
  // intermittence (retour utilisateur 2026-07-19).
  const commitLayout = (next: BentoTile[], persist = true) => {
    tilesRef.current = next;
    setTiles(next);
    if (persist) persistLayout(next);
  };

  const sortable = useSortableGrid({
    onReorder: (draggedKey, targetKey) => {
      const prev = tilesRef.current;
      const from = prev.findIndex((t) => tileKey(t) === draggedKey);
      const to = prev.findIndex((t) => tileKey(t) === targetKey);
      if (from === -1 || to === -1 || from === to) return;
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      // Réordonnancement en direct sans persister chaque étape — onDrop persiste
      // l'ordre FINAL une fois (tilesRef est déjà à jour de façon synchrone).
      commitLayout(next, false);
    },
    onDrop: () => persistLayout(tilesRef.current),
  });

  // Création d'un contenu : lève une Error au message LISIBLE en cas d'échec
  // (réseau, refus serveur) — auparavant `if (!res?.ok) return;`, le bouton
  // ne faisait simplement rien (audit 2026-12-08).
  const postCreate = async (path: string, body: unknown, failMsg?: string): Promise<Response> => {
    const res = await fetch(`/api/visits/${visitId}/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);
    if (!res) throw new Error("Serveur injoignable. Vérifiez votre connexion, puis réessayez.");
    if (res.status === 401) throw new Error("Session expirée : reconnectez-vous, puis réessayez.");
    if (!res.ok) throw new Error((await serverMessage(res)) ?? failMsg ?? "L'ajout a échoué. Réessayez dans un instant.");
    return res;
  };

  // ── Création ──────────────────────────────────────────────────────────────

  const addText = async () => {
    setPickerOpen(false);
    let created;
    try { created = await (await postCreate("notes", { content: "" })).json(); }
    catch (e) { reportError(e); return; }
    const span = DEFAULT_SPAN.note;
    const tile: BentoTile = { type: "note", id: created.id, w: span.w, h: span.h, content: { type: "note", id: created.id, content: "" } };
    const next = [...tilesRef.current, tile];
    commitLayout(next);
    // Édition immédiate : inline sur desktop, pop-up central sur mobile.
    if (isMobile) setSettingsKey(tileKey(tile));
    else setEditingContentKey(tileKey(tile));
  };

  const handleAudioCreated = (created: CreatedAudioBlock) => {
    setVoiceMemoOpen(false);
    const span = DEFAULT_SPAN.audio;
    const tile: BentoTile = {
      type: "audio",
      id: created.id,
      w: span.w,
      h: span.h,
      content: { type: "audio", id: created.id, storageKey: created.storageKey, durationSec: created.durationSec, transcript: created.transcript ?? null, wordTimings: created.wordTimings ?? null },
    };
    const next = [...tilesRef.current, tile];
    commitLayout(next);
  };

  // Lien / YouTube / carte / fiche wiki : la pop-up ne se ferme qu'APRÈS
  // succès ; un échec REJETTE et BlockTypeModal l'affiche inline, la saisie
  // restant intacte (audit 2026-12-08).
  const handleSelectEmbed = async (kind: "LINK" | "YOUTUBE", url: string) => {
    const created = await (await postCreate("embeds", { kind, url }, "Impossible d'ajouter ce lien. Vérifiez l'adresse, puis réessayez.")).json();
    const span = DEFAULT_SPAN.embed;
    const tile: BentoTile = {
      type: "embed",
      id: created.id,
      w: span.w,
      h: span.h,
      content: { type: "embed", id: created.id, kind: created.kind, url: created.url, title: created.title, description: created.description, image: created.image, siteName: created.siteName },
    };
    const next = [...tilesRef.current, tile];
    commitLayout(next);
    setPickerOpen(false);
  };

  const handleSelectArtist = async (payload: { title?: string; name?: string }) => {
    const c = await (await postCreate("artist", payload, "Page introuvable sur Wikipédia. Vérifie l'orthographe.")).json();
    const span = DEFAULT_SPAN.embed;
    const tile: BentoTile = {
      type: "embed", id: c.id, w: span.w, h: span.h,
      content: { type: "embed", id: c.id, kind: c.kind, url: c.url, title: c.title, description: c.description, image: c.image, siteName: c.siteName, data: c.data ?? null },
    };
    const next = [...tilesRef.current, tile];
    commitLayout(next);
    setPickerOpen(false);
  };

  const handleSelectMap = async (locationName: string, latitude: number, longitude: number) => {
    const created = await (await postCreate("map", { locationName, latitude, longitude })).json();
    const span = DEFAULT_SPAN.map;
    const tile: BentoTile = {
      type: "map",
      id: created.id,
      w: span.w,
      h: span.h,
      content: { type: "map", id: created.id, locationName: created.locationName, latitude: created.latitude, longitude: created.longitude },
    };
    const next = [...tilesRef.current, tile];
    commitLayout(next);
    setPickerOpen(false);
  };

  // Séparateur : pas de table dédiée — le texte vit dans le layout (tile.label).
  // Id généré côté client (unique dans le layout, pas de ligne en base).
  const addSeparator = () => {
    setPickerOpen(false);
    const id = crypto.randomUUID();
    const span = DEFAULT_SPAN.separator;
    const tile: BentoTile = {
      type: "separator", id, w: span.w, h: span.h, label: "",
      content: { type: "separator", id, label: "" },
    };
    commitLayout([...tilesRef.current, tile]);
    freshSeparatorIdRef.current = id;
    setSettingsKey(tileKey(tile)); // ouvre aussitôt pour saisir le titre
  };

  const saveSeparator = (id: string, rawLabel: string) => {
    const label = rawLabel.slice(0, SEPARATOR_MAX_CHARS);
    const next = tilesRef.current.map((t) =>
      t.id === id && t.type === "separator"
        ? { ...t, label, content: { ...t.content, label } as BentoTile["content"] }
        : t
    );
    commitLayout(next);
  };

  const addHighlight = async () => {
    setPickerOpen(false);
    let created;
    try { created = await (await postCreate("highlight", {})).json(); }
    catch (e) { reportError(e); return; }
    const span = DEFAULT_SPAN.highlight;
    const tile: BentoTile = {
      type: "highlight", id: created.id, w: span.w, h: span.h,
      content: { type: "highlight", id: created.id, title: created.title, rating: created.rating, note: created.note },
    };
    const next = [...tilesRef.current, tile];
    commitLayout(next);
    // Édition immédiate via le pop-up (pas d'édition inline pour ce module).
    setSettingsKey(tileKey(tile));
  };

  const addChecklist = async () => {
    setPickerOpen(false);
    let created;
    try { created = await (await postCreate("checklist", {})).json(); }
    catch (e) { reportError(e); return; }
    const span = DEFAULT_SPAN.checklist;
    const tile: BentoTile = {
      type: "checklist", id: created.id, w: span.w, h: span.h,
      content: { type: "checklist", id: created.id, title: created.title ?? null, items: [] },
    };
    const next = [...tilesRef.current, tile];
    commitLayout(next);
    setSettingsKey(tileKey(tile));
  };

  const addTimeline = async () => {
    setPickerOpen(false);
    let created;
    try { created = await (await postCreate("timeline", {})).json(); }
    catch (e) { reportError(e); return; }
    const span = DEFAULT_SPAN.timeline;
    const tile: BentoTile = {
      type: "timeline", id: created.id, w: span.w, h: span.h,
      content: { type: "timeline", id: created.id, title: created.title ?? null, events: [] },
    };
    const next = [...tilesRef.current, tile];
    commitLayout(next);
    setSettingsKey(tileKey(tile));
  };

  const addCartel = async () => {
    setPickerOpen(false);
    let c;
    try { c = await (await postCreate("cartel", {})).json(); }
    catch (e) { reportError(e); return; }
    const span = DEFAULT_SPAN.cartel;
    const tile: BentoTile = {
      type: "cartel", id: c.id, w: span.w, h: span.h,
      content: { type: "cartel", id: c.id, artworkTitle: c.artworkTitle, artist: c.artist, dateText: c.dateText, medium: c.medium, dimensions: c.dimensions, room: c.room, notes: c.notes, storageKey: c.storageKey, thumbnailKey: c.thumbnailKey, width: c.width, height: c.height },
    };
    const next = [...tilesRef.current, tile];
    commitLayout(next);
    setSettingsKey(tileKey(tile));
  };

  const addTicket = async () => {
    setPickerOpen(false);
    // Pré-remplissage depuis la visite : nom de l'expo (ou lieu à défaut), lieu,
    // et date formatée — l'utilisateur n'a plus qu'à compléter prix/tarif.
    const prefill = {
      eventName: (visitExhibition || visitPlace || "").trim(),
      place: (visitPlace ?? "").trim() || undefined,
      dateText: visitDate
        ? new Date(visitDate).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" })
        : undefined,
    };
    let c;
    try { c = await (await postCreate("ticket", prefill)).json(); }
    catch (e) { reportError(e); return; }
    const span = DEFAULT_SPAN.ticket;
    const tile: BentoTile = {
      type: "ticket", id: c.id, w: span.w, h: span.h,
      content: { type: "ticket", id: c.id, eventName: c.eventName, place: c.place, dateText: c.dateText, price: c.price, category: c.category, storageKey: c.storageKey, thumbnailKey: c.thumbnailKey, width: c.width, height: c.height },
    };
    const next = [...tilesRef.current, tile];
    commitLayout(next);
    setSettingsKey(tileKey(tile));
  };

  const addPalette = async () => {
    setPickerOpen(false);
    let c;
    try { c = await (await postCreate("palette", {})).json(); }
    catch (e) { reportError(e); return; }
    const span = DEFAULT_SPAN.palette;
    const tile: BentoTile = {
      type: "palette", id: c.id, w: span.w, h: span.h,
      content: { type: "palette", id: c.id, title: c.title ?? null, colors: [], sourceKey: c.sourceKey ?? null },
    };
    const next = [...tilesRef.current, tile];
    commitLayout(next);
    setSettingsKey(tileKey(tile));
  };

  const openSketchPad = () => { setPickerOpen(false); setSketchReplaceId(null); setSketchPadOpen(true); };

  const handleSketchSave = async (blob: Blob) => {
    setSketchSaving(true);
    const fd = new FormData();
    fd.append("file", new File([blob], "croquis.png", { type: "image/png" }));
    const url = sketchReplaceId
      ? `/api/visits/${visitId}/sketch/${sketchReplaceId}`
      : `/api/visits/${visitId}/sketch`;
    const res = await fetch(url, { method: "POST", body: fd }).catch(() => null);
    setSketchSaving(false);
    // Bandeau au lieu d'alert() ; le carnet de croquis reste ouvert pour réessayer.
    if (!res?.ok) { setSaveError("Le croquis n'a pas été enregistré. Vérifiez votre connexion, puis réessayez."); return; }
    const c = await res.json();
    if (sketchReplaceId) {
      patchTileContent(sketchReplaceId, { storageKey: c.storageKey, thumbnailKey: c.thumbnailKey, width: c.width, height: c.height });
    } else {
      const span = DEFAULT_SPAN.sketch;
      const tile: BentoTile = {
        type: "sketch", id: c.id, w: span.w, h: span.h,
        content: { type: "sketch", id: c.id, storageKey: c.storageKey, thumbnailKey: c.thumbnailKey, width: c.width, height: c.height },
      };
      // tilesRef (et non `tiles`, capturé AVANT l'envoi) : une modification
      // faite pendant l'upload était sinon écrasée (audit 2026-12-08).
      commitLayout([...tilesRef.current, tile]);
    }
    setSketchPadOpen(false);
    setSketchReplaceId(null);
  };

  const redrawSketch = (id: string) => { setSettingsKey(null); setSketchReplaceId(id); setSketchPadOpen(true); };

  // ── Suppression ───────────────────────────────────────────────────────────

  const DELETE_ROUTE: Record<Exclude<BentoTile["type"], "image" | "separator">, string> = {
    note: "notes",
    audio: "audio",
    embed: "embeds",
    map: "map",
    cartel: "cartel",
    palette: "palette",
    ticket: "ticket",
    sketch: "sketch",
    highlight: "highlight",
    checklist: "checklist",
    timeline: "timeline",
  };

  // Le séparateur n'a pas de table : sa suppression se limite au layout.
  const deleteUrl = (tile: BentoTile): string | null =>
    tile.type === "image"
      ? `/api/visits/${visitId}/inspirations/${tile.id}`
      : tile.type === "separator"
        ? null
        : `/api/visits/${visitId}/${DELETE_ROUTE[tile.type]}/${tile.id}`;

  // Remet une tuile à sa position d'origine (annulation, ou DELETE refusé).
  const restoreTile = (p: PendingDelete) => {
    if (tilesRef.current.some((t) => tileKey(t) === p.key)) return;
    const next = [...tilesRef.current];
    next.splice(Math.min(p.index, next.length), 0, p.tile);
    commitLayout(next);
  };

  const takePending = (key: string): PendingDelete | null => {
    const p = pendingDeletesRef.current.find((x) => x.key === key) ?? null;
    if (!p) return null;
    window.clearTimeout(p.timer);
    pendingDeletesRef.current = pendingDeletesRef.current.filter((x) => x.key !== key);
    setPendingDeletes(pendingDeletesRef.current);
    return p;
  };

  // DELETE serveur effectif (fin du délai, ou départ de la page). `keepalive`
  // pour survivre à la fermeture de l'onglet. Échec → la tuile revient.
  const executeDelete = (key: string) => {
    const p = takePending(key);
    if (!p) return;
    const url = deleteUrl(p.tile);
    if (!url) return;
    fetch(url, { method: "DELETE", keepalive: true })
      .then((res) => { if (!res.ok && res.status !== 404) throw new Error(String(res.status)); })
      .catch(() => {
        restoreTile(p);
        setSaveError("La suppression a échoué : la tuile a été remise en place. Réessayez.");
      });
  };
  // Le minuteur d'une suppression appelle la version À JOUR (closures fraîches).
  const executeDeleteRef = useRef(executeDelete);
  useEffect(() => { executeDeleteRef.current = executeDelete; });

  const undoDelete = (key: string) => {
    const p = takePending(key);
    if (p) restoreTile(p);
  };

  // Suppression ANNULABLE (audit 2026-12-08) : la tuile quitte la grille tout
  // de suite, mais le DELETE serveur est différé de quelques secondes avec un
  // toast « Annuler ». Une note vidée puis quittée passe aussi par ici.
  const handleDelete = (tile: BentoTile) => {
    const key = tileKey(tile);
    const index = tilesRef.current.findIndex((t) => tileKey(t) === key);
    if (index === -1) return;
    const original = tilesRef.current[index];
    commitLayout(tilesRef.current.filter((t) => tileKey(t) !== key));
    setSettingsKey((k) => (k === key ? null : k));
    setEditingContentKey((k) => (k === key ? null : k));
    const timer = window.setTimeout(() => executeDeleteRef.current(key), UNDO_DELAY_MS);
    pendingDeletesRef.current = [...pendingDeletesRef.current, { key, tile: original, index, timer }];
    setPendingDeletes(pendingDeletesRef.current);
  };

  // Fermeture des réglages : un séparateur tout juste créé et laissé SANS
  // titre est retiré (sans toast) — il restait une bande « Section » vide que
  // l'utilisateur n'avait pas voulue (audit 2026-12-08).
  const closeSettings = () => {
    const fresh = freshSeparatorIdRef.current;
    freshSeparatorIdRef.current = null;
    if (fresh) {
      const sep = tilesRef.current.find((t) => t.type === "separator" && t.id === fresh);
      if (sep && sep.content.type === "separator" && !sep.content.label.trim()) {
        commitLayout(tilesRef.current.filter((t) => t !== sep));
      }
    }
    setSettingsKey(null);
  };

  // ── Format & auto-hauteur ──────────────────────────────────────────────────

  const setFormat = (tile: BentoTile, w: TileWidth, h: 1 | 2) => {
    const next = tilesRef.current.map((t) =>
      // Auto-hauteur (texte/checklist/frise) : seule la largeur est réglable,
      // la hauteur reste automatique.
      tileKey(t) === tileKey(tile) ? { ...t, w, h: isAutoHeight(t.type) || isFicheContent(t.content) ? t.h : h } : t
    );
    commitLayout(next);
  };

  // Hauteur mesurée d'une tuile auto-hauteur. Deux garde-fous (audit
  // 2026-12-08) : rien en mode LECTURE (le rendu diffère, la mesure n'a pas à
  // réécrire le layout de l'auteur) ; et persistance REGROUPÉE (debounce) —
  // au chargement, chaque tuile mesurée déclenchait son propre PATCH.
  const autoRowsTimerRef = useRef<number | null>(null);
  const setAutoRows = (tile: BentoTile, rows: number) => {
    if (readOnly) return;
    const key = tileKey(tile);
    const cur = tilesRef.current.find((t) => tileKey(t) === key);
    if (!cur || cur.h === rows) return;
    commitLayout(tilesRef.current.map((t) => (tileKey(t) === key ? { ...t, h: rows } : t)), false);
    if (autoRowsTimerRef.current) window.clearTimeout(autoRowsTimerRef.current);
    autoRowsTimerRef.current = window.setTimeout(() => {
      autoRowsTimerRef.current = null;
      persistLayout(tilesRef.current);
    }, 700);
  };

  // ── Édition de texte ───────────────────────────────────────────────────────

  // Mise à jour de CONTENU (pas de layout) — on garde tilesRef synchrone quand
  // même pour qu'une mutation de disposition juste après lise le contenu à jour.
  const patchTileContent = (id: string, patch: Record<string, unknown>) => {
    const next = tilesRef.current.map((t) => {
      if (t.id !== id) return t;
      // Cette tuile porte désormais une édition LOCALE : un futur payload
      // serveur (potentiellement périmé) ne devra plus écraser son contenu.
      dirtyKeysRef.current.add(tileKey(t));
      return { ...t, content: { ...t.content, ...patch } } as BentoTile;
    });
    tilesRef.current = next;
    setTiles(next);
  };

  // Sauvegardes de note SÉRIALISÉES par note : une requête en vol à la fois,
  // la plus récente gagne. Auto-save, blur-save et flush pouvaient partir en
  // parallèle et arriver dans le désordre → un texte plus ancien écrasait le
  // dernier en base (audit 2026-12-08).
  const noteQueuesRef = useRef(new Map<string, NoteQueue>());
  const sendNote = (id: string, value: string) =>
    fetch(`/api/visits/${visitId}/notes/${id}`, {
      method: "PATCH",
      keepalive: true, // survit au démontage : flush de l'auto-save (NoteEditor)
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: value }),
    }).then((r) => { if (!r.ok) throw new Error(SAVE_FAILED_MSG); });
  const runNoteQueue = (id: string) => {
    const q = noteQueuesRef.current.get(id);
    if (!q || q.running || !q.pending) return;
    const { value, waiters } = q.pending;
    q.pending = null;
    q.running = true;
    sendNote(id, value)
      .then(() => waiters.forEach((w) => w.resolve()), (e) => waiters.forEach((w) => w.reject(e)))
      .finally(() => {
        q.running = false;
        if (q.pending) runNoteQueue(id);
        else noteQueuesRef.current.delete(id);
      });
  };

  const persistText = (tile: BentoTile, value: string): Promise<void> => {
    if (!isNoteType(tile.type)) return Promise.resolve();
    patchTileContent(tile.id, { content: value });
    if (value.length > NOTE_MAX_CHARS) {
      setSaveError(NOTE_TOO_LONG_MSG);
      return Promise.reject(new Error(NOTE_TOO_LONG_MSG));
    }
    return new Promise<void>((resolve, reject) => {
      let q = noteQueuesRef.current.get(tile.id);
      if (!q) { q = { running: false, pending: null }; noteQueuesRef.current.set(tile.id, q); }
      if (q.pending) { q.pending.value = value; q.pending.waiters.push({ resolve, reject }); }
      else q.pending = { value, waiters: [{ resolve, reject }] };
      runNoteQueue(tile.id);
    });
  };

  const saveText = (tile: BentoTile, value: string) => {
    if (isEmptyHtml(value)) { handleDelete(tile); return; }
    // Échec du blur-save → bandeau (auparavant `.catch(() => {})`, silencieux).
    persistText(tile, value).catch((e) => reportError(e));
  };

  const persistAudioTranscript = async (audioId: string, transcript: string) => {
    // L'édition manuelle invalide l'alignement mot-à-mot → on efface aussi les
    // timings localement (le serveur fait de même, voir la route PATCH audio).
    patchTileContent(audioId, { transcript, wordTimings: null });
    const res = await fetch(`/api/visits/${visitId}/audio/${audioId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ transcript }) }).catch(() => null);
    if (!res?.ok) throw new Error("save failed");
  };

  const saveImage = (id: string, title: string, author: string, year: string) => {
    const trimmedTitle = title.trim() || "Sans titre";
    const y = year ? parseInt(year, 10) : null;
    patchTileContent(id, { title: trimmedTitle, author: author.trim() || null, year: y });
    // Auteur vidé → chaîne vide (acceptée par updateInspirationSchema) ;
    // année vidée → `null` (accepté depuis l'audit 2026-12-08) : les deux sont
    // bien effacés en base au lieu de revenir au rechargement.
    const body: Record<string, unknown> = { title: trimmedTitle, author: author.trim(), year: y && !Number.isNaN(y) ? y : null };
    fetch(`/api/inspirations/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then((res) => { if (!res.ok) throw new Error(String(res.status)); })
      .catch(() => setSaveError(SAVE_FAILED_MSG));
  };

  // Affichage du cartel (titre/auteur/année) sur la tuile image — flag porté par
  // le layout (par tuile, pas par image partagée). Masqué par défaut.
  const setImageShowTitle = (id: string, show: boolean) => {
    const next = tilesRef.current.map((t) => (t.id === id && t.type === "image" ? { ...t, showTitle: show } : t));
    commitLayout(next);
  };

  // Ratio d'origine (contain) — image ou croquis.
  const setFitContain = (id: string, fit: boolean) => {
    const next = tilesRef.current.map((t) => (t.id === id ? { ...t, fitContain: fit } : t));
    commitLayout(next);
  };

  // Fiche wiki : toggles d'affichage (portrait / infobox / résumé) portés par le
  // layout de la tuile.
  const setFicheFlags = (id: string, patch: { hideImage?: boolean; hideInfo?: boolean; hideParagraph?: boolean }) => {
    const next = tilesRef.current.map((t) => (t.id === id ? { ...t, ...patch } : t));
    commitLayout(next);
  };

  const saveEmbed = (id: string, title: string, description: string) => {
    patchTileContent(id, { title: title.trim() || null, description: description.trim() || null });
    persistModule(`embeds/${id}`, { title: title.trim() || null, description: description.trim() || null });
  };

  const saveMap = (id: string, locationName: string, latitude: number, longitude: number) => {
    patchTileContent(id, { locationName, latitude, longitude });
    persistModule(`map/${id}`, { locationName, latitude, longitude });
  };

  const saveHighlight = (id: string, title: string, rating: number, note: string) => {
    patchTileContent(id, { title, rating, note: note.trim() || null });
    persistModule(`highlight/${id}`, { title, rating, note: note.trim() || null });
  };

  const saveChecklist = (id: string, title: string, items: { id: string; text: string; done: boolean }[]) => {
    patchTileContent(id, { title: title.trim() || null, items });
    persistModule(`checklist/${id}`, { title: title.trim() || null, items });
  };

  const saveTimeline = (id: string, title: string, events: { id: string; dateText: string; label: string; description?: string }[]) => {
    patchTileContent(id, { title: title.trim() || null, events });
    persistModule(`timeline/${id}`, { title: title.trim() || null, events });
  };

  const saveCartel = (id: string, v: CartelFormValues) => {
    const patch = {
      artworkTitle: v.artworkTitle,
      artist: v.artist.trim() || null,
      dateText: v.dateText.trim() || null,
      medium: v.medium.trim() || null,
      dimensions: v.dimensions.trim() || null,
      room: v.room.trim() || null,
      notes: v.notes.trim() || null,
    };
    patchTileContent(id, patch);
    persistModule(`cartel/${id}`, patch);
  };

  const saveTicket =(id: string, v: TicketFormValues) => {
    const patch = {
      eventName: v.eventName,
      place: v.place.trim() || null,
      dateText: v.dateText.trim() || null,
      price: v.price.trim() || null,
      category: v.category.trim() || null,
    };
    patchTileContent(id, patch);
    persistModule(`ticket/${id}`, patch);
  };

  const uploadTicketPhoto = async (id: string, file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    const res = await fetch(`/api/visits/${visitId}/ticket/${id}/photo`, { method: "POST", body: fd }).catch(() => null);
    if (!res?.ok) { setSaveError("La photo du billet n'a pas été envoyée. Vérifiez votre connexion, puis réessayez."); return; }
    const updated = await res.json();
    patchTileContent(id, { storageKey: updated.storageKey, thumbnailKey: updated.thumbnailKey, width: updated.width, height: updated.height });
  };

  const savePalette = (id: string, title: string, colors: string[]) => {
    patchTileContent(id, { title: title.trim() || null, colors });
    persistModule(`palette/${id}`, { title: title.trim() || null, colors });
  };

  const uploadPaletteSource = async (id: string, file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    const res = await fetch(`/api/visits/${visitId}/palette/${id}/photo`, { method: "POST", body: fd }).catch(() => null);
    if (!res?.ok) { setSaveError("La photo source de la palette n'a pas été envoyée (les couleurs, elles, sont gardées)."); return; }
    const updated = await res.json();
    patchTileContent(id, { sourceKey: updated.sourceKey });
  };

  // Départ de la page (fermeture d'onglet, passage en arrière-plan sur
  // mobile) ou démontage : on envoie TOUT ce qui attend encore — suppressions
  // différées, hauteurs auto en attente de debounce, layout et notes en file —
  // en `keepalive` (audit 2026-12-08).
  const flushAllRef = useRef<() => void>(() => {});
  const flushAll = () => {
    for (const p of [...pendingDeletesRef.current]) executeDelete(p.key);
    if (autoRowsTimerRef.current) {
      window.clearTimeout(autoRowsTimerRef.current);
      autoRowsTimerRef.current = null;
      persistLayout(tilesRef.current);
    }
    // Requête en vol + état en file : la file n'aurait pas le temps de se
    // vider avant le déchargement → envoi direct du dernier état.
    const queuedLayout = layoutQueuedRef.current;
    if (queuedLayout) { layoutQueuedRef.current = null; void sendLayout(queuedLayout).catch(() => {}); }
    for (const [id, q] of noteQueuesRef.current) {
      if (!q.pending) continue;
      const { value, waiters } = q.pending;
      q.pending = null;
      sendNote(id, value).then(() => waiters.forEach((w) => w.resolve()), (e) => waiters.forEach((w) => w.reject(e)));
    }
  };
  useEffect(() => { flushAllRef.current = flushAll; });
  useEffect(() => {
    const onHide = () => flushAllRef.current();
    const onVis = () => { if (document.visibilityState === "hidden") onHide(); };
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("pagehide", onHide);
      document.removeEventListener("visibilitychange", onVis);
      onHide(); // démontage (navigation interne) : rien ne doit rester en attente
    };
  }, []);

  const toggleChecklistItem = (checklistId: string, itemId: string) => {
    const tile = tilesRef.current.find((t) => t.id === checklistId && t.content.type === "checklist");
    if (!tile || tile.content.type !== "checklist") return;
    const items = tile.content.items.map((it) => (it.id === itemId ? { ...it, done: !it.done } : it));
    patchTileContent(checklistId, { items });
    persistModule(`checklist/${checklistId}`, { items });
  };

  return (
    <JournalAuthorProvider value={{ name: authorName ?? null, image: authorImage ?? null }}>
      {/* Bandeau d'échec + toasts de suppression annulable. Placés AU-DESSUS
          du FAB de capture mobile (centré en bas, ~4.5rem + safe-area) qui les
          masquait, et au-dessus des pop-ups (z) pour rester lisibles quand
          l'échec survient depuis l'une d'elles (audit 2026-12-08). */}
      <div className="fixed left-1/2 -translate-x-1/2 z-[96] bottom-[calc(8.5rem+env(safe-area-inset-bottom))] md:bottom-6 max-w-[92vw] flex flex-col items-center gap-2 pointer-events-none">
        {/* Bandeau d'échec de sauvegarde — un rejet serveur n'est plus silencieux. */}
        {saveError && (
          <div
            role="alert"
            className="pointer-events-auto flex items-center gap-2 px-3.5 py-2 rounded-lg border border-red-500/40 bg-[var(--bg-elevated)] shadow-lg"
          >
            <TriangleAlert size={14} strokeWidth={2} className="text-red-400 shrink-0" />
            <span className="text-xs text-[var(--text-primary)]">{saveError}</span>
            <button
              onClick={() => setSaveError(null)}
              className="ml-1 text-[var(--text-tertiary)] hover:text-[var(--text-primary)] transition-colors"
              aria-label="Fermer"
            >
              <X size={13} strokeWidth={2} />
            </button>
          </div>
        )}
        {/* Une ligne par suppression en attente (les 3 plus récentes). */}
        {pendingDeletes.slice(-3).map((p) => (
          <div
            key={p.key}
            role="status"
            className="pointer-events-auto flex items-center gap-3 pl-3.5 pr-1.5 py-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-elevated)] shadow-lg"
          >
            <span className="text-xs text-[var(--text-primary)]">
              {p.tile.type === "image" ? "Image retirée du carnet" : "Tuile supprimée"}
            </span>
            <button
              type="button"
              onClick={() => undoDelete(p.key)}
              className="flex items-center gap-1.5 px-2.5 py-1.5 min-h-9 rounded-md text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface)] transition-colors"
            >
              <Undo2 size={13} strokeWidth={2} /> Annuler
            </button>
          </div>
        ))}
      </div>
      {/* Bascule lecture / édition — permet de PARCOURIR le carnet sans risque
          de déplacer une tuile ou d'ouvrir une édition par mégarde (demande
          utilisateur 2026-08-05). Le mode lecture réutilise la même grille avec
          `editable={false}`, exactement comme le rendu public. */}
      <div className="flex justify-end mb-2">
        <button
          type="button"
          onClick={() => { setReadOnly((v) => !v); setSettingsKey(null); setEditingContentKey(null); }}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)] transition-colors"
          title={readOnly ? "Reprendre l'édition du carnet" : "Parcourir le carnet en lecture seule"}
        >
          {readOnly ? <Pencil size={13} strokeWidth={1.9} /> : <BookOpen size={13} strokeWidth={1.9} />}
          {readOnly ? "Modifier" : "Lecture"}
        </button>
      </div>

      <SectionNav tiles={tiles} />
      <BentoGrid
        tiles={tiles}
        editable={!readOnly}
        sortable={readOnly ? undefined : sortable}
        isMobile={isMobile}
        selectedKey={settingsKey}
        editingContentKey={editingContentKey}
        onSetFormat={setFormat}
        onOpenSettings={(tile) => setSettingsKey(tileKey(tile))}
        onStartInlineEdit={(tile) => setEditingContentKey(tileKey(tile))}
        onEndInlineEdit={() => setEditingContentKey(null)}
        onSaveText={saveText}
        onPersistText={persistText}
        onPersistAudioTranscript={persistAudioTranscript}
        onToggleChecklistItem={toggleChecklistItem}
        onAutoRows={setAutoRows}
        onAddClick={() => setPickerOpen(true)}
      />

      {pickerOpen && (
        <BlockTypeModal
          onClose={() => setPickerOpen(false)}
          onSelectText={addText}
          onSelectAudio={() => { setPickerOpen(false); setVoiceMemoOpen(true); }}
          onSelectEmbed={handleSelectEmbed}
          onSelectMap={handleSelectMap}
          onSelectHighlight={addHighlight}
          onSelectChecklist={addChecklist}
          onSelectTimeline={addTimeline}
          onSelectCartel={addCartel}
          onSelectTicket={addTicket}
          onSelectPalette={addPalette}
          onSelectArtist={handleSelectArtist}
          onSelectSketch={openSketchPad}
          onSelectSeparator={addSeparator}
        />
      )}

      <VoiceMemoRecorder
        // Même traitement de fond que le FAB (via le provider de la page) : la
        // feuille se ferme dès « Terminer », la tuile apparaît puis se transcrit.
        onRecorded={bg?.processMemo}
        uploadUrl={`/api/visits/${visitId}/audio`}
        offlineQueue={{ visitId }}
        open={voiceMemoOpen}
        onClose={() => setVoiceMemoOpen(false)}
        onCreated={handleAudioCreated}
      />

      <TileSettingsModal
        tile={settingsTile}
        isMobile={isMobile}
        onClose={closeSettings}
        onSetFormat={setFormat}
        onDelete={handleDelete}
        onSaveText={saveText}
        onPersistText={persistText}
        onSaveImage={saveImage}
        onSetImageShowTitle={setImageShowTitle}
        onSetFitContain={setFitContain}
        onSetFicheFlags={setFicheFlags}
        onSaveEmbed={saveEmbed}
        onSaveMap={saveMap}
        onSaveHighlight={saveHighlight}
        onSaveChecklist={saveChecklist}
        onSaveTimeline={saveTimeline}
        onSaveCartel={saveCartel}
        onSaveTicket={saveTicket}
        onUploadTicketPhoto={uploadTicketPhoto}
        onSavePalette={savePalette}
        onUploadPaletteSource={uploadPaletteSource}
        onRedrawSketch={redrawSketch}
        onSaveSeparator={saveSeparator}
      />

      <SketchPad
        open={sketchPadOpen}
        saving={sketchSaving}
        onClose={() => { setSketchPadOpen(false); setSketchReplaceId(null); }}
        onSave={handleSketchSave}
      />
    </JournalAuthorProvider>
  );
}
