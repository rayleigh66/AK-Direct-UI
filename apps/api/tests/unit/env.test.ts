import { describe, expect, it } from 'vitest';
import { loadEnv, redactDatabaseUrl } from '../../src/config/env.js';

// Explicit test key (never a production value): 32 bytes as base64.
const TEST_SECURITY_KEY = Buffer.from('0123456789abcdef0123456789abcdef', 'utf8').toString('base64');
const valid = {
  NODE_ENV: 'test',
  PORT: '4000',
  DATABASE_URL: 'postgres://aoking:secret@localhost:5432/aoking_direct_test',
  SECURITY_ENCRYPTION_KEY: TEST_SECURITY_KEY,
} as NodeJS.ProcessEnv;

describe('API environment validation', () => {
  it('loads a valid environment and defaults the port', () => {
    const parsed = loadEnv({ ...valid, PORT: undefined });
    expect(parsed.nodeEnv).toBe('test');
    expect(parsed.port).toBe(4000);
    expect(parsed.databaseUrl).toContain('aoking_direct_test');
  });

  it('rejects missing or invalid database configuration without echoing it', () => {
    expect(() => loadEnv({ ...valid, DATABASE_URL: undefined })).toThrow(/DATABASE_URL is required/);
    expect(() => loadEnv({ ...valid, DATABASE_URL: 'not-a-url' })).toThrow(/valid URL/);
    expect(() =>
      loadEnv({ ...valid, DATABASE_URL: 'mysql://user:secret@localhost/db' })
    ).toThrow(/postgres/);
    expect(() => loadEnv({ ...valid, PORT: '0' })).toThrow(/PORT/);
    expect(() => loadEnv({ ...valid, PORT: 'abc' })).toThrow(/PORT/);
    expect(() => loadEnv({ ...valid, NODE_ENV: 'staging' })).toThrow(/NODE_ENV/);
  });

  it('validates the configurable order-number time zone', () => {
    expect(loadEnv(valid).orderNumberTimeZone).toBe('UTC');
    expect(
      loadEnv({ ...valid, ORDER_NUMBER_TIME_ZONE: 'Asia/Shanghai' }).orderNumberTimeZone
    ).toBe('Asia/Shanghai');
    expect(() =>
      loadEnv({ ...valid, ORDER_NUMBER_TIME_ZONE: 'Not/AZone' })
    ).toThrow(/ORDER_NUMBER_TIME_ZONE/);
  });

  it('requires an explicit strong SECURITY_ENCRYPTION_KEY and fails closed in production', () => {
    // No default/generated key in any environment.
    expect(() => loadEnv({ ...valid, SECURITY_ENCRYPTION_KEY: undefined })).toThrow(
      /SECURITY_ENCRYPTION_KEY/
    );
    expect(() => loadEnv({ ...valid, SECURITY_ENCRYPTION_KEY: '' })).toThrow(/SECURITY_ENCRYPTION_KEY/);
    expect(() => loadEnv({ ...valid, SECURITY_ENCRYPTION_KEY: 'too-short' })).toThrow(
      /SECURITY_ENCRYPTION_KEY/
    );
    expect(() =>
      loadEnv({ ...valid, SECURITY_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64') })
    ).toThrow(/SECURITY_ENCRYPTION_KEY/);
    const parsed = loadEnv(valid);
    expect(parsed.securityEncryptionKey).toHaveLength(32);
    // Production additionally requires Secure cookies (fail-closed).
    expect(() =>
      loadEnv({ ...valid, NODE_ENV: 'production', COOKIE_SECURE: 'false' })
    ).toThrow(/COOKIE_SECURE/);
    expect(loadEnv({ ...valid, NODE_ENV: 'production' }).cookieSecure).toBe(true);
  });

  it('enforces the frozen internal session ceilings (30m idle / 12h absolute)', () => {
    const parsed = loadEnv(valid);
    expect(parsed.internalSessionIdleHours).toBe(0.5);
    expect(parsed.internalSessionAbsoluteHours).toBe(12);
    expect(loadEnv({ ...valid, INTERNAL_SESSION_IDLE_HOURS: '0.5' }).internalSessionIdleHours).toBe(0.5);
    expect(() => loadEnv({ ...valid, INTERNAL_SESSION_IDLE_HOURS: '2' })).toThrow(
      /INTERNAL_SESSION_IDLE_HOURS/
    );
    expect(() => loadEnv({ ...valid, INTERNAL_SESSION_ABSOLUTE_HOURS: '24' })).toThrow(
      /INTERNAL_SESSION_ABSOLUTE_HOURS/
    );
  });

  it('redacts database credentials for safe logging', () => {
    const redacted = redactDatabaseUrl(valid.DATABASE_URL!);
    expect(redacted).not.toContain('secret');
    expect(redacted).toContain('***');
  });
});
