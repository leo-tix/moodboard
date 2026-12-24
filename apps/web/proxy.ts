import { auth } from "@/auth";

// Next.js 16 : "middleware" est renommé "proxy"
export default auth;

export const config = {
  // share/<token> (public moodboard viewer, e.g. /share/4938d918-…) must stay
  // unauthenticated — only the PWA share-target pages (upload/social/done/
  // instagram) under the same /share/ prefix require a session.
  // carnet/<token> (public visit journal viewer, Phase 5) is likewise public.
  // hors-ligne : coquille PWA servie en repli de navigation par le service
  // worker. Elle DOIT rester hors authentification — sinon le proxy la redirige
  // vers /login, le worker met cette redirection en cache, et l'application
  // devient inutilisable sans réseau (le contraire du but recherché).
  // Elle ne rend aucune donnée serveur : tout vient du stockage local.
  // api/moodboards/<id>/comments : commentaires d'un invité venu par le lien
  // public — il n'a pas de session, le proxy le renverrait vers /login. La
  // route fait elle-même son contrôle (jeton de partage valide, non expiré, et
  // commentaires ouverts) et appelle `auth()` de son côté pour reconnaître un
  // membre connecté.
  // extension-version.json : interrogé par l'extension Chrome SANS session
  // (background.js, checkForUpdate) — redirigé vers /login, l'alerte de mise
  // à jour ne se déclenchait jamais. Fichier statique sans donnée sensible.
  // ocr/ : moteur et modèles de lecture de texte (fichiers statiques publics).
  // Le service worker les met en cache : une redirection vers /login, prise au
  // moment où la session expire, y resterait et casserait l'OCR hors ligne.
  matcher: [
    "/((?!api/auth|api/share|api/import|api/moodboards/[^/]+/comments|login|hors-ligne|_next/static|_next/image|favicon\\.ico|manifest\\.json|extension-version\\.json|sw\\.js|ocr\\/|icon|carnet\\/[^\\/]+|share\\/(?!(?:upload|social|done|instagram)(?:\\/|$))[^\\/]+).*)",
  ],
};
