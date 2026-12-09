import { getImageUrl, getThumbnailUrl } from "@/lib/storage/urls";
import { rectLetterbox, recadrageSource } from "@/lib/moodboard/cloud3d/math";

// ATLAS DE TEXTURES.
//
// Une texture WebGL par image, ce serait des centaines d'appels de dessin par
// frame. Les vignettes sont donc peintes dans de grandes textures, et chaque
// quad ne lit que SON rectangle : un appel de dessin par atlas.
//
// Cases de 256 px (A7) : de quoi garder au moins un texel par pixel jusqu'à
// 200 px à l'écran, seuil au-delà duquel la scène passe sur une texture
// dédiée. Atlas de 2048² = 64 cases, 16 Mo (21 Mo avec mipmaps).
//
// Mémoire : 1 000 vignettes à 256 px pèsent 256 Mo en RGBA. Au-delà d'un
// budget (plus serré sur appareil tactile), on retombe sur des cases de
// 128 px plutôt que de faire tomber le contexte WebGL.
export const ATLAS = 2048;
export const GOUTTIERE = 2;
export const CELL_NET = 256;

export function choisirCell(n: number, tactile: boolean): number {
  const budget = (tactile ? 160 : 420) * 1024 * 1024;
  return n * CELL_NET * CELL_NET * 4 <= budget ? CELL_NET : 128;
}

export interface CaseAtlas {
  atlas: number;
  col: number;
  row: number;
  /** 0 en attente, 1 peinte, 2 échec définitif. */
  etat: 0 | 1 | 2;
  /** Ratio MESURÉ sur la vignette (null tant qu'elle n'est pas chargée). */
  ratio: number | null;
  /**
   * Rectangle de l'image dans la texture : u0, v0 (bord INFÉRIEUR), du, dv.
   * Three retourne le canvas au téléversement (`flipY`) : la ligne 0 du
   * canvas se retrouve en haut de la texture, d'où le calcul depuis le bas.
   */
  uv: [number, number, number, number];
}

export interface AtlasNuage {
  cle: string;
  cell: number;
  parLigne: number;
  parAtlas: number;
  /** Canvas des atlas : gardés entre deux ouvertures du nuage (A8). */
  canvases: HTMLCanvasElement[];
  cases: CaseAtlas[];
  /** Cases encore en attente, par atlas — 0 = atlas complet, mipmaps possibles. */
  restants: number[];
  /**
   * Peint une vignette décodée dans sa case et renvoie le canvas de LA CASE
   * seule, pour un téléversement partiel (A8) : jamais tout l'atlas.
   */
  peindre: (i: number, src: CanvasImageSource, sw: number, sh: number, ratioConnu?: number | null) => HTMLCanvasElement;
  echouer: (i: number) => void;
}

let cache: AtlasNuage | null = null;

function signature(cles: string[], cell: number): string {
  // Hachage FNV-1a : une clé courte, mais qui change dès qu'une image change.
  let h = 0x811c9dc5;
  for (const c of cles) for (let i = 0; i < c.length; i++) { h ^= c.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return `${cell}:${cles.length}:${(h >>> 0).toString(36)}`;
}

/**
 * Atlas pour cette liste de vignettes. Rend l'atlas EN CACHE (déjà peint,
 * tout ou partie) si la liste n'a pas changé depuis la dernière ouverture.
 */
export function obtenirAtlas(cles: string[], cell: number): AtlasNuage {
  const cle = signature(cles, cell);
  if (cache && cache.cle === cle) {
    // Les échecs d'une ouverture précédente (étranglement passager) sont
    // retentés : sans ça, le trou resterait jusqu'au rechargement de l'onglet.
    for (const c of cache.cases) if (c.etat === 2) { c.etat = 0; cache.restants[c.atlas]++; }
    return cache;
  }
  cache = null;   // libère l'ancien avant d'allouer le nouveau

  const parLigne = ATLAS / cell;
  const parAtlas = parLigne * parLigne;
  const nbAtlas = Math.max(1, Math.ceil(cles.length / parAtlas));
  const canvases: HTMLCanvasElement[] = [];
  const ctxs: CanvasRenderingContext2D[] = [];
  const restants: number[] = [];
  for (let a = 0; a < nbAtlas; a++) {
    const cv = document.createElement("canvas");
    cv.width = cv.height = ATLAS;
    canvases.push(cv);
    ctxs.push(cv.getContext("2d")!);
    restants.push(Math.min(parAtlas, cles.length - a * parAtlas));
  }

  const cases: CaseAtlas[] = cles.map((_, i) => {
    const atlas = Math.floor(i / parAtlas);
    const dans = i % parAtlas;
    return { atlas, col: dans % parLigne, row: Math.floor(dans / parLigne), etat: 0, ratio: null, uv: [0, 0, 0, 0] };
  });

  const scratch = document.createElement("canvas");
  scratch.width = scratch.height = cell;
  const sctx = scratch.getContext("2d")!;
  sctx.imageSmoothingQuality = "high";

  const peindre: AtlasNuage["peindre"] = (i, src, sw, sh, ratioConnu) => {
    const c = cases[i];
    const crop = recadrageSource(sw, sh);
    // Le ratio de l'ORIGINAL (renvoyé par l'API) prime sur celui de la
    // vignette, dont la hauteur arrondie au pixel coûte jusqu'à 1,3 % sur un
    // 8:1 de 75 px. On ne s'y fie que s'il concorde (métadonnée périmée).
    const mesure = crop.sw / crop.sh;
    const ratio = ratioConnu && ratioConnu <= 8 && ratioConnu >= 1 / 8 && Math.abs(ratioConnu / mesure - 1) < 0.03
      ? ratioConnu : mesure;
    const r = rectLetterbox(ratio, cell, GOUTTIERE);
    sctx.clearRect(0, 0, cell, cell);
    // 1. L'image étirée sur toute la case : la gouttière et le pourtour
    //    prennent ses couleurs de bord, si bien que ni le filtrage ni les
    //    mipmaps n'y mêlent de transparent ou la case voisine (A6, A7).
    sctx.drawImage(src, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, cell, cell);
    // 2. L'image exacte, calée à son ratio, par-dessus. Coordonnées
    //    flottantes : le ratio du rectangle est EXACT, sans arrondi.
    sctx.clearRect(r.x, r.y, r.w, r.h);
    sctx.drawImage(src, crop.sx, crop.sy, crop.sw, crop.sh, r.x, r.y, r.w, r.h);
    const x = c.col * cell, y = c.row * cell;
    const ctx = ctxs[c.atlas];
    ctx.clearRect(x, y, cell, cell);
    ctx.drawImage(scratch, x, y);
    c.ratio = ratio;
    c.uv = [(x + r.x) / ATLAS, 1 - (y + r.y + r.h) / ATLAS, r.w / ATLAS, r.h / ATLAS];
    if (c.etat === 0) restants[c.atlas]--;
    c.etat = 1;
    return scratch;
  };

  const echouer = (i: number) => {
    const c = cases[i];
    if (c.etat === 0) restants[c.atlas]--;
    c.etat = 2;
  };

  cache = { cle, cell, parLigne, parAtlas, canvases, cases, restants, peindre, echouer };
  return cache;
}

// ── Chargement ───────────────────────────────────────────────────────────

// Concurrence VOLONTAIREMENT BASSE : le domaine public de R2 étrangle les
// rafales, et sa réponse d'étranglement ne porte pas d'en-tête CORS (le
// navigateur crie alors au CORS à tort). À 6 avec reprise, tout passe.
const LOT = 6;
const REPRISES = 2;

/**
 * VARIANTE DE CACHE DÉDIÉE. Les vignettes sont aussi chargées par le site en
 * <img> ordinaires, sans en-tête `Origin` ; le CDN met en cache une réponse
 * sans `Access-Control-Allow-Origin` et la ressert aux requêtes CORS. Ce
 * paramètre donne au nuage sa propre entrée de cache.
 */
export function urlCors(base: string, essai = 0): string {
  if (base.startsWith("blob:") || base.startsWith("data:")) return base;
  return base + (base.includes("?") ? "&" : "?") + "cors=1" + (essai ? `&r=${essai}` : "");
}

export interface Decodee { src: CanvasImageSource & { close?: () => void }; w: number; h: number }

/**
 * Télécharge et DÉCODE hors du fil principal (`createImageBitmap`) : un
 * décodage synchrone de vignette au milieu d'une frame, multiplié par mille,
 * c'était la saccade du chargement (A8). `resize` réduit au décodage.
 */
export async function decoder(
  url: string, signal?: AbortSignal, resize?: (w: number, h: number) => { w: number; h: number } | null,
): Promise<Decodee | null> {
  const ctl = new AbortController();
  const minuterie = setTimeout(() => ctl.abort(), 15000);
  const relais = () => ctl.abort();
  signal?.addEventListener("abort", relais);
  try {
    const rep = await fetch(url, { mode: "cors", signal: ctl.signal });
    if (!rep.ok) return null;
    const blob = await rep.blob();
    if (typeof createImageBitmap === "function") {
      let bmp = await createImageBitmap(blob);
      const cible = resize?.(bmp.width, bmp.height);
      if (cible && (cible.w < bmp.width || cible.h < bmp.height)) {
        const petit = await createImageBitmap(bmp, { resizeWidth: cible.w, resizeHeight: cible.h, resizeQuality: "high" });
        bmp.close();
        bmp = petit;
      }
      return { src: bmp, w: bmp.width, h: bmp.height };
    }
    const im = new Image();
    im.src = URL.createObjectURL(blob);
    await im.decode();
    URL.revokeObjectURL(im.src);
    return { src: im, w: im.naturalWidth, h: im.naturalHeight };
  } catch {
    return null;
  } finally {
    clearTimeout(minuterie);
    signal?.removeEventListener("abort", relais);
  }
}

/**
 * Charge les vignettes ENCORE MANQUANTES (celles du cache restent). Chaque
 * vignette décodée est remise à `onPrete` ; c'est la scène qui la peint, au
 * rythme d'un budget par frame. `null` = échec définitif.
 */
export async function chargerManquantes(
  atlas: AtlasNuage, cles: string[],
  onPrete: (i: number, d: Decodee | null) => void, signal: AbortSignal,
): Promise<void> {
  const file = atlas.cases.map((c, i) => (c.etat === 0 ? i : -1)).filter((i) => i >= 0);
  let curseur = 0;
  const ouvrier = async () => {
    while (curseur < file.length && !signal.aborted) {
      const i = file[curseur++];
      let d: Decodee | null = null;
      for (let e = 0; e <= REPRISES && !d && !signal.aborted; e++) {
        d = await decoder(urlCors(getThumbnailUrl(cles[i]), e), signal);
        // L'étranglement est transitoire : abandonner laisserait un trou.
        if (!d && e < REPRISES) await new Promise((r) => setTimeout(r, 350 * (e + 1)));
      }
      if (signal.aborted) { d?.src.close?.(); return; }
      onPrete(i, d);
    }
  };
  await Promise.all(Array.from({ length: LOT }, ouvrier));
}

/** URL de l'original, pour les gros plans qui dépassent la vignette de 600 px. */
export function urlOriginal(storageKey: string): string {
  return urlCors(getImageUrl(storageKey));
}

/** Largeur des vignettes servies (cf. `lib/image/process.ts`). */
export const LARGEUR_VIGNETTE = 600;
