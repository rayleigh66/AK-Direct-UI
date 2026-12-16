import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { History, Pencil, Plus, RefreshCw, ShieldOff } from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import type { TierDto, TierInput } from '../../typesV1Pricing';
import { createTier, deactivateTier, listTiers, updateTier } from '../../api/v1Pricing';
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
import { bpToPercent, parseUsdToCents, percentToBp, PolicyHistoryDialog, usd } from './shared';

export interface TiersViewProps {
  /** pricing.tier.manage: list + create/edit/deactivate tiers (admin/manager with grant). */
  canManage?: boolean;
}

interface TierFormState {
  code: string;
  name: string;
  nameEn: string;
  threshold: string;
  discountPercent: string;
  sortOrder: string;
}

const EMPTY_FORM: TierFormState = {
  code: '',
  name: '',
  nameEn: '',
  threshold: '0',
  discountPercent: '0',
  sortOrder: '',
};

/**
 * P13 customer tier configuration (replaces the read-only preview for
 * authorized managers; the legacy TierPreviewView stays intact for 4B tests).
 *
 * Configuration affects future pricing only. The P13 automatic lifecycle
 * (promotion / retention / no-purchase downgrade) is executed by the finance
 * tier recalculation inside P19 settlement, refund, reversal and offline
 * purchase transactions, using the PRICING/tier_* thresholds configured here;
 * customer-facing progress is read from GET /api/customer/tier. Changing a
 * tier or threshold never rewrites historical orders, plan snapshots or
 * confirmed deals. Deactivating a tier requires choosing an active replacement
 * tier and a reason; affected companies are migrated in one transaction and
 * recorded in history.
 */
export const TiersView: React.FC<TiersViewProps> = ({ canManage = false }) => {
  const { t, language } = useInternalLanguage();
  const [tiers, setTiers] = useState<TierDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [pageError, setPageError] = useState('');

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<TierDto | null>(null);
  const [form, setForm] = useState<TierFormState>(EMPTY_FORM);
  const [formError, setFormError] = useState('');
  const [formBusy, setFormBusy] = useState(false);

  const [deactivateTarget, setDeactivateTarget] = useState<TierDto | null>(null);
  const [replacementId, setReplacementId] = useState('');
  const [deactivateReason, setDeactivateReason] = useState('');
  const [deactivateError, setDeactivateError] = useState('');
  const [deactivateBusy, setDeactivateBusy] = useState(false);

  const [historyTarget, setHistoryTarget] = useState<TierDto | null>(null);

  const load = useCallback(async () => {
    if (!canManage) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError('');
    try {
      const rows = await listTiers();
      setTiers(
        [...(rows ?? [])].sort(
          (a, b) => a.sortOrder - b.sortOrder || a.minPurchaseCents - b.minPurchaseCents
        )
      );
    } catch (err) {
      setLoadError(describeUiError(err, language).message);
    } finally {
      setLoading(false);
    }
  }, [canManage, language]);

  useEffect(() => {
    void load();
  }, [load]);

  const tierName = useCallback(
    (tier: TierDto) => (language === 'zh' ? tier.name : tier.nameEn),
    [language]
  );

  const stats = useMemo(() => {
    const active = tiers.filter(tier => tier.active);
    return {
      total: tiers.length,
      active: active.length,
      customers: tiers.reduce((sum, tier) => sum + (tier.companyCount ?? 0), 0),
    };
  }, [tiers]);

  const activeTiers = useMemo(() => tiers.filter(tier => tier.active), [tiers]);

  const openCreate = () => {
    setEditing(null);
    setForm({ ...EMPTY_FORM, sortOrder: String((tiers[tiers.length - 1]?.sortOrder ?? 0) + 1) });
    setFormError('');
    setFormOpen(true);
  };

  const openEdit = (tier: TierDto) => {
    setEditing(tier);
    setForm({
      code: tier.code,
      name: tier.name,
      nameEn: tier.nameEn,
      threshold: (tier.minPurchaseCents / 100).toFixed(2),
      discountPercent: bpToPercent(tier.discountBp),
      sortOrder: String(tier.sortOrder),
    });
    setFormError('');
    setFormOpen(true);
  };

  const closeForm = () => {
    if (formBusy) return;
    setFormOpen(false);
    setEditing(null);
    setFormError('');
  };

  const submitForm = async () => {
    if (!canManage || formBusy) return;
    setFormError('');
    const code = form.code.trim().toLowerCase();
    const name = form.name.trim();
    const nameEn = form.nameEn.trim();
    const thresholdCents = parseUsdToCents(form.threshold) ?? (form.threshold.trim() === '0' ? 0 : null);
    const discountBp = percentToBp(form.discountPercent);
    let sortOrder: number | undefined;
    if (form.sortOrder.trim() !== '') {
      if (!/^-?\d+$/.test(form.sortOrder.trim())) {
        setFormError(t('Sort order must be a whole number.', '排序必须为整数。'));
        return;
      }
      sortOrder = Number(form.sortOrder.trim());
    }
    if (!name || !nameEn) {
      setFormError(t('Enter both the Chinese and English tier names.', '请填写等级中文名与英文名。'));
      return;
    }
    if (!/^[a-z0-9][a-z0-9_-]{1,39}$/.test(code)) {
      setFormError(
        t(
          'Code must be 2–40 lowercase letters, digits, "-" or "_" and start with a letter/digit.',
          '编码需为 2–40 位小写字母、数字、"-" 或 "_"，且以字母/数字开头。'
        )
      );
      return;
    }
    if (thresholdCents === null) {
      setFormError(t('Enter a non-negative USD threshold with at most two decimals.', '请输入非负 USD 门槛金额（最多两位小数）。'));
      return;
    }
    if (discountBp === null || discountBp < 0) {
      setFormError(t('Enter a discount percentage from 0 to 100 (max two decimals).', '请输入 0–100 的折扣百分比（最多两位小数）。'));
      return;
    }
    if (editing) {
      // The discount policy limit is owned by the server; client only checks shape.
      const payload: TierInput = {
        code,
        name,
        nameEn,
        minPurchaseCents: thresholdCents,
        discountBp,
        ...(sortOrder !== undefined ? { sortOrder } : {}),
      };
      setFormBusy(true);
      try {
        await updateTier(editing.id, payload);
        setFormOpen(false);
        setEditing(null);
        setNotice(t(`Tier "${nameEn}" updated. Changes only affect future pricing; historical deals are unchanged.`, `等级“${nameEn}”已更新。变更仅影响未来定价，历史成交不变。`));
        await load();
      } catch (err) {
        setFormError(describeUiError(err, language).message);
      } finally {
        setFormBusy(false);
      }
      return;
    }
    setFormBusy(true);
    try {
      await createTier({
        code,
        name,
        nameEn,
        minPurchaseCents: thresholdCents,
        discountBp,
        ...(sortOrder !== undefined ? { sortOrder } : {}),
      });
      setFormOpen(false);
      setNotice(
        t(
          `Tier "${nameEn}" created. Automatic promotion, retention and no-purchase downgrade is applied by the P19 settlement/refund/reversal/offline-purchase tier recalculation using the configured thresholds; this configuration only affects future pricing.`,
          `等级“${nameEn}”已创建。自动晋升、保级与无采购降级由 P19 结算/退款/冲正/线下采购的等级重算按已配置阈值执行；当前配置仅影响未来定价。`
        )
      );
      await load();
    } catch (err) {
      setFormError(describeUiError(err, language).message);
    } finally {
      setFormBusy(false);
    }
  };

  const openDeactivate = (tier: TierDto) => {
    setDeactivateTarget(tier);
    setReplacementId('');
    setDeactivateReason('');
    setDeactivateError('');
    setPageError('');
  };

  const submitDeactivate = async () => {
    if (!deactivateTarget || deactivateBusy) return;
    setDeactivateError('');
    if (!replacementId) {
      setDeactivateError(t('Choose an active replacement tier; customers cannot be left without a tier.', '请选择启用中的替代等级；不能使客户失去等级归属。'));
      return;
    }
    if (!deactivateReason.trim()) {
      setDeactivateError(t('Enter a reason for deactivating this tier (recorded in migration history).', '请填写停用该等级的原因（写入迁移历史）。'));
      return;
    }
    setDeactivateBusy(true);
    try {
      const result = await deactivateTier(deactivateTarget.id, {
        replacementTierId: replacementId,
        reason: deactivateReason.trim(),
      });
      setDeactivateTarget(null);
      setNotice(
        t(
          `Tier deactivated. ${result.migration.affectedCompanyCount} customer(s) were migrated to the replacement tier; migration batch ${result.migration.batchId.slice(0, 8)} was recorded. Existing deals keep their historical tier.`,
          `等级已停用。${result.migration.affectedCompanyCount} 个客户已迁移到替代等级；迁移批次 ${result.migration.batchId.slice(0, 8)} 已记录。历史成交保留原等级。`
        )
      );
      await load();
    } catch (err) {
      setDeactivateError(describeUiError(err, language).message);
    } finally {
      setDeactivateBusy(false);
    }
  };

  if (!canManage) {
    return (
      <div className="space-y-4" data-testid="tiers-view">
        <PageHeader
          title={t('Customer tiers & discounts', '客户等级与折扣')}
          description={t(
            'Configure customer tiers, thresholds, discounts and deactivation migration.',
            '配置客户等级、门槛、折扣率与停用迁移。'
          )}
          testId="tiers-header"
        />
        <div data-testid="tiers-gate" className="rounded-2xl border border-slate-200 bg-white p-5 text-xs text-slate-700 shadow-[var(--shadow)]">
          <StatusBadge tone="warning" label={t('pricing.tier.manage required', '需要 pricing.tier.manage 权限')} language={language} />
          <p className="mt-2 leading-relaxed">
            {t(
              'Viewing and managing customer tiers requires the pricing.tier.manage permission. The read-only tier preview remains available under Pricing preview for authorized roles.',
              '查看与配置客户等级需要 pricing.tier.manage 权限；具备只读预览权限的角色仍可使用“客户等级预览”。'
            )}
          </p>
          <code className="mt-1.5 inline-block rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
            pricing.tier.manage
          </code>
        </div>
      </div>
    );
  }

  const columns: DataTableColumn<TierDto>[] = [
    {
      key: 'level',
      header: t('Level', '等级'),
      render: tier => (
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-600">
              {tier.sortOrder}
            </span>
            <span className="text-[12px] font-bold">{tierName(tier)}</span>
          </div>
          <div className="font-mono text-[10px] text-[var(--muted)]">{tier.code}</div>
          {!tier.active && tier.replacedByTierId && (
            <div className="mt-0.5 text-[10px] text-amber-800">
              {t('Replaced by', '替代为')}{' '}
              {tiers.find(item => item.id === tier.replacedByTierId)
                ? tierName(tiers.find(item => item.id === tier.replacedByTierId)!)
                : tier.replacedByTierId.slice(0, 8)}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'threshold',
      header: t('Purchase threshold', '采购额门槛'),
      align: 'right',
      render: tier => <span className="font-mono text-[12px] font-bold">{usd(tier.minPurchaseCents)}</span>,
    },
    {
      key: 'discount',
      header: t('Discount', '折扣率'),
      align: 'right',
      render: tier => (
        <span className="font-mono text-[12px] font-bold" data-testid={`tier-discount-${tier.code}`}>
          {bpToPercent(tier.discountBp)}%
        </span>
      ),
    },
    {
      key: 'customers',
      header: t('Customers', '客户数'),
      align: 'right',
      hideOnMobile: true,
      render: tier => <span className="font-mono text-[11px]">{tier.companyCount ?? 0}</span>,
    },
    {
      key: 'status',
      header: t('Status', '状态'),
      render: tier => (
        <StatusBadge
          tone={tier.active ? 'success' : 'neutral'}
          label={tier.active ? t('Active', '启用') : t('Inactive', '已停用')}
          language={language}
          testId={`tier-status-${tier.code}`}
        />
      ),
    },
    {
      key: 'actions',
      header: t('Actions', '操作'),
      render: tier => (
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => openEdit(tier)}
            data-testid={`tier-edit-${tier.code}`}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 text-[10px] font-bold"
          >
            <Pencil className="h-3 w-3" aria-hidden="true" />
            {t('Edit', '编辑')}
          </button>
          {tier.active && activeTiers.length > 1 && (
            <button
              type="button"
              onClick={() => openDeactivate(tier)}
              data-testid={`tier-deactivate-${tier.code}`}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 text-[10px] font-bold text-rose-700"
            >
              <ShieldOff className="h-3 w-3" aria-hidden="true" />
              {t('Deactivate', '停用')}
            </button>
          )}
          <button
            type="button"
            onClick={() => setHistoryTarget(tier)}
            data-testid={`tier-history-${tier.code}`}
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
    <div className="space-y-4" data-testid="tiers-view">
      <PageHeader
        title={t('Customer tiers & discounts', '客户等级与折扣')}
        eyebrow={t('Pricing', '定价')}
        description={t(
          'Configure tier codes, purchase thresholds and discount rates. Deactivating a tier requires an active replacement tier and a reason; all affected companies are migrated in one transaction with history. Configuration changes only affect future pricing and never rewrite historical deals or past tier history.',
          '配置等级编码、采购额门槛与折扣率。停用等级必须选择启用中的替代等级并填写原因；所有受影响客户会在同一事务中迁移并记录历史。配置变更仅影响未来定价，不会改写历史成交与既有等级历史。'
        )}
        meta={
          <>
            <StatusBadge tone="success" label={t('pricing.tier.manage granted', '已授予 pricing.tier.manage')} language={language} />
            <StatusBadge tone="neutral" label={t(`${stats.active} active / ${stats.total} total`, `${stats.active} 个启用 / 共 ${stats.total} 个`)} language={language} />
            <StatusBadge tone="info" label={t(`${stats.customers} assigned customer(s)`, `已归属 ${stats.customers} 个客户`)} language={language} />
          </>
        }
        actions={
          <>
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              data-testid="tiers-refresh"
              className="fo-btn inline-flex min-h-[40px] items-center gap-1.5"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              {t('Refresh', '刷新')}
            </button>
            <button
              type="button"
              onClick={openCreate}
              data-testid="tier-new"
              className="fo-btn-primary inline-flex min-h-[40px] items-center gap-1.5 rounded-[10px] px-4 text-xs font-bold"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t('New tier', '新建等级')}
            </button>
          </>
        }
        testId="tiers-header"
      />

      {notice && (
        <div role="status" data-testid="tiers-notice">
          <InlineAlert tone="success">{notice}</InlineAlert>
        </div>
      )}
      {pageError && (
        <div role="alert" data-testid="tiers-error">
          <InlineAlert tone="danger">{pageError}</InlineAlert>
        </div>
      )}

      <InlineAlert tone="info" testId="tiers-automation-note">
        {t(
          'Automatic promotion, retention and no-purchase downgrade is applied by the P19 settlement/refund/reversal/offline-purchase tier recalculation using the PRICING/tier_* thresholds configured here (promotion on qualifying purchases, no-purchase downgrade on the configured window, at most one step per interval). Customers see their progress at GET /api/customer/tier. Changing a tier or threshold affects future pricing only and never rewrites historical orders, plan snapshots or confirmed deals.',
          '自动晋升、保级与无采购降级由 P19 结算/退款/冲正/线下采购的等级重算按本页 PRICING/tier_* 阈值执行（达标采购晋升、无采购窗口到期降级、每个间隔最多降一级）。客户可在 GET /api/customer/tier 查看进度。变更等级或阈值仅影响未来定价，不会改写历史订单、方案快照或已确认成交。'
        )}
      </InlineAlert>

      <SectionCard
        title={t('Tier configuration', '等级配置')}
        description={t(
          'Thresholds are USD purchase amounts; discounts are percentages off the base wholesale price. The maximum discount is enforced by the pricing policy on the server (tier_discount_exceeds_policy). Only active tiers with a unique threshold can exist; deactivated tiers stay visible for audit.',
          '门槛为 USD 采购金额；折扣为相对基础批发价的百分比。折扣上限由服务端定价策略强制（tier_discount_exceeds_policy）。启用等级的门槛必须唯一；已停用等级保留用于审计。'
        )}
        testId="tiers-card"
      >
        {loading ? (
          <LoadingState label={t('Loading customer tiers…', '正在加载客户等级…')} />
        ) : loadError ? (
          <ErrorState
            message={loadError}
            onRetry={() => void load()}
            retryLabel={t('Retry', '重试')}
            testId="tiers-load-error"
          />
        ) : (
          <DataTable
            columns={columns}
            rows={tiers}
            rowKey={tier => tier.id}
            caption={t('Customer tiers', '客户等级')}
            rowTestId={tier => `tier-row-${tier.code}`}
            mobile="cards"
            renderMobileCard={tier => (
              <div className="rounded-xl border border-[var(--line)] bg-white p-3 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-bold">{tier.sortOrder}</span>
                  <span className="font-bold">{tierName(tier)}</span>
                  <span className="font-mono text-[10px] text-[var(--muted)]">{tier.code}</span>
                  <span className="ml-auto">
                    <StatusBadge
                      tone={tier.active ? 'success' : 'neutral'}
                      label={tier.active ? t('Active', '启用') : t('Inactive', '已停用')}
                      language={language}
                    />
                  </span>
                </div>
                <div className="mt-2 grid grid-cols-3 gap-2 text-[11px]">
                  <div className="rounded-lg bg-slate-50 px-2 py-1.5">
                    <div className="text-[10px] text-slate-500">{t('Threshold', '门槛')}</div>
                    <div className="font-mono font-bold">{usd(tier.minPurchaseCents)}</div>
                  </div>
                  <div className="rounded-lg bg-slate-50 px-2 py-1.5">
                    <div className="text-[10px] text-slate-500">{t('Discount', '折扣')}</div>
                    <div className="font-mono font-bold">{bpToPercent(tier.discountBp)}%</div>
                  </div>
                  <div className="rounded-lg bg-slate-50 px-2 py-1.5">
                    <div className="text-[10px] text-slate-500">{t('Customers', '客户数')}</div>
                    <div className="font-mono font-bold">{tier.companyCount ?? 0}</div>
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => openEdit(tier)}
                    className="min-h-[38px] rounded-lg border border-slate-300 px-2.5 text-[11px] font-bold"
                  >
                    {t('Edit', '编辑')}
                  </button>
                  {tier.active && activeTiers.length > 1 && (
                    <button
                      type="button"
                      onClick={() => openDeactivate(tier)}
                      className="min-h-[38px] rounded-lg border border-rose-200 px-2.5 text-[11px] font-bold text-rose-700"
                    >
                      {t('Deactivate', '停用')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setHistoryTarget(tier)}
                    className="min-h-[38px] rounded-lg border border-slate-300 px-2.5 text-[11px] font-semibold"
                  >
                    {t('History', '历史')}
                  </button>
                </div>
              </div>
            )}
            empty={
              <div className="py-6 text-center text-xs text-[var(--muted)]">
                {t('No customer tiers configured yet. Create the first tier.', '尚未配置客户等级，请先新建等级。')}
              </div>
            }
            testId="tiers-table"
          />
        )}
      </SectionCard>

      {/* Create / edit tier */}
      <ModalShell
        open={formOpen}
        onClose={closeForm}
        labelledBy="tier-form-title"
        testId="tier-form-dialog"
        panelClassName="relative z-10 max-h-[92dvh] w-full overflow-y-auto rounded-t-2xl bg-white p-5 shadow-2xl outline-none sm:max-w-lg sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 id="tier-form-title" className="text-base font-extrabold">
              {editing ? t('Edit customer tier', '编辑客户等级') : t('New customer tier', '新建客户等级')}
            </h2>
            <p className="mt-0.5 text-[11px] text-[var(--muted)]">
              {t(
                'Changes only affect future pricing. Historical deals, confirmations and tier history are never rewritten.',
                '变更仅影响未来定价；历史成交、确认与等级历史不会被改写。'
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={closeForm}
            disabled={formBusy}
            data-testid="tier-form-close"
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
            <label className="text-[11px] font-bold text-slate-700">
              {t('Code (lowercase)', '编码（小写）')} *
              <input
                value={form.code}
                onChange={event => setForm({ ...form, code: event.target.value })}
                maxLength={40}
                placeholder="e.g. gold"
                className="fo-input mt-1 font-mono"
                data-testid="tier-form-code"
              />
            </label>
            <label className="text-[11px] font-bold text-slate-700">
              {t('Sort order', '排序')}
              <input
                value={form.sortOrder}
                onChange={event => setForm({ ...form, sortOrder: event.target.value })}
                inputMode="numeric"
                placeholder="1"
                className="fo-input mt-1 font-mono"
                data-testid="tier-form-sort"
              />
            </label>
            <label className="text-[11px] font-bold text-slate-700">
              {t('Chinese name', '中文名称')} *
              <input
                value={form.name}
                onChange={event => setForm({ ...form, name: event.target.value })}
                maxLength={80}
                className="fo-input mt-1"
                data-testid="tier-form-name"
              />
            </label>
            <label className="text-[11px] font-bold text-slate-700">
              {t('English name', '英文名称')} *
              <input
                value={form.nameEn}
                onChange={event => setForm({ ...form, nameEn: event.target.value })}
                maxLength={80}
                className="fo-input mt-1"
                data-testid="tier-form-name-en"
              />
            </label>
            <label className="text-[11px] font-bold text-slate-700">
              {t('Purchase threshold (USD)', '采购额门槛（USD）')} *
              <input
                value={form.threshold}
                onChange={event => setForm({ ...form, threshold: event.target.value })}
                inputMode="decimal"
                placeholder="0.00"
                className="fo-input mt-1 font-mono"
                data-testid="tier-form-threshold"
              />
            </label>
            <label className="text-[11px] font-bold text-slate-700">
              {t('Discount (%)', '折扣率（%）')} *
              <input
                value={form.discountPercent}
                onChange={event => setForm({ ...form, discountPercent: event.target.value })}
                inputMode="decimal"
                placeholder="5"
                className="fo-input mt-1 font-mono"
                data-testid="tier-form-discount"
              />
            </label>
          </div>
          <p className="text-[10px] leading-relaxed text-slate-500">
            {t(
              'The server enforces the pricing-policy discount ceiling, increasing thresholds and unique active thresholds; violations return tier_discount_exceeds_policy or tier_conflict.',
              '服务端会校验定价策略折扣上限、门槛递增与启用门槛唯一性；违反时返回 tier_discount_exceeds_policy 或 tier_conflict。'
            )}
          </p>
          {formError && (
            <div role="alert" data-testid="tier-form-error" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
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
              data-testid="tier-form-submit"
              className="fo-btn-primary inline-flex min-h-[42px] items-center justify-center rounded-[10px] px-4 text-xs font-bold disabled:opacity-50"
            >
              {formBusy ? t('Saving…', '保存中…') : editing ? t('Save changes', '保存修改') : t('Create tier', '创建等级')}
            </button>
          </div>
        </form>
      </ModalShell>

      {/* Deactivate + migrate dialog */}
      <ConfirmDialog
        open={!!deactivateTarget}
        title={t('Deactivate tier and migrate customers?', '确认停用等级并迁移客户？')}
        description={
          deactivateTarget
            ? t(
                `Deactivating "${tierName(deactivateTarget)}" requires choosing an active replacement tier. ${deactivateTarget.companyCount ?? 0} customer(s) currently assigned to this tier will be migrated in the same transaction; migration history is recorded and historical deals keep their original tier.`,
                `停用“${tierName(deactivateTarget)}”必须选择一个启用中的替代等级。当前归属该等级的 ${deactivateTarget.companyCount ?? 0} 个客户将在同一事务中迁移；系统会记录迁移历史，历史成交保留原等级。`
              )
            : ''
        }
        tone="danger"
        confirmLabel={deactivateBusy ? t('Migrating…', '迁移中…') : t('Deactivate and migrate', '停用并迁移')}
        cancelLabel={t('Keep tier active', '保持启用')}
        busy={deactivateBusy}
        error={deactivateError}
        onCancel={() => {
          if (deactivateBusy) return;
          setDeactivateTarget(null);
          setDeactivateError('');
        }}
        onConfirm={() => void submitDeactivate()}
        testId="tier-deactivate-dialog"
        initialFocus="first-field"
      >
        <label className="block text-[11px] font-bold text-slate-700">
          {t('Replacement tier (must be active)', '替代等级（必须启用中）')} *
          <select
            value={replacementId}
            onChange={event => setReplacementId(event.target.value)}
            className="fo-input mt-1"
            data-testid="tier-deactivate-replacement"
          >
            <option value="">{t('Choose a replacement tier…', '请选择替代等级…')}</option>
            {activeTiers
              .filter(tier => tier.id !== deactivateTarget?.id)
              .map(tier => (
                <option key={tier.id} value={tier.id}>
                  {tierName(tier)} · {bpToPercent(tier.discountBp)}% · {usd(tier.minPurchaseCents)}
                </option>
              ))}
          </select>
        </label>
        <label className="block text-[11px] font-bold text-slate-700">
          {t('Reason (recorded in migration history)', '停用原因（写入迁移历史）')} *
          <textarea
            value={deactivateReason}
            onChange={event => setDeactivateReason(event.target.value)}
            maxLength={1000}
            rows={3}
            className="fo-input mt-1 min-h-[72px]"
            data-testid="tier-deactivate-reason"
            placeholder={t('e.g. Tiers consolidated for the new discount structure', '例如：按新折扣体系统一等级')}
          />
        </label>
      </ConfirmDialog>

      <PolicyHistoryDialog
        open={!!historyTarget}
        onClose={() => setHistoryTarget(null)}
        policyType="TIER"
        policyId={historyTarget?.id ?? null}
        title={
          historyTarget
            ? t(`Tier history — ${tierName(historyTarget)}`, `等级历史 — ${tierName(historyTarget)}`)
            : t('Tier history', '等级历史')
        }
        testId="tier-history-dialog"
      />
    </div>
  );
};
