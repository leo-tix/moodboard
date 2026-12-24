// Base IndexedDB partagée du mode hors ligne.
//
// Plusieurs magasins, ouverts par la MÊME connexion pour éviter les conflits de
// version entre modules (IndexedDB refuse une ouverture en version inférieure,
// et bloque une montée de version tant qu'une autre connexion est ouverte) :
//
//  · `captures` — file d'attente des blobs à renvoyer (lib/offline/outbox.ts).
//    Existe depuis la v1, inchangé.
//  · `visits`   — visites créées ou consultées HORS LIGNE, avec leurs blocs
//    (lib/offline/localVisits.ts). Ajouté en v2.
//
// Ajoutés en v3 (capture de visite, docs/capture-visite.md) :
//  · `fichiers`    — les images des captures, À PART de leur fiche. Une fiche
//    est réécrite à chaque changement d'état ; y laisser l'image la ferait
//    recopier sur le disque à chaque fois.
//  · `apercus`     — petites vignettes locales (dérivées, donc purgeables).
//  · `instantanes` — dernier état connu des visites EN LIGNE, pour les rouvrir
//    sans réseau (lib/offline/instantanes.ts).
//  · `modifs`      — modifications d'une visite en ligne pas encore confirmées
//    par le serveur (lib/offline/modifs.ts).
//
// Ajoutés en v4 (lib/offline/memos.ts) :
//  · `enregistrements` — mémos vocaux en cours de dictée ;
//  · `morceaux`        — leur son, seconde par seconde.
//
// Voir docs/carnet-hors-ligne.md §5.

export const DB_NAME = "moodboard-offline";
export const DB_VERSION = 4;
export const STORE_CAPTURES = "captures";
export const STORE_VISITS = "visits";
export const STORE_FICHIERS = "fichiers";
export const STORE_APERCUS = "apercus";
export const STORE_INSTANTANES = "instantanes";
export const STORE_MODIFS = "modifs";
export const STORE_ENREGISTREMENTS = "enregistrements";
export const STORE_MORCEAUX = "morceaux";

const CLES: Record<string, string | string[]> = {
  [STORE_CAPTURES]: "id",
  [STORE_VISITS]: "localId",
  [STORE_FICHIERS]: "id",
  [STORE_APERCUS]: "id",
  [STORE_INSTANTANES]: "visitId",
  [STORE_MODIFS]: "cle",
  [STORE_ENREGISTREMENTS]: "id",
  [STORE_MORCEAUX]: ["memo", "n"],
};

function ouvrir(version?: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, version);
    req.onupgradeneeded = () => {
      const db = req.result;
      // Migration additive : on ne touche jamais aux données déjà présentes.
      for (const [store, keyPath] of Object.entries(CLES)) {
        if (!db.objectStoreNames.contains(store)) db.createObjectStore(store, { keyPath });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // Un autre onglet monte la version : ne pas le bloquer.
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function openDb(): Promise<IDBDatabase> {
  try {
    return await ouvrir(DB_VERSION);
  } catch (err) {
    // Base créée par une version PLUS RÉCENTE de l'app (retour en arrière d'un
    // déploiement, onglet resté ouvert) : les magasins ne font que s'ajouter,
    // les nôtres y sont. L'ouvrir telle quelle vaut mieux que tout perdre de vue.
    if ((err as { name?: string } | null)?.name === "VersionError") return ouvrir();
    throw err;
  }
}

/** Fin d'une transaction. Safari laisse `tx.error` vide : la vraie cause (« plus
 *  de place ») n'est alors portée que par la requête en échec. */
function suivre(tx: IDBTransaction, reussir: () => void, echouer: (e: unknown) => void) {
  let cause: unknown = null;
  tx.oncomplete = reussir;
  tx.onerror = (e) => { cause ??= (e.target as IDBRequest | null)?.error ?? tx.error; };
  tx.onabort = () => echouer(tx.error ?? cause ?? new DOMException("Écriture refusée par l'appareil", "AbortError"));
}

/** Un `put` peut lever aussitôt. La transaction, elle, serait quand même validée
 *  avec ce qui précède : une fiche sans son image. */
function annulerSiLeve(tx: IDBTransaction, echouer: (e: unknown) => void, run: () => void) {
  try {
    run();
  } catch (err) {
    echouer(err);
    try { tx.abort(); } catch { /* déjà close */ }
  }
}

/** Exécute une transaction et referme la connexion, succès comme échec. */
export async function withStore<T>(
  store: string,
  mode: IDBTransactionMode,
  run: (s: IDBObjectStore) => IDBRequest | void,
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(store, mode);
      let out: T | undefined;
      suivre(tx, () => resolve(out as T), reject);
      annulerSiLeve(tx, reject, () => {
        const req = run(tx.objectStore(store));
        if (req) req.onsuccess = () => { out = req.result as T; };
      });
    });
  } finally {
    db.close();
  }
}

/**
 * Transaction sur PLUSIEURS magasins : tout passe, ou rien. `rendre` fixe la
 * valeur renvoyée, une fois la transaction réellement validée sur le disque
 * (`strict` : sans se contenter du tampon du système — pour une photo qu'on ne
 * pourra pas reprendre).
 */
export async function dansTransaction<T>(
  stores: string[],
  mode: IDBTransactionMode,
  run: (tx: IDBTransaction, rendre: (v: T) => void) => void,
  { strict = false }: { strict?: boolean } = {},
): Promise<T | undefined> {
  const db = await openDb();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = strict
        ? db.transaction(stores, mode, { durability: "strict" })
        : db.transaction(stores, mode);
      let out: T | undefined;
      suivre(tx, () => resolve(out), reject);
      annulerSiLeve(tx, reject, () => run(tx, (v) => { out = v; }));
    });
  } finally {
    db.close();
  }
}

/** Toutes les lignes d'un magasin. */
export async function toutLire<T>(store: string): Promise<T[]> {
  return (await withStore<T[]>(store, "readonly", (s) => s.getAll())) ?? [];
}
