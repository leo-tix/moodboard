"use client";

import { useEffect, useMemo, useRef, useState } from "react";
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
import { DEFAULT_SPAN, isAutoHeight, isFicheContent, isNoteType, tileKey, type JournalTile, type TileWidth } from "@/lib/visits/bentoSpans";
import type { BentoTile } from "@/lib/visits/bentoTypes";
import { VISIT_TILE_REPLACED_EVENT, VISIT_TILES_DIRTY_EVENT, type VisitTileReplacedDetail } from "@/lib/visits/events";
import type { AttenteTuile } from "@/components/visits/bento/EtatCapture";
import { ApercusLocauxProvider } from "@/components/visits/bento/PhotoTuile";
import { NoteRapide } from "@/components/visits/capture/NoteRapide";
import {
  abandonnerCapture, ajouterNoteRapide, exporterCapture, modifierTexteCapture, relancerCapture, tuileDeCapture, useCapturesVisite,
} from "@/lib/capture/file";
import { supprimerApercu, useApercus } from "@/lib/offline/apercus";
import { ecrireInstantane, lireInstantane, type Instantane } from "@/lib/offline/instantanes";
import {
  abandonnerModif, annulerSuppression, appliquerModifs, DISPOSITION, DISPOSITION_ENREGISTREE_EVENT, enregistrerModif, listerModifs, MODIF_REFUSEE_EVENT, poserSuppression, type Modif,
} from "@/lib/offline/modifs";
import { libererCapture } from "@/lib/offline/localVisits";
import { insererParPrisLe, insererToutes } from "@/lib/offline/ordre";
import { OUTBOX_SYNCED_EVENT, oublierCapture } from "@/lib/offline/outbox";
import { ecouter } from "@/lib/offline/signal";
import { publierCompteImages } from "@/components/visits/compteImages";
import { useServerReachable } from "@/lib/offline/useServerReachable";

// ── Carnet de visite — grille modulaire façon Bento.me ──────────────────────
// Blocs texte : largeur choisie, hauteur automatique (paliers de grille),
// édition inline (desktop) ou pop-up central (mobile). Médias : 4 formats
// uniformes. Format via icônes au survol (desktop) / pop-up central (mobile).
//
// TOUJOURS À JOUR, AVEC OU SANS RÉSEAU (docs/capture-visite.md) :
//  · une capture est dans la grille, à sa place, dès la prise. `tiles` ne
//    contient que ce que le serveur connaît ; les captures en route y sont
//    mêlées à l'AFFICHAGE seulement (`affichees`), jamais enregistrées ;
//  · toute modification est écrite sur l'appareil avant d'être envoyée
//    (lib/offline/modifs.ts) ;
//  · le dernier état connu est gardé pour rouvrir le carnet sans réseau
//    (lib/offline/instantanes.ts).

interface VisitJournalProps {
  visitId: string;
  initialTiles: BentoTile[];
  authorName?: string | null;
  authorImage?: string | null;
  /** Infos de la visite — servent à pré-remplir certains modules (billet). */
  visitPlace?: string;
  visitExhibition?: string | null;
  visitDate?: string; // ISO
  /** D'où viennent `initialTiles` : du serveur, de la copie gardée sur
   *  l'appareil, ou de nulle part (visite jamais ouverte ici, sans réseau). */
  origine?: "serveur" | "instantane" | "inconnue";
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
class Injoignable extends Error {}

interface PendingDelete {
  key: string;
  tile: BentoTile;
  /** Position d'origine — l'annulation la remet au même endroit. */
  index: number;
  timer: number;
  /** Écriture du sursis sur l'appareil. */
  pose?: Promise<void>;
}

export function VisitJournal({ visitId, initialTiles, authorName, authorImage, visitPlace, visitExhibition, visitDate, origine = "serveur" }: VisitJournalProps) {
  const [tiles, setTiles] = useState<BentoTile[]>(initialTiles);
  const tilesRef = useRef(tiles);
  tilesRef.current = tiles;

  const [settingsKey, setSettingsKey] = useState<string | null>(null);
  const [editingContentKey, setEditingContentKey] = useState<string | null>(null);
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

  const joignable = useServerReachable();
  const horsLigne = joignable === false;
  const apercus = useApercus();
  const captures = useCapturesVisite({ visitId });
  /** Note tapée sans réseau (cf. addText). */
  const [noteOpen, setNoteOpen] = useState(false);

  // ── Ce que l'appareil sait de plus que le serveur ──
  const modifsRef = useRef<Modif[]>([]);
  // Avant de les avoir relues, enregistrer la disposition effacerait celle qui
  // attend encore d'être envoyée.
  const modifsPretesRef = useRef(false);
  const dispositionDueRef = useRef(false);
  /** Le serveur a répondu au moins une fois depuis l'ouverture. */
  const serveurVuRef = useRef(origine === "serveur");
  /** L'utilisateur a rangé son carnet pendant cette session. */
  const rangeIciRef = useRef(false);
  /** Tuiles posées ou remplacées ici, et quand : une réponse du serveur partie
   *  AVANT ne peut ni les retirer ni les changer. */
  const poseesRef = useRef(new Map<string, number>());
  /** Tuiles supprimées ici, et quand le serveur l'a confirmé (∞ = pas encore) :
   *  une réponse partie avant ne peut pas les faire revenir. */
  const supprimeesRef = useRef(new Map<string, number>());
  const suppressionsRef = useRef(new Map<string, PendingDelete>());
  const [supprimees, setSupprimees] = useState<ReadonlySet<string>>(new Set());

  // Versions à jour, pour les écouteurs installés une fois pour toutes.
  const persistLayoutRef = useRef<(list: BentoTile[]) => void>(() => {});
  const restoreTileRef = useRef<(p: PendingDelete) => void>(() => {});
  /** Ce qui est à l'écran vaut mieux que la copie de l'appareil (cf. copier). */
  const copiableRef = useRef(false);
  // Hauteur mesurée des textes en attente (ils n'ont pas de place enregistrée
  // où la ranger).
  const hauteursRef = useRef(new Map<string, number>());
  const [hauteurs, setHauteurs] = useState<ReadonlyMap<string, number>>(new Map());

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
  //
  // `parti` : instant où la requête est PARTIE (0 = inconnu, payload du routeur).
  const mergeServerTiles = (brutes: BentoTile[], parti: number) => {
    const serverTiles = appliquerModifs(brutes, modifsRef.current);
    const serverByKey = new Map(serverTiles.map((t) => [tileKey(t), t] as const));
    const localKeys = new Set(tilesRef.current.map(tileKey));
    // Une tuile en cours de suppression (toast « Annuler ») existe encore en
    // base : sans ce filtre, un refetch la ferait réapparaître en fin de grille
    // (filet « contenu absent du layout » de journalItems.ts).
    for (const p of pendingDeletesRef.current) localKeys.add(p.key);
    const partie = (k: string) => localKeys.has(k) || (supprimeesRef.current.get(k) ?? -1) >= parti;
    const recente = (k: string) => (poseesRef.current.get(k) ?? -1) >= parti;

    const kept = tilesRef.current
      .filter((t) => serverByKey.has(tileKey(t)) || recente(tileKey(t)))
      .map((t) => {
        const k = tileKey(t);
        const srv = serverByKey.get(k);
        if (!srv || recente(k) || dirtyKeysRef.current.has(k)) return t; // plus frais ici → intouchable
        // Contenu serveur adopté, mais on garde la disposition locale (w/h/flags).
        // Identique → même objet : rien ne se redessine.
        if ((t.prisLe ?? srv.prisLe) === t.prisLe && JSON.stringify(t.content) === JSON.stringify(srv.content)) return t;
        return { ...t, prisLe: t.prisLe ?? srv.prisLe, content: srv.content } as BentoTile;
      });
    // Une capture arrivée d'un autre appareil se range à l'heure de sa prise.
    const added = serverTiles.filter((t) => !partie(tileKey(t)));
    let merged = insererToutes(kept, added);
    // Ouvert depuis une copie de l'appareil et rien rangé depuis : l'ordre du
    // serveur est plus récent que le nôtre.
    if (origine !== "serveur" && !serveurVuRef.current && !rangeIciRef.current) {
      const rang = new Map(serverTiles.map((t, i) => [tileKey(t), i] as const));
      const gardees = new Map(merged.map((t) => [tileKey(t), t] as const));
      merged = insererToutes(
        serverTiles.flatMap((t) => { const g = gardees.get(tileKey(t)); return g ? [{ ...t, content: g.content }] : []; }),
        merged.filter((t) => !rang.has(tileKey(t))),
      );
    }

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
    mergeServerTiles(initialTiles, 0);
  }, [initialTiles]);

  // Un ajout depuis le FAB de capture (photo ou vidéo→GIF) appelle déjà
  // router.refresh(), mais celui-ci peut rejouer un payload RSC mis en cache
  // jusqu'à 30s (staleTimes.dynamic, voir next.config.ts) — la tuile restait
  // alors invisible malgré un upload réussi (retour utilisateur 2026-10-16).
  // Un `fetch` client ordinaire, lui, n'est JAMAIS soumis à ce cache : on
  // l'utilise ici pour une resynchronisation immédiate et fiable.
  const relectureRef = useRef<{ timer: number | null; derniere: number }>({ timer: null, derniere: 0 });
  const refetchTiles = () => {
    const suivi = relectureRef.current;
    // Une rafale de captures arrive une par une : une seule relecture.
    if (suivi.timer) window.clearTimeout(suivi.timer);
    suivi.timer = window.setTimeout(() => {
      suivi.timer = null;
      const parti = Date.now();
      fetch(`/api/visits/${visitId}/tiles`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { tiles?: BentoTile[] } | null) => {
          if (!data?.tiles || parti < suivi.derniere) return;
          suivi.derniere = parti;
          mergeServerTiles(data.tiles, parti);
          serveurVuRef.current = true;
          copiableRef.current = true;
          if (dispositionDueRef.current) persistLayoutRef.current(tilesRef.current);
        })
        .catch(() => {});
    }, 250);
  };
  const refetchRef = useRef(refetchTiles);
  useEffect(() => { refetchRef.current = refetchTiles; });
  useEffect(() => {
    const suivi = relectureRef.current;
    const onDirty = (e: Event) => {
      if ((e as CustomEvent<{ visitId: string }>).detail?.visitId === visitId) refetchRef.current();
    };
    window.addEventListener(VISIT_TILES_DIRTY_EVENT, onDirty);
    window.addEventListener(OUTBOX_SYNCED_EVENT, onDirty);
    return () => {
      window.removeEventListener(VISIT_TILES_DIRTY_EVENT, onDirty);
      window.removeEventListener(OUTBOX_SYNCED_EVENT, onDirty);
      if (suivi.timer) window.clearTimeout(suivi.timer);
    };
  }, [visitId]);
  // À l'ouverture (le payload du routeur peut dater) et à chaque retour du
  // réseau (transcriptions, autre appareil, co-édition).
  useEffect(() => { if (joignable) refetchRef.current(); }, [joignable]);

  // Sans réseau, la page servie peut être une vieille copie HTML gardée par le
  // service worker : la nôtre, écrite à chaque changement, est plus récente.
  const reprendreCopie = (c: Instantane | null) => {
    if (copiableRef.current) return; // le serveur a répondu entre-temps
    copiableRef.current = true;
    if (!c || origine !== "serveur") return;
    if (rangeIciRef.current || poseesRef.current.size > 0) { mergeServerTiles(c.tuiles, 1); return; }
    const next = appliquerModifs(c.tuiles, modifsRef.current);
    tilesRef.current = next;
    setTiles(next);
  };
  const reprendreCopieRef = useRef(reprendreCopie);
  useEffect(() => { reprendreCopieRef.current = reprendreCopie; });
  useEffect(() => {
    if (horsLigne) lireInstantane(visitId).then((c) => reprendreCopieRef.current(c), () => reprendreCopieRef.current(null));
  }, [horsLigne, visitId]);

  // Le serveur renvoie la disposition FUSIONNÉE (captures arrivées d'ailleurs
  // comprises) : c'est elle qui fait foi, sauf si l'on a rangé depuis.
  useEffect(() => {
    const onDisposition = (e: Event) => {
      const d = (e as CustomEvent<{ visitId: string; layout: JournalTile[] }>).detail;
      if (d?.visitId !== visitId || dispositionDueRef.current) return;
      const parCle = new Map(tilesRef.current.map((t) => [tileKey(t), t] as const));
      const inconnue = d.layout.some((l) => !parCle.has(tileKey(l)) && !supprimeesRef.current.has(tileKey(l)));
      const rangees = d.layout.flatMap((l) => {
        const t = parCle.get(tileKey(l));
        parCle.delete(tileKey(l));
        return t ? [t.prisLe === l.prisLe && t.cartel === l.cartel ? t : { ...t, prisLe: l.prisLe ?? t.prisLe, cartel: l.cartel } as BentoTile] : [];
      });
      const next = insererToutes(rangees, [...parCle.values()]);
      if (next.some((t, i) => t !== tilesRef.current[i])) { tilesRef.current = next; setTiles(next); }
      if (inconnue) refetchRef.current();
    };
    window.addEventListener(DISPOSITION_ENREGISTREE_EVENT, onDisposition);
    return () => window.removeEventListener(DISPOSITION_ENREGISTREE_EVENT, onDisposition);
  }, [visitId]);

  // Ce qui n'est pas encore parti d'ici est remis par-dessus l'état du serveur.
  useEffect(() => {
    let vivant = true;
    const relire = async () => {
      const modifs = await listerModifs(visitId).catch(() => [] as Modif[]);
      if (!vivant) return;
      const enCours = new Set(modifs.filter((m) => m.methode === "DELETE").map((m) => m.cible));
      for (const m of modifsRef.current) {
        // Sursis disparu avant son terme : suppression annulée, pas effectuée.
        if (m.methode === "DELETE" && !enCours.has(m.cible) && !((m.pasAvant ?? 0) > Date.now())) supprimeesRef.current.set(m.cible, Date.now());
      }
      // Transcription d'un mémo arrivée au serveur.
      if (modifsRef.current.some((m) => m.attendre && !modifs.some((x) => x.cle === m.cle))) refetchRef.current();
      modifsRef.current = modifs;
      if (modifsPretesRef.current) return;
      modifsPretesRef.current = true;
      if (modifs.length > 0) {
        for (const m of modifs) if (m.cible !== DISPOSITION) dirtyKeysRef.current.add(m.cible);
        const next = appliquerModifs(tilesRef.current, modifs);
        tilesRef.current = next;
        setTiles(next);
      }
      if (dispositionDueRef.current) persistLayoutRef.current(tilesRef.current);
    };
    void relire();
    const stop = ecouter("modifs", () => void relire());
    return () => { vivant = false; stop(); };
  }, [visitId]);

  // ── Écritures ──────────────────────────────────────────────────────────────
  // D'abord sur l'appareil, puis envoyées en tâche de fond — une par cible à la
  // fois, la plus récente gagne, reprise automatique (lib/offline/modifs.ts).
  // Un PATCH doublé en route, ou perdu faute de réseau, effaçait sinon le
  // travail le plus récent (audit 2026-12-08). Résolue dès que c'est à l'abri.
  const envoyerDirect = async (methode: "PATCH" | "DELETE", url: string, corps?: Record<string, unknown>) => {
    const res = await fetch(url, {
      method: methode, keepalive: true,
      ...(corps ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(corps) } : {}),
    });
    if (!res.ok && !(methode === "DELETE" && res.status === 404)) throw new Error(SAVE_FAILED_MSG);
  };
  const enregistrer = (cible: string, methode: "PATCH" | "DELETE", url: string, corps?: Record<string, unknown>): Promise<void> =>
    enregistrerModif({ visitId, cible, methode, url, corps })
      // Stockage de l'appareil indisponible (navigation privée, plein) :
      // l'envoi direct reste possible.
      .catch(() => envoyerDirect(methode, url, corps));

  useEffect(() => {
    const onRefus = (e: Event) => {
      const d = (e as CustomEvent<{ visitId: string; cible: string; message: string; disparue?: boolean }>).detail;
      if (d?.visitId !== visitId) return;
      if (d.disparue) { setSaveError("Cet élément a été supprimé depuis un autre appareil : ta modification n'a pas pu être enregistrée."); return; }
      const p = suppressionsRef.current.get(d.cible);
      if (!p) { setSaveError(`Modification refusée par le serveur : ${d.message}`); return; }
      suppressionsRef.current.delete(d.cible);
      supprimeesRef.current.delete(d.cible);
      void listerModifs(visitId).then((l) => {
        for (const m of l) if (m.cible === d.cible && m.methode === "DELETE") void abandonnerModif(m.cle);
      }).catch(() => {});
      restoreTileRef.current(p);
      setSaveError("La suppression a échoué : la tuile a été remise en place. Réessayez.");
    };
    window.addEventListener(MODIF_REFUSEE_EVENT, onRefus);
    return () => window.removeEventListener(MODIF_REFUSEE_EVENT, onRefus);
  }, [visitId]);

  // Intertitres vus ou créés ici : absent de cette liste, un intertitre vient
  // d'un autre appareil et le serveur le garde au lieu de le croire supprimé.
  const separateursConnusRef = useRef(new Set<string>());
  useEffect(() => {
    for (const t of tiles) if (t.type === "separator") separateursConnusRef.current.add(t.id);
  }, [tiles]);
  const separateursConnus = (list: BentoTile[]) => {
    for (const t of list) if (t.type === "separator") separateursConnusRef.current.add(t.id);
    return [...separateursConnusRef.current].slice(-1000);
  };

  const dispositionDe = (list: BentoTile[]) => ({
    separateursConnus: separateursConnus(list),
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
      ...(t.prisLe !== undefined ? { prisLe: t.prisLe } : {}),
    })),
  });
  const persistLayout = (list: BentoTile[]) => {
    // Carnet ouvert sans réseau et sans copie : on ne sait pas ce qu'il
    // contient, enregistrer « rien » viderait sa disposition.
    if (!modifsPretesRef.current || (origine === "inconnue" && !serveurVuRef.current)) {
      dispositionDueRef.current = true;
      return;
    }
    dispositionDueRef.current = false;
    enregistrer(DISPOSITION, "PATCH", `/api/visits/${visitId}/layout`, dispositionDe(list))
      .catch(() => setSaveError("La disposition du carnet n'a pas été enregistrée. Vérifiez votre connexion, puis réessayez."));
  };
  useEffect(() => { persistLayoutRef.current = persistLayout; });

  // Écriture d'un module du carnet (avis, checklist, frise, cartel, billet,
  // palette…).
  const persistModule = (type: BentoTile["type"], path: string, body: Record<string, unknown>) => {
    enregistrer(`${type}-${path.split("/")[1]}`, "PATCH", `/api/visits/${visitId}/${path}`, body)
      .catch(() => setSaveError(SAVE_FAILED_MSG));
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
    if (persist) { rangeIciRef.current = true; persistLayout(next); }
  };

  /** Tuile créée ici : datée, pour que les captures se rangent autour d'elle. */
  const ajouterTuile = (tile: BentoTile) => {
    poseesRef.current.set(tileKey(tile), Date.now());
    commitLayout([...tilesRef.current, { ...tile, prisLe: Date.now() }]);
  };

  // ── Captures en route ──────────────────────────────────────────────────────
  // Envoyée → sa tuile prend le relais à la même place, sous la même clé. La
  // fiche locale n'est oubliée qu'APRÈS : à aucun moment la capture n'est
  // nulle part.
  const relayeesRef = useRef(new Set<string>());
  const oublieesRef = useRef(new Set<string>());
  const suiviesRef = useRef(new Set<string>());
  useEffect(() => {
    const presentes = new Set(tilesRef.current.map(tileKey));
    for (const v of captures) {
      if (v.etat !== "envoyee") continue;
      const recue = v.tuile;
      if (!relayeesRef.current.has(v.id)) {
        relayeesRef.current.add(v.id);
        if (!recue) refetchRef.current();
        else if (!presentes.has(tileKey(recue))) {
          const k = tileKey(recue);
          const corrigee = recue.type === "note" && dirtyKeysRef.current.has(k) && v.texteHtml !== undefined
            ? { ...recue, content: { ...recue.content, content: v.texteHtml } as BentoTile["content"] }
            : recue;
          poseesRef.current.set(k, Date.now());
          tilesRef.current = insererParPrisLe(tilesRef.current, { ...corrigee, h: hauteursRef.current.get(k) ?? recue.h });
          setTiles(tilesRef.current);
        }
      }
      const arrivee = recue ? tileKey(recue) : tileKey(tuileDeCapture(v));
      if ((recue || presentes.has(arrivee)) && !oublieesRef.current.has(v.id)) {
        oublieesRef.current.add(v.id);
        window.setTimeout(() => void oublierCapture(v.id).catch(() => {}), 3000);
      }
    }
    // Disparue sans qu'on ait vu sa tuile : un autre onglet s'en est chargé.
    const ids = new Set(captures.map((v) => v.id));
    if ([...suiviesRef.current].some((id) => !ids.has(id) && !relayeesRef.current.has(id))) refetchRef.current();
    suiviesRef.current = ids;
  }, [captures, tiles]);

  const { affichees, enAttente } = useMemo(() => {
    const cles = new Set(tiles.map(tileKey));
    for (const p of pendingDeletes) cles.add(p.key);
    const enAttente = new Map<string, AttenteTuile & { captureId: string }>();
    const provisoires: BentoTile[] = [];
    for (const v of captures) {
      const t = v.tuile ?? tuileDeCapture(v);
      const k = tileKey(t);
      // Déjà relayée, puis supprimée dans la foulée : ne pas la remontrer.
      if (cles.has(k) || supprimees.has(k)) continue;
      provisoires.push({ ...t, h: hauteurs.get(k) ?? t.h });
      enAttente.set(k, {
        captureId: v.id, etat: v.etat, erreur: v.erreur, figee: true,
        onRelancer: () => { void relancerCapture(v.id).catch(() => {}); },
        onExporter: v.nature === "note" ? undefined : () => { void exporterCapture(v.id).catch(() => {}); },
        onAbandonner: () => { void abandonnerCapture(v.id).catch(() => {}); },
      });
    }
    return { affichees: insererToutes(tiles, provisoires), enAttente };
  }, [tiles, captures, pendingDeletes, supprimees, hauteurs]);
  // « Lecture… » exclue : la prise peut devenir un texte.
  const nbImages = affichees.filter((t) => t.type === "image" && enAttente.get(tileKey(t))?.etat !== "analyse").length;
  useEffect(() => {
    publierCompteImages(visitId, nbImages);
    return () => publierCompteImages(visitId, null);
  }, [visitId, nbImages]);
  const settingsTile = affichees.find((t) => tileKey(t) === settingsKey) ?? null;

  // ── Tuile remplacée côté serveur (recadrage, photo ↔ texte) ──
  useEffect(() => {
    const onRemplacee = (e: Event) => {
      const d = (e as CustomEvent<VisitTileReplacedDetail>).detail;
      if (d?.visitId !== visitId) return;
      const i = tilesRef.current.findIndex((t) => tileKey(t) === d.ancienneCle);
      if (i === -1) { refetchRef.current(); return; }
      const avant = tilesRef.current[i];
      const cle = tileKey(d.tile);
      const apres: BentoTile = cle === d.ancienneCle
        ? { ...avant, content: d.tile.content }
        : { ...d.tile, prisLe: avant.prisLe ?? d.tile.prisLe };
      // L'aperçu local montre l'ancien cadrage.
      void supprimerApercu(avant.id).catch(() => {});
      dirtyKeysRef.current.delete(d.ancienneCle);
      poseesRef.current.set(cle, Date.now());
      const next = [...tilesRef.current];
      next[i] = apres;
      tilesRef.current = next;
      setTiles(next);
      if (cle !== d.ancienneCle) {
        supprimeesRef.current.set(d.ancienneCle, Date.now());
        supprimeesRef.current.delete(cle);
        setSettingsKey((k) => (k === d.ancienneCle ? null : k));
        setEditingContentKey((k) => (k === d.ancienneCle ? null : k));
        persistLayoutRef.current(next);
      }
    };
    window.addEventListener(VISIT_TILE_REPLACED_EVENT, onRemplacee);
    return () => window.removeEventListener(VISIT_TILE_REPLACED_EVENT, onRemplacee);
  }, [visitId]);

  // ── Copie pour rouvrir le carnet sans réseau ──
  const copier = () => {
    if (!copiableRef.current) return;
    void ecrireInstantane({
      visitId, tuiles: tilesRef.current,
      place: visitPlace || "Visite", exhibition: visitExhibition ?? null, visitDate: visitDate ?? null,
      auteur: { nom: authorName ?? null, image: authorImage ?? null },
    }).catch(() => {});
  };
  const copierRef = useRef(copier);
  useEffect(() => { copierRef.current = copier; });
  useEffect(() => {
    const t = window.setTimeout(() => copierRef.current(), 800);
    return () => window.clearTimeout(t);
  }, [tiles, visitPlace, visitExhibition, visitDate]);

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

  /** Un cran avant ou après, depuis les réglages : une main occupée ne glisse
   *  pas une tuile, et le clavier non plus. */
  const deplacer = (tile: BentoTile, sens: -1 | 1) => {
    const next = [...tilesRef.current];
    const de = next.findIndex((t) => tileKey(t) === tileKey(tile));
    const vers = de + sens;
    if (de === -1 || vers < 0 || vers >= next.length) return;
    [next[de], next[vers]] = [next[vers], next[de]];
    commitLayout(next);
  };

  // Création d'un contenu : lève une Error au message LISIBLE en cas d'échec
  // (réseau, refus serveur) — auparavant `if (!res?.ok) return;`, le bouton
  // ne faisait simplement rien (audit 2026-12-08).
  const postCreate = async (path: string, body: unknown, failMsg?: string): Promise<Response> => {
    const res = await fetch(`/api/visits/${visitId}/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);
    if (!res) throw new Injoignable("Serveur injoignable. Vérifiez votre connexion, puis réessayez.");
    if (res.status === 401) throw new Error("Session expirée : reconnectez-vous, puis réessayez.");
    if (!res.ok) throw new Error((await serverMessage(res)) ?? failMsg ?? "L'ajout a échoué. Réessayez dans un instant.");
    return res;
  };

  // ── Création ──────────────────────────────────────────────────────────────

  const addText = async () => {
    setPickerOpen(false);
    // Sans réseau, la note se tape d'abord ; elle partira ensuite.
    if (horsLigne) { setNoteOpen(true); return; }
    let created;
    try { created = await (await postCreate("notes", { content: "" })).json(); }
    catch (e) {
      if (e instanceof Injoignable) setNoteOpen(true);
      else reportError(e);
      return;
    }
    const span = DEFAULT_SPAN.note;
    const tile: BentoTile = { type: "note", id: created.id, w: span.w, h: span.h, content: { type: "note", id: created.id, content: "" } };
    ajouterTuile(tile);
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
    ajouterTuile(tile);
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
    ajouterTuile(tile);
    setPickerOpen(false);
  };

  const handleSelectArtist = async (payload: { title?: string; name?: string }) => {
    const c = await (await postCreate("artist", payload, "Page introuvable sur Wikipédia. Vérifie l'orthographe.")).json();
    const span = DEFAULT_SPAN.embed;
    const tile: BentoTile = {
      type: "embed", id: c.id, w: span.w, h: span.h,
      content: { type: "embed", id: c.id, kind: c.kind, url: c.url, title: c.title, description: c.description, image: c.image, siteName: c.siteName, data: c.data ?? null },
    };
    ajouterTuile(tile);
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
    ajouterTuile(tile);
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
    ajouterTuile(tile);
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
    ajouterTuile(tile);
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
    ajouterTuile(tile);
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
    ajouterTuile(tile);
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
    ajouterTuile(tile);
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
    ajouterTuile(tile);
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
    ajouterTuile(tile);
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
      ajouterTuile(tile);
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
    setSupprimees((s) => { const n = new Set(s); n.delete(p.key); return n; });
    if (tilesRef.current.some((t) => tileKey(t) === p.key)) return;
    const next = [...tilesRef.current];
    next.splice(Math.min(p.index, next.length), 0, p.tile);
    commitLayout(next);
  };

  useEffect(() => { restoreTileRef.current = restoreTile; });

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
  const executeDelete = (key: string, enPartant = false) => {
    const p = takePending(key);
    if (!p) return;
    const url = deleteUrl(p.tile);
    if (!url) return;
    // Une capture encore en file (réponse perdue) serait rejouée, et le serveur
    // la recréerait.
    if (p.tile.id.startsWith("cap_")) void libererCapture(p.tile.id.slice(4)).catch(() => {});
    supprimeesRef.current.set(key, Infinity);
    setSupprimees((s) => new Set(s).add(key));
    suppressionsRef.current.set(key, p);
    (p.pose && !enPartant ? p.pose.then(() => enregistrer(key, "DELETE", url)) : enregistrer(key, "DELETE", url)).catch(() => {
      supprimeesRef.current.delete(key);
      restoreTile(p);
      setSaveError("La suppression a échoué : la tuile a été remise en place. Réessayez.");
    });
    // La page s'en va : ne pas attendre l'écriture sur l'appareil.
    if (enPartant) void envoyerDirect("DELETE", url).catch(() => {});
  };
  // Le minuteur d'une suppression appelle la version À JOUR (closures fraîches).
  const executeDeleteRef = useRef(executeDelete);
  useEffect(() => { executeDeleteRef.current = executeDelete; });

  const undoDelete = (key: string) => {
    const p = takePending(key);
    if (!p) return;
    void (p.pose ?? Promise.resolve()).then(() => annulerSuppression(visitId, key)).catch(() => {});
    restoreTile(p);
  };

  // Suppression ANNULABLE (audit 2026-12-08) : la tuile quitte la grille tout
  // de suite, mais le DELETE serveur est différé de quelques secondes avec un
  // toast « Annuler ». Une note vidée puis quittée passe aussi par ici.
  const handleDelete = (tile: BentoTile) => {
    const key = tileKey(tile);
    const attente = enAttente.get(key);
    if (attente) {
      // Pas encore sur le serveur : il n'y a pas d'annulation possible.
      if (!window.confirm("Effacer cette capture ? Elle n'est pas encore dans le carnet en ligne : elle sera perdue.")) return;
      setSettingsKey(null);
      setEditingContentKey(null);
      attente.onAbandonner();
      return;
    }
    const index = tilesRef.current.findIndex((t) => tileKey(t) === key);
    if (index === -1) return;
    const original = tilesRef.current[index];
    commitLayout(tilesRef.current.filter((t) => tileKey(t) !== key));
    setSettingsKey((k) => (k === key ? null : k));
    setEditingContentKey((k) => (k === key ? null : k));
    const timer = window.setTimeout(() => executeDeleteRef.current(key), UNDO_DELAY_MS);
    const url = deleteUrl(original);
    // Marge : c'est le minuteur, page ouverte, qui décide de l'envoi.
    const pose = url ? poserSuppression({ visitId, cible: key, url }, UNDO_DELAY_MS + 2_000).catch(() => {}) : undefined;
    pendingDeletesRef.current = [...pendingDeletesRef.current, { key, tile: original, index, timer, pose }];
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
    if (enAttente.has(key)) {
      if (hauteursRef.current.get(key) === rows) return;
      hauteursRef.current.set(key, rows);
      setHauteurs(new Map(hauteursRef.current));
      return;
    }
    const cur = tilesRef.current.find((t) => tileKey(t) === key);
    if (!cur || cur.h === rows) return;
    commitLayout(tilesRef.current.map((t) => (tileKey(t) === key ? { ...t, h: rows } : t)), false);
    // Une mesure n'est pas une décision : depuis une copie peut-être ancienne,
    // elle ne doit pas renvoyer toute la disposition par-dessus celle du serveur.
    if (horsLigne || !serveurVuRef.current) return;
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

  const persistText = async (tile: BentoTile, value: string): Promise<void> => {
    if (!isNoteType(tile.type)) return;
    const key = tileKey(tile);
    patchTileContent(tile.id, { content: value });
    if (value.length > NOTE_MAX_CHARS) {
      setSaveError(NOTE_TOO_LONG_MSG);
      throw new Error(NOTE_TOO_LONG_MSG);
    }
    const attente = enAttente.get(key);
    if (attente) {
      dirtyKeysRef.current.add(key);
      // Encore sur l'appareil : on corrige avant l'envoi. Partie entre-temps :
      // c'est une modification comme une autre.
      if (await modifierTexteCapture(attente.captureId, value)) return;
    }
    await enregistrer(key, "PATCH", `/api/visits/${visitId}/notes/${tile.id}`, { content: value });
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
    await enregistrer(`audio-${audioId}`, "PATCH", `/api/visits/${visitId}/audio/${audioId}`, { transcript, wordTimings: undefined });
  };

  const saveImage = (id: string, title: string, author: string, year: string) => {
    const trimmedTitle = title.trim() || "Sans titre";
    const y = year ? parseInt(year, 10) : null;
    patchTileContent(id, { title: trimmedTitle, author: author.trim() || null, year: y });
    // Auteur vidé → chaîne vide (acceptée par updateInspirationSchema) ;
    // année vidée → `null` (accepté depuis l'audit 2026-12-08) : les deux sont
    // bien effacés en base au lieu de revenir au rechargement.
    const body: Record<string, unknown> = { title: trimmedTitle, author: author.trim(), year: y && !Number.isNaN(y) ? y : null };
    enregistrer(`image-${id}`, "PATCH", `/api/inspirations/${id}`, body)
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
    persistModule("embed", `embeds/${id}`, { title: title.trim() || null, description: description.trim() || null });
  };

  const saveMap = (id: string, locationName: string, latitude: number, longitude: number) => {
    patchTileContent(id, { locationName, latitude, longitude });
    persistModule("map", `map/${id}`, { locationName, latitude, longitude });
  };

  const saveHighlight = (id: string, title: string, rating: number, note: string) => {
    patchTileContent(id, { title, rating, note: note.trim() || null });
    persistModule("highlight", `highlight/${id}`, { title, rating, note: note.trim() || null });
  };

  const saveChecklist = (id: string, title: string, items: { id: string; text: string; done: boolean }[]) => {
    patchTileContent(id, { title: title.trim() || null, items });
    persistModule("checklist", `checklist/${id}`, { title: title.trim() || null, items });
  };

  const saveTimeline = (id: string, title: string, events: { id: string; dateText: string; label: string; description?: string }[]) => {
    patchTileContent(id, { title: title.trim() || null, events });
    persistModule("timeline", `timeline/${id}`, { title: title.trim() || null, events });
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
    persistModule("cartel", `cartel/${id}`, patch);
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
    persistModule("ticket", `ticket/${id}`, patch);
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
    persistModule("palette", `palette/${id}`, { title: title.trim() || null, colors });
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
  // différées, hauteurs auto en attente de debounce. Le reste est déjà sur
  // l'appareil (audit 2026-12-08).
  const flushAllRef = useRef<() => void>(() => {});
  const flushAll = () => {
    for (const p of [...pendingDeletesRef.current]) executeDelete(p.key, true);
    if (autoRowsTimerRef.current) {
      window.clearTimeout(autoRowsTimerRef.current);
      autoRowsTimerRef.current = null;
      persistLayout(tilesRef.current);
    }
    copier();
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
    persistModule("checklist", `checklist/${checklistId}`, { items });
  };

  return (
    <ApercusLocauxProvider value={apercus}>
    <JournalAuthorProvider value={{ name: authorName ?? null, image: authorImage ?? null }}>
      {/* Bandeau d'échec + toasts de suppression annulable. Placés AU-DESSUS
          de la barre de capture, et au-dessus des pop-ups (z) pour rester lisibles quand
          l'échec survient depuis l'une d'elles (audit 2026-12-08). */}
      <div className="fixed left-1/2 -translate-x-1/2 z-[96] bottom-[calc(8.5rem+env(safe-area-inset-bottom))] md:bottom-[calc(5rem+env(safe-area-inset-bottom))] w-max max-w-[92vw] flex flex-col items-center gap-2 pointer-events-none">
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
              className="-my-2 -mr-3.5 w-11 h-11 shrink-0 flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
              aria-label="Fermer"
            >
              <X size={14} strokeWidth={2} />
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
              className="flex items-center gap-1.5 px-3 min-h-11 rounded-md text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface)] transition-colors"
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
          className="flex items-center gap-1.5 px-2.5 min-h-8 pointer-coarse:min-h-11 rounded-lg text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)] transition-colors touch-manipulation"
          title={readOnly ? "Reprendre l'édition du carnet" : "Parcourir le carnet en lecture seule"}
        >
          {readOnly ? <Pencil size={13} strokeWidth={1.9} /> : <BookOpen size={13} strokeWidth={1.9} />}
          {/* « Lecture » seul se confondait avec la lecture des cartels. */}
          {readOnly ? "Modifier" : "Mode lecture"}
        </button>
      </div>

      {affichees.length === 0 && (
        <p className="mb-4 px-6 py-8 text-center text-sm leading-relaxed text-[var(--text-secondary)]">
          {origine === "inconnue" && horsLigne
            ? "Ce que tu ajoutes ici rejoindra le carnet au retour du réseau."
            : "Photographie une œuvre ou un cartel : chaque prise se range ici, dans l'ordre de la visite."}
        </p>
      )}

      <SectionNav tiles={tiles} />
      <BentoGrid
        tiles={affichees}
        enAttente={enAttente}
        imagesSurPlace={horsLigne}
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

      {noteOpen && (
        <div className="fixed inset-0 z-[95]">
          <NoteRapide
            cleBrouillon={visitId}
            onClose={() => setNoteOpen(false)}
            onEnregistrer={(html, prisLe) => ajouterNoteRapide({ cible: { visitId }, html, prisLe })}
          />
        </div>
      )}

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
        onDeplacer={settingsKey && !enAttente.has(settingsKey) ? deplacer : undefined}
        position={settingsKey ? { rang: tiles.findIndex((t) => tileKey(t) === settingsKey), total: tiles.length } : undefined}
        // Recadrer, relire, revenir à la photo : c'est le serveur qui le fait,
        // il lui faut donc avoir reçu la capture.
        visitId={settingsKey && enAttente.has(settingsKey) ? undefined : visitId}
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
    </ApercusLocauxProvider>
  );
}
