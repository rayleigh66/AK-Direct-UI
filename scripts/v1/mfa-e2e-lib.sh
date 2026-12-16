#!/usr/bin/env bash
# Shared P09 seeding helpers for the Real E2E seed scripts (qa-e2e.sh and
# real-auth-e2e.sh). Every internal test account is enrolled with a real RFC
# 6238 TOTP secret returned by POST /api/auth/mfa/enroll/start; the secret and
# last accepted time step are stored in the 0600 QA_MFA_STATE_FILE shared with
# the Playwright helpers. No fixed code or test bypass is used.

MFA_LIB_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MFA_TOTP_CLI="$MFA_LIB_ROOT/scripts/v1/totp.mjs"

# Strong password accepted by the P09 policy (15+ chars, 3 classes, no common
# words/sequences/identity fragments). Random per run.
random_e2e_password() {
  # Reject the password policy's 4-char alphabet/digit/keyboard runs, repeated
  # patterns and identity words before returning; purely random hex can (rarely)
  # contain "abcd", "1234", "e2e" etc. and make CI flaky.
  python3 - <<'PY'
import re
import secrets

ROWS = [
    'abcdefghijklmnopqrstuvwxyz',
    '0123456789',
    'qwertyuiop',
    'asdfghjkl',
    'zxcvbnm',
]
WORDS = ('e2e', 'sales', 'admin', 'fresh', 'business', 'aoking', 'secret')


def unacceptable(password: str) -> bool:
    lower = password.lower()
    if re.search(r'(.)\1{3,}', lower) or re.search(r'(.{2,4})\1{2,}', lower):
        return True
    for row in ROWS:
        for start in range(len(row) - 3):
            forward = row[start:start + 4]
            if forward in lower or forward[::-1] in lower:
                return True
    return any(word in lower for word in WORDS)


while True:
    candidate = 'Qa!' + secrets.token_hex(10) + '7x' + secrets.token_hex(10) + 'Z9'
    if not unacceptable(candidate):
        print(candidate)
        break
PY
}

# mfa_state_write <email> <secret> <last_step> <recovery_codes_json>
mfa_state_write() {
  python3 - "$QA_MFA_STATE_FILE" "$1" "$2" "$3" "$4" <<'PY'
import json
import os
import sys

path, email, secret, step, codes_json = sys.argv[1:]
try:
    state = json.load(open(path, encoding='utf-8'))
except Exception:
    state = {'version': 1, 'accounts': {}}
state.setdefault('accounts', {})[email.strip().lower()] = {
    'secret': secret,
    'lastStep': int(step) if step not in ('', 'null', 'None') else None,
    'recoveryCodes': json.loads(codes_json),
}
os.makedirs(os.path.dirname(path) or '.', exist_ok=True)
temporary = f'{path}.{os.getpid()}.tmp'
fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, 'w', encoding='utf-8') as stream:
    json.dump(state, stream, indent=2)
    stream.write('\n')
os.replace(temporary, path)
PY
}

# Prints "<code> <step>" for the current TOTP step of a base32 secret.
totp_code_and_step() {
  node "$MFA_TOTP_CLI" --secret "$1" --json \
    | python3 -c 'import json,sys; data=json.load(sys.stdin); print(data["code"], data["step"])'
}

jar_cookie_header() {
  python3 - "$1" <<'PY'
import sys
from urllib.parse import unquote

wanted = {'aoking_session': None, 'aoking_csrf': None}
for line in open(sys.argv[1], encoding='utf-8'):
    line = line.rstrip('\n')
    if line.startswith('#HttpOnly_'):
        line = line[len('#HttpOnly_'):]
    elif line.startswith('#') or not line.strip():
        continue
    parts = line.split('\t')
    if len(parts) >= 7 and parts[5] in wanted:
        wanted[parts[5]] = unquote(parts[6])
if not wanted['aoking_session'] or not wanted['aoking_csrf']:
    raise SystemExit('cookie jar is missing aoking_session/aoking_csrf')
print(f"aoking_session={wanted['aoking_session']}; aoking_csrf={wanted['aoking_csrf']}")
PY
}

jar_csrf_token() {
  python3 - "$1" <<'PY'
import sys
from urllib.parse import unquote

for line in open(sys.argv[1], encoding='utf-8'):
    line = line.rstrip('\n')
    if line.startswith('#HttpOnly_'):
        line = line[len('#HttpOnly_'):]
    elif line.startswith('#') or not line.strip():
        continue
    parts = line.split('\t')
    if len(parts) >= 7 and parts[5] == 'aoking_csrf':
        print(unquote(parts[6]))
        raise SystemExit
raise SystemExit('cookie jar is missing aoking_csrf')
PY
}

# enroll_internal_account <base_url> <jar> <csrf_token> <email> <password>
# Performs the real password login → enrollment_required → enroll/start →
# TOTP → enroll/verify flow, then saves the secret/step/recovery codes to the
# shared state file. The cookie jar is left with the full internal session.
enroll_internal_account() {
  local base_url="$1" jar="$2" csrf="$3" email="$4" password="$5"
  local login_json state secret totp_line code step verify_json recovery_json
  login_json="$(curl -fsS -b "$jar" -c "$jar" \
    -H 'Content-Type: application/json' -H "X-CSRF-Token: $csrf" \
    -d "$(python3 -c 'import json,sys; print(json.dumps({"username": sys.argv[1], "password": sys.argv[2]}))' "$email" "$password")" \
    "$base_url/api/auth/login")"
  state="$(printf '%s' "$login_json" | python3 -c 'import json,sys; data=json.load(sys.stdin); print((data.get("mfa") or {}).get("state", ""))')"
  [ "$state" = "enrollment_required" ] || {
    printf 'MFA enrollment seed expected enrollment_required for %s (got %s).\n' "$email" "${state:-none}" >&2
    return 1
  }
  secret="$(curl -fsS -b "$jar" -c "$jar" \
    -H 'Content-Type: application/json' -H "X-CSRF-Token: $csrf" -d '{}' \
    "$base_url/api/auth/mfa/enroll/start" | python3 -c 'import json,sys; print(json.load(sys.stdin)["secret"])')"
  totp_line="$(totp_code_and_step "$secret")"
  code="${totp_line%% *}"
  step="${totp_line##* }"
  verify_json="$(curl -fsS -b "$jar" -c "$jar" \
    -H 'Content-Type: application/json' -H "X-CSRF-Token: $csrf" \
    -d "$(python3 -c 'import json,sys; print(json.dumps({"code": sys.argv[1]}))' "$code")" \
    "$base_url/api/auth/mfa/enroll/verify")"
  printf '%s' "$verify_json" | python3 -c 'import json,sys; data=json.load(sys.stdin); assert data.get("user") and data["user"].get("type")=="internal", "enrollment did not return an internal user"; assert len(data.get("recoveryCodes") or []) == 10, "recovery codes missing"' || { printf 'MFA enrollment verify failed for %s.\n' "$email" >&2; return 1; }
  recovery_json="$(printf '%s' "$verify_json" | python3 -c 'import json,sys; print(json.dumps(json.load(sys.stdin)["recoveryCodes"]))')"
  mfa_state_write "$email" "$secret" "$step" "$recovery_json"
}
