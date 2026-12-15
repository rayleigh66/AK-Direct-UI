#!/usr/bin/env bash
# P36: encrypt existing local backups and optionally copy them to an
# Owner-approved offsite destination. This script never creates or deletes the
# source backups, never touches a database, and never prints key material.
#
# Required:
#   BACKUP_ENCRYPTION_KEY_FILE  path to an owner-only 0600 file containing a
#                               high-entropy passphrase (>= 32 chars). Keep the
#                               key outside the repository and the backup media.
# Optional:
#   BACKUP_SOURCE_DIR           default ./backups
#   BACKUP_ENCRYPTED_DIR        default ./backups/encrypted
#   OFFSITE_BACKUP_TARGET       e.g. an rclone remote (`remote:bucket/aoking`).
#                               Requires `rclone`; nothing is copied when unset.
#   OFFSITE_BACKUP_METHOD       `rclone` (default) or `rsync`
#   BACKUP_RETENTION_DAYS       prune encrypted copies older than N days (default 30)
#   --verify                    decrypt each new .enc to a temporary file and
#                               compare the original SHA-256 before success.
#   --apply                     actually copy to OFFSITE_BACKUP_TARGET; without
#                               it the offsite step is a reported dry-run.
#
# Key custody, offsite destination approval and scheduling remain an Owner /
# environment gate. The script is intentionally manual and fail-closed.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

VERIFY=0
APPLY=0
for arg in "$@"; do
  case "$arg" in
    --verify) VERIFY=1 ;;
    --apply) APPLY=1 ;;
    *) echo "Unknown argument: $arg" >&2; exit 2 ;;
  esac
done

SOURCE_DIR="${BACKUP_SOURCE_DIR:-$ROOT_DIR/backups}"
DEST_DIR="${BACKUP_ENCRYPTED_DIR:-$SOURCE_DIR/encrypted}"
KEY_FILE="${BACKUP_ENCRYPTION_KEY_FILE:-}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-30}"
OFFSITE_TARGET="${OFFSITE_BACKUP_TARGET:-}"
OFFSITE_METHOD="${OFFSITE_BACKUP_METHOD:-rclone}"

[ -n "$KEY_FILE" ] || { echo "BACKUP_ENCRYPTION_KEY_FILE is required." >&2; exit 2; }
[ -f "$KEY_FILE" ] || { echo "Encryption key file not found: $KEY_FILE" >&2; exit 2; }
[ "$(stat -f '%Lp' "$KEY_FILE" 2>/dev/null || stat -c '%a' "$KEY_FILE")" = "600" ] || {
  echo "Encryption key file must be mode 0600." >&2; exit 2;
}
[ "$(wc -c < "$KEY_FILE" | tr -d ' ')" -ge 32 ] || {
  echo "Encryption key file must contain at least 32 bytes of high-entropy material." >&2; exit 2;
}
case "$RETENTION_DAYS" in ''|*[!0-9]*) echo "BACKUP_RETENTION_DAYS must be a non-negative integer." >&2; exit 2 ;; esac
command -v openssl >/dev/null 2>&1 || { echo "openssl is required." >&2; exit 2; }
[ -d "$SOURCE_DIR" ] || { echo "Backup source directory not found: $SOURCE_DIR" >&2; exit 2; }

mkdir -p "$DEST_DIR"
chmod 700 "$DEST_DIR" 2>/dev/null || true
umask 077

MANIFEST="$DEST_DIR/manifest-$(date -u +%Y%m%dT%H%M%SZ).txt"
TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/aoking-backup-verify.XXXXXX")"
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT

encrypt_one() {
  local source="$1"
  local base out
  base="$(basename "$source")"
  out="$DEST_DIR/${base}.enc"
  if [ -e "$out" ]; then
    echo "skip (exists): $base"
    return 0
  fi
  local source_hash
  source_hash="$(shasum -a 256 "$source" | awk '{print $1}')"
  openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt \
    -in "$source" -out "$out" -pass "file:$KEY_FILE"
  chmod 600 "$out"
  local enc_hash
  enc_hash="$(shasum -a 256 "$out" | awk '{print $1}')"
  if [ "$VERIFY" = "1" ]; then
    local plain="$TMP_DIR/${base}.verify"
    openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 \
      -in "$out" -out "$plain" -pass "file:$KEY_FILE"
    local plain_hash
    plain_hash="$(shasum -a 256 "$plain" | awk '{print $1}')"
    if [ "$plain_hash" != "$source_hash" ]; then
      rm -f "$out" "$plain"
      echo "VERIFY FAILED for $base; encrypted copy removed." >&2
      return 1
    fi
    rm -f "$plain"
  fi
  printf '%s  %s  source_sha256=%s\n' "$enc_hash" "$out" "$source_hash" >> "$MANIFEST"
  echo "encrypted: $base"
}

COUNT=0
while IFS= read -r -d '' file; do
  encrypt_one "$file"
  COUNT=$((COUNT + 1))
done < <(find "$SOURCE_DIR" -maxdepth 1 -type f \( -name '*.dump' -o -name '*_media_*.tar.gz' \) -print0 | sort -z)

if [ "$COUNT" = "0" ]; then
  echo "No backup files found in $SOURCE_DIR." >&2
  exit 1
fi

# Prune only encrypted copies created by this script; source files are untouched.
find "$DEST_DIR" -maxdepth 1 -type f -name '*.enc' -mtime +"$RETENTION_DAYS" -delete

if [ -n "$OFFSITE_TARGET" ]; then
  if [ "$APPLY" != "1" ]; then
    echo "Offsite target configured but --apply not passed; dry-run only (encrypted files remain local)."
  elif [ "$OFFSITE_METHOD" = "rclone" ]; then
    command -v rclone >/dev/null 2>&1 || { echo "rclone is required for OFFSITE_BACKUP_METHOD=rclone." >&2; exit 2; }
    rclone copy "$DEST_DIR" "$OFFSITE_TARGET" --include '*.enc' --include 'manifest-*.txt' --checksum
    echo "Offsite copy completed with rclone."
  elif [ "$OFFSITE_METHOD" = "rsync" ]; then
    command -v rsync >/dev/null 2>&1 || { echo "rsync is required for OFFSITE_BACKUP_METHOD=rsync." >&2; exit 2; }
    rsync -a --include '*/' --include '*.enc' --include 'manifest-*.txt' --exclude '*' "$DEST_DIR"/ "$OFFSITE_TARGET"/
    echo "Offsite copy completed with rsync."
  else
    echo "Unsupported OFFSITE_BACKUP_METHOD: $OFFSITE_METHOD" >&2; exit 2
  fi
else
  echo "OFFSITE_BACKUP_TARGET not configured; encrypted local copies only (offsite remains an Owner gate)."
fi

echo "Encrypted backups: $DEST_DIR (${COUNT} source file(s)); manifest: $MANIFEST"
