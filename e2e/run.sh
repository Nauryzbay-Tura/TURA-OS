#!/usr/bin/env bash
# Runs browser e2e against a fresh synthetic database. Usage: e2e/run.sh [playwright args]
# Needs: PostgreSQL reachable via E2E_DATABASE_URL (default: local socket), built web (pnpm --filter @tura/web build).
set -euo pipefail
cd "$(dirname "$0")/.."
export DATABASE_URL="${E2E_DATABASE_URL:-postgres://postgres@localhost/tura_e2e_test?host=/tmp}"
export PORT="${E2E_PORT:-8099}" HOST=127.0.0.1 STORAGE_DIR="$(mktemp -d)" LOGIN_RATE_LIMIT=1000 NODE_ENV=development
export E2E_BASE="http://127.0.0.1:$PORT"
(cd services/api && npx tsx -e "import('./src/db/migrate.js').then(async (m) => { await m.resetDatabase(); const { seedDemo } = await import('./src/db/seed.js'); const { getPool, closePool } = await import('./src/db/index.js'); await seedDemo(getPool()); await closePool(); })")
setsid bash -c 'cd services/api && exec npx tsx src/server.ts' > /tmp/tura-e2e-server.log 2>&1 &
SERVER=$!
trap 'kill -- -$SERVER 2>/dev/null || true' EXIT
for i in $(seq 1 60); do curl -fsS "$E2E_BASE/api/health" >/dev/null 2>&1 && break; sleep 1; done
BASE="$E2E_BASE" npx tsx scripts/demo-scenario.ts > /tmp/tura-e2e-demo.log
npx playwright test "$@"
