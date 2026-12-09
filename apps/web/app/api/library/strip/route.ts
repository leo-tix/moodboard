import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { Prisma } from "@prisma/client";

// Même distance perceptuelle que /search et /api/inspirations/color-search
// (gardées en sync manuellement, pas de module partagé pour ce petit calcul).
function colorDistance(hex1: string, hex2: string): number {
  const p = (h: string, s: number) => parseInt(h.slice(s, s + 2), 16);
  const [r1, g1, b1] = [p(hex1, 1), p(hex1, 3), p(hex1, 5)];
  const [r2, g2, b2] = [p(hex2, 1), p(hex2, 3), p(hex2, 5)];
  return Math.sqrt(2 * (r1 - r2) ** 2 + 4 * (g1 - g2) ** 2 + 3 * (b1 - b2) ** 2);
}
const COLOR_THRESHOLD = 120;

// « Images proches » (panneau bibliothèque des planches) : seuil plus large
// que la fiche détail (0.75) — on cherche de quoi composer, pas des quasi-
// doublons — et plafond de résultats pour garder la requête vectorielle bornée.
const SIMILAR_THRESHOLD = 0.6;
const SIMILAR_MAX = 150;

type Sort = "recent" | "oldest" | "title";

/**
 * GET /api/library/strip — liste légère (image principale) des inspirations
 * du profil courant. Utilisée par la bande de la galerie ET par le panneau
 * Bibliothèque de l'éditeur de planches. Lecture seule.
 *
 * Paramètres : q, categoryId, tags, yearFrom, yearTo, color, sort
 * (recent|oldest|title), offset + limit (pagination, `hasMore` en retour),
 * similarTo (id d'une inspiration du profil → tri par proximité d'embedding).
 */
export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const userId = session.user.id;

  const sp = req.nextUrl.searchParams;
  const limitParam = sp.get("limit");
  const limit = limitParam ? Math.min(Math.max(parseInt(limitParam, 10) || 200, 1), 500) : 200;
  const offset = Math.max(parseInt(sp.get("offset") ?? "0", 10) || 0, 0);
  const q = sp.get("q")?.trim() ?? "";
  const categoryId = sp.get("categoryId") ?? "";
  const tagsParam = sp.get("tags") ?? "";
  const tags = tagsParam ? tagsParam.split(",").filter(Boolean) : [];
  const yearFrom = sp.get("yearFrom") ? parseInt(sp.get("yearFrom")!, 10) || null : null;
  const yearTo = sp.get("yearTo") ? parseInt(sp.get("yearTo")!, 10) || null : null;
  const colorHex = (sp.get("color") ?? "").replace("#", "").toUpperCase();
  const isColorSearch = /^[0-9A-F]{6}$/.test(colorHex);
  const sortParam = sp.get("sort");
  const sort: Sort = sortParam === "oldest" || sortParam === "title" ? sortParam : "recent";
  const similarTo = sp.get("similarTo")?.trim() ?? "";
  // « Tous les imports » : inclut aussi les images archivées et celles encore
  // en triage (non acceptées) — pour retrouver un import récent depuis une
  // planche sans passer par le triage.
  const includeAll = sp.get("include") === "all";

  // Proximité d'embedding : ids ordonnés, calculés AVANT les autres filtres
  // (qui s'y appliquent ensuite). La jointure `self` exige que l'image de
  // référence appartienne au profil : impossible de sonder l'embedding d'autrui.
  let similarIds: string[] | null = null;
  if (similarTo) {
    const rows = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT i.id
      FROM inspirations i
      JOIN inspirations self ON self.id = ${similarTo} AND self."userId" = ${userId}
      WHERE i."userId" = ${userId}
        AND i.id != ${similarTo}
        AND i.embedding IS NOT NULL
        AND self.embedding IS NOT NULL
        AND i."isArchived" = false
        AND 1 - (i.embedding <=> self.embedding) >= ${SIMILAR_THRESHOLD}
      ORDER BY i.embedding <=> self.embedding
      LIMIT ${SIMILAR_MAX}
    `);
    similarIds = rows.map((r) => r.id);
    if (similarIds.length === 0) return NextResponse.json({ items: [], hasMore: false });
  }

  // Mots-clés IA pas encore validés (aiSuggestedTags : [{ label, z, … }]) :
  // Prisma ne sait pas chercher une sous-chaîne dans un tableau JSON, d'où
  // une pré-requête SQL qui renvoie les ids concernés.
  let suggestedIds: string[] = [];
  if (q) {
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
    suggestedIds = rows.map((r) => r.id);
  }

  const and: Prisma.InspirationWhereInput[] = [];
  if (q) {
    and.push({
      OR: [
        ...(suggestedIds.length > 0 ? [{ id: { in: suggestedIds } }] : []),
        { title:       { contains: q, mode: "insensitive" } },
        { author:      { contains: q, mode: "insensitive" } },
        { description: { contains: q, mode: "insensitive" } },
        { country:     { contains: q, mode: "insensitive" } },
        { location:    { contains: q, mode: "insensitive" } },
        { exposition:  { contains: q, mode: "insensitive" } },
        { tags: { some: { tag: { name: { contains: q, mode: "insensitive" } } } } },
        { categories: { some: { category: { name: { contains: q, mode: "insensitive" } } } } },
      ],
    });
  }
  for (const slug of tags) and.push({ tags: { some: { tag: { slug } } } });

  const where: Prisma.InspirationWhereInput = {
    userId,
    status:     "READY",
    ...(!includeAll && { isArchived: false, isAccepted: true }),
    ...(and.length > 0 && { AND: and }),
    ...(similarIds && { id: { in: similarIds } }),
    ...(categoryId && { categories: { some: { categoryId } } }),
    ...((yearFrom || yearTo) && {
      year: {
        ...(yearFrom && { gte: yearFrom }),
        ...(yearTo && { lte: yearTo }),
      },
    }),
    ...(isColorSearch && { colorPalette: { some: {} } }),
  };

  const orderBy: Prisma.InspirationOrderByWithRelationInput[] =
    sort === "oldest" ? [{ createdAt: "asc" }, { id: "asc" }]
    : sort === "title" ? [{ title: "asc" }, { id: "asc" }]
    : [{ createdAt: "desc" }, { id: "desc" }];

  // Recherche couleur / proximité : tri en mémoire sur un lot borné, la
  // pagination aussi. Sinon pagination directe en base (+1 ligne pour savoir
  // s'il en reste).
  const inMemory = isColorSearch || !!similarIds;
  const rows = await db.inspiration.findMany({
    where,
    select: {
      id: true,
      title: true,
      isArchived: true,
      isAccepted: true,
      images: {
        where: { isMain: true },
        select: { thumbnailKey: true, storageKey: true, width: true, height: true, isAnimated: true },
        take: 1,
      },
      colorPalette: isColorSearch ? { select: { hex: true } } : false,
    },
    orderBy,
    skip: inMemory ? 0 : offset,
    take: inMemory ? 500 : limit + 1,
  });

  let page = rows;
  let hasMore = false;
  if (inMemory) {
    let sorted = rows;
    if (isColorSearch) {
      const target = `#${colorHex}`;
      sorted = rows
        .map((r) => {
          const palette = (r as { colorPalette?: { hex: string }[] }).colorPalette ?? [];
          const minDist = palette.length ? Math.min(...palette.map((c) => colorDistance(target, c.hex))) : 999;
          return { ...r, _colorDistance: minDist };
        })
        .filter((r) => r._colorDistance <= COLOR_THRESHOLD)
        .sort((a, b) => a._colorDistance - b._colorDistance);
    } else if (similarIds) {
      const rank = new Map(similarIds.map((id, i) => [id, i]));
      sorted = [...rows].sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
    }
    page = sorted.slice(offset, offset + limit);
    hasMore = sorted.length > offset + limit;
  } else {
    hasMore = rows.length > limit;
    page = rows.slice(0, limit);
  }

  return NextResponse.json({
    items: page.map((r) => ({
      id: r.id,
      title: r.title,
      thumbnailKey: r.images[0]?.thumbnailKey ?? null,
      storageKey: r.images[0]?.storageKey ?? null,
      width: r.images[0]?.width ?? null,
      height: r.images[0]?.height ?? null,
      isAnimated: r.images[0]?.isAnimated ?? false,
      // Provenance hors bibliothèque, signalée par une pastille dans le panneau.
      etat: r.isArchived ? "archive" : !r.isAccepted ? "triage" : undefined,
    })),
    hasMore,
  });
}
