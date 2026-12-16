/**
 * P24–P29 · Fulfilment workbench (top-level `fulfillment` tab).
 *
 * Mounted by Lead as:
 *   import { FulfillmentWorkbenchView, FULFILLMENT_VIEW_PERMISSIONS } from './views/v1Fulfillment';
 *   <FulfillmentWorkbenchView can={can} scope={isSales ? 'sales' : 'admin'} />
 *
 * Internal sub-tabs (permission-filtered): Dispatch · Packing · Documents ·
 * Logistics · Corrections. Order selection uses the pending-dispatch queue;
 * dispatch/packing/logistics reuse the order-drawer panels so the same rules
 * apply everywhere.
 */
import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Boxes,
  FileText,
  RefreshCw,
  Search,
  Settings2,
  Truck,
  Wrench,
} from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import { PageHeader } from '../../components/v1Ops/PageHeader';
import { SectionCard } from '../../components/v1Ops/SectionCard';
import { DataTable, type DataTableColumn } from '../../components/v1Ops/DataTable';
import { Tabs, TabPanel } from '../../components/v1Ops/Tabs';
import { FormField } from '../../components/v1Ops/FormField';
import { EmptyState, InlineAlert, LoadingState } from '../../components/v1Ops/states';
import { useAsyncData } from '../../components/v1Ops/useAsyncData';
import {
  createTemplateVersion,
  getBusinessDefaults,
  getDocumentRules,
  getOrderFulfillment,
  listDocumentTemplates,
  listFulfillmentQueue,
  listRecentOrdersForFulfillment,
  makeIdempotencyKey,
  publishTemplateVersion,
  saveBusinessDefaults,
  saveDocumentRules,
} from '../../api/v1Finance';
import type {
  BusinessDefaultsDto,
  DocumentRequiredRuleDto,
  DocumentTemplateDto,
  DocType,
  FulfillmentQueueRowDto,
  FulfillmentTabKey,
  OrderFulfillmentDetailDto,
  TransportMode,
  V1FinanceScope,
} from '../../typesV1Finance';
import {
  AccessDenied,
  EmptyBlock,
  FinanceBadge,
  PanelError,
  SubHeading,
  financeErrorMessage,
  fmtDate,
  inputClass,
  todayInput,
} from '../v1Finance/financeShared';
import { FulfillmentOrderPanel } from './FulfillmentOrderPanel';
import { ShipmentOverdueScanCard } from './OverdueScanCards';
import { PackingEditor } from './PackingEditor';
import { DocumentsOrderPanel } from './DocumentsOrderPanel';
import { CorrectionsPanel } from './CorrectionsPanel';

export const FULFILLMENT_VIEW_PERMISSIONS: string[] = [
  'fulfillment.dispatch',
  'fulfillment.pack',
  'fulfillment.document.write',
  'fulfillment.logistics.write',
  'fulfillment.template.manage',
  'fulfillment.defaults.manage',
  'inventory.correction.request',
  'inventory.correction.approve',
  'inventory.correction.execute',
  'orders.read_all',
  'sales.read_all',
  'orders.operate_on_behalf',
];

export const FULFILLMENT_TAB_PERMISSIONS: Record<FulfillmentTabKey, string[]> = {
  dispatch: ['fulfillment.dispatch', 'fulfillment.pack', 'fulfillment.logistics.write', 'fulfillment.document.write', 'orders.read_all', 'sales.read_all', 'orders.operate_on_behalf'],
  packing: ['fulfillment.pack', 'fulfillment.dispatch', 'fulfillment.logistics.write', 'orders.read_all', 'sales.read_all'],
  documents: ['fulfillment.document.write', 'fulfillment.template.manage', 'fulfillment.defaults.manage', 'orders.read_all', 'sales.read_all'],
  logistics: ['fulfillment.logistics.write', 'fulfillment.dispatch', 'orders.read_all', 'sales.read_all'],
  corrections: ['inventory.correction.request', 'inventory.correction.approve', 'inventory.correction.execute', 'orders.read_all', 'sales.read_all', 'inventory.read'],
};

const TAB_ORDER: FulfillmentTabKey[] = ['dispatch', 'packing', 'documents', 'logistics', 'corrections'];

export function fulfillmentVisibleTabs(can: (permission: string) => boolean): FulfillmentTabKey[] {
  return TAB_ORDER.filter(tab => FULFILLMENT_TAB_PERMISSIONS[tab].some(permission => can(permission)));
}

export interface FulfillmentWorkbenchViewProps {
  can: (permission: string) => boolean;
  scope?: V1FinanceScope;
  initialTab?: FulfillmentTabKey;
}

const TAB_LABELS: Record<FulfillmentTabKey, { en: string; zh: string }> = {
  dispatch: { en: 'Dispatch queue', zh: '待出库与出库' },
  packing: { en: 'Packing', zh: '装箱' },
  documents: { en: 'Documents (PI/CI/PL)', zh: '单据（PI/CI/PL）' },
  logistics: { en: 'Logistics & delivery', zh: '物流与签收' },
  corrections: { en: 'Inventory corrections', zh: '库存更正' },
};

/* -------------------------------------------------------------------------- */
/* Pending-dispatch queue                                                     */
/* -------------------------------------------------------------------------- */

const OrderQueue: React.FC<{
  can: (permission: string) => boolean;
  scope: V1FinanceScope;
  selectedOrderId: string | null;
  onSelect: (orderId: string) => void;
  refreshKey: number;
  /**
   * Include shipped/completed/cancelled orders from the order list. Used by the
   * logistics and documents tabs: delivery confirmation and post-shipment
   * document versions target orders that left the CONFIRMED-only dispatch queue.
   */
  includeRecent?: boolean;
}> = ({ scope, selectedOrderId, onSelect, refreshKey, includeRecent = false }) => {
  const { t } = useInternalLanguage();
  const state = useAsyncData(async () => {
    const [queue, recent] = await Promise.all([
      listFulfillmentQueue({}).catch(() => [] as FulfillmentQueueRowDto[]),
      includeRecent ? listRecentOrdersForFulfillment(scope) : Promise.resolve([] as FulfillmentQueueRowDto[]),
    ]);
    const seen = new Set(queue.map(row => row.orderId));
    const merged = [...queue];
    for (const row of recent) {
      if (seen.has(row.orderId)) continue;
      seen.add(row.orderId);
      merged.push(row);
    }
    return merged;
  }, [refreshKey, includeRecent, scope]);
  const [search, setSearch] = useState('');
  const [overdueOnly, setOverdueOnly] = useState(false);
  const today = todayInput();

  const rows = state.data ?? [];
  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return rows.filter(row => {
      const overdue = Boolean(row.promisedShipDate && row.promisedShipDate < today && row.status !== 'SHIPPED' && row.status !== 'COMPLETED');
      if (overdueOnly && !overdue) return false;
      if (!term) return true;
      return (
        row.orderNo.toLowerCase().includes(term) ||
        (row.companyName ?? '').toLowerCase().includes(term) ||
        (row.customerName ?? '').toLowerCase().includes(term)
      );
    });
  }, [rows, search, overdueOnly, today]);

  const columns: DataTableColumn<FulfillmentQueueRowDto>[] = [
    {
      key: 'order',
      header: t('Order / customer', '订单 / 客户'),
      render: row => (
        <div>
          <button type="button" className="text-left font-mono text-[11px] font-bold underline underline-offset-2" onClick={() => onSelect(row.orderId)} data-testid={`fulfillment-queue-open-${row.orderId}`}>
            {row.orderNo}
          </button>
          <div className="text-[11px] text-[var(--muted)]">{row.companyName ?? row.customerName ?? '—'}</div>
        </div>
      ),
    },
    {
      key: 'state',
      header: t('Finance / risk / fulfilment', '财务 / 风险 / 履约'),
      render: row => (
        <div className="flex flex-wrap gap-1">
          {row.financialState && <FinanceBadge kind="financial" value={row.financialState} />}
          {row.riskState && <FinanceBadge kind="risk" value={row.riskState} />}
          {row.inventoryState && <FinanceBadge kind="inventory" value={row.inventoryState} />}
          {row.fulfillmentState && <FinanceBadge kind="fulfillment" value={row.fulfillmentState} />}
        </div>
      ),
    },
    {
      key: 'progress',
      header: t('Progress', '进度'),
      render: row => (
        <div className="text-[11px]">
          {typeof row.dispatchedQuantity === 'number' && typeof row.totalQuantity === 'number' ? (
            <div>
              {row.dispatchedQuantity}/{row.totalQuantity} PCS
            </div>
          ) : null}
          {typeof row.warehouseCount === 'number' && row.warehouseCount > 0 && (
            <div className="text-[var(--muted)]">
              {row.dispatchedWarehouseCount ?? 0}/{row.warehouseCount} {t('warehouses', '仓')}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'promised',
      header: t('Promised ship date', '承诺出货日'),
      render: row => {
        const overdue = Boolean(row.promisedShipDate && row.promisedShipDate < today && row.status !== 'SHIPPED' && row.status !== 'COMPLETED');
        return (
          <div>
            <div className={`text-[11px] font-semibold ${overdue ? 'text-rose-700' : ''}`}>{row.promisedShipDate ? fmtDate(row.promisedShipDate) : '—'}</div>
            {overdue && <span className="rounded-full border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-800">{t('Overdue', '已逾期')}</span>}
            {row.hasActiveFreeze && <span className="ml-1 rounded-full border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-800">{t('Frozen', '冻结')}</span>}
          </div>
        );
      },
    },
    {
      key: 'blockers',
      header: t('Blockers', '阻断'),
      render: row => (
        <div className="flex flex-wrap gap-1">
          {(row.missingDocuments ?? []).map(doc => (
            <span key={doc} className="rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
              {t('missing', '缺')} {doc}
            </span>
          ))}
          {(row.blockers ?? []).slice(0, 2).map(blocker => (
            <span key={blocker} className="rounded-full border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] text-rose-800">
              {blocker}
            </span>
          ))}
          {(row.missingDocuments ?? []).length === 0 && (row.blockers ?? []).length === 0 && <span className="text-[10px] text-[var(--muted)]">—</span>}
        </div>
      ),
    },
    {
      key: 'actions',
      header: t('Actions', '操作'),
      render: row => (
        <button
          type="button"
          className={`fo-btn min-h-[34px] px-2.5 text-[11px] ${selectedOrderId === row.orderId ? 'fo-btn-primary' : ''}`}
          data-testid={`fulfillment-queue-select-${row.orderId}`}
          onClick={() => onSelect(row.orderId)}
        >
          {selectedOrderId === row.orderId ? t('Selected', '已选择') : t('Open', '打开')}
        </button>
      ),
    },
  ];

  return (
    <SectionCard
      title={includeRecent ? t('Orders in scope (includes shipped / completed)', '范围内订单（含已发货/已完成）') : t('Pending-dispatch queue', '待出库队列')}
      description={t(
        'Orders in finance settlement / fulfilment scope. Overdue is an internal reminder only — it never releases stock, auto-cancels or auto-completes delivery. Dispatch requires settled finance, normal risk, no active freeze, required documents and locked reservation.',
        '财务核销/履约范围内的订单；逾期仅为内部提醒，不释放库存、不自动取消、不自动完成签收；出库需满足已结清、风险正常、无生效冻结、必需单据齐备与预留锁定。'
      )}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" aria-hidden="true" />
            <input
              type="search"
              value={search}
              onChange={event => setSearch(event.target.value)}
              placeholder={t('Search order or customer', '搜索订单号/客户')}
              aria-label={t('Search dispatch queue', '搜索待出库队列')}
              data-testid="fulfillment-queue-search"
              className="fo-input min-h-[38px] !pl-8 text-xs"
            />
          </div>
          <label className="inline-flex min-h-[38px] items-center gap-1.5 text-[11px] font-semibold">
            <input type="checkbox" checked={overdueOnly} onChange={event => setOverdueOnly(event.target.checked)} data-testid="fulfillment-queue-overdue-only" />
            {t('Overdue only', '仅看逾期')}
          </label>
          <button type="button" className="fo-btn min-h-[38px] text-[11px]" onClick={state.reload} data-testid="fulfillment-queue-refresh">
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {t('Refresh', '刷新')}
          </button>
        </div>
      }
      testId="fulfillment-queue"
    >
      {state.error ? <PanelError error={state.error} onRetry={state.reload} testId="fulfillment-queue-error" /> : null}
      <DataTable
        columns={columns}
        rows={filtered}
        rowKey={row => row.orderId}
        caption={t('Pending-dispatch queue', '待出库队列')}
        loading={state.loading && !state.data}
        loadingLabel={t('Loading dispatch queue…', '正在加载待出库队列…')}
        empty={
          <EmptyState
            icon={<Boxes className="h-5 w-5" />}
            title={search || overdueOnly ? t('No orders match the filters.', '没有符合筛选条件的订单。') : t('No orders in the dispatch queue.', '暂无待出库订单。')}
            description={t('Orders appear after settlement moves the reservation to fulfilment lock. If another tab shows pending orders, check the finance state and filters.', '订单核销并转入履约锁定后会出现在此；若仍无数据，请检查财务状态与筛选条件。')}
            testId="fulfillment-queue-empty"
          />
        }
        testId="fulfillment-queue-table"
      />
    </SectionCard>
  );
};

/* -------------------------------------------------------------------------- */
/* Packing workbench                                                          */
/* -------------------------------------------------------------------------- */

const PackingWorkbench: React.FC<{ orderId: string; scope: V1FinanceScope }> = ({ orderId, scope }) => {
  const { t } = useInternalLanguage();
  const state = useAsyncData<OrderFulfillmentDetailDto>(() => getOrderFulfillment(orderId, scope), [orderId, scope]);

  if (state.error && !state.data) {
    return <PanelError error={state.error} onRetry={state.reload} testId="packing-workbench-error" />;
  }
  if (!state.data) {
    return <LoadingState variant="section" label={t('Loading order packing…', '正在加载装箱信息…')} testId="packing-workbench-loading" />;
  }
  const detail = state.data;
  const shipped = detail.status === 'SHIPPED' || ['DISPATCHED', 'DELIVERED', 'COMPLETED'].includes(detail.fulfillmentState ?? '');
  return (
    <SectionCard
      title={t('Actual packing', '实际装箱')}
      description={t(
        'Recording cartons for the selected order. Packing quantity must match the order / dispatch facts before final documents; actual packing never writes back to product packaging defaults. Packing locks after dispatch or issued documents.',
        '为所选订单记录装箱；单据/最终出库前装箱数量须与订单/出库事实一致；实际装箱不反写产品包装默认值；出库或正式单据出具后装箱锁定。'
      )}
      actions={
        <div className="flex flex-wrap items-center gap-1.5">
          <FinanceBadge kind="financial" value={detail.financialState} />
          <FinanceBadge kind="inventory" value={detail.inventoryState} />
          <FinanceBadge kind="fulfillment" value={detail.fulfillmentState} />
          <button type="button" className="fo-btn min-h-[38px] text-[11px]" onClick={state.reload} data-testid="packing-workbench-refresh">
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {t('Refresh', '刷新')}
          </button>
        </div>
      }
      testId="packing-workbench"
    >
      {detail.financialState !== 'SETTLED' && (
        <InlineAlert tone="warning" className="mb-3">
          {t('The order is not settled yet. Packing can be prepared, but dispatch stays blocked until finance settles the order.', '订单尚未结清；可预先准备装箱，但在财务核销前出库保持阻断。')}
        </InlineAlert>
      )}
      <PackingEditor
        orderId={orderId}
        scope={scope}
        initial={detail.packing}
        lines={detail.reservationLines}
        locked={detail.packing.locked || shipped}
        onSaved={() => state.reload()}
      />
    </SectionCard>
  );
};

/* -------------------------------------------------------------------------- */
/* Document settings (templates / required rules / business defaults)         */
/* -------------------------------------------------------------------------- */

const SHIPPING_METHODS: TransportMode[] = ['Express', 'Air', 'Sea', 'Customer Pickup', 'Other'];
const DOC_TYPES: DocType[] = ['PI', 'CI', 'PL'];

const DocumentSettingsPanel: React.FC<{ can: (permission: string) => boolean }> = ({ can }) => {
  const { t } = useInternalLanguage();
  const canTemplates = can('fulfillment.template.manage');
  const canRules = can('fulfillment.template.manage');
  const canDefaults = can('fulfillment.defaults.manage');

  const state = useAsyncData(async () => {
    const safe = <T,>(promise: Promise<T>, fallback: T) => promise.catch(() => fallback);
    const [templates, rules, defaults] = await Promise.all([
      canTemplates ? safe(listDocumentTemplates(), [] as DocumentTemplateDto[]) : Promise.resolve([] as DocumentTemplateDto[]),
      canRules ? safe(getDocumentRules(), [] as DocumentRequiredRuleDto[]) : Promise.resolve([] as DocumentRequiredRuleDto[]),
      canDefaults ? safe(getBusinessDefaults(), { values: {} } as BusinessDefaultsDto) : Promise.resolve({ values: {} } as BusinessDefaultsDto),
    ]);
    return { templates, rules, defaults };
  }, [canTemplates, canRules, canDefaults]);

  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [bodyTemplate, setBodyTemplate] = useState('');
  const [changeNote, setChangeNote] = useState('');
  const [templateBusy, setTemplateBusy] = useState(false);
  const [rulesDraft, setRulesDraft] = useState<Record<string, { required: boolean; active: boolean }>>({});
  const [rulesBusy, setRulesBusy] = useState(false);
  const [defaultsDraft, setDefaultsDraft] = useState<Record<string, string>>({});
  const [defaultsBusy, setDefaultsBusy] = useState(false);
  const templateKey = useRef(makeIdempotencyKey('doc-template'));

  const templates = state.data?.templates ?? [];
  const rules = state.data?.rules ?? [];
  const defaults = state.data?.defaults ?? { values: {} };

  // Rules and defaults are derived from server data plus local overrides, so
  // no init effect can race with user edits. A post-save reload refreshes the
  // baseline while clearing the overrides.
  const ruleState = React.useCallback(
    (method: TransportMode, docType: DocType): { required: boolean; active: boolean } => {
      const key = `${method}::${docType}`;
      const override = rulesDraft[key];
      if (override) return override;
      const existing = rules.find(item => item.shippingMethod === method && item.docType === docType);
      // The backend defaults unconfigured rules to active=false; the matrix
      // only exposes "required", so active is normalised to true on save.
      return { required: existing?.required ?? false, active: true };
    },
    [rules, rulesDraft]
  );

  const serializeDefault = (value: unknown): string =>
    typeof value === 'string' ? value : JSON.stringify(value ?? null, null, 2);
  const defaultKeys = [...new Set([...Object.keys(defaults.values ?? {}), ...Object.keys(defaultsDraft)])];
  const defaultValue = (key: string): string =>
    Object.prototype.hasOwnProperty.call(defaultsDraft, key)
      ? defaultsDraft[key]
      : serializeDefault((defaults.values ?? {})[key]);

  React.useEffect(() => {
    if (!templateId && templates.length > 0) setTemplateId(templates[0].id);
  }, [templateId, templates]);

  const submitRuleSave = async () => {
    if (rulesBusy) return;
    setRulesBusy(true);
    setError('');
    setNotice('');
    try {
      const payload = SHIPPING_METHODS.flatMap(method =>
        DOC_TYPES.map(docType => ({
          shippingMethod: method,
          docType,
          required: ruleState(method, docType).required,
          // Ticking "required" must also activate the rule; the backend only
          // enforces rules with active = true.
          active: true,
        }))
      );
      await saveDocumentRules(payload);
      setRulesDraft({});
      setNotice(t('Required-document rules saved. Required documents must be issued and published before dispatch.', '必需单据规则已保存；必需单据须在出库前出具并发布。'));
      state.reload();
    } catch (caught) {
      setError(financeErrorMessage(caught, t));
    } finally {
      setRulesBusy(false);
    }
  };

  const submitTemplateVersion = async () => {
    if (templateBusy || !templateId) return;
    if (!bodyTemplate.trim()) {
      setError(t('Enter the template body.', '请填写模板正文。'));
      return;
    }
    setTemplateBusy(true);
    setError('');
    setNotice('');
    try {
      const version = await createTemplateVersion(templateId, {
        ...(changeNote.trim() ? { changeNote: changeNote.trim() } : {}),
        bodyFormat: 'HTML',
        bodyTemplate: bodyTemplate.trim(),
      });
      templateKey.current = makeIdempotencyKey('doc-template');
      setBodyTemplate('');
      setChangeNote('');
      setNotice(t(`Template v${version.version} saved as DRAFT. Publish it to make it usable; published versions are never overwritten.`, `模板 v${version.version} 已保存为草稿；发布后方可使用；已发布版本不可覆盖。`));
      state.reload();
    } catch (caught) {
      setError(financeErrorMessage(caught, t));
    } finally {
      setTemplateBusy(false);
    }
  };

  const submitPublishVersion = async (versionId: string) => {
    setError('');
    setNotice('');
    try {
      await publishTemplateVersion(versionId);
      setNotice(t('Template version published. Earlier published versions are retained; issued documents keep their snapshotted version.', '模板版本已发布；历史已发布版本保留；已出具单据继续使用其快照版本。'));
      state.reload();
    } catch (caught) {
      setError(financeErrorMessage(caught, t));
    }
  };

  const submitDefaults = async () => {
    if (defaultsBusy) return;
    setDefaultsBusy(true);
    setError('');
    setNotice('');
    try {
      const values: Record<string, unknown> = {};
      for (const key of defaultKeys) {
        const trimmedKey = key.trim();
        if (!trimmedKey) continue;
        const value = defaultValue(key).trim();
        let parsedValue: unknown = value;
        if (value.startsWith('{') || value.startsWith('[')) {
          try {
            parsedValue = JSON.parse(value);
          } catch {
            /* store as plain text */
          }
        }
        // The PUT replaces the full defaults set; keep existing descriptions
        // so editing a value does not silently drop them.
        const description = defaults.descriptions?.[trimmedKey];
        values[trimmedKey] = description ? { value: parsedValue, description } : parsedValue;
      }
      await saveBusinessDefaults(values);
      setDefaultsDraft({});
      setNotice(t('Business defaults saved. Already-issued documents keep their snapshotted data; no credentials may be stored here.', '业务默认资料已保存；已出具单据保留快照数据；此处不得存放凭据。'));
      state.reload();
    } catch (caught) {
      setError(financeErrorMessage(caught, t));
    } finally {
      setDefaultsBusy(false);
    }
  };

  return (
    <div className="space-y-4" data-testid="document-settings">
      {notice && (
        <InlineAlert tone="success" live="polite" dismissible onDismiss={() => setNotice('')} testId="document-settings-notice">
          {notice}
        </InlineAlert>
      )}
      {error && (
        <InlineAlert tone="danger" live="assertive" dismissible onDismiss={() => setError('')} testId="document-settings-error">
          {error}
        </InlineAlert>
      )}
      {state.error ? <PanelError error={state.error} onRetry={state.reload} testId="document-settings-load-error" /> : null}

      {canRules && (
        <SectionCard
          title={t('Required documents by transport mode', '按运输方式配置必需单据')}
          description={t(
            'Admin-managed (`fulfillment.template.manage`). A required PI/CI/PL must be issued AND published before dispatch; unconfigured rules enforce nothing. Changes never rewrite issued documents.',
            '由管理员维护（fulfillment.template.manage）；必需的 PI/CI/PL 须在出库前出具并发布；未配置规则不强制；规则变更不重写已出具单据。'
          )}
          actions={
            <button type="button" className="fo-btn fo-btn-primary min-h-[38px] text-[11px]" onClick={() => void submitRuleSave()} disabled={rulesBusy} data-testid="doc-rules-save">
              {rulesBusy ? t('Saving…', '保存中…') : t('Save rules', '保存规则')}
            </button>
          }
          testId="document-rules"
        >
          <div className="overflow-x-auto">
            <table className="fo-table w-full min-w-[520px] text-xs">
              <thead>
                <tr>
                  <th>{t('Transport mode', '运输方式')}</th>
                  {DOC_TYPES.map(docType => (
                    <th key={docType} className="text-center">
                      {docType} {t('required', '必需')}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {SHIPPING_METHODS.map(method => (
                  <tr key={method}>
                    <td className="font-semibold">{method}</td>
                    {DOC_TYPES.map(docType => {
                      const key = `${method}::${docType}`;
                      const value = ruleState(method, docType);
                      return (
                        <td key={docType} className="text-center">
                          <input
                            type="checkbox"
                            checked={value.required}
                            onChange={event => setRulesDraft(prev => ({ ...prev, [key]: { ...value, required: event.target.checked } }))}
                            aria-label={t(`${method} requires ${docType}`, `${method} 需要 ${docType}`)}
                            data-testid={`doc-rule-${method}-${docType}`}
                          />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </SectionCard>
      )}

      {canTemplates && (
        <SectionCard
          title={t('Document templates & versions', '单据模板与版本')}
          description={t(
            'Published versions are immutable; changes create a new DRAFT version and publishing retires nothing historical. Templates use a small controlled syntax: scalar variables like {{orderNo}} plus {{#lines}}…{{/lines}} and {{#cartons}}…{{/cartons}} blocks — no expressions, property paths, nested blocks or active HTML; invalid bodies are rejected with 400 invalid_template_body. A real production template must be supplied by the Owner — synthetic/dev templates must not be presented as formal.',
            '已发布版本不可修改；变更生成新草稿版本，发布不删除历史。模板仅支持受控语法：标量变量（如 {{orderNo}}）及 {{#lines}}…{{/lines}}、{{#cartons}}…{{/cartons}} 区块；不允许表达式、属性路径、嵌套区块或可执行 HTML，非法正文返回 400 invalid_template_body。正式模板须由 Owner 提供，合成/开发模板不得冒充正式模板。'
          )}
          testId="document-templates"
        >
          {templates.length === 0 ? (
            <EmptyBlock testId="document-templates-empty">
              {t('No document templates are configured. Contact an administrator; missing templates must not be treated as "no documents required".', '尚未配置单据模板；请联系管理员；不得把“未配置模板”当作“无需单据”。')}
            </EmptyBlock>
          ) : (
            <div className="space-y-3">
              {templates.map(template => (
                <div key={template.id} className="rounded-xl border border-[var(--line)] bg-white p-3" data-testid={`doc-template-${template.id}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <FinanceBadge kind="docType" value={template.docType} />
                      <span className="font-bold">{template.name}</span>
                      {!template.active && <span className="rounded-full border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">{t('Inactive', '停用')}</span>}
                    </div>
                    <span className="text-[10px] text-[var(--muted)]">{(template.versions ?? []).length} {t('versions', '个版本')}</span>
                  </div>
                  {template.description && <div className="mt-1 text-[11px] text-[var(--muted)]">{template.description}</div>}
                  {template.versions && template.versions.length > 0 && (
                    <ul className="mt-2 space-y-1">
                      {template.versions.map(version => (
                        <li key={version.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--subtle-bg)] px-2.5 py-1.5 text-[11px]">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-bold">v{version.version}</span>
                            <span
                              className={`rounded-full border px-1.5 py-0.5 text-[10px] font-bold ${
                                version.status === 'PUBLISHED'
                                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                  : version.status === 'DRAFT'
                                    ? 'border-amber-200 bg-amber-50 text-amber-900'
                                    : 'border-slate-200 bg-slate-100 text-slate-600'
                              }`}
                            >
                              {version.status}
                            </span>
                            {version.publishedByLabel && <span className="text-[10px] text-[var(--muted)]">{version.publishedByLabel} · {fmtDate(version.publishedAt)}</span>}
                            {version.changeNote && <span className="text-[10px] text-[var(--muted)]">{version.changeNote}</span>}
                          </div>
                          {version.status === 'DRAFT' && (
                            <button type="button" className="fo-btn min-h-[32px] px-2.5 text-[11px]" data-testid={`doc-template-publish-${version.id}`} onClick={() => void submitPublishVersion(version.id)}>
                              {t('Publish version', '发布版本')}
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
              <div className="rounded-xl border border-[var(--line)] p-3">
                <SubHeading title={t('Create a new template version (draft)', '新建模板版本（草稿）')} hint={t('Publishing an existing version is required before it can be used for generated documents.', '新版本需先发布后才可用于生成单据。')} />
                <div className="grid gap-2 sm:grid-cols-2">
                  <FormField id="doc-template-select" label={t('Template', '模板')} required>
                    <select id="doc-template-select" value={templateId} onChange={event => setTemplateId(event.target.value)} className={inputClass} data-testid="doc-template-select">
                      {templates.map(template => (
                        <option key={template.id} value={template.id}>
                          {template.name} ({template.docType})
                        </option>
                      ))}
                    </select>
                  </FormField>
                  <FormField id="doc-template-note" label={t('Change note (optional)', '变更说明（可选）')}>
                    <input id="doc-template-note" value={changeNote} onChange={event => setChangeNote(event.target.value)} maxLength={500} className={inputClass} data-testid="doc-template-note" />
                  </FormField>
                </div>
                <FormField
                  id="doc-template-body"
                  label={t('Template body (controlled variables, HTML/TEXT)', '模板正文（受控变量，HTML/TEXT）')}
                  required
                  className="mt-2"
                  hint={t(
                    'Controlled syntax only: {{orderNo}} etc. and {{#lines}}…{{/lines}} / {{#cartons}}…{{/cartons}} blocks; unknown variables, expressions ({{a + 1}}), property paths ({{order.no}}), triple braces and active HTML (script/iframe/style/event handlers/javascript:) are rejected. Without any {{…}} tokens the body is shown as plain text in the PDF/HTML; values are escaped. Do not paste credentials.',
                    '仅支持受控语法：{{orderNo}} 等标量变量与 {{#lines}}…{{/lines}}、{{#cartons}}…{{/cartons}} 区块；未知变量、表达式（{{a + 1}}）、属性路径（{{order.no}}）、三重花括号及可执行 HTML（script/iframe/style/事件属性/javascript:）会被拒绝；不含 {{…}} 时正文按纯文本嵌入 PDF/HTML；变量值会转义；请勿粘贴凭据。'
                  )}
                >
                  <textarea
                    id="doc-template-body"
                    value={bodyTemplate}
                    onChange={event => setBodyTemplate(event.target.value)}
                    rows={5}
                    className={`${inputClass} font-mono text-[11px]`}
                    data-testid="doc-template-body"
                    placeholder={'<h1>{{docTypeLabel}} {{documentNo}}</h1>\n<p>{{companyName}} · {{totalUsd}}</p>\n{{#lines}}<li>{{skuCode}} × {{quantity}} — {{lineTotalUsd}}</li>{{/lines}}'}
                  />
                </FormField>
                <details className="mt-2 rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)]/40 p-3 text-[11px]" data-testid="doc-template-vars-help">
                  <summary className="cursor-pointer font-bold text-[var(--ink)]">
                    {t('Supported template variables & blocks', '支持的模板变量与区块')}
                  </summary>
                  <div className="mt-2 space-y-1.5 leading-relaxed text-[var(--muted)]">
                    <div>
                      <span className="font-semibold text-[var(--ink)]">{t('Scalar variables', '标量变量')}:</span>{' '}
                      <span className="font-mono break-words">
                        {'{{orderId}} {{orderNo}} {{documentNo}} {{docType}} {{docTypeLabel}} {{version}} {{issueDate}} {{generatedAt}} {{status}} {{issuedBy}} {{issuedAt}} {{companyName}} {{companyCode}} {{customerName}} {{destinationCountry}} {{shippingMethod}} {{currency}} {{totalCents}} {{totalUsd}} {{totalQuantity}} {{lineCount}} {{cartonCount}} {{totalCartons}} {{totalCbm}} {{totalGrossWeightKg}} {{totalNetWeightKg}} {{exporterName}} {{exporterAddress}} {{notifyParty}} {{bankReference}} {{defaultTerms}} {{terms}} {{buyerReference}} {{shippingMarks}} {{carrier}} {{forwarder}} {{trackingNo}} {{trackingUrl}} {{etaDate}} {{promisedShipDate}}'}
                      </span>
                    </div>
                    <div>
                      <span className="font-semibold text-[var(--ink)]">{'{{#lines}} … {{/lines}}'}:</span>{' '}
                      <span className="font-mono break-words">
                        {'{{lineNumber}} {{skuCode}} {{productCode}} {{productTitle}} {{colorName}} {{quantity}} {{unitPriceCents}} {{unitPriceUsd}} {{lineTotalCents}} {{lineTotalUsd}} {{hsCode}} {{customsName}} {{customsMaterial}} {{customsOrigin}} {{customsUnit}} {{customsUsage}} {{customsElements}}'}
                      </span>
                    </div>
                    <div>
                      <span className="font-semibold text-[var(--ink)]">{'{{#cartons}} … {{/cartons}}'}:</span>{' '}
                      <span className="font-mono break-words">
                        {'{{cartonNo}} {{cartonType}} {{status}} {{lengthCm}} {{widthCm}} {{heightCm}} {{grossWeightKg}} {{netWeightKg}} {{measuredWeightKg}} {{cbm}} {{shippingMarks}} {{itemsSummary}} {{quantity}}'}
                      </span>
                    </div>
                    <div>
                      {t(
                        'No expressions, property paths, filter pipes, nested blocks, triple braces or active HTML; unclosed blocks and unknown variables are rejected at version creation (400 invalid_template_body). Template HTML is converted to text for the PDF export.',
                        '不支持表达式、属性路径、过滤器、嵌套区块、三重花括号或可执行 HTML；未闭合区块与未知变量在创建版本时即被拒绝（400 invalid_template_body）；PDF 导出时模板 HTML 会转为文本。'
                      )}
                    </div>
                  </div>
                </details>
                <div className="mt-2 flex items-center justify-between gap-2">
                  <span className="text-[10px] text-[var(--muted)]">
                    {t('A new version number is assigned automatically. Real production templates are an Owner gate; do not present test templates as formal.', '版本号自动递增；正式模板为 Owner 门禁，测试模板不得冒充正式单据。')}
                  </span>
                  <button type="button" className="fo-btn fo-btn-primary min-h-[38px] text-[11px]" onClick={() => void submitTemplateVersion()} disabled={templateBusy || !templateId} data-testid="doc-template-create-version">
                    {templateBusy ? t('Saving…', '保存中…') : t('Create draft version', '创建草稿版本')}
                  </button>
                </div>
              </div>
            </div>
          )}
        </SectionCard>
      )}

      {canDefaults && (
        <SectionCard
          title={t('Business defaults (exporter / consignee / bank reference / terms)', '业务默认资料（出口商/收货人/银行引用/条款）')}
          description={t(
            'Manager-maintained non-secret defaults used when generating documents. Never store credentials or full bank account numbers. Changes only affect future generated documents.',
            '由经理维护的非密默认资料，用于生成单据；不得存放凭据或完整银行账号；变更仅影响后续生成的单据。'
          )}
          actions={
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                className="fo-btn min-h-[38px] text-[11px]"
                onClick={() => {
                  let n = defaultKeys.length + 1;
                  while (defaultKeys.includes(`custom_${n}`)) n += 1;
                  setDefaultsDraft(prev => ({ ...prev, [`custom_${n}`]: '' }));
                }}
                data-testid="doc-defaults-add"
              >
                {t('Add field', '新增字段')}
              </button>
              <button type="button" className="fo-btn fo-btn-primary min-h-[38px] text-[11px]" onClick={() => void submitDefaults()} disabled={defaultsBusy} data-testid="doc-defaults-save">
                {defaultsBusy ? t('Saving…', '保存中…') : t('Save defaults', '保存默认资料')}
              </button>
            </div>
          }
          testId="document-defaults"
        >
          {defaultKeys.length === 0 ? (
            <EmptyBlock testId="document-defaults-empty">
              {t('No business defaults configured yet. Add fields such as exporter_name, notify_party, bank_reference, default_terms.', '尚未配置业务默认资料；可添加 exporter_name、notify_party、bank_reference、default_terms 等字段。')}
            </EmptyBlock>
          ) : (
            <ul className="space-y-2">
              {defaultKeys.map(key => {
                const value = defaultValue(key);
                return (
                <li key={key} className="grid gap-2 sm:grid-cols-[minmax(0,200px)_minmax(0,1fr)]">
                  <FormField id={`default-key-${key}`} label={t('Key', '字段名')}>
                    <input
                      id={`default-key-${key}`}
                      value={key}
                      readOnly
                      className={`${inputClass} bg-[var(--subtle-bg)] font-mono text-[11px]`}
                    />
                  </FormField>
                  <FormField id={`default-value-${key}`} label={t('Value', '值')} hint={defaults.descriptions?.[key]}>
                    <textarea
                      id={`default-value-${key}`}
                      value={value}
                      onChange={event => setDefaultsDraft(prev => ({ ...prev, [key]: event.target.value }))}
                      rows={value.length > 80 || value.includes('\n') ? 3 : 1}
                      className={inputClass}
                      data-testid={`doc-default-value-${key}`}
                    />
                  </FormField>
                </li>
                );
              })}
            </ul>
          )}
          {defaults.updatedByLabel && (
            <div className="mt-2 text-[10px] text-[var(--muted)]">
              {t('Last updated by', '最近更新')}: {defaults.updatedByLabel} · {fmtDate(defaults.updatedAt)}
            </div>
          )}
        </SectionCard>
      )}

      {!canRules && !canTemplates && !canDefaults && (
        <EmptyBlock>{t('You do not have permission to manage document templates or defaults.', '当前账户无权维护单据模板或默认资料。')}</EmptyBlock>
      )}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Workbench shell                                                            */
/* -------------------------------------------------------------------------- */

export const FulfillmentWorkbenchView: React.FC<FulfillmentWorkbenchViewProps> = ({ can, scope = 'admin', initialTab }) => {
  const { t } = useInternalLanguage();
  const readScope: V1FinanceScope = scope === 'sales' ? 'sales' : 'admin';
  const visibleTabs = useMemo(() => fulfillmentVisibleTabs(can), [can]);
  const [activeTab, setActiveTab] = useState<FulfillmentTabKey>(() => {
    if (initialTab && visibleTabs.includes(initialTab)) return initialTab;
    return visibleTabs[0] ?? 'dispatch';
  });
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [queueRefreshKey, setQueueRefreshKey] = useState(0);
  const [notice, setNotice] = useState('');

  const refreshAll = (message?: string) => {
    setQueueRefreshKey(value => value + 1);
    if (message) setNotice(message);
  };

  if (visibleTabs.length === 0) {
    return (
      <div data-testid="fulfillment-workbench-denied">
        <PageHeader eyebrow="P24–P29" title={t('Fulfilment & after-sales', '履约与售后')} />
        <AccessDenied required="fulfillment.dispatch / fulfillment.pack / fulfillment.document.write / inventory.correction.*" />
      </div>
    );
  }

  const effectiveTab = visibleTabs.includes(activeTab) ? activeTab : visibleTabs[0];

  return (
    <div data-testid="fulfillment-workbench" data-scope={scope}>
      <PageHeader
        eyebrow="P24–P29 · Fulfilment & documents"
        title={t('Fulfilment workbench', '履约工作台')}
        description={t(
          'Per-warehouse actual dispatch, carton packing, PI/CI/PL documents and templates, logistics history with evidence-based delivery, and approved inventory corrections.',
          '分仓实际出库、装箱、PI/CI/PL 单据与模板、物流历史与凭证据签收，以及审批后的库存更正。'
        )}
        meta={
          <>
            <span>{t('Dispatch requires settled finance, normal risk, no active freeze, required documents and locked reservation', '出库需已结清、风险正常、无生效冻结、必需单据齐备与预留锁定')}</span>
            <span>·</span>
            <span>{t('Partial warehouse dispatch never marks the customer order shipped', '部分仓库出库不会向客户显示整单已发货')}</span>
          </>
        }
      />
      <Tabs<FulfillmentTabKey>
        tabs={visibleTabs.map(tab => ({ key: tab, label: t(TAB_LABELS[tab].en, TAB_LABELS[tab].zh), testId: `fulfillment-subtab-${tab}` }))}
        active={effectiveTab}
        onChange={tab => {
          setActiveTab(tab);
          setNotice('');
        }}
        ariaLabel={t('Fulfilment sections', '履约工作台分区')}
        testId="fulfillment-subtabs"
        className="mb-4"
      />
      {notice && (
        <InlineAlert tone="success" live="polite" dismissible onDismiss={() => setNotice('')} className="mb-3" testId="fulfillment-workbench-notice">
          {notice}
        </InlineAlert>
      )}
      <div role="tabpanel" id={`v1ops-panel-${effectiveTab}`} aria-labelledby={`v1ops-tab-${effectiveTab}`}>
        {(effectiveTab === 'dispatch' || effectiveTab === 'logistics') && (
          <div className="space-y-4">
            <ShipmentOverdueScanCard can={can} onScanned={() => setQueueRefreshKey(value => value + 1)} />
            <OrderQueue
              can={can}
              scope={scope}
              selectedOrderId={selectedOrderId}
              onSelect={setSelectedOrderId}
              refreshKey={queueRefreshKey}
              includeRecent={effectiveTab === 'logistics'}
            />
            {selectedOrderId ? (
              <SectionCard
                title={t('Selected order', '已选订单')}
                description={t('Order-level fulfilment detail; every action is re-validated server-side.', '订单履约明细；所有操作均由服务端重新校验。')}
                actions={
                  <button type="button" className="fo-btn min-h-[38px] text-[11px]" onClick={() => setSelectedOrderId(null)} data-testid="fulfillment-order-deselect">
                    {t('Close order', '关闭订单')}
                  </button>
                }
                testId="fulfillment-selected-order"
              >
                <FulfillmentOrderPanel
                  key={selectedOrderId}
                  orderId={selectedOrderId}
                  scope={scope}
                  can={can}
                  onChanged={() => {
                    setQueueRefreshKey(value => value + 1);
                  }}
                />
              </SectionCard>
            ) : (
              <EmptyBlock testId="fulfillment-select-hint">
                {t('Select an order from the queue to view reservation lines, prechecks, dispatch, packing, documents and logistics.', '请从队列中选择订单，查看预留行、出库前校验、出库、装箱、单据与物流。')}
              </EmptyBlock>
            )}
          </div>
        )}

        {effectiveTab === 'packing' && (
          <div className="space-y-4">
            <OrderQueue can={can} scope={scope} selectedOrderId={selectedOrderId} onSelect={setSelectedOrderId} refreshKey={queueRefreshKey} />
            {selectedOrderId ? (
              <PackingWorkbench key={selectedOrderId} orderId={selectedOrderId} scope={readScope} />
            ) : (
              <EmptyBlock testId="packing-select-hint">{t('Select an order from the queue to edit its packing.', '请从队列中选择订单以编辑装箱。')}</EmptyBlock>
            )}
          </div>
        )}

        {effectiveTab === 'documents' && (
          <div className="space-y-4">
            <OrderQueue
              can={can}
              scope={scope}
              selectedOrderId={selectedOrderId}
              onSelect={setSelectedOrderId}
              refreshKey={queueRefreshKey}
              includeRecent
            />
            {selectedOrderId ? (
              <SectionCard
                title={t('Documents for selected order', '已选订单单据')}
                actions={
                  <button type="button" className="fo-btn min-h-[38px] text-[11px]" onClick={() => setSelectedOrderId(null)} data-testid="documents-deselect">
                    {t('Close order', '关闭订单')}
                  </button>
                }
                testId="documents-selected-order"
              >
                <DocumentsOrderPanel
                  key={selectedOrderId}
                  orderId={selectedOrderId}
                  scope={scope}
                  can={can}
                  onChanged={() => setQueueRefreshKey(value => value + 1)}
                />
              </SectionCard>
            ) : (
              <EmptyBlock testId="documents-select-hint">{t('Select an order to generate, issue, publish or download PI/CI/PL versions.', '请选择订单以生成、出具、发布或下载 PI/CI/PL 版本。')}</EmptyBlock>
            )}
            {(can('fulfillment.template.manage') || can('fulfillment.defaults.manage')) && (
              <DocumentSettingsPanel can={can} />
            )}
          </div>
        )}

        {effectiveTab === 'corrections' && (
          <TabPanel tabKey="corrections" testId="fulfillment-panel-corrections">
            <CorrectionsPanel can={can} />
          </TabPanel>
        )}
      </div>
    </div>
  );
};

export default FulfillmentWorkbenchView;
export { AfterSalesView, AFTER_SALES_VIEW_PERMISSIONS } from './AfterSalesView';
