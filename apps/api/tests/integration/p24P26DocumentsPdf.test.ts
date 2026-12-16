import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuthRouter } from '../../src/auth/routes.js';
import { hashPassword } from '../../src/auth/password.js';
import type { AuthConfig } from '../../src/auth/types.js';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { HttpError } from '../../src/http/errors.js';
import { inspectPdf } from '../../src/fulfillment/pdf.js';
import {
  createAdminFulfillmentRouter,
  createCustomerFulfillmentRouter,
} from '../../src/fulfillment/routes.js';
import { generateTotp } from '../../src/security/totp.js';
import { assertSafeTestDatabase } from '../support/testDatabaseSafety.js';
import { TEST_SECURITY_KEY, ensureInternalMfaEnrollment } from '../support/internalMfa.js';

const { Client, Pool } = pg;
const safeDatabase = process.env.TEST_DATABASE_URL
  ? assertSafeTestDatabase(process.env.TEST_DATABASE_URL)
  : null;
const describeDb = safeDatabase ? describe : describe.skip;
const databaseUrl = () => safeDatabase!.databaseUrl;
const PASSWORD = 'TestPass123!Strong';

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
let pool: Pool;
let app: Express;
let mediaRoot: string;
let counter = 0;

async function resetSchema(): Promise<void> {
  const client = new Client({ connectionString: databaseUrl() });
  await client.connect();
  await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await client.end();
}

async function csrf(agent: TestAgent): Promise<string> {
  const response = await agent.get('/api/auth/csrf');
  expect(response.status).toBe(200);
  return response.body.csrfToken as string;
}

function post(agent: TestAgent, url: string, body: unknown, token: string, headers: Record<string, string> = {}) {
  let call = agent.post(url).set('X-CSRF-Token', token);
  for (const [key, value] of Object.entries(headers)) call = call.set(key, value);
  return call.send(body as object);
}

function put(agent: TestAgent, url: string, body: unknown, token: string) {
  return agent.put(url).set('X-CSRF-Token', token).send(body as object);
}

function patch(agent: TestAgent, url: string, body: unknown, token: string) {
  return agent.patch(url).set('X-CSRF-Token', token).send(body as object);
}

interface Actor {
  id: string;
  email: string;
  agent: TestAgent;
  csrf: string;
}

async function createInternal(roles: string[]): Promise<{ id: string; email: string; secret: string }> {
  counter += 1;
  const id = randomUUID();
  const email = `p26.user.${counter}@example.test`;
  await pool.query(
    `INSERT INTO internal_users
      (id, name, email, password_hash, must_change_password, status, created_at, updated_at)
     VALUES ($1, $2, $3, $4, false, 'active', now(), now())`,
    [id, `P26 User ${counter}`, email, await hashPassword(PASSWORD)]
  );
  for (const role of roles) {
    await pool.query(
      'INSERT INTO internal_user_roles (internal_user_id, role_id, granted_by_user_id) VALUES ($1, $2, $1)',
      [id, role]
    );
  }
  const secret = await ensureInternalMfaEnrollment(pool, id, email);
  return { id, email, secret };
}

async function signIn(user: { id: string; email: string; secret: string }): Promise<Actor> {
  const agent = request.agent(app);
  const token = await csrf(agent);
  const login = await post(agent, '/api/auth/login', { username: user.email, password: PASSWORD, totpCode: generateTotp(user.secret) }, token);
  expect(login.status, JSON.stringify(login.body)).toBe(200);
  return { id: user.id, email: user.email, agent, csrf: token };
}

async function createCustomerCompany(assignedSalesUserId: string, shortName: string) {
  counter += 1;
  const companyId = randomUUID();
  const customerUserId = randomUUID();
  const customerUsername = `AK${String(600000 + counter).padStart(6, '0')}A`;
  await pool.query(
    `INSERT INTO customer_companies (id, customer_code, short_name, country_alpha3, assigned_sales_user_id, status)
     VALUES ($1, $2, $3, 'DEU', $4, 'active')`,
    [companyId, `C${String(600000 + counter).padStart(6, '0')}`, shortName, assignedSalesUserId]
  );
  await pool.query(
    `INSERT INTO customer_users (id, company_id, username, account_letter, password_hash, must_change_password, status)
     VALUES ($1, $2, $3, 'A', $4, false, 'active')`,
    [customerUserId, companyId, customerUsername, await hashPassword(PASSWORD)]
  );
  await pool.query("INSERT INTO brand_grants (company_id, brand_id, granted_at) VALUES ($1, 'brand-aoking', now())", [companyId]);
  return { companyId, customerUserId, customerUsername };
}

async function signInCustomer(username: string): Promise<TestAgent> {
  const agent = request.agent(app);
  const token = await csrf(agent);
  const login = await post(agent, '/api/auth/login', { username, password: PASSWORD }, token);
  expect(login.status, JSON.stringify(login.body)).toBe(200);
  return agent;
}

interface DocFixture {
  orderId: string;
  orderNo: string;
  companyId: string;
  customerUsername: string;
  productId: string;
  skuId: string;
  salesUserId: string;
}

async function seedDocOrder(adminId: string, salesId: string, shortName: string): Promise<DocFixture> {
  const { companyId, customerUserId, customerUsername } = await createCustomerCompany(salesId, shortName);
  const seq = counter;
  const orderId = randomUUID();
  const orderNo = `OD-261216-${String(7000 + seq).padStart(4, '0')}`;
  const productId = randomUUID();
  const skuId = randomUUID();
  const productCode = `AK-P26-${seq}`;
  const skuCode = `AK-S26-${seq}`;
  const orderItemId = randomUUID();
  await pool.query(
    `INSERT INTO products (id, brand_id, product_code, title, title_en, category)
     VALUES ($1, 'brand-aoking', $2, '电池组', 'Battery Pack 24V', 'test')`,
    [productId, productCode]
  );
  await pool.query(
    `INSERT INTO product_skus (id, product_id, sku_code, color_name, color_name_en, color_hex, base_price_cents)
     VALUES ($1, $2, $3, '黑色', 'Black', '#111111', 20000)`,
    [skuId, productId, skuCode]
  );
  // Product-level customs defaults + SKU override (override must win).
  await pool.query(
    `INSERT INTO product_packaging_defaults
      (product_id, hs_code, customs_name_en, customs_name_zh, customs_material, customs_origin_country,
       customs_unit, customs_usage, declaration_elements)
     VALUES ($1, '8507600090', 'Lithium Battery Pack', '锂电池组', 'ABS+PC', 'CHN', 'SET', 'Power supply',
             '{"brand":"AOKING","model":"A1"}'::jsonb)`,
    [productId]
  );
  await pool.query(
    `INSERT INTO sku_packaging_overrides (sku_id, hs_code, customs_name_en)
     VALUES ($1, '8507600091', 'Lithium Battery Pack (SKU override)')`,
    [skuId]
  );
  await pool.query(
    `INSERT INTO orders
      (id, order_no, company_id, submitted_by_user_id, assigned_sales_user_id, status,
       revision, shipping_method, destination_country_alpha3, expected_ship_date,
       pricing_mode, pricing_version, is_reference_quote, reference_total_cents,
       final_total_cents, submitted_at, created_at, updated_at, confirmed_at,
       financial_state, risk_state, inventory_state, fulfillment_state, promised_ship_date)
     VALUES ($1, $2, $3, $4, $5, 'CONFIRMED', 1, 'Sea', 'DEU', current_date + 7,
             'base_reference', 'v1', true, 400000, 400000, now(), now(), now(), now(),
             'SETTLED', 'NORMAL', 'FULFILLMENT_LOCKED', 'READY', current_date + 5)`,
    [orderId, orderNo, companyId, customerUserId, salesId]
  );
  await pool.query(
    `INSERT INTO order_items
      (id, order_id, line_number, sku_id, product_id, brand_id, product_code, product_title,
       product_title_en, sku_code, color_name, color_name_en, color_hex, quantity,
       base_unit_price_cents, reference_unit_price_cents, line_reference_cents,
       price_source, pricing_version)
     VALUES ($1, $2, 1, $3, $4, 'brand-aoking', $5, '电池组', 'Battery Pack 24V',
             $6, '黑色', 'Black', '#111111', 20, 20000, 20000, 400000, 'base_price', 'v1')`,
    [orderItemId, orderId, skuId, productId, productCode, skuCode]
  );
  await pool.query(
    `INSERT INTO order_final_lines
      (id, order_id, line_number, sku_id, product_id, brand_id, product_code, product_title,
       product_title_en, sku_code, color_name, color_name_en, color_hex, quantity,
       reference_unit_price_cents, unit_price_cents, line_total_cents, price_changed)
     VALUES ($1, $2, 1, $3, $4, 'brand-aoking', $5, '电池组', 'Battery Pack 24V',
             $6, '黑色', 'Black', '#111111', 20, 20000, 20000, 400000, false)`,
    [randomUUID(), orderId, skuId, productId, productCode, skuCode]
  );
  void adminId;
  return { orderId, orderNo, companyId, customerUsername, productId, skuId, salesUserId: salesId };
}

async function packAndShipFacts(admin: Actor, fx: DocFixture, skuCode: string): Promise<void> {
  const packing = {
    cartons: [
      {
        cartonNo: 'C1',
        cartonType: 'FULL',
        status: 'PACKED',
        lengthCm: 60,
        widthCm: 40,
        heightCm: 30,
        grossWeightKg: 12,
        netWeightKg: 10,
        measuredWeightKg: 12.2,
        shippingMarks: 'AOKING/DEU/C1',
        items: [{ skuId: fx.skuId, quantity: 12 }],
      },
      {
        cartonNo: 'C2',
        cartonType: 'TAIL',
        status: 'PACKED',
        lengthCm: 60,
        widthCm: 40,
        heightCm: 20,
        grossWeightKg: 8,
        netWeightKg: 7,
        shippingMarks: 'AOKING/DEU/C2',
        items: [{ skuId: fx.skuId, quantity: 8 }],
      },
    ],
  };
  const saved = await put(admin.agent, `/api/admin/fulfillment/orders/${fx.orderId}/packing`, packing, admin.csrf);
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  const logistics = await patch(
    admin.agent,
    `/api/admin/fulfillment/orders/${fx.orderId}/logistics`,
    {
      transportMode: 'Sea',
      carrier: 'Hapag-Lloyd',
      forwarder: 'AOKING Forwarding',
      trackingNo: 'TRK-SEA-9001',
      trackingUrl: 'https://track.example/TRK-SEA-9001',
      etaDate: '2027-01-20',
      status: 'IN_TRANSIT',
      promisedShipDate: '2026-12-30',
      idempotencyKey: 'p26-logistics-0001',
    },
    admin.csrf
  );
  expect(logistics.status, JSON.stringify(logistics.body)).toBe(200);
  void skuCode;
}

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

async function downloadBuffer(agent: TestAgent, url: string): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
  const response = await agent.get(url);
  const body = Buffer.isBuffer(response.body)
    ? response.body
    : typeof response.body === 'string'
      ? Buffer.from(response.body)
      : Buffer.from(response.text ?? '');
  return { status: response.status, headers: response.headers as Record<string, string>, body };
}

function buildTestApp(): Express {
  mediaRoot = path.join(os.tmpdir(), `aoking-p26-media-${process.pid}`);
  const testApp = express();
  testApp.use(express.json({ limit: '1mb' }));
  testApp.use('/api/auth', createAuthRouter(pool, config));
  testApp.use('/api/admin/fulfillment', createAdminFulfillmentRouter(pool, config, { mediaRoot }));
  testApp.use('/api/customer', createCustomerFulfillmentRouter(pool, config, { mediaRoot }));
  testApp.use((_req: Request, res: Response) => {
    res.status(404).json({ error: { code: 'not_found', message: 'Route not found.' } });
  });
  testApp.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    if (error instanceof HttpError) {
      res.status(error.status).json({ error: { code: error.code, message: error.message }, ...(error.details ?? {}) });
      return;
    }
    console.error('Unhandled test API error:', error instanceof Error ? error.name : 'unknown');
    res.status(500).json({ error: { code: 'internal_error', message: 'Unexpected server error.' } });
  });
  return testApp;
}

const PL_TEMPLATE = `<h2>Packing List {{documentNo}}</h2>
<p>Order {{orderNo}} · {{companyName}} · {{totalUsd}} · {{cartonCount}} cartons</p>
{{#lines}}<p>{{lineNumber}}. {{skuCode}} — {{productTitle}} × {{quantity}} = {{lineTotalUsd}} (HS {{hsCode}})</p>{{/lines}}
{{#cartons}}<p>Carton {{cartonNo}} ({{cartonType}}): {{itemsSummary}} · {{cbm}} CBM · {{grossWeightKg}} kg</p>{{/cartons}}
<p>Terms: {{terms}}</p>`;

const CI_TEMPLATE = `<h2>Commercial Invoice {{documentNo}}</h2>
<p>Buyer: {{companyName}} ({{companyCode}}) · {{buyerReference}}</p>
{{#lines}}<p>Line {{lineNumber}}: {{skuCode}} · {{customsName}} · HS {{hsCode}} · {{quantity}} × {{unitPriceUsd}} = {{lineTotalUsd}}</p>{{/lines}}
<p>Total {{totalUsd}} ({{totalCents}} cents)</p>`;

describeDb('P26 formal PDF documents, controlled template interpolation and download security', () => {
  beforeAll(async () => {
    if (!safeDatabase) return;
    await resetSchema();
    await runMigrations(databaseUrl());
    pool = createPool(databaseUrl());
    app = buildTestApp();
  }, 60_000);

  afterAll(async () => {
    if (!safeDatabase) return;
    await pool.end();
    await resetSchema();
  }, 60_000);

  it('rejects expressions, unknown variables and active content, and safely interpolates controlled variables', async () => {
    const adminUser = await createInternal(['admin']);
    const salesUser = await createInternal(['sales']);
    const admin = await signIn(adminUser);
    const sales = await signIn(salesUser);
    const fx = await seedDocOrder(admin.id, sales.id, 'ACME Trading {{orderNo}} <script>alert(1)</script>');

    // A template that exercises every controlled construct, including the
    // injection-looking company name (escaped / never re-interpolated).
    const created = await post(admin.agent, '/api/admin/fulfillment/document-templates', { docType: 'PL', name: 'Controlled PL' }, admin.csrf);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const templateId = created.body.template.id as string;

    const invalidBodies: Array<[string, string]> = [
      ['expression', '<p>{{orderNo + 1}}</p>'],
      ['property-path', '<p>{{order.total}}</p>'],
      ['unknown-variable', '<p>{{secretToken}}</p>'],
      ['unknown-block', '{{#if orderNo}}x{{/if}}'],
      ['nested-block', '{{#lines}}{{#cartons}}{{cartonNo}}{{/cartons}}{{/lines}}'],
      ['unclosed-block', '{{#lines}}{{skuCode}}'],
      ['mismatched-block', '{{#lines}}{{skuCode}}{{/cartons}}'],
      ['global-in-block', '{{#lines}}{{orderNo}}{{/lines}}'],
      ['triple-brace', '<p>{{{orderNo}}}</p>'],
      ['unclosed-token', '<p>{{orderNo</p>'],
      ['script-tag', '<script>alert(1)</script><p>{{orderNo}}</p>'],
      ['event-handler', '<img src="x" onerror="alert(1)"><p>{{orderNo}}</p>'],
      ['javascript-url', '<a href="javascript:alert(1)">x</a>'],
      ['iframe', '<iframe src="https://evil.example"></iframe>'],
      ['style-tag', '<style>body{display:none}</style>'],
    ];
    for (const [label, bodyTemplate] of invalidBodies) {
      const response = await post(admin.agent, `/api/admin/fulfillment/document-templates/${templateId}/versions`, { bodyFormat: 'HTML', bodyTemplate, changeNote: label }, admin.csrf);
      expect(response.status, `${label}: ${JSON.stringify(response.body)}`).toBe(400);
      expect(response.body.error.code, label).toBe('invalid_template_body');
    }

    const versionResponse = await post(admin.agent, `/api/admin/fulfillment/document-templates/${templateId}/versions`, { bodyFormat: 'HTML', bodyTemplate: PL_TEMPLATE, changeNote: 'controlled PL' }, admin.csrf);
    expect(versionResponse.status, JSON.stringify(versionResponse.body)).toBe(201);
    const versionId = versionResponse.body.version.id as string;
    expect((await post(admin.agent, `/api/admin/fulfillment/document-templates/versions/${versionId}/publish`, {}, admin.csrf)).status).toBe(200);

    // Defaults used by {{terms}} / exporter / consignee overrides.
    const defaults = await put(
      admin.agent,
      '/api/admin/fulfillment/business-defaults',
      {
        values: {
          exporter_name: 'AOKING Industrial Co., Ltd.',
          exporter_address: 'No.1 Export Road, Ningbo, China',
          notify_party: 'AOKING Logistics GmbH',
          bank_reference: 'BANK-REF-001',
          default_terms: 'FOB Ningbo; 30% deposit, 70% before shipment.',
        },
      },
      admin.csrf
    );
    expect(defaults.status).toBe(200);
    await packAndShipFacts(admin, fx, 'AK-S26');

    // A draft with note/terms/consignee so {{terms}} and the HTML parties use them.
    const generated = await post(admin.agent, `/api/admin/fulfillment/orders/${fx.orderId}/documents`, { docType: 'PL', templateVersionId: versionId, idempotencyKey: 'p26-pl-gen-0001' }, admin.csrf);
    expect(generated.status, JSON.stringify(generated.body)).toBe(201);
    const docId = generated.body.document.id as string;
    expect(generated.body.document).toMatchObject({ status: 'DRAFT', docType: 'PL', version: 1, mimeType: 'application/pdf', fileName: `${fx.orderNo}-PL-v1.pdf` });
    const edited = await patch(
      admin.agent,
      `/api/admin/fulfillment/documents/${docId}`,
      { note: 'draft note', terms: 'CIF Hamburg; inspected before loading.', consignee: { name: 'ACME Receiving GmbH', address: '1 Dock Street, Hamburg', contact: 'Jane Doe' } },
      admin.csrf
    );
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(edited.body.document.status).toBe('DRAFT');

    // Issue + publish + download the stored PDF and the HTML export.
    expect((await post(admin.agent, `/api/admin/fulfillment/documents/${docId}/issue`, { idempotencyKey: 'p26-pl-issue-0001' }, admin.csrf)).status).toBe(200);
    expect((await post(admin.agent, `/api/admin/fulfillment/documents/${docId}/publish`, { idempotencyKey: 'p26-pl-pub-0001' }, admin.csrf)).status).toBe(200);

    const pdfDownload = await downloadBuffer(admin.agent, `/api/admin/fulfillment/documents/${docId}/download`);
    expect(pdfDownload.status).toBe(200);
    expect(pdfDownload.headers['content-type']).toContain('application/pdf');
    expect(pdfDownload.headers['content-disposition']).toContain(`filename="${fx.orderNo}-PL-v1.pdf"`);
    expect(pdfDownload.body.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    const pdfInfo = inspectPdf(pdfDownload.body);
    expect(pdfInfo.valid, pdfInfo.reason).toBe(true);
    expect(pdfInfo.pageCount).toBeGreaterThanOrEqual(1);
    expect(pdfInfo.text).toContain('PACKING LIST');
    expect(pdfInfo.text).toContain(fx.orderNo);
    expect(pdfInfo.text).toContain(`${fx.orderNo}-PL-v1`);
    expect(pdfInfo.text).toContain('Carton C1');
    expect(pdfInfo.text).toContain('Carton C2');
    expect(pdfInfo.text).toContain('Battery Pack 24V');
    expect(pdfInfo.text).toContain('$4,000.00');
    expect(pdfInfo.text).toContain('CIF Hamburg; inspected before loading.');
    expect(pdfInfo.text).toContain('ACME Receiving GmbH');
    // Controlled value containing template syntax / script text is never
    // re-interpolated and never executed: PDF shows the literal braces/text.
    expect(pdfInfo.text).toContain('ACME Trading {{orderNo}}');
    expect(pdfInfo.text).toContain('<script>alert(1)</script>');
    // No raw expression/template tokens from the template remain unresolved.
    expect(pdfInfo.text).not.toContain('{{documentNo}}');
    expect(pdfInfo.text).not.toContain('{{lineTotalUsd}}');

    const htmlDownload = await admin.agent.get(`/api/admin/fulfillment/documents/${docId}/download?format=html`);
    expect(htmlDownload.status).toBe(200);
    expect(String(htmlDownload.headers['content-type'])).toContain('text/html');
    expect(htmlDownload.text).toContain('Packing List');
    expect(htmlDownload.text).toContain(fx.orderNo);
    // Script content from business data is HTML-escaped, never active markup.
    expect(htmlDownload.text).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(htmlDownload.text).not.toContain('<script>alert(1)</script>');
    expect(htmlDownload.text).toContain('ACME Trading {{orderNo}} ');
    expect(htmlDownload.text).toContain('CIF Hamburg; inspected before loading.');
    expect(htmlDownload.text).toContain('ACME Receiving GmbH');
    expect(htmlDownload.text).toContain('HS 8507600091');
    expect(htmlDownload.text).not.toContain('{{documentNo}}');
    expect(htmlDownload.text).not.toContain('{{cartonNo}}');

    // Invalid/unsupported format parameter.
    const badFormat = await admin.agent.get(`/api/admin/fulfillment/documents/${docId}/download?format=docx`);
    expect(badFormat.status).toBe(400);
    expect(badFormat.body.error.code).toBe('invalid_format');
  });

  it('renders PI/CI/PL PDFs, versions, permissions, customs print and legacy HTML compatibility', async () => {
    const adminUser = await createInternal(['admin']);
    const salesUser = await createInternal(['sales']);
    const otherSalesUser = await createInternal(['sales']);
    const admin = await signIn(adminUser);
    const sales = await signIn(salesUser);
    const otherSales = await signIn(otherSalesUser);
    const fx = await seedDocOrder(admin.id, sales.id, 'Global Buyer Ltd');
    const otherCompany = await createCustomerCompany(otherSales.id, 'Other Buyer Ltd');
    const otherCustomerAgent = await signInCustomer(otherCompany.customerUsername);
    const customerAgent = await signInCustomer(fx.customerUsername);
    await packAndShipFacts(admin, fx, 'AK-S26');

    const defaults = await put(
      admin.agent,
      '/api/admin/fulfillment/business-defaults',
      {
        values: {
          exporter_name: 'AOKING Industrial Co., Ltd.',
          exporter_address: 'No.1 Export Road, Ningbo, China',
          notify_party: 'AOKING Logistics GmbH',
          bank_reference: 'BANK-REF-001',
          default_terms: 'FOB Ningbo; 30% deposit, 70% before shipment.',
          buyer_reference: 'PO-7788',
        },
      },
      admin.csrf
    );
    expect(defaults.status).toBe(200);

    // --- PI (no template): standard print layout, real PDF, version flow -----
    const pi = await post(admin.agent, `/api/admin/fulfillment/orders/${fx.orderId}/documents`, { docType: 'PI', idempotencyKey: 'p26-pi-gen-0001' }, admin.csrf);
    expect(pi.status, JSON.stringify(pi.body)).toBe(201);
    const piId = pi.body.document.id as string;
    expect(pi.body.document).toMatchObject({ docType: 'PI', version: 1, status: 'DRAFT', mimeType: 'application/pdf', byteSize: expect.any(Number), fileName: `${fx.orderNo}-PI-v1.pdf` });

    // Drafts are not downloadable as issued documents (internal or customer).
    expect((await admin.agent.get(`/api/admin/fulfillment/documents/${piId}/download`)).status).toBe(409);
    expect((await customerAgent.get(`/api/customer/documents/${piId}/download`)).status).toBe(404);
    expect((await customerAgent.get(`/api/customer/orders/${fx.orderId}/documents`)).body.documents).toHaveLength(0);

    // DB storage facts: real PDF binary + matching checksum/size.
    const piRow = await pool.query<{ storage_key: string; storage_mime_type: string; storage_byte_size: number; checksum: string; snapshot_digest: string; snapshot: Record<string, unknown> }>(
      'SELECT storage_key, storage_mime_type, storage_byte_size, checksum, snapshot_digest, snapshot FROM order_documents WHERE id = $1',
      [piId]
    );
    expect(piRow.rows[0].storage_mime_type).toBe('application/pdf');
    expect(piRow.rows[0].storage_key).toMatch(/^private\/fulfillment\/documents\/[0-9a-f-]{36}\.pdf$/);
    const storedPdf = await import('node:fs/promises').then(fs => fs.readFile(path.join(mediaRoot, piRow.rows[0].storage_key)));
    expect(storedPdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(sha256(storedPdf)).toBe(piRow.rows[0].checksum);
    expect(storedPdf.length).toBe(piRow.rows[0].storage_byte_size);
    // Snapshot captures customs facts (SKU override wins over product default)
    // and the approved line amounts.
    const snapshotLines = piRow.rows[0].snapshot.lines as Array<Record<string, unknown>>;
    expect(snapshotLines[0]).toMatchObject({ skuCode: expect.stringMatching(/^AK-S26-/), quantity: 20, unitPriceCents: 20000, lineTotalCents: 400000 });
    expect(snapshotLines[0].customs).toMatchObject({ hsCode: '8507600091', nameEn: 'Lithium Battery Pack (SKU override)', nameZh: '锂电池组', material: 'ABS+PC', originCountry: 'CHN', unit: 'SET', usage: 'Power supply' });
    expect(piRow.rows[0].snapshot.totalCents).toBe(400000);
    expect(piRow.rows[0].snapshot.template).toBeNull();

    const draftPdfInfo = inspectPdf(storedPdf);
    expect(draftPdfInfo.valid, draftPdfInfo.reason).toBe(true);
    expect(draftPdfInfo.text).toContain('PROFORMA INVOICE');
    expect(draftPdfInfo.text).toContain('DRAFT — NOT ISSUED');
    expect(draftPdfInfo.text).toContain(fx.orderNo);
    expect(draftPdfInfo.text).toContain('AOKING Industrial Co., Ltd.');
    expect(draftPdfInfo.text).toContain('Global Buyer Ltd');
    expect(draftPdfInfo.text).toContain('Hapag-Lloyd');
    expect(draftPdfInfo.text).toContain('$4,000.00');
    expect(draftPdfInfo.text).toContain('Battery Pack 24V');
    expect(draftPdfInfo.text).not.toContain('CUSTOMS INFORMATION');

    // PATCH allowlist: immutable snapshot fields (lines/totals/template) are rejected.
    for (const forbidden of [
      { snapshot: { lines: [] } },
      { snapshot: { totalCents: 1 } },
      { snapshot: { template: { bodyTemplate: '<script>alert(1)</script>' } } },
      { snapshot: { customs: { destinationCountry: 'XXX' } } },
      { status: 'ISSUED' },
    ]) {
      const attempt = await patch(admin.agent, `/api/admin/fulfillment/documents/${piId}`, forbidden, admin.csrf);
      expect(attempt.status, JSON.stringify(forbidden)).toBe(400);
      expect(attempt.body.error.code).toBe('document_field_not_editable');
    }
    // Issue + publish refresh the stored PDF (status/issuer) and expose it.
    const issued = await post(admin.agent, `/api/admin/fulfillment/documents/${piId}/issue`, { idempotencyKey: 'p26-pi-issue-0001' }, admin.csrf);
    expect(issued.status, JSON.stringify(issued.body)).toBe(200);
    expect(issued.body.document.status).toBe('ISSUED');
    const afterIssueRow = await pool.query<{ checksum: string; storage_byte_size: number }>('SELECT checksum, storage_byte_size FROM order_documents WHERE id = $1', [piId]);
    expect(afterIssueRow.rows[0].checksum).not.toBe(piRow.rows[0].checksum);
    const issuedPdf = await downloadBuffer(admin.agent, `/api/admin/fulfillment/documents/${piId}/download`);
    expect(issuedPdf.status).toBe(200);
    expect(sha256(issuedPdf.body)).toBe(afterIssueRow.rows[0].checksum);
    const issuedInfo = inspectPdf(issuedPdf.body);
    expect(issuedInfo.valid, issuedInfo.reason).toBe(true);
    expect(issuedInfo.text).toContain('ISSUED');
    expect(issuedInfo.text).not.toContain('DRAFT — NOT ISSUED');
    expect(issuedInfo.text).toContain(adminUser.email);

    expect((await post(admin.agent, `/api/admin/fulfillment/documents/${piId}/publish`, { idempotencyKey: 'p26-pi-pub-0001' }, admin.csrf)).status).toBe(200);
    // Customer sees and downloads only published documents of its own company.
    const customerDocs = await customerAgent.get(`/api/customer/orders/${fx.orderId}/documents`);
    expect(customerDocs.status).toBe(200);
    expect(customerDocs.body.documents).toHaveLength(1);
    expect(customerDocs.body.documents[0]).toMatchObject({ id: piId, docType: 'PI', version: 1, documentNo: `${fx.orderNo}-PI-v1`, mimeType: 'application/pdf' });
    const customerPdf = await downloadBuffer(customerAgent, `/api/customer/documents/${piId}/download`);
    expect(customerPdf.status).toBe(200);
    expect(customerPdf.headers['content-type']).toContain('application/pdf');
    expect(inspectPdf(customerPdf.body).text).toContain('PROFORMA INVOICE');
    expect((await otherCustomerAgent.get(`/api/customer/documents/${piId}/download`)).status).toBe(404);
    expect((await otherCustomerAgent.get(`/api/customer/orders/${fx.orderId}/documents`)).status).toBe(404);
    // Internal salesperson outside the current assignment cannot read/download.
    expect((await otherSales.agent.get(`/api/admin/fulfillment/documents/${piId}/download`)).status).toBe(404);
    // Audit rows record both internal and customer downloads.
    const downloadAudits = await pool.query<{ action: string; details: Record<string, unknown> }>(
      "SELECT action, details FROM audit_logs WHERE target_id = $1 AND action IN ('DOCUMENT_DOWNLOADED','CUSTOMER_DOCUMENT_DOWNLOADED') ORDER BY created_at",
      [piId]
    );
    expect(downloadAudits.rows.map(row => row.action)).toEqual(expect.arrayContaining(['DOCUMENT_DOWNLOADED', 'CUSTOMER_DOCUMENT_DOWNLOADED']));

    // Issued documents can no longer be edited at all.
    const issuedEdit = await patch(admin.agent, `/api/admin/fulfillment/documents/${piId}`, { note: 'late edit' }, admin.csrf);
    expect(issuedEdit.status).toBe(409);
    expect(issuedEdit.body.error.code).toBe('document_not_editable');

    // --- CI with template + customs facts; CI amount integrity -----------------
    const ciTemplate = await post(admin.agent, '/api/admin/fulfillment/document-templates', { docType: 'CI', name: 'Controlled CI' }, admin.csrf);
    const ciTemplateId = ciTemplate.body.template.id as string;
    const ciVersion = await post(admin.agent, `/api/admin/fulfillment/document-templates/${ciTemplateId}/versions`, { bodyFormat: 'HTML', bodyTemplate: CI_TEMPLATE, changeNote: 'CI v1' }, admin.csrf);
    expect(ciVersion.status, JSON.stringify(ciVersion.body)).toBe(201);
    await post(admin.agent, `/api/admin/fulfillment/document-templates/versions/${ciVersion.body.version.id}/publish`, {}, admin.csrf);

    // CI amount mismatch is rejected against the approved final total.
    await pool.query('UPDATE orders SET final_total_cents = 399999 WHERE id = $1', [fx.orderId]);
    const mismatch = await post(admin.agent, `/api/admin/fulfillment/orders/${fx.orderId}/documents`, { docType: 'CI', templateVersionId: ciVersion.body.version.id, idempotencyKey: 'p26-ci-mismatch-0001' }, admin.csrf);
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error.code).toBe('ci_amount_mismatch');
    await pool.query('UPDATE orders SET final_total_cents = 400000 WHERE id = $1', [fx.orderId]);

    const ci = await post(admin.agent, `/api/admin/fulfillment/orders/${fx.orderId}/documents`, { docType: 'CI', templateVersionId: ciVersion.body.version.id, idempotencyKey: 'p26-ci-gen-0001' }, admin.csrf);
    expect(ci.status, JSON.stringify(ci.body)).toBe(201);
    const ciId = ci.body.document.id as string;
    await post(admin.agent, `/api/admin/fulfillment/documents/${ciId}/issue`, { idempotencyKey: 'p26-ci-issue-0001' }, admin.csrf);
    await post(admin.agent, `/api/admin/fulfillment/documents/${ciId}/publish`, { idempotencyKey: 'p26-ci-pub-0001' }, admin.csrf);
    const ciPdf = await downloadBuffer(admin.agent, `/api/admin/fulfillment/documents/${ciId}/download`);
    expect(ciPdf.status).toBe(200);
    const ciInfo = inspectPdf(ciPdf.body);
    expect(ciInfo.valid, ciInfo.reason).toBe(true);
    expect(ciInfo.text).toContain('COMMERCIAL INVOICE');
    expect(ciInfo.text).toContain('Commercial Invoice');
    expect(ciInfo.text).toContain('HS Code');
    expect(ciInfo.text).toContain('8507600091');
    expect(ciInfo.text).toContain('Lithium Battery Pack (SKU override)');
    expect(ciInfo.text).toContain('CUSTOMS INFORMATION');
    expect(ciInfo.text).toContain('PO-7788');
    expect(ciInfo.text).toContain('$4,000.00');
    expect(ciInfo.text).toContain('DECLARATION ELEMENTS');
    expect(ciInfo.text).toContain('brand: AOKING');
    const ciHtml = await admin.agent.get(`/api/admin/fulfillment/documents/${ciId}/download?format=html`);
    expect(ciHtml.text).toContain('Commercial Invoice');
    expect(ciHtml.text).toContain('Lithium Battery Pack (SKU override)');
    expect(ciHtml.text).toContain('AOKING/DEU/C1');
    expect(ciHtml.text).toContain('abs+pc'.toUpperCase());
    // (customs material is rendered as-is in HTML)
    expect(ciHtml.text).toContain('ABS+PC');
    expect(ciHtml.text).toContain('Declaration elements');
    expect(ciHtml.text).toContain('brand: AOKING');

    // --- PL with template, then supersede to v2 (template copied, old shows SUPERSEDED) ---
    const plTemplate = await post(admin.agent, '/api/admin/fulfillment/document-templates', { docType: 'PL', name: 'Controlled PL' }, admin.csrf);
    const plTemplateId = plTemplate.body.template.id as string;
    const plVersion = await post(admin.agent, `/api/admin/fulfillment/document-templates/${plTemplateId}/versions`, { bodyFormat: 'HTML', bodyTemplate: PL_TEMPLATE, changeNote: 'PL v1' }, admin.csrf);
    expect(plVersion.status).toBe(201);
    await post(admin.agent, `/api/admin/fulfillment/document-templates/versions/${plVersion.body.version.id}/publish`, {}, admin.csrf);
    const pl = await post(admin.agent, `/api/admin/fulfillment/orders/${fx.orderId}/documents`, { docType: 'PL', templateVersionId: plVersion.body.version.id, idempotencyKey: 'p26-pl2-gen-0001' }, admin.csrf);
    expect(pl.status, JSON.stringify(pl.body)).toBe(201);
    const plId = pl.body.document.id as string;
    await post(admin.agent, `/api/admin/fulfillment/documents/${plId}/issue`, { idempotencyKey: 'p26-pl2-issue-0001' }, admin.csrf);
    await post(admin.agent, `/api/admin/fulfillment/documents/${plId}/publish`, { idempotencyKey: 'p26-pl2-pub-0001' }, admin.csrf);
    const plPdf = await downloadBuffer(admin.agent, `/api/admin/fulfillment/documents/${plId}/download`);
    const plInfo = inspectPdf(plPdf.body);
    expect(plInfo.valid, plInfo.reason).toBe(true);
    expect(plInfo.text).toContain('PACKING LIST');
    expect(plInfo.text).toContain('Carton C1');
    expect(plInfo.text).toContain('Carton C2');
    expect(plInfo.text).toContain('x 12');
    expect(plInfo.text).toContain('x 8');
    expect(plInfo.text).toContain('AOKING/DEU/C2');
    expect(plInfo.text).toContain('0.072');
    const plOldRow = await pool.query<{ snapshot_digest: string; version: number }>('SELECT snapshot_digest, version FROM order_documents WHERE id = $1', [plId]);

    const superseded = await post(admin.agent, `/api/admin/fulfillment/documents/${plId}/supersede`, { idempotencyKey: 'p26-pl2-super-0001', note: 'corrected marks' }, admin.csrf);
    expect(superseded.status, JSON.stringify(superseded.body)).toBe(201);
    const plV2Id = superseded.body.document.id as string;
    expect(superseded.body.document).toMatchObject({ docType: 'PL', version: 2, status: 'DRAFT', supersedesDocumentId: plId, documentNo: `${fx.orderNo}-PL-v2`, mimeType: 'application/pdf' });
    const oldRowAfter = await pool.query<{ status: string; snapshot_digest: string; storage_key: string }>('SELECT status, snapshot_digest, storage_key FROM order_documents WHERE id = $1', [plId]);
    expect(oldRowAfter.rows[0].status).toBe('SUPERSEDED');
    // The old snapshot is immutable; its stored artefact now shows SUPERSEDED.
    expect(oldRowAfter.rows[0].snapshot_digest).toBe(plOldRow.rows[0].snapshot_digest);
    const oldPdf = await downloadBuffer(admin.agent, `/api/admin/fulfillment/documents/${plId}/download?format=pdf`);
    expect(oldPdf.status).toBe(200);
    const oldInfo = inspectPdf(oldPdf.body);
    expect(oldInfo.valid, oldInfo.reason).toBe(true);
    expect(oldInfo.text).toContain('SUPERSEDED');
    expect(oldInfo.text).toContain(`${fx.orderNo}-PL-v1`);

    // v2 is a draft: not customer-visible; once issued+published, both versions
    // are available and v2 carries the copied template + the note.
    expect((await customerAgent.get(`/api/customer/documents/${plV2Id}/download`)).status).toBe(404);
    await post(admin.agent, `/api/admin/fulfillment/documents/${plV2Id}/issue`, { idempotencyKey: 'p26-pl2-issue-v2' }, admin.csrf);
    await post(admin.agent, `/api/admin/fulfillment/documents/${plV2Id}/publish`, { idempotencyKey: 'p26-pl2-pub-v2' }, admin.csrf);
    const v2Pdf = await downloadBuffer(customerAgent, `/api/customer/documents/${plV2Id}/download`);
    expect(v2Pdf.status).toBe(200);
    const v2Info = inspectPdf(v2Pdf.body);
    expect(v2Info.valid, v2Info.reason).toBe(true);
    expect(v2Info.text).toContain(`${fx.orderNo}-PL-v2`);
    expect(v2Info.text).toContain('Packing List');
    expect(v2Info.text).toContain('Carton C1');
    expect(v2Info.text).toContain('corrected marks');
    const v2Html = await customerAgent.get(`/api/customer/documents/${plV2Id}/download?format=html`);
    expect(v2Html.status).toBe(200);
    expect(v2Html.text).toContain('Packing List');
    expect(v2Html.text).toContain('Carton C1');
    const customerDocList = await customerAgent.get(`/api/customer/orders/${fx.orderId}/documents`);
    const plVersions = (customerDocList.body.documents as Array<{ docType: string; version: number; status: string }>).filter(doc => doc.docType === 'PL');
    expect(plVersions.map(doc => `${doc.version}:${doc.status}`)).toEqual(['2:ISSUED', '1:SUPERSEDED']);

    // --- Customs declaration print (print-only, no new document version) ------
    const docsBefore = await pool.query<{ n: number }>('SELECT COUNT(*)::int AS n FROM order_documents WHERE order_id = $1', [fx.orderId]);
    const customs = await downloadBuffer(admin.agent, `/api/admin/fulfillment/orders/${fx.orderId}/customs-print`);
    expect(customs.status).toBe(200);
    expect(customs.headers['content-type']).toContain('application/pdf');
    expect(customs.headers['content-disposition']).toContain(`filename="${fx.orderNo}-CUSTOMS.pdf"`);
    expect(customs.body.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    const customsInfo = inspectPdf(customs.body);
    expect(customsInfo.valid, customsInfo.reason).toBe(true);
    expect(customsInfo.pageCount).toBeGreaterThanOrEqual(1);
    expect(customsInfo.text).toContain('CUSTOMS DECLARATION PRINT');
    expect(customsInfo.text).toContain('8507600091');
    expect(customsInfo.text).toContain('Lithium Battery Pack');
    expect(customsInfo.text).toContain('override)');
    expect(customsInfo.text).toContain('ABS+PC');
    expect(customsInfo.text).toContain('CHN');
    expect(customsInfo.text).toContain('brand: AOKING');
    expect(customsInfo.text).toContain('AOKING/DEU/C1');
    expect(customsInfo.text).toContain('Global Buyer Ltd');
    expect(customsInfo.text).toContain('$4,000.00');
    const docsAfter = await pool.query<{ n: number }>('SELECT COUNT(*)::int AS n FROM order_documents WHERE order_id = $1', [fx.orderId]);
    expect(docsAfter.rows[0].n).toBe(docsBefore.rows[0].n);
    expect((await customerAgent.get(`/api/admin/fulfillment/orders/${fx.orderId}/customs-print`)).status).toBe(403);
    const customsAudit = await pool.query<{ action: string }>(
      "SELECT action FROM audit_logs WHERE action = 'CUSTOMS_PRINT_DOWNLOADED' AND target_id = $1",
      [fx.orderId]
    );
    expect(customsAudit.rows).toHaveLength(1);
    // A salesperson outside the current assignment cannot print customs docs.
    expect((await otherSales.agent.get(`/api/admin/fulfillment/orders/${fx.orderId}/customs-print`)).status).toBe(404);

    // --- Legacy HTML document row: native HTML stays HTML, PDF is rendered on demand ---
    const legacyId = randomUUID();
    const legacyDocNo = `${fx.orderNo}-PI-v9`;
    const legacySnapshot = {
      docType: 'PI',
      version: 9,
      documentNo: legacyDocNo,
      orderId: fx.orderId,
      orderNo: fx.orderNo,
      orderStatus: 'CONFIRMED',
      company: { id: fx.companyId, code: 'C600000', name: 'Global Buyer Ltd' },
      currency: 'USD',
      lines: [{ lineNumber: 1, skuCode: 'AK-S26-LEGACY', productCode: 'AK-P26', productTitle: 'Legacy Product', colorName: 'Black', quantity: 2, unitPriceCents: 5000, lineTotalCents: 10000 }],
      totalCents: 10000,
      packing: { cartons: [] },
      logistics: null,
      businessDefaults: { exporter_name: 'Legacy Exporter' },
      templateVersionId: null,
      generatedAt: '2026-12-01T00:00:00.000Z',
    };
    const legacyDigest = sha256(Buffer.from(JSON.stringify(legacySnapshot)));
    const legacyHtml = '<!doctype html><html><body><h1>LEGACY PROFORMA INVOICE</h1><p>Legacy HTML snapshot</p></body></html>';
    const legacyKey = `private/fulfillment/documents/${legacyId}.html`;
    const legacyDir = path.join(mediaRoot, 'private', 'fulfillment', 'documents');
    await mkdir(legacyDir, { recursive: true, mode: 0o700 });
    await writeFile(path.join(legacyDir, `${legacyId}.html`), legacyHtml, { mode: 0o600 });
    await pool.query(
      `INSERT INTO order_documents
        (id, order_id, company_id, doc_type, version, status, document_no, snapshot, snapshot_digest,
         storage_key, storage_mime_type, storage_byte_size, checksum, issued_by_user_id, issued_by_label,
         issued_at, published_to_customer, published_at, published_by_user_id, created_by_user_id, created_at, updated_at)
       VALUES ($1, $2, $3, 'PI', 9, 'ISSUED', $4, $5::jsonb, $6, $7, 'text/html', $8, $9, $10, 'Legacy Issuer',
               now(), true, now(), $10, $10, now(), now())`,
      [legacyId, fx.orderId, fx.companyId, legacyDocNo, JSON.stringify(legacySnapshot), legacyDigest, legacyKey, Buffer.byteLength(legacyHtml), sha256(Buffer.from(legacyHtml)), admin.id]
    );
    const legacyNative = await downloadBuffer(admin.agent, `/api/admin/fulfillment/documents/${legacyId}/download`);
    expect(legacyNative.status).toBe(200);
    expect(legacyNative.headers['content-type']).toContain('text/html');
    expect(legacyNative.body.toString('utf8')).toContain('LEGACY PROFORMA INVOICE');
    const legacyPdf = await downloadBuffer(admin.agent, `/api/admin/fulfillment/documents/${legacyId}/download?format=pdf`);
    expect(legacyPdf.status).toBe(200);
    expect(legacyPdf.headers['content-type']).toContain('application/pdf');
    const legacyPdfInfo = inspectPdf(legacyPdf.body);
    expect(legacyPdfInfo.valid, legacyPdfInfo.reason).toBe(true);
    expect(legacyPdfInfo.text).toContain('PROFORMA INVOICE');
    expect(legacyPdfInfo.text).toContain(legacyDocNo);
    expect(legacyPdfInfo.text).toContain('AK-S26-LEGACY');
    expect(legacyPdfInfo.text).toContain('$100.00');
    const legacyCustomer = await downloadBuffer(customerAgent, `/api/customer/documents/${legacyId}/download?format=pdf`);
    expect(legacyCustomer.status).toBe(200);
    expect(inspectPdf(legacyCustomer.body).text).toContain('AK-S26-LEGACY');
  });
});
