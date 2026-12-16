#!/usr/bin/env bash
# RC profile wrapper around the QA stack tooling (independent project/port/DB/
# volumes/env file; never touches 8087/8088/18889/55489/55490/55491).
#
# Fixed resources: project `akdv1-v1-rc`, web 127.0.0.1:8090, PostgreSQL
# 127.0.0.1:55492, DB `akdv1_v1_rc`, owner `akdv1_rc_owner`, runtime
# `akdv1_rc_runtime`, volumes `akdv1-v1-rc_{postgres,media}_data`, private env
# `.env.v1-rc` (0600) and `.env.v1-rc.accounts` (0600).
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"
export QA_STACK_PROJECT="akdv1-v1-rc"
export QA_STACK_WEB_PORT="8090"
export QA_STACK_PG_PORT="55492"
export QA_STACK_DB="akdv1_v1_rc"
export QA_STACK_DB_OWNER="akdv1_rc_owner"
export QA_STACK_DB_RUNTIME="akdv1_rc_runtime"
export QA_STACK_LABEL_KEY="com.aoking.direct.rc"
export QA_STACK_ENV_FILE="$ROOT_DIR/.env.v1-rc"
export QA_STACK_COMPOSE_OVERRIDE="$ROOT_DIR/scripts/v1/rc.compose.yml"
export QA_STACK_BASE_URL="http://127.0.0.1:8090"
exec "$ROOT_DIR/scripts/v1/qa-stack.sh" "$@"
