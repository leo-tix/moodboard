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
// Voir docs/carnet-hors-ligne.md §5.

export const DB_NAME = "moodboard-offline";
export const DB_VERSION = 3;
export const STORE_CAPTURES = "captures";
export const STORE_VISITS = "visits";
export const STORE_FICHIERS = "fichiers";
export const STORE_APERCUS = "apercus";
export const STORE_INSTANTANES = "instantanes";
export const STORE_MODIFS = "modifs";

const CLES: Record<string, string> = {
  [STORE_CAPTURES]: "id",
  [STORE_VISITS]: "localId",
  [STORE_FICHIERS]: "id",
  [STORE_APERCUS]: "id",
  [STORE_INSTANTANES]: "visitId",
  [STORE_MODIFS]: "cle",
};

export function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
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
      const req = run(tx.objectStore(store));
      let out: T | undefined;
      if (req) req.onsuccess = () => { out = req.result as T; };
      tx.oncomplete = () => resolve(out as T);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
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
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
      run(tx, (v) => { out = v; });
    });
  } finally {
    db.close();
  }
}

/** Toutes les lignes d'un magasin. */
export async function toutLire<T>(store: string): Promise<T[]> {
  return (await withStore<T[]>(store, "readonly", (s) => s.getAll())) ?? [];
}
