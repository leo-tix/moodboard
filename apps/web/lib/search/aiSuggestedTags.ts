import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";

/**
 * Ids des inspirations du profil dont un mot-clé IA PAS ENCORE VALIDÉ
 * (aiSuggestedTags : [{ label, z, … }]) contient `q`.
 *
 * Prisma ne sait pas chercher une sous-chaîne dans un tableau JSON, d'où
 * cette pré-requête SQL ; le résultat s'ajoute en `{ id: { in } }` au OR de
 * la recherche texte. Les mots-clés IA validés, eux, sont déjà des tags.
 */
export async function idsParMotCleIaSuggere(userId: string, q: string): Promise<string[]> {
  if (!q) return [];
  const motif = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const rows = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT i.id
    FROM inspirations i
    WHERE i."userId" = ${userId}
      AND jsonb_typeof(i."aiSuggestedTags") = 'array'
      AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(i."aiSuggestedTags") e
        WHERE e->>'label' ILIKE ${motif}
      )
    LIMIT 2000
  `);
  return rows.map((r) => r.id);
}

/** Clause à placer dans le OR de la recherche texte (vide si aucun résultat). */
export function clauseMotCleIa(ids: string[]): Prisma.InspirationWhereInput[] {
  return ids.length > 0 ? [{ id: { in: ids } }] : [];
}
