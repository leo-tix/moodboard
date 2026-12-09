'use strict';

const urlInput   = document.getElementById('appUrl');
const tokenInput = document.getElementById('apiToken');
const toggleBtn  = document.getElementById('toggleToken');
const saveBtn    = document.getElementById('save');
const status     = document.getElementById('status');

// Load saved values
chrome.storage.local.get(['appUrl', 'apiToken'], (r) => {
  if (r.appUrl)   urlInput.value   = r.appUrl;
  if (r.apiToken) tokenInput.value = r.apiToken;
});

// Toggle password visibility
toggleBtn.addEventListener('click', () => {
  const isHidden = tokenInput.type === 'password';
  tokenInput.type = isHidden ? 'text' : 'password';
  toggleBtn.textContent = isHidden ? '🙈' : '👁';
});

saveBtn.addEventListener('click', () => {
  const url   = urlInput.value.trim().replace(/\/$/, '');
  const token = tokenInput.value.trim();

  const data = {};
  if (url)   data.appUrl   = url;
  if (token) data.apiToken = token;

  // Clear moodboard cache when settings change
  data.moodboards   = null;
  data.moodboardsAt = null;

  chrome.storage.local.set(data, () => {
    if (token) chrome.runtime.sendMessage({ action: 'syncInstagram' }, () => renderIgSync());
    status.textContent = '✓ Enregistré';
    setTimeout(() => { status.textContent = ''; }, 2000);
  });
});

[urlInput, tokenInput].forEach((el) => {
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveBtn.click(); });
});

// ── Activation par site ──────────────────────────────────────────────────────
// Le clip d'image (content.js) lit la même liste `disabledSites` : ce switch
// ne fait qu'y ajouter/retirer l'hôte de l'onglet actif.
const siteRow    = document.getElementById('siteRow');
const siteHost   = document.getElementById('siteHost');
const siteToggle = document.getElementById('siteToggle');
let currentHost  = null;

chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  let host = null;
  try {
    const u = new URL(tabs[0]?.url || '');
    if (u.protocol === 'http:' || u.protocol === 'https:') host = u.hostname.replace(/^www\./, '');
  } catch { /* page sans URL exploitable (chrome://, nouvel onglet…) */ }

  // Le clip est de toute façon désactivé sur le site Moodboard lui-même
  // (exclu du manifest) : le switch n'y aurait aucun effet.
  if (!host || host === 'moodboard.leotix.fr') return;

  currentHost = host;
  siteHost.textContent = host;
  siteRow.style.display = 'flex';

  chrome.storage.local.get(['disabledSites'], (r) => {
    const disabled = r.disabledSites || [];
    siteToggle.checked = !disabled.includes(host);
  });
});

siteToggle.addEventListener('change', () => {
  if (!currentHost) return;
  chrome.storage.local.get(['disabledSites'], (r) => {
    const disabled = r.disabledSites || [];
    const next = siteToggle.checked
      ? disabled.filter((h) => h !== currentHost)
      : disabled.includes(currentHost) ? disabled : [...disabled, currentHost];
    chrome.storage.local.set({ disabledSites: next });
  });
});

// ── Mise à jour ───────────────────────────────────────────────────────────────
// Rien n'auto-update une extension en "mode développeur" (voir
// background.js, checkForUpdate) — on affiche juste ce qu'il trouve et on
// simplifie le pas suivant : télécharger le zip à jour en un clic, puis
// recharger depuis chrome://extensions (seule étape qu'aucune API n'automatise).
const updateBanner       = document.getElementById('updateBanner');
const updateTitleEl      = document.getElementById('updateTitle');
const updateNotesEl      = document.getElementById('updateNotes');
const updateDownloadBtn  = document.getElementById('updateDownload');
const updateOpenExtBtn   = document.getElementById('updateOpenExtensions');

function renderUpdateBanner(r) {
  if (!r.updateAvailable) { updateBanner.style.display = 'none'; return; }
  updateTitleEl.textContent = r.latestVersion ? `Nouvelle version disponible (v${r.latestVersion})` : 'Nouvelle version disponible';
  updateNotesEl.textContent = r.updateNotes || '';
  updateNotesEl.style.display = r.updateNotes ? 'block' : 'none';
  updateBanner.style.display = 'block';
}

chrome.storage.local.get(['updateAvailable', 'latestVersion', 'updateNotes'], renderUpdateBanner);
// Le popup est ré-ouvert souvent — une vérif à la demande ici coûte peu et
// évite d'attendre jusqu'à 4h (l'alarme périodique) pour voir le badge.
chrome.runtime.sendMessage({ action: 'checkUpdate' }, (r) => { if (r) renderUpdateBanner(r); });

updateDownloadBtn.addEventListener('click', () => {
  chrome.storage.local.get(['appUrl'], (r) => {
    const appUrl = (r.appUrl || 'https://moodboard.leotix.fr').replace(/\/$/, '');
    chrome.downloads.download({ url: `${appUrl}/moodboard-extension.zip`, filename: 'moodboard-extension.zip' });
  });
});

updateOpenExtBtn.addEventListener('click', () => {
  chrome.tabs.create({ url: 'chrome://extensions/' });
});

// ── Synchro des cookies Instagram ────────────────────────────────────────────
// Compte d'import (verrou, voir background.js) + statut de la synchro. La
// ligne n'apparaît qu'avec un token, et reste cachée pour un compte non-admin
// (403 → la fonctionnalité ne le concerne pas).
const igRow       = document.getElementById('igRow');
const igStatus    = document.getElementById('igStatus');
const igPrimary   = document.getElementById('igPrimary');
const igSecondary = document.getElementById('igSecondary');
let igPrimaryAction = null;
let igSecondaryAction = null;

function ago(ts) {
  const min = Math.round((Date.now() - ts) / 60000);
  if (min < 1) return "à l'instant";
  if (min < 60) return `il y a ${min} min`;
  const h = Math.round(min / 60);
  return h < 48 ? `il y a ${h} h` : `il y a ${Math.round(h / 24)} j`;
}

function setIgButtons(primary, secondary) {
  igPrimary.hidden = !primary;
  igSecondary.hidden = !secondary;
  if (primary) { igPrimary.textContent = primary[0]; igPrimaryAction = primary[1]; }
  if (secondary) { igSecondary.textContent = secondary[0]; igSecondaryAction = secondary[1]; }
}

function renderIgSync() {
  chrome.storage.local.get(['apiToken', 'igSyncStatus', 'igSyncAt', 'igTargetUserId', 'igTargetUsername'], (r) => {
    if (!r.apiToken || r.igSyncStatus === 'forbidden') { igRow.style.display = 'none'; return; }
    igRow.style.display = 'flex';
    const who = r.igTargetUsername ? `@${r.igTargetUsername}` : 'le compte choisi';
    const when = r.igSyncAt ? `Session envoyée ${ago(r.igSyncAt)}.` : 'Session pas encore envoyée.';

    if (!r.igTargetUserId) {
      igStatus.textContent = "Choisis le compte qui servira aux imports (idéalement un compte secondaire) : connecte-toi dessus sur instagram.com, puis clique ci-dessous. Seule sa session sera envoyée.";
      setIgButtons(['Utiliser le compte connecté', 'setTarget'], null);
      return;
    }
    if (r.igSyncStatus === 'other_account') {
      igStatus.textContent = `Compte d'import : ${who}. ${when} Un autre compte est actif : rien n'est envoyé. Bascule sur ${who} pour rafraîchir.`;
      setIgButtons(['Ouvrir Instagram', 'openSwitch'], ['Changer', 'clearTarget']);
      return;
    }
    if (r.igSyncStatus === 'no_session') {
      igStatus.textContent = `Compte d'import : ${who}. ${when} Aucun compte connecté sur instagram.com.`;
      setIgButtons(['Ouvrir Instagram', 'openSwitch'], ['Changer', 'clearTarget']);
      return;
    }
    const failed = r.igSyncStatus && r.igSyncStatus.startsWith('error') ? ' Dernier envoi échoué.' : '';
    igStatus.textContent = `Compte d'import : ${who}. ${when}${failed}`;
    setIgButtons(['Synchroniser', 'sync'], ['Changer', 'clearTarget']);
  });
}
renderIgSync();

function runIgAction(action, btn) {
  if (!action) return;
  btn.disabled = true;
  const done = (r) => {
    btn.disabled = false;
    if (r && !r.ok && r.error && !['no_session', 'forbidden', 'other_account', 'no_target'].includes(r.error)) {
      igStatus.textContent = `Échec : ${r.error}`;
      return;
    }
    if (r && r.error === 'no_session' && action === 'setTarget') {
      igStatus.textContent = "Aucun compte connecté sur instagram.com dans ce navigateur.";
      return;
    }
    renderIgSync();
  };
  if (action === 'sync') { igStatus.textContent = 'Synchronisation…'; chrome.runtime.sendMessage({ action: 'syncInstagram', force: true }, done); }
  if (action === 'setTarget') { igStatus.textContent = 'Enregistrement…'; chrome.runtime.sendMessage({ action: 'setInstagramTarget' }, done); }
  if (action === 'clearTarget') chrome.runtime.sendMessage({ action: 'clearInstagramTarget' }, done);
  if (action === 'openSwitch') chrome.runtime.sendMessage({ action: 'openInstagramForSwitch' }, () => window.close());
}
igPrimary.addEventListener('click', () => runIgAction(igPrimaryAction, igPrimary));
igSecondary.addEventListener('click', () => runIgAction(igSecondaryAction, igSecondary));
