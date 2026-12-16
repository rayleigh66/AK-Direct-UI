import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Edit3,
  History,
  Lock,
  MessageSquareText,
  Phone,
  Plus,
  RefreshCw,
  Search,
  StickyNote,
  Users,
  Eye,
} from 'lucide-react';
import type { AuthUserDto } from '../../../auth/api';
import { useInternalLanguage } from '../../internalLanguage';
import {
  completeFollowup,
  createCustomerNote,
  createFollowup,
  getAnalyticsCustomers,
  listCustomerNoteVersions,
  listCustomerNotesForInternal,
  listFollowups,
  updateCustomerNote,
  updateFollowup,
} from '../../api/v1Analytics';
import { listCompanyOptionsForAdmin, listCompanyOptionsForSales } from '../../api/v1Ops';
import type { CustomerCompanyOptionDto } from '../../typesV1Ops';
import type {
  CustomerActivityStatus,
  CustomerNoteDto,
  FollowupDto,
  FollowupType,
  NoteVersionDto,
  NoteVisibility,
} from '../../typesV1Analytics';
import { PageHeader } from '../../components/v1Ops/PageHeader';
import { SectionCard } from '../../components/v1Ops/SectionCard';
import { Tabs } from '../../components/v1Ops/Tabs';
import { Modal } from '../../components/v1Ops/Modal';
import { FormField } from '../../components/v1Ops/FormField';
import { StatusBadge, type StatusTone } from '../../components/v1Ops/StatusBadge';
import { EmptyState, ErrorState, InlineAlert, PermissionNotice } from '../../components/v1Ops/states';
import { useAsyncData } from '../../components/v1Ops/useAsyncData';
import { errorTechnical, opsErrorMessage } from '../../components/v1Ops/errors';
import { formatDateOnly, formatUtcDateTime } from './period';

export interface FollowUpsViewProps {
  user: AuthUserDto;
  /**
   * Deep-link `/?tab=followups&customer=<companyId>`: preselects the customer.
   * A customer that is no longer in the caller's scope (e.g. after a transfer)
   * is reported as unavailable — no follow-ups or notes are shown.
   */
  initialCompanyId?: string | null;
  onNavigate?: (link: string) => void;
}

type TabKey = 'followups' | 'notes';
type FollowupStatusFilter = 'ALL' | 'OPEN' | 'DONE' | 'CANCELLED';
type NoteVisibilityFilter = 'ALL' | 'INTERNAL' | 'CUSTOMER';

const FOLLOWUP_TYPES: FollowupType[] = ['CALL', 'EMAIL', 'VISIT', 'MESSAGE', 'OTHER'];

function followupTypeLabel(type: string, t: (en: string, cn: string) => string): string {
  switch (type) {
    case 'CALL':
      return t('Call', '电话');
    case 'EMAIL':
      return t('Email', '邮件');
    case 'VISIT':
      return t('Visit', '拜访');
    case 'MESSAGE':
      return t('Message', '消息');
    case 'OTHER':
      return t('Other', '其他');
    default:
      return type;
  }
}

function activityMeta(value: CustomerActivityStatus | string | null, t: (en: string, cn: string) => string): { label: string; tone: StatusTone } {
  switch (value) {
    case 'NEW':
      return { label: t('New (no confirmed purchase)', '新客户（暂无确认采购）'), tone: 'info' };
    case 'ACTIVE':
      return { label: t('Active', '活跃'), tone: 'success' };
    case 'AT_RISK':
      return { label: t('At risk', '有流失风险'), tone: 'warning' };
    case 'DORMANT':
      return { label: t('Dormant', '沉睡'), tone: 'danger' };
    default:
      return { label: t('N/A', '暂无数据'), tone: 'neutral' };
  }
}

function dateInputValue(iso: string | null | undefined): string {
  if (!iso) return '';
  return formatDateOnly(iso);
}

function dateInputToIso(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T09:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

/**
 * P31 customer follow-ups and notes (internal CRM).
 *
 * - Follow-ups: create/edit/complete; next-contact date with overdue/due-soon
 *   indicators. Due reminders are delivered as in-app notifications
 *   (`/?tab=followups`); reading a notification never completes a follow-up.
 * - Notes: internal-only vs customer-visible, each edit keeps a full version
 *   history (`changeNote`, author, timestamp). Customer-visible notes are the
 *   only ones exposed to customers (`GET /api/customer/notes`); internal notes
 *   are never exposed.
 * - Scope: sales only see currently assigned customers (after a transfer the
 *   former owner gets 404 `company_not_found` → shown as unavailable); managers
 *   and the highest administrator see the business-wide scope.
 * - Customer activity (active / at risk / dormant) comes from the analytics
 *   customers report and is classification only — it never changes the tier.
 */
export const FollowUpsView: React.FC<FollowUpsViewProps> = ({ user, initialCompanyId, onNavigate }) => {
  const { t: ti, language } = useInternalLanguage();
  const zh = language === 'zh';
  const t = (en: string, cn: string) => ti(en, cn);
  const can = (permission: string) => user.permissions.includes(permission);
  const canWrite = can('followups.write');
  const allScope = can('orders.read_all') || can('sales.read_all');
  const scope = allScope ? 'all' : 'self';

  const [tab, setTab] = useState<TabKey>('followups');
  const [companyId, setCompanyId] = useState('');
  const [initialMissing, setInitialMissing] = useState(false);
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const [followupFilter, setFollowupFilter] = useState<FollowupStatusFilter>('ALL');
  const [noteFilter, setNoteFilter] = useState<NoteVisibilityFilter>('ALL');

  const companiesState = useAsyncData<CustomerCompanyOptionDto[]>(
    () => (allScope ? listCompanyOptionsForAdmin() : listCompanyOptionsForSales()),
    [allScope],
    { enabled: canWrite }
  );
  const companies = companiesState.data ?? [];

  // Initial / fallback company selection. A deep-linked customer outside the
  // caller's scope stays unselected and shows a safe "unavailable" notice.
  useEffect(() => {
    if (!canWrite) return;
    if (companiesState.loading || companiesState.error) return;
    if (initialCompanyId) {
      const found = companies.find(company => company.id === initialCompanyId);
      if (found) {
        setCompanyId(found.id);
        setInitialMissing(false);
      } else {
        // Old owner / unknown customer: do not fall back to another customer's
        // data — keep the selection empty until the user picks a customer.
        setInitialMissing(true);
        setCompanyId('');
      }
      return;
    }
    if (!companyId || !companies.some(company => company.id === companyId)) {
      setCompanyId(companies[0]?.id ?? '');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companiesState.loading, companiesState.error, companies, initialCompanyId]);

  const selectedCompany = companies.find(company => company.id === companyId) ?? null;

  const followupsState = useAsyncData<FollowupDto[]>(
    () => listFollowups(scope, companyId, { status: followupFilter === 'ALL' ? undefined : followupFilter }),
    [scope, companyId, followupFilter],
    { enabled: canWrite && Boolean(companyId) && tab === 'followups' }
  );
  const notesState = useAsyncData<CustomerNoteDto[]>(
    () => listCustomerNotesForInternal(scope, companyId, { visibility: noteFilter === 'ALL' ? undefined : noteFilter }),
    [scope, companyId, noteFilter],
    { enabled: canWrite && Boolean(companyId) && tab === 'notes' }
  );
  const activityState = useAsyncData(
    async () => {
      if (!selectedCompany) return null;
      const code = selectedCompany.customerCode ?? selectedCompany.companyCode ?? '';
      const report = await getAnalyticsCustomers(scope, { q: code, pageSize: 10 });
      const row = report.rows.find(entry => entry.customerId === selectedCompany.id) ?? null;
      return { row, thresholds: report.thresholds ?? null };
    },
    [scope, selectedCompany?.id, selectedCompany?.customerCode],
    { enabled: canWrite && Boolean(selectedCompany) && can('analytics.read') }
  );

  const followups = followupsState.data ?? [];
  const notes = notesState.data ?? [];
  const activityRow = activityState.data?.row ?? null;
  const activityThresholds = activityState.data?.thresholds ?? null;

  /* ------------------------------ follow-up modal ------------------------ */
  const [followupModal, setFollowupModal] = useState<{ mode: 'create' } | { mode: 'edit'; followup: FollowupDto } | null>(null);
  const [fType, setFType] = useState<FollowupType>('CALL');
  const [fContent, setFContent] = useState('');
  const [fNext, setFNext] = useState('');
  const [fError, setFError] = useState('');
  const [fBusy, setFBusy] = useState(false);
  const [completingId, setCompletingId] = useState<string | null>(null);

  const openFollowupCreate = () => {
    setFollowupModal({ mode: 'create' });
    setFType('CALL');
    setFContent('');
    setFNext('');
    setFError('');
  };
  const openFollowupEdit = (followup: FollowupDto) => {
    setFollowupModal({ mode: 'edit', followup });
    setFType((FOLLOWUP_TYPES.includes(followup.followupType as FollowupType) ? followup.followupType : 'CALL') as FollowupType);
    setFContent(followup.content);
    setFNext(dateInputValue(followup.nextContactAt));
    setFError('');
  };

  const submitFollowup = async (event: React.FormEvent) => {
    event.preventDefault();
    if (fBusy || !companyId || !followupModal) return;
    const content = fContent.trim();
    if (!content) {
      setFError(t('Enter the follow-up content (1–2000 characters).', '请填写跟进内容（1–2000 字符）。'));
      return;
    }
    const nextContactAt = fNext ? dateInputToIso(fNext) : null;
    if (fNext && !nextContactAt) {
      setFError(t('Enter a valid next-contact date.', '请输入有效的下次联系日期。'));
      return;
    }
    setFError('');
    setFBusy(true);
    try {
      if (followupModal.mode === 'create') {
        await createFollowup(scope, companyId, { followupType: fType, content, nextContactAt });
        setNotice(t('Follow-up created.', '跟进记录已创建。'));
      } else {
        await updateFollowup(scope, companyId, followupModal.followup.id, {
          followupType: fType,
          content,
          nextContactAt,
        });
        setNotice(t('Follow-up updated.', '跟进记录已更新。'));
      }
      setFollowupModal(null);
      setActionError('');
      followupsState.reload();
    } catch (err) {
      setFError(opsErrorMessage(err, ti));
    } finally {
      setFBusy(false);
    }
  };

  const complete = async (followup: FollowupDto) => {
    if (completingId) return;
    setCompletingId(followup.id);
    setActionError('');
    setNotice('');
    try {
      await completeFollowup(scope, followup.id);
      setNotice(t('Follow-up completed. Due reminders stop; reading notifications never completed it — this action did.', '跟进已完成；到期提醒将停止。已读通知不会完成跟进，只有此操作才会。'));
      followupsState.reload();
    } catch (err) {
      setActionError(opsErrorMessage(err, ti));
    } finally {
      setCompletingId(null);
    }
  };

  /* -------------------------------- note modal --------------------------- */
  const [noteModal, setNoteModal] = useState<{ mode: 'create' } | { mode: 'edit'; note: CustomerNoteDto } | null>(null);
  const [nVisibility, setNVisibility] = useState<NoteVisibility>('INTERNAL');
  const [nContent, setNContent] = useState('');
  const [nChangeNote, setNChangeNote] = useState('');
  const [nError, setNError] = useState('');
  const [nBusy, setNBusy] = useState(false);

  const openNoteCreate = () => {
    setNoteModal({ mode: 'create' });
    setNVisibility('INTERNAL');
    setNContent('');
    setNChangeNote('');
    setNError('');
  };
  const openNoteEdit = (note: CustomerNoteDto) => {
    setNoteModal({ mode: 'edit', note });
    setNVisibility(note.visibility);
    setNContent(note.content);
    setNChangeNote('');
    setNError('');
  };

  const submitNote = async (event: React.FormEvent) => {
    event.preventDefault();
    if (nBusy || !companyId || !noteModal) return;
    const content = nContent.trim();
    if (!content) {
      setNError(t('Enter the note content.', '请填写备注内容。'));
      return;
    }
    setNError('');
    setNBusy(true);
    try {
      if (noteModal.mode === 'create') {
        await createCustomerNote(scope, companyId, {
          visibility: nVisibility,
          content,
          ...(nChangeNote.trim() ? { changeNote: nChangeNote.trim() } : {}),
        });
        setNotice(
          nVisibility === 'CUSTOMER'
            ? t('Customer-visible note created. Customers can see it; internal notes stay hidden from customers.', '已创建客户可见备注；客户可查看，内部备注不会对客户展示。')
            : t('Internal-only note created. It is never shown to customers.', '已创建仅内部可见备注，不会向客户展示。')
        );
      } else {
        await updateCustomerNote(scope, companyId, noteModal.note.id, {
          content,
          ...(nChangeNote.trim() ? { changeNote: nChangeNote.trim() } : {}),
        });
        setNotice(t('Note updated; the previous content is preserved in the version history.', '备注已更新；原内容保留在版本历史中。'));
      }
      setNoteModal(null);
      setActionError('');
      notesState.reload();
    } catch (err) {
      setNError(opsErrorMessage(err, ti));
    } finally {
      setNBusy(false);
    }
  };

  /* ------------------------------ version history ------------------------ */
  const [versionsTarget, setVersionsTarget] = useState<CustomerNoteDto | null>(null);
  const [versions, setVersions] = useState<NoteVersionDto[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [versionsError, setVersionsError] = useState('');

  const openVersions = async (note: CustomerNoteDto) => {
    setVersionsTarget(note);
    setVersions([]);
    setVersionsError('');
    setVersionsLoading(true);
    try {
      setVersions(await listCustomerNoteVersions(scope, note.companyId, note.id));
    } catch (err) {
      setVersionsError(opsErrorMessage(err, ti));
    } finally {
      setVersionsLoading(false);
    }
  };

  const refresh = () => {
    setNotice('');
    setActionError('');
    if (tab === 'followups') followupsState.reload();
    else notesState.reload();
    activityState.reload();
  };

  const nowMs = Date.now();
  const dueMeta = (followup: FollowupDto): { label: string; tone: StatusTone; overdue: boolean } | null => {
    if (followup.status !== 'OPEN' || !followup.nextContactAt) return null;
    const due = new Date(followup.nextContactAt).getTime();
    if (!Number.isFinite(due)) return null;
    const diffHours = (due - nowMs) / 3_600_000;
    if (diffHours < 0) return { label: t('Overdue', '已逾期'), tone: 'danger', overdue: true };
    if (diffHours <= 72) return { label: t('Due soon', '即将到期'), tone: 'warning', overdue: false };
    return { label: t('Scheduled', '已安排'), tone: 'info', overdue: false };
  };

  const followupCounts = useMemo(() => {
    const open = followups.filter(item => item.status === 'OPEN').length;
    return { open };
  }, [followups]);

  if (!canWrite) {
    return (
      <PermissionNotice
        required="followups.write"
        testId="followups-permission-notice"
        message={t(
          'Customer follow-ups and notes require the followups.write permission. Sales can only access their currently assigned customers; managers and the highest administrator access the business-wide scope.',
          '客户跟进与备注需要 followups.write 权限。业务员只能访问当前归属客户；业务经理与最高管理员可访问业务范围。'
        )}
      />
    );
  }

  return (
    <div data-testid="followups-view" className="space-y-4">
      <PageHeader
        title={t('Customer follow-ups & notes', '客户跟进与备注')}
        eyebrow={t('P31 · CRM', 'P31 · 客户跟进')}
        description={t(
          'Plan follow-ups with next-contact dates, complete them explicitly, and keep internal-only or customer-visible notes with full version history. Due follow-ups generate in-app reminders; reading a reminder does not complete the follow-up. Customer activity is classification only and never changes the tier.',
          '安排带下次联系日期的跟进并显式完成；维护仅内部可见或客户可见的备注及完整版本历史。到期跟进会生成站内提醒；已读提醒不会完成跟进。客户活跃度仅用于分类，不改变客户等级。'
        )}
        meta={
          <>
            <span className="inline-flex items-center gap-1 font-semibold" data-testid="followups-scope-note">
              <Users className="h-3.5 w-3.5" aria-hidden="true" />
              {allScope
                ? t('Business-wide scope (manager / highest administrator)', '业务全范围（经理 / 最高管理员）')
                : t('Own scope only (currently assigned customers)', '仅本人范围（当前归属客户）')}
            </span>
            {onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('/?tab=analytics')}
                data-testid="followups-open-analytics"
                className="text-[11px] font-semibold underline underline-offset-2 hover:text-[var(--ink)]"
              >
                {t('Open business analytics', '打开经营分析')}
              </button>
            )}
          </>
        }
        actions={
          <button
            type="button"
            onClick={refresh}
            disabled={followupsState.loading || notesState.loading || companiesState.loading}
            data-testid="followups-refresh"
            className="fo-btn inline-flex min-h-[42px] items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${followupsState.loading || notesState.loading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
            {t('Refresh', '刷新')}
          </button>
        }
      />

      {notice && (
        <InlineAlert tone="success" live="polite" testId="followups-notice">
          {notice}
        </InlineAlert>
      )}
      {actionError && (
        <InlineAlert tone="danger" live="assertive" testId="followups-error">
          {actionError}
        </InlineAlert>
      )}
      {initialMissing && (
        <InlineAlert tone="warning" live="polite" testId="followups-company-not-found">
          {t(
            'The linked customer is not in your current scope (it may have been transferred) or no longer exists. Its follow-ups and notes are not shown.',
            '链接指向的客户不在你的当前归属范围内（可能已转交）或不存在；其跟进与备注不予显示。'
          )}
        </InlineAlert>
      )}

      {/* Customer selector + activity */}
      <section className="fo-card space-y-3 p-3 sm:p-4" data-testid="followups-company-bar">
        {companiesState.error ? (
          <ErrorState
            title={t('Customers could not be loaded', '客户列表加载失败')}
            message={opsErrorMessage(companiesState.error, ti)}
            technicalDetail={errorTechnical(companiesState.error)}
            onRetry={companiesState.reload}
            testId="followups-companies-error"
          />
        ) : companies.length === 0 && !companiesState.loading ? (
          <EmptyState
            icon={<Users className="h-5 w-5" />}
            title={t('No customers available', '暂无可跟进的客户')}
            description={
              allScope
                ? t('Create customer companies first; follow-ups and notes are managed per customer.', '请先创建客户公司；跟进与备注按客户维护。')
                : t('Only customers currently assigned to you are available. After a transfer, the former owner can no longer view them.', '仅显示当前归属你的客户；客户转交后原负责人将无法查看。')
            }
            testId="followups-no-companies"
          />
        ) : (
          <>
            <div className="flex flex-wrap items-end gap-3">
              <label className="block min-w-[220px] flex-1 text-[11px] font-semibold text-[var(--muted)]">
                {t('Customer company', '客户公司')}
                <select
                  value={companyId}
                  onChange={event => {
                    setCompanyId(event.target.value);
                    setNotice('');
                    setActionError('');
                    setInitialMissing(false);
                  }}
                  data-testid="followups-company-select"
                  className="fo-input mt-1"
                >
                  <option value="">{t('Select a customer company', '请选择客户公司')}</option>
                  {companies.map(company => (
                    <option key={company.id} value={company.id}>
                      {(company.customerCode ?? company.companyCode ?? company.id) + ' · ' + (company.shortName ?? company.id)}
                    </option>
                  ))}
                </select>
              </label>
              {selectedCompany && (
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--muted)]">
                  <span className="rounded-md bg-[var(--subtle-bg)] px-2 py-1 font-mono text-[10px]">
                    {selectedCompany.customerCode ?? selectedCompany.companyCode ?? selectedCompany.id}
                  </span>
                  {selectedCompany.status && <StatusBadge value={selectedCompany.status === 'suspended' ? 'suspended' : 'active'} />}
                  <button
                    type="button"
                    onClick={() => {
                      setNotice('');
                      activityState.reload();
                    }}
                    className="fo-btn inline-flex min-h-[34px] items-center gap-1 !px-2 !text-[10px]"
                    data-testid="followups-activity-refresh"
                  >
                    <Search className="h-3 w-3" aria-hidden="true" />
                    {t('Refresh activity', '刷新活跃度')}
                  </button>
                </div>
              )}
            </div>

            {selectedCompany && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)]/60 p-2.5" data-testid="followups-activity">
                {activityState.loading && !activityState.data ? (
                  <span className="text-[11px] text-[var(--muted)]">{t('Loading customer activity…', '正在加载客户活跃度…')}</span>
                ) : activityState.error ? (
                  <span className="text-[11px] text-[var(--muted)]">{t('Customer activity is not available right now.', '客户活跃度暂不可用。')}</span>
                ) : activityRow ? (
                  <>
                    <span className="text-[11px] font-semibold text-[var(--ink-soft)]">{t('Customer activity', '客户活跃度')}:</span>
                    <StatusBadge
                      value={activityRow.activityStatus}
                      label={activityMeta(activityRow.activityStatus, t).label}
                      tone={activityMeta(activityRow.activityStatus, t).tone}
                      testId="followups-activity-status"
                    />
                    <span className="text-[11px] text-[var(--muted)]">
                      {t('Last purchase', '最近采购')}: {formatDateOnly(activityRow.lastPurchaseAt)}
                      {activityRow.daysSinceLastPurchase !== null
                        ? ` (${t(`${activityRow.daysSinceLastPurchase} days ago`, `${activityRow.daysSinceLastPurchase} 天前`)})`
                        : ''}
                    </span>
                    <span className="text-[10px] text-[var(--muted)]">
                      {t(
                        `Thresholds: active ≤ ${activityThresholds?.activeDays ?? 'N/A'} days, dormant ≥ ${activityThresholds?.dormantDays ?? 'N/A'} days; classification only, never changes the tier.`,
                        `阈值：活跃 ≤ ${activityThresholds?.activeDays ?? 'N/A'} 天，沉睡 ≥ ${activityThresholds?.dormantDays ?? 'N/A'} 天；仅分类，不改变等级。`
                      )}
                    </span>
                  </>
                ) : (
                  <span className="text-[11px] text-[var(--muted)]" data-testid="followups-activity-na">
                    {t('No activity classification for this customer yet (N/A).', '该客户暂无活跃度分类数据（N/A）。')}
                  </span>
                )}
              </div>
            )}
          </>
        )}
      </section>

      {selectedCompany && (
        <>
          <Tabs
            tabs={[
              {
                key: 'followups',
                label: `${t('Follow-ups', '跟进记录')}${followupFilter === 'OPEN' ? ` (${followupCounts.open})` : ''}`,
                testId: 'followups-tab-followups',
              },
              { key: 'notes', label: t('Notes & versions', '备注与版本'), testId: 'followups-tab-notes' },
            ]}
            active={tab}
            onChange={next => {
              setTab(next as TabKey);
              setNotice('');
              setActionError('');
            }}
            ariaLabel={t('Customer CRM sections', '客户跟进分区')}
            testId="followups-tabs"
            actions={
              tab === 'followups' ? (
                <button
                  type="button"
                  onClick={openFollowupCreate}
                  data-testid="followup-create"
                  className="fo-btn fo-btn-primary inline-flex min-h-[40px] items-center gap-1.5"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  {t('New follow-up', '新建跟进')}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={openNoteCreate}
                  data-testid="note-create"
                  className="fo-btn fo-btn-primary inline-flex min-h-[40px] items-center gap-1.5"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  {t('New note', '新建备注')}
                </button>
              )
            }
          />

          {/* ------------------------------ Follow-ups --------------------- */}
          {tab === 'followups' && (
            <div role="tabpanel" id="v1ops-panel-followups" aria-labelledby="v1ops-tab-followups" className="space-y-3" data-testid="followups-panel">
              <div className="flex flex-wrap items-center gap-2">
                <label className="block text-[11px] font-semibold text-[var(--muted)]">
                  {t('Status', '状态')}
                  <select
                    value={followupFilter}
                    onChange={event => setFollowupFilter(event.target.value as FollowupStatusFilter)}
                    data-testid="followups-status-filter"
                    className="fo-input mt-0.5 !h-9 !min-h-[36px] !w-auto !py-1 !text-[11px]"
                  >
                    <option value="ALL">{t('All', '全部')}</option>
                    <option value="OPEN">{t('Open', '待跟进')}</option>
                    <option value="DONE">{t('Done', '已完成')}</option>
                    <option value="CANCELLED">{t('Cancelled', '已取消')}</option>
                  </select>
                </label>
                <span className="text-[10px] leading-relaxed text-[var(--muted)]">
                  {t(
                    'Reminders: due follow-ups generate in-app notifications (`/?tab=followups`). Reading a notification does not complete the follow-up — use “Complete”.',
                    '提醒：到期跟进会生成站内通知（`/?tab=followups`）。已读通知不会完成跟进，请使用“完成”。'
                  )}
                </span>
              </div>

              {followupsState.error ? (
                <ErrorState
                  title={t('Follow-ups could not be loaded', '跟进记录加载失败')}
                  message={opsErrorMessage(followupsState.error, ti)}
                  technicalDetail={errorTechnical(followupsState.error)}
                  onRetry={followupsState.reload}
                  testId="followups-error-state"
                />
              ) : followupsState.loading && !followupsState.data ? (
                <div className="fo-card py-8 text-center text-xs text-[var(--muted)]">{t('Loading follow-ups…', '正在加载跟进记录…')}</div>
              ) : followups.length === 0 ? (
                <EmptyState
                  icon={<Phone className="h-5 w-5" />}
                  title={
                    followupFilter === 'ALL'
                      ? t('No follow-ups for this customer yet', '该客户暂无跟进记录')
                      : t('No follow-ups in this status', '当前状态下暂无跟进记录')
                  }
                  description={t('Create a follow-up with an optional next-contact date; due reminders appear as in-app notifications.', '可新建跟进并设置下次联系日期；到期后会生成站内提醒。')}
                  action={{ label: t('New follow-up', '新建跟进'), onClick: openFollowupCreate, testId: 'followups-empty-create' }}
                  testId="followups-empty"
                />
              ) : (
                <ul className="space-y-2.5" data-testid="followups-list">
                  {followups.map(followup => {
                    const due = dueMeta(followup);
                    return (
                      <li key={followup.id} data-testid={`followup-card-${followup.id}`} className="fo-card p-3.5">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                            <span className="inline-flex items-center gap-1 rounded-md bg-[var(--subtle-bg)] px-2 py-0.5 text-[10px] font-bold text-[var(--ink-soft)]">
                              <Phone className="h-3 w-3" aria-hidden="true" />
                              {followupTypeLabel(followup.followupType, t)}
                            </span>
                            <StatusBadge
                              value={followup.status}
                              label={
                                followup.status === 'OPEN'
                                  ? t('Open', '待跟进')
                                  : followup.status === 'DONE'
                                    ? t('Done', '已完成')
                                    : t('Cancelled', '已取消')
                              }
                              tone={followup.status === 'OPEN' ? 'warning' : followup.status === 'DONE' ? 'success' : 'neutral'}
                              testId={`followup-status-${followup.id}`}
                            />
                            {due && (
                              <StatusBadge value={due.overdue ? 'overdue' : 'due_soon'} label={due.label} tone={due.tone} testId={`followup-due-${followup.id}`} />
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {followup.status === 'OPEN' && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => openFollowupEdit(followup)}
                                  data-testid={`followup-edit-${followup.id}`}
                                  className="fo-btn inline-flex min-h-[34px] items-center gap-1 !px-2.5 !text-[11px]"
                                >
                                  <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                                  {t('Edit', '编辑')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void complete(followup)}
                                  disabled={completingId !== null}
                                  data-testid={`followup-complete-${followup.id}`}
                                  className="fo-btn fo-btn-primary inline-flex min-h-[34px] items-center gap-1 !px-2.5 !text-[11px] disabled:opacity-50"
                                >
                                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                                  {completingId === followup.id ? t('Completing…', '完成中…') : t('Complete', '完成')}
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                        <p className="mt-2 whitespace-pre-wrap break-words text-xs leading-relaxed text-[var(--ink)]" dir="auto" data-testid={`followup-content-${followup.id}`}>
                          {followup.content}
                        </p>
                        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-[var(--muted)]">
                          <span>
                            {t('Owner', '归属业务员')}: {followup.salesName}
                          </span>
                          {followup.nextContactAt && (
                            <span className="inline-flex items-center gap-1">
                              <Clock className="h-3 w-3" aria-hidden="true" />
                              {t('Next contact', '下次联系')}: {formatDateOnly(followup.nextContactAt)}
                            </span>
                          )}
                          <span>
                            {t('Created by', '创建人')}: {followup.createdByLabel} · {formatUtcDateTime(followup.createdAt, zh)}
                          </span>
                          {followup.completedAt && (
                            <span>
                              {t('Completed at', '完成时间')}: {formatUtcDateTime(followup.completedAt, zh)}
                            </span>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}

          {/* -------------------------------- Notes ------------------------ */}
          {tab === 'notes' && (
            <div role="tabpanel" id="v1ops-panel-notes" aria-labelledby="v1ops-tab-notes" className="space-y-3" data-testid="notes-panel">
              <div className="flex flex-wrap items-center gap-2">
                <label className="block text-[11px] font-semibold text-[var(--muted)]">
                  {t('Visibility', '可见性')}
                  <select
                    value={noteFilter}
                    onChange={event => setNoteFilter(event.target.value as NoteVisibilityFilter)}
                    data-testid="notes-visibility-filter"
                    className="fo-input mt-0.5 !h-9 !min-h-[36px] !w-auto !py-1 !text-[11px]"
                  >
                    <option value="ALL">{t('All notes', '全部备注')}</option>
                    <option value="INTERNAL">{t('Internal only', '仅内部可见')}</option>
                    <option value="CUSTOMER">{t('Customer visible', '客户可见')}</option>
                  </select>
                </label>
                <span className="text-[10px] leading-relaxed text-[var(--muted)]">
                  {t(
                    'Only customer-visible notes are exposed to customers. Internal-only notes never leave the internal UI. Every edit appends a full version (content, change note, author, time).',
                    '仅“客户可见”备注会向客户展示；内部备注不会离开内部界面。每次修改都会追加完整版本（内容、修改说明、修改人、时间）。'
                  )}
                </span>
              </div>

              {notesState.error ? (
                <ErrorState
                  title={t('Notes could not be loaded', '备注加载失败')}
                  message={opsErrorMessage(notesState.error, ti)}
                  technicalDetail={errorTechnical(notesState.error)}
                  onRetry={notesState.reload}
                  testId="notes-error-state"
                />
              ) : notesState.loading && !notesState.data ? (
                <div className="fo-card py-8 text-center text-xs text-[var(--muted)]">{t('Loading notes…', '正在加载备注…')}</div>
              ) : notes.length === 0 ? (
                <EmptyState
                  icon={<StickyNote className="h-5 w-5" />}
                  title={noteFilter === 'ALL' ? t('No notes for this customer yet', '该客户暂无备注') : t('No notes with this visibility', '当前可见性下暂无备注')}
                  description={t('Keep internal context or customer-visible information with a version history.', '可记录内部信息或客户可见信息，并保留版本历史。')}
                  action={{ label: t('New note', '新建备注'), onClick: openNoteCreate, testId: 'notes-empty-create' }}
                  testId="notes-empty"
                />
              ) : (
                <ul className="space-y-2.5" data-testid="notes-list">
                  {notes.map(note => (
                    <li key={note.id} data-testid={`note-card-${note.id}`} className="fo-card p-3.5">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {note.visibility === 'CUSTOMER' ? (
                            <span className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-bold text-sky-900" data-testid={`note-visibility-${note.id}`}>
                              <Eye className="h-3 w-3" aria-hidden="true" />
                              {t('Customer visible', '客户可见')}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-700" data-testid={`note-visibility-${note.id}`}>
                              <Lock className="h-3 w-3" aria-hidden="true" />
                              {t('Internal only', '仅内部可见')}
                            </span>
                          )}
                          <span className="rounded-md bg-[var(--subtle-bg)] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[var(--ink-soft)]" data-testid={`note-version-badge-${note.id}`}>
                            v{note.version}
                          </span>
                          {note.orderId && (
                            <span className="font-mono text-[10px] text-[var(--muted)]">
                              {t('Order', '订单')}: {note.orderId}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void openVersions(note)}
                            data-testid={`note-versions-${note.id}`}
                            className="fo-btn inline-flex min-h-[34px] items-center gap-1 !px-2.5 !text-[11px]"
                          >
                            <History className="h-3.5 w-3.5" aria-hidden="true" />
                            {t('History', '版本历史')}
                          </button>
                          <button
                            type="button"
                            onClick={() => openNoteEdit(note)}
                            data-testid={`note-edit-${note.id}`}
                            className="fo-btn inline-flex min-h-[34px] items-center gap-1 !px-2.5 !text-[11px]"
                          >
                            <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                            {t('Edit', '编辑')}
                          </button>
                        </div>
                      </div>
                      <p className="mt-2 whitespace-pre-wrap break-words text-xs leading-relaxed text-[var(--ink)]" dir="auto" data-testid={`note-content-${note.id}`}>
                        {note.content}
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-[var(--muted)]">
                        <span>
                          {t('Created by', '创建人')}: {note.createdByLabel} · {formatUtcDateTime(note.createdAt, zh)}
                        </span>
                        {note.updatedByLabel && (
                          <span>
                            {t('Updated by', '修改人')}: {note.updatedByLabel} · {formatUtcDateTime(note.updatedAt, zh)}
                          </span>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}

      {/* Follow-up create/edit modal */}
      <Modal
        open={followupModal !== null}
        onClose={() => {
          if (!fBusy) setFollowupModal(null);
        }}
        title={followupModal?.mode === 'edit' ? t('Edit follow-up', '编辑跟进') : t('New follow-up', '新建跟进')}
        description={t(
          'Next-contact date is optional; a due follow-up sends an in-app reminder (`/?tab=followups`). Completing the follow-up stops reminders; marking a notification read does not.',
          '下次联系日期可选；到期后发送站内提醒（`/?tab=followups`）。完成跟进后提醒停止；标记通知已读不会完成跟进。'
        )}
        size="md"
        busy={fBusy}
        testId="followup-modal"
        footer={
          <>
            <button type="button" onClick={() => setFollowupModal(null)} disabled={fBusy} className="fo-btn min-h-[42px] disabled:opacity-50">
              {t('Cancel', '取消')}
            </button>
            <button type="submit" form="followup-form" disabled={fBusy} data-testid="followup-form-submit" className="fo-btn fo-btn-primary min-h-[42px] disabled:opacity-50">
              {fBusy ? t('Saving…', '保存中…') : t('Save follow-up', '保存跟进')}
            </button>
          </>
        }
      >
        <form id="followup-form" onSubmit={submitFollowup} className="space-y-3" noValidate>
          <FormField id="followup-form-type" label={t('Type', '跟进方式')} required>
            <select id="followup-form-type" value={fType} onChange={event => setFType(event.target.value as FollowupType)} data-testid="followup-form-type" className="fo-input">
              {FOLLOWUP_TYPES.map(type => (
                <option key={type} value={type}>
                  {followupTypeLabel(type, t)}
                </option>
              ))}
            </select>
          </FormField>
          <FormField id="followup-form-content" label={t('Content', '跟进内容')} required hint={t('1–2000 characters. Kept verbatim (not translated).', '1–2000 字符；按原文保存，不翻译。')}>
            <textarea
              id="followup-form-content"
              value={fContent}
              onChange={event => setFContent(event.target.value)}
              maxLength={2000}
              rows={4}
              dir="auto"
              data-testid="followup-form-content"
              className="fo-input min-h-[96px] resize-y"
            />
          </FormField>
          <FormField id="followup-form-next" label={t('Next contact date (optional)', '下次联系日期（可选）')} hint={t('Stored as 09:00 UTC on the chosen date; displayed as a date in UTC. Leave empty to clear.', '按所选日期 09:00 UTC 存储，以 UTC 日期展示；留空表示清除。')}>
            <input
              id="followup-form-next"
              type="date"
              value={fNext}
              onChange={event => setFNext(event.target.value)}
              data-testid="followup-form-next"
              className="fo-input"
            />
          </FormField>
          {fError && (
            <InlineAlert tone="danger" live="assertive" testId="followup-form-error">
              {fError}
            </InlineAlert>
          )}
        </form>
      </Modal>

      {/* Note create/edit modal */}
      <Modal
        open={noteModal !== null}
        onClose={() => {
          if (!nBusy) setNoteModal(null);
        }}
        title={noteModal?.mode === 'edit' ? t('Edit note', '编辑备注') : t('New note', '新建备注')}
        description={
          noteModal?.mode === 'edit'
            ? t(
                'Saving appends a new version; the previous content, change note, author and time stay in the history. Visibility cannot be changed after creation.',
                '保存后会追加新版本；原内容、修改说明、修改人与时间保留在版本历史中。创建后不可更改可见性。'
              )
            : t(
                'Internal-only notes are never shown to customers. Customer-visible notes are exposed to the customer company only. User text is stored verbatim (not translated).',
                '“仅内部可见”备注不会向客户展示；“客户可见”备注仅向本企业客户展示。用户输入按原文保存，不翻译。'
              )
        }
        size="md"
        busy={nBusy}
        testId="note-modal"
        footer={
          <>
            <button type="button" onClick={() => setNoteModal(null)} disabled={nBusy} className="fo-btn min-h-[42px] disabled:opacity-50">
              {t('Cancel', '取消')}
            </button>
            <button type="submit" form="note-form" disabled={nBusy} data-testid="note-form-submit" className="fo-btn fo-btn-primary min-h-[42px] disabled:opacity-50">
              {nBusy ? t('Saving…', '保存中…') : t('Save note', '保存备注')}
            </button>
          </>
        }
      >
        <form id="note-form" onSubmit={submitNote} className="space-y-3" noValidate>
          {noteModal?.mode === 'create' && (
            <FormField id="note-form-visibility" label={t('Visibility', '可见性')} required hint={t('Choose carefully: customer-visible notes are exposed to the customer company.', '请谨慎选择：客户可见备注会向客户企业展示。')}>
              <select
                id="note-form-visibility"
                value={nVisibility}
                onChange={event => setNVisibility(event.target.value as NoteVisibility)}
                data-testid="note-form-visibility"
                className="fo-input"
              >
                <option value="INTERNAL">{t('Internal only (hidden from customers)', '仅内部可见（客户不可见）')}</option>
                <option value="CUSTOMER">{t('Customer visible', '客户可见')}</option>
              </select>
            </FormField>
          )}
          <FormField id="note-form-content" label={t('Content', '备注内容')} required hint={t('1–5000 characters; kept verbatim.', '1–5000 字符；按原文保存。')}>
            <textarea
              id="note-form-content"
              value={nContent}
              onChange={event => setNContent(event.target.value)}
              maxLength={5000}
              rows={5}
              dir="auto"
              data-testid="note-form-content"
              className="fo-input min-h-[112px] resize-y"
            />
          </FormField>
          <FormField id="note-form-change" label={t('Change note (optional)', '修改说明（可选）')} hint={t('Stored with this version in the history (max 500 characters).', '与本次版本一同记录到历史中（最多 500 字符）。')}>
            <input
              id="note-form-change"
              value={nChangeNote}
              onChange={event => setNChangeNote(event.target.value)}
              maxLength={500}
              data-testid="note-form-change"
              className="fo-input"
              autoComplete="off"
            />
          </FormField>
          {nError && (
            <InlineAlert tone="danger" live="assertive" testId="note-form-error">
              {nError}
            </InlineAlert>
          )}
        </form>
      </Modal>

      {/* Note version history modal */}
      <Modal
        open={versionsTarget !== null}
        onClose={() => setVersionsTarget(null)}
        title={t('Note version history', '备注版本历史')}
        description={
          versionsTarget
            ? `${versionsTarget.visibility === 'CUSTOMER' ? t('Customer visible', '客户可见') : t('Internal only', '仅内部可见')} · ${t('current version', '当前版本')} v${versionsTarget.version}`
            : undefined
        }
        size="md"
        testId="note-versions-modal"
        footer={
          <button type="button" onClick={() => setVersionsTarget(null)} className="fo-btn min-h-[42px]">
            {t('Close', '关闭')}
          </button>
        }
      >
        {versionsLoading ? (
          <div className="py-8 text-center text-xs text-[var(--muted)]">{t('Loading version history…', '正在加载版本历史…')}</div>
        ) : versionsError ? (
          <ErrorState message={versionsError} onRetry={() => versionsTarget && void openVersions(versionsTarget)} testId="note-versions-error" />
        ) : versions.length === 0 ? (
          <EmptyState title={t('No version history', '暂无版本历史')} testId="note-versions-empty" />
        ) : (
          <ol className="space-y-2.5" data-testid="note-versions-list">
            {[...versions]
              .sort((a, b) => b.version - a.version)
              .map(version => (
                <li key={version.version} className="rounded-xl border border-[var(--line)] p-3" data-testid={`note-version-${version.version}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-md bg-[var(--subtle-bg)] px-1.5 py-0.5 font-mono text-[10px] font-bold">v{version.version}</span>
                    {version.version === versionsTarget?.version && <StatusBadge value="active" label={t('Current', '当前')} tone="success" />}
                    <span className="text-[10px] text-[var(--muted)]">
                      {version.changedByLabel} · {formatUtcDateTime(version.createdAt, zh)}
                    </span>
                  </div>
                  {version.changeNote && (
                    <div className="mt-1 text-[11px] text-[var(--muted)]">
                      {t('Change note', '修改说明')}: {version.changeNote}
                    </div>
                  )}
                  <p className="mt-1.5 whitespace-pre-wrap break-words text-xs leading-relaxed text-[var(--ink)]" dir="auto">
                    {version.content}
                  </p>
                </li>
              ))}
          </ol>
        )}
      </Modal>
    </div>
  );
};
