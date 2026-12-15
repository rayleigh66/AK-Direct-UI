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
 * Reproductions of P02.2 four-language gaps found during the 2026-12-15 QA
 * pass. Each test is marked `test.fail(...)` with the file/line of the gap:
 * it runs the real browser flow, fails on the current build as expected, and
 * will turn into an "unexpected pass" (failing the run) once the business code
 * is fixed, prompting removal of the annotation.
 */

const ADMIN_EMAIL = process.env.REAL_E2E_ADMIN_EMAIL ?? '';
const ADMIN_PASSWORD = process.env.REAL_E2E_ADMIN_PASSWORD ?? '';

test('[known P02.2 gap] customer orders heading and subtitle follow the selected language', async ({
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

  // OrdersView.tsx:688-698 renders raw English literals instead of calling
  // text()/t(), although customerMessages.ts already holds both translations.
  test.fail(
    true,
    'P02.2 gap: src/real/views/OrdersView.tsx:688-698 renders "My company orders" and its subtitle in English for every customer locale.'
  );
  await expect(page.locator('main')).toContainText('Commandes de mon entreprise');
  await expect(page.locator('main')).toContainText(
    'Tous les comptes de votre entreprise peuvent voir ces commandes.'
  );
});

test('[known P02.2 gap] Spanish catalogue tag filter uses Spanish spelling', async ({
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

  // customerMessages.ts:180 uses the French word "caractéristiques" for es.
  test.fail(
    true,
    'P02.2 gap: src/i18n/customerMessages.ts:180 Spanish "All features" reads "Todas las caractéristiques" instead of "Todas las características".'
  );
  await expect(tagFilter.locator('option').first()).toHaveText('Todas las características');
});

test('[known P02.2 gap] cart item availability label follows the customer locale', async ({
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

  // CartView.tsx:435 renders "{item.available} PCS available" literally even
  // though customerMessages.ts has a "PCS available" translation.
  test.fail(
    true,
    'P02.2 gap: src/real/views/CartView.tsx:435 renders "PCS available" in English for every customer locale.'
  );
  expect(itemText).not.toMatch(/\d+ PCS available/);
  expect(itemText).toContain('pièces disponibles');
});

test('[known P02.2 gap] calendar cancel label follows the customer locale', async ({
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

  // EnglishDateField.tsx:344 calls t('Cancel'), but customerMessages.ts has no
  // "Cancel" key, so the button falls back to English in every locale.
  test.fail(
    true,
    'P02.2 gap: src/components/ui/EnglishDateField.tsx:344 calls t("Cancel") without a customerMessages entry; the button stays English.'
  );
  await expect(cancel).toHaveText('Annuler');
});

test('[known P02.2 gap][decision] pre-login device language applies to a first-time account', async ({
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

  // Spec §12: "登录前可用设备级偏好，登录后按账户恢复". A brand-new account has
  // preferred_locale NULL; RealAuthGate.tsx:32-38 then falls back to English and
  // discards the French device preference chosen on the sign-in page. Product
  // needs to confirm whether first login should inherit the device preference.
  test.fail(
    true,
    'P02.2 spec ambiguity/gap: RealAuthGate.tsx:32-38,85-88 starts NULL-preference accounts in English; pre-login device locale is not inherited.'
  );
  await expect(picker).toHaveValue('fr');
});
