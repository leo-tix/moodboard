const R2_PUBLIC_URL = process.env.NEXT_PUBLIC_R2_PUBLIC_URL ?? "";

// Une clé DÉJÀ absolue est rendue telle quelle.
//
// Hors ligne, un fichier n'a pas encore de clé R2 : il vit en blob dans
// IndexedDB et s'affiche via une URL d'objet (`blob:…`). Ce passe-plat permet
// au carnet hors ligne de réutiliser EXACTEMENT les mêmes composants de tuile
// qu'en ligne — même grille, même rendu — au lieu d'une seconde interface qui
// divergerait (demande utilisateur 2026-08-06 : « l'interface du carnet doit
// être exactement la même hors ligne qu'en ligne »).
function estAbsolue(cle: string): boolean {
  return cle.startsWith("blob:") || cle.startsWith("data:") || cle.startsWith("http");
}

export function getImageUrl(storageKey: string): string {
  return estAbsolue(storageKey) ? storageKey : `${R2_PUBLIC_URL}/${storageKey}`;
}

export function getThumbnailUrl(thumbnailKey: string): string {
  return estAbsolue(thumbnailKey) ? thumbnailKey : `${R2_PUBLIC_URL}/${thumbnailKey}`;
}

// Même construction d'URL publique R2 que getImageUrl — alias dédié pour la
// lisibilité des call-sites audio (VisitAudio.storageKey), pas une nouvelle logique.
export function getAudioUrl(storageKey: string): string {
  return estAbsolue(storageKey) ? storageKey : `${R2_PUBLIC_URL}/${storageKey}`;
}

// Variante STRICTE de getImageUrl pour les clés venant de données éditables par
// des tiers (canvasData d'une planche partagée/co-éditée) : n'accepte qu'une clé
// R2 relative (cf. isSafeStorageKey) et renvoie null sinon — l'appelant affiche
// alors un placeholder au lieu de charger une URL arbitraire (pistage, contenu
// tiers). getImageUrl garde son passe-plat blob:/data:/http pour le hors-ligne.
const SAFE_KEY_RE = /^[\w\-./]+$/;

export function getSafeImageUrl(key: string | null | undefined): string | null {
  if (typeof key !== "string" || key.length === 0 || key.length > 512) return null;
  if (key.startsWith("/") || key.includes("..") || key.includes("//") || !SAFE_KEY_RE.test(key)) return null;
  return `${R2_PUBLIC_URL}/${key}`;
}
