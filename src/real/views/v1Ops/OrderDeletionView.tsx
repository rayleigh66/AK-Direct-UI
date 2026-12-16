import React, { useMemo, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  FileWarning,
  RefreshCw,
  ShieldAlert,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { AuthUserDto } from '../../../auth/api';
import { useInternalLanguage } from '../../internalLanguage';
import {
  adminDirectOrderDelete,
  createOrderDeleteRequest,
  decideOrderDeleteRequest,
  listAdminOrderDeleteRequests,
  listOrdersForDeletion,
  listSalesOrderDeleteRequests,
} from '../../api/v1Ops';
import type {
  OrderDeleteRequestDto,
  OrderListRowDto,
} from '../../typesV1Ops';
import { PageHeader } from '../../components/v1Ops/PageHeader';
import { SectionCard } from '../../components/v1Ops/SectionCard';
import { Tabs } from '../../components/v1Ops/Tabs';
import { DataTable } from '../../components/v1Ops/DataTable';
import { FilterBar } from '../../components/v1Ops/FilterBar';
import { ConfirmDialog } from '../../components/v1Ops/ConfirmDialog';
import { FormField } from '../../components/v1Ops/FormField';
import { StatusBadge } from '../../components/v1Ops/StatusBadge';
import { EmptyState, ErrorState, InlineAlert, PermissionNotice } from '../../components/v1Ops/states';
import { useAsyncData } from '../../components/v1Ops/useAsyncData';
import { useStepUp, isStepUpCancelled } from '../../components/v1Ops/StepUpProvider';
import { errorDetails, errorTechnical, opsErrorMessage } from '../../components/v1Ops/errors';
import { buildV1DeepLink } from '../../components/v1Ops/deepLink';

export interface OrderDeletionViewProps {
  user: AuthUserDto;
  onNavigate?: (tab: string, params?: Record<string, string>) => void;
}

type DeleteTab = 'queue' | 'request' | 'direct' | 'archived';

const STATUS_OPTIONS = ['PENDING', 'APPROVED', 'EXECUTED', 'REJECTED', 'CANCELLED', 'ALL'] as const;

function formatDateTime(value: string | null | undefined, zh: boolean): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
  } catch {
    return value;
  }
}

/** Backend 409 order_not_deletable sends top-level `blockers`; surface them. */
function blockersFromError(error: unknown): string[] {
  const raw = errorDetails(error).blockers;
  if (Array.isArray(raw)) return raw.map(item => String(item));
  if (raw && typeof raw === 'object') return Object.values(raw as Record<string, unknown>).map(item => String(item));
  return [];
}

function orderLabel(order: OrderListRowDto): string {
  const code = order.company?.customerCode ?? order.customerCode ?? '';
  const name = order.company?.shortName ?? order.companyShortName ?? order.customerName ?? '';
  return [order.orderNo, code, name].filter(Boolean).join(' · ');
}

function statusTone(status: string): 'success' | 'warning' | 'danger' | 'neutral' | 'info' {
  if (status === 'PENDING') return 'warning';
  if (status === 'APPROVED' || status === 'EXECUTED') return 'success';
  if (status === 'REJECTED') return 'danger';
  if (status === 'CANCELLED') return 'neutral';
  return 'info';
}

function kindLabel(kind: string, t: (en: string, zh: string) => string): string {
  return kind === 'ARCHIVE' ? t('Archive only', '仅归档') : t('Logical delete', '逻辑删除');
}

/**
 * P11 order logical delete / archive. Sales submit a request; managers approve
 * or reject it (approve requires step-up + reason); the highest administrator
 * can execute directly after step-up, reason, audit and notifications. Orders
 * are never physically deleted: order number, finance, stock, approvals,
 * performance, documents and logs are preserved. Dispatched orders can only be
 * archived.
 */
export const OrderDeletionView: React.FC<OrderDeletionViewProps> = ({ user, onNavigate }) => {
  const { t: ti, language } = useInternalLanguage();
  const zh = language === 'zh';
  const t = (en: string, cn: string) => ti(en, cn);
  const can = (permission: string) => user.permissions.includes(permission);
  const canRequest = can('orders.delete.request');
  const canApprove = can('orders.delete.approve');
  const isAdmin = user.roles.includes('admin');
  const canDirect = isAdmin && canApprove;
  const canReadHistory = canApprove || can('orders.read_all') || can('sales.read_all');
  const stepUp = useStepUp();

  const initialTab: DeleteTab = canApprove ? 'queue' : canRequest ? 'request' : 'archived';
  const [tab, setTab] = useState<DeleteTab>(initialTab);
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const [blockers, setBlockers] = useState<string[]>([]);

  const [queueStatus, setQueueStatus] = useState<string>('PENDING');
  const [orderSearch, setOrderSearch] = useState('');
  const [requestOrderId, setRequestOrderId] = useState('');
  const [requestKind, setRequestKind] = useState<'AUTO' | 'DELETE' | 'ARCHIVE'>('AUTO');
  const [requestReason, setRequestReason] = useState('');
  const [requestBusy, setRequestBusy] = useState(false);
  const [requestError, setRequestError] = useState('');
  const [directOrderId, setDirectOrderId] = useState('');
  const [directKind, setDirectKind] = useState<'DELETE' | 'ARCHIVE'>('ARCHIVE');
  const [directReason, setDirectReason] = useState('');
  const [directBusy, setDirectBusy] = useState(false);
  const [directError, setDirectError] = useState('');
  const [rejectTarget, setRejectTarget] = useState<OrderDeleteRequestDto | null>(null);
  const [rejectNote, setRejectNote] = useState('');
  const [rejectError, setRejectError] = useState('');
  const [rejectBusy, setRejectBusy] = useState(false);

  const queueState = useAsyncData<OrderDeleteRequestDto[]>(
    () => listAdminOrderDeleteRequests(queueStatus === 'ALL' ? undefined : queueStatus),
    [queueStatus],
    { enabled: canApprove && tab === 'queue' }
  );
  const myRequestsState = useAsyncData<OrderDeleteRequestDto[]>(
    () => listSalesOrderDeleteRequests('ALL'),
    [],
    { enabled: canRequest && tab === 'request' }
  );
  const orderScope: 'admin' | 'sales' = can('orders.read_all') || can('sales.read_all') ? 'admin' : 'sales';
  const ordersState = useAsyncData<OrderListRowDto[]>(() => listOrdersForDeletion(orderScope), [orderScope], {
    enabled: tab === 'request' || tab === 'direct',
  });
  const archivedState = useAsyncData<OrderListRowDto[]>(
    () => listOrdersForDeletion('admin', { includeDeleted: true }),
    [],
    { enabled: canReadHistory && tab === 'archived' }
  );

  const orders = ordersState.data ?? [];
  const filteredOrders = useMemo(() => {
    const needle = orderSearch.trim().toLowerCase();
    if (!needle) return orders;
    return orders.filter(order => orderLabel(order).toLowerCase().includes(needle));
  }, [orders, orderSearch]);
  const archivedOrders = useMemo(
    () =>
      (archivedState.data ?? [])
        .filter(order => order.softDeletedAt || order.archivedAt)
        .sort((a, b) => String(b.softDeletedAt ?? b.archivedAt ?? '').localeCompare(String(a.softDeletedAt ?? a.archivedAt ?? ''))),
    [archivedState.data]
  );
  const queue = queueState.data ?? [];
  const myRequests = myRequestsState.data ?? [];

  const clearMessages = () => {
    setNotice('');
    setActionError('');
    setBlockers([]);
  };

  const navigateToOrder = (orderId: string) => {
    if (onNavigate) {
      onNavigate('orders', { order: orderId });
      return;
    }
    window.location.assign(buildV1DeepLink({ tab: 'orders', order: orderId }));
  };

  const submitRequest = async (event: React.FormEvent) => {
    event.preventDefault();
    if (requestBusy) return;
    clearMessages();
    setRequestError('');
    if (!requestOrderId) {
      setRequestError(t('Select the order to delete or archive.', '请选择要删除或归档的订单。'));
      return;
    }
    if (!requestReason.trim()) {
      setRequestError(t('A reason is required for the delete/archive request.', '删除/归档申请必须填写原因。'));
      return;
    }
    setRequestBusy(true);
    try {
      const result = await createOrderDeleteRequest(requestOrderId, {
        ...(requestKind === 'AUTO' ? {} : { kind: requestKind }),
        reason: requestReason.trim(),
      });
      const kind = result.request.requestKind;
      setRequestOrderId('');
      setRequestKind('AUTO');
      setRequestReason('');
      setNotice(
        kind === 'ARCHIVE'
          ? t('Archive request submitted. A manager will review it; dispatched orders are archived only.', '归档申请已提交，等待经理审批；已出库订单仅归档。')
          : t('Logical-delete request submitted. A manager will review it; the order stays intact until approved.', '逻辑删除申请已提交，等待经理审批；审批前订单保持完整。')
      );
      myRequestsState.reload();
      ordersState.reload();
    } catch (err) {
      const found = blockersFromError(err);
      setBlockers(found);
      setRequestError(opsErrorMessage(err, ti));
    } finally {
      setRequestBusy(false);
    }
  };

  const approveRequest = async (request: OrderDeleteRequestDto) => {
    clearMessages();
    try {
      await stepUp.run({
        action: 'ORDER_DELETE',
        target: `order_delete_request:${request.id}`,
        params: { decision: 'approve' },
        meta: {
          actionLabel: t('Approve delete/archive request', '批准删除/归档申请'),
          targetLabel: `${request.orderNo ?? request.orderId} · ${kindLabel(request.requestKind, t)}`,
          summary: t(
            'Approving executes the logical delete/archive when the order still meets the conditions. The order is hidden from normal lists but its number, finance, stock, approvals, performance, documents and logs are preserved. The requester cannot approve their own request.',
            '批准后将在订单仍满足条件时执行逻辑删除/归档。订单从常规列表隐藏，但订单号、资金、库存、审批、业绩、单据与日志全部保留。申请人不能批准自己的申请。'
          ),
          reasonRequired: true,
          reasonLabel: t('Decision reason (recorded in the audit log)', '审批原因（写入审计日志）'),
          riskNote: t(
            'If the order no longer meets the conditions (e.g. payment/refund state changed or it has been dispatched), approval fails and the blockers are shown.',
            '若订单已不再满足条件（如资金/退款状态变化或已出库），审批将失败并显示阻塞项。'
          ),
        },
        execute: async ({ stepUpToken, reason }) =>
          decideOrderDeleteRequest(request.id, { decision: 'approve', ...(reason ? { note: reason } : {}) }, stepUpToken),
      });
      setNotice(
        request.requestKind === 'ARCHIVE'
          ? t('Archive request approved and archived. All evidence is preserved.', '归档申请已批准并归档，全部证据保留。')
          : t('Delete request approved. The order is logically deleted; all evidence is preserved.', '删除申请已批准并逻辑删除，全部证据保留。')
      );
      queueState.reload();
      archivedState.reload();
    } catch (err) {
      if (isStepUpCancelled(err)) return;
      const found = blockersFromError(err);
      setBlockers(found);
      setActionError(opsErrorMessage(err, ti));
    }
  };

  const runReject = async () => {
    if (!rejectTarget || rejectBusy) return;
    const note = rejectNote.trim();
    if (!note) {
      setRejectError(t('A rejection reason is required.', '拒绝原因必填。'));
      return;
    }
    setRejectError('');
    setRejectBusy(true);
    try {
      await decideOrderDeleteRequest(rejectTarget.id, { decision: 'reject', note });
      setRejectTarget(null);
      setRejectNote('');
      queueState.reload();
      setNotice(t('Request rejected. The order is unchanged and the requester can review the reason.', '申请已拒绝，订单未变更，申请人可查看原因。'));
    } catch (err) {
      setRejectError(opsErrorMessage(err, ti));
    } finally {
      setRejectBusy(false);
    }
  };

  const submitDirect = async (event: React.FormEvent) => {
    event.preventDefault();
    if (directBusy) return;
    clearMessages();
    setDirectError('');
    if (!directOrderId) {
      setDirectError(t('Select the order to delete or archive.', '请选择要删除或归档的订单。'));
      return;
    }
    if (!directReason.trim()) {
      setDirectError(t('A reason is required for a privileged direct delete/archive.', '管理员直接删除/归档必须填写原因。'));
      return;
    }
    const targetOrder = orders.find(order => order.id === directOrderId);
    setDirectBusy(true);
    try {
      await stepUp.run({
        action: 'ORDER_DELETE',
        target: `order:${directOrderId}`,
        params: { kind: directKind },
        initialReason: directReason.trim(),
        meta: {
          actionLabel: directKind === 'ARCHIVE' ? t('Archive order (highest administrator)', '归档订单（最高管理员）') : t('Logical delete order (highest administrator)', '逻辑删除订单（最高管理员）'),
          targetLabel: targetOrder ? orderLabel(targetOrder) : directOrderId,
          summary: t(
            'The highest administrator executes directly without ordinary approval, but step-up, a reason, audit and mandatory notifications are still required. No data is physically deleted; a DELETE requires a cancelled order with no retained funds, active settlement, dispatch or reservation. Dispatched orders can only be archived.',
            '最高管理员免普通审批直接执行，但仍必须再次认证、填写原因、记录审计并发送必达通知。不物理删除任何数据；逻辑删除要求订单已取消且无留存货款、有效结算、出库或预留。已出库订单只能归档。'
          ),
          reasonRequired: true,
          reasonLabel: t('Reason (recorded in the audit log and notification)', '原因（写入审计日志与通知）'),
          riskNote: t(
            'If the current state does not meet the conditions, the request fails with blockers and nothing changes.',
            '若当前状态不满足条件，操作将失败并列出阻塞项，不产生任何变更。'
          ),
        },
        execute: async ({ stepUpToken, reason }) =>
          adminDirectOrderDelete(directOrderId, { kind: directKind, reason }, stepUpToken),
      });
      setDirectOrderId('');
      setDirectReason('');
      setNotice(
        directKind === 'ARCHIVE'
          ? t('Order archived directly. Evidence preserved; audit and notifications recorded.', '订单已直接归档，证据保留，审计与通知已记录。')
          : t('Order logically deleted directly. Evidence preserved; audit and notifications recorded.', '订单已直接逻辑删除，证据保留，审计与通知已记录。')
      );
      ordersState.reload();
      archivedState.reload();
    } catch (err) {
      if (isStepUpCancelled(err)) return;
      const found = blockersFromError(err);
      setBlockers(found);
      setDirectError(opsErrorMessage(err, ti));
    } finally {
      setDirectBusy(false);
    }
  };

  const tabs = [
    ...(canApprove ? [{ key: 'queue' as const, label: t('Approval queue', '审批队列'), count: queueStatus === 'PENDING' ? queue.length : undefined, testId: 'order-deletion-tab-queue' }] : []),
    ...(canRequest ? [{ key: 'request' as const, label: t('Request delete / archive', '申请删除/归档'), testId: 'order-deletion-tab-request' }] : []),
    ...(canDirect ? [{ key: 'direct' as const, label: t('Admin direct action', '管理员直接处理'), testId: 'order-deletion-tab-direct' }] : []),
    ...(canReadHistory ? [{ key: 'archived' as const, label: t('Deleted / archived orders', '已删除/归档订单'), testId: 'order-deletion-tab-archived' }] : []),
  ];

  if (tabs.length === 0) {
    return (
      <PermissionNotice
        required="orders.delete.request / orders.delete.approve"
        testId="order-deletion-permission-notice"
        message={t(
          'You do not have permission to request or review order deletion/archival. Sales can request; managers approve; only the highest administrator executes directly.',
          '你没有申请或审批订单删除/归档的权限。业务员可申请；经理审批；仅最高管理员可直接执行。'
        )}
      />
    );
  }

  const blockersPanel = blockers.length > 0 && (
    <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900" data-testid="delete-blockers">
      <div className="font-bold">{t('Blocking conditions', '阻塞条件')}</div>
      <ul className="mt-1 list-disc space-y-0.5 pl-5">
        {blockers.map((blocker, index) => (
          <li key={`${blocker}-${index}`}>{blocker}</li>
        ))}
      </ul>
    </div>
  );

  return (
    <div data-testid="order-deletion-view" className="space-y-4">
      <PageHeader
        title={t('Order deletion & archive', '订单逻辑删除与归档')}
        eyebrow={t('Logical delete, never physical delete', '逻辑删除，不物理删除')}
        description={t(
          'Sales request; managers approve (step-up + reason); the highest administrator executes directly (step-up + reason + audit + mandatory notifications). Orders are never physically deleted: order number, finance, stock, approvals, performance, documents and logs are preserved. Dispatched orders can only be archived; a logical delete requires a cancelled order with no retained funds, active settlement, dispatch or reservation.',
          '业务员申请、经理审批（再次认证 + 原因）、最高管理员直接执行（再次认证 + 原因 + 审计 + 必达通知）。不物理删除订单：订单号、资金、库存、审批、业绩、单据与日志全部保留。已出库订单只能归档；逻辑删除要求订单已取消且无留存货款、有效结算、出库或预留。'
        )}
        actions={
          <button
            type="button"
            onClick={() => {
              clearMessages();
              if (tab === 'queue') queueState.reload();
              else if (tab === 'request') { ordersState.reload(); myRequestsState.reload(); }
              else if (tab === 'direct') ordersState.reload();
              else archivedState.reload();
            }}
            data-testid="order-deletion-refresh"
            className="fo-btn inline-flex min-h-[42px] items-center gap-1.5"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            {t('Refresh', '刷新')}
          </button>
        }
      />

      {notice && (
        <InlineAlert tone="success" live="polite" testId="order-deletion-notice">
          {notice}
        </InlineAlert>
      )}
      {actionError && (
        <InlineAlert tone="danger" live="assertive" testId="order-deletion-error">
          {actionError}
        </InlineAlert>
      )}
      {blockersPanel}

      <Tabs
        tabs={tabs}
        active={tab}
        onChange={next => {
          setTab(next);
          clearMessages();
          setRequestError('');
          setDirectError('');
        }}
        ariaLabel={t('Order deletion sections', '订单删除/归档分区')}
        testId="order-deletion-tabs"
      />

      {tab === 'queue' && canApprove && (
        <div role="tabpanel" id="v1ops-panel-queue" aria-labelledby="v1ops-tab-queue" className="space-y-3" data-testid="order-deletion-panel-queue">
          <FilterBar
            testId="delete-queue-filter"
            filters={
              <label className="block text-[11px] font-semibold text-[var(--muted)]">
                {t('Request status', '申请状态')}
                <select value={queueStatus} onChange={event => setQueueStatus(event.target.value)} data-testid="delete-queue-status" className="fo-input mt-1 !w-auto min-w-[140px]">
                  {STATUS_OPTIONS.map(status => (
                    <option key={status} value={status}>{status === 'ALL' ? t('All', '全部') : status}</option>
                  ))}
                </select>
              </label>
            }
            resultCount={{ visible: queue.length, total: queue.length, label: (visible) => (zh ? `共 ${visible} 条` : `${visible} requests`) }}
          />
          {queueState.error ? (
            <ErrorState
              message={opsErrorMessage(queueState.error, ti)}
              technicalDetail={errorTechnical(queueState.error)}
              onRetry={queueState.reload}
              testId="delete-queue-error-state"
            />
          ) : (
            <DataTable<OrderDeleteRequestDto>
              testId="delete-queue-table"
              caption={t('Order delete / archive requests', '订单删除/归档申请')}
              loading={queueState.loading && queue.length === 0}
              columns={[
                {
                  key: 'order',
                  header: t('Order', '订单'),
                  render: request => (
                    <div className="min-w-0">
                      <button type="button" onClick={() => navigateToOrder(request.orderId)} className="font-mono text-xs font-bold underline underline-offset-2 hover:text-[var(--orange-deep)]" data-testid={`delete-request-open-${request.id}`}>
                        {request.orderNo ?? request.orderId}
                      </button>
                      <div className="mt-0.5 flex flex-wrap gap-1">
                        <StatusBadge value={request.requestKind} tone={request.requestKind === 'ARCHIVE' ? 'info' : 'danger'} label={kindLabel(request.requestKind, t)} />
                        <StatusBadge value={request.status} tone={statusTone(request.status)} />
                        {request.privilegedDirect && <StatusBadge value="mandatory" label={t('Privileged direct', '特权直接')} tone="orange" />}
                      </div>
                    </div>
                  ),
                },
                {
                  key: 'reason',
                  header: t('Reason', '原因'),
                  render: request => (
                    <div className="max-w-[260px] text-[11px] leading-snug">
                      <div className="break-words">{request.reason}</div>
                      {request.decisionNote && (
                        <div className="mt-1 text-[10px] text-[var(--muted)]">{t('Decision note', '审批备注')}: {request.decisionNote}</div>
                      )}
                    </div>
                  ),
                },
                {
                  key: 'requester',
                  header: t('Requested by', '申请人'),
                  render: request => (
                    <div className="text-[11px]">
                      <div>{request.requestedByLabel}</div>
                      <div className="text-[10px] text-[var(--muted)]">{formatDateTime(request.requestedAt, zh)}</div>
                    </div>
                  ),
                  hideOnMobile: true,
                },
                {
                  key: 'actions',
                  header: '',
                  align: 'right',
                  render: request => (
                    <div className="flex flex-wrap justify-end gap-1.5">
                      {request.status === 'PENDING' && (
                        <>
                          <button
                            type="button"
                            onClick={() => void approveRequest(request)}
                            data-testid={`delete-request-approve-${request.id}`}
                            className="fo-btn fo-btn-primary min-h-[36px] !px-2.5 !text-[11px]"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                            {t('Approve', '批准')}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setRejectTarget(request);
                              setRejectNote('');
                              setRejectError('');
                            }}
                            data-testid={`delete-request-reject-${request.id}`}
                            className="fo-btn min-h-[36px] !px-2.5 !text-[11px] !border-rose-300 !text-rose-800"
                          >
                            <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                            {t('Reject', '拒绝')}
                          </button>
                        </>
                      )}
                      {request.status === 'PENDING' && request.requestedByUserId === user.id && (
                        <span className="self-center text-[10px] text-[var(--muted)]">{t('You cannot approve your own request', '不能批准自己的申请')}</span>
                      )}
                    </div>
                  ),
                },
              ]}
              rows={queue}
              rowKey={request => request.id}
              rowTestId={request => `delete-request-${request.id}`}
              empty={
                <EmptyState
                  icon={<FileWarning className="h-5 w-5" />}
                  title={queueStatus === 'PENDING' ? t('No pending delete/archive requests', '暂无待审批删除/归档申请') : t('No requests in this view', '当前视图暂无申请')}
                  action={{ label: t('Refresh', '刷新'), onClick: queueState.reload }}
                />
              }
            />
          )}
        </div>
      )}

      {tab === 'request' && canRequest && (
        <div role="tabpanel" id="v1ops-panel-request" aria-labelledby="v1ops-tab-request" className="space-y-4" data-testid="order-deletion-panel-request">
          <SectionCard
            title={t('Submit a delete / archive request', '提交删除/归档申请')}
            description={t(
              'Sales can only request orders for their current customers. Choose “Auto” to let the server decide: cancelled orders without retained funds/dispatch can be logically deleted; dispatched orders are archived only. A manager reviews the request; nothing changes until approval.',
              '业务员只能为当前负责客户的订单提交申请。选择“自动判断”由服务端决定：已取消且无留存货款/出库的订单可逻辑删除；已出库订单仅归档。申请由经理审批，审批前不发生任何变更。'
            )}
            testId="delete-request-form-card"
          >
            <form onSubmit={submitRequest} className="space-y-3" noValidate data-testid="delete-request-form">
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField id="delete-request-order" label={t('Order', '订单')} required hint={t('Search by order number, customer code or name.', '可按订单号、客户编码或名称搜索。')}>
                  <input
                    type="search"
                    value={orderSearch}
                    onChange={event => setOrderSearch(event.target.value)}
                    placeholder={t('Filter orders…', '筛选订单…')}
                    aria-label={t('Filter orders', '筛选订单')}
                    data-testid="delete-request-order-search"
                    className="fo-input mb-1.5"
                  />
                  <select
                    id="delete-request-order"
                    value={requestOrderId}
                    onChange={event => setRequestOrderId(event.target.value)}
                    data-testid="delete-request-order"
                    className="fo-input"
                  >
                    <option value="">{t('Select an order', '请选择订单')}</option>
                    {filteredOrders.map(order => (
                      <option key={order.id} value={order.id}>
                        {orderLabel(order)} · {order.status}
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField id="delete-request-kind" label={t('Action', '处理方式')} hint={t('“Auto” lets the server pick DELETE or ARCHIVE from the order state.', '“自动判断”由服务端根据订单状态选择逻辑删除或归档。')}>
                  <select
                    id="delete-request-kind"
                    value={requestKind}
                    onChange={event => setRequestKind(event.target.value as 'AUTO' | 'DELETE' | 'ARCHIVE')}
                    data-testid="delete-request-kind"
                    className="fo-input"
                  >
                    <option value="AUTO">{t('Auto (recommended)', '自动判断（推荐）')}</option>
                    <option value="DELETE">{t('Logical delete only', '仅逻辑删除')}</option>
                    <option value="ARCHIVE">{t('Archive only', '仅归档')}</option>
                  </select>
                </FormField>
              </div>
              <FormField id="delete-request-reason" label={t('Reason', '原因')} required hint={t('Explain why the order should be removed from normal lists. Kept in the audit trail.', '说明为何需要从常规列表移除；原因将写入审计。')}>
                <textarea
                  id="delete-request-reason"
                  value={requestReason}
                  onChange={event => setRequestReason(event.target.value)}
                  maxLength={1000}
                  rows={3}
                  data-testid="delete-request-reason"
                  className="fo-input min-h-[76px] resize-y"
                />
              </FormField>
              {requestError && (
                <InlineAlert tone="danger" live="assertive" testId="delete-request-error">
                  {requestError}
                </InlineAlert>
              )}
              {requestError && blockers.length > 0 && (
                <div className="text-[11px] text-[var(--muted)]">
                  {t('You can switch to “Archive only” when the order has already been dispatched.', '若订单已出库，可改用“仅归档”。')}
                </div>
              )}
              <button type="submit" disabled={requestBusy} data-testid="delete-request-submit" className="fo-btn fo-btn-primary inline-flex min-h-[42px] items-center gap-1.5 disabled:opacity-50">
                {requestBusy ? t('Submitting…', '提交中…') : t('Submit request', '提交申请')}
              </button>
            </form>
          </SectionCard>

          <SectionCard title={t('My delete / archive requests', '我的删除/归档申请')} testId="my-delete-requests-card">
            {myRequestsState.error ? (
              <ErrorState message={opsErrorMessage(myRequestsState.error, ti)} onRetry={myRequestsState.reload} testId="my-delete-requests-error" />
            ) : (
              <DataTable<OrderDeleteRequestDto>
                testId="my-delete-requests-table"
                caption={t('My delete / archive requests', '我的删除/归档申请')}
                loading={myRequestsState.loading && myRequests.length === 0}
                columns={[
                  {
                    key: 'order',
                    header: t('Order', '订单'),
                    render: request => (
                      <div>
                        <button type="button" onClick={() => navigateToOrder(request.orderId)} className="font-mono text-xs font-bold underline underline-offset-2">
                          {request.orderNo ?? request.orderId}
                        </button>
                        <div className="mt-0.5 text-[10px] text-[var(--muted)]">{formatDateTime(request.requestedAt, zh)}</div>
                      </div>
                    ),
                  },
                  {
                    key: 'kind',
                    header: t('Action', '处理方式'),
                    render: request => <StatusBadge value={request.requestKind} tone={request.requestKind === 'ARCHIVE' ? 'info' : 'danger'} label={kindLabel(request.requestKind, t)} />,
                  },
                  {
                    key: 'status',
                    header: t('Status', '状态'),
                    render: request => (
                      <div className="space-y-1">
                        <StatusBadge value={request.status} tone={statusTone(request.status)} />
                        {request.decisionNote && <div className="max-w-[200px] text-[10px] leading-snug text-[var(--muted)]">{request.decisionNote}</div>}
                      </div>
                    ),
                  },
                  {
                    key: 'reason',
                    header: t('Reason', '原因'),
                    hideOnMobile: true,
                    render: request => <span className="text-[11px]">{request.reason}</span>,
                  },
                ]}
                rows={myRequests}
                rowKey={request => request.id}
                empty={<EmptyState title={t('You have not submitted any delete/archive requests', '你尚未提交删除/归档申请')} description={t('Use the form above to request removal of an eligible order.', '可通过上方表单申请处理符合条件的订单。')} />}
              />
            )}
          </SectionCard>
        </div>
      )}

      {tab === 'direct' && canDirect && (
        <div role="tabpanel" id="v1ops-panel-direct" aria-labelledby="v1ops-tab-direct" className="space-y-4" data-testid="order-deletion-panel-direct">
          <SectionCard
            title={t('Highest administrator: direct logical delete / archive', '最高管理员：直接逻辑删除/归档')}
            description={t(
              'The highest administrator does not need ordinary approval, but step-up re-authentication, a written reason, audit and mandatory notifications are still required. The order is never physically deleted. DELETE requires a cancelled order with no retained funds, no active settlement, no dispatch and no active reservation; dispatched orders can only be archived.',
              '最高管理员免普通审批，但仍必须再次认证、填写原因、记录审计并发送必达通知。订单不会被物理删除。逻辑删除要求订单已取消且无留存货款、无有效结算、无出库、无有效预留；已出库订单只能归档。'
            )}
            tone="warning"
            testId="delete-direct-card"
          >
            <form onSubmit={submitDirect} className="space-y-3" noValidate data-testid="delete-direct-form">
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField id="direct-order" label={t('Order', '订单')} required hint={t('Search by order number, customer code or name.', '可按订单号、客户编码或名称搜索。')}>
                  <input
                    type="search"
                    value={orderSearch}
                    onChange={event => setOrderSearch(event.target.value)}
                    placeholder={t('Filter orders…', '筛选订单…')}
                    aria-label={t('Filter orders', '筛选订单')}
                    data-testid="direct-order-search"
                    className="fo-input mb-1.5"
                  />
                  <select id="direct-order" value={directOrderId} onChange={event => setDirectOrderId(event.target.value)} data-testid="direct-order" className="fo-input">
                    <option value="">{t('Select an order', '请选择订单')}</option>
                    {filteredOrders.map(order => (
                      <option key={order.id} value={order.id}>
                        {orderLabel(order)} · {order.status}
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField id="direct-kind" label={t('Action', '处理方式')} required hint={t('Archiving is available for any state; deleting requires the strict cancellation conditions.', '归档适用于任意状态；逻辑删除须满足严格的取消与资金/库存条件。')}>
                  <select id="direct-kind" value={directKind} onChange={event => setDirectKind(event.target.value as 'DELETE' | 'ARCHIVE')} data-testid="direct-kind" className="fo-input">
                    <option value="ARCHIVE">{t('Archive only', '仅归档')}</option>
                    <option value="DELETE">{t('Logical delete', '逻辑删除')}</option>
                  </select>
                </FormField>
              </div>
              <FormField id="direct-reason" label={t('Reason', '原因')} required hint={t('Recorded in the audit log and included in mandatory notifications.', '写入审计日志并进入必达通知。')}>
                <textarea
                  id="direct-reason"
                  value={directReason}
                  onChange={event => setDirectReason(event.target.value)}
                  maxLength={1000}
                  rows={3}
                  data-testid="direct-reason"
                  className="fo-input min-h-[76px] resize-y"
                />
              </FormField>
              {directError && (
                <InlineAlert tone="danger" live="assertive" testId="delete-direct-error">
                  {directError}
                </InlineAlert>
              )}
              <button type="submit" disabled={directBusy} data-testid="delete-direct-submit" className="fo-btn fo-btn-primary inline-flex min-h-[42px] items-center gap-1.5 disabled:opacity-50">
                {directBusy ? t('Processing…', '处理中…') : directKind === 'ARCHIVE' ? t('Archive order (re-authenticate)', '归档订单（需再次认证）') : t('Delete order (re-authenticate)', '删除订单（需再次认证）')}
              </button>
            </form>
          </SectionCard>
        </div>
      )}

      {tab === 'archived' && canReadHistory && (
        <div role="tabpanel" id="v1ops-panel-archived" aria-labelledby="v1ops-tab-archived" className="space-y-3" data-testid="order-deletion-panel-archived">
          <InlineAlert tone="info" testId="archived-explainer">
            {t(
              'Deleted and archived orders are hidden from normal order lists but remain readable by authorised roles. Their order numbers, finance, stock, approvals, performance, documents and audit logs remain traceable; customers never see internal delete reasons.',
              '已删除与已归档订单从常规订单列表隐藏，但有权限的角色仍可读取。订单号、资金、库存、审批、业绩、单据与审计日志均可追溯；客户不会看到内部删除原因。'
            )}
          </InlineAlert>
          {archivedState.error ? (
            <ErrorState
              message={opsErrorMessage(archivedState.error, ti)}
              technicalDetail={errorTechnical(archivedState.error)}
              onRetry={archivedState.reload}
              testId="archived-error-state"
            />
          ) : (
            <DataTable<OrderListRowDto>
              testId="archived-table"
              caption={t('Deleted / archived orders', '已删除/归档订单')}
              loading={archivedState.loading && archivedOrders.length === 0}
              columns={[
                {
                  key: 'order',
                  header: t('Order', '订单'),
                  render: order => (
                    <div className="min-w-0">
                      <button type="button" onClick={() => navigateToOrder(order.id)} className="font-mono text-xs font-bold underline underline-offset-2 hover:text-[var(--orange-deep)]" data-testid={`archived-order-open-${order.id}`}>
                        {order.orderNo}
                      </button>
                      <div className="text-[10px] text-[var(--muted)]">{order.company?.shortName ?? order.companyShortName ?? order.customerName ?? ''}</div>
                    </div>
                  ),
                },
                {
                  key: 'orderStatus',
                  header: t('Order status', '订单状态'),
                  render: order => <StatusBadge value={order.status} />,
                },
                {
                  key: 'flag',
                  header: t('Removal', '移除方式'),
                  render: order => (
                    <div className="flex flex-wrap gap-1">
                      {order.softDeletedAt && <StatusBadge value="soft_deleted" />}
                      {order.archivedAt && <StatusBadge value="archived" />}
                    </div>
                  ),
                },
                {
                  key: 'removedAt',
                  header: t('Removed at', '移除时间'),
                  render: order => <span className="text-[11px]">{formatDateTime(order.softDeletedAt ?? order.archivedAt, zh)}</span>,
                },
                {
                  key: 'reason',
                  header: t('Reason', '原因'),
                  hideOnMobile: true,
                  render: order => <span className="block max-w-[240px] break-words text-[11px]">{order.softDeleteReason ?? order.archiveReason ?? '—'}</span>,
                },
              ]}
              rows={archivedOrders}
              rowKey={order => order.id}
              rowTestId={order => `archived-row-${order.id}`}
              empty={
                <EmptyState
                  icon={<Archive className="h-5 w-5" />}
                  title={t('No deleted or archived orders', '暂无已删除或归档订单')}
                  description={t('Orders appear here after a logical delete or archive request is executed.', '逻辑删除或归档执行后，订单会出现在此处。')}
                  action={{ label: t('Refresh', '刷新'), onClick: archivedState.reload }}
                />
              }
            />
          )}
        </div>
      )}

      {/* Reject request */}
      <ConfirmDialog
        open={rejectTarget !== null}
        title={t('Reject delete/archive request', '拒绝删除/归档申请')}
        description={
          rejectTarget
            ? `${rejectTarget.orderNo ?? rejectTarget.orderId} · ${kindLabel(rejectTarget.requestKind, t)} · ${rejectTarget.requestedByLabel}`
            : undefined
        }
        confirmLabel={t('Reject request', '拒绝申请')}
        cancelLabel={t('Cancel', '取消')}
        tone="danger"
        busy={rejectBusy}
        confirmDisabled={!rejectNote.trim()}
        error={rejectError}
        onConfirm={() => void runReject()}
        onCancel={() => {
          if (!rejectBusy) {
            setRejectTarget(null);
            setRejectNote('');
            setRejectError('');
          }
        }}
        testId="delete-reject-dialog"
      >
        <div className="space-y-2">
          <p className="text-xs leading-relaxed text-[var(--muted)]">
            {t('Rejecting leaves the order unchanged. The requester sees this reason; a new request can be submitted later if the situation changes.', '拒绝后订单保持不变。申请人会看到此原因；情况变化后可重新提交申请。')}
          </p>
          <label htmlFor="delete-reject-note" className="block text-xs font-semibold">
            {t('Rejection reason (required)', '拒绝原因（必填）')}
            <span className="ml-1 text-rose-600" aria-hidden="true">*</span>
          </label>
          <textarea
            id="delete-reject-note"
            value={rejectNote}
            onChange={event => setRejectNote(event.target.value)}
            maxLength={1000}
            rows={3}
            data-testid="delete-reject-note"
            className="fo-input min-h-[76px] resize-y"
          />
        </div>
      </ConfirmDialog>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Reusable single-order panel for the Order Drawer (frontend-admin / Lead)   */
/* -------------------------------------------------------------------------- */

export interface OrderDeletePanelProps {
  orderId: string;
  orderNo?: string;
  orderStatus?: string;
  user: AuthUserDto;
  onChanged?: () => void;
  testId?: string;
}

/**
 * Compact P11 panel to embed in the shared Order Drawer: shows the order's
 * delete/archive requests and offers the actions allowed to the signed-in
 * role (request, approve/reject with step-up, admin direct delete/archive).
 */
export const OrderDeletePanel: React.FC<OrderDeletePanelProps> = ({
  orderId,
  orderNo,
  orderStatus,
  user,
  onChanged,
  testId = 'order-delete-panel',
}) => {
  const { t: ti, language } = useInternalLanguage();
  const zh = language === 'zh';
  const t = (en: string, cn: string) => ti(en, cn);
  const can = (permission: string) => user.permissions.includes(permission);
  const canRequest = can('orders.delete.request');
  const canApprove = can('orders.delete.approve');
  const canDirect = user.roles.includes('admin') && canApprove;
  const stepUp = useStepUp();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [blockers, setBlockers] = useState<string[]>([]);
  const [kind, setKind] = useState<'AUTO' | 'DELETE' | 'ARCHIVE'>('AUTO');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [directReason, setDirectReason] = useState('');
  const requestsState = useAsyncData<OrderDeleteRequestDto[]>(
    async () => {
      if (canApprove) {
        const rows = await listSalesOrderDeleteRequests('ALL');
        return rows.filter(item => item.orderId === orderId);
      }
      if (canRequest) {
        const rows = await listSalesOrderDeleteRequests('ALL');
        return rows.filter(item => item.orderId === orderId);
      }
      return [];
    },
    [orderId, canApprove, canRequest],
    { enabled: canRequest || canApprove }
  );
  const requests = requestsState.data ?? [];
  const latestOpen = requests.find(item => item.status === 'PENDING' || item.status === 'APPROVED') ?? null;

  const submitRequest = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError('');
    setBlockers([]);
    setNotice('');
    if (!reason.trim()) {
      setError(t('A reason is required.', '请填写原因。'));
      return;
    }
    setBusy(true);
    try {
      const result = await createOrderDeleteRequest(orderId, {
        ...(kind === 'AUTO' ? {} : { kind }),
        reason: reason.trim(),
      });
      setReason('');
      setKind('AUTO');
      setNotice(
        result.request.requestKind === 'ARCHIVE'
          ? t('Archive request submitted for approval.', '归档申请已提交审批。')
          : t('Delete request submitted for approval.', '删除申请已提交审批。')
      );
      requestsState.reload();
      onChanged?.();
    } catch (err) {
      setBlockers(blockersFromError(err));
      setError(opsErrorMessage(err, ti));
    } finally {
      setBusy(false);
    }
  };

  const approve = async (request: OrderDeleteRequestDto) => {
    setError('');
    setBlockers([]);
    setNotice('');
    try {
      await stepUp.run({
        action: 'ORDER_DELETE',
        target: `order_delete_request:${request.id}`,
        params: { decision: 'approve' },
        meta: {
          actionLabel: t('Approve delete/archive request', '批准删除/归档申请'),
          targetLabel: orderNo ?? orderId,
          summary: t(
            'The order is logically deleted/archived when it still meets the conditions; all evidence is preserved and the requester cannot approve their own request.',
            '订单仍满足条件时将执行逻辑删除/归档；全部证据保留；申请人不能批准自己的申请。'
          ),
          reasonRequired: true,
          reasonLabel: t('Decision reason', '审批原因'),
        },
        execute: async ({ stepUpToken, reason: stepUpReason }) =>
          decideOrderDeleteRequest(request.id, { decision: 'approve', ...(stepUpReason ? { note: stepUpReason } : {}) }, stepUpToken),
      });
      setNotice(t('Request approved; the order has been removed from normal lists and evidence is preserved.', '申请已批准；订单已从常规列表移除，证据保留。'));
      requestsState.reload();
      onChanged?.();
    } catch (err) {
      if (isStepUpCancelled(err)) return;
      setBlockers(blockersFromError(err));
      setError(opsErrorMessage(err, ti));
    }
  };

  const direct = async () => {
    if (busy) return;
    setError('');
    setBlockers([]);
    setNotice('');
    if (!directReason.trim()) {
      setError(t('A reason is required for a privileged direct delete/archive.', '管理员直接删除/归档必须填写原因。'));
      return;
    }
    setBusy(true);
    try {
      await stepUp.run({
        action: 'ORDER_DELETE',
        target: `order:${orderId}`,
        params: { kind: kind === 'AUTO' ? 'ARCHIVE' : kind },
        initialReason: directReason.trim(),
        meta: {
          actionLabel: t('Direct delete/archive (highest administrator)', '直接删除/归档（最高管理员）'),
          targetLabel: orderNo ?? orderId,
          summary: t(
            'Executes directly without ordinary approval; step-up, reason, audit and notifications are still required. Dispatched orders can only be archived.',
            '免普通审批直接执行；仍需再次认证、填写原因、审计与通知。已出库订单只能归档。'
          ),
          reasonRequired: true,
          reasonLabel: t('Reason', '原因'),
        },
        execute: async ({ stepUpToken, reason: stepUpReason }) =>
          adminDirectOrderDelete(orderId, { kind: kind === 'AUTO' ? 'ARCHIVE' : kind, reason: stepUpReason || directReason.trim() }, stepUpToken),
      });
      setDirectReason('');
      setNotice(t('Order processed directly; evidence preserved and audit recorded.', '订单已直接处理；证据保留并记录审计。'));
      requestsState.reload();
      onChanged?.();
    } catch (err) {
      if (isStepUpCancelled(err)) return;
      setBlockers(blockersFromError(err));
      setError(opsErrorMessage(err, ti));
    } finally {
      setBusy(false);
    }
  };

  if (!canRequest && !canApprove) {
    return (
      <div data-testid={testId} className="rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)] p-3 text-[11px] text-[var(--muted)]">
        {t('You do not have permission to request or review deletion/archival for orders.', '你没有申请或审批订单删除/归档的权限。')}
      </div>
    );
  }

  return (
    <div data-testid={testId} className="space-y-3">
      <div>
        <div className="text-xs font-bold">{t('Logical delete / archive', '逻辑删除 / 归档')}</div>
        <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--muted)]">
          {t(
            'Logical delete hides the order from normal lists without deleting any evidence. Dispatched orders can only be archived; DELETE requires a cancelled order with no retained funds, active settlement, dispatch or reservation.',
            '逻辑删除仅从常规列表隐藏订单，不删除任何证据。已出库订单只能归档；逻辑删除要求订单已取消且无留存货款、有效结算、出库或预留。'
          )}
        </p>
      </div>
      {orderStatus && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="text-[var(--muted)]">{t('Current order status', '当前订单状态')}:</span>
          <StatusBadge value={orderStatus} />
          {latestOpen && (
            <StatusBadge value={latestOpen.status} tone={statusTone(latestOpen.status)} label={`${kindLabel(latestOpen.requestKind, t)} · ${latestOpen.status}`} />
          )}
        </div>
      )}
      {notice && <InlineAlert tone="success" live="polite" testId={`${testId}-notice`}>{notice}</InlineAlert>}
      {error && <InlineAlert tone="danger" live="assertive" testId={`${testId}-error`}>{error}</InlineAlert>}
      {blockers.length > 0 && (
        <ul className="list-disc space-y-0.5 rounded-lg border border-rose-200 bg-rose-50 p-2 pl-6 text-[11px] text-rose-900" data-testid={`${testId}-blockers`}>
          {blockers.map((blocker, index) => (
            <li key={`${blocker}-${index}`}>{blocker}</li>
          ))}
        </ul>
      )}

      {requests.length > 0 && (
        <ul className="space-y-1.5" data-testid={`${testId}-requests`}>
          {requests.slice(0, 3).map(request => (
            <li key={request.id} className="rounded-lg border border-[var(--line)] bg-white p-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <StatusBadge value={request.requestKind} tone={request.requestKind === 'ARCHIVE' ? 'info' : 'danger'} label={kindLabel(request.requestKind, t)} />
                <StatusBadge value={request.status} tone={statusTone(request.status)} />
                <span className="text-[10px] text-[var(--muted)]">{request.requestedByLabel} · {formatDateTime(request.requestedAt, zh)}</span>
              </div>
              <div className="mt-1 break-words text-[var(--ink-soft)]">{request.reason}</div>
              {request.decisionNote && <div className="mt-0.5 text-[10px] text-[var(--muted)]">{t('Decision note', '审批备注')}: {request.decisionNote}</div>}
              {canApprove && request.status === 'PENDING' && (
                <button
                  type="button"
                  onClick={() => void approve(request)}
                  data-testid={`${testId}-approve-${request.id}`}
                  className="fo-btn fo-btn-primary mt-1.5 min-h-[34px] !px-2.5 !text-[11px]"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  {t('Approve (re-authenticate)', '批准（需再次认证）')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {canRequest && !latestOpen && (
        <form onSubmit={submitRequest} className="space-y-2" data-testid={`${testId}-request-form`}>
          <div className="grid gap-2 sm:grid-cols-[150px_1fr]">
            <select value={kind} onChange={event => setKind(event.target.value as 'AUTO' | 'DELETE' | 'ARCHIVE')} aria-label={t('Action', '处理方式')} data-testid={`${testId}-kind`} className="fo-input">
              <option value="AUTO">{t('Auto', '自动判断')}</option>
              <option value="ARCHIVE">{t('Archive only', '仅归档')}</option>
              <option value="DELETE">{t('Logical delete', '逻辑删除')}</option>
            </select>
            <input
              value={reason}
              onChange={event => setReason(event.target.value)}
              placeholder={t('Reason for the request (required)', '申请原因（必填）')}
              aria-label={t('Reason', '原因')}
              data-testid={`${testId}-reason`}
              className="fo-input"
              maxLength={1000}
            />
          </div>
          <button type="submit" disabled={busy} data-testid={`${testId}-request-submit`} className="fo-btn min-h-[40px] disabled:opacity-50">
            {busy ? t('Submitting…', '提交中…') : t('Request delete / archive', '申请删除/归档')}
          </button>
        </form>
      )}

      {canDirect && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-2.5" data-testid={`${testId}-direct`}>
          <div className="flex items-center gap-1.5 text-[11px] font-bold text-amber-900">
            <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
            {t('Highest administrator direct action', '最高管理员直接处理')}
          </div>
          <div className="mt-1.5 grid gap-2 sm:grid-cols-[150px_1fr]">
            <select value={kind} onChange={event => setKind(event.target.value as 'AUTO' | 'DELETE' | 'ARCHIVE')} aria-label={t('Action', '处理方式')} data-testid={`${testId}-direct-kind`} className="fo-input">
              <option value="ARCHIVE">{t('Archive only', '仅归档')}</option>
              <option value="DELETE">{t('Logical delete', '逻辑删除')}</option>
              <option value="AUTO">{t('Auto', '自动判断')}</option>
            </select>
            <input
              value={directReason}
              onChange={event => setDirectReason(event.target.value)}
              placeholder={t('Reason (required)', '原因（必填）')}
              aria-label={t('Reason', '原因')}
              data-testid={`${testId}-direct-reason`}
              className="fo-input"
              maxLength={1000}
            />
          </div>
          <button type="button" disabled={busy} onClick={() => void direct()} data-testid={`${testId}-direct-submit`} className="fo-btn mt-2 min-h-[38px] !border-rose-300 !text-rose-800 disabled:opacity-50">
            <Trash2 className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />
            {t('Direct delete / archive (re-authenticate)', '直接删除/归档（需再次认证）')}
          </button>
        </div>
      )}
    </div>
  );
};
