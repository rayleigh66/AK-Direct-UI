import { expect, test, type Page } from '@playwright/test';
import { openInternalTab } from './internalNav';
import { signInInternal } from './internalAuth';
import {
  ACCOUNT_LABELS,
  CART_EMPTY,
  CART_HEADING,
  CATALOG_MARKERS,
  FILTER_LABELS,
  LOCALES,
  ORDERS_EMPTY,
  TABS,
  addCartItem,
  adminAuditLogs,
  customerMainText,
  enterCustomerWorkspace,
  expectCatalogLocale,
  expectedUsd,
  findSellableSku,
  languageEvents,
  normaliseSpace,
  openCartAfterReload,
  provisionCompany,
  setCustomerLocale,
  signInViaForm,
  signOutCustomer,
  type CustomerLocale,
} from './p022Support';

const ADMIN_EMAIL = process.env.REAL_E2E_ADMIN_EMAIL ?? '';
const ADMIN_PASSWORD = process.env.REAL_E2E_ADMIN_PASSWORD ?? '';

const NO_RAW_VALUES = /undefined|\[object Object\]|NaN/;

async function previewShowsLocale(page: Page, locale: CustomerLocale): Promise<boolean> {
  const text = normaliseSpace(await page.getByTestId('catalogue-preview').innerText());
  return CATALOG_MARKERS[locale].some(marker => text.includes(marker));
}

test('login page keeps the device language and translates sign-in errors', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('real-auth-login')).toBeVisible();
  const picker = page.getByTestId('customer-language');
  await expect(picker).toHaveValue('en');
  await expect(page.locator('h1').first()).toHaveText('Sign in');

  await picker.selectOption('es');
  await expect(page.locator('h1').first()).toHaveText('Iniciar sesión');
  await expect(page.getByRole('button', { name: 'Iniciar sesión' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');

  // A reload with no session uses the device-level preference stored locally.
  await page.reload();
  await expect(page.getByTestId('real-auth-login')).toBeVisible();
  await expect(picker).toHaveValue('es');
  await expect(page.locator('h1').first()).toHaveText('Iniciar sesión');

  await picker.selectOption('fr');
  await expect(page.locator('h1').first()).toHaveText('Se connecter');
  // Use a customer-style username (no @): P09 shows a bilingual error for
  // internal-like e-mail hints on the shared login page, while customer
  // usernames get the selected customer locale.
  await page.locator('input[autocomplete="username"]').fill('AK000000Z');
  await page.locator('input[autocomplete="current-password"]').fill('DefinitelyWrongPass123!');
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByRole('alert')).toHaveText('Identifiant ou mot de passe incorrect.');
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
  expect(normaliseSpace(await page.locator('body').innerText())).not.toMatch(NO_RAW_VALUES);
});

test('customer language is account-scoped, survives re-login and is untouched by read-only preview', async ({
  page,
  request,
}) => {
  test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Real-auth admin credentials are required.');
  const company = await provisionCompany(request, ADMIN_EMAIL, ADMIN_PASSWORD, {
    sibling: true,
    label: 'account-scope',
  });
  const sibling = company.accountB!;
  const picker = page.getByTestId('customer-language');

  await page.goto('/');
  await signInViaForm(page, company.accountA.username, company.accountA.password);
  await enterCustomerWorkspace(page);
  await expect(picker).toHaveValue('en');

  // A chooses French; the account preference is saved and restored after reload.
  await setCustomerLocale(page, 'fr');
  await expect(page.getByTestId('real-tab-cart')).toContainText(TABS.fr.cart);
  await expectCatalogLocale(page, 'fr');
  await page.reload();
  await enterCustomerWorkspace(page);
  await expect(picker).toHaveValue('fr');
  const sessionA = (await (await page.request.get('/api/auth/session')).json()).user;
  expect(sessionA.preferredLocale).toBe('fr');

  // Walk through Spanish and Chinese so each account-scoped write leaves an audit event.
  await setCustomerLocale(page, 'es');
  await expect(page.getByTestId('real-tab-orders')).toContainText(TABS.es.orders);
  await setCustomerLocale(page, 'zh-CN');
  await expect(page.getByTestId('real-tab-account')).toContainText(TABS['zh-CN'].account);
  await setCustomerLocale(page, 'fr');
  await signOutCustomer(page);

  // Logging back in restores the account language rather than the device default.
  await signInViaForm(page, company.accountA.username, company.accountA.password);
  await enterCustomerWorkspace(page);
  await expect(picker).toHaveValue('fr');
  await signOutCustomer(page);

  // A second account of the same company starts in English and chooses Spanish independently.
  await signInViaForm(page, sibling.username, sibling.password);
  await enterCustomerWorkspace(page);
  await expect(picker).toHaveValue('en');
  await setCustomerLocale(page, 'es');
  const sessionB = (await (await page.request.get('/api/auth/session')).json()).user;
  expect(sessionB.preferredLocale).toBe('es');
  await signOutCustomer(page);

  // Admin preview switches its own language without writing the customer preferences.
  await signInInternal(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expect(page.getByTestId('internal-shell')).toBeVisible({ timeout: 20_000 });
  const logsBefore = await adminAuditLogs(page);
  const aBefore = languageEvents(logsBefore, sessionA.id);
  const bBefore = languageEvents(logsBefore, sessionB.id);
  expect(aBefore).toHaveLength(4);
  expect(bBefore).toHaveLength(1);
  const toSequence = (events: Array<Record<string, any>>) =>
    events.slice().reverse().map(event => event.details?.to);
  expect(toSequence(aBefore)).toEqual(['fr', 'es', 'zh-CN', 'fr']);
  expect(toSequence(bBefore)).toEqual(['es']);
  expect(aBefore.every(event => event.actor_type === 'customer' && event.actor_id === sessionA.id)).toBe(true);
  expect(bBefore.every(event => event.actor_type === 'customer' && event.actor_id === sessionB.id)).toBe(true);

  await openInternalTab(page, 'preview');
  const preview = page.getByTestId('catalogue-preview');
  await expect(preview).toBeVisible();
  const companyOption = page.getByTestId('preview-company')
    .locator('option')
    .filter({ hasText: company.code });
  await expect(companyOption).toHaveCount(1);
  await page.getByTestId('preview-company').selectOption((await companyOption.getAttribute('value'))!);
  const previewPicker = preview.getByTestId('customer-language');
  await expect(previewPicker).toHaveValue('en');
  await previewPicker.selectOption('zh-CN');
  await expect(previewPicker).toHaveValue('zh-CN');
  await expect.poll(() => previewShowsLocale(page, 'zh-CN'), { timeout: 15_000 }).toBe(true);
  await previewPicker.selectOption('es');
  await expect(previewPicker).toHaveValue('es');
  await expect.poll(() => previewShowsLocale(page, 'es'), { timeout: 15_000 }).toBe(true);
  // The preview stays inside the internal shell and never exposes a customer cart badge.
  await expect(page.getByTestId('internal-shell')).toBeVisible();
  await expect(page.getByTestId('cart-badge')).toHaveCount(0);

  const logsAfter = await adminAuditLogs(page);
  expect(languageEvents(logsAfter, sessionA.id)).toHaveLength(aBefore.length);
  expect(languageEvents(logsAfter, sessionB.id)).toHaveLength(bBefore.length);
  expect(languageEvents(logsAfter, sessionA.id).every(event => event.actor_type === 'customer')).toBe(true);
  expect(languageEvents(logsAfter, sessionB.id).every(event => event.actor_type === 'customer')).toBe(true);

  // Customer A still sees French, and preview never added anything to the company cart.
  await page.getByRole('button', { name: /Sign out/ }).click();
  await expect(page.getByTestId('real-auth-login')).toBeVisible({ timeout: 15_000 });
  await signInViaForm(page, company.accountA.username, company.accountA.password);
  await enterCustomerWorkspace(page);
  await expect(picker).toHaveValue('fr');
  await page.getByTestId('real-tab-cart').click();
  await expect(page.getByTestId('cart-empty')).toBeVisible();
  await signOutCustomer(page);

  // Customer B still sees Spanish.
  await signInViaForm(page, sibling.username, sibling.password);
  await enterCustomerWorkspace(page);
  await expect(picker).toHaveValue('es');
});

test('four customer surfaces translate across every locale without raw values', async ({
  page,
  request,
}) => {
  test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Real-auth admin credentials are required.');
  const company = await provisionCompany(request, ADMIN_EMAIL, ADMIN_PASSWORD, { label: 'surfaces' });
  await page.goto('/');
  await signInViaForm(page, company.accountA.username, company.accountA.password);
  await enterCustomerWorkspace(page);

  for (const locale of LOCALES) {
    await page.getByTestId('real-tab-catalog').click();
    await setCustomerLocale(page, locale);
    await expectCatalogLocale(page, locale);

    for (const tab of ['catalog', 'cart', 'orders', 'account'] as const) {
      await expect(page.getByTestId(`real-tab-${tab}`)).toContainText(TABS[locale][tab]);
    }

    // Catalogue filters are rendered only when at least one product is published.
    if (await page.getByTestId('catalog-search').count()) {
      await expect(page.getByTestId('catalog-brand-filter').locator('option').first())
        .toHaveText(FILTER_LABELS[locale].brand);
      await expect(page.getByTestId('catalog-series-filter').locator('option').first())
        .toHaveText(FILTER_LABELS[locale].series);
    }

    await page.getByTestId('real-tab-cart').click();
    await expect(page.getByTestId('cart-empty')).toContainText(CART_EMPTY[locale], { timeout: 15_000 });
    let text = await customerMainText(page);
    expect(text).toContain(CART_HEADING[locale]);
    expect(text).not.toMatch(NO_RAW_VALUES);

    await page.getByTestId('real-tab-orders').click();
    await expect
      .poll(async () => (await customerMainText(page)).includes(ORDERS_EMPTY[locale]), { timeout: 15_000 })
      .toBe(true);
    text = await customerMainText(page);
    expect(text).not.toMatch(NO_RAW_VALUES);

    await page.getByTestId('real-tab-account').click();
    await expect(page.getByTestId('account-settings')).toContainText(ACCOUNT_LABELS[locale].heading);
    await expect(page.getByTestId('account-settings')).toContainText(ACCOUNT_LABELS[locale].changePassword);
    await expect(page.getByTestId('account-settings')).toContainText(ACCOUNT_LABELS[locale].savePassword);
    text = await customerMainText(page);
    expect(text).not.toMatch(NO_RAW_VALUES);
  }
});

test('cart line, quantity, delivery method and USD cents survive locale switches', async ({
  page,
  request,
}) => {
  test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Real-auth admin credentials are required.');
  const company = await provisionCompany(request, ADMIN_EMAIL, ADMIN_PASSWORD, { label: 'cart-locale' });
  await page.goto('/');
  await signInViaForm(page, company.accountA.username, company.accountA.password);
  await enterCustomerWorkspace(page);
  const sku = await findSellableSku(page);
  test.skip(!sku, 'No published SKU with stock is available for the cart locale check.');
  await addCartItem(page, sku!.skuId, 12);
  const cart = (await (await page.request.get('/api/cart')).json()).cart as Record<string, any>;
  expect(cart.referenceTotalCents).toBeGreaterThan(0);

  await openCartAfterReload(page);
  const item = page.getByTestId('cart-item').filter({ hasText: sku!.skuCode });
  await expect(item).toBeVisible({ timeout: 20_000 });
  await page.locator('[data-testid="delivery-method"][data-method="Air"]').click();
  await expect(page.locator('[data-testid="delivery-method"][data-method="Air"]')).toHaveClass(/border-slate-900/);

  for (const locale of LOCALES) {
    await setCustomerLocale(page, locale);
    await expect(item).toContainText(sku!.skuCode);
    await expect(item.getByTestId('cart-quantity-input')).toHaveValue('12');
    await expect(page.getByTestId('cart-pieces')).toContainText('12 PCS');
    await expect(page.locator('[data-testid="delivery-method"][data-method="Air"]'))
      .toHaveClass(/border-slate-900/);
    const total = normaliseSpace(await page.getByTestId('cart-reference-total').innerText());
    expect(total).toContain(normaliseSpace(expectedUsd(locale, cart.referenceTotalCents)));
    expect(await customerMainText(page)).not.toMatch(NO_RAW_VALUES);
  }

  // The locale switch is presentation-only: the persisted cart line is unchanged.
  const after = (await (await page.request.get('/api/cart')).json()).cart as Record<string, any>;
  const line = after.items.find((entry: Record<string, any>) => entry.skuId === sku!.skuId);
  expect(line?.quantity).toBe(12);
});
