import { NextResponse, after } from "next/server";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { lireCacheIa, recalculerIa, signatureIa, type PayloadIa } from "@/lib/moodboard/cloudIaCache";

// GET /api/library/cloud — TOUTE la bibliothèque, en charge utile minimale.
//
// À la différence de /api/library/strip (paginé, filtré, destiné au panneau
// latéral), cette route sert la bibliothèque ENTIÈRE d'un coup : le nuage 3D
// place les images les unes par rapport aux autres, donc une vue partielle
// donnerait une disposition fausse qui sauterait à chaque chargement.
//
// La charge est donc volontairement maigre — pas de description, pas d'EXIF :
// de quoi positionner, afficher une vignette et insérer dans une planche.
const PLAFOND = 2000;

// Le recalcul de la disposition IA (≈ 1 s pour 1 000 images) peut tourner
// après la réponse, via after().
export const maxDuration = 60;

export interface CloudImage {
  id: string;              // inspirationId
  k: string;               // thumbnailKey
  s: string;               // storageKey (insertion dans la planche)
  t: string;               // titre
  w: number | null;
  h: number | null;
  y: number | null;        // année
  c: string | null;        // catégorie (1re, ordre déterministe)
  g: string[];             // tags (slugs)
  col: string[];           // palette (jusqu'à 5)
  a: boolean;              // animée (GIF/WebP animé)
  /** Pourcentages de la palette, parallèles à `col`. */
  cp?: number[];
  /** Mois d'import (createdAt, UTC) : "2026-05". */
  cr?: string;
  /** Planches où l'image est posée, la plus récemment modifiée d'abord (absent = aucune). */
  pl?: string[];
  /** Position du mode IA [x, y, z, groupe] ; null = pas encore analysée / pas encore placée. */
  ia?: [number, number, number, number] | null;
  /** 3 meilleures suggestions de l'analyse IA (libellés), pour nommer les groupes du mode IA. */
  sg?: string[];
}

/** Top 3 des suggestions IA (aiSuggestedTags : [{ label, z, … }]), par z décroissant. */
function suggestions(json: unknown): string[] | undefined {
  if (!Array.isArray(json)) return undefined;
  const l = json
    .filter((x): x is { label: string; z?: number } => !!x && typeof x === "object" && typeof (x as { label?: unknown }).label === "string")
    .sort((a, b) => (b.z ?? 0) - (a.z ?? 0))
    .slice(0, 3)
    .map((x) => x.label.toLowerCase());
  return l.length ? l : undefined;
}

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const userId = session.user.id;

  const [rows, planches, signature, cache] = await Promise.all([
    db.inspiration.findMany({
      where: {
        userId,
        isArchived: false,
        images: { some: {} },      // une image sans fichier n'a rien à montrer
      },
      select: {
        id: true,
        title: true,
        year: true,
        createdAt: true,
        aiSuggestedTags: true,
        images: {
          orderBy: [{ isMain: "desc" }, { order: "asc" }],
          take: 1,
          select: { thumbnailKey: true, storageKey: true, width: true, height: true, isAnimated: true },
        },
        // Ordre explicite : sans lui, la « 1re » catégorie dépend du plan
        // d'exécution et une image peut changer d'amas d'une ouverture à l'autre.
        categories: {
          take: 1,
          orderBy: [{ category: { order: "asc" } }, { categoryId: "asc" }],
          select: { category: { select: { name: true } } },
        },
        tags: { select: { tag: { select: { slug: true } } } },
        // Toute la palette avec ses pourcentages : la teinte est pondérée côté
        // client (la dominante seule est presque toujours le fond).
        colorPalette: { orderBy: { order: "asc" }, take: 5, select: { hex: true, percentage: true } },
      },
      orderBy: { createdAt: "desc" },
      take: PLAFOND,
    }),
    // Planches où chaque image est posée : lecture des seuls inspirationId du
    // JSON des planches, sans rapatrier canvasData.
    db.$queryRaw<{ id: string; title: string; updatedAt: Date; iid: string }[]>`
      SELECT m.id, m.title, m."updatedAt", e->>'inspirationId' AS iid
      FROM moodboards m
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(m."canvasData") = 'array' THEN m."canvasData" ELSE '[]'::jsonb END
      ) e
      WHERE m."userId" = ${userId} AND e->>'type' = 'image' AND e ? 'inspirationId'`,
    signatureIa(userId),
    lireCacheIa(userId),
  ]);

  // Disposition IA : le cache s'il est à jour. Absent → calcul immédiat (la
  // première ouverture doit montrer quelque chose). Périmé → on sert l'ancien
  // (les nouvelles images vont dans l'anneau « En attente d'analyse ») et on
  // recalcule après la réponse ; la prochaine ouverture sera à jour.
  let ia: PayloadIa | null = cache?.payload ?? null;
  if (!cache) {
    ia = await recalculerIa(userId, signature).catch((e) => {
      console.error("[cloud-ia] calcul impossible", e);
      return null;
    });
  } else if (cache.signature !== signature) {
    after(() => recalculerIa(userId, signature).catch((e) => console.error("[cloud-ia] recalcul impossible", e)));
  }

  // Noms de planches : un titre partagé par deux planches est suffixé, sinon
  // elles fusionneraient en un seul amas.
  const parPlanche = new Map<string, { title: string; updatedAt: number }>();
  for (const p of planches) parPlanche.set(p.id, { title: p.title, updatedAt: new Date(p.updatedAt).getTime() });
  const ordrePlanches = [...parPlanche.entries()].sort((a, b) => b[1].updatedAt - a[1].updatedAt || (a[0] < b[0] ? -1 : 1));
  const nomPlanche = new Map<string, string>();
  const vus = new Map<string, number>();
  for (const [id, { title }] of ordrePlanches) {
    const base = title.trim() || "Sans titre";
    const n = (vus.get(base) ?? 0) + 1;
    vus.set(base, n);
    nomPlanche.set(id, n === 1 ? base : `${base} (${n})`);
  }
  const rangPlanche = new Map(ordrePlanches.map(([id], i) => [id, i]));
  const plDe = new Map<string, Set<string>>();
  for (const p of planches) {
    const s = plDe.get(p.iid);
    if (s) s.add(p.id); else plDe.set(p.iid, new Set([p.id]));
  }

  const images: CloudImage[] = rows
    .filter((r) => r.images[0]?.thumbnailKey)
    .map((r) => {
      const img: CloudImage = {
        id: r.id,
        k: r.images[0].thumbnailKey!,
        s: r.images[0].storageKey,
        t: r.title,
        w: r.images[0].width,
        h: r.images[0].height,
        y: r.year,
        c: r.categories[0]?.category.name ?? null,
        g: r.tags.map((t) => t.tag.slug),
        col: r.colorPalette.map((c) => c.hex),
        a: r.images[0].isAnimated,
        cp: r.colorPalette.map((c) => Math.round(c.percentage * 1000) / 1000),
        cr: r.createdAt.toISOString().slice(0, 7),
        ia: ia?.p[r.id] ?? null,
      };
      const sg = suggestions(r.aiSuggestedTags);
      if (sg) img.sg = sg;
      const pl = plDe.get(r.id);
      if (pl) img.pl = [...pl].sort((a, b) => rangPlanche.get(a)! - rangPlanche.get(b)!).map((id) => nomPlanche.get(id)!);
      return img;
    });

  return NextResponse.json({ images, tronque: rows.length >= PLAFOND });
}
