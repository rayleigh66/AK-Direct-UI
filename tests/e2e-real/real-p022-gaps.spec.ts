import { expect, test } from '@playwright/test';
import {
  ORDERS_EMPTY,
  customerMainText,
  enterCustomerWorkspace,
  openCartAfterReload,
  prepareCartWithSku,
  provisionCompany,
  setCustomerLocale,
  signInViaForm,
} from './p022Support';

/**
 * P02.2 four-language regression guards.
 *
 * The first five tests reproduced gaps found during the 2026-12-15 QA pass and
 * were fixed by task-15/task-20 (Spanish spelling, cart availability label,
 * calendar Cancel, pre-login device language, customer Orders heading). They
 * now run as ordinary passing regressions.
 *
 * The remaining known gap is marked `test.fail(...)` with the file/line: it
 * runs the real browser flow, fails on the current build as expected, and will
 * turn into an "unexpected pass" (failing the run) once the business code is
 * fixed, prompting removal of the annotation.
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

test('[known P02.2 gap] cart confirmation summary localizes the reference total', async ({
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

  // CartView.tsx:570 still renders raw English "reference total" (and the fixed
  // plural "1 lignes") inside the French confirmation summary. The dialog
  // should use the existing "Reference total" translation ("Total indicatif").
  test.fail(
    true,
    'P02.2 gap: src/real/views/CartView.tsx:570 renders raw "reference total" (and "1 lignes") in the customer confirmation dialog.'
  );
  await expect(dialog).not.toContainText('reference total');
  await expect(dialog).toContainText('Total indicatif');
});
