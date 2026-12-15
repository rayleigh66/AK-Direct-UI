import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { History, Plus, RefreshCw, ShieldAlert, ShieldOff } from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import type { AdminProductDto, AdminSkuDto } from '../../typesV1Admin';
import type {
  FloorExceptionDto,
  FloorExceptionInput,
  PricingQuoteResponse,
  PromotionDto,
  TierDto,
} from '../../typesV1Pricing';
import type { AdminCustomerCompanyDto } from '../../types';
import { listAdminCompanies } from '../../api';
import { listAdminProductsV1 } from '../../api/v1Admin';
import {
  createFloorException,
  listFloorExceptions,
  listPromotions,
  listTiers,
  revokeFloorException,
} from '../../api/v1Pricing';
import { isStepUpCancelled, useStepUp } from '../../components/v1Ops';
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
import { PolicyHistoryDialog, formatUtc, isoToUtcInput, parseUsdToCents, usd, utcInputToIso } from './shared';

export interface FloorExceptionsViewProps {
  /** pricing.exception.approve (highest administrator only): list + create/revoke exceptions (step-up). */
  canApprove?: boolean;
  /** Optional internal hook so a workbench can react to quote/summary refreshes. */
  onChanged?: () => void;
}

interface ExceptionFormState {
  skuId: string;
  price: string;
  from: string;
  until: string;
  companyId: string;
  tierId: string;
  promotionId: string;
  reason: string;
}

function emptyForm(): ExceptionFormState {
  const now = new Date();
  return {
    skuId: '',
    price: '',
    from: isoToUtcInput(now.toISOString()),
    until: isoToUtcInput(new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString()),
    companyId: '',
    tierId: '',
    promotionId: '',
    reason: '',
  };
}

/**
 * P15 floor-price exceptions (highest administrator only, step-up required).
 *
 * An exception relaxes the floor only for an explicit SKU, a bounded validity
 * window and optional company/tier/promotion scope. The allowed minimum must
 * be strictly below the current floor. Creation/revocation bind the exact
 * action params into the step-up token (including the form reason). Expired or
 * out-of-scope exceptions never apply; confirmation re-validates on the server.
 */
export const FloorExceptionsView: React.FC<FloorExceptionsViewProps> = ({
  canApprove = false,
  onChanged,
}) => {
  const { t, language } = useInternalLanguage();
  const stepUp = useStepUp();
  const [exceptions, setExceptions] = useState<FloorExceptionDto[]>([]);
  const [skus, setSkus] = useState<Array<{ product: AdminProductDto; sku: AdminSkuDto }>>([]);
  const [companies, setCompanies] = useState<AdminCustomerCompanyDto[]>([]);
  const [tiers, setTiers] = useState<TierDto[]>([]);
  const [promotions, setPromotions] = useState<PromotionDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [pageError, setPageError] = useState('');

  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<ExceptionFormState>(emptyForm);
  const [formError, setFormError] = useState('');
  const [formBusy, setFormBusy] = useState(false);

  const [revokeTarget, setRevokeTarget] = useState<FloorExceptionDto | null>(null);
  const [revokeReason, setRevokeReason] = useState('');
  const [revokeError, setRevokeError] = useState('');
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [historyTarget, setHistoryTarget] = useState<FloorExceptionDto | null>(null);

  const load = useCallback(async () => {
    if (!canApprove) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError('');
    try {
      const [rows, productRows, companyRows, tierRows, promotionRows] = await Promise.all([
        listFloorExceptions(),
        listAdminProductsV1().catch(() => [] as AdminProductDto[]),
        listAdminCompanies().catch(() => [] as AdminCustomerCompanyDto[]),
        listTiers().catch(() => [] as TierDto[]),
        listPromotions().catch(() => [] as PromotionDto[]),
      ]);
      setExceptions(rows ?? []);
      setSkus(
        (productRows ?? []).flatMap(product => product.skus.map(sku => ({ product, sku })))
      );
      setCompanies(companyRows ?? []);
      setTiers(tierRows ?? []);
      setPromotions(promotionRows ?? []);
    } catch (err) {
      setLoadError(describeUiError(err, language).message);
    } finally {
      setLoading(false);
    }
  }, [canApprove, language]);

  useEffect(() => {
    void load();
  }, [load]);

  const skuById = useMemo(() => {
    const map = new Map<string, { skuCode: string; productCode: string; floor: number | null; base: number }>();
    for (const { product, sku } of skus) {
      map.set(sku.id, {
        skuCode: sku.skuCode,
        productCode: product.productCode,
        floor: sku.floorPriceCents ?? null,
        base: sku.basePriceCents,
      });
    }
    return map;
  }, [skus]);

  const companyById = useMemo(() => new Map(companies.map(company => [company.id, company])), [companies]);
  const tierById = useMemo(() => new Map(tiers.map(tier => [tier.id, tier])), [tiers]);
  const promotionById = useMemo(() => new Map(promotions.map(promo => [promo.id, promo])), [promotions]);

  const selectedSku = form.skuId ? skuById.get(form.skuId) : undefined;

  const openCreate = () => {
    setForm(emptyForm());
    setFormError('');
    setFormOpen(true);
  };

  const closeForm = () => {
    if (formBusy) return;
    setFormOpen(false);
    setFormError('');
  };

  const submitForm = async () => {
    if (!canApprove || formBusy) return;
    setFormError('');
    if (!form.skuId) {
      setFormError(t('Choose a SKU for the exception.', '请选择例外适用的 SKU。'));
      return;
    }
    const sku = skuById.get(form.skuId);
    if (sku && (sku.floor === null || sku.floor === undefined)) {
      setFormError(
        t(
          'This SKU has no floor price. Set a floor price in the pricing workbench before creating an exception.',
          '该 SKU 尚未设置底价；请先在定价工作台设置底价后再创建例外。'
        )
      );
      return;
    }
    const allowedMinUnitPriceCents = parseUsdToCents(form.price);
    if (allowedMinUnitPriceCents === null) {
      setFormError(t('Enter a positive allowed minimum unit price (USD, max two decimals).', '请输入大于 0 的允许最低单价（USD，最多两位小数）。'));
      return;
    }
    if (sku && sku.floor !== null && allowedMinUnitPriceCents >= sku.floor) {
      setFormError(
        t(
          `The allowed minimum (${usd(allowedMinUnitPriceCents)}) must be strictly below the current floor (${usd(sku.floor)}); otherwise it relaxes nothing and is rejected.`,
          `允许最低价（${usd(allowedMinUnitPriceCents)}）必须严格低于当前底价（${usd(sku.floor)}）；否则不产生放宽效果，会被拒绝。`
        )
      );
      return;
    }
    const validFrom = utcInputToIso(form.from);
    const validUntil = utcInputToIso(form.until);
    if (!validFrom || !validUntil) {
      setFormError(t('Enter valid UTC start and end times.', '请输入合法的 UTC 开始与结束时间。'));
      return;
    }
    if (validFrom >= validUntil) {
      setFormError(t('The start time must be strictly earlier than the end time.', '开始时间必须早于结束时间。'));
      return;
    }
    const reason = form.reason.trim();
    if (!reason) {
      setFormError(t('Enter the reason / approval basis for this exception.', '请填写本低价例外的原因/批准依据。'));
      return;
    }
    const body: FloorExceptionInput = {
      skuId: form.skuId,
      companyId: form.companyId || null,
      tierId: form.tierId || null,
      promotionId: form.promotionId || null,
      allowedMinUnitPriceCents,
      validFrom,
      validUntil,
      reason,
    };
    setFormBusy(true);
    try {
      const created = await stepUp.run({
        action: 'FLOOR_EXCEPTION_APPROVE',
        target: `sku:${body.skuId}`,
        // Bound params must equal the request body exactly (nulls explicit,
        // reason included) — the form reason is bound into the token.
        params: { ...body },
        meta: {
          actionLabel: t('Approve floor-price exception', '批准低价例外'),
          targetLabel: `${sku?.productCode ?? ''} · ${sku?.skuCode ?? body.skuId}`,
          summary: (
            <span>
              {t('Allowed minimum', '允许最低价')}: <strong>{usd(body.allowedMinUnitPriceCents)}</strong> ·{' '}
              {t('below floor', '低于底价')}{' '}
              <strong>{usd(sku?.floor ?? null)}</strong> · {formatUtc(body.validFrom)} →{' '}
              {formatUtc(body.validUntil)}
            </span>
          ),
          reasonRequired: true,
          reasonLabel: t(
            'Reason / approval basis (bound to this exception; recorded in audit and policy history)',
            '原因/批准依据（绑定本次例外；写入审计与策略历史）'
          ),
          riskNote: t(
            'Only the highest administrator can approve exceptions. They apply only to this SKU, scope and window; expired or out-of-scope exceptions never apply. Approving an exception does not change the base price, floor price, historical deals or approved snapshots.',
            '只有最高管理员可以批准低价例外。例外仅对该 SKU、范围与期限生效；过期或超出范围不生效。批准例外不会修改基础价、底价、历史成交或已审批快照。'
          ),
        },
        initialReason: reason,
        execute: async ({ stepUpToken }) => createFloorException(body, stepUpToken),
      });
      setFormOpen(false);
      setNotice(
        t(
          `Floor-price exception approved for ${created.skuId ? sku?.skuCode ?? created.skuId : created.id} until ${formatUtc(created.validUntil)}. Confirmation re-validates scope, window and floor on the server.`,
          `已批准低价例外（${sku?.skuCode ?? created.skuId}），有效期至 ${formatUtc(created.validUntil)}。确认时服务端会再次校验范围、期限与底价。`
        )
      );
      onChanged?.();
      await load();
    } catch (err) {
      if (isStepUpCancelled(err)) {
        setFormError(t('Re-authentication cancelled; no exception was created.', '已取消再次验证，未创建例外。'));
        return;
      }
      setFormError(describeUiError(err, language).message);
    } finally {
      setFormBusy(false);
    }
  };

  const submitRevoke = async () => {
    if (!revokeTarget || revokeBusy) return;
    setRevokeError('');
    const reason = revokeReason.trim();
    if (!reason) {
      setRevokeError(t('Enter a reason for revoking this exception.', '请填写撤销该例外的原因。'));
      return;
    }
    setRevokeBusy(true);
    try {
      await stepUp.run({
        action: 'FLOOR_EXCEPTION_APPROVE',
        target: `floor_exception:${revokeTarget.id}`,
        params: { operation: 'REVOKE', reason },
        meta: {
          actionLabel: t('Revoke floor-price exception', '撤销低价例外'),
          targetLabel: `${skuById.get(revokeTarget.skuId)?.skuCode ?? revokeTarget.skuId}`,
          summary: (
            <span>
              {t('Allowed minimum', '允许最低价')}: <strong>{usd(revokeTarget.allowedMinUnitPriceCents)}</strong> ·{' '}
              {formatUtc(revokeTarget.validFrom)} → {formatUtc(revokeTarget.validUntil)}
            </span>
          ),
          reasonRequired: true,
          reasonLabel: t(
            'Revocation reason (bound to this action; recorded in audit and policy history)',
            '撤销原因（绑定本次操作；写入审计与策略历史）'
          ),
          riskNote: t(
            'Revoking takes effect immediately: below-floor prices for this SKU/scope can no longer be approved. Existing confirmed orders and historical deals are unchanged.',
            '撤销立即生效：该 SKU/范围不再允许低于底价的成交。已确认订单与历史成交不变。'
          ),
        },
        initialReason: reason,
        execute: async ({ stepUpToken }) => revokeFloorException(revokeTarget.id, reason, stepUpToken),
      });
      setRevokeTarget(null);
      setRevokeReason('');
      setNotice(
        t(
          'Floor-price exception revoked. Existing confirmed orders and historical deals are unchanged; below-floor prices for this SKU/scope are blocked again.',
          '低价例外已撤销。已确认订单与历史成交不变；该 SKU/范围重新禁止低于底价成交。'
        )
      );
      onChanged?.();
      await load();
    } catch (err) {
      if (isStepUpCancelled(err)) {
        setRevokeError(t('Re-authentication cancelled; the exception remains active.', '已取消再次验证，例外保持生效。'));
        return;
      }
      setRevokeError(describeUiError(err, language).message);
    } finally {
      setRevokeBusy(false);
    }
  };

  const scopeLabel = (row: FloorExceptionDto) => {
    const parts: string[] = [];
    if (row.companyId) {
      const company = companyById.get(row.companyId);
      parts.push(company ? `${company.customerCode} · ${company.shortName}` : row.companyId.slice(0, 8));
    }
    if (row.tierId) {
      const tier = tierById.get(row.tierId);
      parts.push(tier ? `${t('Tier', '等级')}: ${language === 'zh' ? tier.name : tier.nameEn}` : row.tierId.slice(0, 8));
    }
    if (row.promotionId) {
      const promo = promotionById.get(row.promotionId);
      parts.push(promo ? `${t('Promotion', '促销')}: ${promo.name}` : row.promotionId.slice(0, 8));
    }
    return parts.length ? parts.join(' · ') : t('SKU-wide (window only)', '按 SKU + 期限（不限企业/等级/促销）');
  };

  const nowMs = Date.now();
  const exceptionStatus = (row: FloorExceptionDto) => {
    if (row.status === 'REVOKED') return { tone: 'neutral' as const, label: t('Revoked', '已撤销') };
    if (new Date(row.validUntil).getTime() <= nowMs) return { tone: 'neutral' as const, label: t('Expired (window ended)', '已过期（窗口结束）') };
    if (new Date(row.validFrom).getTime() > nowMs) return { tone: 'info' as const, label: t('Scheduled', '未开始') };
    return { tone: 'success' as const, label: t('Active', '生效中') };
  };

  if (!canApprove) {
    return (
      <div className="space-y-4" data-testid="floor-exceptions-view">
        <PageHeader
          title={t('Floor-price exceptions', '低价例外')}
          description={t(
            'Approve or revoke strictly scoped, time-limited floor-price exceptions for a single SKU.',
            '为单个 SKU 批准或撤销严格限定范围与期限的低价例外。'
          )}
          testId="floor-exceptions-header"
        />
        <div data-testid="floor-exceptions-gate" className="rounded-2xl border border-slate-200 bg-white p-5 text-xs text-slate-700 shadow-[var(--shadow)]">
          <StatusBadge tone="warning" label={t('pricing.exception.approve required', '需要 pricing.exception.approve 权限')} language={language} />
          <p className="mt-2 leading-relaxed">
            {t(
              'Floor-price exceptions can only be approved or revoked by the highest administrator (pricing.exception.approve), with step-up re-authentication. Managers and sales can see below-floor blockers when quoting/confirming; they cannot bypass the floor.',
              '低价例外仅最高管理员可批准或撤销（pricing.exception.approve），且需再次验证身份。经理与业务员在报价/确认时只能看到低于底价的阻断提示，不能绕过底价。'
            )}
          </p>
          <code className="mt-1.5 inline-block rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
            pricing.exception.approve
          </code>
        </div>
      </div>
    );
  }

  const columns: DataTableColumn<FloorExceptionDto>[] = [
    {
      key: 'sku',
      header: t('SKU / allowed minimum', 'SKU / 允许最低价'),
      render: row => {
        const info = skuById.get(row.skuId);
        return (
          <div className="min-w-0">
            <div className="font-mono text-[11px] font-bold">{info?.skuCode ?? row.skuId.slice(0, 8)}</div>
            <div className="text-[10px] text-[var(--muted)]">
              {info?.productCode ?? '—'} · {t('floor', '底价')} {info ? usd(info.floor) : '—'}
            </div>
            <div className="mt-0.5 font-mono text-[12px] font-bold text-orange-900">
              {t('min', '最低')} {usd(row.allowedMinUnitPriceCents)}
            </div>
          </div>
        );
      },
    },
    {
      key: 'scope',
      header: t('Scope', '范围'),
      render: row => <div className="max-w-[220px] break-words text-[11px]">{scopeLabel(row)}</div>,
    },
    {
      key: 'window',
      header: t('Window (UTC)', '有效期（UTC）'),
      hideOnMobile: true,
      render: row => (
        <div className="text-[10px] leading-relaxed">
          <div>{formatUtc(row.validFrom)}</div>
          <div>→ {formatUtc(row.validUntil)}</div>
        </div>
      ),
    },
    {
      key: 'status',
      header: t('Status', '状态'),
      render: row => {
        const status = exceptionStatus(row);
        return (
          <div className="flex flex-col items-start gap-1">
            <StatusBadge
              tone={status.tone}
              label={status.label}
              language={language}
              testId={`exception-status-${row.id}`}
            />
            <StatusBadge
              tone={row.approverIsAdmin ? 'success' : 'danger'}
              label={row.approverIsAdmin ? t('Admin approved', '最高管理员批准') : t('Approver not admin', '批准人非最高管理员')}
              language={language}
            />
          </div>
        );
      },
    },
    {
      key: 'reason',
      header: t('Reason / approval basis', '原因 / 批准依据'),
      hideOnMobile: true,
      render: row => (
        <div className="min-w-0 max-w-[220px]">
          <div className="break-words text-[11px]">{row.reason}</div>
          <div className="text-[10px] text-[var(--muted)]">
            {row.createdBy} · {formatUtc(row.createdAt)}
          </div>
          {row.revokedAt && (
            <div className="mt-0.5 break-words text-[10px] text-rose-800">
              {t('Revoked', '撤销')} {row.revokedBy} · {formatUtc(row.revokedAt)}
              {row.revokeReason ? ` · ${row.revokeReason}` : ''}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'actions',
      header: t('Actions', '操作'),
      render: row => (
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {row.status === 'ACTIVE' && (
            <button
              type="button"
              onClick={() => {
                setRevokeTarget(row);
                setRevokeReason('');
                setRevokeError('');
              }}
              data-testid={`exception-revoke-${row.id}`}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 text-[10px] font-bold text-rose-700"
            >
              <ShieldOff className="h-3 w-3" aria-hidden="true" />
              {t('Revoke', '撤销')}
            </button>
          )}
          <button
            type="button"
            onClick={() => setHistoryTarget(row)}
            data-testid={`exception-history-${row.id}`}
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
    <div className="space-y-4" data-testid="floor-exceptions-view">
      <PageHeader
        title={t('Floor-price exceptions', '低价例外')}
        eyebrow={t('Pricing', '定价')}
        description={t(
          'Approve strictly scoped, time-limited exceptions below a SKU floor price. Only the highest administrator can approve or revoke them, each with step-up re-authentication. The allowed minimum must be strictly below the current floor; exceptions never apply globally or indefinitely.',
          '批准严格限定范围与期限、低于 SKU 底价的例外。仅最高管理员可批准或撤销，且每次需再次验证身份。允许最低价必须严格低于当前底价；例外不能全局或无限期生效。'
        )}
        meta={
          <>
            <StatusBadge tone="success" label={t('pricing.exception.approve granted', '已授予 pricing.exception.approve')} language={language} />
            <StatusBadge tone="orange" label={t('Step-up required for create/revoke', '创建/撤销需再次验证')} language={language} />
            <span>{t('Exceptions are re-validated at confirmation; expired/out-of-scope exceptions do not apply.', '确认时服务端会再次校验；过期或超范围例外不生效。')}</span>
          </>
        }
        actions={
          <>
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              data-testid="exceptions-refresh"
              className="fo-btn inline-flex min-h-[40px] items-center gap-1.5"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              {t('Refresh', '刷新')}
            </button>
            <button
              type="button"
              onClick={openCreate}
              data-testid="exception-new"
              className="fo-btn-primary inline-flex min-h-[40px] items-center gap-1.5 rounded-[10px] px-4 text-xs font-bold"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t('New exception', '新建例外')}
            </button>
          </>
        }
        testId="floor-exceptions-header"
      />

      {notice && (
        <div role="status" data-testid="exceptions-notice">
          <InlineAlert tone="success">{notice}</InlineAlert>
        </div>
      )}
      {pageError && (
        <div role="alert" data-testid="exceptions-error">
          <InlineAlert tone="danger">{pageError}</InlineAlert>
        </div>
      )}

      <InlineAlert tone="info" testId="exceptions-policy-note">
        {t(
          'An exception relaxes the floor only when the SKU, company/tier/promotion scope and [validFrom, validUntil) window all match at confirmation. The allowed minimum must be strictly below the current floor (exception_not_below_floor); the SKU must already have a floor (floor_not_configured); the window must not have ended when approved. Exceptions never change base/floor prices, historical deals or approved snapshots.',
          '例外仅在确认时 SKU、企业/等级/促销范围与 [validFrom, validUntil) 窗口全部匹配时才放宽底价。允许最低价必须严格低于当前底价（exception_not_below_floor）；SKU 必须已设底价（floor_not_configured）；批准时窗口不能已结束。例外不会修改基础价/底价、历史成交或已审批快照。'
        )}
      </InlineAlert>

      <SectionCard title={t('Floor-price exceptions', '低价例外列表')} testId="exceptions-card">
        {loading ? (
          <LoadingState label={t('Loading floor-price exceptions…', '正在加载低价例外…')} />
        ) : loadError ? (
          <ErrorState
            message={loadError}
            onRetry={() => void load()}
            retryLabel={t('Retry', '重试')}
            testId="exceptions-load-error"
          />
        ) : (
          <DataTable
            columns={columns}
            rows={exceptions}
            rowKey={row => row.id}
            caption={t('Floor-price exceptions', '低价例外')}
            rowTestId={row => `exception-row-${row.id}`}
            mobile="cards"
            renderMobileCard={row => {
              const status = exceptionStatus(row);
              return (
                <div className="rounded-xl border border-[var(--line)] bg-white p-3 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[11px] font-bold">{skuById.get(row.skuId)?.skuCode ?? row.skuId.slice(0, 8)}</span>
                    <span className="ml-auto">
                      <StatusBadge tone={status.tone} label={status.label} language={language} />
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-slate-600">
                    {t('Allowed minimum', '允许最低价')} <strong className="font-mono">{usd(row.allowedMinUnitPriceCents)}</strong> · {scopeLabel(row)}
                  </div>
                  <div className="mt-1 text-[10px] text-slate-500">
                    {formatUtc(row.validFrom)} → {formatUtc(row.validUntil)}
                  </div>
                  <div className="mt-1 break-words text-[10px] text-slate-600">{row.reason}</div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {row.status === 'ACTIVE' && (
                      <button
                        type="button"
                        onClick={() => {
                          setRevokeTarget(row);
                          setRevokeReason('');
                          setRevokeError('');
                        }}
                        className="min-h-[38px] rounded-lg border border-rose-200 px-2.5 text-[11px] font-bold text-rose-700"
                      >
                        {t('Revoke', '撤销')}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setHistoryTarget(row)}
                      className="min-h-[38px] rounded-lg border border-slate-300 px-2.5 text-[11px] font-semibold"
                    >
                      {t('History', '历史')}
                    </button>
                  </div>
                </div>
              );
            }}
            empty={
              <div className="py-6 text-center text-xs text-[var(--muted)]">
                {t('No floor-price exceptions recorded.', '暂无低价例外记录。')}
              </div>
            }
            testId="exceptions-table"
          />
        )}
      </SectionCard>

      {/* Create exception dialog */}
      <ModalShell
        open={formOpen}
        onClose={closeForm}
        labelledBy="exception-form-title"
        testId="exception-form-dialog"
        panelClassName="relative z-10 max-h-[94dvh] w-full overflow-y-auto rounded-t-2xl bg-white p-5 shadow-2xl outline-none sm:max-w-2xl sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 id="exception-form-title" className="text-base font-extrabold">
              {t('New floor-price exception', '新建低价例外')}
            </h2>
            <p className="mt-0.5 text-[11px] text-[var(--muted)]">
              {t(
                'Strictly scoped to one SKU, a bounded UTC window, and optionally one company, tier and/or promotion. Approving requires step-up; the form reason is bound to the step-up token.',
                '严格限定到单个 SKU、有界 UTC 时间窗口，并可选择限定企业、等级和/或促销。批准需再次验证；表单原因会绑定到 step-up token。'
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={closeForm}
            disabled={formBusy}
            data-testid="exception-form-close"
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
              {t('SKU', 'SKU')} *
              <select
                value={form.skuId}
                onChange={event => {
                  const skuId = event.target.value;
                  const info = skuById.get(skuId);
                  setForm(current => ({
                    ...current,
                    skuId,
                    price: info?.floor ? (Math.max(1, info.floor - 100) / 100).toFixed(2) : current.price,
                  }));
                }}
                className="fo-input mt-1 font-mono"
                data-testid="exception-form-sku"
              >
                <option value="">{t('Choose a SKU…', '请选择 SKU…')}</option>
                {skus.map(({ product, sku }) => (
                  <option key={sku.id} value={sku.id}>
                    {product.productCode} · {sku.skuCode} · {t('base', '基础价')} {usd(sku.basePriceCents)} ·{' '}
                    {t('floor', '底价')} {sku.floorPriceCents === null || sku.floorPriceCents === undefined ? t('not set', '未设置') : usd(sku.floorPriceCents)}
                  </option>
                ))}
              </select>
              {selectedSku && (selectedSku.floor === null || selectedSku.floor === undefined) && (
                <span className="mt-1 block text-[10px] font-semibold text-rose-700" data-testid="exception-form-no-floor">
                  {t('This SKU has no floor price; an exception would be rejected with floor_not_configured.', '该 SKU 尚未设置底价；创建例外会被 floor_not_configured 拒绝。')}
                </span>
              )}
              {selectedSku && selectedSku.floor !== null && selectedSku.floor !== undefined && (
                <span className="mt-1 block text-[10px] text-slate-500">
                  {t('Current floor', '当前底价')} <strong className="font-mono">{usd(selectedSku.floor)}</strong> ·{' '}
                  {t('allowed minimum must be strictly below it.', '允许最低价必须严格低于该值。')}
                </span>
              )}
            </label>
            <label className="text-[11px] font-bold text-slate-700">
              {t('Allowed minimum unit price (USD)', '允许最低单价（USD）')} *
              <input
                value={form.price}
                onChange={event => setForm({ ...form, price: event.target.value })}
                inputMode="decimal"
                placeholder="0.00"
                className="fo-input mt-1 font-mono"
                data-testid="exception-form-price"
              />
            </label>
            <label className="text-[11px] font-bold text-slate-700">
              {t('Valid from (UTC)', '生效开始（UTC）')} *
              <input
                type="datetime-local"
                value={form.from}
                onChange={event => setForm({ ...form, from: event.target.value })}
                className="fo-input mt-1 font-mono"
                data-testid="exception-form-from"
              />
            </label>
            <label className="text-[11px] font-bold text-slate-700">
              {t('Valid until (UTC, exclusive)', '生效结束（UTC，不含）')} *
              <input
                type="datetime-local"
                value={form.until}
                onChange={event => setForm({ ...form, until: event.target.value })}
                className="fo-input mt-1 font-mono"
                data-testid="exception-form-until"
              />
            </label>
            <label className="text-[11px] font-bold text-slate-700">
              {t('Limit to customer company (optional)', '限定客户企业（选填）')}
              <select
                value={form.companyId}
                onChange={event => setForm({ ...form, companyId: event.target.value })}
                className="fo-input mt-1"
                data-testid="exception-form-company"
              >
                <option value="">{t('No company restriction', '不限企业')}</option>
                {companies.map(company => (
                  <option key={company.id} value={company.id}>
                    {company.customerCode} · {company.shortName}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-[11px] font-bold text-slate-700">
              {t('Limit to tier (optional)', '限定客户等级（选填）')}
              <select
                value={form.tierId}
                onChange={event => setForm({ ...form, tierId: event.target.value })}
                className="fo-input mt-1"
                data-testid="exception-form-tier"
              >
                <option value="">{t('No tier restriction', '不限等级')}</option>
                {tiers.map(tier => (
                  <option key={tier.id} value={tier.id}>
                    {language === 'zh' ? tier.name : tier.nameEn} ({tier.code})
                  </option>
                ))}
              </select>
            </label>
            <label className="text-[11px] font-bold text-slate-700">
              {t('Limit to promotion (optional; must include this SKU)', '限定促销（选填；须包含该 SKU）')}
              <select
                value={form.promotionId}
                onChange={event => setForm({ ...form, promotionId: event.target.value })}
                className="fo-input mt-1"
                data-testid="exception-form-promotion"
              >
                <option value="">{t('No promotion restriction', '不限促销')}</option>
                {promotions.map(promo => (
                  <option key={promo.id} value={promo.id}>
                    {promo.name} ({promo.status})
                  </option>
                ))}
              </select>
            </label>
            <label className="text-[11px] font-bold text-slate-700 sm:col-span-2">
              {t('Reason / approval basis (required)', '原因 / 批准依据（必填）')} *
              <textarea
                value={form.reason}
                onChange={event => setForm({ ...form, reason: event.target.value })}
                maxLength={1000}
                rows={3}
                className="fo-input mt-1 min-h-[72px]"
                data-testid="exception-form-reason"
                placeholder={t(
                  'e.g. Owner-approved clearance for one customer contract, valid for 7 days',
                  '例如：业主批准针对某客户合同的清仓价，有效期 7 天'
                )}
              />
            </label>
          </div>
          {formError && (
            <div role="alert" data-testid="exception-form-error" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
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
              data-testid="exception-form-submit"
              className="fo-btn-primary inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-[10px] px-4 text-xs font-bold disabled:opacity-50"
            >
              <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
              {formBusy ? t('Verifying…', '验证中…') : t('Approve with step-up', '再次验证并批准')}
            </button>
          </div>
        </form>
      </ModalShell>

      {/* Revoke dialog */}
      <ConfirmDialog
        open={!!revokeTarget}
        title={t('Revoke this floor-price exception?', '确认撤销该低价例外？')}
        description={
          revokeTarget
            ? t(
                `Revoking takes effect immediately for ${skuById.get(revokeTarget.skuId)?.skuCode ?? revokeTarget.skuId}. Below-floor prices for this SKU/scope are blocked again; existing confirmed orders and historical deals are unchanged. Revocation requires step-up re-authentication.`,
                `撤销立即对 ${skuById.get(revokeTarget.skuId)?.skuCode ?? revokeTarget.skuId} 生效；该 SKU/范围重新禁止低于底价成交；已确认订单与历史成交不变。撤销需再次验证身份。`
              )
            : ''
        }
        tone="danger"
        confirmLabel={revokeBusy ? t('Revoking…', '撤销中…') : t('Revoke with step-up', '再次验证并撤销')}
        cancelLabel={t('Keep exception', '保持例外')}
        busy={revokeBusy}
        error={revokeError}
        onCancel={() => {
          if (revokeBusy) return;
          setRevokeTarget(null);
          setRevokeError('');
        }}
        onConfirm={() => void submitRevoke()}
        testId="exception-revoke-dialog"
        initialFocus="first-field"
      >
        <label className="block text-[11px] font-bold text-slate-700">
          {t('Revocation reason (required; bound to the step-up token)', '撤销原因（必填；绑定 step-up token）')} *
          <textarea
            value={revokeReason}
            onChange={event => setRevokeReason(event.target.value)}
            maxLength={500}
            rows={3}
            className="fo-input mt-1 min-h-[72px]"
            data-testid="exception-revoke-reason"
            placeholder={t('e.g. Campaign ended; floor applies again', '例如：活动结束，恢复正常底价')}
          />
        </label>
      </ConfirmDialog>

      <PolicyHistoryDialog
        open={!!historyTarget}
        onClose={() => setHistoryTarget(null)}
        policyType="FLOOR_EXCEPTION"
        policyId={historyTarget?.id ?? null}
        title={t('Exception history', '例外历史')}
        testId="exception-history-dialog"
      />
    </div>
  );
};

export type { PricingQuoteResponse };
