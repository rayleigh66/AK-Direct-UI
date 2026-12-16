import React, { useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  Building2,
  CheckCircle2,
  ClipboardList,
  RefreshCw,
  ShieldCheck,
  UserCheck,
  XCircle,
} from 'lucide-react';
import type { AuthUserDto } from '../../../auth/api';
import { useInternalLanguage } from '../../internalLanguage';
import {
  assignCompanySalesperson,
  decideCustomerAccountRequest,
  listAdminCustomerRequests,
  listAdminOrderDeleteRequests,
  listCompanyOptionsForAdmin,
  listCompanyOptionsForSales,
  listSalesAssignmentHistory,
  listSalesCustomerRequests,
  listSalesOrderDeleteRequests,
  listSalespersonOptions,
  setCustomerCompanyStatus,
  submitCustomerRequest,
} from '../../api/v1Ops';
import {
  getPendingOrderImpact,
  grantBuyerAuthorization,
  listBuyerAuthorizations,
  listConfirmerAccountCompanies,
  revokeBuyerAuthorization,
} from '../../api';
import type {
  BuyerAuthorizationDto,
  ConfirmerAccountCompanyDto,
  OrderImpactDto,
} from '../../types';
import type {
  CustomerAccountRequestDto,
  CustomerCompanyOptionDto,
  SalesAssignmentHistoryDto,
  SalespersonOptionDto,
} from '../../typesV1Ops';
import { PageHeader } from '../../components/v1Ops/PageHeader';
import { SectionCard } from '../../components/v1Ops/SectionCard';
import { Tabs } from '../../components/v1Ops/Tabs';
import { DataTable } from '../../components/v1Ops/DataTable';
import { FilterBar } from '../../components/v1Ops/FilterBar';
import { Modal } from '../../components/v1Ops/Modal';
import { ConfirmDialog } from '../../components/v1Ops/ConfirmDialog';
import { FormField } from '../../components/v1Ops/FormField';
import { StatusBadge } from '../../components/v1Ops/StatusBadge';
import { EmptyState, ErrorState, InlineAlert, PermissionNotice } from '../../components/v1Ops/states';
import { CredentialDeliveryDialog } from '../../components/v1Ops/CredentialDeliveryDialog';
import { useAsyncData } from '../../components/v1Ops/useAsyncData';
import { useStepUp, isStepUpCancelled } from '../../components/v1Ops/StepUpProvider';
import { errorDetails, errorTechnical, opsErrorMessage } from '../../components/v1Ops/errors';

export interface CustomerRequestsViewProps {
  user: AuthUserDto;
  onNavigate?: (tab: string) => void;
}

type SubTab = 'requests' | 'governance' | 'confirmers';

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

function idempotencyKey(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch {
    /* fall through */
  }
  return `v1-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * P10/P11 customer governance: account-opening request queue (sales submit,
 * manager/admin approve with one-time credential delivery, reject with reason,
 * resubmit), sales-assignment transfer with history, customer suspend/restore
 * (pending-order impact confirmation), and independent buyer-confirmation
 * authorisations.
 */
export const CustomerRequestsView: React.FC<CustomerRequestsViewProps> = ({ user, onNavigate }) => {
  const { t: ti, language } = useInternalLanguage();
  const zh = language === 'zh';
  const t = (en: string, cn: string) => ti(en, cn);
  const can = (permission: string) => user.permissions.includes(permission);
  const canApprove = can('customers.approve');
  const canSubmit = can('customers.request');
  const canAssign = can('customers.assign');
  const canSuspend = can('customers.suspend');
  const canReadAll = can('customers.read_all');
  const canManageConfirmers = can('orders.manage_confirmers');
  const stepUp = useStepUp();

  const initialTab: SubTab = canApprove || canSubmit ? 'requests' : canAssign || canSuspend ? 'governance' : 'confirmers';
  const [tab, setTab] = useState<SubTab>(initialTab);
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');

  /* ------------------------------- requests ------------------------------ */
  const [requestStatus, setRequestStatus] = useState('PENDING');
  const [requestSearch, setRequestSearch] = useState('');
  const [submitOpen, setSubmitOpen] = useState(false);
  const [submitBusy, setSubmitBusy] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [formCompanyId, setFormCompanyId] = useState('');
  const [formLetter, setFormLetter] = useState('');
  const [formContact, setFormContact] = useState('');
  const [formEmail, setFormEmail] = useState('');
  const [formNote, setFormNote] = useState('');
  const [formResubmitFrom, setFormResubmitFrom] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<CustomerAccountRequestDto | null>(null);
  const [rejectNote, setRejectNote] = useState('');
  const [rejectError, setRejectError] = useState('');
  const [rejectBusy, setRejectBusy] = useState(false);
  const [credential, setCredential] = useState<{ username: string; password: string; title: string } | null>(null);

  const requestsState = useAsyncData<CustomerAccountRequestDto[]>(
    () => (canApprove ? listAdminCustomerRequests(requestStatus) : listSalesCustomerRequests(requestStatus)),
    [requestStatus, canApprove],
    { enabled: tab === 'requests' && (canApprove || canSubmit) }
  );
  const companiesState = useAsyncData<CustomerCompanyOptionDto[]>(
    () => (canReadAll || canApprove ? listCompanyOptionsForAdmin() : listCompanyOptionsForSales()),
    [canReadAll, canApprove],
    { enabled: tab === 'requests' && canSubmit }
  );
  const salespeopleState = useAsyncData<SalespersonOptionDto[]>(() => listSalespersonOptions(), [], {
    enabled: tab === 'governance' && (canAssign || canSuspend),
  });
  const governanceCompaniesState = useAsyncData<CustomerCompanyOptionDto[]>(() => listCompanyOptionsForAdmin(), [], {
    enabled: tab === 'governance' && (canAssign || canSuspend),
  });
  // Used only to enrich request rows with order information for pending delete approvals in the queue count.
  const deleteQueueState = useAsyncData(() => (canApprove ? listAdminOrderDeleteRequests('PENDING') : Promise.resolve([])), [], {
    enabled: canApprove && tab === 'requests',
  });
  const myDeleteRequestsState = useAsyncData(
    () => (canSubmit ? listSalesOrderDeleteRequests('PENDING') : Promise.resolve([])),
    [],
    { enabled: canSubmit && tab === 'requests' }
  );

  const requests = requestsState.data ?? [];
  const companyMap = useMemo(() => {
    const map = new Map<string, CustomerCompanyOptionDto>();
    for (const company of companiesState.data ?? []) map.set(company.id, company);
    return map;
  }, [companiesState.data]);
  const salesMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const person of salespeopleState.data ?? []) map.set(person.id, person.name);
    return map;
  }, [salespeopleState.data]);

  const companyLabel = (request: CustomerAccountRequestDto): string => {
    const fromRequest = request.companyName ?? request.companyShortName ?? request.shortName;
    if (fromRequest) return fromRequest;
    const company = companyMap.get(request.companyId);
    return company?.shortName ?? company?.customerCode ?? request.companyCode ?? request.customerCode ?? request.companyId;
  };
  const companyCodeLabel = (request: CustomerAccountRequestDto): string => {
    const company = companyMap.get(request.companyId);
    return request.companyCode ?? request.customerCode ?? company?.customerCode ?? company?.companyCode ?? '';
  };

  const filteredRequests = useMemo(() => {
    const needle = requestSearch.trim().toLowerCase();
    if (!needle) return requests;
    return requests.filter(request =>
      [companyLabel(request), companyCodeLabel(request), request.accountLetter, request.requestedByLabel, request.contactName ?? '', request.contactEmail ?? '']
        .join(' ')
        .toLowerCase()
        .includes(needle)
    );
  }, [requests, requestSearch, companyMap]);

  const openSubmit = (prefill?: CustomerAccountRequestDto) => {
    setSubmitError('');
    setFormCompanyId(prefill?.companyId ?? governanceCompaniesState.data?.[0]?.id ?? companiesState.data?.[0]?.id ?? '');
    setFormLetter(prefill?.accountLetter ?? '');
    setFormContact(prefill?.contactName ?? '');
    setFormEmail(prefill?.contactEmail ?? '');
    setFormNote(prefill?.note ?? '');
    setFormResubmitFrom(prefill ? prefill.id : null);
    setSubmitOpen(true);
  };

  const submitRequest = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitBusy) return;
    if (!formCompanyId) {
      setSubmitError(t('Select the customer company.', '请选择客户公司。'));
      return;
    }
    const letter = formLetter.trim().toUpperCase();
    if (letter && !/^[A-Z]$/.test(letter)) {
      setSubmitError(t('The account letter must be a single letter A–Z.', '账户字母必须为单个字母 A–Z。'));
      return;
    }
    setSubmitError('');
    setSubmitBusy(true);
    try {
      await submitCustomerRequest({
        companyId: formCompanyId,
        ...(letter ? { accountLetter: letter } : {}),
        ...(formContact.trim() ? { contactName: formContact.trim() } : {}),
        ...(formEmail.trim() ? { contactEmail: formEmail.trim() } : {}),
        note: formNote.trim(),
        ...(formResubmitFrom ? { resubmittedFromRequestId: formResubmitFrom } : {}),
      });
      setSubmitOpen(false);
      setNotice(t('Account-opening request submitted for approval.', '开户申请已提交审批。'));
      setActionError('');
      setRequestStatus('PENDING');
      requestsState.reload();
    } catch (err) {
      setSubmitError(opsErrorMessage(err, ti));
    } finally {
      setSubmitBusy(false);
    }
  };

  const approveRequest = async (request: CustomerAccountRequestDto) => {
    setActionError('');
    setNotice('');
    try {
      const result = await stepUp.run({
        action: 'CUSTOMER_APPROVE',
        target: `customer_account_request:${request.id}`,
        params: { decision: 'approve' },
        meta: {
          actionLabel: t('Approve account-opening request', '通过开户申请'),
          targetLabel: `${companyLabel(request)} · ${request.accountLetter}`,
          summary: t(
            'Approving creates the customer login account and generates a one-time temporary password. The password is shown once and is never stored. The customer must change it at first sign-in and may enable 2FA.',
            '通过后将创建客户登录账户并生成一次性临时密码。密码仅显示一次且不落库。客户首次登录须修改密码，并可自愿开启两步验证。'
          ),
          reasonRequired: false,
        },
        execute: async ({ stepUpToken }) => decideCustomerAccountRequest(request.id, { decision: 'approve' }, stepUpToken),
      });
      requestsState.reload();
      setNotice(t('Request approved; deliver the temporary password securely.', '申请已通过；请通过安全渠道交付临时密码。'));
      if (result.temporaryPassword) {
        setCredential({
          username: result.account?.username ?? `${request.accountLetter}`,
          password: result.temporaryPassword,
          title: t('Account approved — one-time temporary password', '开户已通过 — 一次性临时密码'),
        });
      }
    } catch (err) {
      if (isStepUpCancelled(err)) return;
      setActionError(opsErrorMessage(err, ti));
    }
  };

  const runReject = async () => {
    if (!rejectTarget || rejectBusy) return;
    const note = rejectNote.trim();
    if (!note) {
      setRejectError(t('A rejection reason is required so the requester can revise and resubmit.', '拒绝原因必填，以便申请人修改后重新提交。'));
      return;
    }
    setRejectError('');
    setRejectBusy(true);
    try {
      await decideCustomerAccountRequest(rejectTarget.id, { decision: 'reject', note });
      setRejectTarget(null);
      setRejectNote('');
      requestsState.reload();
      setNotice(t('Request rejected. The requester can revise and resubmit it.', '申请已拒绝，申请人可修改后重新提交。'));
    } catch (err) {
      setRejectError(opsErrorMessage(err, ti));
    } finally {
      setRejectBusy(false);
    }
  };

  /* ------------------------------ governance ----------------------------- */
  const [companySearch, setCompanySearch] = useState('');
  const [transferTarget, setTransferTarget] = useState<CustomerCompanyOptionDto | null>(null);
  const [transferSalesId, setTransferSalesId] = useState('');
  const [transferReason, setTransferReason] = useState('');
  const [transferError, setTransferError] = useState('');
  const [transferBusy, setTransferBusy] = useState(false);
  const [historyState, setHistoryState] = useState<SalesAssignmentHistoryDto[] | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [statusTarget, setStatusTarget] = useState<{ company: CustomerCompanyOptionDto; next: 'active' | 'suspended' } | null>(null);
  const [statusReason, setStatusReason] = useState('');
  const [statusError, setStatusError] = useState('');
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusImpact, setStatusImpact] = useState<OrderImpactDto | null>(null);

  const governanceCompanies = governanceCompaniesState.data ?? [];
  const filteredCompanies = useMemo(() => {
    const needle = companySearch.trim().toLowerCase();
    if (!needle) return governanceCompanies;
    return governanceCompanies.filter(company =>
      [company.customerCode ?? company.companyCode ?? '', company.shortName ?? '', company.countryAlpha3 ?? '', salesMap.get(company.assignedSalesUserId ?? '') ?? '']
        .join(' ')
        .toLowerCase()
        .includes(needle)
    );
  }, [governanceCompanies, companySearch, salesMap]);

  const openTransfer = async (company: CustomerCompanyOptionDto) => {
    setTransferTarget(company);
    setTransferSalesId(company.assignedSalesUserId ?? '');
    setTransferReason('');
    setTransferError('');
    setHistoryState(null);
    setHistoryError('');
    setHistoryLoading(true);
    try {
      setHistoryState(await listSalesAssignmentHistory(company.id));
    } catch (err) {
      setHistoryError(opsErrorMessage(err, ti));
    } finally {
      setHistoryLoading(false);
    }
  };

  const submitTransfer = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!transferTarget || transferBusy) return;
    if (!transferSalesId) {
      setTransferError(t('Select the new salesperson.', '请选择新的业务员。'));
      return;
    }
    if (transferSalesId === (transferTarget.assignedSalesUserId ?? '')) {
      setTransferError(t('Choose a different salesperson.', '请选择不同的业务员。'));
      return;
    }
    setTransferError('');
    setTransferBusy(true);
    try {
      await assignCompanySalesperson(transferTarget.id, {
        salesUserId: transferSalesId,
        ...(transferReason.trim() ? { reason: transferReason.trim() } : {}),
      });
      setTransferTarget(null);
      governanceCompaniesState.reload();
      setNotice(
        t(
          'Customer ownership transferred. The former owner loses access to orders, exports, attachments and notification details immediately; historical performance attribution is unchanged; the new owner is notified.',
          '客户归属已转交。原负责人立即失去订单、导出、附件与通知详情的访问权；历史业绩归属不变；新负责人将收到通知。'
        )
      );
      setActionError('');
    } catch (err) {
      setTransferError(opsErrorMessage(err, ti));
    } finally {
      setTransferBusy(false);
    }
  };

  const openStatus = (company: CustomerCompanyOptionDto, next: 'active' | 'suspended') => {
    setStatusTarget({ company, next });
    setStatusReason('');
    setStatusError('');
    setStatusImpact(null);
    if (next === 'suspended') {
      // Pending-confirmation orders require explicit confirmation before a
      // company suspension (existing impact flow, reused by P10).
      getPendingOrderImpact('company_suspend', company.id)
        .then(impact => setStatusImpact(impact))
        .catch(() => setStatusImpact(null));
    }
  };

  const runStatusChange = async () => {
    if (!statusTarget || statusBusy) return;
    const { company, next } = statusTarget;
    setStatusError('');
    setStatusBusy(true);
    try {
      await setCustomerCompanyStatus(company.id, {
        status: next,
        ...(statusReason.trim() ? { reason: statusReason.trim() } : {}),
        ...(next === 'suspended' && statusImpact && statusImpact.affectedOrders.length > 0 && statusImpact.impactToken
          ? { confirmAffectedOrders: true, impactToken: statusImpact.impactToken }
          : {}),
      });
      setStatusTarget(null);
      governanceCompaniesState.reload();
      setNotice(
        next === 'suspended'
          ? t(
              'Customer suspended: sessions revoked, new transactions and sign-in blocked. Confirmed orders keep their reservations and continue in the controlled back office; restoring does not revive old sessions.',
              '客户已停用：会话已撤销，新增交易与登录被阻断。已确认订单保留锁定并由受控后台继续履约；恢复启用不会复活旧会话。'
            )
          : t('Customer restored. Old sessions are not revived; the customer must sign in again.', '客户已恢复启用；旧会话不会复活，客户需重新登录。')
      );
      setActionError('');
    } catch (err) {
      setStatusError(opsErrorMessage(err, ti));
    } finally {
      setStatusBusy(false);
    }
  };

  /* ------------------------------ confirmers ----------------------------- */
  const [confirmerCompanyId, setConfirmerCompanyId] = useState('');
  const [confirmerBusy, setConfirmerBusy] = useState<string | null>(null);
  const [confirmerError, setConfirmerError] = useState('');
  const [revokeTarget, setRevokeTarget] = useState<BuyerAuthorizationDto | null>(null);
  const [revokeReason, setRevokeReason] = useState('');
  const [revokeError, setRevokeError] = useState('');
  const [revokeBusy, setRevokeBusy] = useState(false);

  const confirmerCompaniesState = useAsyncData<ConfirmerAccountCompanyDto[]>(
    () => listConfirmerAccountCompanies(),
    [],
    { enabled: canManageConfirmers && tab === 'confirmers' }
  );
  const confirmerCompanies = confirmerCompaniesState.data ?? [];
  const activeConfirmerCompany = confirmerCompanies.find(company => company.companyId === confirmerCompanyId) ?? confirmerCompanies[0] ?? null;
  const authorizationsState = useAsyncData<BuyerAuthorizationDto[]>(
    () => (activeConfirmerCompany ? listBuyerAuthorizations(activeConfirmerCompany.companyId) : Promise.resolve([])),
    [activeConfirmerCompany?.companyId],
    { enabled: canManageConfirmers && tab === 'confirmers' && activeConfirmerCompany !== null }
  );
  const authorizations = authorizationsState.data ?? [];
  const activeAuthByUser = useMemo(() => {
    const map = new Map<string, BuyerAuthorizationDto>();
    for (const auth of authorizations) if (auth.status === 'active') map.set(auth.customerUserId, auth);
    return map;
  }, [authorizations]);

  const grantConfirmer = async (account: ConfirmerAccountCompanyDto['accounts'][number]) => {
    if (!activeConfirmerCompany || confirmerBusy) return;
    setConfirmerError('');
    setConfirmerBusy(`grant:${account.customerUserId}`);
    try {
      await grantBuyerAuthorization(activeConfirmerCompany.companyId, account.customerUserId, idempotencyKey());
      authorizationsState.reload();
      confirmerCompaniesState.reload();
      setNotice(t('Buyer-confirmation authorisation granted (independent instance).', '采购确认授权已授予（独立实例）。'));
      setActionError('');
    } catch (err) {
      setConfirmerError(opsErrorMessage(err, ti));
    } finally {
      setConfirmerBusy(null);
    }
  };

  const runRevokeConfirmer = async () => {
    if (!revokeTarget || revokeBusy) return;
    setRevokeError('');
    setRevokeBusy(true);
    try {
      await revokeBuyerAuthorization(revokeTarget.id, revokeReason.trim(), idempotencyKey());
      setRevokeTarget(null);
      setRevokeReason('');
      authorizationsState.reload();
      confirmerCompaniesState.reload();
      setNotice(
        t(
          'Authorisation revoked. It takes effect immediately; re-granting does not revive earlier plan acceptances.',
          '授权已撤销并立即生效；重新授权不会复活此前的方案接受记录。'
        )
      );
      setActionError('');
    } catch (err) {
      setRevokeError(opsErrorMessage(err, ti));
    } finally {
      setRevokeBusy(false);
    }
  };

  const tabs = [
    ...(canApprove || canSubmit ? [{ key: 'requests' as const, label: t('Account-opening requests', '开户申请'), count: canApprove ? (requestStatus === 'PENDING' ? requests.length : undefined) : undefined, testId: 'customer-requests-tab-requests' }] : []),
    ...(canAssign || canSuspend ? [{ key: 'governance' as const, label: t('Ownership & status', '归属与停用'), testId: 'customer-requests-tab-governance' }] : []),
    ...(canManageConfirmers ? [{ key: 'confirmers' as const, label: t('Buyer confirmations', '采购确认授权'), testId: 'customer-requests-tab-confirmers' }] : []),
  ];

  if (tabs.length === 0) {
    return (
      <PermissionNotice
        required="customers.request / customers.approve / customers.assign / customers.suspend"
        testId="customer-requests-permission-notice"
        message={t(
          'You do not have permission to view customer account requests or customer governance. Ask a highest administrator to grant the required customer permission.',
          '你没有查看客户开户申请或客户治理的权限。如确需访问，请联系最高管理员授予相应客户权限。'
        )}
      />
    );
  }

  return (
    <div data-testid="customer-requests-view" className="space-y-4">
      <PageHeader
        title={t('Customer requests & governance', '客户申请与治理')}
        eyebrow={t('Customer access', '客户准入')}
        description={t(
          'Sales submit account-opening requests for a customer profile; managers approve (one-time temporary password) or reject with a reason for resubmission. Ownership transfer, suspend/restore and buyer-confirmation authorisation are controlled here.',
          '业务员为客户档案提交开户申请；经理审批（一次性临时密码）或填写原因拒绝后由业务员修改重提。归属转交、停用/恢复与采购确认授权在此统一管理。'
        )}
        actions={
          <>
            <button
              type="button"
              onClick={() => {
                if (tab === 'requests') requestsState.reload();
                else if (tab === 'governance') governanceCompaniesState.reload();
                else {
                  confirmerCompaniesState.reload();
                  authorizationsState.reload();
                }
              }}
              data-testid="customer-requests-refresh"
              className="fo-btn inline-flex min-h-[42px] items-center gap-1.5"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              {t('Refresh', '刷新')}
            </button>
            {canSubmit && tab === 'requests' && (
              <button
                type="button"
                onClick={() => openSubmit()}
                data-testid="customer-request-new"
                className="fo-btn fo-btn-primary inline-flex min-h-[42px] items-center gap-1.5"
              >
                <ClipboardList className="h-4 w-4" aria-hidden="true" />
                {t('New account request', '新建开户申请')}
              </button>
            )}
          </>
        }
      />

      {notice && (
        <InlineAlert tone="success" live="polite" testId="customer-requests-notice">
          {notice}
        </InlineAlert>
      )}
      {actionError && (
        <InlineAlert tone="danger" live="assertive" testId="customer-requests-error">
          {actionError}
        </InlineAlert>
      )}

      <Tabs
        tabs={tabs}
        active={tab}
        onChange={next => {
          setTab(next);
          setNotice('');
          setActionError('');
        }}
        ariaLabel={t('Customer governance sections', '客户治理分区')}
        testId="customer-requests-tabs"
      />

      {tab === 'requests' && (
        <div role="tabpanel" id="v1ops-panel-requests" aria-labelledby="v1ops-tab-requests" className="space-y-3" data-testid="customer-requests-panel">
          {canApprove && (
            <div className="grid gap-2 sm:grid-cols-3" data-testid="approval-queues">
              <button
                type="button"
                onClick={() => { onNavigate?.('order-deletion'); }}
                className="fo-card flex items-center gap-3 p-3 text-left hover:border-[var(--muted)]"
                data-testid="approval-queue-delete-link"
              >
                <span className="grid h-9 w-9 place-items-center rounded-lg bg-rose-50 text-rose-700"><ShieldCheck className="h-4 w-4" aria-hidden="true" /></span>
                <span className="min-w-0">
                  <span className="block text-[11px] text-[var(--muted)]">{t('Order deletion requests', '订单删除/归档申请')}</span>
                  <span className="block text-sm font-bold">{deleteQueueState.data?.length ?? 0} {t('pending', '待处理')}</span>
                </span>
              </button>
              <div className="fo-card flex items-center gap-3 p-3">
                <span className="grid h-9 w-9 place-items-center rounded-lg bg-amber-50 text-amber-700"><ClipboardList className="h-4 w-4" aria-hidden="true" /></span>
                <span className="min-w-0">
                  <span className="block text-[11px] text-[var(--muted)]">{t('Account-opening requests', '开户申请')}</span>
                  <span className="block text-sm font-bold" data-testid="pending-request-count">
                    {requestStatus === 'PENDING' ? requests.length : '—'} {t('pending', '待处理')}
                  </span>
                </span>
              </div>
              <button
                type="button"
                onClick={() => onNavigate?.('team')}
                className="fo-card flex items-center gap-3 p-3 text-left hover:border-[var(--muted)]"
                data-testid="approval-queue-team-link"
              >
                <span className="grid h-9 w-9 place-items-center rounded-lg bg-sky-50 text-sky-700"><UserCheck className="h-4 w-4" aria-hidden="true" /></span>
                <span className="min-w-0">
                  <span className="block text-[11px] text-[var(--muted)]">{t('Employee & permission changes', '员工与权限变更')}</span>
                  <span className="block text-sm font-bold">{t('Team & permissions', '员工与权限')}</span>
                </span>
              </button>
            </div>
          )}

          <FilterBar
            testId="customer-requests-filter"
            search={{
              value: requestSearch,
              onChange: setRequestSearch,
              placeholder: t('Search company, account letter, requester', '搜索公司、账户字母或申请人'),
              ariaLabel: t('Search account requests', '搜索开户申请'),
              testId: 'customer-requests-search',
            }}
            filters={
              <label className="block text-[11px] font-semibold text-[var(--muted)]">
                {t('Status', '状态')}
                <select value={requestStatus} onChange={event => setRequestStatus(event.target.value)} data-testid="customer-requests-status-filter" className="fo-input mt-1 !w-auto min-w-[140px]">
                  <option value="PENDING">{t('Pending', '待审批')}</option>
                  <option value="APPROVED">{t('Approved', '已通过')}</option>
                  <option value="REJECTED">{t('Rejected', '已拒绝')}</option>
                  <option value="CANCELLED">{t('Cancelled', '已取消')}</option>
                  <option value="ALL">{t('All', '全部')}</option>
                </select>
              </label>
            }
            active={requestSearch ? [{ key: 'q', label: requestSearch, onRemove: () => setRequestSearch('') }] : []}
            onClear={() => {
              setRequestSearch('');
              setRequestStatus('PENDING');
            }}
            resultCount={{ visible: filteredRequests.length, total: requests.length, label: (visible, total) => (zh ? `显示 ${visible} / ${total}` : `${visible} of ${total}`) }}
          />

          {requestsState.error ? (
            <ErrorState
              message={opsErrorMessage(requestsState.error, ti)}
              technicalDetail={errorTechnical(requestsState.error)}
              onRetry={requestsState.reload}
              testId="customer-requests-error-state"
            />
          ) : (
            <DataTable<CustomerAccountRequestDto>
              testId="customer-requests-table"
              caption={t('Customer account-opening requests', '客户开户申请')}
              loading={requestsState.loading && requests.length === 0}
              columns={[
                {
                  key: 'company',
                  header: t('Company', '客户公司'),
                  render: request => (
                    <div className="min-w-0">
                      <div className="truncate font-semibold">
                        {companyCodeLabel(request) ? `${companyCodeLabel(request)} · ` : ''}
                        {companyLabel(request)}
                      </div>
                      <div className="text-[10px] text-[var(--muted)]">
                        {t('Account letter', '账户字母')}: <span className="font-mono font-bold">{request.accountLetter}</span>
                      </div>
                    </div>
                  ),
                },
                {
                  key: 'contact',
                  header: t('Contact', '联系人'),
                  render: request => (
                    <div className="min-w-0 text-[11px]">
                      <div>{request.contactName || '—'}</div>
                      <div className="truncate text-[var(--muted)]">{request.contactEmail || ''}</div>
                    </div>
                  ),
                  hideOnMobile: true,
                },
                {
                  key: 'requester',
                  header: t('Requested by', '申请人'),
                  render: request => (
                    <div className="text-[11px]">
                      <div>{request.requestedByLabel}</div>
                      <div className="text-[10px] text-[var(--muted)]">{formatDateTime(request.requestedAt, zh)}</div>
                      {request.resubmittedFromRequestId && (
                        <StatusBadge value="PENDING" label={t('Resubmitted', '重提')} tone="info" className="mt-1" />
                      )}
                    </div>
                  ),
                },
                {
                  key: 'status',
                  header: t('Status', '状态'),
                  render: request => (
                    <div className="space-y-1">
                      <StatusBadge value={request.status} />
                      {request.decisionNote && request.status === 'REJECTED' && (
                        <div className="max-w-[180px] text-[10px] leading-snug text-[var(--muted)]">{request.decisionNote}</div>
                      )}
                      {request.decidedByLabel && request.decidedAt && (
                        <div className="text-[10px] text-[var(--muted)]">{request.decidedByLabel} · {formatDateTime(request.decidedAt, zh)}</div>
                      )}
                    </div>
                  ),
                },
                {
                  key: 'actions',
                  header: '',
                  align: 'right',
                  render: request => (
                    <div className="flex flex-wrap justify-end gap-1.5">
                      {canApprove && request.status === 'PENDING' && (
                        <>
                          <button
                            type="button"
                            onClick={() => void approveRequest(request)}
                            data-testid={`customer-request-approve-${request.id}`}
                            className="fo-btn fo-btn-primary min-h-[36px] !px-2.5 !text-[11px]"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                            {t('Approve', '通过')}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setRejectTarget(request);
                              setRejectNote('');
                              setRejectError('');
                            }}
                            data-testid={`customer-request-reject-${request.id}`}
                            className="fo-btn min-h-[36px] !px-2.5 !text-[11px] !border-rose-300 !text-rose-800"
                          >
                            <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                            {t('Reject', '拒绝')}
                          </button>
                        </>
                      )}
                      {canSubmit && request.status === 'REJECTED' && (
                        <button
                          type="button"
                          onClick={() => openSubmit(request)}
                          data-testid={`customer-request-resubmit-${request.id}`}
                          className="fo-btn min-h-[36px] !px-2.5 !text-[11px]"
                        >
                          {t('Revise & resubmit', '修改重提')}
                        </button>
                      )}
                    </div>
                  ),
                },
              ]}
              rows={filteredRequests}
              rowKey={request => request.id}
              rowTestId={request => `customer-request-${request.id}`}
              empty={
                <EmptyState
                  icon={<ClipboardList className="h-5 w-5" />}
                  title={
                    requestStatus === 'PENDING'
                      ? t('No pending account-opening requests', '暂无待审批开户申请')
                      : t('No requests in this view', '当前视图暂无申请')
                  }
                  description={
                    canSubmit && requestStatus !== 'PENDING'
                      ? t('Switch to “All” to review rejected requests and revise them.', '切换到“全部”可查看被拒绝的申请并修改重提。')
                      : undefined
                  }
                  action={{
                    label: t('Refresh', '刷新'),
                    onClick: requestsState.reload,
                  }}
                />
              }
            />
          )}

          {canSubmit && (
            <p className="text-[11px] leading-relaxed text-[var(--muted)]">
              {t(
                'Request flow: sales submits → manager approves (one-time temporary password shown once) or rejects with a reason → the requester revises and resubmits. Customers cannot self-register.',
                '流程：业务员提交 → 经理审批（一次性临时密码仅显示一次）或填写原因拒绝 → 申请人修改重提。客户不能自助注册。'
              )}
            </p>
          )}
        </div>
      )}

      {tab === 'governance' && (canAssign || canSuspend) && (
        <div role="tabpanel" id="v1ops-panel-governance" aria-labelledby="v1ops-tab-governance" className="space-y-3" data-testid="customer-governance-panel">
          <FilterBar
            testId="governance-filter"
            search={{
              value: companySearch,
              onChange: setCompanySearch,
              placeholder: t('Search company code, name or salesperson', '搜索客户编码、名称或业务员'),
              ariaLabel: t('Search customer companies', '搜索客户公司'),
              testId: 'governance-search',
            }}
            active={companySearch ? [{ key: 'q', label: companySearch, onRemove: () => setCompanySearch('') }] : []}
            onClear={() => setCompanySearch('')}
            resultCount={{ visible: filteredCompanies.length, total: governanceCompanies.length, label: (visible, total) => (zh ? `显示 ${visible} / ${total}` : `${visible} of ${total}`) }}
          />
          {governanceCompaniesState.error ? (
            <ErrorState
              message={opsErrorMessage(governanceCompaniesState.error, ti)}
              technicalDetail={errorTechnical(governanceCompaniesState.error)}
              onRetry={governanceCompaniesState.reload}
              testId="governance-error-state"
            />
          ) : (
            <DataTable<CustomerCompanyOptionDto>
              testId="governance-table"
              caption={t('Customer companies', '客户公司')}
              loading={governanceCompaniesState.loading && governanceCompanies.length === 0}
              columns={[
                {
                  key: 'company',
                  header: t('Company', '客户公司'),
                  render: company => (
                    <div className="min-w-0">
                      <div className="font-semibold">{company.shortName ?? '—'}</div>
                      <div className="font-mono text-[10px] text-[var(--muted)]">{company.customerCode ?? company.companyCode ?? company.id}</div>
                    </div>
                  ),
                },
                {
                  key: 'country',
                  header: t('Country', '国家'),
                  hideOnMobile: true,
                  render: company => <span className="text-[11px]">{company.countryAlpha3 ?? '—'}</span>,
                },
                {
                  key: 'owner',
                  header: t('Current owner', '当前归属'),
                  render: company => (
                    <span className="text-[11px]">
                      {company.assignedSalesUserId ? salesMap.get(company.assignedSalesUserId) ?? company.assignedSalesUserId : t('Unassigned', '未分配')}
                    </span>
                  ),
                },
                {
                  key: 'status',
                  header: t('Status', '状态'),
                  render: company => <StatusBadge value={company.status ?? 'active'} />,
                },
                {
                  key: 'actions',
                  header: '',
                  align: 'right',
                  render: company => (
                    <div className="flex flex-wrap justify-end gap-1.5">
                      {canAssign && (
                        <button
                          type="button"
                          onClick={() => void openTransfer(company)}
                          data-testid={`company-transfer-${company.id}`}
                          className="fo-btn min-h-[36px] !px-2.5 !text-[11px]"
                        >
                          <ArrowRightLeft className="h-3.5 w-3.5" aria-hidden="true" />
                          {t('Transfer', '转交')}
                        </button>
                      )}
                      {canSuspend && (
                        company.status === 'suspended' ? (
                          <button
                            type="button"
                            onClick={() => openStatus(company, 'active')}
                            data-testid={`company-restore-${company.id}`}
                            className="fo-btn min-h-[36px] !px-2.5 !text-[11px]"
                          >
                            {t('Restore', '恢复')}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => openStatus(company, 'suspended')}
                            data-testid={`company-suspend-${company.id}`}
                            className="fo-btn min-h-[36px] !px-2.5 !text-[11px] !border-rose-300 !text-rose-800"
                          >
                            {t('Suspend', '停用')}
                          </button>
                        )
                      )}
                    </div>
                  ),
                },
              ]}
              rows={filteredCompanies}
              rowKey={company => company.id}
              rowTestId={company => `governance-row-${company.id}`}
              empty={
                <EmptyState
                  icon={<Building2 className="h-5 w-5" />}
                  title={companySearch ? t('No matching companies', '没有匹配的客户公司') : t('No customer companies yet', '暂无客户公司')}
                  action={{ label: t('Refresh', '刷新'), onClick: governanceCompaniesState.reload }}
                />
              }
            />
          )}
          <p className="text-[11px] leading-relaxed text-[var(--muted)]">
            {t(
              'Transferring ownership updates the current owner atomically, records history, cancels the former owner’s stale notifications and immediately denies their access to orders, exports, attachments and notification details. Historical performance attribution is unchanged. Suspending a customer revokes sessions and blocks new transactions/sign-in; confirmed orders keep their reservations and continue in the controlled back office.',
              '转交归属会在事务内更新当前负责人、写入历史、取消原负责人待发通知，并立即拒绝其访问订单、导出、附件与通知详情；历史业绩归属不变。停用客户会撤销会话、阻断新增交易与登录；已确认订单保留锁定并由受控后台继续履约。'
            )}
          </p>
        </div>
      )}

      {tab === 'confirmers' && canManageConfirmers && (
        <div role="tabpanel" id="v1ops-panel-confirmers" aria-labelledby="v1ops-tab-confirmers" className="space-y-3" data-testid="confirmers-panel">
          <InlineAlert tone="info" testId="confirmers-explainer">
            {t(
              'Each authorised account is an independent confirmation instance: revoking takes effect immediately, re-granting does not revive earlier plan acceptances, and administrators can never accept a plan on a customer’s behalf.',
              '每个授权账户都是独立的确认实例：撤销立即生效，重新授权不会复活此前的方案接受记录；管理员不能代客户接受方案。'
            )}
          </InlineAlert>
          {confirmerError && (
            <InlineAlert tone="danger" live="assertive" testId="confirmers-error">
              {confirmerError}
            </InlineAlert>
          )}
          {confirmerCompaniesState.error ? (
            <ErrorState
              message={opsErrorMessage(confirmerCompaniesState.error, ti)}
              technicalDetail={errorTechnical(confirmerCompaniesState.error)}
              onRetry={confirmerCompaniesState.reload}
              testId="confirmers-error-state"
            />
          ) : confirmerCompanies.length === 0 && !confirmerCompaniesState.loading ? (
            <EmptyState
              icon={<ShieldCheck className="h-5 w-5" />}
              title={t('No buyer-confirmation accounts yet', '暂无可授权的采购确认账户')}
              description={t('Create customer companies and accounts first; then authorise independent buyer-confirmation accounts here.', '请先创建客户公司与账户，再在此授予独立的采购确认账户。')}
            />
          ) : (
            <>
              <div className="fo-card flex flex-wrap items-end gap-3 p-3">
                <label className="block flex-1 text-[11px] font-semibold text-[var(--muted)]">
                  {t('Customer company', '客户公司')}
                  <select
                    value={activeConfirmerCompany?.companyId ?? ''}
                    onChange={event => setConfirmerCompanyId(event.target.value)}
                    data-testid="confirmers-company-select"
                    className="fo-input mt-1"
                  >
                    {confirmerCompanies.map(company => (
                      <option key={company.companyId} value={company.companyId}>
                        {company.customerCode} · {company.shortName}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="button" onClick={() => { confirmerCompaniesState.reload(); authorizationsState.reload(); }} className="fo-btn min-h-[40px]" data-testid="confirmers-refresh">
                  {t('Refresh', '刷新')}
                </button>
              </div>
              {activeConfirmerCompany && (
                <DataTable<ConfirmerAccountCompanyDto['accounts'][number]>
                  testId="confirmers-table"
                  caption={t('Buyer-confirmation accounts', '采购确认账户')}
                  loading={authorizationsState.loading && authorizations.length === 0}
                  columns={[
                    {
                      key: 'account',
                      header: t('Account', '账户'),
                      render: account => (
                        <div className="min-w-0">
                          <div className="font-semibold">{account.username}</div>
                          <div className="text-[10px] text-[var(--muted)]">
                            {t('Account letter', '账户字母')}: <span className="font-mono font-bold">{account.accountLetter}</span>
                          </div>
                        </div>
                      ),
                    },
                    {
                      key: 'status',
                      header: t('Account status', '账户状态'),
                      render: account => <StatusBadge value={account.status} />,
                    },
                    {
                      key: 'auth',
                      header: t('Confirmation authorisation', '确认授权'),
                      render: account => {
                        const active = activeAuthByUser.get(account.customerUserId);
                        return active ? (
                          <div className="space-y-0.5">
                            <StatusBadge value="active" label={t('Authorised', '有效')} tone="success" />
                            <div className="text-[10px] text-[var(--muted)]">
                              {active.authorizedByLabel} · {formatDateTime(active.authorizedAt, zh)}
                            </div>
                          </div>
                        ) : (
                          <StatusBadge value="revoked" label={t('Not authorised', '未授权')} tone="neutral" />
                        );
                      },
                    },
                    {
                      key: 'actions',
                      header: '',
                      align: 'right',
                      render: account => {
                        const active = activeAuthByUser.get(account.customerUserId);
                        if (active) {
                          return (
                            <button
                              type="button"
                              disabled={confirmerBusy !== null}
                              onClick={() => {
                                setRevokeTarget(active);
                                setRevokeReason('');
                                setRevokeError('');
                              }}
                              data-testid={`confirmer-revoke-${account.customerUserId}`}
                              className="fo-btn min-h-[36px] !px-2.5 !text-[11px] !border-rose-300 !text-rose-800 disabled:opacity-40"
                            >
                              {t('Revoke', '撤销')}
                            </button>
                          );
                        }
                        return (
                          <button
                            type="button"
                            disabled={confirmerBusy !== null || account.status !== 'active'}
                            onClick={() => void grantConfirmer(account)}
                            data-testid={`confirmer-grant-${account.customerUserId}`}
                            className="fo-btn fo-btn-primary min-h-[36px] !px-2.5 !text-[11px] disabled:opacity-40"
                          >
                            {confirmerBusy === `grant:${account.customerUserId}` ? t('Granting…', '授权中…') : t('Authorise', '授权')}
                          </button>
                        );
                      },
                    },
                  ]}
                  rows={activeConfirmerCompany.accounts}
                  rowKey={account => account.customerUserId}
                  rowTestId={account => `confirmer-row-${account.customerUserId}`}
                  empty={<EmptyState title={t('This company has no customer accounts yet', '该企业暂无客户账户')} />}
                />
              )}
            </>
          )}
        </div>
      )}

      {/* Submit / resubmit account request */}
      <Modal
        open={submitOpen}
        onClose={() => {
          if (!submitBusy) setSubmitOpen(false);
        }}
        title={formResubmitFrom ? t('Revise & resubmit account request', '修改并重新提交开户申请') : t('New account-opening request', '新建开户申请')}
        description={t(
          'The request goes to a manager/highest administrator. Approving creates the login account and a one-time temporary password. One pending request per company and account letter is allowed.',
          '申请将进入经理/最高管理员审批。通过后创建登录账户并生成一次性临时密码。同一企业同一账户字母仅允许一条待审批申请。'
        )}
        size="md"
        busy={submitBusy}
        testId="customer-request-submit-modal"
        footer={
          <>
            <button type="button" onClick={() => setSubmitOpen(false)} disabled={submitBusy} className="fo-btn min-h-[42px] disabled:opacity-50">
              {t('Cancel', '取消')}
            </button>
            <button type="submit" form="customer-request-submit-form" disabled={submitBusy} data-testid="customer-request-submit" className="fo-btn fo-btn-primary min-h-[42px] disabled:opacity-50">
              {submitBusy ? t('Submitting…', '提交中…') : formResubmitFrom ? t('Resubmit', '重新提交') : t('Submit request', '提交申请')}
            </button>
          </>
        }
      >
        <form id="customer-request-submit-form" onSubmit={submitRequest} className="space-y-3" noValidate>
          <FormField id="request-company" label={t('Customer company', '客户公司')} required hint={t('The customer profile must already exist. Sales can only request accounts for their current customers.', '客户档案须已存在；业务员只能为当前负责的客户申请账户。')}>
            <select
              id="request-company"
              value={formCompanyId}
              onChange={event => setFormCompanyId(event.target.value)}
              data-testid="customer-request-company"
              className="fo-input"
              disabled={Boolean(formResubmitFrom)}
            >
              <option value="">{t('Select a company', '请选择客户公司')}</option>
              {(companiesState.data ?? []).map(company => (
                <option key={company.id} value={company.id}>
                  {(company.customerCode ?? company.companyCode ?? '') + ' · ' + (company.shortName ?? company.id)}
                </option>
              ))}
            </select>
          </FormField>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField id="request-letter" label={t('Account letter', '账户字母')} hint={t('A–Z; leave blank to let the server pick the next free letter. Each company can have up to 26 accounts.', 'A–Z；留空由服务端自动取下一个未占用字母。每企业最多 26 个账户。')}>
              <input
                id="request-letter"
                value={formLetter}
                onChange={event => setFormLetter(event.target.value.toUpperCase().slice(0, 1))}
                data-testid="customer-request-letter"
                className="fo-input font-mono uppercase"
                maxLength={1}
                autoComplete="off"
              />
            </FormField>
            <FormField id="request-contact" label={t('Contact name', '联系人姓名')}>
              <input id="request-contact" value={formContact} onChange={event => setFormContact(event.target.value)} data-testid="customer-request-contact" className="fo-input" autoComplete="off" />
            </FormField>
          </div>
          <FormField id="request-email" label={t('Contact email', '联系人邮箱')}>
            <input id="request-email" type="email" value={formEmail} onChange={event => setFormEmail(event.target.value)} data-testid="customer-request-email" className="fo-input" autoComplete="off" />
          </FormField>
          <FormField id="request-note" label={t('Note for the approver', '审批备注')} hint={formResubmitFrom ? t('Explain what changed since the rejection (required for a resubmission to be clear).', '请说明相较被拒绝版本的修改内容（便于审批人核对）。') : undefined}>
            <textarea
              id="request-note"
              value={formNote}
              onChange={event => setFormNote(event.target.value)}
              maxLength={1000}
              rows={3}
              data-testid="customer-request-note"
              className="fo-input min-h-[76px] resize-y"
            />
          </FormField>
          {submitError && (
            <InlineAlert tone="danger" live="assertive" testId="customer-request-submit-error">
              {submitError}
            </InlineAlert>
          )}
        </form>
      </Modal>

      {/* Reject with required reason */}
      <ConfirmDialog
        open={rejectTarget !== null}
        title={t('Reject account-opening request', '拒绝开户申请')}
        description={
          rejectTarget
            ? `${companyLabel(rejectTarget)} · ${rejectTarget.accountLetter} · ${rejectTarget.requestedByLabel}`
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
        testId="customer-request-reject-dialog"
      >
        <div className="space-y-2">
          <p className="text-xs leading-relaxed text-[var(--muted)]">
            {t(
              'The requester sees this reason. Rejected requests can be revised and resubmitted as a new request; the original record is kept for history.',
              '申请人会看到此原因。被拒绝的申请可修改后作为新申请重新提交；原记录保留用于历史追溯。'
            )}
          </p>
          <label htmlFor="request-reject-note" className="block text-xs font-semibold">
            {t('Rejection reason (required)', '拒绝原因（必填）')}
            <span className="ml-1 text-rose-600" aria-hidden="true">*</span>
          </label>
          <textarea
            id="request-reject-note"
            value={rejectNote}
            onChange={event => setRejectNote(event.target.value)}
            maxLength={1000}
            rows={3}
            data-testid="customer-request-reject-note"
            className="fo-input min-h-[76px] resize-y"
          />
        </div>
      </ConfirmDialog>

      {/* Ownership transfer */}
      <Modal
        open={transferTarget !== null}
        onClose={() => {
          if (!transferBusy) setTransferTarget(null);
        }}
        title={t('Transfer customer ownership', '转交客户归属')}
        description={transferTarget ? `${transferTarget.customerCode ?? transferTarget.companyCode ?? ''} · ${transferTarget.shortName ?? ''}` : undefined}
        size="lg"
        busy={transferBusy}
        testId="company-transfer-modal"
        footer={
          <>
            <button type="button" onClick={() => setTransferTarget(null)} disabled={transferBusy} className="fo-btn min-h-[42px] disabled:opacity-50">
              {t('Cancel', '取消')}
            </button>
            <button type="submit" form="company-transfer-form" disabled={transferBusy} data-testid="company-transfer-submit" className="fo-btn fo-btn-primary min-h-[42px] disabled:opacity-50">
              {transferBusy ? t('Transferring…', '转交中…') : t('Confirm transfer', '确认转交')}
            </button>
          </>
        }
      >
        {transferTarget && (
          <div className="space-y-4">
            <InlineAlert tone="warning" testId="transfer-impact">
              {t(
                'Immediately after the transfer: the former owner loses access to this customer’s orders, exports, attachments and notification details (old links are denied); pending notifications to them are cancelled; the new owner receives the customer’s notifications. Historical performance attribution does not change. The transfer is audited.',
                '转交后立即生效：原负责人失去该客户订单、导出、附件与通知详情的访问权（旧链接被拒绝）；其待发通知被取消；新负责人接收该客户通知。历史业绩归属不变。转交全程记录审计。'
              )}
            </InlineAlert>
            <form id="company-transfer-form" onSubmit={submitTransfer} className="space-y-3" noValidate>
              <FormField id="transfer-sales" label={t('New salesperson', '新业务员')} required hint={t('Only active sales accounts can own customers.', '仅启用中的业务员账户可接收客户。')}>
                <select
                  id="transfer-sales"
                  value={transferSalesId}
                  onChange={event => setTransferSalesId(event.target.value)}
                  data-testid="company-transfer-sales"
                  className="fo-input"
                >
                  <option value="">{t('Select a salesperson', '请选择业务员')}</option>
                  {(salespeopleState.data ?? []).map(person => {
                    const currentOwner = transferTarget.assignedSalesUserId === person.id;
                    return (
                      <option key={person.id} value={person.id}>
                        {person.name} ({person.email}){currentOwner ? ` — ${t('current owner', '当前负责人')}` : ''}
                      </option>
                    );
                  })}
                </select>
              </FormField>
              <FormField id="transfer-reason" label={t('Reason (recorded in assignment history)', '原因（写入归属历史）')}>
                <textarea
                  id="transfer-reason"
                  value={transferReason}
                  onChange={event => setTransferReason(event.target.value)}
                  maxLength={1000}
                  rows={2}
                  data-testid="company-transfer-reason"
                  className="fo-input min-h-[64px] resize-y"
                />
              </FormField>
              {transferError && (
                <InlineAlert tone="danger" live="assertive" testId="company-transfer-error">
                  {transferError}
                </InlineAlert>
              )}
            </form>
            <div>
              <div className="mb-1.5 text-xs font-bold">{t('Assignment history', '归属历史')}</div>
              {historyLoading ? (
                <p className="text-[11px] text-[var(--muted)]">{t('Loading…', '加载中…')}</p>
              ) : historyError ? (
                <p className="text-[11px] text-rose-700">{historyError}</p>
              ) : (historyState ?? []).length === 0 ? (
                <p className="text-[11px] text-[var(--muted)]">{t('No assignment changes recorded yet.', '暂无归属变更记录。')}</p>
              ) : (
                <ul className="space-y-1.5" data-testid="transfer-history">
                  {(historyState ?? []).map(item => (
                    <li key={item.id} className="rounded-lg border border-[var(--line)] bg-[var(--subtle-bg)] p-2 text-[11px]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold">
                          {item.previousSalesUserId ? salesMap.get(item.previousSalesUserId) ?? item.previousSalesUserName ?? item.previousSalesUserId : t('Unassigned', '未分配')}
                        </span>
                        <span aria-hidden="true">→</span>
                        <span className="font-semibold">
                          {item.newSalesUserId ? salesMap.get(item.newSalesUserId) ?? item.newSalesUserName ?? item.newSalesUserId : t('Unassigned', '未分配')}
                        </span>
                        <span className="ml-auto text-[10px] text-[var(--muted)]">{formatDateTime(item.createdAt, zh)}</span>
                      </div>
                      <div className="mt-0.5 text-[10px] text-[var(--muted)]">
                        {item.changedByLabel}
                        {item.reason ? ` · ${item.reason}` : ''}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* Suspend / restore customer company */}
      <ConfirmDialog
        open={statusTarget !== null}
        title={
          statusTarget?.next === 'suspended'
            ? t('Suspend customer company', '停用客户公司')
            : t('Restore customer company', '恢复客户公司')
        }
        description={statusTarget ? `${statusTarget.company.customerCode ?? statusTarget.company.companyCode ?? ''} · ${statusTarget.company.shortName ?? ''}` : undefined}
        confirmLabel={
          statusTarget?.next === 'suspended'
            ? statusImpact && statusImpact.affectedOrders.length > 0
              ? t(`Suspend and cancel ${statusImpact.affectedOrders.length} pending orders`, `停用并取消 ${statusImpact.affectedOrders.length} 个待确认订单`)
              : t('Suspend customer', '停用客户')
            : t('Restore customer', '恢复客户')
        }
        cancelLabel={t('Cancel', '取消')}
        tone="danger"
        busy={statusBusy}
        error={statusError}
        onConfirm={() => void runStatusChange()}
        onCancel={() => {
          if (!statusBusy) {
            setStatusTarget(null);
            setStatusReason('');
            setStatusError('');
            setStatusImpact(null);
          }
        }}
        testId="company-status-confirm"
      >
        <div className="space-y-2.5">
          {statusTarget?.next === 'suspended' ? (
            <>
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900">
                {t(
                  'Suspending revokes all sessions for this company, blocks new transactions and sign-in, and revokes buyer authorisations. Confirmed orders keep their reservations and continue in the controlled back office. Restoring does not revive old sessions.',
                  '停用将撤销该企业全部会话、阻断新增交易与登录，并撤销采购确认授权。已确认订单保留锁定并由受控后台继续履约。恢复启用不会复活旧会话。'
                )}
              </div>
              {statusImpact && statusImpact.affectedOrders.length > 0 && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 p-3" data-testid="status-impact-orders">
                  <div className="text-xs font-bold text-rose-900">
                    {t('Pending-confirmation orders that will be cancelled', '将被取消的待确认订单')} ({statusImpact.affectedOrders.length})
                  </div>
                  <ul className="mt-1.5 max-h-40 space-y-1 overflow-y-auto text-[11px] text-rose-900">
                    {statusImpact.affectedOrders.map(order => (
                      <li key={order.id} className="flex items-center justify-between gap-2">
                        <span className="font-mono">{order.orderNo}</span>
                        <span>{order.companyCode}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          ) : (
            <div className="rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)] p-3 text-xs leading-relaxed text-[var(--ink-soft)]">
              {t(
                'Restoring reactivates the company for new business. Old sessions are not revived; customers must sign in again. Previously granted buyer confirmations are not restored automatically.',
                '恢复启用将允许该企业开展新业务。旧会话不会复活，客户需重新登录。此前撤销的采购确认授权不会自动恢复。'
              )}
            </div>
          )}
          <div>
            <label htmlFor="company-status-reason" className="block text-xs font-semibold">
              {t('Reason (recorded in the audit log)', '原因（写入审计日志）')}
            </label>
            <textarea
              id="company-status-reason"
              value={statusReason}
              onChange={event => setStatusReason(event.target.value)}
              maxLength={500}
              rows={2}
              data-testid="company-status-reason"
              className="fo-input mt-1 min-h-[64px] resize-y"
            />
          </div>
        </div>
      </ConfirmDialog>

      {/* Revoke buyer confirmation */}
      <ConfirmDialog
        open={revokeTarget !== null}
        title={t('Revoke buyer-confirmation authorisation', '撤销采购确认授权')}
        description={revokeTarget ? `${revokeTarget.username} · ${t('account', '账户')} ${revokeTarget.accountLetter}` : undefined}
        confirmLabel={t('Revoke authorisation', '撤销授权')}
        cancelLabel={t('Cancel', '取消')}
        tone="danger"
        busy={revokeBusy}
        error={revokeError}
        onConfirm={() => void runRevokeConfirmer()}
        onCancel={() => {
          if (!revokeBusy) {
            setRevokeTarget(null);
            setRevokeReason('');
            setRevokeError('');
          }
        }}
        testId="confirmer-revoke-dialog"
      >
        <div className="space-y-2">
          <p className="text-xs leading-relaxed text-[var(--muted)]">
            {t(
              'Revocation takes effect immediately; pending acceptance by this account becomes invalid. Re-granting creates a new instance and does not revive earlier plan acceptances.',
              '撤销立即生效；该账户此前的待确认接受记录随之失效。重新授权会创建新实例，不会复活此前的方案接受记录。'
            )}
          </p>
          <label htmlFor="confirmer-revoke-reason" className="block text-xs font-semibold">
            {t('Reason (optional, recorded in audit)', '原因（可选，写入审计）')}
          </label>
          <textarea
            id="confirmer-revoke-reason"
            value={revokeReason}
            onChange={event => setRevokeReason(event.target.value)}
            maxLength={500}
            rows={2}
            data-testid="confirmer-revoke-reason"
            className="fo-input min-h-[64px] resize-y"
          />
        </div>
      </ConfirmDialog>

      <CredentialDeliveryDialog
        open={credential !== null}
        title={credential?.title}
        username={credential?.username}
        password={credential?.password ?? ''}
        onClose={() => setCredential(null)}
        testId="customer-credential-dialog"
      />
    </div>
  );
};
