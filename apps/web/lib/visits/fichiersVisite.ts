import { db } from "@/lib/db";
import { supprimerObjets, supprimerOriginaux } from "@/lib/storage/nettoyage";

// Fichiers R2 qui n'appartiennent QU'À une visite : mémos, photos des modules
// (cartels, billets, croquis, palettes), couverture importée, photos d'origine
// des textes lus. Les images des inspirations n'en font pas partie : elles
// survivent à la visite (SetNull).

export interface FichiersVisites { cles: string[]; notes: string[] }

/** À relever AVANT la suppression (le cascade efface les lignes)… */
export async function releverFichiersVisites(visitIds: string[]): Promise<FichiersVisites> {
  const where = { visitId: { in: visitIds } };
  const photos = { where, select: { storageKey: true, thumbnailKey: true } } as const;
  const [audio, cartels, tickets, sketches, palettes, notes, visites] = await Promise.all([
    db.visitAudio.findMany({ where, select: { storageKey: true } }),
    db.visitCartel.findMany(photos),
    db.visitTicket.findMany(photos),
    db.visitSketch.findMany(photos),
    db.visitPalette.findMany({ where, select: { sourceKey: true } }),
    db.visitNote.findMany({ where: { ...where, id: { startsWith: "cap_" } }, select: { id: true } }),
    db.visit.findMany({ where: { id: { in: visitIds }, coverKey: { not: null } }, select: { coverKey: true } }),
  ]);
  const cles = new Set<string>();
  const ajouter = (k: string | null) => { if (k) cles.add(k); };
  audio.forEach((a) => ajouter(a.storageKey));
  for (const r of [...cartels, ...tickets, ...sketches]) { ajouter(r.storageKey); ajouter(r.thumbnailKey); }
  palettes.forEach((p) => ajouter(p.sourceKey));

  // Couverture importée (POST /cover) : n'appartient à aucune inspiration, sa
  // seule référence est la visite. On ne la purge QUE si aucune image de la
  // bibliothèque ne pointe dessus (une couverture choisie parmi les photos de
  // la visite reste la propriété de son inspiration). Sa vignette suit le
  // format du pipeline (images/<uuid>.webp → thumbs/<uuid>.webp).
  for (const { coverKey } of visites) {
    if (!coverKey || cles.has(coverKey)) continue;
    if (await db.image.findFirst({ where: { storageKey: coverKey }, select: { id: true } })) continue;
    cles.add(coverKey);
    const m = /^images\/([A-Za-z0-9-]+)\.webp$/.exec(coverKey);
    if (m) cles.add(`thumbs/${m[1]}.webp`);
  }
  return { cles: [...cles], notes: notes.map((n) => n.id) };
}

/** …et à supprimer APRÈS : si la suppression en base échoue, la visite garde
 *  ses fichiers. Best effort, ne lève jamais. */
export async function supprimerFichiersVisites(f: FichiersVisites): Promise<number> {
  await Promise.all([supprimerObjets(f.cles), supprimerOriginaux(f.notes)]);
  return f.cles.length + f.notes.length;
}
