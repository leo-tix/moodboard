import { NextRequest, NextResponse } from "next/server";
import type { Prisma, VisitAudio } from "@prisma/client";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { canEditResource } from "@/lib/access/resolve";
import { uploadToR2, deleteFromR2 } from "@/lib/storage/r2";
import { checkUploadAllowed, checkAudioMimeType, QUOTA } from "@/lib/storage/quota";
import { idContenuCapture } from "@/lib/capture/types";
import { RefusImage } from "@/lib/image/erreurs";
import type { JournalTile } from "@/lib/visits/bentoSpans";
import { contenuAudio } from "@/lib/visits/journalItems";
import { normaliserPrise, placerTuile, sousVerrouVisite, tuileParDefaut } from "@/lib/visits/placerTuile";
import { lireFormulaire, reponseErreur, UUID } from "@/lib/visits/reponseErreur";
import { nextBlockOrder } from "@/lib/visits/blockOrder";
import { parseWordTimingsField } from "@/lib/audio/wordTimings";
import { randomUUID } from "crypto";

interface Params { params: Promise<{ id: string }> }

// Un mémo long (jusqu'à ~15 min) fait plusieurs Mo : sur une connexion mobile
// médiocre, l'upload dépasse largement le délai par défaut d'une fonction
// serverless, qui coupait la requête en cours de route (retour 2026-08-05).
export const maxDuration = 60;

// POST /api/visits/[id]/audio — upload d'un clip audio, bloc autonome du
// carnet (waveform + transcription, voir components/visits/AudioPlayer.tsx).
const TRANSCRIPT_MAX = 200_000; // même plafond que PATCH /audio/[audioId]
export async function POST(req: NextRequest, { params }: Params) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const userId = session.user.id;

  const { id } = await params;
  if (!(await canEditResource("VISIT", id, userId))) return NextResponse.json({ error: "Introuvable" }, { status: 404 });

  const formData = await lireFormulaire(req);
  if (formData instanceof NextResponse) return formData;
  const file = formData.get("file") as File | null;
  const durationSec = Number(formData.get("durationSec") ?? 0) || null;
  // Audit 2026-12-08 : transcript non borné à la création (le PATCH plafonne
  // déjà à 200 000 caractères). On TRONQUE plutôt que rejeter : un mémo capté
  // hors ligne et rejoué par l'outbox ne doit pas être perdu pour un texte trop
  // long — l'audio, lui, reste intact.
  const transcript = (formData.get("transcript") as string | null)?.trim().slice(0, TRANSCRIPT_MAX) || null;
  // Timings par mot (Whisper) — JSON sérialisé, best-effort : parsé
  // défensivement, ignoré si malformé (le mémo reste enregistrable sans).
  const wordTimings = parseWordTimingsField(formData.get("wordTimings"));

  // Capture de visite (facultatif) : `captureId` rend l'envoi rejouable sans
  // doublon, `prisLe` place le mémo dans le carnet à l'heure où il a été dicté.
  const captureId = formData.get("captureId");
  if (captureId !== null && (typeof captureId !== "string" || !UUID.test(captureId))) {
    return NextResponse.json({ error: "Identifiant de capture invalide." }, { status: 400 });
  }
  const prise = formData.get("prisLe");
  const prisLe = captureId || prise ? normaliserPrise(prise) : undefined;
  const placer = prisLe !== undefined && formData.get("placer") !== "0";
  const idVoulu = captureId ? idContenuCapture(captureId) : undefined;
  if (idVoulu) {
    try {
      const deja = await reprendre(id, idVoulu, placer);
      if (deja) return deja;
    } catch (error) {
      return reponseErreur(error, "VISIT AUDIO");
    }
  }

  if (!file) return NextResponse.json({ error: "Fichier manquant" }, { status: 400 });

  if (!checkAudioMimeType(file.type)) {
    return NextResponse.json({ error: "Format audio non supporté" }, { status: 400 });
  }
  if (file.size > QUOTA.MAX_AUDIO_SIZE_BYTES) {
    return NextResponse.json({ error: "Clip audio trop lourd" }, { status: 413 });
  }

  // Plafond AUDIO explicite : sans lui, le contrôle de quota retombait sur le
  // plafond image (10 Mo) et rejetait un mémo pourtant valide juste au-dessus.
  const quotaCheck = await checkUploadAllowed(userId, file.size, QUOTA.MAX_AUDIO_SIZE_BYTES);
  if (!quotaCheck.allowed) {
    return NextResponse.json({ error: quotaCheck.reason }, { status: 413 });
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const ext = file.type.split(";")[0].split("/")[1] ?? "webm";
  const storageKey = `visit-audio/${randomUUID()}.${ext}`;

  try {
    await uploadToR2(storageKey, buffer, file.type.split(";")[0]);
  } catch (error) {
    console.error("[VISIT AUDIO UPLOAD ERROR]", error);
    return NextResponse.json({ error: "Erreur lors du traitement" }, { status: 500 });
  }

  try {
    return await sousVerrouVisite(id, async (tx, layout) => {
      const order = await nextBlockOrder(id, tx);
      const audio = await tx.visitAudio.create({
        data: {
          ...(idVoulu ? { id: idVoulu } : {}),
          ...(prisLe !== undefined ? { createdAt: new Date(prisLe) } : {}),
          visitId: id, storageKey, size: buffer.length, durationSec, transcript,
          wordTimings: (wordTimings ?? undefined) as Prisma.InputJsonValue | undefined, order,
        },
      });
      const tuile = tuileParDefaut("audio", audio.id, prisLe);
      return repondre(audio, placer ? await placerTuile(tx, id, layout, tuile) : tuile);
    });
  } catch (error) {
    // L'upload R2 a réussi mais la création en base a échoué (visite
    // supprimée entre-temps, coupure DB…) : purge immédiate de l'objet R2
    // orphelin, sinon il reste indéfiniment sans aucune ligne VisitAudio pour
    // le référencer (voir aussi lib/storage/orphanAudio.ts, filet de
    // sécurité pour les orphelins déjà existants).
    // Vérifié avant : une coupure au moment du commit peut signaler un échec
    // alors que le mémo est bel et bien enregistré.
    const ecrit = await db.visitAudio.findFirst({ where: { storageKey }, select: { id: true } }).catch(() => true);
    if (!ecrit) await deleteFromR2(storageKey).catch(() => {});
    // Requête jumelle passée la première : on rend SON mémo.
    if (idVoulu) {
      const deja = await reprendre(id, idVoulu, placer).catch(() => null);
      if (deja) return deja;
    }
    return reponseErreur(error, "VISIT AUDIO CREATE");
  }
}

function repondre(audio: VisitAudio, tuile: JournalTile) {
  return NextResponse.json({
    id: audio.id,
    storageKey: audio.storageKey,
    size: audio.size,
    durationSec: audio.durationSec,
    transcript: audio.transcript,
    wordTimings: audio.wordTimings,
    tile: { ...tuile, content: contenuAudio(audio) },
  });
}

/** Mémo déjà reçu : rendu tel quel (sa transcription a pu être corrigée). */
async function reprendre(visitId: string, audioId: string, placer: boolean) {
  return sousVerrouVisite(visitId, async (tx, layout) => {
    const audio = await tx.visitAudio.findUnique({ where: { id: audioId } });
    if (!audio) return null;
    if (audio.visitId !== visitId) throw new RefusImage("Ce mémo appartient déjà à une autre visite.", 409);
    const tuile = tuileParDefaut("audio", audioId, audio.createdAt.getTime());
    const enPlace = layout.find((t) => t.type === "audio" && t.id === audioId);
    return repondre(audio, enPlace ?? (placer ? await placerTuile(tx, visitId, layout, tuile) : tuile));
  });
}
