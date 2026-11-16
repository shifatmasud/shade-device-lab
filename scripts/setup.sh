#!/usr/bin/env bash
# One-time setup on Linux or macOS: installs the browser driver and a Chromium build.
set -euo pipefail
cd "$(dirname "$0")/.."
command -v node >/dev/null || { echo "Node.js 18+ is needed"; exit 1; }
npm install --no-audit --no-fund
# --with-deps installs system libraries and needs sudo. Fall back to the browser only.
npx playwright-core install --with-deps chromium || npx playwright-core install chromium
echo "Ready. Try: npm run selftest"
