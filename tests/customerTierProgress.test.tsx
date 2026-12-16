// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CustomerLanguageProvider } from '../src/i18n/customerLanguage';
import {
  customerDate,
  customerMessage,
  customerPercent,
  customerText,
  customerUsd,
  type CustomerLocale,
} from '../src/i18n/customerMessages';

const apiMock = vi.hoisted(() => ({ apiJson: vi.fn() }));
vi.mock('../src/auth/api', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/auth/api')>();
  return { ...actual, apiJson: apiMock.apiJson };
});

import { CustomerTierProgressPanel } from '../src/real/views/v1Ops/CustomerTierProgressPanel';
import { normalizeCustomerTier } from '../src/real/views/v1Ops/customerPricing';
import { AuthApiError } from '../src/auth/api';

const LOCALES: CustomerLocale[] = ['en', 'zh-CN', 'es', 'fr'];

const TIER_PAYLOAD = {
  tier: {
    id: 'tier-silver',
    code: 'silver',
    name: '白银',
    nameEn: 'Silver',
    discountBps: 500,
    minPurchaseCents: 500000,
    sortOrder: 2,
  },
  discountBps: 500,
  rollingPurchaseCents: 123450,
  windowMonths: 12,
  windowStart: '2025-12-16',
  windowEnd: '2026-12-16',
  nextTier: {
    id: 'tier-gold',
    code: 'gold',
    name: '黄金',
    nameEn: 'Gold',
    minPurchaseCents: 2000000,
    gapCents: 1876550,
    discountBps: 800,
  },
  isHighestTier: false,
  downgrade: {
    noPurchaseMonths: 18,
    intervalMonths: 12,
    monthsSinceLastPurchase: 3.0,
    lastPurchaseAt: '2026-09-01T00:00:00.000Z',
    referenceAt: '2026-09-01T00:00:00.000Z',
    noPurchaseDueAt: '2028-03-01T00:00:00.000Z',
    lastDowngradeAt: null,
    nextReviewAt: '2028-03-01T00:00:00.000Z',
  },
  noHistory: false,
  evaluatedAt: '2026-12-16T05:50:00.000Z',
  // Internal fields a customer payload must never expose; the panel must ignore them.
  floorPriceCents: 3000,
  internalNote: 'INTERNAL-ONLY-NOTE',
  bankReference: 'SECRET-BANK-REF',
};

function renderPanel(locale: CustomerLocale, props: React.ComponentProps<typeof CustomerTierProgressPanel> = {}) {
  return render(
    <CustomerLanguageProvider locale={locale} choose={() => undefined} active>
      <CustomerTierProgressPanel {...props} />
    </CustomerLanguageProvider>
  );
}

beforeEach(() => {
  apiMock.apiJson.mockReset();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe('CustomerTierProgressPanel (P13 R04-Q04)', () => {
  it('renders tier, discount, rolling purchase, next-tier gap, downgrade conditions and N/A semantics in zh-CN', async () => {
    apiMock.apiJson.mockResolvedValueOnce(TIER_PAYLOAD);
    const { container } = renderPanel('zh-CN');
    const panel = await screen.findByTestId('customer-tier-progress');
    expect(panel.getAttribute('data-tier-state')).toBe('ready');
    expect(apiMock.apiJson).toHaveBeenCalledWith('GET', '/api/customer/tier');

    expect(screen.getByTestId('customer-tier-current').textContent).toContain('等级：白银');
    expect(screen.getByTestId('customer-tier-discount').textContent).toBe(
      customerMessage('zh-CN', 'Tier discount: {rate}', { rate: customerPercent('zh-CN', 500) })
    );
    expect(screen.getByTestId('customer-tier-next').textContent).toBe(
      customerMessage('zh-CN', 'Spend {amount} more to reach {tier}', {
        amount: customerUsd('zh-CN', 1876550),
        tier: '黄金',
      })
    );
    const progressbar = screen.getByTestId('customer-tier-progressbar');
    expect(progressbar.getAttribute('role')).toBe('progressbar');
    expect(progressbar.getAttribute('aria-valuemin')).toBe('0');
    expect(progressbar.getAttribute('aria-valuemax')).toBe('2000000');
    expect(progressbar.getAttribute('aria-valuenow')).toBe('123450');
    expect(progressbar.getAttribute('aria-label')).toBe(
      customerMessage('zh-CN', 'Progress to {tier}', { tier: '黄金' })
    );

    // Details are collapsed by default and expand via an accessible toggle.
    const details = screen.getByTestId('customer-tier-details') as HTMLElement;
    expect(details.hidden).toBe(true);
    const toggle = screen.getByTestId('customer-tier-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(details.hidden).toBe(false);
    expect(toggle.textContent).toContain(customerText('zh-CN', 'Hide tier details'));

    expect(screen.getByTestId('customer-tier-rolling').textContent).toContain(
      customerUsd('zh-CN', 123450)
    );
    expect(screen.getByTestId('customer-tier-rolling').textContent).toContain(
      customerMessage('zh-CN', 'Effective purchase in the last {months} months', { months: 12 })
    );
    const downgradeText = screen.getByTestId('customer-tier-downgrade').textContent ?? '';
    expect(downgradeText).toContain(
      customerMessage('zh-CN', 'No-purchase downgrade review after {months} months without a purchase', { months: 18 })
    );
    expect(downgradeText).toContain(
      customerMessage('zh-CN', 'Downgrade reviews run at most once every {months} months', { months: 12 })
    );
    expect(downgradeText).toContain(customerDate('zh-CN', '2028-03-01T00:00:00.000Z'));
    expect(screen.getByTestId('customer-tier-asof').textContent).toContain(
      customerMessage('zh-CN', 'As of {date}', { date: customerDate('zh-CN', '2026-12-16T05:50:00.000Z') })
    );

    // Never render internal policy/bank fields; never write preferences.
    const text = container.textContent ?? '';
    expect(text).not.toContain('INTERNAL-ONLY-NOTE');
    expect(text).not.toContain('SECRET-BANK-REF');
    expect(text).not.toContain('floorPriceCents');
    expect(text).not.toContain('3000');
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(apiMock.apiJson.mock.calls.every(call => call[0] === 'GET')).toBe(true);
  });

  it('renders four languages with configured tier names (zh name for zh-CN, nameEn fallback otherwise)', async () => {
    for (const locale of LOCALES) {
      apiMock.apiJson.mockResolvedValueOnce(TIER_PAYLOAD);
      const { container } = renderPanel(locale);
      const panel = await screen.findByTestId('customer-tier-progress');
      expect(panel).toBeTruthy();
      const expectedTierName = locale === 'zh-CN' ? '白银' : 'Silver';
      const expectedNextName = locale === 'zh-CN' ? '黄金' : 'Gold';
      expect(container.textContent).toContain(customerText(locale, 'Your customer tier'));
      expect(screen.getByTestId('customer-tier-current').textContent).toContain(
        customerMessage(locale, 'Tier: {tier}', { tier: expectedTierName })
      );
      expect(screen.getByTestId('customer-tier-discount').textContent).toContain(
        customerPercent(locale, 500)
      );
      expect(screen.getByTestId('customer-tier-next').textContent).toContain(
        customerMessage(locale, 'Spend {amount} more to reach {tier}', {
          amount: customerUsd(locale, 1876550),
          tier: expectedNextName,
        })
      );
      // No raw enum codes or untranslated internal vocabulary.
      expect(container.textContent ?? '').not.toMatch(/\b(v1_engine|tier_discount|TierProgress|noHistory)\b/);
      cleanup();
    }
  });

  it('shows the highest-tier message without a progress bar and N/A when no downgrade rule is returned', async () => {
    apiMock.apiJson.mockResolvedValueOnce({
      ...TIER_PAYLOAD,
      tier: { ...TIER_PAYLOAD.tier, code: 'diamond', name: '钻石', nameEn: 'Diamond', discountBps: 1500 },
      discountBps: 1500,
      nextTier: null,
      isHighestTier: true,
      downgrade: null,
    });
    renderPanel('en');
    await screen.findByTestId('customer-tier-progress');
    expect(screen.getByTestId('customer-tier-next').textContent).toBe('You are at the highest tier.');
    expect(screen.queryByTestId('customer-tier-progressbar')).toBeNull();
    fireEvent.click(screen.getByTestId('customer-tier-toggle'));
    expect(screen.getByTestId('customer-tier-downgrade').textContent).toContain('N/A');
    expect(screen.getByTestId('customer-tier-current').textContent).toContain('Tier: Diamond');
  });

  it('shows an honest empty/N/A card for a new customer without tier history', async () => {
    apiMock.apiJson.mockResolvedValueOnce({
      tier: null,
      discountBps: 0,
      rollingPurchaseCents: 0,
      windowMonths: 12,
      windowStart: '2025-12-16',
      windowEnd: '2026-12-16',
      nextTier: null,
      isHighestTier: false,
      downgrade: null,
      noHistory: true,
      evaluatedAt: '2026-12-16T05:50:00.000Z',
    });
    renderPanel('en');
    const empty = await screen.findByTestId('customer-tier-empty');
    const text = empty.textContent ?? '';
    expect(text).toContain('Your customer tier');
    expect(text).toContain('Your tier will be shown after your first settled order.');
    expect(text).toContain('No purchase history yet.');
    expect(text).toContain('N/A');
    expect(text).not.toContain('You are at the highest tier.');
    expect(screen.queryByTestId('customer-tier-progressbar')).toBeNull();
  });

  it('falls back to the /api/catalog/tier alias while the customer router is being mounted', async () => {
    apiMock.apiJson
      .mockRejectedValueOnce(new AuthApiError(404, 'not_found', 'Not found.'))
      .mockResolvedValueOnce(TIER_PAYLOAD);
    renderPanel('en');
    await screen.findByTestId('customer-tier-progress');
    expect(apiMock.apiJson.mock.calls.map(call => call[1])).toEqual([
      '/api/customer/tier',
      '/api/catalog/tier',
    ]);
  });

  it('hides silently when the tier endpoint is forbidden/missing (403/404)', async () => {
    for (const status of [403, 404]) {
      // A missing router returns 404 for both /api/customer/tier and the /api/catalog/tier alias.
      apiMock.apiJson.mockRejectedValue(new AuthApiError(status, 'forbidden', 'Forbidden.'));
      const { container } = renderPanel('en');
      await waitFor(() => expect(apiMock.apiJson).toHaveBeenCalled());
      await waitFor(() => expect(container.firstChild).toBeNull());
      expect(screen.queryByTestId('customer-tier-progress')).toBeNull();
      expect(screen.queryByTestId('customer-tier-error')).toBeNull();
      cleanup();
    }
  });

  it('shows a localized retry state for transient errors and recovers on retry', async () => {
    apiMock.apiJson
      .mockRejectedValueOnce(new AuthApiError(500, 'request_failed', 'Internal stack trace'))
      .mockResolvedValueOnce(TIER_PAYLOAD);
    renderPanel('zh-CN');
    const error = await screen.findByTestId('customer-tier-error');
    expect(error.textContent).toContain(customerText('zh-CN', 'Tier details could not be loaded.'));
    expect(error.textContent).not.toContain('Internal stack trace');
    fireEvent.click(screen.getByTestId('customer-tier-retry'));
    await screen.findByTestId('customer-tier-progress');
    expect(apiMock.apiJson).toHaveBeenCalledTimes(2);
  });
});

describe('CustomerTierProgressPanel snapshot + loading height (task-37 scroll regression)', () => {
  it('renders a parent-provided tier snapshot synchronously on remount without refetching', () => {
    const initialTier = normalizeCustomerTier(TIER_PAYLOAD)!;
    renderPanel('en', { initialTier });
    // Synchronous getBy: no loading placeholder, so the full card height is in the DOM
    // when the catalogue's useLayoutEffect restores the scroll position.
    const panel = screen.getByTestId('customer-tier-progress');
    expect(panel.getAttribute('data-tier-state')).toBe('ready');
    expect(screen.getByTestId('customer-tier-current').textContent).toContain('Tier: Silver');
    expect(screen.getByTestId('customer-tier-next').textContent).toContain('Spend $18765.50 more to reach Gold');
    expect(apiMock.apiJson).not.toHaveBeenCalled();
  });

  it('renders a cached empty snapshot synchronously as the N/A empty state', () => {
    renderPanel('en', { initialTier: null });
    expect(screen.getByTestId('customer-tier-empty')).toBeTruthy();
    expect(screen.queryByTestId('customer-tier-progress')).toBeNull();
    expect(apiMock.apiJson).not.toHaveBeenCalled();
  });

  it('reserves a stable loading height while the tier request is pending (no list collapse)', async () => {
    let resolveRequest!: (value: unknown) => void;
    apiMock.apiJson.mockReturnValueOnce(
      new Promise(resolve => {
        resolveRequest = resolve;
      })
    );
    renderPanel('en');
    const loading = screen.getByTestId('customer-tier-progress');
    expect(loading.getAttribute('data-tier-state')).toBe('loading');
    expect(loading.className).toContain('min-h-[160px]');
    expect(loading.className).toContain('sm:min-h-[112px]');
    resolveRequest(TIER_PAYLOAD);
    await screen.findByTestId('customer-tier-current');
  });
});

describe('CustomerTierProgressPanel read-only admin preview', () => {
  it('uses the preview payload tier directly without calling customer/preview endpoints', async () => {
    renderPanel('en', { previewTier: TIER_PAYLOAD });
    await screen.findByTestId('customer-tier-progress');
    expect(screen.getByTestId('customer-tier-current').textContent).toContain('Tier: Silver');
    expect(apiMock.apiJson).not.toHaveBeenCalled();
  });

  it('hides silently when the preview payload has tier=null (no tier data to preview)', async () => {
    const { container } = renderPanel('en', { previewTier: null });
    await waitFor(() => expect(container.firstChild).toBeNull());
    expect(apiMock.apiJson).not.toHaveBeenCalled();
  });

  it('reads the admin preview tier endpoint for a previewed company and hides on 403/404/500', async () => {
    // The preview tier endpoint wraps the DTO as { tier: <CustomerTierProgressDto> }.
    apiMock.apiJson.mockResolvedValueOnce({ tier: TIER_PAYLOAD });
    renderPanel('fr', { previewCompanyId: 'company-1' });
    await screen.findByTestId('customer-tier-progress');
    expect(apiMock.apiJson).toHaveBeenCalledWith(
      'GET',
      '/api/admin/catalog/preview/companies/company-1/tier'
    );
    expect(screen.getByTestId('customer-tier-current').textContent).toContain(customerMessage('fr', 'Tier: {tier}', { tier: 'Silver' }));
    cleanup();

    for (const error of [
      new AuthApiError(404, 'not_found', 'Not found.'),
      new AuthApiError(403, 'forbidden', 'Forbidden.'),
      new AuthApiError(500, 'request_failed', 'boom'),
    ]) {
      apiMock.apiJson.mockReset();
      apiMock.apiJson.mockRejectedValueOnce(error);
      const { container } = renderPanel('en', { previewCompanyId: 'company-1' });
      await waitFor(() => expect(apiMock.apiJson).toHaveBeenCalled());
      await waitFor(() => expect(container.firstChild).toBeNull());
      expect(screen.queryByTestId('customer-tier-error')).toBeNull();
      cleanup();
    }
  });
});
