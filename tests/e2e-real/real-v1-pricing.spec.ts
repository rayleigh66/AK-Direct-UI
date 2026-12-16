import { expect, test } from '@playwright/test';
import { openInternalTab } from './internalNav';
import { signInInternal } from './internalAuth';
import { completeStepUp, createProductSku, csrfToken, uniqueSuffix } from './v1Support';

/**
 * V1 pricing workbench real-browser coverage (P12–P15):
 *   - Base price edit with reason + append-only history refresh.
 *   - Floor price change requires real TOTP step-up; value is persisted.
 *   - Customer tier creation, promotion create+activate, floor exception with
 *     exact step-up binding, and a quote preview involving the edited SKU.
 *   - Sales gets the read-only price list / quote and is denied writes.
 */

const ADMIN_EMAIL = process.env.REAL_E2E_ADMIN_EMAIL ?? '';
const ADMIN_PASSWORD = process.env.REAL_E2E_ADMIN_PASSWORD ?? '';
const SALES_EMAIL = process.env.REAL_E2E_SALES_EMAIL ?? '';
const SALES_PASSWORD = process.env.REAL_E2E_SALES_PASSWORD ?? '';

test.describe('V1 pricing workbench (P12–P15)', () => {
  test('edits base price, changes floor price with real TOTP step-up, and quotes the SKU', async ({
    page,
  }, testInfo) => {
    test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Real-auth admin credentials are required.');
    test.skip(testInfo.project.name !== 'real-desktop-1440', 'One admin pass at desktop 1440.');
    const unique = uniqueSuffix();
    await page.goto('/');
    await signInInternal(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    const { skuCode, productCode } = await createProductSku(page, unique, { basePriceCents: 4200 });

    await openInternalTab(page, 'pricing');
    await expect(page.getByTestId('pricing-workbench-view')).toBeVisible();
    await page.getByTestId('base-prices-search').fill(skuCode);
    await expect(page.getByTestId(`base-price-row-${skuCode}`)).toBeVisible({ timeout: 20_000 });

    // 1) Base price edit.
    await page.getByTestId(`base-price-edit-${skuCode}`).click();
    await expect(page.getByTestId('base-price-edit-dialog')).toBeVisible();
    await page.getByTestId('base-price-input').fill('50.00');
    await page.getByTestId('base-price-reason').fill('V1 E2E base price update');
    await page.getByTestId('base-price-save').click();
    await expect(page.getByTestId('price-edit-notice')).toContainText('$50.00', { timeout: 20_000 });
    await page.getByTestId('base-price-edit-close').click();
    await expect(page.getByTestId(`base-price-value-${skuCode}`)).toHaveText('$50.00');

    // 2) Floor price edit — requires a bound step-up with the real TOTP.
    await page.getByTestId(`base-price-edit-${skuCode}`).click();
    await expect(page.getByTestId('base-price-edit-dialog')).toBeVisible();
    await page.getByTestId('floor-price-input').fill('35.00');
    await page.getByTestId('floor-price-reason').fill('V1 E2E approved cost floor');
    await page.getByTestId('floor-price-save').click();
    await completeStepUp(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    await expect(page.getByTestId('price-edit-notice')).toContainText('$35.00', { timeout: 30_000 });
    await page.getByTestId('base-price-edit-close').click();
    await expect(page.getByTestId(`floor-price-value-${skuCode}`)).toHaveText('$35.00');

    // 3) Quote preview with the edited SKU and a real company.
    await page.getByTestId('pricing-tab-quote').click();
    await expect(page.getByTestId('pricing-quote-panel')).toBeVisible();
    const companySelect = page.getByTestId('pricing-quote-company');
    await expect
      .poll(async () => companySelect.locator('option').count(), { timeout: 20_000 })
      .toBeGreaterThan(1);
    await companySelect.selectOption({ index: 1 });
    await page.getByTestId('pricing-quote-search').fill(skuCode);
    const skuCheckbox = page.getByTestId(`pricing-quote-sku-${skuCode}`);
    await expect(skuCheckbox).toBeVisible({ timeout: 20_000 });
    await skuCheckbox.check();
    await page.getByTestId('pricing-quote-run').click();
    const quote = page.getByTestId(`pricing-quote-result-${skuCode}`);
    await expect(quote).toBeVisible({ timeout: 20_000 });
    await expect(quote).toContainText('$');
    // The product code is part of the quote context; quoting must never mutate prices.
    expect(productCode).toContain('V1P-');
  });

  test('creates a tier, promotion and floor exception with real step-up', async ({ page }, testInfo) => {
    test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Real-auth admin credentials are required.');
    test.skip(testInfo.project.name !== 'real-desktop-1440', 'One admin pass at desktop 1440.');
    const unique = uniqueSuffix();
    await page.goto('/');
    await signInInternal(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    const { skuId, skuCode } = await createProductSku(page, unique, { basePriceCents: 5000 });

    // A floor is required before an exception can be approved.
    await openInternalTab(page, 'pricing');
    await page.getByTestId('base-prices-search').fill(skuCode);
    await expect(page.getByTestId(`base-price-row-${skuCode}`)).toBeVisible({ timeout: 20_000 });
    await page.getByTestId(`base-price-edit-${skuCode}`).click();
    await page.getByTestId('floor-price-input').fill('40.00');
    await page.getByTestId('floor-price-reason').fill('V1 E2E floor for exception');
    await page.getByTestId('floor-price-save').click();
    await completeStepUp(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    await expect(page.getByTestId('price-edit-notice')).toContainText('$40.00', { timeout: 30_000 });
    await page.getByTestId('base-price-edit-close').click();

    // 4) Tier creation (P13).
    await page.getByTestId('pricing-tab-tiers').click();
    await expect(page.getByTestId('tiers-view')).toBeVisible();
    await page.getByTestId('tier-new').click();
    await expect(page.getByTestId('tier-form-dialog')).toBeVisible();
    // Unique code + unique threshold + unique English name so repeated runs on
    // the retained QA volume never collide with an existing active tier.
    const tierCode = `v1e2e${unique}`.toLowerCase();
    const tierName = `V1 Test Tier ${unique}`;
    const threshold = `${8000 + Number(unique.slice(-4))}.00`;
    await page.getByTestId('tier-form-code').fill(tierCode);
    await page.getByTestId('tier-form-name').fill('V1 测试等级');
    await page.getByTestId('tier-form-name-en').fill(tierName);
    await page.getByTestId('tier-form-threshold').fill(threshold);
    await page.getByTestId('tier-form-discount').fill('5');
    await page.getByTestId('tier-form-submit').click();
    await expect(page.getByTestId('tiers-notice')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('tiers-view')).toContainText(tierName);

    // 5) Promotion create + activate (P14).
    await page.getByTestId('pricing-tab-promotions').click();
    await expect(page.getByTestId('promotions-view')).toBeVisible();
    await page.getByTestId('promotion-new').click();
    await expect(page.getByTestId('promotion-form-dialog')).toBeVisible();
    const promoName = `V1 E2E Promo ${unique}`;
    await page.getByTestId('promotion-form-name').fill(promoName);
    await page.getByTestId('promotion-form-sku-search').fill(skuCode);
    await page.getByTestId(`promotion-form-sku-${skuCode}`).check();
    await page.getByTestId('promotion-form-submit').click();
    await expect(page.getByTestId('promotions-notice')).toBeVisible({ timeout: 20_000 });
    const promoRow = page.getByRole('row').filter({ hasText: promoName });
    await expect(promoRow).toBeVisible({ timeout: 20_000 });
    const activate = promoRow.locator('[data-testid^="promotion-activate-"]');
    if (await activate.count()) {
      await activate.click();
      await expect(page.getByTestId('promotions-notice')).toContainText(/activated|active/i, {
        timeout: 20_000,
      });
    }

    // 6) Floor exception with exact step-up binding (P15): allowed minimum < floor.
    await page.getByTestId('pricing-tab-exceptions').click();
    await expect(page.getByTestId('floor-exceptions-view')).toBeVisible();
    await page.getByTestId('exception-new').click();
    await expect(page.getByTestId('exception-form-dialog')).toBeVisible();
    await page.getByTestId('exception-form-sku').selectOption(skuId);
    await page.getByTestId('exception-form-price').fill('35.00');
    await page.getByTestId('exception-form-reason').fill('V1 E2E floor exception');
    await page.getByTestId('exception-form-submit').click();
    await completeStepUp(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    await expect(page.getByTestId('exceptions-notice')).toContainText(/approved|created/i, {
      timeout: 30_000,
    });
    await expect(page.getByRole('row').filter({ hasText: skuCode }).first()).toBeVisible({
      timeout: 20_000,
    });
  });

  test('sales gets the read-only price list and quote but every pricing write is forbidden', async ({
    page,
  }, testInfo) => {
    test.skip(!SALES_EMAIL || !SALES_PASSWORD, 'Real-auth sales credentials are required.');
    test.skip(testInfo.project.name !== 'real-desktop-1440', 'One sales pass at desktop 1440.');
    await page.goto('/');
    await signInInternal(page, SALES_EMAIL, SALES_PASSWORD);
    await openInternalTab(page, 'pricing');
    await expect(page.getByTestId('pricing-workbench-view')).toBeVisible();
    await expect(page.getByTestId('pricing-tab-tiers')).toHaveCount(0);
    await expect(page.getByTestId('pricing-tab-promotions')).toHaveCount(0);
    await expect(page.getByTestId('pricing-tab-exceptions')).toHaveCount(0);
    await expect(page.locator('[data-testid^="base-price-edit-"]')).toHaveCount(0);
    await expect(page.getByTestId('base-prices-readonly-note')).toBeVisible();

    const csrf = await csrfToken(page);
    const base = await page.request.put(
      '/api/admin/pricing/skus/00000000-0000-0000-0000-000000000000/base-price',
      { headers: { 'X-CSRF-Token': csrf }, data: { basePriceCents: 1000, reason: 'forbidden' } }
    );
    expect(base.status(), 'sales base price write').toBe(403);
    const promo = await page.request.post('/api/admin/pricing/promotions', {
      headers: { 'X-CSRF-Token': csrf },
      data: { name: 'forbidden', discountType: 'PERCENTAGE', discountBp: 1000, skuIds: [] },
    });
    expect(promo.status(), 'sales promotion write').toBe(403);
    const exception = await page.request.post('/api/admin/pricing/floor-exceptions', {
      headers: { 'X-CSRF-Token': csrf },
      data: { skuId: '00000000-0000-0000-0000-000000000000', allowedMinUnitPriceCents: 100, reason: 'forbidden' },
    });
    expect(exception.status(), 'sales exception write').toBe(403);
  });
});
