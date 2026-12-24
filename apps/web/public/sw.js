const CACHE = 'mb-v14';
// Fichiers de l'OCR embarqué (cf. scripts/copier-ocr.mjs). Version identique à
// lib/capture/ocr.ts — la construction échoue sinon.
const OCR_VERSION = '7.0.0-1';
// Cache À PART, durable : ~6,7 Mo qu'on ne veut ni re-télécharger à chaque
// déploiement (CACHE change de nom), ni voir évincés par le taillage. Sans eux,
// plus de lecture des cartels dans un musée sans réseau.
const CACHE_OCR = `mb-ocr-${OCR_VERSION}`;
const SHARE_DB = 'moodboard-share';
// Coquille hors ligne : page entièrement rendue côté client, servie en repli
// quand une navigation échoue faute de réseau (cf. docs/carnet-hors-ligne.md).
const OFFLINE_URL = '/hors-ligne';

// ── Aiguillage des liens partagés ────────────────────────────────────────────
// Miroir de app/api/share/route.ts (repli quand le SW n'est pas actif) : les
// deux doivent rester alignés.

// Les applis Android (Instagram, YouTube, TikTok…) mettent le lien dans
// `text` (« Regarde cette vidéo https://youtu.be/…?si=… »), parfois dans
// `title`, rarement dans `url` : première URL http(s) trouvée dans l'ordre.
function extractUrl(...fields) {
  for (const f of fields) {
    const m = (f || '').match(/https?:\/\/[^\s<>"']+/i);
    // Ponctuation finale collée au lien dans une phrase (« …?si=abc). »).
    if (m) return m[0].replace(/[),.;!?»]+$/, '');
  }
  return '';
}

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^(www|m)\./, '');
  } catch {
    return '';
  }
}

// Route interne pour un lien de réseau social connu, sinon null. On compare
// l'HÔTE (et non une sous-chaîne de l'URL) : youtu.be, m.youtube.com,
// /shorts/, liens instagram ?igsh=…, liens courts TikTok vm./vt.
function routeSharedLink(url) {
  const host = hostOf(url);
  const enc = encodeURIComponent(url);
  if (host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com')) {
    return `/import/youtube?url=${enc}`;
  }
  // Réels / vidéos Instagram et TikTok : yt-dlp (gif-worker) sait les lire.
  // /p/ exclu : le plus souvent une PHOTO (partage Instagram le plus courant),
  // que yt-dlp ne sait pas récupérer → page d'explication ci-dessous.
  if (host === 'instagram.com' && /^\/(reel|reels|tv)\//i.test(new URL(url).pathname)) {
    return `/import/video-link?url=${enc}`;
  }
  if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) {
    return `/import/video-link?url=${enc}`;
  }
  // Autre lien Instagram (profil, story…) : rien d'importable automatiquement.
  if (host === 'instagram.com') return '/share/instagram';
  if (/(^|\.)pinterest\.[a-z.]{2,6}$/.test(host) || host === 'pin.it') {
    return `/share/social?url=${enc}`;
  }
  return null;
}

// HEIC/HEIF (galeries iPhone, certains Android) : le serveur ne sait pas les
// décoder — on prévient au lieu d'échouer en silence.
function isHeicFile(f) {
  return /^image\/hei[cf]/i.test(f.type || '') || /\.hei[cf]$/i.test(f.name || '');
}

function openShareDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('batches', { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function storeShareBatch(id, files, title) {
  const db = await openShareDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction('batches', 'readwrite');
    tx.objectStore('batches').put({ id, files, title, createdAt: Date.now() });
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

// Intercept the OS share POST before it hits the network — a share of
// several photos can exceed Vercel's 4.5MB serverless payload limit.
// Instead: stash the files locally and let the client upload them one
// by one against a per-file endpoint.
async function handleShareTarget(request) {
  const formData = await request.formData();
  const sharedTitle = (formData.get('title') || '').trim();
  const sharedText = (formData.get('text') || '').trim();
  // Instagram/YouTube/TikTok "Share to" sends the link as plain text
  // (ACTION_SEND), not the structured 'url' param — see extractUrl.
  const sharedUrl = extractUrl(formData.get('url') || '', sharedText, sharedTitle);
  const allFiles = formData.getAll('image').filter((f) => f && f.size > 0);
  const files = allFiles.filter((f) => !isHeicFile(f));

  if (allFiles.length > 0 && files.length === 0) {
    return Response.redirect('/share/instagram?reason=heic', 303);
  }

  if (files.length > 0) {
    const id = crypto.randomUUID();
    await storeShareBatch(id, files, sharedTitle);
    return Response.redirect(`/share/upload?id=${id}`, 303);
  }

  if (sharedUrl) {
    const target = routeSharedLink(sharedUrl);
    if (target) return Response.redirect(target, 303);

    // Autre page web : presque jamais un lien d'image directe. On passe la
    // page comme source ET comme « image » : /api/import/direct détecte le
    // HTML et retombe sur l'og:image de la page (le SW ne peut pas la lire
    // lui-même sans CORS).
    const params = new URLSearchParams({ imageUrl: sharedUrl, sourceUrl: sharedUrl });
    if (sharedTitle) params.set('title', sharedTitle);
    return Response.redirect(`/import/bookmarklet?${params}`, 303);
  }

  return Response.redirect('/upload', 303);
}

// `/` (start_url du manifeste) est une REDIRECTION 307 vers /library. Or
// `cache.put()` refuse une réponse redirigée : `cache.add('/')` échouait donc
// silencieusement, et l'ouverture à froid de la PWA hors ligne ne trouvait
// rien en cache. On enregistre la coquille SOUS LES DEUX CLÉS : le lancement
// hors réseau tombe alors directement dessus, sans dépendre du repli.
// Le cache ne sert qu'en cas d'échec réseau (stratégie réseau d'abord), donc
// `/` continue de rediriger normalement en ligne.
// URL SYNTHÉTIQUE listant les ressources de la coquille. Stockée dans le cache
// lui-même : le worker peut être arrêté à tout moment, une variable de module
// ne survivrait pas.
const MANIFESTE_URL = '/__coquille-manifeste';

async function lireManifeste(c) {
  try {
    const r = await c.match(MANIFESTE_URL);
    if (!r) return [];
    const d = await r.json();
    return Array.isArray(d.urls) ? d.urls : [];
  } catch { return []; }
}

async function ajouterAuManifeste(c, urls) {
  const deja = await lireManifeste(c);
  const fusion = [...new Set([...deja, ...urls])].slice(0, 400);
  await c.put(MANIFESTE_URL, new Response(JSON.stringify({ urls: fusion }), {
    headers: { 'content-type': 'application/json' },
  }));
}

// Le cache courant d'abord : tant qu'un ancien est gardé en secours (voir
// purgerAnciens), `caches.match` rendrait SA version, plus vieille.
async function chercher(request) {
  const c = await caches.open(CACHE);
  return (await c.match(request)) || caches.match(request);
}

async function precache() {
  const c = await caches.open(CACHE);
  try {
    const shell = await fetch(OFFLINE_URL, { cache: 'reload' });
    if (!shell.ok) return;
    const html = await shell.clone().text();

    // LES FICHIERS DE LA COQUILLE, MIS EN CACHE ICI ET MAINTENANT.
    //
    // Mettre en cache le seul HTML ne suffit pas : sa feuille de style et ses
    // bundles sont des requêtes distinctes. On comptait sur un préchauffage
    // opportuniste (iframe) pour les capturer à l'exécution — mais après un
    // déploiement les noms de fichiers changent, et le HTML tout juste mis en
    // cache pointait alors vers des fichiers absents : page servie SANS style
    // ni JavaScript, donc inerte (constaté sur mobile le 2026-08-06).
    //
    // On extrait donc les URL du document et on les met en cache dès
    // l'installation — c'est-à-dire exactement au moment où un nouveau
    // déploiement prend effet. Déterministe, sans dépendre d'une visite.
    const urls = new Set();
    const re = /(?:href|src)="(\/_next\/[^"]+)"/g;
    let m;
    while ((m = re.exec(html))) urls.add(m[1].replace(/&amp;/g, '&'));

    // Échecs unitaires tolérés : une ressource manquante ne doit pas empêcher
    // l'installation du worker ni annuler la mise en cache des autres.
    const faits = await Promise.allSettled([...urls].map((u) => c.add(u)));
    // Coquille incomplète (réseau coupé au milieu) alors qu'une ancienne,
    // entière, est encore là : garder l'ancienne. La nouvelle se complétera au
    // prochain préchauffage.
    if (faits.some((f) => f.status === 'rejected') && await caches.match(OFFLINE_URL)) return;
    // Inscrites au manifeste : le taillage ne doit JAMAIS les évincer.
    await ajouterAuManifeste(c, [...urls]);

    await c.put(OFFLINE_URL, shell.clone());
    await c.put('/', shell.clone());
  } catch (e) {
    // Hors ligne à l'installation : on n'empêche pas le worker de s'installer.
  }
}

self.addEventListener('install', (e) => {
  e.waitUntil(precache().then(() => self.skipWaiting()));
});

// PLAFOND DU CACHE D'ASSETS.
//
// Ce cache ne contient que du DÉRIVÉ : documents HTML, JS, CSS, polices. Tout
// est re-téléchargeable — le purger ne coûte qu'un rechargement, jamais une
// donnée. Il peut donc être taillé librement, à l'inverse d'IndexedDB qui
// détient les captures non encore confirmées et n'est jamais purgé
// automatiquement (cf. lib/offline/localVisits.ts).
//
// Sans plafond il grossissait indéfiniment entre deux changements de version :
// chaque page visitée et chaque bundle d'un déploiement s'y accumulaient.
const MAX_ENTREES = 120;
// Jamais évincées : ce sont elles qui font tenir le mode hors ligne.
const ESSENTIELLES = ['/', OFFLINE_URL];

let tailleEnAttente = null;
function planifierTaillage() {
  if (tailleEnAttente) return;
  // Débounce : une rafale de mises en cache (chargement d'une page) ne
  // déclenche qu'un seul passage.
  tailleEnAttente = setTimeout(() => { tailleEnAttente = null; purgerAnciens().then(taillerCache).catch(() => {}); }, 10000);
}

async function taillerCache() {
  const c = await caches.open(CACHE);
  const cles = await c.keys();
  if (cles.length <= MAX_ENTREES) return;

  // LES FICHIERS DE LA COQUILLE SONT INTOUCHABLES.
  //
  // Ne protéger que les deux documents HTML était une erreur de conception :
  // les assets précachés sont les entrées les PLUS ANCIENNES du cache, donc
  // les PREMIÈRES évincées dès qu'on dépasse le plafond en naviguant. On
  // jetait exactement ce qui fait tenir le mode hors ligne, tout en gardant
  // les pages visitées ensuite — d'où une coquille servie sans style ni
  // JavaScript (constaté sur mobile le 2026-08-06).
  const coquille = new Set(await lireManifeste(c));
  const estEssentielle = (req) => {
    const u = new URL(req.url);
    return ESSENTIELLES.includes(u.pathname)
      || u.pathname === MANIFESTE_URL
      || coquille.has(u.pathname + u.search)
      || coquille.has(u.pathname);
  };
  // `keys()` respecte l'ordre d'insertion : on retire les plus anciennes.
  const evinçables = cles.filter((r) => !estEssentielle(r));
  const trop = cles.length - MAX_ENTREES;
  await Promise.all(evinçables.slice(0, trop).map((r) => c.delete(r)));
}

// ── OCR embarqué ─────────────────────────────────────────────────────────────

// Une seule variante du moteur par appareil : mêmes tests que varianteMoteur()
// dans lib/capture/ocr.ts.
function fichiersOcr() {
  const ok = (o) => WebAssembly.validate(new Uint8Array(o));
  let moteur = 'tesseract-core-lstm';
  if (ok([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 15, 1, 13, 0, 65, 1, 253, 15, 65, 2, 253, 15, 253, 128, 2, 11])) moteur = 'tesseract-core-relaxedsimd-lstm';
  else if (ok([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11])) moteur = 'tesseract-core-simd-lstm';
  return ['worker.min.js', `${moteur}.js`, `${moteur}.wasm`, 'fra.traineddata.gz', 'eng.traineddata.gz']
    .map((f) => `/ocr/${OCR_VERSION}/${f}`);
}

// Un fichier déjà en vol n'est pas demandé deux fois (préchauffage du SW et
// démarrage du moteur arrivent ensemble).
const ocrEnVol = new Map();

async function chargerOcr(chemin) {
  const c = await caches.open(CACHE_OCR);
  const deja = await c.match(chemin);
  if (deja) return deja;
  let p = ocrEnVol.get(chemin);
  if (!p) {
    p = fetch(chemin).then(async (res) => {
      // Jamais une redirection ni une page d'erreur : elles resteraient là.
      if (res.status === 200 && !res.redirected && !(res.headers.get('content-type') || '').includes('text/html')) {
        // `await` : le quota plein ne doit pas empêcher de servir la réponse.
        await c.put(chemin, res.clone()).catch(() => {});
      }
      return res;
    }).finally(() => ocrEnVol.delete(chemin));
    ocrEnVol.set(chemin, p);
  }
  return (await p).clone();
}

async function precacheOcr() {
  const c = await caches.open(CACHE_OCR);
  // L'un après l'autre : sur un réseau faible, mieux vaut un fichier complet
  // que cinq inachevés. Ce qui manque sera repris au prochain passage.
  for (const f of fichiersOcr()) {
    if (!(await c.match(f))) {
      const r = await chargerOcr(f);
      if (r.status !== 200) return;
    }
  }
  // L'ancienne version n'est jetée qu'une fois la nouvelle COMPLÈTE.
  const noms = await caches.keys();
  await Promise.all(noms.filter((n) => n.startsWith('mb-ocr-') && n !== CACHE_OCR).map((n) => caches.delete(n)));
}

// Un ancien cache n'est jeté que lorsque la nouvelle coquille est là : installée
// sans réseau, la mise à jour laissait sinon l'app sans rien à montrer hors
// ligne.
async function purgerAnciens() {
  const noms = (await caches.keys()).filter((n) => n !== CACHE && !n.startsWith('mb-ocr-'));
  if (noms.length === 0 || !(await (await caches.open(CACHE)).match(OFFLINE_URL))) return;
  await Promise.all(noms.map((n) => caches.delete(n)));
}

// Purge les anciennes VERSIONS de cache (documents périmés, place occupée pour
// rien) puis ramène la version courante sous son plafond.
self.addEventListener('activate', (e) => {
  e.waitUntil(
    purgerAnciens()
      .then(() => taillerCache())
      .then(() => clients.claim())
  );
});

// La page hors ligne nous dit ce qu'elle a RÉELLEMENT chargé pour s'afficher.
// L'extraction des URL depuis le HTML ne voyait que les attributs href/src :
// Next charge une partie de ses bundles dynamiquement, par des URL construites
// à l'exécution. Ils manquaient donc au cache, et la page s'affichait stylée
// mais SANS hydratation — inerte (constaté sur mobile le 2026-08-06).
self.addEventListener('message', (e) => {
  const data = e.data;
  // Envoyé par preparerOcr() à l'ouverture de l'appareil photo.
  if (data && data.type === 'precache-ocr') {
    e.waitUntil(precacheOcr().catch(() => {}));
    return;
  }
  if (!data || data.type !== 'cache-urls' || !Array.isArray(data.urls)) return;
  e.waitUntil(
    caches.open(CACHE).then(async (c) => {
      const urls = data.urls.slice(0, 200);
      await Promise.allSettled(urls.map((u) => c.add(u)));
      // Ce sont les bundles dont la page a BESOIN pour s'hydrater : ils
      // rejoignent la coquille protégée, sinon ils repartiraient au taillage.
      await ajouterAuManifeste(c, urls.map((u) => {
        try { return new URL(u, self.location.origin).pathname; } catch { return u; }
      }));
      await purgerAnciens();
    },
    ),
  );
});

// ── Navigation ───────────────────────────────────────────────────────────────
//
// Réseau d'abord, puis repli en cascade. Auparavant on retombait sur
// `caches.match(request)` seul : une page jamais visitée n'était pas en cache,
// la promesse résolvait `undefined`, et le navigateur affichait sa propre page
// d'erreur (cf. docs/carnet-hors-ligne.md §1a).

// Le wifi d'un musée accepte volontiers la connexion sans jamais répondre :
// passé ce délai, on affiche ce qu'on a au lieu d'un écran blanc sans fin.
const DELAI_NAVIGATION_MS = 6000;

// Page d'UNE visite. La coquille y lit location.pathname et rouvre la copie
// locale, à jour des captures faites hors ligne ; la page HTML en cache, elle,
// est une photographie périmée où ces captures n'apparaîtraient pas.
const estVisite = (pathname) => /^\/visites\/(?!carte(?:\/|$))[^/]+\/?$/.test(pathname);

async function repliNavigation(request, url) {
  if (!estVisite(url.pathname)) {
    const exact = await chercher(request);
    if (exact) return exact;
  }
  const shell = await chercher(OFFLINE_URL);
  if (shell) return shell;
  // Coquille absente : une page périmée vaut encore mieux que rien.
  const exact = await chercher(request);
  if (exact) return exact;
  // Dernier filet : jamais la page d'erreur du navigateur.
  return new Response(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>Hors ligne</title>'
    + '<body style="margin:0;display:grid;place-items:center;height:100vh;background:#0a0a0a;color:#e5e5e5;'
    + 'font-family:system-ui,sans-serif;text-align:center;padding:24px">'
    + '<div><p style="font-size:15px">Pas de connexion.</p>'
    + '<p style="font-size:13px;opacity:.6">Rouvre l\'application une fois le réseau revenu.</p></div>',
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
  );
}

function attendre(e, request) {
  const reseau = fetch(request).then((res) => {
    // `res.redirected` : `cache.put()` REFUSE une réponse redirigée et lève une
    // TypeError. Sans ce garde-fou, chaque passage sur `/` (307 vers /library)
    // produisait un rejet non traité, et la page n'était jamais mise en cache.
    if (res.ok && !res.redirected) {
      const clone = res.clone();
      e.waitUntil(caches.open(CACHE).then((c) => c.put(request, clone)).then(planifierTaillage).catch(() => {}));
    }
    return res;
  });
  // Une réponse arrivée APRÈS le délai sert quand même : elle est mise en cache.
  e.waitUntil(reseau.catch(() => {}));
  let minuterie;
  const delai = new Promise((_, ko) => { minuterie = setTimeout(() => ko(new Error('delai')), DELAI_NAVIGATION_MS); });
  return Promise.race([reseau, delai]).finally(() => clearTimeout(minuterie));
}

const naviguer = (e, request, url) => attendre(e, request).catch(() => repliNavigation(request, url));

const naviguerRsc = (e, request, url) => attendre(e, request).catch(async () =>
  (!estVisite(url.pathname) && await chercher(request)) || Response.error());

self.addEventListener('fetch', (e) => {
  const { request } = e;
  const url = new URL(request.url);

  if (url.origin !== location.origin) return;

  if (request.method === 'POST' && url.pathname === '/api/share') {
    e.respondWith(handleShareTarget(request));
    return;
  }

  if (request.method !== 'GET') return;

  // Sonde du réseau (lib/offline/useServerReachable.ts) : chaque adresse est
  // unique, une copie de chacune remplissait le cache.
  if (request.cache === 'no-store' || url.searchParams.has('ping')) return;

  // Don't cache API routes — always network
  if (url.pathname.startsWith('/api/')) {
    e.respondWith(fetch(request));
    return;
  }

  // OCR embarqué : fichiers versionnés, donc immuables → cache d'abord. Une
  // autre version que la courante (page restée ouverte pendant un déploiement)
  // passe par le réseau ou par l'ancien cache s'il est encore là.
  if (url.pathname.startsWith('/ocr/')) {
    e.respondWith(url.pathname.startsWith(`/ocr/${OCR_VERSION}/`)
      ? chargerOcr(url.pathname)
      : caches.match(request).then((r) => r || fetch(request)));
    return;
  }

  if (request.mode === 'navigate') {
    e.respondWith(naviguer(e, request, url));
    return;
  }

  // Changement de page DANS l'app : Next demande la page en RSC (fetch, pas
  // navigation). Échec ou réseau muet → on répond en erreur, Next bascule alors
  // sur une vraie navigation, et `naviguer` prend le relais (coquille ou cache).
  if (request.headers.get('RSC') === '1' && !request.headers.get('Next-Router-Prefetch')) {
    e.respondWith(naviguerRsc(e, request, url));
    return;
  }

  // Ressources (JS, CSS, images…) : réseau d'abord, cache en repli.
  e.respondWith(
    fetch(request)
      .then((res) => {
        if (res.ok && !res.redirected) {
          const clone = res.clone();
          caches.open(CACHE).then((c) => c.put(request, clone)).then(planifierTaillage).catch(() => {});
        }
        return res;
      })
      .catch(() => chercher(request))
  );
});
