// @vitest-environment jsdom
/**
 * P12–P15 pricing admin UI tests: base/floor price edits (step-up bound to
 * action/target/params), permissions, history, tier validation & deactivation
 * migration, promotion overlap handling, floor exception create/revoke with
 * step-up, quote preview and policy history.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AuthApiError } from '../src/auth/api';
import type { AdminProductDto } from '../src/real/typesV1Admin';
import type {
  FloorExceptionDto,
  FloorPriceHistoryEntry,
  PromotionDto,
  TierDto,
} from '../src/real/typesV1Pricing';

vi.mock('../src/real/api/v1Pricing', () => ({
  setBasePrice: vi.fn(),
  setFloorPrice: vi.fn(),
  getSkuPriceHistory: vi.fn(),
  getPricingHistory: vi.fn(),
  listFloorExceptions: vi.fn(),
  createFloorException: vi.fn(),
  revokeFloorException: vi.fn(),
  listTiers: vi.fn(),
  createTier: vi.fn(),
  updateTier: vi.fn(),
  deactivateTier: vi.fn(),
  listPromotions: vi.fn(),
  createPromotion: vi.fn(),
  updatePromotion: vi.fn(),
  setPromotionStatus: vi.fn(),
  listPolicyVersions: vi.fn(),
  getPriceQuote: vi.fn(),
}));

vi.mock('../src/real/api/v1Admin', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/real/api/v1Admin')>()),
  listAdminProductsV1: vi.fn(),
}));

vi.mock('../src/real/api', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/real/api')>()),
  listAdminCompanies: vi.fn(),
}));

vi.mock('../src/auth/api', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/auth/api')>()),
  stepUp: vi.fn(),
}));

import { InternalLanguageProvider } from '../src/real/internalLanguage';
import { StepUpProvider } from '../src/real/components/v1Ops';
import * as pricing from '../src/real/api/v1Pricing';
import * as adminApi from '../src/real/api/v1Admin';
import * as realApi from '../src/real/api';
import * as authApi from '../src/auth/api';
import { BasePricesView } from '../src/real/views/v1Pricing/BasePricesView';
import { TiersView } from '../src/real/views/v1Pricing/TiersView';
import { PromotionsView } from '../src/real/views/v1Pricing/PromotionsView';
import { FloorExceptionsView } from '../src/real/views/v1Pricing/FloorExceptionsView';
import { PricingWorkbenchView } from '../src/real/views/v1Pricing/PricingWorkbenchView';

const stamp = '2026-12-01T08:00:00.000Z';
// Exception fixtures use a window relative to the real clock so "Active" is
// time-independent and a newly approved exception is never already expired.
const MINUTE = 60_000;
const BASE_MS = Math.ceil(Date.now() / MINUTE) * MINUTE;
const EXC_FROM = new Date(BASE_MS - 24 * 60 * MINUTE).toISOString();
const EXC_UNTIL = new Date(BASE_MS + 7 * 24 * 60 * MINUTE).toISOString();
const NEW_FROM = new Date(BASE_MS + 24 * 60 * MINUTE).toISOString();
const NEW_UNTIL = new Date(BASE_MS + 8 * 24 * 60 * MINUTE).toISOString();

const product: AdminProductDto = {
  id: 'p1',
  brandId: 'brand-aoking',
  brandCode: 'AOKING',
  brandName: 'AOKING',
  productCode: 'AK-1',
  title: '旅行背包',
  titleEn: 'Travel Pack',
  description: '',
  descriptionEn: '',
  category: 'Backpacks',
  material: '',
  capacityOrSize: '',
  seriesId: null,
  tagIds: [],
  published: true,
  publishedAt: stamp,
  images: [],
  createdAt: stamp,
  updatedAt: stamp,
  skus: [
    {
      id: 'sku-1',
      productId: 'p1',
      skuCode: 'AK-1-BLK',
      colorName: '黑色',
      colorNameEn: 'Black',
      colorHex: '#000000',
      basePriceCents: 3800,
      floorPriceCents: 3600,
      sellableStatus: 'active',
      imageId: null,
      imageUrl: null,
    },
  ],
};

const tierGold: TierDto = {
  id: 'tier-gold',
  code: 'gold',
  name: '金卡',
  nameEn: 'Gold',
  discountBp: 500,
  minPurchaseCents: 500000,
  active: true,
  sortOrder: 2,
  replacedByTierId: null,
  disabledAt: null,
  companyCount: 3,
};

const tierSilver: TierDto = {
  id: 'tier-silver',
  code: 'silver',
  name: '银卡',
  nameEn: 'Silver',
  discountBp: 300,
  minPurchaseCents: 200000,
  active: true,
  sortOrder: 1,
  replacedByTierId: null,
  disabledAt: null,
  companyCount: 8,
};

const promoDraft: PromotionDto = {
  id: 'promo-1',
  name: 'Spring Sale',
  note: 'internal note',
  discountType: 'PERCENTAGE',
  fixedUnitPriceCents: null,
  discountBp: 1000,
  startsAt: '2026-12-01T00:00:00.000Z',
  endsAt: '2026-12-31T00:00:00.000Z',
  timezone: 'UTC',
  tierStackable: false,
  status: 'DRAFT',
  disabledAt: null,
  skuIds: ['sku-1'],
  createdBy: 'admin',
  createdAt: stamp,
  updatedAt: stamp,
};

const exceptionActive: FloorExceptionDto = {
  id: 'exc-1',
  skuId: 'sku-1',
  companyId: null,
  tierId: null,
  promotionId: null,
  allowedMinUnitPriceCents: 3000,
  validFrom: EXC_FROM,
  validUntil: EXC_UNTIL,
  reason: 'Owner approved clearance',
  status: 'ACTIVE',
  createdBy: 'admin',
  stepUpChallengeId: 'ch-1',
  revokedBy: null,
  revokedAt: null,
  revokeReason: null,
  createdAt: stamp,
  approverIsAdmin: true,
};

function renderWithProviders(node: React.ReactNode) {
  return render(
    <InternalLanguageProvider userKey="v1-pricing-test">
      <StepUpProvider>{node}</StepUpProvider>
    </InternalLanguageProvider>
  );
}

async function completeStepUp(password = 'Password123!', code = '123456') {
  const dialog = await screen.findByTestId('step-up-dialog');
  fireEvent.change(within(dialog).getByTestId('step-up-password'), { target: { value: password } });
  fireEvent.change(within(dialog).getByTestId('step-up-code'), { target: { value: code } });
  const submit = within(dialog).getByTestId('step-up-submit') as HTMLButtonElement;
  await waitFor(() => expect(submit.disabled).toBe(false));
  fireEvent.click(submit);
}

beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.clear();
  vi.mocked(adminApi.listAdminProductsV1).mockResolvedValue([product]);
  vi.mocked(realApi.listAdminCompanies).mockResolvedValue([
    {
      id: 'company-1',
      customerCode: 'C100001',
      shortName: 'Acme',
      countryAlpha3: 'USA',
      status: 'active',
      createdAt: stamp,
      updatedAt: stamp,
    },
  ]);
  vi.mocked(pricing.listTiers).mockResolvedValue([tierSilver, tierGold]);
  vi.mocked(pricing.listPromotions).mockResolvedValue([promoDraft]);
  vi.mocked(pricing.listFloorExceptions).mockResolvedValue([exceptionActive]);
  vi.mocked(pricing.listPolicyVersions).mockResolvedValue([
    {
      id: 'v-1',
      policyType: 'FLOOR_PRICE',
      policyId: 'sku-1',
      version: 2,
      effectiveFrom: stamp,
      snapshot: { floorPriceCents: 3600 },
      reason: 'Cost floor approved',
      createdBy: 'admin',
      createdAt: stamp,
    },
  ]);
  vi.mocked(authApi.stepUp).mockResolvedValue({
    stepUpToken: 'step-up-token-1',
    expiresAt: '2026-12-01T08:05:00.000Z',
    action: 'FLOOR_PRICE_CHANGE',
    target: 'sku:sku-1',
  } as Awaited<ReturnType<typeof authApi.stepUp>>);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/* ------------------------------------------------------------------ */
/* P12 · base & floor prices                                           */
/* ------------------------------------------------------------------ */

describe('BasePricesView (P12)', () => {
  it('shows a read-only price list without write permissions and opens append-only history', async () => {
    vi.mocked(pricing.getSkuPriceHistory).mockResolvedValue({
      skuId: 'sku-1',
      basePriceHistory: [
        {
          id: 'b-1',
          skuId: 'sku-1',
          oldBasePriceCents: 4000,
          newBasePriceCents: 3800,
          changeSource: 'MANUAL',
          reason: 'Supplier cost update',
          changedBy: 'admin',
          createdAt: stamp,
        },
      ],
      floorPriceHistory: [
        {
          id: 'f-1',
          skuId: 'sku-1',
          oldFloorPriceCents: null,
          newFloorPriceCents: 3600,
          changeSource: 'MANUAL',
          reason: 'Cost floor approved',
          changedBy: 'admin',
          stepUpChallengeId: 'ch-9',
          createdAt: stamp,
        } as FloorPriceHistoryEntry,
      ],
    });
    renderWithProviders(
      <BasePricesView canBaseWrite={false} canFloorWrite={false} canRead />
    );
    await screen.findByTestId('base-price-row-AK-1-BLK');
    expect(screen.getByTestId('base-price-value-AK-1-BLK').textContent).toBe('$38.00');
    expect(screen.getByTestId('floor-price-value-AK-1-BLK').textContent).toBe('$36.00');
    expect(screen.getByTestId('base-prices-readonly-note')).toBeTruthy();
    expect(screen.queryByTestId('base-price-edit-AK-1-BLK')).toBeNull();

    fireEvent.click(screen.getByTestId('base-price-history-AK-1-BLK'));
    const dialog = await screen.findByTestId('price-history-dialog');
    await within(dialog).findByTestId('price-history-timeline');
    expect(dialog.textContent).toContain('$40.00');
    expect(dialog.textContent).toContain('$38.00');
    expect(dialog.textContent).toContain('$36.00');
    expect(dialog.textContent).toContain('Supplier cost update');
    expect(dialog.textContent).toContain('Step-up verified');
  });

  it('saves a base price with pricing.base.write and maps floor_exceeds_base_price', async () => {
    vi.mocked(pricing.setBasePrice)
      .mockRejectedValueOnce(
        new AuthApiError(409, 'floor_exceeds_base_price', 'Base price 3000 is below the configured floor price 3600.', {
          error: { code: 'floor_exceeds_base_price', message: 'Base price 3000 is below the configured floor price 3600.' },
          basePriceCents: 3000,
          floorPriceCents: 3600,
        })
      )
      .mockResolvedValueOnce({
        skuId: 'sku-1',
        skuCode: 'AK-1-BLK',
        basePriceCents: 4200,
        floorPriceCents: 3600,
        priceHistoryId: 'h-1',
      });
    renderWithProviders(
      <BasePricesView canBaseWrite canFloorWrite={false} canRead />
    );
    await screen.findByTestId('base-price-row-AK-1-BLK');
    fireEvent.click(screen.getByTestId('base-price-edit-AK-1-BLK'));
    const dialog = await screen.findByTestId('base-price-edit-dialog');
    fireEvent.change(within(dialog).getByTestId('base-price-input'), { target: { value: '30.00' } });
    fireEvent.change(within(dialog).getByTestId('base-price-reason'), { target: { value: 'Promo support' } });
    fireEvent.click(within(dialog).getByTestId('base-price-save'));
    const error = await within(dialog).findByTestId('price-edit-error');
    expect(error.textContent).toContain('floor price cannot be above the base price');
    expect(pricing.setBasePrice).toHaveBeenCalledWith('sku-1', { basePriceCents: 3000, reason: 'Promo support' });

    fireEvent.change(within(dialog).getByTestId('base-price-input'), { target: { value: '42.00' } });
    fireEvent.click(within(dialog).getByTestId('base-price-save'));
    await waitFor(() =>
      expect(pricing.setBasePrice).toHaveBeenLastCalledWith('sku-1', { basePriceCents: 4200, reason: 'Promo support' })
    );
    const notice = await within(dialog).findByTestId('price-edit-notice');
    expect(notice.textContent).toContain('$42.00');
    expect(screen.getByTestId('base-price-value-AK-1-BLK').textContent).toBe('$42.00');
    // Floor input is read-only without pricing.floor.write.
    expect((within(dialog).getByTestId('floor-price-save') as HTMLButtonElement).disabled).toBe(true);
  });

  it('requires a bound step-up token for floor price changes and forwards it to the API', async () => {
    vi.mocked(pricing.setFloorPrice).mockResolvedValue({
      skuId: 'sku-1',
      skuCode: 'AK-1-BLK',
      basePriceCents: 3800,
      floorPriceCents: 3500,
      historyId: 'fh-1',
      stepUpChallengeId: 'ch-1',
    });
    renderWithProviders(<BasePricesView canBaseWrite={false} canFloorWrite canRead />);
    await screen.findByTestId('base-price-row-AK-1-BLK');
    fireEvent.click(screen.getByTestId('base-price-edit-AK-1-BLK'));
    const dialog = await screen.findByTestId('base-price-edit-dialog');
    fireEvent.change(within(dialog).getByTestId('floor-price-input'), { target: { value: '35.00' } });
    fireEvent.change(within(dialog).getByTestId('floor-price-reason'), { target: { value: 'Owner approved cost floor' } });
    fireEvent.click(within(dialog).getByTestId('floor-price-save'));

    // The shared v1Ops StepUpDialog opens; nothing is written before verification.
    expect(pricing.setFloorPrice).not.toHaveBeenCalled();
    await completeStepUp();

    await waitFor(() =>
      expect(pricing.setFloorPrice).toHaveBeenCalledWith(
        'sku-1',
        { floorPriceCents: 3500, reason: 'Owner approved cost floor' },
        'step-up-token-1'
      )
    );
    expect(authApi.stepUp).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'FLOOR_PRICE_CHANGE',
        target: 'sku:sku-1',
        params: { floorPriceCents: 3500 },
        code: '123456',
        password: 'Password123!',
      })
    );
    const notice = await within(dialog).findByTestId('price-edit-notice');
    expect(notice.textContent).toContain('$35.00');
    expect(screen.getByTestId('floor-price-value-AK-1-BLK').textContent).toBe('$35.00');
  });

  it('rejects a floor above the base price client-side and supports explicit clearing', async () => {
    vi.mocked(pricing.setFloorPrice).mockResolvedValue({
      skuId: 'sku-1',
      skuCode: 'AK-1-BLK',
      basePriceCents: 3800,
      floorPriceCents: null,
      historyId: 'fh-2',
      stepUpChallengeId: 'ch-2',
    });
    renderWithProviders(<BasePricesView canBaseWrite={false} canFloorWrite canRead />);
    await screen.findByTestId('base-price-row-AK-1-BLK');
    fireEvent.click(screen.getByTestId('base-price-edit-AK-1-BLK'));
    const dialog = await screen.findByTestId('base-price-edit-dialog');
    fireEvent.change(within(dialog).getByTestId('floor-price-input'), { target: { value: '40.00' } });
    fireEvent.change(within(dialog).getByTestId('floor-price-reason'), { target: { value: 'Too high' } });
    fireEvent.click(within(dialog).getByTestId('floor-price-save'));
    expect((await within(dialog).findByTestId('price-edit-error')).textContent).toContain('cannot exceed the base price');
    expect(pricing.setFloorPrice).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByTestId('floor-price-clear'));
    fireEvent.click(within(dialog).getByTestId('floor-price-save'));
    await completeStepUp();
    await waitFor(() =>
      expect(pricing.setFloorPrice).toHaveBeenCalledWith(
        'sku-1',
        { floorPriceCents: null, reason: 'Too high' },
        'step-up-token-1'
      )
    );
    expect(authApi.stepUp).toHaveBeenCalledWith(
      expect.objectContaining({ params: { floorPriceCents: null } })
    );
  });
});

/* ------------------------------------------------------------------ */
/* P13 · tiers                                                         */
/* ------------------------------------------------------------------ */

describe('TiersView (P13)', () => {
  it('requires pricing.tier.manage and shows a gate otherwise', async () => {
    renderWithProviders(<TiersView canManage={false} />);
    expect(await screen.findByTestId('tiers-gate')).toBeTruthy();
    expect(pricing.listTiers).not.toHaveBeenCalled();
  });

  it('validates create input, creates via discountBp and deactivates with replacement migration', async () => {
    vi.mocked(pricing.createTier).mockResolvedValue({
      ...tierGold,
      id: 'tier-platinum',
      code: 'platinum',
      name: '铂金卡',
      nameEn: 'Platinum',
      discountBp: 800,
      minPurchaseCents: 900000,
      sortOrder: 3,
      companyCount: 0,
    });
    vi.mocked(pricing.deactivateTier).mockResolvedValue({
      tier: { ...tierGold, active: false, replacedByTierId: 'tier-silver', disabledAt: stamp },
      migration: {
        batchId: 'batch-12345678',
        fromTierId: 'tier-gold',
        toTierId: 'tier-silver',
        affectedCompanyCount: 3,
        reason: 'Consolidating tiers',
      },
    });
    renderWithProviders(<TiersView canManage />);
    await screen.findByTestId('tier-row-gold');
    expect(screen.getByTestId('tier-discount-gold').textContent).toBe('5%');
    expect(screen.getByTestId('tiers-automation-note').textContent).toContain('P19');

    fireEvent.click(screen.getByTestId('tier-new'));
    const form = await screen.findByTestId('tier-form-dialog');
    // Invalid code/empty names are caught client-side.
    fireEvent.click(within(form).getByTestId('tier-form-submit'));
    expect((await within(form).findByTestId('tier-form-error')).textContent).toContain('Chinese and English');
    fireEvent.change(within(form).getByTestId('tier-form-code'), { target: { value: 'Platinum' } });
    fireEvent.change(within(form).getByTestId('tier-form-name'), { target: { value: '铂金卡' } });
    fireEvent.change(within(form).getByTestId('tier-form-name-en'), { target: { value: 'Platinum' } });
    fireEvent.change(within(form).getByTestId('tier-form-threshold'), { target: { value: '9000.00' } });
    fireEvent.change(within(form).getByTestId('tier-form-discount'), { target: { value: '8' } });
    fireEvent.click(within(form).getByTestId('tier-form-submit'));
    await waitFor(() =>
      expect(pricing.createTier).toHaveBeenCalledWith(
        expect.objectContaining({
          code: 'platinum',
          name: '铂金卡',
          nameEn: 'Platinum',
          minPurchaseCents: 900000,
          discountBp: 800,
        })
      )
    );

    // Deactivation requires a replacement + reason and reports the migration.
    fireEvent.click(screen.getByTestId('tier-deactivate-gold'));
    const dialog = await screen.findByTestId('tier-deactivate-dialog');
    fireEvent.click(within(dialog).getByTestId('tier-deactivate-dialog-confirm'));
    expect((await within(dialog).findByTestId('tier-deactivate-dialog-error')).textContent).toContain('replacement');
    fireEvent.change(within(dialog).getByTestId('tier-deactivate-replacement'), { target: { value: 'tier-silver' } });
    fireEvent.change(within(dialog).getByTestId('tier-deactivate-reason'), { target: { value: 'Consolidating tiers' } });
    fireEvent.click(within(dialog).getByTestId('tier-deactivate-dialog-confirm'));
    await waitFor(() =>
      expect(pricing.deactivateTier).toHaveBeenCalledWith('tier-gold', {
        replacementTierId: 'tier-silver',
        reason: 'Consolidating tiers',
      })
    );
    const notice = await screen.findByTestId('tiers-notice');
    expect(notice.textContent).toContain('3 customer(s)');
    expect(notice.textContent).toContain('batch-12');
  });
});

/* ------------------------------------------------------------------ */
/* P14 · promotions                                                    */
/* ------------------------------------------------------------------ */

describe('PromotionsView (P14)', () => {
  it('surfaces promotion overlap conflicts with the conflicting SKU and blocks bad input', async () => {
    vi.mocked(pricing.createPromotion).mockRejectedValue(
      new AuthApiError(409, 'promotion_overlap', 'The promotion window overlaps another active promotion for the same SKU.', {
        error: { code: 'promotion_overlap', message: 'The promotion window overlaps another active promotion for the same SKU.' },
        overlaps: [{ skuId: 'sku-1', firstPromotionId: 'promo-1', secondPromotionId: 'promo-new' }],
      })
    );
    renderWithProviders(<PromotionsView canManage />);
    await screen.findByTestId('promotion-row-promo-1');
    fireEvent.click(screen.getByTestId('promotion-new'));
    const form = await screen.findByTestId('promotion-form-dialog');
    fireEvent.click(within(form).getByTestId('promotion-form-submit'));
    expect((await within(form).findByTestId('promotion-form-error')).textContent).toContain('promotion name');
    fireEvent.change(within(form).getByTestId('promotion-form-name'), { target: { value: 'Winter Sale' } });
    fireEvent.click(within(form).getByTestId('promotion-form-sku-AK-1-BLK'));
    fireEvent.click(within(form).getByTestId('promotion-form-submit'));

    const overlaps = await within(form).findByTestId('promotion-form-overlaps');
    expect(overlaps.textContent).toContain('AK-1-BLK');
    expect(overlaps.textContent).toContain('promo-1');
    expect(pricing.createPromotion).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Winter Sale',
        discountType: 'PERCENTAGE',
        discountBp: 1000,
        timezone: 'UTC',
        tierStackable: false,
        skuIds: ['sku-1'],
      })
    );
    expect((await within(form).findByTestId('promotion-form-error')).textContent).toContain('overlaps');
  });

  it('activates and deactivates a promotion through the status endpoint', async () => {
    vi.mocked(pricing.setPromotionStatus).mockResolvedValue({ ...promoDraft, status: 'ACTIVE' });
    renderWithProviders(<PromotionsView canManage />);
    await screen.findByTestId('promotion-row-promo-1');
    fireEvent.click(screen.getByTestId('promotion-activate-promo-1'));
    await waitFor(() =>
      expect(pricing.setPromotionStatus).toHaveBeenCalledWith('promo-1', { status: 'ACTIVE' })
    );
    expect((await screen.findByTestId('promotions-notice')).textContent).toContain('activated');
  });
});

/* ------------------------------------------------------------------ */
/* P15 · floor exceptions                                              */
/* ------------------------------------------------------------------ */

describe('FloorExceptionsView (P15)', () => {
  it('gates non-admin users and requires the highest-admin permission', async () => {
    renderWithProviders(<FloorExceptionsView canApprove={false} />);
    expect(await screen.findByTestId('floor-exceptions-gate')).toBeTruthy();
    expect(pricing.listFloorExceptions).not.toHaveBeenCalled();
  });

  it('creates an exception with exact step-up binding and revokes it with the REVOKE action', async () => {
    vi.mocked(pricing.createFloorException).mockResolvedValue({
      ...exceptionActive,
      id: 'exc-new',
      allowedMinUnitPriceCents: 3000,
      reason: 'Owner-approved clearance',
    });
    vi.mocked(pricing.revokeFloorException).mockResolvedValue({
      ...exceptionActive,
      status: 'REVOKED',
      revokedBy: 'admin',
      revokedAt: stamp,
      revokeReason: 'Campaign ended',
    });
    renderWithProviders(<FloorExceptionsView canApprove />);
    await screen.findByTestId('exception-row-exc-1');
    expect(screen.getByTestId('exception-status-exc-1').textContent).toContain('Active');

    // Create with step-up: params must equal the request body exactly.
    fireEvent.click(screen.getByTestId('exception-new'));
    const form = await screen.findByTestId('exception-form-dialog');
    fireEvent.change(within(form).getByTestId('exception-form-sku'), { target: { value: 'sku-1' } });
    fireEvent.change(within(form).getByTestId('exception-form-price'), { target: { value: '30.00' } });
    fireEvent.change(within(form).getByTestId('exception-form-from'), { target: { value: NEW_FROM.slice(0, 16) } });
    fireEvent.change(within(form).getByTestId('exception-form-until'), { target: { value: NEW_UNTIL.slice(0, 16) } });
    fireEvent.change(within(form).getByTestId('exception-form-reason'), { target: { value: 'Owner-approved clearance' } });
    fireEvent.click(within(form).getByTestId('exception-form-submit'));

    // Client-side guard: allowed minimum must be strictly below the floor.
    await completeStepUp();
    await waitFor(() => expect(pricing.createFloorException).toHaveBeenCalledTimes(1));
    const expectedBody = {
      skuId: 'sku-1',
      companyId: null,
      tierId: null,
      promotionId: null,
      allowedMinUnitPriceCents: 3000,
      validFrom: NEW_FROM,
      validUntil: NEW_UNTIL,
      reason: 'Owner-approved clearance',
    };
    expect(pricing.createFloorException).toHaveBeenCalledWith(expectedBody, 'step-up-token-1');
    expect(authApi.stepUp).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'FLOOR_EXCEPTION_APPROVE',
        target: 'sku:sku-1',
        params: expectedBody,
      })
    );
    expect((await screen.findByTestId('exceptions-notice')).textContent).toContain('approved');
    await screen.findByTestId('exception-row-exc-1');

    // Revoke with step-up bound to floor_exception:<id> + { operation: REVOKE, reason }.
    fireEvent.click(screen.getByTestId('exception-revoke-exc-1'));
    const revokeDialog = await screen.findByTestId('exception-revoke-dialog');
    fireEvent.change(within(revokeDialog).getByTestId('exception-revoke-reason'), { target: { value: 'Campaign ended' } });
    fireEvent.click(within(revokeDialog).getByTestId('exception-revoke-dialog-confirm'));
    await completeStepUp();
    await waitFor(() =>
      expect(pricing.revokeFloorException).toHaveBeenCalledWith(
        'exc-1',
        'Campaign ended',
        'step-up-token-1'
      )
    );
    expect(authApi.stepUp).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: 'FLOOR_EXCEPTION_APPROVE',
        target: 'floor_exception:exc-1',
        params: { operation: 'REVOKE', reason: 'Campaign ended' },
      })
    );
  });

  it('rejects an allowed minimum that is not below the floor before calling step-up', async () => {
    renderWithProviders(<FloorExceptionsView canApprove />);
    await screen.findByTestId('exception-row-exc-1');
    fireEvent.click(screen.getByTestId('exception-new'));
    const form = await screen.findByTestId('exception-form-dialog');
    fireEvent.change(within(form).getByTestId('exception-form-sku'), { target: { value: 'sku-1' } });
    fireEvent.change(within(form).getByTestId('exception-form-price'), { target: { value: '36.00' } });
    fireEvent.change(within(form).getByTestId('exception-form-reason'), { target: { value: 'Too high' } });
    fireEvent.click(within(form).getByTestId('exception-form-submit'));
    expect((await within(form).findByTestId('exception-form-error')).textContent).toContain('strictly below');
    expect(authApi.stepUp).not.toHaveBeenCalled();
    expect(pricing.createFloorException).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ */
/* Workbench tabs, quote preview & policy history                      */
/* ------------------------------------------------------------------ */

describe('PricingWorkbenchView', () => {
  it('renders only permitted tabs and gates users without pricing permissions', async () => {
    renderWithProviders(
      <PricingWorkbenchView
        canBaseWrite={false}
        canFloorWrite={false}
        canTierManage={false}
        canPromotionsManage={false}
        canExceptionApprove={false}
        canRead={false}
      />
    );
    expect(await screen.findByTestId('pricing-workbench-permission')).toBeTruthy();
    cleanup();

    renderWithProviders(
      <PricingWorkbenchView
        canBaseWrite={false}
        canFloorWrite={false}
        canTierManage={false}
        canPromotionsManage={false}
        canExceptionApprove={false}
        canRead
      />
    );
    await screen.findByTestId('pricing-tabs');
    expect(screen.getByTestId('pricing-tab-prices')).toBeTruthy();
    expect(screen.getByTestId('pricing-tab-quote')).toBeTruthy();
    expect(screen.getByTestId('pricing-tab-history')).toBeTruthy();
    expect(screen.queryByTestId('pricing-tab-tiers')).toBeNull();
    expect(screen.queryByTestId('pricing-tab-promotions')).toBeNull();
    expect(screen.queryByTestId('pricing-tab-exceptions')).toBeNull();
    cleanup();

    renderWithProviders(
      <PricingWorkbenchView
        canBaseWrite
        canFloorWrite
        canTierManage
        canPromotionsManage
        canExceptionApprove
        canRead
      />
    );
    await screen.findByTestId('pricing-tabs');
    for (const tab of ['prices', 'tiers', 'promotions', 'exceptions', 'quote', 'history']) {
      expect(screen.getByTestId(`pricing-tab-${tab}`)).toBeTruthy();
    }
    // Tier management is reachable through the workbench.
    fireEvent.click(screen.getByTestId('pricing-tab-tiers'));
    await screen.findByTestId('tier-row-gold');
  });

  it('shows quote preview results including blocked below-floor quotes and policy history', async () => {
    vi.mocked(pricing.getPriceQuote).mockResolvedValue({
      companyId: 'company-1',
      evaluatedAt: stamp,
      policy: { tierMaxDiscountBps: 5000, promotionMaxDiscountBps: 5000, roundingMode: 'half_up' },
      quotes: [
        {
          skuId: 'sku-1',
          skuCode: 'AK-1-BLK',
          quote: {
            status: 'blocked',
            unitPriceCents: null,
            computedUnitPriceCents: 2900,
            source: 'promotion',
            blockers: [{ code: 'below_floor_price', message: 'Unit price 2900 is below floor 3600.' }],
          },
        },
      ],
    });
    renderWithProviders(
      <PricingWorkbenchView canRead canTierManage={false} canPromotionsManage={false} canExceptionApprove={false} />
    );
    await screen.findByTestId('pricing-tabs');
    fireEvent.click(screen.getByTestId('pricing-tab-quote'));
    const panel = await screen.findByTestId('pricing-quote-panel');
    await within(panel).findByTestId('pricing-quote-sku-AK-1-BLK');
    fireEvent.change(within(panel).getByTestId('pricing-quote-company'), { target: { value: 'company-1' } });
    fireEvent.click(within(panel).getByTestId('pricing-quote-sku-AK-1-BLK'));
    fireEvent.click(within(panel).getByTestId('pricing-quote-run'));
    const result = await within(panel).findByTestId('pricing-quote-result');
    expect(result.textContent).toContain('AK-1-BLK');
    expect(result.textContent).toContain('Blocked');
    expect(result.textContent).toContain('candidate $29.00');
    expect(within(result).getByTestId('pricing-quote-blockers-AK-1-BLK').textContent).toContain(
      'below_floor_price'
    );
    expect(pricing.getPriceQuote).toHaveBeenCalledWith('company-1', ['sku-1']);

    fireEvent.click(screen.getByTestId('pricing-tab-history'));
    const history = await screen.findByTestId('pricing-policy-history');
    await within(history).findByTestId('pricing-policy-history-timeline');
    expect(history.textContent).toContain('FLOOR_PRICE v2');
    expect(history.textContent).toContain('Cost floor approved');
    expect(history.textContent).toContain('"floorPriceCents": 3600');
  });
});
