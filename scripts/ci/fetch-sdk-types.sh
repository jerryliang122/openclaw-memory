#!/usr/bin/env bash
# Fetch the public TypeScript declarations of an OpenClaw release.
#
#   scripts/ci/fetch-sdk-types.sh <openclaw-version> [target-dir]
#
# The full `openclaw` npm package is ~110MB plus a large dependency tree.
# Only the `.d.ts` files (~5MB) are needed to typecheck a plugin, so we pack
# the tarball, extract the declarations, and expose them as a local
# `node_modules/openclaw` package.
#
# The layout matches the real package: `package.json` (with its `exports` map)
# plus `dist/*.d.ts` and `dist/plugin-sdk/*.d.ts`, so TypeScript resolves
# `openclaw/plugin-sdk/*` exactly as it would against the published package.
set -euo pipefail

VERSION="${1:-}"
TARGET="${2:-.sdktypes}"

if [[ -z "$VERSION" ]]; then
  echo "usage: $0 <openclaw-version> [target-dir]" >&2
  exit 2
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# Version-scoped destination: never delete an existing tree (a stale directory
# is harmless, and deleting it can break a symlink that points into it).
DEST="$ROOT/$TARGET/$VERSION/node_modules/openclaw"
TMP="$ROOT/$TARGET/.tmp-fetch-$VERSION"
mkdir -p "$TMP"

cleanup() {
  # Leave the temp directory before removing it.
  cd "$ROOT" || true
  rm -rf "$TMP" || true
}
trap cleanup EXIT

echo ">> packing openclaw@$VERSION"
TARBALL="$(npm pack "openclaw@$VERSION" --silent --pack-destination "$TMP" | tail -1)"

echo ">> extracting declarations"
tar xzf "$TMP/$TARBALL" -C "$TMP" \
  --no-wildcards-match-slash \
  'package/package.json' \
  --wildcards 'package/dist/*.d.ts' 'package/dist/plugin-sdk/*.d.ts'

mkdir -p "$DEST/dist/plugin-sdk"
cp "$TMP/package/package.json" "$DEST/"
cp "$TMP"/package/dist/*.d.ts "$DEST/dist/"
cp "$TMP"/package/dist/plugin-sdk/*.d.ts "$DEST/dist/plugin-sdk/"

COUNT="$(find "$DEST" -name '*.d.ts' | wc -l | tr -d ' ')"
echo ">> openclaw@$VERSION types ($COUNT declaration files) -> $DEST"
echo ">> link it in: ln -sfn ../$TARGET/$VERSION/node_modules/openclaw node_modules/openclaw"
