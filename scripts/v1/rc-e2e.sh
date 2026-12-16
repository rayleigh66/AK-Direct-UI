#!/usr/bin/env bash
# Seed fresh random RC accounts and run Real Playwright against the isolated
# RC stack (`akdv1-v1-rc`, 127.0.0.1:8090). Same options as qa-e2e.sh.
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
export QA_MFA_STATE_FILE="${QA_MFA_STATE_FILE:-${TMPDIR:-/tmp}/akdv1-rc-mfa-state.json}"
exec "$ROOT_DIR/scripts/v1/qa-e2e.sh" "$@"
