"use client";

// Pompe d'ANALYSE des captures : aperçu, réduction, puis recadrage / lecture du
// texte. Tout se fait sur l'appareil, donc aussi sans réseau.
//
// Strictement une image à la fois : décoder deux photos de 12 Mpx ensemble
// suffit à faire tuer l'onglet sur iPhone. Et comme cela peut arriver malgré
// tout, chaque étape compte ses essais AVANT de commencer : après deux morts en
// plein travail, on renonce à cette étape et la photo part telle quelle — elle
// reste recadrable plus tard.

import { analyserCapture } from "@/lib/capture/analyse";
import { redresser } from "@/lib/capture/vision";
import type { AnalyseCapture } from "@/lib/capture/types";
import { compressImageForUpload } from "@/lib/image/clientResize";
import { DEFAULT_SPAN } from "@/lib/visits/bentoSpans";
import { ecrireApercu, reduire } from "./apercus";
import { dansTransaction, STORE_CAPTURES, STORE_FICHIERS, STORE_VISITS } from "./db";
import { lireFichier } from "./fichiers";
import { OCCUPE, sousVerrou } from "./http";
import type { LocalVisit } from "./localVisits";
import { flushOutbox, listerFiches, majFiche, notifierFile, type OutboxItem } from "./outbox";
import { signaler } from "./signal";

const ESSAIS_MAX = 2;
const DELAI_ANALYSE_MS = 120_000;
const SANS_ANALYSE: AnalyseCapture = { nature: "oeuvre", cadre: null, confianceCadre: 0 };

/** Une capture d'une visite créée hors ligne vient d'être analysée. */
export const ANALYSE_LOCALE_EVENT = "moodboard-analyse-locale";

type Etape = "apercu" | "reduction" | "analyse";

const attendAnalyse = (i: OutboxItem) => i.kind === "capture" && !i.note && !i.envoyeLe && !i.analyse;

/** Prochaine chose à faire. Les aperçus d'abord, pour que toute une rafale soit
 *  visible aussitôt ; puis chaque capture jusqu'au bout, dans l'ordre. Pure. */
export function prochaineEtape(fiches: OutboxItem[]): { fiche: OutboxItem; etape: Etape } | null {
  const reste = fiches.filter(attendAnalyse);
  const sansApercu = reste.find((i) => !i.apercuPret && (i.essais?.apercu ?? 0) < ESSAIS_MAX);
  if (sansApercu) return { fiche: sansApercu, etape: "apercu" };
  const i = reste[0];
  if (!i) return null;
  return { fiche: i, etape: i.prete ? "analyse" : "reduction" };
}

const auPlus = <T,>(p: Promise<T>, ms: number, repli: T): Promise<T> =>
  Promise.race([p, new Promise<T>((ok) => setTimeout(() => ok(repli), ms))]);

/** Remplace l'original par sa version réduite — dans une seule transaction :
 *  il y a toujours une image entière sur le disque. */
async function remplacerFichier(id: string, blob: Blob): Promise<void> {
  await dansTransaction([STORE_CAPTURES, STORE_FICHIERS], "readwrite", (tx) => {
    const s = tx.objectStore(STORE_CAPTURES);
    const req = s.get(id);
    req.onsuccess = () => {
      if (!req.result) return; // abandonnée entre-temps
      tx.objectStore(STORE_FICHIERS).put({ id, blob });
      s.put({ ...(req.result as OutboxItem), prete: true, filename: "capture.jpg" });
    };
  });
}

/** Range le résultat ; pour une visite locale, son bloc devient une note si
 *  c'était un texte. */
async function rangerAnalyse(fiche: OutboxItem, analyse: AnalyseCapture): Promise<void> {
  const html = analyse.nature === "texte" ? analyse.texte?.html : undefined;
  // Un « texte » sans texte n'en est pas un : la photo reste une photo.
  const a: AnalyseCapture = analyse.nature === "texte" && !html ? { ...SANS_ANALYSE, cadre: analyse.cadre } : analyse;
  await dansTransaction([STORE_CAPTURES, STORE_VISITS], "readwrite", (tx) => {
    const s = tx.objectStore(STORE_CAPTURES);
    const req = s.get(fiche.id);
    req.onsuccess = () => {
      if (!req.result) return;
      s.put({ ...(req.result as OutboxItem), analyse: a, html });
      if (!fiche.localVisitId) return;
      const visites = tx.objectStore(STORE_VISITS);
      const rv = visites.get(fiche.localVisitId);
      rv.onsuccess = () => {
        const v = rv.result as LocalVisit | undefined;
        const bloc = v?.blocks.find((b) => b.captureId === fiche.id);
        if (!v || !bloc || !html) return;
        bloc.type = "note";
        bloc.content = html;
        v.layout = v.layout?.map((t) => (t.id === bloc.localId ? { ...t, type: "note", ...DEFAULT_SPAN.note } : t));
        visites.put(v);
      };
    };
  });
  if (fiche.localVisitId) signaler("visites");
}

async function executer(fiche: OutboxItem, etape: Etape): Promise<void> {
  const deja = fiche.essais?.[etape] ?? 0;
  const renonce = deja >= ESSAIS_MAX;
  if (!(await majFiche(fiche.id, (i) => { i.essais = { ...i.essais, [etape]: deja + 1 }; }))) return;
  const blob = await lireFichier(fiche.id);

  if (etape === "apercu") {
    const petit = blob && (await reduire(blob));
    if (petit) await ecrireApercu(fiche.id, petit);
    await majFiche(fiche.id, (i) => { i.apercuPret = true; });
    return;
  }
  if (etape === "reduction") {
    if (renonce || !blob) return void (await majFiche(fiche.id, (i) => { i.prete = true; }));
    const nom = fiche.filename ?? "capture.jpg";
    const reduite = await compressImageForUpload(new File([blob], nom, { type: blob.type || "image/jpeg" }));
    // Un canvas à court de mémoire rend une image vide : garder l'original.
    if (reduite.size > 2_000 && reduite.type === "image/jpeg") {
      await remplacerFichier(fiche.id, new Blob([reduite], { type: reduite.type }));
    } else await majFiche(fiche.id, (i) => { i.prete = true; });
    return;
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
  if (fiche.localVisitId) window.dispatchEvent(new CustomEvent(ANALYSE_LOCALE_EVENT));
  // Prête à partir, sans attendre l'analyse des suivantes.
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
