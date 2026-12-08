FROM node:22-bookworm-slim

# ffmpeg (trim + GIF + fusion des pistes yt-dlp) et Python pour yt-dlp.
# yt-dlp N'EST PLUS pris du gestionnaire de paquets du système : ce paquet
# est figé au moment du build et prend des semaines/mois de retard, alors que
# YouTube/Instagram/TikTok cassent les extracteurs toutes les quelques
# semaines — c'était la première cause des imports par lien « instables »
# (constat 2026-12-08). On l'installe via pip dans un venv appartenant à
# l'utilisateur node, pour pouvoir le mettre à jour SANS rebuild (au
# démarrage, voir entrypoint.sh, puis périodiquement, voir server.mjs).
#   · [default]   → inclut yt-dlp-ejs, les scripts de résolution des défis JS
#                   YouTube (exécutés par Node, déjà présent : --js-runtimes node)
#   · [curl-cffi] → « impersonation » navigateur, exigée par TikTok
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg python3 python3-venv ca-certificates \
 && rm -rf /var/lib/apt/lists/*

ENV YTDLP_VENV=/opt/ytdlp
RUN python3 -m venv "$YTDLP_VENV" \
 && "$YTDLP_VENV/bin/pip" install --no-cache-dir -U pip "yt-dlp[default,curl-cffi]" \
 && chown -R node:node "$YTDLP_VENV"
ENV PATH="/opt/ytdlp/bin:$PATH"

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.mjs entrypoint.sh ./
RUN chmod +x entrypoint.sh

# Utilisateur non-root — le conteneur ne manipule que des fichiers temporaires.
USER node

EXPOSE 8091
CMD ["./entrypoint.sh"]
