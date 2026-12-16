import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Calculator, RefreshCw, Search } from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import type { AdminProductDto, AdminSkuDto } from '../../typesV1Admin';
import type {
  PolicyVersionDto,
  PricingQuoteResponse,
  PricingQuoteSku,
  PromotionDto,
  TierDto,
} from '../../typesV1Pricing';
import type { AdminCustomerCompanyDto } from '../../types';
import { listAdminCompanies } from '../../api';
import { listAdminProductsV1 } from '../../api/v1Admin';
import {
  getPriceQuote,
  listPolicyVersions,
  listPromotions,
  listTiers,
} from '../../api/v1Pricing';
import {
  DataTable,
  ErrorState,
  HistoryTimeline,
  InlineAlert,
  LoadingState,
  PageHeader,
  PermissionNotice,
  SectionCard,
  StatusBadge,
  describeUiError,
  type AuditTimelineItem,
  type DataTableColumn,
} from '../../components/v1';
import { formatEnglishDateTime } from '../../../utils/dateDisplay';
import { BasePricesView } from './BasePricesView';
import { TiersView } from './TiersView';
import { PromotionsView } from './PromotionsView';
import { FloorExceptionsView } from './FloorExceptionsView';
import { formatUtc, usd } from './shared';
import { PriceSourceBadge, normalisePriceSource } from './orderPricing';

export type PricingTabKey =
  | 'prices'
  | 'tiers'
  | 'promotions'
  | 'exceptions'
  | 'quote'
  | 'history';

export interface PricingWorkbenchViewProps {
  /** pricing.base.write: edit base wholesale prices. */
  canBaseWrite?: boolean;
  /** pricing.floor.write: edit SKU floor prices (step-up). */
  canFloorWrite?: boolean;
  /** pricing.tier.manage: customer tier CRUD + deactivation migration. */
  canTierManage?: boolean;
  /** promotions.manage: limited-time promotions. */
  canPromotionsManage?: boolean;
  /** pricing.exception.approve (highest administrator): floor-price exceptions. */
  canExceptionApprove?: boolean;
  /** catalog.read: read prices, quote preview and policy history. */
  canRead?: boolean;
  initialTab?: PricingTabKey;
}

interface SkuOption {
  product: AdminProductDto;
  sku: AdminSkuDto;
}

/**
 * P12–P15 pricing workbench: a single permission-aware home for base/floor
 * prices, customer tiers, promotions, floor-price exceptions, quote preview and
 * policy history. Tabs are rendered only when the operator holds the matching
 * permission; every write is re-checked by the server.
 *
 * Step-up: high-risk writes reuse the workspace `StepUpProvider` (mounted by
 * the RealWorkspace). If the provider is not mounted, those actions fail
 * closed with a clear error and nothing is written.
 */
export const PricingWorkbenchView: React.FC<PricingWorkbenchViewProps> = ({
  canBaseWrite = false,
  canFloorWrite = false,
  canTierManage = false,
  canPromotionsManage = false,
  canExceptionApprove = false,
  canRead = true,
  initialTab,
}) => {
  const { t, language } = useInternalLanguage();

  const availableTabs = useMemo<PricingTabKey[]>(() => {
    const tabs: PricingTabKey[] = [];
    if (canRead || canBaseWrite || canFloorWrite) tabs.push('prices');
    if (canTierManage) tabs.push('tiers');
    if (canPromotionsManage) tabs.push('promotions');
    if (canExceptionApprove) tabs.push('exceptions');
    if (canRead) tabs.push('quote', 'history');
    return tabs;
  }, [canRead, canBaseWrite, canFloorWrite, canTierManage, canPromotionsManage, canExceptionApprove]);

  const [active, setActive] = useState<PricingTabKey>(() => {
    if (initialTab && availableTabs.includes(initialTab)) return initialTab;
    return availableTabs[0] ?? 'prices';
  });

  useEffect(() => {
    if (!availableTabs.includes(active)) setActive(availableTabs[0] ?? 'prices');
  }, [active, availableTabs]);

  const tabLabels: Record<PricingTabKey, string> = {
    prices: t('Base & floor prices', '基础价与底价'),
    tiers: t('Customer tiers', '客户等级'),
    promotions: t('Promotions', '限时促销'),
    exceptions: t('Floor exceptions', '低价例外'),
    quote: t('Quote preview', '价格试算'),
    history: t('Policy history', '策略历史'),
  };

  const onTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!availableTabs.length) return;
    let nextIndex = index;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % availableTabs.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + availableTabs.length) % availableTabs.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = availableTabs.length - 1;
    else return;
    event.preventDefault();
    const next = availableTabs[nextIndex];
    setActive(next);
    document
      .querySelector<HTMLElement>(`[data-testid="pricing-tab-${next}"]`)
      ?.focus({ preventScroll: true });
  };

  if (!availableTabs.length) {
    return (
      <div className="space-y-4" data-testid="pricing-workbench-view">
        <PageHeader
          title={t('Pricing workbench', '定价工作台')}
          description={t(
            'Maintain prices, tiers, promotions and floor-price exceptions with history and step-up verification.',
            '维护价格、客户等级、促销与低价例外，保留历史与再次验证。'
          )}
          testId="pricing-workbench-header"
        />
        <PermissionNotice
          required="catalog.read / pricing.base.write / pricing.floor.write / pricing.tier.manage / promotions.manage / pricing.exception.approve"
          title={t('No access to pricing', '无定价模块访问权限')}
          message={t(
            'You do not have any pricing permission. Ask an administrator to grant catalog.read for read-only access, or one of the pricing write permissions for the corresponding tab.',
            '当前账户没有任何定价权限。请联系管理员授予 catalog.read（只读）或相应的定价写入权限。'
          )}
          testId="pricing-workbench-permission"
        />
      </div>
    );
  }

  return (
    <div className="space-y-4" data-testid="pricing-workbench-view">
      <PageHeader
        title={t('Pricing workbench', '定价工作台')}
        eyebrow={t('Pricing', '定价')}
        description={t(
          'One home for P12–P15 pricing configuration: base/floor prices, customer tiers, limited-time promotions, floor-price exceptions, engine quote preview and append-only policy history. All amounts are integer USD cents; the server is the authority for pricing, approval, step-up and history. Orders now use this engine: automatic tier/promotion prices below the floor fall back to the base price (blockedPolicy) unless a scoped exception applies, manual below-floor prices need a BELOW_FLOOR approval from the highest administrator, and confirmed snapshots never change when configuration changes.',
          'P12–P15 定价配置统一入口：基础价/底价、客户等级、限时促销、低价例外、引擎试算与只追加策略历史。所有金额以整数美分计；价格、审批、再次验证与历史均以服务端为准。订单现已接入该引擎：自动等级/促销价低于底价时回退基础价（blockedPolicy，除非命中限定范围例外）；人工低于底价需最高管理员的 BELOW_FLOOR 审批；已确认快照不随配置变化。'
        )}
        meta={
          <>
            {canBaseWrite && <StatusBadge tone="success" label={t('pricing.base.write', 'pricing.base.write')} language={language} />}
            {canFloorWrite && <StatusBadge tone="success" label={t('pricing.floor.write', 'pricing.floor.write')} language={language} />}
            {canTierManage && <StatusBadge tone="success" label={t('pricing.tier.manage', 'pricing.tier.manage')} language={language} />}
            {canPromotionsManage && <StatusBadge tone="success" label={t('promotions.manage', 'promotions.manage')} language={language} />}
            {canExceptionApprove && <StatusBadge tone="success" label={t('pricing.exception.approve', 'pricing.exception.approve')} language={language} />}
            {canRead && <StatusBadge tone="info" label={t('catalog.read (read-only quote/history)', 'catalog.read（只读试算/历史）')} language={language} />}
            <span>{t('The server re-checks every permission, step-up token and price rule.', '服务端会再次校验每项权限、step-up token 与价格规则。')}</span>
          </>
        }
        testId="pricing-workbench-header"
      />

      <div
        role="tablist"
        aria-label={t('Pricing sections', '定价分节')}
        data-testid="pricing-tabs"
        className="flex gap-1 overflow-x-auto rounded-2xl border border-[var(--line)] bg-white p-1.5 shadow-[var(--shadow)]"
      >
        {availableTabs.map((tab, index) => {
          const selected = active === tab;
          return (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`pricing-panel-${tab}`}
              id={`pricing-tab-${tab}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActive(tab)}
              onKeyDown={event => onTabKeyDown(event, index)}
              data-testid={`pricing-tab-${tab}`}
              className={`inline-flex min-h-[40px] shrink-0 items-center rounded-xl px-3.5 text-[11px] font-bold transition-colors ${
                selected
                  ? 'bg-[var(--ink)] text-white'
                  : 'text-[var(--muted)] hover:bg-slate-100 hover:text-[var(--ink)]'
              }`}
            >
              {tabLabels[tab]}
            </button>
          );
        })}
      </div>

      <div id={`pricing-panel-${active}`} role="tabpanel" aria-labelledby={`pricing-tab-${active}`}>
        {active === 'prices' && (
          <BasePricesView
            canBaseWrite={canBaseWrite}
            canFloorWrite={canFloorWrite}
            canRead={canRead || canBaseWrite || canFloorWrite}
          />
        )}
        {active === 'tiers' && canTierManage && <TiersView canManage={canTierManage} />}
        {active === 'promotions' && canPromotionsManage && (
          <PromotionsView canManage={canPromotionsManage} />
        )}
        {active === 'exceptions' && canExceptionApprove && (
          <FloorExceptionsView canApprove={canExceptionApprove} />
        )}
        {active === 'quote' && canRead && <QuotePreviewPanel />}
        {active === 'history' && canRead && <PolicyHistoryPanel />}
      </div>
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* Quote preview (GET /api/admin/pricing/quote)                        */
/* ------------------------------------------------------------------ */

const QuotePreviewPanel: React.FC = () => {
  const { t, language } = useInternalLanguage();
  const [companies, setCompanies] = useState<AdminCustomerCompanyDto[]>([]);
  const [skus, setSkus] = useState<SkuOption[]>([]);
  const [loadingMeta, setLoadingMeta] = useState(true);
  const [metaError, setMetaError] = useState('');
  const [companyId, setCompanyId] = useState('');
  const [selectedSkuIds, setSelectedSkuIds] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [result, setResult] = useState<PricingQuoteResponse | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const loadMeta = useCallback(async () => {
    setLoadingMeta(true);
    setMetaError('');
    try {
      const [companyRows, productRows] = await Promise.all([
        listAdminCompanies(),
        listAdminProductsV1(),
      ]);
      setCompanies(companyRows ?? []);
      setSkus((productRows ?? []).flatMap(product => product.skus.map(sku => ({ product, sku }))));
    } catch (err) {
      setMetaError(describeUiError(err, language).message);
    } finally {
      setLoadingMeta(false);
    }
  }, [language]);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta]);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return skus;
    return skus.filter(({ product, sku }) =>
      `${product.productCode} ${product.titleEn} ${sku.skuCode} ${sku.colorNameEn}`
        .toLowerCase()
        .includes(needle)
    );
  }, [skus, search]);

  const run = async () => {
    if (busy) return;
    setError('');
    setResult(null);
    if (!companyId) {
      setError(t('Choose a customer company for the quote.', '请选择试算的客户企业。'));
      return;
    }
    if (!selectedSkuIds.length) {
      setError(t('Select at least one SKU to quote.', '请至少选择一个 SKU 进行试算。'));
      return;
    }
    setBusy(true);
    try {
      const response = await getPriceQuote(companyId, selectedSkuIds);
      setResult(response);
    } catch (err) {
      setError(describeUiError(err, language).message);
    } finally {
      setBusy(false);
    }
  };

  const skuCode = (id: string) => skus.find(({ sku }) => sku.id === id)?.sku.skuCode ?? id.slice(0, 8);

  return (
    <div className="space-y-4" data-testid="pricing-quote-panel">
      <SectionCard
        title={t('Engine quote preview', '引擎价格试算')}
        description={t(
          'Read-only preview of the unified pricing engine for a customer company and selected SKUs (base price → tier discount → promotion → floor / exception checks). It does not create orders, reservations, quotes or snapshots. Plans, cart/order submission and confirmation use the same engine and record an immutable pricing snapshot; a blocked automatic price falls back to the base price (blockedPolicy) in orders instead of selling below the floor.',
          '按客户企业与所选 SKU 只读试算统一价格引擎（基础价 → 等级折扣 → 促销 → 底价/例外校验）。不会创建订单、预留、报价或快照。方案、购物车/下单与确认使用同一引擎并写入不可变价格快照；订单中自动价被底价阻断时回退基础价（blockedPolicy），不会低于底价成交。'
        )}
        testId="pricing-quote-card"
      >
        {loadingMeta ? (
          <LoadingState label={t('Loading companies and SKUs…', '正在加载客户企业与 SKU…')} />
        ) : metaError ? (
          <ErrorState
            message={metaError}
            onRetry={() => void loadMeta()}
            retryLabel={t('Retry', '重试')}
            testId="pricing-quote-meta-error"
          />
        ) : (
          <>
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="text-[11px] font-bold text-slate-700">
                {t('Customer company', '客户企业')} *
                <select
                  value={companyId}
                  onChange={event => setCompanyId(event.target.value)}
                  className="fo-input mt-1"
                  data-testid="pricing-quote-company"
                >
                  <option value="">{t('Choose a company…', '请选择企业…')}</option>
                  {companies.map(company => (
                    <option key={company.id} value={company.id}>
                      {company.customerCode} · {company.shortName}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-[11px] font-bold text-slate-700">
                {t('Search SKUs', '搜索 SKU')}
                <span className="mt-1 flex min-h-[40px] items-center gap-2 rounded-xl border border-slate-300 px-3 text-xs focus-within:ring-2 focus-within:ring-[#ff681e]">
                  <Search className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                  <input
                    value={search}
                    onChange={event => setSearch(event.target.value)}
                    placeholder={t('Product, SKU or colour', '产品、SKU 或颜色')}
                    aria-label={t('Search SKUs to quote', '搜索试算 SKU')}
                    className="min-w-0 flex-1 bg-transparent outline-none"
                    data-testid="pricing-quote-search"
                  />
                </span>
              </label>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-bold text-slate-700">
                {t('SKUs to quote', '试算 SKU')} * <span className="font-normal text-slate-500">({selectedSkuIds.length} {t('selected', '已选')})</span>
              </span>
              <button
                type="button"
                onClick={() =>
                  setSelectedSkuIds(current => [
                    ...current,
                    ...filtered.map(({ sku }) => sku.id).filter(id => !current.includes(id)),
                  ])
                }
                data-testid="pricing-quote-select-all"
                className="min-h-[34px] rounded-lg border border-slate-300 bg-white px-2.5 text-[10px] font-bold"
              >
                {t('Select all shown', '全选当前结果')}
              </button>
              <button
                type="button"
                onClick={() => setSelectedSkuIds([])}
                disabled={!selectedSkuIds.length}
                className="min-h-[34px] rounded-lg border border-slate-300 bg-white px-2.5 text-[10px] font-bold disabled:opacity-50"
              >
                {t('Clear', '清空')}
              </button>
              <button
                type="button"
                onClick={() => void run()}
                disabled={busy}
                data-testid="pricing-quote-run"
                className="fo-btn-primary ml-auto inline-flex min-h-[40px] items-center gap-1.5 rounded-[10px] px-4 text-xs font-bold disabled:opacity-50"
              >
                {busy ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Calculator className="h-4 w-4" aria-hidden="true" />
                )}
                {busy ? t('Evaluating…', '试算中…') : t('Run quote preview', '运行价格试算')}
              </button>
            </div>
            <div className="mt-2 max-h-44 space-y-1 overflow-y-auto rounded-xl border border-slate-200 bg-[#fcfcfb] p-2" data-testid="pricing-quote-sku-list">
              {filtered.map(({ product, sku }) => {
                const checked = selectedSkuIds.includes(sku.id);
                return (
                  <label
                    key={sku.id}
                    className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2 py-1.5 text-[11px] ${
                      checked ? 'border-[var(--orange-strong)] bg-[var(--orange-pale)]' : 'border-slate-200 bg-white'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setSelectedSkuIds(current =>
                          current.includes(sku.id)
                            ? current.filter(id => id !== sku.id)
                            : [...current, sku.id]
                        )
                      }
                      data-testid={`pricing-quote-sku-${sku.skuCode}`}
                    />
                    <span className="font-mono text-[10px] font-bold">{product.productCode}</span>
                    <span className="font-mono text-[10px]">{sku.skuCode}</span>
                    <span className="truncate text-[10px] text-slate-500">{sku.colorNameEn}</span>
                    <span className="ml-auto font-mono text-[10px] text-slate-600">
                      {usd(sku.basePriceCents)}
                      {sku.floorPriceCents !== null && sku.floorPriceCents !== undefined
                        ? ` · ${t('floor', '底价')} ${usd(sku.floorPriceCents)}`
                        : ''}
                    </span>
                  </label>
                );
              })}
              {!filtered.length && (
                <div className="py-3 text-center text-[10px] text-slate-500">{t('No SKUs match this search.', '没有匹配的 SKU。')}</div>
              )}
            </div>
            {error && (
              <div role="alert" className="mt-2" data-testid="pricing-quote-error">
                <InlineAlert tone="danger">{error}</InlineAlert>
              </div>
            )}
            {result && (
              <div className="mt-3 space-y-2" data-testid="pricing-quote-result">
                <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-600">
                  <StatusBadge tone="info" label={t('Read-only preview', '只读试算')} language={language} />
                  <span>
                    {t('Evaluated at', '试算时间')}: {formatEnglishDateTime(result.evaluatedAt)}
                  </span>
                  <span>
                    {t('Policy ceilings', '策略上限')}: {t('tier', '等级')} {result.policy?.tierMaxDiscountBps ?? '—'} bp ·{' '}
                    {t('promotion', '促销')} {result.policy?.promotionMaxDiscountBps ?? '—'} bp ·{' '}
                    {result.policy?.roundingMode ?? '—'}
                  </span>
                </div>
                <ul className="space-y-2">
                  {(result.quotes ?? []).map(entry => {
                    const quote = entry.quote as PricingQuoteSku['quote'] & {
                      priceSource?: string;
                      baseUnitPriceCents?: number;
                      floorPriceCents?: number | null;
                      tier?: { tierId?: string; discountBps?: number } | null;
                      tierUnitPriceCents?: number | null;
                      promotion?: {
                        id?: string;
                        promotionUnitPriceCents?: number;
                        stackWithTier?: boolean;
                      } | null;
                      promotionUnitPriceCents?: number | null;
                      discountCents?: number;
                      discountBps?: number;
                      floorRequiredException?: boolean;
                      matchedExceptionId?: string | null;
                    };
                    const blocked = quote.status === 'blocked';
                    const source = normalisePriceSource(quote.priceSource ?? quote.source);
                    const tierBps = quote.tier?.discountBps ?? null;
                    const promotionId = quote.promotion?.id ?? null;
                    const promotionPrice =
                      quote.promotion?.promotionUnitPriceCents ??
                      quote.promotionUnitPriceCents ??
                      null;
                    const floorCents = quote.floorPriceCents ?? null;
                    return (
                      <li
                        key={entry.skuId}
                        data-testid={`pricing-quote-result-${entry.skuCode}`}
                        className={`rounded-xl border p-3 text-xs ${
                          blocked ? 'border-rose-200 bg-rose-50/60' : 'border-emerald-200 bg-emerald-50/40'
                        }`}
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-[11px] font-bold">{entry.skuCode}</span>
                          <StatusBadge
                            tone={blocked ? 'danger' : 'success'}
                            label={blocked ? t('Blocked', '被阻断') : t('OK', '可成交')}
                            language={language}
                            testId={`pricing-quote-status-${entry.skuCode}`}
                          />
                          {source && (
                            <PriceSourceBadge
                              source={source}
                              language={language}
                              testId={`pricing-quote-source-${entry.skuCode}`}
                            />
                          )}
                          <span className="ml-auto font-mono text-sm font-extrabold">
                            {quote.unitPriceCents !== null && quote.unitPriceCents !== undefined
                              ? usd(quote.unitPriceCents)
                              : quote.computedUnitPriceCents !== null && quote.computedUnitPriceCents !== undefined
                                ? `${t('candidate', '候选价')} ${usd(quote.computedUnitPriceCents)}`
                                : '—'}
                          </span>
                        </div>
                        <div
                          className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-slate-600"
                          data-testid={`pricing-quote-breakdown-${entry.skuCode}`}
                        >
                          {typeof quote.baseUnitPriceCents === 'number' && (
                            <span>
                              {t('Base', '基础价')} {usd(quote.baseUnitPriceCents)}
                            </span>
                          )}
                          {tierBps !== null && tierBps > 0 && (
                            <span data-testid={`pricing-quote-tier-${entry.skuCode}`}>
                              {t('Tier discount', '等级折扣')} -{(tierBps / 100).toFixed(2)}%
                              {typeof quote.tierUnitPriceCents === 'number'
                                ? ` → ${usd(quote.tierUnitPriceCents)}`
                                : ''}
                            </span>
                          )}
                          {promotionId && (
                            <span data-testid={`pricing-quote-promotion-${entry.skuCode}`}>
                              {t('Promotion', '促销')} {promotionId.slice(0, 8)}
                              {promotionPrice !== null ? ` → ${usd(promotionPrice)}` : ''}
                            </span>
                          )}
                          {floorCents !== null && (
                            <span data-testid={`pricing-quote-floor-${entry.skuCode}`}>
                              {t('Floor', '底价')} {usd(floorCents)}
                            </span>
                          )}
                          {quote.matchedExceptionId && (
                            <span
                              className="font-semibold text-emerald-700"
                              data-testid={`pricing-quote-exception-${entry.skuCode}`}
                            >
                              {t('Floor exception', '低价例外')} {quote.matchedExceptionId.slice(0, 8)}
                            </span>
                          )}
                          {typeof quote.discountCents === 'number' && quote.discountCents > 0 && (
                            <span>
                              {t('You save', '优惠')} {usd(quote.discountCents)}
                            </span>
                          )}
                          {!blocked && quote.unitPriceCents !== null && quote.unitPriceCents !== undefined && (
                            <span className="font-semibold text-slate-800">
                              {t('Effective', '有效价')} {usd(quote.unitPriceCents)}
                            </span>
                          )}
                        </div>
                        {blocked && Array.isArray(quote.blockers) && quote.blockers.length > 0 && (
                          <ul className="mt-1.5 space-y-1" data-testid={`pricing-quote-blockers-${entry.skuCode}`}>
                            {quote.blockers.map((blocker, index) => (
                              <li key={index} className="text-[11px] font-semibold text-rose-800">
                                <code className="font-mono text-[10px]">{blocker.code}</code>
                                {blocker.message ? ` · ${blocker.message}` : ''}
                                {blocker.code === 'below_floor_price' && (
                                  <div className="mt-0.5 font-normal text-rose-700">
                                    {t(
                                      'Orders fall back to the base price (blockedPolicy) instead of selling below the floor; raise the price, create a scoped exception, or — for a manual below-floor price — request a BELOW_FLOOR approval from the highest administrator.',
                                      '订单会回退基础价（blockedPolicy）而不会低于底价成交；可提高价格、创建限定范围例外，或（人工低于底价时）向最高管理员申请 BELOW_FLOOR 审批。'
                                    )}
                                  </div>
                                )}
                              </li>
                            ))}
                          </ul>
                        )}
                        {blocked && (
                          <p className="mt-1 text-[10px] text-rose-800">
                            {t(
                              'Below-floor prices require a strictly scoped, time-limited floor exception approved by the highest administrator (or a manual BELOW_FLOOR approval on a plan). Orders never fall back to 4B-05 here: automatic blocked prices fall back to the base price with blockedPolicy=true; confirmation re-validates floor/exceptions and the pricing snapshot.',
                              '低于底价成交需要最高管理员批准的严格限定范围与期限的低价例外（或方案上的人工 BELOW_FLOOR 审批）。自动价被阻断时订单回退基础价并标记 blockedPolicy=true；确认时会重新校验底价/例外与价格快照。'
                            )}
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
                <p className="text-[10px] leading-relaxed text-slate-500">
                  {t(
                    'The preview uses the current base price, tier, promotions, floor and active exceptions. It never writes data and never reserves stock. Confirmation re-runs the engine and re-validates floor/exceptions and pricing snapshots.',
                    '试算使用当前基础价、等级、促销、底价与生效例外，不写入数据、不预留库存。确认时服务端会重新运行引擎并二次校验底价/例外与价格快照。'
                  )}
                </p>
              </div>
            )}
          </>
        )}
      </SectionCard>
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* Policy history (GET /api/admin/pricing/policy-versions)             */
/* ------------------------------------------------------------------ */

const POLICY_TYPES = [
  'BASE_PRICE',
  'FLOOR_PRICE',
  'TIER',
  'PROMOTION',
  'FLOOR_EXCEPTION',
  'ENGINE_CONFIG',
] as const;

const PolicyHistoryPanel: React.FC = () => {
  const { t, language } = useInternalLanguage();
  const [versions, setVersions] = useState<PolicyVersionDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [policyType, setPolicyType] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const rows = await listPolicyVersions({ policyType: policyType || undefined, limit: 100 });
      setVersions(rows ?? []);
    } catch (err) {
      setError(describeUiError(err, language).message);
    } finally {
      setLoading(false);
    }
  }, [language, policyType]);

  useEffect(() => {
    void load();
  }, [load]);

  const items: AuditTimelineItem[] = versions.map(version => ({
    id: version.id,
    at: version.createdAt,
    actorLabel: version.createdBy,
    action: `${version.policyType} v${version.version}`,
    summary: (
      <div className="space-y-1">
        <div className="text-[10px] text-[var(--muted)]">
          {t('Policy id', '策略 ID')}: <code className="font-mono">{version.policyId}</code> ·{' '}
          {t('Effective from', '生效时间')}: {formatUtc(version.effectiveFrom)}
        </div>
        <code className="block max-h-32 overflow-auto break-all whitespace-pre-wrap rounded-lg bg-[var(--subtle-bg)] p-2 font-mono text-[10px]">
          {JSON.stringify(version.snapshot, null, 2)}
        </code>
      </div>
    ),
    reason: version.reason,
    rawType: `${version.policyType} · ${version.policyId} · v${version.version}`,
  }));

  return (
    <div data-testid="pricing-policy-history">
      <SectionCard
        title={t('Pricing policy history', '定价策略历史')}
        description={t(
          'Append-only versions for base price, floor price, tiers, promotions, floor exceptions and engine configuration. Snapshots are immutable: historical deals, confirmed orders and approved quotes are never rewritten by later changes.',
          '基础价、底价、等级、促销、低价例外与引擎配置的只追加版本。快照不可变：后续变更不会改写历史成交、已确认订单或已批准报价。'
        )}
        actions={
          <>
            <label className="text-[11px] font-bold text-slate-700">
              {t('Policy type', '策略类型')}
              <select
                value={policyType}
                onChange={event => setPolicyType(event.target.value)}
                className="ml-1.5 h-9 rounded-lg border border-slate-300 bg-white px-2 text-[11px]"
                data-testid="pricing-policy-history-filter"
              >
                <option value="">{t('All types', '全部类型')}</option>
                {POLICY_TYPES.map(type => (
                  <option key={type} value={type}>
                    {type}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              data-testid="pricing-policy-history-refresh"
              className="fo-btn inline-flex min-h-[38px] items-center gap-1.5"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              {t('Refresh', '刷新')}
            </button>
          </>
        }
        testId="pricing-policy-history-card"
      >
        {loading ? (
          <LoadingState label={t('Loading policy versions…', '正在加载策略版本…')} />
        ) : error ? (
          <ErrorState
            message={error}
            onRetry={() => void load()}
            retryLabel={t('Retry', '重试')}
            testId="pricing-policy-history-error"
          />
        ) : (
          <HistoryTimeline
            items={items}
            empty={
              <div className="rounded-xl border border-dashed border-slate-200 py-6 text-center text-[11px] text-slate-500">
                {t('No policy versions recorded yet.', '尚无策略版本记录。')}
              </div>
            }
            testId="pricing-policy-history-timeline"
          />
        )}
      </SectionCard>
    </div>
  );
};

/* Keep unused type imports referenced for consumers that reuse the workbench types. */
export type { PromotionDto, TierDto };
export { DataTable as PricingDataTable };
