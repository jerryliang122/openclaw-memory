#!/usr/bin/env bash
# Build the plugin against one OpenClaw host version.
#
#   scripts/ci/build.sh [version]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

VERSION="${1:-2026.11.13}"
BASE=".sdktypes/$VERSION"

if [[ ! -f "$BASE/tsconfig.build.json" ]]; then
  scripts/ci/fetch-sdk-types.sh "$VERSION" ".sdktypes" >/dev/null
fi

exec npx --no-install tsc -p "$BASE/tsconfig.build.json"
