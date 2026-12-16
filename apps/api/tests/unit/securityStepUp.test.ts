import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SecurityKeyError, sha256Hex } from '../../src/security/keys.js';
import {
  STEP_UP_ACTIONS,
  STEP_UP_HEADER,
  STEP_UP_MAX_TTL_SECONDS,
  STEP_UP_TTL_SECONDS,
  StepUpError,
  buildStepUpTarget,
  canonicalizeStepUpParams,
  computeStepUpActionDigest,
  consumeStepUpToken,
  hashStepUpToken,
  isRegisteredStepUpAction,
  isStepUpTokenHashMatch,
  issueStepUpToken,
  normalizeStepUpAction,
  normalizeStepUpBinding,
  normalizeStepUpTarget,
  verifyStepUpToken,
  type IssuedStepUpToken,
  type NormalizedStepUpRecord,
  type StepUpExpectation,
  type StepUpRecord,
  type StepUpVerificationInput,
} from '../../src/security/stepUp.js';

const NOW = 1_700_000_000_000; // aligned to a whole second
const SESSION_A = '11111111-1111-4111-8111-111111111111';
const SESSION_B = '22222222-2222-4222-8222-222222222222';
const USER_A = '33333333-3333-4333-8333-333333333333';
const USER_B = '44444444-4444-4444-8444-444444444444';
const REFUND_ID = '55555555-5555-4555-8555-555555555555';
const REFUND_PARAMS = { refundId: REFUND_ID, amountCents: 12500, refundKind: 'GOODS' } as const;

function key(): Buffer {
  return randomBytes(32);
}

function refundExpectation(overrides: Partial<StepUpExpectation> = {}): StepUpExpectation {
  return {
    action: STEP_UP_ACTIONS.REFUND_APPROVE,
    target: buildStepUpTarget('refund', REFUND_ID),
    params: REFUND_PARAMS,
    sessionId: SESSION_A,
    userId: USER_A,
    ...overrides,
  };
}

function recordFor(
  issued: IssuedStepUpToken,
  overrides: Partial<StepUpRecord> = {}
): StepUpRecord {
  return {
    id: 'challenge-1',
    tokenHash: issued.tokenHash,
    action: issued.binding.action,
    actionDigest: issued.binding.actionDigest,
    sessionId: issued.binding.sessionId,
    userId: issued.binding.userId,
    issuedAt: issued.issuedAt,
    expiresAt: issued.expiresAt,
    status: 'ACTIVE',
    consumedAt: null,
    ...overrides,
  };
}

function issue(overrides: Partial<StepUpExpectation> = {}, now = NOW, ttlSeconds?: number) {
  const signingKey = key();
  const expectation = refundExpectation(overrides);
  const issued = issueStepUpToken(expectation, signingKey, { now, ttlSeconds });
  return { signingKey, expectation, issued, record: recordFor(issued) };
}

function verify(
  issued: IssuedStepUpToken,
  signingKey: Buffer,
  record: StepUpRecord | null,
  overrides: Partial<StepUpVerificationInput> = {}
) {
  return verifyStepUpToken({
    token: issued.token,
    key: signingKey,
    record,
    expected: refundExpectation(),
    now: NOW,
    ...overrides,
  });
}

describe('step-up binding, digest and action registry', () => {
  it('covers refund, reversal, floor price, permission, delete and admin operations with permission-mirroring actions', () => {
    expect(STEP_UP_HEADER).toBe('x-step-up-token');
    expect(STEP_UP_TTL_SECONDS).toBe(300);
    expect(STEP_UP_MAX_TTL_SECONDS).toBe(600);
    const values = Object.values(STEP_UP_ACTIONS);
    expect(new Set(values).size).toBe(values.length);
    expect(values).toEqual(
      expect.arrayContaining([
        'ACCESS_CHANGE',
        'EMPLOYEE_MANAGE',
        'SECURITY_RESET',
        'CUSTOMER_APPROVE',
        'ORDER_DELETE',
        'ORDER_OPERATE_ON_BEHALF',
        'REFUND_APPROVE',
        'REFUND_EXECUTE',
        'REVERSAL_APPROVE',
        'REVERSAL_EXECUTE',
        'FLOOR_PRICE_CHANGE',
        'FLOOR_EXCEPTION_APPROVE',
        'CHANNEL_TEST',
        'SECURITY_POLICY_CHANGE',
        'MAINTENANCE_APPROVE',
        'MFA_RECOVERY_CODES_REGENERATE',
      ])
    );
    for (const action of values) {
      expect(normalizeStepUpAction(action)).toBe(action);
      expect(isRegisteredStepUpAction(action)).toBe(true);
    }
    // Existing permission-style actions remain valid identifiers but are not
    // registered step-up purposes.
    expect(normalizeStepUpAction('orders.approve_price')).toBe('orders.approve_price');
    expect(isRegisteredStepUpAction('orders.approve_price')).toBe(false);
    // Backward-compatible aliases canonicalize to the §12.1 purpose so an
    // alias and its canonical name bind to the same action.
    expect(normalizeStepUpAction('RBAC_MANAGE')).toBe('ACCESS_CHANGE');
    expect(normalizeStepUpAction('MFA_RESET')).toBe('SECURITY_RESET');
    expect(normalizeStepUpAction('SECURITY_SESSION_REVOKE')).toBe('SECURITY_RESET');
    expect(normalizeStepUpAction('FLOOR_EXCEPTION_CHANGE')).toBe('FLOOR_EXCEPTION_APPROVE');
    expect(isRegisteredStepUpAction('RBAC_MANAGE')).toBe(true);
  });

  it('builds and normalizes canonical action/target/binding strings', () => {
    expect(buildStepUpTarget('refund', REFUND_ID)).toBe(`refund:${REFUND_ID}`);
    expect(buildStepUpTarget('internal_user', USER_A)).toBe(`internal_user:${USER_A}`);
    expect(normalizeStepUpTarget(`  refund:${REFUND_ID}  `)).toBe(`refund:${REFUND_ID}`);
    expect(normalizeStepUpTarget('order:OD-260101-0001')).toBe('order:OD-260101-0001');
    expect(normalizeStepUpAction('  finance.refund.approve ')).toBe('finance.refund.approve');

    for (const bad of ['', 'a', 'a..b', 'bad action', 'bad\naction', 'x'.repeat(65), 'trailing.', '.leading']) {
      expect(() => normalizeStepUpAction(bad)).toThrow(StepUpError);
    }
    for (const bad of ['', 'refund', 'refund:', ':id', 'Bad:id', 'refund:has space', 'refund:' + 'x'.repeat(200), 'bad\nkind:id']) {
      expect(() => normalizeStepUpTarget(bad)).toThrow(StepUpError);
    }
    expect(() => buildStepUpTarget('bad kind', 'id')).toThrow(StepUpError);
    expect(() => buildStepUpTarget('refund', '')).toThrow(StepUpError);
    expect(() => buildStepUpTarget('refund', 'has space')).toThrow(StepUpError);
    expect(() => normalizeStepUpBinding(undefined as unknown as StepUpExpectation)).toThrow(StepUpError);
    expect(() => normalizeStepUpBinding(refundExpectation({ sessionId: '' }))).toThrow(StepUpError);
    expect(() => normalizeStepUpBinding(refundExpectation({ userId: 'bad user' }))).toThrow(StepUpError);

    const normalized = normalizeStepUpBinding(refundExpectation());
    expect(normalized).toMatchObject({
      action: STEP_UP_ACTIONS.REFUND_APPROVE,
      target: `refund:${REFUND_ID}`,
      sessionId: SESSION_A,
      userId: USER_A,
    });
    expect(normalized.actionDigest).toBe(
      computeStepUpActionDigest({
        action: STEP_UP_ACTIONS.REFUND_APPROVE,
        target: `refund:${REFUND_ID}`,
        params: REFUND_PARAMS,
      })
    );
    expect(normalized.actionDigest).toMatch(/^[a-f0-9]{64}$/);
  });

  it('canonicalizes params deterministically so reordered keys match but changed values do not', () => {
    expect(canonicalizeStepUpParams({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
    expect(canonicalizeStepUpParams({ a: 2, b: 1 })).toBe('{"a":2,"b":1}');
    expect(canonicalizeStepUpParams({ nested: { z: 1, a: [3, 2, 1] }, a: null })).toBe(
      '{"a":null,"nested":{"a":[3,2,1],"z":1}}'
    );
    expect(canonicalizeStepUpParams(undefined)).toBe('null');
    expect(canonicalizeStepUpParams({ ignored: undefined, kept: true })).toBe('{"kept":true}');

    const base = computeStepUpActionDigest({
      action: STEP_UP_ACTIONS.REFUND_APPROVE,
      target: buildStepUpTarget('refund', REFUND_ID),
      params: { refundId: REFUND_ID, amountCents: 12500, refundKind: 'GOODS' },
    });
    const reordered = computeStepUpActionDigest({
      action: STEP_UP_ACTIONS.REFUND_APPROVE,
      target: buildStepUpTarget('refund', REFUND_ID),
      params: { refundKind: 'GOODS', amountCents: 12500, refundId: REFUND_ID },
    });
    expect(reordered).toBe(base);
    // 认证后改金额: changing the amount/kind/target/action changes the digest.
    expect(
      computeStepUpActionDigest({
        action: STEP_UP_ACTIONS.REFUND_APPROVE,
        target: buildStepUpTarget('refund', REFUND_ID),
        params: { ...REFUND_PARAMS, amountCents: 12501 },
      })
    ).not.toBe(base);
    expect(
      computeStepUpActionDigest({
        action: STEP_UP_ACTIONS.REFUND_APPROVE,
        target: buildStepUpTarget('refund', REFUND_ID),
        params: { ...REFUND_PARAMS, refundKind: 'OVERPAYMENT' },
      })
    ).not.toBe(base);
    expect(
      computeStepUpActionDigest({
        action: STEP_UP_ACTIONS.REFUND_APPROVE,
        target: buildStepUpTarget('refund', '66666666-6666-4666-8666-666666666666'),
        params: REFUND_PARAMS,
      })
    ).not.toBe(base);
    expect(
      computeStepUpActionDigest({
        action: STEP_UP_ACTIONS.REVERSAL_APPROVE,
        target: buildStepUpTarget('refund', REFUND_ID),
        params: REFUND_PARAMS,
      })
    ).not.toBe(base);

    for (const bad of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      { amountCents: Number.NaN },
      { value: 1n },
      { fn: () => 1 },
      { when: new Date() },
      new Map(),
      'x'.repeat(20_000),
    ]) {
      expect(() => canonicalizeStepUpParams(bad)).toThrow(StepUpError);
    }
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => canonicalizeStepUpParams(circular)).toThrow(/circular/);
    let deep: Record<string, unknown> = {};
    const root = deep;
    for (let i = 0; i < 20; i += 1) {
      deep.next = {};
      deep = deep.next as Record<string, unknown>;
    }
    expect(() => canonicalizeStepUpParams(root)).toThrow(/nested too deeply/);
    expect(() => computeStepUpActionDigest(undefined as never)).toThrow(StepUpError);
  });
});

describe('step-up token issuance (signed, purpose + action_digest bound)', () => {
  it('issues a signed v1 token bound to action, target+params digest, session and user', () => {
    const { signingKey, issued, record } = issue();
    expect(issued.token).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
    expect(issued.token.split('.')).toHaveLength(3);
    expect(issued.tokenHash).toBe(sha256Hex(issued.token));
    expect(issued.tokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(issued.tokenHash).not.toBe(issued.token);
    expect(issued.payload).toMatchObject({
      v: 1,
      action: STEP_UP_ACTIONS.REFUND_APPROVE,
      target: `refund:${REFUND_ID}`,
      actionDigest: issued.binding.actionDigest,
      sessionId: SESSION_A,
      userId: USER_A,
      iat: 1_700_000_000,
      exp: 1_700_000_300,
    });
    expect(issued.payload.jti).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(issued.binding).toEqual(normalizeStepUpBinding(refundExpectation()));
    expect(issued.ttlSeconds).toBe(300);
    expect(issued.issuedAt.getTime()).toBe(NOW);
    expect(issued.expiresAt.getTime()).toBe(NOW + 300_000);
    // DB mapping: purpose/action_digest/token_hash/verified_at/expires_at/status.
    expect(record).toEqual({
      id: 'challenge-1',
      tokenHash: issued.tokenHash,
      action: STEP_UP_ACTIONS.REFUND_APPROVE,
      actionDigest: issued.binding.actionDigest,
      sessionId: SESSION_A,
      userId: USER_A,
      issuedAt: issued.issuedAt,
      expiresAt: issued.expiresAt,
      status: 'ACTIVE',
      consumedAt: null,
    });
    expect(verify(issued, signingKey, record)).toMatchObject({ ok: true });
    expect(issued.token).not.toContain(signingKey.toString('base64'));
    expect(issued.token).not.toContain(signingKey.toString('hex'));
    // The token payload is signed but does not embed the raw decision params.
    expect(issued.token).not.toContain('12500');
  });

  it('uses a fresh nonce per token and supports explicit TTLs within the hard ceiling', () => {
    const signingKey = key();
    const first = issueStepUpToken(refundExpectation(), signingKey, { now: NOW });
    const second = issueStepUpToken(refundExpectation(), signingKey, { now: NOW });
    expect(first.token).not.toBe(second.token);
    expect(first.tokenHash).not.toBe(second.tokenHash);
    expect(first.payload.jti).not.toBe(second.payload.jti);
    expect(first.binding.actionDigest).toBe(second.binding.actionDigest);

    const short = issueStepUpToken(refundExpectation(), signingKey, { now: NOW, ttlSeconds: 60 });
    expect(short.ttlSeconds).toBe(60);
    expect(short.expiresAt.getTime()).toBe(NOW + 60_000);
    const max = issueStepUpToken(refundExpectation(), signingKey, { now: NOW, ttlSeconds: STEP_UP_MAX_TTL_SECONDS });
    expect(max.expiresAt.getTime()).toBe(NOW + 600_000);

    for (const bad of [0, -1, STEP_UP_MAX_TTL_SECONDS + 1, 1.5, Number.NaN]) {
      expect(() => issueStepUpToken(refundExpectation(), signingKey, { now: NOW, ttlSeconds: bad })).toThrow(
        StepUpError
      );
    }
  });

  it('preserves the params-bound digest when a normalized binding is re-issued or pre-normalized for verification', () => {
    const signingKey = key();
    const raw = refundExpectation();
    const normalized = normalizeStepUpBinding(raw);
    const viaRaw = issueStepUpToken(raw, signingKey, { now: NOW });
    const viaNormalized = issueStepUpToken(normalized, signingKey, { now: NOW });
    // Re-normalizing must never drop params (the previous double-normalize bug).
    expect(viaRaw.payload.actionDigest).toBe(normalized.actionDigest);
    expect(viaNormalized.payload.actionDigest).toBe(normalized.actionDigest);
    expect(normalizeStepUpBinding(normalized).actionDigest).toBe(normalized.actionDigest);
    expect(normalizeStepUpBinding(normalized)).toEqual(normalized);

    const record = recordFor(viaRaw);
    expect(verify(viaRaw, signingKey, record, { expected: normalized })).toMatchObject({ ok: true });
    // A pre-normalized expectation whose digest was computed from different
    // params is rejected, even though it contains no raw params itself.
    const otherNormalized = normalizeStepUpBinding(
      refundExpectation({ params: { ...REFUND_PARAMS, amountCents: 1 } })
    );
    expect(verify(viaRaw, signingKey, record, { expected: otherNormalized })).toEqual({
      ok: false,
      reason: 'binding_mismatch',
    });
    expect(
      verify(viaRaw, signingKey, record, {
        expected: refundExpectation({ params: { ...REFUND_PARAMS, amountCents: 1 } }),
      })
    ).toEqual({ ok: false, reason: 'binding_mismatch' });
    // A malformed digested binding is rejected instead of trusted.
    expect(() =>
      normalizeStepUpBinding({ ...normalized, actionDigest: 'not-a-digest' })
    ).toThrow(StepUpError);
  });

  it('rejects invalid bindings, clocks and key material', () => {
    const signingKey = key();
    expect(() => issueStepUpToken(refundExpectation({ action: 'Bad Action' }), signingKey, { now: NOW })).toThrow(
      StepUpError
    );
    expect(() => issueStepUpToken(refundExpectation({ target: 'nope' }), signingKey, { now: NOW })).toThrow(
      StepUpError
    );
    expect(() => issueStepUpToken(refundExpectation({ userId: '' }), signingKey, { now: NOW })).toThrow(
      StepUpError
    );
    expect(() =>
      issueStepUpToken(refundExpectation({ params: { amountCents: Number.NaN } }), signingKey, { now: NOW })
    ).toThrow(StepUpError);
    expect(() => issueStepUpToken(refundExpectation(), signingKey, { now: Number.NaN })).toThrow(StepUpError);
    expect(() => issueStepUpToken(refundExpectation(), Buffer.alloc(16, 3), { now: NOW })).toThrow(
      SecurityKeyError
    );
    expect(() => issueStepUpToken(refundExpectation(), '', { now: NOW })).toThrow(SecurityKeyError);
  });
});

describe('step-up verification (reusable server helper)', () => {
  it('accepts a valid token for the exact binding while iat <= now < exp', () => {
    const { signingKey, issued, record } = issue();
    const atIssue = verify(issued, signingKey, record, { now: NOW });
    expect(atIssue).toMatchObject({ ok: true, tokenHash: issued.tokenHash });
    if (atIssue.ok) {
      expect(atIssue.expiresAt.getTime()).toBe(NOW + 300_000);
      expect(atIssue.binding).toEqual(issued.binding);
      expect(atIssue.record.consumedAt).toBeNull();
      expect(atIssue.record.status).toBe('ACTIVE');
    }
    expect(verify(issued, signingKey, record, { now: NOW + 299_000 }).ok).toBe(true);
    expect(verify(issued, signingKey, record, { now: NOW + 299_999 }).ok).toBe(true);
    expect(
      verify(issued, signingKey, record, { allowedActions: [STEP_UP_ACTIONS.REFUND_APPROVE] }).ok
    ).toBe(true);
    // The input record is not mutated by verification.
    expect(record.status).toBe('ACTIVE');
    expect(record.consumedAt).toBeNull();
  });

  it('rejects expiry, not-yet-valid clocks and disallowed actions', () => {
    const { signingKey, issued, record } = issue();
    expect(verify(issued, signingKey, record, { now: NOW - 1_000 })).toEqual({
      ok: false,
      reason: 'not_yet_valid',
    });
    expect(verify(issued, signingKey, record, { now: NOW + 300_000 })).toEqual({
      ok: false,
      reason: 'expired',
    });
    expect(verify(issued, signingKey, record, { now: NOW + 400_000 })).toEqual({
      ok: false,
      reason: 'expired',
    });
    expect(
      verify(issued, signingKey, record, { allowedActions: [STEP_UP_ACTIONS.REVERSAL_APPROVE] })
    ).toEqual({ ok: false, reason: 'action_not_allowed' });
    expect(verify(issued, signingKey, record, { allowedActions: [] })).toEqual({
      ok: false,
      reason: 'action_not_allowed',
    });
  });

  it('rejects tokens bound to another target, decision params, session or account (anti-misbinding)', () => {
    const { signingKey, issued, record } = issue();
    const mismatches: Array<Partial<StepUpExpectation>> = [
      { action: STEP_UP_ACTIONS.REVERSAL_APPROVE },
      { target: buildStepUpTarget('refund', '66666666-6666-4666-8666-666666666666') },
      // 认证后改金额: same refund id, different amount.
      { params: { ...REFUND_PARAMS, amountCents: 12501 } },
      { params: { ...REFUND_PARAMS, refundKind: 'OVERPAYMENT' } },
      { params: { ...REFUND_PARAMS, extra: true } },
      { sessionId: SESSION_B },
      { userId: USER_B },
    ];
    for (const override of mismatches) {
      expect(
        verify(issued, signingKey, record, { expected: refundExpectation(override) })
      ).toEqual({ ok: false, reason: 'binding_mismatch' });
    }
    // Another account's session/user cannot reuse a valid token.
    expect(
      verify(issued, signingKey, record, {
        expected: refundExpectation({ sessionId: SESSION_B, userId: USER_B }),
      })
    ).toEqual({ ok: false, reason: 'binding_mismatch' });
    expect(
      verify(issued, signingKey, record, {
        expected: refundExpectation({ params: { amountCents: Number.NaN } }),
      })
    ).toEqual({ ok: false, reason: 'invalid_binding' });
  });

  it('rejects tampered tokens, tokens signed with another key and malformed tokens', () => {
    const { signingKey, issued, record } = issue();
    const [version, payload, signature] = issued.token.split('.');
    const flip = (char: string): string => (char === 'A' ? 'B' : 'A');
    const tampered: unknown[] = [
      `${version}.${flip(payload[10])}${payload.slice(11)}.${signature}`,
      `${version}.${payload}.${flip(signature[10])}${signature.slice(11)}`,
      `v2.${payload}.${signature}`,
      `${payload}.${signature}`,
      `${version}.${payload}`,
      `${version}.${payload}.${signature}.extra`,
      '',
      'garbage',
      `${version}.${payload}.short`,
      null,
    ];
    for (const token of tampered) {
      expect(verify(issued, signingKey, record, { token })).toEqual({
        ok: false,
        reason: 'invalid_token',
      });
    }
    // Same binding issued under a different key is not accepted by this server.
    const otherKey = key();
    const otherIssued = issueStepUpToken(refundExpectation(), otherKey, { now: NOW });
    expect(verify(otherIssued, signingKey, recordFor(otherIssued))).toEqual({
      ok: false,
      reason: 'invalid_token',
    });
    expect(verify(issued, otherKey, record)).toEqual({ ok: false, reason: 'invalid_token' });
  });

  it('requires the stored one-time record and cross-checks hash, binding, digest, status and timestamps', () => {
    const { signingKey, issued, record } = issue();
    expect(verify(issued, signingKey, null)).toEqual({ ok: false, reason: 'not_found' });
    expect(verify(issued, signingKey, undefined)).toEqual({ ok: false, reason: 'not_found' });

    // Stored row for a different token (hash mismatch).
    const otherIssued = issueStepUpToken(
      refundExpectation({ params: { ...REFUND_PARAMS, amountCents: 99999 } }),
      signingKey,
      { now: NOW }
    );
    expect(verify(issued, signingKey, recordFor(otherIssued))).toEqual({
      ok: false,
      reason: 'invalid_record',
    });
    // Stored row whose purpose, digest, session, user or timestamps disagree
    // with the signed payload.
    for (const override of [
      { action: STEP_UP_ACTIONS.REVERSAL_APPROVE },
      { actionDigest: otherIssued.binding.actionDigest },
      { actionDigest: 'not-a-digest' },
      { sessionId: SESSION_B },
      { userId: USER_B },
      { issuedAt: new Date(NOW + 1_000) },
      { expiresAt: new Date(NOW + 301_000) },
      { tokenHash: 'not-a-hash' },
      { issuedAt: 'not-a-date' },
      { status: 'PENDING' },
    ]) {
      expect(verify(issued, signingKey, recordFor(issued, override as Partial<StepUpRecord>))).toEqual({
        ok: false,
        reason: 'invalid_record',
      });
    }
    // A consumed row fails closed regardless of which representation is used.
    expect(verify(issued, signingKey, recordFor(issued, { consumedAt: new Date(NOW + 10_000) }))).toEqual({
      ok: false,
      reason: 'consumed',
    });
    expect(verify(issued, signingKey, recordFor(issued, { status: 'CONSUMED', consumedAt: null }))).toEqual({
      ok: false,
      reason: 'consumed',
    });
    expect(
      verify(issued, signingKey, recordFor(issued, { consumedAt: '2026-12-15T00:00:00.000Z' }))
    ).toEqual({ ok: false, reason: 'consumed' });
    // An explicitly expired row fails as expired even before wall-clock expiry.
    expect(verify(issued, signingKey, recordFor(issued, { status: 'EXPIRED' }))).toEqual({
      ok: false,
      reason: 'expired',
    });
    // A sub-second future stored timestamp fails closed as not yet valid.
    expect(
      verify(issued, signingKey, recordFor(issued, { issuedAt: new Date(NOW + 500) }))
    ).toEqual({ ok: false, reason: 'not_yet_valid' });
    // ISO strings from a driver are accepted when they match the signed second.
    expect(
      verify(
        issued,
        signingKey,
        recordFor(issued, {
          issuedAt: issued.issuedAt.toISOString(),
          expiresAt: issued.expiresAt.toISOString(),
        })
      )
    ).toMatchObject({ ok: true });
  });

  it('fails closed when key material is missing or invalid', () => {
    const { issued, record } = issue();
    expect(() => verify(issued, Buffer.alloc(16, 1), record)).toThrow(SecurityKeyError);
    expect(() => verify(issued, '', record)).toThrow(SecurityKeyError);
    expect(() => verify(issued, undefined as unknown as Buffer, record)).toThrow(SecurityKeyError);
  });
});

describe('one-time step-up token consumption', () => {
  function markConsumedFromMap(
    map: Map<string, Date>
  ): (record: NormalizedStepUpRecord, at: Date) => boolean {
    return (record, at) => {
      if (map.has(record.tokenHash)) return false;
      map.set(record.tokenHash, at);
      return true;
    };
  }

  it('consumes a valid token once and returns the consumed record', async () => {
    const { signingKey, issued, record } = issue();
    const consumed = new Map<string, Date>();
    const result = await consumeStepUpToken({
      token: issued.token,
      key: signingKey,
      record,
      expected: refundExpectation(),
      now: NOW + 5_000,
      markConsumed: markConsumedFromMap(consumed),
    });
    expect(result).toMatchObject({
      ok: true,
      tokenHash: issued.tokenHash,
      binding: issued.binding,
      consumedAt: new Date(NOW + 5_000),
    });
    if (result.ok) {
      expect(result.record.status).toBe('CONSUMED');
      expect(result.record.consumedAt).toEqual(new Date(NOW + 5_000));
      expect(result.record.id).toBe('challenge-1');
    }
    expect(consumed.get(issued.tokenHash)).toEqual(new Date(NOW + 5_000));
    // The input record object is not mutated by the helper.
    expect(record.status).toBe('ACTIVE');
    expect(record.consumedAt).toBeNull();

    // Re-presenting the same token with the updated row now reports consumed.
    const replay = await consumeStepUpToken({
      token: issued.token,
      key: signingKey,
      record: { ...record, status: 'CONSUMED', consumedAt: new Date(NOW + 5_000) },
      expected: refundExpectation(),
      now: NOW + 6_000,
      markConsumed: markConsumedFromMap(consumed),
    });
    expect(replay).toEqual({ ok: false, reason: 'consumed' });
  });

  it('reports already_consumed when the compare-and-swap is lost', async () => {
    const { signingKey, issued, record } = issue();
    let markCalls = 0;
    const lost = await consumeStepUpToken({
      token: issued.token,
      key: signingKey,
      record,
      expected: refundExpectation(),
      now: NOW,
      markConsumed: () => {
        markCalls += 1;
        return false;
      },
    });
    expect(lost).toEqual({ ok: false, reason: 'already_consumed' });
    expect(markCalls).toBe(1);
  });

  it('does not call markConsumed when any verification step fails', async () => {
    const { signingKey, issued } = issue();
    let calls = 0;
    const markConsumed = () => {
      calls += 1;
      return true;
    };
    const cases: Array<Partial<StepUpVerificationInput>> = [
      { token: 'garbage', record: recordFor(issued), expected: refundExpectation(), now: NOW },
      { token: issued.token, record: null, expected: refundExpectation(), now: NOW },
      {
        token: issued.token,
        record: recordFor(issued),
        expected: refundExpectation({ params: { ...REFUND_PARAMS, amountCents: 1 } }),
        now: NOW,
      },
      {
        token: issued.token,
        record: recordFor(issued),
        expected: refundExpectation({ userId: USER_B }),
        now: NOW,
      },
      { token: issued.token, record: recordFor(issued), expected: refundExpectation(), now: NOW + 300_000 },
      {
        token: issued.token,
        record: recordFor(issued, { status: 'CONSUMED', consumedAt: new Date(NOW) }),
        expected: refundExpectation(),
        now: NOW,
      },
    ];
    for (const input of cases) {
      const result = await consumeStepUpToken({ key: signingKey, markConsumed, ...input });
      expect(result.ok).toBe(false);
    }
    expect(calls).toBe(0);
  });

  it('allows exactly one winner when several requests race with the same token', async () => {
    const { signingKey, issued, record } = issue();
    const consumed = new Map<string, Date>();
    const markConsumed = markConsumedFromMap(consumed);
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        consumeStepUpToken({
          token: issued.token,
          key: signingKey,
          record,
          expected: refundExpectation(),
          now: NOW + 1_000,
          markConsumed,
        })
      )
    );
    const winners = results.filter(result => result.ok);
    const losers = results.filter(result => !result.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(3);
    for (const loser of losers) {
      if (!loser.ok) expect(loser.reason).toBe('already_consumed');
    }
    expect(consumed.size).toBe(1);
  });

  it('propagates compare-and-swap failures so the caller transaction can roll back', async () => {
    const { signingKey, issued, record } = issue();
    await expect(
      consumeStepUpToken({
        token: issued.token,
        key: signingKey,
        record,
        expected: refundExpectation(),
        now: NOW,
        markConsumed: async () => {
          throw new Error('database write failed');
        },
      })
    ).rejects.toThrow('database write failed');
  });
});

describe('step-up token hash helpers', () => {
  it('hashes whole tokens with SHA-256 and compares stored hashes safely', () => {
    const { issued } = issue();
    expect(hashStepUpToken(issued.token)).toBe(issued.tokenHash);
    expect(hashStepUpToken(issued.token)).toBe(sha256Hex(issued.token));
    expect(isStepUpTokenHashMatch(issued.token, issued.tokenHash)).toBe(true);
    expect(isStepUpTokenHashMatch(`${issued.token}x`, issued.tokenHash)).toBe(false);
    expect(isStepUpTokenHashMatch(issued.token, 'not-a-hash')).toBe(false);
    expect(() => hashStepUpToken('')).toThrow(StepUpError);
    expect(() => hashStepUpToken(undefined as unknown as string)).toThrow(StepUpError);
  });
});
