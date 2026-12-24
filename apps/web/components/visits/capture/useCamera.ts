"use client";

import { useCallback, useEffect, useRef, useState } from "react";

// Flux vidéo de l'appareil photo de visite (AppareilVisite).
//
// Tout ce qui peut mal se passer avec une caméra dans un navigateur mobile est
// traité ICI, pour que l'interface n'ait qu'un état à lire :
//  · iOS TUE le flux dès que l'app passe en arrière-plan (piste « ended ») ou
//    le met en sourdine (appel, autre app) : on le rouvre au retour ;
//  · ouverture / fermeture rapides : un getUserMedia encore en vol au moment
//    de la fermeture est arrêté dès qu'il aboutit — la pastille verte de la
//    caméra ne reste jamais allumée derrière un écran fermé ;
//  · permission refusée, caméra occupée, absente : état `erreur` explicite, et
//    l'interface propose l'appareil photo du téléphone à la place.

export type EtatCamera = "demarrage" | "prete" | "erreur";
export interface ErreurCamera {
  /** « refus » = permission ; le réessai demande un geste dans les réglages. */
  type: "refus" | "absente" | "occupee" | "indisponible";
  titre: string;
  detail: string;
}

/** Capacités non standard (torche, zoom, mise au point) — jamais garanties. */
export interface CapacitesCamera {
  torche: boolean;
  zoom: { min: number; max: number } | null;
  miseAuPoint: boolean;
}
type CapacitesBrutes = MediaTrackCapabilities & {
  torch?: boolean;
  zoom?: { min: number; max: number; step?: number };
  focusMode?: string[];
  pointsOfInterest?: unknown;
};

interface ImageCaptureLike {
  takePhoto(options?: { imageWidth?: number; imageHeight?: number; fillLightMode?: string }): Promise<Blob>;
  getPhotoCapabilities?(): Promise<{ imageWidth?: { max: number }; imageHeight?: { max: number } }>;
}
type ImageCaptureCtor = new (track: MediaStreamTrack) => ImageCaptureLike;

const AUCUNE: CapacitesCamera = { torche: false, zoom: null, miseAuPoint: false };
/** Grand côté maximal demandé à takePhoto : au-delà, on ne gagne que du poids
 *  (l'original est conservé en 2400 px). */
const PHOTO_MAX = 4096;
/** Au-delà de ce délai, takePhoto est abandonné pour l'image du viseur. */
const DELAI_PHOTO_MS = 1800;

function imageCaptureDisponible(): ImageCaptureCtor | null {
  const C = (globalThis as { ImageCapture?: ImageCaptureCtor }).ImageCapture;
  return C && typeof C.prototype?.takePhoto === "function" ? C : null;
}

function decrireErreur(err: unknown): ErreurCamera {
  const nom = (err as { name?: string } | null)?.name ?? "";
  if (nom === "NotAllowedError" || nom === "SecurityError" || nom === "PermissionDeniedError") {
    return {
      type: "refus",
      titre: "Accès à l'appareil photo refusé",
      detail: "Autorise l'appareil photo pour Moodboard dans les réglages du navigateur (sur iPhone : Réglages, Apps, Safari, Appareil photo), puis réessaie.",
    };
  }
  if (nom === "NotFoundError" || nom === "OverconstrainedError") {
    return { type: "absente", titre: "Aucun appareil photo détecté", detail: "Cet appareil n'expose pas de caméra au navigateur." };
  }
  if (nom === "NotReadableError" || nom === "AbortError") {
    return { type: "occupee", titre: "Appareil photo occupé", detail: "Une autre app l'utilise peut-être. Ferme-la, puis réessaie." };
  }
  return { type: "indisponible", titre: "Appareil photo indisponible", detail: "Ce navigateur ne permet pas d'ouvrir la caméra dans l'app." };
}

async function ouvrirFlux(): Promise<{ flux: MediaStream; bases: MediaTrackConstraints }> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("getUserMedia absent");
  // Sans takePhoto (iPhone), la photo EST une image du flux : on demande la
  // définition du capteur, sinon un grand panneau serait illisible. Avec
  // takePhoto (Android), un viseur plus léger suffit et chauffe moins.
  const [w, h] = imageCaptureDisponible() ? [1920, 1440] : [4032, 3024];
  const bases: MediaTrackConstraints = { facingMode: { ideal: "environment" }, width: { ideal: w }, height: { ideal: h } };
  try {
    return { flux: await navigator.mediaDevices.getUserMedia({ audio: false, video: bases }), bases };
  } catch (err) {
    // Contraintes refusées par un pilote capricieux : on redemande sans exiger
    // de définition. Un refus de permission, lui, n'a pas à être rejoué.
    const nom = (err as { name?: string }).name;
    if (nom === "NotAllowedError" || nom === "SecurityError" || nom === "NotFoundError") throw err;
    const moindres: MediaTrackConstraints = { facingMode: { ideal: "environment" } };
    return { flux: await navigator.mediaDevices.getUserMedia({ audio: false, video: moindres }), bases: moindres };
  }
}

/** Fige l'image courante du viseur, à pleine définition du flux. */
function figer(video: HTMLVideoElement): HTMLCanvasElement | null {
  const w = video.videoWidth, h = video.videoHeight;
  if (!w || !h || video.readyState < 2) return null;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, w, h);
  return c;
}

const enJpeg = (c: HTMLCanvasElement) => new Promise<Blob>((ok, ko) =>
  c.toBlob((b) => (b ? ok(b) : ko(new Error("L'image n'a pas pu être encodée."))), "image/jpeg", 0.92));

/** Libère tout de suite les pixels (iOS plafonne la mémoire des canvas). */
const liberer = (c: HTMLCanvasElement) => { c.width = 0; c.height = 0; };

/** Vignette carrée prise sur le viseur, pour le retour visuel immédiat. */
function vignette(source: HTMLCanvasElement): string {
  const c = document.createElement("canvas");
  const cote = 160;
  const m = Math.min(source.width, source.height);
  c.width = cote;
  c.height = cote;
  c.getContext("2d")?.drawImage(source, (source.width - m) / 2, (source.height - m) / 2, m, m, 0, 0, cote, cote);
  const url = c.toDataURL("image/jpeg", 0.7);
  liberer(c);
  return url;
}

export interface Declenchement {
  /** Vignette disponible immédiatement (data:). */
  vignetteUrl: string;
  /** Photo définitive. Ne rejette que si même l'image du viseur est inutilisable. */
  photo: Promise<Blob>;
}

/**
 * @param gele Un mémo vocal s'enregistre par-dessus : ne PAS rouvrir la caméra
 *   tant qu'il dure. Sur iOS, un nouveau getUserMedia peut couper le micro en
 *   cours — on préfère un viseur figé à un mémo perdu.
 */
export function useCamera(actif: boolean, videoRef: React.RefObject<HTMLVideoElement | null>, gele = false) {
  const [etat, setEtat] = useState<EtatCamera>("demarrage");
  const [erreur, setErreur] = useState<ErreurCamera | null>(null);
  const [capacites, setCapacites] = useState<CapacitesCamera>(AUCUNE);
  const [torche, setTorcheEtat] = useState(false);
  const [zoom, setZoomEtat] = useState(1);
  const [dimensions, setDimensions] = useState<{ w: number; h: number } | null>(null);

  const fluxRef = useRef<MediaStream | null>(null);
  // Numéro d'ouverture : toute réponse d'une ouverture périmée est jetée.
  const tourRef = useRef(0);
  const ouvertureRef = useRef(false);
  const captureRef = useRef<{ api: ImageCaptureLike; options: { imageWidth?: number; imageHeight?: number } } | null>(null);
  const photoEnVol = useRef(false);
  const echecsPhoto = useRef(0);
  const torcheVoulue = useRef(false);
  const zoomVoulu = useRef(1);
  const relances = useRef(0);
  const geleRef = useRef(gele);
  const basesRef = useRef<MediaTrackConstraints>({});

  const couper = useCallback(() => {
    tourRef.current++;
    ouvertureRef.current = false;
    captureRef.current = null;
    photoEnVol.current = false;
    const flux = fluxRef.current;
    fluxRef.current = null;
    flux?.getTracks().forEach((t) => { t.onended = null; t.onmute = null; t.onunmute = null; t.stop(); });
    if (videoRef.current) videoRef.current.srcObject = null;
  }, [videoRef]);

  // `applyConstraints` REMPLACE toutes les contraintes : ne passer que le zoom
  // éteindrait la lampe et laisserait le navigateur revenir à une petite image.
  // On redonne donc à chaque fois la définition demandée et tous les réglages.
  const reglages = useRef<Record<string, unknown>>({});
  const reglerPiste = useCallback(async (reglage: Record<string, unknown>) => {
    const piste = fluxRef.current?.getVideoTracks()[0];
    if (!piste) return false;
    const avant = reglages.current;
    const tous = { ...avant, ...reglage };
    reglages.current = tous;
    try {
      await piste.applyConstraints({
        ...basesRef.current,
        advanced: Object.entries(tous).filter(([, v]) => v !== undefined).map(([k, v]) => ({ [k]: v })),
      } as unknown as MediaTrackConstraints);
      return true;
    } catch {
      if (reglages.current === tous) reglages.current = avant;
      return false;
    }
  }, []);

  const ouvrirRef = useRef<() => Promise<void>>(async () => {});
  const ouvrir = useCallback(async () => {
    if (ouvertureRef.current) return;
    couper();
    const tour = tourRef.current;
    ouvertureRef.current = true;
    setEtat("demarrage");
    setErreur(null);
    let flux: MediaStream;
    try {
      const o = await ouvrirFlux();
      flux = o.flux;
      basesRef.current = o.bases;
      reglages.current = {};
    } catch (err) {
      if (tour !== tourRef.current) return;
      ouvertureRef.current = false;
      setErreur(decrireErreur(err));
      setEtat("erreur");
      return;
    }
    // Fermé (ou rouvert) pendant la demande : on relâche la caméra aussitôt.
    if (tour !== tourRef.current) { flux.getTracks().forEach((t) => t.stop()); return; }
    ouvertureRef.current = false;
    fluxRef.current = flux;
    const piste = flux.getVideoTracks()[0];
    const video = videoRef.current;
    if (!piste || !video) { couper(); return; }

    // Piste coupée par le système (arrière-plan iOS, autre app) : on rouvre si
    // l'écran est visible ; sinon ce sera au retour au premier plan.
    piste.onended = () => {
      if (tour !== tourRef.current) return;
      setEtat("demarrage");
      if (geleRef.current) return;
      if (!document.hidden && relances.current < 3) { relances.current++; void ouvrirRef.current(); }
      else if (!document.hidden) { setErreur(decrireErreur({ name: "NotReadableError" })); setEtat("erreur"); }
    };
    piste.onmute = () => { if (tour === tourRef.current) setEtat("demarrage"); };
    piste.onunmute = () => { if (tour === tourRef.current) { setEtat("prete"); void video.play().catch(() => {}); } };

    video.srcObject = flux;
    try { await video.play(); } catch { /* relancé par onloadeddata / le retour au premier plan */ }
    if (tour !== tourRef.current) return;

    const lireCapacites = () => {
      const brutes = (piste.getCapabilities?.() ?? {}) as CapacitesBrutes;
      const z = brutes.zoom;
      setCapacites({
        torche: !!brutes.torch,
        zoom: z && z.max > z.min ? { min: Math.max(1, z.min), max: Math.min(8, z.max) } : null,
        miseAuPoint: !!brutes.focusMode?.includes("single-shot") && "pointsOfInterest" in brutes,
      });
      return brutes;
    };
    const brutes = lireCapacites();
    // Android n'annonce parfois la lampe qu'une fois l'image établie.
    if (!brutes.torch) window.setTimeout(() => { if (tour === tourRef.current) lireCapacites(); }, 900);
    // Réglages choisis avant une coupure : on les remet, sans rien demander.
    const anciens = {
      ...(torcheVoulue.current && brutes.torch ? { torch: true } : {}),
      ...(zoomVoulu.current !== 1 && brutes.zoom ? { zoom: zoomVoulu.current } : {}),
    };
    if (Object.keys(anciens).length > 0) void reglerPiste(anciens);

    const Capture = imageCaptureDisponible();
    if (Capture && echecsPhoto.current < 2) {
      try {
        const api = new Capture(piste);
        captureRef.current = { api, options: {} };
        void api.getPhotoCapabilities?.().then((c) => {
          const mw = c.imageWidth?.max ?? 0, mh = c.imageHeight?.max ?? 0;
          if (captureRef.current?.api !== api || !mw || !mh) return;
          const e = Math.min(1, PHOTO_MAX / Math.max(mw, mh));
          captureRef.current.options = { imageWidth: Math.round(mw * e), imageHeight: Math.round(mh * e) };
        }).catch(() => {});
      } catch { captureRef.current = null; }
    }
    setEtat("prete");
  }, [couper, reglerPiste, videoRef]);
  useEffect(() => { ouvrirRef.current = ouvrir; }, [ouvrir]);

  /** Rouvre la caméra si le système l'a coupée, sinon relance la lecture. */
  const reveiller = useCallback(() => {
    if (document.hidden || geleRef.current) return;
    relances.current = 0;
    const piste = fluxRef.current?.getVideoTracks()[0];
    if (!piste || piste.readyState === "ended" || piste.muted) void ouvrirRef.current();
    else void videoRef.current?.play().catch(() => {});
  }, [videoRef]);

  useEffect(() => {
    const avant = geleRef.current;
    geleRef.current = gele;
    if (avant && !gele && actif) reveiller();
  }, [gele, actif, reveiller]);

  useEffect(() => {
    if (!actif) return;
    relances.current = 0;
    void ouvrirRef.current();
    const onVisibilite = () => reveiller();
    document.addEventListener("visibilitychange", onVisibilite);
    window.addEventListener("pageshow", onVisibilite);
    // Page mise de côté par le navigateur : on relâche la caméra pour de bon.
    const onDepart = () => couper();
    window.addEventListener("pagehide", onDepart);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilite);
      window.removeEventListener("pageshow", onVisibilite);
      window.removeEventListener("pagehide", onDepart);
      torcheVoulue.current = false;
      zoomVoulu.current = 1;
      setTorcheEtat(false);
      setZoomEtat(1);
      couper();
    };
  }, [actif, couper, reveiller]);

  // Dimensions réelles du flux — elles s'inversent quand on tourne l'appareil.
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !actif) return;
    const lire = () => { if (v.videoWidth) setDimensions({ w: v.videoWidth, h: v.videoHeight }); };
    v.addEventListener("loadedmetadata", lire);
    v.addEventListener("resize", lire);
    lire();
    return () => { v.removeEventListener("loadedmetadata", lire); v.removeEventListener("resize", lire); };
  }, [actif, videoRef]);

  /**
   * Prend une photo SANS JAMAIS attendre la précédente. L'image du viseur est
   * figée à l'instant de l'appui ; takePhoto (meilleure définition, Android)
   * est tenté par-dessus, avec délai. S'il échoue, tarde, si la caméra est
   * coupée ou l'app quittée entre-temps, l'image figée fait foi : l'appui a
   * toujours produit une photo.
   */
  const declencher = useCallback((): Declenchement | null => {
    const video = videoRef.current;
    // Appel entrant, retour d'arrière-plan : l'image affichée est une ANCIENNE
    // image. La photographier donnerait en silence une photo d'il y a un moment.
    const piste = fluxRef.current?.getVideoTracks()[0];
    if (!video || !piste || piste.readyState !== "live" || piste.muted) return null;
    if (video.paused) { void video.play().catch(() => {}); return null; }
    const fige = figer(video);
    if (!fige) return null;
    const vignetteUrl = vignette(fige);
    const capture = captureRef.current;

    const photo = (async () => {
      try {
        // Un takePhoto à la fois : les pilotes refusent les appels simultanés.
        // En rafale, les suivantes prennent l'image du viseur, sans attendre.
        if (capture && !photoEnVol.current) {
          photoEnVol.current = true;
          let minuteur: number | undefined;
          let surDepart: (() => void) | undefined;
          try {
            const abandon = new Promise<null>((r) => {
              minuteur = window.setTimeout(() => r(null), DELAI_PHOTO_MS);
              surDepart = () => { if (document.hidden) r(null); };
              document.addEventListener("visibilitychange", surDepart);
            });
            const prise = capture.api.takePhoto(capture.options)
              .finally(() => { photoEnVol.current = false; });
            const blob = await Promise.race([prise.catch(() => null), abandon]);
            if (blob && blob.size > 0) { echecsPhoto.current = 0; return blob; }
            // Deux échecs de suite : ce pilote ne sait pas faire, on n'insiste plus.
            if (++echecsPhoto.current >= 2) captureRef.current = null;
          } catch {
            photoEnVol.current = false;
          } finally {
            window.clearTimeout(minuteur);
            if (surDepart) document.removeEventListener("visibilitychange", surDepart);
          }
        }
        return await enJpeg(fige);
      } finally {
        liberer(fige);
      }
    })();
    return { vignetteUrl, photo };
  }, [videoRef]);

  const setTorche = useCallback(async (on: boolean) => {
    torcheVoulue.current = on;
    setTorcheEtat(on);
    // Refusé : la lampe est restée comme elle était, le bouton doit le dire.
    if (!(await reglerPiste({ torch: on }))) { torcheVoulue.current = !on; setTorcheEtat(!on); }
  }, [reglerPiste]);

  // Pincement : jamais plus d'un réglage en vol, le dernier demandé gagne.
  const zoomEnVol = useRef(false);
  const setZoom = useCallback(async (z: number) => {
    zoomVoulu.current = z;
    setZoomEtat(z);
    if (zoomEnVol.current) return;
    zoomEnVol.current = true;
    try {
      let applique: number;
      do { applique = zoomVoulu.current; await reglerPiste({ zoom: applique }); } while (applique !== zoomVoulu.current);
    } finally { zoomEnVol.current = false; }
  }, [reglerPiste]);

  /** Mise au point sur un point (fractions de l'image). */
  const retourContinu = useRef<number | undefined>(undefined);
  const viser = useCallback(async (x: number, y: number) => {
    window.clearTimeout(retourContinu.current);
    // Puis retour au continu, sinon la photo suivante resterait calée là.
    retourContinu.current = window.setTimeout(() => { void reglerPiste({ pointsOfInterest: undefined, focusMode: "continuous" }); }, 4000);
    await reglerPiste({ pointsOfInterest: [{ x, y }], focusMode: "single-shot" });
  }, [reglerPiste]);

  return { etat, erreur, capacites, torche, zoom, dimensions, reouvrir: ouvrir, declencher, setTorche, setZoom, viser };
}
