import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { History, Pencil, Plus, Power, RefreshCw, Search } from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import type { AdminProductDto, AdminSkuDto } from '../../typesV1Admin';
import type { PromotionDto, PromotionInput, PromotionOverlap } from '../../typesV1Pricing';
import { listAdminProductsV1 } from '../../api/v1Admin';
import {
  createPromotion,
  listPromotions,
  setPromotionStatus,
  updatePromotion,
} from '../../api/v1Pricing';
import {
  ConfirmDialog,
  DataTable,
  ErrorState,
  InlineAlert,
  LoadingState,
  ModalShell,
  PageHeader,
  SectionCard,
  StatusBadge,
  describeUiError,
  type DataTableColumn,
} from '../../components/v1';
import { bpToPercent, formatUtc, isoToUtcInput, parseUsdToCents, percentToBp, PolicyHistoryDialog, usd, utcInputToIso } from './shared';

export interface PromotionsViewProps {
  /** promotions.manage: list + create/edit/activate/deactivate promotions. */
  canManage?: boolean;
}

interface PromotionFormState {
  name: string;
  note: string;
  discountType: 'FIXED_UNIT_PRICE' | 'PERCENTAGE';
  value: string;
  startsAt: string;
  endsAt: string;
  tierStackable: boolean;
  status: 'DRAFT' | 'ACTIVE';
  skuIds: string[];
}

function emptyForm(): PromotionFormState {
  const now = new Date();
  const start = new Date(now.getTime() + 60 * 60 * 1000);
  const end = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  return {
    name: '',
    note: '',
    discountType: 'PERCENTAGE',
    value: '10',
    startsAt: isoToUtcInput(start.toISOString()),
    endsAt: isoToUtcInput(end.toISOString()),
    tierStackable: false,
    status: 'DRAFT',
    skuIds: [],
  };
}

type Phase = 'draft' | 'upcoming' | 'active' | 'expired' | 'disabled';

function promotionPhase(promo: PromotionDto, nowMs: number): Phase {
  if (promo.status === 'DISABLED') return 'disabled';
  if (promo.status === 'DRAFT') return 'draft';
  const start = new Date(promo.startsAt).getTime();
  const end = new Date(promo.endsAt).getTime();
  if (nowMs < start) return 'upcoming';
  if (nowMs >= end) return 'expired';
  return 'active';
}

/**
 * P14 limited-time promotions: fixed unit price or percentage off, explicit
 * SKU scope, UTC windows, optional tier stacking (default off), non-overlap for
 * active promotions, and policy/base-price checks enforced by the server.
 * Expired promotions are never revived automatically; historical submitted
 * reference prices are preserved.
 */
export const PromotionsView: React.FC<PromotionsViewProps> = ({ canManage = false }) => {
  const { t, language } = useInternalLanguage();
  const [promotions, setPromotions] = useState<PromotionDto[]>([]);
  const [products, setProducts] = useState<AdminProductDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [pageError, setPageError] = useState('');

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<PromotionDto | null>(null);
  const [form, setForm] = useState<PromotionFormState>(emptyForm);
  const [formError, setFormError] = useState('');
  const [overlaps, setOverlaps] = useState<PromotionOverlap[]>([]);
  const [formBusy, setFormBusy] = useState(false);
  const [skuSearch, setSkuSearch] = useState('');

  const [deactivateTarget, setDeactivateTarget] = useState<PromotionDto | null>(null);
  const [deactivateReason, setDeactivateReason] = useState('');
  const [deactivateError, setDeactivateError] = useState('');
  const [deactivateBusy, setDeactivateBusy] = useState(false);
  const [statusBusyId, setStatusBusyId] = useState<string | null>(null);
  const [historyTarget, setHistoryTarget] = useState<PromotionDto | null>(null);

  const load = useCallback(async () => {
    if (!canManage) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError('');
    try {
      const [rows, productRows] = await Promise.all([
        listPromotions(),
        listAdminProductsV1().catch(() => [] as AdminProductDto[]),
      ]);
      setPromotions(rows ?? []);
      setProducts(productRows ?? []);
    } catch (err) {
      setLoadError(describeUiError(err, language).message);
    } finally {
      setLoading(false);
    }
  }, [canManage, language]);

  useEffect(() => {
    void load();
  }, [load]);

  const skuCatalog = useMemo(
    () =>
      products.flatMap(product =>
        product.skus.map(sku => ({ product, sku }))
      ) as Array<{ product: AdminProductDto; sku: AdminSkuDto }>,
    [products]
  );

  const skuCodeById = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of skuCatalog) map.set(entry.sku.id, entry.sku.skuCode);
    return map;
  }, [skuCatalog]);

  const filteredSkus = useMemo(() => {
    const needle = skuSearch.trim().toLowerCase();
    if (!needle) return skuCatalog;
    return skuCatalog.filter(({ product, sku }) =>
      `${product.productCode} ${product.titleEn} ${sku.skuCode} ${sku.colorNameEn} ${sku.colorName}`
        .toLowerCase()
        .includes(needle)
    );
  }, [skuCatalog, skuSearch]);

  const openCreate = () => {
    setEditing(null);
    setForm(emptyForm());
    setFormError('');
    setOverlaps([]);
    setSkuSearch('');
    setFormOpen(true);
  };

  const openEdit = (promo: PromotionDto) => {
    setEditing(promo);
    setForm({
      name: promo.name,
      note: promo.note ?? '',
      discountType: promo.discountType,
      value:
        promo.discountType === 'FIXED_UNIT_PRICE'
          ? ((promo.fixedUnitPriceCents ?? 0) / 100).toFixed(2)
          : bpToPercent(promo.discountBp),
      startsAt: isoToUtcInput(promo.startsAt),
      endsAt: isoToUtcInput(promo.endsAt),
      tierStackable: promo.tierStackable,
      status: promo.status === 'ACTIVE' ? 'ACTIVE' : 'DRAFT',
      skuIds: [...promo.skuIds],
    });
    setFormError('');
    setOverlaps([]);
    setSkuSearch('');
    setFormOpen(true);
  };

  const closeForm = () => {
    if (formBusy) return;
    setFormOpen(false);
    setEditing(null);
    setFormError('');
    setOverlaps([]);
  };

  const toggleSku = (skuId: string) => {
    setForm(current => ({
      ...current,
      skuIds: current.skuIds.includes(skuId)
        ? current.skuIds.filter(id => id !== skuId)
        : [...current.skuIds, skuId],
    }));
  };

  const submitForm = async () => {
    if (!canManage || formBusy) return;
    setFormError('');
    setOverlaps([]);
    const name = form.name.trim();
    if (!name) {
      setFormError(t('Enter a promotion name.', '请填写促销名称。'));
      return;
    }
    if (!form.startsAt || !form.endsAt) {
      setFormError(t('Enter both the start and end time (UTC).', '请填写开始与结束时间（UTC）。'));
      return;
    }
    const startsAt = utcInputToIso(form.startsAt);
    const endsAt = utcInputToIso(form.endsAt);
    if (!startsAt || !endsAt) {
      setFormError(t('Enter valid UTC date-times (YYYY-MM-DD HH:mm).', '请输入合法的 UTC 日期时间（YYYY-MM-DD HH:mm）。'));
      return;
    }
    if (startsAt >= endsAt) {
      setFormError(t('The start time must be strictly earlier than the end time.', '开始时间必须早于结束时间。'));
      return;
    }
    if (!form.skuIds.length) {
      setFormError(t('Select at least one SKU; promotions never apply globally.', '请至少选择一个 SKU；促销不能全局生效。'));
      return;
    }
    let fixedUnitPriceCents: number | null = null;
    let discountBp: number | null = null;
    if (form.discountType === 'FIXED_UNIT_PRICE') {
      fixedUnitPriceCents = parseUsdToCents(form.value);
      if (fixedUnitPriceCents === null) {
        setFormError(t('Enter a positive fixed unit price (USD, max two decimals).', '请输入大于 0 的固定单价（USD，最多两位小数）。'));
        return;
      }
    } else {
      discountBp = percentToBp(form.value);
      if (discountBp === null || discountBp < 1) {
        setFormError(t('Enter a discount percentage above 0 and at most 100.', '请输入大于 0 且不超过 100 的折扣百分比。'));
        return;
      }
    }
    const payload: PromotionInput = {
      name,
      note: form.note.trim(),
      discountType: form.discountType,
      fixedUnitPriceCents,
      discountBp,
      startsAt,
      endsAt,
      timezone: 'UTC',
      tierStackable: form.tierStackable,
      skuIds: form.skuIds,
    };
    setFormBusy(true);
    try {
      if (editing) {
        await updatePromotion(editing.id, payload);
        setNotice(
          t(
            `Promotion "${name}" updated. Changes only affect future pricing; historical submitted reference prices are preserved.`,
            `促销“${name}”已更新。变更仅影响未来定价；历史已提交参考价保留。`
          )
        );
      } else {
        await createPromotion({ ...payload, status: form.status });
        setNotice(
          t(
            `Promotion "${name}" created as ${form.status === 'ACTIVE' ? 'ACTIVE' : 'DRAFT'}.`,
            `促销“${name}”已创建（${form.status === 'ACTIVE' ? '生效' : '草稿'}）。`
          )
        );
      }
      setFormOpen(false);
      setEditing(null);
      await load();
    } catch (err) {
      const ui = describeUiError(err, language);
      const rawOverlaps = Array.isArray(ui.details.overlaps) ? ui.details.overlaps : [];
      setOverlaps(rawOverlaps as PromotionOverlap[]);
      setFormError(ui.message);
    } finally {
      setFormBusy(false);
    }
  };

  const activate = async (promo: PromotionDto) => {
    if (!canManage || statusBusyId) return;
    setPageError('');
    setNotice('');
    setStatusBusyId(promo.id);
    try {
      await setPromotionStatus(promo.id, { status: 'ACTIVE' });
      setNotice(t(`Promotion "${promo.name}" activated.`, `促销“${promo.name}”已激活。`));
      await load();
    } catch (err) {
      const ui = describeUiError(err, language);
      const rawOverlaps = Array.isArray(ui.details.overlaps) ? ui.details.overlaps : [];
      const skuText = rawOverlaps
        .map(item => skuCodeById.get(String((item as PromotionOverlap).skuId ?? '')) ?? String((item as PromotionOverlap).skuId ?? ''))
        .filter(Boolean)
        .join(', ');
      setPageError(
        skuText && ui.code === 'promotion_overlap'
          ? `${ui.message} (${skuText})`
          : ui.message
      );
    } finally {
      setStatusBusyId(null);
    }
  };

  const submitDeactivate = async () => {
    if (!deactivateTarget || deactivateBusy) return;
    setDeactivateError('');
    setDeactivateBusy(true);
    try {
      await setPromotionStatus(deactivateTarget.id, {
        status: 'DISABLED',
        reason: deactivateReason.trim() || undefined,
      });
      setNotice(
        t(
          `Promotion "${deactivateTarget.name}" deactivated. Existing submitted reference prices are preserved; a DISABLED promotion can only be reactivated to ACTIVE.`,
          `促销“${deactivateTarget.name}”已停用。已提交的参考价保留；停用后的促销只能重新激活为生效。`
        )
      );
      setDeactivateTarget(null);
      setDeactivateReason('');
      await load();
    } catch (err) {
      setDeactivateError(describeUiError(err, language).message);
    } finally {
      setDeactivateBusy(false);
    }
  };

  if (!canManage) {
    return (
      <div className="space-y-4" data-testid="promotions-view">
        <PageHeader
          title={t('Limited-time promotions', '限时促销')}
          description={t('Configure fixed-price or percentage promotions with explicit SKU scope and UTC windows.', '配置固定单价或折扣比例的限时促销，限定 SKU 范围与 UTC 时间窗口。')}
          testId="promotions-header"
        />
        <div data-testid="promotions-gate" className="rounded-2xl border border-slate-200 bg-white p-5 text-xs text-slate-700 shadow-[var(--shadow)]">
          <StatusBadge tone="warning" label={t('promotions.manage required', '需要 promotions.manage 权限')} language={language} />
          <p className="mt-2 leading-relaxed">
            {t(
              'Viewing and managing promotions requires the promotions.manage permission. Customers only see the resulting effective prices, never internal promotion rules.',
              '查看与配置促销需要 promotions.manage 权限。客户只会看到生效价格，不会看到内部促销规则。'
            )}
          </p>
          <code className="mt-1.5 inline-block rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
            promotions.manage
          </code>
        </div>
      </div>
    );
  }

  const nowMs = Date.now();
  const columns: DataTableColumn<PromotionDto>[] = [
    {
      key: 'name',
      header: t('Promotion', '促销'),
      render: promo => (
        <div className="min-w-0">
          <div className="text-[12px] font-bold">{promo.name}</div>
          {promo.note && <div className="break-words text-[10px] text-[var(--muted)]">{promo.note}</div>}
          <div className="mt-0.5 text-[10px] text-[var(--muted)]">
            {t('Scope', '范围')}: {promo.skuIds.length} {t('SKU(s)', '个 SKU')}
            {promo.skuIds.length <= 3
              ? ` · ${promo.skuIds.map(id => skuCodeById.get(id) ?? id.slice(0, 8)).join(', ')}`
              : ''}
          </div>
        </div>
      ),
    },
    {
      key: 'value',
      header: t('Discount', '优惠'),
      render: promo =>
        promo.discountType === 'FIXED_UNIT_PRICE' ? (
          <div>
            <div className="font-mono text-[12px] font-bold">{usd(promo.fixedUnitPriceCents)}</div>
            <div className="text-[10px] text-[var(--muted)]">{t('Fixed unit price', '固定单价')}</div>
          </div>
        ) : (
          <div>
            <div className="font-mono text-[12px] font-bold">{bpToPercent(promo.discountBp)}%</div>
            <div className="text-[10px] text-[var(--muted)]">{t('Percentage off', '折扣比例')}</div>
          </div>
        ),
    },
    {
      key: 'window',
      header: t('Window (UTC)', '时间窗口（UTC）'),
      hideOnMobile: true,
      render: promo => (
        <div className="text-[10px] leading-relaxed">
          <div>{formatUtc(promo.startsAt)}</div>
          <div>→ {formatUtc(promo.endsAt)}</div>
        </div>
      ),
    },
    {
      key: 'phase',
      header: t('Status', '状态'),
      render: promo => {
        const phase = promotionPhase(promo, nowMs);
        const map: Record<Phase, { tone: 'neutral' | 'info' | 'success' | 'warning' | 'orange'; en: string; zh: string }> = {
          draft: { tone: 'neutral', en: 'Draft', zh: '草稿' },
          upcoming: { tone: 'info', en: 'Upcoming', zh: '未开始' },
          active: { tone: 'success', en: 'Active', zh: '进行中' },
          expired: { tone: 'neutral', en: 'Expired', zh: '已过期' },
          disabled: { tone: 'orange', en: 'Disabled', zh: '已停用' },
        };
        const info = map[phase];
        return (
          <div className="flex flex-col items-start gap-1">
            <StatusBadge
              tone={info.tone}
              label={language === 'zh' ? info.zh : info.en}
              language={language}
              testId={`promotion-phase-${promo.id}`}
            />
            <span className="text-[9px] text-[var(--muted)]">
              {promo.tierStackable ? t('Stacks with tier', '可与等级叠加') : t('No tier stacking', '不与等级叠加')}
            </span>
          </div>
        );
      },
    },
    {
      key: 'actions',
      header: t('Actions', '操作'),
      render: promo => (
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => openEdit(promo)}
            data-testid={`promotion-edit-${promo.id}`}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 text-[10px] font-bold"
          >
            <Pencil className="h-3 w-3" aria-hidden="true" />
            {t('Edit', '编辑')}
          </button>
          {(promo.status === 'DRAFT' || promo.status === 'DISABLED') && (
            <button
              type="button"
              onClick={() => void activate(promo)}
              disabled={statusBusyId === promo.id}
              data-testid={`promotion-activate-${promo.id}`}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 text-[10px] font-bold text-emerald-800 disabled:opacity-50"
            >
              <Power className="h-3 w-3" aria-hidden="true" />
              {statusBusyId === promo.id ? t('Activating…', '激活中…') : t('Activate', '激活')}
            </button>
          )}
          {promo.status === 'ACTIVE' && (
            <button
              type="button"
              onClick={() => {
                setDeactivateTarget(promo);
                setDeactivateReason('');
                setDeactivateError('');
              }}
              data-testid={`promotion-deactivate-${promo.id}`}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 text-[10px] font-bold text-rose-700"
            >
              <Power className="h-3 w-3" aria-hidden="true" />
              {t('Deactivate', '停用')}
            </button>
          )}
          <button
            type="button"
            onClick={() => setHistoryTarget(promo)}
            data-testid={`promotion-history-${promo.id}`}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 text-[10px] font-semibold"
          >
            <History className="h-3 w-3" aria-hidden="true" />
            {t('History', '历史')}
          </button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4" data-testid="promotions-view">
      <PageHeader
        title={t('Limited-time promotions', '限时促销')}
        eyebrow={t('Pricing', '定价')}
        description={t(
          'Create fixed-unit-price or percentage promotions scoped to explicit SKUs with UTC windows. Active promotions for the same SKU must not overlap; fixed prices cannot exceed the base price; discounts above the policy ceiling are rejected. Promotions never stack with tier discounts unless explicitly allowed, and never rewrite historical deals, snapshots or submitted reference prices.',
          '创建固定单价或折扣比例的限时促销，必须限定具体 SKU 与 UTC 时间窗口。同一 SKU 的生效促销不得重叠；固定价不能高于基础价；超过策略上限的折扣会被拒绝。促销默认不与等级折扣叠加（除非显式允许），且不会改写历史成交、快照或已提交参考价。'
        )}
        meta={
          <>
            <StatusBadge tone="success" label={t('promotions.manage granted', '已授予 promotions.manage')} language={language} />
            <StatusBadge tone="info" label={t('Default: no tier stacking', '默认不与等级叠加')} language={language} />
            <span>{t('Times are entered and displayed in UTC; the backend stores the window as [start, end).', '时间按 UTC 输入与展示；后端按 [开始, 结束) 存储窗口。')}</span>
          </>
        }
        actions={
          <>
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              data-testid="promotions-refresh"
              className="fo-btn inline-flex min-h-[40px] items-center gap-1.5"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              {t('Refresh', '刷新')}
            </button>
            <button
              type="button"
              onClick={openCreate}
              data-testid="promotion-new"
              className="fo-btn-primary inline-flex min-h-[40px] items-center gap-1.5 rounded-[10px] px-4 text-xs font-bold"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t('New promotion', '新建促销')}
            </button>
          </>
        }
        testId="promotions-header"
      />

      {notice && (
        <div role="status" data-testid="promotions-notice">
          <InlineAlert tone="success">{notice}</InlineAlert>
        </div>
      )}
      {pageError && (
        <div role="alert" data-testid="promotions-error">
          <InlineAlert tone="danger">{pageError}</InlineAlert>
        </div>
      )}

      <InlineAlert tone="info" testId="promotions-policy-note">
        {t(
          'Policy ceilings (discount limits), base-price checks and overlap checks are enforced by the server on create/edit/activate. Adjacent windows [t0, t1) and [t1, t2) do not overlap. Expired promotions are not revived automatically; a DISABLED promotion can only be reactivated to ACTIVE. Expired submitted reference prices are preserved and revalidated at confirmation.',
          '折扣上限、基础价与重叠校验均由服务端在创建/编辑/激活时执行。相邻窗口 [t0, t1) 与 [t1, t2) 不视为重叠。过期促销不会自动复活；已停用促销只能重新激活为生效。过期后已提交的参考价保留，并在确认时二次校验。'
        )}
      </InlineAlert>

      <SectionCard title={t('Promotions', '促销列表')} testId="promotions-card">
        {loading ? (
          <LoadingState label={t('Loading promotions…', '正在加载促销…')} />
        ) : loadError ? (
          <ErrorState
            message={loadError}
            onRetry={() => void load()}
            retryLabel={t('Retry', '重试')}
            testId="promotions-load-error"
          />
        ) : (
          <DataTable
            columns={columns}
            rows={promotions}
            rowKey={promo => promo.id}
            caption={t('Limited-time promotions', '限时促销')}
            rowTestId={promo => `promotion-row-${promo.id}`}
            mobile="cards"
            renderMobileCard={promo => (
              <div className="rounded-xl border border-[var(--line)] bg-white p-3 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold">{promo.name}</span>
                  <span className="ml-auto">
                    <StatusBadge
                      tone={promotionPhase(promo, nowMs) === 'active' ? 'success' : promotionPhase(promo, nowMs) === 'disabled' ? 'orange' : 'neutral'}
                      label={promotionPhase(promo, nowMs)}
                      language={language}
                    />
                  </span>
                </div>
                <div className="mt-1 text-[11px] text-slate-600">
                  {promo.discountType === 'FIXED_UNIT_PRICE'
                    ? `${t('Fixed unit price', '固定单价')} ${usd(promo.fixedUnitPriceCents)}`
                    : `${bpToPercent(promo.discountBp)}% ${t('off', '折扣')}`}{' '}
                  · {promo.skuIds.length} {t('SKU(s)', '个 SKU')}
                </div>
                <div className="mt-1 text-[10px] text-slate-500">
                  {formatUtc(promo.startsAt)} → {formatUtc(promo.endsAt)}
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <button type="button" onClick={() => openEdit(promo)} className="min-h-[38px] rounded-lg border border-slate-300 px-2.5 text-[11px] font-bold">
                    {t('Edit', '编辑')}
                  </button>
                  {(promo.status === 'DRAFT' || promo.status === 'DISABLED') && (
                    <button type="button" onClick={() => void activate(promo)} className="min-h-[38px] rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 text-[11px] font-bold text-emerald-800">
                      {t('Activate', '激活')}
                    </button>
                  )}
                  {promo.status === 'ACTIVE' && (
                    <button
                      type="button"
                      onClick={() => {
                        setDeactivateTarget(promo);
                        setDeactivateReason('');
                        setDeactivateError('');
                      }}
                      className="min-h-[38px] rounded-lg border border-rose-200 px-2.5 text-[11px] font-bold text-rose-700"
                    >
                      {t('Deactivate', '停用')}
                    </button>
                  )}
                  <button type="button" onClick={() => setHistoryTarget(promo)} className="min-h-[38px] rounded-lg border border-slate-300 px-2.5 text-[11px] font-semibold">
                    {t('History', '历史')}
                  </button>
                </div>
              </div>
            )}
            empty={
              <div className="py-6 text-center text-xs text-[var(--muted)]">
                {t('No promotions yet. Create the first promotion.', '暂无促销，请创建第一个促销。')}
              </div>
            }
            testId="promotions-table"
          />
        )}
      </SectionCard>

      {/* Create / edit dialog */}
      <ModalShell
        open={formOpen}
        onClose={closeForm}
        labelledBy="promotion-form-title"
        testId="promotion-form-dialog"
        panelClassName="relative z-10 max-h-[94dvh] w-full overflow-y-auto rounded-t-2xl bg-white p-5 shadow-2xl outline-none sm:max-w-2xl sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 id="promotion-form-title" className="text-base font-extrabold">
              {editing ? t('Edit promotion', '编辑促销') : t('New promotion', '新建促销')}
            </h2>
            <p className="mt-0.5 text-[11px] text-[var(--muted)]">
              {t(
                'Active promotions must not overlap for the same SKU. Changes only affect future pricing; historical deals and submitted reference prices are never rewritten.',
                '同一 SKU 的生效促销不得重叠。变更仅影响未来定价；历史成交与已提交参考价不会被改写。'
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={closeForm}
            disabled={formBusy}
            data-testid="promotion-form-close"
            className="min-h-[36px] rounded-lg border border-slate-300 px-3 text-[11px] font-bold disabled:opacity-50"
          >
            {t('Close', '关闭')}
          </button>
        </div>

        <form
          className="mt-3 space-y-3"
          onSubmit={event => {
            event.preventDefault();
            void submitForm();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-[11px] font-bold text-slate-700 sm:col-span-2">
              {t('Name', '名称')} *
              <input
                value={form.name}
                onChange={event => setForm({ ...form, name: event.target.value })}
                maxLength={120}
                className="fo-input mt-1"
                data-testid="promotion-form-name"
              />
            </label>
            <label className="text-[11px] font-bold text-slate-700 sm:col-span-2">
              {t('Internal note (never shown to customers)', '内部备注（不向客户展示）')}
              <input
                value={form.note}
                onChange={event => setForm({ ...form, note: event.target.value })}
                maxLength={1000}
                className="fo-input mt-1"
                data-testid="promotion-form-note"
              />
            </label>
            <fieldset className="sm:col-span-2">
              <legend className="text-[11px] font-bold text-slate-700">{t('Discount type', '优惠类型')} *</legend>
              <div className="mt-1 flex flex-wrap gap-1.5" role="radiogroup" aria-label={t('Discount type', '优惠类型')}>
                {(
                  [
                    ['PERCENTAGE', t('Percentage off', '折扣比例'), '%'],
                    ['FIXED_UNIT_PRICE', t('Fixed unit price', '固定单价'), 'USD'],
                  ] as Array<['PERCENTAGE' | 'FIXED_UNIT_PRICE', string, string]>
                ).map(([value, label, unit]) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={form.discountType === value}
                    onClick={() => setForm({ ...form, discountType: value, value: value === 'PERCENTAGE' ? '10' : '9.90' })}
                    className={`min-h-[36px] rounded-lg border px-3 text-[11px] font-bold ${
                      form.discountType === value
                        ? 'border-[var(--ink)] bg-[var(--ink)] text-white'
                        : 'border-slate-300 bg-white text-slate-700'
                    }`}
                    data-testid={`promotion-form-type-${value}`}
                  >
                    {label} ({unit})
                  </button>
                ))}
              </div>
            </fieldset>
            <label className="text-[11px] font-bold text-slate-700">
              {form.discountType === 'PERCENTAGE' ? t('Discount (%)', '折扣率（%）') : t('Fixed unit price (USD)', '固定单价（USD）')} *
              <input
                value={form.value}
                onChange={event => setForm({ ...form, value: event.target.value })}
                inputMode="decimal"
                className="fo-input mt-1 font-mono"
                data-testid="promotion-form-value"
              />
            </label>
            <label className="flex items-end gap-2 pb-2 text-[11px] font-bold text-slate-700">
              <input
                type="checkbox"
                checked={form.tierStackable}
                onChange={event => setForm({ ...form, tierStackable: event.target.checked })}
                data-testid="promotion-form-stackable"
              />
              {t('Allow stacking with tier discount (default: no stacking)', '允许与等级折扣叠加（默认不叠加）')}
            </label>
            <label className="text-[11px] font-bold text-slate-700">
              {t('Starts at (UTC)', '开始时间（UTC）')} *
              <input
                type="datetime-local"
                value={form.startsAt}
                onChange={event => setForm({ ...form, startsAt: event.target.value })}
                className="fo-input mt-1 font-mono"
                data-testid="promotion-form-starts"
              />
            </label>
            <label className="text-[11px] font-bold text-slate-700">
              {t('Ends at (UTC, exclusive)', '结束时间（UTC，不含）')} *
              <input
                type="datetime-local"
                value={form.endsAt}
                onChange={event => setForm({ ...form, endsAt: event.target.value })}
                className="fo-input mt-1 font-mono"
                data-testid="promotion-form-ends"
              />
            </label>
            {!editing && (
              <label className="text-[11px] font-bold text-slate-700">
                {t('Initial status', '初始状态')}
                <select
                  value={form.status}
                  onChange={event => setForm({ ...form, status: event.target.value as 'DRAFT' | 'ACTIVE' })}
                  className="fo-input mt-1"
                  data-testid="promotion-form-status"
                >
                  <option value="DRAFT">{t('Draft (recommended: review before activating)', '草稿（建议先保存再激活）')}</option>
                  <option value="ACTIVE">{t('Active immediately (validated on save)', '立即生效（保存时校验）')}</option>
                </select>
              </label>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-[#fcfcfb] p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-extrabold text-slate-800">
                {t('SKU scope', 'SKU 范围')} * <span className="font-normal text-slate-500">({form.skuIds.length} {t('selected', '已选')})</span>
              </span>
              <label className="ml-auto flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2 text-[11px]">
                <Search className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                <input
                  value={skuSearch}
                  onChange={event => setSkuSearch(event.target.value)}
                  placeholder={t('Search SKU / product', '搜索 SKU / 产品')}
                  aria-label={t('Search SKU or product', '搜索 SKU 或产品')}
                  className="w-40 bg-transparent outline-none"
                  data-testid="promotion-form-sku-search"
                />
              </label>
              <button
                type="button"
                onClick={() => {
                  const ids = filteredSkus.map(({ sku }) => sku.id).filter(id => !form.skuIds.includes(id));
                  setForm(current => ({ ...current, skuIds: [...current.skuIds, ...ids] }));
                }}
                data-testid="promotion-form-select-all"
                className="min-h-[34px] rounded-lg border border-slate-300 bg-white px-2.5 text-[10px] font-bold"
              >
                {t('Select all shown', '全选当前结果')}
              </button>
              <button
                type="button"
                onClick={() => setForm(current => ({ ...current, skuIds: [] }))}
                disabled={!form.skuIds.length}
                className="min-h-[34px] rounded-lg border border-slate-300 bg-white px-2.5 text-[10px] font-bold disabled:opacity-50"
              >
                {t('Clear', '清空')}
              </button>
            </div>
            {!skuCatalog.length && (
              <p className="mt-2 text-[10px] font-semibold text-amber-800">
                {t(
                  'No SKUs could be loaded (catalog.read is required to list SKUs). A promotion must still reference at least one SKU; ask for catalog.read or create SKUs in the product workbench.',
                  '无法加载 SKU 列表（列出 SKU 需要 catalog.read）；促销仍必须至少引用一个 SKU，请申请 catalog.read 或在产品工作台创建 SKU。'
                )}
              </p>
            )}
            <div className="mt-2 max-h-48 space-y-1 overflow-y-auto" data-testid="promotion-form-sku-list">
              {filteredSkus.map(({ product, sku }) => {
                const checked = form.skuIds.includes(sku.id);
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
                      onChange={() => toggleSku(sku.id)}
                      data-testid={`promotion-form-sku-${sku.skuCode}`}
                    />
                    <span className="font-mono text-[10px] font-bold">{product.productCode}</span>
                    <span className="font-mono text-[10px]">{sku.skuCode}</span>
                    <span className="truncate text-[10px] text-slate-500">{sku.colorNameEn}</span>
                    <span className="ml-auto font-mono text-[10px] text-slate-600">{usd(sku.basePriceCents)}</span>
                  </label>
                );
              })}
              {skuCatalog.length > 0 && !filteredSkus.length && (
                <div className="py-3 text-center text-[10px] text-slate-500">{t('No SKUs match this search.', '没有匹配的 SKU。')}</div>
              )}
            </div>
          </div>

          {overlaps.length > 0 && (
            <div role="alert" data-testid="promotion-form-overlaps" className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
              <div className="font-bold">{t('Overlapping active promotion(s)', '与生效促销重叠')}</div>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {overlaps.map((overlap, index) => (
                  <li key={index}>
                    {t('SKU', 'SKU')} <code className="font-mono">{skuCodeById.get(overlap.skuId) ?? overlap.skuId}</code>:{' '}
                    <code className="font-mono">{overlap.firstPromotionId?.slice(0, 8)}</code> ↔{' '}
                    <code className="font-mono">{overlap.secondPromotionId?.slice(0, 8)}</code>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {formError && (
            <div role="alert" data-testid="promotion-form-error" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              {formError}
            </div>
          )}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button
              type="button"
              onClick={closeForm}
              disabled={formBusy}
              className="min-h-[42px] rounded-[10px] border border-slate-300 bg-white px-4 text-xs font-bold disabled:opacity-50"
            >
              {t('Cancel', '取消')}
            </button>
            <button
              type="submit"
              disabled={formBusy}
              data-testid="promotion-form-submit"
              className="fo-btn-primary inline-flex min-h-[42px] items-center justify-center rounded-[10px] px-4 text-xs font-bold disabled:opacity-50"
            >
              {formBusy ? t('Saving…', '保存中…') : editing ? t('Save changes', '保存修改') : t('Create promotion', '创建促销')}
            </button>
          </div>
        </form>
      </ModalShell>

      <ConfirmDialog
        open={!!deactivateTarget}
        title={t('Deactivate this promotion?', '确认停用该促销？')}
        description={
          deactivateTarget
            ? t(
                `Deactivating "${deactivateTarget.name}" stops it from applying to new pricing immediately. Existing submitted reference prices are preserved; a DISABLED promotion can only be reactivated to ACTIVE.`,
                `停用“${deactivateTarget.name}”后，该促销立即不再应用于新定价。已提交的参考价保留；停用后的促销只能重新激活为生效。`
              )
            : ''
        }
        tone="danger"
        confirmLabel={deactivateBusy ? t('Deactivating…', '停用中…') : t('Deactivate promotion', '停用促销')}
        cancelLabel={t('Keep active', '保持生效')}
        busy={deactivateBusy}
        error={deactivateError}
        onCancel={() => {
          if (deactivateBusy) return;
          setDeactivateTarget(null);
          setDeactivateError('');
        }}
        onConfirm={() => void submitDeactivate()}
        testId="promotion-deactivate-dialog"
        initialFocus="first-field"
      >
        <label className="block text-[11px] font-bold text-slate-700">
          {t('Reason (optional, recorded in audit)', '原因（选填，写入审计）')}
          <textarea
            value={deactivateReason}
            onChange={event => setDeactivateReason(event.target.value)}
            maxLength={500}
            rows={3}
            className="fo-input mt-1 min-h-[72px]"
            data-testid="promotion-deactivate-reason"
            placeholder={t('e.g. Campaign ended early', '例如：活动提前结束')}
          />
        </label>
      </ConfirmDialog>

      <PolicyHistoryDialog
        open={!!historyTarget}
        onClose={() => setHistoryTarget(null)}
        policyType="PROMOTION"
        policyId={historyTarget?.id ?? null}
        title={
          historyTarget
            ? t(`Promotion history — ${historyTarget.name}`, `促销历史 — ${historyTarget.name}`)
            : t('Promotion history', '促销历史')
        }
        testId="promotion-history-dialog"
      />
    </div>
  );
};
