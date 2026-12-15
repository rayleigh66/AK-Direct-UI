import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  Clock,
  FileWarning,
  ListChecks,
  PackageCheck,
  RefreshCw,
  UserCheck,
  Wallet,
} from 'lucide-react';
import type { AuthUserDto } from '../../../auth/api';
import { useInternalLanguage } from '../../internalLanguage';
import { getAdminWorkbench, getSalesWorkbench } from '../../api/v1Ops';
import type { WorkbenchItemDto, WorkbenchKind, WorkbenchResponse } from '../../typesV1Ops';
import { PageHeader } from '../../components/v1Ops/PageHeader';
import { FilterBar } from '../../components/v1Ops/FilterBar';
import { StatusBadge } from '../../components/v1Ops/StatusBadge';
import { EmptyState, ErrorState, InlineAlert } from '../../components/v1Ops/states';
import { useAsyncData } from '../../components/v1Ops/useAsyncData';
import { errorTechnical, opsErrorMessage } from '../../components/v1Ops/errors';
import { buildV1DeepLink, isSafeDeepLink, resolveNotificationTarget } from '../../components/v1Ops/deepLink';

export interface WorkbenchViewProps {
  user: AuthUserDto;
  onNavigate?: (link: string) => void;
}

interface KindMeta {
  key: WorkbenchKind;
  en: string;
  zh: string;
  icon: React.ReactNode;
  /** The overdue sub-kind is a subset of pending_dispatch; excluded from `total`. */
  subsetOf?: WorkbenchKind;
  adminOnly?: boolean;
}

const KINDS: KindMeta[] = [
  { key: 'pending_confirmation', en: 'Pending confirmation', zh: '待确认订单', icon: <Clock className="h-4 w-4" /> },
  { key: 'price_approval', en: 'Price approvals', zh: '待改价审批', icon: <FileWarning className="h-4 w-4" /> },
  { key: 'pending_payment', en: 'Awaiting payment / settlement', zh: '待收款/待核销', icon: <Wallet className="h-4 w-4" /> },
  { key: 'reservation_expiring', en: 'Reservations expiring soon', zh: '预留将到期', icon: <CalendarClock className="h-4 w-4" /> },
  { key: 'reservation_overdue', en: 'Reservations overdue', zh: '预留已超期', icon: <AlertTriangle className="h-4 w-4" /> },
  { key: 'pending_dispatch', en: 'Awaiting dispatch', zh: '待发货/待出库', icon: <PackageCheck className="h-4 w-4" /> },
  { key: 'dispatch_overdue', en: 'Dispatch overdue (subset)', zh: '出货逾期（待发货子集）', icon: <AlertTriangle className="h-4 w-4" />, subsetOf: 'pending_dispatch' },
  { key: 'customer_followup', en: 'Customer follow-ups due', zh: '客户跟进到期', icon: <UserCheck className="h-4 w-4" /> },
  { key: 'order_delete_approval', en: 'Delete/archive approvals', zh: '删除/归档待审批', icon: <FileWarning className="h-4 w-4" />, adminOnly: true },
  { key: 'customer_account_approval', en: 'Account-opening approvals', zh: '开户待审批', icon: <UserCheck className="h-4 w-4" />, adminOnly: true },
  { key: 'inventory_correction_approval', en: 'Inventory corrections', zh: '库存更正待审批', icon: <PackageCheck className="h-4 w-4" />, adminOnly: true },
];

const URGENCY_ORDER: Record<string, number> = { overdue: 0, due_soon: 1, normal: 2 };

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

function formatAsOf(value: string | undefined, zh: boolean): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(date);
  } catch {
    return '';
  }
}

/**
 * P16 business workbench (U02): real derived to-dos grouped by urgency with
 * counts that match the underlying lists. Clicking a card filters the list;
 * clicking a to-do opens the order Drawer / filtered list via an ID-only deep
 * link. To-dos only disappear when the real business state changes; reading a
 * notification never completes a to-do.
 */
export const WorkbenchView: React.FC<WorkbenchViewProps> = ({ user, onNavigate }) => {
  const { t: ti, language } = useInternalLanguage();
  const zh = language === 'zh';
  const t = (en: string, cn: string) => ti(en, cn);
  const can = (permission: string) => user.permissions.includes(permission);
  const scopeAll = can('orders.read_all') || can('sales.read_all');
  const [selectedKind, setSelectedKind] = useState<WorkbenchKind | 'ALL'>('ALL');
  const [notice, setNotice] = useState('');

  const state = useAsyncData<WorkbenchResponse>(
    () => (scopeAll ? getAdminWorkbench() : getSalesWorkbench()),
    [scopeAll]
  );
  const data = state.data;
  const counts = data?.counts ?? { total: 0 };
  const visibleKinds = useMemo(
    () => KINDS.filter(kind => (!kind.adminOnly || scopeAll) && (kind.key !== 'dispatch_overdue' || (counts.dispatch_overdue ?? 0) > 0)),
    [scopeAll, counts]
  );

  const allItems = data?.items ?? [];
  const items = useMemo(() => {
    const filtered = selectedKind === 'ALL' ? allItems : allItems.filter(item => item.kind === selectedKind);
    return [...filtered].sort((a, b) => {
      const urgency = (URGENCY_ORDER[a.urgency] ?? 9) - (URGENCY_ORDER[b.urgency] ?? 9);
      if (urgency !== 0) return urgency;
      return String(a.dueAt ?? '').localeCompare(String(b.dueAt ?? ''));
    });
  }, [allItems, selectedKind]);

  const selectedMeta = selectedKind === 'ALL' ? null : KINDS.find(kind => kind.key === selectedKind) ?? null;

  const openItem = (item: WorkbenchItemDto) => {
    const fallback = item.orderId
      ? buildV1DeepLink({ tab: 'orders', order: item.orderId })
      : buildV1DeepLink({ tab: 'notifications' });
    const link = item.link && isSafeDeepLink(item.link) ? item.link : fallback;
    if (!resolveNotificationTarget(link) && !isSafeDeepLink(link)) return;
    setNotice('');
    if (onNavigate) onNavigate(link);
    else window.location.assign(link);
  };

  const itemTitle = (item: WorkbenchItemDto) => (zh ? item.titleZh || item.title : item.title);

  return (
    <div data-testid="workbench-view" className="space-y-4">
      <PageHeader
        title={scopeAll ? t('My workbench — team scope', '我的工作台 — 团队范围') : t('My workbench', '我的工作台')}
        eyebrow={t('To-dos', '待办')}
        description={
          scopeAll
            ? t(
                'To-dos are derived from real business state across your authorised scope (managers/highest administrators see all orders plus approval queues). Reading notifications never completes a to-do; counts update as the underlying state changes.',
                '待办由授权范围内的真实业务状态派生（经理/最高管理员可见全部订单及审批队列）。已读通知不会完成待办；待办计数随真实状态变化。'
              )
            : t(
                'To-dos are derived from real business state for your currently assigned customers: pending confirmation, price approvals, payment/settlement, reservations expiring or overdue, dispatch and customer follow-ups. Reading notifications never completes a to-do.',
                '待办由当前负责客户的真实业务状态派生：待确认、待改价审批、待收款/核销、预留将到期/超期、待发货与客户跟进。已读通知不会完成待办。'
              )
        }
        meta={
          <>
            <span data-testid="workbench-scope">
              {t('Scope', '范围')}: {data?.scope === 'all' ? t('Team / all orders', '团队 / 全部订单') : t('My customers', '我的客户')}
            </span>
            {data?.generatedAt && (
              <span data-testid="workbench-asof">
                {t('Data as of', '数据截至')} {formatAsOf(data.generatedAt, zh)}
              </span>
            )}
            {data?.counts && (
              <span data-testid="workbench-total">
                {t('Total open to-dos', '待办合计')}: {counts.total ?? 0}
              </span>
            )}
          </>
        }
        actions={
          <button
            type="button"
            onClick={() => {
              setNotice('');
              state.reload();
            }}
            disabled={state.loading}
            data-testid="workbench-refresh"
            className="fo-btn inline-flex min-h-[42px] items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${state.loading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
            {t('Refresh', '刷新')}
          </button>
        }
      />

      {notice && (
        <InlineAlert tone="info" live="polite" testId="workbench-notice">
          {notice}
        </InlineAlert>
      )}

      {state.error && !data ? (
        <ErrorState
          title={t('Workbench could not be loaded', '工作台加载失败')}
          message={opsErrorMessage(state.error, ti)}
          technicalDetail={errorTechnical(state.error)}
          onRetry={state.reload}
          testId="workbench-error"
        />
      ) : (
        <>
          {state.error && data && (
            <InlineAlert tone="warning" testId="workbench-stale-warning">
              {t(
                'Refreshing failed; showing the last loaded counts. Retry to get up-to-date to-dos.',
                '刷新失败，当前显示上次加载的计数；请重试获取最新待办。'
              )}
            </InlineAlert>
          )}

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-4" data-testid="workbench-cards">
            {visibleKinds.map(kind => {
              const count = counts[kind.key] ?? 0;
              const active = selectedKind === kind.key;
              return (
                <button
                  key={kind.key}
                  type="button"
                  onClick={() => setSelectedKind(current => (current === kind.key ? 'ALL' : kind.key))}
                  aria-pressed={active}
                  data-testid={`workbench-card-${kind.key}`}
                  className={`fo-card flex flex-col items-start gap-1.5 p-3 text-left transition-colors ${
                    active ? '!border-[var(--orange)] ring-2 ring-[rgba(255,104,30,0.18)]' : 'hover:border-[var(--muted)]'
                  }`}
                >
                  <span className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--muted)]">
                    <span className={count > 0 ? 'text-[var(--orange-deep)]' : 'text-[var(--muted)]'}>{kind.icon}</span>
                    {zh ? kind.zh : kind.en}
                  </span>
                  <span
                    className={`text-2xl font-extrabold leading-none ${count > 0 ? 'text-[var(--ink)]' : 'text-[var(--muted)]'}`}
                    data-testid={`workbench-count-${kind.key}`}
                  >
                    {state.loading && !data ? '…' : count}
                  </span>
                  {kind.subsetOf && (
                    <span className="text-[10px] leading-snug text-[var(--muted)]">
                      {t('Subset of awaiting dispatch; not added to the total again.', '属于“待发货”的子集，不重复计入合计。')}
                    </span>
                  )}
                  {kind.key === 'price_approval' && count > 0 && (
                    <span className="text-[10px] leading-snug text-[var(--muted)]">
                      {t('Click to review in the list below.', '点击后在下方清单查看。')}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <FilterBar
            testId="workbench-filter"
            active={
              selectedMeta
                ? [{ key: 'kind', label: zh ? selectedMeta.zh : selectedMeta.en, onRemove: () => setSelectedKind('ALL') }]
                : []
            }
            onClear={() => setSelectedKind('ALL')}
            clearLabel={t('Show all to-dos', '显示全部待办')}
            resultCount={{
              visible: items.length,
              total: allItems.length,
              label: (visible, total) => (zh ? `显示 ${visible} / ${total} 条待办` : `${visible} of ${total} to-dos`),
            }}
            actions={
              selectedKind !== 'ALL' ? (
                <button
                  type="button"
                  onClick={() => setSelectedKind('ALL')}
                  data-testid="workbench-clear-filter"
                  className="fo-btn min-h-[42px]"
                >
                  {t('Show all', '显示全部')}
                </button>
              ) : undefined
            }
          />

          {state.loading && !data ? (
            <div className="fo-card py-10 text-center text-xs text-[var(--muted)]" data-testid="workbench-loading">
              {t('Loading workbench…', '正在加载工作台…')}
            </div>
          ) : items.length === 0 ? (
            <EmptyState
              icon={<CheckCircle2 className="h-5 w-5" />}
              title={
                selectedMeta
                  ? t(`No open items in “${selectedMeta.en}”`, `“${selectedMeta.zh}”暂无待处理事项`)
                  : t('No open to-dos right now', '当前没有待处理事项')
              }
              description={
                selectedMeta
                  ? t('Clear the filter to see other to-dos.', '清除筛选可查看其他待办。')
                  : t('New items appear automatically as orders, approvals, payments, reservations and follow-ups become due.', '当订单、审批、收款、预留与跟进到期时，待办会自动出现。')
              }
              action={
                selectedMeta
                  ? { label: t('Show all to-dos', '显示全部待办'), onClick: () => setSelectedKind('ALL') }
                  : { label: t('Refresh', '刷新'), onClick: state.reload }
              }
              testId="workbench-empty"
            />
          ) : (
            <ul className="space-y-2.5" data-testid="workbench-list">
              {items.map(item => {
                const meta = KINDS.find(kind => kind.key === item.kind);
                return (
                  <li
                    key={item.id}
                    data-testid={`workbench-todo-${item.id}`}
                    className="fo-card flex flex-wrap items-start justify-between gap-3 p-3.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[var(--orange-deep)]" aria-hidden="true">
                          {meta?.icon ?? <ListChecks className="h-4 w-4" />}
                        </span>
                        <span className="min-w-0 break-words text-sm font-bold">{itemTitle(item)}</span>
                        <StatusBadge
                          value={item.urgency}
                          label={
                            item.urgency === 'overdue'
                              ? t('Overdue', '已超期')
                              : item.urgency === 'due_soon'
                                ? t('Due soon', '即将到期')
                                : t('Normal', '正常')
                          }
                          tone={item.urgency === 'overdue' ? 'danger' : item.urgency === 'due_soon' ? 'warning' : 'neutral'}
                          testId={`workbench-urgency-${item.id}`}
                        />
                        <span className="rounded bg-[var(--subtle-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--ink-soft)]">
                          {meta ? (zh ? meta.zh : meta.en) : item.kind}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--muted)]">
                        {item.orderNo && (
                          <span>
                            {t('Order', '订单')}: <span className="font-mono font-semibold text-[var(--ink-soft)]">{item.orderNo}</span>
                          </span>
                        )}
                        {item.customerName && (
                          <span>
                            {t('Customer', '客户')}: {item.customerName}
                          </span>
                        )}
                        {item.dueAt && (
                          <span>
                            {t('Due', '截止')}: {formatDateTime(item.dueAt, zh)}
                          </span>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => openItem(item)}
                      data-testid={`workbench-open-${item.id}`}
                      className="fo-btn fo-btn-primary inline-flex min-h-[40px] items-center gap-1.5"
                    >
                      {item.orderId ? t('Open order', '打开订单') : t('Open list', '打开清单')}
                      <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          <p className="text-[11px] leading-relaxed text-[var(--muted)]" data-testid="workbench-note">
            {t(
              'To-dos are derived from real state and disappear automatically when the underlying work is done (confirmed, reconciled, dispatched, followed up). Marking notifications as read does not complete them. Overdue reservations keep their lock; they are never released automatically.',
              '待办由真实状态派生，业务完成（已确认、已核销、已出库、已跟进）后自动消失。标记通知已读不会完成待办。超期预留保留锁定，不会自动释放。'
            )}
          </p>
        </>
      )}
    </div>
  );
};
