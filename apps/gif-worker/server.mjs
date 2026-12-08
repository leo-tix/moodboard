// Service autonome de conversion vidéo → GIF (trim in/out + ffmpeg), pensé
// pour tourner sur un petit VPS partagé avec d'autres projets (2 vCPU/3.7 Go
// ici) : une seule conversion ffmpeg à la fois par défaut, durée et poids
// d'entrée plafonnés, fichiers temporaires toujours nettoyés. Appelé
// serveur-à-serveur depuis apps/web (jamais exposé au navigateur) via un
// jeton partagé — voir .env.example.
import express from "express";
import multer from "multer";
import { spawn } from "node:child_process";
import { mkdtemp, rm, stat, readdir, writeFile, mkdir } from "node:fs/promises";
import { existsSync, createReadStream } from "node:fs";
import { pipeline } from "node:stream";
import { tmpdir } from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";

const PORT = process.env.PORT || 8091;
const TOKEN = process.env.GIF_WORKER_TOKEN;
// Origine autorisée à appeler ce service directement depuis le navigateur
// (le navigateur envoie la vidéo ICI, pas via une fonction Vercel — une
// vidéo dépasse facilement la limite de payload des fonctions serverless
// Vercel, ~4.5 Mo). Le ticket (voir plus bas) limite ce qu'un appel
// cross-origin peut faire : un jeton signé, à courte durée de vie, émis
// par apps/web après vérification de session utilisateur.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGIN || "https://moodboard.leotix.fr,http://localhost:3000")
  .split(",").map((s) => s.trim()).filter(Boolean);
// 1,5 Go — généreux volontairement : la vidéo brute n'est JAMAIS conservée
// (fichier temporaire supprimé après conversion, voir cleanup()), seul le
// GIF recadré repart. Le "-ss" avant "-i" (seek d'ENTRÉE, pas de décodage)
// fait que le poids du fichier source n'allonge pas le temps de conversion
// du passage recadré — seul le temps de transfert en dépend (retour
// utilisateur 2026-10-16).
const MAX_UPLOAD_BYTES = Number(process.env.MAX_UPLOAD_BYTES || 1.5 * 1024 * 1024 * 1024);
const MAX_DURATION_S = Number(process.env.MAX_DURATION_S || 15);
const MAX_WIDTH = Number(process.env.MAX_WIDTH || 480);
const DEFAULT_FPS = Number(process.env.DEFAULT_FPS || 12);
const MAX_FPS = Number(process.env.MAX_FPS || 20);
const MAX_CONCURRENCY = Number(process.env.MAX_CONCURRENCY || 1);
const FFMPEG_TIMEOUT_MS = Number(process.env.FFMPEG_TIMEOUT_MS || 90_000);
// Le GIF produit repart vers /api/upload/image, une fonction Vercel dont le
// corps de requête est plafonné à ~4,5 Mo (même limite qui, côté vidéo
// d'entrée, justifie déjà l'upload direct navigateur→worker plus haut). Un
// passage long/chargé en mouvement peut facilement dépasser ça même à
// 480px/12fps — plutôt que de produire un GIF que l'étape suivante
// rejettera avec un 413 sans message utile, on retente ICI à qualité
// réduite jusqu'à passer sous ce plafond (marge sous 4,5 Mo), avant de
// renvoyer un message clair si même la qualité la plus basse ne suffit pas
// (constaté en prod 2026-10-21 sur un passage de 11s haute résolution).
const MAX_OUTPUT_BYTES = Number(process.env.MAX_OUTPUT_BYTES || 4 * 1024 * 1024);
// Paliers de repli (fps, largeur) essayés dans l'ordre tant que le GIF
// dépasse MAX_OUTPUT_BYTES — le premier palier est toujours les réglages
// demandés tels quels.
const OUTPUT_SIZE_FALLBACKS = [
  { fps: 10, width: 360 },
  { fps: 8, width: 320 },
  { fps: 6, width: 240 },
];

// ── Import vidéo par lien (TikTok / Instagram / générique → GIF) ─────────
// Téléchargement complet via yt-dlp, en sous-processus — même esprit que
// /convert : poids plafonné, nettoyage systématique, concurrence à part
// (réseau/disque, pas CPU ffmpeg : sa propre file, voir runYtDlpExclusive).
const YTDLP_BIN = process.env.YTDLP_BIN || "yt-dlp";
// 2 téléchargements en parallèle (réseau/disque, peu de CPU) : avec 1, un
// seul téléchargement lent (jusqu'à FETCH_TIMEOUT_MS) bloquait TOUS les
// autres utilisateurs, dont les tickets expiraient en file d'attente.
const YTDLP_MAX_CONCURRENCY = Number(process.env.YTDLP_MAX_CONCURRENCY || 2);
// Les métadonnées (/meta-url, appelé par une fonction Vercel à durée
// limitée) ont leur PROPRE file : elles ne doivent jamais attendre derrière
// un téléchargement de plusieurs minutes, sinon la fonction Vercel expire.
const YTDLP_META_CONCURRENCY = Number(process.env.YTDLP_META_CONCURRENCY || 2);
// Runtime JS utilisé par yt-dlp pour résoudre les défis YouTube (signature/
// « n »). Sans lui, YouTube ne renvoie qu'une partie des formats, voire
// aucun — source majeure d'échecs aléatoires. Node est déjà dans l'image.
const YTDLP_JS_RUNTIME = process.env.YTDLP_JS_RUNTIME || "node";
// Mise à jour périodique de yt-dlp (0 = désactivée). Les plateformes cassent
// régulièrement les extracteurs : une version de plus de quelques semaines
// suffit à rendre les imports YouTube/Instagram/TikTok aléatoires.
const YTDLP_AUTO_UPDATE_HOURS = Number(process.env.YTDLP_AUTO_UPDATE_HOURS ?? 24);
const YTDLP_VENV = process.env.YTDLP_VENV || "";
// 500 Mo / 10 min — mêmes plafonds que les métadonnées vérifiées côté
// apps/web (/api/video-link/ticket) AVANT l'émission du ticket ; reposés
// ici en dur comme GARDE-FOU RÉEL (le ticket n'est pas lié à une URL
// précise, comme pour /convert — c'est CE service qui fait foi).
const MAX_FETCH_BYTES = Number(process.env.MAX_FETCH_BYTES || 500 * 1024 * 1024);
const MAX_FETCH_DURATION_S = Number(process.env.MAX_FETCH_DURATION_S || 600);
const FETCH_TIMEOUT_MS = Number(process.env.FETCH_TIMEOUT_MS || 180_000);
// 30s : testé en local, l'extraction -J prend 2-5s en régime normal, mais le
// tout premier appel peut dépasser largement (cache d'extracteur à froid) —
// marge pour ne pas rejeter une vidéo légitime sur un simple cold start.
const META_TIMEOUT_MS = Number(process.env.META_TIMEOUT_MS || 30_000);
// Section YouTube (#7) : borne DUPLIQUÉE ici par sécurité (même esprit que
// MAX_FETCH_BYTES/MAX_FETCH_DURATION_S pour /fetch-url) — le ticket émis
// par apps/web n'est pas lié à une plage précise, ce service doit
// revalider par lui-même. Volontairement bien plus bas que
// MAX_FETCH_DURATION_S : on ne télécharge jamais plus qu'un passage.
const MAX_FETCH_SECTION_DURATION_S = Number(process.env.MAX_FETCH_SECTION_DURATION_S || 120);

// Fichiers cookies.txt (format Netscape) optionnels pour yt-dlp — contournent
// le mur de connexion Instagram/YouTube rencontré depuis l'IP datacenter du
// VPS. Chemin fixe dans un volume dédié (./secrets sur le VPS, voir
// compose.yaml) : déposés soit manuellement (scp), soit via l'écran admin
// de apps/web (POST /admin/cookies ci-dessous) — jamais dans le repo/git,
// jamais transmis en chat. Absent = comportement actuel (anonyme), inchangé.
// Voir README.md § Authentification yt-dlp.
const SECRETS_DIR = process.env.YTDLP_SECRETS_DIR || "/secrets";
const COOKIES_PATHS = {
  youtube: path.join(SECRETS_DIR, "cookies-youtube.txt"),
  instagram: path.join(SECRETS_DIR, "cookies-instagram.txt"),
};
const COOKIES_MAX_BYTES = 1_000_000; // 1 Mo — un cookies.txt tient très largement dedans

function platformFor(url) {
  const host = url.hostname.replace(/^www\./, "").toLowerCase();
  if (host.endsWith("youtube.com") || host === "youtu.be") return "youtube";
  if (host.endsWith("instagram.com")) return "instagram";
  return null;
}

function cookiesArgsFor(url) {
  const platform = platformFor(url);
  const file = platform && COOKIES_PATHS[platform];
  return file && existsSync(file) ? ["--cookies", file] : [];
}

if (!TOKEN) {
  console.error("GIF_WORKER_TOKEN manquant — arrêt (voir .env.example).");
  process.exit(1);
}

// ── File d'attente simple : au plus `max` tâches en parallèle, pour ne pas
// affamer les autres projets du VPS. Une instance par ressource (ffmpeg,
// yt-dlp) : les deux n'ont pas le même profil (CPU vs réseau/disque), pas de
// raison de les serialiser ensemble. ──────────────────────────────────────
function createLimiter(max) {
  let active = 0;
  const queue = [];
  return function runExclusive(task, signal) {
    return new Promise((resolve, reject) => {
      const attempt = () => {
        if (active >= max) { queue.push(attempt); return; }
        // Client parti pendant l'attente en file : inutile d'occuper un
        // créneau (et de faire attendre les suivants) pour rien.
        if (signal?.aborted) {
          reject(new Error("aborted"));
          const next = queue.shift();
          if (next) next();
          return;
        }
        active++;
        task().then(resolve, reject).finally(() => {
          active--;
          const next = queue.shift();
          if (next) next();
        });
      };
      attempt();
    });
  };
}
const runExclusive = createLimiter(MAX_CONCURRENCY);
const runYtDlpExclusive = createLimiter(YTDLP_MAX_CONCURRENCY);
const runYtDlpMetaExclusive = createLimiter(YTDLP_META_CONCURRENCY);

function timingSafeTokenEqual(a, b) {
  const bufA = Buffer.from(a || "");
  const bufB = Buffer.from(b || "");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// Deux formes de jeton acceptées :
//  · le jeton statique (GIF_WORKER_TOKEN tel quel) — usage server-to-server
//    (tests, ou un futur appel direct depuis apps/web).
//  · un TICKET signé « <expirationUnix>.<hmacHex> », où hmacHex =
//    HMAC-SHA256(GIF_WORKER_TOKEN, expirationUnix) — émis par apps/web
//    après vérification de session, à courte durée de vie. C'est la forme
//    utilisée par le navigateur : le secret statique n'est JAMAIS envoyé
//    au client, seul ce ticket éphémère l'est.
function verifyTicket(ticket) {
  const [expStr, mac] = String(ticket || "").split(".");
  const exp = Number(expStr);
  if (!exp || !mac || !Number.isFinite(exp)) return false;
  if (Date.now() / 1000 > exp) return false;
  const expected = crypto.createHmac("sha256", TOKEN).update(expStr).digest("hex");
  return timingSafeTokenEqual(mac, expected);
}

function requireAuth(req, res, next) {
  const header = req.get("authorization") || "";
  const provided = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (timingSafeTokenEqual(provided, TOKEN) || verifyTicket(provided)) return next();
  return res.status(401).json({ error: "unauthorized" });
}

// Jeton STATIQUE uniquement (pas de ticket signé) — réservé aux routes
// /admin/*, jamais appelées depuis le navigateur : seul apps/web (après
// vérification requireAdmin côté session) les relaie, avec le secret
// partagé qui n'est jamais exposé au client.
function requireStaticToken(req, res, next) {
  const header = req.get("authorization") || "";
  const provided = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (timingSafeTokenEqual(provided, TOKEN)) return next();
  return res.status(401).json({ error: "unauthorized" });
}

function runFfmpeg(args, { timeoutMs = FFMPEG_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    proc.stderr.on("data", (d) => { stderr += d.toString(); if (stderr.length > 8000) stderr = stderr.slice(-8000); });
    const killer = setTimeout(() => proc.kill("SIGKILL"), timeoutMs);
    proc.on("error", (err) => { clearTimeout(killer); reject(err); });
    proc.on("close", (code) => {
      clearTimeout(killer);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg a échoué (code ${code}): ${stderr.slice(-2000)}`));
    });
  });
}

// Plages non routables sur Internet — même esprit que le garde-fou SSRF
// d'apps/web (lib/security/safeFetch.ts), réimplémenté en léger ici : les
// deux services sont indépendants (gif-worker n'a aucune dépendance sur
// apps/web). yt-dlp fait ensuite ses propres requêtes (et suit lui-même
// ses redirections) : ce contrôle porte sur l'URL fournie, pas sur chaque
// saut de redirection — risque résiduel assumé, pas une garantie absolue.
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && (b === 168 || b === 0)) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const addr = ip.toLowerCase();
    if (addr === "::1" || addr === "::") return true;
    if (addr.startsWith("fc") || addr.startsWith("fd") || addr.startsWith("fe80")) return true;
    const v4 = addr.match(/(\d{1,3}(?:\.\d{1,3}){3})$/)?.[1];
    return v4 ? isPrivateIp(v4) : false;
  }
  return true; // ni IPv4 ni IPv6 → refusé par défaut
}

async function assertPublicVideoUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("URL invalide");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Seuls http et https sont acceptés");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error("Adresse réseau interne refusée");
    return url;
  }
  let addresses;
  try {
    addresses = await dns.lookup(host, { all: true });
  } catch {
    throw new Error("Hôte introuvable");
  }
  if (addresses.length === 0 || addresses.some((a) => isPrivateIp(a.address))) {
    throw new Error("Adresse réseau interne refusée");
  }
  return url;
}

// Lance yt-dlp, capture stdout (JSON des métadonnées, ou rien pour un
// téléchargement) et stderr (message d'erreur exploitable côté appelant).
// Stdout plafonné : -J sur une vidéo seule (--no-playlist) tient très
// largement dans cette marge ; ça évite un stdout démesuré de saturer la
// mémoire sur une URL inattendue.
let ytDlpRunning = 0; // processus yt-dlp en cours (voir updateYtDlp)
function runYtDlp(args, { timeoutMs, captureStdout = false, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new YtDlpError("aborted", ""));
    const proc = spawn(YTDLP_BIN, args, { stdio: ["ignore", captureStdout ? "pipe" : "ignore", "pipe"] });
    ytDlpRunning++;
    proc.on("close", () => { ytDlpRunning--; });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    if (captureStdout) {
      proc.stdout.on("data", (d) => { if (stdout.length < 5_000_000) stdout += d.toString(); });
    }
    proc.stderr.on("data", (d) => { stderr += d.toString(); if (stderr.length > 8000) stderr = stderr.slice(-8000); });
    const killer = setTimeout(() => { timedOut = true; proc.kill("SIGKILL"); }, timeoutMs);
    // Client parti (onglet fermé, annulation) : on tue yt-dlp tout de suite
    // pour libérer le créneau au lieu de télécharger dans le vide.
    const onAbort = () => proc.kill("SIGKILL");
    signal?.addEventListener("abort", onAbort, { once: true });
    const done = () => { clearTimeout(killer); signal?.removeEventListener("abort", onAbort); };
    proc.on("error", (err) => { done(); reject(err); });
    proc.on("close", (code) => {
      done();
      if (code === 0) return resolve(stdout);
      if (signal?.aborted) return reject(new YtDlpError("aborted", stderr));
      if (timedOut) return reject(new YtDlpError("timeout", stderr));
      reject(new YtDlpError(null, stderr, code));
    });
  });
}

// ── Erreurs yt-dlp → code stable + message utilisateur ─────────────────
// Avant : le stderr brut (anglais, technique) remontait tel quel, et toutes
// les causes se ressemblaient. Ici on classe les causes connues pour que
// l'UI affiche quoi faire, et pour savoir lesquelles valent un 2e essai.
const YTDLP_ERROR_RULES = [
  { code: "login_required", re: /login required|http error 401|sign in to confirm|use --cookies|cookies-from-browser|empty media response|requested content is not available|rate-limit reached or login|not a bot/i,
    message: "La plateforme exige une connexion pour cette vidéo depuis notre serveur. Réessaie dans quelques minutes ; si ça persiste, les cookies d'import (Réglages → Import vidéo) sont à renouveler." },
  { code: "private", re: /private video|this video is private|account is private|members-only|join this channel/i,
    message: "Cette vidéo est privée ou réservée aux abonnés : impossible de la récupérer." },
  { code: "unavailable", re: /video (?:is )?unavailable|has been removed|no longer available|does not exist|404: not found|post .* (?:not|isn't) available|this content isn.t available/i,
    message: "Vidéo introuvable : elle a peut-être été supprimée, ou le lien est incomplet." },
  { code: "geo_blocked", re: /not available in your country|geo.?restrict|blocked it in your country/i,
    message: "Vidéo bloquée géographiquement pour notre serveur." },
  { code: "age_restricted", re: /age.?restrict|confirm your age|inappropriate for some users/i,
    message: "Vidéo soumise à une limite d'âge : elle nécessite un compte connecté (cookies d'import)." },
  { code: "live", re: /live event will begin|is a live|premieres in|is_live/i,
    message: "Les directs et premières ne peuvent pas être importés — réessaie une fois la vidéo publiée." },
  { code: "unsupported", re: /unsupported url|no video formats found|no video could be found|there's no video in this/i,
    message: "Aucune vidéo trouvée à ce lien (lien non pris en charge, ou publication sans vidéo)." },
  { code: "rate_limited", re: /http error 429|too many requests|rate.?limit/i,
    message: "La plateforme limite temporairement nos requêtes. Réessaie dans quelques minutes." },
  { code: "too_large", re: /file is larger than max-filesize|does not pass filter/i,
    message: "Vidéo trop longue ou trop lourde pour être importée." },
  { code: "network", re: /timed out|timeout|connection (?:reset|refused|aborted)|temporary failure|http error 5\d\d|unable to download (?:webpage|json|api)|incomplete read|remote end closed|ssl/i,
    message: "Problème réseau temporaire avec la plateforme. Réessaie." },
];

class YtDlpError extends Error {
  constructor(forcedCode, stderr, exitCode) {
    const rule = forcedCode
      ? YTDLP_ERROR_RULES.find((r) => r.code === forcedCode)
      : YTDLP_ERROR_RULES.find((r) => r.re.test(stderr || ""));
    const code = forcedCode || rule?.code || "unknown";
    const message =
      code === "timeout" ? "La plateforme a mis trop de temps à répondre. Réessaie, ou choisis un passage plus court."
      : code === "aborted" ? "Import annulé."
      : rule?.message || "Échec de récupération de la vidéo depuis la plateforme. Réessaie ; si ça persiste, le lien n'est sans doute pas pris en charge.";
    super(message);
    this.code = code;
    this.exitCode = exitCode;
    // Dernière ligne ERROR utile, pour les logs serveur et le détail UI.
    this.detail = (stderr || "").split("\n").filter((l) => /ERROR/.test(l)).pop()?.slice(0, 400) || (stderr || "").slice(-400);
  }
}

// Causes pour lesquelles un 2e essai a de vraies chances de passer
// (aléas réseau, extracteur qui échoue de façon intermittente).
const RETRYABLE_CODES = new Set(["network", "unknown", "rate_limited"]);

function ytDlpErrorBody(err) {
  if (err instanceof YtDlpError) return { error: err.code, message: err.message, detail: err.detail };
  return { error: "unknown", message: String(err?.message || err) };
}

function ytDlpErrorStatus(err) {
  const code = err?.code;
  if (code === "too_large") return 413;
  if (code === "timeout") return 504;
  if (code === "aborted") return 499;
  if (["private", "unavailable", "unsupported", "geo_blocked", "age_restricted", "live", "login_required"].includes(code)) return 422;
  return 502;
}

// Arguments communs à toutes les invocations yt-dlp.
function ytDlpBaseArgs(url) {
  return [
    "--no-warnings", "--no-playlist", "--no-progress",
    "--js-runtimes", YTDLP_JS_RUNTIME,
    "--socket-timeout", "20",
    // Réessais internes de yt-dlp (requêtes HTTP, fragments HLS/DASH,
    // extraction de page) : couvre la majorité des aléas réseau.
    "--retries", "3", "--fragment-retries", "3", "--extractor-retries", "2",
    ...cookiesArgsFor(url),
  ];
}

// Un 2e essai complet après une courte pause pour les erreurs transitoires.
async function withRetry(fn, { attempts = 2, delayMs = 1500, signal } = {}) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn(i);
    } catch (err) {
      lastErr = err;
      if (signal?.aborted || !RETRYABLE_CODES.has(err?.code) || i === attempts - 1) break;
      console.warn(`[yt-dlp] essai ${i + 1} échoué (${err.code}) — nouvel essai :`, err.detail);
      await new Promise((r) => setTimeout(r, delayMs * (i + 1)));
    }
  }
  throw lastErr;
}

// Format : flux déjà muxé d'abord (voir le commentaire historique dans
// /fetch-url : 403 googlevideo.com sur certains itags séparés depuis l'IP du
// VPS), MAIS avec un repli sur vidéo+audio séparés fusionnés par ffmpeg :
// certaines vidéos n'ont plus AUCUN flux combiné, et « b » seul échouait
// alors systématiquement (« Requested format is not available »).
const YTDLP_FORMAT = "b[ext=mp4]/b/bv*[height<=720]+ba/bv*+ba";

// Fichier final produit par yt-dlp dans workDir. En cas de fusion, des
// fichiers intermédiaires (video.f137.mp4, .part, .ytdl) peuvent traîner :
// on prend le fichier final, et à défaut le plus gros fichier vidéo complet.
async function pickDownloadedFile(workDir) {
  const files = (await readdir(workDir)).filter(
    (f) => f.startsWith("video.") && !/\.(part|ytdl|temp|json)$/i.test(f) && !/\.part-Frag/i.test(f),
  );
  const finals = files.filter((f) => !/^video\.f[\w-]+\./.test(f));
  const candidates = finals.length ? finals : files;
  let best = null;
  for (const f of candidates) {
    const { size } = await stat(path.join(workDir, f));
    if (size > 0 && (!best || size > best.size)) best = { name: f, size };
  }
  return best;
}

// AbortSignal déclenché si le client ferme la connexion avant la réponse.
function clientAbortSignal(res) {
  const ctrl = new AbortController();
  res.on("close", () => { if (!res.writableFinished) ctrl.abort(); });
  return ctrl.signal;
}

// ── Mise à jour automatique de yt-dlp ───────────────────────────────────
let ytDlpVersion = null;
async function refreshYtDlpVersion() {
  try {
    ytDlpVersion = (await runYtDlp(["--version"], { timeoutMs: 15_000, captureStdout: true })).trim();
  } catch { /* garde l'ancienne valeur */ }
}
function updateYtDlp({ force = false } = {}) {
  if (!YTDLP_VENV) return Promise.resolve();
  // Ne jamais réécrire le paquet pendant qu'un import tourne (erreurs
  // d'import Python aléatoires) : on retente 10 min plus tard.
  if (ytDlpRunning > 0 && !force) {
    setTimeout(updateYtDlp, 10 * 60_000).unref();
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const proc = spawn(path.join(YTDLP_VENV, "bin", "pip"),
      ["install", "--no-cache-dir", "-q", "-U", "yt-dlp[default,curl-cffi]"],
      { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    proc.stderr.on("data", (d) => { stderr = (stderr + d).slice(-2000); });
    const killer = setTimeout(() => proc.kill("SIGKILL"), 180_000);
    const finish = async (ok) => {
      clearTimeout(killer);
      const before = ytDlpVersion;
      await refreshYtDlpVersion();
      if (!ok) console.warn("[yt-dlp] mise à jour échouée :", stderr.trim());
      else if (before !== ytDlpVersion) console.log(`[yt-dlp] mis à jour : ${before} → ${ytDlpVersion}`);
      resolve();
    };
    proc.on("error", () => finish(false));
    proc.on("close", (code) => finish(code === 0));
  });
}
refreshYtDlpVersion().then(() => console.log(`[yt-dlp] version ${ytDlpVersion ?? "introuvable"}`));
if (YTDLP_AUTO_UPDATE_HOURS > 0 && YTDLP_VENV) {
  setInterval(updateYtDlp, YTDLP_AUTO_UPDATE_HOURS * 3600_000).unref();
}

// yt-dlp ne donne pas toujours un poids direct (`filesize`/`filesize_approx`
// manquent souvent sur les sources HLS/DASH, fréquentes sur TikTok/Instagram)
// — repli sur une estimation débit × durée quand elle est disponible.
// `null` = aucune estimation possible ; le poids réel reste de toute façon
// plafonné au téléchargement (MAX_FETCH_BYTES + vérif après coup).
function estimateApproxBytes(info) {
  if (typeof info.filesize_approx === "number") return info.filesize_approx;
  if (typeof info.filesize === "number") return info.filesize;
  const duration = Number(info.duration) || 0;
  const tbr = Number(info.tbr) || 0; // kbit/s
  if (duration && tbr) return Math.round((tbr * 1000 / 8) * duration);
  return null;
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, _file, cb) => cb(null, req.workDir),
    filename: (_req, _file, cb) => cb(null, "input"),
  }),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
});

const app = express();

// CORS restreint à l'origine de l'app — le navigateur appelle ce service
// directement (voir ALLOWED_ORIGIN plus haut).
app.use((req, res, next) => {
  const origin = req.get("origin");
  if (origin && ALLOWED_ORIGINS.includes(origin)) res.set("Access-Control-Allow-Origin", origin);
  res.set("Vary", "Origin");
  if (req.method === "OPTIONS") {
    res.set("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.set("Access-Control-Max-Age", "600");
    return res.status(204).end();
  }
  next();
});

// JSON uniquement pour /meta-url, /fetch-url et /admin/cookies (ignoré pour
// le multipart de /convert — Content-Type différent, multer s'en occupe).
// Limite remontée à 2 Mo pour accueillir le contenu d'un cookies.txt collé
// via l'écran admin (COOKIES_MAX_BYTES, revérifié plus bas).
app.use(express.json({ limit: "2mb" }));

app.get("/health", (_req, res) => res.json({ ok: true }));

app.post(
  "/convert",
  requireAuth,
  async (req, res, next) => {
    try {
      req.workDir = await mkdtemp(path.join(tmpdir(), "gif-"));
      next();
    } catch (err) { next(err); }
  },
  (req, res, next) => {
    upload.single("file")(req, res, (err) => {
      if (err) return res.status(400).json({ error: "upload", message: err.message });
      next();
    });
  },
  async (req, res) => {
    const cleanup = () => rm(req.workDir, { recursive: true, force: true }).catch(() => {});
    try {
      if (!req.file) return res.status(400).json({ error: "no_file" });

      const start = Number(req.body.start ?? 0);
      const end = Number(req.body.end ?? NaN);
      const fps = Math.min(MAX_FPS, Math.max(1, Number(req.body.fps) || DEFAULT_FPS));
      const width = Math.min(MAX_WIDTH, Math.max(64, Number(req.body.width) || MAX_WIDTH));

      if (!Number.isFinite(start) || start < 0) return res.status(400).json({ error: "bad_start" });
      if (!Number.isFinite(end) || end <= start) return res.status(400).json({ error: "bad_end" });
      const duration = end - start;
      if (duration > MAX_DURATION_S) {
        return res.status(400).json({ error: "too_long", maxSeconds: MAX_DURATION_S });
      }

      const input = req.file.path;
      const palette = path.join(req.workDir, "palette.png");
      const output = path.join(req.workDir, "output.gif");

      // Deux passes (palette dédiée) : bien meilleure qualité/poids qu'une
      // conversion directe — c'est la méthode standard ffmpeg pour les GIF.
      const encodeAt = (attemptFps, attemptWidth) => {
        const vf = `fps=${attemptFps},scale=${attemptWidth}:-1:flags=lanczos`;
        return runExclusive(async () => {
          await runFfmpeg([
            "-y", "-ss", String(start), "-to", String(end), "-i", input,
            "-vf", `${vf},palettegen=stats_mode=diff`,
            palette,
          ]);
          await runFfmpeg([
            "-y", "-ss", String(start), "-to", String(end), "-i", input, "-i", palette,
            "-lavfi", `${vf}[x];[x][1:v]paletteuse=dither=bayer`,
            output,
          ]);
        });
      };

      // Palier demandé d'abord, puis repli progressif tant que le résultat
      // dépasse MAX_OUTPUT_BYTES — seuls les paliers plus stricts que ce qui
      // vient d'échouer sont tentés (inutile de refaire un réglage identique
      // ou moins strict).
      const attempts = [{ fps, width }];
      for (const step of OUTPUT_SIZE_FALLBACKS) {
        const prev = attempts[attempts.length - 1];
        if (step.fps < prev.fps || step.width < prev.width) {
          attempts.push({ fps: Math.min(step.fps, prev.fps), width: Math.min(step.width, prev.width) });
        }
      }

      let size = Infinity;
      for (let i = 0; i < attempts.length; i++) {
        await encodeAt(attempts[i].fps, attempts[i].width);
        ({ size } = await stat(output));
        if (size <= MAX_OUTPUT_BYTES || i === attempts.length - 1) break;
      }

      if (size > MAX_OUTPUT_BYTES) {
        await cleanup();
        return res.status(422).json({
          error: "Le GIF produit est trop volumineux même en qualité réduite — essaie un passage plus court ou moins chargé en mouvement.",
        });
      }

      res.set("Content-Type", "image/gif");
      res.set("Content-Length", String(size));
      // pipeline (et non stream.pipe) : si le client coupe en plein envoi,
      // la source est détruite et cleanup() s'exécute — avec pipe(), le
      // ReadStream restait en pause, le dossier temporaire et le fd fuyaient.
      pipeline(createReadStream(output), res, () => cleanup());
    } catch (err) {
      console.error("[convert]", err);
      res.status(500).json({ error: "conversion_failed", message: String(err.message || err) });
      cleanup();
    }
  },
);

// Dépôt/retrait des cookies yt-dlp depuis l'écran admin de apps/web (jamais
// le navigateur directement — requireStaticToken). Le contenu n'est JAMAIS
// loggé ni renvoyé ; seul son statut (présent/absent, date) est consultable.
app.post("/admin/cookies", requireStaticToken, async (req, res) => {
  try {
    const platform = String(req.body?.platform || "");
    const content = String(req.body?.content || "");
    const file = COOKIES_PATHS[platform];
    if (!file) return res.status(400).json({ error: "bad_platform" });
    if (!content.trim()) return res.status(400).json({ error: "empty_content" });
    if (Buffer.byteLength(content, "utf8") > COOKIES_MAX_BYTES) {
      return res.status(400).json({ error: "too_large" });
    }
    await mkdir(SECRETS_DIR, { recursive: true, mode: 0o700 });
    await writeFile(file, content, { mode: 0o600 });
    res.json({ ok: true });
  } catch (err) {
    console.error("[admin/cookies]", err);
    res.status(500).json({ error: "write_failed" });
  }
});

app.get("/admin/cookies/status", requireStaticToken, async (_req, res) => {
  const status = {};
  for (const [platform, file] of Object.entries(COOKIES_PATHS)) {
    try {
      const s = await stat(file);
      status[platform] = { configured: true, updatedAt: s.mtime.toISOString() };
    } catch {
      status[platform] = { configured: false, updatedAt: null };
    }
  }
  res.json(status);
});

app.delete("/admin/cookies/:platform", requireStaticToken, async (req, res) => {
  const file = COOKIES_PATHS[req.params.platform];
  if (!file) return res.status(400).json({ error: "bad_platform" });
  await rm(file, { force: true });
  res.json({ ok: true });
});

// Métadonnées d'une vidéo par lien — AUCUN téléchargement (yt-dlp -J
// --skip-download). Appelé server-à-serveur par apps/web
// (/api/video-link/ticket) avant d'émettre un ticket, pour rejeter tôt les
// vidéos trop longues/lourdes sans consommer de bande passante. File
// d'attente DÉDIÉE (runYtDlpMetaExclusive) : ne patiente jamais derrière un
// téléchargement.
app.post("/meta-url", requireAuth, async (req, res) => {
  const signal = clientAbortSignal(res);
  try {
    const rawUrl = String(req.body?.url || "");
    const url = await assertPublicVideoUrl(rawUrl).catch((e) => {
      throw Object.assign(new Error(e.message), { code: "bad_url" });
    });

    // Pas de 2e essai complet ici : la route web n'attend que 45 s, un 2e
    // passage de 30 s la dépasserait et solliciterait la plateforme deux
    // fois pour rien (les --retries internes de yt-dlp restent actifs).
    const stdout = await withRetry(() => runYtDlpMetaExclusive(() =>
      runYtDlp(
        [...ytDlpBaseArgs(url), "-J", "--skip-download", url.toString()],
        { timeoutMs: META_TIMEOUT_MS, captureStdout: true, signal },
      ), signal), { signal, attempts: 1 });
    const info = JSON.parse(stdout);
    res.json({
      title: info.title || null,
      durationS: Number(info.duration) || 0,
      approxBytes: estimateApproxBytes(info),
      isLive: Boolean(info.is_live),
    });
  } catch (err) {
    if (err?.code === "bad_url") return res.status(400).json({ error: "bad_url", message: err.message });
    console.error("[meta-url]", err?.code, err?.detail || err);
    if (res.headersSent || signal.aborted) return;
    res.status(err instanceof YtDlpError ? ytDlpErrorStatus(err) : 422).json(ytDlpErrorBody(err));
  }
});

// Téléchargement via yt-dlp dans un dossier temporaire puis streaming de la
// vidéo en réponse — partagé par /fetch-url et /fetch-url-section.
async function streamYtDlpDownload(req, res, { label, buildArgs }) {
  const signal = clientAbortSignal(res);
  let workDir;
  const cleanup = () => (workDir ? rm(workDir, { recursive: true, force: true }).catch(() => {}) : Promise.resolve());
  try {
    workDir = await mkdtemp(path.join(tmpdir(), `${label}-`));
    const rawUrl = String(req.body?.url || "");
    let url;
    try {
      url = await assertPublicVideoUrl(rawUrl);
    } catch (e) {
      await cleanup();
      return res.status(400).json({ error: "bad_url", message: e.message });
    }
    const extra = buildArgs(req, res);
    if (!extra) { await cleanup(); return; } // réponse 400 déjà envoyée

    const outputTemplate = path.join(workDir, "video.%(ext)s");
    let lastStdout = "";
    await withRetry(async (attempt) => {
      if (attempt > 0) {
        // Repart d'un dossier propre (fragments/partiels du 1er essai).
        for (const f of await readdir(workDir)) await rm(path.join(workDir, f), { force: true, recursive: true });
      }
      const out = await runYtDlpExclusive(() =>
        runYtDlp(
          [
            ...ytDlpBaseArgs(url),
            "-f", YTDLP_FORMAT,
            // H.264 + mp4 d'abord : TikTok/Instagram servent souvent du HEVC
            // (bytevc1/hvc1) que Chrome/Firefox ne savent pas lire → l'aperçu
            // du découpage restait noir et « Convertir » grisé sans message.
            "-S", "vcodec:h264,res:720,ext:mp4:m4a",
            "--merge-output-format", "mp4",
            "--max-filesize", String(MAX_FETCH_BYTES),
            ...extra,
            "-o", outputTemplate,
            url.toString(),
          ],
          { timeoutMs: FETCH_TIMEOUT_MS, signal, captureStdout: true },
        ), signal);
      lastStdout = out;
    }, { signal });

    const picked = await pickDownloadedFile(workDir);
    if (!picked) {
      // yt-dlp sort en code 0 SANS fichier quand --match-filter ou
      // --max-filesize écarte la vidéo : le motif n'est que sur stdout.
      if (/does not pass filter.*is_live/i.test(lastStdout)) throw new YtDlpError("live", "", 0);
      if (/does not pass filter|larger than max-filesize|max-filesize/i.test(lastStdout)) throw new YtDlpError("too_large", "", 0);
      throw new YtDlpError("unsupported", lastStdout, 0);
    }
    if (picked.size > MAX_FETCH_BYTES) {
      await cleanup();
      return res.status(413).json({ error: "too_large", maxBytes: MAX_FETCH_BYTES, message: "Vidéo trop lourde pour être importée." });
    }

    const fullPath = path.join(workDir, picked.name);
    const ext = path.extname(picked.name).slice(1).toLowerCase();
    const mime = { mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", mkv: "video/x-matroska" }[ext] || "video/mp4";
    res.set("Content-Type", mime);
    res.set("Content-Length", String(picked.size));
    // Voir /convert : pipeline garantit le nettoyage même si le client coupe.
    pipeline(createReadStream(fullPath), res, () => cleanup());
  } catch (err) {
    console.error(`[${label}]`, err?.code, err?.detail || err);
    cleanup();
    if (res.headersSent || signal.aborted) return;
    res.status(ytDlpErrorStatus(err)).json(ytDlpErrorBody(err));
  }
}

// Téléchargement complet d'une vidéo par lien (TikTok / Instagram /
// générique) via yt-dlp, streamé en réponse — le navigateur la reçoit
// comme un Blob et la passe à VideoTrimModal exactement comme un fichier
// local. Jamais exposée sans ticket : AUTHORIZATION requireAuth, comme
// /convert. Le poids/la durée sont le véritable garde-fou ICI (MAX_FETCH_*
// ci-dessus) — le ticket émis par apps/web n'est pas lié à une URL
// précise, tout comme pour /convert.
app.post("/fetch-url", requireAuth, (req, res) =>
  streamYtDlpDownload(req, res, {
    label: "fetch-url",
    // « <=? » et non « <= » : avec « <= », une vidéo dont la plateforme ne
    // fournit PAS la durée (fréquent sur Instagram/TikTok) était écartée en
    // silence → « Téléchargement vide ». La taille reste plafonnée par
    // --max-filesize et la vérification après coup.
    buildArgs: () => ["--match-filter", `duration <=? ${MAX_FETCH_DURATION_S} & !is_live`],
  }));

// Téléchargement d'une SECTION seulement d'une vidéo YouTube (#7) — jamais
// la vidéo entière (potentiellement longue, contrairement à TikTok/
// Instagram) : yt-dlp --download-sections ne récupère que la plage
// [start, end] choisie par l'utilisateur dans le lecteur embarqué, avant
// même de télécharger quoi que ce soit. Mêmes garde-fous que /fetch-url
// (ticket, nettoyage systématique, limiteur de concurrence dédié à yt-dlp).
app.post("/fetch-url-section", requireAuth, (req, res) =>
  streamYtDlpDownload(req, res, {
    label: "fetch-url-section",
    buildArgs: (rq, rs) => {
      const start = Number(rq.body?.start);
      const end = Number(rq.body?.end);
      if (!Number.isFinite(start) || start < 0 || !Number.isFinite(end) || end <= start) {
        rs.status(400).json({ error: "bad_range", message: "Passage invalide." });
        return null;
      }
      if (end - start > MAX_FETCH_SECTION_DURATION_S) {
        rs.status(400).json({ error: "section_too_long", maxSeconds: MAX_FETCH_SECTION_DURATION_S, message: `Passage trop long (max ${MAX_FETCH_SECTION_DURATION_S}s).` });
        return null;
      }
      return ["--download-sections", `*${start}-${end}`];
    },
  }));

// Diagnostic (jeton statique) : version de yt-dlp, mise à jour à la demande.
app.get("/admin/ytdlp", requireStaticToken, (_req, res) => {
  res.json({ version: ytDlpVersion, jsRuntime: YTDLP_JS_RUNTIME, autoUpdateHours: YTDLP_AUTO_UPDATE_HOURS });
});
app.post("/admin/ytdlp/update", requireStaticToken, async (_req, res) => {
  const before = ytDlpVersion;
  await updateYtDlp();
  res.json({ before, after: ytDlpVersion });
});

// Erreurs non interceptées plus haut (ex. mkdtemp).
app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: "internal" });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`gif-worker à l'écoute sur :${PORT} (ffmpeg max ${MAX_CONCURRENCY}, durée max ${MAX_DURATION_S}s ; yt-dlp max ${YTDLP_MAX_CONCURRENCY}, ${MAX_FETCH_DURATION_S}s/${Math.round(MAX_FETCH_BYTES / 1024 / 1024)}Mo ; section YouTube max ${MAX_FETCH_SECTION_DURATION_S}s)`);
});
