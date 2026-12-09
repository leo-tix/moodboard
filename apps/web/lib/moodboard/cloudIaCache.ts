// Cache serveur de la disposition « IA » du nuage 3D (une ligne par profil).
//
// Le calcul (ACP + k-means sur ~1 000 embeddings 1024-d) prend de l'ordre
// d'une seconde : on ne le refait que lorsque la SIGNATURE change — nombre
// d'images analysées, date du dernier embedding et empreinte de leurs ids.
// Deux ouvertures sans import relisent donc exactement les mêmes positions.
//
// Module SERVEUR uniquement (accès base).
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { calculerIa, type IaPosition } from "./cloudIa";

export interface PayloadIa {
  v: 1;
  k: number;
  /** id d'inspiration → [x, y, z, groupe] */
  p: Record<string, IaPosition>;
}

// Le périmètre est celui du nuage : profil, non archivée, au moins une image.
const PERIMETRE = (userId: string) => Prisma.sql`
  i."userId" = ${userId}
  AND i."isArchived" = false
  AND i.embedding IS NOT NULL
  AND EXISTS (SELECT 1 FROM images im WHERE im."inspirationId" = i.id)`;

export async function signatureIa(userId: string): Promise<string> {
  const [r] = await db.$queryRaw<{ n: number; d: Date | null; h: string | null }[]>`
    SELECT count(*)::int AS n, max(i."aiAnalyzedAt") AS d, md5(string_agg(i.id, ',' ORDER BY i.id)) AS h
    FROM inspirations i WHERE ${PERIMETRE(userId)}`;
  return `${r?.n ?? 0}:${r?.d ? new Date(r.d).toISOString() : "-"}:${r?.h ?? "-"}`;
}

/** Lit le cache ; null s'il n'existe pas (ou si la table n'est pas encore créée). */
export async function lireCacheIa(userId: string): Promise<{ signature: string; payload: PayloadIa } | null> {
  try {
    const c = await db.cloudIaLayout.findUnique({ where: { userId }, select: { signature: true, payload: true } });
    if (!c) return null;
    const payload = c.payload as unknown as PayloadIa;
    return payload?.v === 1 ? { signature: c.signature, payload } : null;
  } catch {
    return null;
  }
}

const enCours = new Map<string, Promise<PayloadIa>>();

/**
 * Recalcule et enregistre la disposition. Un seul calcul à la fois par
 * profil : deux ouvertures rapprochées partagent la même promesse.
 */
export function recalculerIa(userId: string, signature: string): Promise<PayloadIa> {
  const existant = enCours.get(userId);
  if (existant) return existant;
  const p = (async () => {
    const lignes = await db.$queryRaw<{ id: string; e: string }[]>`
      SELECT i.id, i.embedding::text AS e FROM inspirations i
      WHERE ${PERIMETRE(userId)} ORDER BY i.id`;
    const ids: string[] = [];
    const vecteurs: Float64Array[] = [];
    for (const l of lignes) {
      // Format pgvector : "[0.1,0.2,…]".
      const v = Float64Array.from(l.e.slice(1, -1).split(","), Number);
      if (v.length && v.every(Number.isFinite)) { ids.push(l.id); vecteurs.push(v); }
    }
    const { positions, k } = calculerIa(ids, vecteurs);
    const payload: PayloadIa = { v: 1, k, p: Object.fromEntries(positions) };
    try {
      const json = payload as unknown as Prisma.InputJsonValue;
      await db.cloudIaLayout.upsert({
        where: { userId },
        create: { userId, signature, payload: json },
        update: { signature, payload: json },
      });
    } catch (e) {
      // Table absente ou écriture refusée : le nuage fonctionne quand même,
      // il recalculera simplement à la prochaine ouverture.
      console.error("[cloud-ia] cache non enregistré", e);
    }
    return payload;
  })().finally(() => enCours.delete(userId));
  enCours.set(userId, p);
  return p;
}
