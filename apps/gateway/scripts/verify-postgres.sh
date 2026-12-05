#!/usr/bin/env bash
# Isolated acceptance DB; never uses or mutates the caller's DATABASE_URL.
set -euo pipefail
cd "$(dirname "$0")/../../.."
case "${1:-}" in
  ""|--browser|--ci) ;;
  *) echo "Usage: $0 [--browser|--ci]" >&2; exit 2 ;;
esac
if (( $# > 1 )); then echo "Usage: $0 [--browser|--ci]" >&2; exit 2; fi
container="ocean-verify-$$-$(date +%s)"
cleanup() { docker rm -f "$container" >/dev/null 2>&1 || true; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
docker run --name "$container" --rm -d -e POSTGRES_PASSWORD=ocean_verify -p 127.0.0.1::5432 pgvector/pgvector:pg16 >/dev/null
ready=0
for attempt in {1..60}; do
  if docker exec "$container" pg_isready -U postgres >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
if [ "$ready" != 1 ]; then docker logs "$container"; exit 1; fi
port=$(docker port "$container" 5432/tcp | sed -n 's/^127\.0\.0\.1://p')
export DATABASE_URL="postgresql://postgres:ocean_verify@127.0.0.1:${port}/postgres"
export OCEAN_RUN_OWNERSHIP_PG_TEST=1 OCEAN_TOOL_IDEMPOTENCY_PG_TEST=1 OCEAN_DEVICE_RPC_PG_TEST=1 OCEAN_GATEWAY_E2E_PG_TEST=1
pnpm --filter @ocean/contracts build
# Reuse the Gateway build prerequisites in every isolated acceptance mode.
# Each CI job has its own checkout; do not rely on artifacts from quality/typecheck.
pnpm --filter gateway run prebuild
pnpm --filter gateway exec prisma migrate deploy
if [ "${1:-}" = '--browser' ]; then
  export OCEAN_BROWSER_GATEWAY_TEST=1
  pnpm --filter gateway exec jest --config ./test/jest-e2e.json --runInBand worker.postgres.e2e-spec.ts -t 'recovers real persisted approvals through Web and Electron ChatSession'
  git diff --check
  exit 0
fi

# Run the real CLI subprocess cases against this checkout's Worker, not a
# caller-supplied binary. A missing build must fail instead of skipping them.
pnpm --filter @ocean/cli build
export OCEAN_E2E_CLI_ENTRY="$PWD/apps/cli/dist/index.js"
if [[ ! -s "$OCEAN_E2E_CLI_ENTRY" ]]; then
  echo "Isolated PostgreSQL acceptance requires the built Ocean CLI entrypoint." >&2
  exit 1
fi

# In the shared CI gate, quality already requires the full ordinary suites and
# typechecks on the same checkout. Retain the standalone full acceptance mode.
if [ "${1:-}" = '--ci' ]; then
  pnpm --filter gateway exec jest --runInBand --testPathPatterns='\.postgres\.integration\.spec\.tspnpm --filter gateway exec prisma validate
git diff --check

  pnpm --filter gateway exec jest --config ./test/jest-e2e.json --runInBand --testPathPatterns='\.postgres\.e2e-spec\.tspnpm --filter gateway exec prisma validate
git diff --check

else
  pnpm --filter gateway exec jest --runInBand
  pnpm --filter gateway exec jest --config ./test/jest-e2e.json --runInBand
  pnpm --filter @ocean/cli exec vitest run
  pnpm --filter @ocean/cli exec tsc --noEmit
  pnpm --filter gateway exec tsc --noEmit
fi
pnpm --filter gateway exec prisma validate
git diff --check
