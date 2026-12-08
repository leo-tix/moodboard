"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Check, X } from "lucide-react";
import { getThumbnailUrl } from "@/lib/storage/urls";
import {
  VideoTrimModal,
  RemoteError,
  fetchVideoWithRetry,
  fileTitle,
  httpFallbackMessage,
  readJsonSafe,
} from "@/components/upload/VideoTrimModal";
import { YouTubeSectionPicker, type YouTubeSectionResult } from "@/components/upload/YouTubeSectionPicker";
import { isYouTubeHost, parseYouTubeId } from "@/lib/visits/linkPreview";

// Transforme un lien TikTok / Instagram / générique en GIF : la vidéo est
// téléchargée côté serveur (apps/gif-worker, via yt-dlp) puis passée à
// VideoTrimModal EXACTEMENT comme un fichier local déposé dans DropZone —
// ce composant ne fait que produire ce `File`, tout le reste (trim,
// conversion GIF, upload) est le pipeline existant, inchangé.

interface Ticket {
  url: string;
  token: string;
  expiresAt?: number;
  platform: "tiktok" | "instagram" | "generic";
  sourceLabel: string;
  sourceUrl: string;
  title: string | null;
  isAdmin: boolean;
}

interface PendingImport {
  file: File;
  sourceLabel: string;
  sourceUrl: string;
  initialStart?: number;
  initialEnd?: number;
}

/** GIF converti, conservé tant que l'enregistrement n'a pas réussi. */
interface ConvertedGif {
  gif: File;
  sourceLabel: string;
  sourceUrl: string;
}

interface ImportResult {
  inspirationId: string;
  thumbnailKey: string | null;
}

const fieldClass =
  "w-full bg-[var(--bg-base)] border border-[var(--border-subtle)] text-[var(--text-primary)] text-sm rounded-lg px-3 py-2.5 focus:outline-none focus:border-[var(--border-default)] transition-colors placeholder:text-[var(--text-tertiary)]";

function extFromContentType(contentType: string | null): string {
  if (!contentType) return "mp4";
  if (contentType.includes("webm")) return "webm";
  if (contentType.includes("quicktime")) return "mov";
  if (contentType.includes("matroska")) return "mkv";
  return "mp4";
}

// Paramètres de pistage ajoutés par les boutons "Partager" des applis —
// inutiles à yt-dlp, et ils rendent le lien illisible dans la source.
const TRACKING_PARAMS = /^(si|igsh|igshid|utm_[a-z]+|fbclid)$/i;

/** Nettoie ce que l'utilisateur colle (ou ce que la cible de partage
 *  mobile transmet, souvent "Regarde ça https://… " avec du texte autour) :
 *  extrait la 1re URL, ajoute https:// s'il manque, retire le pistage.
 *  `null` = rien qui ressemble à un lien. */
export function normalizeVideoUrl(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  let candidate = text.match(/https?:\/\/[^\s<>"']+/i)?.[0] ?? null;
  if (!candidate) {
    // Sans schéma ("www.tiktok.com/@x/video/1", "youtu.be/abc") : on
    // accepte un premier "mot" qui ressemble à un domaine.
    const bare = text.match(/(?:^|\s)((?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s<>"']*)?)/i)?.[1];
    if (!bare) return null;
    candidate = `https://${bare}`;
  }
  // Ponctuation de fin de phrase collée au lien ("… https://x.com/v/1).")
  candidate = candidate.replace(/[),.;!?»]+$/, "");
  try {
    const u = new URL(candidate);
    for (const key of [...u.searchParams.keys()]) {
      if (TRACKING_PARAMS.test(key)) u.searchParams.delete(key);
    }
    return u.toString();
  } catch {
    return null;
  }
}

/** Titre lisible tiré du lien quand la plateforme n'en fournit pas
 *  (TikTok/Instagram : pas de pré-lecture des métadonnées). */
function titleFromVideoUrl(raw: string): string {
  try {
    const u = new URL(raw);
    const host = u.hostname.replace(/^(www|m|vm|vt)\./, "");
    const user = u.pathname.match(/\/@([\w.-]+)/)?.[1];
    if (host.endsWith("tiktok.com")) return user ? `TikTok @${user}` : "TikTok";
    if (host.endsWith("instagram.com")) return "Instagram reel";
    return host;
  } catch {
    return "Vidéo";
  }
}


export function VideoLinkImportClient({ initialUrl }: { initialUrl?: string } = {}) {
  // Le champ affiche d'emblée le lien nettoyé (la cible de partage mobile
  // transmet souvent du texte autour).
  const [url, setUrl] = useState(() => (initialUrl ? normalizeVideoUrl(initialUrl) ?? initialUrl : ""));
  const [step, setStep] = useState<"idle" | "ticket" | "downloading" | "uploading">("idle");
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [pending, setPending] = useState<PendingImport | null>(null);
  // Avant : setPending(null) AVANT l'envoi à /api/upload/image → au moindre
  // échec (504, coupure réseau), le GIF converti était perdu et il fallait
  // tout refaire (téléchargement + trim + conversion). On le garde ici
  // jusqu'à l'enregistrement réussi, avec un bouton « Réessayer ».
  const [unsaved, setUnsaved] = useState<ConvertedGif | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Téléchargement en cours annulé si on quitte la page.
  const abortRef = useRef<AbortController | null>(null);
  const autoStarted = useRef(false);
  useEffect(() => () => abortRef.current?.abort(), []);

  const busy = step !== "idle";
  const normalizedUrl = useMemo(() => normalizeVideoUrl(url), [url]);
  const isValid = normalizedUrl !== null;
  // YouTube a son propre sous-flux (#7) : sélection d'une section AVANT
  // tout téléchargement, au lieu du téléchargement complet ci-dessous (une
  // vidéo YouTube peut être longue — voir YouTubeSectionPicker).
  const youtubeVideoId = useMemo(
    () => (normalizedUrl ? parseYouTubeId(normalizedUrl) : null),
    [normalizedUrl],
  );
  // Lien YouTube dont on ne sait pas lire l'ID (chaîne, playlist…) : avant,
  // il partait au flux générique qui répondait un 400 "utilisent le
  // sous-flux dédié", incompréhensible pour l'utilisateur.
  const youtubeUnrecognized = Boolean(normalizedUrl && !youtubeVideoId && isYouTubeHost(normalizedUrl));

  const handleSectionDownloaded = (section: YouTubeSectionResult) => {
    setPending({
      file: section.file,
      sourceLabel: section.sourceLabel,
      sourceUrl: section.sourceUrl,
      initialStart: section.initialStart,
      initialEnd: section.initialEnd,
    });
    setUrl("");
  };

  const handleSectionError = (message: string, detailMessage: string | null) => {
    setError(message);
    setDetail(detailMessage);
  };

  const handleImport = async (rawOverride?: string) => {
    const target = normalizeVideoUrl(rawOverride ?? url);
    if (!target || busy) return;
    if (parseYouTubeId(target) || isYouTubeHost(target)) return;
    setError(null);
    setDetail(null);
    setResult(null);
    setUnsaved(null);

    const ctrl = new AbortController();
    abortRef.current = ctrl;
    let isAdmin = false;
    // Erreur venue de notre route ticket : `detail` y est déjà réservé aux
    // admins côté serveur.
    let ticketFailed = false;

    try {
      setStep("ticket");
      const getTicket = async (): Promise<Ticket> => {
        let ticketRes: Response;
        try {
          ticketRes = await fetch("/api/video-link/ticket", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url: target }),
            signal: ctrl.signal,
          });
        } catch {
          throw new RemoteError("Connexion impossible — vérifie ta connexion et réessaie.", "network");
        }
        // Corps lu sans planter : une page HTML Vercel (504, 413…) donnait
        // avant "Erreur réseau — vérifie ta connexion", à tort.
        const ticket = await readJsonSafe<Partial<Ticket> & { error?: string; code?: string; detail?: string }>(ticketRes);
        if (!ticketRes.ok || !ticket?.url || !ticket.token) {
          ticketFailed = true;
          throw new RemoteError(
            ticket?.error || (ticketRes.ok ? "Import impossible." : httpFallbackMessage(ticketRes.status)),
            ticket?.code || "ticket",
            ticketRes.status,
            ticket?.detail ?? null,
          );
        }
        isAdmin = Boolean(ticket.isAdmin);
        setStep("downloading");
        return ticket as Ticket;
      };

      const { ticket, blob, contentType } = await fetchVideoWithRetry(
        getTicket,
        () => ({ url: target }),
        ctrl.signal,
      );

      const ext = extFromContentType(contentType);
      // Le nom du fichier devient le titre par défaut du GIF dans la
      // bibliothèque (cf. /api/upload/image) : « video » auparavant.
      const name = fileTitle((ticket as { title?: string | null }).title) || titleFromVideoUrl(target);
      const file = new File([blob], `${name}.${ext}`, { type: blob.type || "video/mp4" });
      setPending({ file, sourceLabel: ticket.sourceLabel, sourceUrl: ticket.sourceUrl });
      setUrl("");
    } catch (e) {
      if (ctrl.signal.aborted) return;
      if (e instanceof RemoteError) {
        // Message du worker (français, destiné à l'utilisateur) pour TOUS ;
        // la ligne yt-dlp brute reste réservée aux admins.
        setError(e.message);
        setDetail(isAdmin || ticketFailed ? e.detail : null);
      } else {
        setError("Erreur inattendue pendant l'import. Réessaie.");
      }
    } finally {
      if (abortRef.current === ctrl) abortRef.current = null;
      setStep("idle");
    }
  };

  // Lancement auto si on arrive avec un lien pré-rempli (ex. l'extension
  // Chrome, ou la cible de partage mobile, qui ouvre cette page avec
  // ?url=…) — même pattern que YouTubeImportClient. handleImport() ignore
  // déjà les liens invalides/YouTube en interne.
  useEffect(() => {
    // Lancé en micro-tâche : pas de setState synchrone dans le corps de
    // l'effet (rendus en cascade, cf. react-hooks/set-state-in-effect).
    // Ref : un seul lancement même si l'effet est rejoué (StrictMode).
    if (!initialUrl?.trim() || autoStarted.current) return;
    autoStarted.current = true;
    void Promise.resolve().then(() => handleImport(initialUrl));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Envoi du GIF à /api/upload/image, avec UN 2e essai automatique sur
  // erreur 5xx/réseau (souvent un 504 passager de la fonction Vercel).
  const saveGif = async (item: ConvertedGif) => {
    setUnsaved(item);
    setStep("uploading");
    setError(null);
    setDetail(null);
    const attemptOnce = async (): Promise<{ ok: true; data: ImportResult } | { ok: false; retryable: boolean; message: string }> => {
      const fd = new FormData();
      fd.append("file", item.gif);
      fd.append("source", item.sourceLabel);
      fd.append("sourceUrl", item.sourceUrl);
      let res: Response;
      try {
        res = await fetch("/api/upload/image", { method: "POST", body: fd });
      } catch {
        return { ok: false, retryable: true, message: "Connexion interrompue pendant l'enregistrement du GIF." };
      }
      const data = await readJsonSafe<{ inspirationId?: string; image?: { thumbnailKey?: string }; error?: string }>(res);
      if (res.ok && data?.inspirationId) {
        return { ok: true, data: { inspirationId: data.inspirationId, thumbnailKey: data.image?.thumbnailKey ?? null } };
      }
      return {
        ok: false,
        retryable: res.status >= 500,
        message: data?.error || (res.ok ? "Échec de l'enregistrement du GIF." : httpFallbackMessage(res.status)),
      };
    };

    try {
      let out = await attemptOnce();
      if (!out.ok && out.retryable) {
        await new Promise((r) => setTimeout(r, 1500));
        out = await attemptOnce();
      }
      if (out.ok) {
        setUnsaved(null);
        setResult(out.data);
      } else {
        setError(out.message);
      }
    } finally {
      setStep("idle");
    }
  };

  const handleConverted = (gifFile: File, meta: PendingImport) => {
    // On ferme la modale (le GIF est prêt) mais on garde le GIF dans
    // `unsaved` jusqu'à l'enregistrement réussi.
    setPending(null);
    void saveGif({ gif: gifFile, sourceLabel: meta.sourceLabel, sourceUrl: meta.sourceUrl });
  };

  const reset = () => {
    setResult(null);
    setError(null);
    setDetail(null);
    setUnsaved(null);
    setUrl("");
    setTimeout(() => inputRef.current?.focus(), 50);
  };

  const stepLabel =
    step === "ticket" ? "Vérification…" : step === "downloading" ? "Téléchargement de la vidéo…" : step === "uploading" ? "Import…" : null;

  return (
    <div className="space-y-6 max-w-lg">
      <div className="space-y-1.5">
        <p className="text-xs text-[var(--text-tertiary)]">
          Colle le lien d&apos;une vidéo TikTok, Instagram, ou une autre source — la vidéo est téléchargée côté
          serveur puis tu choisis le passage à convertir en GIF.
        </p>
        <div className="flex flex-wrap gap-2 text-[10px] text-[var(--text-tertiary)]">
          <span className="px-2 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
            tiktok.com/…
          </span>
          <span className="px-2 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
            instagram.com/reel/…
          </span>
          <span className="px-2 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
            autre lien vidéo direct
          </span>
        </div>
      </div>

      {/* flex-wrap : à 375px, le bouton pendant le chargement ("Téléchargement
          de la vidéo…") écrasait le champ ; il passe dessous plutôt. */}
      <div className="flex flex-wrap sm:flex-nowrap gap-2">
        <input
          ref={inputRef}
          // type="text" + inputMode="url" plutôt que type="url" : le
          // navigateur ne bloque/ne reformate pas un collage contenant du
          // texte autour du lien (fréquent depuis le bouton Partager), et
          // le clavier mobile reste celui des URL.
          type="text"
          inputMode="url"
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="go"
          value={url}
          onChange={(e) => { setUrl(e.target.value); setError(null); setDetail(null); }}
          onKeyDown={(e) => { if (e.key === "Enter") handleImport(); }}
          placeholder="https://www.tiktok.com/@…/video/…"
          className={`${fieldClass} flex-1 min-w-0 basis-full sm:basis-auto`}
          disabled={busy}
          autoFocus
        />
        {!youtubeVideoId && (
          <button
            onClick={() => handleImport()}
            disabled={busy || !isValid || youtubeUnrecognized}
            className="w-full sm:w-auto justify-center px-4 py-2.5 bg-[var(--text-primary)] text-[var(--bg-base)] text-sm rounded-lg disabled:opacity-40 hover:opacity-90 transition-opacity flex items-center gap-2 flex-shrink-0"
          >
            {busy ? (
              <>
                <span className="w-3.5 h-3.5 rounded-full border-2 border-[var(--bg-base)] border-t-transparent animate-spin" />
                {stepLabel}
              </>
            ) : (
              "Importer"
            )}
          </button>
        )}
      </div>

      {url.trim() && !isValid && (
        <p className="text-[10px] text-red-400 -mt-3">Colle un lien complet (ex. https://www.tiktok.com/…)</p>
      )}

      {youtubeUnrecognized && (
        <p className="text-[10px] text-red-400 -mt-3">
          Lien YouTube non reconnu : colle le lien d&apos;une vidéo précise (youtube.com/watch?v=…, youtu.be/…, ou
          /shorts/…), pas d&apos;une chaîne ou d&apos;une playlist.
        </p>
      )}

      {youtubeVideoId && normalizedUrl && (
        <YouTubeSectionPicker
          url={normalizedUrl}
          videoId={youtubeVideoId}
          onDownloaded={handleSectionDownloaded}
          onError={handleSectionError}
        />
      )}

      {error && (
        <div className="flex items-start gap-3 p-4 rounded-xl bg-red-500/10 border border-red-500/20">
          <span className="text-red-400 flex-shrink-0 flex"><X size={16} strokeWidth={2} /></span>
          <div className="min-w-0">
            <p className="text-sm text-red-400 font-medium">
              {unsaved ? "GIF converti, mais pas encore enregistré" : "Import échoué"}
            </p>
            <p className="text-xs text-red-300/80 mt-0.5">{error}</p>
            {detail && <p className="text-[10px] text-red-300/50 mt-1.5 font-mono break-words">{detail}</p>}
            {unsaved && (
              <button
                onClick={() => saveGif(unsaved)}
                disabled={busy}
                className="mt-2.5 px-3 py-2 rounded-lg bg-red-500/20 text-xs text-red-200 hover:bg-red-500/30 disabled:opacity-40 transition-colors"
              >
                Réessayer l&apos;enregistrement
              </button>
            )}
          </div>
        </div>
      )}

      {result && (
        <div className="flex items-start gap-4 p-4 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
          {result.thumbnailKey && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={getThumbnailUrl(result.thumbnailKey)}
              alt=""
              className="w-16 h-16 rounded-lg object-cover flex-shrink-0 bg-[var(--bg-elevated)]"
            />
          )}
          <div className="flex-1 min-w-0 space-y-1">
            <div className="flex items-center gap-2">
              <span className="text-green-400 flex"><Check size={14} strokeWidth={2} /></span>
              <p className="text-xs font-medium text-[var(--text-primary)]">GIF importé</p>
            </div>
            <div className="flex gap-3 pt-1">
              <Link
                href={`/library/${result.inspirationId}`}
                className="text-[10px] text-[var(--accent,#a78bfa)] hover:opacity-80 transition-opacity"
              >
                Voir dans la bibliothèque →
              </Link>
              <button
                onClick={reset}
                className="text-[10px] text-[var(--text-tertiary)] hover:text-[var(--text-secondary)] transition-colors"
              >
                Importer un autre lien
              </button>
            </div>
          </div>
        </div>
      )}

      {pending && (
        <VideoTrimModal
          file={pending.file}
          initialStart={pending.initialStart}
          initialEnd={pending.initialEnd}
          onCancel={() => setPending(null)}
          onConverted={(gifFile) => handleConverted(gifFile, pending)}
        />
      )}
    </div>
  );
}
