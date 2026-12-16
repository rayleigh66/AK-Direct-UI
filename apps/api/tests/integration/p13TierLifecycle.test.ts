import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Express } from 'express';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { hashPassword } from '../../src/auth/password.js';
import type { AuthConfig } from '../../src/auth/types.js';
import { createPool } from '../../src/db/pool.js';
import { checkReadiness } from '../../src/db/readiness.js';
import { runMigrations } from '../../src/db/migrate.js';
import { withTransaction } from '../../src/db/transaction.js';
import { recalculateCompanyTier } from '../../src/finance/core.js';
import { assertSafeTestDatabase } from '../support/testDatabaseSafety.js';
import {
  TEST_SECURITY_KEY,
  ensureInternalMfaEnrollment,
  prepareInternalSecondFactor,
} from '../support/internalMfa.js';

/**
 * P13 customer tier lifecycle: tier progress API + automatic promotion,
 * retention, refund/reversal impact, no-purchase downgrade (18/12 months
 * defaults, configurable via threshold_settings), offline-purchase promotion
 * and the customer/admin-preview tier endpoints. The automatic transitions are
 * executed through finance's `recalculateCompanyTier` — the same function the
 * settlement/refund/reversal/offline-purchase transactions call.
 */

const { Client, Pool } = pg;
const safeDatabase = process.env.TEST_DATABASE_URL
  ? assertSafeTestDatabase(process.env.TEST_DATABASE_URL)
  : null;
const describeDb = safeDatabase ? describe : describe.skip;
const databaseUrl = () => safeDatabase!.databaseUrl;

const PASSWORD = 'TestPass123!Strong';
const ADMIN_EMAIL = 'p13.admin@example.test';
const CUSTOMER_USERNAME = 'AK900201A';

const config: AuthConfig = {
  cookieSecure: false,
  customerSessionIdleHours: 24,
  customerSessionAbsoluteDays: 30,
  internalSessionIdleHours: 0.5,
  internalSessionAbsoluteHours: 12,
  loginMaxAttempts: 5,
  loginWindowMinutes: 15,
  loginLockMinutes: 15,
  trustProxy: false,
  orderNumberTimeZone: 'UTC',
  securityEncryptionKey: TEST_SECURITY_KEY,
};

type TestAgent = ReturnType<typeof request.agent>;
interface LoggedIn {
  agent: TestAgent;
  csrf: string;
}

let pool: Pool;
let app: Express;
let mediaRoot = '';
let adminId = '';
let customerUserId = '';
let companyId = '';
let admin: LoggedIn;
let customer: LoggedIn;
let orderSeq = 0;
let tierStarterId = '';
let tierSilverId = '';
let tierGoldId = '';
let tierPlatinumId = '';

async function resetSchema(): Promise<void> {
  const client = new Client({ connectionString: databaseUrl() });
  await client.connect();
  await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await client.end();
}

function post(actor: LoggedIn, pathName: string, body: unknown, headers: Record<string, string> = {}) {
  let req = actor.agent.post(pathName).set('X-CSRF-Token', actor.csrf);
  for (const [key, value] of Object.entries(headers)) req = req.set(key, value);
  return req.send(body as object);
}

async function loginInternal(email: string): Promise<LoggedIn> {
  const agent = request.agent(app);
  const csrf = await agent.get('/api/auth/csrf');
  const totpCode = await prepareInternalSecondFactor(pool, email);
  const response = await agent
    .post('/api/auth/login')
    .set('X-CSRF-Token', csrf.body.csrfToken)
    .send({ username: email, password: PASSWORD, totpCode });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return { agent, csrf: csrf.body.csrfToken };
}

async function loginCustomer(): Promise<LoggedIn> {
  const agent = request.agent(app);
  const csrf = await agent.get('/api/auth/csrf');
  const response = await agent
    .post('/api/auth/login')
    .set('X-CSRF-Token', csrf.body.csrfToken)
    .send({ username: CUSTOMER_USERNAME, password: PASSWORD });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return { agent, csrf: csrf.body.csrfToken };
}

async function insertOrder(): Promise<string> {
  orderSeq += 1;
  const id = randomUUID();
  const orderNo = `OD-261216-${String(9000 + orderSeq)}`;
  await pool.query(
    `INSERT INTO orders
      (id, order_no, company_id, submitted_by_user_id, assigned_sales_user_id, status,
       revision, shipping_method, destination_country_alpha3, expected_ship_date,
       shipping_requirements, pricing_mode, pricing_version, reference_total_cents,
       submitted_at, created_at, updated_at)
     VALUES ($1, $2, $3, $4, NULL, 'PENDING_CONFIRMATION', 1, 'Sea', 'USA', '2027-01-31',
             '', 'base_reference', '4b04-base-price-v1', 100000, now(), now(), now())`,
    [id, orderNo, companyId, customerUserId]
  );
  return id;
}

interface LedgerInput {
  kind: 'ORDER_PURCHASE' | 'ORDER_REFUND' | 'ORDER_REVERSAL' | 'OFFLINE_PURCHASE';
  amountCents: number;
  orderId?: string;
  originalEntryId?: string;
  offlinePurchaseId?: string;
  sourceId?: string;
}

async function insertLedger(input: LedgerInput): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO purchase_ledger
      (id, company_id, order_id, offline_purchase_id, entry_kind, amount_cents,
       effective_at, source_type, source_id, original_entry_id, note)
     VALUES ($1, $2, $3, $4, $5, $6, now() - interval '1 second', $7, $8, $9, $10)`,
    [
      id,
      companyId,
      input.orderId ?? null,
      input.offlinePurchaseId ?? null,
      input.kind,
      input.amountCents,
      input.kind === 'OFFLINE_PURCHASE' ? 'OFFLINE' : 'ORDER',
      input.sourceId ?? input.orderId ?? randomUUID(),
      input.originalEntryId ?? null,
      'P13 lifecycle fixture',
    ]
  );
  return id;
}

async function insertOfflinePurchase(amountCents: number): Promise<string> {
  const id = randomUUID();
  const invoiceNo = `P13-INV-${randomUUID().slice(0, 8)}`;
  const digest = (randomUUID() + randomUUID()).replace(/-/g, '');
  await pool.query(
    `INSERT INTO offline_purchase_requests
      (id, company_id, sales_user_id, purchase_date, amount_cents, invoice_no,
       description, voucher_storage_key, voucher_mime_type, voucher_byte_size,
       voucher_sha256, status, requested_by_user_id, requested_by_label,
       decided_by_user_id, decided_by_label, decided_at)
     VALUES ($1, $2, $3, '2026-12-16', $4, $5, 'offline purchase fixture',
             $6, 'application/pdf', 2048, $7, 'APPROVED', $3, $8, $3, $8, now())`,
    [id, companyId, adminId, amountCents, invoiceNo, `vouchers/p13/${id}.pdf`, digest, ADMIN_EMAIL]
  );
  return id;
}

async function recalc(note = 'p13 recalc'): Promise<Awaited<ReturnType<typeof recalculateCompanyTier>>> {
  return withTransaction(pool, client =>
    recalculateCompanyTier(client, {
      companyId,
      changeReason: 'ADMIN_CORRECTION',
      actorId: adminId,
      actorLabel: ADMIN_EMAIL,
      note,
    })
  );
}

async function tierProgress(): Promise<Record<string, any>> {
  const response = await customer.agent.get('/api/customer/tier');
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body;
}

async function historyRows(): Promise<Array<Record<string, any>>> {
  const rows = await pool.query(
    `SELECT change_reason, previous_tier_id, new_tier_id, purchase_amount_snapshot_cents,
            refund_deduction_cents, note, created_at
       FROM customer_tier_history WHERE company_id = $1 ORDER BY created_at, id`,
    [companyId]
  );
  return rows.rows;
}

describeDb('P13 tier progress API and automatic tier lifecycle', () => {
  beforeAll(async () => {
    if (!safeDatabase) return;
    await resetSchema();
    await runMigrations(databaseUrl());
    pool = createPool(databaseUrl());
    mediaRoot = await mkdtemp(path.join(tmpdir(), 'aoking-p13-media-'));
    app = createApp({ checkReadiness: () => checkReadiness(pool), auth: { pool, config }, mediaRoot });

    adminId = randomUUID();
    await pool.query(
      `INSERT INTO internal_users
        (id, name, email, password_hash, must_change_password, status, created_at, updated_at)
       VALUES ($1, 'P13 Admin', $2, $3, false, 'active', now(), now())`,
      [adminId, ADMIN_EMAIL, await hashPassword(PASSWORD)]
    );
    await pool.query(
      `INSERT INTO internal_user_roles (internal_user_id, role_id) VALUES ($1, 'admin')`,
      [adminId]
    );
    await ensureInternalMfaEnrollment(pool, adminId, ADMIN_EMAIL);
    admin = await loginInternal(ADMIN_EMAIL);

    companyId = randomUUID();
    customerUserId = randomUUID();
    await pool.query(
      `INSERT INTO customer_companies
        (id, customer_code, short_name, country_alpha3, status, created_at, updated_at)
       VALUES ($1, 'C000921', 'Tier Lifecycle Customer', 'USA', 'active', now(), now())`,
      [companyId]
    );
    await pool.query(
      `INSERT INTO customer_users
        (id, company_id, username, account_letter, password_hash, must_change_password, status)
       VALUES ($1, $2, $3, 'A', $4, false, 'active')`,
      [customerUserId, companyId, CUSTOMER_USERNAME, await hashPassword(PASSWORD)]
    );
    customer = await loginCustomer();

    const tiers: Array<[string, string, string, number, number, number]> = [
      ['tier-starter', '入门', 'Starter', 0, 0, 1],
      ['tier-silver', '白银', 'Silver', 100_000, 1_000, 2],
      ['tier-gold', '黄金', 'Gold', 500_000, 1_500, 3],
      ['tier-platinum', '铂金', 'Platinum', 1_000_000, 2_000, 4],
    ];
    const ids: string[] = [];
    for (const [code, name, nameEn, minPurchaseCents, discountBp, sortOrder] of tiers) {
      const id = randomUUID();
      ids.push(id);
      await pool.query(
        `INSERT INTO customer_tiers
          (id, code, name, name_en, discount_bp, min_purchase_cents, active, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, true, $7)`,
        [id, code, name, nameEn, discountBp, minPurchaseCents, sortOrder]
      );
    }
    [tierStarterId, tierSilverId, tierGoldId, tierPlatinumId] = ids;
  }, 120_000);

  afterAll(async () => {
    if (!safeDatabase) return;
    await pool.end();
    await rm(mediaRoot, { recursive: true, force: true });
    await resetSchema();
  }, 30_000);

  it('shows a no-history customer without inventing zero purchase history, and exposes the same data to internal preview', async () => {
    const progress = await tierProgress();
    expect(progress).toMatchObject({
      tier: null,
      discountBps: 0,
      rollingPurchaseCents: 0,
      windowMonths: 12,
      nextTier: {
        id: tierSilverId,
        code: 'tier-silver',
        name: '白银',
        nameEn: 'Silver',
        minPurchaseCents: 100_000,
        gapCents: 100_000,
        discountBps: 1_000,
      },
      isHighestTier: false,
      downgrade: null,
      noHistory: true,
    });
    expect(progress.windowStart).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(progress.windowEnd).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(progress.evaluatedAt).toBeTruthy();
    // Never leaks internal fields.
    expect(JSON.stringify(progress)).not.toContain('companyId');
    expect(JSON.stringify(progress)).not.toContain(companyId);

    // Canonical /api/customer/tier and alias /api/catalog/tier return the same
    // shape (only the evaluation timestamp may differ between requests).
    const alias = await customer.agent.get('/api/catalog/tier');
    expect(alias.status).toBe(200);
    const { evaluatedAt: _aliasAt, ...aliasRest } = alias.body;
    const { evaluatedAt: _progressAt, ...progressRest } = progress;
    expect(aliasRest).toEqual(progressRest);
    expect(alias.body.evaluatedAt).toBeTruthy();

    // Internal catalogue preview carries the same tier panel + a dedicated endpoint.
    const preview = await admin.agent.get(`/api/admin/catalog/preview/companies/${companyId}`);
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body.tier).toMatchObject({ tier: null, noHistory: true, rollingPurchaseCents: 0 });
    const previewTier = await admin.agent.get(`/api/admin/catalog/preview/companies/${companyId}/tier`);
    expect(previewTier.status).toBe(200);
    const { evaluatedAt: _previewAt, ...previewTierRest } = preview.body.tier;
    const { evaluatedAt: _previewTierAt, ...previewTierEndpointRest } = previewTier.body.tier;
    expect(previewTierEndpointRest).toEqual(previewTierRest);
    // Customers cannot use the internal preview endpoints.
    expect((await customer.agent.get(`/api/admin/catalog/preview/companies/${companyId}/tier`)).status).toBe(403);
  }, 120_000);

  it('promotes on offline purchase and settlement purchases, keeps the tier on refund/reversal, then downgrades on no-purchase windows', async () => {
    // --- Offline purchase: 1500.00 => silver (offline purchase triggers recalc) ---
    const offlineId = await insertOfflinePurchase(150_000);
    const offlineEntry = await insertLedger({
      kind: 'OFFLINE_PURCHASE',
      amountCents: 150_000,
      offlinePurchaseId: offlineId,
      sourceId: offlineId,
    });
    const first = await recalc('offline purchase approved: 1500.00');
    expect(first).toMatchObject({
      changed: true,
      previousTierId: null,
      newTierId: tierSilverId,
      changeReason: 'PURCHASE_PROMOTION',
      purchaseCents: 150_000,
    });
    const afterOffline = await tierProgress();
    expect(afterOffline).toMatchObject({
      tier: {
        id: tierSilverId,
        code: 'tier-silver',
        name: '白银',
        nameEn: 'Silver',
        discountBps: 1_000,
        minPurchaseCents: 100_000,
      },
      discountBps: 1_000,
      rollingPurchaseCents: 150_000,
      nextTier: {
        id: tierGoldId,
        code: 'tier-gold',
        minPurchaseCents: 500_000,
        gapCents: 350_000,
        discountBps: 1_500,
      },
      isHighestTier: false,
      noHistory: false,
    });
    expect(afterOffline.downgrade).toMatchObject({
      noPurchaseMonths: 18,
      intervalMonths: 12,
      lastPurchaseAt: expect.any(String),
      nextReviewAt: expect.any(String),
    });
    expect(afterOffline.downgrade.monthsSinceLastPurchase).toBeGreaterThanOrEqual(0);
    expect(afterOffline.downgrade.monthsSinceLastPurchase).toBeLessThan(0.1);

    // --- Settlement purchase: +4000.00 => rolling 5500.00 => gold ---
    const orderA = await insertOrder();
    const purchaseEntry = await insertLedger({ kind: 'ORDER_PURCHASE', amountCents: 400_000, orderId: orderA });
    const second = await recalc('settlement purchase: 4000.00');
    expect(second).toMatchObject({
      changed: true,
      previousTierId: tierSilverId,
      newTierId: tierGoldId,
      changeReason: 'PURCHASE_PROMOTION',
      purchaseCents: 550_000,
    });
    const afterGold = await tierProgress();
    expect(afterGold).toMatchObject({
      tier: { id: tierGoldId, code: 'tier-gold', discountBps: 1_500 },
      rollingPurchaseCents: 550_000,
      nextTier: { id: tierPlatinumId, gapCents: 450_000, discountBps: 2_000 },
      isHighestTier: false,
    });

    // --- Refund: -5000.00 => rolling 500.00; tier is KEPT (R04-Q03) ---
    const refundEntry = await insertLedger({
      kind: 'ORDER_REFUND',
      amountCents: -500_000,
      orderId: orderA,
      originalEntryId: purchaseEntry,
    });
    const afterRefund = await recalc('refund executed: 5000.00');
    expect(afterRefund).toMatchObject({
      changed: false,
      previousTierId: tierGoldId,
      newTierId: tierGoldId,
      changeReason: null,
      purchaseCents: 50_000,
    });
    const progressAfterRefund = await tierProgress();
    expect(progressAfterRefund).toMatchObject({
      tier: { id: tierGoldId, code: 'tier-gold' },
      rollingPurchaseCents: 50_000,
      nextTier: { id: tierPlatinumId, gapCents: 950_000 },
      isHighestTier: false,
    });
    expect(progressAfterRefund.downgrade.monthsSinceLastPurchase).toBeLessThan(0.1);
    expect(progressAfterRefund.downgrade.lastDowngradeAt).toBeNull();
    const historyAfterRefund = await historyRows();
    expect(historyAfterRefund.map(row => row.change_reason)).toEqual([
      'PURCHASE_PROMOTION',
      'PURCHASE_PROMOTION',
    ]);
    expect(historyAfterRefund[1]).toMatchObject({
      previous_tier_id: tierSilverId,
      new_tier_id: tierGoldId,
      purchase_amount_snapshot_cents: '550000',
      refund_deduction_cents: null,
    });

    // --- Reversal: -6000.00 => rolling clamps to 0; tier is still KEPT ---
    await insertLedger({
      kind: 'ORDER_REVERSAL',
      amountCents: -600_000,
      orderId: orderA,
      originalEntryId: purchaseEntry,
    });
    const afterReversal = await recalc('settlement reversal: 6000.00');
    // The core result reports the raw rolling sum (1500 + 4000 - 5000 - 6000);
    // the customer projection clamps it to zero.
    expect(afterReversal).toMatchObject({
      changed: false,
      previousTierId: tierGoldId,
      newTierId: tierGoldId,
      changeReason: null,
      purchaseCents: -550_000,
    });
    const progressAfterReversal = await tierProgress();
    expect(progressAfterReversal).toMatchObject({
      tier: { id: tierGoldId, code: 'tier-gold' },
      rollingPurchaseCents: 0,
      nextTier: { id: tierPlatinumId, gapCents: 1_000_000 },
      isHighestTier: false,
    });
    // Refund/reversal rows exist and reduce the rolling amount, but do not
    // trigger an automatic downgrade by themselves.
    const ledgerKinds = await pool.query(
      `SELECT entry_kind, amount_cents FROM purchase_ledger WHERE company_id = $1 ORDER BY created_at, id`,
      [companyId]
    );
    expect(ledgerKinds.rows.map(row => row.entry_kind).sort()).toEqual([
      'OFFLINE_PURCHASE',
      'ORDER_PURCHASE',
      'ORDER_REFUND',
      'ORDER_REVERSAL',
    ]);
    void refundEntry;
    void offlineEntry;

    // --- No-purchase downgrade (defaults 18/12): 19 months since last purchase -> one step down ---
    await pool.query(
      "UPDATE purchase_ledger SET effective_at = now() - interval '19 months' WHERE company_id = $1",
      [companyId]
    );
    await pool.query(
      "UPDATE customer_companies SET tier_achieved_at = now() - interval '19 months' WHERE id = $1",
      [companyId]
    );
    const beforeDowngrade = await tierProgress();
    expect(beforeDowngrade.rollingPurchaseCents).toBe(0);
    expect(beforeDowngrade.downgrade.monthsSinceLastPurchase).toBeGreaterThanOrEqual(18.9);
    expect(beforeDowngrade.downgrade.monthsSinceLastPurchase).toBeLessThanOrEqual(19.1);

    const downgraded = await recalc('no purchase for 19 months');
    expect(downgraded).toMatchObject({
      changed: true,
      previousTierId: tierGoldId,
      newTierId: tierSilverId,
      changeReason: 'NO_PURCHASE_DOWNGRADE',
      purchaseCents: 0,
    });
    const progressDowngraded = await tierProgress();
    expect(progressDowngraded).toMatchObject({
      tier: { id: tierSilverId, code: 'tier-silver', discountBps: 1_000 },
      rollingPurchaseCents: 0,
      nextTier: { id: tierGoldId, gapCents: 500_000 },
      isHighestTier: false,
    });
    expect(progressDowngraded.downgrade).toMatchObject({
      noPurchaseMonths: 18,
      intervalMonths: 12,
      lastDowngradeAt: expect.any(String),
      nextReviewAt: expect.any(String),
    });
    expect(progressDowngraded.downgrade.monthsSinceLastPurchase).toBeGreaterThanOrEqual(18.9);
    const afterFirstDowngradeHistory = await historyRows();
    expect(afterFirstDowngradeHistory.map(row => row.change_reason)).toEqual([
      'PURCHASE_PROMOTION',
      'PURCHASE_PROMOTION',
      'NO_PURCHASE_DOWNGRADE',
    ]);
    expect(afterFirstDowngradeHistory[2]).toMatchObject({
      previous_tier_id: tierGoldId,
      new_tier_id: tierSilverId,
      purchase_amount_snapshot_cents: '0',
    });

    // Immediate repeat: the 12-month further-downgrade interval blocks a second step.
    const repeat = await recalc('repeat recalc immediately');
    expect(repeat).toMatchObject({
      changed: false,
      previousTierId: tierSilverId,
      newTierId: tierSilverId,
    });
    expect((await tierProgress()).tier.id).toBe(tierSilverId);

    // 13 months after the previous downgrade and still no purchase -> one more step down.
    await pool.query(
      `UPDATE customer_tier_history
          SET created_at = now() - interval '13 months'
        WHERE company_id = $1 AND change_reason = 'NO_PURCHASE_DOWNGRADE'`,
      [companyId]
    );
    await pool.query(
      "UPDATE purchase_ledger SET effective_at = now() - interval '24 months' WHERE company_id = $1",
      [companyId]
    );
    const secondDowngrade = await recalc('13 months after first downgrade, no purchase for 24 months');
    expect(secondDowngrade).toMatchObject({
      changed: true,
      previousTierId: tierSilverId,
      newTierId: tierStarterId,
      changeReason: 'NO_PURCHASE_DOWNGRADE',
    });
    const progressStarter = await tierProgress();
    expect(progressStarter).toMatchObject({
      tier: { id: tierStarterId, code: 'tier-starter', discountBps: 0 },
      discountBps: 0,
      rollingPurchaseCents: 0,
      nextTier: { id: tierSilverId, minPurchaseCents: 100_000, gapCents: 100_000, discountBps: 1_000 },
      isHighestTier: false,
      downgrade: null,
    });
    // The backdated first downgrade now sorts before the promotions; the
    // latest row is the silver -> starter step just executed.
    const finalHistory = await historyRows();
    expect(finalHistory.map(row => row.change_reason).sort()).toEqual([
      'NO_PURCHASE_DOWNGRADE',
      'NO_PURCHASE_DOWNGRADE',
      'PURCHASE_PROMOTION',
      'PURCHASE_PROMOTION',
    ]);
    const latestHistory = finalHistory[finalHistory.length - 1]!;
    expect(latestHistory).toMatchObject({
      change_reason: 'NO_PURCHASE_DOWNGRADE',
      previous_tier_id: tierSilverId,
      new_tier_id: tierStarterId,
    });
  }, 180_000);

  it('reaches the highest tier, reflects configurable LEGACY-VERIFY downgrade thresholds and downgrades on the configured window', async () => {
    // Fresh purchase of 12000.00 promotes the starter to the highest tier.
    const orderB = await insertOrder();
    await insertLedger({ kind: 'ORDER_PURCHASE', amountCents: 1_200_000, orderId: orderB, sourceId: orderB });
    const promoted = await recalc('fresh purchase 12000.00');
    expect(promoted).toMatchObject({
      changed: true,
      previousTierId: tierStarterId,
      newTierId: tierPlatinumId,
      changeReason: 'PURCHASE_PROMOTION',
      purchaseCents: 1_200_000,
    });
    const highest = await tierProgress();
    expect(highest).toMatchObject({
      tier: { id: tierPlatinumId, code: 'tier-platinum', discountBps: 2_000 },
      rollingPurchaseCents: 1_200_000,
      nextTier: null,
      isHighestTier: true,
      noHistory: false,
    });
    // Even at the highest tier the downgrade conditions are shown (a lower tier exists).
    expect(highest.downgrade).toMatchObject({
      noPurchaseMonths: 18,
      intervalMonths: 12,
      lastPurchaseAt: expect.any(String),
      nextReviewAt: expect.any(String),
    });

    // LEGACY-VERIFY defaults are configurable: reduce the no-purchase window to
    // 6 months and the further-downgrade interval to 3 months.
    await pool.query(
      `UPDATE threshold_settings SET value = '6'::jsonb, updated_at = now()
        WHERE category = 'PRICING' AND threshold_key = 'tier_downgrade_no_purchase_months'`
    );
    await pool.query(
      `UPDATE threshold_settings SET value = '3'::jsonb, updated_at = now()
        WHERE category = 'PRICING' AND threshold_key = 'tier_downgrade_interval_months'`
    );
    const configured = await tierProgress();
    expect(configured.downgrade).toMatchObject({ noPurchaseMonths: 6, intervalMonths: 3 });

    // 7 months without purchase: would NOT downgrade under the 18-month
    // default, but does under the configured 6-month window. The previous
    // downgrade from the earlier scenario must also be older than the
    // configured 3-month interval.
    await pool.query(
      "UPDATE purchase_ledger SET effective_at = now() - interval '7 months' WHERE company_id = $1",
      [companyId]
    );
    await pool.query(
      "UPDATE customer_companies SET tier_achieved_at = now() - interval '7 months' WHERE id = $1",
      [companyId]
    );
    await pool.query(
      `UPDATE customer_tier_history
          SET created_at = now() - interval '4 months'
        WHERE company_id = $1 AND change_reason = 'NO_PURCHASE_DOWNGRADE'`,
      [companyId]
    );
    const downgraded = await recalc('configured 6-month no-purchase window elapsed');
    expect(downgraded).toMatchObject({
      changed: true,
      previousTierId: tierPlatinumId,
      newTierId: tierGoldId,
      changeReason: 'NO_PURCHASE_DOWNGRADE',
    });
    const afterConfiguredDowngrade = await tierProgress();
    // The 7-month-old entries are still inside the 12-month rolling window
    // (1500 + 4000 - 5000 - 6000 + 12000 = 6500.00), so the gap to platinum is
    // 3500.00 while the 6-month no-purchase clock has downgraded the tier.
    expect(afterConfiguredDowngrade).toMatchObject({
      tier: { id: tierGoldId, code: 'tier-gold', discountBps: 1_500 },
      rollingPurchaseCents: 650_000,
      isHighestTier: false,
      nextTier: { id: tierPlatinumId, gapCents: 350_000 },
      downgrade: { noPurchaseMonths: 6, intervalMonths: 3 },
    });
    // A second immediate recalculation is blocked by the configured interval.
    expect((await recalc('repeat under configured interval')).changed).toBe(false);
  }, 180_000);
});
