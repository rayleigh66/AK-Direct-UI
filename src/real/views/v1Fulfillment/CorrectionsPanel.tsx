/**
 * P29 · Inventory corrections (request → approve → execute).
 *
 * Corrections never edit or delete original dispatch/stock/after-sales facts;
 * execution appends reversing/compensating ledger entries through the
 * atomic DB function. Approval and execution are separate permissions, and
 * the requester cannot approve their own request (enforced server-side).
 *
 * Correction line references (dispatch line / reservation line / after-sales
 * line) can be loaded from the selected order's fulfilment detail and
 * after-sales cases, or entered manually when the viewer cannot read them.
 */
import React, { useMemo, useRef, useState } from 'react';
import { CheckCircle2, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import { SectionCard } from '../../components/v1Ops/SectionCard';
import { useStepUp } from '../../components/v1Ops/StepUpProvider';
import { DataTable, type DataTableColumn } from '../../components/v1Ops/DataTable';
import { ConfirmDialog } from '../../components/v1Ops/ConfirmDialog';
import { FormField } from '../../components/v1Ops/FormField';
import { EmptyState, InlineAlert } from '../../components/v1Ops/states';
import { useAsyncData } from '../../components/v1Ops/useAsyncData';
import {
  createCorrection,
  decideCorrection,
  downloadPrivateFile,
  executeCorrection,
  getOrderFulfillment,
  listAfterSalesCases,
  listCorrections,
  listInventoryPickerRows,
  makeIdempotencyKey,
  uploadFulfillmentAttachment,
} from '../../api/v1Finance';
import type {
  AfterSalesCaseDto,
  AttachmentRefDto,
  CorrectionLineKind,
  CorrectionRequestDto,
  CorrectionRequestType,
  InventoryPickerRowDto,
} from '../../typesV1Finance';
import {
  AccessDenied,
  DownloadButton,
  EmptyBlock,
  FinanceBadge,
  PanelError,
  SubHeading,
  VoucherField,
  financeErrorMessage,
  fmtDate,
  fmtDateTime,
  inputClass,
  isStepUpCancelled,
} from '../v1Finance/financeShared';

export interface CorrectionsPanelProps {
  can: (permission: string) => boolean;
}

const REQUEST_TYPES: CorrectionRequestType[] = [
  'DISPATCH_ERROR',
  'STOCK_COUNT_RESOLUTION',
  'RELEASE_REMAINING_RESERVATION',
  'AFTER_SALES_RETURN',
  'AFTER_SALES_REPLACEMENT',
  'OTHER',
];

const KIND_BY_REQUEST: Record<CorrectionRequestType, CorrectionLineKind[]> = {
  DISPATCH_ERROR: ['REVERSE_DISPATCH', 'ADJUST_ON_HAND'],
  STOCK_COUNT_RESOLUTION: ['ADJUST_ON_HAND'],
  RELEASE_REMAINING_RESERVATION: ['RELEASE_RESERVED'],
  AFTER_SALES_RETURN: ['AFTER_SALES_RETURN_IN'],
  AFTER_SALES_REPLACEMENT: ['AFTER_SALES_REPLACEMENT_OUT'],
  OTHER: ['ADJUST_ON_HAND', 'REVERSE_DISPATCH', 'RELEASE_RESERVED', 'AFTER_SALES_RETURN_IN', 'AFTER_SALES_REPLACEMENT_OUT'],
};

interface RefOption {
  id: string;
  label: string;
}

interface RefBundle {
  dispatchLines: RefOption[];
  reservationLines: RefOption[];
  afterSalesLines: RefOption[];
}

interface DraftLine {
  lineKind: CorrectionLineKind;
  inventoryKey: string;
  /** Used only when no inventory list is readable (e.g. a requester without inventory.read). */
  manualSkuId: string;
  manualWarehouseId: string;
  quantity: string;
  direction: 'INCREASE' | 'DECREASE';
  referenceId: string;
  note: string;
}

const EMPTY_REFS: RefBundle = { dispatchLines: [], reservationLines: [], afterSalesLines: [] };

export const CorrectionsPanel: React.FC<CorrectionsPanelProps> = ({ can }) => {
  const { t } = useInternalLanguage();
  const stepUp = useStepUp();
  // Writes require their dedicated permission; reads mirror backend
  // CORRECTION_READ_PERMISSIONS.
  const canApprove = can('inventory.correction.approve');
  const canExecute = can('inventory.correction.execute');
  const canRequest = can('inventory.correction.request');
  const canAny =
    canRequest ||
    canApprove ||
    canExecute ||
    can('orders.read_all') ||
    can('sales.read_all') ||
    can('sales.read_assigned') ||
    can('inventory.manage') ||
    can('inventory.read');

  const state = useAsyncData(async () => {
    const safe = <T,>(promise: Promise<T>, fallback: T) => promise.catch(() => fallback);
    const [corrections, inventory] = await Promise.all([
      listCorrections({}).catch(() => null as CorrectionRequestDto[] | null),
      canRequest || canApprove ? safe(listInventoryPickerRows(), [] as InventoryPickerRowDto[]) : Promise.resolve([] as InventoryPickerRowDto[]),
    ]);
    if (corrections === null) throw new Error('Correction list failed.');
    return { corrections, inventory };
  }, [canRequest, canApprove]);

  const [statusFilter, setStatusFilter] = useState('');
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [requestType, setRequestType] = useState<CorrectionRequestType>('DISPATCH_ERROR');
  const [orderId, setOrderId] = useState('');
  const [reason, setReason] = useState('');
  const [evidence, setEvidence] = useState<AttachmentRefDto | null>(null);
  const [draftLines, setDraftLines] = useState<DraftLine[]>([{ lineKind: 'REVERSE_DISPATCH', inventoryKey: '', manualSkuId: '', manualWarehouseId: '', quantity: '1', direction: 'DECREASE', referenceId: '', note: '' }]);
  const [refInventory, setRefInventory] = useState<InventoryPickerRowDto[]>([]);
  const [refs, setRefs] = useState<RefBundle>(EMPTY_REFS);
  const [refsLoading, setRefsLoading] = useState(false);
  const [refsError, setRefsError] = useState('');
  const [caseOptions, setCaseOptions] = useState<AfterSalesCaseDto[]>([]);
  const [afterSalesCaseId, setAfterSalesCaseId] = useState('');
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState('');
  const createKey = useRef(makeIdempotencyKey('correction'));

  const [decision, setDecision] = useState<{ correction: CorrectionRequestDto; decision: 'APPROVE' | 'REJECT' } | null>(null);
  const [decisionNote, setDecisionNote] = useState('');
  const [decisionBusy, setDecisionBusy] = useState(false);
  const [decisionError, setDecisionError] = useState('');
  // While the shared step-up dialog is open the form dialog unmounts; it
  // remounts with any error once the step-up flow settles.
  const [decisionPhase, setDecisionPhase] = useState<'form' | 'stepup'>('form');
  const decisionKey = useRef('');
  const [executeTarget, setExecuteTarget] = useState<CorrectionRequestDto | null>(null);
  const [executeBusy, setExecuteBusy] = useState(false);
  const [executeError, setExecuteError] = useState('');
  const [executePhase, setExecutePhase] = useState<'form' | 'stepup'>('form');
  const executeKey = useRef('');

  const corrections = state.data?.corrections ?? [];
  const inventory = state.data?.inventory ?? [];
  const filtered = statusFilter
    ? corrections.filter(correction => (correction.executedAt ? 'EXECUTED' : correction.status) === statusFilter)
    : corrections;

  const inventoryOptions = useMemo(() => {
    const seen = new Set<string>();
    const options: Array<{ key: string; row: InventoryPickerRowDto; label: string }> = [];
    // Inventory list rows come first (include on-hand figures); reservation lines
    // loaded from the order fill in SKU/warehouse choices for requesters who
    // may not read the inventory list (e.g. a salesperson with only
    // inventory.correction.request + fulfillment read permissions).
    for (const row of [...inventory, ...refInventory]) {
      const key = `${row.skuId}::${row.warehouseId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      options.push({
        key,
        row,
        label: `${row.skuCode} · ${[row.productCode, row.colorName].filter(Boolean).join(' / ')} @ ${row.warehouseCode ?? row.warehouseId}${typeof row.onHand === 'number' ? ` (on hand ${row.onHand})` : ''}`,
      });
    }
    return options;
  }, [inventory, refInventory]);

  const openCreate = () => {
    createKey.current = makeIdempotencyKey('correction');
    setRequestType('DISPATCH_ERROR');
    setOrderId('');
    setReason('');
    setEvidence(null);
    setAfterSalesCaseId('');
    setRefs(EMPTY_REFS);
    setRefInventory([]);
    setRefsError('');
    setCaseOptions([]);
    setDraftLines([{ lineKind: 'REVERSE_DISPATCH', inventoryKey: '', manualSkuId: '', manualWarehouseId: '', quantity: '1', direction: 'DECREASE', referenceId: '', note: '' }]);
    setCreateError('');
    setCreateOpen(true);
  };

  const changeRequestType = (next: CorrectionRequestType) => {
    setRequestType(next);
    setDraftLines(prev =>
      prev.map(line => {
        const allowed = KIND_BY_REQUEST[next];
        return allowed.includes(line.lineKind) ? line : { ...line, lineKind: allowed[0], referenceId: '' };
      })
    );
  };

  const loadReferences = async () => {
    const id = orderId.trim();
    if (!id || refsLoading) return;
    setRefsLoading(true);
    setRefsError('');
    try {
      const safe = <T,>(promise: Promise<T>, fallback: T) => promise.catch(() => fallback);
      const [detail, cases] = await Promise.all([
        safe(getOrderFulfillment(id, 'admin'), null),
        safe(listAfterSalesCases({ orderId: id }, 'admin'), [] as AfterSalesCaseDto[]),
      ]);
      const dispatchLines: RefOption[] = [];
      const reservationLines: RefOption[] = [];
      if (detail) {
        for (const dispatch of detail.dispatches) {
          for (const line of dispatch.lines ?? []) {
            if (line.id) {
              dispatchLines.push({
                id: line.id,
                label: `${dispatch.warehouseCode ?? dispatch.warehouseId} · ${line.skuCode ?? line.reservationLineId} × ${line.quantity} (${fmtDate(dispatch.postedAt)})`,
              });
            }
          }
        }
        for (const line of detail.reservationLines) {
          reservationLines.push({
            id: line.reservationLineId,
            label: `${line.warehouseCode ?? line.warehouseId} · ${line.skuCode} · reserved ${line.reservedQuantity} / dispatched ${line.dispatchedQuantity}`,
          });
        }
      }
      const afterSalesLines: RefOption[] = [];
      for (const caseItem of cases) {
        for (const line of caseItem.lines) {
          afterSalesLines.push({
            id: line.id,
            label: `${caseItem.orderNo ?? caseItem.orderId} · ${line.skuCode ?? line.skuId} · ${line.issueType} · issue ${line.issueQuantity}`,
          });
        }
      }
      setRefs({ dispatchLines, reservationLines, afterSalesLines });
      if (detail) {
        setRefInventory(
          detail.reservationLines
            .filter(line => line.skuId && line.warehouseId)
            .map(line => ({
              skuId: line.skuId,
              skuCode: line.skuCode,
              productCode: line.productCode,
              colorName: line.colorName,
              warehouseId: line.warehouseId,
              warehouseCode: line.warehouseCode,
              warehouseName: line.warehouseName,
              available: line.remainingQuantity,
            }))
        );
      }
      setCaseOptions(cases);
      if (cases.length > 0 && !afterSalesCaseId) setAfterSalesCaseId(cases[0].id);
      if (dispatchLines.length === 0 && reservationLines.length === 0 && afterSalesLines.length === 0) {
        setRefsError(t('No reference lines were found for this order. You can still paste reference IDs manually, or check that the order is dispatched.', '未查询到该订单的参考行；仍可手动填写引用 ID，或确认订单是否已出库。'));
      }
    } catch (caught) {
      setRefsError(financeErrorMessage(caught, t));
    } finally {
      setRefsLoading(false);
    }
  };

  const refOptionsFor = (kind: CorrectionLineKind): RefOption[] => {
    if (kind === 'REVERSE_DISPATCH') return refs.dispatchLines;
    if (kind === 'RELEASE_RESERVED') return refs.reservationLines;
    if (kind === 'AFTER_SALES_RETURN_IN' || kind === 'AFTER_SALES_REPLACEMENT_OUT') return refs.afterSalesLines;
    return [];
  };

  const submitCreate = async () => {
    if (createBusy) return;
    if (!reason.trim()) {
      setCreateError(t('Enter the correction reason.', '请填写更正原因。'));
      return;
    }
    if (!orderId.trim() && requestType !== 'STOCK_COUNT_RESOLUTION') {
      setCreateError(t('Enter the related order ID (required except for stock-count resolution).', '请填写关联订单 ID（盘点差异处理除外）。'));
      return;
    }
    const lines = draftLines
      .map(line => {
        const found = inventoryOptions.find(option => option.key === line.inventoryKey);
        const manualSkuId = line.manualSkuId.trim();
        const manualWarehouseId = line.manualWarehouseId.trim();
        const inv =
          found ??
          (manualSkuId && manualWarehouseId
            ? { key: `${manualSkuId}::${manualWarehouseId}`, row: { skuId: manualSkuId, warehouseId: manualWarehouseId } as InventoryPickerRowDto }
            : null);
        const quantity = Math.trunc(Number(line.quantity));
        if (!inv || !(quantity > 0)) return null;
        let deltaOnHand = 0;
        let deltaReserved = 0;
        let referenceField: Record<string, string> = {};
        if (line.lineKind === 'ADJUST_ON_HAND') {
          deltaOnHand = line.direction === 'INCREASE' ? quantity : -quantity;
        } else if (line.lineKind === 'REVERSE_DISPATCH') {
          deltaOnHand = quantity;
          deltaReserved = quantity;
          if (line.referenceId.trim()) referenceField = { referenceDispatchLineId: line.referenceId.trim() };
        } else if (line.lineKind === 'RELEASE_RESERVED') {
          deltaReserved = -quantity;
          if (line.referenceId.trim()) referenceField = { referenceReservationLineId: line.referenceId.trim() };
        } else if (line.lineKind === 'AFTER_SALES_RETURN_IN') {
          deltaOnHand = quantity;
          if (line.referenceId.trim()) referenceField = { referenceAfterSalesCaseLineId: line.referenceId.trim() };
        } else if (line.lineKind === 'AFTER_SALES_REPLACEMENT_OUT') {
          deltaOnHand = -quantity;
          if (line.referenceId.trim()) referenceField = { referenceAfterSalesCaseLineId: line.referenceId.trim() };
        }
        return {
          skuId: inv.row.skuId,
          warehouseId: inv.row.warehouseId,
          lineKind: line.lineKind,
          quantity,
          deltaOnHand,
          deltaReserved,
          ...referenceField,
          ...(line.note.trim() ? { note: line.note.trim() } : {}),
        };
      })
      .filter((line): line is NonNullable<typeof line> => line !== null);
    if (lines.length === 0) {
      setCreateError(t('Add at least one line with SKU, warehouse and a positive quantity.', '请至少添加一行包含 SKU、仓库与大于 0 数量的明细。'));
      return;
    }
    const needsRef = lines.some(
      line =>
        ((line.lineKind === 'REVERSE_DISPATCH' || line.lineKind === 'RELEASE_RESERVED') && !('referenceDispatchLineId' in line || 'referenceReservationLineId' in line)) ||
        ((line.lineKind === 'AFTER_SALES_RETURN_IN' || line.lineKind === 'AFTER_SALES_REPLACEMENT_OUT') && !('referenceAfterSalesCaseLineId' in line))
    );
    if (needsRef) {
      setCreateError(t('Every REVERSE_DISPATCH / RELEASE_RESERVED / AFTER_SALES line needs its reference ID. Load references or paste them manually.', 'REVERSE_DISPATCH / RELEASE_RESERVED / AFTER_SALES 行必须填写引用 ID；请加载引用或手动填写。'));
      return;
    }
    setCreateBusy(true);
    setCreateError('');
    try {
      await createCorrection({
        requestType,
        ...(orderId.trim() ? { orderId: orderId.trim() } : {}),
        ...(afterSalesCaseId ? { afterSalesCaseId } : {}),
        reason: reason.trim(),
        ...(evidence ? { evidence } : {}),
        lines,
        idempotencyKey: createKey.current,
      });
      setCreateOpen(false);
      setNotice(t('Correction requested. A manager must approve it, then an independently authorised inventory operator executes it.', '更正申请已提交；需经理审批后，由独立授权的库存人员执行。'));
      state.reload();
    } catch (caught) {
      setCreateError(financeErrorMessage(caught, t));
    } finally {
      setCreateBusy(false);
    }
  };

  const openDecision = (correction: CorrectionRequestDto, next: 'APPROVE' | 'REJECT') => {
    decisionKey.current = makeIdempotencyKey('correction-decision');
    setDecisionNote('');
    setDecisionError('');
    setDecisionPhase('form');
    setDecision({ correction, decision: next });
  };

  const submitDecision = async () => {
    if (!decision || decisionBusy) return;
    if (decision.decision === 'REJECT' && !decisionNote.trim()) {
      setDecisionError(t('A note is required when rejecting.', '拒绝时必须填写原因。'));
      return;
    }
    const target = decision.correction;
    const decisionValue = decision.decision;
    const note = decisionNote.trim() || undefined;
    // Approving requires step-up (`INVENTORY_CORRECTION_APPROVE`, target
    // `correction:<id>`, params `{ decision: 'APPROVE' }`). Rejecting does not
    // require re-authentication per the backend-ops contract.
    if (decisionValue === 'APPROVE') {
      setDecisionError('');
      setDecisionPhase('stepup');
      try {
        await stepUp.run({
          action: 'INVENTORY_CORRECTION_APPROVE',
          target: `correction:${target.id}`,
          params: { decision: 'APPROVE' },
          meta: {
            actionLabel: t('Approve inventory correction', '批准库存更正'),
            targetLabel: `${target.requestType} · ${target.orderNo ?? target.orderId ?? '—'} · ${target.lines.length} ${t('lines', '行')}`,
            summary: t(
              'Approval authorises the correction but does not move stock. An independent inventory operator must execute it; original dispatch/stock facts are never edited.',
              '批准仅授权更正，不会变动库存；需由独立库存人员执行；原始出库/库存事实不修改。'
            ),
            reasonRequired: false,
          },
          initialReason: note ?? '',
          execute: async ({ stepUpToken }) =>
            decideCorrection(target.id, 'APPROVE', note, decisionKey.current, stepUpToken),
        });
        setDecision(null);
        setNotice(t('Correction decision recorded. Approval does not move stock; execution is a separate step.', '更正审批已记录；批准不会变动库存，执行是独立步骤。'));
        state.reload();
      } catch (caught) {
        setDecisionPhase('form');
        if (isStepUpCancelled(caught)) return;
        setDecisionError(financeErrorMessage(caught, t));
      }
      return;
    }
    setDecisionBusy(true);
    setDecisionError('');
    try {
      await decideCorrection(target.id, 'REJECT', note, decisionKey.current);
      setDecision(null);
      setNotice(t('Correction rejected; stock is unchanged.', '更正已拒绝；库存不变。'));
      state.reload();
    } catch (caught) {
      setDecisionError(financeErrorMessage(caught, t));
    } finally {
      setDecisionBusy(false);
    }
  };

  const openExecute = (correction: CorrectionRequestDto) => {
    executeKey.current = makeIdempotencyKey('correction-execute');
    setExecuteError('');
    setExecutePhase('form');
    setExecuteTarget(correction);
  };

  const submitExecute = async () => {
    if (!executeTarget || executeBusy) return;
    const target = executeTarget;
    const isDispatchChain = target.requestType === 'DISPATCH_ERROR';
    const isAfterSalesChain = Boolean(target.afterSalesCaseId);
    setExecuteError('');
    setExecutePhase('stepup');
    try {
      await stepUp.run({
        action: 'INVENTORY_CORRECTION_EXECUTE',
        target: `correction:${target.id}`,
        params: {},
        meta: {
          actionLabel: t('Execute inventory correction', '执行库存更正'),
          targetLabel: `${target.requestType} · ${target.orderNo ?? target.orderId ?? '—'} · ${target.lines.length} ${t('lines', '行')}`,
          summary: isDispatchChain
            ? t(
                'Reversing/compensating stock ledger entries are appended, the reversed dispatch line is voided, and the linked FROZEN_DISPATCH finance anomaly is auto-resolved and linked order/SKU freezes released (finance-owned anomalies stay open). Original facts are preserved and execution cannot be repeated.',
                '将追加反向/补偿库存台账分录、作废被反向的出库行，并自动关闭关联 FROZEN_DISPATCH 财务异常、解除关联订单/SKU 冻结（财务类异常保持开启）；原始事实保留；不可重复执行。'
              )
            : t(
                'Reversing/compensating stock ledger entries are appended and linked after-sales / discrepancy / dispatch records updated. Original facts are preserved and the execution cannot be repeated.',
                '将追加反向/补偿库存台账分录并更新关联售后/差异/出库记录；原始事实保留；不可重复执行。'
              ),
          reasonRequired: false,
        },
        execute: async ({ stepUpToken }) =>
          executeCorrection(target.id, { idempotencyKey: executeKey.current }, stepUpToken),
      });
      setExecuteTarget(null);
      if (isDispatchChain) {
        setNotice(t('Correction executed. Reversing/compensating stock entries were appended; the linked FROZEN_DISPATCH anomaly was auto-resolved and linked order/SKU freezes released. Finance-owned anomalies stay open for finance review.', '更正已执行；已追加反向/补偿库存分录；关联 FROZEN_DISPATCH 异常已自动解决、关联订单/SKU 冻结已解除；财务类异常仍由财务审核处理。'));
      } else if (isAfterSalesChain) {
        setNotice(t('Correction executed. Reversing/compensating stock entries were appended; linked after-sales lines/events and case status were updated. Original facts remain.', '更正已执行；已追加反向/补偿库存分录；关联售后行/事件与售后状态已更新；原始事实保留。'));
      } else {
        setNotice(t('Correction executed. Reversing/compensating stock entries were appended; original facts remain.', '更正已执行；已追加反向/补偿库存分录，原始事实保留。'));
      }
      state.reload();
    } catch (caught) {
      setExecutePhase('form');
      if (isStepUpCancelled(caught)) return;
      setExecuteError(financeErrorMessage(caught, t));
    }
  };

  const columns: DataTableColumn<CorrectionRequestDto>[] = [
    {
      key: 'type',
      header: t('Type / order', '类型 / 订单'),
      render: item => (
        <div>
          <FinanceBadge kind="correctionType" value={item.requestType} />
          <div className="mt-0.5 font-mono text-[10px] text-[var(--muted)]">{item.orderNo ?? item.orderId ?? '—'}</div>
        </div>
      ),
    },
    {
      key: 'lines',
      header: t('Lines', '更正明细'),
      render: item => (
        <ul className="space-y-0.5 text-[11px]">
          {item.lines.map(line => (
            <li key={line.id ?? line.lineNumber}>
              <span className="font-semibold">{line.lineKind}</span> · {line.skuCode ?? line.skuId} @ {line.warehouseCode ?? line.warehouseId} × {line.quantity}
              <span className="text-[var(--muted)]"> ({line.deltaOnHand >= 0 ? '+' : ''}{line.deltaOnHand} on hand / {line.deltaReserved >= 0 ? '+' : ''}{line.deltaReserved} reserved)</span>
            </li>
          ))}
        </ul>
      ),
    },
    { key: 'reason', header: t('Reason', '原因'), render: item => <span className="text-[11px]">{item.reason}</span> },
    {
      key: 'status',
      header: t('Status', '状态'),
      render: item => <FinanceBadge kind="correction" value={item.executedAt ? 'EXECUTED' : item.status} />,
    },
    {
      key: 'requested',
      header: t('Requested', '申请'),
      render: item => (
        <div className="text-[11px] text-[var(--muted)]">
          <div>{item.requestedByLabel ?? '—'} · {fmtDate(item.requestedAt)}</div>
          {item.decidedByLabel && <div>{t('Decided', '审批')}: {item.decidedByLabel} · {fmtDate(item.decidedAt)}</div>}
          {item.executedAt && <div>{t('Executed', '执行')}: {item.executedByLabel ?? '—'} · {fmtDateTime(item.executedAt)}</div>}
          {item.evidence && <div>{t('Evidence attached', '已附证据')}</div>}
        </div>
      ),
    },
    {
      key: 'actions',
      header: t('Actions', '操作'),
      render: item => (
        <div className="flex flex-wrap gap-1.5">
          {item.status === 'PENDING' && canApprove && (
            <>
              <button type="button" className="fo-btn fo-btn-primary min-h-[34px] px-2.5 text-[11px]" data-testid={`correction-approve-${item.id}`} onClick={() => openDecision(item, 'APPROVE')}>
                {t('Approve', '批准')}
              </button>
              <button type="button" className="fo-btn min-h-[34px] px-2.5 text-[11px]" data-testid={`correction-reject-${item.id}`} onClick={() => openDecision(item, 'REJECT')}>
                {t('Reject', '拒绝')}
              </button>
            </>
          )}
          {item.status === 'APPROVED' && !item.executedAt && canExecute && (
            <button type="button" className="fo-btn fo-btn-primary min-h-[34px] px-2.5 text-[11px]" data-testid={`correction-execute-${item.id}`} onClick={() => openExecute(item)}>
              {t('Execute', '执行')}
            </button>
          )}
          {item.evidence && (
            <DownloadButton
              compact
              label={t('Evidence', '证据')}
              onClick={() => downloadPrivateFile(`/api/admin/inventory/corrections/${encodeURIComponent(item.id)}/evidence`, 'correction-evidence')}
              testId={`correction-evidence-${item.id}`}
            />
          )}
        </div>
      ),
    },
  ];

  if (!canAny) {
    return <AccessDenied required="inventory.correction.request / inventory.correction.approve / inventory.correction.execute" />;
  }

  return (
    <div data-testid="corrections-panel" className="space-y-4">
      {notice && (
        <InlineAlert tone="success" live="polite" dismissible onDismiss={() => setNotice('')} testId="corrections-notice">
          {notice}
        </InlineAlert>
      )}
      {actionError && (
        <InlineAlert tone="danger" live="assertive" dismissible onDismiss={() => setActionError('')} testId="corrections-action-error">
          {actionError}
        </InlineAlert>
      )}
      {state.error ? <PanelError error={state.error} onRetry={state.reload} testId="corrections-error" /> : null}
      <InlineAlert tone="info" testId="corrections-linkage-note">
        {t(
          'Chain linkage: DISPATCH_ERROR corrections created by a dispatch anomaly/loss (or manually) reverse/void dispatch lines; once executed, the linked FROZEN_DISPATCH finance anomaly is auto-resolved and linked order/SKU freezes are released, while finance-owned anomalies remain open. After-sales corrections (return-in / replacement-out) update the linked after-sales case lines, events and status on execution. Original facts are never edited.',
          '联动说明：由出库异常/损失（或手工）创建的 DISPATCH_ERROR 更正会反向/作废出库行；执行后自动关闭关联 FROZEN_DISPATCH 财务异常并解除关联订单/SKU 冻结，财务类异常保持开启；售后类更正（退货入库/补发出库）执行后更新关联售后行、事件与状态；原始事实不修改。'
        )}
      </InlineAlert>

      <SectionCard
        title={t('Inventory corrections', '库存更正')}
        description={t(
          'Request → manager approval → independent inventory operator execution. Original dispatch/stock/after-sales facts are never edited or deleted; corrections append reversing/compensating entries. Approval and execution are separated by permission and self-approval is rejected. Dispatch anomalies/losses auto-create a PENDING DISPATCH_ERROR correction here; executing it voids reversed dispatch lines, auto-resolves the linked FROZEN_DISPATCH finance anomaly and releases linked order/SKU freezes (finance-owned anomalies stay open). After-sales corrections update linked after-sales lines/events/status on execution.',
          '申请 → 经理审批 → 独立库存人员执行；原始出库/库存/售后事实不修改、不删除，更正只追加反向/补偿分录；审批与执行权限分离，申请人不得自批。出库异常/损失会自动在此生成待审批的 DISPATCH_ERROR 更正；执行后作废被反向出库行、自动关闭关联 FROZEN_DISPATCH 财务异常并解除关联订单/SKU 冻结（财务类异常保持开启）；售后相关更正执行后更新关联售后行/事件/状态。'
        )}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <select value={statusFilter} onChange={event => setStatusFilter(event.target.value)} aria-label={t('Correction status', '更正状态')} data-testid="corrections-status" className="fo-input min-h-[38px] w-auto text-xs">
              <option value="">{t('All statuses', '全部状态')}</option>
              <option value="PENDING">{t('Pending approval', '待审批')}</option>
              <option value="APPROVED">{t('Approved · awaiting execution', '已批准待执行')}</option>
              <option value="EXECUTED">{t('Executed', '已执行')}</option>
              <option value="REJECTED">{t('Rejected', '已拒绝')}</option>
              <option value="CANCELLED">{t('Cancelled', '已取消')}</option>
            </select>
            {canRequest && (
              <button type="button" className="fo-btn fo-btn-primary min-h-[38px] text-[11px]" data-testid="corrections-create-open" onClick={openCreate}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {t('Request correction', '申请更正')}
              </button>
            )}
            <button type="button" className="fo-btn min-h-[38px] text-[11px]" onClick={state.reload} data-testid="corrections-refresh">
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {t('Refresh', '刷新')}
            </button>
          </div>
        }
        testId="corrections-list"
      >
        <InlineAlert tone="warning" className="mb-3">
          {t(
            'Corrections do not replace real goods movements: never re-dispatch to compensate for an unregistered dispatch. Evidence is required for dispatch errors; the service notifies administrators after execution.',
            '更正不能替代真实货物移动：不得为补录而重复出库；出库错误须附证据；执行后服务端通知管理员。'
          )}
        </InlineAlert>
        <DataTable
          columns={columns}
          rows={filtered}
          rowKey={item => item.id}
          caption={t('Inventory correction queue', '库存更正队列')}
          loading={state.loading && !state.data}
          loadingLabel={t('Loading corrections…', '正在加载库存更正…')}
          empty={<EmptyState title={statusFilter ? t('No corrections match the filter.', '没有符合筛选条件的更正。') : t('No inventory corrections yet.', '暂无库存更正申请。')} testId="corrections-empty" />}
          testId="corrections-table"
        />
      </SectionCard>

      {createOpen && (
        <div className="fixed inset-0 z-[100] flex items-end justify-center bg-black/40 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={t('Request inventory correction', '申请库存更正')}>
          <div className="relative z-10 flex max-h-[94dvh] w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
            <div className="flex items-center justify-between border-b border-[var(--line)] px-4 py-3">
              <h2 className="text-sm font-extrabold">{t('Request inventory correction', '申请库存更正')}</h2>
              <button type="button" className="fo-btn min-h-[36px] text-xs" onClick={() => setCreateOpen(false)} disabled={createBusy}>
                {t('Close', '关闭')}
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField id="correction-type" label={t('Correction type', '更正类型')} required>
                  <select id="correction-type" value={requestType} onChange={event => changeRequestType(event.target.value as CorrectionRequestType)} className={inputClass} data-testid="corrections-create-type">
                    {REQUEST_TYPES.map(type => (
                      <option key={type} value={type}>
                        {type}
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField id="correction-order" label={t('Order ID (required except stock-count)', '订单 ID（盘点差异处理除外）')} hint={t('Load references to pick dispatch/reservation/after-sales lines.', '加载引用后可选择出库行/预留行/售后行。')}>
                  <div className="flex gap-1.5">
                    <input id="correction-order" value={orderId} onChange={event => setOrderId(event.target.value)} className={`${inputClass} font-mono text-xs`} placeholder="order UUID" data-testid="corrections-create-order" />
                    <button type="button" className="fo-btn min-h-[42px] shrink-0 text-[11px]" onClick={() => void loadReferences()} disabled={!orderId.trim() || refsLoading} data-testid="corrections-load-refs">
                      {refsLoading ? t('Loading…', '加载中…') : t('Load references', '加载引用')}
                    </button>
                  </div>
                </FormField>
              </div>
              {refsError && <InlineAlert tone="warning">{refsError}</InlineAlert>}
              {caseOptions.length > 0 && (
                <FormField id="correction-case" label={t('Linked after-sales case', '关联售后单')}>
                  <select id="correction-case" value={afterSalesCaseId} onChange={event => setAfterSalesCaseId(event.target.value)} className={inputClass} data-testid="corrections-create-case">
                    <option value="">{t('No linked case', '不关联售后单')}</option>
                    {caseOptions.map(caseItem => (
                      <option key={caseItem.id} value={caseItem.id}>
                        {(caseItem.orderNo ?? caseItem.orderId) + ` · ${caseItem.status} · ${caseItem.summary.slice(0, 40)}`}
                      </option>
                    ))}
                  </select>
                </FormField>
              )}
              <FormField id="correction-reason" label={t('Reason', '原因')} required>
                <textarea id="correction-reason" value={reason} onChange={event => setReason(event.target.value)} rows={2} maxLength={1000} className={inputClass} data-testid="corrections-create-reason" />
              </FormField>
              <VoucherField
                id="correction-evidence"
                label={t('Supporting evidence (required for dispatch errors)', '证明材料（出库错误必填）')}
                value={evidence}
                onChange={setEvidence}
                upload={file => uploadFulfillmentAttachment(file, 'correction_evidence')}
                testId="corrections-create-evidence"
              />

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-xs font-semibold">{t('Correction lines', '更正明细行')}</span>
                  <button
                    type="button"
                    className="fo-btn min-h-[34px] px-2.5 text-[11px]"
                    onClick={() => setDraftLines(prev => [...prev, { lineKind: KIND_BY_REQUEST[requestType][0], inventoryKey: '', manualSkuId: '', manualWarehouseId: '', quantity: '1', direction: 'DECREASE', referenceId: '', note: '' }])}
                    data-testid="corrections-add-line"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {t('Add line', '添加行')}
                  </button>
                </div>
                <ul className="space-y-2">
                  {draftLines.map((line, index) => {
                    const refOptions = refOptionsFor(line.lineKind);
                    const needsRef = ['REVERSE_DISPATCH', 'RELEASE_RESERVED', 'AFTER_SALES_RETURN_IN', 'AFTER_SALES_REPLACEMENT_OUT'].includes(line.lineKind);
                    const refLabel =
                      line.lineKind === 'REVERSE_DISPATCH'
                        ? t('Dispatch line reference', '出库行引用')
                        : line.lineKind === 'RELEASE_RESERVED'
                          ? t('Reservation line reference', '预留行引用')
                          : t('After-sales line reference', '售后行引用');
                    return (
                      <li key={index} className="rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)]/40 p-2.5">
                        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                          <FormField id={`correction-kind-${index}`} label={t('Line kind', '行类型')} required>
                            <select
                              id={`correction-kind-${index}`}
                              value={line.lineKind}
                              onChange={event => setDraftLines(prev => prev.map((item, i) => (i === index ? { ...item, lineKind: event.target.value as CorrectionLineKind, referenceId: '' } : item)))}
                              className={inputClass}
                              data-testid={`corrections-line-kind-${index}`}
                            >
                              {KIND_BY_REQUEST[requestType].map(kind => (
                                <option key={kind} value={kind}>
                                  {kind}
                                </option>
                              ))}
                            </select>
                          </FormField>
                          {inventoryOptions.length > 0 ? (
                            <FormField id={`correction-inv-${index}`} label={t('SKU @ warehouse', 'SKU @ 仓库')} required>
                              <select
                                id={`correction-inv-${index}`}
                                value={line.inventoryKey}
                                onChange={event => setDraftLines(prev => prev.map((item, i) => (i === index ? { ...item, inventoryKey: event.target.value } : item)))}
                                className={inputClass}
                                data-testid={`corrections-line-inventory-${index}`}
                              >
                                <option value="">{t('Select SKU and warehouse…', '请选择 SKU 与仓库…')}</option>
                                {inventoryOptions.map(option => (
                                  <option key={option.key} value={option.key}>
                                    {option.label}
                                  </option>
                                ))}
                              </select>
                            </FormField>
                          ) : (
                            <FormField
                              id={`correction-inv-${index}`}
                              label={t('SKU ID + warehouse ID', 'SKU ID + 仓库 ID')}
                              required
                              hint={t('Inventory list requires inventory.read. Load order references above, or paste the UUIDs from the order reservation/dispatch lines.', '库存列表需要 inventory.read 权限；请先加载上方订单引用，或粘贴订单预留/出库行中的 UUID。')}
                            >
                              <div className="space-y-1.5">
                                <input
                                  id={`correction-inv-${index}`}
                                  value={line.manualSkuId}
                                  onChange={event => setDraftLines(prev => prev.map((item, i) => (i === index ? { ...item, manualSkuId: event.target.value } : item)))}
                                  placeholder={t('SKU UUID', 'SKU UUID')}
                                  className={`${inputClass} font-mono text-[11px]`}
                                  data-testid={`corrections-line-sku-${index}`}
                                />
                                <input
                                  value={line.manualWarehouseId}
                                  onChange={event => setDraftLines(prev => prev.map((item, i) => (i === index ? { ...item, manualWarehouseId: event.target.value } : item)))}
                                  placeholder={t('Warehouse UUID', '仓库 UUID')}
                                  aria-label={t('Warehouse UUID', '仓库 UUID')}
                                  className={`${inputClass} font-mono text-[11px]`}
                                  data-testid={`corrections-line-warehouse-${index}`}
                                />
                              </div>
                            </FormField>
                          )}
                          <FormField id={`correction-qty-${index}`} label={t('Quantity', '数量')} required>
                            <input
                              id={`correction-qty-${index}`}
                              type="number"
                              min="1"
                              step="1"
                              value={line.quantity}
                              onChange={event => setDraftLines(prev => prev.map((item, i) => (i === index ? { ...item, quantity: event.target.value } : item)))}
                              className={inputClass}
                              data-testid={`corrections-line-qty-${index}`}
                            />
                          </FormField>
                          {line.lineKind === 'ADJUST_ON_HAND' ? (
                            <FormField id={`correction-dir-${index}`} label={t('Direction', '方向')} required>
                              <select
                                id={`correction-dir-${index}`}
                                value={line.direction}
                                onChange={event => setDraftLines(prev => prev.map((item, i) => (i === index ? { ...item, direction: event.target.value as 'INCREASE' | 'DECREASE' } : item)))}
                                className={inputClass}
                                data-testid={`corrections-line-direction-${index}`}
                              >
                                <option value="INCREASE">{t('Increase on hand (+)', '增加在手（+）')}</option>
                                <option value="DECREASE">{t('Decrease on hand (−)', '减少在手（−）')}</option>
                              </select>
                            </FormField>
                          ) : (
                            <FormField
                              id={`correction-ref-${index}`}
                              label={refLabel}
                              required={needsRef}
                              hint={needsRef && refOptions.length === 0 ? t('Load references or paste the ID.', '请加载引用或粘贴 ID。') : undefined}
                            >
                              {refOptions.length > 0 ? (
                                <select
                                  id={`correction-ref-${index}`}
                                  value={line.referenceId}
                                  onChange={event => setDraftLines(prev => prev.map((item, i) => (i === index ? { ...item, referenceId: event.target.value } : item)))}
                                  className={inputClass}
                                  data-testid={`corrections-line-ref-${index}`}
                                >
                                  <option value="">{t('Select reference…', '请选择引用…')}</option>
                                  {refOptions.map(option => (
                                    <option key={option.id} value={option.id}>
                                      {option.label}
                                    </option>
                                  ))}
                                </select>
                              ) : (
                                <input
                                  id={`correction-ref-${index}`}
                                  value={line.referenceId}
                                  onChange={event => setDraftLines(prev => prev.map((item, i) => (i === index ? { ...item, referenceId: event.target.value } : item)))}
                                  className={`${inputClass} font-mono text-[11px]`}
                                  placeholder="reference UUID"
                                  data-testid={`corrections-line-ref-${index}`}
                                />
                              )}
                            </FormField>
                          )}
                        </div>
                        <div className="mt-1.5 flex items-end gap-2">
                          <FormField id={`correction-note-${index}`} label={t('Line note (optional)', '行备注（可选）')} className="flex-1">
                            <input
                              id={`correction-note-${index}`}
                              value={line.note}
                              onChange={event => setDraftLines(prev => prev.map((item, i) => (i === index ? { ...item, note: event.target.value } : item)))}
                              className={inputClass}
                              data-testid={`corrections-line-note-${index}`}
                            />
                          </FormField>
                          <button
                            type="button"
                            aria-label={t('Remove line', '移除行')}
                            disabled={draftLines.length === 1}
                            onClick={() => setDraftLines(prev => prev.filter((_, i) => i !== index))}
                            className="fo-btn min-h-[42px] px-2.5 text-rose-700"
                            data-testid={`corrections-line-remove-${index}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
                <div className="mt-2 text-[11px] leading-relaxed text-[var(--muted)]">
                  {t(
                    'ADJUST_ON_HAND: ±qty on hand. REVERSE_DISPATCH: +qty on hand & reserved against a dispatch line. RELEASE_RESERVED: −qty reserved against a reservation line. AFTER_SALES_RETURN_IN: +qty on hand. AFTER_SALES_REPLACEMENT_OUT: −qty on hand (free stock only).',
                    'ADJUST_ON_HAND：在手 ±数量；REVERSE_DISPATCH：按出库行回补在手与预留 +q；RELEASE_RESERVED：按预留行释放预留 −q；AFTER_SALES_RETURN_IN：退货入库 +q；AFTER_SALES_REPLACEMENT_OUT：补发出库 −q（仅自由库存）。'
                  )}
                </div>
              </div>
              {createError && (
                <InlineAlert tone="danger" live="assertive" testId="corrections-create-error">
                  {createError}
                </InlineAlert>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-[var(--line)] bg-[var(--subtle-bg)]/50 px-4 py-3">
              <button type="button" className="fo-btn min-h-[42px]" onClick={() => setCreateOpen(false)} disabled={createBusy}>
                {t('Cancel', '取消')}
              </button>
              <button type="button" className="fo-btn fo-btn-primary min-h-[42px] inline-flex items-center gap-1.5" onClick={() => void submitCreate()} disabled={createBusy} data-testid="corrections-create-submit">
                {createBusy && <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                {t('Submit correction request', '提交更正申请')}
              </button>
            </div>
          </div>
        </div>
      )}

      {decisionPhase === 'stepup' && (
        <span role="status" className="sr-only">
          {t('Waiting for re-authentication…', '等待再次认证…')}
        </span>
      )}
      {decision && decisionPhase !== 'stepup' && (
        <ConfirmDialog
          open
          title={decision.decision === 'REJECT' ? t('Reject correction', '拒绝库存更正') : t('Approve correction', '批准库存更正')}
          description={
            <>
              {decision.correction.requestType} · {decision.correction.orderNo ?? decision.correction.orderId ?? '—'} · {decision.correction.reason}
            </>
          }
          confirmLabel={decision.decision === 'REJECT' ? t('Reject correction', '拒绝更正') : t('Approve correction', '批准更正')}
          tone={decision.decision === 'REJECT' ? 'danger' : 'default'}
          busy={decisionBusy}
          error={decisionError}
          onCancel={() => {
            if (!decisionBusy) setDecision(null);
          }}
          onConfirm={() => void submitDecision()}
          testId="corrections-decision-dialog"
        >
          <div className="space-y-2">
            <InlineAlert tone={decision.decision === 'REJECT' ? 'warning' : 'info'}>
              {decision.decision === 'REJECT'
                ? t('A note is required. Rejecting leaves stock untouched; the requester can submit a corrected request.', '拒绝必须填写原因；库存不变；申请人可修正后重新提交。')
                : t(
                    'Approval does not move stock. An independent inventory operator (inventory.correction.execute) must execute it; the requester cannot approve their own request.',
                    '批准不会变动库存；需由独立库存人员（inventory.correction.execute）执行；申请人不能自批。'
                  )}
            </InlineAlert>
            <FormField id="correction-decision-note" label={t('Decision note', '审批备注')} required={decision.decision === 'REJECT'}>
              <textarea
                id="correction-decision-note"
                value={decisionNote}
                onChange={event => setDecisionNote(event.target.value)}
                rows={2}
                maxLength={1000}
                className={inputClass}
                data-testid="corrections-decision-note"
              />
            </FormField>
          </div>
        </ConfirmDialog>
      )}

      {executePhase === 'stepup' && (
        <span role="status" className="sr-only">
          {t('Waiting for re-authentication…', '等待再次认证…')}
        </span>
      )}
      {executeTarget && executePhase !== 'stepup' && (
        <ConfirmDialog
          open
          title={t('Execute approved correction', '执行已批准更正')}
          description={
            <>
              {executeTarget.requestType} · {executeTarget.orderNo ?? executeTarget.orderId ?? '—'} · {executeTarget.lines.length} {t('lines', '行')}
            </>
          }
          confirmLabel={t('Execute correction', '执行更正')}
          tone="danger"
          busy={executeBusy}
          error={executeError}
          onCancel={() => {
            if (!executeBusy) setExecuteTarget(null);
          }}
          onConfirm={() => void submitExecute()}
          testId="corrections-execute-dialog"
        >
          <div className="space-y-2">
            <InlineAlert tone="warning">
              {t(
                'Execution appends reversing/compensating stock ledger entries and updates linked after-sales / discrepancy / dispatch records. Original facts are preserved; the operation cannot be repeated (idempotent, unique ledger).',
                '执行将追加反向/补偿库存台账分录，并更新关联售后/差异/出库记录；原始事实保留；不可重复执行（幂等、台账唯一）。'
              )}
            </InlineAlert>
            <ul className="space-y-1 text-[11px]">
              {executeTarget.lines.map(line => (
                <li key={line.id ?? line.lineNumber} className="rounded-lg bg-[var(--subtle-bg)] px-2.5 py-1.5">
                  {line.lineKind} · {line.skuCode ?? line.skuId} @ {line.warehouseCode ?? line.warehouseId} × {line.quantity} → on hand {line.deltaOnHand >= 0 ? '+' : ''}{line.deltaOnHand}, reserved {line.deltaReserved >= 0 ? '+' : ''}{line.deltaReserved}
                </li>
              ))}
            </ul>
            <div className="flex items-start gap-1.5 text-[11px] text-[var(--muted)]">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{t('If a stock invariant or after-sales quantity limit would be violated, the whole execution rolls back.', '若违反库存不变量或售后数量上限，整次执行将回滚。')}</span>
            </div>
          </div>
        </ConfirmDialog>
      )}
    </div>
  );
};

export default CorrectionsPanel;
