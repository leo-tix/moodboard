"use client";

// Pompe d'ANALYSE des captures : aperçu, puis recadrage / lecture du texte sur
// la photo D'ORIGINE, puis réduction au format d'envoi. Tout se fait sur
// l'appareil, donc aussi sans réseau. Réduire d'abord coûtait des lettres et des
// chiffres (jusqu'à deux fois plus d'erreurs, dates comprises) ; le cadre, en
// fractions, reste valable après réduction.
//
// Strictement une image à la fois : décoder deux photos de 12 Mpx ensemble
// suffit à faire tuer l'onglet sur iPhone. Et comme cela peut arriver malgré
// tout, chaque étape compte ses essais AVANT de commencer : après deux morts en
// plein travail, on renonce à cette étape. L'analyse a droit à une seconde
// chance sur l'image réduite ; après quoi la photo part telle quelle — elle
// reste recadrable plus tard.

import { analyserCapture } from "@/lib/capture/analyse";
import { redresser } from "@/lib/capture/vision";
import { lireTexteDetaille } from "@/lib/capture/ocr";
import type { AnalyseCapture, Correction } from "@/lib/capture/types";
import { compressImageForUpload } from "@/lib/image/clientResize";
import { DEFAULT_SPAN } from "@/lib/visits/bentoSpans";
import { ecrireApercu, reduire } from "./apercus";
import { dansTransaction, STORE_CAPTURES, STORE_FICHIERS, STORE_VISITS } from "./db";
import { garderEnMemoire, lireFichier, oublierFichier } from "./fichiers";
import { estQuotaDepasse, OCCUPE, POIDS_PHOTO_MAX, sousVerrou } from "./http";
import type { LocalVisit } from "./localVisits";
import { envoiEnCours, flushOutbox, listerFiches, majFiche, notifierFile, type OutboxItem } from "./outbox";
import { avecPlace } from "./place";
import { signaler } from "./signal";

const ESSAIS_MAX = 2;
const DELAI_ANALYSE_MS = 120_000;
const SANS_ANALYSE: AnalyseCapture = { nature: "oeuvre", cadre: null, confianceCadre: 0 };

/** Une capture d'une visite créée hors ligne vient d'être analysée. */
export const ANALYSE_LOCALE_EVENT = "moodboard-analyse-locale";

type Etape = "apercu" | "reduction" | "analyse" | "correction";

const attendTraitement = (i: OutboxItem) =>
  i.kind === "capture" && !i.note && !i.envoyeLe && (!i.analyse || !i.prete || !!i.correction);

/** Prochaine chose à faire. Les aperçus d'abord, pour que toute une rafale soit
 *  visible aussitôt ; puis chaque capture jusqu'au bout, dans l'ordre. Pure. */
export function prochaineEtape(fiches: OutboxItem[]): { fiche: OutboxItem; etape: Etape } | null {
  const reste = fiches.filter(attendTraitement);
  const sansApercu = reste.find((i) => !i.apercuPret && !i.analyse && (i.essais?.apercu ?? 0) < ESSAIS_MAX);
  if (sansApercu) return { fiche: sansApercu, etape: "apercu" };
  // L'utilisateur attend sa correction : elle passe devant.
  const corrigee = reste.find((i) => i.correction);
  if (corrigee) return { fiche: corrigee, etape: "correction" };
  const i = reste[0];
  if (!i) return null;
  if (i.analyse) return { fiche: i, etape: "reduction" };
  // Déjà réduite : fiche de l'ancienne version, ou original trop lourd à
  // analyser pour cet appareil.
  return { fiche: i, etape: i.prete || (i.essais?.analyse ?? 0) < ESSAIS_MAX ? "analyse" : "reduction" };
}

const auPlus = <T,>(p: Promise<T>, ms: number, repli: T): Promise<T> =>
  Promise.race([p, new Promise<T>((ok) => setTimeout(() => ok(repli), ms))]);

/** Remplace l'original par sa version réduite — dans une seule transaction :
 *  il y a toujours une image entière sur le disque. */
async function remplacerFichier(id: string, blob: Blob): Promise<void> {
  await avecPlace(() => dansTransaction([STORE_CAPTURES, STORE_FICHIERS], "readwrite", (tx) => {
    const s = tx.objectStore(STORE_CAPTURES);
    const req = s.get(id);
    req.onsuccess = () => {
      if (!req.result) return; // abandonnée entre-temps
      tx.objectStore(STORE_FICHIERS).put({ id, blob });
      s.put({ ...(req.result as OutboxItem), prete: true, filename: "capture.jpg" });
    };
  }));
}

/** Le bloc d'une visite locale suit la nature de sa capture. */
function accorderBloc(tx: IDBTransaction, localVisitId: string, captureId: string, html: string | undefined, parUtilisateur: boolean) {
  const visites = tx.objectStore(STORE_VISITS);
  const rv = visites.get(localVisitId);
  rv.onsuccess = () => {
    const v = rv.result as LocalVisit | undefined;
    const bloc = v?.blocks.find((b) => b.captureId === captureId);
    if (!v || !bloc) return;
    const type = html ? "note" as const : "photo" as const;
    if (bloc.type !== type) {
      const tuile = html ? "note" as const : "image" as const;
      v.layout = v.layout?.map((t) => (t.id === bloc.localId ? { ...t, type: tuile, ...DEFAULT_SPAN[tuile] } : t));
    }
    bloc.type = type;
    bloc.content = html;
    if (parUtilisateur) {
      bloc.rev = (bloc.rev ?? 0) + 1;
      v.rev = (v.rev ?? 0) + 1;
      v.updatedAt = Date.now();
      if (v.syncState !== "syncing") v.syncState = "local";
    }
    visites.put(v);
  };
}

/** Range le résultat ; pour une visite locale, son bloc devient une note si
 *  c'était un texte. */
async function rangerAnalyse(fiche: OutboxItem, analyse: AnalyseCapture): Promise<void> {
  const html = analyse.nature === "texte" ? analyse.texte?.html : undefined;
  // Un « texte » sans texte n'en est pas un : la photo reste une photo.
  const a: AnalyseCapture = analyse.nature === "texte" && !html ? { ...SANS_ANALYSE, cadre: analyse.cadre } : analyse;
  await avecPlace(() => dansTransaction([STORE_CAPTURES, STORE_VISITS], "readwrite", (tx) => {
    const s = tx.objectStore(STORE_CAPTURES);
    const req = s.get(fiche.id);
    req.onsuccess = () => {
      if (!req.result) return;
      s.put({ ...(req.result as OutboxItem), analyse: a, html });
      if (fiche.localVisitId && html) accorderBloc(tx, fiche.localVisitId, fiche.id, html, false);
    };
  })).catch((err) => {
    // Appareil plein : le résultat reste en mémoire, l'envoi suit son cours.
    if (!estQuotaDepasse(err)) throw err;
    return majFiche(fiche.id, (i) => { i.analyse = a; i.html = html; });
  });
  if (fiche.localVisitId) signaler("visites");
}

/**
 * Enregistre une correction sur la fiche ; la pompe l'applique, tout de suite ou
 * au retour si l'app est tuée entre-temps. Rend son identifiant, ou pourquoi la
 * fiche ne peut pas la recevoir : `partie` (envoyée, ou l'a peut-être été),
 * `occupee` (envoi en cours).
 */
export async function corrigerCapture(id: string, c: Correction): Promise<{ id: string } | "partie" | "occupee"> {
  const correction = { ...c, id: crypto.randomUUID() };
  const r = await avecPlace(() => dansTransaction<{ id: string } | "partie" | "occupee">([STORE_CAPTURES, STORE_VISITS], "readwrite", (tx, rendre) => {
    const s = tx.objectStore(STORE_CAPTURES);
    const req = s.get(id);
    req.onsuccess = () => {
      const f = req.result as OutboxItem | undefined;
      if (!f || f.envoyeLe) return rendre("partie");
      if (envoiEnCours() === id) return rendre("occupee");
      const noter = () => {
        s.put({ ...f, correction, corrigee: undefined, essais: { ...f.essais, correction: 0 } });
        rendre({ id: correction.id });
      };
      if (!f.localVisitId) return noter();
      const rv = tx.objectStore(STORE_VISITS).get(f.localVisitId);
      rv.onsuccess = () => {
        const b = (rv.result as LocalVisit | undefined)?.blocks.find((x) => x.captureId === id);
        if (!b || b.serverId || b.revTentee !== undefined) return rendre("partie");
        noter();
      };
    };
  }));
  if (typeof r === "object") { notifierFile(); void pomperAnalyses(); }
  return r ?? "partie";
}

/** Applique la correction, ou la retire si elle n'aboutit pas : la capture reste
 *  alors comme elle était. */
async function corriger(fiche: OutboxItem, renonce: boolean): Promise<void> {
  const c = fiche.correction!;
  const blob = await lireFichier(fiche.id);
  let analyse: AnalyseCapture | null = null;
  let echec: "sans-texte" | "panne" = "panne";
  if (!renonce && blob) {
    if (c.vers === "texte") {
      const lu = await auPlus(lireTexteDetaille(blob).catch(() => null), DELAI_ANALYSE_MS, null);
      if (lu?.texte?.html) analyse = { nature: "texte", cadre: null, confianceCadre: 0, texte: lu.texte };
      else if (lu) echec = "sans-texte";
    } else if (c.cadre === "auto") {
      analyse = await auPlus(analyserCapture(blob, { mode: "oeuvre" }).catch(() => null), DELAI_ANALYSE_MS, null);
    } else analyse = { nature: "oeuvre", cadre: c.cadre, confianceCadre: 1 };
  }
  if (blob && analyse?.nature === "oeuvre") {
    const petit = await auPlus(
      (analyse.cadre ? redresser(blob, analyse.cadre, { maxDim: 720 }) : reduire(blob)).catch(() => null), 20_000, null,
    );
    if (petit) await ecrireApercu(fiche.id, petit).catch(() => {});
  }
  const html = analyse?.texte?.html;
  const poser = (i: OutboxItem) => {
    if (i.correction?.id !== c.id) return false; // une plus récente attend
    i.correction = undefined;
    i.corrigee = { id: c.id, ...(analyse ? {} : { echec }) };
    if (analyse) { i.analyse = analyse; i.html = html; }
    return true;
  };
  await avecPlace(() => dansTransaction([STORE_CAPTURES, STORE_VISITS], "readwrite", (tx) => {
    const s = tx.objectStore(STORE_CAPTURES);
    const req = s.get(fiche.id);
    req.onsuccess = () => {
      const i = req.result as OutboxItem | undefined;
      if (!i || !poser(i)) return;
      s.put(i);
      if (analyse && fiche.localVisitId) accorderBloc(tx, fiche.localVisitId, fiche.id, html, true);
    };
  })).catch((err) => {
    if (!estQuotaDepasse(err)) throw err;
    return majFiche(fiche.id, poser);
  });
  if (fiche.localVisitId) signaler("visites");
}

async function executer(fiche: OutboxItem, etape: Etape): Promise<void> {
  const compteur = etape === "analyse" && fiche.prete ? "analyseReduite" : etape;
  const deja = fiche.essais?.[compteur] ?? 0;
  const renonce = deja >= ESSAIS_MAX;
  if (!(await majFiche(fiche.id, (i) => { i.essais = { ...i.essais, [compteur]: deja + 1 }; }))) return;
  if (etape === "correction") {
    await corriger(fiche, renonce);
    if (fiche.prete) suite(fiche);
    return;
  }
  const blob = await lireFichier(fiche.id);

  if (etape === "apercu") {
    const petit = blob && (await reduire(blob));
    if (petit) await ecrireApercu(fiche.id, petit).catch(() => {});
    await majFiche(fiche.id, (i) => { i.apercuPret = true; });
    return;
  }
  if (etape === "reduction") {
    if (renonce || !blob) {
      await majFiche(fiche.id, (i) => { i.prete = true; });
      return void suite(fiche);
    }
    const nom = fiche.filename ?? "capture.jpg";
    let reduite: Blob = await compressImageForUpload(new File([blob], nom, { type: blob.type || "image/jpeg" }));
    // Encore trop lourde pour l'hébergeur : on descend par paliers. Une animation
    // reste intacte (elle s'aplatirait) et sera refusée avec son motif.
    for (const [cote, qualite] of reduite.type === "image/gif" || /\.gif$/i.test(nom) ? [] : [[2400, 0.76], [2000, 0.74], [1600, 0.7]]) {
      if (reduite.size <= POIDS_PHOTO_MAX) break;
      reduite = (await reduire(blob, cote, qualite)) ?? reduite;
    }
    // Un canvas à court de mémoire rend une image vide : garder l'original.
    if (reduite.size > 2_000 && reduite.type === "image/jpeg") {
      const petite = new Blob([reduite], { type: reduite.type });
      try {
        await remplacerFichier(fiche.id, petite);
      } catch (err) {
        if (!estQuotaDepasse(err)) throw err;
        // Appareil plein : l'original reste sur le disque, la version réduite
        // part de la mémoire.
        garderEnMemoire(fiche.id, petite);
        if (!(await majFiche(fiche.id, (i) => { i.prete = true; i.filename = "capture.jpg"; }))) oublierFichier(fiche.id);
      }
    } else await majFiche(fiche.id, (i) => { i.prete = true; });
    return void suite(fiche);
  }
  let analyse = SANS_ANALYSE;
  if (!renonce && blob) {
    analyse = await auPlus(
      analyserCapture(blob, { mode: fiche.mode ?? "auto" }).catch(() => SANS_ANALYSE), DELAI_ANALYSE_MS, SANS_ANALYSE,
    );
    if (analyse.cadre && analyse.nature === "oeuvre") {
      const recadre = await auPlus(redresser(blob, analyse.cadre, { maxDim: 720 }).catch(() => null), 20_000, null);
      if (recadre) await ecrireApercu(fiche.id, recadre).catch(() => {});
    }
  }
  await rangerAnalyse(fiche, analyse);
  if (fiche.prete) suite(fiche);
}

/** Prête à partir, sans attendre l'analyse des suivantes. */
function suite(fiche: OutboxItem): void {
  if (fiche.localVisitId) window.dispatchEvent(new CustomEvent(ANALYSE_LOCALE_EVENT));
  else void flushOutbox().catch(() => {});
}

let repasse: ReturnType<typeof setTimeout> | null = null;

/** Traite tout ce qui attend. Sans effet si un autre onglet s'en occupe. */
export async function pomperAnalyses(): Promise<void> {
  const r = await sousVerrou("moodboard-analyses", async () => {
    for (;;) {
      const suite = prochaineEtape(await listerFiches());
      if (!suite) return;
      try {
        await executer(suite.fiche, suite.etape);
      } finally {
        notifierFile();
      }
    }
  }).catch(() => undefined);
  if (r === OCCUPE) {
    repasse ??= setTimeout(() => { repasse = null; void pomperAnalyses(); }, 3_000);
  } else if (prochaineEtape(await listerFiches().catch(() => []))) {
    // Prise arrivée juste avant la libération du verrou, ou échec d'écriture
    // (stockage plein) : reprendre un peu plus tard, sans tourner à vide.
    repasse ??= setTimeout(() => { repasse = null; void pomperAnalyses(); }, 1_000);
  }
}

let arme = false;

/** Reprend les analyses interrompues, au chargement et au retour. */
export function ensureAnalyses(): void {
  if (arme || typeof window === "undefined") return;
  arme = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void pomperAnalyses();
  });
  void pomperAnalyses();
}
