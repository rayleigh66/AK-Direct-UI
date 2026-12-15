#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

# Capture explicit caller overrides before .env is sourced. Without an
# override, the values from .env and the Compose defaults are preserved so the
# script checks the stack that was actually started (CI uses the default
# project and port 18080). Local 4B-05 isolation still works by exporting the
# overrides below.
E2E_PROJECT_OVERRIDE="${COMPOSE_PROJECT_NAME:-}"
E2E_API_IMAGE_OVERRIDE="${API_IMAGE:-}"
E2E_MIGRATE_IMAGE_OVERRIDE="${MIGRATE_IMAGE:-}"
E2E_WEB_IMAGE_OVERRIDE="${WEB_IMAGE:-}"
E2E_WEB_PORT_OVERRIDE="${WEB_PORT:-}"
E2E_BASE_URL_OVERRIDE="${BASE_URL:-}"

STAMP="$(date +%s)"
ADMIN_EMAIL="e2e-admin-${STAMP}@example.test"
BUSINESS_ADMIN_EMAIL="e2e-business-admin-${STAMP}@example.test"
FRESH_ADMIN_EMAIL="e2e-fresh-admin-${STAMP}@example.test"
CUSTOMER_CODE="C$(printf '%06d' $(( (STAMP % 900000) + 100000 )))"
JAR="$(mktemp "${TMPDIR:-/tmp}/aoking-real-e2e-cookies.XXXXXX")"
JAR_SALES="$(mktemp "${TMPDIR:-/tmp}/aoking-real-e2e-sales-cookies.XXXXXX")"
JAR_BUSINESS="$(mktemp "${TMPDIR:-/tmp}/aoking-real-e2e-business-cookies.XXXXXX")"
chmod 600 "$JAR" "$JAR_SALES" "$JAR_BUSINESS"
trap 'rm -f "$JAR" "$JAR_SALES" "$JAR_BUSINESS"' EXIT

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi

# Explicit caller overrides take precedence over .env; otherwise keep the
# sourced .env values and let Compose fall back to its defaults.
if [ -n "$E2E_PROJECT_OVERRIDE" ]; then
  export COMPOSE_PROJECT_NAME="$E2E_PROJECT_OVERRIDE"
fi
if [ -n "$E2E_API_IMAGE_OVERRIDE" ]; then
  export API_IMAGE="$E2E_API_IMAGE_OVERRIDE"
fi
if [ -n "$E2E_MIGRATE_IMAGE_OVERRIDE" ]; then
  export MIGRATE_IMAGE="$E2E_MIGRATE_IMAGE_OVERRIDE"
fi
if [ -n "$E2E_WEB_IMAGE_OVERRIDE" ]; then
  export WEB_IMAGE="$E2E_WEB_IMAGE_OVERRIDE"
fi
if [ -n "$E2E_WEB_PORT_OVERRIDE" ]; then
  export WEB_PORT="$E2E_WEB_PORT_OVERRIDE"
fi

# This script only verifies an already-running Real-auth stack; it does not
# build or start one. Derive BASE_URL from the port Compose was started with,
# falling back to the legacy CI port when no port is configured.
BASE_URL="${E2E_BASE_URL_OVERRIDE:-${BASE_URL:-http://127.0.0.1:${WEB_PORT:-18080}}}"

# P09: real TOTP enrollment/verification. Secrets come from the real
# /api/auth/mfa/enroll/start response and are stored only in a 0600 state file;
# no fixed secret or bypass is used.
# shellcheck source=scripts/v1/mfa-e2e-lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/v1/mfa-e2e-lib.sh"
QA_MFA_STATE_FILE="${QA_MFA_STATE_FILE:-${TMPDIR:-/tmp}/aoking-real-e2e-mfa-state.json}"
export QA_MFA_STATE_FILE
rm -f "$QA_MFA_STATE_FILE"
ADMIN_PASSWORD="$(random_e2e_password)"
BUSINESS_ADMIN_PASSWORD="$(random_e2e_password)"
SALES_PASSWORD="$(random_e2e_password)"
FRESH_ADMIN_PASSWORD="$(random_e2e_password)"

echo "Checking stack readiness at $BASE_URL ..."
curl -fsS --max-time 10 "$BASE_URL/api/ready" | grep -q '"status":"ready"' || {
  echo "The stack is not ready. Start it with VITE_REAL_AUTH=true and try again." >&2
  exit 1
}

echo "Creating a fresh internal admin (no fixed/default password)..."
printf '%s\n' "$ADMIN_PASSWORD" | docker compose exec -T \
  -e MIGRATION_DATABASE_URL="${MIGRATION_DATABASE_URL:?MIGRATION_DATABASE_URL is required}" \
  api node apps/api/dist/auth/create-admin.js \
  --email "$ADMIN_EMAIL" --name "E2E Admin" --password-stdin --no-must-change >/dev/null

TOKEN="$(curl -fsS -c "$JAR" "$BASE_URL/api/auth/csrf" | python3 -c 'import sys,json; print(json.load(sys.stdin)["csrfToken"])')"
echo "Enrolling the internal admin with real TOTP (P09)..."
enroll_internal_account "$BASE_URL" "$JAR" "$TOKEN" "$ADMIN_EMAIL" "$ADMIN_PASSWORD"
ADMIN_COOKIE="$(jar_cookie_header "$JAR")"
ADMIN_CSRF="$(jar_csrf_token "$JAR")"

create_customer() {
  local code="$1"
  local sales_user_id="${2:-}"
  local sales_field=""
  local json
  if [ -n "$sales_user_id" ]; then
    sales_field=",\"assignedSalesUserId\":\"$sales_user_id\""
  fi
  json="$(curl -fsS -b "$JAR" -c "$JAR" \
    -H 'Content-Type: application/json' -H "X-CSRF-Token: $TOKEN" \
    -d "{\"customerCode\":\"$code\",\"shortName\":\"E2E Customer $code\",\"countryAlpha3\":\"USA\",\"brandIds\":[\"brand-aoking\"]$sales_field}" \
    "$BASE_URL/api/admin/companies")"
  printf '%s' "$json"
}

create_subaccount() {
  local company_id="$1"
  curl -fsS -b "$JAR" -c "$JAR" \
    -H 'Content-Type: application/json' -H "X-CSRF-Token: $TOKEN" \
    -d '{}' \
    "$BASE_URL/api/admin/companies/$company_id/accounts"
}

json_field() {
  python3 -c "import sys,json; print(json.load(sys.stdin)[\"$1\"])"
}

echo "Creating desktop customer company $CUSTOMER_CODE ..."
DESKTOP_JSON="$(create_customer "$CUSTOMER_CODE")"
CUSTOMER_USERNAME="$(printf '%s' "$DESKTOP_JSON" | json_field primaryUsername)"
CUSTOMER_PASSWORD="$(printf '%s' "$DESKTOP_JSON" | json_field temporaryPassword)"

MOBILE_CODE="C$(printf '%06d' $(( ((STAMP + 1) % 900000) + 100000 )))"
echo "Creating mobile customer company $MOBILE_CODE ..."
MOBILE_JSON="$(create_customer "$MOBILE_CODE")"
CUSTOMER_USERNAME_MOBILE="$(printf '%s' "$MOBILE_JSON" | json_field primaryUsername)"
CUSTOMER_PASSWORD_MOBILE="$(printf '%s' "$MOBILE_JSON" | json_field temporaryPassword)"

# A dedicated salesperson is assigned to the order-flow companies so the
# Phase 4B-04 E2E can prove the assigned-customer data scope.
SALES_EMAIL="e2e-sales-${STAMP}@example.test"
echo "Creating an assigned salesperson ..."
printf '%s\n' "$SALES_PASSWORD" | docker compose exec -T \
  -e MIGRATION_DATABASE_URL="${MIGRATION_DATABASE_URL:?MIGRATION_DATABASE_URL is required}" \
  api node apps/api/dist/auth/create-admin.js \
  --email "$SALES_EMAIL" --name "E2E Sales" --password-stdin --no-must-change --role sales >/dev/null
SALES_ID="$(curl -fsS -b "$JAR" -c "$JAR" "$BASE_URL/api/admin/sales-users" \
  | python3 -c "import sys,json; print(next(u['id'] for u in json.load(sys.stdin)['users'] if u['email']=='$SALES_EMAIL'))")"
SALES_CSRF="$(curl -fsS -c "$JAR_SALES" "$BASE_URL/api/auth/csrf" | python3 -c 'import sys,json; print(json.load(sys.stdin)["csrfToken"])')"
enroll_internal_account "$BASE_URL" "$JAR_SALES" "$SALES_CSRF" "$SALES_EMAIL" "$SALES_PASSWORD"

echo "Creating a business administrator ..."
printf '%s\n' "$BUSINESS_ADMIN_PASSWORD" | docker compose exec -T \
  -e MIGRATION_DATABASE_URL="${MIGRATION_DATABASE_URL:?MIGRATION_DATABASE_URL is required}" \
  api node apps/api/dist/auth/create-admin.js \
  --email "$BUSINESS_ADMIN_EMAIL" --name "E2E Business Admin" --password-stdin --no-must-change \
  --role business_admin >/dev/null
BUSINESS_CSRF="$(curl -fsS -c "$JAR_BUSINESS" "$BASE_URL/api/auth/csrf" | python3 -c 'import sys,json; print(json.load(sys.stdin)["csrfToken"])')"
enroll_internal_account "$BASE_URL" "$JAR_BUSINESS" "$BUSINESS_CSRF" "$BUSINESS_ADMIN_EMAIL" "$BUSINESS_ADMIN_PASSWORD"

# P09 fresh internal admin: NOT pre-enrolled, must change password on first
# login. The P09 E2E spec uses it to exercise the real enrollment + recovery
# code UI, then the first-login reminder.
echo "Creating a fresh (not yet 2FA-enrolled) internal admin for P09 UI coverage ..."
printf '%s\n' "$FRESH_ADMIN_PASSWORD" | docker compose exec -T \
  -e MIGRATION_DATABASE_URL="${MIGRATION_DATABASE_URL:?MIGRATION_DATABASE_URL is required}" \
  api node apps/api/dist/auth/create-admin.js \
  --email "$FRESH_ADMIN_EMAIL" --name "E2E Fresh Admin" --password-stdin >/dev/null

grant_buyer() {
  local username="$1"
  local lookup user_id company_id key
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

ORDER_CODE="C$(printf '%06d' $(( ((STAMP + 2) % 900000) + 100000 )))"
echo "Creating order-flow customer company $ORDER_CODE ..."
ORDER_JSON="$(create_customer "$ORDER_CODE" "$SALES_ID")"
ORDER_COMPANY_ID="$(printf '%s' "$ORDER_JSON" | python3 -c 'import sys,json; print(json.load(sys.stdin)["company"]["id"])')"
ORDER_CUSTOMER_USERNAME="$(printf '%s' "$ORDER_JSON" | json_field primaryUsername)"
ORDER_CUSTOMER_PASSWORD="$(printf '%s' "$ORDER_JSON" | json_field temporaryPassword)"
ORDER_B_JSON="$(create_subaccount "$ORDER_COMPANY_ID")"
ORDER_CUSTOMER_B_USERNAME="$(printf '%s' "$ORDER_B_JSON" | json_field username)"
ORDER_CUSTOMER_B_PASSWORD="$(printf '%s' "$ORDER_B_JSON" | json_field temporaryPassword)"

ORDER_MOBILE_CODE="C$(printf '%06d' $(( ((STAMP + 3) % 900000) + 100000 )))"
echo "Creating mobile order-flow company $ORDER_MOBILE_CODE ..."
ORDER_MOBILE_JSON="$(create_customer "$ORDER_MOBILE_CODE" "$SALES_ID")"
ORDER_MOBILE_COMPANY_ID="$(printf '%s' "$ORDER_MOBILE_JSON" | python3 -c 'import sys,json; print(json.load(sys.stdin)["company"]["id"])')"
ORDER_CUSTOMER_USERNAME_MOBILE="$(printf '%s' "$ORDER_MOBILE_JSON" | json_field primaryUsername)"
ORDER_CUSTOMER_PASSWORD_MOBILE="$(printf '%s' "$ORDER_MOBILE_JSON" | json_field temporaryPassword)"
ORDER_B_MOBILE_JSON="$(create_subaccount "$ORDER_MOBILE_COMPANY_ID")"
ORDER_CUSTOMER_B_USERNAME_MOBILE="$(printf '%s' "$ORDER_B_MOBILE_JSON" | json_field username)"
ORDER_CUSTOMER_B_PASSWORD_MOBILE="$(printf '%s' "$ORDER_B_MOBILE_JSON" | json_field temporaryPassword)"

echo "Granting buyer confirmation authority to the desktop and mobile A accounts ..."
grant_buyer "$ORDER_CUSTOMER_USERNAME"
grant_buyer "$ORDER_CUSTOMER_USERNAME_MOBILE"

echo "Running real-auth Playwright flow ..."
REAL_E2E_BASE_URL="$BASE_URL" \
REAL_E2E_ADMIN_EMAIL="$ADMIN_EMAIL" \
REAL_E2E_ADMIN_PASSWORD="$ADMIN_PASSWORD" \
REAL_E2E_ADMIN_COMPANY_CODE="$CUSTOMER_CODE" \
REAL_E2E_ORDER_COMPANY_CODE="$ORDER_CODE" \
REAL_E2E_CUSTOMER_USERNAME="$CUSTOMER_USERNAME" \
REAL_E2E_CUSTOMER_PASSWORD="$CUSTOMER_PASSWORD" \
REAL_E2E_CUSTOMER_USERNAME_MOBILE="$CUSTOMER_USERNAME_MOBILE" \
REAL_E2E_CUSTOMER_PASSWORD_MOBILE="$CUSTOMER_PASSWORD_MOBILE" \
REAL_E2E_SALES_EMAIL="$SALES_EMAIL" \
REAL_E2E_SALES_PASSWORD="$SALES_PASSWORD" \
REAL_E2E_BUSINESS_ADMIN_EMAIL="$BUSINESS_ADMIN_EMAIL" \
REAL_E2E_BUSINESS_ADMIN_PASSWORD="$BUSINESS_ADMIN_PASSWORD" \
REAL_E2E_ORDER_CUSTOMER_USERNAME="$ORDER_CUSTOMER_USERNAME" \
REAL_E2E_ORDER_CUSTOMER_PASSWORD="$ORDER_CUSTOMER_PASSWORD" \
REAL_E2E_ORDER_CUSTOMER_B_USERNAME="$ORDER_CUSTOMER_B_USERNAME" \
REAL_E2E_ORDER_CUSTOMER_B_PASSWORD="$ORDER_CUSTOMER_B_PASSWORD" \
REAL_E2E_ORDER_CUSTOMER_USERNAME_MOBILE="$ORDER_CUSTOMER_USERNAME_MOBILE" \
REAL_E2E_ORDER_CUSTOMER_PASSWORD_MOBILE="$ORDER_CUSTOMER_PASSWORD_MOBILE" \
REAL_E2E_ORDER_CUSTOMER_B_USERNAME_MOBILE="$ORDER_CUSTOMER_B_USERNAME_MOBILE" \
REAL_E2E_ORDER_CUSTOMER_B_PASSWORD_MOBILE="$ORDER_CUSTOMER_B_PASSWORD_MOBILE" \
REAL_E2E_FRESH_ADMIN_EMAIL="$FRESH_ADMIN_EMAIL" \
REAL_E2E_FRESH_ADMIN_PASSWORD="$FRESH_ADMIN_PASSWORD" \
REAL_E2E_ADMIN_COOKIE="$ADMIN_COOKIE" \
REAL_E2E_ADMIN_CSRF="$ADMIN_CSRF" \
QA_MFA_STATE_FILE="$QA_MFA_STATE_FILE" \
npx playwright test --config=playwright.real.config.ts "$@"

echo "Real-auth catalogue E2E completed."
