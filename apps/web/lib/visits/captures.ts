// Capture de visite, côté serveur — contrat : docs/capture-visite.md.
//
// Tout est rejouable. Le téléphone renvoie une capture tant qu'il n'a pas eu
// de réponse ; l'identifiant du contenu dérive de celui de la capture, et
// l'écriture en base (contenu + place dans le carnet) se fait en UNE
// transaction, visite verrouillée. Un envoi interrompu n'a donc rien laissé en
// base, et un envoi déjà passé rend ce qui existe SANS y toucher : entre-temps
// l'utilisateur a pu déplacer la tuile, la renommer, la recadrer.

import sharp from "sharp";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { cadreValide } from "@/lib/capture/geometrie";
import { idContenuCapture, type Cadre, type NatureCapture } from "@/lib/capture/types";
import { extractColors, type DominantColor } from "@/lib/image/colors";
import { ecrireMeta, lireCapture, lireRecadrage, type InfosCapture, type Recadrage } from "@/lib/image/metadonnees";
import { decodeForImport, donneesImage, envoyerFichiers, ImportDecodeError } from "@/lib/image/persistImport";
import { exigerPixelsRaisonnables, ouvrirBorne, type ProcessedImage } from "@/lib/image/process";
import { ConflitImage, RefusImage } from "@/lib/image/erreurs";
import { MAX_PIXELS_BRUTS, normaliserCadre, recadrerInspiration, recadrerTampon } from "@/lib/image/recadrage";
import { sanitizeRichText } from "@/lib/security/sanitizeHtml";
import {
  annulerEnvoi, clesCiteesParPlanches, clesImage, cleOriginal,
  supprimerFichiersImages, supprimerOriginaux, type FichiersImage,
} from "@/lib/storage/nettoyage";
import { checkUploadAllowed } from "@/lib/storage/quota";
import { readFromR2, uploadToR2 } from "@/lib/storage/r2";
import type { JournalTile } from "@/lib/visits/bentoSpans";
import type { BentoTile } from "@/lib/visits/bentoTypes";
import { nextBlockOrder } from "@/lib/visits/blockOrder";
import { enrichirVoisinage } from "@/lib/visits/enrichissement";
import { contenuImage, contenuNote } from "@/lib/visits/journalItems";
import { ecrireDisposition, insererParPrise, placerTuile, sousVerrouVisite, tuileParDefaut } from "@/lib/visits/placerTuile";

type Tx = Prisma.TransactionClient;

export interface CaptureRecue {
  userId: string;
  visitId: string;
  captureId: string;
  prisLe: number;
  nature: NatureCapture | "note";
  fichier: Buffer | null;
  nomFichier?: string;
  cadre: Cadre | null;
  titre: string;
  html: string;
  /** Ce que le cartel dit de l'œuvre (déjà borné). */
  cartel?: JournalTile["cartel"];
  placer: boolean;
}
export interface ResultatCapture { type: "image" | "note"; id: string; tile: BentoTile }

const INCLURE_IMAGE = { images: { orderBy: [{ isMain: "desc" as const }, { order: "asc" as const }], take: 1 } };
type InspirationAvecImage = Prisma.InspirationGetPayload<{ include: typeof INCLURE_IMAGE }>;

/** Ordre dans la visite d'un contenu capturé : toujours ≥ 1. Le détachement
 *  volontaire remet `visitOrder` à 0 alors que la suppression d'une visite n'y
 *  touche pas — c'est ce qui permet de les distinguer (cf. reprendre). */
const ordreSuivant = async (visitId: string, tx: Tx) => Math.max(1, await nextBlockOrder(visitId, tx));

const estUnique = (e: unknown) => (e as { code?: string })?.code === "P2002";

// ── Reprise d'un envoi déjà passé ────────────────────────────────────────────

async function reprendre(
  tx: Tx,
  layout: JournalTile[],
  c: Pick<CaptureRecue, "userId" | "visitId" | "placer">,
  id: string,
): Promise<ResultatCapture | null> {
  const poser = async (tuile: JournalTile, dansLaVisite: boolean) =>
    c.placer && dansLaVisite
      ? placerTuile(tx, c.visitId, layout, tuile)
      : (layout.find((t) => t.type === tuile.type && t.id === tuile.id) ?? tuile);

  const note = await tx.visitNote.findUnique({ where: { id } });
  if (note) {
    if (note.visitId !== c.visitId) throw new RefusImage("Cette capture appartient déjà à une autre visite.", 409);
    const t = await poser(tuileParDefaut("note", id, note.createdAt.getTime()), true);
    return { type: "note", id, tile: { ...t, content: contenuNote(note) } };
  }

  let insp = await tx.inspiration.findUnique({ where: { id }, include: INCLURE_IMAGE });
  if (!insp) return null;
  // L'identifiant vient du client : il ne doit jamais donner accès au contenu
  // de quelqu'un d'autre.
  if (insp.userId !== c.userId) throw new RefusImage("Identifiant de capture déjà utilisé.", 409);
  if (insp.images.length === 0) return null; // tentative inachevée → à compléter
  if (insp.visitId === null && insp.visitOrder > 0) {
    // Visite supprimée puis recréée depuis le téléphone : la photo lui avait
    // survécu, on la rattache. (Retirée volontairement, visitOrder vaut 0 : on
    // respecte ce choix.)
    insp = await tx.inspiration.update({
      where: { id }, data: { visitId: c.visitId, visitOrder: await ordreSuivant(c.visitId, tx) }, include: INCLURE_IMAGE,
    });
  }
  if (insp.status !== "READY") {
    insp = await tx.inspiration.update({ where: { id }, data: { status: "READY" }, include: INCLURE_IMAGE });
  }
  const t = await poser(tuileParDefaut("image", id, insp.createdAt.getTime()), insp.visitId === c.visitId);
  return { type: "image", id, tile: { ...t, content: contenuImage(insp) } };
}

// ── Fichiers ─────────────────────────────────────────────────────────────────

interface FichiersPrets {
  processed: ProcessedImage;
  cles: { storageKey: string; thumbnailKey: string };
  couleurs: DominantColor[];
  recadrage: Recadrage | null;
}

/** Remet l'image à l'endroit : le reste du pipeline ignore l'orientation EXIF,
 *  et le cadre comme le texte ont été lus sur l'image affichée. */
async function redresserExif(buffer: Buffer): Promise<Buffer> {
  const m = await sharp(buffer).metadata().catch(() => null);
  if (!m?.orientation || m.orientation === 1 || (m.pages ?? 1) > 1) return buffer;
  // Réduite au passage si le capteur est énorme : tout l'aval travaille en
  // 2400 px, recadrage compris (qui garde de la marge).
  const k = Math.min(1, Math.sqrt(MAX_PIXELS_BRUTS / (m.width! * m.height!)));
  const large = m.orientation >= 5 ? m.height! : m.width!;
  return ouvrirBorne(buffer).rotate().resize(k < 1 ? Math.round(large * k) : undefined).jpeg({ quality: 95 }).toBuffer();
}

/** Original d'une capture : pleine image, 2400 px de large au plus. */
async function encoderOriginal(buffer: Buffer) {
  try {
    const { data, info } = await ouvrirBorne(buffer)
      .resize(2400, undefined, { withoutEnlargement: true })
      .webp({ quality: 88 })
      .toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
  } catch {
    // Message précis (HEIC, format…) : même décodeur que les imports.
    await decodeForImport(buffer);
    throw new ImportDecodeError("Image illisible ou format non pris en charge.");
  }
}

async function exigerQuota(userId: string, octets: number) {
  const q = await checkUploadAllowed(userId, octets);
  if (!q.allowed) throw new RefusImage(q.reason ?? "Quota dépassé", 413);
}

/** Prépare et envoie les fichiers d'une photo d'œuvre, recadrée ou non. */
async function preparerPhoto(userId: string, id: string, source: Buffer, demande: Cadre | null): Promise<FichiersPrets> {
  // Cadre inexploitable → photo entière : une détection ratée ne doit jamais
  // faire refuser une photo.
  let cadre = normaliserCadre(demande);
  if (cadre && !cadreValide(cadre)) cadre = null;
  if (cadre && ((await sharp(source).metadata().catch(() => null))?.pages ?? 1) > 1) cadre = null;

  let processed: ProcessedImage;
  let recadrage: Recadrage | null = null;
  if (cadre) {
    const original = await encoderOriginal(source);
    processed = await recadrerTampon(source, cadre);
    await exigerQuota(userId, original.data.length + processed.size + processed.thumbnail.length);
    recadrage = { originalKey: cleOriginal(id), cadre, originalSize: original.data.length, width: original.width, height: original.height };
    await uploadToR2(recadrage.originalKey, original.data, "image/webp");
  } else {
    processed = await decodeForImport(source);
    await exigerQuota(userId, processed.size + processed.thumbnail.length);
  }
  const cles = await envoyerFichiers(processed);
  const couleurs = await extractColors(processed.original).catch(() => []);
  return { processed, cles, couleurs, recadrage };
}

const annulerPhoto = (f: FichiersPrets) => annulerEnvoi([f.cles.storageKey, f.cles.thumbnailKey]);

async function ecrireInspiration(
  tx: Tx,
  o: { id: string; userId: string; visitId: string; titre: string; prisLe: number; ordre: number; fichiers: FichiersPrets; nomFichier?: string; capture?: InfosCapture },
): Promise<InspirationAvecImage> {
  const { fichiers: f } = o;
  const image = donneesImage({
    processed: f.processed, couleurs: f.couleurs, ...f.cles,
    originalName: o.nomFichier || `${o.id}.webp`,
    exifData: ecrireMeta({}, { recadrage: f.recadrage, capture: o.capture }),
    poidsAnnexe: f.recadrage?.originalSize,
  });
  const champs = {
    title: o.titre, visitId: o.visitId, visitOrder: o.ordre,
    // L'instant de la prise, pas de l'envoi : ordonne la bibliothèque et le
    // filet de sécurité du carnet même si la disposition n'a pas été écrite.
    createdAt: new Date(o.prisLe),
    status: "READY" as const, mediaType: "IMAGE" as const,
  };
  // Ligne restée sans image (tentative inachevée) : complétée, pas dupliquée.
  const inachevee = await tx.inspiration.findFirst({ where: { id: o.id, userId: o.userId, images: { none: {} } }, select: { id: true } });
  if (inachevee) {
    await tx.inspirationColor.deleteMany({ where: { inspirationId: o.id } });
    return tx.inspiration.update({ where: { id: o.id }, data: { ...champs, ...image }, include: INCLURE_IMAGE });
  }
  return tx.inspiration.create({ data: { id: o.id, userId: o.userId, ...champs, ...image }, include: INCLURE_IMAGE });
}

async function titreParDefaut(tx: Tx, visitId: string, titre: string): Promise<string> {
  if (titre.trim()) return titre.trim().slice(0, 255);
  const v = await tx.visit.findUnique({ where: { id: visitId }, select: { exhibition: true, place: true } });
  return (v?.exhibition || v?.place || "Photo").slice(0, 255);
}

// ── Enregistrement ───────────────────────────────────────────────────────────

export async function enregistrerCapture(c: CaptureRecue): Promise<ResultatCapture> {
  const id = idContenuCapture(c.captureId);

  // Déjà passée ? On répond sans relire ni renvoyer la photo.
  const deja = await sousVerrouVisite(c.visitId, (tx, layout) => reprendre(tx, layout, c, id));
  if (deja) return deja;

  const html = c.nature === "oeuvre" ? "" : sanitizeRichText(c.html).trim();
  // Texte annoncé mais vide : la photo reste une photo.
  const enPhoto = c.nature === "oeuvre" || (c.nature === "texte" && !html && !!c.fichier);
  if (enPhoto && !c.fichier) throw new RefusImage("Photo manquante.", 400);
  // Une note écrite puis vidée hors ligne reste une tuile à remplir : acceptée.
  if (c.nature === "texte" && !enPhoto && !html) throw new RefusImage("Aucun texte ni photo dans cette capture.", 400);
  if (c.fichier) await exigerPixelsRaisonnables(c.fichier);
  const source = c.fichier ? await redresserExif(c.fichier) : null;

  if (!enPhoto) {
    if (source) {
      const original = await encoderOriginal(source);
      await exigerQuota(c.userId, original.data.length);
      await uploadToR2(cleOriginal(id), original.data, "image/webp");
    }
    const ecrire = () => sousVerrouVisite(c.visitId, async (tx, layout) => {
      const existante = await reprendre(tx, layout, c, id);
      if (existante) return existante;
      const note = await tx.visitNote.create({
        data: { id, visitId: c.visitId, content: html, order: await ordreSuivant(c.visitId, tx), createdAt: new Date(c.prisLe) },
      });
      const tuile = tuileParDefaut("note", id, c.prisLe, c.cartel);
      const posee = c.placer ? await placerTuile(tx, c.visitId, layout, tuile) : tuile;
      if (c.cartel) await enrichirVoisinage(tx, c, { type: "note", id, prisLe: c.prisLe, cartel: c.cartel }, layout);
      return { type: "note" as const, id, tile: { ...posee, content: contenuNote(note) } };
    });
    // P2002 : la même capture vient d'être écrite par une requête jumelle.
    return ecrire().catch((e) => { if (estUnique(e)) return ecrire(); throw e; });
  }

  const fichiers = await preparerPhoto(c.userId, id, source!, c.cadre);
  try {
    let inutiles = false;
    const ecrire = () => sousVerrouVisite(c.visitId, async (tx, layout) => {
      const existante = await reprendre(tx, layout, c, id);
      if (existante) { inutiles = true; return existante; }
      await ecrireInspiration(tx, {
        id, userId: c.userId, visitId: c.visitId, prisLe: c.prisLe, fichiers, nomFichier: c.nomFichier,
        titre: await titreParDefaut(tx, c.visitId, c.titre),
        ordre: await ordreSuivant(c.visitId, tx),
      });
      const tuile = tuileParDefaut("image", id, c.prisLe);
      const posee = c.placer ? await placerTuile(tx, c.visitId, layout, tuile) : tuile;
      await enrichirVoisinage(tx, c, { type: "image", id, prisLe: c.prisLe }, layout);
      // Relue après l'enrichissement : le cartel a pu la renommer.
      const insp = await tx.inspiration.findUniqueOrThrow({ where: { id }, include: INCLURE_IMAGE });
      return { type: "image" as const, id, tile: { ...posee, content: contenuImage(insp) } };
    });
    const res = await ecrire().catch((e) => { if (estUnique(e)) return ecrire(); throw e; });
    if (inutiles) await annulerPhoto(fichiers);
    return res;
  } catch (error) {
    // L'original (clé fixe) reste : la reprise le réécrira à l'identique.
    await annulerPhoto(fichiers);
    throw error;
  }
}

// ── Conversion photo ↔ texte ─────────────────────────────────────────────────

/** Remplace la tuile EN PLACE (même rang, même instant de prise). */
async function remplacerTuile(tx: Tx, visitId: string, layout: JournalTile[], nouvelle: JournalTile): Promise<JournalTile> {
  const ancien = nouvelle.type === "note" ? "image" : "note";
  const i = layout.findIndex((t) => t.type === ancien && t.id === nouvelle.id);
  const tuile = i === -1 ? nouvelle : { ...nouvelle, prisLe: layout[i].prisLe ?? nouvelle.prisLe };
  const suivant = i === -1 ? insererParPrise(layout, tuile) : layout.map((t, j) => (j === i ? tuile : t));
  if (suivant !== layout) await ecrireDisposition(tx, visitId, suivant);
  return tuile;
}

export async function convertirCapture(o: {
  userId: string; visitId: string; captureId: string; vers: "image" | "note"; html?: string; cadre?: Cadre | null;
}): Promise<ResultatCapture> {
  const id = idContenuCapture(o.captureId.replace(/^cap_/, ""));
  return o.vers === "note" ? enNote({ ...o, id }) : enPhoto({ ...o, id });
}

const ctx = (o: { userId: string; visitId: string }) => ({ ...o, placer: true });

async function enNote(o: { id: string; userId: string; visitId: string; html?: string }): Promise<ResultatCapture> {
  const { id, visitId } = o;
  const insp = await db.inspiration.findUnique({ where: { id }, include: INCLURE_IMAGE });
  const image = insp?.images[0];
  if (!insp || insp.visitId !== visitId || !image) {
    // Déjà convertie (requête rejouée) : on rend la note telle qu'elle est.
    const deja = await sousVerrouVisite(visitId, (tx, l) => reprendre(tx, l, ctx(o), id));
    if (deja?.type === "note") return deja;
    throw new RefusImage("Photo introuvable dans cette visite.", 404);
  }
  if (insp.userId !== o.userId) throw new RefusImage("Seul l'auteur de la photo peut la convertir en texte.", 403);

  // La photo d'origine est mise à l'abri AVANT toute suppression, et relue dans
  // tous les cas : sans elle, la conversion détruirait la seule version restante.
  // Une panne de stockage lève (5xx, à réessayer) ; un fichier absent refuse net.
  const source = lireRecadrage(image.exifData)?.originalKey ?? image.storageKey;
  const octets = await readFromR2(source);
  if (!octets?.length) {
    throw new RefusImage("La photo d'origine n'est plus disponible : conversion annulée, la photo reste dans le carnet.", 410);
  }
  if (source !== cleOriginal(id)) await uploadToR2(cleOriginal(id), octets, "image/webp");

  const fichiers: FichiersImage[] = [];
  const res = await sousVerrouVisite(visitId, async (tx, layout): Promise<ResultatCapture> => {
    await tx.$queryRaw`SELECT "id" FROM "images" WHERE "inspirationId" = ${id} FOR UPDATE`;
    const fraiche = await tx.inspiration.findUnique({
      where: { id },
      include: { images: true, _count: { select: { collections: true, tags: true, categories: true } } },
    });
    if (!fraiche || fraiche.visitId !== visitId) {
      const deja = await reprendre(tx, layout, ctx(o), id);
      if (deja?.type === "note") return deja;
      throw new ConflitImage();
    }
    const memo = lireRecadrage(fraiche.images[0]?.exifData)?.originalKey ?? fraiche.images[0]?.storageKey;
    if (memo !== source) throw new ConflitImage(); // recadrée pendant la copie

    const texte = o.html !== undefined ? sanitizeRichText(o.html) : lireCapture(image.exifData).texte ?? "";
    const note = await tx.visitNote.create({
      data: { id, visitId, content: texte, order: Math.max(1, fraiche.visitOrder), createdAt: fraiche.createdAt },
    });

    // Photo jamais travaillée → remplacée pour de bon. Classée, étiquetée,
    // posée sur une planche, en couverture ou partagée → elle reste en
    // bibliothèque, simplement retirée du carnet : rien ne se perd.
    const cles = fraiche.images.flatMap(clesImage);
    const enCouverture = await tx.visit.count({ where: { coverKey: { in: cles } } })
      + await tx.collection.count({ where: { coverImageKey: { in: cles } } })
      + await tx.message.count({ where: { sharedImageId: { in: fraiche.images.map((i) => i.id) } } });
    const n = fraiche._count;
    const servie = fraiche.isAccepted || fraiche.isArchived || n.collections + n.tags + n.categories + enCouverture > 0
      || (await clesCiteesParPlanches(tx, cles)).size > 0;
    if (servie) {
      await tx.inspiration.update({ where: { id }, data: { visitId: null, visitOrder: 0 } });
    } else {
      await tx.inspiration.delete({ where: { id } });
      fichiers.push(...fraiche.images);
    }
    const tuile = await remplacerTuile(tx, visitId, layout, tuileParDefaut("note", id, fraiche.createdAt.getTime()));
    return { type: "note", id, tile: { ...tuile, content: contenuNote(note) } };
  });
  await supprimerFichiersImages(fichiers); // garde l'original, que la note utilise
  return res;
}

async function enPhoto(o: { id: string; userId: string; visitId: string; cadre?: Cadre | null }): Promise<ResultatCapture> {
  const { id, visitId, userId } = o;
  const note = await db.visitNote.findUnique({ where: { id } });
  if (!note || note.visitId !== visitId) {
    const deja = await sousVerrouVisite(visitId, (tx, l) => reprendre(tx, l, ctx(o), id));
    if (deja?.type === "image") return deja;
    throw new RefusImage("Note introuvable dans cette visite.", 404);
  }

  // Photo restée en bibliothèque lors de la conversion inverse : on la reprend.
  const gardee = await db.inspiration.findUnique({ where: { id }, select: { userId: true, images: { select: { id: true } } } });
  if (gardee && gardee.userId !== userId) throw new RefusImage("Seul l'auteur de la photo peut la remettre dans le carnet.", 403);
  let fichiers: FichiersPrets | null = null;
  if (!gardee?.images.length) {
    const original = await readFromR2(cleOriginal(id));
    if (!original) throw new RefusImage("Cette note n'a pas de photo d'origine.", 409);
    fichiers = await preparerPhoto(userId, id, original, o.cadre ?? null);
  }

  try {
    let inutiles = false;
    const res = await sousVerrouVisite(visitId, async (tx, layout): Promise<ResultatCapture> => {
      const fraiche = await tx.visitNote.findUnique({ where: { id } });
      if (!fraiche) {
        inutiles = true;
        const deja = await reprendre(tx, layout, ctx(o), id);
        if (deja?.type === "image") return deja;
        throw new RefusImage("Note introuvable dans cette visite.", 404);
      }
      // Le texte n'est pas jeté : il revient si on reconvertit.
      const capture: InfosCapture = { texte: fraiche.content || undefined };
      if (fichiers) {
        await ecrireInspiration(tx, {
          id, userId, visitId, fichiers, prisLe: fraiche.createdAt.getTime(), ordre: Math.max(1, fraiche.order),
          titre: await titreParDefaut(tx, visitId, ""), capture,
        });
      } else {
        const insp = await tx.inspiration.update({
          where: { id }, data: { visitId, visitOrder: Math.max(1, fraiche.order) }, include: INCLURE_IMAGE,
        });
        const img = insp.images[0];
        await tx.image.update({
          where: { id: img.id }, data: { exifData: ecrireMeta(img.exifData, { capture: { ...lireCapture(img.exifData), ...capture } }) },
        });
      }
      await tx.visitNote.delete({ where: { id } });
      const insp = await tx.inspiration.findUniqueOrThrow({ where: { id }, include: INCLURE_IMAGE });
      const tuile = await remplacerTuile(tx, visitId, layout, tuileParDefaut("image", id, insp.createdAt.getTime()));
      return { type: "image", id, tile: { ...tuile, content: contenuImage(insp) } };
    });
    if (fichiers && inutiles) await annulerPhoto(fichiers);
    // Photo entière : son fichier principal EST l'original, le double est inutile.
    await supprimerOriginaux([id]);
    if (!fichiers && o.cadre) {
      const r = await recadrerInspiration(id, userId, o.cadre);
      return { ...res, tile: { ...res.tile, content: { ...res.tile.content, ...r } as BentoTile["content"] } };
    }
    return res;
  } catch (error) {
    if (fichiers) await annulerPhoto(fichiers);
    throw error;
  }
}

