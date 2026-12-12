#!/bin/sh
# Applies migrations on every start; seeds SYNTHETIC demo data only when TURA_DEMO_SEED=true and the DB is empty.
set -e
cd /app/services/api
if [ "${TURA_DEMO_SEED:-false}" = "true" ]; then node dist/db/seed.js; else node dist/db/migrate.js; fi
# Encrypt any plaintext clinical text left from older versions / rotate to the current key (idempotent)
node dist/db/reencrypt.js
exec node dist/server.js
