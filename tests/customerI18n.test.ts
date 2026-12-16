import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BUSINESS_REFERENCE_PRICE_NOTE,
  CUSTOMER_LOCALES,
  LEGACY_REFERENCE_PRICE_NOTE,
  customerContent,
  customerDate,
  customerEnumLabel,
  customerHistoryEventDetail,
  customerHistoryEventLabel,
  customerLineCount,
  customerMessage,
  customerMessageEntry,
  customerPriceNote,
  customerSystemNote,
  customerText,
  customerUsd,
  hasCustomerMessage,
  listCustomerMessageKeys,
  normalizeCustomerLocale,
  type CustomerEnumKind,
} from '../src/i18n/customerMessages';
import {
  customerErrorCode,
  customerErrorIsSession,
  customerErrorMessage,
  customerErrorStatus,
  customerFieldErrors,
  customerIssueText,
} from '../src/i18n/customerErrors';
import { AuthApiError } from '../src/auth/api';
import { ORDER_STATUS_META } from '../src/utils/orderStatus';
import { checkPrivacyViolations } from '../src/utils/rules';
import { SHIPPING_METHODS } from '../src/real/shippingDraft';
import {
  TRANSACTION_MESSAGES,
  customerTx,
  customerTxEnum,
  listCustomerTransactionKeys,
  type CustomerTxEnumKind,
} from '../src/real/views/v1Finance/customerTransactionMessages';

const ROOT = process.cwd();
const readSource = (relative: string) => fs.readFileSync(path.join(ROOT, relative), 'utf8');

const CUSTOMER_VIEW_FILES = [
  'src/real/views/CartView.tsx',
  'src/real/views/ProductGallery.tsx',
  'src/real/views/CustomerCatalogView.tsx',
  'src/real/views/v1Ops/CustomerTierProgressPanel.tsx',
  'src/real/views/v1Ops/CustomerPriceDisplay.tsx',
  'src/real/views/v1Ops/customerPricing.ts',
  'src/i18n/customerLanguage.tsx',
  'src/components/ui/EnglishDateField.tsx',
];

const NON_EN_LOCALES = CUSTOMER_LOCALES.filter(locale => locale !== 'en') as Array<'zh-CN' | 'es' | 'fr'>;

const PLAN_STATUSES = ['SUBMITTED', 'ACCEPTED', 'REJECTED', 'SUPERSEDED', 'CONFIRMED'];
const PRICE_APPROVALS = ['NOT_REQUIRED', 'PENDING', 'APPROVED', 'REJECTED', 'SUPERSEDED'];
const ACCEPTANCE_OUTCOMES = ['ACCEPTED', 'REJECTED'];
const RESERVATION_STATUSES = ['ACTIVE', 'EXPIRED', 'RELEASED'];
const ORDER_EVENTS = [
  'SUBMITTED',
  'LINES_MODIFIED',
  'CANCELLED',
  'ADMIN_CANCELLED',
  'PLAN_SUBMITTED',
  'PLAN_ACCEPTED',
  'PLAN_REJECTED',
  'PRICE_APPROVED',
  'PRICE_REJECTED',
  'CONFIRMED',
  'RESERVATION_EXPIRED',
  'RESERVATION_EXTENDED',
  'RESERVATION_RELEASED',
];

const RAW_ENUM = /\b(PENDING_CONFIRMATION|SUBMITTED|LINES_MODIFIED|ADMIN_CANCELLED|PLAN_SUBMITTED|PLAN_ACCEPTED|PLAN_REJECTED|PRICE_APPROVED|PRICE_REJECTED|NOT_REQUIRED|SUPERSEDED|RESERVATION_EXPIRED|RESERVATION_EXTENDED|RESERVATION_RELEASED)\b/;
const INTERNAL_PHASE = /4B-05|Phase 4B|phase 4B/i;

describe('customer message resources (completeness guards)', () => {
  it('has a non-empty zh-CN/es/fr translation for every key', () => {
    const keys = listCustomerMessageKeys();
    expect(keys.length).toBeGreaterThanOrEqual(340);
    for (const key of keys) {
      expect(key.trim(), 'empty key').not.toBe('');
      expect(key, `key should be English source text, not a dotted resource key: ${key}`).not.toMatch(
        /^[a-z0-9]+(\.[a-z0-9]+)+$/i
      );
      for (const locale of NON_EN_LOCALES) {
        const entry = customerMessageEntry(key, locale);
        expect(entry, `${key} [${locale}] missing`).toBeTruthy();
        expect(entry!.trim(), `${key} [${locale}] empty`).not.toBe('');
      }
    }
  });

  it('keeps {placeholder} sets identical between English source and every translation', () => {
    const placeholders = (value: string) =>
      [...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort().join(',');
    for (const key of listCustomerMessageKeys()) {
      for (const locale of NON_EN_LOCALES) {
        expect(
          placeholders(customerMessageEntry(key, locale)!),
          `${key} [${locale}] placeholders`
        ).toBe(placeholders(key));
      }
    }
  });

  it('never stores internal enum codes or development-phase wording in translated customer values', () => {
    for (const key of listCustomerMessageKeys()) {
      for (const locale of NON_EN_LOCALES) {
        const value = customerMessageEntry(key, locale)!;
        expect(value, `${key} [${locale}] raw enum`).not.toMatch(RAW_ENUM);
        expect(value, `${key} [${locale}] internal phase`).not.toMatch(INTERNAL_PHASE);
      }
    }
  });

  it('resolves every customer locale and falls back to English for unknown content', () => {
    expect(CUSTOMER_LOCALES.map(normalizeCustomerLocale)).toEqual(['en', 'zh-CN', 'es', 'fr']);
    expect(normalizeCustomerLocale('de')).toBe('en');
    expect(normalizeCustomerLocale(null)).toBe('en');
    expect(customerText('zh-CN', 'Untranslated source text')).toBe('Untranslated source text');
    expect(customerText('fr', 'constructor')).toBe('constructor');
    expect(hasCustomerMessage('Cart')).toBe(true);
    expect(hasCustomerMessage('Not a real customer message key')).toBe(false);
    expect(customerText('en', 'Plan status: accepted')).toBe('Plan status: accepted');
  });

  it('fixes the Spanish "All features" spelling reported by QA', () => {
    expect(customerText('es', 'All features')).toBe('Todas las características');
    expect(customerText('fr', 'All features')).toBe('Toutes les caractéristiques');
  });

  it('keeps USD, dates and product data independent from the locale', () => {
    expect(customerUsd('en', 1830)).toBe('$18.30');
    expect(customerUsd('fr', 1830)).toContain('18,30');
    expect(customerUsd('es', 1830)).toContain('18,30');
    expect(customerDate('zh-CN', '2026-12-15')).toContain('2026');
    expect(customerContent('zh-CN', 'Pack', '背包')).toBe('背包');
    expect(customerContent('fr', 'Pack', '背包')).toBe('Pack');
    expect(customerContent('es', 'Pack', '背包')).toBe('Pack');
  });
});

describe('customer UI source guards', () => {
  it('only uses customer dictionary keys as literal t()/customerMessage() arguments', () => {
    const missing: string[] = [];
    for (const file of CUSTOMER_VIEW_FILES) {
      const lines = readSource(file).split('\n');
      lines.forEach((line, index) => {
        const patterns = [
          /\bt\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')/g,
          /customerMessage\(locale,\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')/g,
          /customerText\(locale,\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')/g,
        ];
        for (const pattern of patterns) {
          let match: RegExpExecArray | null;
          pattern.lastIndex = 0;
          while ((match = pattern.exec(line))) {
            const raw = (match[1] ?? match[2]).replace(/\\'/g, "'").replace(/\\"/g, '"');
            if (!hasCustomerMessage(raw)) missing.push(`${file}:${index + 1} ${JSON.stringify(raw)}`);
          }
        }
      });
    }
    expect(missing).toEqual([]);
  });

  it('does not pass template literals, server messages or raw errors to t()', () => {
    for (const file of CUSTOMER_VIEW_FILES) {
      const source = readSource(file);
      expect(source, `${file} uses t(\`...\`)`).not.toMatch(/\bt\(\s*`/);
      expect(source, `${file} passes t(err.message)`).not.toMatch(/\bt\(\s*(?:err|error|e|ex)\.message\s*\)/);
      expect(source, `${file} passes t(variable) for server errors`).not.toMatch(/\bt\(\s*err\s*\)/);
    }
  });

  it('keeps raw enums and internal phase names out of customer view source', () => {
    for (const file of CUSTOMER_VIEW_FILES) {
      const source = readSource(file);
      expect(source, `${file} raw enum`).not.toMatch(RAW_ENUM);
      expect(source, `${file} internal phase`).not.toMatch(INTERNAL_PHASE);
    }
  });

  it('keeps the cart/catalog fixes wired (product data, issues, errors, price notes, availability)', () => {
    const cart = readSource('src/real/views/CartView.tsx');
    expect(cart).toContain('customerContent(locale, item.productTitleEn, item.productTitle)');
    expect(cart).toContain('customerContent(locale, item.colorNameEn, item.colorName)');
    expect(cart).toContain('customerIssueText(locale, issue)');
    expect(cart).toContain('customerErrorMessage(err, locale');
    expect(cart).toContain('customerCartPriceNote(locale, cartPricing.pricingMode, cart.priceNote)');
    expect(readSource('src/real/views/v1Ops/customerPricing.ts')).toContain('customerPriceNote(locale, priceNote)');
    expect(cart).toContain("customerMessage(locale, '{count} PCS available'");
    expect(cart).toContain('aria-pressed={draft.shippingMethod === method}');
    expect(cart).not.toContain('PENDING_CONFIRMATION');
    expect(cart).not.toContain('item.issues.join(');
    // P02.2 tail: pluralized cart lines + localized confirmation total.
    expect(cart).toContain("customerLineCount(locale, cart.itemCount)");
    expect(cart).toContain("t('Reference total')");
    expect(cart).toContain('cart-confirm-summary');
    // The raw lowercase "reference total" label was the bug; the English key
    // "Reference total" (and the price-updated sentence mentioning "reference total") are translated.
    expect(cart).not.toMatch(/·\s*reference total/);
    expect(cart).not.toMatch(/>\s*reference total/);
    expect(cart).not.toContain("{cart.itemCount} {t('lines')}");

    const gallery = readSource('src/real/views/ProductGallery.tsx');
    expect(gallery).toContain("customerMessage(locale, '{count} PCS available'");
    expect(gallery).not.toMatch(/\{selectedSku\.available\} PCS available/);

    const catalog = readSource('src/real/views/CustomerCatalogView.tsx');
    expect(catalog).toContain("customerMessage(locale, 'In cart: {count}'");
    expect(catalog).toContain("customerMessage(locale, 'Only {count} PCS are available for {sku}.'");
    expect(catalog).toContain('customerErrorMessage(err, locale');
    expect(catalog).toContain('catalog-no-results');
    expect(catalog).toContain('aria-label={t("Search product code or name")}');
    expect(catalog).not.toContain('In cart: {inCart.quantity}');
    expect(catalog).not.toContain('t(addError)');

    // P15/P13: customer effective prices and tier progress are server-driven and never
    // expose internal floor/exception/approval data.
    expect(catalog).toContain('CustomerPriceInline');
    expect(catalog).toContain('CustomerTierProgressPanel');
    expect(catalog).toContain('normalizeCustomerSkuPricing');
    expect(catalog).toContain('extractPreviewTier');
    expect(catalog).toContain('previewTier={preview ? previewTier : undefined}');
    // task-37: the loaded tier snapshot is cached in the catalogue so returning from
    // the gallery remounts the panel at full height instead of collapsing the list.
    expect(catalog).toContain('initialTier={tierSnapshot}');
    expect(catalog).toContain('onLoaded={setTierSnapshot}');
    expect(catalog).toContain('setTierSnapshot(undefined)');
    const tierPanel = readSource('src/real/views/v1Ops/CustomerTierProgressPanel.tsx');
    expect(tierPanel).toContain('initialTier');
    expect(tierPanel).toContain('LOADING_MIN_HEIGHT');
    expect(tierPanel).toContain('min-h-[160px]');
    expect(gallery).toContain('normalizeCustomerSkuPricing');
    expect(gallery).toContain('CustomerPriceBreakdown');
    expect(cart).toContain('normalizeCartItemPricing');
    expect(cart).toContain('normalizeCartPricing');
    expect(cart).toContain('cart-confirm-price-note');
    for (const file of [
      'src/real/views/CartView.tsx',
      'src/real/views/ProductGallery.tsx',
      'src/real/views/CustomerCatalogView.tsx',
      'src/real/views/v1Ops/CustomerTierProgressPanel.tsx',
      'src/real/views/v1Ops/CustomerPriceDisplay.tsx',
    ]) {
      const source = readSource(file);
      expect(source, `${file} internal floor/approval fields`).not.toMatch(
        /floorPriceCents|floor_price_cents|floorExceptionId|belowFloor|below_floor|BELOW_FLOOR|approvalNote|bankReference/
      );
    }
  });

  it('prepares every key/helper the OrdersView and auth/account handoffs depend on', () => {
    const handoffKeys = [
      // OrdersView customer-visible copy (frontend-admin integrates; see UI_UX_V1 §2.9 F1).
      'updated', 'Revision', 'Order', 'Qty', 'Close', 'Reference', 'Reference total', 'Order details',
      '{count} line', '{count} lines',
      'Loading orders…', 'My company orders', 'All accounts of your company can see these orders.',
      'No orders yet.', 'The price change was declined. Sales must submit a new price state.',
      'The buyer returned this plan to sales.',
      'A plan is active. Reject it or cancel the order to return to sales.',
      '/ pc', 'Sales plan', 'Price approval', 'Buyer acceptance', 'Confirmed order', 'Reservation',
      'Expires', 'Hard deadline', 'Approved extension', 'Accept this plan', 'Reject and return to sales',
      'Rejection reason (optional)', 'Cancel order', 'Cancel this pending order? This cannot be undone.',
      'Reason (optional, max 500 characters)', 'Confirm cancellation', 'Keep order',
      'Save quantity changes', 'History', 'Status note', 'Cancellation', 'Delivery', 'expected ship',
      'Reference prices only.', 'Reference pricing details',
      'Only pending-confirmation orders can be changed or cancelled.',
      'Change at least one quantity first.', 'Order quantities updated. Reference total recalculated.',
      'Order cancelled.', 'Plan accepted. Sales can now confirm the order.', 'Plan returned to sales.',
      'The order could not be loaded.',
      // Login / first-password / account settings surfaces.
      'Sign in', 'Signing in…', 'Username or email', 'Password',
      'Customer accounts use AK usernames. Internal users use their work email.',
      'Password reminder',
      'We recommend changing your initial password. You can skip and change it later in Account settings.',
      'Current password', 'New password', 'Confirm new password',
      'At least 12 characters with a letter and a number.', 'Saving…', 'Save password', 'Skip for now',
      'New passwords do not match.', 'Password updated.', 'Password change failed.',
      'Checking session…', 'Internal users: use your internal email.', 'Sign out',
      'Signed in as', 'You are still using your initial password. We recommend changing it.',
      'Change password', 'Account settings',
      // Customer shell.
      'Catalogue', 'Cart', 'Orders', 'Customer sections', 'AOKING Direct — Return to catalogue',
      'Cart, {count} SKU line', 'Cart, {count} SKU lines',
      // Calendar, shipping, privacy and status vocabulary.
      'Select date', 'Previous month', 'Next month', 'Calendar days', 'Today', 'Clear date', 'Cancel',
      '{label} calendar', 'Express', 'Air', 'Sea', 'Customer Pickup', 'Other',
      'Privacy check failed.',
      'Privacy check: email addresses are not allowed in notes. Contact details are handled offline by sales.',
      'Privacy check: phone numbers are not allowed in notes. Contact details are handled offline by sales.',
      'Privacy check: street addresses are not allowed. The destination country is selected above; final delivery details are handled offline.',
      'Material', 'Size / capacity',
      'No colour-specific image is available. Showing the product image.',
      'Search by English name or ISO3 code', 'Search by country name or ISO3 code',
      'your company', 'lines', 'Minimum 10 whole PCS per SKU.',
      'Only {count} PCS are available for {sku}.', 'The SKU could not be added to the cart.',
      'The cart could not be loaded.', 'The cart could not be updated.',
      'The order could not be submitted.', 'The quantity could not be saved.',
      'The line could not be removed.', 'The cart could not be cleared.',
    ];
    const missing = handoffKeys.filter(key => !hasCustomerMessage(key));
    expect(missing).toEqual([]);
  });

  it('translates every order status badge label in every customer locale', () => {
    for (const meta of Object.values(ORDER_STATUS_META)) {
      expect(customerText('en', meta.en)).toBe(meta.en);
      for (const locale of NON_EN_LOCALES) {
        const label = customerText(locale, meta.en);
        expect(label, `${meta.en} [${locale}]`).not.toBe(meta.en);
        expect(label, `${meta.en} [${locale}] raw enum`).not.toMatch(/^[A-Z_]+$/);
      }
    }
  });

  it('covers shipping methods and privacy-check messages used dynamically by customer views', () => {
    for (const method of SHIPPING_METHODS) {
      expect(hasCustomerMessage(method), `shipping method ${method}`).toBe(true);
      for (const locale of NON_EN_LOCALES) {
        // Some shipping labels are loanwords in a given locale (e.g. "Express" in French);
        // the guard is that a non-empty customer dictionary entry exists.
        expect(customerMessageEntry(method, locale), `${method} [${locale}]`).toBeTruthy();
        expect(customerMessageEntry(method, locale)!.trim()).not.toBe('');
      }
    }
    const samples = ['x@example.com', '+1 415 555 0100', '12 Main Street, Suite 5'];
    const messages = samples.map(sample => checkPrivacyViolations(sample).message).filter(Boolean) as string[];
    expect(messages.length).toBe(3);
    for (const message of messages) {
      expect(hasCustomerMessage(message), `privacy message ${message.slice(0, 40)}`).toBe(true);
      for (const locale of NON_EN_LOCALES) {
        expect(customerText(locale, message)).not.toBe(message);
      }
    }
  });
});

describe('customer enum labels', () => {
  const cases: Array<[CustomerEnumKind, string[]]> = [
    ['planStatus', PLAN_STATUSES],
    ['priceApproval', PRICE_APPROVALS],
    ['acceptance', ACCEPTANCE_OUTCOMES],
    ['reservation', RESERVATION_STATUSES],
    ['orderEvent', ORDER_EVENTS],
  ];

  it('localizes every known enum value and never returns the raw code', () => {
    for (const [kind, values] of cases) {
      for (const value of values) {
        for (const locale of CUSTOMER_LOCALES) {
          const label = customerEnumLabel(locale, kind, value);
          expect(label, `${kind}.${value} [${locale}]`).not.toBe('');
          expect(label, `${kind}.${value} [${locale}] raw code`).not.toBe(value);
          expect(label, `${kind}.${value} [${locale}] raw enum`).not.toMatch(/^[A-Z_]+$/);
        }
        for (const locale of NON_EN_LOCALES) {
          expect(customerEnumLabel(locale, kind, value), `${kind}.${value} [${locale}] untranslated`).not.toBe(
            customerEnumLabel('en', kind, value)
          );
        }
      }
    }
  });

  it('uses a neutral localized fallback for unknown or missing enum values', () => {
    for (const kind of ['planStatus', 'priceApproval', 'acceptance', 'reservation', 'orderEvent'] as CustomerEnumKind[]) {
      for (const locale of CUSTOMER_LOCALES) {
        const label = customerEnumLabel(locale, kind, 'SOMETHING_NEW');
        expect(label).toBe(customerText(locale, 'Status updated'));
        expect(label).not.toBe('SOMETHING_NEW');
        expect(customerEnumLabel(locale, kind, null)).toBe(customerText(locale, 'Status updated'));
      }
    }
  });
});

describe('customer history, system notes and price notes', () => {
  it('localizes customer timeline event labels (including ADMIN_CANCELLED)', () => {
    expect(customerHistoryEventLabel('zh-CN', 'ADMIN_CANCELLED')).toBe('AOKING Direct 已取消');
    expect(customerHistoryEventLabel('fr', 'PLAN_ACCEPTED')).toBe('Proposition acceptée par l’acheteur');
    expect(customerHistoryEventLabel('es', 'CONFIRMED')).not.toBe('CONFIRMED');
    expect(customerHistoryEventLabel('zh-CN', 'UNKNOWN_EVENT')).toBe('状态更新中');
    expect(customerHistoryEventLabel('en', 'UNKNOWN_EVENT')).toBe('Status updated');
  });

  it('strips the server English event label and preserves user-entered reasons verbatim', () => {
    expect(
      customerHistoryEventDetail('zh-CN', 'PLAN_REJECTED', 'Plan returned to sales — 价格太高，请重新报价')
    ).toBe('价格太高，请重新报价');
    expect(customerHistoryEventDetail('fr', 'SUBMITTED', 'Order submitted')).toBe('');
    expect(
      customerHistoryEventDetail('fr', 'CANCELLED', 'Order cancelled by customer — Customer cancelled before confirmation.')
    ).toBe(customerText('fr', 'Customer cancelled before confirmation.'));
    expect(
      customerHistoryEventDetail('es', 'ADMIN_CANCELLED', 'Order cancelled by AOKING Direct — 库存不足')
    ).toBe('库存不足');
    expect(customerHistoryEventDetail('zh-CN', 'PRICE_APPROVED', null)).toBe('');
    expect(
      customerHistoryEventDetail('zh-CN', 'PRICE_APPROVED', 'Price change approved — 备注定金')
    ).toBe('备注定金');
  });

  it('expands customerSystemNote to recognized keys and event labels while keeping user text', () => {
    expect(customerSystemNote('fr', 'Order confirmed. Stock is reserved until 2026-12-15T12:00:00.000Z.')).toContain(
      'Stock réservé'
    );
    expect(customerSystemNote('zh-CN', 'The customer cancelled this pending request. Reason: 要改颜色')).toBe(
      '客户已取消此待确认订单。原因：要改颜色'
    );
    expect(customerSystemNote('zh-CN', 'Full release approved by AOKING Direct.')).toBe(
      customerText('zh-CN', 'Full release approved by AOKING Direct.')
    );
    expect(customerSystemNote('es', 'This order was cancelled after an approved full release. Please submit a new order.')).toBe(
      customerText('es', 'This order was cancelled after an approved full release. Please submit a new order.')
    );
    expect(customerSystemNote('fr', 'Customer cancelled before confirmation.')).toBe(
      customerText('fr', 'Customer cancelled before confirmation.')
    );
    expect(customerSystemNote('zh-CN', 'Order request submitted. Your sales representative will verify quantities and stock before creating a reservation. Submitting does not lock stock.')).toBe(
      customerText('zh-CN', 'Order request submitted. Your sales representative will verify quantities and stock before creating a reservation. Submitting does not lock stock.')
    );
    expect(customerSystemNote('zh-CN', 'Order cancelled by customer')).toBe('客户已取消');
    expect(customerSystemNote('fr', 'Reservation deadline extended')).toBe('Réservation prolongée');
    expect(customerSystemNote('zh-CN', '自由文本：请周五前发货')).toBe('自由文本：请周五前发货');
    expect(customerSystemNote('en', 'Anything user wrote')).toBe('Anything user wrote');
  });

  it('replaces the legacy internal-phase price note with business copy in every locale', () => {
    for (const locale of CUSTOMER_LOCALES) {
      const note = customerPriceNote(locale, LEGACY_REFERENCE_PRICE_NOTE);
      expect(note, `${locale} legacy note`).not.toMatch(INTERNAL_PHASE);
      expect(note, `${locale} legacy note`).not.toContain('4B-05');
      expect(note, `${locale} legacy note`).not.toContain('PENDING_CONFIRMATION');
    }
    expect(customerPriceNote('en', LEGACY_REFERENCE_PRICE_NOTE)).toBe(BUSINESS_REFERENCE_PRICE_NOTE);
    expect(customerPriceNote('zh-CN', BUSINESS_REFERENCE_PRICE_NOTE)).toBe(
      customerText('zh-CN', BUSINESS_REFERENCE_PRICE_NOTE)
    );
    expect(customerPriceNote('zh-CN', '自由价格说明')).toBe('自由价格说明');
    expect(customerPriceNote('fr', '')).toBe('');
  });
});

describe('customer error localization', () => {
  const codeCases = [
    'invalid_credentials',
    'rate_limited',
    'weak_password',
    'same_password',
    'invalid_current_password',
    'session_expired',
    'session_changed',
    'forbidden',
    'account_inactive',
    'brand_not_authorized',
    'product_unavailable',
    'sku_unavailable',
    'insufficient_stock',
    'moq_not_met',
    'cart_empty',
    'cart_version_conflict',
    'order_not_found',
    'order_status_conflict',
    'order_version_conflict',
    'active_plan_exists',
    'reservation_released',
    'plan_not_acceptable',
    'plan_version_conflict',
    'plan_digest_conflict',
    'price_approval_pending',
    'price_approval_rejected',
    'already_accepted',
    'buyer_not_authorized',
    'privacy_violation',
    'no_change',
    'invalid_lines',
    'order_sequence_exhausted',
    'idempotency_conflict',
  ];

  it('maps every known customer error code to localized text without echoing raw details', () => {
    for (const code of codeCases) {
      const raw = new AuthApiError(422, code, 'raw internal detail secret=abc');
      for (const locale of CUSTOMER_LOCALES) {
        const message = customerErrorMessage(raw, locale, 'The request failed.');
        expect(message, `${code} [${locale}]`).not.toBe('');
        expect(message, `${code} [${locale}] leaked raw`).not.toContain('secret=abc');
        expect(message, `${code} [${locale}] echoed code`).not.toContain(code);
        expect(message, `${code} [${locale}] raw enum`).not.toMatch(RAW_ENUM);
      }
      for (const locale of NON_EN_LOCALES) {
        expect(customerErrorMessage(raw, locale), `${code} [${locale}] untranslated`).not.toBe(
          customerErrorMessage(raw, 'en')
        );
      }
    }
  });

  it('maps parameterized server messages with controlled parameters (SKU, counts, stock)', () => {
    const stock = new AuthApiError(
      422,
      'insufficient_stock',
      'SKU AK-1 only has 7 PCS available; 12 PCS cannot be ordered.'
    );
    expect(customerErrorMessage(stock, 'zh-CN')).toBe(
      '规格 AK-1 当前仅可售 7 件，无法订购 12 件。'
    );
    expect(customerErrorMessage(stock, 'fr')).toContain('AK-1');
    expect(customerErrorMessage(stock, 'fr')).toContain('7');
    expect(customerErrorMessage(stock, 'fr')).toContain('12');

    const line = new AuthApiError(409, 'insufficient_stock', 'Only 5 PCS are currently available for this line.');
    expect(customerErrorMessage(line, 'zh-CN')).toBe('该行当前仅可售 5 件。');
    expect(customerErrorMessage(line, 'fr')).toBe('Seulement 5 pièces sont disponibles pour cette ligne.');

    const sku = new AuthApiError(409, 'insufficient_stock', 'Only 5 PCS are currently available for AK-1.');
    expect(customerErrorMessage(sku, 'zh-CN')).toBe('AK-1 当前仅可售 5 件。');

    const discontinued = new AuthApiError(422, 'sku_unavailable', 'SKU AK-1 is discontinued.');
    expect(customerErrorMessage(discontinued, 'zh-CN')).toBe('规格 AK-1 已停售。');
    expect(customerErrorMessage(discontinued, 'es')).toContain('AK-1');

    const moq = new AuthApiError(422, 'moq_not_met', 'SKU AK-1 requires at least 10 PCS.');
    expect(customerErrorMessage(moq, 'zh-CN')).toContain('至少需要 10 件');
    expect(customerErrorMessage(moq, 'fr')).toContain('AK-1');

    const brand = new AuthApiError(422, 'brand_not_authorized', 'Your company is no longer authorized for the brand of AK-1.');
    expect(customerErrorMessage(brand, 'zh-CN')).toContain('AK-1');
    expect(customerErrorMessage(brand, 'zh-CN')).toContain('品牌');
  });

  it('maps all current and P09 password-policy messages (12/15 characters, classes, username)', () => {
    expect(
      customerErrorMessage(new AuthApiError(400, 'weak_password', 'Password must be at least 12 characters.'), 'zh-CN')
    ).toBe('密码至少需要 12 个字符。');
    expect(
      customerErrorMessage(new AuthApiError(400, 'weak_password', 'Password must be at least 15 characters.'), 'zh-CN')
    ).toContain('15');
    expect(
      customerErrorMessage(new AuthApiError(400, 'weak_password', 'Password must be at least 15 characters.'), 'fr')
    ).toContain('15');
    expect(
      customerErrorMessage(
        new AuthApiError(400, 'weak_password', 'Password must contain at least one letter and one number.'),
        'es'
      )
    ).toContain('letra');
    expect(
      customerErrorMessage(new AuthApiError(400, 'weak_password', 'Password must not contain the username.'), 'zh-CN')
    ).toBe('密码不能包含用户名。');
    expect(
      customerErrorMessage(new AuthApiError(400, 'weak_password', 'Password must be at most 128 characters.'), 'zh-CN')
    ).toBe('密码最多 128 个字符。');
    expect(
      customerErrorMessage(new AuthApiError(400, 'weak_password', 'Some brand-new policy wording'), 'zh-CN')
    ).toBe('密码强度不足。');
  });

  it('handles cart conflicts, plan notices, privacy and account-inactive messages', () => {
    expect(
      customerErrorMessage(
        new AuthApiError(409, 'cart_version_conflict', 'The company cart changed in another session. The latest cart has been returned.'),
        'zh-CN'
      )
    ).toContain('最新购物车');
    expect(
      customerErrorMessage(
        new AuthApiError(409, 'cart_version_conflict', 'The company cart changed in another session. Review the latest cart and submit again.'),
        'fr'
      )
    ).toContain('panier');
    expect(
      customerErrorMessage(
        new AuthApiError(403, 'account_inactive', 'The customer company or account is no longer active.'),
        'zh-CN'
      )
    ).toBe('您的企业或账户已停用。');
    expect(
      customerErrorMessage(
        new AuthApiError(422, 'privacy_violation', 'Privacy check: phone numbers are not allowed in notes. Contact details are handled offline by sales.'),
        'zh-CN'
      )
    ).toContain('电话号码');
    expect(
      customerErrorMessage(new AuthApiError(422, 'privacy_violation', 'Privacy check failed.'), 'fr')
    ).toBe('La vérification de confidentialité a échoué.');
    expect(
      customerErrorMessage(new AuthApiError(409, 'price_approval_pending', 'The price change on this plan is still awaiting business approval.'), 'zh-CN')
    ).toContain('等待业务管理员审批');
    expect(
      customerErrorMessage(new AuthApiError(409, 'price_approval_rejected', 'The price change on this plan was declined. Sales must submit a new plan.'), 'fr')
    ).toContain('refusée');
    expect(
      customerErrorMessage(new AuthApiError(409, 'plan_version_conflict', 'A newer plan version exists. Reload before deciding.'), 'es')
    ).toContain('versión más reciente');
  });

  it('falls back safely for unknown codes, strings, plain errors and network failures', () => {
    const unknown = new AuthApiError(500, 'brand_new_server_code', 'SQLSTATE 23505 at internal.table');
    for (const locale of CUSTOMER_LOCALES) {
      const message = customerErrorMessage(unknown, locale);
      expect(message).not.toContain('SQLSTATE');
      expect(message).not.toContain('brand_new_server_code');
      expect(message).not.toBe('');
    }
    expect(customerErrorMessage(unknown, 'zh-CN')).toBe('操作未完成，请重试。');

    const withFallback = customerErrorMessage(new Error('raw socket detail'), 'zh-CN', 'The order could not be submitted.');
    expect(withFallback).toBe('订单提交失败，请重试。');
    expect(withFallback).not.toContain('socket');

    expect(customerErrorMessage(new TypeError('Failed to fetch'), 'fr')).toBe(
      'Erreur réseau. Vérifiez votre connexion et réessayez.'
    );
    expect(customerErrorMessage('Invalid username or password.', 'es')).toBe(
      'Usuario o contraseña incorrectos.'
    );
    expect(customerErrorMessage('Unrecognised raw server sentence', 'zh-CN')).toBe('操作未完成，请重试。');
    expect(customerErrorMessage('', 'zh-CN', 'The request failed.')).toBe('请求失败。');
    expect(customerErrorMessage(null, 'en')).toBe('The action could not be completed. Please try again.');
  });

  it('exposes code/status/session helpers used by views', () => {
    const expired = new AuthApiError(401, 'session_expired', 'Your session has expired.');
    expect(customerErrorCode(expired)).toBe('session_expired');
    expect(customerErrorStatus(expired)).toBe(401);
    expect(customerErrorIsSession(expired)).toBe(true);
    expect(customerErrorIsSession(new AuthApiError(403, 'forbidden', 'x'))).toBe(false);
    expect(customerErrorIsSession(new AuthApiError(409, 'session_changed', 'Please refresh this page.'))).toBe(true);
    expect(customerErrorCode(new Error('x'))).toBeUndefined();
    expect(customerErrorStatus('x')).toBeUndefined();
  });

  it('maps structured field errors without leaking unknown messages', () => {
    const error = new AuthApiError(422, 'invalid_request', 'Validation failed', {
      fieldErrors: {
        email: 'Invalid username or password.',
        note: 'Unrecognised field detail',
      },
    });
    const zh = customerFieldErrors(error, 'zh-CN');
    expect(zh.email).toBe('用户名或密码错误。');
    expect(zh.note).toBe('请检查填写的信息后重试。');
    expect(zh.note).not.toContain('Unrecognised');
    expect(customerFieldErrors(new Error('x'), 'fr')).toEqual({});
  });
});

describe('customer cart issue localization', () => {
  it('maps all known cart issue forms with parameters across every locale', () => {
    expect(customerIssueText('zh-CN', 'This product is no longer published.')).toBe('该商品已下架，暂不可订购。');
    expect(customerIssueText('fr', 'This SKU is discontinued.')).toBe('Cette déclinaison n’est plus proposée.');
    expect(customerIssueText('es', 'Your company is no longer authorized for this brand.')).toBe(
      'Su empresa ya no está autorizada para esta marca.'
    );
    expect(customerIssueText('zh-CN', 'Only 5 PCS are currently available for this line.')).toBe('该行当前仅可售 5 件。');
    expect(customerIssueText('fr', 'Only 5 PCS are currently available for this line.')).toBe(
      'Seulement 5 pièces sont disponibles pour cette ligne.'
    );
    expect(customerIssueText('zh-CN', 'Only 5 PCS are currently available for AK-1.')).toBe('AK-1 当前仅可售 5 件。');
    expect(customerIssueText('es', 'Only 5 PCS are currently available for AK-1.')).toContain('AK-1');
  });

  it('falls back to a safe localized message for unknown issues and never echoes raw English', () => {
    for (const locale of NON_EN_LOCALES) {
      const message = customerIssueText(locale, 'Internal warehouse note XYZ-99');
      expect(message).not.toContain('XYZ-99');
      expect(message).not.toContain('Internal warehouse');
      expect(message).toBe(customerText(locale, 'This item is currently unavailable.'));
    }
    expect(customerIssueText('en', 'Internal warehouse note XYZ-99')).toBe('This item is currently unavailable.');
    expect(customerIssueText('en', 'Only 5 PCS are currently available for AK-1.')).toBe(
      'Only 5 PCS are currently available for AK-1.'
    );
    expect(customerIssueText('zh-CN', '')).toBe('');
  });
});

describe('P23/P27/P28 customer transaction copy (merged into shared dictionary)', () => {
  const PANEL_FILES = [
    'src/real/views/v1Finance/CustomerOrderFinancePanel.tsx',
    'src/real/views/v1Fulfillment/CustomerOrderFulfillmentPanel.tsx',
    'src/real/views/v1Fulfillment/DocumentsOrderPanel.tsx',
    'src/real/views/v1Fulfillment/AfterSalesOrderPanel.tsx',
    'src/real/views/v1Fulfillment/OrderActivityPanel.tsx',
  ];

  const ENUM_CASES: Array<[CustomerTxEnumKind, string[]]> = [
    ['paymentStatus', ['UNPAID', 'PARTIALLY_PAID', 'PAID', 'SETTLED', 'OVERPAID', 'REFUNDED', 'PROCESSING']],
    ['paymentRecord', ['ACTIVE', 'REVERSED']],
    ['refundKind', ['GOODS', 'OVERPAYMENT']],
    ['logistics', ['PENDING', 'IN_TRANSIT', 'DELIVERED', 'EXCEPTION']],
    ['transport', ['Express', 'Air', 'Sea', 'Customer Pickup', 'Other']],
    ['timelineNode', ['SUBMITTED', 'CONFIRMED', 'PAID', 'PAYMENT_RECEIVED', 'PREPARING', 'READY', 'SHIPPED', 'DISPATCHED', 'DELIVERED', 'COMPLETED', 'CANCELLED']],
    ['afterSales', ['OPEN', 'IN_REVIEW', 'LIABILITY_CONFIRMED', 'IN_PROGRESS', 'COMPLETED', 'REJECTED', 'CANCELLED']],
    ['issueType', ['EXCHANGE', 'RETURN', 'SHORT_SHIPMENT_RESHIP', 'WRONG_ITEM', 'DAMAGED', 'OTHER']],
    ['docType', ['PI', 'CI', 'PL']],
  ];

  it('merged every transaction key into customerMessages (no local dictionary remains)', () => {
    const keys = listCustomerTransactionKeys();
    expect(keys.length).toBe(113);
    expect(new Set(keys).size).toBe(113);
    expect(Object.keys(TRANSACTION_MESSAGES).sort()).toEqual([...keys].sort());
    for (const key of keys) {
      expect(hasCustomerMessage(key), `transaction key missing from customerMessages: ${key}`).toBe(true);
      for (const locale of NON_EN_LOCALES) {
        expect(customerTx(locale, key), `${key} [${locale}]`).not.toBe('');
        const entry = TRANSACTION_MESSAGES[key]?.[locale];
        expect(entry, `compat view ${key} [${locale}]`).toBeTruthy();
        expect(entry!.trim()).not.toBe('');
      }
      // Placeholder keys fill controlled params and never leak braces.
      const filled = customerTx('fr', key, { version: 2, doc: 'CI' });
      expect(filled, `${key} params`).not.toMatch(/\{[a-zA-Z]+\}/);
      expect(filled).not.toBe('');
    }
  });

  it('localizes representative payment, delivery, document and after-sales copy', () => {
    expect(customerTx('zh-CN', 'Payment & refunds')).toBe('付款与退款');
    expect(customerTx('es', 'Amount due')).toBe('Importe a pagar');
    expect(customerTx('fr', 'No payment records yet.')).toContain('Aucun paiement');
    expect(customerTx('zh-CN', 'Progress: shipped')).toContain('已发货');
    expect(customerTx('es', 'After-sales status: processing')).toContain('en proceso');
    expect(customerTx('fr', 'Issue: exchange')).toContain('échange');
    expect(customerTx('zh-CN', 'Commercial invoice')).toBe('商业发票');
    expect(customerTx('zh-CN', 'Version {version}', { version: 3 })).toBe('版本 3');
    expect(customerTx('fr', 'Download {doc}', { doc: 'CI' })).toBe('Télécharger CI');
    // Existing shared keys keep their canonical shared translation (e.g. Submitting…).
    expect(customerTx('zh-CN', 'Submitting…')).toBe(customerText('zh-CN', 'Submitting…'));
    expect(customerTx('zh-CN', 'Cancel')).toBe('取消');
  });

  it('localizes every payment/fulfilment/after-sales enum and never shows the raw code', () => {
    for (const [kind, values] of ENUM_CASES) {
      for (const value of values) {
        for (const locale of CUSTOMER_LOCALES) {
          const label = customerTxEnum(locale, kind, value, 'Payment status: updated');
          expect(label, `${kind}.${value} [${locale}]`).not.toBe('');
          expect(label, `${kind}.${value} [${locale}] raw code`).not.toBe(value);
          expect(label, `${kind}.${value} [${locale}] raw enum`).not.toMatch(/^[A-Z_]+$/);
        }
        for (const locale of NON_EN_LOCALES) {
          expect(customerTxEnum(locale, kind, value, 'Payment status: updated'), `${kind}.${value} [${locale}] untranslated`).not.toBe(
            customerTxEnum('en', kind, value, 'Payment status: updated')
          );
        }
      }
    }
  });

  it('uses the translated context fallback for unknown enum values (never the raw code or fallback key)', () => {
    expect(customerTxEnum('zh-CN', 'paymentStatus', 'WEIRD', 'Payment status: updated')).toBe('付款状态：已更新');
    expect(customerTxEnum('fr', 'timelineNode', 'WEIRD', 'Progress: updated')).toBe('Progression : mise à jour');
    expect(customerTxEnum('es', 'issueType', 'WEIRD', 'Issue: other')).toBe('Incidencia: otra');
    expect(customerTxEnum('zh-CN', 'afterSales', 'WEIRD', 'After-sales status: updated')).toBe('售后状态：已更新');
    expect(customerTxEnum('en', 'paymentStatus', 'WEIRD', 'Payment status: updated')).toBe('Payment status: updated');
    expect(customerTxEnum('zh-CN', 'paymentStatus', 'WEIRD', 'Not a real key')).toBe('状态更新中');
    expect(customerTxEnum('zh-CN', 'paymentStatus', null, 'Payment status: updated')).toBe('付款状态：已更新');
  });

  it('every literal tx()/customerTx()/fallback key in the customer panels exists in the shared dictionary', () => {
    const missing: string[] = [];
    const kinds = new Set<string>();
    for (const file of PANEL_FILES) {
      const source = readSource(file);
      expect(source, `${file} uses a template literal for tx()`).not.toMatch(/\btx\(\s*`/);
      const lines = source.split('\n');
      lines.forEach((line, index) => {
        const patterns = [
          /\btx\(\s*'((?:[^'\\]|\\.)*)'/g,
          /\btx\(\s*"((?:[^"\\]|\\.)*)"/g,
          /customerTx\(locale,\s*'((?:[^'\\]|\\.)*)'/g,
          /customerTxEnum\(locale,\s*'([a-zA-Z]+)'/g,
          /customerTxEnum\(locale,\s*'[a-zA-Z]+',[^,]+,\s*'((?:[^'\\]|\\.)*)'/g,
        ];
        for (const pattern of patterns) {
          let match: RegExpExecArray | null;
          pattern.lastIndex = 0;
          while ((match = pattern.exec(line))) {
            const key = match[1].replace(/\\'/g, "'");
            if (pattern.source.includes("'([a-zA-Z]+)'")) {
              kinds.add(key);
              continue;
            }
            if (!hasCustomerMessage(key)) missing.push(`${file}:${index + 1} ${JSON.stringify(key)}`);
          }
        }
      });
    }
    expect(missing).toEqual([]);
    const knownKinds = new Set(ENUM_CASES.map(([kind]) => kind));
    for (const kind of kinds) expect(knownKinds.has(kind as CustomerTxEnumKind), `unknown customerTxEnum kind: ${kind}`).toBe(true);
  });
});

describe('cart line count pluralization (P02.2 tail)', () => {
  it('uses singular for 1 and plural for 0/2+ in all four locales', () => {
    expect(customerLineCount('en', 0)).toBe('0 lines');
    expect(customerLineCount('en', 1)).toBe('1 line');
    expect(customerLineCount('en', 2)).toBe('2 lines');
    expect(customerLineCount('zh-CN', 1)).toBe('1 行');
    expect(customerLineCount('zh-CN', 2)).toBe('2 行');
    expect(customerLineCount('es', 0)).toBe('0 líneas');
    expect(customerLineCount('es', 1)).toBe('1 línea');
    expect(customerLineCount('es', 2)).toBe('2 líneas');
    expect(customerLineCount('fr', 0)).toBe('0 lignes');
    expect(customerLineCount('fr', 1)).toBe('1 ligne');
    expect(customerLineCount('fr', 2)).toBe('2 lignes');
    // Defensive handling of invalid input: rounding/clamping, never NaN/undefined.
    expect(customerLineCount('en', Number.NaN)).toBe('0 lines');
    expect(customerLineCount('en', -3)).toBe('0 lines');
  });

  it('never renders the hard-coded plural "1 lignes" or English "reference total" in French', () => {
    expect(customerLineCount('fr', 1)).not.toBe('1 lignes');
    expect(customerText('fr', 'Reference total')).toBe('Total indicatif');
    expect(customerText('fr', 'Reference total')).not.toMatch(/reference total/i);
  });
});

