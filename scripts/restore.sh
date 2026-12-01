#!/usr/bin/env bash
# Restore a dump into TARGET_DATABASE_URL (must be an EMPTY database). Never point this at production without a plan.
set -euo pipefail
FILE="${1:?usage: restore.sh <dump-file>}"
sha256sum -c "$FILE.sha256"
pg_restore --no-owner --no-privileges --exit-on-error --dbname="${TARGET_DATABASE_URL:?TARGET_DATABASE_URL is required}" "$FILE"
echo "restored $FILE"
