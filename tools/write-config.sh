#!/bin/sh
# Writes web/config.js from .env. Only the PUBLIC client ID goes into the page;
# the client secret stays in .env and is never served (PKCE needs no secret).
set -eu
cd "$(dirname "$0")/.."
. ./.env
[ -n "${SPOTIFY_CLIENT_ID:-}" ] || { echo "SPOTIFY_CLIENT_ID missing in .env" >&2; exit 1; }
printf 'window.PHOSPHOR = { clientId: "%s" };\n' "$SPOTIFY_CLIENT_ID" > web/config.js
echo "wrote web/config.js"
