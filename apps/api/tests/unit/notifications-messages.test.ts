import { describe, expect, it } from 'vitest';
import {
  CUSTOMER_LOCALES,
  CUSTOMER_NOTIFICATION_EVENTS,
  GROUP_TEMPLATE_VERSION,
  INTERNAL_EVENTS_BY_CATEGORY,
  INTERNAL_NOTIFICATION_EVENTS,
  INTERNAL_NOTIFICATION_LOCALES,
  INTERNAL_TABS,
  INTERNAL_TEMPLATE_VERSION,
  MANDATORY_NOTIFICATION_EVENTS,
  NOTIFICATION_CATEGORIES,
  NotificationTemplateError,
  WECOM_GROUP_EVENTS,
  WECOM_GROUP_SUMMARY_TEXT,
  buildInternalDeepLink,
  buildNotificationDeepLink,
  buildOrderDeepLink,
  buildWeComGroupSummary,
  customerEmailTemplateKey,
  customerInAppTemplateKey,
  formatBusinessDateTime,
  formatUsdCents,
  getInternalNotificationCategory,
  groupTemplateKey,
  internalTemplateKey,
  isCustomerLocale,
  isCustomerNotificationEvent,
  isInternalNotificationEvent,
  isInternalNotificationLocale,
  isMandatoryNotification,
  isNotificationCategory,
  isNotificationDeliverable,
  isSafeInternalDeepLink,
  isWeComGroupEvent,
  maskAddress,
  maskBankAccount,
  maskEmail,
  maskIdentifier,
  maskPersonName,
  maskPhone,
  maskSensitiveFields,
  normalizeAppBaseUrl,
  normalizeCustomerLocale,
  renderCustomerEmail,
  renderCustomerInAppNotification,
  renderInternalNotification,
  type CustomerLocale,
  type InternalNotificationData,
  type WeComGroupEvent,
} from '../../src/notifications/messages.js';

const ORDER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NOTIFICATION_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const APP_BASE = 'https://direct.aoking.example';

const SAMPLE_DATA: Required<InternalNotificationData> = {
  orderId: ORDER_ID,
  orderNo: 'OD2026121501',
  planVersion: 2,
  expiresAt: 'Dec 18, 2026, 08:00 UTC',
  promisedShipDate: 'Dec 20, 2026',
  customerName: 'Acme Trading',
  actorName: 'sales.li',
  hours: 24,
  reason: 'Customer requested cancellation',
  amountUsd: '$9,975.00',
  oldPriceUsd: '$42.00',
  newPriceUsd: '$40.00',
  skuCode: 'AK-1001',
  skuSummary: 'AK-1001 × 20',
  targetName: 'ops.wang',
  changeSummary: 'granted finance.settle',
  alertTitle: 'Outbox lag high',
  alertSummary: 'Oldest due outbox row is 12 minutes late.',
  backupLabel: 'daily-2026-12-15',
  channelName: 'WeCom sales group',
  problem: 'missing WeCom user mapping',
  // P28 after-sales events
  summary: 'Customer reported two damaged units on arrival',
  reportedByLabel: 'sales.li',
  liabilityOwnerType: 'WAREHOUSE',
  fromStatus: 'IN_REVIEW',
  toStatus: 'IN_PROGRESS',
  ageDays: 8,
};

function expectTemplateError(fn: () => unknown, code: string): NotificationTemplateError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(NotificationTemplateError);
    const templateError = error as NotificationTemplateError;
    expect(templateError.code).toBe(code);
    return templateError;
  }
  throw new Error(`Expected NotificationTemplateError(${code}) but nothing was thrown.`);
}

describe('deep links (Lead contract)', () => {
  it('builds same-origin relative links with only allowlisted tab and id params', () => {
    expect(buildInternalDeepLink('orders')).toBe('/?tab=orders');
    expect(buildInternalDeepLink('orders', { order: ORDER_ID })).toBe(
      `/?tab=orders&order=${ORDER_ID}`
    );
    expect(buildInternalDeepLink('finance', { order: ORDER_ID })).toBe(
      `/?tab=finance&order=${ORDER_ID}`
    );
    expect(buildInternalDeepLink('notifications', { notification: NOTIFICATION_ID })).toBe(
      `/?tab=notifications&notification=${NOTIFICATION_ID}`
    );
    expect(buildNotificationDeepLink(NOTIFICATION_ID)).toBe(
      `/?tab=notifications&notification=${NOTIFICATION_ID}`
    );
    expect(buildOrderDeepLink(ORDER_ID)).toBe(`/?tab=orders&order=${ORDER_ID}`);
    expect(buildOrderDeepLink('OD2026121501', 'approvals')).toBe(
      '/?tab=approvals&order=OD2026121501'
    );
    for (const tab of INTERNAL_TABS) {
      const link = buildInternalDeepLink(tab);
      expect(link).toBe(`/?tab=${tab}`);
      expect(isSafeInternalDeepLink(link)).toBe(true);
    }
  });

  it('rejects unknown tabs, smuggling params, wrong tab/param pairs and unsafe ids', () => {
    expectTemplateError(
      () => buildInternalDeepLink('evil' as never),
      'INVALID_LINK'
    );
    expectTemplateError(
      () => buildInternalDeepLink('orders', { customer: 'Acme' } as never),
      'INVALID_LINK'
    );
    expectTemplateError(
      () =>
        buildInternalDeepLink('orders', {
          order: ORDER_ID,
          notification: NOTIFICATION_ID,
        }),
      'INVALID_LINK'
    );
    expectTemplateError(
      () => buildInternalDeepLink('notifications', { order: ORDER_ID }),
      'INVALID_LINK'
    );
    expectTemplateError(
      () => buildInternalDeepLink('orders', { notification: NOTIFICATION_ID }),
      'INVALID_LINK'
    );

    const badIds = [
      '',
      ' ',
      'buyer@example.com',
      'Acme Trading',
      '$9975.00',
      'token-abc',
      'TOKEN-abc',
      'a/b',
      'a?b=1',
      'a#frag',
      'a b',
      '../../etc/passwd',
      'x'.repeat(65),
    ];
    for (const id of badIds) {
      const error = expectTemplateError(
        () => buildInternalDeepLink('orders', { order: id }),
        'INVALID_LINK'
      );
      if (id.trim().length > 0) expect(error.message).not.toContain(id.trim());
    }
  });

  it('enforces the DB deep-link CHECK plus stricter application rules', () => {
    expect(isSafeInternalDeepLink('/?tab=orders')).toBe(true);
    expect(isSafeInternalDeepLink(`/?tab=notifications&notification=${NOTIFICATION_ID}`)).toBe(true);
    for (const link of [
      '',
      'orders',
      'https://evil.example/?tab=orders',
      '/redirect?to=https://evil.example',
      '/?tab=orders&token=abc',
      '/?tab=orders&TOKEN=abc',
      `/?tab=orders&order=${'a'.repeat(500)}`,
      '/?tab=orders&order=a b',
      '/?tab=orders&order=<script>',
      '/?tab=orders&order="x"',
      '/?tab=orders\\order=x',
      null,
      42,
    ]) {
      expect(isSafeInternalDeepLink(link)).toBe(false);
    }
  });

  it('normalises and validates the public HTTPS app base URL', () => {
    expect(normalizeAppBaseUrl(APP_BASE)).toBe(APP_BASE);
    expect(normalizeAppBaseUrl(`${APP_BASE}/`)).toBe(APP_BASE);
    expect(normalizeAppBaseUrl(`${APP_BASE}/app/`)).toBe(`${APP_BASE}/app`);
    expect(normalizeAppBaseUrl('  https://direct.aoking.example:8443/base  ')).toBe(
      'https://direct.aoking.example:8443/base'
    );

    for (const bad of [
      '',
      'direct.aoking.example',
      'http://direct.aoking.example',
      'javascript:alert(1)',
      'https://user:pass@direct.aoking.example',
      'https://direct.aoking.example/?x=1',
      'https://direct.aoking.example/#frag',
      'https://direct.aoking.example/path?x=1',
      'https://direct.aoking.example/a b',
      'https://direct.aoking.example/a\nb',
      `https://direct.aoking.example/${'a'.repeat(2100)}`,
    ]) {
      const error = expectTemplateError(() => normalizeAppBaseUrl(bad), 'INVALID_APP_BASE_URL');
      expect(error.message).not.toContain('pass');
    }
  });
});

describe('formatting helpers', () => {
  it('formats USD cents as localized USD amounts', () => {
    expect(formatUsdCents(997500)).toBe('$9,975.00');
    expect(formatUsdCents(0)).toBe('$0.00');
    expect(formatUsdCents(4200)).toBe('$42.00');
    expect(formatUsdCents(-500)).toBe('-$5.00');
    expect(formatUsdCents(997500, 'en')).toBe('$9,975.00');
    for (const locale of CUSTOMER_LOCALES) {
      const formatted = formatUsdCents(997500, locale);
      expect(formatted).toContain('9');
      expect(formatted).toMatch(/975/);
    }
    expect(() => formatUsdCents(1.5)).toThrow(TypeError);
    expect(() => formatUsdCents(Number.NaN)).toThrow(TypeError);
    expect(() => formatUsdCents(100, 'not a locale!!')).toThrow(TypeError);
  });

  it('formats timestamps in the business time zone', () => {
    const utc = formatBusinessDateTime('2026-12-18T08:00:00.000Z', { timeZone: 'UTC' });
    expect(utc).toContain('2026');
    expect(utc).toContain('Dec');
    expect(utc).toContain('08:00');
    expect(utc).toContain('UTC');
    const shanghai = formatBusinessDateTime(new Date('2026-12-18T00:30:00.000Z'), {
      locale: 'zh-CN',
      timeZone: 'Asia/Shanghai',
    });
    expect(shanghai).toContain('2026');
    expect(shanghai).toContain('08:30');
    expect(() => formatBusinessDateTime('not-a-date')).toThrow(TypeError);
    expect(() => formatBusinessDateTime('2026-12-18T08:00:00.000Z', { timeZone: 'Mars/Base' })).toThrow(
      TypeError
    );
  });
});

describe('sensitive-field masking', () => {
  it('masks emails, phones, bank accounts, identifiers, names and addresses', () => {
    expect(maskEmail('buyer@example.com')).toBe('b***@example.com');
    expect(maskEmail('a@example.com')).toBe('*@example.com');
    expect(maskEmail('  buyer@example.com ')).toBe('b***@example.com');
    expect(maskEmail('not-an-email')).toBe('n***');
    expect(maskEmail('')).toBe('');
    expect(maskEmail('a@')).toBe('a***');

    expect(maskPhone('+1 (415) 555-0100')).toBe('***0100');
    expect(maskPhone('+86 138 0013 8000')).toBe('***8000');
    expect(maskPhone('123')).toBe('***');
    expect(maskPhone('')).toBe('');

    expect(maskBankAccount('1234 5678 9012 3456')).toBe('****3456');
    expect(maskBankAccount('DE89-3704-0044-0532-0130-00')).toBe('****3000');
    expect(maskBankAccount('1234')).toBe('****');
    expect(maskBankAccount('')).toBe('');

    expect(maskIdentifier('US-12-3456789')).toBe('***6789');
    expect(maskIdentifier('AB-1')).toBe('***');
    expect(maskIdentifier('')).toBe('');

    expect(maskPersonName('张伟')).toBe('张**');
    expect(maskPersonName('John Smith')).toBe('J**');
    expect(maskPersonName('A')).toBe('*');
    expect(maskPersonName('')).toBe('');

    expect(maskAddress('123 Main Street, Springfield')).toBe('***');
    expect(maskAddress('')).toBe('');
  });

  it('deep-masks audit payloads while preserving business fields and structure', () => {
    const circular: Record<string, unknown> = { note: 'loop' };
    circular.self = circular;
    const payload = {
      orderNo: 'OD2026121501',
      status: 'confirmed',
      totalCents: 997500,
      email: 'buyer@example.com',
      phone: '+1 (415) 555-0100',
      bankAccount: '1234 5678 9012 3456',
      taxId: 'US-12-3456789',
      address: '123 Main Street',
      contactName: 'John Smith',
      password: 'pw-value',
      token: 'tok-value',
      secret: 'sec-value',
      apiKey: 'api-key-value',
      webhookUrl: `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${'WEBHOOK-KEY-VALUE'}`,
      destination: 'https://hooks.example.com/notify?access_token=hook-token-value',
      nested: {
        authorization: 'Bearer bearer-token-value',
        cookie: 'aoking_session=session-value',
        key: 12345,
        notes: 'retry key=abc-secret and https://u:p@host.example.com/x',
        list: [{ email: 'nested@example.com' }, 'ok'],
        count: 3,
      },
      at: new Date('2026-12-15T10:00:00.000Z'),
      circular,
    };

    const masked = maskSensitiveFields(payload);
    const serialised = JSON.stringify(masked);
    for (const secret of [
      'buyer@example.com',
      '415) 555-0100',
      '1234 5678 9012 3456',
      'US-12-3456789',
      '123 Main Street',
      'John Smith',
      'pw-value',
      'tok-value',
      'sec-value',
      'api-key-value',
      'WEBHOOK-KEY-VALUE',
      'hook-token-value',
      'bearer-token-value',
      'session-value',
      'abc-secret',
      'u:p@host.example.com',
      'nested@example.com',
    ]) {
      expect(serialised).not.toContain(secret);
    }

    expect(masked.orderNo).toBe('OD2026121501');
    expect(masked.status).toBe('confirmed');
    expect(masked.totalCents).toBe(997500);
    expect(masked.email).toBe('b***@example.com');
    expect(masked.phone).toBe('***0100');
    expect(masked.bankAccount).toBe('****3456');
    expect(masked.taxId).toBe('***6789');
    expect(masked.address).toBe('***');
    expect(masked.contactName).toBe('J**');
    expect(masked.password).toBe('[REDACTED]');
    expect(masked.token).toBe('[REDACTED]');
    expect(masked.secret).toBe('[REDACTED]');
    expect(masked.apiKey).toBe('[REDACTED]');
    expect(masked.webhookUrl).toBe('https://qyapi.weixin.qq.com/…');
    expect(masked.destination).toBe('https://hooks.example.com/…');
    expect(masked.nested.authorization).toBe('[REDACTED]');
    expect(masked.nested.cookie).toBe('[REDACTED]');
    expect(masked.nested.key).toBe('[REDACTED]');
    expect(masked.nested.notes).toBe('retry key=[REDACTED] and https://[REDACTED]@host.example.com/x');
    expect(masked.nested.list[0]).toEqual({ email: 'n***@example.com' });
    expect(masked.nested.list[1]).toBe('ok');
    expect(masked.nested.count).toBe(3);
    expect(masked.at).toBe('2026-12-15T10:00:00.000Z');
    expect(masked.circular.self).toBe('[Circular]');
    // Original payload is not mutated.
    expect(payload.email).toBe('buyer@example.com');
    expect(payload.password).toBe('pw-value');
  });

  it('supports extra sensitive keys, empty values and depth limits', () => {
    const masked = maskSensitiveFields(
      {
        passportNumber: 'P-123456',
        emptySecret: '',
        nothing: null,
        details: { a: { b: { c: 'deep' } } },
        error: new Error('failed key=secret-value'),
      },
      { extraSensitiveKeys: [/passport/i], maxDepth: 3 }
    );
    expect(masked.passportNumber).toBe('[REDACTED]');
    expect(masked.emptySecret).toBe('');
    expect(masked.nothing).toBeNull();
    expect(masked.details.a.b).toBe('[Truncated]');
    expect(masked.error).toEqual({ name: 'Error', message: 'failed key=[REDACTED]' });
    expect(() => maskSensitiveFields({}, { maxDepth: -1 })).toThrow(RangeError);
  });
});

describe('internal notification registry', () => {
  it('covers all six fixed categories with bilingual templates', () => {
    expect([...NOTIFICATION_CATEGORIES]).toEqual([
      'order',
      'finance',
      'approval',
      'inventory',
      'security',
      'system',
    ]);
    expect([...INTERNAL_NOTIFICATION_LOCALES]).toEqual(['en', 'zh-CN']);
    expect(INTERNAL_NOTIFICATION_EVENTS.length).toBeGreaterThanOrEqual(50);
    for (const category of NOTIFICATION_CATEGORIES) {
      expect(INTERNAL_EVENTS_BY_CATEGORY[category].length).toBeGreaterThan(0);
    }
    for (const event of INTERNAL_NOTIFICATION_EVENTS) {
      expect(isInternalNotificationEvent(event)).toBe(true);
      expect(NOTIFICATION_CATEGORIES).toContain(getInternalNotificationCategory(event));
    }
    expect(isInternalNotificationEvent('NOT_A_REAL_EVENT')).toBe(false);
    expect(isInternalNotificationEvent('__proto__')).toBe(false);
    expect(isInternalNotificationEvent(42)).toBe(false);
    expect(isNotificationCategory('order')).toBe(true);
    expect(isNotificationCategory('after-sales')).toBe(false);
    expect(isInternalNotificationLocale('en')).toBe(true);
    expect(isInternalNotificationLocale('zh-CN')).toBe(true);
    expect(isInternalNotificationLocale('fr')).toBe(false);
  });

  it('pins the mandatory whitelist that subscription switches cannot mute', () => {
    const expected = [
      'CONFIRMED_RESERVATION_EXCEPTION',
      'ORDER_SOFT_DELETED',
      'ORDER_ARCHIVED',
      'ORDER_SETTLED',
      'OVERPAYMENT_RECORDED',
      'REFUND_REQUESTED',
      'REFUND_EXECUTED',
      'REVERSAL_REQUESTED',
      'REVERSAL_POSTED',
      'PRICE_APPROVAL_REQUIRED',
      'CUSTOMER_ACCOUNT_REQUESTED',
      'ORDER_DELETION_REQUESTED',
      'ORDER_DELETION_APPROVED',
      'ORDER_DELETION_REJECTED',
      'INVENTORY_CORRECTION_REQUESTED',
      'INVENTORY_CORRECTION_APPROVED',
      'INVENTORY_CORRECTION_REJECTED',
      'INVENTORY_CORRECTION_EXECUTED',
      'INVENTORY_LOSS_RECORDED',
      'PRICE_FLOOR_CHANGED',
      'PERMISSION_CHANGED',
      'SECURITY_2FA_RESET',
      'SECURITY_ACCOUNT_LOCKED',
      'SECURITY_RECOVERY_USED',
      'SYSTEM_ALERT_RAISED',
      'SYSTEM_ALERT_RESOLVED',
      'BACKUP_FAILED',
      'CHANNEL_CONFIG_PROBLEM',
      'FEE_APPROVAL_REQUESTED',
      'OFFLINE_PURCHASE_REQUESTED',
      'FINANCE_ANOMALY_OPENED',
      'FINANCE_ANOMALY_RESOLVED',
    ].sort();
    expect([...MANDATORY_NOTIFICATION_EVENTS].sort()).toEqual(expected);
    // Mandated classes: finance settlement, deletion, permission, floor price,
    // inventory correction, security alerts.
    for (const event of [
      'ORDER_SETTLED',
      'ORDER_DELETION_REQUESTED',
      'PERMISSION_CHANGED',
      'PRICE_FLOOR_CHANGED',
      'INVENTORY_CORRECTION_EXECUTED',
      'SECURITY_2FA_RESET',
    ] as const) {
      expect(isMandatoryNotification(event)).toBe(true);
    }
    expect(isMandatoryNotification('ORDER_SUBMITTED')).toBe(false);
    expect(isMandatoryNotification('PAYMENT_RECORDED')).toBe(false);
  });

  it('lets subscription switches mute only non-mandatory categories', () => {
    expect(isNotificationDeliverable('ORDER_SUBMITTED', { order: false })).toBe(false);
    expect(isNotificationDeliverable('ORDER_SUBMITTED', { finance: false })).toBe(true);
    expect(isNotificationDeliverable('ORDER_SUBMITTED', null)).toBe(true);
    expect(isNotificationDeliverable('ORDER_SUBMITTED', undefined)).toBe(true);
    expect(isNotificationDeliverable('ORDER_SETTLED', { finance: false })).toBe(true);
    expect(isNotificationDeliverable('PERMISSION_CHANGED', { security: false })).toBe(true);
    expect(isNotificationDeliverable('PRICE_FLOOR_CHANGED', { security: false })).toBe(true);
    expect(isNotificationDeliverable('INVENTORY_CORRECTION_EXECUTED', { inventory: false })).toBe(
      true
    );
    expect(isNotificationDeliverable('ORDER_DELETION_REQUESTED', { approval: false })).toBe(true);
    expect(isNotificationDeliverable('SYSTEM_ALERT_RAISED', { system: false })).toBe(true);
    expect(isNotificationDeliverable('PRICE_APPROVED', { approval: false })).toBe(false);
  });
});

describe('internal template rendering', () => {
  it.each(INTERNAL_NOTIFICATION_EVENTS)('renders %s in en and zh-CN with safe links', event => {
    const en = renderInternalNotification({ event, locale: 'en', data: SAMPLE_DATA });
    const zh = renderInternalNotification({ event, locale: 'zh-CN', data: SAMPLE_DATA });
    for (const rendered of [en, zh]) {
      expect(rendered.eventType).toBe(event);
      expect(rendered.category).toBe(getInternalNotificationCategory(event));
      expect(rendered.mandatory).toBe(isMandatoryNotification(event));
      expect(rendered.templateKey).toBe(`in_app.${event.toLowerCase()}`);
      expect(rendered.templateVersion).toBe(INTERNAL_TEMPLATE_VERSION);
      expect(rendered.title.trim().length).toBeGreaterThan(0);
      expect(rendered.body.trim().length).toBeGreaterThan(0);
      expect(rendered.title.length).toBeLessThanOrEqual(200);
      expect(rendered.body.length).toBeLessThanOrEqual(2000);
      expect(rendered.title).not.toMatch(/[{}]/);
      expect(rendered.body).not.toMatch(/[{}]/);
      expect(isSafeInternalDeepLink(rendered.deepLink)).toBe(true);
      expect(rendered.deepLink).toMatch(/^\/\?tab=[a-z-]+(&(order|notification)=[A-Za-z0-9_-]+)?$/);
      expect(rendered.deepLink).not.toContain('://');
      expect(rendered.deepLink).not.toContain('Acme');
      expect(rendered.deepLink).not.toContain('9975');
      expect(rendered.deepLink).not.toContain('AK-1001');
    }
    // Language separation: English templates contain no CJK; Chinese templates do.
    expect(en.title + en.body).not.toMatch(/[\u4e00-\u9fff]/);
    expect(zh.title + zh.body).toMatch(/[\u4e00-\u9fff]/);
  });

  it('renders exact order notification wording and links', () => {
    const submitted = renderInternalNotification({
      event: 'ORDER_SUBMITTED',
      data: { orderId: ORDER_ID, orderNo: 'OD2026121501' },
    });
    expect(submitted).toEqual({
      eventType: 'ORDER_SUBMITTED',
      category: 'order',
      mandatory: false,
      title: 'New order pending confirmation',
      body: 'Order OD2026121501 was submitted and is awaiting sales confirmation.',
      deepLink: `/?tab=orders&order=${ORDER_ID}`,
      locale: 'en',
      templateKey: 'in_app.order_submitted',
      templateVersion: 1,
    });

    const zh = renderInternalNotification({
      event: 'ORDER_SUBMITTED',
      locale: 'zh-CN',
      data: { orderId: ORDER_ID, orderNo: 'OD2026121501' },
    });
    expect(zh.title).toBe('新订单待确认');
    expect(zh.body).toBe('订单 OD2026121501 已提交，等待业务员确认。');

    const settled = renderInternalNotification({
      event: 'ORDER_SETTLED',
      data: { orderId: ORDER_ID, orderNo: 'OD2026121501' },
    });
    expect(settled).toMatchObject({
      category: 'finance',
      mandatory: true,
      deepLink: `/?tab=finance&order=${ORDER_ID}`,
      title: 'Order settled',
    });

    const priceApproval = renderInternalNotification({
      event: 'PRICE_APPROVAL_REQUIRED',
      data: { orderId: ORDER_ID, orderNo: 'OD2026121501', planVersion: 2 },
    });
    expect(priceApproval.deepLink).toBe(`/?tab=approvals&order=${ORDER_ID}`);
    expect(priceApproval.body).toContain('v2');
    expect(priceApproval.mandatory).toBe(true);
  });

  it('routes non-order events to safe tab links and interpolates their fields', () => {
    const customerRequest = renderInternalNotification({
      event: 'CUSTOMER_ACCOUNT_REQUESTED',
      data: { customerName: 'Acme Trading' },
    });
    expect(customerRequest).toMatchObject({
      category: 'approval',
      mandatory: true,
      deepLink: '/?tab=approvals',
      title: 'Customer account request awaiting approval',
      body: 'A new customer account request for Acme Trading is awaiting approval.',
    });

    const correction = renderInternalNotification({
      event: 'INVENTORY_CORRECTION_REQUESTED',
      locale: 'zh-CN',
      data: { skuSummary: 'AK-1001 × 20', reason: '盘点差异' },
    });
    expect(correction.deepLink).toBe('/?tab=inventory');
    expect(correction.title).toBe('库存更正待审批');
    expect(correction.body).toContain('AK-1001 × 20');
    expect(correction.body).toContain('盘点差异');
    expect(correction.mandatory).toBe(true);

    const floor = renderInternalNotification({
      event: 'PRICE_FLOOR_CHANGED',
      data: {
        skuCode: 'AK-1001',
        oldPriceUsd: '$42.00',
        newPriceUsd: '$40.00',
        actorName: 'manager.chen',
      },
    });
    expect(floor).toMatchObject({
      category: 'security',
      mandatory: true,
      deepLink: '/?tab=pricing',
      title: 'SKU floor price changed',
    });
    expect(floor.body).toContain('AK-1001');
    expect(floor.body).toContain('$42.00');
    expect(floor.body).toContain('$40.00');
    expect(floor.body).toContain('manager.chen');

    const permission = renderInternalNotification({
      event: 'PERMISSION_CHANGED',
      data: {
        targetName: 'ops.wang',
        actorName: 'admin',
        changeSummary: 'granted finance.settle',
      },
    });
    expect(permission.deepLink).toBe('/?tab=security');
    expect(permission.body).toContain('ops.wang');
    expect(permission.body).toContain('granted finance.settle');

    const alert = renderInternalNotification({
      event: 'SYSTEM_ALERT_RAISED',
      data: {
        alertTitle: 'Outbox lag high',
        alertSummary: 'Oldest due outbox row is 12 minutes late.',
      },
    });
    expect(alert).toMatchObject({
      category: 'system',
      mandatory: true,
      deepLink: '/?tab=system',
      title: 'System alert: Outbox lag high',
      body: 'Oldest due outbox row is 12 minutes late.',
    });
  });

  it('redacts secret patterns injected through template data', () => {
    const rendered = renderInternalNotification({
      event: 'SYSTEM_ALERT_RAISED',
      data: {
        alertTitle: 'Webhook failing',
        alertSummary:
          'POST https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=WEBHOOK-SECRET failed; Authorization: Bearer token-abcdef123456',
      },
    });
    expect(rendered.title + rendered.body).not.toContain('WEBHOOK-SECRET');
    expect(rendered.title + rendered.body).not.toContain('token-abcdef123456');
    expect(rendered.body).toContain('key=[REDACTED]');
    expect(rendered.body).toContain('Authorization: [REDACTED]');

    const withSecretName = renderInternalNotification({
      event: 'CUSTOMER_TRANSFERRED_IN',
      data: { customerName: 'Acme key=SECRET-CUSTOMER-VALUE' },
    });
    expect(withSecretName.body).not.toContain('SECRET-CUSTOMER-VALUE');
  });

  it('requires order ids for order-linked events and reports missing fields without values', () => {
    const missingOrderId = expectTemplateError(
      () =>
        renderInternalNotification({
          event: 'ORDER_SUBMITTED',
          data: { orderNo: 'OD2026121501' },
        }),
      'MISSING_DATA'
    );
    expect(missingOrderId.event).toBe('ORDER_SUBMITTED');
    expect(missingOrderId.field).toBe('orderId');

    const missingOrderNo = expectTemplateError(
      () =>
        renderInternalNotification({
          event: 'ORDER_SUBMITTED',
          data: { orderId: ORDER_ID },
        }),
      'MISSING_DATA'
    );
    expect(missingOrderNo.field).toBe('orderNo');
    expect(missingOrderNo.message).not.toContain(ORDER_ID);

    const missingReason = expectTemplateError(
      () =>
        renderInternalNotification({
          event: 'ORDER_CANCELLED_BY_ADMIN',
          data: { orderId: ORDER_ID, orderNo: 'OD2026121501' },
        }),
      'MISSING_DATA'
    );
    expect(missingReason.field).toBe('reason');

    expectTemplateError(
      () => renderInternalNotification({ event: 'ORDER_SUBMITTED', data: {} }),
      'MISSING_DATA'
    );
    expectTemplateError(
      () => renderInternalNotification({ event: 'ORDER_SUBMITTED' }),
      'MISSING_DATA'
    );
  });

  it('rejects invalid field formats and unknown events/locales without echoing data', () => {
    const badOrderNo = expectTemplateError(
      () =>
        renderInternalNotification({
          event: 'ORDER_SUBMITTED',
          data: { orderId: ORDER_ID, orderNo: 'OD 2026 <script>' },
        }),
      'INVALID_DATA'
    );
    expect(badOrderNo.message).not.toContain('script');
    expect(badOrderNo.message).not.toContain('OD 2026');

    const badPlanVersion = expectTemplateError(
      () =>
        renderInternalNotification({
          event: 'PLAN_READY',
          data: { orderId: ORDER_ID, orderNo: 'OD2026121501', planVersion: 'v2; drop' },
        }),
      'INVALID_DATA'
    );
    expect(badPlanVersion.field).toBe('planVersion');
    expect(badPlanVersion.message).not.toContain('drop');

    expectTemplateError(
      () =>
        renderInternalNotification({
          event: 'EXTENSION_REQUESTED',
          data: { orderId: ORDER_ID, orderNo: 'OD2026121501', actorName: 'sales.li', hours: 'many' },
        }),
      'INVALID_DATA'
    );
    expectTemplateError(
      () =>
        renderInternalNotification({
          event: 'ORDER_SUBMITTED',
          data: { orderId: 'not a uuid/token', orderNo: 'OD2026121501' },
        }),
      'INVALID_DATA'
    );
    expectTemplateError(
      () => renderInternalNotification({ event: 'NOT_AN_EVENT', data: SAMPLE_DATA }),
      'UNSUPPORTED_EVENT'
    );
    expectTemplateError(
      () => renderInternalNotification({ event: 'ORDER_SUBMITTED', locale: 'fr' as never, data: SAMPLE_DATA }),
      'UNSUPPORTED_LOCALE'
    );
  });

  it('clamps oversized values to the notification DB limits', () => {
    const rendered = renderInternalNotification({
      event: 'ORDER_CANCELLED_BY_ADMIN',
      data: {
        orderId: ORDER_ID,
        orderNo: 'OD2026121501',
        reason: 'r'.repeat(3000),
      },
    });
    expect(rendered.title.length).toBeLessThanOrEqual(200);
    expect(rendered.body.length).toBeLessThanOrEqual(2000);
    expect(rendered.body.endsWith('…')).toBe(true);
  });
});

describe('WeCom group minimal summaries', () => {
  const validUserId = 'zhang.san';

  it.each(WECOM_GROUP_EVENTS)('builds a static minimal message for %s with one @ mention', event => {
    const result = buildWeComGroupSummary({
      event,
      wecomUserId: validUserId,
      appBaseUrl: `${APP_BASE}/`,
    });
    expect(result.kind).toBe('ready');
    if (result.kind !== 'ready') throw new Error('expected ready');
    expect(result.event).toBe(event);
    expect(result.message.msgtype).toBe('text');
    expect(result.message.text.mentioned_list).toEqual([validUserId]);
    expect(result.message.text).not.toHaveProperty('mentioned_mobile_list');
    expect(result.link).toBe(`${APP_BASE}/?tab=workspace`);
    expect(result.content).toBe(`${WECOM_GROUP_SUMMARY_TEXT[event]} ${APP_BASE}/?tab=workspace`);
    expect(result.message.text.content).toBe(result.content);
    expect(result.templateKey).toBe(`wecom_group.${event.toLowerCase()}`);
    expect(result.templateVersion).toBe(GROUP_TEMPLATE_VERSION);

    // Minimal: fixed sentence + login link only.
    expect(result.content.startsWith(WECOM_GROUP_SUMMARY_TEXT[event])).toBe(true);
    expect(result.content).not.toContain('@all');
    expect(result.content).not.toContain('@');
    expect(result.content).not.toMatch(/OD\d{10}/);
    expect(result.content).not.toContain('Acme');
    expect(result.content).not.toContain('$');
    expect(result.content).not.toMatch(/SKU|AK-\d/);
    expect(result.link).toBe(`${APP_BASE}/?tab=workspace`);
    expect(result.link).not.toContain(ORDER_ID);
    expect(result.link).not.toContain('token');
    expect(result.link).not.toContain('customer');
    expect(result.content.length).toBeLessThan(200);
  });

  it('ignores any extra order/customer data passed by a careless caller', () => {
    const result = buildWeComGroupSummary({
      event: 'ORDER_PENDING_CONFIRMATION',
      wecomUserId: validUserId,
      appBaseUrl: APP_BASE,
      // Extra fields must never be interpolated.
      ...({
        orderId: ORDER_ID,
        orderNo: 'OD2026121501',
        customerName: 'Acme Trading',
        amountUsd: '$9,975.00',
        sku: 'AK-1001',
        data: { customerName: 'Acme Trading' },
      } as object),
    } as never);
    expect(result.kind).toBe('ready');
    if (result.kind !== 'ready') throw new Error('expected ready');
    const serialised = JSON.stringify(result);
    for (const value of ['Acme', 'OD2026121501', '9,975', 'AK-1001', ORDER_ID]) {
      expect(serialised).not.toContain(value);
    }
  });

  it('blocks the group send when the WeCom mapping is missing or invalid (no broadcast)', () => {
    const missing = [null, undefined, '', '   '];
    for (const wecomUserId of missing) {
      expect(
        buildWeComGroupSummary({
          event: 'ORDER_PENDING_CONFIRMATION',
          wecomUserId,
          appBaseUrl: APP_BASE,
        })
      ).toEqual({
        kind: 'blocked',
        event: 'ORDER_PENDING_CONFIRMATION',
        reason: 'MISSING_WECOM_MAPPING',
      });
    }
    const invalid = ['all', 'ALL', '@all', 'user,other', 'user other', 'bad\nuser', '@user', 'x'.repeat(65), 'bad/user'];
    for (const wecomUserId of invalid) {
      const result = buildWeComGroupSummary({
        event: 'ORDER_PENDING_CONFIRMATION',
        wecomUserId,
        appBaseUrl: APP_BASE,
      });
      expect(result).toEqual({
        kind: 'blocked',
        event: 'ORDER_PENDING_CONFIRMATION',
        reason: 'INVALID_WECOM_USER_ID',
      });
    }
    for (const wecomUserId of ['zhang.san', 'zhang_san-01', 'user@corp', 'A']) {
      const result = buildWeComGroupSummary({
        event: 'ORDER_PENDING_CONFIRMATION',
        wecomUserId,
        appBaseUrl: APP_BASE,
      });
      expect(result.kind).toBe('ready');
      if (result.kind === 'ready') {
        expect(result.message.text.mentioned_list).toEqual([wecomUserId]);
      }
    }
  });

  it('blocks unsupported events and validates the app base URL', () => {
    expect(
      buildWeComGroupSummary({
        event: 'ORDER_SETTLED',
        wecomUserId: validUserId,
        appBaseUrl: APP_BASE,
      })
    ).toEqual({ kind: 'blocked', event: 'ORDER_SETTLED', reason: 'UNSUPPORTED_EVENT' });
    expect(
      buildWeComGroupSummary({
        event: 'NOT_AN_EVENT',
        wecomUserId: null,
        appBaseUrl: APP_BASE,
      })
    ).toEqual({ kind: 'blocked', event: 'NOT_AN_EVENT', reason: 'UNSUPPORTED_EVENT' });

    expectTemplateError(
      () =>
        buildWeComGroupSummary({
          event: 'ORDER_PENDING_CONFIRMATION',
          wecomUserId: validUserId,
          appBaseUrl: 'http://direct.aoking.example',
        }),
      'INVALID_APP_BASE_URL'
    );
    expectTemplateError(
      () =>
        buildWeComGroupSummary({
          event: 'ORDER_PENDING_CONFIRMATION',
          wecomUserId: null,
          appBaseUrl: 'https://user:pass@direct.aoking.example',
        }),
      'INVALID_APP_BASE_URL'
    );

    const withPath = buildWeComGroupSummary({
      event: 'RESERVATION_EXPIRING',
      wecomUserId: validUserId,
      appBaseUrl: `${APP_BASE}/app/`,
    });
    expect(withPath.kind).toBe('ready');
    if (withPath.kind === 'ready') {
      expect(withPath.link).toBe(`${APP_BASE}/app/?tab=workspace`);
    }
  });

  it('exposes event guards and template keys', () => {
    for (const event of WECOM_GROUP_EVENTS) {
      expect(isWeComGroupEvent(event)).toBe(true);
      expect(groupTemplateKey(event)).toBe(`wecom_group.${event.toLowerCase()}`);
    }
    expect(isWeComGroupEvent('ORDER_SETTLED')).toBe(false);
    expect(isWeComGroupEvent(null)).toBe(false);
    expect(internalTemplateKey('ORDER_SETTLED' as never)).toBe('in_app.order_settled');
    expect(customerEmailTemplateKey('ORDER_SETTLED')).toBe('customer_email.order_settled');
    expect(customerInAppTemplateKey('ORDER_SETTLED')).toBe('customer_in_app.order_settled');
  });
});

describe('customer in-app notifications and emails', () => {
  const customerData = {
    orderId: ORDER_ID,
    orderNo: 'OD2026121501',
    customerName: 'Acme Trading',
    planVersion: 2,
    expiresAt: 'Dec 18, 2026, 08:00 UTC',
    carrier: 'DHL',
    trackingNo: 'TRK-123456',
  };

  it('covers all seven key nodes in four locales', () => {
    expect([...CUSTOMER_LOCALES]).toEqual(['en', 'zh-CN', 'es', 'fr']);
    expect([...CUSTOMER_NOTIFICATION_EVENTS]).toEqual([
      'ORDER_SUBMITTED',
      'PLAN_READY',
      'ORDER_CONFIRMED',
      'ORDER_SETTLED',
      'ORDER_SHIPPED',
      'ORDER_SIGNED',
      'ORDER_CANCELLED',
    ]);
    for (const event of CUSTOMER_NOTIFICATION_EVENTS) {
      expect(isCustomerNotificationEvent(event)).toBe(true);
    }
    expect(isCustomerNotificationEvent('ORDER_DELETED')).toBe(false);

    for (const locale of CUSTOMER_LOCALES) {
      for (const event of CUSTOMER_NOTIFICATION_EVENTS) {
        const inApp = renderCustomerInAppNotification({ event, locale, data: customerData });
        expect(inApp.eventType).toBe(event);
        expect(inApp.locale).toBe(locale);
        expect(inApp.title.length).toBeGreaterThan(0);
        expect(inApp.title.length).toBeLessThanOrEqual(200);
        expect(inApp.body.length).toBeGreaterThan(0);
        expect(inApp.body.length).toBeLessThanOrEqual(2000);
        expect(inApp.title).not.toMatch(/[{}]/);
        expect(inApp.body).not.toMatch(/[{}]/);
        expect(inApp.deepLink).toBe(`/?tab=orders&order=${ORDER_ID}`);
        expect(inApp.templateKey).toBe(`customer_in_app.${event.toLowerCase()}`);
        expect(inApp.templateVersion).toBe(1);

        const email = renderCustomerEmail({ event, locale, data: customerData, appBaseUrl: APP_BASE });
        expect(email.eventType).toBe(event);
        expect(email.locale).toBe(locale);
        expect(email.subject.startsWith('[AOKING Direct] ')).toBe(true);
        expect(email.subject).not.toContain('\n');
        expect(email.subject).not.toContain('\r');
        expect(email.deepLink).toBe(`/?tab=orders&order=${ORDER_ID}`);
        expect(email.link).toBe(`${APP_BASE}/?tab=orders&order=${ORDER_ID}`);
        expect(email.text).toContain(`/?tab=orders&order=${ORDER_ID}`);
        expect(email.text).toContain('OD2026121501');
        expect(email.html).toContain('<!doctype html>');
        expect(email.html).toContain(`href="${APP_BASE}/?tab=orders&amp;order=${ORDER_ID}"`);
        expect(email.html).toContain('OD2026121501');
        expect(email.templateKey).toBe(`customer_email.${event.toLowerCase()}`);
        expect(email.templateVersion).toBe(1);
        // Customer messages never carry internal-only fields or URLs.
        const combined = `${inApp.title}\n${inApp.body}\n${email.subject}\n${email.text}\n${email.html}`;
        expect(combined).not.toContain('floor');
        expect(combined).not.toContain('approval');
        expect(combined).not.toContain('token');
        expect(combined).not.toContain('internal');
        expect(combined).not.toContain('profit');
      }
    }
  });

  it('renders localized customer wording for each language', () => {
    const en = renderCustomerEmail({
      event: 'ORDER_SUBMITTED',
      locale: 'en',
      data: customerData,
      appBaseUrl: APP_BASE,
    });
    expect(en.subject).toBe('[AOKING Direct] Order OD2026121501 received');
    expect(en.title).toBe('Order received');
    expect(en.text).toContain('Hello Acme Trading,');
    expect(en.text).toContain('We have received order OD2026121501.');
    expect(en.text).toContain('View order: https://direct.aoking.example/?tab=orders&order=');
    expect(en.text).toContain('Thank you for choosing AOKING Direct.');

    const zh = renderCustomerEmail({
      event: 'ORDER_SETTLED',
      locale: 'zh-CN',
      data: customerData,
      appBaseUrl: APP_BASE,
    });
    expect(zh.subject).toBe('[AOKING Direct] 订单 OD2026121501 付款已确认');
    expect(zh.title).toBe('付款已确认');
    expect(zh.text).toContain('您好，Acme Trading：');
    expect(zh.text).toContain('我们已确认订单 OD2026121501 的付款。');
    expect(zh.text).toContain('查看订单: https://direct.aoking.example/?tab=orders&order=');
    expect(zh.html).toContain('lang="zh-CN"');

    const es = renderCustomerEmail({
      event: 'ORDER_CONFIRMED',
      locale: 'es',
      data: customerData,
      appBaseUrl: APP_BASE,
    });
    expect(es.subject).toBe('[AOKING Direct] Pedido OD2026121501 confirmado');
    expect(es.title).toBe('Pedido confirmado');
    expect(es.text).toContain('Hola, Acme Trading:');
    expect(es.text).toContain('El stock está reservado para su pedido hasta Dec 18, 2026, 08:00 UTC.');
    expect(es.text).toContain('Ver pedido:');
    expect(es.html).toContain('lang="es"');

    const fr = renderCustomerEmail({
      event: 'ORDER_CANCELLED',
      locale: 'fr',
      data: customerData,
      appBaseUrl: APP_BASE,
    });
    expect(fr.subject).toBe('[AOKING Direct] Commande OD2026121501 annulée');
    expect(fr.title).toBe('Commande annulée');
    expect(fr.text).toContain('Bonjour Acme Trading,');
    expect(fr.text).toContain('Votre commande OD2026121501 a été annulée.');
    expect(fr.text).toContain('Voir la commande:');
    expect(fr.html).toContain('lang="fr"');
  });

  it('handles optional plan version, reservation expiry, carrier and tracking', () => {
    const planWithoutVersion = renderCustomerInAppNotification({
      event: 'PLAN_READY',
      locale: 'en',
      data: { orderId: ORDER_ID, orderNo: 'OD2026121501' },
    });
    expect(planWithoutVersion.body).toContain('A sales plan for order OD2026121501');
    expect(planWithoutVersion.body).not.toContain('(v');
    expect(planWithoutVersion.body.replace(/\n+/g, ' ')).not.toMatch(/ {2,}/);

    const planWithVersion = renderCustomerInAppNotification({
      event: 'PLAN_READY',
      locale: 'zh-CN',
      data: { orderId: ORDER_ID, orderNo: 'OD2026121501', planVersion: 3 },
    });
    expect(planWithVersion.body).toContain('（v3）');

    const confirmedWithoutExpiry = renderCustomerInAppNotification({
      event: 'ORDER_CONFIRMED',
      locale: 'en',
      data: { orderId: ORDER_ID, orderNo: 'OD2026121501' },
    });
    expect(confirmedWithoutExpiry.body).toContain('Stock has been reserved for your order.');

    const shipped = renderCustomerEmail({
      event: 'ORDER_SHIPPED',
      locale: 'en',
      data: customerData,
      appBaseUrl: APP_BASE,
    });
    expect(shipped.text).toContain('Carrier: DHL.');
    expect(shipped.text).toContain('Tracking number: TRK-123456.');
    expect(shipped.html).toContain('Carrier: DHL.');

    const shippedPlain = renderCustomerEmail({
      event: 'ORDER_SHIPPED',
      locale: 'en',
      data: { orderId: ORDER_ID, orderNo: 'OD2026121501' },
      appBaseUrl: APP_BASE,
    });
    expect(shippedPlain.text).toContain('Your order OD2026121501 has been shipped.');
    expect(shippedPlain.text).not.toContain('Carrier');
    expect(shippedPlain.text).not.toContain('Tracking');
    expect(shippedPlain.text).not.toMatch(/\n\n\n/);
  });

  it('escapes HTML, neutralises header injection and never echoes invalid values', () => {
    const hostile = renderCustomerEmail({
      event: 'ORDER_SHIPPED',
      locale: 'en',
      data: {
        orderId: ORDER_ID,
        orderNo: 'OD2026121501',
        customerName: '<script>alert("x")</script>',
        carrier: 'DHL & "Co" <b>',
        trackingNo: 'TRK<1>\r\nBcc: evil@example.com',
      },
      appBaseUrl: APP_BASE,
    });
    expect(hostile.html).not.toContain('<script>');
    expect(hostile.html).not.toContain('<b>');
    expect(hostile.html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(hostile.html).toContain('DHL &amp; &quot;Co&quot; &lt;b&gt;');
    expect(hostile.text).toContain('DHL & "Co" <b>');
    // Control characters in fields are collapsed, so the subject/text cannot
    // gain a forged header line.
    expect(hostile.subject).not.toContain('Bcc:');
    expect(hostile.subject.split('\n')).toHaveLength(1);
    expect(hostile.text).toContain('Tracking number: TRK<1> Bcc: evil@example.com.');

    const badOrderNo = expectTemplateError(
      () =>
        renderCustomerInAppNotification({
          event: 'ORDER_SUBMITTED',
          locale: 'en',
          data: { orderId: ORDER_ID, orderNo: 'OD 2026 <script>' },
        }),
      'INVALID_DATA'
    );
    expect(badOrderNo.message).not.toContain('script');

    const badOrderId = expectTemplateError(
      () =>
        renderCustomerEmail({
          event: 'ORDER_SUBMITTED',
          locale: 'en',
          data: { orderId: 'token-123', orderNo: 'OD2026121501' },
          appBaseUrl: APP_BASE,
        }),
      'INVALID_DATA'
    );
    expect(badOrderId.message).not.toContain('token-123');

    expectTemplateError(
      () =>
        renderCustomerInAppNotification({
          event: 'ORDER_SUBMITTED',
          locale: 'en',
          data: { orderId: ORDER_ID } as never,
        }),
      'MISSING_DATA'
    );
    expectTemplateError(
      () =>
        renderCustomerEmail({
          event: 'ORDER_SUBMITTED',
          locale: 'en',
          data: customerData,
          appBaseUrl: 'http://direct.aoking.example',
        }),
      'INVALID_APP_BASE_URL'
    );
  });

  it('falls back to English for unknown locales and ignores internal-only fields', () => {
    expect(normalizeCustomerLocale('zh-CN')).toBe('zh-CN');
    expect(normalizeCustomerLocale('es')).toBe('es');
    expect(normalizeCustomerLocale('fr')).toBe('fr');
    expect(normalizeCustomerLocale('en')).toBe('en');
    expect(normalizeCustomerLocale(null)).toBe('en');
    expect(normalizeCustomerLocale(undefined)).toBe('en');
    expect(normalizeCustomerLocale('de')).toBe('en');
    expect(isCustomerLocale('de')).toBe(false);

    const fallback = renderCustomerEmail({
      event: 'ORDER_SUBMITTED',
      locale: null,
      data: {
        ...customerData,
        // Extra fields must be ignored even if a caller passes them.
        reason: 'internal collection note',
        amountUsd: '$9,975.00',
        skuSummary: 'AK-1001 × 20',
      } as never,
      appBaseUrl: APP_BASE,
    });
    expect(fallback.locale).toBe('en');
    expect(fallback.subject).toBe('[AOKING Direct] Order OD2026121501 received');
    const combined = `${fallback.subject}\n${fallback.text}\n${fallback.html}`;
    expect(combined).not.toContain('internal collection note');
    expect(combined).not.toContain('9,975');
    expect(combined).not.toContain('AK-1001');

    const genericGreeting = renderCustomerEmail({
      event: 'ORDER_SIGNED',
      locale: 'fr',
      data: { orderId: ORDER_ID, orderNo: 'OD2026121501' },
      appBaseUrl: APP_BASE,
    });
    expect(genericGreeting.text).toContain('Bonjour,');
    expect(genericGreeting.text).not.toContain('Bonjour Acme');
  });
});
