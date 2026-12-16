import { createHash, randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { DbPool } from '../db/pool.js';
import type { AuthContext, UserType } from '../auth/types.js';

/**
 * V1 audit writer extension for P09–P11 (migration 011 audit columns).
 *
 * `audit_logs` is append-only for the runtime role. This writer records the
 * actor/role/session/request correlation, step-up challenge reference,
 * privileged/on-behalf metadata, reason and before/after snapshots required
 * by R08-Q04/Q07. Existing `writeAudit` remains untouched for 4B callers.
 *
 * RC hardening (R08-Q07 / R08-Q13): every caller-supplied value written to
 * `details`, `beforeData`, `afterData` and `reason` passes through a central
 * redactor before storage. Passwords, TOTP secrets/codes, recovery codes,
 * session/CSRF/step-up tokens, API keys, cookies, bank account/reference data
 * and e-mail addresses must never be persisted in audit payloads. Callers may
 * still omit sensitive keys; this is now enforced rather than a convention.
 *
 * Approved actor identity exception: for `actorType === 'internal'`,
 * `actorLabel` is the staff login identifier (normally the staff e-mail) and
 * is retained as the audit actor label so a reviewer can trace the actor
 * without joining `internal_users`; `actor_id` (UUID) remains the primary
 * identity. Non-internal (customer/system) actor labels are pattern-redacted
 * so an external e-mail address cannot enter the audit row that way.
 */

export interface SecurityAuditInput {
  actorType: UserType | 'system';
  actorId?: string | null;
  actorLabel: string;
  actorRole?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  details?: Record<string, unknown>;
  reason?: string | null;
  sessionId?: string | null;
  requestId?: string | null;
  ipHash?: string | null;
  userAgentHash?: string | null;
  onBehalfOfUserId?: string | null;
  stepUpChallengeId?: string | null;
  privileged?: boolean;
  source?: 'api' | 'worker' | 'cli' | 'system';
  beforeData?: unknown;
  afterData?: unknown;
}

export type AuditSink = Pick<DbPool, 'query'>;

/* ========================================================================== */
/* Central audit redaction (RC security hardening)                            */
/* ========================================================================== */

export const AUDIT_REDACTED = '[REDACTED]';
export const AUDIT_REDACTED_EMAIL = '[REDACTED_EMAIL]';
export const AUDIT_REDACTED_BANK = '[REDACTED_BANK]';
export const AUDIT_REDACTED_RECOVERY = '[REDACTED_RECOVERY_CODE]';
export const AUDIT_REDACTED_BINARY = '[REDACTED_BINARY]';
export const AUDIT_TRUNCATED = '[TRUNCATED]';
export const AUDIT_CIRCULAR = '[Circular]';

const AUDIT_MAX_DEPTH = 8;
const AUDIT_MAX_NODES = 4000;
const AUDIT_MAX_ARRAY_ITEMS = 200;
const AUDIT_MAX_OBJECT_KEYS = 200;
const AUDIT_MAX_STRING_LENGTH = 4000;
const AUDIT_MAX_ACTOR_LABEL_LENGTH = 320;

/**
 * Key fragments (after lowercasing and stripping non-alphanumerics) whose
 * values are never allowed in audit payloads. Checked before value patterns.
 * `accountLast4`, `bankName`, `bankAccountId`, `bankAccountCode` are deliberate
 * safe display/identifier fields and are exempted below.
 */
const SENSITIVE_KEY_FRAGMENTS: readonly string[] = [
  'password',
  'passwd',
  'passphrase',
  'passcode',
  'pwd',
  'secret',
  'totp',
  'otp',
  'mfacode',
  'mfasecret',
  'mfatoken',
  'recovery',
  'backupcode',
  'verificationcode',
  'authcode',
  'onetimecode',
  'onetimepassword',
  'token',
  'csrf',
  'cookie',
  'authorization',
  'bearer',
  'apikey',
  'accesskey',
  'privatekey',
  'encryptionkey',
  'signingkey',
  'webhookkey',
  'botkey',
  'archivekey',
  'backupkey',
  'masterkey',
  'hmac',
  'credential',
  'connectionstring',
  'dsn',
  'email',
  'iban',
  'bankaccount',
  'accountnumber',
  'accountno',
  'accountnum',
  'bankreference',
  'routingnumber',
  'sortcode',
  'swiftcode',
  'biccode',
  'cardnumber',
  'cvv',
  'cvc',
  'clabe',
  'otpauth',
  'provisioninguri',
];

/** Explicit non-sensitive lookalikes (checked before the deny list). */
const SAFE_KEY_EXCEPTIONS: ReadonlySet<string> = new Set([
  'accountlast4',
  'bankname',
  'bankaccountid',
  'bankaccountcode',
  'bankaccountname',
]);

const EMAIL_PATTERN = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const OTPAUTH_PATTERN = /otpauth:\/\/[^\s"'<>]+/gi;
const COOKIE_PATTERN = /\b((?:aoking_session|aoking_csrf|__Host-aoking_[a-z_]+))\s*=\s*[^;\s"']+/gi;
const PRIVATE_KEY_PATTERN = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;
const PROVIDER_KEY_PATTERN = /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bsk-[A-Za-z0-9_-]{20,}\b|\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g;
const URL_SECRET_QUERY_PATTERN = /([?&](?:key|token|secret|access_token|password|sig|signature)=)[^&#\s"']+/gi;
const RECOVERY_CODE_PATTERN = /\b[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}\b/g;
/** Common bank/wire reference shapes (e.g. TX-..., REF-..., WIRE-...); best-effort for free text. */
const BANK_REFERENCE_PATTERN = /\b(?:TX|TXN|TRX|REF|WIRE|BANK)[-_][A-Z0-9][A-Z0-9_-]{5,}\b/gi;
const IBAN_PATTERN = /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g;
const SIX_DIGIT_CODE_PATTERN = /^\d{6}$/;

function normalizeAuditKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** True when a payload key must never carry its value into audit storage. */
export function isSensitiveAuditKey(key: string): boolean {
  if (typeof key !== 'string' || key === '') return false;
  const normalized = normalizeAuditKey(key);
  if (!normalized) return false;
  if (SAFE_KEY_EXCEPTIONS.has(normalized)) return false;
  return SENSITIVE_KEY_FRAGMENTS.some(fragment => normalized.includes(fragment));
}

/**
 * Pattern-scrubs a free-text audit string (reason, note, actor label for
 * non-internal actors, any string value in details/before/after).
 */
export function redactAuditText(value: string): string {
  if (typeof value !== 'string') return '';
  let output = value;
  output = output.replace(PRIVATE_KEY_PATTERN, '[REDACTED_KEY]');
  output = output.replace(OTPAUTH_PATTERN, '[REDACTED_OTPAUTH]');
  output = output.replace(BEARER_PATTERN, `Bearer ${AUDIT_REDACTED}`);
  output = output.replace(JWT_PATTERN, '[REDACTED_JWT]');
  output = output.replace(COOKIE_PATTERN, `$1=${AUDIT_REDACTED}`);
  output = output.replace(URL_SECRET_QUERY_PATTERN, `$1${AUDIT_REDACTED}`);
  output = output.replace(PROVIDER_KEY_PATTERN, '[REDACTED_KEY]');
  output = output.replace(EMAIL_PATTERN, AUDIT_REDACTED_EMAIL);
  output = output.replace(RECOVERY_CODE_PATTERN, AUDIT_REDACTED_RECOVERY);
  output = output.replace(IBAN_PATTERN, AUDIT_REDACTED_BANK);
  output = output.replace(BANK_REFERENCE_PATTERN, AUDIT_REDACTED_BANK);
  if (output.length > AUDIT_MAX_STRING_LENGTH) {
    output = `${output.slice(0, AUDIT_MAX_STRING_LENGTH)}…${AUDIT_TRUNCATED}`;
  }
  return output;
}

interface RedactState {
  nodes: number;
  seen: WeakSet<object>;
}

/**
 * Recursively redacts an arbitrary JSON-like audit value. Deterministic and
 * side-effect free; preserves safe business fields so audit remains useful.
 */
export function redactAuditValue(
  value: unknown,
  state: RedactState = { nodes: 0, seen: new WeakSet<object>() },
  depth = 0
): unknown {
  state.nodes += 1;
  if (state.nodes > AUDIT_MAX_NODES) return AUDIT_TRUNCATED;
  if (depth > AUDIT_MAX_DEPTH) return AUDIT_TRUNCATED;
  if (value === null || value === undefined) return value ?? null;
  const kind = typeof value;
  if (kind === 'string') return redactAuditText(value as string);
  if (kind === 'number' || kind === 'boolean') return value;
  if (kind === 'bigint') return redactAuditText((value as bigint).toString());
  if (kind === 'function' || kind === 'symbol') return '[UNSUPPORTED]';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return AUDIT_REDACTED_BINARY;

  if (Array.isArray(value)) {
    if (state.seen.has(value)) return AUDIT_CIRCULAR;
    state.seen.add(value);
    try {
      const out = value
        .slice(0, AUDIT_MAX_ARRAY_ITEMS)
        .map(item => redactAuditValue(item, state, depth + 1));
      if (value.length > AUDIT_MAX_ARRAY_ITEMS) out.push(AUDIT_TRUNCATED);
      return out;
    } finally {
      state.seen.delete(value);
    }
  }

  if (kind === 'object') {
    const record = value as Record<string, unknown>;
    if (state.seen.has(record)) return AUDIT_CIRCULAR;
    state.seen.add(record);
    try {
      const out: Record<string, unknown> = {};
      const keys = Object.keys(record);
      for (const key of keys.slice(0, AUDIT_MAX_OBJECT_KEYS)) {
        if (isSensitiveAuditKey(key)) {
          out[key] = AUDIT_REDACTED;
          continue;
        }
        const raw = record[key];
        // A bare six-digit `code` is indistinguishable from a TOTP code; never
        // persist it as a free value. Other `code` values (bank/error/product
        // codes) remain useful and are recursively scrubbed as strings.
        if (key === 'code' && typeof raw === 'string' && SIX_DIGIT_CODE_PATTERN.test(raw)) {
          out[key] = AUDIT_REDACTED;
          continue;
        }
        out[key] = redactAuditValue(raw, state, depth + 1);
      }
      if (keys.length > AUDIT_MAX_OBJECT_KEYS) {
        out['[truncatedKeys]'] = keys.length - AUDIT_MAX_OBJECT_KEYS;
      }
      return out;
    } finally {
      state.seen.delete(record);
    }
  }

  return '[UNSUPPORTED]';
}

/** Redacts a details payload and always returns a plain object for jsonb. */
export function redactAuditRecord(value: unknown): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  const redacted = redactAuditValue(value);
  if (redacted && typeof redacted === 'object' && !Array.isArray(redacted)) {
    return redacted as Record<string, unknown>;
  }
  return { value: redacted ?? null };
}

/** Redacts before/after snapshots; `undefined` is stored as SQL NULL. */
export function redactAuditSnapshot(value: unknown): unknown | null {
  if (value === undefined) return null;
  const redacted = redactAuditValue(value);
  return redacted === undefined ? null : redacted;
}

/**
 * Actor label policy (Lead decision A): internal staff login identifiers are
 * the approved audit identity and are preserved; non-internal labels are
 * pattern-redacted so an external e-mail cannot enter audit through the label.
 */
export function redactAuditActorLabel(
  label: string,
  actorType: UserType | 'system'
): string {
  const text = typeof label === 'string' ? label : '';
  const safe = actorType === 'internal' ? text : redactAuditText(text);
  return safe.length > AUDIT_MAX_ACTOR_LABEL_LENGTH
    ? safe.slice(0, AUDIT_MAX_ACTOR_LABEL_LENGTH)
    : safe;
}

export function hashAuditValue(value: string | undefined | null): string | null {
  if (!value) return null;
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function auditRequestMeta(req: Request): {
  ipHash: string | null;
  userAgentHash: string | null;
  requestId: string;
} {
  const providedRequestId = req.get('x-request-id');
  const requestId =
    typeof providedRequestId === 'string' && /^[A-Za-z0-9_.:-]{8,128}$/.test(providedRequestId.trim())
      ? providedRequestId.trim()
      : randomUUID();
  return {
    ipHash: hashAuditValue(req.ip || req.socket.remoteAddress || undefined),
    userAgentHash: hashAuditValue(req.get('user-agent')?.slice(0, 512) || undefined),
    requestId,
  };
}

export interface ActorAuditFields {
  actorType: UserType;
  actorId: string;
  actorLabel: string;
  actorRole: string | null;
  sessionId: string | null;
}

/** Actor fields derived from the server-side session (never from request body). */
export function auditActor(auth: AuthContext): ActorAuditFields {
  return {
    actorType: auth.user.type,
    actorId: auth.user.id,
    actorLabel: auth.user.username,
    actorRole: auth.user.roles.length ? auth.user.roles.join(',') : null,
    sessionId: auth.sessionId,
  };
}

/** Writes one audit row with the V1 columns and returns its id. */
export async function writeSecurityAudit(
  sink: AuditSink,
  input: SecurityAuditInput
): Promise<string> {
  const id = randomUUID();
  await sink.query(
    `INSERT INTO audit_logs
      (id, actor_type, actor_id, actor_label, actor_role, action, target_type, target_id,
       details, reason, session_id, request_id, ip_hash, user_agent_hash,
       on_behalf_of_user_id, step_up_challenge_id, privileged, source,
       before_data, after_data)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13, $14,
             $15, $16, $17, $18, $19::jsonb, $20::jsonb)`,
    [
      id,
      input.actorType,
      input.actorId ?? null,
      redactAuditActorLabel(input.actorLabel, input.actorType),
      input.actorRole ?? null,
      input.action,
      input.targetType ?? null,
      input.targetId ?? null,
      JSON.stringify(redactAuditRecord(input.details ?? {})),
      input.reason === null || input.reason === undefined ? null : redactAuditText(input.reason),
      input.sessionId ?? null,
      input.requestId ?? null,
      input.ipHash ?? null,
      input.userAgentHash ?? null,
      input.onBehalfOfUserId ?? null,
      input.stepUpChallengeId ?? null,
      input.privileged === true,
      input.source ?? 'api',
      JSON.stringify(redactAuditSnapshot(input.beforeData)),
      JSON.stringify(redactAuditSnapshot(input.afterData)),
    ]
  );
  return id;
}

/** Convenience: derive actor + request metadata and write in one call. */
export async function writeAuthenticatedAudit(
  sink: AuditSink,
  auth: AuthContext,
  req: Request,
  input: Omit<SecurityAuditInput, 'actorType' | 'actorId' | 'actorLabel' | 'actorRole' | 'sessionId' | 'requestId' | 'ipHash' | 'userAgentHash'>
): Promise<string> {
  const actor = auditActor(auth);
  const meta = auditRequestMeta(req);
  return writeSecurityAudit(sink, {
    ...input,
    ...actor,
    requestId: meta.requestId,
    ipHash: meta.ipHash,
    userAgentHash: meta.userAgentHash,
  });
}
