import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertSafeTestDatabase } from '../support/testDatabaseSafety.js';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import {
  AUDIT_REDACTED,
  AUDIT_REDACTED_BANK,
  AUDIT_REDACTED_EMAIL,
  AUDIT_REDACTED_RECOVERY,
  AUDIT_TRUNCATED,
  redactAuditRecord,
  redactAuditText,
  redactAuditValue,
  writeSecurityAudit,
} from '../../src/security/audit.js';
import { writeAudit } from '../../src/audit/audit.js';

const safeDatabase = process.env.TEST_DATABASE_URL
  ? assertSafeTestDatabase(process.env.TEST_DATABASE_URL)
  : null;
const describeDb = safeDatabase ? describe : describe.skip;
const databaseUrl = () => safeDatabase!.databaseUrl;

const RUN = `SEC_REDACT_${process.pid}_${Date.now()}`;
const EMAIL = 'victim.customer@example.test';
const INTERNAL_EMAIL = 'staff.auditor@example.test';
const PASSWORD = 'P@ssw0rd!SuperSecret1';
const TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const TOTP_CODE = '314159';
const RECOVERY = 'ABCD-EFGH-JKLM';
const STEP_UP_TOKEN = 'v1.abcdefghijklmnopqrstuvwxyz.ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-abc';
const SESSION_TOKEN = 'sess_raw_secret_token_value_1234567890';
const BANK_REF = 'TX-FULL-REF-99887766';
const ACCOUNT_NUMBER = '1234567890123456';
const IBAN = 'DE89370400440532013000';
const CARD = '4111111111111111';
const API_KEY = 'sk-abcdefghijklmnopqrstuvwx123456';
const BEARER = 'Bearer abcdefghijklmnopqrstuvwxyz0123456789';

let pool: pg.Pool;

function jsonOf(value: unknown): string {
  return JSON.stringify(value ?? null);
}

describe('central audit redaction primitives (no database)', () => {
  it('scrubs secrets and PII patterns from free text while keeping business text', () => {
    const input = [
      `Customer ${EMAIL} paid to ${IBAN} ref ${BANK_REF}`,
      `Authorization: ${BEARER}`,
      `cookie aoking_session=${SESSION_TOKEN}; aoking_csrf=csrfraw123`,
      `recovery code ${RECOVERY}`,
      `otpauth://totp/AOKING:${EMAIL}?secret=${TOTP_SECRET}&issuer=AOKING`,
      `jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnopqrstuvwx`,
      `api key ${API_KEY}`,
      `https://example.test/hook?key=webhook-secret-value&x=1`,
      'order OD-261216-0042 amount 12345 status APPROVED accountLast4 4321',
    ].join(' | ');
    const out = redactAuditText(input);
    for (const raw of [
      EMAIL, IBAN, BANK_REF, 'Bearer abcdefghijklmnop', SESSION_TOKEN, 'csrfraw123',
      RECOVERY, TOTP_SECRET, API_KEY, 'webhook-secret-value', 'eyJhbGciOiJIUzI1NiJ9',
    ]) {
      expect(out).not.toContain(raw);
    }
    expect(out).toContain(AUDIT_REDACTED_EMAIL);
    expect(out).toContain(AUDIT_REDACTED_BANK);
    expect(out).toContain(AUDIT_REDACTED_RECOVERY);
    expect(out).toContain(AUDIT_REDACTED);
    // Safe business content survives.
    expect(out).toContain('order OD-261216-0042 amount 12345 status APPROVED accountLast4 4321');
  });

  it('redacts sensitive keys recursively, in arrays and arbitrary depths', () => {
    const input = {
      orderNo: 'OD-261216-0042',
      amountCents: 12345,
      status: 'APPROVED',
      accountLast4: '4321',
      bankName: 'First Test Bank',
      bankAccountId: '3f2f6a1c-8d6e-4f5b-9b8a-1c2d3e4f5a6b',
      errorCode: 'VALIDATION',
      code: '123456',
      password: PASSWORD,
      newPassword: 'AnotherSecret123',
      temporaryPassword: 'TempSecret123',
      totpSecret: TOTP_SECRET,
      totpCode: TOTP_CODE,
      otp: '271828',
      recoveryCode: RECOVERY,
      recoveryCodes: [RECOVERY, 'WXYZ-2345-6789'],
      stepUpToken: STEP_UP_TOKEN,
      sessionToken: SESSION_TOKEN,
      csrfToken: 'csrfraw123',
      cookie: `aoking_session=${SESSION_TOKEN}`,
      authorization: BEARER,
      email: EMAIL,
      contactEmail: EMAIL,
      bankReference: BANK_REF,
      accountNumber: ACCOUNT_NUMBER,
      iban: IBAN,
      cardNumber: CARD,
      apiKey: API_KEY,
      webhookKey: 'webhook-secret-value',
      nested: {
        line: [{ email: EMAIL, password: PASSWORD, note: `mail ${EMAIL}` }],
        safe: 'keep-me',
      },
    };
    const out = redactAuditRecord(input);
    expect(out.orderNo).toBe('OD-261216-0042');
    expect(out.amountCents).toBe(12345);
    expect(out.status).toBe('APPROVED');
    expect(out.accountLast4).toBe('4321');
    expect(out.bankName).toBe('First Test Bank');
    expect(out.bankAccountId).toBe('3f2f6a1c-8d6e-4f5b-9b8a-1c2d3e4f5a6b');
    expect(out.errorCode).toBe('VALIDATION');
    expect(out.code).toBe(AUDIT_REDACTED);
    for (const key of [
      'password', 'newPassword', 'temporaryPassword', 'totpSecret', 'totpCode', 'otp',
      'recoveryCode', 'recoveryCodes', 'stepUpToken', 'sessionToken', 'csrfToken',
      'cookie', 'authorization', 'email', 'contactEmail', 'bankReference',
      'accountNumber', 'iban', 'cardNumber', 'apiKey', 'webhookKey',
    ]) {
      expect(out[key]).toBe(AUDIT_REDACTED);
    }
    const blob = jsonOf(out);
    for (const raw of [PASSWORD, 'AnotherSecret123', 'TempSecret123', TOTP_SECRET, TOTP_CODE, '271828', RECOVERY, STEP_UP_TOKEN, SESSION_TOKEN, 'csrfraw123', EMAIL, BANK_REF, ACCOUNT_NUMBER, IBAN, CARD, API_KEY, 'webhook-secret-value']) {
      expect(blob).not.toContain(raw);
    }
    const nested = out.nested as { line: Array<Record<string, unknown>>; safe: string };
    expect(nested.safe).toBe('keep-me');
    expect(nested.line[0].email).toBe(AUDIT_REDACTED);
    expect(nested.line[0].password).toBe(AUDIT_REDACTED);
    expect(nested.line[0].note).toBe(`mail ${AUDIT_REDACTED_EMAIL}`);
  });

  it('bounds depth, array/object size and handles circular values and long strings', () => {
    let deep: Record<string, unknown> = { leaf: 'value' };
    for (let i = 0; i < 20; i += 1) deep = { next: deep };
    const out = redactAuditValue({ deep, big: new Array(250).fill('x'), long: 'y'.repeat(5000) }) as Record<string, unknown>;
    const walk = (v: unknown): unknown => {
      let cur = v;
      for (let i = 0; i < 12; i += 1) {
        if (cur && typeof cur === 'object' && 'next' in (cur as Record<string, unknown>)) cur = (cur as Record<string, unknown>).next;
      }
      return cur;
    };
    expect(JSON.stringify(walk(out.deep))).toContain(AUDIT_TRUNCATED);
    expect((out.big as unknown[]).length).toBe(201);
    expect((out.big as unknown[])[200]).toBe(AUDIT_TRUNCATED);
    expect(String(out.long)).toContain(AUDIT_TRUNCATED);
    expect(String(out.long).length).toBeLessThan(4100);

    const circular: Record<string, unknown> = { name: 'loop' };
    circular.self = circular;
    const circularOut = redactAuditValue(circular) as Record<string, unknown>;
    expect(circularOut.self).toBe('[Circular]');
    // Idempotent and does not mutate input.
    const input = { email: EMAIL, safe: 1 };
    const once = redactAuditValue(input) as Record<string, unknown>;
    const twice = redactAuditValue(once) as Record<string, unknown>;
    expect(twice).toEqual(once);
    expect(input.email).toBe(EMAIL);
  });
});

describeDb('central audit redaction persistence (isolated DB)', () => {
  beforeAll(async () => {
    if (!safeDatabase) return;
    await runMigrations(databaseUrl());
    pool = createPool(databaseUrl());
  }, 30_000);

  afterAll(async () => {
    if (!pool) return;
    await pool.query(`DELETE FROM audit_logs WHERE action LIKE 'SEC_REDACT_%'`);
    await pool.end();
  }, 30_000);

  it('never persists password/TOTP/recovery/token/bank/e-mail payloads while keeping safe audit fields', async () => {
    const action = `${RUN}_PAYLOAD`;
    const id = await writeSecurityAudit(pool, {
      actorType: 'internal',
      actorId: randomUUID(),
      actorLabel: INTERNAL_EMAIL,
      actorRole: 'admin',
      action,
      targetType: 'order',
      targetId: randomUUID(),
      details: {
        orderNo: 'OD-261216-0042',
        amountCents: 12345,
        status: 'APPROVED',
        accountLast4: '4321',
        bankName: 'First Test Bank',
        accountNumber: ACCOUNT_NUMBER,
        bankReference: BANK_REF,
        password: PASSWORD,
        temporaryPassword: 'TempSecret123',
        totpSecret: TOTP_SECRET,
        totpCode: TOTP_CODE,
        recoveryCodes: [RECOVERY],
        stepUpToken: STEP_UP_TOKEN,
        sessionToken: SESSION_TOKEN,
        email: EMAIL,
        note: `paid by ${EMAIL} ref ${BANK_REF} iban ${IBAN} code ${RECOVERY}`,
      },
      reason: `Customer ${EMAIL} requested refund to ${IBAN}`,
      beforeData: { status: 'PENDING', email: EMAIL, password: PASSWORD },
      afterData: { status: 'APPROVED', bankReference: BANK_REF, amountCents: 12345, accountLast4: '4321' },
    });
    const row = (
      await pool.query('SELECT * FROM audit_logs WHERE id = $1', [id])
    ).rows[0] as Record<string, unknown>;
    const blob = jsonOf(row);
    for (const raw of [EMAIL, PASSWORD, 'TempSecret123', TOTP_SECRET, TOTP_CODE, RECOVERY, STEP_UP_TOKEN, SESSION_TOKEN, BANK_REF, ACCOUNT_NUMBER, IBAN]) {
      expect(blob).not.toContain(raw);
    }
    expect(row.actor_label).toBe(INTERNAL_EMAIL); // approved internal actor identity
    expect(row.action).toBe(action);
    expect(row.target_type).toBe('order');
    const details = row.details as Record<string, unknown>;
    expect(details.orderNo).toBe('OD-261216-0042');
    expect(details.amountCents).toBe(12345);
    expect(details.status).toBe('APPROVED');
    expect(details.accountLast4).toBe('4321');
    expect(details.bankName).toBe('First Test Bank');
    expect(details.password).toBe(AUDIT_REDACTED);
    expect(details.email).toBe(AUDIT_REDACTED);
    expect(details.accountNumber).toBe(AUDIT_REDACTED);
    expect(details.bankReference).toBe(AUDIT_REDACTED);
    expect(details.totpSecret).toBe(AUDIT_REDACTED);
    expect(String(details.note)).toContain(AUDIT_REDACTED_EMAIL);
    expect(String(details.note)).toContain(AUDIT_REDACTED_BANK);
    expect(String(row.reason)).toContain(AUDIT_REDACTED_EMAIL);
    expect(String(row.reason)).not.toContain(IBAN);
    const after = row.after_data as Record<string, unknown>;
    expect(after.status).toBe('APPROVED');
    expect(after.amountCents).toBe(12345);
    expect(after.accountLast4).toBe('4321');
    expect(after.bankReference).toBe(AUDIT_REDACTED);
    expect((row.before_data as Record<string, unknown>).password).toBe(AUDIT_REDACTED);
  });

  it('masks non-internal actor labels that contain an e-mail; preserves customer usernames', async () => {
    const emailAction = `${RUN}_CUSTOMER_EMAIL`;
    const usernameAction = `${RUN}_CUSTOMER_USERNAME`;
    await writeSecurityAudit(pool, {
      actorType: 'customer',
      actorId: randomUUID(),
      actorLabel: EMAIL,
      action: emailAction,
      details: { ok: true },
    });
    await writeSecurityAudit(pool, {
      actorType: 'customer',
      actorId: randomUUID(),
      actorLabel: 'AK000123A',
      action: usernameAction,
      details: { ok: true },
    });
    const rows = await pool.query('SELECT action, actor_label FROM audit_logs WHERE action = ANY($1::text[])', [[emailAction, usernameAction]]);
    const byAction = new Map(rows.rows.map(r => [r.action, r.actor_label]));
    expect(byAction.get(emailAction)).toBe(AUDIT_REDACTED_EMAIL);
    expect(byAction.get(usernameAction)).toBe('AK000123A');
    const blob = JSON.stringify(rows.rows);
    expect(blob).not.toContain(EMAIL);
  });

  it('applies the same redaction to the legacy 4B writeAudit path', async () => {
    const action = `${RUN}_LEGACY`;
    await writeAudit(pool, {
      actorType: 'internal',
      actorLabel: INTERNAL_EMAIL,
      action,
      targetType: 'customer_company',
      targetId: 'C000001',
      details: {
        email: EMAIL,
        password: PASSWORD,
        bankReference: BANK_REF,
        customerCode: 'C000001',
        note: `contact ${EMAIL}`,
      },
    });
    const row = (
      await pool.query('SELECT * FROM audit_logs WHERE action = $1', [action])
    ).rows[0] as Record<string, unknown>;
    const blob = jsonOf(row);
    for (const raw of [EMAIL, PASSWORD, BANK_REF]) expect(blob).not.toContain(raw);
    expect(row.actor_label).toBe(INTERNAL_EMAIL);
    const details = row.details as Record<string, unknown>;
    expect(details.customerCode).toBe('C000001');
    expect(details.email).toBe(AUDIT_REDACTED);
    expect(details.password).toBe(AUDIT_REDACTED);
    expect(details.bankReference).toBe(AUDIT_REDACTED);
  });

  it('scans every persisted audit row written by this suite for forbidden raw values', async () => {
    const rows = await pool.query(`SELECT * FROM audit_logs WHERE action LIKE 'SEC_REDACT_%'`);
    const blob = JSON.stringify(rows.rows);
    for (const raw of [EMAIL, PASSWORD, 'TempSecret123', TOTP_SECRET, TOTP_CODE, RECOVERY, STEP_UP_TOKEN, SESSION_TOKEN, BANK_REF, ACCOUNT_NUMBER, IBAN, CARD, API_KEY, 'webhook-secret-value']) {
      expect(blob).not.toContain(raw);
    }
    expect(rows.rowCount).toBeGreaterThanOrEqual(4);
  });
});
