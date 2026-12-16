#!/usr/bin/env bash
# Isolated QA Real stack for AOKING Direct V1 on this Mac.
#
# Fixed, exclusive resources: project `akdv1-p022-qa`, web 127.0.0.1:18090,
# PostgreSQL 127.0.0.1:55490, database `akdv1_p022_qa` and its own volumes.
# It never loads the repository `.env`, never reuses another project's
# containers/volumes and never deletes a volume. `stop` only stops this
# project's containers; all data stays for later P03-P40 regression.
#
# Usage:
#   scripts/v1/qa-stack.sh up       # create/validate env, build current HEAD, start, verify
#   scripts/v1/qa-stack.sh status   # verify and list this project's containers
#   scripts/v1/qa-stack.sh stop     # stop this project's containers, keep volumes
#   scripts/v1/qa-stack.sh env      # print private env/accounts file locations (no secrets)
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

# Defaults are the QA profile; scripts/v1/rc-stack.sh supplies the RC profile
# through these QA_STACK_* overrides (project/port/DB/volume labels/env file).
PROJECT="${QA_STACK_PROJECT:-akdv1-p022-qa}"
WEB_PORT_EXPECTED="${QA_STACK_WEB_PORT:-18090}"
PG_PORT_EXPECTED="${QA_STACK_PG_PORT:-55490}"
DB_NAME="${QA_STACK_DB:-akdv1_p022_qa}"
DB_OWNER="${QA_STACK_DB_OWNER:-akdv1_qa_owner}"
DB_RUNTIME="${QA_STACK_DB_RUNTIME:-akdv1_qa_runtime}"
ENV_FILE="${QA_STACK_ENV_FILE:-$ROOT_DIR/.env.v1-qa-$PROJECT}"
ACCOUNTS_FILE="$ENV_FILE.accounts"
LABEL_KEY="${QA_STACK_LABEL_KEY:-com.aoking.direct.qa}"
QA_COMPOSE_OVERRIDE="${QA_STACK_COMPOSE_OVERRIDE:-$ROOT_DIR/scripts/v1/qa.compose.yml}"
COMPOSE_FILES=(-f "$ROOT_DIR/docker-compose.yml" -f "$QA_COMPOSE_OVERRIDE")
BASE_URL="${QA_STACK_BASE_URL:-http://127.0.0.1:$WEB_PORT_EXPECTED}"

say() { printf '%s\n' "$*"; }
die() { printf 'QA stack stopped: %s\n' "$*" >&2; exit 1; }

compose() {
  docker compose -p "$PROJECT" --env-file "$ENV_FILE" "${COMPOSE_FILES[@]}" "$@"
}

require_commands() {
  local cmd
  for cmd in docker curl python3 git lsof; do
    command -v "$cmd" >/dev/null 2>&1 || die "Missing required command: $cmd"
  done
}

ensure_docker() {
  local endpoint
  endpoint="$(docker context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null || true)"
  case "$endpoint" in
    unix:///var/run/docker.sock|unix://"$HOME"/.docker/run/docker.sock) ;;
    *) die "Choose a local Docker Desktop or Unix-socket Docker context." ;;
  esac
  docker info --format '{{.ServerVersion}}' >/dev/null 2>&1 || die "Start Docker Desktop first."
  docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is required."
}

ensure_env_file() {
  if [ ! -e "$ENV_FILE" ]; then
    python3 - "$ENV_FILE" "$PROJECT" "$WEB_PORT_EXPECTED" "$PG_PORT_EXPECTED" "$DB_NAME" "$DB_OWNER" "$DB_RUNTIME" <<'PY'
import os
import secrets
import sys

path, project, web_port, pg_port, db, owner, runtime = sys.argv[1:]
owner_pw = secrets.token_hex(24)
runtime_pw = secrets.token_hex(24)
security_key = secrets.token_hex(32)
lines = [
    'QA_INSTANCE=qa-' + secrets.token_hex(6),
    f'COMPOSE_PROJECT_NAME={project}',
    f'WEB_PORT={web_port}',
    f'QA_PG_PORT={pg_port}',
    'VITE_REAL_AUTH=true',
    f'POSTGRES_DB={db}',
    f'POSTGRES_USER={owner}',
    f'POSTGRES_PASSWORD={owner_pw}',
    f'RUNTIME_DB_USER={runtime}',
    f'RUNTIME_DB_PASSWORD={runtime_pw}',
    f'MIGRATION_DATABASE_URL=postgres://{owner}:{owner_pw}@db:5432/{db}',
    f'DATABASE_URL=postgres://{runtime}:{runtime_pw}@db:5432/{db}',
    'COOKIE_SECURE=false',
    f'SECURITY_ENCRYPTION_KEY={security_key}',
    'LOGIN_MAX_ATTEMPTS=15',
    'LOGIN_WINDOW_MINUTES=15',
    'LOGIN_LOCK_MINUTES=15',
    'ORDER_NUMBER_TIME_ZONE=UTC',
    'INTERNAL_SESSION_IDLE_HOURS=0.5',
    'INTERNAL_SESSION_ABSOLUTE_HOURS=12',
    'CUSTOMER_SESSION_IDLE_HOURS=24',
    'CUSTOMER_SESSION_ABSOLUTE_DAYS=30',
    'BACKUP_RETENTION_DAYS=30',
    'BACKUP_HOST_DIR=./backups',
]
fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
with os.fdopen(fd, 'w', encoding='ascii') as stream:
    stream.write('\n'.join(lines) + '\n')
PY
    say "Created private QA env file (0600, secrets not shown): $ENV_FILE"
  fi
  # P09: every env file needs a 32-byte SECURITY_ENCRYPTION_KEY and the shorter
  # internal idle window. Add them in place for an existing private env file
  # without rotating any other secret; nothing is printed.
  python3 - "$ENV_FILE" <<'PY'
import os
import secrets
import sys

path = sys.argv[1]
st = os.lstat(path)
if not os.path.isfile(path) or not __import__('stat').S_ISREG(st.st_mode) or st.st_uid != os.getuid() or (st.st_mode & 0o777) != 0o600:
    raise SystemExit('QA env file must be a regular owner-only 0600 file: ' + path)
with open(path, encoding='ascii') as stream:
    lines = stream.read().splitlines()
changed = False
if not any(line.startswith('SECURITY_ENCRYPTION_KEY=') for line in lines):
    lines.append('SECURITY_ENCRYPTION_KEY=' + secrets.token_hex(32))
    changed = True
for index, line in enumerate(lines):
    if line.startswith('INTERNAL_SESSION_IDLE_HOURS=') and line.split('=', 1)[1] != '0.5':
        lines[index] = 'INTERNAL_SESSION_IDLE_HOURS=0.5'
        changed = True
if changed:
    temporary = path + '.tmp'
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w', encoding='ascii') as stream:
        stream.write('\n'.join(lines) + '\n')
    os.replace(temporary, path)
PY
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
  [ "${COMPOSE_PROJECT_NAME:-}" = "$PROJECT" ] || die "Env file project must be $PROJECT."
  [ "${WEB_PORT:-}" = "$WEB_PORT_EXPECTED" ] || die "Env file WEB_PORT must be $WEB_PORT_EXPECTED."
  [ "${QA_PG_PORT:-}" = "$PG_PORT_EXPECTED" ] || die "Env file QA_PG_PORT must be $PG_PORT_EXPECTED."
  [ "${POSTGRES_DB:-}" = "$DB_NAME" ] || die "Env file POSTGRES_DB must be $DB_NAME."
  [ "${POSTGRES_USER:-}" = "$DB_OWNER" ] || die "Env file POSTGRES_USER must be $DB_OWNER."
  [ "${RUNTIME_DB_USER:-}" = "$DB_RUNTIME" ] || die "Env file RUNTIME_DB_USER must be $DB_RUNTIME."
  [ "${VITE_REAL_AUTH:-}" = "true" ] || die "QA stack must be built with VITE_REAL_AUTH=true."
  [ -n "${QA_INSTANCE:-}" ] || die "Env file is missing QA_INSTANCE."
  [ -n "${SECURITY_ENCRYPTION_KEY:-}" ] || die "Env file is missing SECURITY_ENCRYPTION_KEY."
  python3 - "$SECURITY_ENCRYPTION_KEY" <<'PY'
import re
import sys

value = sys.argv[1]
if not (re.fullmatch(r'[0-9a-f]{64}', value) or re.fullmatch(r'[A-Za-z0-9+/]{43}=', value)):
    raise SystemExit('SECURITY_ENCRYPTION_KEY must be 32-byte hex (64 chars) or base64.')
PY
  [ "${INTERNAL_SESSION_IDLE_HOURS:-}" = "0.5" ] || die "INTERNAL_SESSION_IDLE_HOURS must be 0.5."
}

build_tag() {
  local sha dirty
  sha="$(git rev-parse --short=7 HEAD)"
  dirty=""
  if [ -n "$(git status --porcelain -- src apps/api/src apps/api/migrations apps/api/Dockerfile \
      Dockerfile.web package.json package-lock.json deploy index.html vite.config.ts tsconfig.json 2>/dev/null)" ]; then
    dirty="-dirty"
  fi
  printf '%s%s' "$sha" "$dirty"
}

set_images() {
  TAG="$(build_tag)"
  export WEB_IMAGE="$PROJECT-web:$TAG"
  export API_IMAGE="$PROJECT-api:$TAG"
  export MIGRATE_IMAGE="$PROJECT-migrate:$TAG"
}

check_ownership() {
  local name inspect labels ids line cname qa_label workdir
  for name in "${PROJECT}_postgres_data" "${PROJECT}_media_data"; do
    if docker volume inspect "$name" >/dev/null 2>&1; then
      labels="$(docker volume inspect "$name" --format '{{json .Labels}}')"
      printf '%s' "$labels" | grep -q "\"$LABEL_KEY\":\"$QA_INSTANCE\"" \
        || die "Refusing unrecognized existing volume $name."
    fi
  done
  ids="$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT")"
  [ -z "$ids" ] && return 0
  # shellcheck disable=SC2086
  inspect="$(docker inspect --format "{{.Name}}|{{index .Config.Labels \"$LABEL_KEY\"}}|{{index .Config.Labels \"com.docker.compose.project.working_dir\"}}" $ids)"
  while IFS= read -r line; do
    [ -z "$line" ] && continue
    cname="${line%%|*}"
    qa_label="${line#*|}"; qa_label="${qa_label%%|*}"
    workdir="${line##*|}"
    [ "$qa_label" = "$QA_INSTANCE" ] || die "Refusing foreign container $cname in project $PROJECT."
    [ "$workdir" = "$ROOT_DIR" ] || die "Refusing container $cname from another worktree ($workdir)."
  done <<< "$inspect"
}

check_ports() {
  local port owner
  for port in "$WEB_PORT_EXPECTED" "$PG_PORT_EXPECTED"; do
    if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
      owner="$(docker ps --filter "label=com.docker.compose.project=$PROJECT" --format '{{.Ports}}' | grep -F ":$port->" || true)"
      [ -n "$owner" ] || die "Port $port is in use by a non-QA process or another project."
    fi
  done
}

container_id() {
  docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" \
    --filter "label=com.docker.compose.service=$1" | head -n 1
}

verify() {
  local ok=0 svc id state health expected actual count ports bundle found asset html assets js
  for svc in db api web; do
    id="$(container_id "$svc")"
    if [ -z "$id" ]; then
      say "  x $svc container missing"; ok=1; continue
    fi
    state="$(docker inspect --format '{{.State.Status}}' "$id")"
    health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$id")"
    if [ "$state" = "running" ] && [ "$health" = "healthy" ]; then
      say "  ok $svc running/healthy"
    else
      say "  x $svc state=$state health=$health"; ok=1
    fi
  done
  id="$(container_id migrate)"
  if [ -z "$id" ]; then
    say "  x migrate container missing"; ok=1
  else
    state="$(docker inspect --format '{{.State.Status}}' "$id")"
    health="$(docker inspect --format '{{.State.ExitCode}}' "$id")"
    if [ "$state" = "exited" ] && [ "$health" = "0" ]; then
      say "  ok migrate exited 0"
    else
      say "  x migrate state=$state exit=$health"; ok=1
    fi
  fi

  ports="$(docker ps --filter "label=com.docker.compose.project=$PROJECT" --format '{{.Ports}}')"
  printf '%s\n' "$ports" | grep -q "127.0.0.1:$WEB_PORT_EXPECTED->80/tcp" \
    && say "  ok web port 127.0.0.1:$WEB_PORT_EXPECTED->80" || { say "  x web port mapping missing"; ok=1; }
  printf '%s\n' "$ports" | grep -q "127.0.0.1:$PG_PORT_EXPECTED->5432/tcp" \
    && say "  ok postgres port 127.0.0.1:$PG_PORT_EXPECTED->5432" || { say "  x postgres port mapping missing"; ok=1; }

  expected="$(python3 - "$ROOT_DIR" <<'PY'
import hashlib
import pathlib
import re
import sys

root = pathlib.Path(sys.argv[1])
for path in sorted((root / 'apps/api/migrations').glob('*.sql')):
    if re.fullmatch(r'[0-9]{3}_[a-zA-Z0-9_-]+\.sql', path.name):
        print(f'{path.name}|{hashlib.sha256(path.read_bytes()).hexdigest()}')
PY
)"
  actual="$(compose exec -T db psql -X -At -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
    -c 'SELECT version,checksum FROM schema_migrations ORDER BY version' 2>/dev/null | tr -d '\r' || true)"
  migration_check="$(python3 - "$expected" "$actual" <<'PY'
import sys

expected = [line for line in sys.argv[1].splitlines() if line]
actual = [line for line in sys.argv[2].splitlines() if line]
if expected == actual:
    print('ok|' + str(len(expected)))
elif actual and expected[:len(actual)] == actual:
    pending = [entry.split('|')[0] for entry in expected[len(actual):]]
    print('pending|' + ' '.join(pending))
else:
    print('mismatch|' + f'{len(actual)}/{len(expected)}')
PY
)"
  case "$migration_check" in
    ok\|*) say "  ok schema migrations ($(printf '%s' "$migration_check" | cut -d'|' -f2) files, checksums match)";;
    pending\|*) say "  x pending migrations: $(printf '%s' "$migration_check" | cut -d'|' -f2) (image $TAG predates current source; run qa-stack.sh up to rebuild)"; ok=1;;
    *) say "  x migration checksum mismatch ($(printf '%s' "$migration_check" | cut -d'|' -f2))"; ok=1;;
  esac

  if curl -fsS --max-time 10 "$BASE_URL/api/health" 2>/dev/null | grep -q '"status":"ok"'; then
    say "  ok /api/health"
  else
    say "  x /api/health"; ok=1
  fi
  if curl -fsS --max-time 10 "$BASE_URL/api/ready" 2>/dev/null | grep -q '"status":"ready"'; then
    say "  ok /api/ready"
  else
    say "  x /api/ready"; ok=1
  fi
  if [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$BASE_URL/api/auth/session" || true)" = "401" ]; then
    say "  ok anonymous /api/auth/session rejected (401)"
  else
    say "  x anonymous /api/auth/session was not 401"; ok=1
  fi

  html="$(curl -fsS --max-time 10 "$BASE_URL/" 2>/dev/null || true)"
  assets="$(printf '%s' "$html" | grep -oE 'src="/assets/[A-Za-z0-9_.-]+\.js"' | sed -E 's/src="([^"]+)"/\1/' || true)"
  bundle=0
  for asset in $assets; do
    if curl -fsS --max-time 15 "$BASE_URL$asset" 2>/dev/null | grep -q 'real-auth-login'; then
      bundle=1
      break
    fi
  done
  if [ "$bundle" = "1" ]; then
    say "  ok Real-auth login bundle embedded in web build"
  else
    say "  x web bundle does not contain real-auth-login (VITE_REAL_AUTH not true?)"; ok=1
  fi
  return "$ok"
}

print_status() {
  local head dirty_state
  head="$(git rev-parse --short=7 HEAD)"
  dirty_state="clean"
  [ "$TAG" = "$head" ] || dirty_state="dirty worktree"
  say "Project: $PROJECT · image tag: $TAG · source: HEAD $head ($dirty_state)"
  say "Web:     $BASE_URL (loopback only)"
  say "PG:      127.0.0.1:$PG_PORT_EXPECTED · db=$POSTGRES_DB · runtime user=$RUNTIME_DB_USER"
  say "Env:     $ENV_FILE (0600, not printed)"
  [ -e "$ACCOUNTS_FILE" ] && say "Accounts: $ACCOUNTS_FILE (0600, not printed)"
  compose ps -a 2>/dev/null || true
}

cmd_up() {
  require_commands
  ensure_docker
  ensure_env_file
  set_images
  check_ownership
  check_ports
  case "$TAG" in
    *-dirty) say "WARNING: building uncommitted worktree changes (tag $TAG); this is not a committed baseline.";;
  esac
  say "Building $PROJECT at $TAG (Real auth only; source changes after build require re-run)..."
  compose build migrate api web
  if [ "$TAG" != "$(build_tag)" ]; then
    die "Source changed during build; run up again."
  fi
  say "Starting isolated stack (db -> migrate -> api -> web)..."
  compose up -d --no-build --wait --wait-timeout 240 web
  say "Verifying isolated Real stack..."
  verify || die "Verification failed. See the x lines above; volumes are retained."
  print_status
  say "Next: scripts/v1/qa-e2e.sh [spec files...] to seed fresh accounts and run Real Playwright."
}

cmd_status() {
  require_commands
  ensure_docker
  ensure_env_file
  set_images
  check_ownership
  say "Verifying isolated Real stack..."
  verify || die "Verification failed. See the x lines above; volumes are retained."
  print_status
}

cmd_stop() {
  require_commands
  ensure_docker
  ensure_env_file
  check_ownership
  compose stop web api db
  say "QA stack stopped. Containers and volumes retained (no volume was removed)."
}

cmd_env() {
  ensure_env_file
  say "ENV_FILE=$ENV_FILE"
  say "ACCOUNTS_FILE=$ACCOUNTS_FILE"
  say "PROJECT=$PROJECT"
  say "BASE_URL=$BASE_URL"
}

usage() {
  cat <<'EOF'
Usage:
  scripts/v1/qa-stack.sh up       # create/validate env, build current HEAD, start, verify
  scripts/v1/qa-stack.sh status   # verify and list this project's containers
  scripts/v1/qa-stack.sh stop     # stop this project's containers, keep volumes
  scripts/v1/qa-stack.sh env      # print private env/accounts file locations (no secrets)
EOF
}

case "${1:-}" in
  up) cmd_up ;;
  status) cmd_status ;;
  stop) cmd_stop ;;
  env) cmd_env ;;
  *) usage; exit 1 ;;
esac
