import { describe, expect, it } from 'vitest';
import {
  TOTP_DEFAULT_WINDOW_STEPS,
  TOTP_MAX_WINDOW_STEPS,
  base32Decode,
  base32Encode,
  buildOtpAuthUri,
  decodeTotpSecret,
  generateTotp,
  generateTotpAtStep,
  generateTotpSecret,
  isTotpStepReplay,
  isValidTotpSecret,
  totpTimeStep,
  verifyTotp,
  verifyTotpWithReplay,
} from '../../src/security/totp.js';

const RFC_SHA1_SECRET = base32Encode(Buffer.from('12345678901234567890', 'ascii'));
const RFC_SHA256_SECRET = base32Encode(Buffer.from('12345678901234567890123456789012', 'ascii'));
const RFC_SHA512_SECRET = base32Encode(
  Buffer.from('1234567890123456789012345678901234567890123456789012345678901234', 'ascii')
);

// RFC 6238 Appendix B test vectors.
const RFC_VECTORS: Array<{ time: number; sha1: string; sha256: string; sha512: string }> = [
  { time: 59, sha1: '94287082', sha256: '46119246', sha512: '90693936' },
  { time: 1111111109, sha1: '07081804', sha256: '68084774', sha512: '25091201' },
  { time: 1111111111, sha1: '14050471', sha256: '67062674', sha512: '99943326' },
  { time: 1234567890, sha1: '89005924', sha256: '91819424', sha512: '93441116' },
  { time: 2000000000, sha1: '69279037', sha256: '90698825', sha512: '38618901' },
  { time: 20000000000, sha1: '65353130', sha256: '77737706', sha512: '47863826' },
];

const SIX_DIGIT_SHA1: Record<number, string> = {
  59: '287082',
  1111111109: '081804',
  1111111111: '050471',
  1234567890: '005924',
  2000000000: '279037',
  20000000000: '353130',
};

describe('base32 and TOTP secret handling', () => {
  it('matches RFC 4648 base32 test vectors and round-trips arbitrary bytes', () => {
    const vectors: Array<[string, string]> = [
      ['', ''],
      ['f', 'MY'],
      ['fo', 'MZXQ'],
      ['foo', 'MZXW6'],
      ['foob', 'MZXW6YQ'],
      ['fooba', 'MZXW6YTB'],
      ['foobar', 'MZXW6YTBOI'],
    ];
    for (const [plain, encoded] of vectors) {
      expect(base32Encode(Buffer.from(plain, 'ascii'))).toBe(encoded);
      expect(base32Decode(encoded).toString('ascii')).toBe(plain);
    }
    for (const length of [0, 1, 2, 3, 5, 10, 16, 20, 32, 64]) {
      const bytes = Buffer.from(Array.from({ length }, (_, i) => (i * 37 + 11) & 0xff));
      expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
    }
  });

  it('accepts user-typed base32 (case, spaces, hyphens, trailing padding) but rejects invalid input', () => {
    expect(base32Decode('mzxw6ytboi').toString('ascii')).toBe('foobar');
    expect(base32Decode('MZXW 6YTB-OI').toString('ascii')).toBe('foobar');
    expect(base32Decode('MZXW6YTBOI======').toString('ascii')).toBe('foobar');
    expect(() => base32Decode('MZ')).toThrow(/padding bits/);
    expect(() => base32Decode('MZXW6YTB0I')).toThrow(/Invalid base32 character/);
    expect(() => base32Decode('A')).toThrow(/Invalid base32 length/);
    expect(() => base32Decode('ABC')).toThrow(/Invalid base32 length/);
    expect(() => base32Decode('ABCDEF')).toThrow(/Invalid base32 length/);
    expect(() => base32Decode('MZ=XW')).toThrow(/padding/);
    expect(() => base32Decode(123 as unknown as string)).toThrow(TypeError);
  });

  it('enforces RFC 4226 secret bounds and generates random 160-bit secrets', () => {
    expect(RFC_SHA1_SECRET).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(decodeTotpSecret(RFC_SHA1_SECRET)).toEqual(Buffer.from('12345678901234567890', 'ascii'));
    expect(isValidTotpSecret(RFC_SHA1_SECRET)).toBe(true);
    expect(isValidTotpSecret(base32Encode(Buffer.alloc(15, 1)))).toBe(false);
    expect(isValidTotpSecret(base32Encode(Buffer.alloc(65, 1)))).toBe(false);
    expect(isValidTotpSecret('not base32!')).toBe(false);
    expect(isValidTotpSecret('')).toBe(false);
    expect(() => decodeTotpSecret(base32Encode(Buffer.alloc(15, 1)))).toThrow(/length/);
    expect(() => decodeTotpSecret('!!!!')).toThrow(/Invalid TOTP secret/);

    const generated = generateTotpSecret();
    expect(generated).toMatch(/^[A-Z2-7]{32}$/);
    expect(isValidTotpSecret(generated)).toBe(true);
    expect(decodeTotpSecret(generated)).toHaveLength(20);
    const unique = new Set(Array.from({ length: 20 }, () => generateTotpSecret()));
    expect(unique.size).toBe(20);
    expect(() => generateTotpSecret(15)).toThrow(RangeError);
    expect(() => generateTotpSecret(65)).toThrow(RangeError);
    expect(() => generateTotpSecret(20.5)).toThrow(RangeError);
  });
});

describe('RFC 6238 TOTP generation', () => {
  it('matches all RFC 6238 SHA-1, SHA-256 and SHA-512 test vectors', () => {
    for (const vector of RFC_VECTORS) {
      const step = Math.floor(vector.time / 30);
      expect(generateTotpAtStep(RFC_SHA1_SECRET, step, { digits: 8 })).toBe(vector.sha1);
      expect(generateTotpAtStep(RFC_SHA256_SECRET, step, { digits: 8, algorithm: 'sha256' })).toBe(
        vector.sha256
      );
      expect(generateTotpAtStep(RFC_SHA512_SECRET, step, { digits: 8, algorithm: 'sha512' })).toBe(
        vector.sha512
      );
    }
  });

  it('matches the 6-digit SHA-1 vectors used by authenticator apps', () => {
    for (const vector of RFC_VECTORS) {
      const step = Math.floor(vector.time / 30);
      expect(generateTotpAtStep(RFC_SHA1_SECRET, step)).toBe(SIX_DIGIT_SHA1[vector.time]);
    }
  });

  it('uses 30-second steps, 6 digits and SHA-1 by default and supports an explicit clock', () => {
    const now = 1_111_111_109_000;
    const code = generateTotp(RFC_SHA1_SECRET, { now });
    expect(code).toBe('081804');
    expect(generateTotp(RFC_SHA1_SECRET, { now: new Date(now) })).toBe('081804');
    expect(generateTotp(RFC_SHA1_SECRET)).toMatch(/^\d{6}$/);
    expect(generateTotp(RFC_SHA1_SECRET, { now, digits: 8 })).toBe('07081804');
    expect(generateTotp(RFC_SHA1_SECRET, { now, algorithm: 'sha256' })).not.toBe(code);
  });

  it('maps instants to time steps at 30-second and custom period boundaries', () => {
    expect(totpTimeStep(0)).toBe(0);
    expect(totpTimeStep(29_999)).toBe(0);
    expect(totpTimeStep(30_000)).toBe(1);
    expect(totpTimeStep(59_999)).toBe(1);
    expect(totpTimeStep(60_000)).toBe(2);
    expect(totpTimeStep(60_000, 60)).toBe(1);
    expect(() => totpTimeStep(-1)).toThrow(RangeError);
    expect(() => totpTimeStep(Number.NaN)).toThrow(RangeError);
    expect(() => totpTimeStep(1_000, 5)).toThrow(RangeError);
    expect(() => generateTotpAtStep(RFC_SHA1_SECRET, -1)).toThrow(RangeError);
    expect(() => generateTotpAtStep(RFC_SHA1_SECRET, 1.5)).toThrow(RangeError);
    expect(() => generateTotpAtStep(RFC_SHA1_SECRET, 0, { digits: 5 })).toThrow(RangeError);
    expect(() => generateTotpAtStep(RFC_SHA1_SECRET, 0, { periodSeconds: 1 })).toThrow(RangeError);
    expect(() => generateTotpAtStep(RFC_SHA1_SECRET, 0, { algorithm: 'md5' as never })).toThrow(
      RangeError
    );
  });
});

describe('TOTP verification with ±1 window', () => {
  const now = 1_700_000_000_000;
  const currentStep = totpTimeStep(now);
  const codeAt = (step: number) => generateTotpAtStep(RFC_SHA1_SECRET, step);

  it('accepts the current step and ±1 neighbouring steps by default', () => {
    const current = verifyTotp(RFC_SHA1_SECRET, codeAt(currentStep), { now });
    expect(current).toEqual({ valid: true, timeStep: currentStep, offset: 0 });
    expect(verifyTotp(RFC_SHA1_SECRET, codeAt(currentStep - 1), { now })).toEqual({
      valid: true,
      timeStep: currentStep - 1,
      offset: -1,
    });
    expect(verifyTotp(RFC_SHA1_SECRET, codeAt(currentStep + 1), { now })).toEqual({
      valid: true,
      timeStep: currentStep + 1,
      offset: 1,
    });
    expect(TOTP_DEFAULT_WINDOW_STEPS).toBe(1);
  });

  it('rejects steps outside the window and honours an explicit window', () => {
    expect(verifyTotp(RFC_SHA1_SECRET, codeAt(currentStep - 2), { now })).toEqual({
      valid: false,
      reason: 'invalid_code',
    });
    expect(verifyTotp(RFC_SHA1_SECRET, codeAt(currentStep + 2), { now })).toEqual({
      valid: false,
      reason: 'invalid_code',
    });
    expect(verifyTotp(RFC_SHA1_SECRET, codeAt(currentStep + 1), { now, window: 0 })).toEqual({
      valid: false,
      reason: 'invalid_code',
    });
    expect(verifyTotp(RFC_SHA1_SECRET, codeAt(currentStep + 2), { now, window: 2 })).toMatchObject({
      valid: true,
      timeStep: currentStep + 2,
    });
    expect(verifyTotp(RFC_SHA1_SECRET, codeAt(currentStep), { now, window: 0 })).toMatchObject({
      valid: true,
    });
    expect(verifyTotp(RFC_SHA1_SECRET, codeAt(currentStep), { now, window: TOTP_MAX_WINDOW_STEPS + 1 })).toEqual({
      valid: false,
      reason: 'invalid_options',
    });
    expect(verifyTotp(RFC_SHA1_SECRET, codeAt(currentStep), { now, window: -1 })).toEqual({
      valid: false,
      reason: 'invalid_options',
    });
  });

  it('accepts a token with surrounding whitespace but rejects malformed tokens', () => {
    expect(verifyTotp(RFC_SHA1_SECRET, `  ${codeAt(currentStep)}  `, { now })).toMatchObject({
      valid: true,
    });
    for (const token of ['', '12345', '1234567', '12345a', '12 3456', '١٢٣٤٥٦', null as unknown as string]) {
      expect(verifyTotp(RFC_SHA1_SECRET, token, { now })).toEqual({
        valid: false,
        reason: 'invalid_token',
      });
    }
  });

  it('reports invalid secrets, invalid codes and invalid options distinctly', () => {
    expect(verifyTotp('not-base32!', '123456', { now })).toEqual({
      valid: false,
      reason: 'invalid_secret',
    });
    expect(verifyTotp(base32Encode(Buffer.alloc(10, 2)), '123456', { now })).toEqual({
      valid: false,
      reason: 'invalid_secret',
    });
    expect(verifyTotp(RFC_SHA1_SECRET, '000000', { now })).toEqual({
      valid: false,
      reason: 'invalid_code',
    });
    expect(verifyTotp(RFC_SHA1_SECRET, codeAt(currentStep), { now, digits: 5 })).toEqual({
      valid: false,
      reason: 'invalid_options',
    });
    expect(verifyTotp(RFC_SHA1_SECRET, codeAt(currentStep), { now: Number.NaN })).toEqual({
      valid: false,
      reason: 'invalid_options',
    });
    // A code for the default SHA-1 algorithm must not verify under SHA-256.
    expect(verifyTotp(RFC_SHA1_SECRET, codeAt(currentStep), { now, algorithm: 'sha256' })).toEqual({
      valid: false,
      reason: 'invalid_code',
    });
    // 8-digit codes only verify when 8 digits are configured.
    const eightDigit = generateTotpAtStep(RFC_SHA1_SECRET, currentStep, { digits: 8 });
    expect(verifyTotp(RFC_SHA1_SECRET, eightDigit, { now })).toEqual({
      valid: false,
      reason: 'invalid_token',
    });
    expect(verifyTotp(RFC_SHA1_SECRET, eightDigit, { now, digits: 8 })).toMatchObject({ valid: true });
  });
});

describe('TOTP replay protection (monotonic last-used step)', () => {
  const now = 1_700_000_000_000;
  const currentStep = totpTimeStep(now);
  const codeAt = (step: number) => generateTotpAtStep(RFC_SHA1_SECRET, step);

  it('accepts a fresh step and returns the next replay marker', () => {
    const result = verifyTotpWithReplay(RFC_SHA1_SECRET, codeAt(currentStep), null, { now });
    expect(result).toEqual({
      valid: true,
      timeStep: currentStep,
      offset: 0,
      nextLastAcceptedStep: currentStep,
    });
    // A first login after a previous step (e.g. yesterday) is accepted.
    expect(verifyTotpWithReplay(RFC_SHA1_SECRET, codeAt(currentStep), currentStep - 100, { now })).toMatchObject({
      valid: true,
      nextLastAcceptedStep: currentStep,
    });
    expect(verifyTotpWithReplay(RFC_SHA1_SECRET, codeAt(currentStep), undefined, { now })).toMatchObject({
      valid: true,
    });
  });

  it('rejects reuse of the same time step and any older step as replay', () => {
    expect(verifyTotpWithReplay(RFC_SHA1_SECRET, codeAt(currentStep), currentStep, { now })).toEqual({
      valid: false,
      reason: 'replay',
    });
    expect(verifyTotpWithReplay(RFC_SHA1_SECRET, codeAt(currentStep - 1), currentStep - 1, { now })).toEqual({
      valid: false,
      reason: 'replay',
    });
    // Code from a step that was not itself consumed but is older than the
    // marker is still rejected: the marker is monotonic.
    expect(verifyTotpWithReplay(RFC_SHA1_SECRET, codeAt(currentStep - 1), currentStep, { now })).toEqual({
      valid: false,
      reason: 'replay',
    });
    expect(verifyTotpWithReplay(RFC_SHA1_SECRET, codeAt(currentStep), currentStep + 1, { now })).toEqual({
      valid: false,
      reason: 'replay',
    });
  });

  it('accepts a strictly newer step within the drift window', () => {
    const next = verifyTotpWithReplay(RFC_SHA1_SECRET, codeAt(currentStep + 1), currentStep, { now });
    expect(next).toEqual({
      valid: true,
      timeStep: currentStep + 1,
      offset: 1,
      nextLastAcceptedStep: currentStep + 1,
    });
    // Once the future step is burned, the earlier current-step code is replay.
    expect(verifyTotpWithReplay(RFC_SHA1_SECRET, codeAt(currentStep), currentStep + 1, { now })).toEqual({
      valid: false,
      reason: 'replay',
    });
  });

  it('reports stale codes outside the window as invalid rather than replay', () => {
    expect(verifyTotpWithReplay(RFC_SHA1_SECRET, codeAt(currentStep - 5), currentStep - 5, { now })).toEqual({
      valid: false,
      reason: 'invalid_code',
    });
  });

  it('validates the replay marker and still rejects malformed input safely', () => {
    expect(verifyTotpWithReplay(RFC_SHA1_SECRET, codeAt(currentStep), -1, { now })).toEqual({
      valid: false,
      reason: 'invalid_options',
    });
    expect(verifyTotpWithReplay(RFC_SHA1_SECRET, codeAt(currentStep), 1.5, { now })).toEqual({
      valid: false,
      reason: 'invalid_options',
    });
    expect(verifyTotpWithReplay('bad!', codeAt(currentStep), null, { now })).toEqual({
      valid: false,
      reason: 'invalid_secret',
    });
    expect(verifyTotpWithReplay(RFC_SHA1_SECRET, '12345', null, { now })).toEqual({
      valid: false,
      reason: 'invalid_token',
    });
    expect(isTotpStepReplay(null, 10)).toBe(false);
    expect(isTotpStepReplay(undefined, 10)).toBe(false);
    expect(isTotpStepReplay(10, 11)).toBe(false);
    expect(isTotpStepReplay(10, 10)).toBe(true);
    expect(isTotpStepReplay(10, 9)).toBe(true);
  });

  it('the non-replay verifier is documented as unsafe for authentication reuse', () => {
    // Same step twice: plain verify accepts, replay-aware verify rejects.
    expect(verifyTotp(RFC_SHA1_SECRET, codeAt(currentStep), { now })).toMatchObject({ valid: true });
    expect(verifyTotp(RFC_SHA1_SECRET, codeAt(currentStep), { now })).toMatchObject({ valid: true });
    expect(verifyTotpWithReplay(RFC_SHA1_SECRET, codeAt(currentStep), currentStep, { now })).toEqual({
      valid: false,
      reason: 'replay',
    });
  });
});

describe('otpauth:// provisioning URI', () => {
  it('builds a parseable standard URI with canonical secret and encoded labels', () => {
    const secret = generateTotpSecret();
    const uri = buildOtpAuthUri({
      issuer: 'AOKING Direct',
      accountName: 'buyer+ops@example.com',
      secret: secret.toLowerCase(),
    });
    expect(uri.startsWith('otpauth://totp/')).toBe(true);
    const url = new URL(uri);
    expect(url.protocol).toBe('otpauth:');
    expect(url.hostname).toBe('totp');
    expect(decodeURIComponent(url.pathname.slice(1))).toBe('AOKING Direct:buyer+ops@example.com');
    expect(url.searchParams.get('secret')).toBe(secret);
    expect(url.searchParams.get('issuer')).toBe('AOKING Direct');
    expect(url.searchParams.get('algorithm')).toBe('SHA1');
    expect(url.searchParams.get('digits')).toBe('6');
    expect(url.searchParams.get('period')).toBe('30');
    // Spaces are percent-encoded, not left raw or turned into '+'.
    expect(uri).toContain('issuer=AOKING%20Direct');
  });

  it('supports non-ASCII account labels and explicit TOTP options', () => {
    const secret = generateTotpSecret();
    const uri = buildOtpAuthUri({
      issuer: '奥王 AOKING',
      accountName: '员工一@example.com',
      secret,
      digits: 8,
      periodSeconds: 60,
      algorithm: 'sha256',
    });
    const url = new URL(uri);
    expect(url.searchParams.get('algorithm')).toBe('SHA256');
    expect(url.searchParams.get('digits')).toBe('8');
    expect(url.searchParams.get('period')).toBe('60');
    expect(url.searchParams.get('issuer')).toBe('奥王 AOKING');
    expect(decodeURIComponent(url.pathname.slice(1))).toBe('奥王 AOKING:员工一@example.com');
    const parsed = verifyTotp(secret, generateTotpAtStep(secret, 10, { digits: 8, periodSeconds: 60, algorithm: 'sha256' }), {
      now: 10 * 60 * 1000,
      digits: 8,
      periodSeconds: 60,
      algorithm: 'sha256',
      window: 0,
    });
    expect(parsed).toMatchObject({ valid: true });
  });

  it('rejects invalid labels, secrets and option values', () => {
    const secret = generateTotpSecret();
    const base = { issuer: 'AOKING Direct', accountName: 'ops@example.com', secret };
    expect(() => buildOtpAuthUri({ ...base, issuer: '' })).toThrow(/issuer/);
    expect(() => buildOtpAuthUri({ ...base, issuer: '   ' })).toThrow(/issuer/);
    expect(() => buildOtpAuthUri({ ...base, issuer: 'Bad:Issuer' })).toThrow(/issuer/);
    expect(() => buildOtpAuthUri({ ...base, issuer: 'line\nbreak' })).toThrow(/issuer/);
    expect(() => buildOtpAuthUri({ ...base, accountName: '' })).toThrow(/accountName/);
    expect(() => buildOtpAuthUri({ ...base, accountName: 'a'.repeat(321) })).toThrow(/accountName/);
    expect(() => buildOtpAuthUri({ ...base, secret: 'not-base32!' })).toThrow(/secret/);
    expect(() => buildOtpAuthUri({ ...base, secret: base32Encode(Buffer.alloc(8, 1)) })).toThrow(/secret/);
    expect(() => buildOtpAuthUri({ ...base, digits: 5 })).toThrow(RangeError);
    expect(() => buildOtpAuthUri({ ...base, periodSeconds: 5 })).toThrow(RangeError);
    expect(() => buildOtpAuthUri(undefined as unknown as typeof base)).toThrow(/input is required/);
  });
});
