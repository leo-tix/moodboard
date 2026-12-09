// Arborescence des dossiers de planches — fonctions PURES partagées entre le
// client (explorateur façon Finder) et le serveur (routes /api/moodboard-folders).
//
// Toutes les remontées d'arbre sont protégées contre les cycles (ensemble des
// nœuds visités) : même si la base contenait un cycle (course entre deux
// déplacements concurrents), l'interface ne bouclerait jamais à l'infini.

export interface FolderNode {
  id: string;
  parentId: string | null;
}

/** Index parentId → enfants directs (clé "" = racine). */
export function childrenIndex<T extends FolderNode>(folders: readonly T[]): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const f of folders) {
    const k = f.parentId ?? "";
    const arr = map.get(k);
    if (arr) arr.push(f);
    else map.set(k, [f]);
  }
  return map;
}

/**
 * Chemin racine → dossier (inclus). Un parent introuvable (supprimé, ou dossier
 * d'un autre compte) coupe le chemin : le dossier est alors traité comme racine.
 */
export function folderPath<T extends FolderNode>(folders: readonly T[], id: string | null): T[] {
  if (!id) return [];
  const byId = new Map(folders.map((f) => [f.id, f]));
  const path: T[] = [];
  const seen = new Set<string>();
  let cur = byId.get(id);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    path.unshift(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return path;
}

/** Ensemble des descendants (strictement) d'un dossier. */
export function descendantIds(folders: readonly FolderNode[], id: string): Set<string> {
  const idx = childrenIndex(folders);
  const out = new Set<string>();
  const stack = [id];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const c of idx.get(cur) ?? []) {
      if (out.has(c.id) || c.id === id) continue;
      out.add(c.id);
      stack.push(c.id);
    }
  }
  return out;
}

/**
 * Vrai si déplacer `folderId` dans `targetId` créerait un cycle : la cible est
 * le dossier lui-même ou l'un de ses descendants. `targetId` null (racine) est
 * toujours valide.
 */
export function wouldCreateCycle(folders: readonly FolderNode[], folderId: string, targetId: string | null): boolean {
  if (targetId === null) return false;
  if (targetId === folderId) return true;
  // Remonter depuis la cible : si on croise folderId, la cible est dedans.
  const byId = new Map(folders.map((f) => [f.id, f]));
  const seen = new Set<string>();
  let cur = byId.get(targetId);
  while (cur && !seen.has(cur.id)) {
    if (cur.id === folderId) return true;
    seen.add(cur.id);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return false;
}

/** Ensemble des dossiers interdits comme cible quand on déplace `movingFolderIds`. */
export function forbiddenTargets(folders: readonly FolderNode[], movingFolderIds: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const id of movingFolderIds) {
    out.add(id);
    for (const d of descendantIds(folders, id)) out.add(d);
  }
  return out;
}
