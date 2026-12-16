#!/usr/bin/env bash
# Seed fresh random QA accounts on the isolated Real stack and run Real Playwright.
#
# Requires `scripts/v1/qa-stack.sh up` (project akdv1-p022-qa, web 127.0.0.1:18090).
# Every run creates new random internal/customer accounts so mutable test state
# (password changes, brand grants, carts, orders) never leaks between runs.
# Credentials are written only to a 0600 file; passwords are never printed.
#
# Usage:
#   scripts/v1/qa-e2e.sh [spec files or Playwright args...]
#   scripts/v1/qa-e2e.sh --seed-only
#
# Examples:
#   scripts/v1/qa-e2e.sh tests/e2e-real/real-catalog.spec.ts tests/e2e-real/real-orders.spec.ts
#   scripts/v1/qa-e2e.sh --seed-only
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

# Defaults are the QA profile; scripts/v1/rc-e2e.sh supplies the RC profile via
# the same QA_STACK_* overrides used by qa-stack.sh.
PROJECT="${QA_STACK_PROJECT:-akdv1-p022-qa}"
WEB_PORT_EXPECTED="${QA_STACK_WEB_PORT:-18090}"
ENV_FILE="${QA_STACK_ENV_FILE:-$ROOT_DIR/.env.v1-qa-$PROJECT}"
ACCOUNTS_FILE="$ENV_FILE.accounts"
BASE_URL="${QA_STACK_BASE_URL:-http://127.0.0.1:$WEB_PORT_EXPECTED}"
QA_COMPOSE_OVERRIDE="${QA_STACK_COMPOSE_OVERRIDE:-$ROOT_DIR/scripts/v1/qa.compose.yml}"
COMPOSE_FILES=(-f "$ROOT_DIR/docker-compose.yml" -f "$QA_COMPOSE_OVERRIDE")

say() { printf '%s\n' "$*"; }
fail() { printf 'QA e2e stopped: %s\n' "$*" >&2; exit 1; }

compose() {
  docker compose -p "$PROJECT" --env-file "$ENV_FILE" "${COMPOSE_FILES[@]}" "$@"
}

[ -f "$ENV_FILE" ] || fail "Missing $ENV_FILE. Run scripts/v1/qa-stack.sh up first."
python3 - "$ENV_FILE" <<'PY'
import os
import stat
import sys

st = os.lstat(sys.argv[1])
if not stat.S_ISREG(st.st_mode) or st.st_uid != os.getuid() or (st.st_mode & 0o777) != 0o600:
    raise SystemExit('QA env file must be a regular owner-only 0600 file: ' + sys.argv[1])
PY
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a
[ "${COMPOSE_PROJECT_NAME:-}" = "$PROJECT" ] || fail "Env file project must be $PROJECT."
[ "${WEB_PORT:-}" = "$WEB_PORT_EXPECTED" ] || fail "Env file WEB_PORT must be $WEB_PORT_EXPECTED."
[ "${VITE_REAL_AUTH:-}" = "true" ] || fail "QA stack must use Real auth."

if ! curl -fsS --max-time 10 "$BASE_URL/api/ready" 2>/dev/null | grep -q '"status":"ready"'; then
  fail "Stack is not ready at $BASE_URL. Run scripts/v1/qa-stack.sh up first."
fi

SEED_ONLY=0
if [ "${1:-}" = "--seed-only" ]; then
  SEED_ONLY=1
  shift
fi

# shellcheck source=scripts/v1/mfa-e2e-lib.sh
. "$ROOT_DIR/scripts/v1/mfa-e2e-lib.sh"

QA_MFA_STATE_FILE="${QA_MFA_STATE_FILE:-${TMPDIR:-/tmp}/akdv1-qa-${PROJECT}-mfa-state.json}"
export QA_MFA_STATE_FILE
rm -f "$QA_MFA_STATE_FILE"
JAR="$(mktemp "${TMPDIR:-/tmp}/akdv1-qa-cookies.XXXXXX")"
JAR_SALES="$(mktemp "${TMPDIR:-/tmp}/akdv1-qa-sales-cookies.XXXXXX")"
JAR_BUSINESS="$(mktemp "${TMPDIR:-/tmp}/akdv1-qa-business-cookies.XXXXXX")"
chmod 600 "$JAR" "$JAR_SALES" "$JAR_BUSINESS"
trap 'rm -f "$JAR" "$JAR_SALES" "$JAR_BUSINESS"' EXIT

random_password() { random_e2e_password; }

BASE="$(python3 -c 'import secrets; print(secrets.randbelow(900000) + 100000)')"
STAMP="$(date +%s)${BASE}"
ADMIN_EMAIL="e2e-admin-${STAMP}@example.test"
ADMIN_PASSWORD="$(random_password)"
BUSINESS_ADMIN_EMAIL="e2e-business-admin-${STAMP}@example.test"
BUSINESS_ADMIN_PASSWORD="$(random_password)"
SALES_EMAIL="e2e-sales-${STAMP}@example.test"
SALES_PASSWORD="$(random_password)"
CUSTOMER_CODE="C$(printf '%06d' $((BASE % 900000)))"
MOBILE_CODE="C$(printf '%06d' $(((BASE + 1) % 900000)))"
ORDER_CODE="C$(printf '%06d' $(((BASE + 2) % 900000)))"
ORDER_MOBILE_CODE="C$(printf '%06d' $(((BASE + 3) % 900000)))"

json_field() { python3 -c 'import sys,json; print(json.load(sys.stdin)[sys.argv[1]])' "$1"; }

say "Creating fresh internal admin, salesperson and business administrator..."
printf '%s\n' "$ADMIN_PASSWORD" | compose exec -T \
  -e MIGRATION_DATABASE_URL="$MIGRATION_DATABASE_URL" \
  api node apps/api/dist/auth/create-admin.js \
  --email "$ADMIN_EMAIL" --name "E2E Admin" --password-stdin --no-must-change >/dev/null
printf '%s\n' "$SALES_PASSWORD" | compose exec -T \
  -e MIGRATION_DATABASE_URL="$MIGRATION_DATABASE_URL" \
  api node apps/api/dist/auth/create-admin.js \
  --email "$SALES_EMAIL" --name "E2E Sales" --password-stdin --no-must-change --role sales >/dev/null
printf '%s\n' "$BUSINESS_ADMIN_PASSWORD" | compose exec -T \
  -e MIGRATION_DATABASE_URL="$MIGRATION_DATABASE_URL" \
  api node apps/api/dist/auth/create-admin.js \
  --email "$BUSINESS_ADMIN_EMAIL" --name "E2E Business Admin" --password-stdin --no-must-change --role business_admin >/dev/null

# P09: a fresh internal admin that is NOT pre-enrolled. The P09 E2E spec uses
# it to exercise the real first-time TOTP enrollment + recovery-code UI.
FRESH_ADMIN_EMAIL="e2e-fresh-admin-${STAMP}@example.test"
FRESH_ADMIN_PASSWORD="$(random_password)"
printf '%s\n' "$FRESH_ADMIN_PASSWORD" | compose exec -T \
  -e MIGRATION_DATABASE_URL="$MIGRATION_DATABASE_URL" \
  api node apps/api/dist/auth/create-admin.js \
  --email "$FRESH_ADMIN_EMAIL" --name "E2E Fresh Admin" --password-stdin >/dev/null

TOKEN="$(curl -fsS -c "$JAR" "$BASE_URL/api/auth/csrf" | python3 -c 'import sys,json; print(json.load(sys.stdin)["csrfToken"])')"
say "Enrolling random internal accounts with real TOTP (P09)..."
enroll_internal_account "$BASE_URL" "$JAR" "$TOKEN" "$ADMIN_EMAIL" "$ADMIN_PASSWORD"
ADMIN_COOKIE="$(jar_cookie_header "$JAR")"
ADMIN_CSRF="$(jar_csrf_token "$JAR")"
SALES_TOKEN="$(curl -fsS -c "$JAR_SALES" "$BASE_URL/api/auth/csrf" | python3 -c 'import sys,json; print(json.load(sys.stdin)["csrfToken"])')"
enroll_internal_account "$BASE_URL" "$JAR_SALES" "$SALES_TOKEN" "$SALES_EMAIL" "$SALES_PASSWORD"
BUSINESS_TOKEN="$(curl -fsS -c "$JAR_BUSINESS" "$BASE_URL/api/auth/csrf" | python3 -c 'import sys,json; print(json.load(sys.stdin)["csrfToken"])')"
enroll_internal_account "$BASE_URL" "$JAR_BUSINESS" "$BUSINESS_TOKEN" "$BUSINESS_ADMIN_EMAIL" "$BUSINESS_ADMIN_PASSWORD"

create_customer() {
  local code="$1" sales_user_id="${2:-}" payload
  payload="$(python3 - "$code" "$sales_user_id" <<'PY'
import json
import sys

code, sales = sys.argv[1], sys.argv[2]
data = {
    "customerCode": code,
    "shortName": f"QA Customer {code}",
    "countryAlpha3": "USA",
    "brandIds": ["brand-aoking"],
}
if sales:
    data["assignedSalesUserId"] = sales
print(json.dumps(data))
PY
)"
  curl -fsS -b "$JAR" -c "$JAR" \
    -H 'Content-Type: application/json' -H "X-CSRF-Token: $TOKEN" \
    -d "$payload" "$BASE_URL/api/admin/companies"
}

create_subaccount() {
  curl -fsS -b "$JAR" -c "$JAR" \
    -H 'Content-Type: application/json' -H "X-CSRF-Token: $TOKEN" \
    -d '{}' "$BASE_URL/api/admin/companies/$1/accounts"
}

grant_buyer() {
  local username="$1" lookup company_id user_id key
  lookup="$(curl -fsS -b "$JAR" -c "$JAR" "$BASE_URL/api/admin/buyer-confirmation-accounts")"
  read -r company_id user_id < <(printf '%s' "$lookup" | python3 -c "
import sys, json
username = sys.argv[1]
for company in json.load(sys.stdin)['companies']:
    for account in company['accounts']:
        if account['username'] == username:
            print(company['companyId'], account['customerUserId'])
            raise SystemExit
raise SystemExit('buyer account not found: ' + username)
" "$username")
  key="buyer-${STAMP}-${username}"
  curl -fsS -o /dev/null -b "$JAR" -c "$JAR" \
    -H 'Content-Type: application/json' -H "X-CSRF-Token: $TOKEN" \
    -d "{\"customerUserId\":\"$user_id\",\"idempotencyKey\":\"$key\"}" \
    "$BASE_URL/api/admin/companies/$company_id/buyer-authorizations"
}

say "Creating desktop and mobile customer companies..."
DESKTOP_JSON="$(create_customer "$CUSTOMER_CODE")"
CUSTOMER_USERNAME="$(printf '%s' "$DESKTOP_JSON" | json_field primaryUsername)"
CUSTOMER_PASSWORD="$(printf '%s' "$DESKTOP_JSON" | json_field temporaryPassword)"
MOBILE_JSON="$(create_customer "$MOBILE_CODE")"
CUSTOMER_USERNAME_MOBILE="$(printf '%s' "$MOBILE_JSON" | json_field primaryUsername)"
CUSTOMER_PASSWORD_MOBILE="$(printf '%s' "$MOBILE_JSON" | json_field temporaryPassword)"

SALES_ID="$(curl -fsS -b "$JAR" -c "$JAR" "$BASE_URL/api/admin/sales-users" \
  | python3 -c "import sys,json; print(next(u['id'] for u in json.load(sys.stdin)['users'] if u['email']=='$SALES_EMAIL'))")"

say "Creating order-flow companies with A/B accounts and buyer authority..."
ORDER_JSON="$(create_customer "$ORDER_CODE" "$SALES_ID")"
ORDER_COMPANY_ID="$(printf '%s' "$ORDER_JSON" | python3 -c 'import sys,json; print(json.load(sys.stdin)["company"]["id"])')"
ORDER_CUSTOMER_USERNAME="$(printf '%s' "$ORDER_JSON" | json_field primaryUsername)"
ORDER_CUSTOMER_PASSWORD="$(printf '%s' "$ORDER_JSON" | json_field temporaryPassword)"
ORDER_B_JSON="$(create_subaccount "$ORDER_COMPANY_ID")"
ORDER_CUSTOMER_B_USERNAME="$(printf '%s' "$ORDER_B_JSON" | json_field username)"
ORDER_CUSTOMER_B_PASSWORD="$(printf '%s' "$ORDER_B_JSON" | json_field temporaryPassword)"

ORDER_MOBILE_JSON="$(create_customer "$ORDER_MOBILE_CODE" "$SALES_ID")"
ORDER_MOBILE_COMPANY_ID="$(printf '%s' "$ORDER_MOBILE_JSON" | python3 -c 'import sys,json; print(json.load(sys.stdin)["company"]["id"])')"
ORDER_CUSTOMER_USERNAME_MOBILE="$(printf '%s' "$ORDER_MOBILE_JSON" | json_field primaryUsername)"
ORDER_CUSTOMER_PASSWORD_MOBILE="$(printf '%s' "$ORDER_MOBILE_JSON" | json_field temporaryPassword)"
ORDER_B_MOBILE_JSON="$(create_subaccount "$ORDER_MOBILE_COMPANY_ID")"
ORDER_CUSTOMER_B_USERNAME_MOBILE="$(printf '%s' "$ORDER_B_MOBILE_JSON" | json_field username)"
ORDER_CUSTOMER_B_PASSWORD_MOBILE="$(printf '%s' "$ORDER_B_MOBILE_JSON" | json_field temporaryPassword)"

grant_buyer "$ORDER_CUSTOMER_USERNAME"
grant_buyer "$ORDER_CUSTOMER_USERNAME_MOBILE"

# Secrets stay in a 0600 file; printf '%s' never expands passwords containing $.
(
  umask 077
  {
    printf '# QA Real E2E accounts for %s (project %s)\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$PROJECT"
    printf '# SECRETS: do not commit, paste or share. Generated fresh for this run.\n'
    printf '# Playwright changes the customer/order passwords during the run; run --seed-only for manual login.\n'
    printf "QA_BASE_URL='%s'\n" "$BASE_URL"
    printf "REAL_E2E_ADMIN_EMAIL='%s'\n" "$ADMIN_EMAIL"
    printf "REAL_E2E_ADMIN_PASSWORD='%s'\n" "$ADMIN_PASSWORD"
    printf "REAL_E2E_ADMIN_COMPANY_CODE='%s'\n" "$CUSTOMER_CODE"
    printf "REAL_E2E_CUSTOMER_USERNAME='%s'\n" "$CUSTOMER_USERNAME"
    printf "REAL_E2E_CUSTOMER_PASSWORD='%s'\n" "$CUSTOMER_PASSWORD"
    printf "REAL_E2E_CUSTOMER_USERNAME_MOBILE='%s'\n" "$CUSTOMER_USERNAME_MOBILE"
    printf "REAL_E2E_CUSTOMER_PASSWORD_MOBILE='%s'\n" "$CUSTOMER_PASSWORD_MOBILE"
    printf "REAL_E2E_SALES_EMAIL='%s'\n" "$SALES_EMAIL"
    printf "REAL_E2E_SALES_PASSWORD='%s'\n" "$SALES_PASSWORD"
    printf "REAL_E2E_BUSINESS_ADMIN_EMAIL='%s'\n" "$BUSINESS_ADMIN_EMAIL"
    printf "REAL_E2E_BUSINESS_ADMIN_PASSWORD='%s'\n" "$BUSINESS_ADMIN_PASSWORD"
    printf "REAL_E2E_ORDER_CUSTOMER_USERNAME='%s'\n" "$ORDER_CUSTOMER_USERNAME"
    printf "REAL_E2E_ORDER_CUSTOMER_PASSWORD='%s'\n" "$ORDER_CUSTOMER_PASSWORD"
    printf "REAL_E2E_ORDER_CUSTOMER_B_USERNAME='%s'\n" "$ORDER_CUSTOMER_B_USERNAME"
    printf "REAL_E2E_ORDER_CUSTOMER_B_PASSWORD='%s'\n" "$ORDER_CUSTOMER_B_PASSWORD"
    printf "REAL_E2E_ORDER_CUSTOMER_USERNAME_MOBILE='%s'\n" "$ORDER_CUSTOMER_USERNAME_MOBILE"
    printf "REAL_E2E_ORDER_CUSTOMER_PASSWORD_MOBILE='%s'\n" "$ORDER_CUSTOMER_PASSWORD_MOBILE"
    printf "REAL_E2E_ORDER_CUSTOMER_B_USERNAME_MOBILE='%s'\n" "$ORDER_CUSTOMER_B_USERNAME_MOBILE"
    printf "REAL_E2E_ORDER_CUSTOMER_B_PASSWORD_MOBILE='%s'\n" "$ORDER_CUSTOMER_B_PASSWORD_MOBILE"
    printf "REAL_E2E_FRESH_ADMIN_EMAIL='%s'\n" "$FRESH_ADMIN_EMAIL"
    printf "REAL_E2E_FRESH_ADMIN_PASSWORD='%s'\n" "$FRESH_ADMIN_PASSWORD"
    printf "REAL_E2E_ADMIN_COOKIE='%s'\n" "$ADMIN_COOKIE"
    printf "REAL_E2E_ADMIN_CSRF='%s'\n" "$ADMIN_CSRF"
    printf "QA_MFA_STATE_FILE='%s'\n" "$QA_MFA_STATE_FILE"
  } > "$ACCOUNTS_FILE"
)
chmod 600 "$ACCOUNTS_FILE"

say "Accounts created and TOTP-enrolled: admin=$ADMIN_EMAIL sales=$SALES_EMAIL companies=$CUSTOMER_CODE/$MOBILE_CODE/$ORDER_CODE/$ORDER_MOBILE_CODE"
say "Fresh (not yet 2FA-enrolled) internal admin for P09 UI enrollment: $FRESH_ADMIN_EMAIL"
say "Credentials saved to $ACCOUNTS_FILE (0600, not printed); TOTP state: $QA_MFA_STATE_FILE (0600, not printed)."

if [ "$SEED_ONLY" = "1" ]; then
  say "Seed complete. Manual login: $BASE_URL — use the fresh admin credentials from the 0600 accounts file for first-time 2FA enrollment, or the pre-enrolled admin (TOTP secret in the 0600 state file via scripts/v1/totp.mjs)."
  exit 0
fi

say "Running Real Playwright..."
# Load the freshly generated REAL_E2E_* values from the 0600 accounts file.
set -a
# shellcheck disable=SC1090
. "$ACCOUNTS_FILE"
set +a
export REAL_E2E_BASE_URL="$BASE_URL"
for required in REAL_E2E_ADMIN_EMAIL REAL_E2E_ADMIN_PASSWORD REAL_E2E_CUSTOMER_USERNAME \
  REAL_E2E_CUSTOMER_PASSWORD REAL_E2E_CUSTOMER_USERNAME_MOBILE REAL_E2E_CUSTOMER_PASSWORD_MOBILE \
  REAL_E2E_SALES_EMAIL REAL_E2E_SALES_PASSWORD REAL_E2E_BUSINESS_ADMIN_EMAIL \
  REAL_E2E_BUSINESS_ADMIN_PASSWORD REAL_E2E_ORDER_CUSTOMER_USERNAME REAL_E2E_ORDER_CUSTOMER_PASSWORD \
  REAL_E2E_ORDER_CUSTOMER_B_USERNAME REAL_E2E_ORDER_CUSTOMER_B_PASSWORD \
  REAL_E2E_ORDER_CUSTOMER_USERNAME_MOBILE REAL_E2E_ORDER_CUSTOMER_PASSWORD_MOBILE \
  REAL_E2E_ORDER_CUSTOMER_B_USERNAME_MOBILE REAL_E2E_ORDER_CUSTOMER_B_PASSWORD_MOBILE \
  REAL_E2E_FRESH_ADMIN_EMAIL REAL_E2E_FRESH_ADMIN_PASSWORD REAL_E2E_ADMIN_COOKIE REAL_E2E_ADMIN_CSRF; do
  [ -n "${!required:-}" ] || fail "Missing $required after seeding."
done

npx playwright test --config=playwright.real.config.ts "$@"
