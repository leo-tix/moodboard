// Téléchargement d'une image distante pour les imports par lien
// (/api/import/direct — extension, bookmarklet, partage — et /api/import/url —
// Pinterest). Centralise ce qui rendait ces imports instables :
//
// - plafond de taille BRUT aligné sur QUOTA.MAX_UPLOAD_SIZE_BYTES (50 Mo) et
//   appliqué PENDANT la lecture du flux : un `arrayBuffer()` non borné pouvait
//   avaler n'importe quel fichier en RAM, et le plafond de stockage (10 Mo)
//   appliqué à la taille brute refusait des images qui finissent à ~1 Mo en WebP ;
// - types génériques (application/octet-stream, binary/octet-stream, vide),
//   fréquents sur les CDN/S3 : on regarde les octets magiques au lieu de
//   refuser sur l'en-tête ;
// - liste de candidats essayés dans l'ordre (Pinterest 736x → originals → …,
//   miniatures YouTube maxres → hq) : le premier qui répond une vraie image gagne.

import { safeFetch } from "@/lib/security/safeFetch";
import { QUOTA } from "@/lib/storage/quota";

export const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// AVIF/WebP en tête : certains CDN négocient le format sur Accept et
// renvoyaient sinon du HTML ou un 406 à un client qui n'annonce que `image/*`.
const IMAGE_ACCEPT = "image/avif,image/webp,image/jpeg,image/png;q=0.9,*/*;q=0.5";

const GENERIC_TYPES = new Set(["", "application/octet-stream", "binary/octet-stream"]);

export type RemoteImageErrorKind = "http" | "not_image" | "html" | "too_large" | "network";

export class RemoteImageError extends Error {
  constructor(
    message: string,
    public kind: RemoteImageErrorKind,
    // Vrai si au moins un candidat a renvoyé une page HTML : l'appelant peut
    // alors tenter l'og:image de cette page (lien de page collé à la place
    // d'un lien d'image).
    public sawHtml = false,
  ) {
    super(message);
  }
}

/**
 * Reconnaît les formats acceptés à leurs octets magiques. Sert uniquement à
 * départager un type MIME générique — le décodage sharp (checkImageFormat)
 * reste le contrôle qui fait autorité.
 */
export function sniffImageType(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf[0] === 0x89 && buf.toString("ascii", 1, 4) === "PNG") return "image/png";
  if (buf.toString("ascii", 0, 4) === "GIF8") return "image/gif";
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (buf.toString("ascii", 4, 8) === "ftyp") {
    const brand = buf.toString("ascii", 8, 12);
    if (brand === "avif" || brand === "avis") return "image/avif";
    if (["heic", "heix", "mif1", "msf1", "hevc"].includes(brand)) return "image/heif";
  }
  if (
    (buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0x00) ||
    (buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0x00 && buf[3] === 0x2a)
  ) return "image/tiff";
  return null;
}

/** Lit le corps en s'arrêtant dès que `max` octets sont dépassés. */
async function readBounded(res: Response, max: number): Promise<Buffer> {
  const declared = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => {});
    throw new RemoteImageError(`Image trop lourde (max ${Math.round(max / 1024 / 1024)} Mo)`, "too_large");
  }
  if (!res.body) return Buffer.from(await res.arrayBuffer());

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    // content-length peut mentir ou manquer (chunked) : on recompte.
    if (total > max) {
      await reader.cancel().catch(() => {});
      throw new RemoteImageError(`Image trop lourde (max ${Math.round(max / 1024 / 1024)} Mo)`, "too_large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * Miniatures YouTube : l'extension et les partages remontent souvent
 * hqdefault/mqdefault (480 px au mieux). maxresdefault n'existe pas pour
 * toutes les vidéos (404), d'où la cascade jusqu'à l'URL d'origine.
 */
export function expandImageCandidates(url: string): string[] {
  const m = url.match(/^https?:\/\/i\d?\.ytimg\.com\/(vi|vi_webp)\/([\w-]{6,})\/[\w-]+\.(jpg|webp)/i);
  if (!m) return [url];
  const id = m[2];
  return [...new Set([
    `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`,
    `https://i.ytimg.com/vi/${id}/sddefault.jpg`,
    `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    url,
  ])];
}

/**
 * Essaie chaque candidat dans l'ordre et renvoie la première réponse qui est
 * vraiment une image. Lève RemoteImageError (avec la dernière cause) si aucun
 * ne convient.
 */
export async function fetchRemoteImage(
  candidates: string[],
  opts: { referer?: string; timeoutMs?: number; maxBytes?: number } = {},
): Promise<{ buffer: Buffer; url: string }> {
  const maxBytes = opts.maxBytes ?? QUOTA.MAX_UPLOAD_SIZE_BYTES;
  let lastError: RemoteImageError = new RemoteImageError("Aucune URL d'image", "not_image");
  let sawHtml = false;

  for (const url of candidates) {
    try {
      const res = await safeFetch(url, {
        headers: {
          "User-Agent": BROWSER_UA,
          Accept: IMAGE_ACCEPT,
          "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.8",
          ...(opts.referer ? { Referer: opts.referer } : {}),
        },
        signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
      });

      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        lastError = new RemoteImageError(`HTTP ${res.status}`, "http");
        continue;
      }

      const ct = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      if (ct.includes("html")) {
        await res.body?.cancel().catch(() => {});
        sawHtml = true;
        lastError = new RemoteImageError("Le lien pointe vers une page, pas vers une image", "html");
        continue;
      }
      if (!ct.startsWith("image/") && !GENERIC_TYPES.has(ct)) {
        await res.body?.cancel().catch(() => {});
        lastError = new RemoteImageError(`Type inattendu : ${ct}`, "not_image");
        continue;
      }

      const buffer = await readBounded(res, maxBytes);
      // Type générique : seuls les octets disent si c'est une image.
      if (!ct.startsWith("image/") && !sniffImageType(buffer)) {
        lastError = new RemoteImageError("Le fichier téléchargé n'est pas une image", "not_image");
        continue;
      }
      return { buffer, url };
    } catch (e) {
      if (e instanceof RemoteImageError) {
        // Trop lourd : inutile d'essayer une variante plus grande ensuite.
        if (e.kind === "too_large") throw e;
        lastError = e;
      } else {
        lastError = new RemoteImageError((e as Error).message || "Erreur réseau", "network");
      }
    }
  }

  lastError.sawHtml = sawHtml;
  throw lastError;
}
