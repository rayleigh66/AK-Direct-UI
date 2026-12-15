#!/usr/bin/env bash
# Dedicated destructive-test PostgreSQL for P03-P40 API integration tests.
#
# Fixed, exclusive resources: Compose project `akdv1-p022-qa-testpg`,
# PostgreSQL on 127.0.0.1:55491, database `aoking_direct_test`, superuser
# `aoking_test` (required by the existing integration suite role/drop tests)
# and its own volume. It is completely separate from the Real QA stack database
# on 55490 and from every other project's PostgreSQL (55489 etc.).
#
# Usage:
#   scripts/v1/qa-testdb.sh ensure             # create env if missing, start and verify test PG
#   scripts/v1/qa-testdb.sh run [vitest args]  # run `npm run api:test:db` against it
#   scripts/v1/qa-testdb.sh env                # print the private URL file location (no secrets)
#   scripts/v1/qa-testdb.sh stop               # stop this test PG, keep its volume
#
# The script never removes a volume or database. The integration suite resets
# only its own `aoking_direct_test` schema.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

PROJECT="akdv1-p022-qa-testpg"
PORT="55491"
TEST_ROLE="aoking_test"
TEST_DB="aoking_direct_test"
ENV_FILE="$ROOT_DIR/.env.v1-qa-$PROJECT"
COMPOSE_FILE="$ROOT_DIR/scripts/v1/qa-testpg.compose.yml"

say() { printf '%s\n' "$*"; }
die() { printf 'QA test DB stopped: %s\n' "$*" >&2; exit 1; }

compose() {
  docker compose -p "$PROJECT" --project-directory "$ROOT_DIR" --env-file "$ENV_FILE" -f "$COMPOSE_FILE" "$@"
}

ensure_env_file() {
  if [ ! -e "$ENV_FILE" ]; then
    python3 - "$ENV_FILE" "$PROJECT" "$PORT" "$TEST_ROLE" "$TEST_DB" <<'PY'
import os
import secrets
import sys

path, project, port, role, db = sys.argv[1:]
password = secrets.token_hex(24)
lines = [
    '# Private destructive-test PostgreSQL config for P03-P40 API integration tests.',
    '# Do not source for the Real QA stack; never commit this file.',
    'QA_INSTANCE=qa-testdb-' + secrets.token_hex(6),
    f'COMPOSE_PROJECT_NAME={project}',
    f'QA_TESTDB_PASSWORD={password}',
    f"TEST_DB_URL='postgres://{role}:{password}@127.0.0.1:{port}/{db}'",
]
fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
with os.fdopen(fd, 'w', encoding='ascii') as stream:
    stream.write('\n'.join(lines) + '\n')
PY
    say "Created private test-db env file (0600, secrets not shown): $ENV_FILE"
  fi
  python3 - "$ENV_FILE" <<'PY'
import os
import stat
import sys

st = os.lstat(sys.argv[1])
if not stat.S_ISREG(st.st_mode) or st.st_uid != os.getuid() or (st.st_mode & 0o777) != 0o600:
    raise SystemExit('QA test-db env file must be a regular owner-only 0600 file: ' + sys.argv[1])
PY
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
  [ "${COMPOSE_PROJECT_NAME:-}" = "$PROJECT" ] || die "Test-db env project must be $PROJECT."
  [ -n "${QA_TESTDB_PASSWORD:-}" ] || die "Test-db env is missing QA_TESTDB_PASSWORD."
  [ -n "${QA_INSTANCE:-}" ] || die "Test-db env is missing QA_INSTANCE."
  case "${TEST_DB_URL:-}" in
    "postgres://$TEST_ROLE:"*"@127.0.0.1:$PORT/$TEST_DB") ;;
    *) die "TEST_DB_URL must target $TEST_ROLE@127.0.0.1:$PORT/$TEST_DB." ;;
  esac
}

check_ownership() {
  local name labels ids line cname label workdir
  name="${PROJECT}_postgres_test_data"
  if docker volume inspect "$name" >/dev/null 2>&1; then
    labels="$(docker volume inspect "$name" --format '{{json .Labels}}')"
    printf '%s' "$labels" | grep -q "\"com.aoking.direct.qa\":\"$QA_INSTANCE\"" \
      || die "Refusing unrecognized existing volume $name."
  fi
  ids="$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT")"
  [ -z "$ids" ] && return 0
  # shellcheck disable=SC2086
  local inspect
  inspect="$(docker inspect --format '{{.Name}}|{{index .Config.Labels "com.aoking.direct.qa"}}|{{index .Config.Labels "com.docker.compose.project.working_dir"}}' $ids)"
  while IFS= read -r line; do
    [ -z "$line" ] && continue
    cname="${line%%|*}"
    label="${line#*|}"; label="${label%%|*}"
    workdir="${line##*|}"
    [ "$label" = "$QA_INSTANCE" ] || die "Refusing foreign container $cname in project $PROJECT."
    # Accept the repo root (new) and scripts/v1 (first-run compose file dir).
    [ "$workdir" = "$ROOT_DIR" ] || [ "$workdir" = "$ROOT_DIR/scripts/v1" ] \
      || die "Refusing container $cname from another worktree ($workdir)."
  done <<< "$inspect"
}

ensure_testdb() {
  if [ ! -e "$ENV_FILE" ] && [ -f "$ROOT_DIR/.env.v1-qa-akdv1-p022-qa.testdb" ]; then
    die "Legacy test-db file found; remove .env.v1-qa-akdv1-p022-qa.testdb to regenerate for port $PORT."
  fi
  ensure_env_file
  check_ownership
  if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
    docker ps --filter "label=com.docker.compose.project=$PROJECT" --format '{{.Ports}}' \
      | grep -q ":$PORT->" || die "Port $PORT is in use by a non-QA process or another project."
  fi
  say "Starting isolated test PostgreSQL ($PROJECT, 127.0.0.1:$PORT)..."
  compose up -d --wait --wait-timeout 120 db-test
  [ "$(docker inspect --format '{{.State.Health.Status}}' "$(compose ps -q db-test | head -n 1)")" = "healthy" ] \
    || die "Test PostgreSQL is not healthy."
  local current
  current="$(compose exec -T db-test psql -X -At -U "$TEST_ROLE" -d "$TEST_DB" -c 'SELECT current_database() || $$/$$ || current_user' | tr -d '\r')"
  [ "$current" = "$TEST_DB/$TEST_ROLE" ] || die "Unexpected test database identity: $current"
  say "Isolated test DB ready: postgres://$TEST_ROLE:<redacted>@127.0.0.1:$PORT/$TEST_DB"
  say "URL file (0600): $ENV_FILE"
}

case "${1:-}" in
  ensure)
    ensure_testdb
    ;;
  env)
    ensure_testdb >/dev/null
    say "TESTDB_ENV_FILE=$ENV_FILE (0600, secret not printed)"
    ;;
  run)
    shift
    ensure_testdb
    set -a
    # shellcheck disable=SC1090
    . "$ENV_FILE"
    set +a
    say "Running destructive API integration tests against $TEST_DB on 127.0.0.1:$PORT ..."
    NODE_ENV=test TEST_DATABASE_DESTRUCTIVE=yes TEST_DATABASE_URL="$TEST_DB_URL" \
      npm run api:test:db -- "$@"
    ;;
  stop)
    ensure_env_file
    check_ownership
    compose stop db-test
    say "Test PostgreSQL stopped. Its volume is retained."
    ;;
  *)
    sed -n '2,16p' "${BASH_SOURCE[0]}"
    exit 1
    ;;
esac
