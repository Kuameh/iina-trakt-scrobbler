#!/bin/sh
set -eu

ROOT_DIR=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
STAGE_DIR=$("$ROOT_DIR/scripts/stage-plugin.sh")
STAGE_PARENT=$(dirname "$STAGE_DIR")
STAGE_NAME=$(basename "$STAGE_DIR")

if grep -q '^var CLIENT_ID_B64 = "";$' "$STAGE_DIR/trakt_keys.js"; then
  echo "error: a release needs a Trakt Client ID. Fill in trakt-keys.local.json (copy trakt-keys.example.json) or set TRAKT_CLIENT_ID." >&2
  exit 1
fi

# An .iinaplgz is a zip of the plugin folder's contents. Plain zip works on
# macOS and on GitHub's Linux runners, where IINA isn't installed.
VERSION=$(node -p 'require(process.argv[1]).version' "$STAGE_DIR/Info.json")
PACKAGE="$STAGE_PARENT/$STAGE_NAME-$VERSION.iinaplgz"
rm -f "$STAGE_PARENT/$STAGE_NAME"-*.iinaplgz
(cd "$STAGE_DIR" && zip -qrX "$PACKAGE" . -x '.DS_Store')
printf '%s\n' "$PACKAGE"
