/**
 * Test Kit v2 installer: accounts + real TOTP + customers + catalogue/images +
 * pricing + business scenarios. Idempotent/re-runnable: every entity is
 * reconciled against the target stack (DB/API) before it is created, so
 * running --install again resumes or verifies without duplicating data.
 *
 * No password or secret is written to logs; credentials only go to the 0600
 * file under test-kit/v2/.state.
 */
import { readFile, rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  ApiError,
  KIT_DIR,
  STATE_DIR,
  KIT_VERSION,
  TotpClock,
  Session,
  bootstrapInternalUser,
  ensureStateDir,
  newBatchId,
  listKitMarkers,
  loadState,
  openDb,
  randomPassword,
  saveStateAndCredentials,
  sha256File,
  sleep,
  statePaths,
  verifySchema,
  write0600,
  writeAuditMarker,
} from './core.mjs';
import {
  BRAND,
  IMAGE_ANGLES,
  PRODUCTS,
  SERIES,
  TAGS,
  WAREHOUSES,
  imagePlan,
  productTotalImages,
} from '../data/catalog.mjs';
import {
  CUSTOMERS,
  EMAIL_DOMAIN,
  FLOOR_EXCEPTION,
  FLOOR_PRICES,
  INTERNAL_ACCOUNTS,
  PROMOTIONS,
  TIER_ASSIGNMENTS,
  TIERS,
} from './plan.mjs';
import { buildLoginGuide } from './guide.mjs';
import { runScenarios } from './scenarios.mjs';

const ASSETS_DIR = path.join(KIT_DIR, 'assets', 'products');
export const STOCK_INITIAL_REASON = 'TestKit v2 synthetic initial stock';

function cleanText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

export function createReporter({ json = false, quiet = false } = {}) {
  const lines = [];
  const emit = (line, { always = false } = {}) => {
    lines.push(line);
    if (!quiet || always) {
      if (!json || always) console.log(line);
    }
  };
  return {
    lines,
    step: (name) => emit(`\n== ${name} ==`, { always: true }),
    info: (msg) => emit(`  ${msg}`),
    ok: (msg) => emit(`  ok  ${msg}`),
    warn: (msg) => emit(`  warn  ${msg}`, { always: true }),
    fail: (msg) => emit(`  FAIL  ${msg}`, { always: true }),
  };
}

async function loadManifest(productsFilter = null) {
  const manifestPath = path.join(ASSETS_DIR, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  for (const entry of manifest.products) {
    if (productsFilter && !productsFilter.has(entry.code)) continue;
    for (const image of entry.images) {
      const file = path.join(ASSETS_DIR, entry.code, image.file);
      const actual = await sha256File(file);
      if (actual !== image.sha256) {
        throw new Error(`Asset hash mismatch for ${entry.code}/${image.file} (regenerate with tools/generate-product-images.py).`);
      }
    }
  }
  return manifest;
}

function manifestFor(manifest, productCode) {
  const entry = manifest.products.find(p => p.code === productCode);
  if (!entry) throw new Error(`Manifest has no entry for ${productCode}.`);
  return entry;
}

async function ensureBrand(db, { reactivate = true } = {}) {
  const existing = await db.one('SELECT * FROM brands WHERE id = $1', [BRAND.id]);
  if (!existing) {
    await db.query(
      `INSERT INTO brands (id, code, name, name_en, is_default_granted, active)
       VALUES ($1, $2, $3, $4, false, true)`,
      [BRAND.id, BRAND.code, BRAND.name, BRAND.nameEn]
    );
    return { created: true };
  }
  if (reactivate && existing.active !== true) {
    await db.query('UPDATE brands SET active = true WHERE id = $1', [BRAND.id]);
  }
  return { created: false };
}

async function allocateCustomerCodes(db, count) {
  const used = new Set((await db.many('SELECT customer_code FROM customer_companies')).map(r => r.customer_code));
  const codes = [];
  for (let attempt = 0; attempt < 200 && codes.length < count; attempt += 1) {
    const code = `C${String(Math.floor(100000 + Math.random() * 900000))}`;
    if (!used.has(code)) {
      used.add(code);
      codes.push(code);
    }
  }
  if (codes.length < count) throw new Error('Could not allocate unique customer codes.');
  return codes;
}

async function dbInternalUserByEmail(db, email) {
  const row = await db.one(
    `SELECT iu.id, iu.email, iu.name, iu.status, iu.must_change_password,
            COALESCE(array_agg(DISTINCT ur.role_id) FILTER (WHERE ur.role_id IS NOT NULL), '{}') AS roles
       FROM internal_users iu
       LEFT JOIN internal_user_roles ur ON ur.internal_user_id = iu.id
      WHERE iu.email = $1
      GROUP BY iu.id`,
    [email.toLowerCase()]
  );
  return row || null;
}

async function dbCustomerUser(db, companyId, letter) {
  return db.one(
    'SELECT id, username, account_letter, status, must_change_password FROM customer_users WHERE company_id = $1 AND account_letter = $2',
    [companyId, letter]
  );
}

function emailFor(batchId, local) {
  return `tk2-${batchId.slice(4).toLowerCase()}-${local}@${EMAIL_DOMAIN}`;
}

// ---------------------------------------------------------------------------
// Actors (internal accounts + real TOTP sessions)
// ---------------------------------------------------------------------------
async function prepareActor(ctx, def) {
  const { db, target, state, creds, report } = ctx;
  const email = emailFor(state.batchId, def.emailLocal);
  const password = creds.internal[def.key]?.password || randomPassword();
  const existingRow = await dbInternalUserByEmail(db, email);
  if (!existingRow) {
    if (creds.internal[def.key]?.bootstrapPending) throw new Error(`Bootstrap of ${def.key} was interrupted; state is inconsistent.`);
    // Persist the generated password before bootstrapping so a retry never loses it.
    creds.internal[def.key] = { password };
    await persist(ctx);
    const res = await bootstrapInternalUser(target, { email, name: def.name, role: def.role, password });
    report.info(`${def.key}: ${res.created ? 'bootstrapped' : 'already existed'} (${email})`);
  }
  const userRow = await dbInternalUserByEmail(db, email);
  if (!userRow) throw new Error(`Internal account ${email} is missing after bootstrap.`);

  const saved = creds.internal[def.key] || { password };
  const secret = saved.totpSecret || null;
  const clock = new TotpClock(secret || 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', saved.totpLastStep ?? null);
  const session = new Session(target.baseUrl, def.key);
  let login;
  try {
    login = await session.loginInternal(clock, email, password);
  } catch (error) {
    throw new Error(`Login failed for ${def.key} (${email}): ${error.message}`);
  }
  if (login.enrolled || !secret) {
    if (!clock.secret) throw new Error(`TOTP enrollment for ${def.key} did not yield a secret.`);
    saved.totpSecret = clock.secret;
    saved.recoveryCodes = login.recoveryCodes || [];
    report.info(`${def.key}: real TOTP enrolled (enrollment_required → enroll/start → enroll/verify)`);
  }
  saved.totpLastStep = clock.lastUsedStep;
  saved.password = password;
  saved.userId = userRow.id;
  creds.internal[def.key] = saved;
  state.accounts[def.key] = {
    email,
    userId: userRow.id,
    name: def.name,
    roles: def.roles,
    directPermissions: [...def.directPermissions].sort(),
    purpose: def.purpose,
    mfaEnrolled: true,
  };
  await persist(ctx);
  return { key: def.key, email, password, userId: userRow.id, clock, session, def };
}

function persist(ctx) {
  ctx.state.updatedAt = new Date().toISOString();
  ctx.creds.updatedAt = ctx.state.updatedAt;
  return saveStateAndCredentials(ctx.target.project, ctx.state, ctx.creds, null);
}

async function persistWithGuide(ctx) {
  ctx.state.updatedAt = new Date().toISOString();
  ctx.creds.updatedAt = ctx.state.updatedAt;
  const guide = buildLoginGuide({ state: ctx.state, creds: ctx.creds, target: ctx.target, plan: ctx.plan });
  await saveStateAndCredentials(ctx.target.project, ctx.state, ctx.creds, guide);
  return guide;
}

async function adminStepUp(ctx, admin, { action, target, params, password }, fn) {
  const token = await admin.session.stepUp(admin.clock, { action, target, params, password });
  credsTouch(ctx, admin);
  await persist(ctx);
  return fn(token);
}

function credsTouch(ctx, actor) {
  if (!ctx.creds.internal[actor.key]) return;
  ctx.creds.internal[actor.key].totpLastStep = actor.clock.lastUsedStep;
}

async function fetchAccessUser(ctx, admin, userId) {
  const res = await admin.session.get(`/api/admin/users/${userId}`);
  return res.body.user;
}

async function ensureAccess(ctx, admin, def, actor) {
  const userId = actor.userId;
  const current = await fetchAccessUser(ctx, admin, userId);
  let changed = false;
  const wantRoles = [...def.roles].sort();
  const haveRoles = [...(current.roles || [])].sort();
  if (JSON.stringify(wantRoles) !== JSON.stringify(haveRoles)) {
    changed = true;
    const desired = wantRoles;
    await adminStepUp(
      ctx,
      admin,
      {
        action: 'ACCESS_CHANGE',
        target: `internal_user:${userId}`,
        params: { changeType: 'ROLE_SET', targetId: desired.join(',') },
        password: admin.password,
      },
      token =>
        admin.session.put(`/api/admin/access/users/${userId}/roles`, {
          roles: desired,
          reason: 'TestKit v2 synthetic role assignment',
        }, { headers: { 'X-Step-Up-Token': token } })
    );
    ctx.report.info(`${def.key}: roles set to [${desired.join(', ')}] (step-up ACCESS_CHANGE, real TOTP)`);
  }
  const wantDirect = [...new Set(def.directPermissions)].sort();
  const currentDirect = [...new Set(current.directPermissions || [])].sort();
  if (JSON.stringify(wantDirect) !== JSON.stringify(currentDirect)) {
    changed = true;
    await adminStepUp(
      ctx,
      admin,
      {
        action: 'ACCESS_CHANGE',
        target: `internal_user:${userId}`,
        params: { changeType: 'PERMISSION_SET', targetId: wantDirect.join(',') },
        password: admin.password,
      },
      token =>
        admin.session.put(`/api/admin/access/users/${userId}/permissions`, {
          permissions: wantDirect,
          reason: 'TestKit v2 synthetic direct permission grants',
        }, { headers: { 'X-Step-Up-Token': token } })
    );
    ctx.report.info(`${def.key}: direct permissions set [${wantDirect.join(', ')}] (step-up ACCESS_CHANGE, real TOTP)`);
  }
  state_update(ctx, def, current, wantRoles, wantDirect);
  return changed;
}

function state_update(ctx, def, current, wantRoles, wantDirect) {
  const entry = ctx.state.accounts[def.key];
  if (!entry) return;
  entry.roles = wantRoles;
  entry.directPermissions = wantDirect;
  entry.mfaEnrolled = current.mfaEnrolled !== false;
}

// ---------------------------------------------------------------------------
// Accounts phase
// ---------------------------------------------------------------------------
async function installInternalAccounts(ctx) {
  ctx.report.step('Phase 2 · Internal accounts (bootstrap CLI + real TOTP enrollment + RBAC grants)');
  const actors = {};
  for (const def of INTERNAL_ACCOUNTS) {
    actors[def.key] = await prepareActor(ctx, def);
    ctx.report.ok(`${def.key}: ${def.name} · roles=[${def.roles.join(', ')}] · MFA enrolled · login verified`);
  }
  ctx.actors = actors;
  const admin = actors.admin;
  const changedKeys = [];
  for (const def of INTERNAL_ACCOUNTS) {
    if (def.key === 'admin') continue;
    const changed = await ensureAccess(ctx, admin, def, actors[def.key]);
    if (changed) changedKeys.push(def.key);
  }
  // RBAC changes revoke the target's existing sessions (P09 security behaviour), so refresh those sessions
  // through a fresh real password + TOTP login before later phases use them.
  for (const key of changedKeys) {
    const actor = actors[key];
    const session = new Session(ctx.target.baseUrl, key);
    await session.loginInternal(actor.clock, actor.email, actor.password);
    credsTouch(ctx, actor);
    actor.session = session;
    ctx.report.info(`${key}: session refreshed after RBAC change (real TOTP)`);
  }
  if (changedKeys.length) await persist(ctx);
  await persist(ctx);
  return actors;
}

// ---------------------------------------------------------------------------
// Customers phase
// ---------------------------------------------------------------------------
async function ensureCompanyRecord(ctx, def, admin, sales) {
  const { db, state, creds } = ctx;
  const prior = state.customers[def.key];
  if (prior?.companyId) {
    const row = await db.one('SELECT id, customer_code, short_name, status FROM customer_companies WHERE id = $1', [prior.companyId]);
    if (row) return { ...prior, companyId: row.id, code: row.customer_code, shortName: row.short_name };
  }
  // Reuse an existing company with the same synthetic short name (resume without state).
  const byName = await db.one('SELECT id, customer_code, short_name FROM customer_companies WHERE short_name = $1', [def.shortName]);
  if (byName) {
    return { companyId: byName.id, code: byName.customer_code, shortName: byName.short_name, accounts: {}, buyerAuthorized: [] };
  }
  const code = ctx.codes[def.key];
  let company;
  let primary;
  const brandIds = [BRAND.id];
  if (def.onboarding) {
    const res = await sales.session.post('/api/sales/customers', {
      customerCode: code,
      shortName: def.shortName,
      countryAlpha3: def.country,
      brandIds,
    });
    company = res.body.company;
  } else {
    const res = await admin.session.post('/api/admin/companies', {
      customerCode: code,
      shortName: def.shortName,
      countryAlpha3: def.country,
      assignedSalesUserId: sales.userId,
      brandIds,
    });
    company = res.body.company;
    const primaryAccount = def.accounts.find(a => a.letter === 'A');
    if (primaryAccount && res.body.temporaryPassword) {
      creds.customerTemp ||= {};
      creds.customerTemp[`${def.key}.${primaryAccount.key}`] = res.body.temporaryPassword;
      await persist(ctx);
    }
    primary = { username: res.body.primaryUsername, temporaryPassword: res.body.temporaryPassword };
  }
  // `primary` is only used by the caller to finish the first password change; it is never persisted in state.
  return { companyId: company.id, code: company.customerCode, shortName: company.shortName, accounts: {}, buyerAuthorized: [], primary, primaryPending: Boolean(primary) };
}

async function ensureCustomerAccounts(ctx, def, admin) {
  const { state, creds } = ctx;
  const entry = state.customers[def.key];
  // Pending one-time primary password for this run only (never persisted in state).
  if (ctx.pendingPrimary?.[def.key]) entry.primary = ctx.pendingPrimary[def.key];
  const accounts = entry.accounts || (entry.accounts = {});
  for (const acc of def.accounts) {
    if (accounts[acc.key]?.userId) continue;
    const existing = await dbCustomerUser(ctx.db, entry.companyId, acc.letter);
    let tempPassword = null;
    if (existing) {
      accounts[acc.key] = { userId: existing.id, username: existing.username, accountLetter: acc.letter };
      if (acc.letter === 'A' && entry.primary?.temporaryPassword) {
        (creds.customerTemp ||= {})[`${def.key}.${acc.key}`] = entry.primary.temporaryPassword;
        await persist(ctx);
      }
    } else {
      if (acc.letter === 'A' && entry.primary) {
        tempPassword = entry.primary.temporaryPassword;
        const row = await dbCustomerUser(ctx.db, entry.companyId, 'A');
        if (!row) throw new Error(`Primary customer account for ${def.key} missing after company creation.`);
        accounts[acc.key] = { userId: row.id, username: row.username, accountLetter: 'A' };
      } else {
        const res = await admin.session.post(`/api/admin/companies/${entry.companyId}/accounts`, {});
        tempPassword = res.body.temporaryPassword;
        const row = await dbCustomerUser(ctx.db, entry.companyId, acc.letter);
        if (!row) throw new Error(`Secondary customer account for ${def.key} missing after creation.`);
        accounts[acc.key] = { userId: row.id, username: row.username, accountLetter: acc.letter };
      }
      if (tempPassword) {
        // Store the one-time temporary password only to finish the password change immediately.
        (creds.customerTemp || (creds.customerTemp = {}))[`${def.key}.${acc.key}`] = tempPassword;
        await persist(ctx);
      }
    }
    await persist(ctx);
  }
  // Log in each customer account and replace the one-time temporary password with a kit-generated random strong password.
  for (const acc of def.accounts) {
    const record = accounts[acc.key];
    const ckey = `${def.key}.${acc.key}`;
    const saved = creds.customers[ckey];
    if (saved?.password) {
      if (def.status === 'suspended') {
        // Suspended customer D: its password was set before suspension; on resume sign-in must be rejected.
        saved.userId = record.userId;
        saved.note = 'suspended customer; interactive sign-in intentionally rejected on resume';
        await persist(ctx);
        continue;
      }
      const session = new Session(ctx.target.baseUrl, ckey);
      const login = await session.passwordLogin(record.username, saved.password);
      if (!login.user) throw new Error(`Customer ${record.username} login did not complete.`);
      saved.userId = record.userId;
      saved.lastLoginAt = new Date().toISOString();
      await persist(ctx);
      continue;
    }
    let tempPassword = creds.customerTemp?.[ckey];
    if (!tempPassword && acc.letter === 'A' && entry.primary?.temporaryPassword) tempPassword = entry.primary.temporaryPassword;
    if (!tempPassword) throw new Error(`Missing one-time password for customer account ${record.username}; cannot complete first login.`);
    const session = new Session(ctx.target.baseUrl, ckey);
    const login = await session.passwordLogin(record.username, tempPassword);
    if (!login.user) throw new Error(`Customer ${record.username} login failed on first sign-in.`);
    const newPassword = randomPassword();
    await session.changePassword(tempPassword, newPassword);
    creds.customers[ckey] = { username: record.username, password: newPassword, userId: record.userId, changedAt: new Date().toISOString() };
    delete creds.customerTemp[ckey];
    await persist(ctx);
  }
  // The one-time primary password is no longer needed once every account has a kit password.
  if (entry.primary) {
    delete entry.primary;
    await persist(ctx);
  }
}

async function ensureBuyerAuthorizations(ctx, def, admin) {
  const entry = ctx.state.customers[def.key];
  entry.buyerAuthorized = entry.buyerAuthorized || [];
  for (const accKey of def.buyerAuthorized || []) {
    if (entry.buyerAuthorized.includes(accKey)) continue;
    const userId = entry.accounts[accKey]?.userId;
    if (!userId) throw new Error(`Buyer authorization target ${def.key}.${accKey} is missing.`);
    try {
      await admin.session.post(`/api/admin/companies/${entry.companyId}/buyer-authorizations`, {
        customerUserId: userId,
        idempotencyKey: `tk2-${ctx.state.batchId}-buyer-${def.key}-${accKey}`,
      });
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 409)) throw error;
    }
    entry.buyerAuthorized.push(accKey);
    await persist(ctx);
  }
}

async function runOnboardingFlow(ctx, def, sales, approver) {
  const { state, creds, db } = ctx;
  const entry = state.customers[def.key];
  const flow = (entry.onboardingFlow ||= {});
  const brandIds = [BRAND.id];

  async function submit(letter, { resubmittedFromRequestId = null } = {}) {
    const suffix = letter.toLowerCase();
    const res = await sales.session.post('/api/sales/customer-requests', {
      companyId: entry.companyId,
      accountLetter: letter,
      contactName: `TK2 Contact ${letter}`,
      contactEmail: `contact-${def.key}-${letter}@testkit.invalid`,
      note: 'TestKit v2 synthetic account-opening request',
      ...(resubmittedFromRequestId ? { resubmittedFromRequestId } : {}),
    });
    return res.body.request;
  }

  async function approve(request, accKey, letter) {
    const userId = approver.userId;
    const params = { decision: 'approve' };
    const result = await adminStepUp(
      ctx,
      approver,
      {
        action: 'CUSTOMER_APPROVE',
        target: `customer_account_request:${request.id}`,
        params,
        password: approver.password,
      },
      token =>
        approver.session.post(
          `/api/admin/customer-requests/${request.id}/decision`,
          { decision: 'approve', note: 'TestKit v2 synthetic approval' },
          { headers: { 'X-Step-Up-Token': token } }
        )
    );
    const created = result.body;
    if (!created.account?.id || !created.temporaryPassword) throw new Error('Customer approver response missing account or one-time password.');
    const ckey = `${def.key}.${accKey}`;
    const session = new Session(ctx.target.baseUrl, ckey);
    const login = await session.passwordLogin(created.account.username, created.temporaryPassword);
    if (!login.user) throw new Error(`Approved account ${created.account.username} login failed.`);
    const newPassword = randomPassword();
    await session.changePassword(created.temporaryPassword, newPassword);
    creds.customers[ckey] = { username: created.account.username, password: newPassword, userId: created.account.id, changedAt: new Date().toISOString() };
    entry.accounts[accKey] = { userId: created.account.id, username: created.account.username, accountLetter: letter };
    await persist(ctx);
    return created.account;
  }

  // 1) Request letter A → approved by the least-privilege customer approver.
  let reqA = flow.requestA;
  let accA = flow.accountA;
  if (!accA) {
    if (!reqA) {
      const pending = await db.one(
        "SELECT id FROM customer_account_requests WHERE company_id = $1 AND account_letter = 'A' AND status = 'PENDING' ORDER BY created_at DESC LIMIT 1",
        [entry.companyId]
      );
      reqA = pending ? { id: pending.id } : await submit('A');
      flow.requestA = reqA;
      await persist(ctx);
    }
    const row = await db.one("SELECT id, status FROM customer_account_requests WHERE id = $1", [reqA.id]);
    if (row.status === 'PENDING') accA = await approve(reqA, 'e1', 'A');
    else {
      // Resume: account already created by an earlier attempt.
      const existing = await dbCustomerUser(db, entry.companyId, 'A');
      if (!existing) throw new Error('Approved request has no account; state is inconsistent.');
      accA = { id: existing.id, username: existing.username };
      if (!creds.customers[`${def.key}.e1`]) {
        throw new Error('Resume requires the credentials file created by the approving run.');
      }
    }
    flow.accountA = accA;
    await persist(ctx);
  }

  // 2) Request letter B → rejected with a note; then resubmitted and approved.
  let reqB = flow.requestB;
  let rejectedB = flow.rejectedB;
  if (!rejectedB) {
    if (!reqB) {
      reqB = await submit('B');
      flow.requestB = reqB;
      await persist(ctx);
    }
    const row = await db.one("SELECT id, status FROM customer_account_requests WHERE id = $1", [reqB.id]);
    if (row.status === 'PENDING') {
      await approver.session.post(`/api/admin/customer-requests/${reqB.id}/decision`, {
        decision: 'reject',
        note: 'TestKit v2 synthetic rejection: missing contact verification (will be resubmitted)',
      });
    }
    rejectedB = { id: reqB.id };
    flow.rejectedB = rejectedB;
    await persist(ctx);
  }

  let accB = flow.accountB;
  if (!accB) {
    let resubmitted = flow.resubmittedB;
    if (!resubmitted) {
      resubmitted = await submit('B', { resubmittedFromRequestId: rejectedB.id });
      flow.resubmittedB = resubmitted;
      await persist(ctx);
    }
    const row = await db.one('SELECT id, status FROM customer_account_requests WHERE id = $1', [resubmitted.id]);
    if (row.status === 'PENDING') {
      const account = await approve(resubmitted, 'e2', 'B');
      flow.accountB = { id: account.id, username: account.username };
    } else {
      const existing = await dbCustomerUser(db, entry.companyId, 'B');
      if (!existing) throw new Error('Resubmitted request is decided but account is missing.');
      if (!creds.customers[`${def.key}.e2`]) throw new Error('Resume requires the credentials file created by the approving run.');
      flow.accountB = { id: existing.id, username: existing.username };
    }
    accB = flow.accountB;
    await persist(ctx);
  }
}

async function installCustomers(ctx) {
  ctx.report.step('Phase 3 · Customer companies, accounts, buyer confirmations, onboarding requests');
  const admin = ctx.actors.admin;
  const approver = ctx.actors.customer_approver;
  const salesByKey = {
    sales_a: ctx.actors.sales_a,
    sales_b: ctx.actors.sales_b,
    sales_c: ctx.actors.sales_c,
  };
  ctx.state.customers ||= {};
  for (const def of CUSTOMERS) {
    const sales = salesByKey[def.salesKey];
    const entry = await ensureCompanyRecord(ctx, def, admin, sales);
    const { primary: _pendingPrimary, primaryPending: _pendingPrimaryFlag, ...entryForState } = entry;
    ctx.state.customers[def.key] = {
      ...ctx.state.customers[def.key],
      ...entryForState,
      shortName: def.shortName,
      country: def.country,
      tierKey: def.tierKey,
      assignedSalesKey: def.salesKey,
      status: def.status,
      accounts: ctx.state.customers[def.key]?.accounts || {},
      buyerAuthorized: ctx.state.customers[def.key]?.buyerAuthorized || [],
    };
    ctx.state.customers[def.key].companyId = entry.companyId;
    ctx.state.customers[def.key].code = entry.code;
    if (entry.primary) (ctx.pendingPrimary ||= {})[def.key] = entry.primary;
    await persist(ctx);
    if (def.onboarding) {
      await runOnboardingFlow(ctx, def, sales, approver);
      ctx.report.ok(`${def.key}: profile created by sales_a; request A approved, request B rejected then resubmitted+approved by customer_approver`);
      continue;
    }
    await ensureCustomerAccounts(ctx, def, admin);
    await ensureBuyerAuthorizations(ctx, def, admin);
    ctx.report.ok(
      `${def.key}: ${entry.code} · ${def.accounts.length} account(s) · buyer confirmations: ${def.buyerAuthorized.join(', ') || 'none'}${def.buyerNotAuthorized?.length ? ` (not authorized: ${def.buyerNotAuthorized.join(', ')})` : ''}`
    );
  }
  // Suspended customer D: suspend the company and its account through the real admin API.
  const custD = ctx.state.customers.cust_d;
  const companyRow = await ctx.db.one('SELECT status FROM customer_companies WHERE id = $1', [custD.companyId]);
  if (companyRow.status !== 'suspended') {
    await admin.session.patch(`/api/admin/companies/${custD.companyId}/status`, {
      status: 'suspended',
      reason: 'TestKit v2 synthetic suspended-customer scenario',
      confirmAffectedOrders: true,
    });
  }
  const d1 = custD.accounts?.d1;
  if (d1?.userId) {
    const accRow = await ctx.db.one('SELECT status FROM customer_users WHERE id = $1', [d1.userId]);
    if (accRow.status !== 'suspended') {
      await admin.session.patch(`/api/admin/customers/${d1.userId}/status`, {
        status: 'suspended',
        reason: 'TestKit v2 synthetic suspended-account scenario',
      });
    }
  }
  custD.status = 'suspended';
  ctx.report.ok('cust_d: company + account suspended (login must be rejected)');
  await persist(ctx);
}

// ---------------------------------------------------------------------------
// Catalogue phase
// ---------------------------------------------------------------------------
async function ensureWarehouses(ctx) {
  const admin = ctx.actors.admin;
  const list = (await admin.session.get('/api/admin/warehouses')).body.warehouses || [];
  const byCode = new Map(list.map(w => [w.code, w]));
  const result = {};
  for (const wh of WAREHOUSES) {
    let row = byCode.get(wh.code);
    if (!row) {
      const res = await admin.session.post('/api/admin/warehouses', { code: wh.code, name: wh.name, nameEn: wh.nameEn });
      row = res.body.warehouse;
      ctx.report.info(`warehouse created: ${wh.code}`);
    }
    result[wh.key] = { id: row.id, code: wh.code, nameEn: wh.nameEn };
  }
  ctx.state.catalog ||= {};
  ctx.state.catalog.warehouses = result;
  await persist(ctx);
  return result;
}

async function ensureSeriesAndTags(ctx) {
  const admin = ctx.actors.admin;
  const existingSeries = (await admin.session.get('/api/admin/catalog/series')).body.series || [];
  const existingTags = (await admin.session.get('/api/admin/catalog/tags')).body.tags || [];
  const series = {};
  for (const s of SERIES) {
    let row = existingSeries.find(x => x.nameEn === s.nameEn);
    if (!row) {
      const res = await admin.session.post('/api/admin/catalog/series', { nameZh: s.nameZh, nameEn: s.nameEn, sortOrder: s.sortOrder });
      row = res.body.series;
    }
    series[s.key] = { id: row.id, nameEn: s.nameEn };
  }
  const tags = {};
  for (const t of TAGS) {
    let row = existingTags.find(x => x.id === t.code || x.code === t.code);
    if (!row) {
      const res = await admin.session.post('/api/admin/catalog/tags', { code: t.code, nameZh: t.nameZh, nameEn: t.nameEn, tone: t.tone });
      row = res.body.tag;
    }
    tags[t.code] = { id: t.code, nameEn: t.nameEn };
  }
  ctx.state.catalog.series = series;
  ctx.state.catalog.tags = tags;
  await persist(ctx);
  return { series, tags };
}

async function uploadMissingImages(ctx, admin, product, productDto, manifestEntry) {
  const { report } = ctx;
  const plan = imagePlan(product);
  const existing = new Map((productDto.images || []).map(img => [img.originalFilename, img]));
  const uploaded = {};
  for (const entry of plan) {
    const manifestImage = manifestEntry.images.find(img => img.file === entry.file);
    if (!manifestImage) throw new Error(`Manifest missing ${product.productCode}/${entry.file}.`);
    let image = existing.get(entry.file);
    if (!image) {
      const bytes = await readFile(path.join(ASSETS_DIR, product.productCode, entry.file));
      const res = await admin.session.request(
        'POST',
        `/api/admin/catalog/products/${productDto.id}/images?filename=${encodeURIComponent(entry.file)}&category=${encodeURIComponent(entry.category)}&source=UPLOAD`,
        { raw: bytes, contentType: 'image/jpeg' }
      );
      image = res.body.image;
      report.info(`${product.productCode}: uploaded ${entry.file} (${manifestImage.width}x${manifestImage.height}, ${Math.round(manifestImage.bytes / 1024)} KB, ${manifestImage.sha256.slice(0, 10)})`);
    } else {
      report.info(`${product.productCode}: image ${entry.file} already present`);
    }
    uploaded[entry.key] = image;
  }
  return uploaded;
}

async function ensureProduct(ctx, manifest, product, { warehouses, series, tags }) {
  const { db, report } = ctx;
  const admin = ctx.actors.admin;
  ctx.state.catalog.products ||= {};
  const saved = ctx.state.catalog.products[product.key] || {};
  let imageIds = saved.imageIds || {};
  let skuIds = saved.skuIds || {};
  let skuCodes = saved.skuCodes || {};
  const manifestEntry = manifestFor(manifest, product.productCode);

  let productDto = null;
  const existingRow = await db.one('SELECT id FROM products WHERE product_code = $1', [product.productCode]);
  if (existingRow) {
    productDto = (await admin.session.get(`/api/admin/catalog/products/${existingRow.id}`)).body.product;
  }
  if (!existingRow) {
    if (!ctx.state.catalog.brandId) throw new Error('Test brand is not initialised.');
    const res = await admin.session.post('/api/admin/catalog/products', {
      brandId: BRAND.id,
      productCode: product.productCode,
      title: product.title,
      titleEn: product.titleEn,
      description: product.description,
      descriptionEn: product.descriptionEn,
      category: product.category,
      style: `${product.style} · TestKit batch ${ctx.state.batchId}`,
      material: product.material,
      capacityOrSize: product.capacityOrSize,
      seriesId: series[product.series]?.id ?? null,
      tagIds: product.tags.map(t => tags[t]?.id).filter(Boolean),
    });
    productDto = res.body.product;
    report.ok(`${product.productCode}: product created (brand ${BRAND.code}, ${product.category}, ${product.colors.length} colours)`);
  } else {
    report.info(`${product.productCode}: product already present`);
  }

  // Images (upload missing; all files verified against the manifest SHA-256 before upload).
  const uploaded = await uploadMissingImages(ctx, admin, product, productDto, manifestEntry);
  for (const [key, img] of Object.entries(uploaded)) imageIds[key] = img.id;

  // SKUs
  const dtoNow = (await admin.session.get(`/api/admin/catalog/products/${productDto.id}`)).body.product;
  const existingSkus = new Map((dtoNow.skus || []).map(s => [s.skuCode, s]));
  for (const [index, color] of product.colors.entries()) {
    const skuCode = `${product.productCode}-${color.key.toUpperCase()}`;
    skuCodes[color.key] = skuCode;
    let sku = existingSkus.get(skuCode);
    if (!sku) {
      const imageKey = index === 0 ? 'front' : `color-${color.key}-front`;
      const imageId = imageIds[imageKey];
      if (!imageId) throw new Error(`No bound image for ${product.productCode}/${color.key}.`);
      const res = await admin.session.post(`/api/admin/catalog/products/${productDto.id}/skus`, {
        skuCode,
        colorName: color.nameZh,
        colorNameEn: color.nameEn,
        colorHex: color.hex,
        basePriceCents: color.basePriceCents,
        sellableStatus: color.sellableStatus || 'active',
        imageId,
        sortOrder: index,
      });
      sku = res.body.sku;
      report.info(`${skuCode}: SKU created (${color.nameEn}, $${(color.basePriceCents / 100).toFixed(2)}, image ${imageKey})`);
    }
    skuIds[color.key] = sku.id;
  }

  // Inventory per warehouse (multi-warehouse, low/zero stock coverage).
  for (const [whKey, stock] of Object.entries(product.stock)) {
    for (const [colorKey, onHand] of Object.entries(stock)) {
      const skuId = skuIds[colorKey];
      const warehouseId = warehouses[whKey].id;
      if (!skuId || !warehouseId) continue;
      const have = await db.one('SELECT on_hand FROM inventory_balances WHERE sku_id = $1 AND warehouse_id = $2', [skuId, warehouseId]);
      if (have) continue;
      if (onHand <= 0) continue; // missing row == zero available; no synthetic 0 movement needed
      await admin.session.post('/api/admin/inventory/register', {
        skuId,
        warehouseId,
        onHand,
        unsellable: 0,
        reason: `${STOCK_INITIAL_REASON} (${product.productCode}/${colorKey})`,
      });
    }
  }

  // Publish state (publish conditions: primary image + bound image on every active SKU).
  const latest = (await admin.session.get(`/api/admin/catalog/products/${productDto.id}`)).body.product;
  if (product.publish && !latest.published) {
    try {
      await admin.session.post(`/api/admin/catalog/products/${productDto.id}/publish`, {});
      report.ok(`${product.productCode}: published (primary image + ${product.colors.filter(c => (c.sellableStatus || 'active') === 'active').length} active SKU images bound)`);
    } catch (error) {
      throw new Error(`Publish failed for ${product.productCode}: ${error.message}`);
    }
  } else if (!product.publish) {
    report.info(`${product.productCode}: kept as unpublished draft (${product.flags.join(', ')})`);
  }

  ctx.state.catalog.products[product.key] = {
    key: product.key,
    code: product.productCode,
    productId: productDto.id,
    imageIds,
    skuIds,
    skuCodes,
    published: product.publish,
    flags: product.flags,
    colors: product.colors.map(c => ({ key: c.key, nameEn: c.nameEn, hex: c.hex, basePriceCents: c.basePriceCents, sellableStatus: c.sellableStatus || 'active' })),
  };
  await persist(ctx);
  return ctx.state.catalog.products[product.key];
}

async function installCatalogue(ctx, manifest) {
  ctx.report.step('Phase 4 · Catalogue: 10 synthetic products × 6 studio angles + colour views, SKUs, stock, publish');
  await ensureBrand(ctx.db);
  ctx.state.catalog ||= {};
  ctx.state.catalog.brandId = BRAND.id;
  ctx.state.catalog.brandCode = BRAND.code;
  const warehouses = await ensureWarehouses(ctx);
  const { series, tags } = await ensureSeriesAndTags(ctx);
  const productKeys = new Set(PRODUCTS.map(p => p.key));
  let imageCount = 0;
  for (const product of PRODUCTS) {
    await ensureProduct(ctx, manifest, product, { warehouses, series, tags });
    const saved = ctx.state.catalog.products[product.key];
    imageCount += Object.keys(saved.imageIds).length;
  }
  ctx.state.catalog.imageCount = imageCount;
  await persist(ctx);
  ctx.report.ok(`${PRODUCTS.length} products, ${ctx.state.catalog.products ? Object.values(ctx.state.catalog.products).reduce((n, p) => n + Object.keys(p.imageIds).length, 0) : 0} uploaded images, ${Object.values(ctx.state.catalog.products).reduce((n, p) => n + Object.keys(p.skuIds).length, 0)} SKUs`);
}

// ---------------------------------------------------------------------------
// Pricing phase
// ---------------------------------------------------------------------------
function isoOffset(ms) {
  return new Date(Date.now() + ms).toISOString();
}

async function ensureTiers(ctx) {
  const biz = ctx.actors.bizadmin;
  const existing = (await biz.session.get('/api/admin/pricing/tiers')).body.tiers || [];
  const result = {};
  for (const tier of TIERS) {
    let row = existing.find(t => t.code === tier.code);
    if (!row) {
      const res = await biz.session.post('/api/admin/pricing/tiers', {
        code: tier.code,
        name: tier.name,
        nameEn: tier.nameEn,
        discountBp: tier.discountBp,
        minPurchaseCents: tier.minPurchaseCents,
        sortOrder: tier.sortOrder,
      });
      row = res.body;
      ctx.report.info(`tier created: ${tier.code} (${tier.discountBp} bp, min $${(tier.minPurchaseCents / 100).toFixed(2)})`);
    }
    result[tier.key] = { id: row.id, code: tier.code, discountBp: tier.discountBp };
  }
  ctx.state.pricing ||= {};
  ctx.state.pricing.tiers = result;
  // Assign initial fixture tiers (production assigns via settlement/auto-promotion; no manual-tier admin API exists).
  for (const [custKey, tierKey] of Object.entries(TIER_ASSIGNMENTS)) {
    const companyId = ctx.state.customers[custKey]?.companyId;
    const tierId = result[tierKey]?.id;
    if (companyId && tierId) {
      await ctx.db.query('UPDATE customer_companies SET tier_id = $2, updated_at = now() WHERE id = $1 AND tier_id IS DISTINCT FROM $2', [companyId, tierId]);
    }
  }
  await persist(ctx);
  return result;
}

async function ensurePromotions(ctx) {
  const biz = ctx.actors.bizadmin;
  const existing = (await biz.session.get('/api/admin/pricing/promotions')).body.promotions || [];
  ctx.state.pricing.promotions ||= {};
  for (const promo of PROMOTIONS) {
    let row = existing.find(p => p.name === promo.name);
    if (!row) {
      const skuIds = promo.skus.map(s => ctx.state.catalog.products[s.productKey]?.skuIds?.[s.colorKey]).filter(Boolean);
      if (skuIds.length !== promo.skus.length) throw new Error(`Promotion ${promo.key} references missing SKUs.`);
      const payload = {
        name: promo.name,
        discountType: promo.discountType,
        startsAt: isoOffset(promo.window.startOffsetMs),
        endsAt: isoOffset(promo.window.endOffsetMs),
        status: 'DRAFT',
        tierStackable: promo.tierStackable === true,
        skuIds,
        ...(promo.discountType === 'PERCENTAGE' ? { discountBp: promo.discountBp } : { fixedUnitPriceCents: promo.fixedUnitPriceCents }),
      };
      try {
        const res = await biz.session.post('/api/admin/pricing/promotions', payload);
        row = res.body;
      } catch (error) {
        if (promo.optional) {
          ctx.report.warn(`${promo.key}: optional promotion skipped (${error.code || error.message})`);
          continue;
        }
        throw error;
      }
    }
    if (promo.activate && row.status !== 'ACTIVE') {
      const activated = await biz.session.post(`/api/admin/pricing/promotions/${row.id}/status`, { status: 'ACTIVE' });
      row = activated.body;
    }
    ctx.state.pricing.promotions[promo.key] = { id: row.id, name: row.name, status: row.status, skuIds: promo.skus };
    ctx.report.info(`promotion ${promo.key}: ${row.name} · ${row.status}`);
    await persist(ctx);
  }
}

async function ensureFloorPrices(ctx) {
  const biz = ctx.actors.bizadmin;
  ctx.state.pricing.floors ||= {};
  for (const floor of FLOOR_PRICES) {
    const skuId = ctx.state.catalog.products[floor.productKey]?.skuIds?.[floor.colorKey];
    const skuCode = ctx.state.catalog.products[floor.productKey]?.skuCodes?.[floor.colorKey];
    if (!skuId) throw new Error(`Floor price references missing SKU ${floor.productKey}/${floor.colorKey}.`);
    const row = await ctx.db.one('SELECT floor_price_cents FROM product_skus WHERE id = $1', [skuId]);
    if (row.floor_price_cents === floor.cents) {
      ctx.report.info(`${skuCode}: floor already $${(floor.cents / 100).toFixed(2)}`);
      ctx.state.pricing.floors[skuCode] = floor.cents;
      continue;
    }
    await adminStepUp(
      ctx,
      biz,
      {
        action: 'FLOOR_PRICE_CHANGE',
        target: `sku:${skuId}`,
        params: { floorPriceCents: floor.cents },
        password: biz.password,
      },
      token =>
        biz.session.put(
          `/api/admin/pricing/skus/${skuId}/floor-price`,
          { floorPriceCents: floor.cents, reason: floor.reason },
          { headers: { 'X-Step-Up-Token': token } }
        )
    );
    ctx.state.pricing.floors[skuCode] = floor.cents;
    ctx.report.ok(`${skuCode}: floor price $${(floor.cents / 100).toFixed(2)} set with FLOOR_PRICE_CHANGE step-up (real TOTP, business_admin)`);
    await persist(ctx);
  }
}

async function ensureFloorException(ctx) {
  const admin = ctx.actors.admin;
  const skuId = ctx.state.catalog.products[FLOOR_EXCEPTION.productKey]?.skuIds?.[FLOOR_EXCEPTION.colorKey];
  const companyId = ctx.state.customers[FLOOR_EXCEPTION.companyKey]?.companyId;
  const promotionId = ctx.state.pricing.promotions[FLOOR_EXCEPTION.promotionKey]?.id;
  if (!skuId || !companyId || !promotionId) throw new Error('Floor exception references missing SKU/company/promotion.');
  const existing = await ctx.db.one(
    "SELECT id, status FROM floor_price_exceptions WHERE sku_id = $1 AND company_id = $2 AND promotion_id = $3 AND status = 'ACTIVE' LIMIT 1",
    [skuId, companyId, promotionId]
  );
  if (existing) {
    ctx.state.pricing.exception = { id: existing.id, skuId, companyId, promotionId, allowedMinUnitPriceCents: FLOOR_EXCEPTION.allowedMinUnitPriceCents };
    ctx.report.info(`floor exception already ACTIVE (${existing.id})`);
    return;
  }
  const params = {
    skuId,
    companyId,
    tierId: null,
    promotionId,
    allowedMinUnitPriceCents: FLOOR_EXCEPTION.allowedMinUnitPriceCents,
    validFrom: isoOffset(FLOOR_EXCEPTION.validFromOffsetMs),
    validUntil: isoOffset(FLOOR_EXCEPTION.validUntilOffsetMs),
    reason: FLOOR_EXCEPTION.reason,
  };
  const res = await adminStepUp(
    ctx,
    admin,
    {
      action: 'FLOOR_EXCEPTION_APPROVE',
      target: `sku:${skuId}`,
      params,
      password: admin.password,
    },
    token => admin.session.post('/api/admin/pricing/floor-exceptions', params, { headers: { 'X-Step-Up-Token': token } })
  );
  ctx.state.pricing.exception = {
    id: res.body.id,
    skuId,
    companyId,
    promotionId,
    allowedMinUnitPriceCents: FLOOR_EXCEPTION.allowedMinUnitPriceCents,
    status: res.body.status,
  };
  ctx.report.ok(`floor exception ACTIVE (${res.body.id}) for sling signal, Customer A + promo, min $${(FLOOR_EXCEPTION.allowedMinUnitPriceCents / 100).toFixed(2)} (step-up FLOOR_EXCEPTION_APPROVE, admin)`);
  await persist(ctx);
}

async function verifyQuotes(ctx) {
  const biz = ctx.actors.bizadmin;
  ctx.state.pricing.quotes ||= {};
  const sku = (productKey, colorKey) => ctx.state.catalog.products[productKey].skuIds[colorKey];
  const quote = async (label, companyKey, skuIds) => {
    const companyId = ctx.state.customers[companyKey].companyId;
    const res = await biz.session.get(`/api/admin/pricing/quote?companyId=${companyId}&skuIds=${skuIds.join(',')}`);
    const rows = res.body.quotes.map(q => ({
      skuId: q.skuId,
      skuCode: q.skuCode,
      status: q.quote.status,
      unitPriceCents: q.quote.unitPriceCents,
      computedUnitPriceCents: q.quote.computedUnitPriceCents,
      priceSource: q.quote.priceSource,
      floorPriceCents: q.quote.floorPriceCents,
      floorRequiredException: q.quote.floorRequiredException,
      matchedExceptionId: q.quote.matchedExceptionId ?? null,
      tierApplied: q.quote.tierApplied ?? false,
      blockers: (q.quote.blockers || []).map(b => b.code),
    }));
    ctx.state.pricing.quotes[label] = { companyKey, rows, policy: res.body.policy };
    return rows;
  };
  const aRows = await quote('cust_a_sling_signal', 'cust_a', [sku('sling07', 'signal')]);
  const bRows = await quote('cust_b_sling_signal', 'cust_b', [sku('sling07', 'signal')]);
  const cRows = await quote('cust_c_sling_signal', 'cust_c', [sku('sling07', 'signal')]);
  const aBase = await quote('cust_a_base_and_promo', 'cust_a', [
    sku('urban01', 'obsidian'),
    sku('duffel06', 'olive'),
    sku('meet05', 'espresso'),
    sku('voyage03', 'silver'),
  ]);
  const aBlocked = aRows[0];
  const bBlocked = bRows[0];
  const cBlocked = cRows[0];
  if (aBlocked.status !== 'ok' || aBlocked.matchedExceptionId !== ctx.state.pricing.exception?.id) {
    throw new Error(`BELOW_FLOOR exception quote mismatch: expected ok+matchedException, got ${JSON.stringify(aBlocked)}`);
  }
  if (bBlocked.status !== 'blocked' || !bBlocked.blockers.includes('below_floor_price')) {
    throw new Error(`BELOW_FLOOR blocked quote mismatch for Customer B: ${JSON.stringify(bBlocked)}`);
  }
  if (cBlocked.status !== 'blocked') throw new Error(`BELOW_FLOOR blocked quote mismatch for Customer C: ${JSON.stringify(cBlocked)}`);
  ctx.report.ok('pricing quote: Customer A sling → ok via scoped floor exception (BELOW_FLOOR allowed); Customer B/C → blocked below_floor_price');
  ctx.report.info(`pricing quote: Customer A tier 8% + duffel 15% promo → ${aBase.map(r => `${r.skuCode}=${r.status}:${r.unitPriceCents ?? '-'}(${r.priceSource || r.blockers.join('+')})`).join(', ')}`);
  await persist(ctx);
}

async function installPricing(ctx) {
  ctx.report.step('Phase 5 · Pricing: tiers, promotions, floor prices, scoped BELOW_FLOOR exception, engine quotes');
  await ensureTiers(ctx);
  await ensurePromotions(ctx);
  await ensureFloorPrices(ctx);
  await ensureFloorException(ctx);
  await verifyQuotes(ctx);
}

// ---------------------------------------------------------------------------
// Public entry: install
// ---------------------------------------------------------------------------
export async function installKit(target, guards, args, report = createReporter(args)) {
  if (guards.blocked) {
    const { assertWritable } = await import('./core.mjs');
    assertWritable(guards);
  }
  const db = await openDb(target);
  try {
    report.step('Phase 1 · Target verification (schema 001–014, ownership, guards)');
    const schema = await verifySchema(db, target);
    if (!schema.ok) throw new Error(`Target schema is not compatible: ${schema.issues.join('; ')}`);
    report.ok(`database ${schema.database} · owner ${schema.role} · PostgreSQL ${schema.serverVersion} · ${schema.migrationCount} migrations (001–${String(schema.migrationCount).padStart(3, '0')}) · schema_version=${schema.schemaVersion}`);
    const markers = await listKitMarkers(db);
    const lastInstall = [...markers].reverse().find(m => m.action === 'TESTKIT_V2_INSTALL');
    const lastUninstall = [...markers].reverse().find(m => m.action === 'TESTKIT_V2_UNINSTALL');
    const lastRetire = [...markers].reverse().find(m => m.action === 'TESTKIT_V2_RETIRE');
    let { state, credentials: creds } = await loadState(target.project);
    let fresh = false;
    const kitUserCount = Number((await db.one("SELECT count(*)::int AS n FROM internal_users WHERE email LIKE 'tk2-%@testkit.invalid'")).n);
    const brokenInterruptedState =
      state?.status === 'installing' &&
      (!creds?.internal || Object.keys(creds.internal).length === 0 || kitUserCount === 0);
    if (state?.status === 'uninstalled' || brokenInterruptedState) {
      // Keep the secret-free record of the removed batch as an archive, then start a brand-new batch.
      const oldPaths = statePaths(target.project);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const archiveBase = path.join(STATE_DIR, `archive-${target.project}-${state.batchId}-${stamp}`);
      for (const [src, suffix] of [[oldPaths.state, 'state.json'], [oldPaths.credentials, 'credentials.json'], [oldPaths.guide, 'LOGIN_GUIDE.md']]) {
        try {
          await rename(src, `${archiveBase}-${suffix}`);
        } catch {
          // file may already be absent
        }
      }
      report.info(`previous ${state.status} batch ${state.batchId} archived under ${archiveBase}-*; starting a new batch`);
      state = null;
      creds = null;
    }
    if (state?.status === 'retired') {
      throw new Error(
        `This target holds a RETIRED Test Kit batch (${state.batchId}). Retired data is preserved by design; provision a fresh isolated stack to run a clean kit, or keep using the retired batch for archival evidence.`
      );
    }
    if (!state) {
      if (lastInstall && (!lastUninstall || new Date(lastInstall.created_at) > new Date(lastUninstall.created_at))) {
        throw new Error(
          `A Test Kit install marker exists in audit_logs (${lastInstall.target_id}) but no local state/credentials file was found. Refusing to create a second batch over an existing install; preserve test-kit/v2/.state or use a fresh stack.`
        );
      }
      if (lastRetire && (!lastUninstall || new Date(lastRetire.created_at) > new Date(lastUninstall.created_at))) {
        throw new Error('The target has a retired Test Kit batch without local state; refusing to install over it.');
      }
      fresh = true;
    }
    if (fresh) {
      const batchId = args.batch || newBatchId();
      const installId = randomUUID();
      state = {
        kitVersion: KIT_VERSION,
        project: target.project,
        instance: target.instance,
        batchId,
        installId,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        status: 'installing',
        target: { baseUrl: target.baseUrl, dbName: target.dbName, pgPort: target.pgPort },
        brand: { id: BRAND.id, code: BRAND.code },
        customerCodes: await allocateCustomerCodes(db, CUSTOMERS.length),
        accounts: {},
        customers: {},
        catalog: {},
        pricing: {},
        scenarios: {},
        auditMarkers: {},
        flags: { fresh, baseOnly: args.baseOnly === true },
      };
      creds = {
        kitVersion: KIT_VERSION,
        project: target.project,
        batchId,
        installId,
        createdAt: state.createdAt,
        updatedAt: state.createdAt,
        baseUrl: target.baseUrl,
        note: '0600 one-time credentials. Never commit, paste, screenshot or send this file.',
        internal: {},
        customers: {},
        customerTemp: {},
      };
      await persist({ target, state, creds, report });
      report.ok(`new synthetic batch ${batchId} (install ${installId})`);
    } else {
      report.ok(`resuming existing batch ${state.batchId} (status=${state.status}); idempotent reconcile`);
    }
    state.status = 'installing';
    state.batchId = state.batchId || args.batch;
    if (!Array.isArray(state.customerCodes) || state.customerCodes.length < CUSTOMERS.length) {
      state.customerCodes = await allocateCustomerCodes(db, CUSTOMERS.length);
    }
    // Customer codes are allocated once per batch and reused on resume.
    const codeMap = {};
    for (const [i, def] of CUSTOMERS.entries()) codeMap[def.key] = state.customerCodes[i];
    for (const def of CUSTOMERS) {
      const prior = state.customers?.[def.key];
      if (prior?.code) codeMap[def.key] = prior.code;
    }

    const ctx = {
      target,
      db,
      state,
      creds,
      report,
      plan: null,
      codes: codeMap,
      guards,
      args,
    };
    await persist(ctx);
    await installInternalAccounts(ctx);
    // The synthetic test brand must exist before any customer brand grant or product is created.
    await ensureBrand(db);
    await persist(ctx);
    await installCustomers(ctx);
    const manifest = await loadManifest(new Set(PRODUCTS.map(p => p.productCode)));
    if (manifest.products.reduce((n, p) => n + p.images.length, 0) < 50) {
      throw new Error('Asset manifest holds fewer than 50 images; regenerate assets before installing.');
    }
    await installCatalogue(ctx, manifest);
    await installPricing(ctx);
    if (args.baseOnly) {
      ctx.state.flags.baseOnly = true;
      report.step('Phase 6 · Business scenarios — SKIPPED (--base-only: accounts/catalogue/pricing only; no orders/finance)');
      report.info('base-only install: transaction-free batch suitable for a physical --uninstall drill');
    } else {
      await runScenarios(ctx);
    }
    await finalizeInstall(ctx, manifest);
    return ctx.state;
  } finally {
    await db.close();
  }
}

async function finalizeInstall(ctx, manifest) {
  const { state, report, db, target } = ctx;
  report.step('Phase 8 · Finalize: verification summary, audit markers, 0600 credentials + 2FA guide');
  // Fresh DB counts (kit-owned batch).
  const brandProducts = Number((await db.one('SELECT count(*)::int AS n FROM products WHERE brand_id = $1', [BRAND.id])).n);
  const brandProductIds = (await db.many('SELECT id FROM products WHERE brand_id = $1', [BRAND.id])).map(r => r.id);
  const images = brandProductIds.length
    ? Number((await db.one('SELECT count(*)::int AS n FROM product_images WHERE product_id = ANY($1::uuid[]) AND removed_at IS NULL', [brandProductIds])).n)
    : 0;
  const skus = brandProductIds.length
    ? Number((await db.one('SELECT count(*)::int AS n FROM product_skus WHERE product_id = ANY($1::uuid[])', [brandProductIds])).n)
    : 0;
  const published = brandProductIds.length
    ? Number((await db.one('SELECT count(*)::int AS n FROM products WHERE brand_id = $1 AND published = true', [BRAND.id])).n)
    : 0;
  const kitEmails = Object.values(state.accounts).map(a => a.email);
  const internal = Number((await db.one('SELECT count(*)::int AS n FROM internal_users WHERE email = ANY($1::text[])', [kitEmails])).n);
  const customerUsernames = Object.values(state.customers).flatMap(c => Object.values(c.accounts || {}).map(a => a.username));
  const customerUsers = customerUsernames.length
    ? Number((await db.one('SELECT count(*)::int AS n FROM customer_users WHERE username = ANY($1::text[])', [customerUsernames])).n)
    : 0;
  const markers = await listKitMarkers(db);
  const installId = state.installId;
  if (!state.auditMarkers?.install) {
    await writeAuditMarker(db, {
      action: 'TESTKIT_V2_INSTALL',
      targetId: installId,
      details: {
        kitVersion: KIT_VERSION,
        batchId: state.batchId,
        project: target.project,
        products: brandProducts,
        images,
        skus,
        published,
        internalAccounts: internal,
        customerUsers,
        imageManifestSha: (await sha256File(path.join(ASSETS_DIR, 'manifest.json'))),
      },
    });
    state.auditMarkers ||= {};
    state.auditMarkers.install = new Date().toISOString();
  }
  const counts = {
    internalAccounts: internal,
    customerCompanies: Object.keys(state.customers).length,
    customerAccounts: customerUsers,
    products: brandProducts,
    publishedProducts: published,
    unpublishedDraftProducts: brandProducts - published,
    images,
    skus,
    orders: Object.keys(state.scenarios?.orders || {}).length,
    baseOnly: state.flags?.baseOnly === true,
    expectedImages: productTotalImages(),
  };
  if (images < 50 || brandProducts < 10) {
    throw new Error(`Install verification failed: ${brandProducts} products / ${images} images (need ≥10 / ≥50).`);
  }
  state.counts = counts;
  state.status = 'installed';
  state.installedAt = state.installedAt || new Date().toISOString();
  state.imageManifestSha = await sha256File(path.join(ASSETS_DIR, 'manifest.json'));
  state.auditMarkers ||= {};
  state.auditMarkers.verified = new Date().toISOString();
  await writeAuditMarker(db, {
    action: 'TESTKIT_V2_INSTALL_VERIFIED',
    targetId: installId,
    details: { batchId: state.batchId, counts, markers: markers.length },
  });
  const guide = await persistWithGuide(ctx);
  const paths = statePaths(target.project);
  report.ok(`products=${brandProducts} (published ${published}, drafts ${brandProducts - published}) · images=${images} · SKUs=${skus}`);
  report.ok(`internal accounts=${internal} · customer companies=${Object.keys(state.customers).length} · customer accounts=${customerUsers}`);
  report.ok(`audit markers TESTKIT_V2_INSTALL + TESTKIT_V2_INSTALL_VERIFIED written (install ${installId})`);
  report.ok(`credentials + 2FA guide (0600, contents not printed): ${paths.guide}`);
  report.ok(`credentials JSON (0600, contents not printed): ${paths.credentials}`);
  report.ok(`state (0600): ${paths.state}`);
  report.info(`batch ${state.batchId} · install ${state.installId} · kit v${KIT_VERSION}`);
  report.ok(`login guide length ${guide.length} chars; secrets never printed to stdout`);
}
