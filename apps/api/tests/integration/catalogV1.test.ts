import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Express } from 'express';
import pg from 'pg';
import request, { type Response as SupertestResponse } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import type { AuthConfig } from '../../src/auth/types.js';
import { hashPassword } from '../../src/auth/password.js';
import { createPool } from '../../src/db/pool.js';
import { checkReadiness } from '../../src/db/readiness.js';
import { runMigrations } from '../../src/db/migrate.js';
import { assertSafeTestDatabase } from '../support/testDatabaseSafety.js';
import {
  TEST_SECURITY_KEY,
  ensureInternalMfaEnrollment,
  prepareInternalSecondFactor,
} from '../support/internalMfa.js';

/**
 * P03–P07 V1 backend integration coverage: translations/packaging/history,
 * granular permissions + publish conditions, image match/batch confirmation,
 * product imports (preview/diff/commit/staleness/publish protection), and
 * stock-count discrepancy + SKU freeze blocking on cart/order/plan flows.
 */

const { Client, Pool } = pg;
const safeDatabase = process.env.TEST_DATABASE_URL
  ? assertSafeTestDatabase(process.env.TEST_DATABASE_URL)
  : null;
const describeDb = safeDatabase ? describe : describe.skip;
const databaseUrl = () => safeDatabase!.databaseUrl;

const PASSWORD = 'TestPass123!Strong';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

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
let salesUserId = '';
let companyId = '';
let warehouseId = '';

const EMAILS = {
  admin: 'v1.admin@example.test',
  content: 'v1.content@example.test',
  price: 'v1.price@example.test',
  publish: 'v1.publish@example.test',
  media: 'v1.media@example.test',
  importer: 'v1.importer@example.test',
  stock: 'v1.stock@example.test',
  sales: 'v1.sales@example.test',
  manager: 'v1.manager@example.test',
};
const CUSTOMER_USERNAME = 'AK000901A';

async function resetSchema(): Promise<void> {
  const client = new Client({ connectionString: databaseUrl() });
  await client.connect();
  await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await client.end();
}

async function createInternal(
  name: string,
  email: string,
  roles: string[],
  extraPermissions: string[] = []
): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO internal_users
      (id, name, email, password_hash, must_change_password, status, created_at, updated_at)
     VALUES ($1, $2, $3, $4, false, 'active', now(), now())`,
    [id, name, email.toLowerCase(), await hashPassword(PASSWORD)]
  );
  for (const role of roles) {
    await pool.query('INSERT INTO internal_user_roles (internal_user_id, role_id) VALUES ($1, $2)', [id, role]);
  }
  for (const permission of extraPermissions) {
    await pool.query(
      'INSERT INTO internal_user_permissions (internal_user_id, permission_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [id, permission]
    );
  }
  await ensureInternalMfaEnrollment(pool, id, email.toLowerCase());
  return id;
}

async function csrf(agent: TestAgent): Promise<string> {
  const response = await agent.get('/api/auth/csrf');
  expect(response.status).toBe(200);
  return response.body.csrfToken as string;
}

async function login(username: string): Promise<LoggedIn> {
  const agent = request.agent(app);
  const token = await csrf(agent);
  const totpCode = username.includes('@')
    ? await prepareInternalSecondFactor(pool, username)
    : undefined;
  const response = await agent
    .post('/api/auth/login')
    .set('X-CSRF-Token', token)
    .send({ username, password: PASSWORD, ...(totpCode ? { totpCode } : {}) });
  expect(response.status).toBe(200);
  return { agent, csrf: token };
}

function post(agent: TestAgent, pathName: string, body: unknown, token: string) {
  return agent.post(pathName).set('X-CSRF-Token', token).send(body as object);
}
function patch(agent: TestAgent, pathName: string, body: unknown, token: string) {
  return agent.patch(pathName).set('X-CSRF-Token', token).send(body as object);
}
function put(agent: TestAgent, pathName: string, body: unknown, token: string) {
  return agent.put(pathName).set('X-CSRF-Token', token).send(body as object);
}
function del(agent: TestAgent, pathName: string, token: string) {
  return agent.delete(pathName).set('X-CSRF-Token', token);
}

async function uploadImage(
  actor: LoggedIn,
  productId: string,
  query = '',
  buffer: Buffer = PNG,
  mime = 'image/png'
): Promise<SupertestResponse> {
  return actor.agent
    .post(`/api/admin/catalog/products/${productId}/images${query}`)
    .set('X-CSRF-Token', actor.csrf)
    .set('Content-Type', mime)
    .send(buffer);
}

async function createProduct(actor: LoggedIn, overrides: Record<string, unknown> = {}) {
  const response = await post(
    actor.agent,
    '/api/admin/catalog/products',
    {
      brandId: 'brand-aoking',
      productCode: `V1-${randomUUID().slice(0, 8).toUpperCase()}`,
      title: 'V1 测试商品',
      titleEn: 'V1 Test Product',
      category: 'Business Backpacks',
      material: 'Polyester',
      capacityOrSize: '20L',
      ...overrides,
    },
    actor.csrf
  );
  expect(response.status).toBe(201);
  return response.body.product as Record<string, any>;
}

async function createSku(actor: LoggedIn, productId: string, overrides: Record<string, unknown> = {}) {
  const response = await post(
    actor.agent,
    `/api/admin/catalog/products/${productId}/skus`,
    {
      skuCode: `V1-SKU-${randomUUID().slice(0, 8).toUpperCase()}`,
      colorName: '哑光黑',
      colorNameEn: 'Matte Black',
      colorHex: '#1c1c1e',
      basePriceCents: 3800,
      ...overrides,
    },
    actor.csrf
  );
  return response;
}

async function loggedInInternal(): Promise<Record<keyof typeof EMAILS, LoggedIn>> {
  const result = {} as Record<keyof typeof EMAILS, LoggedIn>;
  for (const key of Object.keys(EMAILS) as Array<keyof typeof EMAILS>) {
    result[key] = await login(EMAILS[key]);
  }
  return result;
}

describeDb('V1 P03–P07 catalogue, media, imports, discrepancy and freeze backend', () => {
  let actors: Record<keyof typeof EMAILS, LoggedIn>;
  let customer: LoggedIn;

  beforeAll(async () => {
    if (!safeDatabase) return;
    await resetSchema();
    await runMigrations(databaseUrl());
    pool = createPool(databaseUrl());
    mediaRoot = await mkdtemp(path.join(tmpdir(), 'aoking-v1-media-'));
    app = createApp({ checkReadiness: () => checkReadiness(pool), auth: { pool, config }, mediaRoot });

    adminId = await createInternal('V1 Admin', EMAILS.admin, ['admin']);
    salesUserId = await createInternal('V1 Sales', EMAILS.sales, ['sales']);
    await createInternal('V1 Content', EMAILS.content, ['sales'], ['catalog.write']);
    await createInternal('V1 Price', EMAILS.price, ['sales'], ['pricing.base.write']);
    await createInternal('V1 Publish', EMAILS.publish, ['sales'], ['catalog.publish']);
    await createInternal('V1 Media', EMAILS.media, ['sales'], ['media.write']);
    await createInternal('V1 Importer', EMAILS.importer, ['sales'], ['catalog.write', 'pricing.base.write']);
    await createInternal('V1 Stock', EMAILS.stock, ['sales'], ['inventory.adjust']);
    await createInternal('V1 Manager', EMAILS.manager, ['business_admin']);

    companyId = randomUUID();
    const customerId = randomUUID();
    await pool.query(
      `INSERT INTO customer_companies
        (id, customer_code, short_name, country_alpha3, assigned_sales_user_id, status, created_at, updated_at)
       VALUES ($1, 'C000901', 'V1 Customer', 'USA', $2, 'active', now(), now())`,
      [companyId, salesUserId]
    );
    await pool.query(
      `INSERT INTO customer_users
        (id, company_id, username, account_letter, password_hash, must_change_password, status, created_at, updated_at)
       VALUES ($1, $2, $3, 'A', $4, false, 'active', now(), now())`,
      [customerId, companyId, CUSTOMER_USERNAME, await hashPassword(PASSWORD)]
    );
    await pool.query("INSERT INTO brand_grants (company_id, brand_id) VALUES ($1, 'brand-aoking')", [companyId]);

    actors = await loggedInInternal();
    customer = await login(CUSTOMER_USERNAME);

    const warehouse = await post(
      actors.admin.agent,
      '/api/admin/warehouses',
      { code: 'WH-V1', name: 'V1 仓', nameEn: 'V1 Warehouse' },
      actors.admin.csrf
    );
    expect(warehouse.status).toBe(201);
    warehouseId = warehouse.body.warehouse.id;
  }, 120_000);

  afterAll(async () => {
    if (!safeDatabase) return;
    await pool.end();
    await resetSchema();
    if (mediaRoot) await rm(mediaRoot, { recursive: true, force: true });
  }, 30_000);

  // --- P03 -----------------------------------------------------------------
  it('P03: product/SKU translations, packaging defaults/overrides, and unified history', async () => {
    const admin = actors.admin;
    const created = await post(
      admin.agent,
      '/api/admin/catalog/products',
      {
        brandId: 'brand-aoking',
        productCode: 'V1-P03',
        title: '中文品名',
        titleEn: 'English Name',
        description: '中文描述',
        descriptionEn: 'English description',
        category: 'Business Backpacks',
        style: 'Business',
        material: 'Polyester',
        capacityOrSize: '20L',
        translations: {
          'zh-CN': {
            title: '中文品名',
            description: '中文描述',
            style: '商务',
            material: '聚酯',
            capacityOrSize: '20L',
            category: '商务包',
          },
          es: {
            title: 'Nombre ES',
            description: 'Descripción ES',
            style: 'Negocio',
            material: 'Poliéster',
            capacityOrSize: '20L',
            category: 'Mochilas',
          },
        },
      },
      admin.csrf
    );
    expect(created.status).toBe(201);
    const product = created.body.product;
    expect(product.style).toBe('Business');
    expect(product.translations['zh-CN']).toMatchObject({ title: '中文品名', style: '商务' });
    expect(product.translations.es.title).toBe('Nombre ES');
    expect(product.packaging).toMatchObject({
      packagingType: '',
      unitsPerCarton: null,
      cartonCbm: null,
      declarationElements: {},
    });

    const skuResponse = await createSku(admin, product.id, {
      skuCode: 'V1-P03-BLK',
      translations: { es: { colorName: 'Negro' } },
    });
    expect(skuResponse.status).toBe(201);
    const sku = skuResponse.body.sku;
    expect(sku.translations.es).toEqual({ colorName: 'Negro' });
    expect(sku.packaging).toBeNull();
    expect(sku.effectivePackaging.packagingType).toBe('');

    // Product packaging defaults.
    const productPackaging = await put(
      admin.agent,
      `/api/admin/catalog/products/${product.id}/packaging`,
      {
        packagingType: 'Carton',
        unitsPerCarton: 20,
        cartonLengthCm: 60,
        cartonWidthCm: 40,
        cartonHeightCm: 30,
        cartonGrossWeightKg: 12.5,
        cartonNetWeightKg: 11.8,
        hsCode: '4202920000',
        customsNameEn: 'Backpack',
        customsNameZh: '双肩包',
        customsOriginCountry: 'chn',
        declarationElements: { material: 'polyester' },
      },
      admin.csrf
    );
    expect(productPackaging.status).toBe(200);
    expect(productPackaging.body.packaging).toMatchObject({
      packagingType: 'Carton',
      unitsPerCarton: 20,
      cartonCbm: 0.072,
      customsOriginCountry: 'CHN',
      declarationElements: { material: 'polyester' },
    });
    const grossBelowNet = await put(
      admin.agent,
      `/api/admin/catalog/products/${product.id}/packaging`,
      { cartonGrossWeightKg: 1, cartonNetWeightKg: 2 },
      admin.csrf
    );
    expect(grossBelowNet.status).toBe(400);
    expect(grossBelowNet.body.error.code).toBe('invalid_packaging');
    const badOrigin = await put(
      admin.agent,
      `/api/admin/catalog/products/${product.id}/packaging`,
      { customsOriginCountry: 'CHINA' },
      admin.csrf
    );
    expect(badOrigin.status).toBe(400);

    // SKU override: overrides only the given fields; '' explicitly clears.
    const override = await put(
      admin.agent,
      `/api/admin/catalog/skus/${sku.id}/packaging`,
      { packagingType: 'Polybag', cartonLengthCm: 70, hsCode: '' },
      admin.csrf
    );
    expect(override.status).toBe(200);
    expect(override.body.packaging).toMatchObject({
      packagingType: 'Polybag',
      cartonLengthCm: 70,
      hsCode: '',
      customsNameEn: null,
      unitsPerCarton: null,
    });
    expect(override.body.effectivePackaging).toMatchObject({
      packagingType: 'Polybag',
      cartonLengthCm: 70,
      cartonWidthCm: 40,
      hsCode: '',
      customsNameEn: 'Backpack',
      cartonCbm: 0.084,
    });
    // null restores inheritance for that field.
    const inherited = await put(
      admin.agent,
      `/api/admin/catalog/skus/${sku.id}/packaging`,
      { cartonLengthCm: null },
      admin.csrf
    );
    expect(inherited.status).toBe(200);
    expect(inherited.body.packaging.cartonLengthCm).toBeNull();
    expect(inherited.body.effectivePackaging.cartonCbm).toBe(0.072);

    const effectiveProduct = await admin.agent.get(
      `/api/admin/catalog/products/${product.id}/packaging/effective`
    );
    expect(effectiveProduct.status).toBe(200);
    expect(effectiveProduct.body.skus[0]).toMatchObject({ skuCode: 'V1-P03-BLK' });
    expect(effectiveProduct.body.skus[0].effectivePackaging.packagingType).toBe('Polybag');
    const effectiveSku = await admin.agent.get(`/api/admin/catalog/skus/${sku.id}/packaging/effective`);
    expect(effectiveSku.status).toBe(200);
    expect(effectiveSku.body.effectivePackaging.customsNameEn).toBe('Backpack');

    // Translation endpoints: upsert fr, delete es; taxonomy categories.
    const fr = await put(
      admin.agent,
      `/api/admin/catalog/products/${product.id}/translations`,
      { translations: { fr: { title: 'Nom FR', description: 'Description FR' } } },
      admin.csrf
    );
    expect(fr.status).toBe(200);
    expect(fr.body.translations.fr.title).toBe('Nom FR');
    const removed = await del(admin.agent, `/api/admin/catalog/products/${product.id}/translations/es`, admin.csrf);
    expect(removed.status).toBe(200);
    expect(removed.body.translations.es).toBeUndefined();
    expect(removed.body.translations['zh-CN'].title).toBe('中文品名');

    const skuTranslation = await put(
      admin.agent,
      `/api/admin/catalog/skus/${sku.id}/translations`,
      { translations: { fr: { colorName: 'Noir mat' } } },
      admin.csrf
    );
    expect(skuTranslation.status).toBe(200);
    expect(skuTranslation.body.translations.fr.colorName).toBe('Noir mat');
    const badLocale = await put(
      admin.agent,
      `/api/admin/catalog/products/${product.id}/translations`,
      { translations: { de: { title: 'Nein' } } },
      admin.csrf
    );
    expect(badLocale.status).toBe(400);
    expect(badLocale.body.error.code).toBe('invalid_locale');

    const categoryTranslation = await put(
      admin.agent,
      `/api/admin/catalog/categories/${encodeURIComponent('Business Backpacks')}/translations`,
      { translations: { es: 'Mochilas de negocios' } },
      admin.csrf
    );
    expect(categoryTranslation.status).toBe(200);
    const categories = await admin.agent.get('/api/admin/catalog/categories');
    expect(categories.status).toBe(200);
    const backpackCategory = categories.body.categories.find(
      (row: { key: string }) => row.key === 'Business Backpacks'
    );
    expect(backpackCategory.translations.es).toBe('Mochilas de negocios');

    // Unified history: product create, defaults, override, translation events.
    const history = await admin.agent.get(`/api/admin/catalog/products/${product.id}/history`);
    expect(history.status).toBe(200);
    const eventTypes = history.body.events.map((event: { entityType: string }) => event.entityType);
    expect(eventTypes).toContain('PRODUCT');
    expect(eventTypes).toContain('PACKAGING_DEFAULT');
    expect(eventTypes).toContain('SKU_PACKAGING_OVERRIDE');
    expect(eventTypes).toContain('TRANSLATION');
    expect(Array.isArray(history.body.imageEvents)).toBe(true);
    expect(Array.isArray(history.body.priceHistory)).toBe(true);
    expect(Array.isArray(history.body.floorPriceHistory)).toBe(true);
    const packagingEvent = history.body.events.find(
      (event: { entityType: string; fieldName: string }) =>
        event.entityType === 'PACKAGING_DEFAULT' && event.fieldName === 'packagingType'
    );
    expect(packagingEvent).toMatchObject({ before: '', after: 'Carton', changeSource: 'MANUAL' });

    const skuHistory = await admin.agent.get(`/api/admin/catalog/skus/${sku.id}/history`);
    expect(skuHistory.status).toBe(200);
    expect(skuHistory.body.skuId).toBe(sku.id);
    expect(skuHistory.body.events.some((event: { entityType: string }) => event.entityType === 'SKU')).toBe(true);

    const imageHistory = await admin.agent.get(`/api/admin/catalog/products/${product.id}/images/history`);
    expect(imageHistory.status).toBe(200);
    expect(imageHistory.body.events).toEqual([]);
  });

  // --- P06 -----------------------------------------------------------------
  it('P06: granular permissions, publish conditions and image-binding guards', async () => {
    const { admin, content, price, publish, media } = actors;

    // content-only user can create a product but not a SKU (base price needs pricing.base.write)
    const product = await createProduct(content, { productCode: 'V1-P06' });
    const deniedSku = await createSku(content, product.id, { skuCode: 'V1-P06-DENIED' });
    expect(deniedSku.status).toBe(403);
    expect(deniedSku.body.error.code).toBe('forbidden');

    const skuResponse = await createSku(admin, product.id, { skuCode: 'V1-P06-BLK', basePriceCents: 3800 });
    expect(skuResponse.status).toBe(201);
    const sku = skuResponse.body.sku;

    // Content-only may edit content, not price.
    const contentEdit = await patch(content.agent, `/api/admin/catalog/skus/${sku.id}`, { colorNameEn: 'Jet Black' }, content.csrf);
    expect(contentEdit.status).toBe(200);
    const contentPrice = await patch(content.agent, `/api/admin/catalog/skus/${sku.id}`, { basePriceCents: 3900 }, content.csrf);
    expect(contentPrice.status).toBe(403);
    // Price-only may edit price, not content.
    const priceEdit = await patch(price.agent, `/api/admin/catalog/skus/${sku.id}`, { basePriceCents: 3900, reason: 'cost update' }, price.csrf);
    expect(priceEdit.status).toBe(200);
    expect(priceEdit.body.sku.basePriceCents).toBe(3900);
    const priceContent = await patch(price.agent, `/api/admin/catalog/skus/${sku.id}`, { colorName: '黑' }, price.csrf);
    expect(priceContent.status).toBe(403);
    // A mixed request requires both keys.
    const mixed = await patch(content.agent, `/api/admin/catalog/skus/${sku.id}`, { colorName: '黑', basePriceCents: 4000 }, content.csrf);
    expect(mixed.status).toBe(403);
    // Base price history was recorded.
    expect(
      (await pool.query('SELECT old_base_price_cents, new_base_price_cents, reason FROM sku_price_history WHERE sku_id = $1', [sku.id])).rows
    ).toEqual([{ old_base_price_cents: 3800, new_base_price_cents: 3900, reason: 'cost update' }]);

    // Publishing requires catalog.publish.
    const contentPublish = await post(content.agent, `/api/admin/catalog/products/${product.id}/publish`, {}, content.csrf);
    expect(contentPublish.status).toBe(403);
    const noImage = await post(publish.agent, `/api/admin/catalog/products/${product.id}/publish`, {}, publish.csrf);
    expect(noImage.status).toBe(409);
    expect(noImage.body.error.code).toBe('publish_requires_image');

    // Uploading requires media.write; binding requires media.write.
    const contentUpload = await uploadImage(content, product.id);
    expect(contentUpload.status).toBe(403);
    const upload = await uploadImage(media, product.id);
    expect(upload.status).toBe(201);
    const imageId = upload.body.image.id as string;
    const contentBind = await patch(content.agent, `/api/admin/catalog/skus/${sku.id}`, { imageId }, content.csrf);
    expect(contentBind.status).toBe(403);
    const priceBind = await patch(price.agent, `/api/admin/catalog/skus/${sku.id}`, { imageId }, price.csrf);
    expect(priceBind.status).toBe(403);

    // Active SKU without an active image blocks publish with details.
    const missingSkuImage = await post(publish.agent, `/api/admin/catalog/products/${product.id}/publish`, {}, publish.csrf);
    expect(missingSkuImage.status).toBe(409);
    expect(missingSkuImage.body.error.code).toBe('publish_requires_sku_image');
    // The shared error handler merges details next to `error` (top level).
    expect(missingSkuImage.body.missingSkuCodes).toEqual(['V1-P06-BLK']);
    expect(missingSkuImage.body.reasons[0].code).toBe('publish_requires_sku_image');

    const bind = await patch(media.agent, `/api/admin/catalog/skus/${sku.id}`, { imageId }, media.csrf);
    expect(bind.status).toBe(200);
    expect(bind.body.sku.imageId).toBe(imageId);
    const published = await post(publish.agent, `/api/admin/catalog/products/${product.id}/publish`, {}, publish.csrf);
    expect(published.status).toBe(200);
    expect(published.body.product.published).toBe(true);

    // Removing the primary image is refused until another primary is chosen;
    // removing the image bound to an active SKU of a published product is then
    // refused by the publish condition.
    const primaryBlocked = await del(admin.agent, `/api/admin/catalog/products/${product.id}/images/${imageId}`, admin.csrf);
    expect(primaryBlocked.status).toBe(409);
    expect(primaryBlocked.body.error.code).toBe('primary_image_required');
    const secondImage = await uploadImage(media, product.id);
    expect(secondImage.status).toBe(201);
    expect(
      (await put(media.agent, `/api/admin/catalog/products/${product.id}/images/${secondImage.body.image.id}/primary`, {}, media.csrf)).status
    ).toBe(200);
    const removeBound = await del(admin.agent, `/api/admin/catalog/products/${product.id}/images/${imageId}`, admin.csrf);
    expect(removeBound.status).toBe(409);
    expect(removeBound.body.error.code).toBe('publish_requires_sku_image');
    expect(removeBound.body.missingSkuCodes).toEqual(['V1-P06-BLK']);
    const unbind = await patch(media.agent, `/api/admin/catalog/skus/${sku.id}`, { imageId: null }, media.csrf);
    expect(unbind.status).toBe(409);
    expect(unbind.body.error.code).toBe('publish_requires_sku_image');

    // A new active SKU on a published product needs a bound image.
    const noImageSku = await createSku(admin, product.id, { skuCode: 'V1-P06-RED' });
    expect(noImageSku.status).toBe(409);
    expect(noImageSku.body.error.code).toBe('publish_requires_sku_image');
    const redImage = await uploadImage(media, product.id);
    expect(redImage.status).toBe(201);
    const redSku = await createSku(admin, product.id, {
      skuCode: 'V1-P06-RED',
      imageId: redImage.body.image.id,
    });
    expect(redSku.status).toBe(201);

    const history = await admin.agent.get(`/api/admin/catalog/products/${product.id}/history`);
    const fields = history.body.events.map((event: { fieldName: string }) => event.fieldName);
    expect(fields).toContain('basePriceCents');
    expect(fields).toContain('published');
    expect(fields).toContain('imageId');
    expect(history.body.priceHistory[0]).toMatchObject({
      skuCode: 'V1-P06-BLK',
      oldBasePriceCents: 3800,
      newBasePriceCents: 3900,
      reason: 'cost update',
    });
  });

  // --- P04 -----------------------------------------------------------------
  it('P04: filename match suggestions and human-confirmed media batch binding', async () => {
    const { admin, media } = actors;
    const product = await createProduct(admin, { productCode: 'V1-P04' });
    const skuResponse = await createSku(admin, product.id, {
      skuCode: 'V1-P04-BLK',
      colorHex: '#111111',
    });
    expect(skuResponse.status).toBe(201);
    const sku = skuResponse.body.sku;

    const matches = await post(
      media.agent,
      '/api/admin/catalog/image-matches',
      { filenames: ['V1-P04-BLK-angle.png', 'V1-P04_side.jpg', 'V1-P04-detail.png', 'unknown.png'] },
      media.csrf
    );
    expect(matches.status).toBe(200);
    const suggestions = matches.body.suggestions;
    expect(suggestions[0]).toMatchObject({
      matchKind: 'SKU_CODE',
      confidence: 'prefix',
      suggestedSkuCode: 'V1-P04-BLK',
      imageCategory: 'ANGLE',
    });
    expect(suggestions[1]).toMatchObject({
      matchKind: 'PRODUCT_CODE',
      confidence: 'prefix',
      suggestedProductCode: 'V1-P04',
      imageCategory: 'ANGLE',
    });
    expect(suggestions[2]).toMatchObject({
      matchKind: 'PRODUCT_CODE',
      confidence: 'prefix',
      imageCategory: 'DETAIL',
    });
    expect(suggestions[3]).toMatchObject({ matchKind: 'NONE', confidence: 'none', reason: 'unmatched' });
    // Matching never binds anything.
    expect((await pool.query('SELECT count(*)::int AS count FROM product_images WHERE product_id = $1', [product.id])).rows[0].count).toBe(0);

    // Batch flow: create → stage → match → confirm/reject.
    const batchResponse = await post(media.agent, '/api/admin/catalog/media/batches', { source: 'FILE_NAME_MATCH' }, media.csrf);
    expect(batchResponse.status).toBe(201);
    const batchId = batchResponse.body.batch.id as string;
    const stage = (filename: string) =>
      media.agent
        .post(`/api/admin/catalog/media/batches/${batchId}/items?filename=${encodeURIComponent(filename)}`)
        .set('X-CSRF-Token', media.csrf)
        .set('Content-Type', 'image/png')
        .send(PNG);
    const item1 = await stage('V1-P04-BLK-angle.png');
    expect(item1.status).toBe(201);
    expect(item1.body.item).toMatchObject({
      matchKind: 'SKU_CODE',
      suggestedSkuId: sku.id,
      imageCategory: 'ANGLE',
      status: 'STAGED',
    });
    const item2 = await stage('V1-P04-detail.png');
    expect(item2.status).toBe(201);
    expect(item2.body.item).toMatchObject({ matchKind: 'PRODUCT_CODE', imageCategory: 'DETAIL', status: 'STAGED' });

    const listed = await media.agent.get(`/api/admin/catalog/media/batches/${batchId}`);
    expect(listed.status).toBe(200);
    expect(listed.body.items).toHaveLength(2);
    const matched = await post(media.agent, `/api/admin/catalog/media/batches/${batchId}/match`, {}, media.csrf);
    expect(matched.status).toBe(200);

    // Confirming is the only way to create the image + bind the SKU.
    const confirm = await post(
      media.agent,
      `/api/admin/catalog/media/items/${item1.body.item.id}/confirm`,
      { productId: product.id, skuId: sku.id, category: 'ANGLE' },
      media.csrf
    );
    expect(confirm.status).toBe(200);
    expect(confirm.body.item.status).toBe('BOUND');
    expect(confirm.body.item.boundImageId).toBe(confirm.body.imageId);
    expect(confirm.body.batch.status).toBe('PARTIALLY_CONFIRMED');
    const boundSku = (await pool.query('SELECT image_id FROM product_skus WHERE id = $1', [sku.id])).rows[0];
    expect(boundSku.image_id).toBe(confirm.body.imageId);
    const reject = await post(
      media.agent,
      `/api/admin/catalog/media/items/${item2.body.item.id}/reject`,
      { reason: 'duplicate detail shot' },
      media.csrf
    );
    expect(reject.status).toBe(200);
    expect(reject.body.item.status).toBe('REJECTED');
    // Re-confirming a non-staged item is rejected.
    const reconfirm = await post(
      media.agent,
      `/api/admin/catalog/media/items/${item1.body.item.id}/confirm`,
      { productId: product.id },
      media.csrf
    );
    expect(reconfirm.status).toBe(409);
    expect(reconfirm.body.error.code).toBe('media_item_not_staged');

    // Image metadata PATCH + history.
    const metadata = await patch(
      media.agent,
      `/api/admin/catalog/products/${product.id}/images/${confirm.body.imageId}`,
      { category: 'COLOR' },
      media.csrf
    );
    expect(metadata.status).toBe(200);
    expect(metadata.body.image.category).toBe('COLOR');
    const imageHistory = await admin.agent.get(`/api/admin/catalog/products/${product.id}/images/history`);
    const actions = imageHistory.body.events.map((event: { action: string }) => event.action);
    expect(actions).toContain('UPLOADED');
    expect(actions).toContain('BOUND');
    expect(actions).toContain('METADATA_CHANGED');

    // The product now satisfies publish conditions.
    const published = await post(admin.agent, `/api/admin/catalog/products/${product.id}/publish`, {}, admin.csrf);
    expect(published.status).toBe(200);

    // Direct upload with explicit skuCode binding (human confirmation).
    const product2 = await createProduct(admin, { productCode: 'V1-P04B' });
    const sku2 = await createSku(admin, product2.id, { skuCode: 'V1-P04B-RED' });
    expect(sku2.status).toBe(201);
    const direct = await uploadImage(
      media,
      product2.id,
      `?category=COLOR&skuCode=${encodeURIComponent('V1-P04B-RED')}&filename=${encodeURIComponent('V1-P04B-RED-color.png')}`
    );
    expect(direct.status).toBe(201);
    expect(direct.body.image).toMatchObject({ category: 'COLOR', originalFilename: 'V1-P04B-RED-color.png' });
    expect((await pool.query('SELECT image_id FROM product_skus WHERE id = $1', [sku2.body.sku.id])).rows[0].image_id).toBe(
      direct.body.image.id
    );
    expect((await post(admin.agent, `/api/admin/catalog/products/${product2.id}/publish`, {}, admin.csrf)).status).toBe(200);
  });

  // --- P05 -----------------------------------------------------------------
  it('P05: product import preview/diff/permissions/commit/staleness/publish protection', async () => {
    const { admin, content, importer, publish } = actors;

    // Without pricing.base.write, a non-blank price value rejects the whole preview.
    const denied = await post(
      content.agent,
      '/api/admin/catalog/product-imports/preview',
      {
        sourceName: 'denied.csv',
        format: 'CSV',
        sheets: {
          Products: [{ productCode: 'V1-IMP-DENIED', brand: 'brand-aoking', title: '拒绝', titleEn: 'Denied', category: 'Business Backpacks' }],
          SKUs: [{ skuCode: 'V1-IMP-DENIED-BLK', productCode: 'V1-IMP-DENIED', colorName: '黑', colorNameEn: 'Black', colorHex: '#111111', basePriceCents: '4200' }],
        },
        idempotencyKey: 'v1-import-denied-0001',
      },
      content.csrf
    );
    expect(denied.status).toBe(403);
    expect((await pool.query("SELECT count(*)::int AS count FROM products WHERE product_code = 'V1-IMP-DENIED'")).rows[0].count).toBe(0);

    // Full create batch: product draft + SKU + packaging defaults + instructions.
    const payload = {
      sourceName: 'v1-import.xlsx',
      format: 'XLSX',
      mode: 'UPSERT',
      sheets: {
        Products: [
          {
            productCode: 'V1-IMP-1',
            brand: 'brand-aoking',
            title: '导入商品',
            titleEn: 'Import Product',
            category: 'Business Backpacks',
            style: 'Business',
            description: 'Imported description',
            titleEs: 'Producto Importado',
            operation: 'CREATE',
          },
        ],
        SKUs: [
          {
            skuCode: 'V1-IMP-1-BLK',
            productCode: 'V1-IMP-1',
            colorName: '黑',
            colorNameEn: 'Black',
            colorHex: '#111111',
            basePriceCents: '4200',
            operation: 'CREATE',
          },
        ],
        Packaging: [{ productCode: 'V1-IMP-1', packagingType: 'Carton', unitsPerCarton: 10 }],
        Instructions: [{ area: 'foreword', instruction: 'Reference only, not persisted' }],
      },
      idempotencyKey: 'v1-import-key-0001',
    };
    const preview = await post(importer.agent, '/api/admin/catalog/product-imports/preview', payload, importer.csrf);
    expect(preview.status).toBe(201);
    expect(preview.body.summary).toMatchObject({ create: 3, update: 0, noChange: 0, error: 0, skip: 1, priceChanges: 1 });
    expect(preview.body.rows.map((row: { sheetName: string }) => row.sheetName)).toEqual([
      'Products',
      'SKUs',
      'Packaging',
      'Instructions',
    ]);
    const productRow = preview.body.rows[0];
    expect(productRow).toMatchObject({
      entityType: 'PRODUCT',
      action: 'CREATE',
      productCode: 'V1-IMP-1',
      resultingProductId: expect.any(String),
    });
    expect(productRow.diff.title).toEqual({ before: null, after: '导入商品' });
    const skuRow = preview.body.rows[1];
    expect(skuRow).toMatchObject({ entityType: 'SKU', action: 'CREATE', priceChange: true });
    expect(skuRow.resultingSkuId).toBeTruthy();
    expect(preview.body.rows[2]).toMatchObject({ entityType: 'PACKAGING', action: 'CREATE' });
    expect(preview.body.rows[3]).toMatchObject({ entityType: 'INSTRUCTION', action: 'SKIP' });
    const batchId = preview.body.batch.id as string;
    expect(preview.body.batch).toMatchObject({ status: 'PREVIEWED', sourceFormat: 'XLSX', rowCount: 4 });
    // Preview writes no catalogue data.
    expect((await pool.query("SELECT count(*)::int AS count FROM products WHERE product_code = 'V1-IMP-1'")).rows[0].count).toBe(0);
    expect((await pool.query("SELECT count(*)::int AS count FROM product_skus WHERE sku_code = 'V1-IMP-1-BLK'")).rows[0].count).toBe(0);

    // Same key + same payload replays the same preview; different payload conflicts.
    const replay = await post(importer.agent, '/api/admin/catalog/product-imports/preview', payload, importer.csrf);
    expect(replay.status).toBe(201);
    expect(replay.body.batch.id).toBe(batchId);
    const conflict = await post(
      importer.agent,
      '/api/admin/catalog/product-imports/preview',
      { ...payload, sourceName: 'other.xlsx' },
      importer.csrf
    );
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('idempotency_conflict');

    const fetched = await admin.agent.get(`/api/admin/catalog/product-imports/${batchId}`);
    expect(fetched.status).toBe(200);
    expect(fetched.body.rows).toHaveLength(4);

    // Commit atomically; new products stay draft.
    const commit = await post(importer.agent, `/api/admin/catalog/product-imports/${batchId}/commit`, {}, importer.csrf);
    expect(commit.status).toBe(200);
    expect(commit.body.result).toMatchObject({ batchId, status: 'COMMITTED', alreadyCommitted: false });
    expect(commit.body.result.createdProductIds).toHaveLength(1);
    expect(commit.body.result.createdSkuIds).toHaveLength(1);
    const storedProduct = await pool.query(
      'SELECT id, published, description, style FROM products WHERE product_code = $1',
      ['V1-IMP-1']
    );
    expect(storedProduct.rows[0]).toMatchObject({ published: false, description: 'Imported description', style: 'Business' });
    const storedSku = await pool.query('SELECT id, base_price_cents FROM product_skus WHERE sku_code = $1', ['V1-IMP-1-BLK']);
    expect(storedSku.rows[0].base_price_cents).toBe(4200);
    expect(storedSku.rows[0].id).toBe(commit.body.result.createdSkuIds[0]);
    expect(
      (await pool.query('SELECT count(*)::int AS count FROM product_packaging_defaults WHERE product_id = $1', [storedProduct.rows[0].id])).rows[0].count
    ).toBe(1);
    expect(
      (await pool.query('SELECT old_base_price_cents, new_base_price_cents, change_source, import_batch_id FROM sku_price_history WHERE sku_id = $1', [storedSku.rows[0].id])).rows
    ).toEqual([{ old_base_price_cents: null, new_base_price_cents: 4200, change_source: 'IMPORT', import_batch_id: batchId }]);
    expect(
      (await pool.query('SELECT count(*)::int AS count FROM catalog_change_events WHERE import_batch_id = $1', [batchId])).rows[0].count
    ).toBeGreaterThan(0);
    // Immutable result: repeated commit replays without changing data.
    const recommit = await post(importer.agent, `/api/admin/catalog/product-imports/${batchId}/commit`, {}, importer.csrf);
    expect(recommit.status).toBe(200);
    expect(recommit.body.result).toMatchObject({ alreadyCommitted: true, createdProductIds: commit.body.result.createdProductIds });
    // Cancel after commit is refused.
    const cancelCommitted = await post(importer.agent, `/api/admin/catalog/product-imports/${batchId}/cancel`, {}, importer.csrf);
    expect(cancelCommitted.status).toBe(409);
    expect(cancelCommitted.body.error.code).toBe('import_already_committed');

    // Staleness: preview an update, then change the product externally.
    const stalePreview = await post(
      importer.agent,
      '/api/admin/catalog/product-imports/preview',
      {
        sourceName: 'update.xlsx',
        format: 'XLSX',
        sheets: {
          Products: [{ productCode: 'V1-IMP-1', title: '导入商品 V2', operation: 'UPDATE' }],
        },
        idempotencyKey: 'v1-import-stale-0001',
      },
      importer.csrf
    );
    expect(stalePreview.status).toBe(201);
    expect(stalePreview.body.rows[0]).toMatchObject({ action: 'UPDATE' });
    expect(stalePreview.body.rows[0].diff.title).toEqual({ before: '导入商品', after: '导入商品 V2' });
    await patch(admin.agent, `/api/admin/catalog/products/${storedProduct.rows[0].id}`, { description: 'changed outside import' }, admin.csrf);
    const staleCommit = await post(
      importer.agent,
      `/api/admin/catalog/product-imports/${stalePreview.body.batch.id}/commit`,
      {},
      importer.csrf
    );
    expect(staleCommit.status).toBe(409);
    expect(staleCommit.body.error.code).toBe('preview_stale');

    // Explicit clear protocol (__CLEAR__) on update.
    const clearPreview = await post(
      importer.agent,
      '/api/admin/catalog/product-imports/preview',
      {
        sourceName: 'clear.xlsx',
        format: 'XLSX',
        sheets: {
          Products: [{ productCode: 'V1-IMP-1', description: '__CLEAR__', operation: 'UPDATE' }],
        },
        idempotencyKey: 'v1-import-clear-0001',
      },
      importer.csrf
    );
    expect(clearPreview.status).toBe(201);
    expect(clearPreview.body.rows[0].diff.description).toEqual({ before: 'changed outside import', after: '' });
    const clearCommit = await post(
      importer.agent,
      `/api/admin/catalog/product-imports/${clearPreview.body.batch.id}/commit`,
      {},
      importer.csrf
    );
    expect(clearCommit.status).toBe(200);
    expect(
      (await pool.query('SELECT description FROM products WHERE product_code = $1', ['V1-IMP-1'])).rows[0].description
    ).toBe('');

    // Row errors: formula injection, unknown product ref, forbidden publish/floor columns.
    const errorPreview = await post(
      importer.agent,
      '/api/admin/catalog/product-imports/preview',
      {
        sourceName: 'errors.xlsx',
        format: 'XLSX',
        sheets: {
          Products: [
            { productCode: 'V1-IMP-BAD', brand: 'brand-aoking', title: '=cmd()', titleEn: 'Bad', category: 'Business Backpacks', operation: 'CREATE' },
          ],
          SKUs: [
            { skuCode: 'V1-IMP-BAD-BLK', productCode: 'V1-IMP-MISSING', colorName: '黑', colorNameEn: 'Black', colorHex: '#111111', basePriceCents: '100' },
            { skuCode: 'V1-IMP-1-BLK', productCode: 'V1-IMP-1', published: 'true', colorName: '黑', colorNameEn: 'Black', colorHex: '#111111', basePriceCents: '4200', operation: 'UPDATE' },
            { skuCode: 'V1-IMP-1-BLK', productCode: 'V1-IMP-1', floorPriceCents: '1000', colorName: '黑', colorNameEn: 'Black', colorHex: '#111111', basePriceCents: '4200', operation: 'UPDATE' },
          ],
        },
        idempotencyKey: 'v1-import-errors-0001',
      },
      importer.csrf
    );
    expect(errorPreview.status).toBe(201);
    const errorCodes = errorPreview.body.rows.map((row: { errorCode: string | null }) => row.errorCode);
    expect(errorCodes[0]).toBe('formula_injection');
    expect(errorCodes[1]).toBe('product_not_found');
    expect(errorCodes[2]).toBe('field_not_importable');
    expect(errorCodes[3]).toBe('field_not_importable');
    expect(errorPreview.body.summary.error).toBe(4);
    const errorCommit = await post(
      importer.agent,
      `/api/admin/catalog/product-imports/${errorPreview.body.batch.id}/commit`,
      {},
      importer.csrf
    );
    expect(errorCommit.status).toBe(409);
    expect(errorCommit.body.error.code).toBe('import_has_errors');
    expect(errorCommit.body.errorRows).toHaveLength(4);

    // Cancel flow.
    const cancelPreview = await post(
      importer.agent,
      '/api/admin/catalog/product-imports/preview',
      {
        sourceName: 'cancel.xlsx',
        format: 'CSV',
        sheets: {
          Products: [{ productCode: 'V1-IMP-CANCEL', brand: 'brand-aoking', title: '取消', titleEn: 'Cancel', category: 'Business Backpacks' }],
        },
        idempotencyKey: 'v1-import-cancel-0001',
      },
      importer.csrf
    );
    expect(cancelPreview.status).toBe(201);
    const cancelled = await post(
      importer.agent,
      `/api/admin/catalog/product-imports/${cancelPreview.body.batch.id}/cancel`,
      {},
      importer.csrf
    );
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.batch.status).toBe('CANCELLED');
    const commitCancelled = await post(
      importer.agent,
      `/api/admin/catalog/product-imports/${cancelPreview.body.batch.id}/commit`,
      {},
      importer.csrf
    );
    expect(commitCancelled.status).toBe(409);
    expect(commitCancelled.body.error.code).toBe('import_cancelled');

    // Published product: legal update keeps published; new active SKU (no image) is rejected.
    const p04 = (await pool.query("SELECT id FROM products WHERE product_code = 'V1-P04'")).rows[0];
    expect(p04).toBeTruthy();
    const publishedUpdate = await post(
      importer.agent,
      '/api/admin/catalog/product-imports/preview',
      {
        sourceName: 'published.xlsx',
        format: 'XLSX',
        sheets: {
          Products: [{ productCode: 'V1-P04', title: 'Published Updated', operation: 'UPDATE' }],
        },
        idempotencyKey: 'v1-import-published-0001',
      },
      importer.csrf
    );
    expect(publishedUpdate.status).toBe(201);
    expect(publishedUpdate.body.rows[0].action).toBe('UPDATE');
    const publishedCommit = await post(
      importer.agent,
      `/api/admin/catalog/product-imports/${publishedUpdate.body.batch.id}/commit`,
      {},
      importer.csrf
    );
    expect(publishedCommit.status).toBe(200);
    expect((await pool.query('SELECT published, title FROM products WHERE id = $1', [p04.id])).rows[0]).toEqual({
      published: true,
      title: 'Published Updated',
    });
    const blockedSku = await post(
      importer.agent,
      '/api/admin/catalog/product-imports/preview',
      {
        sourceName: 'published-sku.xlsx',
        format: 'XLSX',
        sheets: {
          SKUs: [
            {
              skuCode: 'V1-P04-NEW',
              productCode: 'V1-P04',
              colorName: '绿',
              colorNameEn: 'Green',
              colorHex: '#00aa00',
              basePriceCents: '5000',
              operation: 'CREATE',
            },
          ],
        },
        idempotencyKey: 'v1-import-published-0002',
      },
      importer.csrf
    );
    expect(blockedSku.status).toBe(201);
    expect(blockedSku.body.rows[0].action).toBe('ERROR');
    expect(blockedSku.body.rows[0].errorCode).toBe('publish_condition_violation');
    expect((await pool.query("SELECT count(*)::int AS count FROM product_skus WHERE sku_code = 'V1-P04-NEW'")).rows[0].count).toBe(0);

    // Template endpoints.
    const templateJson = await admin.agent.get('/api/admin/catalog/product-imports/template');
    expect(templateJson.status).toBe(200);
    expect(templateJson.body.templateVersion).toBe('v1');
    expect(templateJson.body.sheets.Products.columns).toContain('productCode');
    expect(templateJson.body.clearToken).toBe('__CLEAR__');
    const templateCsv = await admin.agent.get('/api/admin/catalog/product-imports/template?format=csv&sheet=SKUs');
    expect(templateCsv.status).toBe(200);
    expect(templateCsv.headers['content-type']).toContain('text/csv');
    expect(templateCsv.text).toContain('skuCode');
    // Alias route from the earlier frontend contract still resolves.
    const aliasTemplate = await admin.agent.get('/api/admin/catalog/imports/template?format=csv');
    expect(aliasTemplate.status).toBe(200);
    // Publishing via import permission is irrelevant: import never publishes.
    expect((await pool.query("SELECT published FROM products WHERE product_code = 'V1-IMP-1'")).rows[0].published).toBe(false);
    void publish;
  }, 120_000);

  // --- P07 -----------------------------------------------------------------
  it('P07: discrepancy recording, SKU freeze blocking, dismissal and freeze release', async () => {
    const { admin, content, stock, sales, manager } = actors;

    // Fixture: published product with two active SKUs and stock.
    const product = await createProduct(admin, { productCode: 'V1-P07' });
    const blackImage = await uploadImage(admin, product.id);
    const redImage = await uploadImage(admin, product.id);
    expect(blackImage.status).toBe(201);
    expect(redImage.status).toBe(201);
    const black = await createSku(admin, product.id, {
      skuCode: 'V1-P07-BLK',
      basePriceCents: 3800,
      imageId: blackImage.body.image.id,
      initialInventory: { warehouseId, onHand: 100, unsellable: 0 },
    });
    expect(black.status).toBe(201);
    const red = await createSku(admin, product.id, {
      skuCode: 'V1-P07-RED',
      colorName: '红',
      colorNameEn: 'Red',
      colorHex: '#cc2222',
      basePriceCents: 3900,
      imageId: redImage.body.image.id,
      initialInventory: { warehouseId, onHand: 50, unsellable: 0 },
    });
    expect(red.status).toBe(201);
    expect((await post(admin.agent, `/api/admin/catalog/products/${product.id}/publish`, {}, admin.csrf)).status).toBe(200);

    // Simulate an existing active reservation of 40 PCS on the black SKU.
    await pool.query(
      'UPDATE inventory_balances SET reserved = 40 WHERE sku_id = $1 AND warehouse_id = $2',
      [black.body.sku.id, warehouseId]
    );

    // Before the freeze: customer puts both SKUs in the cart and submits order 1.
    const blackSkuId = black.body.sku.id as string;
    const redSkuId = red.body.sku.id as string;
    const addToCart = async (skuId: string, quantity: number) => {
      const cart = await customer.agent.get('/api/cart');
      return put(
        customer.agent,
        `/api/cart/items/${skuId}`,
        { quantity, expectedRevision: cart.body.cart.revision },
        customer.csrf
      );
    };
    expect((await addToCart(blackSkuId, 10)).status).toBe(200);
    expect((await addToCart(redSkuId, 10)).status).toBe(200);
    const cartBefore = await customer.agent.get('/api/cart');
    const order1 = await post(
      customer.agent,
      '/api/orders',
      {
        idempotencyKey: randomUUID(),
        expectedCartRevision: cartBefore.body.cart.revision,
        shippingMethod: 'Sea',
        destinationCountryAlpha3: 'USA',
        expectedShipDate: '2027-06-01',
        shippingRequirements: 'Standard export cartons.',
      },
      customer.csrf
    );
    expect(order1.status).toBe(201);
    const orderId = order1.body.order.id as string;

    // Permissions: recording a count needs inventory.adjust.
    const denied = await post(
      content.agent,
      '/api/admin/inventory/discrepancies',
      { skuId: blackSkuId, warehouseId, countedOnHand: 30, reason: 'not allowed' },
      content.csrf
    );
    expect(denied.status).toBe(403);

    // Count below reserved: discrepancy + ACTIVE freeze; balances untouched.
    const recorded = await post(
      stock.agent,
      '/api/admin/inventory/discrepancies',
      { skuId: blackSkuId, warehouseId, countedOnHand: 30, reason: 'cycle count variance' },
      stock.csrf
    );
    expect(recorded.status).toBe(201);
    const discrepancy = recorded.body.discrepancy;
    expect(discrepancy).toMatchObject({
      skuId: blackSkuId,
      skuCode: 'V1-P07-BLK',
      onHandRecorded: 100,
      reservedRecorded: 40,
      countedOnHand: 30,
      shortageQuantity: 70,
      freezeRequired: true,
      status: 'OPEN',
    });
    expect(recorded.body.freezeCreated).toBe(true);
    expect(recorded.body.freeze).toMatchObject({ status: 'ACTIVE', discrepancyId: discrepancy.id });
    expect(recorded.body.inventory).toMatchObject({
      onHand: 100,
      reserved: 40,
      unsellable: 0,
      frozen: true,
      activeFreezeId: recorded.body.freeze.id,
      openDiscrepancyId: discrepancy.id,
    });
    expect(
      (await pool.query('SELECT on_hand, reserved, unsellable FROM inventory_balances WHERE sku_id = $1 AND warehouse_id = $2', [blackSkuId, warehouseId])).rows[0]
    ).toEqual({ on_hand: 100, reserved: 40, unsellable: 0 });

    // List endpoints (inventory.read).
    const openList = await manager.agent.get('/api/admin/inventory/discrepancies?status=OPEN');
    expect(openList.status).toBe(200);
    expect(openList.body.discrepancies.some((row: { id: string }) => row.id === discrepancy.id)).toBe(true);
    const freezeList = await sales.agent.get('/api/admin/inventory/sku-freezes?status=ACTIVE');
    expect(freezeList.status).toBe(200);
    expect(freezeList.body.freezes.some((row: { id: string }) => row.id === recorded.body.freeze.id)).toBe(true);
    const salesInventory = await sales.agent.get(`/api/sales/inventory?skuId=${blackSkuId}`);
    expect(salesInventory.status).toBe(200);
    expect(salesInventory.body.inventory[0]).toMatchObject({ frozen: true, activeFreezeId: recorded.body.freeze.id });

    // Freeze blocks cart add, order submission and plan saving.
    const blockedCart = await addToCart(blackSkuId, 10);
    expect(blockedCart.status).toBe(409);
    expect(blockedCart.body.error.code).toBe('sku_frozen');
    // The shared error handler merges details next to `error` (top level).
    expect(blockedCart.body.skuCode).toBe('V1-P07-BLK');
    expect(blockedCart.body.freezeId).toBe(recorded.body.freeze.id);

    // Red SKU is unaffected: cart + submit still work for it.
    expect((await addToCart(redSkuId, 10)).status).toBe(200);
    const cartRed = await customer.agent.get('/api/cart');
    const order2 = await post(
      customer.agent,
      '/api/orders',
      {
        idempotencyKey: randomUUID(),
        expectedCartRevision: cartRed.body.cart.revision,
        shippingMethod: 'Sea',
        destinationCountryAlpha3: 'USA',
        expectedShipDate: '2027-06-01',
        shippingRequirements: '',
      },
      customer.csrf
    );
    expect(order2.status).toBe(201);

    // A cart that already contains the frozen SKU cannot be submitted.
    // (Simulate by inserting a cart line directly, as a pre-freeze cart would.)
    await pool.query(
      'INSERT INTO cart_items (company_id, sku_id, quantity, updated_by, updated_at) VALUES ($1, $2, 10, NULL, now()) ON CONFLICT (company_id, sku_id) DO UPDATE SET quantity = 10',
      [companyId, blackSkuId]
    );
    await pool.query('UPDATE company_carts SET revision = revision + 1 WHERE company_id = $1', [companyId]);
    const cartMixed = await customer.agent.get('/api/cart');
    const blockedSubmit = await post(
      customer.agent,
      '/api/orders',
      {
        idempotencyKey: randomUUID(),
        expectedCartRevision: cartMixed.body.cart.revision,
        shippingMethod: 'Sea',
        destinationCountryAlpha3: 'USA',
        expectedShipDate: '2027-06-01',
        shippingRequirements: '',
      },
      customer.csrf
    );
    expect(blockedSubmit.status).toBe(409);
    expect(blockedSubmit.body.error.code).toBe('sku_frozen');
    // Clean the synthetic cart line again.
    await pool.query('DELETE FROM cart_items WHERE company_id = $1', [companyId]);

    // Plan save on the existing pending order is blocked while the SKU is frozen.
    const planInput = {
      expectedRevision: order1.body.order.revision,
      expectedPlanVersion: 0,
      lines: [
        { skuId: blackSkuId, quantity: 10, unitPriceCents: 3800 },
        { skuId: redSkuId, quantity: 10, unitPriceCents: 3900 },
      ],
      idempotencyKey: randomUUID(),
    };
    const blockedPlan = await post(sales.agent, `/api/sales/orders/${orderId}/plans`, planInput, sales.csrf);
    expect(blockedPlan.status).toBe(409);
    expect(blockedPlan.body.error.code).toBe('sku_frozen');

    // Dismissing the discrepancy (manager) releases the linked freeze.
    const dismissed = await patch(
      manager.agent,
      `/api/admin/inventory/discrepancies/${discrepancy.id}/resolve`,
      { status: 'DISMISSED', note: 'reservation verified against order; recount error' },
      manager.csrf
    );
    expect(dismissed.status).toBe(200);
    expect(dismissed.body.discrepancy.status).toBe('DISMISSED');
    expect(dismissed.body.freeze.status).toBe('RELEASED');
    expect(dismissed.body.freeze.releaseReason).toContain('DISMISSED');
    const afterDismiss = await sales.agent.get(`/api/sales/inventory?skuId=${blackSkuId}`);
    expect(afterDismiss.body.inventory[0]).toMatchObject({ frozen: false, activeFreezeId: null, openDiscrepancyId: null });
    // Plan save now succeeds.
    const savedPlan = await post(
      sales.agent,
      `/api/sales/orders/${orderId}/plans`,
      { ...planInput, idempotencyKey: randomUUID() },
      sales.csrf
    );
    expect(savedPlan.status).toBe(200);
    expect(savedPlan.body.plan.lines).toHaveLength(2);

    // A second discrepancy re-creates a freeze; a third reuses the ACTIVE freeze.
    const second = await post(
      stock.agent,
      '/api/admin/inventory/discrepancies',
      { skuId: blackSkuId, warehouseId, countedOnHand: 20, reason: 'second count' },
      stock.csrf
    );
    expect(second.status).toBe(201);
    expect(second.body.freezeCreated).toBe(true);
    const third = await post(
      stock.agent,
      '/api/admin/inventory/discrepancies',
      { skuId: blackSkuId, warehouseId, countedOnHand: 25, reason: 'third count' },
      stock.csrf
    );
    expect(third.status).toBe(201);
    expect(third.body.freezeCreated).toBe(false);
    expect(third.body.freeze.id).toBe(second.body.freeze.id);

    // Release freeze endpoint requires a reason and a manager/admin.
    const stockRelease = await post(
      stock.agent,
      `/api/admin/inventory/sku-freezes/${second.body.freeze.id}/release`,
      { reason: 'stock staff attempt' },
      stock.csrf
    );
    expect(stockRelease.status).toBe(403);
    const noReason = await post(
      manager.agent,
      `/api/admin/inventory/sku-freezes/${second.body.freeze.id}/release`,
      { reason: '   ' },
      manager.csrf
    );
    expect(noReason.status).toBe(400);
    const released = await post(
      manager.agent,
      `/api/admin/inventory/sku-freezes/${second.body.freeze.id}/release`,
      { reason: 'replenishment scheduled; stock verified by manager' },
      manager.csrf
    );
    expect(released.status).toBe(200);
    expect(released.body.freeze.status).toBe('RELEASED');
    expect(released.body.inventory[0]).toMatchObject({ frozen: false, activeFreezeId: null });
    const secondList = await manager.agent.get(`/api/admin/inventory/discrepancies?status=OPEN&skuId=${blackSkuId}`);
    expect(secondList.body.discrepancies.filter((row: { id: string }) => row.id === second.body.discrepancy.id)[0].activeFreezeId).toBeNull();

    // RESOLVED requires an APPROVED correction request linked to the discrepancy.
    const fourth = await post(
      stock.agent,
      '/api/admin/inventory/discrepancies',
      { skuId: blackSkuId, warehouseId, countedOnHand: 35, reason: 'fourth count' },
      stock.csrf
    );
    expect(fourth.status).toBe(201);
    expect(fourth.body.freezeCreated).toBe(true);
    const noCorrection = await patch(
      manager.agent,
      `/api/admin/inventory/discrepancies/${fourth.body.discrepancy.id}/resolve`,
      { status: 'RESOLVED', note: 'trying without a correction' },
      manager.csrf
    );
    expect(noCorrection.status).toBe(409);
    expect(noCorrection.body.error.code).toBe('correction_required');
    const correctionId = randomUUID();
    await pool.query(
      `INSERT INTO inventory_correction_requests
        (id, request_type, discrepancy_id, reason, status, requested_by_user_id, requested_by_label,
         decided_by_user_id, decided_by_label, decided_at)
       VALUES ($1, 'STOCK_COUNT_RESOLUTION', $2, 'adjust recorded stock to physical count', 'APPROVED',
               $3, 'v1.stock', $4, 'v1.manager', now())`,
      [correctionId, fourth.body.discrepancy.id, adminId, adminId]
    );
    const resolved = await patch(
      manager.agent,
      `/api/admin/inventory/discrepancies/${fourth.body.discrepancy.id}/resolve`,
      {
        status: 'RESOLVED',
        note: 'correction approved and executed',
        resolutionCorrectionId: correctionId,
      },
      manager.csrf
    );
    expect(resolved.status).toBe(200);
    expect(resolved.body.discrepancy.status).toBe('RESOLVED');
    expect(resolved.body.discrepancy.resolutionCorrectionId).toBe(correctionId);
    expect(resolved.body.freeze.status).toBe('RELEASED');

    // Count at or above recorded on_hand is not a discrepancy.
    const invalidCount = await post(
      stock.agent,
      '/api/admin/inventory/discrepancies',
      { skuId: blackSkuId, warehouseId, countedOnHand: 100, reason: 'not lower' },
      stock.csrf
    );
    expect(invalidCount.status).toBe(422);
    expect(invalidCount.body.error.code).toBe('invalid_count');

    // A count above reserved but below on_hand records the discrepancy without a freeze.
    const noFreeze = await post(
      stock.agent,
      '/api/admin/inventory/discrepancies',
      { skuId: redSkuId, warehouseId, countedOnHand: 45, reason: 'red sku variance' },
      stock.csrf
    );
    expect(noFreeze.status).toBe(201);
    expect(noFreeze.body.discrepancy).toMatchObject({ freezeRequired: false, shortageQuantity: 5 });
    expect(noFreeze.body.freeze).toBeNull();
    expect(noFreeze.body.freezeCreated).toBe(false);
    expect(noFreeze.body.inventory).toMatchObject({ onHand: 50, reserved: 0, frozen: false, activeFreezeId: null });
  }, 120_000);
});
