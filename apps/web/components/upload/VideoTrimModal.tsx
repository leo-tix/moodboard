"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { createPortal } from "react-dom";
import { X, Film, Loader2, Play, Pause } from "lucide-react";
import { RangeScrubber, clampResizeStart, clampResizeEnd } from "./RangeScrubber";

// Upload vidéo → GIF (retour utilisateur 2026-10-16) : trim in/out puis
// conversion sur le petit service dédié du VPS (apps/gif-worker), appelé
// DIRECTEMENT depuis le navigateur — pas via une fonction Vercel, dont le
// corps de requête est plafonné à quelques Mo, bien en-dessous du poids
// d'une vidéo. Le navigateur n'a jamais le secret du service : il récupère
// un ticket signé à courte durée de vie (/api/gif/ticket, exige une
// session) juste avant l'envoi. Le GIF obtenu est ensuite traité comme
// n'importe quel fichier importé (DropZone.addFiles → /api/upload/image).

interface Ticket {
  url: string;
  token: string;
  maxDurationS: number;
  maxUploadBytes: number;
}

// ─── Appels au worker VPS : erreurs lisibles, délai max, 2e essai ─────────
// Exportés pour VideoLinkImportClient / YouTubeSectionPicker (même worker,
// mêmes pièges) — rangés ici parce que c'est le seul module client commun
// aux trois (lib/video/videoLink importe la base, inutilisable côté
// navigateur).
//
// Avant (bug "import par lien instable") : `await res.json()` sans garde,
// donc une page HTML Vercel/nginx (504, 413…) faisait planter le parsing et
// tombait dans le catch générique "Erreur réseau — vérifie ta connexion",
// alors que la connexion allait très bien. Et aucun délai max : un appel
// au worker pouvait pendre indéfiniment, bouton bloqué sur "Téléchargement…".

/** Délai max d'attente des EN-TÊTES de réponse du worker : couvre la file
 *  d'attente yt-dlp + le téléchargement côté worker (180 s, 2e essai
 *  compris). Le worker borne lui-même ses processus : ce délai n'est qu'un
 *  filet si la connexion pend. */
export const WORKER_FETCH_TIMEOUT_MS = 420_000;
/** Pendant la réception du corps : délai max SANS aucun octet reçu. Pas de
 *  plafond global — une grosse vidéo sur un réseau mobile lent peut mettre
 *  plusieurs minutes à arriver tant qu'elle progresse (retour de relecture :
 *  un délai total de 4 min annulait des imports qui auraient réussi). */
export const WORKER_BODY_IDLE_TIMEOUT_MS = 60_000;

/** Nettoie un titre pour en faire un nom de fichier sûr. */
export function fileTitle(t: string | null | undefined): string {
  return (t ?? "").replace(/[\\/:*?"<>|\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
}

export class RemoteError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number = 0,
    /** Ligne brute (yt-dlp…) — à n'afficher qu'aux admins. */
    readonly detail: string | null = null,
    /** Vaut un 2e essai automatique (aléa réseau / extracteur). */
    readonly retryable: boolean = false,
  ) {
    super(message);
  }
}

// Codes du worker (apps/gif-worker/server.mjs, YTDLP_ERROR_RULES) pour
// lesquels un 2e essai a de vraies chances de passer.
const RETRYABLE_WORKER_CODES = new Set(["network", "timeout", "unknown", "rate_limited"]);

export async function readJsonSafe<T>(res: Response): Promise<T | null> {
  return (await res.json().catch(() => null)) as T | null;
}

/** Message quand la réponse n'a pas de corps JSON exploitable (page HTML
 *  d'erreur du proxy/de Vercel) — on se fie au seul code HTTP. */
export function httpFallbackMessage(status: number): string {
  if (status === 401) return "Session expirée — recharge la page et reconnecte-toi.";
  if (status === 413) return "Fichier trop lourd pour le serveur.";
  if (status === 429) return "Trop de requêtes — réessaie dans quelques minutes.";
  if (status === 504) return "Le serveur a mis trop de temps à répondre. Réessaie.";
  if (status === 502 || status === 503) return "Service momentanément indisponible. Réessaie dans un instant.";
  return `Erreur du serveur (HTTP ${status}). Réessaie.`;
}

interface WorkerErrorBody {
  error?: string;
  message?: string;
  detail?: string;
}

/** Transforme une réponse d'erreur du worker en RemoteError. Le `message`
 *  du worker est désormais en français et destiné à l'utilisateur : on le
 *  préfère à tout le reste ; `detail` (ligne yt-dlp brute) reste à part. */
export async function workerErrorFromResponse(res: Response): Promise<RemoteError> {
  const body = await readJsonSafe<WorkerErrorBody>(res);
  const code = body?.error || `http_${res.status}`;
  // Certaines réponses historiques mettent la phrase directement dans
  // `error` (ex. 422 "GIF trop volumineux" de /convert).
  const sentence = body?.error && /\s/.test(body.error) ? body.error : null;
  const message = body?.message || sentence || httpFallbackMessage(res.status);
  // Sans JSON (proxy en 502/504) : aléa d'infrastructure, ça vaut un essai.
  const retryable = body ? RETRYABLE_WORKER_CODES.has(code) : res.status >= 500;
  return new RemoteError(message, code, res.status, body?.detail ?? null, retryable);
}

/** fetch + lecture du corps, annulable (démontage) : délai max sur
 *  l'arrivée des en-têtes, puis délai d'INACTIVITÉ pendant le corps. */
export async function fetchWorkerBlob(
  url: string,
  init: RequestInit,
  { signal, timeoutMs = WORKER_FETCH_TIMEOUT_MS }: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<{ blob: Blob; contentType: string | null }> {
  const ctrl = new AbortController();
  let timedOut: "headers" | "idle" | null = null;
  let timer = setTimeout(() => { timedOut = "headers"; ctrl.abort(); }, timeoutMs);
  const armIdle = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { timedOut = "idle"; ctrl.abort(); }, WORKER_BODY_IDLE_TIMEOUT_MS);
  };
  const onAbort = () => ctrl.abort();
  if (signal?.aborted) ctrl.abort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) throw await workerErrorFromResponse(res);
    const contentType = res.headers.get("content-type");
    armIdle();
    let blob: Blob;
    if (res.body) {
      const reader = res.body.getReader();
      const chunks: BlobPart[] = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        armIdle();
      }
      blob = new Blob(chunks, { type: contentType || "" });
    } else {
      blob = await res.blob();
    }
    return { blob, contentType };
  } catch (e) {
    if (e instanceof RemoteError) throw e;
    if (timedOut === "headers") {
      throw new RemoteError(
        "Le serveur de téléchargement n'a pas répondu à temps. Réessaie dans un instant.",
        "client_timeout",
        0,
        null,
        true,
      );
    }
    if (timedOut === "idle") {
      throw new RemoteError(
        "Le téléchargement s'est bloqué (plus aucune donnée reçue). Vérifie ta connexion et réessaie.",
        "client_stalled",
        0,
        null,
        true,
      );
    }
    if (signal?.aborted) throw new RemoteError("Import annulé.", "aborted");
    // TypeError de fetch : connexion coupée, worker injoignable, CORS sur
    // une page d'erreur du proxy… — souvent passager.
    throw new RemoteError(
      "Connexion au serveur de téléchargement interrompue. Réessaie dans un instant.",
      "network",
      0,
      null,
      true,
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new RemoteError("Import annulé.", "aborted"));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(t); reject(new RemoteError("Import annulé.", "aborted")); }, { once: true });
  });
}

export interface WorkerTicketLike {
  url: string;
  token: string;
  expiresAt?: number;
}

/** Appel /fetch-url ou /fetch-url-section avec UN 2e essai automatique si
 *  le worker répond network/timeout/unknown/rate_limited (ou si la
 *  connexion casse) — ces échecs sont souvent intermittents côté
 *  plateforme. Ticket redemandé s'il expire bientôt (TTL 5 min). */
export async function fetchVideoWithRetry<T extends WorkerTicketLike>(
  getTicket: () => Promise<T>,
  buildBody: (ticket: T) => unknown,
  signal?: AbortSignal,
): Promise<{ ticket: T; blob: Blob; contentType: string | null }> {
  let ticket = await getTicket();
  for (let attempt = 0; ; attempt++) {
    try {
      const out = await fetchWorkerBlob(
        ticket.url,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${ticket.token}`, "Content-Type": "application/json" },
          body: JSON.stringify(buildBody(ticket)),
        },
        { signal },
      );
      return { ticket, ...out };
    } catch (e) {
      if (attempt > 0 || !(e instanceof RemoteError) || !e.retryable) throw e;
      // Limitation de débit : on laisse un peu plus d'air avant de retenter.
      await sleep(e.code === "rate_limited" ? 5000 : 1500, signal);
      if (!ticket.expiresAt || ticket.expiresAt * 1000 - Date.now() < 60_000) ticket = await getTicket();
    }
  }
}

// Codes d'erreur de /convert (apps/gif-worker) → message utilisateur. Ici
// on NE préfère PAS `message` : pour conversion_failed/upload c'est la
// sortie brute ffmpeg/multer, en anglais.
function convertErrorMessage(status: number, body: WorkerErrorBody | null, maxDurationS: number): string {
  switch (body?.error) {
    case "too_long": return `Intervalle trop long (max ${maxDurationS}s).`;
    case "bad_end":
    case "bad_start": return "Passage invalide — vérifie le début et la fin.";
    case "conversion_failed": return "La conversion a échoué sur le serveur (vidéo illisible ou format exotique ?). Essaie un autre passage.";
    case "upload": return "L'envoi de la vidéo a été refusé ou interrompu (fichier trop lourd ?).";
    case "no_file": return "Le serveur n'a reçu aucune vidéo. Réessaie.";
    case "unauthorized": return "Autorisation expirée — relance la conversion.";
  }
  if (body?.message) return body.message;
  if (body?.error && /\s/.test(body.error)) return body.error; // 422 "GIF trop volumineux…"
  return httpFallbackMessage(status);
}

type Phase = "idle" | "starting" | "trimming" | "uploading" | "converting" | "error";

// Au-delà de ce poids, ça vaut le coup de recadrer EN LOCAL avant d'envoyer
// (retour utilisateur 2026-10-16 : "n'envoyer sur le serveur que le segment
// à convertir", pour que ce soit plus rapide). En dessous, l'aller-retour
// réseau est déjà rapide et l'attente d'enregistrement (temps réel, borné
// à la durée du passage) coûterait plus qu'elle ne ferait gagner.
const CLIENT_TRIM_MIN_SIZE = 20 * 1024 * 1024;

// Recadre la vidéo DANS LE NAVIGATEUR : on relit le passage [start, end] en
// capturant le flux vidéo de l'élément (captureStream) dans un
// MediaRecorder, qui produit un petit fichier WebM ne contenant QUE le
// segment voulu — c'est lui qui part ensuite au serveur, pas la vidéo
// entière. Coûte un temps réel égal à la durée du passage (ça "joue" la
// vidéo pour la capturer), mais ce temps est borné (15s max) et largement
// compensé par un envoi réseau bien plus léger sur une grosse vidéo source.
// `null` = API indisponible ou échec → l'appelant retombe sur l'envoi du
// fichier original (le serveur fait alors le recadrage lui-même, comme
// avant).
// `captureStream` est un standard récent, pas encore dans lib.dom.d.ts de
// TypeScript sur toutes les versions — présent à l'exécution sur les
// navigateurs qui le supportent, absent sinon (d'où le typeof plus bas).
interface VideoElementWithCapture extends HTMLVideoElement {
  captureStream?: () => MediaStream;
}

async function recordSegmentClientSide(
  video: HTMLVideoElement,
  start: number,
  end: number,
  onProgress: (pct: number) => void,
): Promise<Blob | null> {
  const captureEl = video as VideoElementWithCapture;
  if (typeof MediaRecorder === "undefined" || typeof captureEl.captureStream !== "function") return null;
  let stream: MediaStream;
  try {
    stream = captureEl.captureStream();
  } catch {
    return null;
  }
  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack) return null;

  const mimeType = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"]
    .find((t) => MediaRecorder.isTypeSupported?.(t));
  if (!mimeType) return null;

  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(new MediaStream([videoTrack]), { mimeType });
  } catch {
    return null;
  }

  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const stopped = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
    recorder.onerror = (e) => reject(e);
  });

  video.pause();
  if (Math.abs(video.currentTime - start) > 0.05) {
    await new Promise<void>((resolve) => {
      const onSeeked = () => { video.removeEventListener("seeked", onSeeked); resolve(); };
      video.addEventListener("seeked", onSeeked);
      video.currentTime = start;
    });
  }

  recorder.start();
  try {
    await video.play();
  } catch {
    recorder.stop();
    return null;
  }

  // Garde-fou : si la lecture cale (onglet passé en arrière-plan sur
  // mobile → rAF suspendu, flux qui ne charge plus), on n'attend pas
  // indéfiniment — on arrête l'enregistrement avec ce qu'on a.
  const deadline = Date.now() + (end - start) * 1000 + 5000;
  await new Promise<void>((resolve) => {
    const safety = setTimeout(resolve, deadline - Date.now());
    const tick = () => {
      if (video.currentTime >= end || video.ended || Date.now() > deadline) { clearTimeout(safety); resolve(); return; }
      onProgress(Math.max(0, Math.min(100, Math.round(((video.currentTime - start) / (end - start)) * 100))));
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  video.pause();
  recorder.stop();
  return stopped;
}

// Upload direct au worker VPS avec suivi de PROGRESSION RÉELLE (XHR, pas
// fetch — fetch n'expose pas d'événement de progression d'upload). Au-delà
// de 100% d'envoi, plus aucun octet ne transite : la conversion ffmpeg
// tourne côté serveur sans retour chiffrable, d'où la phase "converting"
// (indéterminée) plutôt qu'un pourcentage inventé.
// Délai max de la CONVERSION une fois la vidéo envoyée (ffmpeg borné à 90s
// côté worker, + file d'attente) — sans lui, une réponse perdue laissait le
// bouton sur "Conversion…" indéfiniment. L'envoi lui-même n'est pas borné :
// sur une connexion mobile lente, une grosse vidéo peut légitimement
// prendre plusieurs minutes.
const CONVERT_TIMEOUT_MS = 180_000;

function uploadWithProgress(
  ticket: Ticket,
  file: File,
  start: number,
  end: number,
  onProgress: (pct: number) => void,
  onUploaded: () => void,
  xhrRef: { current: XMLHttpRequest | null },
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    fd.append("file", file);
    fd.append("start", String(start));
    fd.append("end", String(end));

    const xhr = new XMLHttpRequest();
    xhrRef.current = xhr;
    const t0 = Date.now();
    xhr.open("POST", ticket.url);
    xhr.setRequestHeader("Authorization", `Bearer ${ticket.token}`);
    xhr.responseType = "blob";
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.upload.onload = () => {
      onProgress(100);
      onUploaded();
      // xhr.timeout est modifiable après send() et se mesure depuis le
      // début de la requête : on n'arme le délai qu'à partir de la fin de
      // l'envoi, pour ne borner que la conversion.
      xhr.timeout = Date.now() - t0 + CONVERT_TIMEOUT_MS;
    };
    xhr.onload = async () => {
      xhrRef.current = null;
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(xhr.response as Blob);
        return;
      }
      let body: WorkerErrorBody | null = null;
      try {
        body = JSON.parse(await (xhr.response as Blob).text());
      } catch { /* page HTML du proxy (413, 504…) — on se fie au code HTTP */ }
      reject(new Error(convertErrorMessage(xhr.status, body, ticket.maxDurationS)));
    };
    xhr.ontimeout = () => {
      xhrRef.current = null;
      reject(new Error("La conversion a pris trop de temps. Réessaie avec un passage plus court."));
    };
    xhr.onabort = () => { xhrRef.current = null; reject(new Error("Conversion annulée.")); };
    xhr.onerror = () => {
      xhrRef.current = null;
      reject(new Error("Connexion au serveur de conversion interrompue. Vérifie ta connexion et réessaie."));
    };
    xhr.send(fd);
  });
}

// Détection de capacité (pas de reniflage d'UA) : Safari iOS n'a pas
// HTMLMediaElement.captureStream → recadrage local impossible, on envoie
// le fichier entier et c'est le worker qui recadre.
function canTrimLocally(): boolean {
  if (typeof document === "undefined" || typeof MediaRecorder === "undefined") return false;
  const v = document.createElement("video") as VideoElementWithCapture;
  return typeof v.captureStream === "function";
}

// Au-delà, prévenir : sur téléphone, garder une vidéo de cette taille en
// mémoire puis l'envoyer est lent et peut échouer faute de mémoire.
const HUGE_FILE_WARN_BYTES = 300 * 1024 * 1024;

// Format mm:ss.s <-> secondes, pour les champs de saisie précise (retour
// utilisateur 2026-10-16 : poignées peu précises sur vidéo longue).
function formatMmSs(totalSeconds: number): string {
  const t = Math.max(0, totalSeconds);
  const mins = Math.floor(t / 60);
  const secs = t - mins * 60;
  return `${mins}:${secs.toFixed(1).padStart(4, "0")}`;
}

function parseMmSs(text: string): number | null {
  const m = text.trim().match(/^(\d+):([0-5]?\d(?:\.\d+)?)$/);
  if (!m) return null;
  const mins = Number(m[1]);
  const secs = Number(m[2]);
  if (!Number.isFinite(mins) || !Number.isFinite(secs)) return null;
  return mins * 60 + secs;
}

export function VideoTrimModal({
  file,
  onCancel,
  onConverted,
  initialStart,
  initialEnd,
}: {
  file: File;
  onCancel: () => void;
  /** GIF résultant, prêt à être traité comme un fichier importé classique. */
  onConverted: (gifFile: File) => void;
  /** Fenêtre de trim initiale (s) — ex. section YouTube téléchargée avec
   *  une marge : on ouvre sur le passage réellement choisi, pas sur 0. */
  initialStart?: number;
  initialEnd?: number;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [duration, setDuration] = useState(0);
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [startText, setStartText] = useState("0:00.0");
  const [endText, setEndText] = useState("0:00.0");
  const startFocused = useRef(false);
  const endFocused = useRef(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [uploadPct, setUploadPct] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [maxDurationS, setMaxDurationS] = useState(15);
  // null tant que /api/gif/ticket n'a pas répondu : on ne bloque pas une
  // vidéo sur une valeur par défaut (150 Mo) alors que le worker en accepte
  // bien plus (retour de relecture).
  const [maxUploadBytes, setMaxUploadBytes] = useState<number | null>(null);
  // "starting" (récupération du ticket) compte comme occupé : avant, la
  // phase restait "idle" pendant ce premier await, et un double tap sur
  // « Convertir » lançait deux conversions en parallèle.
  const busy = phase === "starting" || phase === "trimming" || phase === "uploading" || phase === "converting";
  const inFlight = useRef(false);
  const xhrRef = useRef<XMLHttpRequest | null>(null);
  // Vidéo illisible par le navigateur (codec HEVC/ProRes sur Chrome, etc.) :
  // sans <video onError>, loadedmetadata ne venait jamais → durée 0,
  // « Convertir » grisé, aucune explication.
  const [videoError, setVideoError] = useState<string | null>(null);
  const [localTrim] = useState(canTrimLocally);

  useEffect(() => {
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);

  // Modale fermée en pleine conversion : on coupe l'envoi au lieu de
  // laisser un upload orphelin consommer la bande passante mobile.
  useEffect(() => () => { xhrRef.current?.abort(); }, []);

  // Récupère les limites tôt (avant même la conversion) pour les refléter
  // dans les curseurs — évite de laisser l'utilisateur régler un intervalle
  // que le serveur refusera de toute façon.
  useEffect(() => {
    fetch("/api/gif/ticket")
      .then((r) => (r.ok ? readJsonSafe<Partial<Ticket>>(r) : null))
      .then((t) => {
        if (t?.maxDurationS) setMaxDurationS(t.maxDurationS);
        if (t?.maxUploadBytes) setMaxUploadBytes(t.maxUploadBytes);
      })
      .catch(() => {});
  }, []);

  const onLoadedMetadata = () => {
    const v = videoRef.current;
    if (!v) return;
    const d = v.duration || 0;
    setDuration(d);
    setVideoError(null);
    // Fenêtre initiale imposée (section YouTube avec marge) si fournie,
    // sinon début de la vidéo — toujours bornée à la durée et au max.
    const s = initialStart !== undefined ? Math.min(Math.max(0, initialStart), Math.max(0, d - 0.2)) : 0;
    const wanted = initialEnd !== undefined && initialEnd > s ? initialEnd : s + maxDurationS;
    const e = Math.min(d, wanted, s + maxDurationS);
    setStart(s);
    setEnd(e);
    setCurrentTime(s);
    // iOS : on ne peut positionner currentTime qu'une fois les métadonnées
    // chargées — c'est le cas ici.
    if (s > 0) v.currentTime = s;
  };

  const onVideoError = () => {
    setVideoError(
      "Ton navigateur ne sait pas lire cette vidéo (format ou codec non pris en charge) : impossible de choisir le passage. Essaie depuis un autre navigateur, ou une version MP4 (H.264) de la vidéo.",
    );
  };

  // Boucle de prévisualisation : lecture confinée à [start, end], pilotée en
  // requestAnimationFrame plutôt que `timeupdate` — cet évènement est
  // throttlé par le navigateur (parfois 250ms+ entre deux déclenchements),
  // ce qui laissait la lecture dépasser visiblement le point de fin avant
  // le rebouclage (retour utilisateur 2026-10-16). rAF tourne à la cadence
  // d'affichage, donc le dépassement est borné à une frame.
  // Suspendue pendant un "Revoir le passage" (cf. plus bas), qui gère sa
  // propre boucle déterministe non répétée.
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !playing || reviewing) return;
    let raf = 0;
    const tick = () => {
      if (v.currentTime >= end) v.currentTime = start;
      setCurrentTime(v.currentTime);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, start, end, reviewing]);

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (reviewing) setReviewing(false);
    if (playing) { v.pause(); setPlaying(false); return; }
    if (v.currentTime < start || v.currentTime >= end) v.currentTime = start;
    v.play();
    setPlaying(true);
  };

  // Rejoue une fois, de façon déterministe, exactement [start, end] —
  // indépendant de la boucle automatique ci-dessus (retour utilisateur
  // 2026-10-16 : aucun moyen de revoir le passage sans relancer la lecture
  // manuellement).
  const reviewSegment = () => {
    const v = videoRef.current;
    if (!v || busy) return;
    setPlaying(false);
    v.pause();
    setReviewing(true);
    const onSeeked = () => {
      v.removeEventListener("seeked", onSeeked);
      v.play().catch(() => setReviewing(false));
    };
    v.addEventListener("seeked", onSeeked);
    v.currentTime = start;
  };

  useEffect(() => {
    const v = videoRef.current;
    if (!v || !reviewing) return;
    let raf = 0;
    const tick = () => {
      if (v.currentTime >= end || v.ended) {
        v.pause();
        v.currentTime = end;
        setCurrentTime(end);
        setReviewing(false);
        return;
      }
      setCurrentTime(v.currentTime);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [reviewing, end]);

  // En déplaçant une poignée (ou la tête de lecture), on affiche la frame
  // correspondante — sans ça la vidéo reste figée sur une frame quelconque
  // pendant le réglage, sans indice visuel de "où" on se trouve (retour
  // utilisateur 2026-10-16).
  const seekPreview = (t: number) => {
    const v = videoRef.current;
    if (!v) return;
    if (playing) { v.pause(); setPlaying(false); }
    if (reviewing) setReviewing(false);
    v.currentTime = t;
    setCurrentTime(t);
  };

  const onChangeStart = useCallback((val: number) => {
    const next = clampResizeStart(val, end, { duration, maxWindowS: maxDurationS });
    setStart(next);
    seekPreview(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [end, duration, maxDurationS]);

  const onChangeEnd = useCallback((val: number) => {
    const next = clampResizeEnd(val, start, { duration, maxWindowS: maxDurationS });
    setEnd(next);
    seekPreview(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start, duration, maxDurationS]);

  // Déplace toute la fenêtre (poignées de bord OU losange central de
  // RangeScrubber) — durée conservée, seule la position change. Le preview
  // (seek) est géré séparément par la prop onPreview, voir plus bas.
  const onChangeWindow = useCallback((newStart: number, newEnd: number) => {
    setStart(newStart);
    setEnd(newEnd);
  }, []);

  // Champs numériques mm:ss.s — synchronisés bidirectionnellement avec les
  // poignées : ils reflètent start/end tant que l'utilisateur n'est pas en
  // train d'y taper (sinon on écraserait sa saisie en cours).
  useEffect(() => { if (!startFocused.current) setStartText(formatMmSs(start)); }, [start]);
  useEffect(() => { if (!endFocused.current) setEndText(formatMmSs(end)); }, [end]);

  const commitStartText = () => {
    const parsed = parseMmSs(startText);
    if (parsed !== null) onChangeStart(parsed);
    else setStartText(formatMmSs(start));
  };
  const commitEndText = () => {
    const parsed = parseMmSs(endText);
    if (parsed !== null) onChangeEnd(parsed);
    else setEndText(formatMmSs(end));
  };

  const confirm = async () => {
    // Garde synchrone (ref, pas state) : deux taps rapprochés arrivent avant
    // le re-rendu qui grise le bouton.
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    setPhase("starting");
    try {
      let ticketRes: Response;
      try {
        ticketRes = await fetch("/api/gif/ticket");
      } catch {
        throw new Error("Connexion impossible — vérifie ta connexion et réessaie.");
      }
      const ticket = await readJsonSafe<Ticket & { error?: string }>(ticketRes);
      if (!ticketRes.ok || !ticket?.url || !ticket.token) {
        throw new Error(ticket?.error || (ticketRes.ok ? "Service de conversion indisponible." : httpFallbackMessage(ticketRes.status)));
      }
      const ticketMaxS = ticket.maxDurationS || maxDurationS;

      let uploadFile: File = file;
      let uploadStart = start;
      let uploadEnd = end;

      if (file.size > CLIENT_TRIM_MIN_SIZE && videoRef.current && localTrim) {
        setPhase("trimming");
        setUploadPct(0);
        const segment = await recordSegmentClientSide(videoRef.current, start, end, setUploadPct).catch(() => null);
        if (segment && segment.size > 0) {
          uploadFile = new File([segment], "segment.webm", { type: segment.type || "video/webm" });
          // Petite marge : le minutage de l'enregistrement n'est pas à la
          // milliseconde près, et le serveur retaille de toute façon.
          uploadStart = 0;
          // …mais jamais au-delà du max du worker : avec une fenêtre de
          // 15s pile, 15.5s était refusé en "too_long" (bug constaté sur
          // les fichiers > 20 Mo, seuls à passer par ce chemin).
          uploadEnd = Math.min(end - start + 0.5, ticketMaxS);
        }
        // Si l'enregistrement a échoué (API indisponible, navigateur trop
        // ancien…), uploadFile reste le fichier original — repli silencieux
        // sur le comportement précédent (le serveur recadre lui-même).
      }

      if (uploadFile.size > ticket.maxUploadBytes) {
        throw new Error(`Vidéo trop lourde (max ${fmtSize(ticket.maxUploadBytes)}).`);
      }

      setPhase("uploading");
      setUploadPct(0);
      const blob = await uploadWithProgress(
        ticket, uploadFile, uploadStart, uploadEnd,
        setUploadPct,
        () => setPhase("converting"),
        xhrRef,
      );
      const gifFile = new File([blob], file.name.replace(/\.[^.]+$/, "") + ".gif", { type: "image/gif" });
      setPhase("idle");
      onConverted(gifFile);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erreur inattendue. Réessaie.");
      setPhase("error");
    } finally {
      inFlight.current = false;
    }
  };

  const tooBigForDevice = maxUploadBytes != null && file.size > maxUploadBytes && !localTrim;
  const hugeFile = file.size > HUGE_FILE_WARN_BYTES;

  const fmt = (s: number) => `${s.toFixed(1)}s`;
  const fmtSize = (bytes: number) =>
    bytes >= 1024 * 1024 * 1024
      ? `${Math.round((bytes / 1024 / 1024 / 1024) * 10) / 10} Go`
      : `${Math.round(bytes / 1024 / 1024)} Mo`;

  if (typeof document === "undefined") return null;

  return createPortal(
    // Mobile : hauteur 100dvh (pas 100vh, qui inclut la barre d'URL iOS et
    // cachait le bas de la modale), défilable si l'écran est trop court, et
    // marges de zone sûre (encoche en haut, barre d'accueil iOS en bas).
    <div className="fixed inset-x-0 top-0 h-[100dvh] z-[95] bg-black/90 flex flex-col overflow-y-auto overscroll-contain">
      <div className="flex items-center justify-between px-4 py-3 pt-[calc(0.75rem+env(safe-area-inset-top))] flex-shrink-0 gap-2">
        <button onClick={onCancel} disabled={busy} className="w-9 h-9 flex items-center justify-center rounded-full bg-white/10 text-white/90 hover:bg-white/20 disabled:opacity-50 transition-colors flex-shrink-0" aria-label="Annuler">
          <X size={18} strokeWidth={2} />
        </button>
        <p className="text-sm font-medium text-white/90 truncate flex items-center gap-1.5"><Film size={14} strokeWidth={2} /> Vidéo → GIF</p>
        <button onClick={confirm} disabled={busy || duration === 0 || !!videoError || tooBigForDevice} className="flex items-center gap-1.5 px-4 py-2 rounded-full bg-white text-black text-sm font-medium disabled:opacity-40 transition-opacity flex-shrink-0">
          {busy ? <Loader2 size={15} className="animate-spin" /> : null}
          {phase === "starting"
            ? "Préparation…"
            : phase === "trimming"
            ? `Préparation… ${uploadPct}%`
            : phase === "uploading"
              ? `Envoi… ${uploadPct}%`
              : phase === "converting"
                ? "Conversion…"
                : "Convertir"}
        </button>
      </div>

      {/* Barre de progression — envoi chiffré (octets réellement transmis),
          puis indéterminée pendant la conversion ffmpeg côté serveur (aucun
          octet ne transite à ce moment, pas de pourcentage honnête
          possible) — retour utilisateur 2026-10-16, "on ne sait pas où ça
          en est". */}
      {busy && (
        <div className="flex-shrink-0 h-1 bg-white/10 overflow-hidden">
          {phase === "trimming" || phase === "uploading" ? (
            <div className="h-full bg-white transition-[width] duration-150" style={{ width: `${uploadPct}%` }} />
          ) : (
            <div className="h-full w-1/3 bg-white animate-[indeterminate_1.2s_ease-in-out_infinite]" />
          )}
        </div>
      )}
      <div className="flex-1 min-h-[30dvh] flex items-center justify-center p-4 overflow-hidden">
        <div className="relative inline-block max-w-full max-h-[45dvh] sm:max-h-[60vh]">
          {url && (
            <video
              ref={videoRef}
              src={url}
              onLoadedMetadata={onLoadedMetadata}
              onError={onVideoError}
              onPause={() => setPlaying(false)}
              // playsInline + muted : sinon iOS ouvre le lecteur plein écran
              // et/ou ne déclenche jamais loadedmetadata.
              playsInline
              muted
              preload="metadata"
              className="block max-w-full max-h-[45dvh] sm:max-h-[60vh]"
            />
          )}
          {videoError && (
            <div className="absolute inset-0 flex items-center justify-center bg-black/70 p-4 text-center text-xs text-red-300">
              {videoError}
            </div>
          )}
          {duration > 0 && (
            <button
              onClick={togglePlay}
              disabled={busy}
              className="absolute inset-0 flex items-center justify-center bg-black/0 hover:bg-black/20 transition-colors disabled:pointer-events-none"
              aria-label={playing ? "Pause" : "Lecture"}
            >
              {!playing && (
                <span className="w-14 h-14 rounded-full bg-black/60 flex items-center justify-center">
                  <Play size={22} className="text-white ml-0.5" />
                </span>
              )}
              {playing && (
                <span className="w-14 h-14 rounded-full bg-black/40 flex items-center justify-center opacity-0 hover:opacity-100 [@media(hover:none)]:opacity-60 transition-opacity">
                  <Pause size={22} className="text-white" />
                </span>
              )}
            </button>
          )}
        </div>
      </div>

      {duration > 0 && (
        <div className="flex-shrink-0 px-5 pb-2">
          <div className="flex justify-between text-[11px] text-white/60 mb-2.5 tabular-nums">
            <span>Début {fmt(start)}</span>
            <span>{(end - start).toFixed(1)}s / {maxDurationS}s max</span>
            <span>Fin {fmt(end)}</span>
          </div>
          {/* Fenêtre de trim déplaçable (retour utilisateur 2026-10-21) :
              poignées de bord pour régler la durée, losange central pour
              glisser TOUTE la fenêtre sans changer sa durée — ou un simple
              clic ailleurs sur la piste pour la recentrer là. */}
          <RangeScrubber
            duration={duration}
            start={start}
            end={end}
            maxWindowS={maxDurationS}
            onChange={onChangeWindow}
            onPreview={seekPreview}
            disabled={busy}
            variant="overlay"
          />

          {/* Tête de lecture — navigation libre dans toute la vidéo,
              indépendante du passage sélectionné (retour utilisateur
              2026-10-16 : repérer un moment avant de fixer le trim dessus).
              Rangée séparée plutôt que superposée à la piste ci-dessus :
              évite tout conflit de geste avec les poignées de trim. */}
          <div className="relative h-8 mt-1">
            <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 h-0.5 rounded-full bg-white/10 pointer-events-none" />
            <input
              type="range"
              min={0}
              max={duration}
              step={0.1}
              value={currentTime}
              onChange={(e) => seekPreview(Number(e.target.value))}
              disabled={busy}
              className="absolute inset-x-0 top-1/2 -translate-y-1/2 w-full playhead-range"
              aria-label="Tête de lecture (navigation libre)"
            />
          </div>

          {/* Saisie précise mm:ss.s + ajustement fin — synchronisés avec les
              poignées ci-dessus (retour utilisateur 2026-10-16 : poignées
              peu précises sur vidéo longue). */}
          {/* Sur téléphone (< 640px), les deux groupes et « Revoir » passent
              sur des lignes séparées : en une seule ligne ils débordaient à
              375px. Boutons de 32px au doigt, 24px à la souris. */}
          <div className="flex flex-wrap items-center justify-center sm:justify-between gap-2 mt-3">
            <div className="flex items-center gap-1">
              <button type="button" disabled={busy} onClick={() => onChangeStart(start - 1)} className="w-8 h-8 sm:w-6 sm:h-6 rounded-full bg-white/10 text-white/80 text-[10px] disabled:opacity-40">-1</button>
              <button type="button" disabled={busy} onClick={() => onChangeStart(start - 0.1)} className="w-8 h-8 sm:w-6 sm:h-6 rounded-full bg-white/10 text-white/80 text-[10px] disabled:opacity-40">-.1</button>
              <input
                type="text"
                inputMode="decimal"
                value={startText}
                onChange={(e) => setStartText(e.target.value)}
                onFocus={() => { startFocused.current = true; }}
                onBlur={() => { startFocused.current = false; commitStartText(); }}
                onKeyDown={(e) => { if (e.key === "Enter") { commitStartText(); (e.target as HTMLInputElement).blur(); } }}
                disabled={busy}
                className="w-16 text-center text-[11px] tabular-nums bg-white/10 rounded-md py-1 text-white outline-none focus:bg-white/20 disabled:opacity-40"
                aria-label="Début précis (mm:ss.s)"
              />
              <button type="button" disabled={busy} onClick={() => onChangeStart(start + 0.1)} className="w-8 h-8 sm:w-6 sm:h-6 rounded-full bg-white/10 text-white/80 text-[10px] disabled:opacity-40">+.1</button>
              <button type="button" disabled={busy} onClick={() => onChangeStart(start + 1)} className="w-8 h-8 sm:w-6 sm:h-6 rounded-full bg-white/10 text-white/80 text-[10px] disabled:opacity-40">+1</button>
            </div>

            <button
              type="button"
              onClick={reviewSegment}
              disabled={busy || reviewing}
              className="order-last sm:order-none flex-shrink-0 px-3 py-2 sm:px-2.5 sm:py-1 rounded-full bg-white/10 text-white/80 text-[11px] disabled:opacity-40 hover:bg-white/20 transition-colors"
            >
              Revoir le passage
            </button>

            <div className="flex items-center gap-1">
              <button type="button" disabled={busy} onClick={() => onChangeEnd(end - 1)} className="w-8 h-8 sm:w-6 sm:h-6 rounded-full bg-white/10 text-white/80 text-[10px] disabled:opacity-40">-1</button>
              <button type="button" disabled={busy} onClick={() => onChangeEnd(end - 0.1)} className="w-8 h-8 sm:w-6 sm:h-6 rounded-full bg-white/10 text-white/80 text-[10px] disabled:opacity-40">-.1</button>
              <input
                type="text"
                inputMode="decimal"
                value={endText}
                onChange={(e) => setEndText(e.target.value)}
                onFocus={() => { endFocused.current = true; }}
                onBlur={() => { endFocused.current = false; commitEndText(); }}
                onKeyDown={(e) => { if (e.key === "Enter") { commitEndText(); (e.target as HTMLInputElement).blur(); } }}
                disabled={busy}
                className="w-16 text-center text-[11px] tabular-nums bg-white/10 rounded-md py-1 text-white outline-none focus:bg-white/20 disabled:opacity-40"
                aria-label="Fin précise (mm:ss.s)"
              />
              <button type="button" disabled={busy} onClick={() => onChangeEnd(end + 0.1)} className="w-8 h-8 sm:w-6 sm:h-6 rounded-full bg-white/10 text-white/80 text-[10px] disabled:opacity-40">+.1</button>
              <button type="button" disabled={busy} onClick={() => onChangeEnd(end + 1)} className="w-8 h-8 sm:w-6 sm:h-6 rounded-full bg-white/10 text-white/80 text-[10px] disabled:opacity-40">+1</button>
            </div>
          </div>
        </div>
      )}
      {/* Balise <style> ordinaire (pas styled-jsx — cf. historique : deux
          <style jsx> dans le même composant déclenchaient "nested
          styled-jsx tag" au build). Sélecteur spécifique (.playhead-range)
          pour ne rien heurter ailleurs dans l'app. */}
      <style>{`
        @keyframes indeterminate {
          0% { transform: translateX(-100%); }
          100% { transform: translateX(300%); }
        }
        input.playhead-range {
          -webkit-appearance: none;
          appearance: none;
          background: transparent;
          cursor: pointer;
        }
        input.playhead-range::-webkit-slider-runnable-track {
          background: transparent;
          height: 2px;
        }
        input.playhead-range::-moz-range-track {
          background: transparent;
          height: 2px;
        }
        input.playhead-range::-webkit-slider-thumb {
          -webkit-appearance: none;
          width: 10px;
          height: 10px;
          margin-top: -4px;
          border-radius: 9999px;
          background: #fbbf24;
          box-shadow: 0 0 0 1px rgba(0,0,0,0.4);
        }
        input.playhead-range::-moz-range-thumb {
          width: 10px;
          height: 10px;
          border: none;
          border-radius: 9999px;
          background: #fbbf24;
          box-shadow: 0 0 0 1px rgba(0,0,0,0.4);
        }
        /* Écran tactile : pastille plus grosse, attrapable au doigt. */
        @media (pointer: coarse) {
          input.playhead-range::-webkit-slider-thumb { width: 20px; height: 20px; margin-top: -9px; }
          input.playhead-range::-moz-range-thumb { width: 20px; height: 20px; }
        }
      `}</style>

      {error && (
        <p className="flex-shrink-0 text-center text-[11px] text-red-400 pb-2 px-4">{error}</p>
      )}
      {tooBigForDevice ? (
        <p className="flex-shrink-0 text-center text-[11px] text-red-400 pb-2 px-4">
          Vidéo trop lourde ({fmtSize(file.size)}, max {fmtSize(maxUploadBytes ?? 0)}) et ce navigateur ne sait pas
          la recadrer sur l&apos;appareil — choisis une vidéo plus légère.
        </p>
      ) : hugeFile && !busy ? (
        <p className="flex-shrink-0 text-center text-[11px] text-amber-300/90 pb-2 px-4">
          Vidéo très lourde ({fmtSize(file.size)}) : l&apos;envoi peut être long, surtout sur téléphone.
        </p>
      ) : null}
      <p className="flex-shrink-0 text-center text-[11px] text-white/60 pb-[calc(1rem+env(safe-area-inset-bottom))] px-4">
        {phase === "trimming"
          ? "Préparation du passage sur l'appareil — pour n'envoyer que le segment, pas toute la vidéo…"
          : phase === "converting"
            ? "Conversion en cours sur le serveur — ça peut prendre quelques secondes…"
            : `Ajuste le début et la fin, puis « Convertir » — ${maxDurationS}s maximum, ${maxUploadBytes ? `vidéo jusqu'à ${fmtSize(maxUploadBytes)}.` : ""}`}
      </p>
    </div>,
    document.body,
  );
}
