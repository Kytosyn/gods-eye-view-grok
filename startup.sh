#!/bin/sh
set -eu
# Repo-relative (was hardcoded /workspace): works from any checkout path, and
# the repo is the deployment source of record on Vercel.
cd "$(dirname "$0")"
# :8081 is QA-only — a revive must never inherit a stale built-output preview.
node scripts/preview.mjs stop || true
if curl -sf -o /dev/null --max-time 2 http://127.0.0.1:8080/; then
  exit 0
fi
npm run dev >>/tmp/app-startup.log 2>&1 &
