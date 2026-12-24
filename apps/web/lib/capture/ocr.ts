// Lecture de texte sur l'appareil, sans réseau (docs/capture-visite.md).
//
// Moteur : tesseract.js, servi par NOUS sous /ocr/<version>/ (copié par
// scripts/copier-ocr.mjs, gardé par le service worker). On parle directement au
// protocole de son worker plutôt que de passer par sa façade `createWorker` :
// la façade serait un bundle de plus à avoir en cache hors ligne, sa promesse
// ne se résout jamais si les données de langue manquent, et elle ne rend pas
// la main sur le worker à tuer dans ce cas.
import { preparerImage, type ImagePreparee } from "./ocrImage";
import { decoderPhoto } from "./ocrDecodage";
import { lirePreparee, type BlocBrut } from "./ocrLignes";
import { composerTexte } from "./texte";
import type { ReponsePreparation } from "./ocr.worker";
import type { Cadre, TexteExtrait } from "./types";

/**
 * Version des fichiers sous /ocr/ : « <version tesseract.js>-<révision> ». À
 * incrémenter quand un fichier servi change ; doit être identique dans
 * public/sw.js (scripts/copier-ocr.mjs refuse de construire sinon).
 */
export const OCR_VERSION = "7.0.0-1";
const BASE = `/ocr/${OCR_VERSION}`;
const LANGUES = "fra+eng";
const REPOS_MS = 60_000;

/** Ce que la lecture dit de la photo : sert à décider « texte ou œuvre ». */
export interface Preuves {
  mots: number;
  lignes: number;
  /** Part de la photo couverte par des lignes réellement lues (0..1). */
  surface: number;
  /** Part de la photo occupée par autre chose que du texte ou un fond uni (0..1). */
  decor: number;
  /** Rangées de lettres vues avant lecture. */
  rangees: number;
  confiance: number;
}
export interface Lecture { texte: TexteExtrait | null; preuves: Preuves }

const RIEN: Lecture = { texte: null, preuves: { mots: 0, lignes: 0, surface: 0, decor: 1, rangees: 0, confiance: 0 } };

// ── Délais ──────────────────────────────────────────────────────────────────

/**
 * Minuterie qui ne compte que le temps ÉVEILLÉ : téléphone rangé en poche, tout
 * est suspendu — au réveil, un setTimeout classique déclarerait perdu un
 * travail qui n'a pas eu une seconde pour avancer.
 */
export function apresTempsActif(ms: number, fn: () => void): () => void {
  let reste = ms, avant = Date.now();
  const t = setInterval(() => {
    const now = Date.now();
    reste -= Math.min(2_000, now - avant);
    avant = now;
    if (reste <= 0) { clearInterval(t); fn(); }
  }, Math.min(1_000, ms));
  return () => clearInterval(t);
}

// ── Moteur ──────────────────────────────────────────────────────────────────

/** Minimum commun entre Worker (navigateur) et worker_threads (tests). */
export interface PortMoteur {
  envoyer(message: unknown): void;
  ecouter(surMessage: (m: ReponseMoteur) => void, surErreur: (e: Error) => void): void;
  fermer(): void;
}
interface ReponseMoteur { jobId: string; status: string; data: unknown }
interface OptionsMoteur { ouvrir: () => PortMoteur; corePath?: string; langPath: string }

export class Moteur {
  private attentes = new Map<string, { ok: (v: unknown) => void; ko: (e: Error) => void; stop: () => void }>();
  private seq = 0;
  private mort: Error | null = null;
  private psm = 3;
  private constructor(private port: PortMoteur) {
    port.ecouter((m) => {
      if (m.status === "progress") return;
      const a = this.attentes.get(m.jobId);
      if (!a) return;
      this.attentes.delete(m.jobId); a.stop();
      if (m.status === "resolve") a.ok(m.data); else a.ko(new Error(String(m.data)));
    }, (e) => this.fermer(e));
  }

  static async demarrer(o: OptionsMoteur): Promise<Moteur> {
    const m = new Moteur(o.ouvrir());
    try {
      await m.tache("load", { options: { lstmOnly: true, corePath: o.corePath, logging: false } }, 45_000);
      // Pas de copie des langues en IndexedDB : le service worker les a déjà.
      await m.tache("loadLanguage", { langs: LANGUES, options: { langPath: o.langPath, cacheMethod: "none", gzip: true, lstmOnly: true } }, 45_000);
      await m.tache("initialize", { langs: LANGUES, oem: 1, config: {} }, 20_000);
      await m.tache("setParameters", { params: { tessedit_pageseg_mode: "3" } }, 5_000);
      return m;
    } catch (e) {
      m.fermer(e as Error);
      throw e;
    }
  }

  get vivant() { return !this.mort; }

  private tache(action: string, payload: unknown, delai: number): Promise<unknown> {
    if (this.mort) return Promise.reject(this.mort);
    const jobId = `${action}-${++this.seq}`;
    return new Promise((ok, ko) => {
      // Un moteur WASM bloqué ne s'interrompt pas : on le tue, le suivant repart neuf.
      const stop = apresTempsActif(delai, () => this.fermer(new Error(`OCR : ${action} trop long`)));
      this.attentes.set(jobId, { ok, ko, stop });
      this.port.envoyer({ workerId: "ocr", jobId, action, payload });
    });
  }

  async lire(pgm: Uint8Array, psm: number, delai: number): Promise<BlocBrut[] | null> {
    if (psm !== this.psm) {
      // Mode 8 : un nombre seul (ocrNombres.ts), les lettres n'ont pas lieu d'être.
      const params = { tessedit_pageseg_mode: String(psm), tessedit_char_whitelist: psm === 8 ? "0123456789-()/.," : "" };
      await this.tache("setParameters", { params }, 5_000);
      this.psm = psm;
    }
    const r = await this.tache("recognize", { image: pgm, options: {}, output: { text: false, blocks: true } }, delai) as { blocks: BlocBrut[] | null };
    return r.blocks;
  }

  fermer(cause = new Error("OCR arrêté")) {
    if (this.mort) return;
    this.mort = cause;
    try { this.port.fermer(); } catch { /* déjà mort */ }
    for (const a of this.attentes.values()) { a.stop(); a.ko(cause); }
    this.attentes.clear();
  }
}

/** Variante du moteur WebAssembly adaptée à l'appareil (une seule est téléchargée). */
export function varianteMoteur(): string {
  const ok = (o: number[]) => WebAssembly.validate(new Uint8Array(o));
  // Mini-modules de wasm-feature-detect ; mêmes tests dans public/sw.js.
  if (ok([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 15, 1, 13, 0, 65, 1, 253, 15, 65, 2, 253, 15, 253, 128, 2, 11])) return "tesseract-core-relaxedsimd-lstm";
  if (ok([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11])) return "tesseract-core-simd-lstm";
  return "tesseract-core-lstm";
}

function moteurNavigateur(): OptionsMoteur {
  const abs = (f: string) => new URL(`${BASE}/${f}`, location.origin).href;
  return {
    corePath: abs(`${varianteMoteur()}.js`),
    langPath: abs("").replace(/\/$/, ""),
    ouvrir: () => {
      const w = new Worker(abs("worker.min.js"));
      return {
        envoyer: (m) => w.postMessage(m),
        ecouter: (msg, err) => {
          w.onmessage = (e: MessageEvent<ReponseMoteur>) => msg(e.data);
          w.onerror = (e) => { e.preventDefault?.(); err(new Error(e.message || "worker OCR perdu")); };
          w.onmessageerror = () => err(new Error("worker OCR illisible"));
        },
        fermer: () => w.terminate(),
      };
    },
  };
}

let fabrique: () => OptionsMoteur = moteurNavigateur;
let moteur: Promise<Moteur> | null = null;
let arret: ReturnType<typeof setTimeout> | null = null;

function obtenirMoteur(): Promise<Moteur> {
  if (arret) { clearTimeout(arret); arret = null; }
  moteur ??= Moteur.demarrer(fabrique()).catch((e) => { moteur = null; throw e; });
  return moteur;
}

/** ~100 Mo de mémoire WASM : on ne les garde pas une fois la rafale passée. */
function programmerArret() {
  if (arret) clearTimeout(arret);
  arret = setTimeout(arreterOcr, REPOS_MS);
}

/** Libère le moteur et le worker de préparation. */
export function arreterOcr() {
  if (arret) { clearTimeout(arret); arret = null; }
  const m = moteur;
  moteur = null;
  m?.then((v) => v.fermer(), () => {});
  atelier?.terminate(); atelier = null;
}

// ── Préparation de l'image ──────────────────────────────────────────────────

let atelier: Worker | null = null;
let atelierInterdit = false;
let seqPrep = 0;

function preparerDansWorker(blob: Blob): Promise<ImagePreparee | null> {
  return new Promise((ok, ko) => {
    atelier ??= new Worker(new URL("./ocr.worker.ts", import.meta.url), { type: "module" });
    const w = atelier, id = ++seqPrep;
    const fin = () => { stop(); w.removeEventListener("message", surMessage); w.removeEventListener("error", surErreur); };
    const echec = (e: Error) => { fin(); w.terminate(); if (atelier === w) atelier = null; ko(e); };
    const surErreur = (e: Event) => { e.preventDefault(); echec(new Error("worker de préparation perdu")); };
    const surMessage = (e: MessageEvent<ReponsePreparation>) => {
      if (e.data.id !== id) return;
      if (!e.data.ok) return echec(new Error(e.data.message));
      fin(); ok(e.data.prep);
    };
    const stop = apresTempsActif(15_000, () => echec(new Error("préparation trop longue")));
    w.addEventListener("message", surMessage);
    w.addEventListener("error", surErreur);
    w.postMessage({ id, blob });
  });
}

async function preparer(blob: Blob): Promise<ImagePreparee | null> {
  if (typeof Worker !== "undefined" && !atelierInterdit) {
    try { return await preparerDansWorker(blob); }
    catch { atelierInterdit = true; } // bundle absent hors ligne, ou Safari < 16.4
  }
  const { data, width, height } = await decoderPhoto(blob);
  await new Promise((r) => setTimeout(r, 0));
  return preparerImage(data, width, height);
}

// ── API ─────────────────────────────────────────────────────────────────────

export function ocrDisponible(): boolean {
  return typeof window !== "undefined" && typeof Worker !== "undefined"
    && typeof WebAssembly !== "undefined" && typeof createImageBitmap !== "undefined";
}

let file: Promise<unknown> = Promise.resolve();
/** Une lecture à la fois : deux moteurs feraient tuer l'onglet sur téléphone. */
function aLaSuite<T>(fn: () => Promise<T>): Promise<T> {
  const p = file.then(fn, fn);
  file = p.catch(() => {});
  return p;
}

/** Lit une image déjà préparée. Un moteur planté est remplacé une fois. */
export async function lireImage(prep: ImagePreparee | null, opts: { rangeesMin?: number } = {}): Promise<Lecture> {
  if (!prep) return RIEN;
  const preuves: Preuves = { ...RIEN.preuves, decor: prep.decor, rangees: prep.lignes };
  if (prep.lignes < (opts.rangeesMin ?? 1)) return { texte: null, preuves };
  for (let essai = 0; ; essai++) {
    let m: Moteur | null = null;
    try {
      m = await obtenirMoteur();
      const actif = m;
      // ~10 fois le pire temps mesuré sur ordinateur : large pour un vieux téléphone.
      const lignes = await lirePreparee(prep, (pgm, psm) => actif.lire(pgm, psm ?? 3, psm ? 20_000 : 90_000));
      const t = composerTexte(lignes);
      if (!t) return { texte: null, preuves };
      preuves.mots = (t.brut.match(/[\p{L}\p{N}]{2,}/gu) ?? []).length;
      preuves.lignes = lignes.length;
      preuves.confiance = t.confiance;
      preuves.surface = lignes.reduce((s, l) => s + (l.x1 - l.x0) * l.corps, 0) / (prep.echelle ** 2) / prep.surface;
      const { html, brut, genre, champs, confiance } = t;
      return { texte: { html, brut, genre, confiance, ...(champs ? { champs } : {}) }, preuves };
    } catch (e) {
      if (m && !m.vivant) moteur = null;
      // Fichiers du moteur absents (jamais téléchargés, hors ligne) : inutile d'insister.
      if (essai > 0 || !m) throw e;
    } finally {
      programmerArret();
    }
  }
}

/** Comme `lireTexte`, avec les mesures qui servent à classer la photo. Lève si l'OCR est indisponible. */
export function lireTexteDetaille(blob: Blob, opts: { cadre?: Cadre | null; rangeesMin?: number } = {}): Promise<Lecture> {
  return aLaSuite(async () => {
    let source = blob;
    if (opts.cadre) {
      try {
        const { redresser } = await import("./vision");
        source = await redresser(blob, opts.cadre, { maxDim: 2400 });
      } catch { /* cadre inexploitable : photo entière, les lignes suffisent au redressement */ }
    }
    return lireImage(await preparer(source), opts);
  });
}

/** Texte de la photo, mis en forme ; null si rien de lisible. Ne lève jamais. */
export async function lireTexte(blob: Blob, opts: { cadre?: Cadre | null } = {}): Promise<TexteExtrait | null> {
  if (!ocrDisponible()) return null;
  try { return (await lireTexteDetaille(blob, opts)).texte; }
  catch (e) { console.warn("[ocr]", e); return null; }
}

/**
 * À appeler à l'ouverture de l'appareil photo, tant qu'il y a du réseau : met
 * le moteur en cache pour la suite de la visite et le démarre. Ne lève jamais.
 */
export async function preparerOcr(): Promise<void> {
  if (!ocrDisponible()) return;
  navigator.serviceWorker?.ready
    .then((r) => r.active?.postMessage({ type: "precache-ocr" }))
    .catch(() => {});
  try {
    if (!atelier && !atelierInterdit) atelier = new Worker(new URL("./ocr.worker.ts", import.meta.url), { type: "module" });
  } catch { atelierInterdit = true; }
  try { await obtenirMoteur(); programmerArret(); } catch { /* retenté à la première lecture */ }
}

/** Tests uniquement : branche un autre moteur que celui du navigateur. */
export function _brancherMoteur(f: (() => OptionsMoteur) | null) {
  arreterOcr();
  fabrique = f ?? moteurNavigateur;
}
