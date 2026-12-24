"use client";

// Corriger depuis l'appareil photo ce que l'automatisme a décidé : œuvre prise
// pour un cartel (ou l'inverse), mauvais cadre. Où que soit la photo :
//  · encore sur l'appareil → on change sa fiche, sans réseau, et c'est la bonne
//    version qui part ;
//  · déjà dans le carnet → on demande au serveur, qui garde l'original.
// Une correction n'efface jamais rien : elle échoue en entier, avec un motif.

import { notifyVisitTileReplaced, notifyVisitTilesDirty } from "@/lib/visits/events";
import { cleOriginalCapture, idContenuCapture, type AnalyseCapture, type Cadre, type Correction, type NatureCapture } from "@/lib/capture/types";
import type { Cible } from "@/lib/capture/file";
import { lireTexteDetaille } from "@/lib/capture/ocr";
import { detecterCadre } from "@/lib/capture/vision";
import { loadImageForCanvas } from "@/lib/image/loadForCanvas";
import { corrigerCapture } from "@/lib/offline/analyses";
import { supprimerApercu } from "@/lib/offline/apercus";
import { lireFichier } from "@/lib/offline/fichiers";
import { estQuotaDepasse, fetchAvecDelai } from "@/lib/offline/http";
import { getLocalVisit } from "@/lib/offline/localVisits";
import { lireFiche, majFiche, notifierFile, type OutboxItem } from "@/lib/offline/outbox";
import { ecouter } from "@/lib/offline/signal";
import { tileKey } from "@/lib/visits/bentoSpans";
import type { BentoTile } from "@/lib/visits/bentoTypes";

export type { Correction };

/** Ce qu'est devenue la capture, une fois corrigée. */
export interface Corrigee {
  nature: NatureCapture;
  cadre: Cadre | null;
  html?: string;
  /** Vignette du serveur ; absente si l'aperçu local a été refait. */
  thumbnailKey?: string | null;
}

/** Refus dont le message est écrit pour l'utilisateur. */
export class CorrectionRefusee extends Error {}

const SANS_RESEAU = "Pas de connexion — rien n'a changé, réessaie quand le réseau revient.";
export const messageDe = (err: unknown): string =>
  err instanceof CorrectionRefusee ? err.message : SANS_RESEAU;

export const SANS_TEXTE = "Aucun texte lisible sur cette photo — elle reste en photo.";
const ATTENTE_MAX_MS = 150_000;

/** Copie JPEG d'une image déjà chargée (détection, lecture du texte). */
export function enBlob(image: HTMLImageElement, max: number): Promise<Blob> {
  const c = dessiner(image, max);
  return new Promise((ok, ko) => c.toBlob((b) => {
    c.width = 0;
    c.height = 0;
    if (b) ok(b); else ko(new Error("Image illisible."));
  }, "image/jpeg", 0.92));
}

export function dessiner(image: HTMLImageElement, max: number): HTMLCanvasElement {
  const e = Math.min(1, max / Math.max(image.naturalWidth, image.naturalHeight));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(image.naturalWidth * e));
  c.height = Math.max(1, Math.round(image.naturalHeight * e));
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("canvas indisponible");
  ctx.drawImage(image, 0, 0, c.width, c.height);
  return c;
}

// ── Appels au serveur, communs avec les réglages de tuile ──

async function lireJson<T>(res: Response, echec: string): Promise<T> {
  const d = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new CorrectionRefusee(d.error || `${echec} (erreur ${res.status}).`);
  return d;
}

export interface EtatOriginal { originalKey: string; cadre: Cadre | null }

/** Photo d'origine et cadre en vigueur. */
export async function etatOriginal(inspirationId: string): Promise<EtatOriginal> {
  const res = await fetchAvecDelai(`/api/inspirations/${inspirationId}/recadrer`, {}, 20_000);
  // Dans une visite partagée, l'image appartient à qui l'a prise.
  if (res.status === 403 || res.status === 404) throw new CorrectionRefusee("Seule la personne qui a pris cette photo peut la recadrer ou en lire le texte.");
  return lireJson<EtatOriginal>(res, "Cette photo ne peut pas être recadrée");
}

/** Change la nature de la tuile sur le serveur, et le dit au carnet ouvert. */
export async function convertirTuile(
  visitId: string, captureId: string,
  corps: { vers: "image"; cadre?: Cadre | null } | { vers: "note"; html: string },
): Promise<BentoTile> {
  const res = await fetchAvecDelai(`/api/visits/${visitId}/captures/${captureId}/convertir`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(corps),
  }, 60_000);
  const { tile } = await lireJson<{ tile?: BentoTile }>(res, "La tuile n'a pas pu être remplacée");
  if (!tile) throw new CorrectionRefusee("La tuile n'a pas pu être remplacée.");
  notifyVisitTileReplaced({
    visitId, ancienneCle: tileKey({ type: corps.vers === "note" ? "image" : "note", id: idContenuCapture(captureId) }), tile,
  });
  return tile;
}

/** Lit un texte, ou refuse en disant pourquoi. */
export async function lireOuRefuser(blob: Blob) {
  // Version qui LÈVE : distinguer « rien à lire » de « lecture en panne ».
  const { texte } = await lireTexteDetaille(blob).catch(() => {
    throw new CorrectionRefusee("La lecture de texte n'a pas pu démarrer sur cet appareil. Réessaie avec du réseau.");
  });
  if (!texte?.html) throw new CorrectionRefusee(SANS_TEXTE);
  return texte;
}

// ── Où est la photo ? ──

/** Visite du serveur qui a déjà la photo ; `null` : pas encore. */
async function surQuelServeur(cible: Cible, id: string): Promise<string | null> {
  if ("visitId" in cible) {
    const fiche = await lireFiche(id);
    return !fiche || fiche.envoyeLe ? cible.visitId : null;
  }
  const v = await getLocalVisit(cible.localVisitId);
  const bloc = v?.blocks.find((b) => b.captureId === id);
  if (!v || !bloc) throw new CorrectionRefusee("Cette photo n'est plus dans le carnet.");
  if (bloc.serverId) {
    if (!v.serverId) throw new CorrectionRefusee("Cette photo est en route vers le carnet — réessaie dans un instant.");
    return v.serverId;
  }
  if (v.syncState === "syncing") return null;
  // Envoi interrompu : le serveur l'a peut-être déjà, sous son ancienne forme.
  throw new CorrectionRefusee("Envoi interrompu — tu pourras corriger cette photo dès qu'elle sera dans le carnet.");
}

/** Le prochain changement de la file, ou un court délai. */
const changement = () => new Promise<void>((ok) => {
  const fin = () => { stop(); stop2(); window.clearTimeout(t); ok(); };
  const stop = ecouter("file", fin), stop2 = ecouter("visites", fin);
  const t = window.setTimeout(fin, 1500);
});

/** Photo complète : sur l'appareil, en mémoire, sinon depuis le serveur. */
export async function photoComplete(id: string, enMemoire: Blob | null): Promise<Blob> {
  const ici = (await lireFichier(id).catch(() => null)) ?? enMemoire;
  if (ici) return ici;
  // L'image d'abord ; une photo devenue texte n'a plus que son original.
  const cle = await etatOriginal(idContenuCapture(id)).then((e) => e.originalKey, (err) => {
    if (err instanceof CorrectionRefusee) return cleOriginalCapture(id);
    throw err;
  });
  return enBlob(await loadImageForCanvas(cle), 2400);
}

// ── Correction ──

async function preparer(c: Correction, photo: () => Promise<Blob>): Promise<AnalyseCapture> {
  if (c.vers === "texte") {
    return { nature: "texte", cadre: null, confianceCadre: 0, texte: await lireOuRefuser(await photo()) };
  }
  if (c.cadre !== "auto") return { nature: "oeuvre", cadre: c.cadre, confianceCadre: 1 };
  const { cadre, confiance } = await detecterCadre(await photo());
  return { nature: "oeuvre", cadre, confianceCadre: confiance };
}

/** Tuile du carnet : nature et cadre alignés sur `a`. */
async function surServeur(visitId: string, id: string, a: AnalyseCapture): Promise<Corrigee> {
  const inspirationId = idContenuCapture(id);
  let tuile: BentoTile | undefined;
  let thumbnailKey: string | null | undefined;
  if (a.nature === "texte") {
    tuile = await convertirTuile(visitId, id, { vers: "note", html: a.texte!.html });
  } else {
    const res = await fetchAvecDelai(`/api/inspirations/${inspirationId}/recadrer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cadre: a.cadre }),
    }, 60_000);
    if (res.status === 404) {
      // Pas (encore) une photo : c'est la note tirée de sa lecture.
      tuile = await convertirTuile(visitId, id, { vers: "image", cadre: a.cadre });
      if (tuile.content.type === "image") thumbnailKey = tuile.content.thumbnailKey;
    } else {
      thumbnailKey = (await lireJson<{ thumbnailKey: string }>(res, "Le recadrage n'a pas été enregistré")).thumbnailKey;
      // L'aperçu local montre l'ancien cadrage.
      await supprimerApercu(inspirationId).catch(() => {});
      notifyVisitTilesDirty(visitId);
    }
  }
  // Fiche confirmée mais pas encore oubliée : qu'elle dise la même chose.
  await majFiche(id, (i: OutboxItem) => {
    i.analyse = a;
    i.html = a.texte?.html;
    if (tuile) i.tuile = tuile;
  }).catch(() => {});
  notifierFile();
  return { nature: a.nature, cadre: a.cadre, html: a.texte?.html, thumbnailKey };
}

/**
 * Applique une correction. Lève `CorrectionRefusee` (message à montrer) ou une
 * erreur réseau ; dans les deux cas, la capture est restée comme elle était.
 */
export async function corriger(cible: Cible, id: string, c: Correction, enMemoire: Blob | null): Promise<Corrigee> {
  const limite = Date.now() + ATTENTE_MAX_MS;
  for (;;) {
    // Encore ici : la correction est ÉCRITE sur la fiche, puis appliquée par la
    // pompe d'analyse. App tuée entre-temps, elle le sera au retour.
    const notee = await corrigerCapture(id, c).catch((err) => {
      throw new CorrectionRefusee(err instanceof Error && estQuotaDepasse(err) ? "Stockage du téléphone plein : rien n'a changé." : "Correction impossible sur cet appareil : rien n'a changé.");
    });
    if (typeof notee === "object") {
      const f = await appliquee(id, notee.id);
      if (f) {
        if (f.corrigee?.id === notee.id && f.corrigee.echec) {
          throw new CorrectionRefusee(f.corrigee.echec === "sans-texte" ? SANS_TEXTE : "La lecture n'a pas pu se faire sur cet appareil : la photo n'a pas changé.");
        }
        const a = f.analyse!;
        // Un premier envoi a pu aboutir sans qu'on le sache : le serveur garderait
        // alors l'ancienne décision. On la redemande une fois l'envoi confirmé.
        if (f.tente && "visitId" in cible) void realigner(cible.visitId, id, a);
        return { nature: a.nature, cadre: a.cadre, html: a.texte?.html };
      }
    }
    const visitId = await surQuelServeur(cible, id);
    if (visitId) return surServeur(visitId, id, await preparer(c, () => photoComplete(id, enMemoire)));
    if (Date.now() > limite) throw new CorrectionRefusee("Cette photo est encore en traitement — réessaie dans un instant.");
    await changement();
  }
}

/** Attend que la fiche ait reçu la correction (ou une plus récente). `null` :
 *  partie avant, depuis un autre onglet. */
async function appliquee(id: string, correction: string): Promise<OutboxItem | null> {
  for (;;) {
    const f = await lireFiche(id);
    if (!f) return null;
    if (f.correction?.id !== correction && f.analyse && !f.correction) return f;
    if (f.envoyeLe) return null;
    await changement();
  }
}

/** Dernière correction de chaque capture : une plus ancienne n'a plus à s'appliquer. */
const voulues = new Map<string, AnalyseCapture>();
async function realigner(visitId: string, id: string, a: AnalyseCapture): Promise<void> {
  voulues.set(id, a);
  for (;;) {
    await changement();
    if (voulues.get(id) !== a) return;
    const f = await lireFiche(id).catch(() => undefined);
    if (f === undefined || (f && !f.envoyeLe)) continue;
    voulues.delete(id);
    if (f?.tuile && f.tuile.type === "note" && a.nature === "texte") return;
    await surServeur(visitId, id, a).catch(() => {});
    return;
  }
}
