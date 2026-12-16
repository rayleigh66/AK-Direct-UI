import React, { useEffect, useState } from 'react';
import { CheckCircle2, RefreshCw, ShieldCheck, XCircle } from 'lucide-react';
import {
  decideExtensionApproval,
  decidePriceApproval,
  decideReleaseApproval,
  getOrderApproval,
  grantBuyerAuthorization,
  listBuyerAuthorizations,
  listConfirmerAccountCompanies,
  listOrderApprovals,
  revokeBuyerAuthorization,
  runExpiryScan,
} from '../api';
import { usdFromCents } from '../cart';
import type {
  ApprovalDetailDto,
  ApprovalStatus,
  ApprovalSummaryDto,
  ApprovalType,
  BuyerAuthorizationDto,
  ConfirmerAccountCompanyDto,
} from '../types';
import { ErrorBlock, LoadingBlock } from '../RealWorkspace';
import { SideDrawer } from '../../components/ui/SideDrawer';
import { formatEnglishDate, formatEnglishDateTime } from '../../utils/dateDisplay';
import { useInternalLanguage } from '../internalLanguage';
import { StatusBadge, describeUiError } from '../components/v1';
import { isStepUpCancelled, useStepUp } from '../components/v1Ops';
import { decidePriceApprovalV1 } from '../api/v1Pricing';
import {
  ApprovalKindBadge,
  BelowFloorBadge,
  PriceBreakdownDetails,
  PriceSourceBadge,
  PricingModeBadge,
  mergeBreakdowns,
  readApprovalPricingMeta,
  readLinePricing,
  readOrderPricing,
  readPlanPricing,
  readProxyIdentity,
} from './v1Pricing/orderPricing';

const idempotencyKey = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

type ApprovalRow = ApprovalSummaryDto & {
  kind?: 'PRICE_CHANGE' | 'BELOW_FLOOR' | string;
  belowFloorSkuIds?: string[];
};

const TYPE_LABELS: Record<ApprovalType, { en: string; zh: string }> = {
  price: { en: 'Price changes', zh: '改价审批' },
  extension: { en: 'Extensions', zh: '延期审批' },
  release: { en: 'Releases', zh: '释放审批' },
};

export const ApprovalsView: React.FC<{
  /** `orders.approve_price`: decide ordinary PRICE_CHANGE requests (no step-up). */
  canApprovePrice: boolean;
  /** `pricing.exception.approve` (admin only): see + decide BELOW_FLOOR requests with step-up. */
  canApproveBelowFloor?: boolean;
  canApproveExtension: boolean;
  canApproveRelease: boolean;
  canManageConfirmers: boolean;
}> = ({
  canApprovePrice,
  canApproveBelowFloor = false,
  canApproveExtension,
  canApproveRelease,
  canManageConfirmers,
}) => {
  const { language } = useInternalLanguage();
  const stepUp = useStepUp();
  const text = (en: string, zh: string) => (language === 'zh' ? zh : en);
  const availableTypes: ApprovalType[] = [
    ...(canApprovePrice || canApproveBelowFloor ? (['price'] as const) : []),
    ...(canApproveExtension ? (['extension'] as const) : []),
    ...(canApproveRelease ? (['release'] as const) : []),
  ];
  const [type, setType] = useState<ApprovalType>(availableTypes[0] ?? 'price');
  const [status, setStatus] = useState<ApprovalStatus>('PENDING');
  const [rows, setRows] = useState<ApprovalRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [detail, setDetail] = useState<ApprovalDetailDto | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmerCompanies, setConfirmerCompanies] = useState<ConfirmerAccountCompanyDto[]>([]);
  const [confirmerCompanyId, setConfirmerCompanyId] = useState('');
  const [authorizations, setAuthorizations] = useState<BuyerAuthorizationDto[]>([]);

  const load = () => {
    if (!availableTypes.includes(type)) return;
    setLoading(true);
    setError('');
    listOrderApprovals(type, status)
      .then(list => setRows(list as ApprovalRow[]))
      .catch((err: unknown) => setError(describeUiError(err, language).message))
      .finally(() => setLoading(false));
  };

  useEffect(load, [type, status]);

  const loadConfirmers = () => {
    if (!canManageConfirmers) return;
    listConfirmerAccountCompanies()
      .then(companies => {
        setConfirmerCompanies(companies);
        setConfirmerCompanyId(previous => previous || companies[0]?.companyId || '');
      })
      .catch((err: Error) => setError(err.message));
  };

  useEffect(loadConfirmers, [canManageConfirmers]);

  const loadAuthorizations = (companyId: string) => {
    if (!canManageConfirmers || !companyId) return;
    listBuyerAuthorizations(companyId)
      .then(setAuthorizations)
      .catch((err: Error) => setError(err.message));
  };

  useEffect(() => {
    if (confirmerCompanyId) loadAuthorizations(confirmerCompanyId);
  }, [confirmerCompanyId, canManageConfirmers]);

  const openDetail = async (row: ApprovalSummaryDto) => {
    setDetailOpen(true);
    setDetailLoading(true);
    setError('');
    setNote('');
    try {
      setDetail(await getOrderApproval(row.type, row.id));
    } catch (err) {
      setError(describeUiError(err, language).message);
      setDetail(null);
    } finally {
      setDetailLoading(false);
    }
  };

  const requestValue = (key: string): unknown =>
    detail && typeof detail.request[key] !== 'undefined' ? detail.request[key] : undefined;

  const decide = async (decision: 'APPROVED' | 'REJECTED') => {
    if (!detail || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (detail.type === 'price') {
        const meta = readApprovalPricingMeta(detail);
        const isBelowFloor =
          meta.kind === 'BELOW_FLOOR' || meta.belowFloorSkuIds.length > 0;
        const approvalId = String(requestValue('id'));
        const expectedPlanVersion = Number(
          requestValue('requestedPlanVersion') ?? meta.requestedPlanVersion ?? 0
        );
        const noteText = note.trim();
        if (isBelowFloor) {
          if (!canApproveBelowFloor) {
            setError(
              text(
                'This is a BELOW_FLOOR approval: only the highest administrator with pricing.exception.approve (plus step-up re-authentication) can decide it. orders.approve_price alone is not sufficient.',
                '该审批为 BELOW_FLOOR（低于底价）审批：仅具备 pricing.exception.approve 的最高管理员并在再次验证后可处理；仅 orders.approve_price 权限不足。'
              )
            );
            return;
          }
          if (!noteText) {
            setError(
              text(
                'Enter a decision reason/note for this BELOW_FLOOR approval. It is required, bound into the step-up token and written to audit/order history.',
                '请填写 BELOW_FLOOR 审批的原因/说明（必填，会绑定再次验证并写入审计与订单历史）。'
              )
            );
            return;
          }
          let outcome;
          try {
            outcome = await stepUp.run({
              action: 'FLOOR_EXCEPTION_APPROVE',
              target: `order:${detail.order.id}`,
              params: {
                operation: 'BELOW_FLOOR_DECISION',
                approvalId,
                decision,
                note: noteText,
                expectedPlanVersion,
              },
              meta: {
                actionLabel:
                  decision === 'APPROVED'
                    ? text('Approve BELOW_FLOOR price', '批准低于底价')
                    : text('Reject BELOW_FLOOR price', '驳回低于底价'),
                targetLabel: `${detail.order.orderNo} · ${text('Plan', '方案')} v${expectedPlanVersion}`,
                summary: (
                  <span>
                    {text('Real approver', '真实审批人')}:{' '}
                    <strong>{text('Current administrator', '当前管理员')}</strong> ·{' '}
                    {text('approval kind', '审批类型')}: <strong>BELOW_FLOOR</strong> ·{' '}
                    {text('below-floor SKU(s)', '低于底价 SKU')}:{' '}
                    <strong>
                      {(meta.belowFloorSkuIds.length
                        ? meta.belowFloorSkuIds
                        : ['—']
                      ).join(', ')}
                    </strong>
                  </span>
                ),
                reasonRequired: true,
                reasonLabel: text(
                  'Decision reason/note (bound to the step-up token, audit and order history)',
                  '审批原因/说明（绑定再次验证、审计与订单历史）'
                ),
                riskNote: text(
                  'Only the highest administrator can approve a below-floor price. The approval is bound to this exact plan version/price fingerprint/epoch, cannot be reused for another plan, and does not create a reusable floor exception. Rejection returns the plan to sales. Acceptance and confirmation still re-validate the current floor and exceptions.',
                  '仅最高管理员可批准低于底价。审批仅绑定本方案版本/价格指纹/epoch，不能复用于其他方案，也不会创建可复用的低价例外；驳回会将方案退回业务员。接受与确认时仍会重验当前底价与例外。'
                ),
              },
              initialReason: noteText,
              execute: async ({ stepUpToken }) =>
                decidePriceApprovalV1(approvalId, {
                  decision,
                  note: noteText,
                  expectedPlanVersion,
                  idempotencyKey: idempotencyKey(),
                  stepUpToken,
                }),
            });
          } catch (err) {
            if (isStepUpCancelled(err)) {
              setNotice(
                text(
                  'Re-authentication cancelled; the BELOW_FLOOR decision was not recorded.',
                  '已取消再次验证；BELOW_FLOOR 审批决定未记录。'
                )
              );
              return;
            }
            throw err;
          }
          setNotice(
            text(
              outcome.approval.status === 'APPROVED'
                ? 'BELOW_FLOOR price approved by the highest administrator. The plan is ready for the buyer confirmer; acceptance/confirmation will re-validate the floor and exceptions.'
                : 'BELOW_FLOOR price rejected. The plan was returned to sales; sales must raise the price or request a scoped exception.',
              outcome.approval.status === 'APPROVED'
                ? '最高管理员已批准低于底价。方案可供采购账号认可；接受/确认时会再次校验底价与例外。'
                : '低于底价已被驳回，方案退回业务员；业务员需提高价格或申请限定范围的例外。'
            )
          );
          setDetailOpen(false);
          setDetail(null);
          load();
          return;
        }
        await decidePriceApproval(approvalId, {
          decision,
          note: noteText || undefined,
          expectedPlanVersion,
          idempotencyKey: idempotencyKey(),
        });
      } else if (detail.type === 'extension') {
        await decideExtensionApproval(String(requestValue('id')), {
          decision,
          note: note.trim() || undefined,
          expectedReservationVersion: Number(requestValue('expectedReservationVersion')),
          idempotencyKey: idempotencyKey(),
        });
      } else {
        await decideReleaseApproval(String(requestValue('id')), {
          decision,
          note: note.trim() || undefined,
          expectedReservationVersion: Number(requestValue('expectedReservationVersion')),
          idempotencyKey: idempotencyKey(),
        });
      }
      setNotice(
        text(
          decision === 'APPROVED' ? 'Approval recorded and executed.' : 'Request rejected.',
          decision === 'APPROVED' ? '审批已记录并执行。' : '申请已驳回。'
        )
      );
      setDetailOpen(false);
      setDetail(null);
      load();
    } catch (err) {
      setError(describeUiError(err, language).message);
    } finally {
      setBusy(false);
    }
  };

  const scan = async () => {
    setBusy(true);
    setError('');
    try {
      const result = await runExpiryScan();
      setNotice(
        text(
          `Expiry scan: ${result.scanned} scanned, ${result.expired} expired, ${result.reminded} reminded, ${result.skipped} skipped.`,
          `到期扫描：检查 ${result.scanned} 条，逾期 ${result.expired} 条，提醒 ${result.reminded} 条，跳过 ${result.skipped} 条。`
        )
      );
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Expiry scan failed.');
    } finally {
      setBusy(false);
    }
  };

  const toggleAuthorization = async (
    company: ConfirmerAccountCompanyDto,
    account: ConfirmerAccountCompanyDto['accounts'][number]
  ) => {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (account.activeAuthorizationId) {
        await revokeBuyerAuthorization(
          account.activeAuthorizationId,
          'Revoked from the approval workspace.',
          idempotencyKey()
        );
      } else {
        await grantBuyerAuthorization(company.companyId, account.customerUserId, idempotencyKey());
      }
      loadAuthorizations(company.companyId);
      loadConfirmers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authorization update failed.');
    } finally {
      setBusy(false);
    }
  };

  // --- P15/P11 approval detail view model (additive fields; legacy requests keep working) ---
  const requestStatus = String(requestValue('status') ?? '');
  const detailMeta = detail ? readApprovalPricingMeta(detail) : null;
  const detailKind: string | undefined =
    detailMeta?.kind ?? (detail?.type === 'price' ? 'PRICE_CHANGE' : undefined);
  const isBelowFloorDetail = detailKind === 'BELOW_FLOOR';
  const requestedPlan = detailMeta?.requestedPlan ?? null;
  const requestedPlanRecord = (requestedPlan ?? {}) as Record<string, unknown>;
  const requestedPlanLines = (
    requestedPlan && Array.isArray(requestedPlan.lines) ? requestedPlan.lines : []
  ) as Array<Record<string, unknown>>;
  const requestedPlanTotal = Number(
    requestedPlanRecord.total_cents ?? requestedPlanRecord.totalCents ?? 0
  );
  const requestedPlanPricing = requestedPlan
    ? readPlanPricing(requestedPlan, requestStatus)
    : null;
  const detailOrderPricing = detail ? readOrderPricing(detail.order) : null;
  const detailProxyIdentity = detail
    ? readProxyIdentity(detail.order, (detail.order as { history?: unknown[] }).history)
    : null;
  const skuCodeOf = (skuId: string): string =>
    detail?.order.lines.find(line => line.skuId === skuId)?.skuCode ??
    detail?.order.currentPlan?.lines.find(line => line.skuId === skuId)?.skuCode ??
    (
      requestedPlanLines.find(
        line => line.skuId === skuId || line.sku_id === skuId
      ) as { skuCode?: string; sku_code?: string } | undefined
    )?.skuCode ??
    skuId;
  const belowFloorCodes = (detailMeta?.belowFloorSkuIds ?? []).map(skuCodeOf);
  const floorSnapshot = detailMeta?.floorSnapshot ?? null;
  const floorSnapshotFloors =
    floorSnapshot && typeof floorSnapshot.floors === 'object' && floorSnapshot.floors !== null
      ? (floorSnapshot.floors as Record<string, unknown>)
      : null;
  const floorSnapshotExceptions = Array.isArray(floorSnapshot?.exceptions)
    ? (floorSnapshot.exceptions as Array<Record<string, unknown>>)
    : [];
  const floorSnapshotEvaluatedAt =
    typeof floorSnapshot?.evaluatedAt === 'string' ? floorSnapshot.evaluatedAt : undefined;
  const canDecideNow =
    requestStatus === 'PENDING' && (isBelowFloorDetail ? canApproveBelowFloor : canApprovePrice);

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-[#ff681e]" />
          <h2 className="text-base font-extrabold">{text('Approvals', '审批')}</h2>
          <span className="text-[11px] text-slate-500">
            {text(
              'Only explicit approval permissions can decide these requests.',
              '仅显式审批权限可以处理这些申请。'
            )}
          </span>
          {canApproveExtension && (
            <button
              type="button"
              onClick={() => void scan()}
              disabled={busy}
              data-testid="expiry-scan"
              className="ml-auto min-h-[38px] rounded-xl border border-slate-300 px-3 text-xs font-semibold disabled:opacity-50"
            >
              <RefreshCw className="mr-1 inline h-3.5 w-3.5" />
              {text('Run expiry scan', '执行到期扫描')}
            </button>
          )}
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {availableTypes.map(item => (
            <button
              key={item}
              type="button"
              onClick={() => setType(item)}
              data-testid={`approval-tab-${item}`}
              className={`min-h-[36px] rounded-xl px-3 text-xs font-semibold ${
                type === item ? 'bg-slate-900 text-white' : 'border border-slate-300'
              }`}
            >
              {language === 'zh' ? TYPE_LABELS[item].zh : TYPE_LABELS[item].en}
            </button>
          ))}
          <select
            value={status}
            onChange={event => setStatus(event.target.value as ApprovalStatus)}
            className="ml-auto h-9 rounded-xl border border-slate-300 px-2 text-xs"
            data-testid="approval-status-filter"
          >
            <option value="PENDING">PENDING</option>
            <option value="APPROVED">APPROVED</option>
            <option value="REJECTED">REJECTED</option>
          </select>
        </div>
      </section>

      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">
          {notice}
        </div>
      )}
      {error && <ErrorBlock message={error} onRetry={load} />}
      {loading ? (
        <LoadingBlock label={text('Loading approvals…', '正在加载审批…')} />
      ) : rows.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          {text('No requests in this queue.', '该队列暂无申请。')}
        </div>
      ) : (
        <div className="space-y-2">
          {rows.map(row => (
            <button
              key={row.id}
              type="button"
              onClick={() => void openDetail(row)}
              data-testid="approval-row"
              data-order-no={row.orderNo}
              data-approval-kind={row.kind ?? undefined}
              className="w-full rounded-2xl border border-slate-200 bg-white p-4 text-left text-xs hover:border-slate-300"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono font-bold">{row.orderNo}</span>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold">
                  {row.companyCode} · {row.companyShortName}
                </span>
                <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                  {row.status}
                </span>
                {row.kind === 'BELOW_FLOOR' && (
                  <BelowFloorBadge language={language} testId="approval-row-below-floor" />
                )}
                {Array.isArray(row.belowFloorSkuIds) && row.belowFloorSkuIds.length > 0 && (
                  <span
                    className="rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-700"
                    data-testid="approval-row-below-floor-count"
                  >
                    {text(
                      `${row.belowFloorSkuIds.length} below-floor SKU(s)`,
                      `${row.belowFloorSkuIds.length} 个低于底价 SKU`
                    )}
                  </span>
                )}
                <span className="ml-auto text-slate-500">
                  {formatEnglishDate(row.requestedAt)}
                </span>
              </div>
              <div className="mt-1 flex flex-wrap gap-2 text-slate-600">
                <span>{row.summary}</span>
                <span className="text-slate-400">
                  {text('requested by', '申请人')} {row.requestedByLabel}
                </span>
              </div>
            </button>
          ))}
        </div>
      )}

      {canManageConfirmers && (
        <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 space-y-3">
          <h3 className="text-sm font-extrabold">
            {text('Buyer confirmation authority', '采购确认授权')}
          </h3>
          <div className="text-[11px] text-slate-500">
            {text(
              'Grant or revoke a per-account authorization instance. Re-granting never revives an old acceptance.',
              '按账号授予或撤销授权实例。重新授权不会复活旧认可。'
            )}
          </div>
          <select
            value={confirmerCompanyId}
            onChange={event => setConfirmerCompanyId(event.target.value)}
            data-testid="confirmer-company"
            className="h-9 min-w-[240px] rounded-xl border border-slate-300 px-2 text-xs"
          >
            {confirmerCompanies.map(company => (
              <option key={company.companyId} value={company.companyId}>
                {company.customerCode} · {company.shortName}
              </option>
            ))}
          </select>
          {confirmerCompanies
            .filter(company => company.companyId === confirmerCompanyId)
            .flatMap(company =>
              company.accounts.map(account => (
                <div
                  key={account.customerUserId}
                  data-testid="confirmer-account"
                  className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 p-2 text-xs"
                >
                  <span className="font-mono font-semibold">{account.username}</span>
                  <span className="text-slate-500">{account.status}</span>
                  <span className="text-slate-400">
                    {account.activeAuthorizationId
                      ? text('authorized', '已授权')
                      : text('not authorized', '未授权')}
                  </span>
                  <button
                    type="button"
                    disabled={busy || account.status !== 'active'}
                    onClick={() => void toggleAuthorization(company, account)}
                    data-testid={
                      account.activeAuthorizationId
                        ? 'confirmer-revoke'
                        : 'confirmer-grant'
                    }
                    className="ml-auto min-h-[34px] rounded-lg border border-slate-300 px-3 font-semibold disabled:opacity-50"
                  >
                    {account.activeAuthorizationId
                      ? text('Revoke', '撤权')
                      : text('Grant', '授权')}
                  </button>
                </div>
              ))
            )}
          <div className="text-[10px] text-slate-500">
            {text('Active instances', '活动实例')}: {authorizations.filter(item => item.status === 'active').length}
          </div>
        </section>
      )}

      <SideDrawer
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
        onClosed={() => {
          setDetail(null);
          setNote('');
        }}
        title={text('Approval detail', '审批详情')}
        subtitle={detail?.order.orderNo}
        testId="approval-detail-drawer"
        closeTestId="approval-detail-close"
        closeLabel={text('Close', '关闭')}
      >
        {detailLoading ? (
          <LoadingBlock label={text('Loading approval…', '正在加载审批…')} />
        ) : detail ? (
          <div
            data-testid="approval-detail"
            data-approval-kind={detailKind ?? undefined}
            className="space-y-3 text-xs"
          >
            {error && (
              <div
                role="alert"
                data-testid="approval-detail-error"
                className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-rose-800"
              >
                {error}
              </div>
            )}
            {isBelowFloorDetail && (
              <div
                data-testid="approval-below-floor-note"
                className="space-y-1 rounded-xl border border-rose-200 bg-rose-50 p-3 text-rose-900"
              >
                <div className="font-bold">
                  {text(
                    'BELOW_FLOOR approval — highest administrator only, step-up required',
                    'BELOW_FLOOR（低于底价）审批 — 仅最高管理员，需再次验证'
                  )}
                </div>
                <div>
                  {text(
                    'Decidable only by an administrator holding pricing.exception.approve who completes step-up re-authentication (FLOOR_EXCEPTION_APPROVE, target order:<id>). The approval is bound to this exact plan version, price fingerprint and epoch; it cannot be reused for another plan and does not create a reusable floor exception. Acceptance and confirmation still re-validate the current floor and active exceptions.',
                    '仅具备 pricing.exception.approve 的管理员并在完成再次验证后可处理（FLOOR_EXCEPTION_APPROVE，target order:<id>）。审批仅绑定本方案版本、价格指纹与 epoch；不能复用于其他方案，也不会创建可复用的低价例外。接受与确认时仍会重验当前底价与生效例外。'
                  )}
                </div>
                {belowFloorCodes.length > 0 && (
                  <div
                    className="break-all font-mono text-[10px]"
                    data-testid="approval-below-floor-skus"
                  >
                    {text('Below-floor SKU(s)', '低于底价 SKU')}: {belowFloorCodes.join(', ')}
                  </div>
                )}
                {!canApproveBelowFloor && (
                  <div
                    className="rounded-lg bg-white/70 p-2 font-semibold"
                    data-testid="approval-below-floor-permission-note"
                  >
                    {text(
                      'Your account lacks pricing.exception.approve; you can review but cannot approve or reject this BELOW_FLOOR request.',
                      '当前账号缺少 pricing.exception.approve；可查看但不能批准或驳回该 BELOW_FLOOR 申请。'
                    )}
                  </div>
                )}
              </div>
            )}
            {!isBelowFloorDetail && detail?.type === 'price' && !canApprovePrice && (
              <div
                data-testid="approval-price-permission-note"
                className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900"
              >
                {text(
                  'Ordinary PRICE_CHANGE requests require orders.approve_price. pricing.exception.approve alone only covers BELOW_FLOOR requests.',
                  '普通 PRICE_CHANGE 审批需要 orders.approve_price；仅 pricing.exception.approve 只能处理 BELOW_FLOOR 申请。'
                )}
              </div>
            )}
            {(detailMeta?.superseded || requestStatus === 'SUPERSEDED' || detailMeta?.expired) && (
              <div
                data-testid="approval-expired-note"
                className="space-y-1 rounded-xl border border-slate-300 bg-slate-100 p-3 text-slate-700"
              >
                <div className="font-bold">
                  {text('This approval request is no longer valid', '该审批申请已失效')}
                </div>
                <div>
                  {detailMeta?.superseded || requestStatus === 'SUPERSEDED'
                    ? text(
                        'SUPERSEDED: the plan/price changed, or a stricter BELOW_FLOOR request replaced it. It cannot be decided; save a new plan version to request a fresh approval.',
                        'SUPERSEDED：方案/价格已变更，或被更严格的 BELOW_FLOOR 审批取代；不能继续处理，请保存新的方案版本重新申请审批。'
                      )
                    : text(
                        'Expired: the approval window has passed. A new plan/approval is required.',
                        '已过期：审批窗口已过，需要重新提交方案/审批。'
                      )}
                </div>
              </div>
            )}
            {(detailProxyIdentity?.privileged || detailMeta?.proxy) && (
              <div
                data-testid="approval-proxy-identity"
                className="space-y-0.5 rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-950"
              >
                <div className="font-bold">
                  {text('Admin on-behalf identity (P11)', '管理员代操作身份（P11）')}
                </div>
                <div>
                  {text('Real operator', '真实操作者')}:{' '}
                  {detailProxyIdentity?.operatedByLabel ??
                    detailMeta?.operatorLabel ??
                    text('Current administrator', '当前管理员')}
                </div>
                <div>
                  {text('On behalf of', '被代理业务员')}:{' '}
                  {detailProxyIdentity?.onBehalfOfLabel ??
                    detailMeta?.onBehalfOfLabel ??
                    text('Unassigned salesperson', '未分配业务员')}
                </div>
                {(detailProxyIdentity?.reason ?? detailMeta?.reason) && (
                  <div className="break-words">
                    {text('Reason', '原因')}: {detailProxyIdentity?.reason ?? detailMeta?.reason}
                  </div>
                )}
                {detailProxyIdentity?.source && (
                  <div className="font-mono text-[10px] text-amber-900/70">
                    {detailProxyIdentity.source}
                  </div>
                )}
              </div>
            )}
            <div className="space-y-1 rounded-xl border border-slate-200 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold">{detail.order.orderNo}</span>
                {detail.type === 'price' && (
                  <ApprovalKindBadge
                    kind={detailKind}
                    language={language}
                    testId="approval-detail-kind"
                  />
                )}
                {isBelowFloorDetail && (
                  <BelowFloorBadge language={language} testId="approval-detail-below-floor" />
                )}
                {detailOrderPricing?.pricingMode && (
                  <PricingModeBadge
                    mode={detailOrderPricing.pricingMode}
                    language={language}
                    testId="approval-order-pricing-mode"
                  />
                )}
                {detailOrderPricing?.belowFloor && (
                  <BelowFloorBadge language={language} testId="approval-order-below-floor" />
                )}
                {detailOrderPricing?.snapshotId && (
                  <span
                    className="font-mono text-[10px] text-slate-500"
                    data-testid="approval-order-snapshot"
                  >
                    {text('Snapshot', '快照')} {detailOrderPricing.snapshotId.slice(0, 8)}
                  </span>
                )}
              </div>
              <div className="text-slate-500">
                {detail.order.company.customerCode} · {detail.order.company.shortName}
              </div>
              <div className="mt-1">
                {text('Status', '状态')}: {detail.order.status} ·{' '}
                {text('Revision', '版本')} {detail.order.revision}
              </div>
              {detail.order.confirmation?.reservation && (
                <div className="mt-2 rounded-lg bg-slate-50 p-2">
                  {text('Reservation', '预占')}:{' '}
                  {detail.order.confirmation.reservation.effectiveStatus} ·{' '}
                  {text('expires', '到期')}{' '}
                  {formatEnglishDateTime(detail.order.confirmation.reservation.expiresAt)}
                </div>
              )}
            </div>

            <div
              className="space-y-1.5 rounded-xl border border-slate-200 p-3"
              data-testid="approval-request-plan"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold">
                  {text('Plan under approval', '待审批方案')} v
                  {String(
                    requestValue('requestedPlanVersion') ??
                      requestedPlanRecord.plan_version ??
                      '—'
                  ).toString()}
                </span>
                {requestedPlanPricing?.pricingMode && (
                  <PricingModeBadge
                    mode={requestedPlanPricing.pricingMode}
                    language={language}
                    testId="approval-plan-pricing-mode"
                  />
                )}
                {requestedPlanPricing?.belowFloor && (
                  <BelowFloorBadge language={language} testId="approval-plan-below-floor" />
                )}
                <span className="ml-auto font-bold">
                  {usdFromCents(
                    Number.isFinite(requestedPlanTotal) && requestedPlanTotal > 0
                      ? requestedPlanTotal
                      : (detail.order.currentPlan?.totalCents ?? 0)
                  )}
                </span>
              </div>
              {requestedPlanLines.length > 0 ? (
                requestedPlanLines.map((rawLine, index) => {
                  const pricing = readLinePricing(rawLine, 'plan');
                  const skuCode = String(
                    rawLine.skuCode ?? rawLine.sku_code ?? `line-${index + 1}`
                  );
                  return (
                    <div
                      key={`req-${skuCode}-${index}`}
                      className="rounded-lg border border-slate-100 p-2"
                      data-price-source={pricing.priceSource ?? undefined}
                      data-below-floor={pricing.belowFloor ? 'true' : undefined}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="min-w-0 flex-1 truncate font-mono text-[10px]">
                          {String(rawLine.productCode ?? rawLine.product_code ?? '')} · {skuCode}
                        </span>
                        <span>{String(rawLine.quantity ?? '')} PCS</span>
                        <span className="w-24 text-right" data-testid={`approval-plan-unit-${skuCode}`}>
                          {usdFromCents(pricing.effectiveUnitCents ?? 0)} {text('/ pc', '/ 件')}
                        </span>
                        <span
                          className="w-24 text-right font-bold"
                          data-testid={`approval-plan-total-${skuCode}`}
                        >
                          {usdFromCents(pricing.totalCents ?? 0)}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <PriceSourceBadge
                          source={pricing.priceSource}
                          language={language}
                          testId={`approval-plan-line-source-${skuCode}`}
                        />
                        {pricing.belowFloor && (
                          <BelowFloorBadge
                            language={language}
                            testId={`approval-plan-line-below-floor-${skuCode}`}
                          />
                        )}
                        {pricing.floorCents !== null && pricing.floorCents !== undefined && (
                          <StatusBadge
                            tone={pricing.belowFloor ? 'warning' : 'neutral'}
                            label={`${text('Floor', '底价')} ${usdFromCents(pricing.floorCents)}`}
                            language={language}
                            testId={`approval-plan-line-floor-${skuCode}`}
                          />
                        )}
                        {pricing.baseUnitCents !== null &&
                          pricing.baseUnitCents !== undefined &&
                          pricing.baseUnitCents !== pricing.effectiveUnitCents && (
                            <span className="text-[10px] text-slate-500">
                              {text('Base', '基础价')} {usdFromCents(pricing.baseUnitCents)}
                              {pricing.tierDiscountBp !== null &&
                              pricing.tierDiscountBp !== undefined
                                ? ` · ${text('Tier', '等级')} ${(pricing.tierDiscountBp / 100).toFixed(2)}%`
                                : ''}
                              {pricing.promotionId
                                ? ` · ${text('Promotion', '促销')} ${pricing.promotionId.slice(0, 8)}`
                                : ''}
                              {' → '}
                              {usdFromCents(pricing.effectiveUnitCents ?? 0)}
                            </span>
                          )}
                        {pricing.manualOverride && (
                          <StatusBadge
                            tone="warning"
                            label={text('Manual override', '人工改价')}
                            language={language}
                            testId={`approval-plan-line-manual-${skuCode}`}
                          />
                        )}
                        {pricing.exceptionId && (
                          <StatusBadge
                            tone="info"
                            label={`${text('Floor exception', '低价例外')} ${pricing.exceptionId.slice(0, 8)}`}
                            language={language}
                            testId={`approval-plan-line-exception-${skuCode}`}
                          />
                        )}
                        {pricing.priceChanged && (
                          <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
                            {text('price changed', '已改价')}
                          </span>
                        )}
                        <PriceBreakdownDetails
                          breakdown={mergeBreakdowns(pricing.breakdown)}
                          language={language}
                          testId={`approval-plan-line-breakdown-${skuCode}`}
                        />
                      </div>
                    </div>
                  );
                })
              ) : detail.order.currentPlan ? (
                <div className="space-y-1">
                  <div className="text-slate-500">
                    {text(
                      'Legacy request without a requested-plan payload; showing the current plan lines.',
                      '旧版申请无待审批方案载荷；显示当前方案行。'
                    )}
                  </div>
                  {detail.order.currentPlan.lines.map(line => (
                    <div key={`legacy-${line.skuId}`} className="flex gap-2 text-[11px]">
                      <span className="min-w-0 flex-1 truncate font-mono">{line.skuCode}</span>
                      <span>{line.quantity} PCS</span>
                      <span>{usdFromCents(line.unitPriceCents)} / pc</span>
                      <span className="font-semibold">{usdFromCents(line.lineTotalCents)}</span>
                    </div>
                  ))}
                  <div className="text-right font-bold">
                    {usdFromCents(detail.order.currentPlan.totalCents)}
                  </div>
                </div>
              ) : null}
            </div>

            {floorSnapshot &&
              (floorSnapshotFloors ||
                floorSnapshotExceptions.length > 0 ||
                belowFloorCodes.length > 0 ||
                floorSnapshotEvaluatedAt) && (
                <div
                  className="space-y-1 rounded-xl border border-slate-200 p-3"
                  data-testid="approval-floor-snapshot"
                >
                  <div className="font-bold">
                    {text('Floor snapshot at request time', '申请时的底价快照')}
                  </div>
                  {floorSnapshotEvaluatedAt && (
                    <div className="text-[10px] text-slate-500">
                      {text('Evaluated at', '评估时间')}:{' '}
                      {formatEnglishDateTime(floorSnapshotEvaluatedAt)}
                    </div>
                  )}
                  {belowFloorCodes.length > 0 && (
                    <div className="text-[10px] text-rose-700">
                      {text('Below floor at request time', '申请时低于底价')}:{' '}
                      {belowFloorCodes.join(', ')}
                    </div>
                  )}
                  {floorSnapshotFloors && Object.keys(floorSnapshotFloors).length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {Object.entries(floorSnapshotFloors).map(([skuId, floor]) => {
                        const code = skuCodeOf(skuId);
                        return (
                          <StatusBadge
                            key={skuId}
                            tone={
                              belowFloorCodes.includes(code) || belowFloorCodes.includes(skuId)
                                ? 'warning'
                                : 'neutral'
                            }
                            label={`${code} · ${text('floor', '底价')} ${usdFromCents(Number(floor))}`}
                            language={language}
                            testId={`approval-floor-${code}`}
                          />
                        );
                      })}
                    </div>
                  )}
                  {floorSnapshotExceptions.length > 0 && (
                    <div className="space-y-0.5 text-[10px] text-slate-600">
                      {floorSnapshotExceptions.map((exception, index) => (
                        <div key={`exc-${String(exception.id ?? index)}`} data-testid="approval-floor-exception">
                          {text('Active exception', '生效例外')}:{' '}
                          {String(exception.id ?? '').slice(0, 8)} ·{' '}
                          {text('min allowed', '最低允许')}{' '}
                          {usdFromCents(Number(exception.allowedMinUnitPriceCents ?? 0))}
                          {exception.validUntil
                            ? ` · ${text('valid until', '有效期至')} ${formatEnglishDateTime(String(exception.validUntil))}`
                            : ''}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

            {detail.order.currentPlan && (
              <div className="space-y-1 rounded-xl border border-slate-200 p-3">
                <div className="font-semibold">
                  {text('Current order plan', '订单当前方案')} v{detail.order.currentPlan.version} ·{' '}
                  {detail.order.currentPlan.status} ·{' '}
                  {detail.order.currentPlan.priceApprovalStatus}
                </div>
                {detail.order.currentPlan.lines.map(line => {
                  const pricing = readLinePricing(line, 'plan');
                  return (
                    <div key={`cur-${line.skuId}`} className="flex flex-wrap gap-2 text-[11px]">
                      <span className="min-w-0 flex-1 truncate font-mono">{line.skuCode}</span>
                      <span>{line.quantity} PCS</span>
                      <span>{usdFromCents(line.unitPriceCents)} / pc</span>
                      <span className="font-semibold">{usdFromCents(line.lineTotalCents)}</span>
                      <PriceSourceBadge
                        source={pricing.priceSource}
                        language={language}
                        testId={`approval-current-source-${line.skuCode}`}
                      />
                      {pricing.belowFloor && (
                        <BelowFloorBadge
                          language={language}
                          testId={`approval-current-below-floor-${line.skuCode}`}
                        />
                      )}
                    </div>
                  );
                })}
                <div className="text-right font-bold">
                  {usdFromCents(detail.order.currentPlan.totalCents)}
                </div>
              </div>
            )}

            <div className="rounded-xl border border-slate-200 p-3">
              <div className="font-bold">{text('Request', '申请')}</div>
              <pre className="mt-1 whitespace-pre-wrap break-all font-mono text-[10px] text-slate-600">
                {JSON.stringify(detail.request, null, 2)}
              </pre>
            </div>
            <textarea
              value={note}
              onChange={event => setNote(event.target.value)}
              maxLength={1000}
              placeholder={
                isBelowFloorDetail && detail.type === 'price'
                  ? text(
                      'Decision reason/note (required for BELOW_FLOOR; bound to step-up & audit)',
                      '审批原因/说明（BELOW_FLOOR 必填；绑定再次验证与审计）'
                    )
                  : text('Decision note (optional)', '审批说明（选填）')
              }
              data-testid="approval-note"
              className="w-full rounded-xl border border-slate-300 p-2"
              rows={2}
            />
            {requestStatus !== 'PENDING' && (
              <div className="rounded-xl bg-slate-100 p-3 text-slate-600">
                {requestStatus === 'SUPERSEDED'
                  ? text(
                      'This request was SUPERSEDED by a newer plan/price state (or a stricter BELOW_FLOOR request). Decisions are final; a new plan version needs a fresh approval.',
                      '该申请已被更新的方案/价格状态（或更严格的 BELOW_FLOOR 申请）取代（SUPERSEDED）。审批结果不可更改；新方案版本需重新申请审批。'
                    )
                  : text(
                      'This request has already been decided. Decisions are final and retained in history.',
                      '该申请已审批完成。审批结果不可更改并保留在历史记录中。'
                    )}
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy || !canDecideNow}
                onClick={() => void decide('APPROVED')}
                data-testid="approval-approve"
                className="min-h-[40px] rounded-xl bg-emerald-600 px-4 font-bold text-white disabled:opacity-50"
              >
                <CheckCircle2 className="mr-1 inline h-4 w-4" />
                {isBelowFloorDetail
                  ? text('Approve below-floor', '批准低于底价')
                  : text('Approve', '批准')}
              </button>
              <button
                type="button"
                disabled={busy || !canDecideNow}
                onClick={() => void decide('REJECTED')}
                data-testid="approval-reject"
                className="min-h-[40px] rounded-xl border border-rose-300 px-4 font-bold text-rose-700 disabled:opacity-50"
              >
                <XCircle className="mr-1 inline h-4 w-4" />
                {text('Reject', '驳回')}
              </button>
            </div>
            {requestStatus === 'PENDING' && detail.type === 'price' && !canDecideNow && (
              <div className="text-[10px] text-slate-500" data-testid="approval-decision-hint">
                {isBelowFloorDetail
                  ? text(
                      'Requires pricing.exception.approve (highest administrator) + step-up re-authentication.',
                      '需要 pricing.exception.approve（最高管理员）+ 再次验证。'
                    )
                  : text('Requires orders.approve_price.', '需要 orders.approve_price。')}
              </div>
            )}
          </div>
        ) : (
          <ErrorBlock message={error || text('Approval not found.', '审批不存在。')} />
        )}
      </SideDrawer>
    </div>
  );
};
