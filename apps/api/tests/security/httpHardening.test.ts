import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import {
  createCsrfToken,
  ensureCsrfToken,
  isCsrfTokenValid,
  originMatchesHost,
  requireCsrf,
} from '../../src/http/csrf.js';

function miniApp() {
  const app = express();
  app.use(express.json());
  app.get('/api/auth/csrf', (req, res) => {
    res.status(200).json({ csrfToken: ensureCsrfToken(req, res, false) });
  });
  app.post('/api/echo', requireCsrf(false), (_req, res) => {
    res.status(200).json({ ok: true });
  });
  return app;
}

const HOST = 'app.example.test';
const ORIGIN = `https://${HOST}`;

function postCsrf(
  app: express.Express,
  opts: { token: string; cookie?: string; origin?: string | null; site?: string | null; host?: string }
) {
  let req = request(app)
    .post('/api/echo')
    .set('Host', opts.host ?? HOST)
    .set('X-CSRF-Token', opts.token)
    .set('Cookie', `aoking_csrf=${opts.cookie ?? opts.token}`);
  if (opts.origin !== null) req = req.set('Origin', opts.origin ?? ORIGIN);
  if (opts.site) req = req.set('Sec-Fetch-Site', opts.site);
  return req.send({});
}

async function csrfToken(app: express.Express, cookie?: string): Promise<string> {
  let req = request(app).get('/api/auth/csrf').set('Host', HOST);
  if (cookie) req = req.set('Cookie', `aoking_csrf=${cookie}`);
  const res = await req;
  expect(res.status).toBe(200);
  return res.body.csrfToken as string;
}

const envBackup = {
  nodeEnv: process.env.NODE_ENV,
  key: process.env.SECURITY_ENCRYPTION_KEY,
};

afterEach(() => {
  process.env.NODE_ENV = envBackup.nodeEnv;
  if (envBackup.key === undefined) delete process.env.SECURITY_ENCRYPTION_KEY;
  else process.env.SECURITY_ENCRYPTION_KEY = envBackup.key;
});

describe('CSRF hardening (signed double-submit + origin checks)', () => {
  it('compares Origin against Host with default/explicit ports and rejects opaque origins', () => {
    expect(originMatchesHost('https://app.example.test', 'app.example.test')).toBe(true);
    expect(originMatchesHost('https://app.example.test', 'app.example.test:443')).toBe(true);
    expect(originMatchesHost('http://app.example.test:8080', 'app.example.test:8080')).toBe(true);
    expect(originMatchesHost('http://app.example.test', 'app.example.test')).toBe(true);
    expect(originMatchesHost('http://app.example.test', 'app.example.test', 'https')).toBe(false);
    expect(originMatchesHost('https://app.example.test', 'app.example.test', 'https')).toBe(true);
    expect(originMatchesHost('https://app.example.test/path', 'app.example.test')).toBe(false);
    expect(originMatchesHost('http://127.0.0.1:18090', '127.0.0.1:18090')).toBe(true);
    expect(originMatchesHost('https://app.example.test', 'app.example.test:8443')).toBe(false);
    expect(originMatchesHost('http://app.example.test', 'app.example.test:443')).toBe(false);
    expect(originMatchesHost('https://app.example.test:443', 'app.example.test')).toBe(true);
    expect(originMatchesHost('https://evil.example.test', 'app.example.test')).toBe(false);
    expect(originMatchesHost('https://app.example.test.evil.test', 'app.example.test')).toBe(false);
    expect(originMatchesHost('https://user:pass@app.example.test', 'app.example.test')).toBe(false);
    expect(originMatchesHost('null', 'app.example.test')).toBe(false);
    expect(originMatchesHost('javascript:alert(1)', 'app.example.test')).toBe(false);
    expect(originMatchesHost('https://app.example.test', undefined)).toBe(false);
    expect(originMatchesHost(undefined, 'app.example.test')).toBe(false);
    expect(originMatchesHost('https://[::1]:8443', '[::1]:8443')).toBe(true);
    expect(originMatchesHost('https://[::1]', '[::1]')).toBe(true);
  });

  it('issues a server-signed token; accepts only matching cookie+header pairs', async () => {
    const app = miniApp();
    const token = await csrfToken(app);
    expect(token).toMatch(/^v1\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/);
    expect(isCsrfTokenValid(token)).toBe(true);
    expect(isCsrfTokenValid(`${token}x`)).toBe(false);
    expect(isCsrfTokenValid(token.replace(/.$/, c => (c === 'A' ? 'B' : 'A')))).toBe(false);
    expect((await postCsrf(app, { token })).status).toBe(200);
    expect((await postCsrf(app, { token, cookie: `${token}x` })).status).toBe(403);
    const missing = await request(app).post('/api/echo').set('Host', HOST).set('Cookie', `aoking_csrf=${token}`).send({});
    expect(missing.status).toBe(403);
    expect((await postCsrf(app, { token: 'x'.repeat(40) })).status).toBe(200); // legacy test-mode compatibility only
  });

  it('rejects cross-site Origin and Sec-Fetch-Site, while same-origin/none/absent pass', async () => {
    const app = miniApp();
    const token = await csrfToken(app);
    expect((await postCsrf(app, { token, origin: ORIGIN })).status).toBe(200);
    expect((await postCsrf(app, { token, origin: null })).status).toBe(200);
    expect((await postCsrf(app, { token, origin: 'https://evil.example.test' })).status).toBe(403);
    expect((await postCsrf(app, { token, origin: 'null' })).status).toBe(403);
    // Behind HTTPS proxy (X-Forwarded-Proto: https) an http:// Origin is rejected.
    const httpOrigin = await request(app)
      .post('/api/echo')
      .set('Host', HOST)
      .set('X-Forwarded-Proto', 'https')
      .set('Origin', 'http://app.example.test')
      .set('X-CSRF-Token', token)
      .set('Cookie', `aoking_csrf=${token}`)
      .send({});
    expect(httpOrigin.status).toBe(403);
    expect((await postCsrf(app, { token, site: 'same-origin' })).status).toBe(200);
    expect((await postCsrf(app, { token, site: 'none' })).status).toBe(200);
    expect((await postCsrf(app, { token, site: 'cross-site' })).status).toBe(403);
    expect((await postCsrf(app, { token, site: 'same-site' })).status).toBe(403);
    const cross = await postCsrf(app, { token, origin: 'https://evil.example.test' });
    expect(cross.body.error.code).toBe('csrf_failed');
  });

  it('replaces an attacker-chosen legacy cookie with a signed token', async () => {
    const app = miniApp();
    const attacker = 'A'.repeat(20); // invalid legacy shape even outside production
    const res = await request(app)
      .get('/api/auth/csrf')
      .set('Host', HOST)
      .set('Cookie', `aoking_csrf=${attacker}`);
    expect(res.status).toBe(200);
    expect(res.body.csrfToken).not.toBe(attacker);
    expect(res.body.csrfToken).toMatch(/^v1\./);
    const setCookie = (res.headers['set-cookie'] ?? []) as unknown as string[];
    expect(setCookie.join(';')).toContain('aoking_csrf=v1.');
  });

  it('in production mode rejects unsigned/forged/foreign-key tokens; signed tokens pass', async () => {
    process.env.NODE_ENV = 'production';
    process.env.SECURITY_ENCRYPTION_KEY = 'production-test-security-key-32bytes!!';
    const app = miniApp();
    // Signed under key A, then rotated to key B: key A tokens must be rejected.
    const foreign = createCsrfToken();
    const signed = await csrfToken(app);
    expect((await postCsrf(app, { token: signed })).status).toBe(200);
    // Legacy unsigned tokens (even well-formed) are rejected in production.
    expect((await postCsrf(app, { token: 'x'.repeat(40) })).status).toBe(403);
    expect((await postCsrf(app, { token: 'test-csrf-token-0123456789abcdef0123456789abcdef' })).status).toBe(403);
    // Attacker-chosen cookie cannot be reused as the token by GET /csrf.
    const res = await request(app).get('/api/auth/csrf').set('Host', HOST).set('Cookie', `aoking_csrf=${'A'.repeat(40)}`);
    expect(res.body.csrfToken).toMatch(/^v1\./);
    expect(res.body.csrfToken).not.toBe('A'.repeat(40));
    process.env.SECURITY_ENCRYPTION_KEY = 'another-production-security-key-32bytes';
    expect((await postCsrf(app, { token: foreign })).status).toBe(403);
    // Invalid signature shape.
    expect(isCsrfTokenValid('v1.' + 'A'.repeat(43) + '.' + 'B'.repeat(43))).toBe(false);
  });

  it('does not mistake body/query values for the CSRF header or cookie', async () => {
    const app = miniApp();
    const token = await csrfToken(app);
    const res = await request(app)
      .post(`/api/echo?csrfToken=${token}`)
      .set('Host', HOST)
      .set('Origin', ORIGIN)
      .send({ csrfToken: token, _csrf: token });
    expect(res.status).toBe(403);
  });
});

describe('HTTP payload limit hardening (413)', () => {
  it('returns a generic 413 for oversized JSON and keeps malformed JSON as 400', async () => {
    const app = createApp({ checkReadiness: async () => ({ ok: true, checks: {} }) });
    const big = await request(app)
      .post('/api/does-not-exist')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ payload: 'x'.repeat(1024 * 1024 + 128) }));
    expect(big.status).toBe(413);
    expect(big.body).toEqual({ error: { code: 'payload_too_large', message: 'Request body is too large.' } });
    expect(JSON.stringify(big.body)).not.toContain('PayloadTooLarge');
    expect(JSON.stringify(big.body)).not.toContain('stack');

    const malformed = await request(app)
      .post('/api/does-not-exist')
      .set('Content-Type', 'application/json')
      .send('{"broken"');
    expect(malformed.status).toBe(400);
    expect(malformed.body.error.code).toBe('invalid_json');

    const small = await request(app).post('/api/does-not-exist').send({ ok: true });
    expect(small.status).toBe(404);
    expect(small.headers['x-content-type-options']).toBe('nosniff');
  });
});
