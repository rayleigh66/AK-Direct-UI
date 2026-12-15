import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, RefreshCw, ShieldAlert, Snowflake } from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import type {
  AdminInventoryRowDto,
  InventoryDiscrepancyDto,
  SkuFreezeDto,
} from '../../typesV1Admin';
import {
  createInventoryDiscrepancy,
  dismissInventoryDiscrepancy,
  listInventoryDiscrepancies,
  listInventoryFreezes,
  releaseInventoryFreeze,
} from '../../api/v1Admin';
import { describeUiError } from '../../components/v1/errors';
import {
  ConfirmDialog,
  DataTable,
  EmptyState,
  ErrorState,
  InlineAlert,
  LoadingState,
  ModalShell,
  StatusBadge,
  type DataTableColumn,
} from '../../components/v1';
import { formatEnglishDateTime } from '../../../utils/dateDisplay';

function personLabel(value: InventoryDiscrepancyDto['countedBy']): string {
  if (!value) return '—';
  if (typeof value === 'string') return value;
  return value.label || value.name || '—';
}

export interface InventoryDiscrepancyPanelProps {
  rows: AdminInventoryRowDto[];
  /** inventory.adjust: record a stock-count discrepancy. */
  canAdjust: boolean;
  /** inventory.discrepancy.manage: dismiss a discrepancy / release a freeze. */
  canDiscrepancyManage: boolean;
  /** Refresh inventory rows in the parent after a change. */
  onChanged: () => Promise<void>;
  onNotice: (message: string) => void;
  /** Row clicked in the list view ("Record discrepancy"); consumed once. */
  initialRecordRow?: AdminInventoryRowDto | null;
  onInitialConsumed?: () => void;
}

/**
 * P07 discrepancy & SKU-freeze workbench: records a physical count below the
 * recorded on-hand quantity without ever writing `on_hand < reserved`, keeps
 * all reservations, freezes new sales when the count is below reserved, and
 * lets authorised managers dismiss the discrepancy or release the freeze with
 * a recorded reason. P29 corrections remain the only way to adjust stock.
 */
export const InventoryDiscrepancyPanel: React.FC<InventoryDiscrepancyPanelProps> = ({
  rows,
  canAdjust,
  canDiscrepancyManage,
  onChanged,
  onNotice,
  initialRecordRow,
  onInitialConsumed,
}) => {
  const { t, language } = useInternalLanguage();
  const [discrepancies, setDiscrepancies] = useState<InventoryDiscrepancyDto[]>([]);
  const [freezes, setFreezes] = useState<SkuFreezeDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');

  const [recordOpen, setRecordOpen] = useState(false);
  const [recordRowId, setRecordRowId] = useState('');
  const [counted, setCounted] = useState('');
  const [reason, setReason] = useState('');
  const [recordError, setRecordError] = useState('');
  const [recordBusy, setRecordBusy] = useState(false);

  const [dismissTarget, setDismissTarget] = useState<InventoryDiscrepancyDto | null>(null);
  const [dismissNote, setDismissNote] = useState('');
  const [dismissError, setDismissError] = useState('');
  const [dismissBusy, setDismissBusy] = useState(false);

  const [releaseTarget, setReleaseTarget] = useState<SkuFreezeDto | null>(null);
  const [releaseReason, setReleaseReason] = useState('');
  const [releaseError, setReleaseError] = useState('');
  const [releaseBusy, setReleaseBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [d, f] = await Promise.all([
        listInventoryDiscrepancies(),
        listInventoryFreezes(),
      ]);
      setDiscrepancies(d ?? []);
      setFreezes(f ?? []);
    } catch (err) {
      setLoadError(describeUiError(err, language).message);
    } finally {
      setLoading(false);
    }
  }, [language]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!initialRecordRow) return;
    if (!canAdjust) {
      onInitialConsumed?.();
      return;
    }
    setRecordRowId(`${initialRecordRow.skuId}:${initialRecordRow.warehouseId}`);
    setCounted('');
    setReason('');
    setRecordError('');
    setRecordOpen(true);
    onInitialConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialRecordRow]);

  const rowKey = (row: AdminInventoryRowDto) => `${row.skuId}:${row.warehouseId}`;
  const selectedRecordRow = useMemo(
    () => rows.find(row => rowKey(row) === recordRowId),
    [recordRowId, rows]
  );

  const openRecord = (row?: AdminInventoryRowDto) => {
    setRecordRowId(row ? rowKey(row) : rows[0] ? rowKey(rows[0]) : '');
    setCounted('');
    setReason('');
    setRecordError('');
    setRecordOpen(true);
  };

  const refreshAll = async () => {
    await load();
    await onChanged();
  };

  const submitRecord = async () => {
    if (recordBusy) return;
    setRecordError('');
    if (!selectedRecordRow) {
      setRecordError(t('Choose an inventory row first.', '请先选择库存行。'));
      return;
    }
    const count = Number(counted);
    if (!counted.trim() || !Number.isInteger(count) || count < 0) {
      setRecordError(t('Enter a non-negative whole number for the counted quantity.', '请输入非负整数作为实盘数量。'));
      return;
    }
    if (count >= selectedRecordRow.onHand) {
      setRecordError(
        t(
          `The counted quantity must be lower than the recorded on-hand quantity (${selectedRecordRow.onHand}). Use a normal adjustment for other corrections.`,
          `实盘数量必须小于当前在手数量（${selectedRecordRow.onHand}）；其他更正请使用普通库存调整。`
        )
      );
      return;
    }
    if (!reason.trim()) {
      setRecordError(t('Enter a reason for this stock-count discrepancy.', '请填写盘亏原因。'));
      return;
    }
    setRecordBusy(true);
    try {
      const response = await createInventoryDiscrepancy({
        skuId: selectedRecordRow.skuId,
        warehouseId: selectedRecordRow.warehouseId,
        countedOnHand: count,
        reason: reason.trim(),
      });
      setRecordOpen(false);
      const message = response.freezeCreated
        ? t(
            `Discrepancy recorded. Reserved stock and on-hand were NOT changed; new sales for ${selectedRecordRow.skuCode} are frozen until a manager releases the freeze or a correction is executed.`,
            `已记录盘亏差异。预占与在手数量均未改动；${selectedRecordRow.skuCode} 的新增销售已冻结，需经理释放冻结或经更正流程处理。`
          )
        : t(
            `Discrepancy recorded. Reserved stock and on-hand were NOT changed; the count is still at or above the reserved quantity, so no sales freeze was created.`,
            `已记录盘亏差异。预占与在手数量均未改动；实盘仍不低于预占数量，未创建销售冻结。`
          );
      setNotice(message);
      onNotice(message);
      await refreshAll();
    } catch (err) {
      const ui = describeUiError(err, language);
      setRecordError(ui.message);
      if (ui.code === 'invalid_count') {
        setRecordError(
          t(
            'The server rejected the count: the counted quantity must be lower than the current on-hand quantity. Refresh to load the latest values.',
            '服务端校验未通过：实盘数量必须小于当前在手数量。请刷新加载最新库存值。'
          )
        );
      }
      await load().catch(() => {});
    } finally {
      setRecordBusy(false);
    }
  };

  const submitDismiss = async () => {
    if (!dismissTarget || dismissBusy) return;
    setDismissError('');
    if (!dismissNote.trim()) {
      setDismissError(t('A note is required to dismiss a discrepancy.', '关闭差异必须填写说明。'));
      return;
    }
    setDismissBusy(true);
    try {
      const response = await dismissInventoryDiscrepancy(dismissTarget.id, dismissNote.trim());
      setDismissTarget(null);
      setDismissNote('');
      const message =
        response.freeze && response.freeze.status === 'RELEASED'
          ? t(
              'Discrepancy dismissed and its linked SKU freeze was released. Existing reservations and orders were not modified.',
              '差异已关闭，关联的 SKU 冻结已释放；原有预占与订单未被修改。'
            )
          : t(
              'Discrepancy dismissed. No linked freeze was released.',
              '差异已关闭；未释放关联冻结。'
            );
      setNotice(message);
      onNotice(message);
      await refreshAll();
    } catch (err) {
      setDismissError(describeUiError(err, language).message);
      await load().catch(() => {});
    } finally {
      setDismissBusy(false);
    }
  };

  const submitRelease = async () => {
    if (!releaseTarget || releaseBusy) return;
    setReleaseError('');
    if (!releaseReason.trim()) {
      setReleaseError(t('A reason is required to release a sales freeze.', '释放销售冻结必须填写原因。'));
      return;
    }
    setReleaseBusy(true);
    try {
      await releaseInventoryFreeze(releaseTarget.id, releaseReason.trim());
      setReleaseTarget(null);
      setReleaseReason('');
      const message = t(
        `Sales freeze released for ${releaseTarget.skuCode}. Existing reservations and confirmed orders are unchanged; new sales are allowed again.`,
        `已释放 ${releaseTarget.skuCode} 的销售冻结。原有预占与已确认订单不变；新增销售恢复。`
      );
      setNotice(message);
      onNotice(message);
      await refreshAll();
    } catch (err) {
      setReleaseError(describeUiError(err, language).message);
      await load().catch(() => {});
    } finally {
      setReleaseBusy(false);
    }
  };

  const openDiscrepancies = discrepancies.filter(item => item.status === 'OPEN');
  const activeFreezes = freezes.filter(item => item.status === 'ACTIVE');
  const frozenSkuIds = new Set(activeFreezes.map(item => item.skuId));
  const frozenRowCount = rows.filter(row => frozenSkuIds.has(row.skuId) || row.frozen).length;

  const discrepancyColumns: DataTableColumn<InventoryDiscrepancyDto>[] = [
    {
      key: 'target',
      header: t('SKU / warehouse', 'SKU / 仓库'),
      render: row => (
        <div className="min-w-0">
          <div className="font-mono text-[11px] font-bold">{row.skuCode}</div>
          <div className="text-[10px] text-[var(--muted)]">
            {row.productCode} · {row.warehouseCode}
          </div>
        </div>
      ),
    },
    {
      key: 'quantities',
      header: t('On hand / reserved / counted', '在手 / 预占 / 实盘'),
      render: row => (
        <div className="text-[11px]">
          <span className="font-mono">{row.onHandRecorded}</span> /{' '}
          <span className="font-mono">{row.reservedRecorded}</span> /{' '}
          <strong className="font-mono text-rose-800">{row.countedOnHand}</strong>
          <div className="text-[10px] text-rose-800">
            {t('Shortage', '差异')} {row.shortageQuantity}
          </div>
        </div>
      ),
    },
    {
      key: 'reason',
      header: t('Reason / counted by', '原因 / 盘点人'),
      render: row => (
        <div className="min-w-0 max-w-[240px]">
          <div className="break-words text-[11px]">{row.reason}</div>
          <div className="text-[10px] text-[var(--muted)]">
            {personLabel(row.countedBy)} · {formatEnglishDateTime(row.countedAt)}
          </div>
        </div>
      ),
    },
    {
      key: 'status',
      header: t('Status', '状态'),
      render: row => (
        <div className="flex flex-col items-start gap-1">
          <StatusBadge kind="discrepancy" value={row.status} language={language} />
          {row.freezeRequired && (
            <StatusBadge
              kind="freeze"
              value={row.activeFreezeId ? 'ACTIVE' : 'RELEASED'}
              language={language}
            />
          )}
        </div>
      ),
    },
    {
      key: 'actions',
      header: t('Actions', '操作'),
      render: row => (
        <div className="flex flex-wrap gap-1.5">
          {row.status === 'OPEN' && canDiscrepancyManage && (
            <button
              type="button"
              onClick={() => {
                setDismissTarget(row);
                setDismissNote('');
                setDismissError('');
              }}
              data-testid={`discrepancy-dismiss-${row.id}`}
              className="min-h-[32px] rounded-lg border border-slate-300 bg-white px-2 text-[10px] font-bold"
            >
              {t('Dismiss', '关闭差异')}
            </button>
          )}
          {row.activeFreezeId && canDiscrepancyManage && (
            <button
              type="button"
              onClick={() => {
                const freeze = freezes.find(item => item.id === row.activeFreezeId);
                if (!freeze) return;
                setReleaseTarget(freeze);
                setReleaseReason('');
                setReleaseError('');
              }}
              data-testid={`discrepancy-release-${row.id}`}
              className="min-h-[32px] rounded-lg border border-orange-300 bg-orange-50 px-2 text-[10px] font-bold text-orange-900"
            >
              {t('Release freeze', '释放冻结')}
            </button>
          )}
          {row.status === 'OPEN' && !canDiscrepancyManage && (
            <span className="text-[10px] text-slate-500">
              {t('Manager action required', '需经理/授权人员处置')}
            </span>
          )}
        </div>
      ),
    },
  ];

  const freezeColumns: DataTableColumn<SkuFreezeDto>[] = [
    {
      key: 'sku',
      header: t('SKU', 'SKU'),
      render: row => (
        <div>
          <div className="font-mono text-[11px] font-bold">{row.skuCode}</div>
          {row.discrepancyId && (
            <div className="text-[10px] text-[var(--muted)]">
              {t('Discrepancy', '差异')} {row.discrepancyId.slice(0, 8)}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'state',
      header: t('Status', '状态'),
      render: row => <StatusBadge kind="freeze" value={row.status} language={language} />,
    },
    {
      key: 'reason',
      header: t('Reason / release', '原因 / 释放'),
      render: row => (
        <div className="min-w-0 max-w-[260px] text-[11px]">
          <div className="break-words">{row.reason}</div>
          <div className="text-[10px] text-[var(--muted)]">
            {personLabel(row.createdBy)} · {formatEnglishDateTime(row.createdAt)}
          </div>
          {row.releasedAt && (
            <div className="mt-0.5 break-words text-[10px] text-emerald-800">
              {t('Released by', '释放人')} {personLabel(row.releasedBy)} ·{' '}
              {formatEnglishDateTime(row.releasedAt)}
              {row.releaseReason ? ` · ${row.releaseReason}` : ''}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'actions',
      header: t('Actions', '操作'),
      render: row =>
        row.status === 'ACTIVE' && canDiscrepancyManage ? (
          <button
            type="button"
            onClick={() => {
              setReleaseTarget(row);
              setReleaseReason('');
              setReleaseError('');
            }}
            data-testid={`freeze-release-${row.id}`}
            className="min-h-[32px] rounded-lg border border-orange-300 bg-orange-50 px-2 text-[10px] font-bold text-orange-900"
          >
            {t('Release freeze', '释放冻结')}
          </button>
        ) : (
          <span className="text-[10px] text-slate-500">—</span>
        ),
    },
  ];

  return (
    <div data-testid="inventory-discrepancy-panel" className="space-y-4">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 px-3 py-2">
          <div className="text-[10px] font-bold text-amber-900">{t('Open discrepancies', '待处理差异')}</div>
          <div className="text-xl font-extrabold text-amber-950" data-testid="discrepancy-open-count">
            {openDiscrepancies.length}
          </div>
        </div>
        <div className="rounded-2xl border border-orange-200 bg-orange-50 px-3 py-2">
          <div className="text-[10px] font-bold text-orange-900">{t('Active sales freezes', '生效中的销售冻结')}</div>
          <div className="text-xl font-extrabold text-orange-950" data-testid="freeze-active-count">
            {activeFreezes.length}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white px-3 py-2">
          <div className="text-[10px] font-bold text-slate-600">{t('Frozen inventory rows', '受冻结库存行')}</div>
          <div className="text-xl font-extrabold text-slate-900" data-testid="frozen-row-count">
            {frozenRowCount}
          </div>
        </div>
      </div>

      {notice && (
        <div role="status" data-testid="discrepancy-notice">
          <InlineAlert tone="success">{notice}</InlineAlert>
        </div>
      )}
      {actionError && (
        <div role="alert" data-testid="discrepancy-action-error">
          <InlineAlert tone="danger">{actionError}</InlineAlert>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {canAdjust && (
          <button
            type="button"
            onClick={() => openRecord()}
            disabled={!rows.length}
            data-testid="discrepancy-record-open"
            title={
              rows.length
                ? undefined
                : t('Load inventory rows first.', '请先加载库存行。')
            }
            className="fo-btn-primary inline-flex min-h-[40px] items-center gap-1.5 rounded-[10px] px-4 text-xs font-bold disabled:opacity-50"
          >
            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            {t('Record stock-count discrepancy', '登记盘亏差异')}
          </button>
        )}
        {!canAdjust && (
          <span className="text-[11px] text-slate-600" data-testid="discrepancy-adjust-note">
            {t(
              'Recording a discrepancy requires inventory.adjust.',
              '登记盘亏差异需要 inventory.adjust 权限。'
            )}
          </span>
        )}
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          data-testid="discrepancy-refresh"
          className="fo-btn ml-auto inline-flex min-h-[38px] items-center gap-1.5"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          {t('Refresh', '刷新')}
        </button>
      </div>

      <div className="rounded-xl border border-slate-200 bg-[#fcfcfb] p-3 text-[11px] leading-relaxed text-slate-600">
        {t(
          'A discrepancy records the physical count as evidence. It NEVER rewrites on-hand or reserved quantities, never deletes reservations, and never fakes on-hand below reserved. When counted < reserved the SKU is frozen for new sales (cart, submit, plans, confirmation) until a manager releases the freeze or a P29 correction is executed. Dismissing a discrepancy releases its linked freeze; other stock corrections go through the P29 correction flow.',
          '盘亏差异只记录盘点事实作为证据，绝不改写在手/预占数量、不删除预留、不写入小于预占的假在手值。实盘小于预占时该 SKU 将被冻结新增销售（加购/提交/方案/确认），直到经理释放冻结或经 P29 更正执行。关闭差异会释放其关联冻结；其他库存更正须走 P29 更正流程。'
        )}
      </div>

      {loading ? (
        <LoadingState label={t('Loading discrepancies and freezes…', '正在加载盘亏与冻结记录…')} />
      ) : loadError ? (
        <ErrorState
          message={loadError}
          onRetry={() => void load()}
          retryLabel={t('Retry', '重试')}
          testId="discrepancy-load-error"
        />
      ) : (
        <>
          <section aria-labelledby="discrepancies-title" className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-4">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-700" aria-hidden="true" />
              <h3 id="discrepancies-title" className="text-xs font-extrabold text-slate-800">
                {t('Stock-count discrepancies', '盘亏差异记录')}
              </h3>
              <span className="text-[10px] text-slate-500">
                {t(`${discrepancies.length} record(s)`, `${discrepancies.length} 条`)}
              </span>
            </div>
            <DataTable
              columns={discrepancyColumns}
              rows={discrepancies}
              rowKey={row => row.id}
              caption={t('Stock-count discrepancies', '盘亏差异记录')}
              rowTestId={row => `discrepancy-row-${row.id}`}
              mobile="scroll"
              empty={
                <EmptyState
                  compact
                  icon={<AlertTriangle className="h-4 w-4" />}
                  title={t('No stock-count discrepancies', '当前没有盘亏差异记录')}
                  description={t(
                    'When a physical count is lower than the recorded on-hand quantity, record it here instead of lowering on-hand directly.',
                    '当实盘少于记录的在手数量时，请在此登记差异，而不是直接调低在手数量。'
                  )}
                  testId="discrepancy-empty"
                />
              }
              testId="discrepancy-table"
            />
          </section>

          <section aria-labelledby="freezes-title" className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-4">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <Snowflake className="h-4 w-4 text-orange-700" aria-hidden="true" />
              <h3 id="freezes-title" className="text-xs font-extrabold text-slate-800">
                {t('SKU sales freezes', 'SKU 销售冻结')}
              </h3>
              <span className="text-[10px] text-slate-500">
                {t(`${activeFreezes.length} active / ${freezes.length} total`, `生效 ${activeFreezes.length} / 共 ${freezes.length}`)}
              </span>
              {!canDiscrepancyManage && (
                <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-bold text-slate-600">
                  <ShieldAlert className="h-3 w-3" aria-hidden="true" />
                  {t('Read-only · inventory.discrepancy.manage required', '只读 · 需要 inventory.discrepancy.manage')}
                </span>
              )}
            </div>
            <DataTable
              columns={freezeColumns}
              rows={freezes}
              rowKey={row => row.id}
              caption={t('SKU sales freezes', 'SKU 销售冻结')}
              rowTestId={row => `freeze-row-${row.id}`}
              mobile="scroll"
              empty={
                <EmptyState
                  compact
                  icon={<Snowflake className="h-4 w-4" />}
                  title={t('No SKU sales freezes', '当前没有 SKU 销售冻结')}
                  description={t(
                    'Freezes are created when a physical count is below the reserved quantity.',
                    '当实盘数量低于预占数量时，系统会自动创建销售冻结。'
                  )}
                  testId="freeze-empty"
                />
              }
              testId="freeze-table"
            />
          </section>
        </>
      )}

      {/* Record discrepancy dialog (inventory.adjust) */}
      <ModalShell
        open={recordOpen}
        onClose={() => {
          if (!recordBusy) setRecordOpen(false);
        }}
        labelledBy="discrepancy-record-title"
        testId="discrepancy-record-dialog"
        panelClassName="relative z-10 max-h-[92dvh] w-full overflow-y-auto rounded-t-2xl bg-white p-5 shadow-2xl outline-none sm:max-w-lg sm:rounded-2xl"
      >
        <h2 id="discrepancy-record-title" className="text-base font-extrabold">
          {t('Record stock-count discrepancy', '登记盘亏差异')}
        </h2>
        <p className="mt-1 text-[11px] leading-relaxed text-slate-600">
          {t(
            'This records evidence only. On-hand and reserved quantities are not changed; if the counted quantity is below reserved, the SKU is frozen for new sales immediately.',
            '本操作仅记录盘点证据，不会修改在手与预占数量；若实盘数量低于预占，将立即冻结该 SKU 的新增销售。'
          )}
        </p>
        <div className="mt-3 space-y-3">
          {!initialRecordRow && (
            <label className="block text-[11px] font-bold text-slate-700">
              {t('Inventory row (SKU @ warehouse)', '库存行（SKU @ 仓库）')}
              <select
                value={recordRowId}
                onChange={event => setRecordRowId(event.target.value)}
                className="fo-input mt-1"
                data-testid="discrepancy-record-row"
                disabled={recordBusy}
              >
                {!rows.length && <option value="">{t('No inventory rows loaded', '暂无库存行')}</option>}
                {rows.map(row => (
                  <option key={rowKey(row)} value={rowKey(row)}>
                    {row.skuCode} @ {row.warehouseCode} — {t('on hand', '在手')} {row.onHand} ·{' '}
                    {t('reserved', '预占')} {row.reserved}
                  </option>
                ))}
              </select>
            </label>
          )}
          {selectedRecordRow && (
            <div className="grid grid-cols-2 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-[11px] sm:grid-cols-4">
              <div>
                <div className="text-[10px] text-slate-500">SKU</div>
                <div className="font-mono font-bold">{selectedRecordRow.skuCode}</div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500">{t('Warehouse', '仓库')}</div>
                <div className="font-mono font-bold">{selectedRecordRow.warehouseCode}</div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500">{t('On hand (recorded)', '记录在手')}</div>
                <div className="font-mono font-bold">{selectedRecordRow.onHand}</div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500">{t('Reserved (read-only)', '预占（只读）')}</div>
                <div className="font-mono font-bold">{selectedRecordRow.reserved}</div>
              </div>
            </div>
          )}
          <label className="block text-[11px] font-bold text-slate-700">
            {t('Counted on-hand quantity', '实盘在手数量')} *
            <input
              type="number"
              inputMode="numeric"
              min="0"
              step="1"
              value={counted}
              onChange={event => setCounted(event.target.value)}
              disabled={recordBusy}
              className="fo-input mt-1"
              data-testid="discrepancy-record-counted"
            />
          </label>
          {selectedRecordRow && counted.trim() !== '' && Number.isInteger(Number(counted)) && Number(counted) < selectedRecordRow.reserved && (
            <InlineAlert tone="warning" testId="discrepancy-freeze-warning">
              {t(
                `Counted quantity is below reserved (${selectedRecordRow.reserved}). The SKU will be frozen for new sales after saving; reservations and confirmed orders stay intact.`,
                `实盘数量低于预占（${selectedRecordRow.reserved}）。保存后该 SKU 将被冻结新增销售；原有预占与已确认订单保持不变。`
              )}
            </InlineAlert>
          )}
          <label className="block text-[11px] font-bold text-slate-700">
            {t('Reason (evidence)', '原因（盘点依据）')} *
            <textarea
              value={reason}
              onChange={event => setReason(event.target.value)}
              maxLength={1000}
              rows={3}
              disabled={recordBusy}
              className="fo-input mt-1 min-h-[72px]"
              data-testid="discrepancy-record-reason"
              placeholder={t(
                'e.g. Physical count during cycle count; damaged units found in aisle B.',
                '例如：循环盘点实盘发现 B 区破损数量。'
              )}
            />
          </label>
          {recordError && (
            <div role="alert" data-testid="discrepancy-record-error" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              {recordError}
            </div>
          )}
        </div>
        <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={() => setRecordOpen(false)}
            disabled={recordBusy}
            data-testid="discrepancy-record-cancel"
            className="min-h-[42px] rounded-[10px] border border-slate-300 bg-white px-4 text-xs font-bold disabled:opacity-50"
          >
            {t('Cancel', '取消')}
          </button>
          <button
            type="button"
            onClick={() => void submitRecord()}
            disabled={recordBusy || !selectedRecordRow}
            data-testid="discrepancy-record-submit"
            className="fo-btn-primary inline-flex min-h-[42px] items-center justify-center rounded-[10px] px-4 text-xs font-bold disabled:opacity-50"
          >
            {recordBusy ? t('Recording…', '登记中…') : t('Record discrepancy', '登记差异')}
          </button>
        </div>
      </ModalShell>

      <ConfirmDialog
        open={!!dismissTarget}
        title={t('Dismiss this discrepancy?', '确认关闭该盘亏差异？')}
        description={
          dismissTarget
            ? t(
                `${dismissTarget.skuCode} @ ${dismissTarget.warehouseCode}: counted ${dismissTarget.countedOnHand} vs on-hand ${dismissTarget.onHandRecorded} (shortage ${dismissTarget.shortageQuantity}). Dismissing records it as reviewed/closed and releases any linked SKU freeze; on-hand/reserved quantities are not changed. Use the P29 correction flow when stock must actually be adjusted.`,
                `${dismissTarget.skuCode} @ ${dismissTarget.warehouseCode}：实盘 ${dismissTarget.countedOnHand}，记录在手 ${dismissTarget.onHandRecorded}（差异 ${dismissTarget.shortageQuantity}）。关闭后标记为已复核，并释放关联的 SKU 冻结；不会修改在手/预占数量。如需实际调整库存请走 P29 更正流程。`
              )
            : ''
        }
        tone="danger"
        confirmLabel={dismissBusy ? t('Dismissing…', '关闭中…') : t('Dismiss discrepancy', '关闭差异')}
        cancelLabel={t('Keep open', '保持待处理')}
        busy={dismissBusy}
        error={dismissError}
        onCancel={() => {
          if (dismissBusy) return;
          setDismissTarget(null);
          setDismissNote('');
          setDismissError('');
        }}
        onConfirm={() => void submitDismiss()}
        testId="discrepancy-dismiss-dialog"
        initialFocus="first-field"
      >
        <label className="block text-[11px] font-bold text-slate-700">
          {t('Dismissal note (required)', '关闭说明（必填）')} *
          <textarea
            value={dismissNote}
            onChange={event => setDismissNote(event.target.value)}
            maxLength={1000}
            rows={3}
            className="fo-input mt-1 min-h-[72px]"
            data-testid="discrepancy-dismiss-note"
            placeholder={t(
              'e.g. Recount confirmed; shortage is under investigation. Goods replenishment scheduled.',
              '例如：已复盘确认，差异原因排查中，已安排补货。'
            )}
          />
        </label>
      </ConfirmDialog>

      <ConfirmDialog
        open={!!releaseTarget}
        title={t('Release this SKU sales freeze?', '确认释放该 SKU 销售冻结？')}
        description={
          releaseTarget
            ? t(
                `SKU ${releaseTarget.skuCode} is currently frozen for new sales (${releaseTarget.reason}). Releasing it allows new cart additions, submissions and confirmations again. Existing reservations, confirmed orders and the freeze record itself are kept for audit.`,
                `SKU ${releaseTarget.skuCode} 当前被冻结新增销售（${releaseTarget.reason}）。释放后恢复加购、提交与确认；已有预占、已确认订单与冻结记录本身均保留审计。`
              )
            : ''
        }
        tone="danger"
        confirmLabel={releaseBusy ? t('Releasing…', '释放中…') : t('Release freeze', '释放冻结')}
        cancelLabel={t('Keep frozen', '保持冻结')}
        busy={releaseBusy}
        error={releaseError}
        onCancel={() => {
          if (releaseBusy) return;
          setReleaseTarget(null);
          setReleaseReason('');
          setReleaseError('');
        }}
        onConfirm={() => void submitRelease()}
        testId="freeze-release-dialog"
        initialFocus="first-field"
      >
        <label className="block text-[11px] font-bold text-slate-700">
          {t('Release reason (required)', '释放原因（必填）')} *
          <textarea
            value={releaseReason}
            onChange={event => setReleaseReason(event.target.value)}
            maxLength={1000}
            rows={3}
            className="fo-input mt-1 min-h-[72px]"
            data-testid="freeze-release-reason"
            placeholder={t(
              'e.g. Stock replenishment verified by warehouse manager; reservation remains valid.',
              '例如：仓库经理确认已补货，预留仍有效。'
            )}
          />
        </label>
      </ConfirmDialog>
    </div>
  );
};
