#!/usr/bin/env node
/**
 * Repeatable read-path load probe for P38 / AT48.
 *
 * Runs against an explicitly supplied isolated base URL only; never defaults to
 * 8087/8088 production-like data. It logs in through the real CSRF flow and
 * measures a configurable GET request. No writes are performed beyond login,
 * CSRF issuance and session activity.
 *
 *   LOAD_BASE_URL=http://127.0.0.1:18090 \
 *   LOAD_USERNAME=admin@example.test LOAD_PASSWORD=... \
 *   LOAD_PATH=/api/orders LOAD_CONCURRENCY=8 LOAD_DURATION_SECONDS=20 \
 *   node scripts/v1/load-test.mjs
 *
 * Output is JSON (latency in ms, p50/p95/p99, throughput, status counts).
 */
const base = (process.env.LOAD_BASE_URL ?? '').trim().replace(/\/$/, '');
const username = process.env.LOAD_USERNAME ?? '';
const password = process.env.LOAD_PASSWORD ?? '';
const path = process.env.LOAD_PATH ?? '/api/health';
const concurrency = Number(process.env.LOAD_CONCURRENCY ?? 8);
const durationSeconds = Number(process.env.LOAD_DURATION_SECONDS ?? 15);
const timeoutMs = Number(process.env.LOAD_TIMEOUT_MS ?? 10000);
const maxP95Ms = Number(process.env.LOAD_MAX_P95_MS ?? 0);
const maxErrorRate = Number(process.env.LOAD_MAX_ERROR_RATE ?? 0);
const expectStatus = process.env.LOAD_EXPECT_STATUS ? Number(process.env.LOAD_EXPECT_STATUS) : 200;

if (!base) {
  console.error('LOAD_BASE_URL is required (use an isolated test stack).');
  process.exit(2);
}
if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 200) {
  console.error('LOAD_CONCURRENCY must be an integer from 1 to 200.');
  process.exit(2);
}
if (!Number.isFinite(durationSeconds) || durationSeconds < 1 || durationSeconds > 600) {
  console.error('LOAD_DURATION_SECONDS must be between 1 and 600.');
  process.exit(2);
}
if (/127\.0\.0\.1:(8087|8088)\b|localhost:(8087|8088)\b/.test(base)) {
  console.error('Refusing to load-test the existing 8087/8088 environments. Use the isolated RC stack.');
  process.exit(2);
}

class CookieJar {
  constructor() {
    this.cookies = new Map();
  }
  absorb(response) {
    const values = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
    for (const header of values) {
      const [pair] = header.split(';');
      const index = pair.indexOf('=');
      if (index > 0) this.cookies.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
    }
  }
  header() {
    return [...this.cookies.entries()].map(([key, value]) => `${key}=${value}`).join('; ');
  }
}

async function request(jar, method, requestPath, { body, csrf, headers = {} } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = performance.now();
  try {
    const response = await fetch(`${base}${requestPath}`, {
      method,
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
        ...(jar.header() ? { Cookie: jar.header() } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: 'manual',
    });
    jar.absorb(response);
    const text = await response.text();
    return { status: response.status, text, ms: performance.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

async function loginWorker() {
  const jar = new CookieJar();
  let csrf = '';
  if (username) {
    const tokenResponse = await request(jar, 'GET', '/api/auth/csrf');
    if (tokenResponse.status !== 200) throw new Error(`csrf returned ${tokenResponse.status}`);
    csrf = JSON.parse(tokenResponse.text).csrfToken;
    const loginResponse = await request(jar, 'POST', '/api/auth/login', {
      body: { username, password },
      csrf,
    });
    if (loginResponse.status !== 200) {
      throw new Error(`login returned ${loginResponse.status}: ${loginResponse.text.slice(0, 200)}`);
    }
  }
  return { jar, csrf };
}

const latencies = [];
const statuses = {};
const errors = [];
let completed = 0;
const deadline = performance.now() + durationSeconds * 1000;

async function worker(id) {
  let auth;
  try {
    auth = await loginWorker();
  } catch (error) {
    errors.push({ worker: id, phase: 'login', message: String(error.message ?? error) });
    return;
  }
  while (performance.now() < deadline) {
    try {
      const response = await request(auth.jar, 'GET', path, { csrf: auth.csrf });
      latencies.push(response.ms);
      statuses[response.status] = (statuses[response.status] ?? 0) + 1;
      completed += 1;
      if (response.status !== expectStatus) {
        errors.push({ worker: id, status: response.status, body: response.text.slice(0, 180) });
      }
    } catch (error) {
      completed += 1;
      errors.push({ worker: id, message: String(error.message ?? error) });
    }
  }
}

const startedAt = performance.now();
await Promise.all(Array.from({ length: concurrency }, (_, index) => worker(index + 1)));
const elapsedSeconds = (performance.now() - startedAt) / 1000;
const sorted = [...latencies].sort((a, b) => a - b);
const percentile = p => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : 0);
const round = n => Number(n.toFixed(2));
const errorRate = completed ? errors.length / completed : 0;
const summary = {
  schema: 'aoking-direct-load-probe/v1',
  base,
  path,
  concurrency,
  durationSeconds: round(elapsedSeconds),
  requests: completed,
  throughputPerSecond: round(completed / elapsedSeconds),
  statusCounts: statuses,
  errors: {
    count: errors.length,
    rate: Number(errorRate.toFixed(4)),
    sample: errors.slice(0, 5),
  },
  latencyMs: {
    min: round(sorted[0] ?? 0),
    p50: round(percentile(0.5)),
    p95: round(percentile(0.95)),
    p99: round(percentile(0.99)),
    max: round(sorted.at(-1) ?? 0),
  },
  threshold: {
    maxErrorRate,
    maxP95Ms,
    passed: errorRate <= maxErrorRate && (maxP95Ms <= 0 || percentile(0.95) <= maxP95Ms),
  },
};
console.log(JSON.stringify(summary, null, 2));
if (maxErrorRate >= 0 && errorRate > maxErrorRate) process.exit(1);
if (maxP95Ms > 0 && percentile(0.95) > maxP95Ms) process.exit(1);
