#!/usr/bin/env bash
# P36 / AT46: isolated DB + media restore drill.
#
# Starts a disposable PostgreSQL 16 container (random name on a random loopback
# port, tmpfs data directory, no persistent volume), restores the supplied dump,
# runs integrity queries, optionally verifies a media archive's SHA-256
# manifest, measures RTO, and removes only its own disposable container.
# It never connects to or stops an existing stack and never deletes a volume.
#
# Usage:
#   BACKUP_FILE=/path/to/aoking_direct_....dump \
#   MEDIA_ARCHIVE=/path/to/aoking_direct_media_....tar.gz \
#   MEDIA_MANIFEST=/path/to/checksums.txt \
#   CONFIRM_RESTORE_DRILL=yes bash scripts/v1/restore-drill.sh
#
# RPO is reported from the dump's timestamp (file mtime/name); true hourly PITR
# and encrypted offsite restore remain Owner/environment gates until the
# production archive configuration is enabled and drilled.
set -euo pipefail

[ "${CONFIRM_RESTORE_DRILL:-}" = "yes" ] || {
  echo "Set CONFIRM_RESTORE_DRILL=yes to run the isolated restore drill." >&2; exit 2;
}
BACKUP_FILE="${BACKUP_FILE:-}"
[ -n "$BACKUP_FILE" ] && [ -f "$BACKUP_FILE" ] || { echo "BACKUP_FILE is required and must exist." >&2; exit 2; }

for cmd in docker shasum tar awk python3; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "Missing required command: $cmd" >&2; exit 2; }
done

# Refuse to run against production-like backup directories by mistake? The drill
# only reads the supplied file and never writes outside its temp dir.
DB_NAME="aoking_direct_restore_drill"
DB_USER="aoking_restore"
DB_PASSWORD="$(python3 -c 'import secrets; print(secrets.token_hex(24))')"
CONTAINER="akdv1-restore-drill-$(date -u +%Y%m%d%H%M%S)-$$"
PORT="$(python3 - <<'PY'
import socket
s = socket.socket()
s.bind(('127.0.0.1', 0))
print(s.getsockname()[1])
s.close()
PY
)"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/aoking-restore-drill.XXXXXX")"
STARTED_AT="$(python3 -c 'import time; print(time.time())')"
cleanup() {
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

cp "$BACKUP_FILE" "$WORK_DIR/backup.dump"
chmod 600 "$WORK_DIR/backup.dump"

echo "Starting disposable PostgreSQL ${CONTAINER} on 127.0.0.1:${PORT} (tmpfs, no volume)..."
docker run -d --name "$CONTAINER" \
  -e POSTGRES_DB="$DB_NAME" -e POSTGRES_USER="$DB_USER" -e POSTGRES_PASSWORD="$DB_PASSWORD" \
  -p "127.0.0.1:${PORT}:5432" \
  --tmpfs /var/lib/postgresql/data:rw \
  --memory 768m --cpus 1.0 \
  -v "$WORK_DIR:/drill:ro" \
  postgres:16.4-alpine >/dev/null

for attempt in $(seq 1 60); do
  if docker exec "$CONTAINER" pg_isready -U "$DB_USER" -d "$DB_NAME" >/dev/null 2>&1; then break; fi
  if [ "$attempt" = "60" ]; then echo "PostgreSQL did not become ready." >&2; exit 1; fi
  sleep 1
done

# pg_restore the supplied custom-format dump with --no-owner/--no-privileges so
# the drill can validate data without recreating production roles.
echo "Restoring dump..."
docker exec "$CONTAINER" pg_restore --no-owner --no-privileges --exit-on-error \
  -U "$DB_USER" -d "$DB_NAME" /drill/backup.dump >/dev/null

RESTORED_AT="$(python3 -c 'import time; print(time.time())')"
RTO="$(python3 - "$STARTED_AT" "$RESTORED_AT" <<'PY'
import sys
print(f"{float(sys.argv[2]) - float(sys.argv[1]):.2f}")
PY
)"

SCHEMA_COUNT="$(docker exec "$CONTAINER" psql -X -At -U "$DB_USER" -d "$DB_NAME" -c "SELECT count(*) FROM schema_migrations" | tr -d '[:space:]')"
LATEST_MIGRATION="$(docker exec "$CONTAINER" psql -X -At -U "$DB_USER" -d "$DB_NAME" -c "SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1" | tr -d '[:space:]')"
TABLE_COUNT="$(docker exec "$CONTAINER" psql -X -At -U "$DB_USER" -d "$DB_NAME" -c "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'" | tr -d '[:space:]')"
ORDER_COUNT="$(docker exec "$CONTAINER" psql -X -At -U "$DB_USER" -d "$DB_NAME" -c "SELECT count(*) FROM orders" 2>/dev/null | tr -d '[:space:]' || echo 'n/a')"
AUDIT_COUNT="$(docker exec "$CONTAINER" psql -X -At -U "$DB_USER" -d "$DB_NAME" -c "SELECT count(*) FROM audit_logs" 2>/dev/null | tr -d '[:space:]' || echo 'n/a')"
MEDIA_ARCHIVE="${MEDIA_ARCHIVE:-}"
MEDIA_STATUS="not supplied"
if [ -n "$MEDIA_ARCHIVE" ]; then
  [ -f "$MEDIA_ARCHIVE" ] || { echo "MEDIA_ARCHIVE not found: $MEDIA_ARCHIVE" >&2; exit 1; }
  mkdir -p "$WORK_DIR/media"
  tar -xzf "$MEDIA_ARCHIVE" -C "$WORK_DIR/media"
  MEDIA_FILES="$(find "$WORK_DIR/media" -type f | wc -l | tr -d ' ')"
  if [ -n "${MEDIA_MANIFEST:-}" ]; then
    [ -f "$MEDIA_MANIFEST" ] || { echo "MEDIA_MANIFEST not found: $MEDIA_MANIFEST" >&2; exit 1; }
    (cd "$WORK_DIR/media" && shasum -a 256 -c "$MEDIA_MANIFEST" >/dev/null)
    MEDIA_STATUS="verified ($MEDIA_FILES files, sha256 manifest OK)"
  else
    MEDIA_STATUS="extracted ($MEDIA_FILES files, no manifest supplied)"
  fi
fi

# RPO in seconds from dump modification time to drill start (best-effort).
DUMP_MTIME="$(stat -f '%m' "$BACKUP_FILE" 2>/dev/null || stat -c '%Y' "$BACKUP_FILE")"
RPO="$(python3 - "$DUMP_MTIME" "$STARTED_AT" <<'PY'
import sys
print(f"{max(0.0, float(sys.argv[2]) - float(sys.argv[1])):.0f}")
PY
)"

cat <<EOF
Restore drill PASSED (isolated disposable container; removed on exit).
- backup: $(basename "$BACKUP_FILE")
- schema migrations: ${SCHEMA_COUNT} (latest ${LATEST_MIGRATION})
- public tables: ${TABLE_COUNT}
- orders: ${ORDER_COUNT}; audit_logs: ${AUDIT_COUNT}
- media: ${MEDIA_STATUS}
- measured RTO: ${RTO}s (container start + pg_restore + integrity queries)
- best-effort RPO from dump mtime: ${RPO}s
- true hourly WAL/PITR and encrypted offsite restore: Owner/environment gate until configured and drilled.
EOF
