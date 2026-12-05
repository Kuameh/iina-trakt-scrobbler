#!/bin/sh
set -eu

ROOT_DIR=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
STAGE_DIR=$("$ROOT_DIR/scripts/stage-plugin.sh")
STAGE_PARENT=$(dirname "$STAGE_DIR")
STAGE_NAME=$(basename "$STAGE_DIR")

if grep -q '^var CLIENT_ID_B64 = "";$' "$STAGE_DIR/trakt_keys.js"; then
  echo "error: a release needs Trakt keys. Copy trakt-keys.example.json to trakt-keys.local.json and fill it in." >&2
  exit 1
fi

cd "$STAGE_PARENT"
rm -f "$STAGE_NAME"-*.iinaplgz
/Applications/IINA.app/Contents/MacOS/iina-plugin pack "$STAGE_NAME"
