// Outils réseau communs au mode hors ligne (outbox, synchro des visites,
// capture terrain).
//
// Deux besoins qui revenaient partout (audit 2026-12-08) :
//  · BORNER chaque requête dans le temps. Sur un wifi de musée qui « pend »,
//    un `fetch` sans délai peut ne jamais se résoudre : la file restait alors
//    verrouillée (`flushing = true`) jusqu'au rechargement de la page, et plus
//    rien ne repartait.
//  · DISTINGUER un refus définitif du serveur (format, quota, validation) d'un
//    simple incident réseau. Le premier ne changera pas au rejeu ; le second,
//    si. Les confondre faisait soit boucler un envoi voué à l'échec, soit
//    abandonner un envoi qui serait passé à la minute suivante.

export const DELAI_REQUETE_MS = 45_000;

const delaiDepasse = () => new DOMException("Délai dépassé", "TimeoutError");
const SANS_CORPS = new Set([101, 204, 205, 304]);

/** Réponse entièrement lue, qui garde l'adresse finale (`lireReponse` s'en sert
 *  pour reconnaître un renvoi vers la page de connexion). */
function reponseLue(corps: BodyInit | null, init: ResponseInit, url: string, redirected: boolean): Response {
  const r = new Response(SANS_CORPS.has(init.status ?? 200) ? null : corps, init);
  Object.defineProperties(r, { url: { value: url }, redirected: { value: redirected } });
  return r;
}

/**
 * `fetch` borné dans le temps, CORPS COMPRIS : au-delà de `ms` sans que rien
 * n'arrive, la requête est annulée et lève une erreur réseau (traitée comme une
 * coupure, donc rejouable). Un délai levé dès les en-têtes laissait une réponse
 * figée à mi-course bloquer toute la file jusqu'au rechargement.
 *
 * L'envoi d'un fichier, lui, n'est coupé que s'il n'AVANCE plus : une grosse
 * photo sur un réseau lent a tout son temps.
 */
export async function fetchAvecDelai(
  url: string,
  init: RequestInit = {},
  ms = DELAI_REQUETE_MS,
): Promise<Response> {
  if (init.body instanceof FormData && typeof XMLHttpRequest !== "undefined") return envoyerFormulaire(url, init, ms);
  const ctrl = new AbortController();
  init.signal?.addEventListener("abort", () => ctrl.abort(init.signal?.reason), { once: true });
  if (init.signal?.aborted) ctrl.abort(init.signal.reason);
  let t: ReturnType<typeof setTimeout> | undefined;
  const armer = () => { clearTimeout(t); t = setTimeout(() => ctrl.abort(delaiDepasse()), ms); };
  armer();
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    const morceaux: Uint8Array<ArrayBuffer>[] = [];
    const lecteur = res.body?.getReader();
    while (lecteur) {
      armer();
      const { done, value } = await lecteur.read();
      if (done) break;
      morceaux.push(value as Uint8Array<ArrayBuffer>);
    }
    return reponseLue(
      new Blob(morceaux), { status: res.status, statusText: res.statusText, headers: res.headers }, res.url, res.redirected,
    );
  } finally {
    clearTimeout(t);
  }
}

/** Seul XMLHttpRequest dit où en est un ENVOI. */
function envoyerFormulaire(url: string, init: RequestInit, ms: number): Promise<Response> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(init.method ?? "POST", url);
    xhr.responseType = "blob";
    new Headers(init.headers).forEach((v, k) => xhr.setRequestHeader(k, v));
    let t: ReturnType<typeof setTimeout> | undefined;
    const abandonner = (raison: unknown) => { reject(raison); xhr.abort(); };
    const armer = (delai: number) => { clearTimeout(t); t = setTimeout(() => abandonner(delaiDepasse()), delai); };
    xhr.upload.onprogress = () => armer(DELAI_REQUETE_MS);
    // Tout est remis au système, mais pas forcément au réseau : le délai fixé
    // d'après le poids court à partir d'ici, traitement du serveur compris.
    xhr.upload.onload = () => armer(ms);
    xhr.onprogress = () => armer(DELAI_REQUETE_MS);
    xhr.onreadystatechange = () => { if (xhr.readyState === XMLHttpRequest.HEADERS_RECEIVED) armer(DELAI_REQUETE_MS); };
    xhr.onloadend = () => clearTimeout(t);
    xhr.onerror = () => reject(new TypeError("Réseau interrompu"));
    xhr.onabort = () => reject(new DOMException("Envoi annulé", "AbortError"));
    xhr.onload = () => {
      const headers = new Headers();
      for (const l of xhr.getAllResponseHeaders().trim().split(/[\r\n]+/)) {
        const i = l.indexOf(":");
        if (i > 0) headers.append(l.slice(0, i), l.slice(i + 1).trim());
      }
      const arrivee = xhr.responseURL || new URL(url, location.href).href;
      resolve(reponseLue(
        xhr.response as Blob | null, { status: xhr.status, statusText: xhr.statusText, headers },
        arrivee, arrivee.split("#")[0] !== new URL(url, location.href).href.split("#")[0],
      ));
    };
    init.signal?.addEventListener("abort", () => abandonner(init.signal?.reason), { once: true });
    if (init.signal?.aborted) return abandonner(init.signal.reason);
    armer(ms);
    xhr.send(init.body as FormData);
  });
}

/** Réponse HTTP d'échec, avec son code — pour décider s'il faut rejouer. */
export class HttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "HttpError";
  }
}

/**
 * Refus DÉFINITIF : le serveur a répondu 4xx, et rejouer la même requête
 * donnera la même réponse. Exceptions rejouables :
 *  · 401 — session expirée, une reconnexion suffit ;
 *  · 408 / 429 — délai ou limitation de débit, par nature passagers.
 * Tout le reste (5xx, coupure, délai dépassé) est rejouable.
 */
export function estRefusDefinitif(err: unknown): boolean {
  return (
    err instanceof HttpError &&
    err.status >= 400 && err.status < 500 &&
    err.status !== 401 && err.status !== 408 && err.status !== 429
  );
}

/** Au-delà, l'hébergeur refuse l'envoi (4,5 Mo, enveloppe comprise). */
export const POIDS_PHOTO_MAX = 4_200_000;
/** Au-delà, le corps arrive TRONQUÉ et le serveur répond 408 à chaque essai. */
export const POIDS_MAX = 9_500_000;

/** Refus local, définitif : inutile d'user le réseau pour s'entendre dire non. */
export function verifierPoids(blob: Blob, max: number): void {
  if (blob.size <= max) return;
  throw new HttpError(`Fichier trop lourd pour être envoyé (${(blob.size / 1e6).toFixed(1).replace(".", ",")} Mo). Enregistre-le sur le téléphone pour le garder.`, 413);
}

export const MESSAGE_SESSION =
  "Session expirée — reconnecte-toi, l'envoi reprendra tout seul. Rien n'est perdu.";

/** Session expirée : aucun autre envoi ne passera avant reconnexion. */
export const estSessionExpiree = (err: unknown): boolean => err instanceof HttpError && err.status === 401;

/** `error` est une CHAÎNE sur nos routes métier, un OBJET zod (`flatten()`) sur
 *  un rejet de validation : on aplatit pour ne jamais afficher « [object
 *  Object] ». */
function motifDe(brut: unknown): string {
  if (typeof brut === "string") return brut;
  if (!brut || typeof brut !== "object") return "";
  const f = brut as { fieldErrors?: Record<string, string[]>; formErrors?: string[] };
  const champs = Object.entries(f.fieldErrors ?? {}).map(([c, m]) => `${c} : ${m.join(", ")}`);
  return [...(f.formErrors ?? []), ...champs].join(" · ") || JSON.stringify(brut).slice(0, 120);
}

/**
 * Lit la réponse JSON d'une de NOS routes, ou lève une erreur classée.
 *
 * Le piège : session expirée, le proxy renvoie la page de connexion — une
 * réponse 200, en HTML. La prendre pour un succès effaçait la capture de
 * l'appareil alors que rien n'était arrivé. Une réponse n'est donc un succès
 * que si elle est JSON, et une page HTML n'est jamais un refus définitif : ce
 * n'est pas notre serveur qui a parlé.
 */
export async function lireReponse<T = Record<string, unknown>>(res: Response, quoi: string): Promise<T> {
  const json = (res.headers.get("content-type") ?? "").includes("json");
  let versLogin = false;
  try { versLogin = res.redirected && new URL(res.url).pathname.startsWith("/login"); } catch { /* URL absente */ }
  if (res.status === 401 || versLogin || (res.ok && !json)) throw new HttpError(MESSAGE_SESSION, 401);
  if (!res.ok) {
    if (!json) {
      // 413 : la plateforme refuse le poids avant même notre code (texte brut).
      if (res.status === 413) throw new HttpError("Fichier trop lourd pour le serveur", 413);
      throw new HttpError(`${quoi} — réponse inattendue du serveur (${res.status})`, res.status >= 500 ? res.status : 503);
    }
    const data = (await res.json().catch(() => ({}))) as { error?: unknown };
    const motif = motifDe(data.error);
    throw new HttpError(motif ? `${quoi} — ${motif}` : `${quoi} — erreur ${res.status}`, res.status);
  }
  try {
    return (await res.json()) as T;
  } catch {
    // Réponse coupée en route : on ne sait pas, donc on rejouera.
    throw new HttpError(`${quoi} — réponse illisible`, 502);
  }
}

/** Délai d'un envoi selon son poids : 45 s pour 2 Mo condamnaient d'avance
 *  toute photo sur un réseau à 40 ko/s. */
export const delaiEnvoi = (octets: number): number =>
  Math.min(240_000, DELAI_REQUETE_MS + Math.round(octets / 20));

/** Stockage de l'appareil plein (IndexedDB a refusé l'écriture). */
export function estQuotaDepasse(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const { name: nom, message } = err as { name?: string; message?: string };
  return nom === "QuotaExceededError" || nom === "NS_ERROR_DOM_QUOTA_REACHED"
    // Safari, disque vraiment plein.
    || (nom === "UnknownError" && /quota|disk|space/i.test(message ?? ""));
}

export const MESSAGE_STOCKAGE_PLEIN =
  "Stockage du téléphone plein — cette capture n'a pas pu être gardée. Libère de la place (ou envoie les visites en attente), puis réessaie.";

export const OCCUPE = Symbol("occupe");

const verrousLocaux = new Set<string>();

/**
 * Exécute `fn` sous un verrou EXCLUSIF nommé, sans attendre : si le verrou est
 * déjà pris, renvoie `OCCUPE` sans rien faire.
 *
 * Inter-onglets quand le navigateur expose `navigator.locks` (Web Locks) :
 * deux onglets de la PWA ouverts au retour du réseau rejouaient sinon la même
 * file en parallèle — et chaque photo partait deux fois (audit 2026-12-08).
 * Repli sur un verrou propre à l'onglet ailleurs.
 */
export async function sousVerrou<T>(nom: string, fn: () => Promise<T>): Promise<T | typeof OCCUPE> {
  const locks = typeof navigator !== "undefined"
    ? (navigator as Navigator & { locks?: LockManager }).locks
    : undefined;
  if (locks?.request) {
    return locks.request(nom, { ifAvailable: true }, async (lock) => (lock ? fn() : OCCUPE));
  }
  if (verrousLocaux.has(nom)) return OCCUPE;
  verrousLocaux.add(nom);
  try {
    return await fn();
  } finally {
    verrousLocaux.delete(nom);
  }
}

/** Même verrou, mais en ATTENDANT son tour. */
export async function chacunSonTour<T>(nom: string, fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== "undefined"
    ? (navigator as Navigator & { locks?: LockManager }).locks
    : undefined;
  if (locks?.request) return (await locks.request(nom, fn)) as T;
  for (;;) {
    const r = await sousVerrou(nom, fn);
    if (r !== OCCUPE) return r as T;
    await new Promise((ok) => setTimeout(ok, 50));
  }
}
