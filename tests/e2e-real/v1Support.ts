import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { nextTotp, recordTotpStep } from './mfaState';

/** Shared real-stack helpers for the V1 new-page Playwright specs. */

export const IMAGE_FIXTURE = path.join(process.cwd(), 'tests/e2e-real/fixtures/product.png');

export function uniqueSuffix(): string {
  return `${Date.now().toString().slice(-7)}${Math.floor(Math.random() * 90 + 10)}`;
}

export async function csrfToken(page: Page): Promise<string> {
  const res = await page.request.get('/api/auth/csrf');
  expect(res.status(), 'CSRF token endpoint').toBe(200);
  return (await res.json()).csrfToken as string;
}

export async function postJson<T>(page: Page, csrf: string, url: string, data: unknown): Promise<T> {
  const res = await page.request.post(url, {
    headers: { 'X-CSRF-Token': csrf },
    data,
  });
  if (!res.ok()) throw new Error(`${url} -> ${res.status()} ${await res.text()}`);
  return (await res.json()) as T;
}

export async function getJson<T>(page: Page, url: string): Promise<T> {
  const res = await page.request.get(url);
  if (!res.ok()) throw new Error(`${url} -> ${res.status()} ${await res.text()}`);
  return (await res.json()) as T;
}

export interface PreparedSku {
  csrf: string;
  productId: string;
  productCode: string;
  skuId: string;
  skuCode: string;
  warehouseId: string;
}

/**
 * Create a published product + one image-bound SKU + stock through the real
 * admin APIs (same contract the UI uses). Each call uses a unique code so specs
 * are independent from one another and from prior runs on the shared volume.
 */
export async function createProductSku(
  page: Page,
  unique: string,
  options: { onHand?: number; publish?: boolean; basePriceCents?: number } = {}
): Promise<PreparedSku> {
  const { onHand = 30, publish = true, basePriceCents = 4200 } = options;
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
      basePriceCents,
      imageId: image.id,
      initialInventory: { warehouseId: warehouse.warehouse.id, onHand, unsellable: 0 },
    }
  );
  if (publish) {
    await post(`/api/admin/catalog/products/${product.product.id}/publish`, {});
  }
  return {
    csrf,
    productId: product.product.id,
    productCode: `V1P-${unique}`,
    skuId: sku.sku.id,
    skuCode: `V1P-${unique}-BLK`,
    warehouseId: warehouse.warehouse.id,
  };
}

/**
 * Complete the shared v1Ops StepUpDialog with the real password + real TOTP.
 * The backend consumes the TOTP step atomically for the step-up; record it in
 * the shared MFA state once the dialog closes so the next action picks the next
 * accepted step instead of replaying a consumed code.
 */
export async function completeStepUp(page: Page, email: string, password: string): Promise<void> {
  const dialog = page.getByTestId('step-up-dialog');
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  await dialog.getByTestId('step-up-password').fill(password);
  const { code, step } = await nextTotp(email);
  await dialog.getByTestId('step-up-code').fill(code);
  await dialog.getByTestId('step-up-submit').click();
  const closed = await dialog
    .waitFor({ state: 'hidden', timeout: 25_000 })
    .then(() => true)
    .catch(() => false);
  if (!closed) {
    const error = await dialog
      .locator('[data-testid="step-up-error"]')
      .innerText()
      .catch(() => 'step-up dialog stayed open');
    throw new Error(`Step-up failed: ${error}`);
  }
  recordTotpStep(email, step);
}
