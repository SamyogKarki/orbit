#!/usr/bin/env bash
# Orbit hub launcher for macOS and Linux.
set -e
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo
  echo "  Orbit needs Node.js (free). Install it from https://nodejs.org and run this again."
  echo
  exit 1
fi
if [ ! -d node_modules ]; then
  echo "Installing dependencies (first run only)..."
  npm install --no-audit --no-fund
fi
exec node server.js
