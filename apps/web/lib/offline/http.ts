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

/** `fetch` borné dans le temps : au-delà de `ms`, la requête est annulée et
 *  lève une erreur réseau (traitée comme une coupure, donc rejouable). */
export async function fetchAvecDelai(
  url: string,
  init: RequestInit = {},
  ms = DELAI_REQUETE_MS,
): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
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

/** Stockage de l'appareil plein (IndexedDB a refusé l'écriture). */
export function estQuotaDepasse(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const nom = (err as { name?: string }).name;
  return nom === "QuotaExceededError" || nom === "NS_ERROR_DOM_QUOTA_REACHED";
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
