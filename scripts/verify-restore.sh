#!/usr/bin/env bash
# Automated restore test: backup → restore into a throw-away DB → compare row counts and integrity checks.
# Usage: DATABASE_URL=postgres://.../tura_dev PGADMIN_URL=postgres://.../postgres ./scripts/verify-restore.sh
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
TMPDIR=$(mktemp -d)
FILE=$("$HERE/backup.sh" "$TMPDIR" | tail -1)
CHECK_DB="tura_restore_check_$(date +%s)"
psql "${PGADMIN_URL:?PGADMIN_URL is required}" -qc "create database $CHECK_DB"
cleanup() { psql "$PGADMIN_URL" -qc "drop database if exists $CHECK_DB" >/dev/null; rm -rf "$TMPDIR"; }
trap cleanup EXIT
TARGET="${PGADMIN_URL%/*}/$CHECK_DB"; case "$PGADMIN_URL" in *\?*) TARGET="$(echo "$PGADMIN_URL" | sed "s#/[^/?]*?#/$CHECK_DB?#")";; esac
TARGET_DATABASE_URL="$TARGET" "$HERE/restore.sh" "$FILE" >/dev/null
Q="select string_agg(t || '=' || n, ',' order by t) from (
     select 'organizations' t, count(*) n from organizations union all select 'users', count(*) from users union all
     select 'patients', count(*) from patients union all select 'courses', count(*) from courses union all
     select 'therapy_sessions', count(*) from therapy_sessions union all select 'payments', count(*) from payments union all
     select 'accruals', count(*) from accruals union all select 'audit_log', count(*) from audit_log union all
     select 'assessments_signed', count(*) from assessments where status='signed') x"
A=$(psql "$DATABASE_URL" -tAc "$Q"); B=$(psql "$TARGET" -tAc "$Q")
SUM="select coalesce(sum(amount_minor),0) from payments where status='confirmed'"
SA=$(psql "$DATABASE_URL" -tAc "$SUM"); SB=$(psql "$TARGET" -tAc "$SUM")
MIG=$(psql "$TARGET" -tAc "select count(*) from schema_migrations")
TRG=$(psql "$TARGET" -tAc "select count(*) from pg_trigger where tgname like '%immutable%' or tgname like '%append_only%'")
if [[ "$A" == "$B" && "$SA" == "$SB" && "$TRG" -ge 4 ]]; then
  echo "RESTORE OK: $B; confirmed_payments=$SB; migrations=$MIG; guard_triggers=$TRG"
else
  echo "RESTORE MISMATCH"; echo "source: $A / $SA"; echo "restored: $B / $SB / triggers=$TRG"; exit 1
fi
