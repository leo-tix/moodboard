// À qui sont les données de cet appareil.
//
// Une tablette se prête. Sans propriétaire, une visite créée hors ligne par l'un
// partait dans le compte du suivant, et ses carnets restaient lisibles. Chaque
// fiche, visite, copie et modification porte donc `proprietaire` : on n'affiche
// et on n'envoie que ce qui est au compte courant. Le reste N'EST PAS EFFACÉ —
// il attend le retour de son propriétaire.
//
// Le compte courant est celui de la dernière session vue sur l'appareil : sans
// réseau, aucune session n'est vérifiable. Avant un ENVOI, en revanche, on
// demande au serveur qui est connecté (`compteVerifie`).

import {
  dansTransaction, STORE_APERCUS, STORE_CAPTURES, STORE_ENREGISTREMENTS, STORE_INSTANTANES, STORE_MODIFS, STORE_VISITS,
} from "./db";
import { signaler, type Canal } from "./signal";

const CLE = "mb-compte";

export interface Compte {
  id: string;
  /** Heure du SERVEUR à laquelle cette session a été constatée : une vieille
   *  page gardée en cache ne doit pas ramener le compte d'avant. */
  vu: number;
  /** Déconnexion demandée : on ne montre plus rien de ce compte. */
  sorti?: boolean;
}

export interface Possede { proprietaire?: string }

let enMemoire: Compte | null = null;

function lireCompte(): Compte | null {
  try {
    const c = JSON.parse(localStorage.getItem(CLE) ?? "null") as Compte | null;
    if (typeof c?.id === "string") return (enMemoire = c);
  } catch { /* stockage interdit : la mémoire de l'onglet suffira */ }
  return enMemoire;
}

/** Compte dont on montre les données, `null` après une déconnexion. */
export function compteCourant(): string | null {
  if (typeof window === "undefined") return null;
  const c = lireCompte();
  return c && !c.sorti ? c.id : null;
}

/** Sans propriétaire : donnée d'avant cette règle, ou créée sans session. Elle
 *  revient au premier compte connecté. */
export const estA = (x: Possede, compte: string | null): boolean => !x.proprietaire || x.proprietaire === compte;
export const estAMoi = (x: Possede): boolean => estA(x, compteCourant());

/** À poser sur toute nouvelle donnée. */
export const signature = (): Possede => {
  const id = compteCourant();
  return id ? { proprietaire: id } : {};
};

/** Faut-il croire cette session plutôt que celle qu'on connaît ? Pure. */
export const remplace = (connu: Compte | null, id: string, vu: number): boolean =>
  !connu || (connu.id === id && !connu.sorti) || vu >= connu.vu;

const TOUS: Canal[] = ["file", "visites", "modifs", "apercus", "instantanes", "memos"];
const adoptes = new Set<string>();

/**
 * Une page rendue par le serveur (ou la sonde de session) dit qui est connecté.
 * `vu` : heure du serveur au moment du rendu.
 */
export async function annoncerCompte(id: string, vu: number): Promise<void> {
  const avant = lireCompte();
  if (!remplace(avant, id, vu)) return;
  const change = avant?.id !== id || !!avant.sorti;
  enMemoire = { id, vu: Math.max(vu, avant?.vu ?? 0) };
  try { localStorage.setItem(CLE, JSON.stringify(enMemoire)); } catch { /* idem */ }
  if (change) TOUS.forEach(signaler);
  if (avant && avant.id !== id) await oublierPrive(id).catch(() => {});
  if (!adoptes.has(id)) {
    adoptes.add(id);
    await adopter(id).catch(() => { adoptes.delete(id); });
  }
}

/** Donne au compte les données qui n'en avaient pas. */
async function adopter(id: string): Promise<void> {
  const stores = [STORE_CAPTURES, STORE_VISITS, STORE_INSTANTANES, STORE_MODIFS, STORE_ENREGISTREMENTS];
  await dansTransaction(stores, "readwrite", (tx) => {
    for (const store of stores) {
      const req = tx.objectStore(store).openCursor();
      req.onsuccess = () => {
        const c = req.result;
        if (!c) return;
        if (!(c.value as Possede).proprietaire) c.update({ ...c.value, proprietaire: id });
        c.continue();
      };
    }
  });
}

/** Une page de l'app, par opposition à ses ressources communes à tous. */
export const estPagePrivee = (chemin: string): boolean =>
  chemin.startsWith("/_next/image")
  || !(chemin === "/" || chemin === "/hors-ligne" || chemin.startsWith("/_next/") || chemin.startsWith("/__")
    || chemin.startsWith("/login") || /\.[a-z0-9]{2,12}$/i.test(chemin));

/**
 * Retire de l'appareil les COPIES de ce qui est en ligne : pages en cache,
 * carnets consultés, visites entièrement envoyées, vignettes. Jamais une donnée
 * que le serveur n'a pas confirmée. `garder` : le compte qui reste.
 */
async function oublierPrive(garder: string | null): Promise<void> {
  if (typeof caches !== "undefined") {
    for (const nom of await caches.keys()) {
      if (!/^mb-v\d/.test(nom)) continue;
      const c = await caches.open(nom);
      for (const req of await c.keys()) if (estPagePrivee(new URL(req.url).pathname)) await c.delete(req);
    }
  }
  await dansTransaction([STORE_INSTANTANES, STORE_VISITS, STORE_CAPTURES, STORE_APERCUS], "readwrite", (tx) => {
    const enFile = new Set<string>();
    const retirer = (store: string, aRetirer: (x: never) => boolean, fin?: () => void) => {
      const req = tx.objectStore(store).openCursor();
      req.onsuccess = () => {
        const c = req.result;
        if (!c) return fin?.();
        if (aRetirer(c.value as never)) c.delete();
        c.continue();
      };
    };
    const autrui = (x: Possede) => x.proprietaire !== garder;
    retirer(STORE_INSTANTANES, autrui);
    retirer(STORE_VISITS, (v: Possede & { syncState?: string }) => autrui(v) && !!v.proprietaire && v.syncState === "synced");
    retirer(STORE_CAPTURES, (f: Possede & { id: string; envoyeLe?: number }) => {
      if (autrui(f) && !!f.envoyeLe) return true;
      enFile.add(`cap_${f.id}`);
      return false;
    }, () => retirer(STORE_APERCUS, (a: { id: string }) => !enFile.has(a.id)));
  });
  TOUS.forEach(signaler);
}

/** Après une déconnexion réussie. `vu` : heure rendue par le serveur. */
export async function quitterCompte(vu: number): Promise<void> {
  const c = lireCompte();
  if (c) {
    enMemoire = { ...c, vu: Math.max(vu, c.vu), sorti: true };
    try { localStorage.setItem(CLE, JSON.stringify(enMemoire)); } catch { /* idem */ }
  }
  verifiee = null;
  await oublierPrive(null);
}

// ── Qui est VRAIMENT connecté ──

export type Session = { etat: "ok"; id: string } | { etat: "aucune" } | { etat: "inconnue" };

const VALIDITE_MS = 60_000;
let enSortie = false;
let verifiee: { session: Session; le: number } | null = null;
let enVol: Promise<Session> | null = null;

if (typeof window !== "undefined") {
  // On a pu se connecter autrement dans un autre onglet.
  document.addEventListener("visibilitychange", () => { verifiee = null; });
  window.addEventListener("storage", (e) => {
    if (e.key !== CLE) return;
    verifiee = null;
    TOUS.forEach(signaler);
  });
}

export async function sessionDuNavigateur(): Promise<Session> {
  try {
    const res = await fetch("/api/auth/session", { cache: "no-store", signal: AbortSignal.timeout(10_000) });
    if (!res.ok || res.redirected || !res.headers.get("content-type")?.includes("json")) return { etat: "inconnue" };
    const id = ((await res.json()) as { user?: { id?: string } } | null)?.user?.id;
    if (!id) return { etat: "aucune" };
    // L'en-tête `date` est à la seconde : la compter entière, cette réponse-ci
    // fait autorité.
    const vu = Date.parse(res.headers.get("date") ?? "") + 999;
    await annoncerCompte(id, Math.max(vu || 0, lireCompte()?.vu ?? 0));
    return { etat: "ok", id };
  } catch {
    return { etat: "inconnue" };
  }
}

/** Pendant une déconnexion : lire la session la PROLONGE (nouveau cookie), une
 *  réponse arrivée trop tard reconnecterait. Rend de quoi reprendre. */
export async function suspendreSession(): Promise<() => void> {
  enSortie = true;
  verifiee = null;
  await enVol?.catch(() => {});
  return () => { enSortie = false; };
}

/** Session du navigateur, demandée au serveur. À consulter avant tout envoi. */
export async function compteVerifie({ frais = false }: { frais?: boolean } = {}): Promise<Session> {
  const connu = lireCompte();
  if (enSortie) return { etat: "inconnue" };
  if (!frais && verifiee && Date.now() - verifiee.le < VALIDITE_MS
    && (verifiee.session.etat !== "ok" || verifiee.session.id === connu?.id)) return verifiee.session;
  enVol ??= sessionDuNavigateur().then((session) => {
    verifiee = session.etat === "ok" ? { session, le: Date.now() } : null;
    return session;
  }).finally(() => { enVol = null; });
  return enVol;
}
