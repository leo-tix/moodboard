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
// importer les reels ; exportée à la main, elle expirait en quelques semaines
// et l'import tombait en 401. L'extension relit donc la session instagram.com
// du navigateur et la dépose sur le serveur (/api/import/video-cookies,
// réservé à l'admin) :
//   - quand la session change (connexion, rotation du sessionid),
//   - et au moins une fois par jour, pour garder les cookies secondaires frais.
// Rien n'est envoyé si l'utilisateur n'est pas connecté à Instagram (pas de
// sessionid) : on n'écrase jamais des cookies valides par une session vide.
// Un compte non-admin reçoit 403 → on ne réessaie qu'au bout de 24 h.
const IG_SYNC_ALARM = 'mb-ig-cookie-sync';
const IG_SYNC_DEBOUNCE_ALARM = 'mb-ig-cookie-sync-soon';
const IG_SYNC_PERIOD_MIN = 180;            // vérification toutes les 3 h
const IG_SYNC_MAX_AGE_MS = 24 * 3600e3;    // renvoi forcé après 24 h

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

let igSyncRunning = false;
async function syncInstagramCookies({ force = false } = {}) {
  if (igSyncRunning) return { ok: false, error: 'busy' };
  igSyncRunning = true;
  try {
    const data = await cfg();
    const token = data.apiToken || '';
    if (!token) return { ok: false, error: 'no_token' };
    const appUrl = (data.appUrl || DEFAULT_APP_URL).replace(/\/$/, '');

    const cookies = await chrome.cookies.getAll({ domain: 'instagram.com' });
    const session = cookies.find((c) => c.name === 'sessionid' && c.value);
    if (!session) {
      await chrome.storage.local.set({ igSyncStatus: 'no_session', igSyncCheckedAt: Date.now() });
      return { ok: false, error: 'no_session' };
    }

    const st = await new Promise((r) => chrome.storage.local.get(['igSyncHash', 'igSyncAt', 'igSyncForbiddenAt'], r));
    const now = Date.now();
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
      await chrome.storage.local.set({ igSyncStatus: `error_${res.status}`, igSyncCheckedAt: now });
      return { ok: false, error: `HTTP ${res.status}` };
    }
    await chrome.storage.local.set({
      igSyncHash: hash, igSyncAt: now, igSyncStatus: 'ok', igSyncForbiddenAt: null,
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message || 'Erreur réseau' };
  } finally {
    igSyncRunning = false;
  }
}

// Connexion / rotation de session sur instagram.com → synchro une minute plus
// tard (regroupe la rafale de cookies posés au login).
chrome.cookies.onChanged.addListener(({ cookie, removed }) => {
  if (removed || cookie.name !== 'sessionid' || !cookie.domain.endsWith('instagram.com')) return;
  chrome.alarms.create(IG_SYNC_DEBOUNCE_ALARM, { delayInMinutes: 1 });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === IG_SYNC_ALARM || alarm.name === IG_SYNC_DEBOUNCE_ALARM) syncInstagramCookies();
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(IG_SYNC_ALARM, { periodInMinutes: IG_SYNC_PERIOD_MIN });
  syncInstagramCookies();
});
chrome.runtime.onStartup.addListener(() => {
  // L'alarme périodique survit aux redémarrages, mais on la recrée par
  // sécurité (create remplace une alarme de même nom).
  chrome.alarms.create(IG_SYNC_ALARM, { periodInMinutes: IG_SYNC_PERIOD_MIN });
  syncInstagramCookies();
});
