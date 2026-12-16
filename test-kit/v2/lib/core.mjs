/**
 * Test Kit v2 core: env/guard parsing, RFC 6238 TOTP, API session, DB access,
 * state + credential persistence.
 *
 * Security rules enforced here:
 *  - no password, TOTP secret, recovery code or session cookie is ever printed
 *    to stdout/stderr; secrets only go to 0600 files under test-kit/v2/.state.
 *  - installation is refused in production (NODE_ENV=production, an env file
 *    with NODE_ENV/API_NODE_ENV=production, or the protected real/UAT/QA
 *    projects and ports).
 *  - the kit only talks to loopback targets and only after explicit project
 *    ownership / allow-list checks.
 */
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { execFile } from 'node:child_process';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const KIT_DIR = path.resolve(HERE, '..');
export const REPO_ROOT = path.resolve(KIT_DIR, '..', '..');
export const STATE_DIR = path.join(KIT_DIR, '.state');
export const KIT_VERSION = '2.0.0';

/** Existing stacks that must never be touched by the Test Kit. */
export const PROTECTED_PROJECTS = new Set([
  'akd-main-8087',
  'akd-v1-uat',
  'akdv1-real1215',
  'akd4b05-verify',
  'akdv1-p022-qa',
  'akdv1-p022-qa-testpg',
  'akdv1-devtest',
]);
export const PROTECTED_PORTS = new Set([8087, 8088, 18889, 55489, 55490, 55491]);
/** QA/RC stacks the kit may target only with an explicit `--allow-project <name>`. */
export const EXPLICIT_ONLY_PROJECTS = new Set(['akdv1-v1-rc', 'akdv1-p022-qa']);

export class KitError extends Error {
  constructor(message, { code = 'kit_error', exitCode = 1 } = {}) {
    super(message);
    this.code = code;
    this.exitCode = exitCode;
  }
}

export function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

export async function sha256File(file) {
  return sha256Hex(await readFile(file));
}

export function randomPassword() {
  // 22 chars, four character classes, no dictionary/sequence fragments.
  return `Tk2!${randomBytes(11).toString('base64url')}#9xZ`;
}

export function newBatchId(now = new Date()) {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return `TK2-${y}${m}${d}-${randomBytes(3).toString('hex').toUpperCase()}`;
}

// ---------------------------------------------------------------------------
// CLI args + env file
// ---------------------------------------------------------------------------
export function parseArgs(argv) {
  const args = {
    envFile: null,
    mode: null,
    allowProject: null,
    json: false,
    batch: null,
    installId: null,
    help: false,
    skipImages: false,
    keepState: false,
    baseOnly: false,
  };
  const modes = new Map([
    ['--preview', 'preview'],
    ['--status', 'status'],
    ['--install', 'install'],
    ['--uninstall', 'uninstall'],
    ['--retire', 'retire'],
    ['--verify', 'verify'],
    ['--help', 'help'],
    ['-h', 'help'],
  ]);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (modes.has(arg)) {
      if (arg === '--help' || arg === '-h') args.help = true;
      else if (args.mode && args.mode !== modes.get(arg)) {
        throw new KitError(`Choose exactly one mode (got --${args.mode} and ${arg}).`, { exitCode: 2 });
      } else args.mode = modes.get(arg);
    } else if (arg === '--env-file') args.envFile = argv[++i] ?? null;
    else if (arg.startsWith('--env-file=')) args.envFile = arg.slice('--env-file='.length);
    else if (arg === '--allow-project') args.allowProject = argv[++i] ?? null;
    else if (arg.startsWith('--allow-project=')) args.allowProject = arg.slice('--allow-project='.length);
    else if (arg === '--batch') args.batch = argv[++i] ?? null;
    else if (arg === '--install-id') args.installId = argv[++i] ?? null;
    else if (arg === '--json') args.json = true;
    else if (arg === '--skip-images') args.skipImages = true;
    else if (arg === '--keep-state') args.keepState = true;
    else if (arg === '--base-only') args.baseOnly = true;
    else if (arg === '--') continue;
    else throw new KitError(`Unknown argument: ${arg}`, { exitCode: 2 });
  }
  if (args.help) return args;
  if (!args.envFile) throw new KitError('--env-file <path> is required (the 0600 stack env file).', { exitCode: 2 });
  if (!args.mode) throw new KitError('Choose one of --preview/--status/--install/--uninstall/--retire/--verify.', { exitCode: 2 });
  return args;
}

function parseEnvText(text) {
  const env = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
  return env;
}

function urlWithPassword(user, password, host, port, db) {
  return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${encodeURIComponent(db)}`;
}

export async function loadTarget(envFileArg, { allowProject = null } = {}) {
  const envFile = path.resolve(envFileArg);
  let stat;
  try {
    stat = await import('node:fs/promises').then(fs => fs.lstat(envFile));
  } catch {
    throw new KitError(`Env file not found: ${envFile}`, { exitCode: 2 });
  }
  if (!stat.isFile() || (stat.mode & 0o777) !== 0o600) {
    throw new KitError(`Env file must be a regular 0600 file: ${envFile}`, { exitCode: 2 });
  }
  const env = parseEnvText(await readFile(envFile, 'utf8'));
  const project = env.COMPOSE_PROJECT_NAME || '';
  const webPort = Number(env.WEB_PORT || 0);
  const pgPort = Number(env.TESTKIT_PG_PORT || env.QA_PG_PORT || env.PG_PORT || 0);
  const dbName = env.POSTGRES_DB || '';
  const owner = env.POSTGRES_USER || '';
  const ownerPassword = env.POSTGRES_PASSWORD || '';
  const runtime = env.RUNTIME_DB_USER || '';
  const runtimePassword = env.RUNTIME_DB_PASSWORD || '';
  const instance = env.TESTKIT_INSTANCE || env.QA_INSTANCE || '';
  const target = {
    envFile,
    env,
    project,
    webPort,
    pgPort,
    dbName,
    owner,
    runtime,
    instance,
    baseUrl: webPort ? `http://127.0.0.1:${webPort}` : '',
    ownerUrl: ownerPassword && pgPort ? urlWithPassword(owner, ownerPassword, '127.0.0.1', pgPort, dbName) : '',
    runtimeUrl: runtimePassword && pgPort ? urlWithPassword(runtime, runtimePassword, '127.0.0.1', pgPort, dbName) : '',
    isOwnTestKitStack: project.startsWith('akdv1-testkit-') && Boolean(env.TESTKIT_INSTANCE),
    allowProject,
  };
  return target;
}

/**
 * Guard evaluation. `write` is true for --install/--uninstall/--retire; a
 * blocked write target throws, while read-only modes report the reasons.
 */
export function evaluateGuards(target, { write = false, processEnv = process.env, allowProject = target.allowProject } = {}) {
  const reasons = [];
  const notes = [];
  const env = target.env;
  if (processEnv.NODE_ENV === 'production') reasons.push('process NODE_ENV=production');
  if (env.NODE_ENV === 'production' || env.API_NODE_ENV === 'production') reasons.push('env file NODE_ENV/API_NODE_ENV=production');
  if (processEnv.AOKING_TESTKIT_ALLOW_PRODUCTION === '1') reasons.push('production override is not supported');
  if (!target.project || !target.webPort || !target.pgPort || !target.dbName || !target.owner) {
    reasons.push('env file is missing required stack fields (COMPOSE_PROJECT_NAME/WEB_PORT/PG port/POSTGRES_DB/POSTGRES_USER)');
  }
  if (PROTECTED_PROJECTS.has(target.project)) reasons.push(`project ${target.project} is a protected real/UAT/QA stack`);
  if (PROTECTED_PORTS.has(target.webPort) || PROTECTED_PORTS.has(target.pgPort)) {
    reasons.push(`port ${PROTECTED_PORTS.has(target.webPort) ? target.webPort : target.pgPort} is protected (8087/8088/18889/55489/55490/55491)`);
  }
  if (!target.baseUrl || !/^http:\/\/127\.0\.0\.1:\d+$/.test(target.baseUrl)) {
    reasons.push('target must be loopback HTTP on 127.0.0.1 (no remote/production hosts)');
  }
  if (/prod/i.test(target.project)) reasons.push(`project ${target.project} looks like a production stack`);
  let ownership = 'unknown';
  if (target.isOwnTestKitStack) {
    ownership = 'own-testkit';
    notes.push(`own Test Kit stack (instance ${target.instance || 'n/a'})`);
  } else if (EXPLICIT_ONLY_PROJECTS.has(target.project) || /(^|[-_])(qa|rc|test|uat)([-_]|$)/i.test(target.project)) {
    ownership = 'external-test';
    if (allowProject !== target.project) {
      reasons.push(`external QA/RC project ${target.project} requires explicit --allow-project ${target.project}`);
    } else {
      notes.push(`external test stack ${target.project} explicitly allowed by --allow-project`);
    }
  } else if (allowProject === target.project) {
    ownership = 'explicit';
    notes.push(`project ${target.project} explicitly allowed by --allow-project`);
  } else {
    reasons.push(`project ${target.project || '(empty)'} is not a recognised Test Kit/QA/RC stack; pass --allow-project ${target.project || '<name>'} to confirm ownership`);
  }
  const blocked = reasons.length > 0;
  return {
    ownership,
    productionBlocked: reasons.some(r => /production/.test(r)),
    blocked,
    reasons,
    notes,
    writeAllowed: !blocked,
  };
}

export function assertWritable(guards) {
  if (guards.blocked) {
    throw new KitError(
      `Refusing to modify target: ${guards.reasons.join('; ')}. Install/uninstall/retire are disabled for protected or production targets.`,
      { code: 'guard_blocked', exitCode: 3 }
    );
  }
}

// ---------------------------------------------------------------------------
// RFC 6238 TOTP (SHA-1, 6 digits, 30s) + strict replay-safe scheduler
// ---------------------------------------------------------------------------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function generateTotpSecret(byteLength = 20) {
  const bytes = randomBytes(byteLength);
  let buffer = 0;
  let bits = 0;
  let out = '';
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) out += B32[(buffer << (5 - bits)) & 31];
  return out;
}

export function base32Decode(input) {
  const normalized = String(input).trim().replace(/[\s-]+/g, '').toUpperCase().replace(/=+$/, '');
  let buffer = 0;
  let bits = 0;
  const bytes = [];
  for (const char of normalized) {
    const index = B32.indexOf(char);
    if (index < 0) throw new Error('Invalid base32 character.');
    buffer = (buffer << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((buffer >>> (bits - 8)) & 0xff);
      bits -= 8;
      buffer &= (1 << bits) - 1;
    }
  }
  return Buffer.from(bytes);
}

export function totpAtStep(secret, step, digits = 6) {
  const key = base32Decode(secret);
  const counter = Buffer.alloc(8);
  counter.writeUInt32BE(Math.floor(step / 2 ** 32), 0);
  counter.writeUInt32BE(step >>> 0, 4);
  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(binary % 10 ** digits).padStart(digits, '0');
}

export function currentTotpStep(nowMs = Date.now()) {
  return Math.floor(nowMs / 30000);
}

/**
 * Replay-safe TOTP scheduler for one account.
 *
 * The API enforces strictly increasing time steps per enrollment
 * (`last_used_step < step`) inside a ±1 window. `nextCode()` therefore uses
 * the current step first, then the following step, and waits only when the
 * clock must advance. The last used step is persisted in the 0600 credentials
 * file so repeated CLI runs never replay a code.
 */
export class TotpClock {
  constructor(secret, lastUsedStep = null) {
    if (!secret) throw new Error('TOTP secret missing.');
    this.secret = secret;
    this.lastUsedStep = lastUsedStep === null || lastUsedStep === undefined ? null : Number(lastUsedStep);
  }

  async nextCode({ maxWaitMs = 65000 } = {}) {
    const start = Date.now();
    for (;;) {
      const current = currentTotpStep();
      // Strictly greater than the last used step, and never stale: if the
      // clock has advanced past us (e.g. resuming after a pause), jump to the
      // current step. `current + 1` is still inside the server's +1 window.
      const desired = this.lastUsedStep === null ? current : Math.max(current, this.lastUsedStep + 1);
      if (desired <= current + 1) {
        this.lastUsedStep = desired;
        return { code: totpAtStep(this.secret, desired), step: desired };
      }
      if (Date.now() - start > maxWaitMs) throw new KitError('Timed out waiting for the next TOTP step.');
      // Wait until the clock reaches desired - 1 (then `desired` is in the +1 window).
      const now = Date.now();
      const targetMs = (desired - 1) * 30000 + 350;
      await sleep(Math.max(200, Math.min(targetMs - now, 5000)));
    }
  }
}

export function otpauthUri({ secret, account, issuer = 'AOKING Direct TestKit' }) {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

// ---------------------------------------------------------------------------
// HTTP session (cookie jar + CSRF + real login / MFA / step-up)
// ---------------------------------------------------------------------------
export class ApiError extends Error {
  constructor(status, method, pathName, body, text) {
    const code = body?.error?.code ?? body?.code ?? 'http_error';
    const message = body?.error?.message ?? body?.message ?? (text || '').slice(0, 200);
    super(`${method} ${pathName} -> ${status} ${code}: ${message}`);
    this.status = status;
    this.code = code;
    this.body = body;
    this.method = method;
    this.path = pathName;
  }
}

export class Session {
  constructor(baseUrl, label = 'session') {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.label = label;
    this.cookies = new Map();
    this.csrfToken = '';
    this.user = null;
  }

  cookieHeader() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  absorbCookies(response) {
    const list = typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : String(response.headers.get('set-cookie') || '').split(/,(?=\s*[A-Za-z0-9_-]+=)/);
    for (const raw of list) {
      if (!raw) continue;
      const first = raw.split(';')[0];
      const eq = first.indexOf('=');
      if (eq <= 0) continue;
      const name = first.slice(0, eq).trim();
      const value = first.slice(eq + 1).trim();
      if (value === '' || /Max-Age=0/i.test(raw) || /Expires=Thu, 01 Jan 1970/i.test(raw)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  async request(method, pathName, { body, headers = {}, raw, contentType, expect, allowError = false } = {}) {
    const url = `${this.baseUrl}${pathName}`;
    const finalHeaders = { ...headers };
    if (this.cookies.size) finalHeaders.Cookie = this.cookieHeader();
    let payload;
    if (raw !== undefined) {
      payload = raw;
      if (contentType) finalHeaders['Content-Type'] = contentType;
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
      finalHeaders['Content-Type'] = 'application/json';
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && this.csrfToken) {
      finalHeaders['X-CSRF-Token'] = this.csrfToken;
    }
    const response = await fetch(url, { method, headers: finalHeaders, body: payload, redirect: 'manual' });
    this.absorbCookies(response);
    const buffer = Buffer.from(await response.arrayBuffer());
    const mime = response.headers.get('content-type') || '';
    let parsed = null;
    let text = '';
    if (mime.includes('application/json')) {
      try {
        parsed = JSON.parse(buffer.toString('utf8'));
      } catch {
        parsed = null;
      }
    } else {
      text = buffer.toString('utf8');
    }
    if (expect && response.status !== expect && !allowError) {
      throw new ApiError(response.status, method, pathName, parsed, text);
    }
    if (!response.ok && !allowError) {
      throw new ApiError(response.status, method, pathName, parsed, text);
    }
    return { status: response.status, headers: response.headers, body: parsed, buffer, text, mime };
  }

  async getCsrf() {
    const res = await this.request('GET', '/api/auth/csrf');
    this.csrfToken = res.body?.csrfToken || '';
    if (!this.csrfToken) throw new KitError(`Could not obtain a CSRF token from ${this.baseUrl}.`);
    return this.csrfToken;
  }

  async get(pathName, opts = {}) {
    return this.request('GET', pathName, opts);
  }

  async post(pathName, body, opts = {}) {
    return this.request('POST', pathName, { ...opts, body: body ?? {} });
  }

  async put(pathName, body, opts = {}) {
    return this.request('PUT', pathName, { ...opts, body: body ?? {} });
  }

  async patch(pathName, body, opts = {}) {
    return this.request('PATCH', pathName, { ...opts, body: body ?? {} });
  }

  async delete(pathName, body, opts = {}) {
    return this.request('DELETE', pathName, { ...opts, body });
  }

  /**
   * Password login. Returns `{ mfa, user }` from the login response without
   * pretending the session is complete (enrollment/verification handled by
   * `enrollInternal` / `verifyChallenge`).
   */
  async passwordLogin(username, password) {
    await this.getCsrf();
    const res = await this.post('/api/auth/login', { username, password });
    return res.body;
  }

  /** Full real login for an internal account whose TOTP secret we own. */
  async loginInternal(clock, username, password) {
    const login = await this.passwordLogin(username, password);
    if (login.user) {
      this.user = login.user;
      return { user: login.user, mfa: login.mfa };
    }
    const state = login.mfa?.state;
    if (state === 'enrollment_required') {
      const started = await this.post('/api/auth/mfa/enroll/start', {});
      const secret = started.body.secret;
      clock.secret = secret;
      clock.lastUsedStep = null;
      const { code } = await clock.nextCode();
      const verified = await this.post('/api/auth/mfa/enroll/verify', { code });
      this.user = verified.body.user;
      return { user: verified.body.user, mfa: verified.body.mfa, recoveryCodes: verified.body.recoveryCodes || [], enrolled: true, secret };
    }
    if (state === 'verify_required') {
      let lastError;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const { code } = await clock.nextCode();
        try {
          const verified = await this.post('/api/auth/mfa/verify', { code });
          this.user = verified.body.user;
          return { user: verified.body.user, mfa: verified.body.mfa, recoveryCodes: verified.body.recoveryCodes || [] };
        } catch (error) {
          lastError = error;
          if (!(error instanceof ApiError) || error.status !== 401) throw error;
          // Stale step on resume: the next iteration advances to the next step.
        }
      }
      throw lastError;
    }
    throw new KitError(`Unexpected MFA state for ${this.label}: ${state || 'none'}`);
  }

  async changePassword(currentPassword, newPassword) {
    const res = await this.post('/api/auth/change-password', { currentPassword, newPassword });
    if (res.body?.user) this.user = res.body.user;
    return res.body;
  }

  async stepUp(clock, { action, target, params = {}, password }) {
    const { code } = await clock.nextCode();
    const res = await this.post('/api/auth/step-up', { action, target, params, password, totpCode: code });
    const token = res.body?.stepUpToken;
    if (!token) throw new KitError(`Step-up for ${action} did not return a token.`);
    return token;
  }
}

// ---------------------------------------------------------------------------
// PostgreSQL helper (owner connection from the stack env file)
// ---------------------------------------------------------------------------
export class Db {
  constructor(url) {
    this.url = url;
    this.client = null;
  }

  async connect() {
    this.client = new pg.Client({ connectionString: this.url, connectionTimeoutMillis: 8000, application_name: 'aoking-testkit-v2' });
    await this.client.connect();
    return this;
  }

  async close() {
    if (this.client) await this.client.end().catch(() => {});
    this.client = null;
  }

  async query(sql, params = []) {
    return this.client.query(sql, params);
  }

  async one(sql, params = []) {
    const res = await this.client.query(sql, params);
    return res.rows[0];
  }

  async many(sql, params = []) {
    const res = await this.client.query(sql, params);
    return res.rows;
  }
}

export async function openDb(target) {
  if (!target.ownerUrl) throw new KitError('Owner database URL is unavailable (env file missing POSTGRES_* / TESTKIT_PG_PORT).');
  const db = new Db(target.ownerUrl);
  await db.connect();
  return db;
}

export async function verifySchema(db, target, repoRoot = REPO_ROOT) {
  const identity = await db.one(
    `SELECT current_database() AS db, current_user AS usr, current_setting('server_version') AS version`
  );
  const issues = [];
  if (identity.db !== target.dbName) issues.push(`connected database ${identity.db} != env POSTGRES_DB ${target.dbName}`);
  if (identity.usr !== target.owner) issues.push(`connected role ${identity.usr} != env POSTGRES_USER ${target.owner}`);
  const migrationsDir = path.join(repoRoot, 'apps', 'api', 'migrations');
  const { readdir } = await import('node:fs/promises');
  const files = (await readdir(migrationsDir)).filter(f => /^\d{3}_.*\.sql$/.test(f)).sort();
  const expected = [];
  for (const file of files) {
    expected.push({ version: file, checksum: await sha256File(path.join(migrationsDir, file)) });
  }
  const applied = await db.many('SELECT version, checksum FROM schema_migrations ORDER BY version');
  const appliedMap = new Map(applied.map(r => [r.version, r.checksum]));
  const missing = expected.filter(e => !appliedMap.has(e.version)).map(e => e.version);
  const mismatched = expected.filter(e => appliedMap.has(e.version) && appliedMap.get(e.version) !== e.checksum).map(e => e.version);
  const extra = applied.filter(a => !expected.some(e => e.version === a.version)).map(a => a.version);
  if (missing.length) issues.push(`missing migrations: ${missing.join(', ')}`);
  if (mismatched.length) issues.push(`migration checksum mismatch: ${mismatched.join(', ')}`);
  if (extra.length) issues.push(`unknown applied migrations: ${extra.join(', ')}`);
  // 001–014 are the V1.0 baseline; a later additive migration (e.g. 015) is
  // accepted automatically when it is present in the repo AND applied with a
  // matching checksum (forward-compatible with 014/015+ stacks).
  const required = ['014_v1_intelligence_ops.sql'];
  for (const req of required) if (!appliedMap.has(req)) issues.push(`required migration ${req} not applied`);
  const meta = await db.one("SELECT value FROM system_metadata WHERE key = 'schema_version'");
  if (!meta?.value || !/^v1\./.test(meta.value)) issues.push(`schema_version is ${meta?.value ?? 'missing'}, expected v1.x`);
  return {
    ok: issues.length === 0,
    issues,
    database: identity.db,
    role: identity.usr,
    serverVersion: identity.version,
    migrations: applied.map(a => a.version),
    migrationCount: applied.length,
    schemaVersion: meta?.value ?? null,
  };
}

// ---------------------------------------------------------------------------
// State + credential persistence (0600, under test-kit/v2/.state)
// ---------------------------------------------------------------------------
export function statePaths(project) {
  const safe = project.replace(/[^A-Za-z0-9_.-]/g, '_');
  return {
    state: path.join(STATE_DIR, `install-${safe}.json`),
    credentials: path.join(STATE_DIR, `credentials-${safe}.json`),
    guide: path.join(STATE_DIR, `LOGIN_GUIDE-${safe}.md`),
    report: path.join(STATE_DIR, `report-${safe}.json`),
    evidence: path.join(STATE_DIR, 'evidence'),
  };
}

export async function ensureStateDir() {
  await mkdir(STATE_DIR, { recursive: true, mode: 0o700 });
  await chmod(STATE_DIR, 0o700);
}

export async function write0600(file, content) {
  await ensureStateDir();
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, content, { mode: 0o600 });
  await chmod(file, 0o600);
}

export async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

export async function saveStateAndCredentials(project, state, credentials, guideText) {
  const paths = statePaths(project);
  await write0600(paths.state, JSON.stringify(state, null, 2) + '\n');
  if (credentials) await write0600(paths.credentials, JSON.stringify(credentials, null, 2) + '\n');
  if (guideText) await write0600(paths.guide, guideText);
  return paths;
}

export async function loadState(project) {
  const paths = statePaths(project);
  return { state: await readJson(paths.state), credentials: await readJson(paths.credentials), paths };
}

export function redactSecrets(obj) {
  if (Array.isArray(obj)) return obj.map(redactSecrets);
  if (!obj || typeof obj !== 'object') return obj;
  const out = {};
  for (const [key, value] of Object.entries(obj)) {
    if (/password|secret|token|recovery|totp|cookie/i.test(key)) out[key] = '[redacted]';
    else out[key] = redactSecrets(value);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Docker compose helper for the documented bootstrap CLI + worker + media GC
// ---------------------------------------------------------------------------
export function composeFilesFor(target) {
  const fromEnv = target.env.TESTKIT_COMPOSE_FILES;
  if (fromEnv) return fromEnv.split(',').map(s => s.trim()).filter(Boolean).map(p => path.resolve(REPO_ROOT, p));
  if (target.isOwnTestKitStack) {
    return [path.join(REPO_ROOT, 'docker-compose.yml'), path.join(REPO_ROOT, 'scripts/v1/testkit.compose.yml')];
  }
  return null;
}

function run(cmd, args, { input, timeoutMs = 120000, cwd = REPO_ROOT } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { cwd, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
      } else resolve({ stdout, stderr });
    });
    if (input !== undefined) {
      child.stdin.write(input);
      child.stdin.end();
    }
  });
}

export function composeCommand(target) {
  const files = composeFilesFor(target);
  if (!files) {
    throw new KitError(
      `Cannot bootstrap/exec inside project ${target.project}: no compose files known. Set TESTKIT_COMPOSE_FILES (comma separated) in the env file for external QA/RC stacks, or use the own Test Kit stack.`
    );
  }
  const args = ['compose', '-p', target.project, '--env-file', target.envFile];
  for (const file of files) args.push('-f', file);
  return { cmd: 'docker', args };
}

export async function composeExec(target, service, command, { input, timeoutMs } = {}) {
  const { cmd, args } = composeCommand(target);
  try {
    return await run(cmd, [...args, 'exec', '-T', service, ...command], { input, timeoutMs });
  } catch (error) {
    const detail = (error.stderr || error.stdout || error.message || '').toString().trim().split('\n').slice(-3).join(' | ');
    throw new KitError(`docker compose exec ${service} failed: ${detail}`, { code: 'compose_exec_failed' });
  }
}

/** Creates an internal account through the documented production bootstrap CLI. */
export async function bootstrapInternalUser(target, { email, name, role, password }) {
  const { cmd, args } = composeCommand(target);
  try {
    await run(
      cmd,
      [
        ...args,
        'exec', '-T', 'api',
        'node', 'apps/api/dist/auth/create-admin.js',
        '--email', email,
        '--name', name,
        '--password-stdin',
        '--no-must-change',
        '--role', role,
      ],
      { input: `${password}\n`, timeoutMs: 90000 }
    );
  } catch (error) {
    const detail = (error.stderr || error.stdout || error.message || '').toString().trim().split('\n').slice(-3).join(' | ');
    if (/already exists/i.test(detail)) return { created: false };
    throw new KitError(`Bootstrap of ${email} failed: ${detail}`, { code: 'bootstrap_failed' });
  }
  return { created: true };
}

/** Runs the outbox worker once inside the API container (in-app notification delivery). */
export async function runOutboxWorkerOnce(target) {
  try {
    const res = await composeExec(target, 'api', ['node', 'apps/api/dist/workers/outboxWorker.js', '--once'], { timeoutMs: 90000 });
    return { ok: true, stdout: (res.stdout || '').trim().split('\n').slice(-2).join(' ') };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

/** Removes only explicitly listed media storage keys from the media volume. */
export async function removeMediaFiles(target, storageKeys) {
  if (!storageKeys.length) return { removed: 0 };
  const clean = storageKeys.filter(key => /^[A-Za-z0-9_-]+\.(png|jpg|jpeg|webp|pdf)$/i.test(key));
  if (clean.length !== storageKeys.length) throw new KitError('Refusing to remove unexpected media storage keys.');
  const script = `set -e; cd /app/media; for f in ${clean.map(k => `'${k}'`).join(' ')}; do rm -f -- "$f"; done; echo removed:${clean.length}`;
  const res = await composeExec(target, 'api', ['sh', '-c', script], { timeoutMs: 60000 });
  return { removed: clean.length, stdout: (res.stdout || '').trim() };
}

// ---------------------------------------------------------------------------
// Audit markers (append-only evidence of install / retire / uninstall)
// ---------------------------------------------------------------------------
export async function writeAuditMarker(db, { action, targetId, details, actorLabel = 'testkit-v2-cli' }) {
  const id = randomUUID();
  await db.query(
    `INSERT INTO audit_logs (id, actor_type, actor_id, actor_label, action, target_type, target_id, details, source, created_at)
     VALUES ($1, 'system', NULL, $2, $3, 'testkit_install', $4, $5::jsonb, 'cli', now())`,
    [id, actorLabel, action, targetId, JSON.stringify(details)]
  );
  return id;
}

export async function listKitMarkers(db) {
  return db.many(
    `SELECT id, action, target_id, details, created_at FROM audit_logs
      WHERE action LIKE 'TESTKIT_V2_%' ORDER BY created_at ASC`
  );
}

/** Reliable sleep helper for the smoke/verify path. */
export async function waitFor(predicate, { timeoutMs = 20000, intervalMs = 400, label = 'condition' } = {}) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    last = await predicate();
    if (last) return last;
    await sleep(intervalMs);
  }
  throw new KitError(`Timed out waiting for ${label}.`);
}

export function constantTimeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export { existsSync, randomUUID };
