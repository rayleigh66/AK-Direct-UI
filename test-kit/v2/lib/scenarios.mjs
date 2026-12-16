/**
 * Test Kit v2 business scenarios (all synthetic, no real external messages).
 *
 * Real API flows only: customer cart/order → sales plan → price approval →
 * buyer acceptance → confirmation/reservation; finance receipts/fee/settlement/
 * refund/reversal; fulfilment documents/packing/dispatch/logistics/delivery;
 * after-sales + inventory correction; stock count discrepancies + SKU freeze /
 * release; pending orders/cart; notification outbox worker; analytics + audit.
 *
 * Every external side effect is a real authenticated API call (real TOTP for
 * high-risk actions, real step-up bindings). Idempotency keys are deterministic
 * per batch so a retried run replays instead of duplicating.
 */
import { randomUUID } from 'node:crypto';
import { ApiError, Session, saveStateAndCredentials, writeAuditMarker } from './core.mjs';
import { BRAND } from '../data/catalog.mjs';

const PDF_BYTES = Buffer.from(
  '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n',
  'latin1'
);

function iso(offsetMs = 0) {
  return new Date(Date.now() + offsetMs).toISOString();
}

function dateOnly(offsetDays = 0) {
  return new Date(Date.now() + offsetDays * 86400_000).toISOString().slice(0, 10);
}

function k(ctx, suffix) {
  return `tk2-${ctx.state.batchId}-${suffix}`.toLowerCase();
}

function sinceTs(ctx) {
  return ctx.state.createdAt || new Date(Date.now() - 3600_000).toISOString();
}

async function persist(ctx) {
  ctx.state.updatedAt = new Date().toISOString();
  ctx.creds.updatedAt = ctx.state.updatedAt;
  await saveStateAndCredentials(ctx.target.project, ctx.state, ctx.creds, null);
}

async function withStepUp(ctx, actor, { action, target, params }, fn) {
  const token = await actor.session.stepUp(actor.clock, { action, target, params, password: actor.password });
  ctx.creds.internal[actor.key].totpLastStep = actor.clock.lastUsedStep;
  await persist(ctx);
  return fn(token);
}

function actor(ctx, key) {
  const a = ctx.actors[key];
  if (!a) throw new Error(`Unknown actor ${key}`);
  return a;
}

async function customerSession(ctx, custKey, accKey, { clear = false } = {}) {
  const cred = ctx.creds.customers?.[`${custKey}.${accKey}`];
  if (!cred?.username || !cred?.password) throw new Error(`Missing synthetic customer credentials for ${custKey}.${accKey}.`);
  const session = new Session(ctx.target.baseUrl, `customer:${custKey}.${accKey}`);
  const login = await session.passwordLogin(cred.username, cred.password);
  if (!login.user) throw new Error(`Customer login failed for ${custKey}.${accKey}.`);
  session.customerUserId = login.user.id;
  if (clear) await clearCart(session);
  return session;
}

async function cartOf(session) {
  const res = await session.get('/api/cart');
  return res.body.cart;
}

async function clearCart(session) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const cart = await cartOf(session);
    if (!cart.itemCount) return cart;
    await session.delete('/api/cart/items', { expectedRevision: cart.revision });
  }
  throw new Error('Could not clear the synthetic customer cart.');
}

async function addToCart(session, items) {
  let cart = await cartOf(session);
  for (const item of items) {
    const res = await session.put(`/api/cart/items/${item.skuId}`, {
      quantity: item.quantity,
      expectedRevision: cart.revision,
    });
    cart = res.body.cart;
  }
  return cart;
}

async function uploadVoucher(ctx, actorKey) {
  const a = actor(ctx, actorKey);
  const res = await a.session.request('POST', '/api/admin/finance/vouchers', { raw: PDF_BYTES, contentType: 'application/pdf' });
  return res.body.voucher;
}

async function uploadAttachment(ctx, actorKey, purpose) {
  const a = actor(ctx, actorKey);
  const res = await a.session.request('POST', `/api/admin/fulfillment/attachments?purpose=${purpose}`, {
    raw: PDF_BYTES,
    contentType: 'application/pdf',
  });
  return res.body.attachment;
}

function sku(ctx, productKey, colorKey) {
  const id = ctx.state.catalog.products[productKey]?.skuIds?.[colorKey];
  if (!id) throw new Error(`Unknown SKU ${productKey}/${colorKey}`);
  return id;
}

function warehouseId(ctx, whKey) {
  const id = ctx.state.catalog.warehouses?.[whKey]?.id;
  if (!id) throw new Error(`Unknown warehouse ${whKey}`);
  return id;
}

function companyId(ctx, custKey) {
  const id = ctx.state.customers[custKey]?.companyId;
  if (!id) throw new Error(`Unknown company ${custKey}`);
  return id;
}

function customerAccount(ctx, custKey, accKey) {
  const a = ctx.state.customers[custKey]?.accounts?.[accKey];
  if (!a) throw new Error(`Unknown customer account ${custKey}.${accKey}`);
  return a;
}

// ---------------------------------------------------------------------------
// Runtime-grant compatibility net (legacy 02d118a gaps; fixed in f7c8b5f — probes should all pass, no grant applied)
// ---------------------------------------------------------------------------
async function ensureRuntimeCompatGrants(ctx) {
  const runtime = ctx.target.runtime;
  if (!runtime) return;
  const role = `"${String(runtime).replace(/"/g, '""')}"`;
  ctx.state.scenarios.findings ||= [];
  const checks = [
    {
      key: 'v1_action_idempotency.update',
      probe: "SELECT (has_table_privilege($1, 'v1_action_idempotency', 'UPDATE') OR has_any_column_privilege($1, 'v1_action_idempotency', 'UPDATE')) AS ok",
      grant: `GRANT UPDATE (resource_type, resource_id, result) ON v1_action_idempotency TO ${role}`,
      note: 'provision-runtime-role.ts grants only SELECT/INSERT on v1_action_idempotency; finishIdempotency() (fulfilment P24–P29) needs UPDATE of resource_type/resource_id/result',
    },
    {
      key: 'document_required_rules.delete',
      probe: "SELECT has_table_privilege($1, 'document_required_rules', 'DELETE') AS ok",
      grant: `GRANT DELETE ON document_required_rules TO ${role}`,
      note: 'putDocumentRules() deletes+reinserts document_required_rules but provision-runtime-role.ts grants no DELETE',
    },
    {
      key: 'packing_cartons.delete',
      probe: "SELECT has_table_privilege($1, 'packing_cartons', 'DELETE') AS ok",
      grant: `GRANT DELETE ON packing_cartons TO ${role}`,
      note: 'savePacking() deletes+reinserts cartons (packing_carton_items has DELETE, packing_cartons does not)',
    },
    {
      key: 'order_reservation_lines.update',
      probe: "SELECT has_any_column_privilege($1, 'order_reservation_lines', 'UPDATE') AS ok",
      grant: `GRANT UPDATE (quantity) ON order_reservation_lines TO ${role}`,
      note: 'postDispatch() locks order_reservation_lines with SELECT ... FOR UPDATE; runtime has SELECT/INSERT only, so PostgreSQL demands UPDATE on at least one column (least-privilege: quantity only)',
    },
    {
      key: 'inventory_correction_requests.insert_status',
      probe: "SELECT has_column_privilege($1, 'inventory_correction_requests', 'status', 'INSERT') AS ok",
      grant: `GRANT INSERT (status) ON inventory_correction_requests TO ${role}`,
      note: 'createCorrectionRequest() inserts status=PENDING but the column-level INSERT grant in provision-runtime-role.ts omits status',
    },
  ];
  for (const item of checks) {
    try {
      const row = await ctx.db.one(item.probe, [runtime]);
      if (row?.ok) continue;
      await ctx.db.query(item.grant);
      const finding = `compat grant applied on ${ctx.target.project}: ${item.key} (${item.note})`;
      ctx.state.scenarios.findings.push(finding);
      ctx.report.warn(`runtime compatibility grant applied (legacy pre-f7c8b5f gap; should not happen on f7c8b5f+): ${item.key} — ${item.note}`);
      await persist(ctx);
    } catch (error) {
      ctx.report.warn(`runtime compatibility probe/grant ${item.key} failed: ${error.message}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Bank accounts + document templates (once)
// ---------------------------------------------------------------------------
async function ensureFinanceSetup(ctx) {
  const admin = actor(ctx, 'admin');
  const existing = (await admin.session.get('/api/admin/finance/bank-accounts')).body.bankAccounts || [];
  ctx.state.scenarios.bankAccounts ||= {};
  const defs = [
    { key: 'bank1', code: 'TK2-USD-RECEIVING', displayName: 'TK2 USD Receiving Account', bankName: 'TestKit Synthetic Bank', accountLast4: '4321' },
    { key: 'bank2', code: 'TK2-USD-REFUND', displayName: 'TK2 USD Refund Account', bankName: 'TestKit Synthetic Bank', accountLast4: '9876' },
  ];
  for (const def of defs) {
    let row = existing.find(b => b.code === def.code);
    if (!row) {
      const res = await admin.session.post('/api/admin/finance/bank-accounts', { ...def, idempotencyKey: k(ctx, `bank-${def.key}`) });
      row = res.body.bankAccount;
    }
    ctx.state.scenarios.bankAccounts[def.key] = { id: row.id, code: def.code };
  }
  await persist(ctx);
}

async function ensureDocumentSetup(ctx) {
  const admin = actor(ctx, 'admin');
  ctx.state.scenarios.documents ||= {};
  // Rules matrix: only Air/PI is required + active (same shape the UI manages).
  const rules = ['Express', 'Air', 'Sea', 'Customer Pickup', 'Other'].flatMap(shippingMethod =>
    ['PI', 'CI', 'PL'].map(docType => ({
      shippingMethod,
      docType,
      required: shippingMethod === 'Air' && docType === 'PI',
      active: shippingMethod === 'Air' && docType === 'PI',
    }))
  );
  try {
    await admin.session.put('/api/admin/fulfillment/document-rules', { rules });
    ctx.report.info('document rules matrix saved through the admin API (Air/PI required)');
  } catch (error) {
    // Legacy 02d118a finding (fixed in f7c8b5f): putDocumentRules runs DELETE FROM document_required_rules, but the
    // runtime role had no DELETE grant on that table → HTTP 500. Kept as a safety net; on f7c8b5f+ the API path is used. The kit falls back to writing the
    // same rule rows through the owner connection so dispatch still enforces the required-document gate, and
    // records the finding instead of hiding it.
    if (!(error instanceof ApiError) || error.status !== 500) throw error;
    ctx.report.warn('PUT /api/admin/fulfillment/document-rules -> 500 (runtime role lacks DELETE on document_required_rules; baseline 02d118a finding). Applying the same matrix through the owner connection as the Test Kit fixture.');
    await ctx.db.query('DELETE FROM document_required_rules');
    for (const rule of rules) {
      await ctx.db.query(
        `INSERT INTO document_required_rules (id, shipping_method, doc_type, required, active, updated_by_user_id, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, now(), now())`,
        [randomUUID(), rule.shippingMethod, rule.docType, rule.required, rule.active, ctx.actors.admin.userId]
      );
    }
    ctx.state.scenarios.findings = [...(ctx.state.scenarios.findings || []), 'PUT /api/admin/fulfillment/document-rules returns 500 for the runtime role (no DELETE grant on document_required_rules); kit seeded the matrix via owner. See TEST_KIT_V2_TEST_REPORT.md.'];
    await persist(ctx);
  }
  const templates = (await admin.session.get('/api/admin/fulfillment/document-templates')).body.templates || [];
  let template = templates.find(t => t.name === 'TK2 Synthetic Proforma Invoice');
  if (!template) {
    const res = await admin.session.post('/api/admin/fulfillment/document-templates', {
      docType: 'PI',
      name: 'TK2 Synthetic Proforma Invoice',
    });
    template = res.body.template;
  }
  let versionId = ctx.state.scenarios.documents.templateVersionId;
  if (!versionId) {
    // There is no GET /document-templates/:id endpoint; read the published version from the owner connection.
    const published = await ctx.db.one(
      "SELECT id FROM document_template_versions WHERE template_id = $1 AND status = 'PUBLISHED' ORDER BY version DESC LIMIT 1",
      [template.id]
    );
    if (published?.id) versionId = published.id;
  }
  if (!versionId) {
    const created = await admin.session.post(`/api/admin/fulfillment/document-templates/${template.id}/versions`, {
      bodyFormat: 'HTML',
      // P26 (015/016) template validation: only plain camelCase variables from TEMPLATE_SCALAR_VARS are allowed.
      bodyTemplate:
        '<h2>Proforma Invoice — AOKING TestKit (synthetic)</h2><p>TEST DATA ONLY — synthetic Test Kit batch</p>' +
        '<p>Order {{orderNo}} · Customer {{companyName}} · Total {{totalUsd}}</p>',
      changeNote: 'TestKit v2 synthetic template',
    });
    versionId = created.body.version.id;
    await admin.session.post(`/api/admin/fulfillment/document-templates/versions/${versionId}/publish`, {});
  }
  ctx.state.scenarios.documents = { templateId: template.id, templateVersionId: versionId };
  await persist(ctx);
}

// ---------------------------------------------------------------------------
// Order helpers
// ---------------------------------------------------------------------------
async function findExistingOrder(ctx, key) {
  const saved = ctx.state.scenarios.orders?.[key];
  if (!saved?.orderId) return null;
  const row = await ctx.db.one('SELECT id, order_no, status, financial_state, fulfillment_state FROM orders WHERE id = $1', [saved.orderId]);
  return row ? saved : null;
}

async function createOrder(ctx, spec) {
  const {
    key,
    customerKey,
    buyerKey,
    salesKey,
    items,
    planLines,
    approvePrice = false,
    approverKey = 'bizadmin',
    allocations,
    shippingMethod = 'Air',
    destinationCountryAlpha3,
    referenceTotalCents,
  } = spec;
  const saved = ctx.state.scenarios.orders?.[key];
  if (saved?.orderId) {
    const row = await ctx.db.one('SELECT id, order_no, status FROM orders WHERE id = $1', [saved.orderId]);
    if (row) return saved;
  }
  const buyer = await customerSession(ctx, customerKey, buyerKey, { clear: true });
  const cart = await addToCart(buyer, items);
  const submit = await buyer.post('/api/orders', {
    idempotencyKey: k(ctx, `${key}-submit`),
    expectedCartRevision: cart.revision,
    shippingMethod,
    destinationCountryAlpha3: destinationCountryAlpha3 || ctx.state.customers[customerKey].country,
    expectedShipDate: dateOnly(14),
    shippingRequirements: 'TestKit synthetic export cartons; TEST DATA only.',
  });
  let order = submit.body.order;
  const sales = actor(ctx, salesKey);
  const planRes = await sales.session.post(`/api/sales/orders/${order.id}/plans`, {
    expectedRevision: order.revision,
    expectedPlanVersion: order.currentPlan?.version ?? 0,
    lines: planLines,
    idempotencyKey: k(ctx, `${key}-plan`),
  });
  let plan = planRes.body.plan;
  order = planRes.body.order;
  const record = {
    key,
    orderId: order.id,
    orderNo: order.orderNo || order.order_no,
    customerKey,
    buyerKey,
    salesKey,
    items,
    planLines,
    referenceTotalCents: referenceTotalCents ?? order.referenceTotalCents,
    planTotalCents: plan.totalCents,
    priceApproval: null,
  };
  ctx.state.scenarios.orders ||= {};
  ctx.state.scenarios.orders[key] = record;
  await persist(ctx);

  if (plan.requiresPriceApproval && !approvePrice) {
    throw new Error(`Order ${key} unexpectedly requires price approval.`);
  }
  if (plan.requiresPriceApproval) {
    const approver = actor(ctx, approverKey);
    const approvalId = plan.priceApproval?.id || order.currentPlan?.priceApproval?.id;
    if (!approvalId) throw new Error(`Order ${key}: pending price approval id missing.`);
    const decision = await approver.session.post(`/api/admin/order-approvals/price/${approvalId}/decision`, {
      decision: 'APPROVED',
      note: 'TestKit synthetic price change approval (real business_admin permission)',
      expectedPlanVersion: order.currentPlan.version,
      idempotencyKey: k(ctx, `${key}-price-approval`),
    });
    order = decision.body.order;
    record.priceApproval = { id: approvalId, status: 'APPROVED', decidedBy: approverKey, expectedPlanVersion: plan.version };
  }

  const currentPlan = order.currentPlan;
  const accepted = await buyer.post(`/api/orders/${order.id}/plan-decision`, {
    expectedRevision: order.revision,
    expectedPlanVersion: currentPlan.version,
    planDigest: currentPlan.planDigest,
    outcome: 'ACCEPTED',
    idempotencyKey: k(ctx, `${key}-accept`),
  });
  order = accepted.body.order;
  record.buyerAcceptanceId = order.acceptance?.id;
  record.acceptedAt = new Date().toISOString();

  const confirmed = await sales.session.post(`/api/sales/orders/${order.id}/confirm`, {
    expectedRevision: order.revision,
    expectedPlanVersion: order.currentPlan.version,
    planDigest: order.currentPlan.planDigest,
    acceptanceId: order.acceptance.id,
    allocations,
    idempotencyKey: k(ctx, `${key}-confirm`),
  });
  order = confirmed.body.order;
  record.status = order.status;
  record.confirmedAt = new Date().toISOString();
  record.confirmation = {
    reservationId: order.confirmation?.reservation?.id,
    effectiveStatus: order.confirmation?.reservation?.effectiveStatus,
    expiresAt: order.confirmation?.reservation?.expiresAt,
    goodsTotalCents: order.confirmation?.goodsTotalCents ?? order.totalCents,
  };
  ctx.state.scenarios.orders[key] = record;
  await persist(ctx);
  return record;
}

async function reservationLines(ctx, orderId) {
  return ctx.db.many(
    `SELECT rl.id, rl.sku_id, rl.warehouse_id, rl.warehouse_code, rl.sku_code, rl.quantity, rl.line_number
       FROM order_reservation_lines rl
      WHERE rl.order_id = $1 ORDER BY rl.line_number, rl.warehouse_code`,
    [orderId]
  );
}

async function recordReceipt(ctx, { orderId, amountCents, bankKey = 'bank1', suffix, goodsAmountCents, overpaymentCents, note }) {
  const finance = actor(ctx, 'finance');
  const voucher = await uploadVoucher(ctx, 'finance');
  const body = {
    orderId,
    bankAccountId: ctx.state.scenarios.bankAccounts[bankKey].id,
    bankReference: `TK2-${ctx.state.batchId}-${suffix}`,
    payerName: 'TK2 Synthetic Customer',
    amountCents,
    receivedAt: iso(),
    voucher,
    note: note || 'TestKit v2 synthetic receipt',
    idempotencyKey: k(ctx, `receipt-${suffix}`),
  };
  if (goodsAmountCents !== undefined || overpaymentCents !== undefined) {
    body.allocation = { goodsAmountCents: goodsAmountCents ?? 0, overpaymentCents: overpaymentCents ?? 0 };
  }
  const existing = await ctx.db.one(
    `SELECT r.id, r.amount_cents, r.status,
            ra.goods_amount_cents, ra.overpayment_cents
       FROM receipts r LEFT JOIN receipt_allocations ra ON ra.receipt_id = r.id
      WHERE r.order_id = $1 AND r.bank_reference = $2 LIMIT 1`,
    [orderId, body.bankReference]
  );
  if (existing) {
    const orderRow = await ctx.db.one('SELECT financial_state FROM orders WHERE id = $1', [orderId]);
    return {
      receipt: {
        id: existing.id,
        amountCents: Number(existing.amount_cents),
        allocation: {
          goodsAmountCents: Number(existing.goods_amount_cents ?? 0),
          overpaymentCents: Number(existing.overpayment_cents ?? 0),
        },
      },
      financialState: orderRow?.financial_state ?? null,
      replayed: true,
    };
  }
  const res = await finance.session.post('/api/admin/finance/receipts', body);
  return res.body;
}

async function settleOrder(ctx, orderId, suffix) {
  const finance = actor(ctx, 'finance');
  const existing = await ctx.db.one(
    `SELECT id, order_total_cents, goods_cash_cents, approved_fee_cents, total_covered_cents,
            overpayment_pending_cents, status
       FROM order_settlements WHERE order_id = $1 AND status = 'ACTIVE' ORDER BY settlement_seq DESC LIMIT 1`,
    [orderId]
  );
  if (existing) {
    const orderRow = await ctx.db.one('SELECT financial_state FROM orders WHERE id = $1', [orderId]);
    return {
      settlement: {
        id: existing.id,
        orderTotalCents: Number(existing.order_total_cents),
        goodsCashCents: Number(existing.goods_cash_cents),
        approvedFeeCents: Number(existing.approved_fee_cents),
        totalCoveredCents: Number(existing.total_covered_cents),
        overpaymentPendingCents: Number(existing.overpayment_pending_cents),
        status: existing.status,
      },
      financialState: orderRow?.financial_state,
      replayed: true,
    };
  }
  const res = await finance.session.post(`/api/sales/finance/orders/${orderId}/settle`, { idempotencyKey: k(ctx, `settle-${suffix}`) });
  return res.body;
}

async function generateDocument(ctx, orderId, suffix) {
  const salesKey = ctx.state.scenarios.orders?.[suffix]?.salesKey;
  const admin = actor(ctx, 'admin');
  const existing = await ctx.db.one('SELECT id, status, doc_type FROM order_documents WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1', [orderId]);
  let docId = existing?.id;
  if (!docId) {
    const sales = actor(ctx, salesKey || 'sales_b');
    const gen = await sales.session.post(`/api/sales/orders/${orderId}/documents`, {
      docType: 'PI',
      templateVersionId: ctx.state.scenarios.documents.templateVersionId,
      idempotencyKey: k(ctx, `doc-${suffix}-gen`),
    });
    docId = gen.body.document.id;
  }
  const stateRow = await ctx.db.one('SELECT status, published_to_customer FROM order_documents WHERE id = $1', [docId]);
  if (stateRow.status === 'DRAFT') {
    await admin.session.post(`/api/admin/fulfillment/documents/${docId}/issue`, { idempotencyKey: k(ctx, `doc-${suffix}-issue`) });
  }
  if (!stateRow.published_to_customer) {
    await admin.session.post(`/api/admin/fulfillment/documents/${docId}/publish`, { idempotencyKey: k(ctx, `doc-${suffix}-publish`) });
  }
  return docId;
}

async function packOrder(ctx, orderId, cartons) {
  const warehouse = actor(ctx, 'warehouse');
  // Packed cartons are a frozen packing fact: once saved as PACKED, later runs reuse them (no repack).
  const existingPacked = await ctx.db.one("SELECT count(*)::int AS n FROM packing_cartons WHERE order_id = $1 AND status = 'PACKED'", [orderId]);
  if (existingPacked.n > 0) return { cartons: existingPacked.n, replayed: true };
  const res = await warehouse.session.put(`/api/sales/orders/${orderId}/packing`, {
    cartons: cartons.map(c => ({
      cartonNo: c.cartonNo,
      cartonType: c.cartonType || 'FULL',
      status: 'PACKED',
      lengthCm: c.lengthCm || 60,
      widthCm: c.widthCm || 40,
      heightCm: c.heightCm || 30,
      grossWeightKg: c.grossWeightKg || 12,
      netWeightKg: c.netWeightKg || 10,
      measuredWeightKg: c.measuredWeightKg || 12.2,
      shippingMarks: c.shippingMarks || `AOKING-TESTKIT/${c.cartonNo}`,
      items: c.items,
    })),
  });
  return res.body.packing;
}

async function dispatchOrder(ctx, orderId, { suffix, note }) {
  const dispatcher = actor(ctx, 'dispatcher');
  const lines = await reservationLines(ctx, orderId);
  const byWarehouse = new Map();
  for (const line of lines) {
    if (!byWarehouse.has(line.warehouse_id)) byWarehouse.set(line.warehouse_id, []);
    byWarehouse.get(line.warehouse_id).push({ reservationLineId: line.id, quantity: line.quantity });
  }
  const dispatches = [];
  for (const [whId, whLines] of byWarehouse.entries()) {
    const res = await dispatcher.session.post(`/api/admin/fulfillment/orders/${orderId}/dispatches`, {
      warehouseId: whId,
      lines: whLines,
      note: note || 'TestKit synthetic dispatch',
      idempotencyKey: k(ctx, `dispatch-${suffix}-${whId.slice(0, 8)}`),
    });
    dispatches.push({
      id: res.body.dispatch.id,
      warehouseId: whId,
      warehouseCode: res.body.dispatch.warehouseCode,
      lines: res.body.dispatch.lines.map(l => ({ skuCode: l.skuCode, quantity: l.quantity })),
      status: res.body.dispatch.status,
    });
  }
  return dispatches;
}

async function completeDelivery(ctx, orderId, { suffix, trackingNo }) {
  const warehouse = actor(ctx, 'warehouse');
  await warehouse.session.patch(`/api/sales/orders/${orderId}/logistics`, {
    transportMode: 'Air',
    carrier: 'DHL TestKit',
    forwarder: 'AOKING TestKit Forwarding',
    trackingNo,
    trackingUrl: `https://track.testkit.invalid/${trackingNo}`,
    etaDate: dateOnly(10),
    status: 'IN_TRANSIT',
    promisedShipDate: dateOnly(7),
    note: 'TestKit synthetic logistics record',
    idempotencyKey: k(ctx, `logistics-${suffix}`),
  });
  const attachment = await uploadAttachment(ctx, 'warehouse', 'delivery_evidence');
  const delivered = await warehouse.session.post(`/api/sales/orders/${orderId}/delivery-confirmations`, {
    evidenceType: 'SIGNED_POD',
    voucher: attachment,
    capturedAt: iso(),
    note: 'TestKit synthetic signed proof of delivery',
    idempotencyKey: k(ctx, `delivery-${suffix}`),
  });
  return { logistics: { carrier: 'DHL TestKit', trackingNo }, attachmentSha256: attachment.sha256, order: { status: delivered.body.order.status, fulfillmentState: delivered.body.order.fulfillmentState } };
}

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------
async function scenarioOrderO1(ctx) {
  const report = ctx.report;
  const key = 'o1';
  const existing = await findExistingOrder(ctx, key);
  if (existing && existing.dispatches?.length) {
    report.info(`${key}: already fulfilled (${existing.orderNo}); skipping`);
    return existing;
  }
  report.info(`${key}: Customer A (Silver) · 10× Urban backpack + 10× Weekender duffel (MOQ 10) · multi-warehouse dispatch (East+West) → COMPLETED`);
  const dom = ctx.state.catalog.products.urban01.skuIds.obsidian;
  const duf = ctx.state.catalog.products.duffel06.skuIds.olive;
  const order = await createOrder(ctx, {
    key,
    customerKey: 'cust_a',
    buyerKey: 'a1',
    salesKey: 'sales_b',
    items: [
      { skuId: dom, quantity: 10 },
      { skuId: duf, quantity: 10 },
    ],
    // P15 unified pricing (f7c8b5f): Customer A Silver 8% → Urban 4,900×0.92 = 4,508;
    // Duffel 15% promo (non-stackable) → 7,800×0.85 = 6,630; reference total 111,380.
    planLines: [
      { skuId: dom, quantity: 10, unitPriceCents: 4508 },
      { skuId: duf, quantity: 10, unitPriceCents: 6630 },
    ],
    approvePrice: false,
    referenceTotalCents: 111380,
    // F6: cross-warehouse split dispatch works once `all_done` uses COALESCE(effective,0) (Lead fix in bf53b7a).
    // East dispatch (Urban 6 + Duffel 10) -> PARTIALLY_DISPATCHED; West dispatch (Urban 4) -> SHIPPED.
    allocations: [
      { skuId: dom, warehouseId: warehouseId(ctx, 'east'), quantity: 6 },
      { skuId: dom, warehouseId: warehouseId(ctx, 'west'), quantity: 4 },
      { skuId: duf, warehouseId: warehouseId(ctx, 'east'), quantity: 10 },
    ],
  });
  if (order.dispatches?.length) return order;

  // Finance: two receipts → fully covered → settlement (goods cash 880.00).
  const receipt1 = await recordReceipt(ctx, { orderId: order.orderId, amountCents: 60000, suffix: 'o1-1' });
  const receipt2 = await recordReceipt(ctx, { orderId: order.orderId, amountCents: 51380, suffix: 'o1-2' });
  const settled = await settleOrder(ctx, order.orderId, 'o1');
  order.finance = {
    receipts: [
      { id: receipt1.receipt.id, amountCents: 60000, allocation: receipt1.receipt.allocation },
      { id: receipt2.receipt.id, amountCents: 51380, allocation: receipt2.receipt.allocation },
    ],
    settlement: {
      id: settled.settlement?.id,
      orderTotalCents: settled.settlement?.orderTotalCents,
      goodsCashCents: settled.settlement?.goodsCashCents,
      approvedFeeCents: settled.settlement?.approvedFeeCents,
      status: settled.settlement?.status,
    },
    financialState: settled.financialState,
  };
  await persist(ctx);

  // Fulfilment: document, packing, two warehouse dispatches, logistics, delivery.
  const docId = await generateDocument(ctx, order.orderId, key);
  order.document = { id: docId, docType: 'PI' };
  await packOrder(ctx, order.orderId, [
    { cartonNo: 'C1', items: [{ skuId: dom, quantity: 6 }], shippingMarks: 'AOKING-TESTKIT/O1-1' },
    { cartonNo: 'C2', items: [{ skuId: dom, quantity: 4 }], shippingMarks: 'AOKING-TESTKIT/O1-2' },
    { cartonNo: 'C3', items: [{ skuId: duf, quantity: 10 }], shippingMarks: 'AOKING-TESTKIT/O1-3' },
  ]);
  order.dispatches = await dispatchOrder(ctx, order.orderId, { suffix: key, note: 'TestKit O1 multi-warehouse dispatch (East+West)' });
  order.delivery = await completeDelivery(ctx, order.orderId, { suffix: key, trackingNo: `TK2-TRK-${ctx.state.batchId}-O1` });
  const row = await ctx.db.one('SELECT status, financial_state, fulfillment_state, inventory_state, shipped_at, delivered_at, completed_at FROM orders WHERE id = $1', [order.orderId]);
  order.finalState = {
    status: row.status,
    financialState: row.financial_state,
    fulfillmentState: row.fulfillment_state,
    inventoryState: row.inventory_state,
    shipped: Boolean(row.shipped_at),
    delivered: Boolean(row.delivered_at),
    completed: Boolean(row.completed_at),
  };
  order.status = row.status;
  ctx.state.scenarios.orders[key] = order;
  await persist(ctx);
  report.ok(`${key}: ${order.orderNo} · settled $1,113.80 (2 receipts $600+$513.80; tier 8% + promo 15%) · PI issued/published · 3 cartons · 2 warehouse dispatches (East 16 + West 4) · logistics · SIGNED_POD → ${row.status}`);
  return order;
}

async function scenarioOrderO2(ctx) {
  const report = ctx.report;
  const key = 'o2';
  if (await findExistingOrder(ctx, key)) {
    report.info(`${key}: already exists; skipping`);
    return ctx.state.scenarios.orders[key];
  }
  report.info(`${key}: Customer A · 10× Executive briefcase (tier 8% → $634.80) · overpayment $10.00 → refund (admin approve + finance execute)`);
  const skuId = ctx.state.catalog.products.meet05.skuIds.espresso;
  const order = await createOrder(ctx, {
    key,
    customerKey: 'cust_a',
    buyerKey: 'a1',
    salesKey: 'sales_b',
    items: [{ skuId, quantity: 10 }],
    // P15: Customer A Silver 8% → Briefcase 6,900×0.92 = 6,348; reference 63,480.
    planLines: [{ skuId, quantity: 10, unitPriceCents: 6348 }],
    referenceTotalCents: 63480,
    allocations: [{ skuId, warehouseId: warehouseId(ctx, 'east'), quantity: 10 }],
  });
  // Receipt 644.80 auto-allocates 634.80 goods + 10.00 overpayment.
  const receipt = await recordReceipt(ctx, { orderId: order.orderId, amountCents: 64480, suffix: 'o2-1' });
  const settled = await settleOrder(ctx, order.orderId, 'o2');
  const finance = actor(ctx, 'finance');
  const refundReq = await finance.session.post('/api/admin/finance/refunds', {
    orderId: order.orderId,
    refundKind: 'OVERPAYMENT',
    amountCents: 1000,
    reason: 'TestKit synthetic overpayment on wire transfer',
    idempotencyKey: k(ctx, 'o2-refund-request'),
  });
  const refundId = refundReq.body.refund.id;
  const admin = actor(ctx, 'admin');
  const approved = await withStepUp(
    ctx,
    admin,
    {
      action: 'REFUND_APPROVE',
      target: `refund:${refundId}`,
      params: { decision: 'approve' },
    },
    token =>
      admin.session.post(
        `/api/admin/finance/refunds/${refundId}/decision`,
        { decision: 'APPROVE', note: 'TestKit synthetic overpayment refund approved', idempotencyKey: k(ctx, 'o2-refund-approve') },
        { headers: { 'X-Step-Up-Token': token } }
      )
  );
  const refundExecuted = await ctx.db.one('SELECT id FROM refund_executions WHERE refund_request_id = $1 LIMIT 1', [refundId]);
  if (!refundExecuted) await withStepUp(
    ctx,
    finance,
    {
      action: 'REFUND_EXECUTE',
      target: `refund:${refundId}`,
      params: { amountCents: 1000 },
    },
    async token => {
      const voucher = await uploadVoucher(ctx, 'finance');
      return finance.session.post(
        `/api/admin/finance/refunds/${refundId}/executions`,
        {
          bankAccountId: ctx.state.scenarios.bankAccounts.bank2.id,
          bankReference: `TK2-${ctx.state.batchId}-REF-O2-1`,
          paidAt: iso(),
          voucher,
          amountCents: 1000,
          idempotencyKey: k(ctx, 'o2-refund-execute'),
        },
        { headers: { 'X-Step-Up-Token': token } }
      );
    }
  );
  const finalRow = await ctx.db.one('SELECT status, financial_state FROM orders WHERE id = $1', [order.orderId]);
  order.finance = {
    receipt: { id: receipt.receipt.id, amountCents: 64480, allocation: receipt.receipt.allocation, financialState: receipt.financialState },
    settlement: { id: settled.settlement?.id, goodsCashCents: settled.settlement?.goodsCashCents, overpaymentPendingCents: settled.settlement?.overpaymentPendingCents, status: settled.settlement?.status },
    overpaymentRefund: { refundId, requestedBy: 'finance', approvedBy: 'admin (REFUND_APPROVE step-up)', executedBy: 'finance (REFUND_EXECUTE step-up)', amountCents: 1000, approvedStatus: approved.body?.refund?.status },
    finalFinancialState: finalRow.financial_state,
  };
  order.finalState = { status: finalRow.status, financialState: finalRow.financial_state };
  order.status = finalRow.status;
  ctx.state.scenarios.orders[key] = order;
  await persist(ctx);
  report.ok(`${key}: ${order.orderNo} · overpayment $10.00 refunded on $634.80 goods receipt (4-eyes: admin approve + finance execute, real TOTP step-ups) → financialState=${finalRow.financial_state}; left ready for dispatch`);
  return order;
}

async function runO3AfterSales(ctx, order) {
  const afterSales = (ctx.state.scenarios.afterSales ||= {});
  const key = 'o3';
  const bizadmin = actor(ctx, 'bizadmin');
  // After-sales: register → liability confirmed (bizadmin) → correction request (dispatcher) → approve+execute (corrections) → complete.
  if (!afterSales.caseId) {
    const sales = actor(ctx, 'sales_b');
    const registered = await sales.session.post('/api/sales/after-sales', {
      orderId: order.orderId,
      summary: 'Customer reported two units with cracked shells on arrival (TestKit synthetic)',
      lines: [{ skuCode: ctx.state.catalog.products.voyage03.skuCodes.silver, issueType: 'RETURN', issueQuantity: 2, description: 'Two cracked units; TestKit return drill' }],
      idempotencyKey: k(ctx, 'o3-after-sales-register'),
    });
    afterSales.caseId = registered.body.case.id;
    afterSales.caseLineId = registered.body.case.lines[0].id;
    afterSales.registered = { status: registered.body.case.status, liabilityStatus: registered.body.case.liabilityStatus };
    await persist(ctx);
  }
  if (!afterSales.liability) {
    const liability = await bizadmin.session.post(`/api/admin/after-sales/${afterSales.caseId}/liability`, {
      liabilityStatus: 'CONFIRMED',
      ownerType: 'WAREHOUSE',
      ownerNote: 'TestKit: packing damage confirmed',
      note: 'TestKit synthetic carrier photos reviewed',
      idempotencyKey: k(ctx, 'o3-after-sales-liability'),
    });
    afterSales.liability = { status: liability.body.case.status, liabilityStatus: liability.body.case.liabilityStatus, ownerType: liability.body.case.liabilityOwnerType, confirmedBy: 'bizadmin' };
    await persist(ctx);
  }
  if (!afterSales.correctionId) {
    const existingCorrection = await ctx.db.one(
      "SELECT id FROM inventory_correction_requests WHERE order_id = $1 AND request_type = 'AFTER_SALES_RETURN' ORDER BY created_at LIMIT 1",
      [order.orderId]
    );
    if (existingCorrection) {
      afterSales.correctionId = existingCorrection.id;
      afterSales.correction = { status: 'PENDING', lineKind: 'AFTER_SALES_RETURN_IN', deltaOnHand: 2, requestedBy: 'dispatcher' };
      await persist(ctx);
    }
  }
  if (!afterSales.correctionId) {
    const dispatcher = actor(ctx, 'dispatcher');
    const attachment = await uploadAttachment(ctx, 'dispatcher', 'correction_evidence');
    const created = await dispatcher.session.post('/api/admin/inventory/corrections', {
      requestType: 'AFTER_SALES_RETURN',
      orderId: order.orderId,
      afterSalesCaseId: afterSales.caseId,
      reason: 'TestKit: two returned units received into West warehouse after inspection',
      evidence: attachment,
      lines: [
        {
          skuId: ctx.state.catalog.products.voyage03.skuIds.silver,
          warehouseId: warehouseId(ctx, 'west'),
          lineKind: 'AFTER_SALES_RETURN_IN',
          quantity: 2,
          referenceAfterSalesCaseLineId: afterSales.caseLineId,
          note: 'TestKit inspection passed; return to stock',
        },
      ],
      idempotencyKey: k(ctx, 'o3-correction-request'),
    });
    afterSales.correctionId = created.body.correction.id;
    afterSales.correction = { status: created.body.correction.status, lineKind: created.body.correction.lines[0].lineKind, deltaOnHand: created.body.correction.lines[0].deltaOnHand, requestedBy: 'dispatcher' };
    await persist(ctx);
  }
  if (!afterSales.correctionApproved) {
    const corrections = actor(ctx, 'corrections');
    const approved = await withStepUp(
      ctx,
      corrections,
      {
        action: 'INVENTORY_CORRECTION_APPROVE',
        target: `correction:${afterSales.correctionId}`,
        params: { decision: 'APPROVE' },
      },
      token =>
        corrections.session.post(
          `/api/admin/inventory/corrections/${afterSales.correctionId}/decision`,
          { decision: 'APPROVE', note: 'TestKit return verified against case evidence', idempotencyKey: k(ctx, 'o3-correction-approve') },
          { headers: { 'X-Step-Up-Token': token } }
        )
    );
    afterSales.correctionApproved = { status: approved.body.correction.status, decidedBy: 'corrections (step-up INVENTORY_CORRECTION_APPROVE)' };
    await persist(ctx);
  }
  if (!afterSales.correctionExecuted) {
    const corrections = actor(ctx, 'corrections');
    const executed = await withStepUp(
      ctx,
      corrections,
      {
        action: 'INVENTORY_CORRECTION_EXECUTE',
        target: `correction:${afterSales.correctionId}`,
        params: {},
      },
      token =>
        corrections.session.post(
          `/api/admin/inventory/corrections/${afterSales.correctionId}/execute`,
          { note: 'TestKit returned to stock', idempotencyKey: k(ctx, 'o3-correction-execute') },
          { headers: { 'X-Step-Up-Token': token } }
        )
    );
    afterSales.correctionExecuted = { status: executed.body.correction.status, executedAt: executed.body.correction.executedAt, executedBy: 'corrections (step-up INVENTORY_CORRECTION_EXECUTE)' };
    await persist(ctx);
  }
  let caseStatus = await ctx.db.one('SELECT status FROM after_sales_cases WHERE id = $1', [afterSales.caseId]);
  if (caseStatus.status !== 'COMPLETED') {
    const completed = await bizadmin.session.post(`/api/admin/after-sales/${afterSales.caseId}/status`, {
      status: 'COMPLETED',
      note: 'TestKit return inspected, restocked and closed',
      idempotencyKey: k(ctx, 'o3-after-sales-complete'),
    });
    afterSales.completed = { status: completed.body.case.status, closedAt: completed.body.case.closedAt };
  }
  const stats = await bizadmin.session.get('/api/admin/after-sales/stats');
  afterSales.stats = stats.body.totals || null;
  afterSales.finalWindow = 2;
  await persist(ctx);
}

async function scenarioOrderO3(ctx) {
  const report = ctx.report;
  const key = 'o3';
  const existingO3 = await findExistingOrder(ctx, key);
  if (existingO3) {
    report.info(`${key}: order already exists; reconciling after-sales/correction stage only`);
    if (existingO3.dispatches?.length) {
      await runO3AfterSales(ctx, existingO3);
      ctx.state.scenarios.orders[key] = existingO3;
      await persist(ctx);
      return existingO3;
    }
  }
  report.info(`${key}: Customer B (Gold) · 10× Carry-On (MOQ 10; tier 15% ref $109.65 → plan $115.00) · price-change approval · fee $6.00 · multi-warehouse dispatch + after-sales + correction`);
  const skuId = ctx.state.catalog.products.voyage03.skuIds.silver;
  const order = await createOrder(ctx, {
    key,
    customerKey: 'cust_b',
    buyerKey: 'b1',
    salesKey: 'sales_b',
    items: [{ skuId, quantity: 10 }],
    // P15: Customer B Gold 15% → Carry-On 12,900×0.85 = 10,965; reference 109,650.
    // Sales proposes $115.00/unit (above reference) → PRICE_CHANGE approval; approved total 115,000.
    planLines: [{ skuId, quantity: 10, unitPriceCents: 11500 }],
    approvePrice: true,
    approverKey: 'bizadmin',
    referenceTotalCents: 109650,
    allocations: [
      { skuId, warehouseId: warehouseId(ctx, 'east'), quantity: 6 },
      { skuId, warehouseId: warehouseId(ctx, 'west'), quantity: 4 },
    ],
  });
  if (order.dispatches?.length) {
    await runO3AfterSales(ctx, order);
    ctx.state.scenarios.orders[key] = order;
    await persist(ctx);
    return order;
  }

  // Finance: 700.00 + 444.00 receipts + approved 6.00 fee settle the 1,150.00 negotiated total.
  const receipt1 = await recordReceipt(ctx, { orderId: order.orderId, amountCents: 70000, suffix: 'o3-1' });
  const receipt2 = await recordReceipt(ctx, { orderId: order.orderId, amountCents: 44400, suffix: 'o3-2' });
  const finance = actor(ctx, 'finance');
  const bizadmin = actor(ctx, 'bizadmin');
  const feeReq = await finance.session.post('/api/admin/finance/fee-approvals', {
    orderId: order.orderId,
    amountCents: 600,
    reason: 'TestKit synthetic bank fee difference on incoming wire',
    bankReference: `TK2-${ctx.state.batchId}-FEE-O3-1`,
    idempotencyKey: k(ctx, 'o3-fee-request'),
  });
  const feeId = feeReq.body.feeApproval.id;
  const feeDecision = await bizadmin.session.post(`/api/admin/finance/fee-approvals/${feeId}/decision`, {
    decision: 'APPROVE',
    idempotencyKey: k(ctx, 'o3-fee-approve'),
  });
  const settled = await settleOrder(ctx, order.orderId, 'o3');
  order.finance = {
    receipts: [
      { id: receipt1.receipt.id, amountCents: 70000 },
      { id: receipt2.receipt.id, amountCents: 44400 },
    ],
    fee: { id: feeId, amountCents: 600, status: feeDecision.body.feeApproval?.status, requestedBy: 'finance', approvedBy: 'bizadmin (finance.fee.approve default)' },
    settlement: {
      id: settled.settlement?.id,
      orderTotalCents: settled.settlement?.orderTotalCents,
      goodsCashCents: settled.settlement?.goodsCashCents,
      approvedFeeCents: settled.settlement?.approvedFeeCents,
      totalCoveredCents: settled.settlement?.totalCoveredCents,
      status: settled.settlement?.status,
    },
    financialState: settled.financialState,
  };
  await persist(ctx);

  // Fulfilment.
  const docId = await generateDocument(ctx, order.orderId, key);
  order.document = { id: docId, docType: 'PI' };
  await packOrder(ctx, order.orderId, [
    { cartonNo: 'C1', items: [{ skuId, quantity: 6 }], shippingMarks: 'AOKING-TESTKIT/O3-1', lengthCm: 52, widthCm: 36, heightCm: 26, grossWeightKg: 8.4, netWeightKg: 6.8 },
    { cartonNo: 'C2', items: [{ skuId, quantity: 4 }], shippingMarks: 'AOKING-TESTKIT/O3-2', lengthCm: 52, widthCm: 36, heightCm: 26, grossWeightKg: 6.2, netWeightKg: 5.1 },
  ]);
  order.dispatches = await dispatchOrder(ctx, order.orderId, { suffix: key, note: 'TestKit O3 multi-warehouse dispatch (East+West)' });
  order.delivery = await completeDelivery(ctx, order.orderId, { suffix: key, trackingNo: `TK2-TRK-${ctx.state.batchId}-O3` });
  let row = await ctx.db.one('SELECT status, financial_state, fulfillment_state FROM orders WHERE id = $1', [order.orderId]);
  order.finalState = { status: row.status, financialState: row.financial_state, fulfillmentState: row.fulfillment_state };
  order.status = row.status;
  ctx.state.scenarios.orders[key] = order;
  await persist(ctx);

  await runO3AfterSales(ctx, order);
  ctx.state.scenarios.orders[key] = order;
  await persist(ctx);
  report.ok(`${key}: ${order.orderNo} · PRICE_CHANGE approved by bizadmin ($115.00 × 10 = $1,150.00 vs $1,096.50 tier reference) · fee $6.00 approved · settled $1,150.00 · PI issued · 2 cartons · 2 warehouse dispatches (East 6 + West 4) · COMPLETED · after-sales case COMPLETED + AFTER_SALES_RETURN correction +2 on-hand (dispatcher request → corrections approve/execute)`);
  return order;
}

async function ensureO4NoFreezeDiscrepancy(ctx, order) {
  // Second anomaly: a stock-count shortage on the West warehouse of the graphite SKU where nothing is reserved,
  // so no freeze is required and the discrepancy stays OPEN for interactive resolution.
  const skuId = ctx.state.catalog.products.organizer08.skuIds.graphite;
  const wh = warehouseId(ctx, 'west');
  const existing = await ctx.db.one(
    "SELECT d.id, d.freeze_required FROM inventory_discrepancies d WHERE d.sku_id = $1 AND d.warehouse_id = $2 AND d.status = 'OPEN' ORDER BY d.created_at DESC LIMIT 1",
    [skuId, wh]
  );
  if (existing) {
    order.discrepancyNoFreeze = order.discrepancyNoFreeze || { id: existing.id, freezeRequired: existing.freeze_required, freezeId: null };
    return;
  }
  const warehouse = actor(ctx, 'warehouse');
  const disc = await warehouse.session.post('/api/admin/inventory/discrepancies', {
    skuId,
    warehouseId: wh,
    countedOnHand: 5,
    countedAt: iso(),
    reason: 'TestKit count: 1 unit missing at West (reserved 0, no freeze required)',
  });
  order.discrepancyNoFreeze = {
    id: disc.body.discrepancy.id,
    freezeId: disc.body.freeze?.id ?? null,
    freezeCreated: disc.body.freezeCreated,
    shortageQuantity: disc.body.discrepancy.shortageQuantity,
    freezeRequired: disc.body.discrepancy.freezeRequired,
  };
  await persist(ctx);
}

async function scenarioOrderO4(ctx) {
  const report = ctx.report;
  const key = 'o4';
  const existingO4 = await findExistingOrder(ctx, key);
  if (existingO4) {
    report.info(`${key}: order already exists; reconciling no-freeze discrepancy stage only`);
    await ensureO4NoFreezeDiscrepancy(ctx, existingO4);
    ctx.state.scenarios.orders[key] = existingO4;
    await persist(ctx);
    return existingO4;
  }
  report.info(`${key}: Customer C (Basic) · 10× Tech organiser · receipt reversal (admin approve + finance execute) → UNPAID · stock freeze + open discrepancies`);
  const skuId = ctx.state.catalog.products.organizer08.skuIds.slateblue;
  const order = await createOrder(ctx, {
    key,
    customerKey: 'cust_c',
    buyerKey: 'c1',
    salesKey: 'sales_c',
    items: [{ skuId, quantity: 10 }],
    planLines: [{ skuId, quantity: 10, unitPriceCents: 2200 }],
    referenceTotalCents: 22000,
    allocations: [{ skuId, warehouseId: warehouseId(ctx, 'east'), quantity: 10 }],
  });
  if (order.reversal) return order;
  const finance = actor(ctx, 'finance');
  const receipt = await recordReceipt(ctx, { orderId: order.orderId, amountCents: 22000, suffix: 'o4-1' });
  const receiptId = receipt.receipt.id;
  const reversalReq = await finance.session.post('/api/admin/finance/reversals', {
    targetType: 'RECEIPT',
    targetId: receiptId,
    reason: 'TestKit synthetic mis-recorded receipt reference (reversal drill)',
    idempotencyKey: k(ctx, 'o4-reversal-request'),
  });
  const reversalId = reversalReq.body.reversal.id;
  const admin = actor(ctx, 'admin');
  const approved = await withStepUp(
    ctx,
    admin,
    {
      action: 'REVERSAL_APPROVE',
      target: `reversal:${reversalId}`,
      params: { decision: 'approve' },
    },
    token =>
      admin.session.post(
        `/api/admin/finance/reversals/${reversalId}/decision`,
        { decision: 'APPROVE', idempotencyKey: k(ctx, 'o4-reversal-approve') },
        { headers: { 'X-Step-Up-Token': token } }
      )
  );
  const reversalExisting = await ctx.db.one('SELECT status FROM finance_reversals WHERE id = $1', [reversalId]);
  const executed = reversalExisting.status === 'EXECUTED' ? { body: { reversal: { status: 'EXECUTED' }, financialState: null } } : await withStepUp(
    ctx,
    finance,
    {
      action: 'REVERSAL_EXECUTE',
      target: `reversal:${reversalId}`,
      params: { targetType: 'RECEIPT', targetId: receiptId },
    },
    token =>
      finance.session.post(
        `/api/admin/finance/reversals/${reversalId}/execute`,
        { note: 'TestKit synthetic correction after bank statement review', idempotencyKey: k(ctx, 'o4-reversal-execute') },
        { headers: { 'X-Step-Up-Token': token } }
      )
  );
  const receiptRow = await ctx.db.one('SELECT amount_cents, status, reversed_at FROM receipts WHERE id = $1', [receiptId]);
  const orderRow = await ctx.db.one('SELECT status, financial_state FROM orders WHERE id = $1', [order.orderId]);
  order.finance = {
    receipt: { id: receiptId, amountCents: 22000, status: receiptRow.status, reversedAt: receiptRow.reversed_at },
    reversal: { id: reversalId, approvedBy: 'admin (REVERSAL_APPROVE step-up)', approvedStatus: approved.body?.reversal?.status, executedBy: 'finance (REVERSAL_EXECUTE step-up)', executedStatus: executed.body?.reversal?.status, financialState: executed.body?.financialState },
    finalFinancialState: orderRow.financial_state,
  };
  order.finalState = { status: orderRow.status, financialState: orderRow.financial_state };
  await persist(ctx);

  // Stock count: 24 recorded, 10 reserved, only 3 counted → freeze required → ACTIVE SKU freeze + OPEN discrepancy.
  const warehouse = actor(ctx, 'warehouse');
  const existingFreeze = await ctx.db.one("SELECT id FROM inventory_sku_freezes WHERE sku_id = $1 AND status = 'ACTIVE'", [skuId]);
  if (!existingFreeze) {
    const disc = await warehouse.session.post('/api/admin/inventory/discrepancies', {
      skuId,
      warehouseId: warehouseId(ctx, 'east'),
      countedOnHand: 3,
      countedAt: iso(),
      reason: 'TestKit count: 7 units missing while 10 units are reserved (freeze drill)',
    });
    order.discrepancy = { id: disc.body.discrepancy.id, freezeId: disc.body.freeze?.id, freezeCreated: disc.body.freezeCreated, shortageQuantity: disc.body.discrepancy.shortageQuantity, freezeRequired: disc.body.discrepancy.freezeRequired };
  }
  await ensureO4NoFreezeDiscrepancy(ctx, order);
  ctx.state.scenarios.orders[key] = order;
  await persist(ctx);
  report.ok(`${key}: ${order.orderNo} · receipt $220.00 reversed (original retained, REVERSED) → UNPAID · stock count 3 vs reserved 10 → ACTIVE SKU freeze + OPEN discrepancy; West graphite count 6→5 → OPEN discrepancy without freeze`);
  return order;
}

async function scenarioOrderO6(ctx) {
  const report = ctx.report;
  const key = 'o6';
  const existingO6 = await findExistingOrder(ctx, key);
  if (existingO6) {
    report.info(`${key}: order already exists; reconciling freeze/release stage only`);
  } else {
    report.info(`${key}: Customer C · 10× Hiking pack (low stock; 8 east + 2 west) · freeze drill → discrepancy re-count → freeze RELEASED`);
  }
  const skuId = ctx.state.catalog.products.trek02.skuIds.moss;
  const order = await createOrder(ctx, {
    key,
    customerKey: 'cust_c',
    buyerKey: 'c1',
    salesKey: 'sales_c',
    items: [{ skuId, quantity: 10 }],
    planLines: [{ skuId, quantity: 10, unitPriceCents: 7900 }],
    referenceTotalCents: 79000,
    allocations: [
      { skuId, warehouseId: warehouseId(ctx, 'east'), quantity: 8 },
      { skuId, warehouseId: warehouseId(ctx, 'west'), quantity: 2 },
    ],
  });
  if (order.freezeDrill?.released) return order;
  const warehouse = actor(ctx, 'warehouse');
  let freezeId = order.freezeDrill?.freezeId;
  let discrepancyId = order.freezeDrill?.discrepancyId;
  if (!discrepancyId) {
    // Recover a previously created OPEN discrepancy for this SKU/warehouse (resume safety).
    const existingDisc = await ctx.db.one(
      "SELECT d.id, d.status, f.id AS freeze_id, f.status AS freeze_status FROM inventory_discrepancies d LEFT JOIN inventory_sku_freezes f ON f.discrepancy_id = d.id WHERE d.sku_id = $1 AND d.warehouse_id = $2 AND d.status = 'OPEN' ORDER BY d.created_at DESC LIMIT 1",
      [skuId, warehouseId(ctx, 'east')]
    );
    if (existingDisc) {
      discrepancyId = existingDisc.id;
      freezeId = existingDisc.freeze_id;
      order.freezeDrill = { discrepancyId, freezeId, freezeCreated: true, status: existingDisc.freeze_status };
      await persist(ctx);
    }
  }
  if (!discrepancyId) {
    const disc = await warehouse.session.post('/api/admin/inventory/discrepancies', {
      skuId,
      warehouseId: warehouseId(ctx, 'east'),
      countedOnHand: 2,
      countedAt: iso(),
      reason: 'TestKit count: 2 units located while 8 are reserved at East → freeze drill',
    });
    discrepancyId = disc.body.discrepancy.id;
    freezeId = disc.body.freeze?.id;
    order.freezeDrill = { discrepancyId, freezeId, freezeCreated: disc.body.freezeCreated, status: 'ACTIVE' };
    await persist(ctx);
  }
  // Resolve the discrepancy and release the freeze (corrections role has inventory.discrepancy.manage).
  const corrections = actor(ctx, 'corrections');
  const freezeRow = await ctx.db.one('SELECT status FROM inventory_sku_freezes WHERE id = $1', [freezeId]);
  if (freezeRow.status !== 'RELEASED') {
    // Resolving a stock-count discrepancy as RESOLVED requires an approved correction request; for the
    // freeze-release drill the count is dismissed (note required) and the linked freeze is released.
    await corrections.session.patch(`/api/admin/inventory/discrepancies/${discrepancyId}/resolve`, {
      status: 'DISMISSED',
      note: 'TestKit count dismissed after recount; release SKU freeze for inspection',
      releaseFreeze: true,
    });
  }
  const after = await ctx.db.one('SELECT status, released_at FROM inventory_sku_freezes WHERE id = $1', [freezeId]);
  const discAfter = await ctx.db.one('SELECT status FROM inventory_discrepancies WHERE id = $1', [discrepancyId]);
  order.freezeDrill = { ...order.freezeDrill, released: after.status === 'RELEASED', freezeStatus: after.status, releasedAt: after.released_at, discrepancyStatus: discAfter.status, resolvedBy: 'corrections (inventory.discrepancy.manage) — count DISMISSED, freeze released' };
  const row = await ctx.db.one('SELECT status, financial_state FROM orders WHERE id = $1', [order.orderId]);
  order.finalState = { status: row.status, financialState: row.financial_state };
  order.freezeDrill = order.freezeDrill;
  ctx.state.scenarios.orders[key] = order;
  await persist(ctx);
  report.ok(`${key}: ${order.orderNo} · reservation 10 × Hiking pack (8 east + 2 west) · freeze ACTIVE → discrepancy DISMISSED (note) → freeze RELEASED; order left confirmed/UNPAID (awaiting payment)`);
  return order;
}

async function scenarioOrderO7(ctx) {
  const report = ctx.report;
  const key = 'o7';
  if (await findExistingOrder(ctx, key)) {
    report.info(`${key}: already exists; skipping`);
    return ctx.state.scenarios.orders[key];
  }
  report.info(`${key}: Customer C · 10× Tech organiser (graphite) · submitted order awaiting sales quote/plan (PENDING_CONFIRMATION)`);
  const skuId = ctx.state.catalog.products.organizer08.skuIds.graphite;
  const buyer = await customerSession(ctx, 'cust_c', 'c1', { clear: true });
  const cart = await addToCart(buyer, [{ skuId, quantity: 10 }]);
  const submit = await buyer.post('/api/orders', {
    idempotencyKey: k(ctx, 'o7-submit'),
    expectedCartRevision: cart.revision,
    shippingMethod: 'Sea',
    destinationCountryAlpha3: 'FRA',
    expectedShipDate: dateOnly(21),
    shippingRequirements: 'TestKit synthetic sea freight; await quote.',
  });
  const order = {
    key,
    orderId: submit.body.order.id,
    orderNo: submit.body.order.orderNo || submit.body.order.order_no,
    customerKey: 'cust_c',
    buyerKey: 'c1',
    salesKey: 'sales_c',
    items: [{ skuId, quantity: 10 }],
    planLines: [],
    referenceTotalCents: submit.body.order.referenceTotalCents,
    status: submit.body.order.status,
    awaiting: 'sales plan/quote (no plan saved)',
  };
  ctx.state.scenarios.orders[key] = order;
  await persist(ctx);
  report.ok(`${key}: ${order.orderNo} · PENDING_CONFIRMATION reference quote $${(order.referenceTotalCents / 100).toFixed(2)} · no plan/confirmation yet`);
  return order;
}

async function scenarioCart(ctx) {
  const key = 'cart';
  if (ctx.state.scenarios.cart?.items?.length) return ctx.state.scenarios.cart;
  const buyer = await customerSession(ctx, 'cust_a', 'a1', { clear: true });
  const cart = await addToCart(buyer, [
    { skuId: ctx.state.catalog.products.urban01.skuIds.obsidian, quantity: 10 },
    { skuId: ctx.state.catalog.products.meet05.skuIds.charcoal, quantity: 10 },
    { skuId: ctx.state.catalog.products.duffel06.skuIds.black, quantity: 10 },
  ]);
  const result = {
    customerKey: 'cust_a',
    accountKey: 'a1',
    items: [
      { sku: 'TK2-URBAN-01-OBSIDIAN', quantity: 10 },
      { sku: 'TK2-MEET-05-CHARCOAL', quantity: 10 },
      { sku: 'TK2-DUFFEL-06-BLACK', quantity: 10 },
    ],
    revision: cart.revision,
    itemCount: cart.itemCount,
    note: 'Left in Customer A shared cart (not submitted). Each line respects the MOQ of 10. TK2-SLING-07-SIGNAL (East stock 9) is intentionally below MOQ and is rejected by the cart with insufficient_stock, a useful negative check.',
  };
  ctx.state.scenarios.cart = result;
  await persist(ctx);
  ctx.report.ok('cart: Customer A shared cart left with 3 lines (MOQ 10 each: urban / briefcase / duffel) for interactive checks; sling signal (stock 9) is below MOQ');
  return result;
}

// ---------------------------------------------------------------------------
// Notifications + analytics + audit
// ---------------------------------------------------------------------------
async function scenarioNotificationsAndAnalytics(ctx) {
  const report = ctx.report;
  const scenarios = ctx.state.scenarios;
  scenarios.notifications ||= {};
  const pendingBefore = Number((await ctx.db.one("SELECT count(*)::int AS n FROM domain_outbox WHERE status IN ('pending','retry') AND event_type <> 'PRICING_FLOOR_CHANGED'")).n);
  if (!scenarios.notifications.workerRan || pendingBefore > 0) {
    // Drain the outbox in bounded rounds of 25 (the worker processes one batch per --once run).
    const workerRuns = [];
    for (let round = 0; round < 5; round += 1) {
      const worker = await (await import('./core.mjs')).runOutboxWorkerOnce(ctx.target);
      workerRuns.push({ ok: worker.ok, stdout: worker.stdout || null, error: worker.error || null });
      if (!worker.ok) {
        report.warn(`outbox worker run failed: ${worker.error}`);
        break;
      }
      report.info(`outbox worker --once${round ? ` (round ${round + 1})` : ''}: ${worker.stdout}`);
      const pending = Number((await ctx.db.one("SELECT count(*)::int AS n FROM domain_outbox WHERE status IN ('pending','retry') AND event_type <> 'PRICING_FLOOR_CHANGED'")).n);
      if (pending === 0) break;
    }
    scenarios.notifications.workerRan = true;
    scenarios.notifications.worker = { ok: workerRuns.every(r => r.ok), runs: workerRuns };
    await persist(ctx);
  }
  const sales = actor(ctx, 'sales_b');
  const admin = actor(ctx, 'admin');
  const finance = actor(ctx, 'finance');
  const customer = await customerSession(ctx, 'cust_a', 'a1');
  const checks = {
    admin: '/api/notifications?limit=20',
    sales_b: '/api/notifications?limit=20',
    finance: '/api/notifications?limit=20',
    customer_a1: '/api/customer/notifications?limit=20',
  };
  const results = {};
  for (const [label, pathName] of Object.entries(checks)) {
    try {
      const session = label === 'customer_a1' ? customer : label === 'sales_b' ? sales.session : label === 'finance' ? finance.session : admin.session;
      const res = await session.get(pathName);
      const body = res.body || {};
      const items = body.notifications || body.items || [];
      results[label] = { status: res.status, count: items.length, unread: body.unreadCount ?? body.unread_count ?? null };
    } catch (error) {
      results[label] = { status: error.status || null, error: error.code || error.message };
    }
  }
  scenarios.notifications.endpoints = results;
  report.ok(`in-app notifications after worker: ${Object.entries(results).map(([k, v]) => `${k}=${v.count ?? v.error ?? '?'}`).join(', ')}`);

  // Analytics (soft: report honest status if an endpoint is unavailable at this baseline).
  scenarios.analytics = {};
  const calls = [
    ['admin_overview', admin, '/api/admin/analytics/overview'],
    ['admin_orders', admin, '/api/admin/analytics/orders?limit=5'],
    ['bizadmin_performance', actor(ctx, 'bizadmin'), '/api/admin/analytics/performance'],
    ['sales_b_overview', sales, '/api/sales/analytics/overview'],
  ];
  for (const [label, a, pathName] of calls) {
    try {
      const res = await a.session.get(pathName);
      const body = res.body || {};
      scenarios.analytics[label] = { status: res.status, ok: true, keys: Object.keys(body).slice(0, 12) };
    } catch (error) {
      scenarios.analytics[label] = { status: error.status || null, ok: false, error: error.code || error.message };
      report.warn(`analytics ${label}: ${error.code || error.message}`);
    }
  }
  report.ok(`analytics: ${Object.entries(scenarios.analytics).map(([k, v]) => `${k}=${v.ok ? 'ok' : `FAIL(${v.error})`}`).join(', ')}`);

  // Audit evidence (owner read of append-only audit_logs).
  const since = sinceTs(ctx);
  const audit = await ctx.db.many(
    `SELECT action, count(*)::int AS n FROM audit_logs
      WHERE created_at >= $1::timestamptz
      GROUP BY action ORDER BY n DESC, action`,
    [since]
  );
  scenarios.audit = { totalActions: audit.reduce((n, r) => n + r.n, 0), top: audit.slice(0, 25) };
  const kitMarkerRows = await ctx.db.many(
    "SELECT action, count(*)::int AS n FROM audit_logs WHERE action LIKE 'TESTKIT_V2_%' GROUP BY action ORDER BY action"
  );
  scenarios.audit.kitMarkers = kitMarkerRows;
  scenarios.notifications.deadLetters = await ctx.db.many(
    "SELECT event_type, count(*)::int AS n, min(last_error_code) AS error_code, min(last_error_summary) AS error_summary FROM domain_outbox WHERE status = 'dead_letter' GROUP BY event_type ORDER BY event_type"
  );
  if (scenarios.notifications.deadLetters.length) {
    report.warn(`outbox dead letters: ${scenarios.notifications.deadLetters.map(d => `${d.event_type}×${d.n} (${d.error_code}: ${d.error_summary})`).join('; ')}`);
  }
  report.ok(`audit: ${scenarios.audit.totalActions} audit rows since kit install; kit markers [${kitMarkerRows.map(r => `${r.action}×${r.n}`).join(', ')}]`);
  await persist(ctx);
}

// ---------------------------------------------------------------------------
// Final DB verification snapshot
// ---------------------------------------------------------------------------
export async function collectScenarioEvidence(ctx) {
  const db = ctx.db;
  const since = ctx.state.createdAt || new Date(Date.now() - 3600_000).toISOString();
  const brandIds = (await db.many('SELECT id FROM products WHERE brand_id = $1', [BRAND.id])).map(r => r.id);
  const orders = await db.many(
    `SELECT o.id, o.order_no, o.status, o.financial_state, o.fulfillment_state, o.inventory_state,
            o.reference_total_cents, o.final_total_cents, c.customer_code
       FROM orders o JOIN customer_companies c ON c.id = o.company_id
      WHERE c.short_name LIKE 'TK2 %'
      ORDER BY o.created_at`
  );
  const counts = {
    orders: orders.length,
    ordersByStatus: Object.fromEntries(
      Object.entries(orders.reduce((acc, o) => ({ ...acc, [o.status]: (acc[o.status] || 0) + 1 }), {}))
    ),
    receipts: Number((await db.one("SELECT count(*)::int AS n FROM receipts r JOIN orders o ON o.id = r.order_id JOIN customer_companies c ON c.id = o.company_id WHERE c.short_name LIKE 'TK2 %'")).n),
    settlements: Number((await db.one("SELECT count(*)::int AS n FROM order_settlements s JOIN orders o ON o.id = s.order_id JOIN customer_companies c ON c.id = o.company_id WHERE c.short_name LIKE 'TK2 %'")).n),
    refundRequests: Number((await db.one("SELECT count(*)::int AS n FROM refund_requests r JOIN orders o ON o.id = r.order_id JOIN customer_companies c ON c.id = o.company_id WHERE c.short_name LIKE 'TK2 %'")).n),
    refundExecutions: Number((await db.one("SELECT count(*)::int AS n FROM refund_executions e JOIN orders o ON o.id = e.order_id JOIN customer_companies c ON c.id = o.company_id WHERE c.short_name LIKE 'TK2 %'")).n),
    feeApprovals: Number((await db.one("SELECT count(*)::int AS n FROM fee_approvals f JOIN orders o ON o.id = f.order_id JOIN customer_companies c ON c.id = o.company_id WHERE c.short_name LIKE 'TK2 %'")).n),
    reversals: Number((await db.one("SELECT count(*)::int AS n FROM finance_reversals v JOIN orders o ON o.id = v.order_id JOIN customer_companies c ON c.id = o.company_id WHERE c.short_name LIKE 'TK2 %'")).n),
    dispatches: Number((await db.one("SELECT count(*)::int AS n FROM shipment_dispatches d JOIN orders o ON o.id = d.order_id JOIN customer_companies c ON c.id = o.company_id WHERE c.short_name LIKE 'TK2 %'")).n),
    packingCartons: Number((await db.one("SELECT count(*)::int AS n FROM packing_cartons p JOIN orders o ON o.id = p.order_id JOIN customer_companies c ON c.id = o.company_id WHERE c.short_name LIKE 'TK2 %'")).n),
    documents: Number((await db.one("SELECT count(*)::int AS n FROM order_documents d JOIN orders o ON o.id = d.order_id JOIN customer_companies c ON c.id = o.company_id WHERE c.short_name LIKE 'TK2 %'")).n),
    deliveryEvidence: Number((await db.one("SELECT count(*)::int AS n FROM delivery_evidence e JOIN orders o ON o.id = e.order_id JOIN customer_companies c ON c.id = o.company_id WHERE c.short_name LIKE 'TK2 %'")).n),
    afterSalesCases: Number((await db.one("SELECT count(*)::int AS n FROM after_sales_cases a JOIN customer_companies c ON c.id = a.company_id WHERE c.short_name LIKE 'TK2 %'")).n),
    corrections: Number((await db.one("SELECT count(*)::int AS n FROM inventory_correction_requests q WHERE q.order_id IN (SELECT o.id FROM orders o JOIN customer_companies c ON c.id = o.company_id WHERE c.short_name LIKE 'TK2 %')")).n),
    correctionsExecuted: Number((await db.one("SELECT count(*)::int AS n FROM inventory_correction_requests q WHERE q.executed_at IS NOT NULL AND q.order_id IN (SELECT o.id FROM orders o JOIN customer_companies c ON c.id = o.company_id WHERE c.short_name LIKE 'TK2 %')")).n),
    freezesActive: Number((await db.one("SELECT count(*)::int AS n FROM inventory_sku_freezes f JOIN product_skus s ON s.id = f.sku_id JOIN products p ON p.id = s.product_id WHERE p.brand_id = $1 AND f.status = 'ACTIVE'", [BRAND.id])).n),
    freezesReleased: Number((await db.one("SELECT count(*)::int AS n FROM inventory_sku_freezes f JOIN product_skus s ON s.id = f.sku_id JOIN products p ON p.id = s.product_id WHERE p.brand_id = $1 AND f.status = 'RELEASED'", [BRAND.id])).n),
    discrepanciesOpen: Number((await db.one("SELECT count(*)::int AS n FROM inventory_discrepancies d JOIN product_skus s ON s.id = d.sku_id JOIN products p ON p.id = s.product_id WHERE p.brand_id = $1 AND d.status = 'OPEN'", [BRAND.id])).n),
    customerAccountRequests: Number((await db.one("SELECT count(*)::int AS n FROM customer_account_requests r JOIN customer_companies c ON c.id = r.company_id WHERE c.short_name LIKE 'TK2 %'")).n),
    buyerAuthorizations: Number((await db.one("SELECT count(*)::int AS n FROM buyer_confirmation_authorizations b JOIN customer_companies c ON c.id = b.company_id WHERE c.short_name LIKE 'TK2 %' AND b.status = 'active' AND b.revoked_at IS NULL")).n),
    notifications: Number((await db.one('SELECT count(*)::int AS n FROM notifications n WHERE n.created_at >= $1::timestamptz', [since])).n),
    outboxRows: Number((await db.one('SELECT count(*)::int AS n FROM domain_outbox o WHERE o.created_at >= $1::timestamptz', [since])).n),
    auditRowsSinceInstall: Number((await db.one('SELECT count(*)::int AS n FROM audit_logs WHERE created_at >= $1::timestamptz', [since])).n),
  };
  let inventory = null;
  try {
    inventory = await db.many(
      `SELECT p.product_code, s.sku_code, s.color_name_en, w.code AS warehouse_code, b.on_hand, b.reserved, b.unsellable,
              s.floor_price_cents, s.base_price_cents, s.sellable_status
         FROM inventory_balances b
         JOIN product_skus s ON s.id = b.sku_id
         JOIN products p ON p.id = s.product_id
         JOIN warehouses w ON w.id = b.warehouse_id
        WHERE p.brand_id = $1 ORDER BY p.product_code, s.sku_code, w.code`,
      [BRAND.id]
    );
  } catch {
    inventory = null;
  }
  return { orders, counts, inventory, orderRows: orders.map(o => ({ orderNo: o.order_no, status: o.status, financialState: o.financial_state, fulfillmentState: o.fulfillment_state, customerCode: o.customer_code, referenceTotalCents: o.reference_total_cents, finalTotalCents: o.final_total_cents })) };
}

// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------
export async function runScenarios(ctx) {
  const report = ctx.report;
  report.step('Phase 6 · Business scenarios (real API: orders, pricing outcome, finance, fulfilment, after-sales, inventory, notifications, audit)');
  ctx.state.scenarios ||= {};
  ctx.state.scenarios.orders ||= {};
  await ensureRuntimeCompatGrants(ctx);
  await ensureFinanceSetup(ctx);
  await ensureDocumentSetup(ctx);
  await scenarioOrderO1(ctx);
  await scenarioOrderO2(ctx);
  await scenarioOrderO3(ctx);
  await scenarioOrderO4(ctx);
  await scenarioOrderO6(ctx);
  await scenarioOrderO7(ctx);
  await scenarioCart(ctx);
  await scenarioNotificationsAndAnalytics(ctx);
  report.step('Phase 7 · Scenario evidence snapshot (DB)');
  const evidence = await collectScenarioEvidence(ctx);
  ctx.state.scenarios.evidence = evidence.counts;
  ctx.state.scenarios.orderRows = evidence.orderRows;
  ctx.state.scenarios.inventory = evidence.inventory;
  await persist(ctx);
  report.ok(`orders=${evidence.counts.orders} (${Object.entries(evidence.counts.ordersByStatus).map(([k, v]) => `${k}:${v}`).join(', ')})`);
  report.ok(`finance: receipts=${evidence.counts.receipts} settlements=${evidence.counts.settlements} fees=${evidence.counts.feeApprovals} refunds=${evidence.counts.refundExecutions} reversals=${evidence.counts.reversals}`);
  report.ok(`fulfilment: dispatches=${evidence.counts.dispatches} cartons=${evidence.counts.packingCartons} docs=${evidence.counts.documents} POD=${evidence.counts.deliveryEvidence}`);
  report.ok(`after-sales: cases=${evidence.counts.afterSalesCases} corrections=${evidence.counts.corrections} executed=${evidence.counts.correctionsExecuted}`);
  report.ok(`inventory: freezes ACTIVE=${evidence.counts.freezesActive} RELEASED=${evidence.counts.freezesReleased} open discrepancies=${evidence.counts.discrepanciesOpen}`);
  report.ok(`onboarding: account requests=${evidence.counts.customerAccountRequests} buyer authorizations=${evidence.counts.buyerAuthorizations}`);
  report.ok(`notifications=${evidence.counts.notifications} outbox=${evidence.counts.outboxRows} audit rows since install=${evidence.counts.auditRowsSinceInstall}`);
  await writeAuditMarker(ctx.db, {
    action: 'TESTKIT_V2_SCENARIOS_SEEDED',
    targetId: ctx.state.installId,
    details: { batchId: ctx.state.batchId, counts: evidence.counts },
  });
  ctx.state.auditMarkers ||= {};
  ctx.state.auditMarkers.scenarios = new Date().toISOString();
  await persist(ctx);
  return evidence;
}
