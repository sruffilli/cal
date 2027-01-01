#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

echo "==> [1/6] check-no-pii.mjs"
node scripts/check-no-pii.mjs

echo "==> [2/6] validate-foods.mjs"
node scripts/validate-foods.mjs

echo "==> [3/6] test_core.mjs"
node --test tests/test_core.mjs

echo "==> [4/6] test_server.mjs"
node --test tests/test_server.mjs

echo "==> [5/6] test_worker.mjs"
node --test tests/test_worker.mjs

echo "==> [6/6] test_e2e.mjs"
if [[ ! -x "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
   && ! -x "/Applications/Chromium.app/Contents/MacOS/Chromium" \
   && ! -x "/usr/bin/google-chrome" \
   && ! -x "/usr/bin/chromium" \
   && ! -x "/usr/bin/chromium-browser" ]]; then
  echo "SKIP: Chrome/Chromium binary not found for E2E tests (exit 75)"
  exit 75
fi

node --test tests/test_e2e.mjs
