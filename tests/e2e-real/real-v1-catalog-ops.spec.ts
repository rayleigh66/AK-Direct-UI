import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { openInternalTab } from './internalNav';
import { signInInternal } from './internalAuth';

/**
 * V1 new-page real-browser coverage (P04/P05/P06/P07/P12):
 *   - Image workbench: filename suggestion, explicit confirmation, real upload + SKU bind.
 *   - Product import: CSV preview diff, atomic commit, formula error row blocks commit.
 *   - Inventory discrepancy: record a short physical count and dismiss it with a note.
 *   - Permission boundary: sales cannot see admin-only tabs or call admin APIs.
 *
 * Every flow uses real internal login + real TOTP (internalAuth) and the real
 * QA stack; assertions read real API responses as well as the rendered UI.
 */

const ADMIN_EMAIL = process.env.REAL_E2E_ADMIN_EMAIL ?? '';
const ADMIN_PASSWORD = process.env.REAL_E2E_ADMIN_PASSWORD ?? '';
const SALES_EMAIL = process.env.REAL_E2E_SALES_EMAIL ?? '';
const SALES_PASSWORD = process.env.REAL_E2E_SALES_PASSWORD ?? '';
const IMAGE_FIXTURE = path.join(process.cwd(), 'tests/e2e-real/fixtures/product.png');

async function csrfToken(page: Page): Promise<string> {
  const res = await page.request.get('/api/auth/csrf');
  expect(res.status(), 'CSRF token endpoint').toBe(200);
  return (await res.json()).csrfToken as string;
}

async function postJson<T>(page: Page, csrf: string, url: string, data: unknown): Promise<T> {
  const res = await page.request.post(url, {
    headers: { 'X-CSRF-Token': csrf },
    data,
  });
  if (!res.ok()) throw new Error(`${url} -> ${res.status()} ${await res.text()}`);
  return (await res.json()) as T;
}

interface PreparedSku {
  csrf: string;
  productId: string;
  productCode: string;
  skuId: string;
  skuCode: string;
  warehouseId: string;
}

async function createProductSku(page: Page, unique: string, onHand = 30): Promise<PreparedSku> {
  const csrf = await csrfToken(page);
  const post = <T,>(url: string, data: unknown) => postJson<T>(page, csrf, url, data);
  const warehouse = await post<{ warehouse: { id: string } }>('/api/admin/warehouses', {
    code: `WH-V1-${unique}`,
    name: 'V1 测试仓',
    nameEn: 'V1 Test Warehouse',
  });
  const product = await post<{ product: { id: string } }>('/api/admin/catalog/products', {
    brandId: 'brand-aoking',
    productCode: `V1P-${unique}`,
    title: 'V1 测试背包',
    titleEn: `V1 Test Pack ${unique}`,
    category: 'Business Backpacks',
    material: 'Polyester',
    capacityOrSize: '20L',
    seriesId: null,
    tagIds: [],
  });
  const imageRes = await page.request.post(`/api/admin/catalog/products/${product.product.id}/images`, {
    headers: { 'X-CSRF-Token': csrf, 'Content-Type': 'image/png' },
    data: await readFile(IMAGE_FIXTURE),
  });
  expect(imageRes.status(), 'upload seed image').toBe(201);
  const { image } = (await imageRes.json()) as { image: { id: string } };
  const sku = await post<{ sku: { id: string } }>(
    `/api/admin/catalog/products/${product.product.id}/skus`,
    {
      skuCode: `V1P-${unique}-BLK`,
      colorName: '黑色',
      colorNameEn: 'Black',
      colorHex: '#222222',
      basePriceCents: 4200,
      imageId: image.id,
      initialInventory: { warehouseId: warehouse.warehouse.id, onHand, unsellable: 0 },
    }
  );
  await post(`/api/admin/catalog/products/${product.product.id}/publish`, {});
  return {
    csrf,
    productId: product.product.id,
    productCode: `V1P-${unique}`,
    skuId: sku.sku.id,
    skuCode: `V1P-${unique}-BLK`,
    warehouseId: warehouse.warehouse.id,
  };
}

test.describe('V1 catalog operations (P04/P05/P07)', () => {
  test('image workbench suggests a SKU binding and binds only after explicit confirmation', async ({
    page,
  }, testInfo) => {
    test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Real-auth admin credentials are required.');
    test.skip(testInfo.project.name !== 'real-desktop-1440', 'One admin pass at desktop 1440.');
    const unique = `${Date.now().toString().slice(-7)}1`;
    await page.goto('/');
    await signInInternal(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    const { productId, productCode, skuId, skuCode } = await createProductSku(page, unique);
    await openInternalTab(page, 'media');
    await expect(page.getByTestId('image-workbench-view')).toBeVisible();
    // Suggestions are resolved against the loaded product list; wait until the
    // freshly created product is present before dropping the file.
    await expect(
      page.getByTestId('image-library-product').locator('option', { hasText: productCode })
    ).toHaveCount(1, { timeout: 20_000 });

    await page.getByTestId('image-queue-input').setInputFiles({
      name: `${skuCode}.png`,
      mimeType: 'image/png',
      buffer: await readFile(IMAGE_FIXTURE),
    });
    await expect(page.getByTestId('image-queue-item')).toHaveCount(1, { timeout: 20_000 });
    await expect(page.getByTestId(`image-queue-match-${skuCode}.png`)).toContainText('SKU');
    await expect(page.getByTestId(`image-queue-sku-${skuCode}.png`)).toHaveValue(skuId);

    // Suggestion alone must not upload; only Confirm & bind selected does.
    const detailBefore = await (await page.request.get(`/api/admin/catalog/products/${productId}`)).json();
    expect(detailBefore.product.images).toHaveLength(1);
    const confirm = page.getByTestId('image-queue-confirm');
    await expect(confirm).toBeEnabled({ timeout: 20_000 });
    await expect(confirm).toContainText('(1)');
    await confirm.click();
    await expect(page.getByTestId('image-queue-result')).toContainText('bound', { timeout: 20_000 });

    const detail = await (await page.request.get(`/api/admin/catalog/products/${productId}`)).json();
    expect(detail.product.images).toHaveLength(2);
    const bound = detail.product.skus.find((sku: { skuCode: string }) => sku.skuCode === skuCode);
    expect(bound?.imageId).toBeTruthy();
    expect(bound.imageId).not.toBe(detailBefore.product.skus[0]?.imageId);
  });

  test('product import previews a CSV diff, commits atomically and blocks formula rows', async ({
    page,
  }, testInfo) => {
    test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Real-auth admin credentials are required.');
    test.skip(testInfo.project.name !== 'real-desktop-1440', 'One admin pass at desktop 1440.');
    const unique = `${Date.now().toString().slice(-7)}2`;
    const code = `IMP-${unique}`;
    await page.goto('/');
    await signInInternal(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    await openInternalTab(page, 'product-import');
    await expect(page.getByTestId('product-import-view')).toBeVisible();

    const csv = `productCode,brand,title,titleEn,category\n${code},brand-aoking,导入测试背包,Import Pack ${unique},Business Backpacks\n`;
    await page.getByTestId('product-import-file').setInputFiles({
      name: 'Products.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(csv, 'utf8'),
    });
    await expect(page.getByTestId('product-import-file-list')).toBeVisible();
    const previewBtn = page.getByTestId('product-import-preview');
    await expect(previewBtn).toBeEnabled({ timeout: 20_000 });
    await previewBtn.click();
    await expect(page.getByTestId('product-import-preview-card')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('product-import-diff')).toContainText(code);
    await expect(page.getByTestId('import-summary-create')).toContainText('1');
    await page.getByTestId('product-import-commit').click();
    await expect(page.getByTestId('product-import-commit-dialog')).toBeVisible();
    await page.getByTestId('product-import-commit-dialog-confirm').click();
    await expect(page.getByTestId('product-import-result-banner')).toContainText('atomically', {
      timeout: 30_000,
    });

    const listRes = await page.request.get(`/api/admin/catalog/products?search=${encodeURIComponent(code)}`);
    expect(listRes.status()).toBe(200);
    const listBody = await listRes.json();
    const products = listBody.products ?? listBody.items ?? [];
    expect(products.some((p: { productCode: string }) => p.productCode === code)).toBe(true);

    // Error-row path: a formula-like title becomes an ERROR row and blocks commit.
    await page.getByTestId('product-import-again').click();
    const badCsv = `productCode,brand,title,titleEn,category\nIMP-ERR-${unique},brand-aoking,=CMD(),Evil,Business Backpacks\n`;
    await page.getByTestId('product-import-file').setInputFiles({
      name: 'Products.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(badCsv, 'utf8'),
    });
    await expect(page.getByTestId('product-import-file-list')).toBeVisible();
    await expect(page.getByTestId('product-import-preview')).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId('product-import-preview').click();
    await expect(page.getByTestId('product-import-preview-card')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('import-summary-error')).toContainText('1');
    await expect(page.getByTestId('product-import-commit')).toBeDisabled();
  });

  test('inventory discrepancy records a short count and dismisses it with a note', async ({
    page,
  }, testInfo) => {
    test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Real-auth admin credentials are required.');
    test.skip(testInfo.project.name !== 'real-desktop-1440', 'One admin pass at desktop 1440.');
    const unique = `${Date.now().toString().slice(-7)}3`;
    await page.goto('/');
    await signInInternal(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    const { skuCode } = await createProductSku(page, unique, 30);
    await openInternalTab(page, 'inventory');
    await page.getByTestId('inventory-search').fill(skuCode);
    await expect(page.getByTestId('inventory-row').filter({ hasText: skuCode })).toBeVisible({
      timeout: 20_000,
    });
    await page.getByTestId(`inventory-discrepancy-open-${skuCode}`).click();
    await expect(page.getByTestId('discrepancy-record-dialog')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('discrepancy-record-counted').fill('20');
    await page.getByTestId('discrepancy-record-reason').fill('Physical count shortage (V1 E2E)');
    await page.getByTestId('discrepancy-record-submit').click();
    await expect(page.getByTestId('discrepancy-record-dialog')).toBeHidden({ timeout: 20_000 });

    // The discrepancy record is visible and can be dismissed with a required note.
    await expect(page.getByTestId('inventory-discrepancy-panel')).toBeVisible({ timeout: 20_000 });
    const dismiss = page.locator('[data-testid^="discrepancy-dismiss-"]').first();
    await expect(dismiss).toBeVisible({ timeout: 20_000 });
    await dismiss.click();
    await expect(page.getByTestId('discrepancy-dismiss-dialog')).toBeVisible();
    // The dismissal note is mandatory: an empty submit shows a validation error.
    await page.getByTestId('discrepancy-dismiss-dialog-confirm').click();
    await expect(page.getByTestId('discrepancy-dismiss-dialog-error')).toBeVisible();
    await page.getByTestId('discrepancy-dismiss-note').fill('Recount confirmed shortage; correction requested.');
    await page.getByTestId('discrepancy-dismiss-dialog-confirm').click();
    await expect(page.getByTestId('discrepancy-dismiss-dialog')).toBeHidden({ timeout: 20_000 });
    await expect(page.getByTestId('discrepancy-notice')).toBeVisible({ timeout: 20_000 });
  });

  test('sales gets read-only catalog-ops pages and is denied writes', async ({ page }, testInfo) => {
    test.skip(!SALES_EMAIL || !SALES_PASSWORD, 'Real-auth sales credentials are required.');
    test.skip(testInfo.project.name !== 'real-desktop-1440', 'One sales pass at desktop 1440.');
    await page.goto('/');
    await signInInternal(page, SALES_EMAIL, SALES_PASSWORD);
    // Media workbench, product import, security and team are admin-only tabs.
    for (const tab of ['media', 'product-import', 'security', 'team']) {
      await expect(page.getByTestId(`real-tab-${tab}`), `sales must not see ${tab}`).toHaveCount(0);
    }
    // Inventory is read-only for sales: rows load, but no adjust/record controls.
    await openInternalTab(page, 'inventory');
    await expect(page.getByTestId('inventory-row').first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('inventory-register-open')).toHaveCount(0);
    await expect(page.getByTestId('inventory-adjust-onhand')).toHaveCount(0);
    await expect(page.getByTestId('inventory-discrepancy-open-V1P-NONE')).toHaveCount(0);
    await expect(page.locator('[data-testid^="inventory-discrepancy-open-"]')).toHaveCount(0);

    // Every write is re-checked by the server, even if a URL is crafted.
    const csrf = await csrfToken(page);
    const image = await page.request.post(
      '/api/admin/catalog/products/00000000-0000-0000-0000-000000000000/images',
      { headers: { 'X-CSRF-Token': csrf, 'Content-Type': 'image/png' }, data: Buffer.from([0x89, 0x50]) }
    );
    expect(image.status(), 'sales image upload').toBe(403);
    const importPreview = await page.request.post('/api/admin/catalog/product-imports/preview', {
      headers: { 'X-CSRF-Token': csrf },
      data: { format: 'CSV', mode: 'UPSERT', sourceName: 'Products.csv', sheets: { Products: [] } },
    });
    expect(importPreview.status(), 'sales product import preview').toBe(403);
    const discrepancy = await page.request.post('/api/admin/inventory/discrepancies', {
      headers: { 'X-CSRF-Token': csrf },
      data: { skuId: '00000000-0000-0000-0000-000000000001', warehouseId: '00000000-0000-0000-0000-000000000002', countedOnHand: 0, reason: 'forbidden' },
    });
    expect(discrepancy.status(), 'sales discrepancy write').toBe(403);
  });
});
