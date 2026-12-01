#!/usr/bin/env bash
# Typecheck the plugin against several OpenClaw host versions.
#
#   scripts/ci/check-sdk-compat.sh [version ...]
#
# Defaults to the supported window declared in package.json
# (openclaw.compat.pluginApi >= 2026.11.10).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

VERSIONS=("$@")
if [[ ${#VERSIONS[@]} -eq 0 ]]; then
  VERSIONS=("2026.11.10" "2026.11.13" "2026.12.1-beta.3")
fi

FAILED=()
for VERSION in "${VERSIONS[@]}"; do
  echo "== typecheck against openclaw@$VERSION"
  scripts/ci/fetch-sdk-types.sh "$VERSION" ".sdktypes" >/dev/null
  mkdir -p node_modules
  ln -sfn "../.sdktypes/$VERSION/node_modules/openclaw" node_modules/openclaw
  if npx --no-install tsc --noEmit -p tsconfig.json; then
    echo "== OK openclaw@$VERSION"
  else
    echo "== FAILED openclaw@$VERSION" >&2
    FAILED+=("$VERSION")
  fi
done

if [[ ${#FAILED[@]} -gt 0 ]]; then
  echo "typecheck failed for: ${FAILED[*]}" >&2
  exit 1
fi

echo "all host versions typecheck clean: ${VERSIONS[*]}"
