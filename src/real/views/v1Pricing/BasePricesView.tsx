import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { History, Pencil, RefreshCw, Search } from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import type { AdminProductDto, AdminSkuDto } from '../../typesV1Admin';
import type { SkuPriceHistoryResponse } from '../../typesV1Pricing';
import { listAdminProductsV1 } from '../../api/v1Admin';
import { getSkuPriceHistory, setBasePrice, setFloorPrice } from '../../api/v1Pricing';
import { isStepUpCancelled, useStepUp } from '../../components/v1Ops';
import {
  DataTable,
  ErrorState,
  HistoryTimeline,
  InlineAlert,
  LoadingState,
  ModalShell,
  PageHeader,
  PermissionNotice,
  SectionCard,
  StatusBadge,
  describeUiError,
  type AuditTimelineItem,
  type DataTableColumn,
} from '../../components/v1';
import { formatEnglishDateTime } from '../../../utils/dateDisplay';
import { parseUsdToCents, usd } from './shared';

interface SkuRow {
  product: AdminProductDto;
  sku: AdminSkuDto;
}

export interface BasePricesViewProps {
  /** pricing.base.write: edit base wholesale price (admin / business_admin by default). */
  canBaseWrite?: boolean;
  /** pricing.floor.write: edit SKU floor price (step-up required). */
  canFloorWrite?: boolean;
  /** catalog.read: list products/SKUs and price history. */
  canRead?: boolean;
}

/**
 * P12 base-price & floor-price workbench.
 *
 * - Base price edits require `pricing.base.write`; floor price edits require
 *   `pricing.floor.write` AND a step-up token bound to
 *   `FLOOR_PRICE_CHANGE` / `sku:<id>` / `{ floorPriceCents }`. The floor change
 *   is recorded in audit, history and a mandatory admin notification; it never
 *   rewrites historical deals or pending approvals.
 * - History is append-only and read from `/api/admin/pricing/history`.
 */
export const BasePricesView: React.FC<BasePricesViewProps> = ({
  canBaseWrite = false,
  canFloorWrite = false,
  canRead = true,
}) => {
  const { t, language } = useInternalLanguage();
  const stepUp = useStepUp();
  const [products, setProducts] = useState<AdminProductDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [search, setSearch] = useState('');
  const [notice, setNotice] = useState('');
  const [pageError, setPageError] = useState('');

  const [editSkuId, setEditSkuId] = useState<string | null>(null);
  const [baseInput, setBaseInput] = useState('');
  const [baseReason, setBaseReason] = useState('');
  const [baseBusy, setBaseBusy] = useState(false);
  const [floorInput, setFloorInput] = useState('');
  const [floorReason, setFloorReason] = useState('');
  const [clearFloor, setClearFloor] = useState(false);
  const [floorBusy, setFloorBusy] = useState(false);
  const [dialogError, setDialogError] = useState('');
  const [dialogNotice, setDialogNotice] = useState('');

  const [historySkuId, setHistorySkuId] = useState<string | null>(null);
  const [historyData, setHistoryData] = useState<SkuPriceHistoryResponse | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');

  const load = useCallback(async () => {
    if (!canRead) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError('');
    try {
      const items = await listAdminProductsV1();
      setProducts(items ?? []);
    } catch (err) {
      setLoadError(describeUiError(err, language).message);
    } finally {
      setLoading(false);
    }
  }, [canRead, language]);

  useEffect(() => {
    void load();
  }, [load]);

  const rows = useMemo<SkuRow[]>(() => {
    const all: SkuRow[] = [];
    for (const product of products) {
      for (const sku of product.skus) all.push({ product, sku });
    }
    const needle = search.trim().toLowerCase();
    if (!needle) return all;
    return all.filter(({ product, sku }) =>
      `${product.productCode} ${product.title} ${product.titleEn} ${product.brandCode} ${sku.skuCode} ${sku.colorName} ${sku.colorNameEn}`
        .toLowerCase()
        .includes(needle)
    );
  }, [products, search]);

  const stats = useMemo(() => {
    const all = products.flatMap(product => product.skus);
    return {
      total: all.length,
      withFloor: all.filter(sku => sku.floorPriceCents !== null && sku.floorPriceCents !== undefined).length,
      withoutFloor: all.filter(sku => sku.floorPriceCents === null || sku.floorPriceCents === undefined).length,
    };
  }, [products]);

  const editRow = useMemo(
    () => (editSkuId ? rows.find(row => row.sku.id === editSkuId) ?? null : null),
    [editSkuId, rows]
  );
  const historyRow = useMemo(
    () => (historySkuId ? rows.find(row => row.sku.id === historySkuId) ?? null : null),
    [historySkuId, rows]
  );

  const applySkuPatch = (skuId: string, patch: Partial<Pick<AdminSkuDto, 'basePriceCents' | 'floorPriceCents'>>) => {
    setProducts(current =>
      current.map(product => ({
        ...product,
        skus: product.skus.map(sku => (sku.id === skuId ? { ...sku, ...patch } : sku)),
      }))
    );
  };

  const openEdit = (row: SkuRow) => {
    setEditSkuId(row.sku.id);
    setBaseInput((row.sku.basePriceCents / 100).toFixed(2));
    setBaseReason('');
    setFloorInput(
      row.sku.floorPriceCents !== null && row.sku.floorPriceCents !== undefined
        ? (row.sku.floorPriceCents / 100).toFixed(2)
        : ''
    );
    setFloorReason('');
    setClearFloor(false);
    setDialogError('');
    setDialogNotice('');
    setNotice('');
    setPageError('');
  };

  const closeEdit = () => {
    if (baseBusy || floorBusy) return;
    setEditSkuId(null);
    setDialogError('');
    setDialogNotice('');
  };

  const saveBase = async () => {
    if (!editRow || !canBaseWrite || baseBusy) return;
    setDialogError('');
    setDialogNotice('');
    const cents = parseUsdToCents(baseInput);
    if (cents === null) {
      setDialogError(t('Enter a positive USD base price with at most two decimals.', '请输入大于 0 的 USD 基础价（最多两位小数）。'));
      return;
    }
    if (cents === editRow.sku.basePriceCents) {
      setDialogError(t('The base price is unchanged.', '基础价没有变化。'));
      return;
    }
    setBaseBusy(true);
    try {
      const result = await setBasePrice(editRow.sku.id, {
        basePriceCents: cents,
        reason: baseReason.trim() || undefined,
      });
      applySkuPatch(editRow.sku.id, {
        basePriceCents: result.basePriceCents,
        floorPriceCents: result.floorPriceCents,
      });
      const message = t(
        `Base price updated to ${usd(result.basePriceCents)}. Historical deals and approvals are unchanged.`,
        `基础价已更新为 ${usd(result.basePriceCents)}；历史成交与已审批记录不变。`
      );
      setDialogNotice(message);
      setNotice(message);
      setBaseInput((result.basePriceCents / 100).toFixed(2));
      setBaseReason('');
    } catch (err) {
      setDialogError(describeUiError(err, language).message);
    } finally {
      setBaseBusy(false);
    }
  };

  const saveFloor = async () => {
    if (!editRow || !canFloorWrite || floorBusy) return;
    setDialogError('');
    setDialogNotice('');
    const sku = editRow.sku;
    let floorCents: number | null;
    if (clearFloor) {
      floorCents = null;
    } else {
      floorCents = parseUsdToCents(floorInput);
      if (floorCents === null) {
        setDialogError(
          t(
            'Enter a positive USD floor price with at most two decimals, or tick "Clear floor price".',
            '请输入大于 0 的 USD 底价（最多两位小数），或勾选“清除底价”。'
          )
        );
        return;
      }
      if (floorCents > sku.basePriceCents) {
        setDialogError(
          t(
            `The floor price (${usd(floorCents)}) cannot exceed the base price (${usd(sku.basePriceCents)}). Lower the floor or raise the base price first.`,
            `底价（${usd(floorCents)}）不能高于基础价（${usd(sku.basePriceCents)}）；请先降低底价或提高基础价。`
          )
        );
        return;
      }
      if (floorCents === sku.floorPriceCents) {
        setDialogError(t('The floor price is unchanged.', '底价没有变化。'));
        return;
      }
    }
    const reason = floorReason.trim();
    if (!reason) {
      setDialogError(
        t(
          'Enter a reason for the floor-price change; it is written to audit and notified to the highest administrator.',
          '请填写底价修改原因；该原因会写入审计并通知最高管理员。'
        )
      );
      return;
    }
    setFloorBusy(true);
    try {
      const previous = sku.floorPriceCents;
      const result = await stepUp.run({
        action: 'FLOOR_PRICE_CHANGE',
        target: `sku:${sku.id}`,
        params: { floorPriceCents: floorCents },
        meta: {
          actionLabel: t('Change SKU floor price', '修改 SKU 底价'),
          targetLabel: `${editRow.product.productCode} · ${sku.skuCode}`,
          summary: (
            <span>
              {t('Floor price', '底价')}: {previous === null || previous === undefined ? t('Not set', '未设置') : usd(previous)} →{' '}
              <strong>{floorCents === null ? t('Cleared (not set)', '已清除（不设底价）') : usd(floorCents)}</strong>
            </span>
          ),
          reasonRequired: true,
          reasonLabel: t(
            'Reason for the floor-price change (written to audit and the admin notification)',
            '底价修改原因（写入审计并通知最高管理员）'
          ),
          riskNote: t(
            'Changing the floor notifies the highest administrator. Historical deals and pending approvals are not rewritten; already-approved exceptions are re-evaluated against the new floor at confirmation time.',
            '修改底价会通知最高管理员；不会改写历史成交与已触发审批；已批准的例外在确认时会按新底价二次校验。'
          ),
        },
        initialReason: reason,
        execute: async ({ stepUpToken }) =>
          setFloorPrice(
            sku.id,
            { floorPriceCents: floorCents, reason: reason },
            stepUpToken
          ),
      });
      applySkuPatch(sku.id, {
        basePriceCents: result.basePriceCents,
        floorPriceCents: result.floorPriceCents,
      });
      const message =
        result.floorPriceCents === null
          ? t(
              `Floor price cleared for ${sku.skuCode}. The highest administrator was notified; historical deals are unchanged.`,
              `已清除 ${sku.skuCode} 的底价；已通知最高管理员，历史成交不变。`
            )
          : t(
              `Floor price updated to ${usd(result.floorPriceCents)} for ${sku.skuCode}. The highest administrator was notified; historical deals are unchanged.`,
              `${sku.skuCode} 的底价已更新为 ${usd(result.floorPriceCents)}；已通知最高管理员，历史成交不变。`
            );
      setDialogNotice(message);
      setNotice(message);
      setFloorReason('');
      setClearFloor(false);
      setFloorInput(result.floorPriceCents === null ? '' : (result.floorPriceCents / 100).toFixed(2));
    } catch (err) {
      if (isStepUpCancelled(err)) {
        setDialogNotice(t('Re-authentication cancelled; no changes were made.', '已取消再次验证，本次未做任何修改。'));
        return;
      }
      setDialogError(describeUiError(err, language).message);
    } finally {
      setFloorBusy(false);
    }
  };

  const openHistory = async (row: SkuRow) => {
    setHistorySkuId(row.sku.id);
    setHistoryData(null);
    setHistoryError('');
    setHistoryLoading(true);
    try {
      const data = await getSkuPriceHistory(row.sku.id);
      setHistoryData(data);
    } catch (err) {
      setHistoryError(describeUiError(err, language).message);
    } finally {
      setHistoryLoading(false);
    }
  };

  const historyItems = useMemo<AuditTimelineItem[]>(() => {
    if (!historyData) return [];
    const base = (historyData.basePriceHistory ?? []).map(entry => ({
      id: `base-${entry.id}`,
      at: entry.createdAt,
      actorLabel: entry.changedBy,
      action: t('Base price changed', '基础价修改'),
      sourceLabel: <StatusBadge tone="info" label={entry.changeSource} language={language} />,
      changes: [
        {
          field: 'basePriceCents',
          label: t('Base price', '基础价'),
          before: usd(entry.oldBasePriceCents),
          after: usd(entry.newBasePriceCents),
        },
      ],
      reason: entry.reason,
      rawType: `${entry.changeSource}${entry.importBatchId ? ` · import ${entry.importBatchId}` : ''}`,
    }));
    const floor = (historyData.floorPriceHistory ?? []).map(entry => ({
      id: `floor-${entry.id}`,
      at: entry.createdAt,
      actorLabel: entry.changedBy,
      action: t('Floor price changed', '底价修改'),
      sourceLabel: (
        <StatusBadge
          tone="orange"
          label={t('Step-up verified', '已再次验证')}
          language={language}
        />
      ),
      changes: [
        {
          field: 'floorPriceCents',
          label: t('Floor price', '底价'),
          before: entry.oldFloorPriceCents === null ? t('Not set', '未设置') : usd(entry.oldFloorPriceCents),
          after: entry.newFloorPriceCents === null ? t('Cleared (not set)', '已清除（不设底价）') : usd(entry.newFloorPriceCents),
        },
      ],
      reason: entry.reason,
      rawType: `${entry.changeSource}${entry.stepUpChallengeId ? ` · step-up ${entry.stepUpChallengeId}` : ''}`,
    }));
    return [...base, ...floor].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  }, [historyData, language, t]);

  if (!canRead) {
    return (
      <div className="space-y-4" data-testid="base-prices-view">
        <PageHeader
          title={t('Base prices & floor prices', '基础价与底价')}
          description={t(
            'Maintain SKU base wholesale prices and floor prices with step-up verification and append-only history.',
            '维护 SKU 基础批发价与底价，底价修改需要再次验证并保留只追加历史。'
          )}
          testId="base-prices-header"
        />
        <PermissionNotice
          required="catalog.read"
          title={t('No access to pricing', '无定价查看权限')}
          message={t(
            'Viewing SKUs and price history requires catalog.read.',
            '查看 SKU 与价格历史需要 catalog.read 权限。'
          )}
          testId="base-prices-permission"
        />
      </div>
    );
  }

  const columns: DataTableColumn<SkuRow>[] = [
    {
      key: 'sku',
      header: t('Product / SKU', '产品 / SKU'),
      render: ({ product, sku }) => (
        <div className="min-w-0">
          <div className="font-mono text-[11px] font-bold">{product.productCode}</div>
          <div className="flex items-center gap-1.5 text-[10px] text-[var(--muted)]">
            <span
              aria-hidden="true"
              className="inline-block h-2.5 w-2.5 rounded-full border border-slate-300"
              style={{ backgroundColor: sku.colorHex }}
            />
            <span className="font-mono">{sku.skuCode}</span>
            <span className="truncate">{sku.colorNameEn}</span>
          </div>
          <div className="truncate text-[10px] text-[var(--muted)]">{product.titleEn}</div>
        </div>
      ),
    },
    {
      key: 'base',
      header: t('Base price', '基础价'),
      align: 'right',
      render: ({ sku }) => (
        <span className="font-mono text-[12px] font-bold" data-testid={`base-price-value-${sku.skuCode}`}>
          {usd(sku.basePriceCents)}
        </span>
      ),
    },
    {
      key: 'floor',
      header: t('Floor price', '底价'),
      align: 'right',
      render: ({ sku }) =>
        sku.floorPriceCents === null || sku.floorPriceCents === undefined ? (
          <StatusBadge
            tone="neutral"
            label={t('Not set', '未设置')}
            language={language}
            testId={`floor-price-value-${sku.skuCode}`}
          />
        ) : (
          <span className="font-mono text-[12px] font-bold" data-testid={`floor-price-value-${sku.skuCode}`}>
            {usd(sku.floorPriceCents)}
          </span>
        ),
    },
    {
      key: 'status',
      header: t('Status', '状态'),
      hideOnMobile: true,
      render: ({ sku }) => (
        <div className="flex flex-wrap gap-1">
          <StatusBadge kind="sku" value={sku.sellableStatus} language={language} />
          {sku.floorPriceCents !== null && sku.floorPriceCents !== undefined && (
            <StatusBadge tone="success" label={t('Floor set', '已设底价')} language={language} />
          )}
        </div>
      ),
    },
    {
      key: 'actions',
      header: t('Actions', '操作'),
      render: row => (
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {(canBaseWrite || canFloorWrite) && (
            <button
              type="button"
              onClick={() => openEdit(row)}
              data-testid={`base-price-edit-${row.sku.skuCode}`}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 text-[10px] font-bold"
            >
              <Pencil className="h-3 w-3" aria-hidden="true" />
              {t('Edit price', '改价')}
            </button>
          )}
          <button
            type="button"
            onClick={() => void openHistory(row)}
            data-testid={`base-price-history-${row.sku.skuCode}`}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 text-[10px] font-semibold"
          >
            <History className="h-3 w-3" aria-hidden="true" />
            {t('History', '历史')}
          </button>
        </div>
      ),
    },
  ];

  const canEditAnything = canBaseWrite || canFloorWrite;

  return (
    <div className="space-y-4" data-testid="base-prices-view">
      <PageHeader
        title={t('Base prices & floor prices', '基础价与底价')}
        eyebrow={t('Pricing', '定价')}
        description={t(
          'Maintain SKU base wholesale prices and floor prices. Base price edits require pricing.base.write; floor price edits require pricing.floor.write plus step-up re-authentication, and notify the highest administrator. History is append-only; historical deals and confirmed orders never change.',
          '维护 SKU 基础批发价与底价。基础价修改需要 pricing.base.write；底价修改需要 pricing.floor.write 并通过再次验证，且会通知最高管理员。历史只追加；历史成交与已确认订单不会被改写。'
        )}
        meta={
          <>
            <StatusBadge
              tone={canBaseWrite ? 'success' : 'neutral'}
              label={
                canBaseWrite
                  ? t('pricing.base.write granted', '已授予 pricing.base.write')
                  : t('Read-only base price · pricing.base.write required', '基础价只读 · 需要 pricing.base.write')
              }
              language={language}
            />
            <StatusBadge
              tone={canFloorWrite ? 'success' : 'neutral'}
              label={
                canFloorWrite
                  ? t('pricing.floor.write granted (step-up)', '已授予 pricing.floor.write（需再次验证）')
                  : t('Read-only floor price · pricing.floor.write required', '底价只读 · 需要 pricing.floor.write')
              }
              language={language}
            />
          </>
        }
        actions={
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            data-testid="base-prices-refresh"
            className="fo-btn inline-flex min-h-[40px] items-center gap-1.5"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            {t('Refresh', '刷新')}
          </button>
        }
        testId="base-prices-header"
      />

      {notice && (
        <div role="status" data-testid="base-prices-notice">
          <InlineAlert tone="success">{notice}</InlineAlert>
        </div>
      )}
      {pageError && (
        <div role="alert" data-testid="base-prices-error">
          <InlineAlert tone="danger">{pageError}</InlineAlert>
        </div>
      )}
      {!canEditAnything && (
        <InlineAlert tone="info" testId="base-prices-readonly-note">
          {t(
            'Read-only pricing view. Base price edits require pricing.base.write; floor price edits require pricing.floor.write. The server re-checks permissions on every write.',
            '当前为只读价格视图。修改基础价需要 pricing.base.write；修改底价需要 pricing.floor.write。服务端会在每次写入时再次校验权限。'
          )}
        </InlineAlert>
      )}
      <InlineAlert tone="info" testId="base-prices-engine-note">
        {t(
          'P15 engine rules: base price is the default price; automatic tier/promotion prices below the floor are blocked and orders fall back to the base price (blockedPolicy=true) rather than selling below the floor. A manual price below the floor needs a BELOW_FLOOR approval from the highest administrator (pricing.exception.approve + step-up), or a scoped, time-limited exception. Changing a base price or floor never rewrites historical orders, plan snapshots or confirmed deals; confirmation re-validates the current floor and exceptions.',
          'P15 引擎规则：基础价为默认价格；自动等级/促销价低于底价时会被阻断，订单回退基础价（blockedPolicy=true）而不会低于底价成交。人工低于底价需最高管理员的 BELOW_FLOOR 审批（pricing.exception.approve + 再次验证），或限定范围与期限的低价例外。修改基础价/底价不会改写历史订单、方案快照或已确认成交；确认时会重新校验当前底价与例外。'
        )}
      </InlineAlert>

      <SectionCard
        title={t('SKU price list', 'SKU 价格列表')}
        description={t(
          'Prices are whole USD cents. A floor price is the lowest unit price allowed at confirmation; "Not set" means only the base price and engine rules apply. Floor changes require step-up and are notified to the highest administrator.',
          '价格以整数美分保存。底价是确认时允许的最低单价；“未设置”表示仅按基础价与引擎规则校验。修改底价需再次验证并通知最高管理员。'
        )}
        testId="base-prices-card"
      >
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <label className="flex min-h-[40px] flex-1 items-center gap-2 rounded-xl border border-slate-300 px-3 text-xs focus-within:ring-2 focus-within:ring-[#ff681e] sm:max-w-md">
            <Search className="h-4 w-4 text-slate-400" aria-hidden="true" />
            <input
              value={search}
              onChange={event => setSearch(event.target.value)}
              placeholder={t('Search product, SKU, colour or brand', '搜索产品、SKU、颜色或品牌')}
              aria-label={t('Search product, SKU, colour or brand', '搜索产品、SKU、颜色或品牌')}
              className="min-w-0 flex-1 bg-transparent outline-none"
              data-testid="base-prices-search"
            />
          </label>
          <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-600" data-testid="base-prices-stats">
            <StatusBadge tone="neutral" label={t(`${stats.total} SKU`, `${stats.total} 个 SKU`)} language={language} />
            <StatusBadge tone="success" label={t(`${stats.withFloor} with floor`, `${stats.withFloor} 个已设底价`)} language={language} />
            <StatusBadge tone="warning" label={t(`${stats.withoutFloor} without floor`, `${stats.withoutFloor} 个未设底价`)} language={language} />
          </div>
        </div>

        {loading ? (
          <LoadingState label={t('Loading SKUs and prices…', '正在加载 SKU 与价格…')} />
        ) : loadError ? (
          <ErrorState
            message={loadError}
            onRetry={() => void load()}
            retryLabel={t('Retry', '重试')}
            testId="base-prices-load-error"
          />
        ) : (
          <DataTable
            columns={columns}
            rows={rows}
            rowKey={row => row.sku.id}
            caption={t('SKU base and floor prices', 'SKU 基础价与底价')}
            rowTestId={row => `base-price-row-${row.sku.skuCode}`}
            mobile="cards"
            renderMobileCard={row => (
              <div className="rounded-xl border border-[var(--line)] bg-white p-3 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[11px] font-bold">{row.product.productCode}</span>
                  <span className="font-mono text-[10px] text-[var(--muted)]">{row.sku.skuCode}</span>
                  <span className="ml-auto">
                    <StatusBadge kind="sku" value={row.sku.sellableStatus} language={language} />
                  </span>
                </div>
                <div className="mt-1 text-[11px] text-slate-600">
                  {row.sku.colorNameEn} · {row.product.titleEn}
                </div>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <div className="rounded-lg bg-slate-50 px-2 py-1.5">
                    <div className="text-[10px] text-slate-500">{t('Base price', '基础价')}</div>
                    <div className="font-mono font-bold">{usd(row.sku.basePriceCents)}</div>
                  </div>
                  <div className="rounded-lg bg-slate-50 px-2 py-1.5">
                    <div className="text-[10px] text-slate-500">{t('Floor price', '底价')}</div>
                    <div className="font-mono font-bold">
                      {row.sku.floorPriceCents === null || row.sku.floorPriceCents === undefined
                        ? t('Not set', '未设置')
                        : usd(row.sku.floorPriceCents)}
                    </div>
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {(canBaseWrite || canFloorWrite) && (
                    <button
                      type="button"
                      onClick={() => openEdit(row)}
                      data-testid={`base-price-edit-mobile-${row.sku.skuCode}`}
                      className="min-h-[38px] rounded-lg border border-slate-300 px-2.5 text-[11px] font-bold"
                    >
                      {t('Edit price', '改价')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void openHistory(row)}
                    data-testid={`base-price-history-mobile-${row.sku.skuCode}`}
                    className="min-h-[38px] rounded-lg border border-slate-300 px-2.5 text-[11px] font-semibold"
                  >
                    {t('History', '历史')}
                  </button>
                </div>
              </div>
            )}
            empty={
              <div className="py-6 text-center text-xs text-[var(--muted)]">
                {search.trim()
                  ? t('No products match this search.', '没有匹配的产品。')
                  : t('No products or SKUs yet. Create them in the product workbench first.', '暂无产品或 SKU，请先在产品工作台创建。')}
              </div>
            }
            testId="base-prices-table"
          />
        )}
      </SectionCard>

      {/* Edit dialog: base price + floor price (step-up) */}
      <ModalShell
        open={!!editRow}
        onClose={closeEdit}
        labelledBy="base-price-edit-title"
        testId="base-price-edit-dialog"
        panelClassName="relative z-10 max-h-[92dvh] w-full overflow-y-auto rounded-t-2xl bg-white p-5 shadow-2xl outline-none sm:max-w-xl sm:rounded-2xl"
      >
        {editRow && (
          <>
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 id="base-price-edit-title" className="text-base font-extrabold">
                  {t('Edit SKU price', '修改 SKU 价格')}
                </h2>
                <div className="mt-0.5 font-mono text-[11px] text-[var(--muted)]">
                  {editRow.product.productCode} · {editRow.sku.skuCode} · {editRow.product.titleEn} ·{' '}
                  {editRow.sku.colorNameEn}
                </div>
              </div>
              <button
                type="button"
                onClick={closeEdit}
                disabled={baseBusy || floorBusy}
                data-testid="base-price-edit-close"
                className="min-h-[36px] rounded-lg border border-slate-300 px-3 text-[11px] font-bold disabled:opacity-50"
              >
                {t('Close', '关闭')}
              </button>
            </div>

            {dialogNotice && (
              <div className="mt-3" role="status" data-testid="price-edit-notice">
                <InlineAlert tone="success">{dialogNotice}</InlineAlert>
              </div>
            )}
            {dialogError && (
              <div className="mt-3" role="alert" data-testid="price-edit-error">
                <InlineAlert tone="danger">{dialogError}</InlineAlert>
              </div>
            )}

            <div className="mt-4 rounded-xl border border-slate-200 bg-white p-3">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-xs font-extrabold text-slate-800">{t('Base wholesale price', '基础批发价')}</h3>
                <StatusBadge
                  tone={canBaseWrite ? 'success' : 'neutral'}
                  label={canBaseWrite ? t('pricing.base.write', 'pricing.base.write') : t('Read-only', '只读')}
                  language={language}
                />
              </div>
              <p className="mt-1 text-[10px] leading-relaxed text-slate-500">
                {t(
                  'Base price is the starting point for tier discounts and promotions. It cannot be lowered below the current floor (the server rejects it with floor_exceeds_base_price). Historical deals, snapshots and approvals are not rewritten.',
                  '基础价是等级折扣与促销的计算起点。不能低于当前底价（服务端会以 floor_exceeds_base_price 拒绝）。历史成交、快照与已触发审批不会被改写。'
                )}
              </p>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <label className="text-[11px] font-bold text-slate-700">
                  {t('Base price (USD)', '基础价（USD）')}
                  <input
                    value={baseInput}
                    onChange={event => setBaseInput(event.target.value)}
                    inputMode="decimal"
                    disabled={!canBaseWrite || baseBusy}
                    className="fo-input mt-1 font-mono"
                    data-testid="base-price-input"
                    aria-label={t('Base price in USD', '基础价（USD）')}
                  />
                </label>
                <label className="text-[11px] font-bold text-slate-700">
                  {t('Reason (optional)', '原因（选填）')}
                  <input
                    value={baseReason}
                    onChange={event => setBaseReason(event.target.value)}
                    maxLength={500}
                    disabled={!canBaseWrite || baseBusy}
                    placeholder={t('e.g. Supplier cost update', '例如：供应商成本调整')}
                    className="fo-input mt-1"
                    data-testid="base-price-reason"
                  />
                </label>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void saveBase()}
                  disabled={!canBaseWrite || baseBusy}
                  data-testid="base-price-save"
                  className="fo-btn-primary min-h-[38px] rounded-[10px] px-4 text-xs font-bold disabled:opacity-50"
                >
                  {baseBusy ? t('Saving…', '保存中…') : t('Save base price', '保存基础价')}
                </button>
                {!canBaseWrite && (
                  <span className="text-[10px] font-semibold text-amber-800">
                    {t('Requires pricing.base.write.', '需要 pricing.base.write 权限。')}
                  </span>
                )}
              </div>
            </div>

            <div className="mt-3 rounded-xl border border-orange-200 bg-orange-50/40 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-xs font-extrabold text-slate-800">{t('Floor price (lowest allowed unit price)', '底价（最低成交单价）')}</h3>
                <StatusBadge
                  tone={canFloorWrite ? 'success' : 'neutral'}
                  label={
                    canFloorWrite
                      ? t('pricing.floor.write + step-up', 'pricing.floor.write + 再次验证')
                      : t('Read-only', '只读')
                  }
                  language={language}
                />
              </div>
              <p className="mt-1 text-[10px] leading-relaxed text-slate-600">
                {t(
                  'Saving a floor price requires re-authentication (step-up). The change is written to audit and appended history, and a mandatory notification is sent to the highest administrator. It never rewrites historical deals or pending approvals.',
                  '保存底价需要再次验证身份（step-up）。变更会写入审计与只追加历史，并向最高管理员发送必达通知。不会改写历史成交或已触发审批。'
                )}
              </p>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <label className="text-[11px] font-bold text-slate-700">
                  {t('Floor price (USD)', '底价（USD）')}
                  <input
                    value={floorInput}
                    onChange={event => setFloorInput(event.target.value)}
                    inputMode="decimal"
                    disabled={!canFloorWrite || floorBusy || clearFloor}
                    placeholder={clearFloor ? t('Will be cleared', '将被清除') : '0.00'}
                    className="fo-input mt-1 font-mono"
                    data-testid="floor-price-input"
                    aria-label={t('Floor price in USD', '底价（USD）')}
                  />
                </label>
                <label className="text-[11px] font-bold text-slate-700">
                  {t('Reason (required)', '原因（必填）')}
                  <input
                    value={floorReason}
                    onChange={event => setFloorReason(event.target.value)}
                    maxLength={500}
                    disabled={!canFloorWrite || floorBusy}
                    placeholder={t('e.g. Cost floor approved by owner', '例如：业主批准的成本底价')}
                    className="fo-input mt-1"
                    data-testid="floor-price-reason"
                  />
                </label>
              </div>
              <label className="mt-2 flex items-center gap-2 text-[11px] font-semibold text-slate-700">
                <input
                  type="checkbox"
                  checked={clearFloor}
                  disabled={!canFloorWrite || floorBusy}
                  onChange={event => setClearFloor(event.target.checked)}
                  data-testid="floor-price-clear"
                />
                {t('Clear floor price (no minimum price configured)', '清除底价（不设置最低成交价）')}
              </label>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void saveFloor()}
                  disabled={!canFloorWrite || floorBusy}
                  data-testid="floor-price-save"
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[10px] bg-[var(--ink)] px-4 text-xs font-bold text-white disabled:opacity-50"
                >
                  {floorBusy ? t('Verifying…', '验证中…') : t('Save floor price (step-up)', '保存底价（需再次验证）')}
                </button>
                {!canFloorWrite && (
                  <span className="text-[10px] font-semibold text-amber-800">
                    {t('Requires pricing.floor.write; the server also checks the step-up token.', '需要 pricing.floor.write 权限；服务端还会校验 step-up token。')}
                  </span>
                )}
              </div>
            </div>

            <p className="mt-3 text-[10px] leading-relaxed text-slate-500">
              {t(
                'Current base price',
                '当前基础价'
              )}{' '}
              <strong className="font-mono">{usd(editRow.sku.basePriceCents)}</strong> ·{' '}
              {t('Current floor price', '当前底价')}{' '}
              <strong className="font-mono">
                {editRow.sku.floorPriceCents === null || editRow.sku.floorPriceCents === undefined
                  ? t('Not set', '未设置')
                  : usd(editRow.sku.floorPriceCents)}
              </strong>
              . {t('Base price changes may make the existing floor invalid; the server rejects any base price below the floor.', '基础价下调后若低于现有底价，服务端会拒绝；请先调整底价。')}
            </p>
          </>
        )}
      </ModalShell>

      {/* History dialog */}
      <ModalShell
        open={!!historySkuId}
        onClose={() => setHistorySkuId(null)}
        labelledBy="price-history-title"
        testId="price-history-dialog"
        panelClassName="relative z-10 max-h-[90dvh] w-full overflow-y-auto rounded-t-2xl bg-white p-5 shadow-2xl outline-none sm:max-w-2xl sm:rounded-2xl"
      >
        <div className="mb-3 flex items-start justify-between gap-2">
          <div>
            <h2 id="price-history-title" className="text-base font-extrabold">
              {t('Price history', '价格历史')}
            </h2>
            <div className="mt-0.5 font-mono text-[11px] text-[var(--muted)]">
              {historyRow
                ? `${historyRow.product.productCode} · ${historyRow.sku.skuCode}`
                : historySkuId}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setHistorySkuId(null)}
            data-testid="price-history-close"
            className="min-h-[36px] rounded-lg border border-slate-300 px-3 text-[11px] font-bold"
          >
            {t('Close', '关闭')}
          </button>
        </div>
        <p className="mb-2 text-[10px] leading-relaxed text-slate-500">
          {t(
            `Append-only history: base price and floor price changes with old → new value, actor, reason, source and step-up reference. Floor changes notify the highest administrator.`,
            '只追加历史：基础价与底价修改的旧→新值、操作者、原因、来源与再次验证记录。底价修改会通知最高管理员。'
          )}
        </p>
        {historyLoading ? (
          <LoadingState label={t('Loading price history…', '正在加载价格历史…')} />
        ) : historyError ? (
          <ErrorState
            message={historyError}
            onRetry={() => historyRow && void openHistory(historyRow)}
            retryLabel={t('Retry', '重试')}
            testId="price-history-error"
          />
        ) : (
          <HistoryTimeline
            items={historyItems}
            empty={
              <div className="rounded-xl border border-dashed border-slate-200 py-6 text-center text-[11px] text-slate-500">
                {t('No price changes recorded yet.', '尚无价格修改记录。')}
              </div>
            }
            testId="price-history-timeline"
          />
        )}
      </ModalShell>
    </div>
  );
};

/** Re-export for tests/consumers that need the USD formatter. */
export { usd };
export { formatEnglishDateTime };
