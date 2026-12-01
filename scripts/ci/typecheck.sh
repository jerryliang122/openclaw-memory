#!/usr/bin/env bash
# Typecheck the plugin against one OpenClaw host version.
#
#   scripts/ci/typecheck.sh [version]
#
# Fetches the host declarations on first use, then typechecks against them.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

VERSION="${1:-2026.11.13}"
BASE=".sdktypes/$VERSION"

if [[ ! -f "$BASE/tsconfig.json" ]]; then
  scripts/ci/fetch-sdk-types.sh "$VERSION" ".sdktypes" >/dev/null
fi

exec npx --no-install tsc --noEmit -p "$BASE/tsconfig.json"
