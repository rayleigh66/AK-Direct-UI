/**
 * Test Kit v2 lifecycle: --preview, --status, --verify, --uninstall, --retire.
 *
 * Safety model:
 *  - preview/status are read-only and never print secrets.
 *  - production / protected / foreign targets are reported and blocked for
 *    any write (install/uninstall/retire); verify only runs on allowed targets.
 *  - uninstall physically removes ONLY kit-owned rows when the batch has no
 *    business transactions; with any order/finance/fulfilment/after-sales
 *    record it refuses and points to --retire. Tables, volumes, audit rows and
 *    non-kit data are never deleted.
 *  - retire is a safe deactivation/archive: accounts suspended, sessions
 *    revoked, products unpublished, promotions disabled, floor exception
 *    revoked; every transaction and audit row is preserved.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  ApiError,
  KIT_DIR,
  KIT_VERSION,
  Session,
  TotpClock,
  composeExec,
  ensureStateDir,
  listKitMarkers,
  loadState,
  openDb,
  randomUUID,
  readJson,
  saveStateAndCredentials,
  sha256File,
  sleep,
  statePaths,
  verifySchema,
  write0600,
  writeAuditMarker,
} from './core.mjs';
import { BRAND, PRODUCTS, imagePlan } from '../data/catalog.mjs';
import { FLOOR_EXCEPTION, INTERNAL_ACCOUNTS, PROMOTIONS, TIERS } from './plan.mjs';
import { createReporter } from './install.mjs';

const ASSETS_DIR = path.join(KIT_DIR, 'assets', 'products');

function j(value) {
  return JSON.stringify(value);
}

async function readManifest() {
  return JSON.parse(await readFile(path.join(ASSETS_DIR, 'manifest.json'), 'utf8'));
}

async function probeHttp(target) {
  const out = { health: null, ready: null, anonymousSession: null, web: null, errors: [] };
  try {
    const health = await fetch(`${target.baseUrl}/api/health`);
    out.health = await health.json().catch(() => null);
  } catch (error) {
    out.errors.push(`health: ${error.message}`);
  }
  try {
    const ready = await fetch(`${target.baseUrl}/api/ready`);
    out.ready = { status: ready.status, body: await ready.json().catch(() => null) };
  } catch (error) {
    out.errors.push(`ready: ${error.message}`);
  }
  try {
    const session = await fetch(`${target.baseUrl}/api/auth/session`);
    out.anonymousSession = session.status;
  } catch (error) {
    out.errors.push(`session: ${error.message}`);
  }
  try {
    const web = await fetch(`${target.baseUrl}/`);
    out.web = { status: web.status, bytes: (await web.arrayBuffer()).byteLength };
  } catch (error) {
    out.errors.push(`web: ${error.message}`);
  }
  return out;
}

/** Collects the kit-owned scope and non-kit baseline counts. Read-only. */
export async function collectScope(db, target) {
  const markers = await listKitMarkers(db);
  const stateInfo = await loadState(target.project);
  const internalUserIds = (await db.many("SELECT id, email, status FROM internal_users WHERE email LIKE 'tk2-%@testkit.invalid' ORDER BY email")).map(r => r.id);
  const companyRows = await db.many("SELECT id, customer_code, short_name, status FROM customer_companies WHERE short_name LIKE 'TK2 %' ORDER BY customer_code");
  const companyIds = companyRows.map(r => r.id);
  const customerUserIds = companyIds.length
    ? (await db.many('SELECT id, company_id, username, status FROM customer_users WHERE company_id = ANY($1::uuid[])', [companyIds])).map(r => r.id)
    : [];
  const products = await db.many('SELECT id, product_code, published FROM products WHERE brand_id = $1 ORDER BY product_code', [BRAND.id]);
  const productIds = products.map(p => p.id);
  const skus = productIds.length ? await db.many('SELECT id, sku_code FROM product_skus WHERE product_id = ANY($1::uuid[])', [productIds]) : [];
  const skuIds = skus.map(s => s.id);
  const images = productIds.length
    ? await db.many('SELECT id, product_id, storage_key, mime_type, byte_size, sha256, width_px, height_px, is_primary, original_filename FROM product_images WHERE product_id = ANY($1::uuid[]) AND removed_at IS NULL', [productIds])
    : [];
  const orderIds = companyIds.length
    ? (await db.many('SELECT id, order_no, status, financial_state, fulfillment_state FROM orders WHERE company_id = ANY($1::uuid[]) ORDER BY created_at', [companyIds])).map(r => r.id)
    : [];
  const tierIds = (await db.many("SELECT id FROM customer_tiers WHERE code LIKE 'tk2-%'")).map(r => r.id);
  const promotionIds = (await db.many("SELECT id FROM promotions WHERE name LIKE 'TK2 %'")).map(r => r.id);
  const warehouseIds = (await db.many("SELECT id FROM warehouses WHERE code LIKE 'TK2-WH-%'")).map(r => r.id);
  const seriesIds = (await db.many("SELECT id FROM series_definitions WHERE name_en LIKE 'TK2 %'")).map(r => r.id);
  const tagIds = (await db.many("SELECT id FROM feature_tags WHERE id LIKE 'TK2_%'")).map(r => r.id);
  const exceptionIds = skuIds.length
    ? (await db.many('SELECT id FROM floor_price_exceptions WHERE sku_id = ANY($1::uuid[])', [skuIds])).map(r => r.id)
    : [];
  const buyerAuthIds = companyIds.length
    ? (await db.many('SELECT id FROM buyer_confirmation_authorizations WHERE company_id = ANY($1::uuid[]) AND revoked_at IS NULL', [companyIds])).map(r => r.id)
    : [];
  const requestIds = companyIds.length
    ? (await db.many('SELECT id FROM customer_account_requests WHERE company_id = ANY($1::uuid[])', [companyIds])).map(r => r.id)
    : [];
  const brandExists = Boolean(await db.one('SELECT 1 FROM brands WHERE id = $1', [BRAND.id]));

  const count = async (sql, params = []) => Number((await db.one(sql, params)).n);
  const dependencies = {
    orders: orderIds.length,
    receipts: orderIds.length ? await count('SELECT count(*)::int AS n FROM receipts WHERE order_id = ANY($1::uuid[])', [orderIds]) : 0,
    receiptAllocations: orderIds.length ? await count('SELECT count(*)::int AS n FROM receipt_allocations WHERE order_id = ANY($1::uuid[])', [orderIds]) : 0,
    settlements: orderIds.length ? await count('SELECT count(*)::int AS n FROM order_settlements WHERE order_id = ANY($1::uuid[])', [orderIds]) : 0,
    refundRequests: orderIds.length ? await count('SELECT count(*)::int AS n FROM refund_requests WHERE order_id = ANY($1::uuid[])', [orderIds]) : 0,
    refundExecutions: orderIds.length ? await count('SELECT count(*)::int AS n FROM refund_executions WHERE order_id = ANY($1::uuid[])', [orderIds]) : 0,
    feeApprovals: orderIds.length ? await count('SELECT count(*)::int AS n FROM fee_approvals WHERE order_id = ANY($1::uuid[])', [orderIds]) : 0,
    reversals: orderIds.length ? await count('SELECT count(*)::int AS n FROM finance_reversals WHERE order_id = ANY($1::uuid[])', [orderIds]) : 0,
    dispatches: orderIds.length ? await count('SELECT count(*)::int AS n FROM shipment_dispatches WHERE order_id = ANY($1::uuid[])', [orderIds]) : 0,
    dispatchLedger: orderIds.length ? await count('SELECT count(*)::int AS n FROM shipment_dispatch_ledger WHERE order_id = ANY($1::uuid[])', [orderIds]) : 0,
    packingCartons: orderIds.length ? await count('SELECT count(*)::int AS n FROM packing_cartons WHERE order_id = ANY($1::uuid[])', [orderIds]) : 0,
    documents: orderIds.length ? await count('SELECT count(*)::int AS n FROM order_documents WHERE order_id = ANY($1::uuid[])', [orderIds]) : 0,
    deliveryEvidence: orderIds.length ? await count('SELECT count(*)::int AS n FROM delivery_evidence WHERE order_id = ANY($1::uuid[])', [orderIds]) : 0,
    afterSalesCases: companyIds.length ? await count('SELECT count(*)::int AS n FROM after_sales_cases WHERE company_id = ANY($1::uuid[])', [companyIds]) : 0,
    inventoryCorrections: orderIds.length ? await count('SELECT count(*)::int AS n FROM inventory_correction_requests WHERE order_id = ANY($1::uuid[])', [orderIds]) : 0,
    inventoryFreezes: skuIds.length ? await count('SELECT count(*)::int AS n FROM inventory_sku_freezes WHERE sku_id = ANY($1::uuid[])', [skuIds]) : 0,
    discrepancies: skuIds.length ? await count('SELECT count(*)::int AS n FROM inventory_discrepancies WHERE sku_id = ANY($1::uuid[])', [skuIds]) : 0,
    customerAccountRequests: requestIds.length,
    buyerAuthorizations: buyerAuthIds.length,
    notifications: internalUserIds.length || companyIds.length
      ? await count('SELECT count(*)::int AS n FROM notifications WHERE (recipient_type = $1 AND recipient_id = ANY($2::uuid[])) OR (recipient_type = $3 AND recipient_id = ANY($4::uuid[]))', ['internal', internalUserIds, 'customer', companyIds])
      : 0,
  };
  const transactionDependencies = ['orders', 'receipts', 'settlements', 'refundRequests', 'refundExecutions', 'feeApprovals', 'reversals', 'dispatches', 'documents', 'deliveryEvidence', 'afterSalesCases', 'inventoryCorrections'].reduce((n, key) => n + dependencies[key], 0);

  // Non-kit baseline (must stay identical through uninstall/retire).
  const nonKit = {
    products: await count('SELECT count(*)::int AS n FROM products WHERE brand_id <> $1', [BRAND.id]),
    internalUsers: await count("SELECT count(*)::int AS n FROM internal_users WHERE email NOT LIKE 'tk2-%@testkit.invalid'"),
    customerCompanies: await count("SELECT count(*)::int AS n FROM customer_companies WHERE short_name NOT LIKE 'TK2 %'"),
    orders: await count('SELECT count(*)::int AS n FROM orders WHERE company_id NOT IN (SELECT id FROM customer_companies WHERE short_name LIKE \'TK2 %\')'),
    auditLogs: await count('SELECT count(*)::int AS n FROM audit_logs'),
  };

  return {
    markers,
    state: stateInfo.state,
    credentials: stateInfo.credentials,
    paths: stateInfo.paths,
    internalUserIds,
    companyRows,
    companyIds,
    customerUserIds,
    products,
    productIds,
    skus,
    skuIds,
    images,
    orderIds,
    tierIds,
    promotionIds,
    warehouseIds,
    seriesIds,
    tagIds,
    exceptionIds,
    buyerAuthIds,
    requestIds,
    brandExists,
    dependencies,
    transactionDependencies,
    nonKit,
    physicalDeleteAllowed: transactionDependencies === 0 && orderIds.length === 0,
  };
}

// ---------------------------------------------------------------------------
// Preview
// ---------------------------------------------------------------------------
export async function previewKit(target, guards, args, report = createReporter(args)) {
  report.step('Test Kit v2 · preview (read-only, no changes, no secrets printed)');
  report.info(`target: ${target.baseUrl} · project ${target.project} · db ${target.dbName} · pg 127.0.0.1:${target.pgPort}`);
  report.info(`env file: ${target.envFile} (0600)`);
  report.info(`guards: ownership=${guards.ownership} · productionBlocked=${guards.productionBlocked} · writeAllowed=${guards.writeAllowed}`);
  for (const note of guards.notes) report.info(`guard note: ${note}`);
  for (const reason of guards.reasons) report.warn(`guard block: ${reason}`);
  if (guards.blocked) report.warn('INSTALL / UNINSTALL / RETIRE ARE BLOCKED for this target (production or ownership guard).');
  const http = await probeHttp(target);
  report.info(`http: health=${http.health?.status ?? 'unreachable'} ready=${http.ready?.body?.status ?? 'unreachable'} anonymous session=${http.anonymousSession ?? '?'} web=${http.web?.status ?? '?'}`);
  for (const error of http.errors) report.warn(`http probe: ${error}`);
  let scope = null;
  try {
    const db = await openDb(target);
    try {
      const schema = await verifySchema(db, target);
      report.info(`schema: ${schema.ok ? 'compatible' : 'INCOMPATIBLE'} · migrations=${schema.migrationCount} (${schema.migrations[0] || '?'} … ${schema.migrations[schema.migrations.length - 1] || '?'}) · schema_version=${schema.schemaVersion}`);
      for (const issue of schema.issues) report.warn(`schema: ${issue}`);
      scope = await collectScope(db, target);
    } finally {
      await db.close();
    }
  } catch (error) {
    report.warn(`database inspection failed: ${error.message}`);
  }
  if (scope) {
    const installed = scope.products.length > 0 || scope.internalUserIds.length > 0 || scope.companyIds.length > 0;
    report.step('Current kit ownership');
    report.info(`state file: ${scope.state ? `status=${scope.state.status} batch=${scope.state.batchId} install=${scope.state.installId}` : 'none'} · credentials: ${scope.credentials ? 'present (0600, not shown)' : 'none'}`);
    report.info(`audit markers: ${scope.markers.length ? scope.markers.map(m => `${m.action}@${new Date(m.created_at).toISOString().slice(0, 19)}`).join(', ') : 'none'}`);
    report.info(`kit entities: internal users=${scope.internalUserIds.length} · customer companies=${scope.companyIds.length} · customer users=${scope.customerUserIds.length} · products=${scope.products.length} · images=${scope.images.length} · SKUs=${scope.skus.length} · orders=${scope.orderIds.length}`);
    report.info(`non-kit data (never touched): products=${scope.nonKit.products} · internal users=${scope.nonKit.internalUsers} · customer companies=${scope.nonKit.customerCompanies} · orders=${scope.nonKit.orders} · audit rows=${scope.nonKit.auditLogs}`);
    report.step('Planned actions for --install');
    if (!installed) {
      report.info('no kit batch present → create accounts (real TOTP), customers, 10 products/71 images, pricing, scenarios (unless --base-only)');
    } else if (scope.state?.status === 'installed') {
      report.info('kit batch already installed → idempotent reconcile/verify only (no duplicate rows; existing credentials reused)');
    } else if (scope.state?.status === 'retired') {
      report.info('retired batch present → --install will be refused (retired data preserved; use a fresh isolated stack)');
    } else if (scope.state?.status === 'uninstalled') {
      report.info('previous batch uninstalled → a new batch will be created with fresh random credentials');
    } else {
      report.info('existing kit data/marker without local state → --install will be refused (ownership protection)');
    }
    report.step('Impact of --uninstall (physical cleanup)');
    report.info(`business dependencies: orders=${scope.dependencies.orders} receipts=${scope.dependencies.receipts} settlements=${scope.dependencies.settlements} refunds=${scope.dependencies.refundExecutions} reversals=${scope.dependencies.reversals} dispatches=${scope.dependencies.dispatches} documents=${scope.dependencies.documents} POD=${scope.dependencies.deliveryEvidence} after-sales=${scope.dependencies.afterSalesCases} corrections=${scope.dependencies.inventoryCorrections}`);
    if (scope.physicalDeleteAllowed) {
      report.info('NO business transactions → --uninstall may physically remove kit-owned rows (never tables/volumes/audit/non-kit data).');
    } else {
      report.warn('business transactions exist → --uninstall will REFUSE physical deletion; use --retire (safe deactivation/archive).');
    }
    report.step('Impact of --retire (safe deactivation/archive)');
    report.info(`suspend ${scope.internalUserIds.length} internal users + revoke their sessions; suspend ${scope.companyIds.length} customer companies / ${scope.customerUserIds.length} accounts; unpublish ${scope.products.filter(p => p.published).length}/${scope.products.length} products; disable ${scope.promotionIds.length} promotions; revoke ${scope.exceptionIds.length} floor exception(s); keep all ${scope.orderIds.length} orders + finance/fulfilment/after-sales/audit rows.`);
    report.info('audit rows are never deleted; retire/uninstall append TESTKIT_V2_* audit markers.');
  }
  report.ok('preview complete (no writes were made)');
  return { scope: scope ? { ...scope, credentials: undefined, state: scope.state ? { status: scope.state.status, batchId: scope.state.batchId, installId: scope.state.installId } : null } : null, guards, http };
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------
export async function statusKit(target, guards, args, report = createReporter(args)) {
  const quiet = args.json === true;
  const rstep = (...a) => { if (!quiet) report.step(...a); };
  const rinfo = (...a) => { if (!quiet) report.info(...a); };
  const rwarn = (...a) => { if (!quiet) report.warn(...a); };
  rstep('Test Kit v2 · status (read-only, no secrets printed)');
  rinfo(`target: ${target.baseUrl} · project ${target.project} · db ${target.dbName}`);
  if (guards.blocked) report.warn(`guards: ${guards.reasons.join('; ')}`);
  const http = await probeHttp(target);
  const db = await openDb(target);
  try {
    const schema = await verifySchema(db, target);
    const scope = await collectScope(db, target);
    const state = scope.state;
    const manifest = await readManifest();
    const manifestImages = manifest.products.flatMap(p => p.images.map(img => ({ productCode: p.code, ...img })));
    const dbByHash = new Map(scope.images.map(i => [i.sha256, i]));
    const matched = manifestImages.filter(m => dbByHash.has(m.sha256)).length;
    const mediaCheck = await mediaFileCounts(target, scope.images);
    const status = {
      kitVersion: KIT_VERSION,
      target: { project: target.project, baseUrl: target.baseUrl, db: target.dbName, pgPort: target.pgPort },
      guards: { ownership: guards.ownership, blocked: guards.blocked, reasons: guards.reasons },
      http: { health: http.health?.status ?? null, ready: http.ready?.body?.status ?? null, anonymousSession: http.anonymousSession },
      schema: { ok: schema.ok, migrations: schema.migrationCount, schemaVersion: schema.schemaVersion, issues: schema.issues },
      install: state
        ? { batchId: state.batchId, installId: state.installId, status: state.status, createdAt: state.createdAt, installedAt: state.installedAt || null, retiredAt: state.retiredAt || null, uninstalledAt: state.uninstalledAt || null }
        : null,
      credentialsFile: scope.paths.credentials,
      credentialsPresent: Boolean(scope.credentials),
      loginGuide: scope.paths.guide,
      counts: {
        internalAccounts: scope.internalUserIds.length,
        internalMfaEnrolled: scope.internalUserIds.length ? Number((await db.one("SELECT count(*)::int AS n FROM mfa_enrollments WHERE user_type='internal' AND status='ACTIVE' AND internal_user_id = ANY($1::uuid[])", [scope.internalUserIds])).n) : 0,
        customerCompanies: scope.companyIds.length,
        customerAccounts: scope.customerUserIds.length,
        customerAccountsSuspended: scope.customerUserIds.length ? Number((await db.one("SELECT count(*)::int AS n FROM customer_users WHERE status='suspended' AND id = ANY($1::uuid[])", [scope.customerUserIds])).n) : 0,
        products: scope.products.length,
        publishedProducts: scope.products.filter(p => p.published).length,
        images: scope.images.length,
        imagesMatchedManifest: matched,
        skus: scope.skus.length,
        orders: scope.orderIds.length,
        ordersByStatus: Object.fromEntries(Object.entries(scope.ordersByStatus || {})),
        finance: scope.dependencies.receipts || 0,
        settlements: scope.dependencies.settlements || 0,
        refunds: scope.dependencies.refundExecutions || 0,
        reversals: scope.dependencies.reversals || 0,
        dispatches: scope.dependencies.dispatches || 0,
        afterSalesCases: scope.dependencies.afterSalesCases,
        corrections: scope.dependencies.inventoryCorrections,
        freezes: scope.dependencies.inventoryFreezes,
        discrepancies: scope.dependencies.discrepancies,
        notifications: scope.dependencies.notifications,
      },
      inventorySnapshot: scope.inventory || null,
      mediaFiles: mediaCheck,
      physicalDeleteAllowed: scope.physicalDeleteAllowed,
      nonKit: scope.nonKit,
      orderRows: scope.orderRows || [],
    };
    // Recompute status distribution + inventory snapshot for a richer status view.
    status.counts.ordersByStatus = Object.fromEntries(
      (await db.many("SELECT status, count(*)::int AS n FROM orders WHERE company_id = ANY($1::uuid[]) GROUP BY status ORDER BY status", [scope.companyIds])).map(r => [r.status, r.n])
    );
    status.orderRows = await db.many(
      "SELECT order_no, status, financial_state, fulfillment_state FROM orders WHERE company_id = ANY($1::uuid[]) ORDER BY created_at",
      [scope.companyIds]
    );
    status.inventorySnapshot = await db.many(
      `SELECT p.product_code, s.sku_code, w.code AS warehouse_code, b.on_hand, b.reserved, b.unsellable, s.floor_price_cents, s.base_price_cents, s.sellable_status
         FROM inventory_balances b JOIN product_skus s ON s.id = b.sku_id JOIN products p ON p.id = s.product_id JOIN warehouses w ON w.id = b.warehouse_id
        WHERE p.brand_id = $1 ORDER BY p.product_code, s.sku_code, w.code`,
      [BRAND.id]
    );
    if (args.json) {
      console.log(JSON.stringify(status, null, 2));
      return status;
    }
    if (!state) {
      rwarn('no Test Kit install state for this target (read-only inspection only).');
    } else {
      report.ok(`batch ${state.batchId} · install ${state.installId} · status=${state.status}`);
    }
    report.ok(`schema: ${schema.migrationCount} migrations · schema_version=${schema.schemaVersion} · http ready=${http.ready?.body?.status ?? '?'}`);
    report.ok(`accounts: internal=${status.counts.internalAccounts} (MFA ACTIVE=${status.counts.internalMfaEnrolled}) · customer companies=${status.counts.customerCompanies} · customer accounts=${status.counts.customerAccounts} (suspended=${status.counts.customerAccountsSuspended})`);
    report.ok(`catalogue: products=${status.counts.products} (published=${status.counts.publishedProducts}) · images=${status.counts.images}/${manifestImages.length} (manifest SHA match=${status.counts.imagesMatchedManifest}) · SKUs=${status.counts.skus}`);
    if (status.mediaFiles) report.info(`media volume files: ${status.mediaFiles.ok ? `present (kit images found=${status.mediaFiles.kitFound}, volume files=${status.mediaFiles.volumeFiles})` : `check unavailable (${status.mediaFiles.error})`}`);
    report.ok(`transactions: orders=${status.counts.orders} (${j(status.counts.ordersByStatus)}) · settlements=${status.counts.settlements} · refunds=${status.counts.refunds} · reversals=${status.counts.reversals} · dispatches=${status.counts.dispatches} · after-sales=${status.counts.afterSalesCases} · corrections=${status.counts.corrections}`);
    report.ok(`inventory: freezes=${status.counts.freezes} · discrepancies=${status.counts.discrepancies} · notifications=${status.counts.notifications}`);
    report.ok(`uninstall: ${scope.physicalDeleteAllowed ? 'physical delete allowed (no business transactions)' : 'physical delete refused (business transactions present) → use --retire'}`);
    rinfo(`credentials: ${scope.paths.credentials} (${scope.credentials ? 'present 0600, not printed' : 'absent'})`);
    rinfo(`login guide: ${scope.paths.guide}`);
    rinfo(`non-kit data: products=${scope.nonKit.products} internal users=${scope.nonKit.internalUsers} companies=${scope.nonKit.customerCompanies} orders=${scope.nonKit.orders}`);
    return status;
  } finally {
    await db.close();
  }
}

async function mediaFileCounts(target, images) {
  const keys = images.map(i => i.storage_key);
  if (!keys.length) return { ok: true, kitFound: 0, volumeFiles: 0 };
  try {
    const res = await composeExec(target, 'api', ['sh', '-c', 'ls -1 /app/media 2>/dev/null | wc -l; for k in ' + keys.map(k => `'${k.replace(/'/g, '')}'`).join(' ') + '; do [ -f "/app/media/$k" ] && echo "FOUND $k"; done'], { timeoutMs: 60000 });
    const lines = (res.stdout || '').trim().split('\n');
    const volumeFiles = Number(lines[0] || 0);
    const kitFound = lines.filter(l => l.startsWith('FOUND ')).length;
    return { ok: kitFound === keys.length, kitFound, volumeFiles };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

// ---------------------------------------------------------------------------
// Verify (real TOTP logins, media fetches, quotes, DB invariants)
// ---------------------------------------------------------------------------
export async function verifyKit(target, guards, args, report = createReporter(args)) {
  if (guards.blocked) {
    const { assertWritable } = await import('./core.mjs');
    assertWritable(guards);
  }
  report.step('Test Kit v2 · verify (real logins, media, catalogue, pricing, scenarios, audit)');
  const checks = [];
  const check = (id, label, ok, detail = '') => {
    checks.push({ id, label, ok: Boolean(ok), detail });
    if (ok) report.ok(`${id}: ${label}${detail ? ` — ${detail}` : ''}`);
    else report.fail(`${id}: ${label}${detail ? ` — ${detail}` : ''}`);
  };
  const db = await openDb(target);
  let scope = null;
  let state;
  let creds;
  try {
    const schema = await verifySchema(db, target);
    check('schema', `migrations applied (001–${String(schema.migrationCount).padStart(3, '0')}), checksums match, schema_version=${schema.schemaVersion}`, schema.ok, `${schema.migrationCount} migrations · ${schema.schemaVersion}`);
    scope = await collectScope(db, target);
    state = scope.state;
    creds = scope.credentials;
    if (!state || !creds) throw new Error('No Test Kit state/credentials found for this target; run --install first.');
    check('state', 'install state + 0600 credentials present', state.status === 'installed', `batch ${state.batchId} · status=${state.status}`);
    const http = await probeHttp(target);
    check('http', 'API health/ready + anonymous session rejected + web reachable', http.health?.status === 'ok' && http.ready?.body?.status === 'ready' && http.anonymousSession === 401 && http.web?.status === 200, `health=${http.health?.status} ready=${http.ready?.body?.status} anon=${http.anonymousSession} web=${http.web?.status}`);

    // Separate DB connection for concurrent TOTP logins (owner pool not needed; use http only).
    report.info('logging in all internal accounts through the real password + TOTP flow (replay-safe scheduler; may wait for the next 30s step)...');
    const loginResults = await Promise.all(
      INTERNAL_ACCOUNTS.map(async def => {
        const saved = creds.internal?.[def.key];
        if (!saved?.totpSecret || !saved?.password) return { key: def.key, ok: false, error: 'missing credentials' };
        const email = saved.email || state.accounts?.[def.key]?.email;
        if (!email) return { key: def.key, ok: false, error: 'missing account email' };
        const clock = new TotpClock(saved.totpSecret, saved.totpLastStep ?? null);
        const session = new Session(target.baseUrl, `verify:${def.key}`);
        try {
          const login = await session.loginInternal(clock, email, saved.password);
          saved.email = email;
          saved.totpLastStep = clock.lastUsedStep;
          const roles = login.user.roles || [];
          const permissions = login.user.permissions || [];
          const expectedRoles = [...(state.accounts[def.key]?.roles || def.roles)].sort();
          const directOk = (def.directPermissions || []).every(p => permissions.includes(p));
          const sessionRes = await session.get('/api/auth/session');
          const mfa = sessionRes.body?.mfa;
          return {
            key: def.key,
            ok: Boolean(login.user) && JSON.stringify([...roles].sort()) === JSON.stringify(expectedRoles) && directOk && mfa?.state === 'verified',
            roles,
            permissionCount: permissions.length,
            detail: `roles=[${roles.join(',')}] perms=${permissions.length} mfa=${mfa?.state}`,
          };
        } catch (error) {
          return { key: def.key, ok: false, error: error.code || error.message };
        }
      })
    );
    for (const res of loginResults) {
      check(`login.${res.key}`, `real TOTP login + role/permission match (${res.key})`, res.ok, res.detail || res.error);
    }
    await persistVerifyCreds(target, state, creds);

    // Negative: a wrong TOTP code must never bypass the challenge.
    try {
      const auditor = creds.internal.auditor;
      const auditorEmail = auditor.email || state.accounts.auditor.email;
      const neg = new Session(target.baseUrl, 'verify:negative');
      const login = await neg.passwordLogin(auditorEmail, auditor.password);
      if (login.mfa?.state !== 'verify_required') {
        check('mfa.negative', 'wrong TOTP rejected (no bypass)', false, `unexpected login state ${j(login.mfa?.state)}`);
      } else {
        const wrong = await neg.post('/api/auth/mfa/verify', { code: '000000' });
        check('mfa.negative', 'wrong TOTP rejected (no bypass)', wrong.status === 401 || wrong.status === 400 || wrong.status === 403, `verify wrong code -> HTTP ${wrong.status}`);
      }
    } catch (error) {
      // A 401/400 thrown as ApiError is the expected rejection.
      check('mfa.negative', 'wrong TOTP rejected (no bypass)', error instanceof ApiError && [400, 401, 403].includes(error.status), `verify wrong code -> HTTP ${error.status ?? '?'}`);
    }

    // Customer logins + catalogue visibility + media.
    const salesA = creds.internal.sales_a;
    // Admin session for media reads of draft products as well.
    const adminClock = new TotpClock(creds.internal.admin.totpSecret, creds.internal.admin.totpLastStep ?? null);
    const adminSession = new Session(target.baseUrl, 'verify:admin-media');
    await adminSession.loginInternal(adminClock, creds.internal.admin.email || state.accounts.admin.email, creds.internal.admin.password);
    creds.internal.admin.totpLastStep = adminClock.lastUsedStep;
    await persistVerifyCreds(target, state, creds);

    // 1) Customer A login and catalogue (published test-brand products only).
    const custA = creds.customers['cust_a.a1'];
    const custASession = new Session(target.baseUrl, 'verify:cust_a.a1');
    const custALogin = await custASession.passwordLogin(custA.username, custA.password);
    check('customer.login', 'Customer A real login', Boolean(custALogin.user), custA.username);
    const cat = await custASession.get('/api/catalog/products');
    const products = cat.body?.products || [];
    const kitPublished = scope.products.filter(p => p.published).length;
    const brandIds = new Set(products.map(p => p.brandId));
    const outOfStock = products.find(p => p.productCode === 'TK2-EXPAND-04');
    const draftVisible = products.some(p => ['TK2-COOLER-09', 'TK2-KIDS-10'].includes(p.productCode));
    check('catalogue.visibility', `customer sees ${kitPublished} published test-brand products; drafts hidden; brand isolated`, products.length === kitPublished && brandIds.size === 1 && brandIds.has(BRAND.id) && !draftVisible, `visible=${products.length} brands=[${[...brandIds].join(',')}]`);
    check('catalogue.out_of_stock', 'out-of-stock product listed with zero available stock', Boolean(outOfStock) && (outOfStock.skus || []).every(s => s.available === 0), outOfStock ? `${outOfStock.productCode} skus=${outOfStock.skus.length}` : 'missing');
    // Product detail: images + colour binding + gallery fetch for the hero product.
    const hero = products.find(p => p.productCode === 'TK2-URBAN-01');
    let heroOk = false;
    let heroDetail = 'missing';
    if (hero) {
      const detail = await custASession.get(`/api/catalog/products/${hero.id}`);
      const p = detail.body.product;
      const images = p.images || [];
      const skus = p.skus || [];
      const primary = images.filter(i => i.isPrimary);
      const allActiveSkusBound = skus.filter(s => (s.sellableStatus || 'active') === 'active').every(s => s.imageId && images.some(i => i.id === s.imageId));
      const fetched = [];
      for (const img of images) {
        const res = await custASession.request('GET', `/api/media/${img.id}`, { allowError: true });
        fetched.push({ id: img.id, status: res.status, mime: res.mime, bytes: res.buffer.length, sha: (await import('./core.mjs')).sha256Hex(res.buffer) });
      }
      const allFetched = fetched.every(f => f.status === 200 && f.mime.startsWith('image/jpeg') && f.bytes > 50000);
      heroOk = images.length === 8 && primary.length === 1 && skus.length === 3 && allActiveSkusBound && allFetched;
      heroDetail = `images=${images.length} primary=${primary.length} skus=${skus.length} bound=${allActiveSkusBound} fetched=${fetched.filter(f => f.status === 200).length}/${images.length}`;
    }
    check('catalogue.hero', 'hero product has 8 images (6 angles + 2 colour fronts), 1 primary, 3 colour-bound SKUs, all images served', heroOk, heroDetail);

    // 2) Every manifest image: present in DB, hash-matched, stored 1200×1200, and served over authenticated /api/media.
    const manifest = await readManifest();
    const manifestImgs = manifest.products.flatMap(p => p.images.map(img => ({ productCode: p.code, ...img })));
    const dbBySha = new Map(scope.images.map(i => [i.sha256, i]));
    let hashMatched = 0;
    let dimsOk = 0;
    let served = 0;
    const failures = [];
    for (const m of manifestImgs) {
      const row = dbBySha.get(m.sha256);
      if (!row) {
        failures.push(`${m.productCode}/${m.file}: not in DB`);
        continue;
      }
      hashMatched += 1;
      if (row.width_px === 1200 && row.height_px === 1200) dimsOk += 1;
      try {
        const res = await adminSession.request('GET', `/api/media/${row.id}`, { allowError: true });
        if (res.status === 200 && res.mime.startsWith('image/jpeg') && res.buffer.length === m.bytes) served += 1;
        else failures.push(`${m.productCode}/${m.file}: media ${res.status} ${res.buffer.length}B`);
      } catch (error) {
        failures.push(`${m.productCode}/${m.file}: ${error.message}`);
      }
    }
    check('images.manifest', `all ${manifestImgs.length} manifest images exist, SHA-256 matches, 1200×1200 JPEG`, hashMatched === manifestImgs.length && dimsOk === manifestImgs.length, `${hashMatched}/${manifestImgs.length} hash · ${dimsOk} dims`);
    check('images.served', `all ${manifestImgs.length} images served by authenticated /api/media`, served === manifestImgs.length, `${served}/${manifestImgs.length} served${failures.length ? ` · first: ${failures[0]}` : ''}`);
    const anonMedia = await fetch(`${target.baseUrl}/api/media/${scope.images[0]?.id || randomUUID()}`);
    check('images.auth', '/api/media rejects anonymous access (401)', anonMedia.status === 401, `anonymous media -> HTTP ${anonMedia.status}`);
    const productCounts = {
      products: scope.products.length,
      published: scope.products.filter(p => p.published).length,
      draft: scope.products.filter(p => !p.published).length,
      images: scope.images.length,
      skus: scope.skus.length,
    };
    check('catalogue.counts', '10 products (8 published + 2 drafts) · ≥50 images · 21 SKUs', productCounts.products >= 10 && productCounts.published === 8 && productCounts.draft === 2 && productCounts.images >= 50 && productCounts.skus === 21, `${productCounts.products} products · ${productCounts.published} published · ${productCounts.images} images · ${productCounts.skus} SKUs`);
    // Draft products remain unpublished & colour binds exist for drafts.
    const draftRows = await db.many("SELECT p.product_code, p.published, count(i.id)::int AS images FROM products p LEFT JOIN product_images i ON i.product_id = p.id AND i.removed_at IS NULL WHERE p.brand_id = $1 AND p.product_code IN ('TK2-COOLER-09','TK2-KIDS-10') GROUP BY p.product_code, p.published ORDER BY p.product_code", [BRAND.id]);
    check('catalogue.drafts', '2 unpublished drafts with bound images (draft-ready + abnormal discontinued SKU)', draftRows.length === 2 && draftRows.every(r => r.published === false && r.images === 7), draftRows.map(r => `${r.product_code}:${r.images}img,published=${r.published}`).join(' · '));

    // 3) Accounts and customers.
    check('accounts.internal', '13 internal accounts, all MFA-enrolled, kit-owned only', scope.internalUserIds.length === 13 && loginResults.every(r => r.ok), `internal=${scope.internalUserIds.length}`);
    const companyStatuses = Object.fromEntries(scope.companyRows.map(c => [c.customer_code, c.status]));
    const suspended = scope.companyRows.filter(c => c.status === 'suspended').length;
    check('accounts.customers', '5 customer companies (A 3 accounts, B 1, C 1, D 1 suspended, E 2 from approved onboarding requests) = 8 accounts', scope.companyRows.length === 5 && suspended === 1 && scope.customerUserIds.length === 8, `companies=${scope.companyRows.length} users=${scope.customerUserIds.length} suspended=${suspended}`);
    // Suspended customer D login must be rejected.
    try {
      const d = creds.customers['cust_d.d1'];
      const neg = new Session(target.baseUrl, 'verify:cust_d');
      let rejected = false;
      try {
        const login = await neg.passwordLogin(d.username, d.password);
        rejected = !login.user;
      } catch (error) {
        rejected = error instanceof ApiError && [401, 403].includes(error.status);
      }
      check('accounts.suspended', 'suspended customer D cannot sign in', rejected, rejected ? 'login rejected' : 'login unexpectedly succeeded');
    } catch (error) {
      check('accounts.suspended', 'suspended customer D cannot sign in', false, error.message);
    }
    // Buyer authorisations: 3 grants; a3 not authorised.
    const authRows = await db.many("SELECT b.customer_user_id, cu.username FROM buyer_confirmation_authorizations b JOIN customer_users cu ON cu.id = b.customer_user_id JOIN customer_companies c ON c.id = b.company_id WHERE c.short_name LIKE 'TK2 %' AND b.status = 'active' AND b.revoked_at IS NULL ORDER BY cu.username");
    const a3 = creds.customers['cust_a.a3']?.username || '';
    check('buyer.confirmation', 'multi-buyer confirmation accounts: 4 active grants (Customer A a1+a2, B b1, C c1); a3 intentionally unauthorised', authRows.length === 4 && !authRows.some(r => r.username === a3), `granted=[${authRows.map(r => r.username).join(',')}]`);

    // 4) Pricing: BELOW_FLOOR allowed vs blocked, tier & promotion outcomes.
    const biz = creds.internal.bizadmin;
    const bizClock = new TotpClock(biz.totpSecret, biz.totpLastStep ?? null);
    const bizSession = new Session(target.baseUrl, 'verify:bizadmin');
    await bizSession.loginInternal(bizClock, biz.email || state.accounts.bizadmin.email, biz.password);
    creds.internal.bizadmin.totpLastStep = bizClock.lastUsedStep;
    await persistVerifyCreds(target, state, creds);
    const skuId = (productKey, colorKey) => state.catalog.products[productKey].skuIds[colorKey];
    const quote = async (companyKey, productKey, colorKey) => {
      const companyId = state.customers[companyKey].companyId;
      const res = await bizSession.get(`/api/admin/pricing/quote?companyId=${companyId}&skuIds=${skuId(productKey, colorKey)}`);
      return res.body.quotes[0].quote;
    };
    const qA = await quote('cust_a', 'sling07', 'signal');
    const qB = await quote('cust_b', 'sling07', 'signal');
    const qC = await quote('cust_c', 'sling07', 'signal');
    const qDuffel = await quote('cust_a', 'duffel06', 'olive');
    const qUrban = await quote('cust_a', 'urban01', 'obsidian');
    check('pricing.below_floor', 'BELOW_FLOOR: Customer A sling $26.00 allowed via scoped exception; Customer B/C blocked', qA.status === 'ok' && qA.matchedExceptionId === state.pricing.exception?.id && qB.status === 'blocked' && (qB.blockers || []).some(b => b.code === 'below_floor_price') && qC.status === 'blocked', `A=${qA.status}:${qA.unitPriceCents}(exc=${Boolean(qA.matchedExceptionId)}) B=${qB.status}[${(qB.blockers || []).map(b => b.code).join(',')}] C=${qC.status}`);
    check('pricing.tier_promo', 'tier 8% (Urban $49.00→$45.08) and 15% promotion (Duffel $78.00→$66.30) apply in engine quotes', qUrban.unitPriceCents === 4508 && qUrban.priceSource === 'tier' && qDuffel.unitPriceCents === 6630 && qDuffel.priceSource === 'promotion', `urban=${qUrban.unitPriceCents}(${qUrban.priceSource}) duffel=${qDuffel.unitPriceCents}(${qDuffel.priceSource})`);

    // 5) Scenario invariants from DB.
    const orderStates = await db.many("SELECT order_no, status, financial_state, fulfillment_state FROM orders WHERE company_id = ANY($1::uuid[]) ORDER BY created_at", [scope.companyIds]);
    const o1 = state.scenarios.orders?.o1;
    const o2 = state.scenarios.orders?.o2;
    const o3 = state.scenarios.orders?.o3;
    const o4 = state.scenarios.orders?.o4;
    const o6 = state.scenarios.orders?.o6;
    const o7 = state.scenarios.orders?.o7;
    const rowOf = (rec) => orderStates.find(r => r.order_no === rec?.orderNo || r.order_no === rec?.orderId);
    const o1Row = rowOf(o1);
    const o3Row = rowOf(o3);
    check('scenario.o1', 'order 1: receipts $600+$513.80 → settled $1,113.80 (tier 8% + promo 15%) → PI/packing/2-warehouse dispatch (East+West)/POD → COMPLETED', o1Row?.status === 'COMPLETED' && o1Row?.financial_state === 'SETTLED' && (o1?.dispatches?.length === 2), o1Row ? `${o1Row.order_no} ${o1Row.status}/${o1Row.financial_state}/${o1Row.fulfillment_state}` : 'missing');
    check('scenario.o2', 'order 2: overpayment $644.80 on $634.80 goods (tier 8%) → OVERPAID_PENDING_REFUND → refund approved+executed → SETTLED', o2?.finance?.overpaymentRefund?.amountCents === 1000 && o2?.finance?.finalFinancialState === 'SETTLED' && rowOf(o2)?.financial_state === 'SETTLED', `refund=${o2?.finance?.overpaymentRefund?.refundId ? 'executed' : 'missing'} final=${o2?.finance?.finalFinancialState}`);
    check('scenario.o3', 'order 3: PRICE_CHANGE approval ($115×10 vs $109.65 tier reference) → fee $6 → settled $1,150 → 2-warehouse dispatch (East+West)/POD → COMPLETED', o3?.priceApproval?.status === 'APPROVED' && o3Row?.status === 'COMPLETED' && o3Row?.financial_state === 'SETTLED' && o3?.dispatches?.length === 2, o3Row ? `${o3Row.order_no} ${o3Row.status}/${o3Row.financial_state} approval=${o3?.priceApproval?.status}` : 'missing');
    const asCase = state.scenarios.afterSales || {};
    check('scenario.after_sales', 'after-sales case COMPLETED + AFTER_SALES_RETURN correction approved & executed (+2 on-hand)', asCase.completed?.status === 'COMPLETED' && Boolean(asCase.correctionExecuted?.executedAt), `case=${asCase.completed?.status} correction=${asCase.correctionExecuted?.executedAt ? 'executed' : 'missing'}`);
    check('scenario.o4', 'order 4: receipt reversed (original retained) → UNPAID; stock count 3 vs reserved 10 → ACTIVE freeze + OPEN discrepancy; West graphite 6→5 → OPEN discrepancy without freeze', o4?.finance?.finalFinancialState === 'UNPAID' && o4?.finance?.receipt?.status === 'REVERSED' && o4?.discrepancy?.freezeRequired === true && Boolean(o4?.discrepancyNoFreeze?.id) && o4?.discrepancyNoFreeze?.freezeRequired === false, `financial=${o4?.finance?.finalFinancialState} receipt=${o4?.finance?.receipt?.status} freeze=${o4?.discrepancy?.freezeId ? 'active' : 'missing'} noFreezeDisc=${o4?.discrepancyNoFreeze?.id ? 'open' : 'missing'}`);
    check('scenario.o6', 'order 6: multi-warehouse reservation + freeze drill ACTIVE → discrepancy DISMISSED (note) → freeze RELEASED; order confirmed/UNPAID awaiting payment', o6?.freezeDrill?.released === true && o6?.freezeDrill?.discrepancyStatus === 'DISMISSED' && rowOf(o6)?.status === 'CONFIRMED', `freeze=${o6?.freezeDrill?.freezeStatus} discrepancy=${o6?.freezeDrill?.discrepancyStatus}`);
    check('scenario.o7', 'order 7: submitted order awaiting quote/plan (PENDING_CONFIRMATION)', rowOf(o7)?.status === 'PENDING_CONFIRMATION', rowOf(o7) ? `${rowOf(o7).order_no} ${rowOf(o7).status}` : 'missing');
    const cartItems = await db.many("SELECT ci.quantity, s.sku_code FROM cart_items ci JOIN company_carts cc ON cc.company_id = ci.company_id JOIN product_skus s ON s.id = ci.sku_id WHERE cc.company_id = $1 ORDER BY s.sku_code", [state.customers.cust_a.companyId]);
    check('scenario.cart', 'Customer A shared cart left with 3 interactive lines', cartItems.length === 3, cartItems.map(c => `${c.sku_code}×${c.quantity}`).join(', '));
    const freezeRows = await db.many("SELECT f.status, count(*)::int AS n FROM inventory_sku_freezes f JOIN product_skus s ON s.id = f.sku_id JOIN products p ON p.id = s.product_id WHERE p.brand_id = $1 GROUP BY f.status ORDER BY f.status", [BRAND.id]);
    const freezeMap = Object.fromEntries(freezeRows.map(r => [r.status, r.n]));
    const discRows = await db.many("SELECT d.status, count(*)::int AS n FROM inventory_discrepancies d JOIN product_skus s ON s.id = d.sku_id JOIN products p ON p.id = s.product_id WHERE p.brand_id = $1 GROUP BY d.status ORDER BY d.status", [BRAND.id]);
    const discMap = Object.fromEntries(discRows.map(r => [r.status, r.n]));
    check('inventory.state', 'inventory states: 1 ACTIVE freeze + 1 RELEASED freeze; 2 OPEN + 1 DISMISSED discrepancy', freezeMap.ACTIVE === 1 && freezeMap.RELEASED === 1 && discMap.OPEN === 2 && discMap.DISMISSED === 1, `freezes=${j(freezeMap)} discrepancies=${j(discMap)}`);

    // 6) Notifications + audit.
    const notif = state.scenarios.notifications || {};
    // Use the batch createdAt as the window (the worker may deliver notifications before the final INSTALL marker is written).
    const notifSince = state.createdAt || new Date(Date.now() - 7200_000).toISOString();
    const totalNotif = Number((await db.one('SELECT count(*)::int AS n FROM notifications WHERE created_at >= $1::timestamptz', [notifSince])).n);
    const deliveredOutbox = Number((await db.one("SELECT count(*)::int AS n FROM domain_outbox WHERE created_at >= $1::timestamptz AND status = 'delivered'", [notifSince])).n);
    check('notifications', 'outbox worker ran (in-app only, no external send) and notifications were delivered', notif.workerRan === true && totalNotif > 0 && deliveredOutbox > 0, `notifications=${totalNotif} deliveredOutbox=${deliveredOutbox} endpoints=${j(notif.endpoints || {})}`);
    const deadLetters = await db.many("SELECT event_type, count(*)::int AS n FROM domain_outbox WHERE status = 'dead_letter' GROUP BY event_type ORDER BY event_type");
    check('notifications.dead_letters', 'no outbox dead letters (PRICE_FLOOR_CHANGED registered; G-24 fixed in f7c8b5f)', deadLetters.length === 0, deadLetters.length ? deadLetters.map(d => `${d.event_type}×${d.n}`).join(', ') : '0 dead letters');
    const auditRows = Number((await db.one('SELECT count(*)::int AS n FROM audit_logs')).n);
    const markers = await listKitMarkers(db);
    const markerActions = markers.map(m => m.action);
    check('audit', 'append-only audit populated; TESTKIT_V2_* markers present; step-up/refund/reversal/correction audited', auditRows > 100 && ['TESTKIT_V2_INSTALL', 'TESTKIT_V2_INSTALL_VERIFIED', 'TESTKIT_V2_SCENARIOS_SEEDED'].every(a => markerActions.includes(a)) && markers.some(m => m.action === 'TESTKIT_V2_INSTALL_VERIFIED'), `${auditRows} rows · markers=[${[...new Set(markerActions)].join(', ')}]`);
    const installSince = state.createdAt || new Date(Date.now() - 7200_000).toISOString();
    const stepUpCount = Number((await db.one("SELECT count(*)::int AS n FROM step_up_challenges WHERE created_at >= $1::timestamptz AND status = 'CONSUMED'", [installSince])).n);
    const stepUpActions = (await db.many("SELECT purpose, count(*)::int AS n FROM step_up_challenges WHERE created_at >= $1::timestamptz AND status = 'CONSUMED' GROUP BY purpose ORDER BY purpose", [installSince])).map(r => `${r.purpose}×${r.n}`);
    check('step_up', 'high-risk operations consumed real one-time step-up tokens (bound action/target/params)', stepUpCount >= 15, `${stepUpCount} consumed: ${stepUpActions.join(', ')}`);
    const auditActions = await db.many("SELECT action, count(*)::int AS n FROM audit_logs WHERE created_at >= $1::timestamptz GROUP BY action ORDER BY action", [installSince]);
    const auditActionSet = new Set(auditActions.map(a => a.action));
    const requiredAudit = ['UPDATE_FLOOR_PRICE', 'CREATE_FLOOR_PRICE_EXCEPTION', 'FINANCE_SETTLEMENT_EXECUTED', 'FINANCE_REFUND_EXECUTED', 'FINANCE_REVERSAL_EXECUTED', 'INVENTORY_CORRECTION_EXECUTED', 'CUSTOMER_ACCOUNT_APPROVED', 'CREATE_INTERNAL_USER', 'PUBLISH_PRODUCT'];
    const missingAudit = requiredAudit.filter(a => !auditActionSet.has(a));
    check('audit.actions', 'audit covers finance, fulfilment, RBAC/bootstrap, inventory, customer approval, catalogue', missingAudit.length === 0, missingAudit.length ? `missing: ${missingAudit.join(', ')}` : `${auditActionSet.size} distinct actions incl. floor/exception/finance/refund/reversal/correction/customer-approval/bootstrap/publish`);

    // 7) Analytics + non-kit isolation + state/credentials permissions.
    const analytics = state.scenarios.analytics || {};
    const analyticsOk = Object.values(analytics).filter(v => v.ok).length;
    check('analytics', 'business analytics endpoints respond for admin/business_admin/sales scope', analyticsOk >= 2, `${analyticsOk}/${Object.keys(analytics).length} ok · ${Object.entries(analytics).map(([k, v]) => `${k}=${v.ok ? 'ok' : v.error}`).join(', ')}`);
    check('isolation.non_kit', 'no non-kit product/user/company/order was created or modified', scope.nonKit.products === 0 && scope.nonKit.internalUsers === 0 && scope.nonKit.customerCompanies === 0 && scope.nonKit.orders === 0, `products=${scope.nonKit.products} users=${scope.nonKit.internalUsers} companies=${scope.nonKit.customerCompanies} orders=${scope.nonKit.orders} audit=${scope.nonKit.auditLogs}`);
    const st = await import('node:fs/promises').then(fs => fs.stat(scope.paths.credentials));
    check('credentials.0600', 'credentials + login guide are owner-only 0600 files', (st.mode & 0o777) === 0o600, `${(st.mode & 0o777).toString(8)} · ${scope.paths.credentials}`);

    // Final summary + report.
    const failuresList = checks.filter(c => !c.ok);
    const summary = { total: checks.length, passed: checks.length - failuresList.length, failed: failuresList.length, checks, generatedAt: new Date().toISOString(), batchId: state.batchId, installId: state.installId, kitVersion: KIT_VERSION, counts: productCounts, orderStates };
    await ensureStateDir();
    await write0600(scope.paths.report, JSON.stringify(summary, null, 2) + '\n');
    state.lastVerifiedAt = summary.generatedAt;
    if (!state.auditMarkers) state.auditMarkers = {};
    state.auditMarkers.verify = summary.generatedAt;
    await saveStateAndCredentials(target.project, state, creds, null);
    if (state.status === 'installed' && failuresList.length === 0) {
      await writeAuditMarker(db, {
        action: 'TESTKIT_V2_VERIFY_PASSED',
        targetId: state.installId,
        details: { batchId: state.batchId, checks: checks.length, passed: summary.passed, report: scope.paths.report },
      });
    }
    report.step(`Verify result: ${summary.passed}/${summary.total} checks passed, ${summary.failed} failed`);
    if (failuresList.length) {
      for (const f of failuresList) report.fail(`${f.id}: ${f.label} — ${f.detail}`);
      report.info(`report: ${scope.paths.report}`);
      return { ok: false, summary };
    }
    report.ok(`all ${summary.total} checks passed · report: ${scope.paths.report}`);
    return { ok: true, summary };
  } finally {
    await db.close();
  }
}

async function persistVerifyCreds(target, state, creds) {
  state.updatedAt = new Date().toISOString();
  creds.updatedAt = state.updatedAt;
  await saveStateAndCredentials(target.project, state, creds, null);
}

// ---------------------------------------------------------------------------
// Retire (safe deactivation / archive)
// ---------------------------------------------------------------------------
export async function retireKit(target, guards, args, report = createReporter(args)) {
  if (guards.blocked) {
    const { assertWritable } = await import('./core.mjs');
    assertWritable(guards);
  }
  report.step('Test Kit v2 · retire (safe deactivation/archive; no physical deletion of transactions)');
  const db = await openDb(target);
  try {
    const scope = await collectScope(db, target);
    const state = scope.state;
    if (!state) throw new Error('No Test Kit state found for this target; nothing to retire.');
    if (state.status === 'retired') {
      report.ok(`already retired at ${state.retiredAt || 'earlier run'}; no changes made (idempotent)`);
      return { ok: true, idempotent: true };
    }
    if (state.status === 'uninstalled') {
      report.warn('the kit batch was already uninstalled; nothing to retire.');
      return { ok: true, idempotent: true };
    }
    const before = { ...scope.nonKit };
    const transactionCounts = { ...scope.dependencies };
    const now = new Date().toISOString();
    const reason = 'TestKit v2 retire — safe deactivation/archive (synthetic data preserved)';
    const userIds = scope.internalUserIds;
    const companyIds = scope.companyIds;
    const customerIds = scope.customerUserIds;
    const productIds = scope.productIds;
    const promotionIds = scope.promotionIds;
    const exceptionIds = scope.exceptionIds;

    await db.query('BEGIN');
    try {
      // 1) Suspend kit internal users (admin included) and revoke all their sessions.
      if (userIds.length) {
        await db.query(
          "UPDATE internal_users SET status = 'suspended', status_reason = $2, updated_at = now() WHERE id = ANY($1::uuid[]) AND status <> 'suspended'",
          [userIds, reason]
        );
        await db.query(
          "UPDATE auth_sessions SET revoked_at = now(), revoked_reason = 'testkit_retire' WHERE internal_user_id = ANY($1::uuid[]) AND revoked_at IS NULL",
          [userIds]
        );
        await db.query(
          "UPDATE step_up_challenges SET status = 'EXPIRED', consumed_at = COALESCE(consumed_at, now()) WHERE internal_user_id = ANY($1::uuid[]) AND status = 'ACTIVE'",
          [userIds]
        );
      }
      // 2) Suspend kit customer companies + customer users, revoke their sessions.
      if (companyIds.length) {
        await db.query("UPDATE customer_companies SET status = 'suspended', updated_at = now() WHERE id = ANY($1::uuid[])", [companyIds]);
        await db.query("UPDATE customer_users SET status = 'suspended', updated_at = now() WHERE company_id = ANY($1::uuid[])", [companyIds]);
        await db.query(
          "UPDATE auth_sessions SET revoked_at = now(), revoked_reason = 'testkit_retire' WHERE company_id = ANY($1::uuid[]) AND revoked_at IS NULL",
          [companyIds]
        );
      }
      // 3) Unpublish kit products (drafts stay drafts); keep rows + images as archive evidence.
      let unpublished = 0;
      if (productIds.length) {
        const res = await db.query("UPDATE products SET published = false, updated_at = now() WHERE id = ANY($1::uuid[]) AND published = true", [productIds]);
        unpublished = res.rowCount;
      }
      // 4) Disable kit promotions; revoke active floor-price exceptions.
      let promotionsDisabled = 0;
      if (promotionIds.length) {
        const res = await db.query(
          "UPDATE promotions SET status = 'DISABLED', disabled_at = COALESCE(disabled_at, now()), disabled_by_user_id = COALESCE(disabled_by_user_id, $2), updated_at = now() WHERE id = ANY($1::uuid[]) AND status <> 'DISABLED'",
          [promotionIds, state.accounts?.admin?.userId || null]
        );
        promotionsDisabled = res.rowCount;
      }
      let exceptionsRevoked = 0;
      if (exceptionIds.length) {
        const res = await db.query(
          "UPDATE floor_price_exceptions SET status = 'REVOKED', revoked_at = now(), revoked_by_user_id = COALESCE(revoked_by_user_id, $2), revoked_by_label = COALESCE(revoked_by_label, 'testkit-v2-cli'), revoke_reason = $3 WHERE id = ANY($1::uuid[]) AND status = 'ACTIVE'",
          [exceptionIds, state.accounts?.admin?.userId || null, 'TestKit v2 retired: floor exception revoked (synthetic archive)']
        );
        exceptionsRevoked = res.rowCount;
      }
      // 5) Keep brand row but deactivate it so it cannot receive new grants.
      if (scope.brandExists) {
        await db.query('UPDATE brands SET active = false WHERE id = $1', [BRAND.id]);
      }
      await db.query('COMMIT');
      // 6) Audit marker (append-only; never deleted).
      await writeAuditMarker(db, {
        action: 'TESTKIT_V2_RETIRE',
        targetId: state.installId,
        details: {
          kitVersion: KIT_VERSION,
          batchId: state.batchId,
          project: target.project,
          reason,
          preserved: transactionCounts,
          deactivated: {
            internalUsersSuspended: userIds.length,
            customerCompaniesSuspended: companyIds.length,
            customerUsersSuspended: customerIds.length,
            productsUnpublished: unpublished,
            promotionsDisabled,
            exceptionsRevoked,
          },
        },
      });
      const after = await collectScope(db, target);
      // Non-kit data must be untouched; transactions must be preserved.
      const nonKitUnchanged = JSON.stringify({ ...after.nonKit, auditLogs: undefined }) === JSON.stringify({ ...before, auditLogs: undefined });
      const txPreserved = Object.entries(transactionCounts).every(([key, n]) => (after.dependencies[key] ?? 0) === n);
      if (!nonKitUnchanged || !txPreserved) {
        throw new Error(`Retire invariant violated (nonKitUnchanged=${nonKitUnchanged}, txPreserved=${txPreserved}). Inspect the target before proceeding.`);
      }
      state.status = 'retired';
      state.retiredAt = now;
      state.updatedAt = now;
      state.auditMarkers = { ...(state.auditMarkers || {}), retire: now };
      const creds = scope.credentials || {};
      creds.updatedAt = now;
      creds.retiredAt = now;
      await saveStateAndCredentials(target.project, state, creds, null);
      report.ok(`suspended internal users=${userIds.length}, customer companies=${companyIds.length}, customer accounts=${customerIds.length}; revoked their sessions`);
      report.ok(`products unpublished=${unpublished} (drafts remain); promotions disabled=${promotionsDisabled}; floor exceptions revoked=${exceptionsRevoked}`);
      report.ok(`preserved transactions: orders=${after.dependencies.orders} receipts=${after.dependencies.receipts} settlements=${after.dependencies.settlements} refunds=${after.dependencies.refundExecutions} reversals=${after.dependencies.reversals} dispatches=${after.dependencies.dispatches} after-sales=${after.dependencies.afterSalesCases} corrections=${after.dependencies.inventoryCorrections}`);
      report.ok(`non-kit data unchanged (products=${after.nonKit.products}, users=${after.nonKit.internalUsers}, companies=${after.nonKit.customerCompanies}, orders=${after.nonKit.orders})`);
      report.ok(`audit marker TESTKIT_V2_RETIRE appended (audit rows preserved: ${after.nonKit.auditLogs}); state retired; credentials guide kept 0600 (accounts are disabled)`);
      report.info('re-installing on a retired batch is refused; use a fresh isolated stack for a new batch.');
      return { ok: true, state: { status: state.status, batchId: state.batchId, retiredAt: state.retiredAt }, preserved: transactionCounts, deactivated: { internalUsers: userIds.length, companies: companyIds.length, productsUnpublished: unpublished, promotionsDisabled, exceptionsRevoked } };
    } catch (error) {
      await db.query('ROLLBACK').catch(() => {});
      throw error;
    }
  } finally {
    await db.close();
  }
}

// ---------------------------------------------------------------------------
// Uninstall (physical cleanup only when no transactions; otherwise refuse)
// ---------------------------------------------------------------------------
export async function uninstallKit(target, guards, args, report = createReporter(args)) {
  if (guards.blocked) {
    const { assertWritable } = await import('./core.mjs');
    assertWritable(guards);
  }
  report.step('Test Kit v2 · uninstall (impact check → physical cleanup only when transaction-free)');
  const db = await openDb(target);
  try {
    const scope = await collectScope(db, target);
    const state = scope.state;
    if (state?.status === 'uninstalled') {
      report.ok(`already uninstalled at ${state.uninstalledAt || 'earlier run'}; no changes (idempotent)`);
      return { ok: true, idempotent: true };
    }
    if (!state && !scope.markers.some(m => m.action === 'TESTKIT_V2_INSTALL')) {
      report.ok('no Test Kit batch found on this target; nothing to uninstall (non-kit data untouched).');
      return { ok: true, idempotent: true };
    }
    if (!state) throw new Error('Kit data/markers exist but no local state was found; refusing to delete without the batch manifest/credentials.');
    // Impact report (always printed before any deletion).
    report.info(`impact: orders=${scope.dependencies.orders} receipts=${scope.dependencies.receipts} settlements=${scope.dependencies.settlements} refunds=${scope.dependencies.refundExecutions} reversals=${scope.dependencies.reversals} feeApprovals=${scope.dependencies.feeApprovals} dispatches=${scope.dependencies.dispatches} documents=${scope.dependencies.documents} POD=${scope.dependencies.deliveryEvidence} after-sales=${scope.dependencies.afterSalesCases} corrections=${scope.dependencies.inventoryCorrections}`);
    report.info(`kit rows: internal users=${scope.internalUserIds.length} customer companies=${scope.companyIds.length} customer users=${scope.customerUserIds.length} products=${scope.products.length} images=${scope.images.length} SKUs=${scope.skus.length}`);
    report.info(`non-kit data (never touched): products=${scope.nonKit.products} internal users=${scope.nonKit.internalUsers} customer companies=${scope.nonKit.customerCompanies} orders=${scope.nonKit.orders} audit rows=${scope.nonKit.auditLogs}`);
    if (!scope.physicalDeleteAllowed) {
      report.warn('REFUSING physical deletion: this batch has business transactions / associated records (orders/finance/fulfilment/after-sales/corrections).');
      report.warn('Use `--retire` for safe deactivation/archive. Transactions, audit, tables and volumes are preserved.');
      report.info('No rows were deleted; the target is unchanged.');
      return { ok: false, refused: true, reason: 'associated_transactions', dependencies: scope.dependencies, suggested: '--retire' };
    }
    report.info('no associated transactions → physical cleanup of kit-owned rows only (tables, volumes, audit and non-kit data are kept)');
    const before = { ...scope.nonKit };
    const adminId = state.accounts?.admin?.userId || null;
    const ids = {
      userIds: scope.internalUserIds,
      companyIds: scope.companyIds,
      customerUserIds: scope.customerUserIds,
      productIds: scope.productIds,
      skuIds: scope.skuIds,
      imageIds: scope.images.map(i => i.id),
      storageKeys: scope.images.map(i => i.storage_key),
      tierIds: scope.tierIds,
      promotionIds: scope.promotionIds,
      warehouseIds: scope.warehouseIds,
      seriesIds: scope.seriesIds,
      tagIds: scope.tagIds,
      exceptionIds: scope.exceptionIds,
      buyerAuthIds: scope.buyerAuthIds,
      requestIds: scope.requestIds,
    };
    const deleted = {};
    await db.query('BEGIN');
    try {
      const del = async (label, sql, params = []) => {
        const res = await db.query(sql, params);
        deleted[label] = (deleted[label] || 0) + (res.rowCount || 0);
      };
      const companyIds = ids.companyIds;
      const userIds = ids.userIds;

      // 1) Non-transactional leftovers: shared carts, notifications, idempotency and outbox rows.
      if (companyIds.length || ids.buyerAuthIds.length) {
        await del('order_action_idempotency', 'DELETE FROM order_action_idempotency WHERE company_id = ANY($1::uuid[]) OR authorization_id = ANY($2::uuid[])', [companyIds, ids.buyerAuthIds]);
      }
      if (companyIds.length || userIds.length || ids.skuIds.length) {
        await del('domain_outbox', 'DELETE FROM domain_outbox WHERE company_id = ANY($1::uuid[]) OR aggregate_id = ANY($2::text[]) OR aggregate_id = ANY($3::text[]) OR aggregate_id = ANY($4::text[]) OR aggregate_id = ANY($5::text[])', [companyIds, ids.requestIds, userIds, ids.skuIds, companyIds]);
      }
      if (userIds.length || ids.customerUserIds.length) {
        const usernames = Object.values(state.customers || {}).flatMap(c => Object.values(c.accounts || {}).map(a => a.username)).filter(Boolean);
        await del('login_attempts', "DELETE FROM login_attempts WHERE login_key LIKE 'tk2-%@testkit.invalid' OR login_key = ANY($1::text[])", [usernames]);
      }
      if (companyIds.length) {
        await del('cart_items', 'DELETE FROM cart_items WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await del('company_carts', 'DELETE FROM company_carts WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await del('notifications', "DELETE FROM notifications WHERE (recipient_type = 'customer' AND recipient_id = ANY($1::uuid[])) OR (recipient_type = 'internal' AND recipient_id = ANY($2::uuid[]))", [companyIds, userIds]);
      }
      if (userIds.length) {
        await del('notification_reads_internal', "DELETE FROM notification_reads WHERE recipient_type = 'internal' AND recipient_id = ANY($1::uuid[])", [userIds]);
      }
      if (ids.customerUserIds.length) {
        await del('notification_reads_customer', "DELETE FROM notification_reads WHERE recipient_type = 'customer' AND recipient_id = ANY($1::uuid[])", [ids.customerUserIds]);
      }

      // 2) Pricing artefacts on kit SKUs / promotions / tiers.
      if (ids.exceptionIds.length) {
        await del('pricing_policy_versions_exception', "DELETE FROM pricing_policy_versions WHERE policy_type = 'FLOOR_EXCEPTION' AND policy_id = ANY($1::text[])", [ids.exceptionIds]);
        await del('floor_price_exceptions', 'DELETE FROM floor_price_exceptions WHERE id = ANY($1::uuid[])', [ids.exceptionIds]);
      }
      if (ids.tierIds.length) {
        await del('tier_related_policy_versions', "DELETE FROM pricing_policy_versions WHERE policy_type = 'TIER' AND policy_id = ANY($1::text[])", [ids.tierIds]);
        await del('tier_migration_batches', 'DELETE FROM tier_migration_batches WHERE from_tier_id = ANY($1::uuid[]) OR to_tier_id = ANY($1::uuid[])', [ids.tierIds]);
      }
      if (ids.skuIds.length) {
        await del('sku_floor_price_history', 'DELETE FROM sku_floor_price_history WHERE sku_id = ANY($1::uuid[])', [ids.skuIds]);
        await del('sku_price_history', 'DELETE FROM sku_price_history WHERE sku_id = ANY($1::uuid[])', [ids.skuIds]);
        await del('pricing_policy_versions_sku', "DELETE FROM pricing_policy_versions WHERE policy_type IN ('BASE_PRICE','FLOOR_PRICE') AND policy_id = ANY($1::text[])", [ids.skuIds]);
        await del('inventory_movements', 'DELETE FROM inventory_movements WHERE sku_id = ANY($1::uuid[])', [ids.skuIds]);
        await del('inventory_balances', 'DELETE FROM inventory_balances WHERE sku_id = ANY($1::uuid[])', [ids.skuIds]);
      }
      if (ids.promotionIds.length) {
        await del('pricing_policy_versions_promo', "DELETE FROM pricing_policy_versions WHERE policy_type = 'PROMOTION' AND policy_id = ANY($1::text[])", [ids.promotionIds]);
        await del('promotion_skus', 'DELETE FROM promotion_skus WHERE promotion_id = ANY($1::uuid[])', [ids.promotionIds]);
        await del('promotions', 'DELETE FROM promotions WHERE id = ANY($1::uuid[])', [ids.promotionIds]);
      }

      // 3) Catalogue + media. Order matters: image history/items → SKUs → images → upload batches → products.
      if (ids.productIds.length) {
        const batchRows = await db.many(
          "SELECT DISTINCT batch_id AS id FROM media_upload_items WHERE matched_product_id = ANY($1::uuid[]) OR suggested_product_id = ANY($2::uuid[]) UNION SELECT DISTINCT upload_batch_id AS id FROM product_images WHERE product_id = ANY($1::uuid[])",
          [ids.productIds, ids.productIds]
        );
        const batchIds = batchRows.map(r => r.id).filter(Boolean);
        await del('product_image_history', 'DELETE FROM product_image_history WHERE product_id = ANY($1::uuid[])', [ids.productIds]);
        if (batchIds.length) await del('media_upload_items', 'DELETE FROM media_upload_items WHERE batch_id = ANY($1::uuid[])', [batchIds]);
        if (ids.skuIds.length) {
          await del('sku_translations', 'DELETE FROM sku_translations WHERE sku_id = ANY($1::uuid[])', [ids.skuIds]);
          await del('sku_packaging_overrides', 'DELETE FROM sku_packaging_overrides WHERE sku_id = ANY($1::uuid[])', [ids.skuIds]);
        }
        await del('product_packaging_defaults', 'DELETE FROM product_packaging_defaults WHERE product_id = ANY($1::uuid[])', [ids.productIds]);
        await del('product_skus', 'DELETE FROM product_skus WHERE product_id = ANY($1::uuid[])', [ids.productIds]);
        await del('product_images', 'DELETE FROM product_images WHERE product_id = ANY($1::uuid[])', [ids.productIds]);
        if (batchIds.length) {
          await del('media_upload_batches', 'DELETE FROM media_upload_batches WHERE id = ANY($1::uuid[])', [batchIds]);
        }
        await del('catalog_change_events', 'DELETE FROM catalog_change_events WHERE product_id = ANY($1::uuid[])', [ids.productIds]);
        await del('product_feature_tags', 'DELETE FROM product_feature_tags WHERE product_id = ANY($1::uuid[])', [ids.productIds]);
        await del('product_translations', 'DELETE FROM product_translations WHERE product_id = ANY($1::uuid[])', [ids.productIds]);
        await del('products', 'DELETE FROM products WHERE id = ANY($1::uuid[])', [ids.productIds]);
      }
      if (ids.seriesIds.length) {
        await del('series_translations', 'DELETE FROM series_translations WHERE series_id = ANY($1::text[])', [ids.seriesIds]);
        await del('series_definitions', 'DELETE FROM series_definitions WHERE id = ANY($1::text[])', [ids.seriesIds]);
      }
      if (ids.tagIds.length) {
        await del('feature_tag_translations', 'DELETE FROM feature_tag_translations WHERE tag_id = ANY($1::text[])', [ids.tagIds]);
        await del('feature_tags', 'DELETE FROM feature_tags WHERE id = ANY($1::text[])', [ids.tagIds]);
      }
      if (ids.warehouseIds.length) await del('warehouses', 'DELETE FROM warehouses WHERE id = ANY($1::uuid[])', [ids.warehouseIds]);

      // 4) Customers, onboarding requests, buyer authorisations, brand grants.
      if (ids.customerUserIds.length) await del('mfa_customer', "DELETE FROM mfa_enrollments WHERE user_type = 'customer' AND customer_user_id = ANY($1::uuid[])", [ids.customerUserIds]);
      if (ids.customerUserIds.length) await del('mfa_customer_recovery', "DELETE FROM mfa_recovery_codes WHERE user_type = 'customer' AND customer_user_id = ANY($1::uuid[])", [ids.customerUserIds]);
      if (companyIds.length) {
        await del('notification_deliveries', 'DELETE FROM notification_deliveries WHERE customer_user_id = ANY($1::uuid[])', [ids.customerUserIds]);
        await del('customer_followups', 'DELETE FROM customer_followups WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await del('customer_note_versions', 'DELETE FROM customer_note_versions WHERE note_id IN (SELECT id FROM customer_notes WHERE company_id = ANY($1::uuid[]))', [companyIds]);
        await del('customer_notes', 'DELETE FROM customer_notes WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await del('customer_tier_history', 'DELETE FROM customer_tier_history WHERE company_id = ANY($1::uuid[]) OR previous_tier_id = ANY($2::uuid[]) OR new_tier_id = ANY($2::uuid[])', [companyIds, ids.tierIds]);
        await del('sales_assignment_history', 'DELETE FROM sales_assignment_history WHERE company_id = ANY($1::uuid[])', [companyIds]);
        // Circular FK between customer_users.account_request_id and customer_account_requests.resulting_customer_user_id.
        await del('customer_users_request_link', 'UPDATE customer_users SET account_request_id = NULL WHERE company_id = ANY($1::uuid[])', [companyIds]);
        if (ids.requestIds.length) {
          // Approved requests require resulting_customer_user_id; cancel them first so the FK can be cleared
          // (the rows are deleted immediately afterwards in this physical, transaction-free cleanup).
          await del('customer_requests_cancel', "UPDATE customer_account_requests SET status = 'CANCELLED', resulting_customer_user_id = NULL WHERE id = ANY($1::uuid[])", [ids.requestIds]);
          await del('customer_account_requests', 'DELETE FROM customer_account_requests WHERE id = ANY($1::uuid[])', [ids.requestIds]);
        }
        if (ids.buyerAuthIds.length) await del('buyer_confirmation_authorizations', 'DELETE FROM buyer_confirmation_authorizations WHERE id = ANY($1::uuid[])', [ids.buyerAuthIds]);
        await del('brand_grants', 'DELETE FROM brand_grants WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await del('customer_companies_tier', 'UPDATE customer_companies SET tier_id = NULL WHERE id = ANY($1::uuid[])', [companyIds]);
        await del('customer_users', 'DELETE FROM customer_users WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await del('customer_companies', 'DELETE FROM customer_companies WHERE id = ANY($1::uuid[])', [companyIds]);
      }
      if (ids.tierIds.length) {
        const used = await db.one('SELECT count(*)::int AS n FROM customer_companies WHERE tier_id = ANY($1::uuid[])', [ids.tierIds]);
        if (used.n > 0) throw new Error(`Cannot delete kit tiers: ${used.n} non-kit companies still reference them.`);
        await del('customer_tiers', 'DELETE FROM customer_tiers WHERE id = ANY($1::uuid[])', [ids.tierIds]);
      }

      // 5) Internal users + RBAC/MFA/session artefacts (access history before step-up tokens).
      if (userIds.length) {
        await del('access_change_history_subject', "DELETE FROM access_change_history WHERE subject_type = 'internal_user' AND subject_id = ANY($1::text[])", [userIds]);
        await del('access_change_history_actor', 'DELETE FROM access_change_history WHERE actor_user_id = ANY($1::uuid[])', [userIds]);
        await del('access_change_history_role', "DELETE FROM access_change_history WHERE subject_type = 'role' AND subject_id = ANY($1::text[])", [ids.userIds]);
        await del('access_change_history_stepup', 'DELETE FROM access_change_history WHERE step_up_challenge_id IN (SELECT id FROM step_up_challenges WHERE internal_user_id = ANY($1::uuid[]))', [userIds]);
        await del('pricing_policy_versions_creator', 'DELETE FROM pricing_policy_versions WHERE created_by_user_id = ANY($1::uuid[])', [userIds]);
        await del('step_up_challenges', 'DELETE FROM step_up_challenges WHERE internal_user_id = ANY($1::uuid[])', [userIds]);
        await del('mfa_recovery_codes', "DELETE FROM mfa_recovery_codes WHERE user_type = 'internal' AND internal_user_id = ANY($1::uuid[])", [userIds]);
        await del('mfa_enrollments', "DELETE FROM mfa_enrollments WHERE user_type = 'internal' AND internal_user_id = ANY($1::uuid[])", [userIds]);
        await del('auth_sessions', 'DELETE FROM auth_sessions WHERE internal_user_id = ANY($1::uuid[])', [userIds]);
        await del('internal_user_permissions', 'DELETE FROM internal_user_permissions WHERE internal_user_id = ANY($1::uuid[])', [userIds]);
        await del('internal_user_roles', 'DELETE FROM internal_user_roles WHERE internal_user_id = ANY($1::uuid[])', [userIds]);
        await del('internal_users_created_by', 'UPDATE internal_users SET created_by_user_id = NULL, updated_by_user_id = NULL WHERE id = ANY($1::uuid[])', [userIds]);
        await del('internal_users', 'DELETE FROM internal_users WHERE id = ANY($1::uuid[])', [userIds]);
      }

      // 6) Test brand (only when no products remain).
      if (scope.brandExists) {
        const left = await db.one('SELECT count(*)::int AS n FROM products WHERE brand_id = $1', [BRAND.id]);
        if (left.n > 0) throw new Error(`Cannot delete test brand: ${left.n} products remain.`);
        await del('brands', 'DELETE FROM brands WHERE id = $1', [BRAND.id]);
      }
      await db.query('COMMIT');
    } catch (error) {
      await db.query('ROLLBACK').catch(() => {});
      throw error;
    }
    // Remove only the kit's own image files from the media volume (never the volume).
    let mediaResult = null;
    try {
      mediaResult = await removeKitMedia(target, ids.storageKeys);
    } catch (error) {
      report.warn(`media file cleanup: ${error.message}`);
    }
    // Audit marker + state transition (audit rows are preserved).
    const now = new Date().toISOString();
    await writeAuditMarker(db, {
      action: 'TESTKIT_V2_UNINSTALL',
      targetId: state.installId,
      details: { kitVersion: KIT_VERSION, batchId: state.batchId, project: target.project, deleted, media: mediaResult },
    });
    const after = await collectScope(db, target);
    const kitLeft = {
      internalUsers: after.internalUserIds.length,
      customerCompanies: after.companyIds.length,
      customerUsers: after.customerUserIds.length,
      products: after.products.length,
      images: after.images.length,
      skus: after.skus.length,
    };
    const nonKitUnchanged = JSON.stringify({ ...after.nonKit, auditLogs: undefined }) === JSON.stringify({ ...before, auditLogs: undefined });
    if (Object.values(kitLeft).some(n => n > 0)) {
      throw new Error(`Uninstall left kit rows behind: ${j(kitLeft)}. Inspect the target; audit rows were preserved.`);
    }
    if (!nonKitUnchanged) throw new Error('Uninstall changed non-kit data; inspect before continuing.');
    state.status = 'uninstalled';
    state.uninstalledAt = now;
    state.updatedAt = now;
    state.auditMarkers = { ...(state.auditMarkers || {}), uninstall: now };
    // Remove secrets for the removed batch; keep a secret-free state record (audit + markers remain).
    await ensureStateDir();
    await write0600(scope.paths.state, JSON.stringify(state, null, 2) + '\n');
    await write0600(scope.paths.credentials, JSON.stringify({ kitVersion: KIT_VERSION, project: target.project, batchId: state.batchId, uninstalledAt: now, note: 'credentials removed by uninstall' }, null, 2) + '\n');
    await write0600(scope.paths.guide, `# Test Kit v2 — batch ${state.batchId} uninstalled at ${now}\n\nCredentials were removed by --uninstall. Audit markers and non-kit data were preserved.\n`);
    report.ok(`deleted kit-owned rows: ${Object.entries(deleted).filter(([, n]) => n > 0).map(([k, n]) => `${k}=${n}`).join(', ') || 'none'}`);
    report.ok(`media volume: ${mediaResult ? `${mediaResult.removed} kit image file(s) removed; volume kept` : 'no image files removed'}`);
    report.ok(`kit rows remaining: ${j(kitLeft)} · non-kit data unchanged (products=${after.nonKit.products}, users=${after.nonKit.internalUsers}, companies=${after.nonKit.customerCompanies}, orders=${after.nonKit.orders}, audit rows=${after.nonKit.auditLogs})`);
    report.ok('tables, volumes and audit rows were NOT deleted; audit marker TESTKIT_V2_UNINSTALL appended; credentials removed from .state');
    return { ok: true, deleted, media: mediaResult, kitLeft, nonKit: after.nonKit };
  } finally {
    await db.close();
  }
}

function credStateCustomerUsernames(_ctx, state) {
  return Object.values(state.customers || {}).flatMap(c => Object.values(c.accounts || {}).map(a => a.username));
}

async function removeKitMedia(target, keys) {
  if (!keys.length) return { removed: 0 };
  const clean = keys.filter(k => /^[A-Za-z0-9_-]+\.(png|jpg|jpeg|webp|pdf)$/i.test(k));
  if (clean.length !== keys.length) throw new Error('unexpected media storage key format');
  const script = `set -e; n=0; for k in ${clean.map(k => `'${k}'`).join(' ')}; do if [ -f "/app/media/$k" ]; then rm -f -- "/app/media/$k"; n=$((n+1)); fi; done; echo removed:$n`;
  const res = await composeExec(target, 'api', ['sh', '-c', script], { timeoutMs: 60000 });
  const removed = Number((res.stdout || '').match(/removed:(\d+)/)?.[1] || 0);
  return { removed, checked: clean.length };
}
