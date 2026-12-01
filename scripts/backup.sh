#!/usr/bin/env bash
# Logical backup of the TURA OS database (custom format, compressed). Usage: DATABASE_URL=... ./scripts/backup.sh [dir]
set -euo pipefail
DIR="${1:-./backups}"; mkdir -p "$DIR"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
FILE="$DIR/tura-${STAMP}.dump"
pg_dump --format=custom --compress=9 --no-owner --no-privileges --dbname="${DATABASE_URL:?DATABASE_URL is required}" --file="$FILE"
sha256sum "$FILE" > "$FILE.sha256"
echo "$FILE"
# Retention: keep the last ${KEEP:-14} dumps
ls -1t "$DIR"/tura-*.dump 2>/dev/null | tail -n +$(( ${KEEP:-14} + 1 )) | while read -r old; do rm -f "$old" "$old.sha256"; done
