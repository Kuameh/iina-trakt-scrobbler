#!/bin/sh
set -eu

ROOT_DIR=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
BUILD_DIR="$ROOT_DIR/.build/traktina.iinaplugin"
KEYS_FILE="$ROOT_DIR/trakt-keys.local.json"

rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR"

cp "$ROOT_DIR/Info.json" "$BUILD_DIR/Info.json"
cp "$ROOT_DIR/main.js" "$BUILD_DIR/main.js"
cp "$ROOT_DIR/monitor.js" "$BUILD_DIR/monitor.js"
cp "$ROOT_DIR/offline-queue.js" "$BUILD_DIR/offline-queue.js"
cp "$ROOT_DIR/parser.iina.js" "$BUILD_DIR/parser.iina.js"
cp "$ROOT_DIR/trakt.js" "$BUILD_DIR/trakt.js"
cp "$ROOT_DIR/trakt_keys.js" "$BUILD_DIR/trakt_keys.js"

# Write the Trakt app keys into the built copy only; the repo never holds them.
if [ -f "$KEYS_FILE" ]; then
  CLIENT_ID_B64=$(plutil -extract client_id raw -o - "$KEYS_FILE" | tr -d '\n' | base64)
  CLIENT_SECRET_B64=$(plutil -extract client_secret raw -o - "$KEYS_FILE" | tr -d '\n' | base64)
  sed -i '' \
    -e "s|^var CLIENT_ID_B64 = \"\";\$|var CLIENT_ID_B64 = \"$CLIENT_ID_B64\";|" \
    -e "s|^var CLIENT_SECRET_B64 = \"\";\$|var CLIENT_SECRET_B64 = \"$CLIENT_SECRET_B64\";|" \
    "$BUILD_DIR/trakt_keys.js"
else
  echo "warning: no trakt-keys.local.json, building without embedded Trakt keys" >&2
fi
cp "$ROOT_DIR/preferences.html" "$BUILD_DIR/preferences.html"
cp "$ROOT_DIR/sidebar.html" "$BUILD_DIR/sidebar.html"
cp -R "$ROOT_DIR/assets" "$BUILD_DIR/assets"

printf '%s\n' "$BUILD_DIR"
