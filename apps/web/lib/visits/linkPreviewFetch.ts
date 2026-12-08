// Récupération réseau des aperçus de liens — SERVEUR UNIQUEMENT.
// Séparé de linkPreview.ts, qui est aussi importé par des composants
// client (parseYouTubeId…) : safeFetch dépend de node:dns.
// Passe désormais par safeFetch (contrôle SSRF à chaque redirection, DNS
// résolu) : auparavant un simple test du nom d'hôte + redirect "follow",
// alors que des URL fournies par l'utilisateur arrivent ici (import direct,
// partage) — retour de relecture.
import { safeFetch } from "@/lib/security/safeFetch";
import {
  BROWSER_UA,
  FETCH_TIMEOUT_MS,
  MAX_HTML_BYTES,
  decodeEntities,
  isSafePublicUrl,
  looksLikeBotWall,
  metaContent,
  type LinkMeta,
} from "@/lib/visits/linkPreview";

async function readCapped(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < maxBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  reader.cancel().catch(() => {});
  const buf = new Uint8Array(Math.min(total, maxBytes));
  let off = 0;
  for (const c of chunks) {
    const take = Math.min(c.byteLength, buf.byteLength - off);
    buf.set(c.subarray(0, take), off);
    off += take;
    if (off >= buf.byteLength) break;
  }
  return new TextDecoder("utf-8").decode(buf);
}

// Vérifie qu'une og:image se charge réellement (content-type image/*) — écarte
// les 404, les protections anti-hotlink côté serveur, les URLs cassées, pour ne
// pas afficher une vignette brisée dans la carte. On ne lit pas le corps.
async function imageLoads(url: string): Promise<boolean> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4500);
  try {
    const r = await safeFetch(url, {
      signal: ctrl.signal,
      headers: { "User-Agent": BROWSER_UA, Accept: "image/*", Range: "bytes=0-0" },
    });
    const ct = r.headers.get("content-type") ?? "";
    return (r.ok || r.status === 206) && ct.startsWith("image/");
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchLinkPreview(rawUrl: string): Promise<LinkMeta> {
  const empty: LinkMeta = { title: null, description: null, image: null, siteName: null };
  if (!isSafePublicUrl(rawUrl)) return empty;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await safeFetch(rawUrl, {
      signal: ctrl.signal,
      headers: {
        "User-Agent": BROWSER_UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.8",
      },
    });
    const ct = res.headers.get("content-type") ?? "";
    if (!res.ok || !ct.includes("html")) {
      return { ...empty, title: new URL(res.url || rawUrl).hostname };
    }
    // On ne lit que le début (le <head> contient les métadonnées).
    // Lecture BORNÉE : on s'arrête à MAX_HTML_BYTES au lieu de charger
    // toute la page en mémoire (arrayBuffer sans limite auparavant).
    const html = await readCapped(res, MAX_HTML_BYTES);

    const titleTag = html.match(/<title[^>]*>([^<]*)<\/title>/i);
    let title =
      metaContent(html, ["og:title", "twitter:title"]) ?? (titleTag ? decodeEntities(titleTag[1]) : null);
    // Mur anti-bot → titre inutile : on retombe sur le domaine (côté UI).
    if (title && looksLikeBotWall(title)) title = null;

    const description = metaContent(html, ["og:description", "twitter:description", "description"]);
    let image = metaContent(html, ["og:image:secure_url", "og:image", "twitter:image", "twitter:image:src"]);
    const siteName = metaContent(html, ["og:site_name"]) ?? new URL(res.url || rawUrl).hostname;

    // Résout une og:image relative contre l'URL finale, puis vérifie qu'elle
    // se charge vraiment (sinon vignette brisée dans la carte).
    if (image) {
      try {
        image = new URL(image, res.url || rawUrl).toString();
      } catch {
        image = null;
      }
      if (image && !(await imageLoads(image))) image = null;
    }
    return { title, description, image, siteName };
  } catch {
    return empty;
  } finally {
    clearTimeout(timer);
  }
}

