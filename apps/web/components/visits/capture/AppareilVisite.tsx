"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Camera, Check, Flashlight, FlashlightOff, Loader2, Mic, PencilLine, Share, WifiOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { useBackToClose } from "@/hooks/useBackToClose";
import { VoiceMemoRecorder } from "@/components/visits/VoiceMemoRecorder";
import { useBackgroundMemo } from "@/components/visits/BackgroundMemoProvider";
import { appendLocalBlock } from "@/lib/offline/localVisits";
import { useServerReachable } from "@/lib/offline/useServerReachable";
import { useApercus } from "@/lib/offline/apercus";
import { enqueueCapture, listerFiches } from "@/lib/offline/outbox";
import { ajouterCapture, ajouterNoteRapide, relancerCapture, useCapturesVisite, type Cible, type CaptureVue } from "@/lib/capture/file";
import { preparerOcr } from "@/lib/capture/ocr";
import { detecterCadreVideo, preparerVision, StabilisateurCadre } from "@/lib/capture/vision";
import { idContenuCapture, type Cadre, type ModeCapture } from "@/lib/capture/types";
import { getImageUrl } from "@/lib/storage/urls";
import { corriger, messageDe, photoComplete, type Correction, type Corrigee } from "./corrections";
import { RecadrageModal, type SourceRecadrage } from "./RecadrageModal";
import { CoupDOeil, Pellicule, type ElementPellicule } from "./Pellicule";
import { NoteRapide } from "./NoteRapide";
import { useCamera } from "./useCamera";
import { useOccupe } from "@/lib/offline/occupe";
import { useDialogue } from "./useDialogue";

// Appareil photo du carnet de visite (docs/capture-visite.md).
//
// Une main, une salle sombre, on ne s'arrête jamais : chaque appui produit une
// photo, écrite sur l'appareil avant toute autre chose, puis l'analyse et
// l'envoi se font seuls. Rien ici n'attend le réseau, l'analyse ou la photo
// précédente. Le contour affiché n'est qu'un INDICE : le recadrage retenu est
// recalculé sur la photo elle-même.

interface Prise {
  cle: string;
  prisLe: number;
  mode: ModeCapture;
  vignette: string | null;
  blob: Blob | null;
  originalUrl: string | null;
  etat: "ecriture" | "gardee" | "echec";
  motif?: string;
  id?: string;
}

/** Originaux gardés en mémoire pour le coup d'œil « Origine ». */
const ORIGINAUX_MAX = 12;
/** Écriture locale anormalement longue (IndexedDB bloqué) : on alerte. */
const DELAI_ECRITURE_MS = 12_000;
const CADENCE_MS = 250;

const MODES: { mode: ModeCapture; nom: string; aide: string }[] = [
  { mode: "oeuvre", nom: "Œuvre", aide: "Toujours une photo, recadrée sur l'œuvre" },
  { mode: "auto", nom: "Auto", aide: "Reconnaît seul l'œuvre ou le texte" },
  { mode: "texte", nom: "Texte", aide: "Cartel ou panneau, lu en entier" },
];

const mouvementReduit = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

export function AppareilVisite({ open, onClose, cible, titre }: {
  open: boolean;
  onClose: () => void;
  cible: Cible;
  /** Titre par défaut des photos (nom de la visite). */
  titre?: string;
}) {
  const [prises, setPrises] = useState<Prise[]>([]);
  const vues = useCapturesVisite(cible);
  const echecs = prises.filter((p) => p.etat === "echec");

  const maj = useCallback((cle: string, patch: Partial<Prise>) => {
    setPrises((l) => l.map((p) => (p.cle === cle ? { ...p, ...patch } : p)));
  }, []);

  /** Écrit la photo sur l'appareil. Indépendant de l'écran : fermer l'appareil
   *  photo pendant l'écriture n'interrompt rien. */
  const garder = useCallback(async (cle: string, blob: Blob, mode: ModeCapture, prisLe: number) => {
    maj(cle, { etat: "ecriture", motif: undefined });
    const alerte = window.setTimeout(() => {
      maj(cle, { etat: "echec", motif: "L'écriture sur le téléphone ne répond pas." });
      navigator.vibrate?.([200, 100, 200]);
    }, DELAI_ECRITURE_MS);
    try {
      const id = await ajouterCapture({ cible, blob, mode, prisLe, titre });
      maj(cle, { etat: "gardee", id, motif: undefined });
    } catch (err) {
      maj(cle, { etat: "echec", motif: err instanceof Error && err.message ? err.message : "Le téléphone a refusé d'enregistrer la photo." });
      navigator.vibrate?.([200, 100, 200]);
    } finally {
      window.clearTimeout(alerte);
    }
  }, [cible, titre, maj]);

  const ajouter = useCallback((photo: Blob | Promise<Blob>, mode: ModeCapture, prisLe: number, vignette: string | null) => {
    const cle = crypto.randomUUID();
    setPrises((l) => {
      // Au-delà des dernières, on rend la mémoire (la photo, elle, est gardée).
      const gardees = l.filter((p) => p.etat === "gardee" && p.originalUrl);
      const aLiberer = new Set(gardees.slice(0, Math.max(0, gardees.length - ORIGINAUX_MAX + 1)).map((p) => p.cle));
      const allege = l.map((p) => {
        if (!aLiberer.has(p.cle)) return p;
        if (p.originalUrl) URL.revokeObjectURL(p.originalUrl);
        return { ...p, blob: null, originalUrl: null };
      });
      return [...allege, { cle, prisLe, mode, vignette, blob: null, originalUrl: null, etat: "ecriture" }];
    });
    void (async () => {
      let blob: Blob;
      try { blob = await photo; } catch {
        maj(cle, { etat: "echec", motif: "La photo n'a pas pu être lue — reprends-la." });
        navigator.vibrate?.([200, 100, 200]);
        return;
      }
      maj(cle, { blob, originalUrl: URL.createObjectURL(blob) });
      await garder(cle, blob, mode, prisLe);
    })();
  }, [garder, maj]);

  /** Refermé : les originaux à l'abri n'ont plus à occuper la mémoire. */
  const fermer = useCallback(() => {
    setPrises((l) => l.map((p) => {
      if (p.etat !== "gardee" || !p.originalUrl) return p;
      URL.revokeObjectURL(p.originalUrl);
      return { ...p, blob: null, originalUrl: null };
    }));
    onClose();
  }, [onClose]);

  const reessayer = useCallback((liste: Prise[]) => {
    for (const p of liste) {
      if (p.blob) void garder(p.cle, p.blob, p.mode, p.prisLe);
      else setPrises((l) => l.filter((x) => x.cle !== p.cle));
    }
  }, [garder]);

  // Libère les URL au démontage.
  const prisesRef = useRef(prises);
  useEffect(() => { prisesRef.current = prises; }, [prises]);
  useEffect(() => () => { prisesRef.current.forEach((p) => { if (p.originalUrl) URL.revokeObjectURL(p.originalUrl); }); }, []);

  // Une photo pas encore à l'abri : le navigateur prévient avant de quitter.
  const aRisque = prises.some((p) => p.etat !== "gardee");
  useEffect(() => {
    if (!aRisque) return;
    const garde = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", garde);
    return () => window.removeEventListener("beforeunload", garde);
  }, [aRisque]);

  // Une capture envoyée quitte la file dès que sa tuile est dans le carnet ;
  // ici, elle reste visible : on vient de la prendre, on veut la revoir.
  const [memoire, setMemoire] = useState<Map<string, { vue: CaptureVue; cadre?: Cadre | null }>>(() => new Map());
  const memoireRef = useRef(memoire);
  useEffect(() => { memoireRef.current = memoire; }, [memoire]);
  const apercus = useApercus();
  useEffect(() => {
    if (vues.length === 0) return;
    let vivant = true;
    void listerFiches().catch(() => []).then((fiches) => {
      if (!vivant) return;
      const cadres = new Map(fiches.map((f) => [f.id, f.analyse ? f.analyse.cadre : undefined]));
      setMemoire((m) => {
        const n = new Map(m);
        for (const vue of vues) n.set(vue.id, { vue, cadre: cadres.get(vue.id) ?? m.get(vue.id)?.cadre ?? cadres.get(vue.id) });
        return n;
      });
    });
    return () => { vivant = false; };
  }, [vues]);

  // ── Corrections demandées depuis une vignette ──
  // Elles se terminent même si l'on referme tout : on reprend des photos sans
  // attendre la lecture d'un texte.
  const [corrections, setCorrections] = useState<Map<string, { enCours?: Correction; faite?: Corrigee; cadreConnu?: Cadre | null; refus?: string }>>(() => new Map());
  const blobDe = useCallback((id: string) => prisesRef.current.find((p) => p.id === id)?.blob ?? null, []);
  const corrigerPrise = useCallback(async (id: string, c: Correction) => {
    const noter = (f: (avant: { faite?: Corrigee; cadreConnu?: Cadre | null }) => { enCours?: Correction; faite?: Corrigee; cadreConnu?: Cadre | null; refus?: string }) =>
      setCorrections((m) => new Map(m).set(id, f(m.get(id) ?? {})));
    noter(({ faite, cadreConnu }) => ({ faite, enCours: c, cadreConnu: cadreConnu ?? memoireRef.current.get(id)?.cadre }));
    try {
      const faite = await corriger(cible, id, c, blobDe(id));
      noter(({ cadreConnu }) => ({ faite, cadreConnu: faite.cadre ?? cadreConnu }));
    } catch (err) {
      noter(({ faite, cadreConnu }) => ({ faite, cadreConnu, refus: messageDe(err) }));
      throw err;
    }
  }, [cible, blobDe]);
  const photoDe = useCallback((id: string) => photoComplete(id, blobDe(id)), [blobDe]);

  const elements = useMemo<ElementPellicule[]>(() => {
    const presentes = new Map(vues.map((v) => [v.id, v]));
    const deSession = new Set(prises.map((p) => p.id).filter(Boolean));
    const liste: ElementPellicule[] = prises.flatMap((p) => {
      const souvenir = p.id ? memoire.get(p.id) : undefined;
      // Sortie de la file = arrivée dans le carnet.
      const vive = p.id ? presentes.get(p.id) : undefined;
      // … sauf une capture refusée, qui n'en sort que si on l'a abandonnée.
      if (!vive && souvenir?.vue.etat === "refusee") return [];
      const vue = vive ?? (souvenir ? { ...souvenir.vue, etat: "envoyee" as const } : undefined);
      const apercuUrl = p.id ? apercus.url(idContenuCapture(p.id)) : null;
      return {
        cle: p.cle,
        prisLe: p.prisLe,
        etat: p.etat !== "gardee" ? p.etat : vue?.etat ?? "analyse",
        vignette: apercuUrl ?? p.vignette ?? p.originalUrl,
        originalUrl: p.originalUrl,
        cadre: souvenir?.cadre,
        vue: p.motif
          ? { ...(vue ?? { id: p.cle, prisLe: p.prisLe, etat: "refusee" as const }), apercuUrl, erreur: p.motif }
          : vue && { ...vue, apercuUrl },
      };
    });
    for (const v of vues) {
      if (deSession.has(v.id)) continue;
      liste.push({ cle: v.id, prisLe: v.prisLe, etat: v.etat, vignette: v.apercuUrl, originalUrl: null, cadre: memoire.get(v.id)?.cadre, vue: v });
    }
    // Notes et mémos arrivés dans le carnet : ils ne s'évanouissent pas non plus.
    for (const [id, { vue }] of memoire) {
      if (deSession.has(id) || presentes.has(id) || vue.etat !== "envoyee") continue;
      liste.push({ cle: id, prisLe: vue.prisLe, etat: "envoyee", vignette: apercus.url(idContenuCapture(id)) ?? vue.apercuUrl, originalUrl: null, cadre: memoire.get(id)?.cadre, vue });
    }
    return liste.sort((a, b) => a.prisLe - b.prisLe).slice(-40).map((e) => {
      const c = e.vue && corrections.get(e.vue.id);
      const f = c?.faite;
      if (!c) return { ...e, cadreConnu: e.cadre };
      const base = { ...e, cadreConnu: c.cadreConnu ?? e.cadre, correction: c.enCours, refus: c.refus };
      if (!f) return base;
      const apercuUrl = f.thumbnailKey ? getImageUrl(f.thumbnailKey) : e.vue!.apercuUrl;
      return { ...base, cadre: f.cadre, vignette: apercuUrl ?? e.vignette, vue: { ...e.vue!, nature: f.nature, texteHtml: f.html, apercuUrl } };
    });
  }, [prises, vues, memoire, apercus, corrections]);

  if (typeof document === "undefined") return null;

  const alerte = echecs.length > 0 && (
    <AlerteEchec
      echecs={echecs}
      onReessayer={() => reessayer(echecs)}
      onRetirer={(cles) => setPrises((l) => l.filter((p) => {
        if (!cles.includes(p.cle) || p.etat !== "echec") return true;
        if (p.originalUrl) URL.revokeObjectURL(p.originalUrl);
        return false;
      }))}
    />
  );

  return createPortal(
    <>
      {open && (
        <Ecran
          onClose={fermer}
          cible={cible}
          titre={titre}
          elements={elements}
          alerte={alerte}
          onPhoto={ajouter}
          onCorriger={corrigerPrise}
          photoDe={photoDe}
          onReessayer={(e) => {
            if (e.etat === "refusee" && e.vue) void relancerCapture(e.vue.id);
            else reessayer(prises.filter((p) => p.cle === e.cle));
          }}
        />
      )}
      {/* Appareil photo refermé : l'alerte, elle, ne disparaît pas. */}
      {!open && alerte && (
        <div className="fixed inset-x-3 z-[96] md:max-w-md md:mx-auto" style={{ top: "calc(0.75rem + env(safe-area-inset-top))" }}>{alerte}</div>
      )}
    </>,
    document.body,
  );
}

/** Une photo qui n'est NULLE PART : la seule situation où l'on crie. */
function AlerteEchec({ echecs, onReessayer, onRetirer }: { echecs: Prise[]; onReessayer: () => void; onRetirer: (cles: string[]) => void }) {
  const n = echecs.length;
  const fichiers = echecs.flatMap((p, i) => (p.blob ? [new File([p.blob], `visite-${p.prisLe}-${i}.jpg`, { type: p.blob.type || "image/jpeg" })] : []));
  const motifs = Array.from(new Set(echecs.map((p) => p.motif).filter(Boolean))).join(" ");

  // Copies déposées dans les téléchargements : rien ne dit qu'elles y sont
  // arrivées, c'est à l'utilisateur de le constater avant de retirer.
  const [exportees, setExportees] = useState<string[]>([]);
  const aVerifier = echecs.length > 0 && echecs.every((p) => exportees.includes(p.cle));

  const exporter = async () => {
    // Une autre photo peut échouer pendant le partage : on ne retire que celles-ci.
    const cles = echecs.filter((p) => p.blob).map((p) => p.cle);
    const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
    if (nav.canShare?.({ files: fichiers })) {
      try { await nav.share({ files: fichiers }); onRetirer(cles); } catch { /* annulé : l'alerte reste */ }
      return;
    }
    for (const f of fichiers) {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(f);
      a.download = f.name;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    }
    setExportees(cles);
  };

  return (
    <div role="alert" className="rounded-2xl bg-[#d92d20] text-white p-4 shadow-2xl shadow-black/60">
      <div className="flex items-start gap-3">
        <AlertTriangle size={22} strokeWidth={2.2} className="flex-shrink-0 mt-0.5" />
        <div className="min-w-0">
          <p className="text-base font-semibold leading-snug">{n > 1 ? `${n} photos ne sont PAS enregistrées` : "Cette photo n'est PAS enregistrée"}</p>
          <p className="text-sm leading-snug mt-1 text-white/95">{aVerifier ? "Vérifie qu'elles sont bien dans tes téléchargements avant de les retirer d'ici." : <>{motifs} {fichiers.length > 0 && "Garde l'app ouverte tant que ce n'est pas réglé."}</>}</p>
        </div>
      </div>
      <div className="flex gap-2 mt-3">
        <button type="button" onClick={onReessayer} className="flex-1 h-12 rounded-full bg-white text-[#b42318] text-sm font-semibold">{fichiers.length > 0 ? "Réessayer" : "Compris"}</button>
        {aVerifier ? (
          <button type="button" onClick={() => onRetirer(exportees)} className="flex-1 h-12 rounded-full bg-black/25 text-white text-sm font-medium">C&apos;est exporté</button>
        ) : fichiers.length > 0 && (
          <button type="button" onClick={exporter} className="flex-1 h-12 rounded-full bg-black/25 text-white text-sm font-medium flex items-center justify-center gap-2"><Share size={16} strokeWidth={2} /> Exporter</button>
        )}
      </div>
    </div>
  );
}

function Ecran({ onClose, cible, titre, elements, alerte, onPhoto, onReessayer, onCorriger, photoDe }: {
  onClose: () => void;
  cible: Cible;
  titre?: string;
  elements: ElementPellicule[];
  alerte: React.ReactNode;
  onPhoto: (photo: Blob | Promise<Blob>, mode: ModeCapture, prisLe: number, vignette: string | null) => void;
  onReessayer: (e: ElementPellicule) => void;
  onCorriger: (id: string, c: Correction) => Promise<void>;
  photoDe: (id: string) => Promise<Blob>;
}) {
  const boiteRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<ModeCapture>("auto");
  const [memoOuvert, setMemoOuvert] = useState(false);
  const [noteOuverte, setNoteOuverte] = useState(false);
  const [regardee, setRegardee] = useState<string | null>(null);
  const [avis, setAvis] = useState<string | null>(null);
  const [prisesEnCours, setPrisesEnCours] = useState(0);
  const horsLigne = useServerReachable() === false;
  const bg = useBackgroundMemo();
  const camera = useCamera(true, videoRef, memoOuvert);
  const { etat } = camera;

  useBackToClose(true, onClose);
  useOccupe("appareil-photo");
  useDialogue(boiteRef, { actif: true, suspendu: memoOuvert, onEchap: onClose });
  useEcranAllume();
  useEffect(() => { preparerVision(); void Promise.resolve(preparerOcr()).catch(() => {}); }, []);

  // PWA Android installée : le manifeste verrouille le portrait. On libère la
  // rotation le temps de l'appareil photo — un panneau se prend en paysage,
  // et une image couchée ne se lit pas. Sans effet là où l'API manque (iOS).
  useEffect(() => {
    const o = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
    try { void o?.lock?.("any")?.catch(() => {}); } catch { /* non pris en charge */ }
    return () => { try { o?.unlock?.(); } catch { /* idem */ } };
  }, []);

  const avisTimer = useRef<number | undefined>(undefined);
  const dire = useCallback((m: string, duree = 2600) => {
    window.clearTimeout(avisTimer.current);
    setAvis(m);
    avisTimer.current = window.setTimeout(() => setAvis(null), duree);
  }, []);
  useEffect(() => () => window.clearTimeout(avisTimer.current), []);
  const messageMemo = bg?.error ?? null;
  const [memoLu, setMemoLu] = useState<string | null>(null);
  useEffect(() => {
    if (!messageMemo) return;
    const t = window.setTimeout(() => setMemoLu(messageMemo), 6000);
    return () => window.clearTimeout(t);
  }, [messageMemo]);

  // La caméra tarde (iOS au retour d'arrière-plan) : on propose une issue au
  // lieu de laisser un écran noir muet.
  const [traine, setTraine] = useState(false);
  useEffect(() => {
    if (etat !== "demarrage") return;
    const t = window.setTimeout(() => setTraine(true), 6000);
    return () => { window.clearTimeout(t); setTraine(false); };
  }, [etat]);

  // ── Déclencheur ──
  const eclairRef = useRef<HTMLDivElement>(null);
  const declencher = () => {
    const prisLe = Date.now();
    if (etat === "erreur") { inputRef.current?.click(); return; }
    const d = camera.declencher();
    if (!d) { dire("L'appareil photo se réveille…"); return; }
    navigator.vibrate?.(18);
    eclairRef.current?.animate(
      mouvementReduit()
        ? [{ opacity: 0.35 }, { opacity: 0 }]
        : [{ opacity: 0.9 }, { opacity: 0 }],
      { duration: mouvementReduit() ? 90 : 200, easing: "ease-out" },
    );
    onPhoto(d.photo, mode, prisLe, d.vignetteUrl);
    setPrisesEnCours((n) => n + 1);
    d.photo.catch(() => {}).finally(() => setPrisesEnCours((n) => n - 1));
  };
  // À l'APPUI, pas au relâchement : l'instant photographié est celui du geste.
  // Le `click` qui suit est ignoré ; clavier et lecteurs d'écran, qui
  // n'envoient que lui, passent par là.
  const parPointeur = useRef(false);
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    // Repli (input fichier) : iOS n'ouvre le sélecteur que sur un `click`.
    if (etat === "erreur") return;
    parPointeur.current = true;
    declencher();
  };
  const onClick = () => {
    if (parPointeur.current) { parPointeur.current = false; return; }
    declencher();
  };

  const onFichiers = (e: React.ChangeEvent<HTMLInputElement>) => {
    const liste = Array.from(e.target.files ?? []);
    e.target.value = "";
    const t = Date.now();
    liste.forEach((f, i) => onPhoto(f, mode, t + i, null));
  };

  // ── Mémo vocal ──
  const onMemo = (blob: Blob, durationSec: number) => {
    if ("visitId" in cible && bg) {
      bg.processMemo(blob, durationSec);
      dire("Mémo ajouté — il se transcrit tout seul.");
      return;
    }
    const filename = `memo-${Date.now()}.${blob.type.split(";")[0].split("/")[1] || "webm"}`;
    const ecriture: Promise<unknown> = "visitId" in cible
      ? enqueueCapture({ kind: "memo", visitId: cible.visitId, blob, filename, durationSec })
      : appendLocalBlock(cible.localVisitId, { type: "memo", blob, filename, durationSec });
    ecriture.then(
      () => dire("Mémo gardé."),
      (err) => { navigator.vibrate?.([200, 100, 200]); dire(`Mémo NON enregistré : ${err instanceof Error ? err.message : "stockage indisponible"}`, 12_000); },
    );
  };

  const element = regardee ? elements.find((e) => e.cle === regardee) ?? null : null;

  // ── Corriger depuis la vignette ──
  const demander = (e: ElementPellicule, c: Correction) => {
    if (!e.vue) return;
    // Coup d'œil refermé entre-temps : le viseur dit que rien n'a changé.
    onCorriger(e.vue.id, c).catch((err) => { navigator.vibrate?.([60, 60, 60]); dire(messageDe(err), 5000); });
  };
  const [aRecadrer, setARecadrer] = useState<SourceRecadrage | null>(null);
  const recadrer = (e: ElementPellicule) => {
    const id = e.vue?.id;
    if (!id) return;
    const cadre = e.cadre ?? null;
    setARecadrer({
      charger: async () => {
        const image = new Image();
        image.src = URL.createObjectURL(await photoDe(id));
        await image.decode();
        return { image, cadre };
      },
      enregistrer: (c) => onCorriger(id, { vers: "oeuvre", cadre: c }),
    });
  };
  const couvert = !!element || noteOuverte || memoOuvert;
  const nonGardees = elements.filter((e) => e.etat === "echec").length;
  const enAttente = elements.filter((e) => e.etat !== "envoyee" && e.etat !== "echec" && e.etat !== "refusee").length;
  const refusees = elements.filter((e) => e.etat === "refusee").length;

  const btnRond = "w-12 h-12 rounded-full bg-white/[0.12] text-white flex items-center justify-center active:scale-95 active:bg-white/25 transition-[transform,background-color]";

  return (
    <div
      ref={boiteRef}
      role="dialog"
      aria-modal="true"
      aria-label="Appareil photo de la visite"
      tabIndex={-1}
      onKeyDown={(e) => { if (e.key === " " && e.target === boiteRef.current) { e.preventDefault(); if (!e.repeat) declencher(); } }}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed inset-0 z-[68] bg-black text-white outline-none select-none overflow-hidden overscroll-none touch-manipulation [-webkit-touch-callout:none] [-webkit-tap-highlight-color:transparent] [&_button:focus-visible]:outline-2! [&_button:focus-visible]:outline-[#7db4ff]!"
    >
      <div
        className="absolute inset-0 flex flex-col landscape:flex-row"
        inert={!!element || noteOuverte}
        style={{
          paddingTop: "env(safe-area-inset-top)",
          paddingLeft: "env(safe-area-inset-left)",
          paddingRight: "env(safe-area-inset-right)",
          paddingBottom: "env(safe-area-inset-bottom)",
        }}
      >
        <div className="flex-1 min-h-0 min-w-0 flex flex-col">
          <Entete className="landscape:hidden" titre={titre} horsLigne={horsLigne} enAttente={enAttente} nonGardees={nonGardees} refusees={refusees} total={elements.length} />
          <Viseur
            videoRef={videoRef}
            eclairRef={eclairRef}
            camera={camera}
            enPause={couvert || prisesEnCours > 0}
            avis={avis ?? (messageMemo !== memoLu ? messageMemo : null)}
            contour={mode !== "texte"}
            traine={traine}
            onRepli={() => inputRef.current?.click()}
          />
        </div>

        <div className="flex-shrink-0 landscape:w-[20rem] lg:landscape:w-[22rem] flex flex-col landscape:justify-end landscape:h-full pb-3 landscape:min-h-0">
          <Entete className="hidden landscape:flex landscape:mb-auto" titre={titre} horsLigne={horsLigne} enAttente={enAttente} nonGardees={nonGardees} refusees={refusees} total={elements.length} />
          {alerte ? <div className="px-3 pt-2">{alerte}</div> : <Pellicule elements={elements} horsLigne={horsLigne} onOuvrir={setRegardee} />}
          <SelecteurMode mode={mode} onChange={(m) => { setMode(m); dire(MODES.find((x) => x.mode === m)!.aide, 1800); }} />
          <div className="grid grid-cols-[1fr_auto_1fr] items-center px-4 landscape:px-3 pt-3 landscape:pt-2 pb-1">
            <div className="flex items-center gap-2.5 landscape:gap-1.5">
              <button type="button" onClick={() => setMemoOuvert(true)} aria-label="Mémo vocal" title="Mémo vocal" className={btnRond}><Mic size={20} strokeWidth={1.9} /></button>
              <button type="button" onClick={() => setNoteOuverte(true)} aria-label="Note rapide" title="Note rapide" className={btnRond}><PencilLine size={19} strokeWidth={1.9} /></button>
            </div>
            <button
              type="button"
              onPointerDown={onPointerDown}
              onClick={onClick}
              aria-label={etat === "erreur" ? "Ouvrir l'appareil photo du téléphone" : "Prendre la photo"}
              className={cn(
                "group relative w-[78px] h-[78px] landscape:w-[70px] landscape:h-[70px] lg:landscape:w-[84px] lg:landscape:h-[84px] rounded-full border-[4px] border-white p-[5px] touch-none transition-opacity",
                etat === "demarrage" && "opacity-45",
              )}
            >
              <span className="w-full h-full rounded-full bg-white flex items-center justify-center text-black transition-transform duration-75 group-active:scale-[0.84]">
                {etat === "erreur" && <Camera size={26} strokeWidth={1.8} />}
              </span>
            </button>
            <div className="flex justify-end">
              <button type="button" onClick={onClose} aria-label="Fini, revenir au carnet" className="h-12 min-w-12 px-4 max-lg:landscape:px-0 rounded-full bg-white/[0.12] text-white text-sm font-medium flex items-center justify-center gap-1.5 active:scale-95 active:bg-white/25 transition-[transform,background-color]">
                <Check size={18} strokeWidth={2.3} /> <span className="max-lg:landscape:hidden">Fini</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Annonces : les états qui durent, pas le décompte de chaque photo. */}
      <p role="status" className="sr-only">
        {nonGardees > 0 ? "" : horsLigne ? "Hors ligne, tout est gardé sur l'appareil" : refusees > 0 ? "Des photos sont à revoir" : elements.length > 0 && enAttente === 0 ? "Tout est dans le carnet" : ""}
      </p>
      <input ref={inputRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={onFichiers} />

      {element && (
        <CoupDOeil
          key={element.cle}
          element={element}
          horsLigne={horsLigne}
          onClose={() => setRegardee(null)}
          onCorriger={(c) => demander(element, c)}
          onRecadrer={() => recadrer(element)}
          onReessayer={element.etat === "echec" || element.etat === "refusee" ? () => { onReessayer(element); setRegardee(null); } : undefined}
        />
      )}
      {aRecadrer && <RecadrageModal source={aRecadrer} onClose={() => setARecadrer(null)} onSaved={() => setARecadrer(null)} />}
      {noteOuverte && (
        <NoteRapide
          cleBrouillon={"visitId" in cible ? cible.visitId : cible.localVisitId}
          onClose={() => setNoteOuverte(false)}
          onEnregistrer={(html, prisLe) => ajouterNoteRapide({ cible, html, prisLe })}
        />
      )}
      <VoiceMemoRecorder open={memoOuvert} onClose={() => setMemoOuvert(false)} onRecorded={onMemo} />
    </div>
  );
}

/** Où l'on est, et si tout est à l'abri — dit calmement. */
function Entete({ titre, horsLigne, enAttente, nonGardees, refusees, total, className }: { titre?: string; horsLigne: boolean; enAttente: number; nonGardees: number; refusees: number; total: number; className?: string }) {
  let etat: React.ReactNode = null;
  // Ne jamais rassurer à tort : « tout est gardé » seulement si c'est vrai.
  if (nonGardees > 0) etat = <span className="text-red-300 flex items-center gap-1.5"><AlertTriangle size={12} strokeWidth={2.4} /> {nonGardees} non enregistrée{nonGardees > 1 ? "s" : ""}</span>;
  else if (horsLigne) etat = <><WifiOff size={12} strokeWidth={2.2} /> Hors ligne — tout est gardé</>;
  else if (enAttente > 0) etat = <><Loader2 size={12} strokeWidth={2.4} className="animate-spin" /> {enAttente} en route vers le carnet</>;
  else if (refusees > 0) etat = <span className="text-red-300 flex items-center gap-1.5"><AlertTriangle size={12} strokeWidth={2.4} /> {refusees} à revoir, gardée{refusees > 1 ? "s" : ""} sur l&apos;appareil</span>;
  else if (total > 0) etat = <><Check size={12} strokeWidth={2.6} /> Tout est dans le carnet</>;
  return (
    <div className={cn("flex-shrink-0 min-h-12 landscape:min-h-14 px-4 py-1.5 flex flex-col items-center justify-center text-center", className)}>
      {titre && <p className="text-[13px] font-medium text-white/90 truncate max-w-full">{titre}</p>}
      <p className="text-xs text-white/65 flex items-center gap-1.5 min-h-4">{etat}</p>
    </div>
  );
}

function SelecteurMode({ mode, onChange }: { mode: ModeCapture; onChange: (m: ModeCapture) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const auClavier = (e: React.KeyboardEvent) => {
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const i = (MODES.findIndex((m) => m.mode === mode) + d + MODES.length) % MODES.length;
    onChange(MODES[i].mode);
    ref.current?.querySelectorAll<HTMLButtonElement>("button")[i]?.focus();
  };
  return (
    <div ref={ref} role="radiogroup" aria-label="Type de capture" onKeyDown={auClavier} className="flex justify-center gap-1 px-4 mt-1">
      {MODES.map((m) => (
        <button
          key={m.mode}
          type="button"
          role="radio"
          aria-checked={mode === m.mode}
          tabIndex={mode === m.mode ? 0 : -1}
          title={m.aide}
          onClick={() => onChange(m.mode)}
          className="h-11 px-1 flex items-center"
        >
          <span className={cn("h-8 px-4 rounded-full text-sm flex items-center transition-colors", mode === m.mode ? "bg-white text-black font-medium" : "text-white/70")}>{m.nom}</span>
        </button>
      ))}
    </div>
  );
}

function Viseur({ videoRef, eclairRef, camera, enPause, contour, avis, traine, onRepli }: {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  eclairRef: React.RefObject<HTMLDivElement | null>;
  camera: ReturnType<typeof useCamera>;
  enPause: boolean;
  /** En mode Texte la photo reste entière : montrer un cadre serait mentir. */
  contour: boolean;
  avis: string | null;
  traine: boolean;
  onRepli: () => void;
}) {
  const { etat, erreur, capacites, dimensions, zoom } = camera;
  const zoneRef = useRef<HTMLDivElement>(null);
  const [zone, setZone] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const z = zoneRef.current;
    if (!z) return;
    const ro = new ResizeObserver(() => setZone({ w: z.clientWidth, h: z.clientHeight }));
    ro.observe(z);
    return () => ro.disconnect();
  }, []);

  // Le viseur montre EXACTEMENT ce qui sera photographié : jamais de rognage.
  const boite = useMemo(() => {
    if (!zone) return null;
    const d = dimensions ?? (zone.h > zone.w ? { w: 3, h: 4 } : { w: 4, h: 3 });
    const e = Math.min(zone.w / d.w, zone.h / d.h);
    return { w: Math.round(d.w * e), h: Math.round(d.h * e) };
  }, [zone, dimensions]);

  const polyRef = useRef<SVGGElement>(null);
  const trouve = useContour(videoRef, polyRef, etat === "prete" && !enPause && contour);

  // ── Gestes : pincer = zoom, toucher = mise au point ──
  const doigts = useRef(new Map<number, { x: number; y: number }>());
  const pincement = useRef<{ ecart: number; zoom: number } | null>(null);
  const appui = useRef<{ x: number; y: number; t: number } | null>(null);
  const [mire, setMire] = useState<{ x: number; y: number; n: number } | null>(null);
  const ecart = () => { const [a, b] = [...doigts.current.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  const surAppui = (e: React.PointerEvent) => {
    doigts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (doigts.current.size === 2) { pincement.current = { ecart: ecart(), zoom }; appui.current = null; }
    else if (doigts.current.size === 1) appui.current = { x: e.clientX, y: e.clientY, t: Date.now() };
  };
  const surMouvement = (e: React.PointerEvent) => {
    if (!doigts.current.has(e.pointerId)) return;
    doigts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const p = pincement.current, z = capacites.zoom;
    if (!p || !z || doigts.current.size !== 2 || p.ecart < 1) return;
    void camera.setZoom(Math.round(Math.min(z.max, Math.max(z.min, (p.zoom * ecart()) / p.ecart)) * 20) / 20);
  };
  const surLache = (e: React.PointerEvent) => {
    doigts.current.delete(e.pointerId);
    if (doigts.current.size < 2) pincement.current = null;
    const a = appui.current;
    appui.current = null;
    if (!a || e.type !== "pointerup" || !capacites.miseAuPoint || Date.now() - a.t > 350 || Math.hypot(e.clientX - a.x, e.clientY - a.y) > 12) return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    setMire({ x, y, n: Date.now() });
    void camera.viser(x, y);
  };
  useEffect(() => {
    if (!mire) return;
    const t = window.setTimeout(() => setMire(null), 900);
    return () => window.clearTimeout(t);
  }, [mire]);

  const x2 = capacites.zoom && capacites.zoom.max >= 2;

  return (
    <div ref={zoneRef} className="relative flex-1 min-h-0 flex items-center justify-center overflow-hidden">
      <div
        className="relative overflow-hidden bg-[#111] touch-none"
        style={boite ? { width: boite.w, height: boite.h } : { width: "100%", height: "100%" }}
        onPointerDown={surAppui}
        onPointerMove={surMouvement}
        onPointerUp={surLache}
        onPointerCancel={surLache}
        onPointerLeave={surLache}
      >
        <video ref={videoRef} playsInline muted autoPlay disablePictureInPicture aria-hidden className={cn("absolute inset-0 w-full h-full object-contain transition-opacity duration-200", etat === "prete" ? "opacity-100" : "opacity-0")} />
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden className={cn("absolute inset-0 w-full h-full pointer-events-none transition-opacity duration-150", trouve && etat === "prete" ? "opacity-100" : "opacity-0")}>
          <g ref={polyRef} fill="none" strokeLinejoin="round">
            <polygon stroke="rgba(0,0,0,0.6)" strokeWidth={6} vectorEffect="non-scaling-stroke" />
            {/* Jaune : ni le blanc des murs, ni la plupart des toiles. */}
            <polygon stroke="#ffd84d" strokeWidth={2.5} vectorEffect="non-scaling-stroke" />
          </g>
        </svg>
        {mire && <span key={mire.n} aria-hidden className="absolute w-16 h-16 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white/90 pointer-events-none" style={{ left: `${mire.x * 100}%`, top: `${mire.y * 100}%` }} />}
        <div ref={eclairRef} aria-hidden className="absolute inset-0 bg-black opacity-0 pointer-events-none" />

        {etat === "demarrage" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 px-8 text-center">
            <Loader2 size={24} className="animate-spin text-white/60" />
            <p role="status" className="text-sm text-white/70">{traine ? "L'appareil photo tarde à répondre." : "Ouverture de l'appareil photo…"}</p>
            {!traine && <p className="text-xs text-white/65 leading-relaxed max-w-[17rem]">Si le téléphone demande l&apos;accès à l&apos;appareil photo, autorise-le.</p>}
            {traine && (
              <div className="flex flex-wrap justify-center gap-2">
                <button type="button" onClick={() => { void camera.reouvrir(); }} className="h-11 px-5 rounded-full bg-white text-black text-sm font-medium">Relancer</button>
                <button type="button" onClick={onRepli} className="h-11 px-5 rounded-full bg-white/15 text-white text-sm">Appareil du téléphone</button>
              </div>
            )}
          </div>
        )}
        {etat === "erreur" && erreur && (
          <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-7 text-center overflow-y-auto">
            <p className="text-base font-medium">{erreur.titre}</p>
            <p className="text-sm text-white/75 leading-relaxed max-w-sm">{erreur.detail}</p>
            <p className="text-sm text-white/75 leading-relaxed max-w-sm">En attendant, l&apos;appareil du téléphone fait pareil : recadrage, lecture et rangement automatiques.</p>
            <div className="flex flex-wrap justify-center gap-2 mt-2">
              <button type="button" onClick={onRepli} className="h-12 px-5 rounded-full bg-white text-black text-sm font-medium flex items-center gap-2"><Camera size={17} strokeWidth={2} /> Appareil du téléphone</button>
              <button type="button" onClick={() => { void camera.reouvrir(); }} className="h-12 px-5 rounded-full bg-white/15 text-white text-sm">Réessayer</button>
            </div>
          </div>
        )}

        {etat === "prete" && (
          <div className="absolute inset-x-0 bottom-0 p-2.5 flex items-end justify-center pointer-events-none">
            {x2 && (
              <div role="group" aria-label="Zoom" className="pointer-events-auto flex rounded-full bg-black/65 backdrop-blur-sm" onPointerDown={(e) => e.stopPropagation()}>
                {[1, 2].map((z) => {
                  const actif = z === 2 ? zoom >= 1.5 : zoom < 1.5;
                  return (
                    <button key={z} type="button" aria-pressed={actif} aria-label={`Zoom ${z} fois`} onClick={() => { void camera.setZoom(z); }} className="w-11 h-11 flex items-center justify-center">
                      <span className={cn("h-8 min-w-8 px-1 rounded-full text-xs tabular-nums flex items-center justify-center", actif ? "bg-white text-black font-semibold" : "text-white/90")}>
                        {actif && zoom !== z ? zoom.toLocaleString("fr-FR", { maximumFractionDigits: 1 }) : z}×
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            {capacites.torche && (
              <button
                type="button"
                aria-pressed={camera.torche}
                aria-label="Lampe"
                title={camera.torche ? "Éteindre la lampe" : "Allumer la lampe"}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => { void camera.setTorche(!camera.torche); }}
                className={cn("pointer-events-auto absolute right-2.5 bottom-2.5 w-11 h-11 rounded-full flex items-center justify-center backdrop-blur-sm", camera.torche ? "bg-white text-black" : "bg-black/65 text-white")}
              >
                {camera.torche ? <Flashlight size={18} strokeWidth={2} /> : <FlashlightOff size={18} strokeWidth={2} />}
              </button>
            )}
          </div>
        )}
        <div aria-live="polite" className="absolute inset-x-3 top-3 flex justify-center pointer-events-none">
          {avis && <p className="rounded-full bg-black/70 px-4 py-2 text-[13px] leading-snug text-white text-center">{avis}</p>}
        </div>
      </div>
    </div>
  );
}

/** Au-delà (fraction de l'image), ce n'est plus le même cadre qui bouge. */
const SAUT = 0.04;
const FONDU_MS = 150;

/**
 * Contour de l'œuvre en direct. La cadence s'adapte : ~4 images/s, moins si
 * l'appareil peine (jamais plus d'un tiers du temps en calcul), rien pendant
 * une prise ou quand l'app est cachée. Hors de React — aucun rendu par image.
 *
 * Il ne montre que des cadres réellement DÉTECTÉS : un petit écart se rattrape
 * en glissant, mais un saut fait s'effacer le contour puis réapparaître au bon
 * endroit — jamais de cadre intermédiaire, qui n'existe pas. Et dès que la
 * détection se perd, il s'efface plutôt que de rester sur du vide.
 */
function useContour(videoRef: React.RefObject<HTMLVideoElement | null>, groupe: React.RefObject<SVGGElement | null>, actif: boolean): boolean {
  const [trouve, setTrouve] = useState(false);

  useEffect(() => {
    if (!actif) return;
    let vivant = true;
    let minuteur = 0, raf = 0;
    let affiche: number[] | null = null;
    let cible: number[] | null = null;
    let visible = false;
    let cacheLe = -Infinity;
    const montrer = (v: boolean) => {
      if (visible && !v) cacheLe = performance.now();
      visible = v;
      setTrouve(v);
    };
    const stabilisateur = new StabilisateurCadre();
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const direct = mouvementReduit();

    const tracer = () => {
      raf = 0;
      if (!cible) return;
      const vers = cible;
      affiche = !affiche || direct ? [...vers] : affiche.map((v, i) => v + (vers[i] - v) * 0.28);
      const pts = affiche.map((v) => (v * 100).toFixed(2)).join(" ");
      groupe.current?.childNodes.forEach((n) => (n as SVGPolygonElement).setAttribute("points", pts));
      if (affiche.some((v, i) => Math.abs(v - vers[i]) > 0.0008)) raf = requestAnimationFrame(tracer);
    };

    const regarder = async () => {
      const debut = performance.now();
      const v = videoRef.current;
      if (v && ctx && v.videoWidth && v.readyState >= 2 && !document.hidden) {
        const e = 320 / Math.max(v.videoWidth, v.videoHeight);
        const w = Math.round(v.videoWidth * e), h = Math.round(v.videoHeight * e);
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        ctx.drawImage(v, 0, 0, w, h);
        try {
          const r = await detecterCadreVideo(ctx.getImageData(0, 0, w, h));
          if (!vivant) return;
          const c: Cadre | null = stabilisateur.ajouter(r.cadre);
          const vu = c && stabilisateur.stabilite >= 0.55 ? c.flatMap((p) => [p.x, p.y]) : null;
          if (!vu) montrer(false);
          else if (visible && cible && vu.some((n, i) => Math.abs(n - cible![i]) > SAUT)) montrer(false);
          else if (visible || performance.now() - cacheLe > FONDU_MS) {
            if (!visible) affiche = null; // réapparaît en place, sans glisser
            cible = vu;
            if (!raf) raf = requestAnimationFrame(tracer);
            montrer(true);
          }
        } catch { /* une image manquée n'a pas d'importance */ }
      }
      if (!vivant) return;
      const duree = performance.now() - debut;
      minuteur = window.setTimeout(regarder, Math.min(1500, Math.max(CADENCE_MS - duree, duree * 2, 60)));
    };
    void regarder();
    return () => { vivant = false; window.clearTimeout(minuteur); cancelAnimationFrame(raf); setTrouve(false); };
  }, [actif, videoRef, groupe]);

  return trouve;
}

/** Écran allumé tant que l'appareil photo est ouvert (best-effort). */
function useEcranAllume() {
  useEffect(() => {
    const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<WakeLockSentinel> } };
    if (!nav.wakeLock) return;
    let fini = false;
    let verrou: WakeLockSentinel | null = null;
    const prendre = async () => {
      if (document.hidden || fini) return;
      try {
        const v = await nav.wakeLock!.request("screen");
        if (fini) { void v.release().catch(() => {}); return; }
        verrou = v;
      } catch { /* refusé : l'écran s'éteindra normalement */ }
    };
    const onVisible = () => { if (!verrou || verrou.released) void prendre(); };
    void prendre();
    document.addEventListener("visibilitychange", onVisible);
    return () => { fini = true; document.removeEventListener("visibilitychange", onVisible); void verrou?.release().catch(() => {}); };
  }, []);
}
