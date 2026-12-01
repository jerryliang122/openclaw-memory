#!/usr/bin/env bash
# Fetch the public TypeScript declarations of an OpenClaw release and wire them
# up for typechecking.
#
#   scripts/ci/fetch-sdk-types.sh <openclaw-version> [target-dir]
#
# The full `openclaw` npm package is ~110MB plus a large dependency tree.
# Only the `.d.ts` files (~5MB) are needed to typecheck a plugin, so we pack
# the tarball and extract the declarations.
#
# The declarations are exposed through TypeScript `paths` mapping instead of a
# `node_modules/openclaw` symlink: a symlink inside `node_modules` leaks into
# `package-lock.json` as a file: link and breaks `npm ci` on CI.
#
# Layout produced:
#   .sdktypes/<version>/openclaw/package.json
#   .sdktypes/<version>/openclaw/dist/**/*.d.ts
#   .sdktypes/<version>/tsconfig.json          (typecheck against this version)
#   .sdktypes/<version>/tsconfig.build.json    (build against this version)
set -euo pipefail

VERSION="${1:-}"
TARGET="${2:-.sdktypes}"

if [[ -z "$VERSION" ]]; then
  echo "usage: $0 <openclaw-version> [target-dir]" >&2
  exit 2
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BASE="$ROOT/$TARGET/$VERSION"
DEST="$BASE/openclaw"
TMP="$BASE/.tmp-fetch"
mkdir -p "$TMP"

cleanup() {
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

# Typecheck config for this host version.
cat > "$BASE/tsconfig.json" <<JSON
{
  "extends": "../../tsconfig.json",
  "compilerOptions": {
    "paths": {
      "openclaw/plugin-sdk/*": ["./openclaw/dist/plugin-sdk/*"]
    }
  },
  "include": ["../../src/**/*.ts"]
}
JSON

# Build config for this host version.
cat > "$BASE/tsconfig.build.json" <<JSON
{
  "extends": "../../tsconfig.build.json",
  "compilerOptions": {
    "paths": {
      "openclaw/plugin-sdk/*": ["./openclaw/dist/plugin-sdk/*"]
    }
  },
  "include": ["../../src/**/*.ts"]
}
JSON

COUNT="$(find "$DEST" -name '*.d.ts' | wc -l | tr -d ' ')"
echo ">> openclaw@$VERSION types ($COUNT declaration files) -> $DEST"
echo ">> typecheck with: npx tsc --noEmit -p $TARGET/$VERSION/tsconfig.json"
