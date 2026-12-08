'use strict';

// ── Ré-injection propre ──────────────────────────────────────────────────────
// Recharger l'extension (icône ↻ dans chrome://extensions, fréquent en dev)
// réinjecte content.js dans tous les onglets déjà ouverts, mais Chrome ne tue
// jamais l'ancienne instance : elle continue d'écouter `mouseover` et crée
// SON PROPRE bouton flottant au survol — d'où plusieurs "Sauvegarder"
// superposés (capture d'écran remontée par l'utilisateur, 2026-10-29), un
// par génération encore vivante sur la page. On neutralise toute instance
// précédente AVANT de poser nos propres écouteurs : un AbortController
// partagé sur `window` sert de relais entre générations — la nouvelle
// injection l'annule (coupe tous les écouteurs document-level de l'ancienne),
// retire le DOM orphelin, puis publie son propre contrôleur pour la suivante.
if (window.__mbClipperAbort) {
  try { window.__mbClipperAbort.abort(); } catch { /* déjà invalidé */ }
}
document.querySelectorAll('[data-mb]').forEach((el) => el.remove());
const mbAbort = new AbortController();
window.__mbClipperAbort = mbAbort;
const mbSignal = mbAbort.signal;

// ── State ─────────────────────────────────────────────────────────────────────
let wrap = null;          // outer container (button + dropdown)
let dropdown = null;      // moodboard picker
let currentImg = null;
let hideTimer = null;
let moodboards = [];      // cached list
// Posé UNIQUEMENT après une réponse réussie : avant, il passait à true dès
// l'envoi de la requête, et un seul échec (service worker endormi, réseau)
// laissait la liste vide jusqu'au rechargement de la page.
let moodboardsLoaded = false;
let moodboardsLoading = false;
let moodboardsError = false;

// ── Messagerie robuste vers le service worker ─────────────────────────────────
// Après une mise à jour / un rechargement de l'extension, le content script
// des onglets déjà ouverts survit mais son contexte est « invalidé » :
// chrome.runtime.sendMessage lève alors une exception (ou renvoie
// lastError) et le callback n'est JAMAIS appelé — le bouton restait bloqué
// sur le spinner, typiquement sur YouTube/Instagram (onglets SPA jamais
// rechargés). `send` résout toujours, avec { ok:false, error } en cas de
// souci, et borne l'attente par un délai.
const INVALIDATED = 'invalidated';
const INVALIDATED_MSG = 'Extension mise à jour — recharge la page';

function send(msg, timeoutMs = 60000) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => finish({ ok: false, error: 'Délai dépassé' }), timeoutMs);

    // chrome.runtime.id disparaît quand le contexte est invalidé.
    if (!chrome.runtime?.id) { finish({ ok: false, error: INVALIDATED }); return; }
    try {
      chrome.runtime.sendMessage(msg, (resp) => {
        let err = null;
        try { err = chrome.runtime.lastError; } catch { err = { message: 'context invalidated' }; }
        if (err) {
          const invalid = /context invalidated|Receiving end does not exist/i.test(err.message || '');
          finish({ ok: false, error: invalid ? INVALIDATED : (err.message || 'Erreur') });
          return;
        }
        finish(resp);
      });
    } catch {
      finish({ ok: false, error: INVALIDATED });
    }
  });
}

function errorLabel(error) {
  if (error === INVALIDATED) return INVALIDATED_MSG;
  return error ? String(error).slice(0, 28) : 'Erreur';
}

// ── Video → GIF state ─────────────────────────────────────────────────────────
let videoBtn = null;
let currentVideo = null;
let videoHideTimer = null;

// ── DOM helpers ───────────────────────────────────────────────────────────────
const S = (el, styles) => Object.assign(el.style, styles);

// Feuille de style minimale — seule l'animation du spinner a besoin d'un
// @keyframes (les autres animations, pulse au clic et miniature qui s'envole,
// sont pilotées en JS via des transitions inline, dans le même esprit que le
// reste du fichier). Injectée une seule fois, avant tout usage.
function injectStyles() {
  if (document.getElementById('mb-style')) return;
  const style = document.createElement('style');
  style.id = 'mb-style';
  style.textContent = '@keyframes mb-spin { to { transform: rotate(360deg); } }';
  document.documentElement.appendChild(style);
}

// Petite pulsation d'appui — feedback tactile/visuel immédiat au clic, avant
// même la réponse réseau.
function pulse(el) {
  el.style.transition = 'transform 0.12s ease';
  el.style.transform = 'scale(0.92)';
  setTimeout(() => {
    el.style.transform = 'scale(1)';
    setTimeout(() => { el.style.transition = ''; }, 150);
  }, 100);
}

// Miniature qui s'envole vers le coin supérieur droit en rétrécissant —
// feedback visuel clair de CE QUI vient d'être capturé (pattern "ajouté au
// panier"), surtout utile pour une sauvegarde carousel/galerie où plusieurs
// images partent coup sur coup.
function flyThumbnail(imgEl) {
  if (!imgEl) return;
  const src = imgEl.currentSrc || imgEl.src;
  if (!src) return;
  const r = imgEl.getBoundingClientRect();
  if (r.width < 4 || r.height < 4) return;

  const clone = document.createElement('div');
  clone.setAttribute('data-mb', '1');
  S(clone, {
    position: 'fixed',
    zIndex: '2147483647',
    top: `${r.top}px`,
    left: `${r.left}px`,
    width: `${r.width}px`,
    height: `${r.height}px`,
    borderRadius: '8px',
    backgroundImage: `url("${src}")`,
    backgroundSize: 'cover',
    backgroundPosition: 'center',
    boxShadow: '0 6px 24px rgba(0,0,0,0.45)',
    pointerEvents: 'none',
    opacity: '1',
    transform: 'scale(1)',
    transition: 'top 0.55s cubic-bezier(0.2,0.8,0.2,1), left 0.55s cubic-bezier(0.2,0.8,0.2,1), width 0.55s cubic-bezier(0.2,0.8,0.2,1), height 0.55s cubic-bezier(0.2,0.8,0.2,1), opacity 0.5s ease 0.1s, transform 0.55s cubic-bezier(0.2,0.8,0.2,1)',
  });
  document.documentElement.appendChild(clone);

  requestAnimationFrame(() => {
    S(clone, {
      top: '14px',
      left: `${window.innerWidth - 46}px`,
      width: '32px',
      height: '32px',
      opacity: '0',
      transform: 'rotate(10deg)',
    });
  });

  setTimeout(() => clone.remove(), 700);
}

function makeWrap() {
  const w = document.createElement('div');
  w.setAttribute('data-mb', '1');
  S(w, {
    position: 'fixed',
    zIndex: '2147483647',
    display: 'none',
    alignItems: 'stretch',
    borderRadius: '6px',
    overflow: 'hidden',
    boxShadow: '0 2px 12px rgba(0,0,0,0.5)',
    border: '1px solid rgba(255,255,255,0.12)',
    fontFamily: 'system-ui,-apple-system,sans-serif',
    fontSize: '12px',
    fontWeight: '500',
    userSelect: 'none',
    pointerEvents: 'all',
  });

  // Main save button — icône spinner + libellé, pour pouvoir basculer entre
  // texte et animation de chargement sans reconstruire le bouton.
  const main = document.createElement('button');
  main.setAttribute('data-mb', '1');
  S(main, {
    background: 'rgba(10,10,10,0.88)',
    backdropFilter: 'blur(6px)',
    color: 'white',
    border: 'none',
    padding: '5px 10px',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    lineHeight: '1.4',
    transition: 'transform 0.12s ease',
  });

  const spin = document.createElement('span');
  spin.setAttribute('data-mb', '1');
  spin.setAttribute('data-mb-spin', '1');
  S(spin, {
    display: 'none',
    width: '10px',
    height: '10px',
    marginRight: '6px',
    verticalAlign: '-1px',
    border: '2px solid currentColor',
    borderTopColor: 'transparent',
    borderRadius: '50%',
    animation: 'mb-spin 0.6s linear infinite',
  });

  const label = document.createElement('span');
  label.setAttribute('data-mb', '1');
  label.setAttribute('data-mb-label', '1');
  label.textContent = 'Sauvegarder';

  main.appendChild(spin);
  main.appendChild(label);
  main.addEventListener('click', (e) => { e.stopPropagation(); pulse(main); doSave(null); });
  main.addEventListener('mouseenter', () => clearTimeout(hideTimer));
  main.addEventListener('mouseleave', onWrapLeave);

  // Dropdown arrow button
  const arrow = document.createElement('button');
  arrow.setAttribute('data-mb', '1');
  arrow.innerHTML = '&#9660;';
  S(arrow, {
    background: 'rgba(30,30,30,0.88)',
    backdropFilter: 'blur(6px)',
    color: 'rgba(255,255,255,0.7)',
    border: 'none',
    borderLeft: '1px solid rgba(255,255,255,0.1)',
    padding: '5px 7px',
    cursor: 'pointer',
    lineHeight: '1.4',
    fontSize: '9px',
  });
  arrow.addEventListener('click', (e) => { e.stopPropagation(); toggleDropdown(); });
  arrow.addEventListener('mouseenter', () => clearTimeout(hideTimer));
  arrow.addEventListener('mouseleave', onWrapLeave);

  w.appendChild(main);
  w.appendChild(arrow);
  document.documentElement.appendChild(w);
  return { wrap: w, main, arrow };
}

function makeDropdown() {
  const d = document.createElement('div');
  d.setAttribute('data-mb', '1');
  S(d, {
    position: 'fixed',
    zIndex: '2147483646',
    display: 'none',
    flexDirection: 'column',
    background: 'rgba(18,18,18,0.96)',
    backdropFilter: 'blur(8px)',
    border: '1px solid rgba(255,255,255,0.12)',
    borderRadius: '6px',
    boxShadow: '0 4px 16px rgba(0,0,0,0.6)',
    minWidth: '180px',
    maxHeight: '220px',
    overflowY: 'auto',
    fontFamily: 'system-ui,-apple-system,sans-serif',
    fontSize: '12px',
    pointerEvents: 'all',
  });
  d.addEventListener('mouseenter', () => clearTimeout(hideTimer));
  d.addEventListener('mouseleave', onWrapLeave);
  document.documentElement.appendChild(d);
  return d;
}

// ── Positioning ───────────────────────────────────────────────────────────────
function position(img) {
  const r = img.getBoundingClientRect();
  if (!wrap) {
    const els = makeWrap();
    wrap = els.wrap;
  }
  if (!dropdown) dropdown = makeDropdown();
  wrap.style.display = 'flex';
  dropdown.style.display = 'none';
  wrap.style.top  = `${r.top + 8}px`;
  wrap.style.left = `${r.right - 8}px`;
  wrap.style.transform = 'translateX(-100%)';
}

function positionDropdown() {
  if (!wrap || !dropdown) return;
  const wr = wrap.getBoundingClientRect();
  dropdown.style.top  = `${wr.bottom + 4}px`;
  dropdown.style.left = `${wr.left}px`;
}

// ── Moodboard dropdown ────────────────────────────────────────────────────────
function toggleDropdown() {
  if (!dropdown) return;
  const open = dropdown.style.display === 'flex';
  if (open) { dropdown.style.display = 'none'; return; }

  buildDropdown();
  positionDropdown();
  dropdown.style.display = 'flex';

  if (!moodboardsLoaded && !moodboardsLoading) loadMoodboards();
}

async function loadMoodboards() {
  moodboardsLoading = true;
  moodboardsError = false;
  buildDropdown();
  const resp = await send({ action: 'getMoodboards' }, 15000);
  moodboardsLoading = false;
  // Le service worker renvoie un tableau en cas de succès, { ok:false } sinon.
  if (Array.isArray(resp)) {
    moodboards = resp;
    moodboardsLoaded = true;
  } else {
    moodboardsError = resp?.error || 'Erreur';
  }
  buildDropdown();
}

const NEXT_SEL = 'button[aria-label*="Next" i], button[aria-label*="Suivant" i], button[aria-label*="Siguiente" i], button[aria-label*="Weiter" i], button[aria-label*="Avanti" i]';

// Returns { total: N|null, scope } if a carousel is detected, else null.
// `scope` = plus proche ancêtre de l'image qui contient un bouton « Suivant ».
// Avant, `document.querySelector(nextSel)` prenait le PREMIER bouton de la
// page : dans un fil Instagram, c'était souvent celui d'une autre publication
// — on capturait alors les images du mauvais post.
function detectCarousel(img) {
  let scope = null;
  let el = img.parentElement;
  for (let d = 0; d < 15; d++) {
    if (!el || ['BODY', 'HTML'].includes(el.tagName)) break;
    if (el.querySelector(NEXT_SEL)) { scope = el; break; }
    el = el.parentElement;
  }
  if (!scope) return null;

  el = img.parentElement;
  for (let d = 0; d < 12 && el && el !== scope.parentElement; d++) {
    const tabs = el.querySelectorAll('[role="tab"]');
    if (tabs.length > 1) return { total: tabs.length, scope };
    el = el.parentElement;
  }
  return { total: null, scope }; // carousel confirmed but count unknown
}

function buildDropdown() {
  if (!dropdown) return;
  dropdown.innerHTML = '';

  // ── Carousel section ──────────────────────────────────────────────────────
  if (currentImg) {
    const info = detectCarousel(currentImg);
    if (info) {
      const carHeader = document.createElement('div');
      S(carHeader, { padding: '6px 10px 4px', color: 'rgba(255,255,255,0.4)', fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.08em' });
      carHeader.textContent = 'Carousel';
      dropdown.appendChild(carHeader);

      const carItem = document.createElement('div');
      S(carItem, { padding: '7px 10px', color: 'white', cursor: 'pointer', transition: 'background 0.1s', fontSize: '12px' });
      carItem.textContent = info.total ? `Tout le carousel (${info.total} images)` : 'Tout le carousel';
      carItem.addEventListener('mouseenter', () => { carItem.style.background = 'rgba(255,255,255,0.08)'; });
      carItem.addEventListener('mouseleave', () => { carItem.style.background = ''; });
      carItem.addEventListener('click', (e) => {
        e.stopPropagation();
        dropdown.style.display = 'none';
        const imgRef = currentImg;
        const rc = imgRef.getBoundingClientRect();
        doSaveCarousel(info.total, (rc.left + rc.right) / 2, (rc.top + rc.bottom) / 2, info.scope);
      });
      dropdown.appendChild(carItem);

      const sep = document.createElement('div');
      S(sep, { height: '1px', background: 'rgba(255,255,255,0.08)', margin: '4px 0' });
      dropdown.appendChild(sep);
    }
  }

  // ── Moodboard section ─────────────────────────────────────────────────────
  const mbHeader = document.createElement('div');
  S(mbHeader, { padding: '6px 10px 4px', color: 'rgba(255,255,255,0.4)', fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.08em' });
  mbHeader.textContent = 'Ajouter à une planche';
  dropdown.appendChild(mbHeader);

  if (moodboards.length === 0) {
    const empty = document.createElement('div');
    S(empty, { padding: '8px 10px', color: 'rgba(255,255,255,0.4)', fontStyle: 'italic' });
    if (moodboardsError) {
      // Échec : on propose de réessayer au lieu d'afficher « Aucune planche ».
      empty.textContent = moodboardsError === INVALIDATED ? INVALIDATED_MSG : 'Erreur — cliquer pour réessayer';
      S(empty, { cursor: 'pointer', color: '#f87171' });
      empty.addEventListener('click', (e) => { e.stopPropagation(); loadMoodboards(); });
    } else {
      empty.textContent = moodboardsLoaded ? 'Aucune planche' : 'Chargement…';
    }
    dropdown.appendChild(empty);
    return;
  }

  moodboards.forEach((mb) => {
    const item = document.createElement('div');
    S(item, { padding: '7px 10px', color: 'white', cursor: 'pointer', transition: 'background 0.1s' });
    item.textContent = mb.title || 'Sans titre';
    item.addEventListener('mouseenter', () => { item.style.background = 'rgba(255,255,255,0.08)'; });
    item.addEventListener('mouseleave', () => { item.style.background = ''; });
    item.addEventListener('click', (e) => {
      e.stopPropagation();
      dropdown.style.display = 'none';
      doSave(mb.id);
    });
    dropdown.appendChild(item);
  });
}

// ── Save logic ────────────────────────────────────────────────────────────────
// Résout une URL relative contre la page (srcset relatif → « /img/a.jpg »
// était envoyé tel quel au serveur, qui ne pouvait pas le télécharger).
function absUrl(u) {
  try { return new URL(u, document.baseURI).href; } catch { return ''; }
}

// Découpe un srcset en candidats. Un simple split(',') cassait les URL qui
// contiennent des virgules (CDN type Cloudinary : « w_400,h_300,c_fill »).
// Séparateur retenu : une virgule suivie d'un espace, ou une virgule qui suit
// un descripteur (« 400w, » / « 2x, »).
function parseSrcset(srcset, widthHint) {
  return srcset
    .split(/,\s+|(?<=\s\d+(?:\.\d+)?[wxh]),\s*/)
    .map((part) => {
      const m = part.trim().match(/^(\S+)(?:\s+(\d+(?:\.\d+)?)([wxh]))?/);
      if (!m) return null;
      const url = m[1].replace(/,$/, '');
      const n = parseFloat(m[2] || '0');
      // Les densités (2x) sont ramenées à une largeur approximative pour
      // pouvoir comparer avec les descripteurs en w.
      const w = m[3] === 'x' ? n * widthHint : n;
      return { url, w };
    })
    .filter((c) => c && c.url);
}

// Miniatures YouTube (i.ytimg.com) : on vise maxresdefault ; le serveur
// (import/direct) retombe sur sd/hqdefault si elle n'existe pas.
function upgradeYtThumb(u) {
  return u.replace(/^https?:\/\/i\d?\.ytimg\.com\/vi(?:_webp)?\/([\w-]+)\/[\w-]+\.(jpg|webp)(\?.*)?$/i, 'https://i.ytimg.com/vi/$1/maxresdefault.jpg');
}

function bestUrl(img) {
  let url = '';
  if (img.srcset) {
    const parts = parseSrcset(img.srcset, img.width || img.naturalWidth || 1000);
    parts.sort((a, b) => b.w - a.w);
    if (parts[0]) url = absUrl(parts[0].url);
  }
  // currentSrc couvre aussi <picture><source srcset> que img.srcset ignore.
  if (!url) url = img.currentSrc || absUrl(img.getAttribute('src') || '') || img.src;
  return upgradeYtThumb(url);
}

// ── Metadata extraction ───────────────────────────────────────────────────────

function findCard(img) {
  const vpArea = window.innerWidth * window.innerHeight;
  let el = img.parentElement;
  for (let i = 0; i < 10; i++) {
    if (!el || ['BODY', 'HTML', 'MAIN', 'HEADER', 'FOOTER', 'NAV'].includes(el.tagName)) break;
    const r = el.getBoundingClientRect();
    if (r.width * r.height < vpArea * 0.55 && el.querySelector('h1,h2,h3,h4,h5,h6')) return el;
    el = el.parentElement;
  }
  return null;
}

// ── Site-specific: eyecannndy.com ─────────────────────────────────────────────

// Returns true if the element is inside a navigation/header zone
function inNav(el) {
  return !!el.closest('nav, header, [class*="nav" i], [class*="menu" i], [class*="header" i], [id*="nav" i]');
}

// Deduplicate doubled text inserted by icon spans: "FEATUREDFEATURED" → "FEATURED"
function dedupeText(t) {
  if (t.length % 2 !== 0) return t;
  const half = t.slice(0, t.length / 2);
  return half === t.slice(t.length / 2) ? half : t;
}

function extractEyecandyMeta(img) {
  const r = { title: '', author: '', description: '', tags: [], year: '' };
  const seen = new Set();
  const META_ROW = /^(technique|director|dop|cinematographer|editor|colorist|production design|composer|production|camera|original source)\s*[-–:]/i;
  const SKIP_LABEL = new Set(['original source', 'source']);
  const SKIP_VALUE = new Set(['link', 'here', 'source', 'click here']);
  const PILL_SEL = [
    '[class*="tag"i]', '[class*="pill"i]', '[class*="badge"i]',
    '[class*="keyword"i]', 'a[href*="/technique/"]', 'a[href*="/tag/"]',
    'a[href*="/keyword/"]', 'a[href*="/mood/"]',
  ].join(', ');

  // Scope: card containing the hovered image (listing page) OR main/body (detail page)
  const card = findCard(img);
  const scope = card || document.querySelector('main') || document.body;

  // ① Title: heading inside card → page-level heading → img.alt
  let titleEl = card ? card.querySelector('h1,h2,h3,h4,h5,h6') : null;
  if (!titleEl) {
    for (const h of document.querySelectorAll('h1,h2,h3')) {
      if (inNav(h)) continue;
      const txt = h.textContent.trim();
      if (txt.length >= 3) { titleEl = h; break; }
    }
  }
  if (titleEl) {
    const full = titleEl.textContent.trim();
    const ym = full.match(/\((\d{4})\)/);
    if (ym) r.year = ym[1];
    r.title = full.replace(/\s*\(\d{4}\)\s*/, '').trim();
  } else if (img.alt && img.alt.length > 3) {
    r.title = img.alt.trim().replace(/\s*\(\d{4}\)\s*/, '').trim();
    const ym = img.alt.match(/\((\d{4})\)/);
    if (ym) r.year = ym[1];
  }

  // ② Description: first long paragraph in scope, not a metadata row
  for (const p of scope.querySelectorAll('p')) {
    if (inNav(p)) continue;
    const t = p.textContent.trim();
    if (t.length > 60 && !META_ROW.test(t)) { r.description = t.slice(0, 500); break; }
  }

  // ③ Metadata rows scoped to card (listing) or page (detail)
  for (const el of scope.querySelectorAll('p, div, li')) {
    if (inNav(el) || el.children.length > 20) continue;
    const raw = el.textContent.trim();
    const m = raw.match(/^(Technique|Director|DOP|Cinematographer|Editor|Colorist|Production Design|Composer|Production|Camera|Original Source)\s*[-–:]\s*/i);
    if (!m) continue;
    const label = m[1].toLowerCase();
    if (SKIP_LABEL.has(label)) continue;
    const links = Array.from(el.querySelectorAll('a')).map(a => a.textContent.trim()).filter(Boolean);
    const values = (links.length ? links : raw.replace(m[0], '').split(',').map(s => s.trim()))
      .filter(v => v && !SKIP_VALUE.has(v.toLowerCase()));
    if (label === 'director') {
      r.author = values.join(', ');
    } else {
      for (const v of values) {
        const key = v.toUpperCase();
        if (!seen.has(key)) { seen.add(key); r.tags.push(v); }
      }
    }
  }

  // ④ Tag pills scoped to card (listing) or page (detail)
  for (const el of scope.querySelectorAll(PILL_SEL)) {
    if (inNav(el)) continue;
    let t = dedupeText(el.textContent.trim());
    if (!t || t.length > 40 || SKIP_VALUE.has(t.toLowerCase())) continue;
    const key = t.toUpperCase();
    if (!seen.has(key)) { seen.add(key); r.tags.push(t); }
  }

  r.tags = [...new Set(r.tags)].slice(0, 25);
  return r;
}

// Site-specific dispatcher — receives img for card-scoped extraction
const SITE_EXTRACTORS = {
  'eyecannndy.com': extractEyecandyMeta,
  'eyecandy.com':   extractEyecandyMeta,
};

function extractMetadata(img) {
  try {
    const host = location.hostname.replace(/^www\./, '');

    // Site-specific extractor (bypasses generic logic)
    if (SITE_EXTRACTORS[host]) {
      return SITE_EXTRACTORS[host](img);
    }

    const meta = { title: '', author: '', description: '', tags: [], year: '' };

    // 1. JSON-LD structured data
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        let d = JSON.parse(script.textContent);
        if (Array.isArray(d)) d = d[0];
        if (d?.['@graph']) d = d['@graph'][0];
        if (!d) continue;
        meta.title       = meta.title       || String(d.name || d.headline || '');
        meta.author      = meta.author      || String(d.author?.name || d.creator?.name || '');
        meta.description = meta.description || String(d.description || '');
        if (!meta.year && d.datePublished) {
          const y = String(d.datePublished).match(/(\d{4})/);
          if (y) meta.year = y[1];
        }
        const kw = d.keywords;
        if (kw) {
          const list = typeof kw === 'string' ? kw.split(',') : Array.isArray(kw) ? kw : [];
          meta.tags.push(...list.map(k => String(k).trim()).filter(Boolean));
        }
      } catch {}
    }

    // 2. Nearest card/article containing this image
    const card = findCard(img);
    if (card) {
      if (!meta.title) {
        const h = card.querySelector('h1,h2,h3,h4,h5,h6');
        if (h) meta.title = h.textContent.trim();
      }
      if (!meta.description) {
        const p = card.querySelector('p');
        if (p) meta.description = p.textContent.trim().slice(0, 400);
      }
      if (!meta.author) {
        const a = card.querySelector('[rel="author"],[class*="author"],[class*="byline"],[data-author]');
        if (a) meta.author = a.textContent.trim();
      }
      for (const a of card.querySelectorAll('a[href]')) {
        const href = a.getAttribute('href') || '';
        if (/\/(tag|category|technique|style|type|topic|genre|medium|theme)\//i.test(href)) {
          const t = a.textContent.trim();
          if (t && !meta.tags.includes(t)) meta.tags.push(t);
        }
      }
    }

    // 3. Page h1 fallback for title (detail pages where the image isn't inside a card)
    if (!meta.title) {
      const h1 = document.querySelector('h1');
      if (h1) meta.title = h1.textContent.trim();
    }

    // 4. Year from title "(YYYY)"
    if (!meta.year && meta.title) {
      const ym = meta.title.match(/\((\d{4})\)/);
      if (ym) meta.year = ym[1];
    }

    // 5. URL path segments → auto-tags
    const skipWords = new Set(['www','com','html','index','post','article','page','blog','news','en','fr','de','es','it','p','s','r']);
    const existing = new Set(meta.tags.map(t => String(t).toLowerCase()));
    const pathTags = location.pathname.split('/').filter(Boolean)
      .filter(p => !/^\d+$/.test(p) && p.length < 40)
      .map(p => p.replace(/-/g, ' '))
      .filter(t => !skipWords.has(t.toLowerCase()) && !existing.has(t.toLowerCase()))
      .slice(0, 3);
    meta.tags.push(...pathTags);

    // 6. Instagram-specific author
    if (!meta.author && location.hostname.includes('instagram.com')) {
      const a = document.querySelector('header a[href*="/"]');
      if (a) meta.author = a.textContent.trim();
    }

    // 7. Open Graph / meta fallbacks
    if (!meta.title)
      meta.title = document.querySelector('meta[property="og:title"]')?.getAttribute('content')
        || document.querySelector('meta[name="twitter:title"]')?.getAttribute('content')
        || document.title || '';
    if (!meta.description)
      meta.description = document.querySelector('meta[property="og:description"]')?.getAttribute('content')
        || document.querySelector('meta[name="description"]')?.getAttribute('content') || '';
    if (!meta.author)
      meta.author = document.querySelector('meta[name="author"]')?.getAttribute('content')
        || document.querySelector('meta[property="article:author"]')?.getAttribute('content') || '';

    meta.title       = String(meta.title).slice(0, 200).trim();
    meta.description = String(meta.description).slice(0, 500).trim();
    meta.tags        = [...new Set(meta.tags.map(t => String(t).trim()).filter(Boolean))].slice(0, 20);

    return meta;
  } catch {
    return { title: document.title || '', author: '', description: '', tags: [], year: '' };
  }
}

function doSave(moodboardId) {
  if (!currentImg) return;
  const imageUrl = bestUrl(currentImg);
  if (!imageUrl || imageUrl.startsWith('data:')) {
    showFeedback('⚠ Non supporté', '#fb923c');
    return;
  }

  const capturedImg = currentImg; // la souris peut avoir quitté l'image avant la réponse réseau
  showLoading('…');
  const meta = extractMetadata(currentImg);

  // 90 s : le serveur peut prendre jusqu'à 60 s (maxDuration) + l'ajout à la planche.
  send({
    action: 'save',
    imageUrl,
    sourceUrl: location.href,
    moodboardId: moodboardId || null,
    ...meta,
  }, 90000).then((resp) => {
    if (resp?.ok && resp.boardError) {
      // Image bien sauvegardée mais PAS ajoutée à la planche : on le dit,
      // au lieu d'un « ✓ Dans la planche » trompeur.
      showFeedback('✓ Sauvé · planche ✕', '#fb923c');
      flyThumbnail(capturedImg);
      scheduleHide(3500);
    } else if (resp?.ok) {
      showFeedback(moodboardId ? '✓ Dans la planche' : '✓ Sauvegardé', '#4ade80');
      flyThumbnail(capturedImg);
      scheduleHide(2200);
    } else if (resp?.error === 'no_token') {
      showFeedback('⚠ Token manquant', '#fb923c');
    } else {
      showFeedback(`✕ ${errorLabel(resp?.error)}`, '#f87171');
    }
  });
}

// Bascule libellé + couleur + spinner du bouton principal. `spinning` garde
// le spinner visible tant qu'un état terminal (succès/erreur) ne vient pas
// le remplacer — pas de minuteur de retour en arrière pour un état transitoire.
function setMain(text, color, spinning) {
  if (!wrap) return;
  const btn = wrap.querySelector('button:first-child');
  const label = wrap.querySelector('[data-mb-label]');
  const spin = wrap.querySelector('[data-mb-spin]');
  if (btn) btn.style.color = color;
  if (label) label.textContent = text;
  if (spin) spin.style.display = spinning ? 'inline-block' : 'none';
}

function showLoading(text) {
  setMain(text, 'rgba(255,255,255,0.5)', true);
}

function showFeedback(text, color) {
  setMain(text, color, false);
  setTimeout(() => setMain('Sauvegarder', 'white', false), 2200);
}

function showStatus(text) {
  showLoading(text);
}

// Image actuellement affichée au centre du carousel.
function imgAtPoint(cx, cy) {
  return document.elementsFromPoint(cx, cy).find((el) => el.tagName === 'IMG') || null;
}

async function doSaveCarousel(total, cx, cy, scope) {
  const urls = [];
  const seen = new Set();
  const limit = total || 20;
  let prevUrl = '';

  for (let i = 0; i < limit; i++) {
    showStatus(`Récup. ${i + 1}/${total || '?'}…`);

    let img = null;
    if (i > 0) {
      // Bouton « Suivant » cherché DANS le carousel survolé (re-cherché à
      // chaque tour : les sites le recréent souvent, et il disparaît sur la
      // dernière diapo).
      const btn = scope && scope.isConnected ? scope.querySelector(NEXT_SEL) : null;
      if (!btn) break;
      btn.click();
      // Attente active (≤ 2 s) que l'image affichée change, au lieu d'un
      // délai fixe de 550 ms : trop court sur connexion lente (même image
      // capturée deux fois → arrêt prématuré), inutilement long sinon.
      const deadline = Date.now() + 2000;
      for (;;) {
        await new Promise((res) => setTimeout(res, 100));
        img = imgAtPoint(cx, cy);
        if (img && img.complete && bestUrl(img) !== prevUrl) break;
        if (Date.now() > deadline) break;
      }
    } else {
      img = imgAtPoint(cx, cy);
    }
    if (!img) break;

    const url = bestUrl(img);
    if (seen.has(url)) break; // looped back to first slide / plus de changement
    seen.add(url);
    urls.push(url);
    prevUrl = url;
  }

  if (urls.length === 0) { showFeedback('✕ Aucune image', '#f87171'); return; }

  showStatus(`Envoi ${urls.length}…`);

  const meta = extractMetadata(currentImg || document.querySelector('img'));

  // Envois séquentiels côté service worker : délai proportionnel au nombre d'images.
  send({
    action: 'saveMany',
    imageUrls: urls,
    sourceUrl: location.href,
    ...meta,
  }, 30000 + urls.length * 65000).then((resp) => {
    if (resp?.ok) {
      const n = resp.saved;
      showFeedback(`✓ ${n}/${urls.length} sauvegardée${n > 1 ? 's' : ''}`, n === urls.length ? '#4ade80' : '#fb923c');
      scheduleHide(3500);
    } else if (resp?.error === 'no_token') {
      showFeedback('⚠ Token manquant', '#fb923c');
    } else {
      showFeedback(`✕ ${errorLabel(resp?.error)}`, '#f87171');
    }
  });
}

// ── Hide logic ────────────────────────────────────────────────────────────────
function scheduleHide(delay = 280) {
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    // Cancel if cursor is still over any part of our UI
    if (document.querySelector('[data-mb]:hover')) return;
    if (wrap) wrap.style.display = 'none';
    if (dropdown) dropdown.style.display = 'none';
    currentImg = null;
  }, delay);
}

function onWrapLeave() { scheduleHide(); }

// ── Video → GIF ───────────────────────────────────────────────────────────────
// Pas de téléchargement/trim/conversion dans l'extension : on s'appuie sur le
// pipeline GIF déjà existant côté web (VideoLinkImportClient → apps/gif-worker,
// yt-dlp + ffmpeg) en ouvrant simplement /import/video-link pré-rempli avec
// l'URL de la vidéo survolée, dans un nouvel onglet (session déjà ouverte là-bas,
// pas besoin du jeton de l'extension). Évite de dupliquer tout ce pipeline
// (téléchargement serveur, choix du passage à convertir, limites de poids/durée)
// dans le content script.
const DEFAULT_APP_URL_CT = 'https://moodboard.leotix.fr';

function makeVideoBtn() {
  const btn = document.createElement('button');
  btn.setAttribute('data-mb', '1');
  S(btn, {
    position: 'fixed',
    zIndex: '2147483647',
    display: 'none',
    background: 'rgba(10,10,10,0.88)',
    backdropFilter: 'blur(6px)',
    color: 'white',
    border: '1px solid rgba(255,255,255,0.12)',
    borderRadius: '6px',
    padding: '5px 10px',
    cursor: 'pointer',
    fontFamily: 'system-ui,-apple-system,sans-serif',
    fontSize: '12px',
    fontWeight: '500',
    whiteSpace: 'nowrap',
    boxShadow: '0 2px 12px rgba(0,0,0,0.5)',
    transition: 'transform 0.12s ease',
  });
  btn.textContent = '▸ GIF';
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    pulse(btn);
    doSaveVideoGif();
  });
  btn.addEventListener('mouseenter', () => clearTimeout(videoHideTimer));
  btn.addEventListener('mouseleave', () => scheduleVideoHide());
  document.documentElement.appendChild(btn);
  return btn;
}

function positionVideoBtn(video) {
  const r = video.getBoundingClientRect();
  if (!videoBtn) videoBtn = makeVideoBtn();
  videoBtn.style.display = 'block';
  videoBtn.style.top = `${r.top + 8}px`;
  videoBtn.style.left = `${r.right - 8}px`;
  videoBtn.style.transform = 'translateX(-100%)';
}

// currentSrc résout les <source> enfants / la piste active ; src direct en repli.
function bestVideoUrl(video) {
  if (video.currentSrc) return video.currentSrc;
  if (video.src) return video.src;
  const source = video.querySelector('source[src]');
  return source ? source.src : '';
}

// URL de la PUBLICATION qui contient la vidéo — c'est elle que yt-dlp
// (gif-worker) sait télécharger quand le <video> ne lit qu'un flux blob:.
const POST_LINK_SEL = 'a[href*="/reel/"], a[href*="/reels/"], a[href*="/p/"], a[href*="/tv/"], a[href*="/video/"], a[href*="/watch?v="], a[href*="/shorts/"]';
const POST_PATH_RE = /\/(reel|reels|p|tv)\/[\w-]+|\/video\/\d+|\/watch\b|\/shorts\/[\w-]+/;

function findPostUrl(video) {
  // 1. Page de la publication elle-même (réel ouvert, vidéo TikTok, /watch) :
  //    prioritaire — sinon on attrapait le lien d'une recommandation voisine.
  if (POST_PATH_RE.test(location.pathname + location.search)) return location.href;
  // 2. Lien englobant (vignette d'un fil, aperçu au survol YouTube).
  const closest = video.closest(POST_LINK_SEL);
  if (closest) return closest.href;
  // 3. Ancêtres proches — on s'arrête dès qu'un ancêtre contient PLUSIEURS
  //    publications distinctes : au-delà, on sortirait du post survolé.
  let el = video.parentElement;
  for (let d = 0; d < 10 && el && el !== document.body; d++) {
    const links = new Set(Array.from(el.querySelectorAll(POST_LINK_SEL), (a) => a.href.split('?')[0]));
    if (links.size > 1) break;
    if (links.size === 1) return el.querySelector(POST_LINK_SEL).href;
    el = el.parentElement;
  }
  return '';
}

function flashVideoBtn(text) {
  if (!videoBtn) return;
  videoBtn.textContent = text;
  setTimeout(() => { if (videoBtn) videoBtn.textContent = '▸ GIF'; }, 2200);
}

function doSaveVideoGif() {
  if (!currentVideo || !videoBtn) return;
  let src = bestVideoUrl(currentVideo);
  // blob:/data: = flux généré côté client (MSE/HLS — YouTube, Instagram,
  // TikTok le font tous) : injoignable depuis le serveur. On envoie à la
  // place l'URL de la publication, que l'import vidéo sait résoudre.
  if (!src || src.startsWith('blob:') || src.startsWith('data:')) {
    src = findPostUrl(currentVideo);
    if (!src) { flashVideoBtn('⚠ Non supporté'); return; }
  }
  // Contexte invalidé (extension mise à jour) : chrome.storage lève.
  if (!chrome.runtime?.id) { flashVideoBtn(INVALIDATED_MSG); return; }
  try {
    chrome.storage.local.get(['appUrl'], (r) => {
      const appUrl = ((r && r.appUrl) || DEFAULT_APP_URL_CT).replace(/\/$/, '');
      // /import/video-link gère aussi YouTube (choix d'un passage → GIF),
      // pas seulement Instagram/TikTok.
      window.open(`${appUrl}/import/video-link?url=${encodeURIComponent(src)}`, '_blank');
    });
  } catch {
    flashVideoBtn(INVALIDATED_MSG);
    return;
  }
  flashVideoBtn('↗ Ouvert');
}

function scheduleVideoHide(delay = 280) {
  clearTimeout(videoHideTimer);
  videoHideTimer = setTimeout(() => {
    if (document.querySelector('[data-mb]:hover')) return;
    if (videoBtn) videoBtn.style.display = 'none';
    currentVideo = null;
  }, delay);
}

// ── Activation ────────────────────────────────────────────────────────────────
// Le site peut être désactivé depuis le popup (liste `disabledSites`) : dans ce
// cas on n'attache aucun écouteur, plutôt que de les attacher puis les ignorer.
function initListeners() {
  document.addEventListener('mouseover', (e) => {
    if (e.target.closest('[data-mb]')) return;

    // Direct hit on an <img>
    let img = e.target.closest('img');
    let video = e.target.closest('video');

    // Fallback: overlay div covering the image/video (Instagram carousel et
    // réels, Pinterest, TikTok…) — `closest` ne voit pas sous un calque.
    if (!img && !video) {
      const els = document.elementsFromPoint(e.clientX, e.clientY);
      const iImg = els.findIndex((el) => el.tagName === 'IMG');
      const iVid = els.findIndex((el) => el.tagName === 'VIDEO');
      // Le plus haut dans la pile gagne : sur un réel, l'affiche (<img>) peut
      // traîner SOUS la vidéo en lecture.
      if (iVid !== -1 && (iImg === -1 || iVid < iImg)) video = els[iVid];
      else if (iImg !== -1) img = els[iImg];
    }

    if (img) {
      const r = img.getBoundingClientRect();
      if (r.width < 80 || r.height < 80) return;
      clearTimeout(hideTimer);
      currentImg = img;
      position(img);
      return;
    }

    // <video> hover → bouton GIF dédié (indépendant du système image/moodboard)
    if (!video) {
      // Vidéo détectée sous un calque : `mouseout` ne la voit jamais partir,
      // on masque donc le bouton dès qu'on survole autre chose.
      if (currentVideo) scheduleVideoHide();
      return;
    }
    const vr = video.getBoundingClientRect();
    if (vr.width < 120 || vr.height < 80) return;
    clearTimeout(videoHideTimer);
    currentVideo = video;
    positionVideoBtn(video);
  }, { passive: true, signal: mbSignal });

  document.addEventListener('mouseout', (e) => {
    if (e.target.closest('[data-mb]')) return;
    const rel = e.relatedTarget;

    const img = e.target.closest('img');
    if (img && img === currentImg) {
      if (rel && rel.closest('[data-mb]')) return;
      scheduleHide();
      return;
    }

    const video = e.target.closest('video');
    if (video && video === currentVideo) {
      if (rel && rel.closest('[data-mb]')) return;
      scheduleVideoHide();
    }
  }, { passive: true, signal: mbSignal });

  document.addEventListener('scroll', (e) => {
    // Ignore scroll events originating inside our own dropdown
    if (e.target instanceof Element && e.target.closest('[data-mb]')) return;
    if (wrap) wrap.style.display = 'none';
    if (dropdown) dropdown.style.display = 'none';
    currentImg = null;
    if (videoBtn) videoBtn.style.display = 'none';
    currentVideo = null;
  }, { passive: true, capture: true, signal: mbSignal });
}

chrome.storage.local.get(['disabledSites'], (r) => {
  const disabled = r.disabledSites || [];
  const host = location.hostname.replace(/^www\./, '');
  if (disabled.includes(host)) return;
  injectStyles();
  initListeners();
});
