#!/bin/sh
# Met yt-dlp à jour à chaque démarrage du conteneur (restart: unless-stopped
# → aussi après un reboot du VPS), sans jamais bloquer le démarrage : en cas
# d'échec réseau/PyPI, on garde simplement la version déjà installée.
# server.mjs refait la même chose périodiquement (YTDLP_AUTO_UPDATE_HOURS).
if [ "${YTDLP_AUTO_UPDATE_HOURS:-24}" != "0" ]; then
  timeout 120 "$YTDLP_VENV/bin/pip" install --no-cache-dir -q -U "yt-dlp[default,curl-cffi]" \
    || echo "[entrypoint] mise à jour yt-dlp impossible — version actuelle conservée"
fi
echo "[entrypoint] yt-dlp $("$YTDLP_VENV/bin/yt-dlp" --version 2>/dev/null || echo '?')"
exec node server.mjs
