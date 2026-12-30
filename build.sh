#!/usr/bin/env bash
# Build the installable .xpi from source.
# The .xpi is just a zip of manifest.json + bootstrap.js with the files at the
# archive root (NOT inside a subfolder) — Zotero requires manifest.json at top level.
set -euo pipefail

cd "$(dirname "$0")"

version=$(grep -o '"version"[[:space:]]*:[[:space:]]*"[^"]*"' manifest.json | head -1 | sed 's/.*"\([^"]*\)"$/\1/')
out="dist/mru-tab-switcher-${version}.xpi"

mkdir -p dist
rm -f "$out"
zip -X "$out" manifest.json bootstrap.js >/dev/null

echo "Built $out"
