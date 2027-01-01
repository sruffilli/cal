#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

echo "==> [1/5] check-no-pii.mjs"
node scripts/check-no-pii.mjs

echo "==> [2/5] validate-foods.mjs"
node scripts/validate-foods.mjs

echo "==> [3/5] validate-i18n.mjs"
node scripts/validate-i18n.mjs

echo "==> [4/5] unit & adapter tests with enforced coverage"
node --test \
  --experimental-test-coverage \
  --test-coverage-include='src/core/**' \
  --test-coverage-include='server/**' \
  --test-coverage-include='worker/**' \
  --test-coverage-exclude='server/index.js' \
  --test-coverage-lines=90 \
  --test-coverage-branches=75 \
  --test-coverage-functions=92 \
  tests/test_core.mjs tests/test_server.mjs tests/test_worker.mjs

echo "==> [5/5] test_e2e.mjs"
CHROME_FOUND=""
for candidate in \
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  "/Applications/Chromium.app/Contents/MacOS/Chromium" \
  "/usr/bin/google-chrome" \
  "/usr/bin/chromium" \
  "/usr/bin/chromium-browser"; do
  if [[ -x "$candidate" ]]; then
    CHROME_FOUND="$candidate"
    break
  fi
done
if [[ -z "$CHROME_FOUND" ]]; then
  CHROME_FOUND="$(command -v google-chrome || command -v google-chrome-stable || command -v chromium || command -v chromium-browser || true)"
fi

if [[ -z "$CHROME_FOUND" ]]; then
  if [[ "${CI:-}" == "true" ]]; then
    echo "FAIL: Chrome/Chromium binary not found in CI environment (CI=true)" >&2
    exit 1
  fi
  echo "SKIP: Chrome/Chromium binary not found for E2E tests (exit 75)"
  exit 75
fi

node --test tests/test_e2e.mjs
