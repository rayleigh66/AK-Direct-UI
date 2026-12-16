import { expect, test } from '@playwright/test';
import {
  ORDERS_EMPTY,
  customerMainText,
  enterCustomerWorkspace,
  expectCatalogLocale,
  openCartAfterReload,
  prepareCartWithSku,
  provisionCompany,
  setCustomerLocale,
  signInViaForm,
} from './p022Support';

/**
 * P02.2 four-language regression guards.
 *
 * Every test here reproduces a gap found during the 2026-12-15 QA pass and now
 * runs as an ordinary passing regression (no `test.fail` annotations remain):
 * Spanish spelling, cart availability label, calendar Cancel, pre-login device
 * language, customer Orders heading and the cart confirmation summary
 * (localized reference total + singular/plural line count) — fixed by
 * task-15/task-20/task-27.
 */

const ADMIN_EMAIL = process.env.REAL_E2E_ADMIN_EMAIL ?? '';
const ADMIN_PASSWORD = process.env.REAL_E2E_ADMIN_PASSWORD ?? '';

test('customer orders heading and subtitle follow the selected language', async ({
  page,
  request,
}) => {
  test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Real-auth admin credentials are required.');
  const company = await provisionCompany(request, ADMIN_EMAIL, ADMIN_PASSWORD, { label: 'orders-heading' });
  await page.goto('/');
  await signInViaForm(page, company.accountA.username, company.accountA.password);
  await enterCustomerWorkspace(page);
  await setCustomerLocale(page, 'fr');
  await page.getByTestId('real-tab-orders').click();
  await expect
    .poll(async () => (await customerMainText(page)).includes(ORDERS_EMPTY.fr), { timeout: 15_000 })
    .toBe(true);

  // Fixed by task-20: OrdersView now renders both strings through t().
  await expect(page.locator('main')).toContainText('Commandes de mon entreprise');
  await expect(page.locator('main')).toContainText(
    'Tous les comptes de votre entreprise peuvent voir ces commandes.'
  );
});

test('Spanish catalogue tag filter uses Spanish spelling', async ({
  page,
  request,
}) => {
  test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Real-auth admin credentials are required.');
  const company = await provisionCompany(request, ADMIN_EMAIL, ADMIN_PASSWORD, { label: 'es-filter' });
  await page.goto('/');
  await signInViaForm(page, company.accountA.username, company.accountA.password);
  await enterCustomerWorkspace(page);
  await setCustomerLocale(page, 'es');
  // Wait for the catalogue request to settle before deciding whether filters exist
  // (mobile can finish the locale write before the catalogue list renders).
  await expectCatalogLocale(page, 'es');
  if (!(await page.getByTestId('catalog-search').count())) {
    test.skip(true, 'No published products exist, so catalogue filters are not rendered.');
  }
  const tagFilter = page.getByTestId('catalog-tag-filter');

  // Fixed by task-15: es now reads "Todas las características".
  await expect(tagFilter.locator('option').first()).toHaveText('Todas las características');
});

test('cart item availability label follows the customer locale', async ({
  page,
  request,
}) => {
  test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Real-auth admin credentials are required.');
  const prepared = await prepareCartWithSku(page, request, ADMIN_EMAIL, ADMIN_PASSWORD, 'cart-available');
  test.skip(!prepared, 'No published SKU with stock is available for the cart availability check.');
  await openCartAfterReload(page);
  await setCustomerLocale(page, 'fr');
  const item = page.getByTestId('cart-item').filter({ hasText: prepared!.sku.skuCode });
  await expect(item).toBeVisible({ timeout: 20_000 });
  const itemText = (await item.innerText()).replace(/\s+/g, ' ');

  // Fixed by task-15: CartView uses customerMessage('{count} PCS available').
  expect(itemText).not.toMatch(/\d+ PCS available/);
  expect(itemText).toContain('pièces disponibles');
});

test('calendar cancel label follows the customer locale', async ({
  page,
  request,
}) => {
  test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Real-auth admin credentials are required.');
  const prepared = await prepareCartWithSku(page, request, ADMIN_EMAIL, ADMIN_PASSWORD, 'calendar-cancel');
  test.skip(!prepared, 'No published SKU with stock is available for the calendar label check.');
  await openCartAfterReload(page);
  await setCustomerLocale(page, 'fr');
  await page.getByTestId('delivery-date').click();
  await expect(page.getByTestId('delivery-date-month')).toHaveText(
    new Intl.DateTimeFormat('fr', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
      new Date(`${new Date(Date.now() + 14 * 24 * 3600 * 1000).toISOString().slice(0, 10)}T00:00:00Z`)
    )
  );
  const cancel = page.getByTestId('delivery-date-cancel');

  // Fixed by task-15: customerMessages now has the Cancel key.
  await expect(cancel).toHaveText('Annuler');
});

test('pre-login device language applies to a first-time account', async ({
  page,
  request,
}) => {
  test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Real-auth admin credentials are required.');
  const company = await provisionCompany(request, ADMIN_EMAIL, ADMIN_PASSWORD, { label: 'prelogin' });
  await page.goto('/');
  const picker = page.getByTestId('customer-language');
  await picker.selectOption('fr');
  await expect(page.locator('h1').first()).toHaveText('Se connecter');
  await signInViaForm(page, company.accountA.username, company.accountA.password);
  await enterCustomerWorkspace(page);

  // Fixed by P02.2 F4: a NULL-preference account now keeps the pre-login
  // device language, while an existing account preference still wins.
  await expect(picker).toHaveValue('fr');
});

test('cart confirmation summary localizes the reference total and line plural', async ({
  page,
  request,
}, testInfo) => {
  test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Real-auth admin credentials are required.');
  test.skip(testInfo.project.name !== 'real-desktop-1440', 'One desktop check for the confirmation summary.');
  const prepared = await prepareCartWithSku(page, request, ADMIN_EMAIL, ADMIN_PASSWORD, 'cart-confirm-locale');
  test.skip(!prepared, 'No published SKU with stock is available for the cart confirmation check.');
  await openCartAfterReload(page);
  await setCustomerLocale(page, 'fr');

  // Provide a valid shipping draft, then open the confirmation dialog.
  const country = page.getByTestId('delivery-country');
  await country.fill('USA');
  await page.getByRole('option').filter({ hasText: 'USA' }).first().click();
  await page.getByTestId('delivery-date').click();
  await page.getByTestId('delivery-date-today').click();
  await page.getByTestId('cart-submit-open').click();
  const dialog = page.getByTestId('cart-submit-confirm');
  await expect(dialog).toBeVisible({ timeout: 15_000 });

  // Fixed by task-27: the confirmation summary uses the translated "Reference
  // total" ("Total indicatif") and singular/plural line counts ("1 ligne"),
  // never raw English "reference total" or the hard-coded plural "1 lignes".
  const summary = dialog.getByTestId('cart-confirm-summary');
  await expect(summary).toContainText('1 ligne');
  await expect(summary).not.toContainText('1 lignes');
  await expect(summary).toContainText('Total indicatif');
  await expect(dialog).not.toContainText('reference total');
  // prepareCartWithSku adds 12 pieces to a fresh company cart; the reference
  // total is 12 x base price and the summary keeps USD formatting under fr.
  await expect(summary).toContainText('12 PCS');
  await expect(summary).toContainText(customerUsdFr(prepared!.sku.basePriceCents * 12));
});

/** Same USD "code" formatting the customer UI uses outside English. */
function customerUsdFr(cents: number): string {
  return new Intl.NumberFormat('fr', { style: 'currency', currency: 'USD', currencyDisplay: 'code' })
    .format(cents / 100)
    .replace(/[\s\u00a0\u202f]+/g, ' ');
}
