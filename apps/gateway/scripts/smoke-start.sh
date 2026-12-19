#!/usr/bin/env bash
# Boot smoke: start the built Gateway main.js against DATABASE_URL and
# require the Nest startup line. Catches dependency mismatches that unit
# tests cannot see because they never start main (e.g. platform-socket.io
# 12.x vs common 11.x ESM failure, 2026-12-19).
# Usage: DATABASE_URL=postgresql://... bash scripts/smoke-start.sh [port]
set -euo pipefail
cd "$(dirname "$0")/.."
: "${DATABASE_URL:?DATABASE_URL is required}"
port="${1:-3100}"
log="$(mktemp)"
DATABASE_URL="$DATABASE_URL" PORT="$port" node dist/apps/gateway/src/main.js >"$log" 2>&1 &
pid=$!
cleanup() { kill "$pid" 2>/dev/null || true; }
trap cleanup EXIT
for _ in $(seq 1 60); do
  if grep -q "Nest application successfully started" "$log"; then
    echo "gateway smoke: started on port $port"
    exit 0
  fi
  if ! kill -0 "$pid" 2>/dev/null; then
    echo "gateway smoke: process exited before startup" >&2
    tail -30 "$log" >&2
    exit 1
  fi
  sleep 1
done
echo "gateway smoke: startup timed out" >&2
tail -30 "$log" >&2
exit 1
