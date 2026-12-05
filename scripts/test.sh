#!/bin/sh
set -eu

ROOT_DIR=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)

for test_file in "$ROOT_DIR"/tests/*.js; do
  node "$test_file"
done
