'use strict';

const DEFAULT_APP_URL = 'https://moodboard.leotix.fr';

async function cfg() {
  return new Promise((resolve) => {
    chrome.storage.local.get(['appUrl', 'apiToken', 'moodboards', 'moodboardsAt'], resolve);
  });
}

// Fetch & cache moodboards list (TTL: 5 min)
// Renvoie null en cas d'échec (et non []) : le content script distingue ainsi
// « aucune planche » d'« erreur, réessayer » — un [] d'erreur était affiché
// côté page comme une liste vide définitive.
async function getMoodboards(appUrl, token) {
  const now = Date.now();
  const data = await cfg();
  if (data.moodboards && data.moodboardsAt && now - data.moodboardsAt < 5 * 60 * 1000) {
    return data.moodboards;
  }
  try {
    const res = await fetch(`${appUrl}/api/moodboards`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    // Échec réseau/serveur : la dernière liste connue (même périmée) vaut
    // mieux qu'une liste vide « Aucune planche ».
    if (!res.ok) return data.moodboards || null;
    const list = await res.json();
    const boards = list.map((b) => ({ id: b.id, title: b.title }));
    chrome.storage.local.set({ moodboards: boards, moodboardsAt: now });
    return boards;
  } catch {
    return data.moodboards || null;
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.action === 'save') {
    (async () => {
      const data = await cfg();
      const appUrl = (data.appUrl || DEFAULT_APP_URL).replace(/\/$/, '');
      const token  = data.apiToken || '';

      if (!token) {
        sendResponse({ ok: false, error: 'no_token' });
        return;
      }

      try {
        const res = await fetch(`${appUrl}/api/import/direct`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            imageUrl:     msg.imageUrl,
            sourceUrl:    msg.sourceUrl,
            title:        msg.title        || '',
            author:       msg.author       || '',
            description:  msg.description  || '',
            tags:         msg.tags         || [],
            year:         msg.year         || '',
          }),
        });

        let result;
        try { result = await res.json(); } catch { result = {}; }
        if (!res.ok || !result.inspirationId) {
          sendResponse({ ok: false, error: result.error || `HTTP ${res.status}` });
          return;
        }

        // If a moodboard target is specified, add the image to it.
        // Statut VÉRIFIÉ : avant, `.catch(() => {})` sans lecture de res.ok
        // affichait « ✓ Dans la planche » même quand l'ajout échouait. L'image
        // est bien sauvegardée (ok: true) ; boardError décrit l'échec d'ajout.
        let boardError = null;
        if (msg.moodboardId && result.inspirationId) {
          try {
            const boardRes = await fetch(`${appUrl}/api/moodboards/${msg.moodboardId}/items`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
              },
              body: JSON.stringify({
                inspirationId: result.inspirationId,
                storageKey:    result.storageKey,
                thumbnailKey:  result.thumbnailKey,
                width:         result.width  || 800,
                height:        result.height || 600,
                title:         result.title  || '',
              }),
            });
            if (!boardRes.ok) {
              let body = {};
              try { body = await boardRes.json(); } catch { /* empty */ }
              boardError = body.error || `HTTP ${boardRes.status}`;
            }
          } catch (e) {
            boardError = e.message || 'Erreur réseau';
          }
        }

        sendResponse({ ok: true, boardError });
      } catch (e) {
        sendResponse({ ok: false, error: e.message });
      }
    })();
    return true;
  }

  if (msg.action === 'saveMany') {
    (async () => {
      const data = await cfg();
      const appUrl = (data.appUrl || DEFAULT_APP_URL).replace(/\/$/, '');
      const token  = data.apiToken || '';
      if (!token) { sendResponse({ ok: false, error: 'no_token' }); return; }

      let saved = 0, failed = 0, lastError = '';
      for (const imageUrl of msg.imageUrls) {
        try {
          const res = await fetch(`${appUrl}/api/import/direct`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({
              imageUrl,
              sourceUrl:   msg.sourceUrl,
              title:       msg.title       || '',
              author:      msg.author      || '',
              description: msg.description || '',
              tags:        msg.tags        || [],
              year:        msg.year        || '',
            }),
          });
          let result = {};
          try { result = await res.json(); } catch { /* empty */ }
          if (res.ok && result.inspirationId) saved++;
          else { failed++; lastError = result.error || `HTTP ${res.status}`; }
        } catch (e) { failed++; lastError = e.message || 'Erreur réseau'; }
      }
      // error renseigné pour que la page affiche la vraie cause si tout échoue.
      sendResponse({ ok: saved > 0, saved, failed, error: saved > 0 ? undefined : lastError });
    })();
    return true;
  }

  if (msg.action === 'getMoodboards') {
    (async () => {
      const data = await cfg();
      const appUrl = (data.appUrl || DEFAULT_APP_URL).replace(/\/$/, '');
      const token  = data.apiToken || '';
      if (!token) { sendResponse({ ok: false, error: 'Token manquant' }); return; }
      const boards = await getMoodboards(appUrl, token);
      sendResponse(boards || { ok: false, error: 'Chargement impossible' });
    })();
    return true;
  }

  if (msg.action === 'syncInstagram') {
    syncInstagramCookies({ force: !!msg.force }).then(sendResponse);
    return true;
  }

  if (msg.action === 'setInstagramTarget') {
    setInstagramTarget().then(sendResponse);
    return true;
  }

  if (msg.action === 'clearInstagramTarget') {
    chrome.storage.local.set({ igTargetUserId: null, igTargetUsername: null, igSyncStatus: 'no_target' }, () => sendResponse({ ok: true }));
    return true;
  }

  if (msg.action === 'openInstagramForSwitch') {
    openInstagramForSwitch().then(() => sendResponse({ ok: true }));
    return true;
  }

  // Vérification à la demande (bouton "Vérifier" du popup) — ne bloque pas
  // sur l'alarme périodique de checkForUpdate.
  if (msg.action === 'checkUpdate') {
    checkForUpdate().then(() => {
      chrome.storage.local.get(['updateAvailable', 'latestVersion', 'updateNotes'], sendResponse);
    });
    return true;
  }
});

// ── Vérification de mise à jour ──────────────────────────────────────────────
// Une extension chargée en "mode développeur" (Load unpacked) n'est JAMAIS
// mise à jour automatiquement par Chrome, contrairement au Chrome Web Store —
// il n'existe aucune API permettant à une extension de remplacer ses propres
// fichiers sur disque. On réduit la friction plutôt que de prétendre
// l'éliminer : on interroge périodiquement un petit marqueur de version
// public (régénéré par scripts/zip-extension.ps1 à chaque publication), on
// pose un badge rouge sur l'icône dès qu'une version plus récente existe, et
// le popup propose alors un téléchargement en un clic du zip à jour.
const UPDATE_CHECK_ALARM = 'mb-check-update';
const UPDATE_CHECK_PERIOD_MIN = 240; // 4h

function parseVersion(v) {
  return String(v || '0').split('.').map((n) => parseInt(n, 10) || 0);
}

function isNewerVersion(remote, local) {
  const r = parseVersion(remote);
  const l = parseVersion(local);
  for (let i = 0; i < Math.max(r.length, l.length); i++) {
    const rv = r[i] || 0, lv = l[i] || 0;
    if (rv !== lv) return rv > lv;
  }
  return false;
}

async function checkForUpdate() {
  const data = await cfg();
  const appUrl = (data.appUrl || DEFAULT_APP_URL).replace(/\/$/, '');
  const localVersion = chrome.runtime.getManifest().version;

  try {
    const res = await fetch(`${appUrl}/extension-version.json`, { cache: 'no-store' });
    if (!res.ok) return;
    const info = await res.json();
    const available = !!info.version && isNewerVersion(info.version, localVersion);

    await chrome.storage.local.set({
      updateAvailable: available,
      latestVersion: info.version || null,
      updateNotes: info.notes || '',
    });

    if (available) {
      chrome.action.setBadgeText({ text: '●' });
      chrome.action.setBadgeBackgroundColor({ color: '#f87171' });
    } else {
      chrome.action.setBadgeText({ text: '' });
    }
  } catch {
    // Réseau indisponible, ou moodboard.leotix.fr injoignable — on retentera
    // à la prochaine alarme (4h), pas de bruit pour l'utilisateur.
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(UPDATE_CHECK_ALARM, { periodInMinutes: UPDATE_CHECK_PERIOD_MIN });
  checkForUpdate();
});
chrome.runtime.onStartup.addListener(() => {
  checkForUpdate();
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === UPDATE_CHECK_ALARM) checkForUpdate();
});

// ── Synchronisation des cookies Instagram ────────────────────────────────────
// Le worker VPS (yt-dlp) a besoin d'une session Instagram connectée pour
// importer les reels ; exportée à la main, elle expirait et l'import tombait
// en 401. L'extension relit donc la session instagram.com du navigateur et la
// dépose sur le serveur (/api/import/video-cookies, réservé à l'admin).
//
// VERROU DE COMPTE : seule la session d'un compte choisi explicitement dans le
// popup (« compte d'import », idéalement un compte secondaire) est envoyée —
// identifiée par le cookie ds_user_id. Tant que c'est un autre compte qui est
// actif dans Chrome (le compte principal), rien ne part : le serveur garde la
// dernière session du compte d'import.
// Envoi : dès que le compte d'import devient actif (bascule / connexion), et
// au moins une fois par jour tant qu'il l'est. Si la session serveur n'a pas
// été rafraîchie depuis IG_STALE_MS, une notification propose d'ouvrir
// Instagram pour basculer quelques secondes sur le compte d'import (la
// bascule elle-même ne peut pas être automatisée sans stocker le mot de passe).
const IG_SYNC_ALARM = 'mb-ig-cookie-sync';
const IG_SYNC_PERIOD_MIN = 180;             // vérification toutes les 3 h
const IG_SYNC_MAX_AGE_MS = 24 * 3600e3;     // renvoi forcé après 24 h
const IG_STALE_MS = 6 * 24 * 3600e3;        // rappel après 6 jours sans synchro
const IG_NOTIFY_EVERY_MS = 24 * 3600e3;     // au plus un rappel par jour
const IG_NOTIF_REFRESH = 'mb-ig-refresh';
const IG_NOTIF_DONE = 'mb-ig-done';
const IG_APP_ID = '936619743392459';        // en-tête X-IG-App-ID du site web Instagram

const igGet = (keys) => new Promise((r) => chrome.storage.local.get(keys, r));

function toNetscape(cookies) {
  const lines = ['# Netscape HTTP Cookie File', '# Synchronisé par Moodboard Clipper', ''];
  for (const c of cookies) {
    const domain = c.hostOnly ? c.domain : (c.domain.startsWith('.') ? c.domain : '.' + c.domain);
    lines.push([
      (c.httpOnly ? '#HttpOnly_' : '') + domain,
      c.hostOnly ? 'FALSE' : 'TRUE',
      c.path || '/',
      c.secure ? 'TRUE' : 'FALSE',
      String(Math.floor(c.expirationDate || 0)),
      c.name,
      c.value,
    ].join('\t'));
  }
  return lines.join('\n') + '\n';
}

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Compte actuellement connecté sur instagram.com dans ce profil Chrome. */
async function currentInstagramAccount() {
  const cookies = await chrome.cookies.getAll({ domain: 'instagram.com' });
  const session = cookies.find((c) => c.name === 'sessionid' && c.value);
  const uid = cookies.find((c) => c.name === 'ds_user_id' && c.value);
  return { cookies, userId: session && uid ? uid.value : null };
}

/** Nom d'utilisateur (best effort, pour l'affichage seulement). */
async function instagramUsername(userId) {
  try {
    const res = await fetch(`https://www.instagram.com/api/v1/users/${encodeURIComponent(userId)}/info/`, {
      headers: { 'X-IG-App-ID': IG_APP_ID },
      credentials: 'include',
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.user?.username || null;
  } catch {
    return null;
  }
}

let igSyncRunning = false;
async function syncInstagramCookies({ force = false } = {}) {
  if (igSyncRunning) return { ok: false, error: 'busy' };
  igSyncRunning = true;
  try {
    const data = await cfg();
    const token = data.apiToken || '';
    if (!token) return { ok: false, error: 'no_token' };
    const appUrl = (data.appUrl || DEFAULT_APP_URL).replace(/\/$/, '');
    const st = await igGet(['igTargetUserId', 'igSyncHash', 'igSyncAt', 'igSyncForbiddenAt', 'igAwaitingSwitch']);
    const now = Date.now();

    if (!st.igTargetUserId) {
      await chrome.storage.local.set({ igSyncStatus: 'no_target' });
      return { ok: false, error: 'no_target' };
    }
    const { cookies, userId } = await currentInstagramAccount();
    if (!userId) {
      await chrome.storage.local.set({ igSyncStatus: 'no_session' });
      return { ok: false, error: 'no_session' };
    }
    if (userId !== st.igTargetUserId) {
      // Autre compte actif (le principal) : on n'envoie JAMAIS sa session.
      await chrome.storage.local.set({ igSyncStatus: 'other_account' });
      return { ok: false, error: 'other_account' };
    }
    if (!force && st.igSyncForbiddenAt && now - st.igSyncForbiddenAt < IG_SYNC_MAX_AGE_MS) {
      return { ok: false, error: 'forbidden' };
    }
    // Empreinte sur les cookies d'identité seulement : les cookies de mesure
    // changent à chaque page, ils ne justifient pas un envoi.
    const identity = cookies
      .filter((c) => ['sessionid', 'ds_user_id', 'csrftoken'].includes(c.name))
      .map((c) => `${c.name}=${c.value}`).sort().join(';');
    const hash = await sha256(identity);
    if (!force && hash === st.igSyncHash && st.igSyncAt && now - st.igSyncAt < IG_SYNC_MAX_AGE_MS) {
      await chrome.storage.local.set({ igSyncStatus: 'ok' });
      return { ok: true, skipped: true };
    }

    const res = await fetch(`${appUrl}/api/import/video-cookies`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ platform: 'instagram', content: toNetscape(cookies) }),
    });
    if (res.status === 403) {
      await chrome.storage.local.set({ igSyncStatus: 'forbidden', igSyncForbiddenAt: now });
      return { ok: false, error: 'forbidden' };
    }
    if (!res.ok) {
      await chrome.storage.local.set({ igSyncStatus: `error_${res.status}` });
      return { ok: false, error: `HTTP ${res.status}` };
    }
    await chrome.storage.local.set({
      igSyncHash: hash, igSyncAt: now, igSyncStatus: 'ok', igSyncForbiddenAt: null, igAwaitingSwitch: false,
    });
    chrome.notifications.clear(IG_NOTIF_REFRESH);
    if (st.igAwaitingSwitch) {
      chrome.notifications.create(IG_NOTIF_DONE, {
        type: 'basic',
        iconUrl: 'icons/icon-128.png',
        title: 'Session Instagram rafraîchie',
        message: "L'import de reels est à jour. Tu peux revenir sur ton compte principal.",
      });
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message || 'Erreur réseau' };
  } finally {
    igSyncRunning = false;
  }
}

/** Choisit le compte actuellement connecté comme compte d'import. */
async function setInstagramTarget() {
  const { userId } = await currentInstagramAccount();
  if (!userId) return { ok: false, error: 'no_session' };
  const username = await instagramUsername(userId);
  await chrome.storage.local.set({
    igTargetUserId: userId, igTargetUsername: username, igSyncHash: null, igSyncAt: null,
  });
  const r = await syncInstagramCookies({ force: true });
  return { ...r, username };
}

/** Rappel si la session serveur n'a plus été rafraîchie depuis longtemps. */
async function maybeNotifyStale() {
  const st = await igGet(['apiToken', 'igTargetUserId', 'igTargetUsername', 'igSyncAt', 'igNotifiedAt', 'igSyncStatus']);
  if (!st.apiToken || !st.igTargetUserId || st.igSyncStatus === 'forbidden') return;
  const now = Date.now();
  if (st.igSyncAt && now - st.igSyncAt < IG_STALE_MS) return;
  if (st.igNotifiedAt && now - st.igNotifiedAt < IG_NOTIFY_EVERY_MS) return;
  await chrome.storage.local.set({ igNotifiedAt: now });
  const who = st.igTargetUsername ? `@${st.igTargetUsername}` : "ton compte d'import";
  chrome.notifications.create(IG_NOTIF_REFRESH, {
    type: 'basic',
    iconUrl: 'icons/icon-128.png',
    title: 'Import Instagram : session à rafraîchir',
    message: `Bascule quelques secondes sur ${who} dans Instagram — la session est envoyée automatiquement.`,
    buttons: [{ title: 'Ouvrir Instagram' }],
    requireInteraction: true,
  });
}

async function openInstagramForSwitch() {
  await chrome.storage.local.set({ igAwaitingSwitch: true });
  chrome.notifications.clear(IG_NOTIF_REFRESH);
  chrome.tabs.create({ url: 'https://www.instagram.com/' });
}

chrome.notifications.onClicked.addListener((id) => {
  if (id === IG_NOTIF_REFRESH) openInstagramForSwitch();
  if (id === IG_NOTIF_DONE) chrome.notifications.clear(IG_NOTIF_DONE);
});
chrome.notifications.onButtonClicked.addListener((id) => {
  if (id === IG_NOTIF_REFRESH) openInstagramForSwitch();
});

// Bascule de compte / connexion sur instagram.com → synchro quelques secondes
// plus tard (regroupe la rafale de cookies posés au changement de compte).
let igChangeTimer = null;
chrome.cookies.onChanged.addListener(({ cookie, removed }) => {
  if (removed || !['sessionid', 'ds_user_id'].includes(cookie.name) || !cookie.domain.endsWith('instagram.com')) return;
  clearTimeout(igChangeTimer);
  igChangeTimer = setTimeout(() => { syncInstagramCookies(); }, 4000);
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== IG_SYNC_ALARM) return;
  await syncInstagramCookies();
  await maybeNotifyStale();
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(IG_SYNC_ALARM, { periodInMinutes: IG_SYNC_PERIOD_MIN });
  syncInstagramCookies();
});
chrome.runtime.onStartup.addListener(() => {
  // create remplace une alarme de même nom : on la garantit à chaque démarrage.
  chrome.alarms.create(IG_SYNC_ALARM, { periodInMinutes: IG_SYNC_PERIOD_MIN });
  syncInstagramCookies().then(maybeNotifyStale);
});
