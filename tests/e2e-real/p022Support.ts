import { randomInt } from 'node:crypto';
import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { internalApiLogin, seededAdminSession } from './internalAuth';

/**
 * Shared helpers for the P02.2 four-language / account-preference browser
 * coverage. Every test provisions its own company and accounts through the
 * real admin API so tests are independent of the seeded run accounts and can
 * run alone or inside the full Real Playwright suite.
 */

export type CustomerLocale = 'en' | 'zh-CN' | 'es' | 'fr';
export const LOCALES: CustomerLocale[] = ['en', 'zh-CN', 'es', 'fr'];

export interface ProvisionedCompany {
  code: string;
  companyId: string;
  accountA: { username: string; password: string };
  accountB?: { username: string; password: string };
}

export interface SellableSku {
  skuId: string;
  skuCode: string;
  basePriceCents: number;
  available: number;
}

export const TABS: Record<CustomerLocale, Record<'catalog' | 'cart' | 'orders' | 'account', string>> = {
  en: { catalog: 'Catalogue', cart: 'Cart', orders: 'Orders', account: 'Account settings' },
  'zh-CN': { catalog: '商品目录', cart: '购物车', orders: '订单', account: '账户设置' },
  es: { catalog: 'Catálogo', cart: 'Carrito', orders: 'Pedidos', account: 'Configuración de cuenta' },
  fr: { catalog: 'Catalogue', cart: 'Panier', orders: 'Commandes', account: 'Paramètres du compte' },
};

/** Catalog heading or the authorised-catalogue empty state, depending on the DB contents. */
export const CATALOG_MARKERS: Record<CustomerLocale, string[]> = {
  en: ['Wholesale catalogue', 'No authorised products are published for your company yet.'],
  'zh-CN': ['批发商品目录', '您的企业暂无已发布的授权商品。'],
  es: ['Catálogo mayorista', 'Todavía no hay productos autorizados publicados para su empresa.'],
  fr: ['Catalogue de gros', 'Aucun produit autorisé n’est encore publié pour votre entreprise.'],
};

export const CART_HEADING: Record<CustomerLocale, string> = {
  en: 'Company shared cart',
  'zh-CN': '企业共享购物车',
  es: 'Carrito compartido de la empresa',
  fr: 'Panier partagé de l’entreprise',
};

export const CART_EMPTY: Record<CustomerLocale, string> = {
  en: 'Your company cart is empty.',
  'zh-CN': '企业购物车为空。',
  es: 'El carrito de su empresa está vacío.',
  fr: 'Le panier de votre entreprise est vide.',
};

export const ORDERS_EMPTY: Record<CustomerLocale, string> = {
  en: 'No orders yet.',
  'zh-CN': '暂无订单。',
  es: 'Aún no hay pedidos.',
  fr: 'Aucune commande pour le moment.',
};

export const ACCOUNT_LABELS: Record<CustomerLocale, { heading: string; changePassword: string; savePassword: string }> = {
  en: { heading: 'Account settings', changePassword: 'Change password', savePassword: 'Save password' },
  'zh-CN': { heading: '账户设置', changePassword: '修改密码', savePassword: '保存密码' },
  es: { heading: 'Configuración de cuenta', changePassword: 'Cambiar contraseña', savePassword: 'Guardar contraseña' },
  fr: { heading: 'Paramètres du compte', changePassword: 'Modifier le mot de passe', savePassword: 'Enregistrer le mot de passe' },
};

export const FILTER_LABELS: Record<CustomerLocale, { brand: string; series: string }> = {
  en: { brand: 'All brands', series: 'All series' },
  'zh-CN': { brand: '全部品牌', series: '全部系列' },
  es: { brand: 'Todas las marcas', series: 'Todas las series' },
  fr: { brand: 'Toutes les marques', series: 'Toutes les séries' },
};

/** Normalises ASCII and Unicode spaces so Intl currency output compares reliably. */
export function normaliseSpace(value: string): string {
  return value.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
}

export function expectedUsd(locale: CustomerLocale, cents: number): string {
  if (locale === 'en') return `$${(cents / 100).toFixed(2)}`;
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'USD',
    currencyDisplay: 'code',
  }).format(cents / 100);
}

/**
 * Returns admin request headers for fixture setup. When the seed script captured
 * the admin's real authenticated session (`REAL_E2E_ADMIN_COOKIE/CSRF`) it is
 * reused to avoid consuming TOTP steps for every test fixture; otherwise the
 * helper performs a real TOTP login. Either way the session is a real P09
 * session created through the real MFA flow.
 */
export async function adminApiHeaders(
  request: APIRequestContext,
  email: string,
  password: string
): Promise<Record<string, string>> {
  const seeded = seededAdminSession();
  if (seeded && email === (process.env.REAL_E2E_ADMIN_EMAIL ?? '')) {
    return { 'X-CSRF-Token': seeded.token, Cookie: seeded.cookie };
  }
  const token = await internalApiLogin(request, email, password);
  return { 'X-CSRF-Token': token };
}

export async function provisionCompany(
  request: APIRequestContext,
  adminEmail: string,
  adminPassword: string,
  options: { sibling?: boolean; label?: string } = {}
): Promise<ProvisionedCompany> {
  const headers = await adminApiHeaders(request, adminEmail, adminPassword);
  const code = `C${randomInt(100000, 1000000)}`;
  const created = await request.post('/api/admin/companies', {
    headers,
    data: {
      customerCode: code,
      shortName: `P022 QA ${options.label ?? code}`,
      countryAlpha3: 'USA',
      brandIds: ['brand-aoking'],
    },
  });
  expect(created.status(), 'POST /api/admin/companies').toBe(201);
  const body = await created.json();
  let accountB: { username: string; password: string } | undefined;
  if (options.sibling) {
    const sibling = await request.post(`/api/admin/companies/${body.company.id}/accounts`, {
      headers,
      data: {},
    });
    expect(sibling.status(), 'POST /api/admin/companies/:id/accounts').toBe(201);
    const sub = await sibling.json();
    accountB = { username: sub.username as string, password: sub.temporaryPassword as string };
  }
  return {
    code,
    companyId: body.company.id as string,
    accountA: {
      username: body.primaryUsername as string,
      password: body.temporaryPassword as string,
    },
    accountB,
  };
}

export async function signInViaForm(page: Page, username: string, password: string): Promise<void> {
  await expect(page.getByTestId('real-auth-login')).toBeVisible({ timeout: 20_000 });
  await page.locator('input[autocomplete="username"]').fill(username);
  await page.locator('input[autocomplete="current-password"]').fill(password);
  await page.locator('button[type="submit"]').click();
}

/** Enters the customer shell, skipping the one-time initial-password reminder if shown. */
export async function enterCustomerWorkspace(page: Page): Promise<void> {
  await page.getByTestId('real-auth-login').waitFor({ state: 'hidden', timeout: 20_000 });
  const skip = page.getByTestId('skip-password-reminder');
  const catalogTab = page.getByTestId('real-tab-catalog');
  await skip.or(catalogTab).first().waitFor({ timeout: 20_000 });
  if (await skip.isVisible().catch(() => false)) {
    await skip.click();
    await catalogTab.waitFor({ timeout: 20_000 });
  }
  await page.getByTestId('customer-language').waitFor({ timeout: 15_000 });
}

export async function signOutCustomer(page: Page): Promise<void> {
  // The locale picker/header buttons carry translated labels, so use the last
  // aria-labelled header button (Sign out) rather than an English name match.
  await page.locator('header button[aria-label]').last().click();
  await expect(page.getByTestId('real-auth-login')).toBeVisible({ timeout: 15_000 });
}

export async function setCustomerLocale(page: Page, locale: CustomerLocale): Promise<void> {
  const picker = page.getByTestId('customer-language');
  await picker.selectOption(locale);
  await expect(picker).toHaveValue(locale);
  await expect(page.locator('html')).toHaveAttribute('lang', locale);
}

export async function customerMainText(page: Page): Promise<string> {
  return normaliseSpace(await page.locator('main').innerText());
}

export async function expectCatalogLocale(page: Page, locale: CustomerLocale): Promise<void> {
  const markers = CATALOG_MARKERS[locale];
  await expect
    .poll(async () => {
      const text = await customerMainText(page);
      return markers.some(marker => text.includes(marker));
    }, { timeout: 15_000 })
    .toBe(true);
}

/** Returns one active SKU with at least 10 available, or null when the database has no stock yet. */
export async function findSellableSku(page: Page): Promise<SellableSku | null> {
  const response = await page.request.get('/api/catalog/products');
  if (!response.ok()) return null;
  const body = await response.json();
  for (const product of body.products ?? []) {
    for (const sku of product.skus ?? []) {
      if (sku.sellableStatus === 'active' && Number(sku.available) >= 10) {
        return {
          skuId: sku.id as string,
          skuCode: sku.skuCode as string,
          basePriceCents: Number(sku.basePriceCents),
          available: Number(sku.available),
        };
      }
    }
  }
  return null;
}

export async function addCartItem(page: Page, skuId: string, quantity: number): Promise<void> {
  const token = (await (await page.request.get('/api/auth/csrf')).json()).csrfToken as string;
  const before = (await (await page.request.get('/api/cart')).json()).cart;
  const added = await page.request.put(`/api/cart/items/${skuId}`, {
    headers: { 'X-CSRF-Token': token },
    data: { quantity, expectedRevision: before.revision },
  });
  expect(added.status(), `PUT /api/cart/items/${skuId}`).toBe(200);
}

/** Opens the cart tab after a reload and waits for the cart UI to be ready. */
export async function openCartAfterReload(page: Page): Promise<void> {
  await page.reload();
  await enterCustomerWorkspace(page);
  await page.getByTestId('real-tab-cart').click();
  await page.getByTestId('cart-empty').or(page.getByTestId('cart-item').first()).waitFor({ timeout: 20_000 });
}

/** Creates a fresh company/customer, logs in, and adds one available SKU to its cart. */
export async function prepareCartWithSku(
  page: Page,
  request: APIRequestContext,
  adminEmail: string,
  adminPassword: string,
  label: string
): Promise<{
  company: ProvisionedCompany;
  sku: SellableSku;
  cart: Record<string, any>;
} | null> {
  const company = await provisionCompany(request, adminEmail, adminPassword, { label });
  await page.goto('/');
  await signInViaForm(page, company.accountA.username, company.accountA.password);
  await enterCustomerWorkspace(page);
  const sku = await findSellableSku(page);
  if (!sku) return null;
  await addCartItem(page, sku.skuId, 12);
  const cart = (await (await page.request.get('/api/cart')).json()).cart as Record<string, any>;
  return { company, sku, cart };
}

/** Fetches the admin audit log (latest 100 entries) through the logged-in admin browser session. */
export async function adminAuditLogs(page: Page): Promise<Array<Record<string, any>>> {
  const response = await page.request.get('/api/admin/audit-logs?limit=100');
  expect(response.status(), 'GET /api/admin/audit-logs').toBe(200);
  return ((await response.json()).logs ?? []) as Array<Record<string, any>>;
}

export function languageEvents(
  logs: Array<Record<string, any>>,
  targetId: string
): Array<Record<string, any>> {
  return logs.filter(log => log.action === 'LANGUAGE_CHANGED' && log.target_id === targetId);
}
