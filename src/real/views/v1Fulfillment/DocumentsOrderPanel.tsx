/**
 * P26 · Order documents panel (PI / CI / PL) embedded in the order drawer.
 *
 * Internal scope: list versions, generate a draft, issue (freeze), publish to
 * the customer, supersede with a new version, download privately. Required
 * document status comes from the order's shipping method rules.
 *
 * `scope === 'customer'` renders the four-language public document list and
 * only uses the customer download endpoint for published documents.
 */
import React, { useMemo, useRef, useState } from 'react';
import { Download, FileText, Pencil, Plus, Printer, RefreshCw, Send, ShieldCheck } from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import { useCustomerLanguage } from '../../../i18n/customerLanguage';
import { customerDate } from '../../../i18n/customerMessages';
import { customerErrorMessage } from '../../../i18n/customerErrors';
import { useAsyncData } from '../../components/v1Ops/useAsyncData';
import { SectionCard } from '../../components/v1Ops/SectionCard';
import { ConfirmDialog } from '../../components/v1Ops/ConfirmDialog';
import { FormField } from '../../components/v1Ops/FormField';
import { EmptyState, ErrorState, InlineAlert, LoadingState } from '../../components/v1Ops/states';
import {
  downloadCustomsPrint,
  downloadCustomerDocument,
  downloadOrderDocument,
  generateDocument,
  getCustomerOrderDocuments,
  getOrderFulfillment,
  issueDocument,
  listDocumentTemplates,
  listOrderDocuments,
  makeIdempotencyKey,
  patchDraftDocument,
  publishDocument,
  supersedeDocument,
} from '../../api/v1Finance';
import type {
  DocumentTemplateDto,
  DocType,
  DraftDocumentPatchInput,
  OrderDocumentDto,
  OrderFulfillmentDetailDto,
  V1FinanceScope,
} from '../../typesV1Finance';
import {
  AccessDenied,
  DownloadButton,
  EmptyBlock,
  FinanceBadge,
  PanelError,
  SubHeading,
  documentFormatTag,
  financeErrorMessage,
  fmtDate,
  fmtDateTime,
  formatBytes,
  inputClass,
} from '../v1Finance/financeShared';
import { customerTx, customerTxEnum } from '../v1Finance/customerTransactionMessages';

export interface DocumentsOrderPanelProps {
  orderId: string;
  scope?: 'admin' | 'sales' | 'customer';
  can: (permission: string) => boolean;
  onChanged?: () => void;
}

/* -------------------------------------------------------------------------- */
/* Customer public document list                                              */
/* -------------------------------------------------------------------------- */

export const CustomerDocumentsList: React.FC<{ orderId: string }> = ({ orderId }) => {
  const { locale } = useCustomerLanguage();
  const tx = (en: string, values?: Record<string, string | number>) => customerTx(locale, en, values);
  const state = useAsyncData(() => getCustomerOrderDocuments(orderId), [orderId]);
  const [downloading, setDownloading] = useState<{ id: string; format: 'pdf' | 'html' } | null>(null);
  const [downloadError, setDownloadError] = useState('');

  if (state.error && !state.data) {
    return (
      <section data-testid="customer-documents-panel" className="fo-card p-4">
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900" data-testid="customer-documents-error">
          <div className="font-bold">{tx('No documents are available yet.')}</div>
          <div className="mt-1">{customerErrorMessage(state.error, locale)}</div>
          <button type="button" className="fo-btn mt-3 min-h-[42px]" onClick={state.reload} data-testid="customer-documents-retry">
            {tx('Retry')}
          </button>
        </div>
      </section>
    );
  }
  if (!state.data) {
    return (
      <section data-testid="customer-documents-panel" className="fo-card p-4">
        <div role="status" aria-live="polite" className="flex items-center gap-2 py-4 text-xs text-[var(--muted)]">
          <RefreshCw className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          {tx('Loading…')}
        </div>
      </section>
    );
  }
  const docs = state.data;

  const handleDownload = async (docId: string, format: 'pdf' | 'html') => {
    if (downloading) return;
    setDownloadError('');
    setDownloading({ id: docId, format });
    try {
      // Published PDF (default) or HTML rendering of the same immutable snapshot.
      await downloadCustomerDocument(docId, format);
    } catch (caught) {
      setDownloadError(customerErrorMessage(caught, locale));
    } finally {
      setDownloading(null);
    }
  };

  return (
    <section data-testid="customer-documents-panel" className="space-y-3" aria-label={tx('Order documents')}>
      <h3 className="text-sm font-bold text-[var(--ink)]">{tx('Order documents')}</h3>
      {downloadError && (
        <div role="alert" data-testid="customer-documents-download-error" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900">
          {downloadError}
        </div>
      )}
      {docs.length === 0 ? (
        <p className="rounded-xl border border-dashed border-[var(--line)] bg-[var(--subtle-bg)]/60 px-3 py-4 text-xs leading-relaxed text-[var(--muted)]" data-testid="customer-documents-empty">
          {tx('No documents are available yet.')} {tx('Order documents are available to download once published.')}
        </p>
      ) : (
        <ul className="space-y-2">
          {docs.map(doc => {
            const typeLabel = customerTxEnum(locale, 'docType', doc.docType, 'Order documents');
            const formatTag = documentFormatTag(doc.mimeType, doc.fileName);
            const size = formatBytes(doc.byteSize);
            const busy = downloading?.id === doc.id;
            return (
              <li key={doc.id} data-testid={`customer-document-${doc.id}`} className="rounded-xl border border-[var(--line)] bg-white p-3 text-xs">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold">
                      {typeLabel} · {tx('Version {version}', { version: String(doc.version) })}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--muted)]">
                      {doc.documentNo ? `${doc.documentNo} · ` : ''}
                      {customerDate(locale, doc.publishedAt ?? doc.issuedAt)}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--muted)]">
                      <span
                        data-testid={`customer-document-format-${doc.id}`}
                        className="inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-bold text-slate-700"
                      >
                        {formatTag}
                      </span>
                      {size && <span>{size}</span>}
                      {doc.fileName && <span className="break-all font-mono">{doc.fileName}</span>}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleDownload(doc.id, 'pdf')}
                      disabled={busy}
                      aria-label={`${tx('Download')} PDF`}
                      data-testid={`customer-document-download-pdf-${doc.id}`}
                      className="fo-btn fo-btn-primary inline-flex min-h-[42px] items-center gap-1.5 text-xs disabled:opacity-50"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      {tx('Download')} PDF
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDownload(doc.id, 'html')}
                      disabled={busy}
                      aria-label={`${tx('Download')} HTML`}
                      data-testid={`customer-document-download-html-${doc.id}`}
                      className="fo-btn inline-flex min-h-[42px] items-center gap-1.5 text-xs disabled:opacity-50"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      {tx('Download')} HTML
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <div>
        <button type="button" className="fo-btn min-h-[42px] text-xs" onClick={state.reload} data-testid="customer-documents-refresh">
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {tx('Refresh')}
        </button>
      </div>
    </section>
  );
};

/* -------------------------------------------------------------------------- */
/* Internal documents panel                                                   */
/* -------------------------------------------------------------------------- */

type PendingAction =
  | { kind: 'issue'; document: OrderDocumentDto }
  | { kind: 'publish'; document: OrderDocumentDto }
  | { kind: 'supersede'; document: OrderDocumentDto };

export const DocumentsOrderPanel: React.FC<DocumentsOrderPanelProps> = ({ orderId, scope = 'admin', can, onChanged }) => {
  const { t } = useInternalLanguage();
  const customerMode = scope === 'customer';
  // Read gate mirrors backend FULFILLMENT_READ_PERMISSIONS; writes/downloads
  // require fulfillment.document.write (or orders.read_all for internal download).
  const canRead =
    can('fulfillment.document.write') ||
    can('fulfillment.dispatch') ||
    can('fulfillment.pack') ||
    can('fulfillment.logistics.write') ||
    can('fulfillment.template.manage') ||
    can('fulfillment.defaults.manage') ||
    can('after_sales.register') ||
    can('after_sales.liability.confirm') ||
    can('inventory.correction.request') ||
    can('inventory.correction.approve') ||
    can('inventory.correction.execute') ||
    can('orders.read_all') ||
    can('sales.read_all') ||
    can('sales.read_assigned') ||
    can('orders.operate_on_behalf');
  const canWrite = can('fulfillment.document.write');
  // Backend docRead = document.write | orders.read_all | FULFILLMENT_READ.
  const canDownload = canRead;

  const state = useAsyncData(async () => {
    const [documents, detail, templates] = await Promise.all([
      listOrderDocuments(orderId, scope === 'sales' ? 'sales' : 'admin'),
      getOrderFulfillment(orderId, scope === 'sales' ? 'sales' : 'admin').catch(() => null as OrderFulfillmentDetailDto | null),
      canWrite ? listDocumentTemplates().catch(() => [] as DocumentTemplateDto[]) : Promise.resolve([] as DocumentTemplateDto[]),
    ]);
    return { documents, detail, templates };
  }, [orderId, scope, canWrite, customerMode], { enabled: !customerMode && canRead });

  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const [generateOpen, setGenerateOpen] = useState(false);
  const [docType, setDocType] = useState<DocType>('CI');
  const [templateVersionId, setTemplateVersionId] = useState('');
  const [generateBusy, setGenerateBusy] = useState(false);
  const [generateError, setGenerateError] = useState('');
  const generateKey = useRef(makeIdempotencyKey('document'));
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionDialogError, setActionDialogError] = useState('');
  const actionKey = useRef('');

  // P26 long-tail: draft editing (note / terms / buyerReference / consignee only).
  const [editDoc, setEditDoc] = useState<OrderDocumentDto | null>(null);
  const [editNote, setEditNote] = useState('');
  const [editTerms, setEditTerms] = useState('');
  const [editBuyerReference, setEditBuyerReference] = useState('');
  const [editConsignee, setEditConsignee] = useState({ name: '', address: '', contact: '', phone: '', email: '' });
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState('');
  const editKey = useRef('');

  const openEditDraft = (doc: OrderDocumentDto) => {
    editKey.current = makeIdempotencyKey('document-edit');
    setEditNote(doc.note ?? '');
    setEditTerms('');
    setEditBuyerReference('');
    setEditConsignee({ name: '', address: '', contact: '', phone: '', email: '' });
    setEditError('');
    setEditDoc(doc);
  };

  const submitEditDraft = async () => {
    if (!editDoc || editBusy) return;
    const payload: DraftDocumentPatchInput = { idempotencyKey: editKey.current };
    const currentNote = editDoc.note ?? '';
    if (editNote !== currentNote) payload.note = editNote;
    if (editTerms.trim()) payload.terms = editTerms.trim();
    if (editBuyerReference.trim()) payload.buyerReference = editBuyerReference.trim();
    const consignee: NonNullable<DraftDocumentPatchInput['consignee']> = {};
    for (const key of ['name', 'address', 'contact', 'phone', 'email'] as const) {
      const value = editConsignee[key].trim();
      if (value) consignee[key] = value;
    }
    if (Object.keys(consignee).length > 0) payload.consignee = consignee;
    if (payload.note === undefined && !payload.terms && !payload.buyerReference && !payload.consignee) {
      setEditError(t('No changes to save. Edit the note, or fill terms / buyer reference / consignee fields (blank keeps the current value).', '没有可保存的修改：请修改备注，或填写条款/买方参考号/收货人字段（留空表示保持原值）。'));
      return;
    }
    setEditBusy(true);
    setEditError('');
    try {
      await patchDraftDocument(editDoc.id, payload);
      setEditDoc(null);
      refresh(t('Draft updated; the stored file was regenerated from the new snapshot. Issue the version when ready.', '草稿已更新；已按新快照重新生成文件。核对后请出具版本。'));
    } catch (caught) {
      setEditError(financeErrorMessage(caught, t));
    } finally {
      setEditBusy(false);
    }
  };

  const documents = state.data?.documents ?? [];
  const detail = state.data?.detail ?? null;
  const templates = state.data?.templates ?? [];

  const templateVersions = useMemo(() => {
    const options: Array<{ id: string; label: string }> = [];
    for (const template of templates) {
      for (const version of template.versions ?? []) {
        if (version.status === 'PUBLISHED') {
          options.push({ id: version.id, label: `${template.name} · v${version.version}` });
        }
      }
    }
    return options;
  }, [templates]);

  const refresh = (message?: string) => {
    if (message) {
      setNotice(message);
      setActionError('');
    }
    state.reload();
    onChanged?.();
  };

  const openGenerate = () => {
    generateKey.current = makeIdempotencyKey('document');
    setDocType('CI');
    setTemplateVersionId('');
    setGenerateError('');
    setGenerateOpen(true);
  };

  const submitGenerate = async () => {
    if (generateBusy) return;
    setGenerateBusy(true);
    setGenerateError('');
    try {
      const doc = await generateDocument(
        orderId,
        {
          docType,
          ...(templateVersionId ? { templateVersionId } : {}),
          idempotencyKey: generateKey.current,
        },
        scope === 'sales' ? 'sales' : 'admin'
      );
      setGenerateOpen(false);
      refresh(t(`Draft ${doc.docType} v${doc.version} created. Review it, then issue.`, `已生成 ${doc.docType} v${doc.version} 草稿；核对后请出具。`));
    } catch (caught) {
      setGenerateError(financeErrorMessage(caught, t));
    } finally {
      setGenerateBusy(false);
    }
  };

  const openAction = (next: PendingAction) => {
    actionKey.current = makeIdempotencyKey(`document-${next.kind}`);
    setActionDialogError('');
    setPending(next);
  };

  const submitAction = async () => {
    if (!pending || actionBusy) return;
    setActionBusy(true);
    setActionDialogError('');
    try {
      const doc = pending.document;
      if (pending.kind === 'issue') {
        await issueDocument(doc.id, actionKey.current);
        refresh(t(`${doc.docType} v${doc.version} issued. Issued versions are immutable; create a new version for changes.`, `${doc.docType} v${doc.version} 已出具；已出具版本不可修改，变更需生成新版本。`));
      } else if (pending.kind === 'publish') {
        await publishDocument(doc.id, actionKey.current);
        refresh(t(`${doc.docType} v${doc.version} published to the customer.`, `${doc.docType} v${doc.version} 已发布给客户。`));
      } else {
        const created = await supersedeDocument(doc.id, { idempotencyKey: actionKey.current });
        refresh(t(`New draft ${created.docType} v${created.version} created; the previous version is superseded.`, `已生成新草稿 ${created.docType} v${created.version}；旧版本标记为已被替代。`));
      }
      setPending(null);
    } catch (caught) {
      setActionDialogError(financeErrorMessage(caught, t));
    } finally {
      setActionBusy(false);
    }
  };

  if (customerMode) {
    return <CustomerDocumentsList orderId={orderId} />;
  }
  if (!canRead) {
    return <AccessDenied required="fulfillment.document.write / orders.read_all" />;
  }
  if (state.error && !state.data) {
    return (
      <ErrorState
        title={t('Documents could not be loaded', '单据加载失败')}
        message={financeErrorMessage(state.error, t)}
        onRetry={state.reload}
        testId="documents-order-panel-error"
      />
    );
  }
  if (!state.data) {
    return <LoadingState variant="section" label={t('Loading documents…', '正在加载单据…')} testId="documents-order-panel-loading" />;
  }

  const required = detail?.requiredDocuments ?? [];
  const missing = detail?.missingDocuments ?? [];

  return (
    <div data-testid="documents-order-panel" className="space-y-4">
      {notice && (
        <InlineAlert tone="success" live="polite" dismissible onDismiss={() => setNotice('')} testId="documents-order-notice">
          {notice}
        </InlineAlert>
      )}
      {actionError && (
        <InlineAlert tone="danger" live="assertive" dismissible onDismiss={() => setActionError('')} testId="documents-order-action-error">
          {actionError}
        </InlineAlert>
      )}
      {state.error ? <PanelError error={state.error} onRetry={state.reload} testId="documents-order-refresh-error" /> : null}

      <SectionCard
        title={t('Trade documents (PI / CI / PL)', '贸易单据（PI / CI / PL）')}
        description={t(
          'Issued versions are immutable — changes create a new version and supersede the old one. V1 documents are stored as real PDF; issued versions can be downloaded as PDF or HTML (same immutable snapshot) and customers can download published versions in both formats. Drafts may only edit note / terms / buyerReference / consignee (prices, totals, customs facts and template content are immutable) and cannot be downloaded before issue. CI goods amounts must equal the approved order snapshot (409 ci_amount_mismatch). The customs print is a print-only declaration sheet from current facts and does not create a document version.',
          '已出具版本不可修改——变更需生成新版本并替代旧版本；V1 单据以真实 PDF 存储，已出具版本可下载 PDF 或 HTML（同一不可变快照），客户亦可下载已发布版本的两种格式；草稿仅可修改备注/条款/买方参考号/收货人（价格、金额、报关数据与模板内容不可改），出具前不可下载；CI 金额必须等于已批准成交快照（409 ci_amount_mismatch）；报关打印按当前事实生成打印件，不产生单据版本。'
        )}
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            {canWrite && (
              <button type="button" className="fo-btn fo-btn-primary min-h-[38px] text-[11px]" data-testid="documents-generate-open" onClick={openGenerate}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {t('Generate document', '生成单据')}
              </button>
            )}
            {canDownload && (
              <DownloadButton
                compact
                label={t('Customs print (PDF)', '报关打印（PDF）')}
                title={t('Download print-only customs declaration sheet (PDF)', '下载报关打印件（PDF）')}
                onClick={() => downloadCustomsPrint(orderId)}
                testId="documents-customs-print"
              />
            )}
            <button type="button" className="fo-btn min-h-[38px] text-[11px]" onClick={state.reload} data-testid="documents-refresh">
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {t('Refresh', '刷新')}
            </button>
          </div>
        }
        testId="documents-order-list"
      >
        {(required.length > 0 || missing.length > 0) && (
          <div className="mb-3 rounded-xl border border-[var(--line)] bg-white p-3" data-testid="documents-required">
            <SubHeading
              title={t('Required documents for this shipping method', '当前运输方式的必需单据')}
              hint={t(
                'Configured by an administrator. If rules are not configured, nothing is enforced; missing required documents block dispatch before goods leave.',
                '由管理员配置；未配置规则时不强制；缺失必需单据将在出库前阻断。'
              )}
            />
            {required.length === 0 ? (
              <div className="text-[11px] text-[var(--muted)]">
                {missing.length > 0
                  ? t(`Missing required documents: ${missing.join(', ')}`, `缺失必需单据：${missing.join('、')}`)
                  : t('No required-document rules are configured for this shipping method.', '当前运输方式未配置必需单据规则。')}
              </div>
            ) : (
              <ul className="flex flex-wrap gap-2">
                {required.map(item => (
                  <li
                    key={`${item.docType}`}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-bold ${
                      !item.required
                        ? 'border-slate-200 bg-slate-100 text-slate-600'
                        : item.satisfied
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                          : 'border-rose-200 bg-rose-50 text-rose-800'
                    }`}
                  >
                    {item.docType}
                    {item.required ? (item.satisfied ? ` · ${t('ready', '已就绪')}` : ` · ${t('missing', '缺失')}`) : ` · ${t('not required', '非必需')}`}
                  </li>
                ))}
              </ul>
            )}
            {required.some(item => item.required && !item.satisfied) && (
              <div className="mt-2 text-[11px] font-semibold text-rose-700">
                {t('Issue and publish the required documents before registering dispatch.', '请先出具并发布必需单据，再登记出库。')}
              </div>
            )}
          </div>
        )}

        {documents.length === 0 ? (
          <EmptyBlock testId="documents-order-empty">
            {t(
              'No documents for this order yet. Generate a PI/CI/PL draft; issuing freezes the version and publishing makes it downloadable to the customer.',
              '该订单暂无单据。可生成 PI/CI/PL 草稿；出具后版本冻结，发布后客户可下载。'
            )}
          </EmptyBlock>
        ) : (
          <ul className="space-y-2">
            {documents.map(doc => (
              <li key={doc.id} data-testid={`documents-order-item-${doc.id}`} className="rounded-xl border border-[var(--line)] bg-white p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <FinanceBadge kind="docType" value={doc.docType} />
                      <span className="font-mono font-bold">v{doc.version}</span>
                      <FinanceBadge kind="doc" value={doc.status} />
                      {doc.publishedToCustomer ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-800" data-testid={`documents-order-published-${doc.id}`}>
                          <Send className="h-3 w-3" aria-hidden="true" /> {t('Published to customer', '已发布给客户')}
                        </span>
                      ) : (
                        <span className="rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">{t('Internal only', '仅内部')}</span>
                      )}
                    </div>
                    <div className="mt-1 text-[11px] text-[var(--muted)]">
                      <span className="font-mono">{doc.documentNo || '—'}</span>
                      {doc.issuedAt ? ` · ${t('Issued', '出具')} ${fmtDateTime(doc.issuedAt)}${doc.issuedByLabel ? ` (${doc.issuedByLabel})` : ''}` : ` · ${t('Created', '创建')} ${fmtDateTime(doc.createdAt)}`}
                      {doc.publishedAt ? ` · ${t('Published', '发布')} ${fmtDateTime(doc.publishedAt)}` : ''}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--muted)]" data-testid={`documents-order-file-${doc.id}`}>
                      <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-bold text-slate-700">
                        {documentFormatTag(doc.mimeType, doc.fileName)}
                      </span>
                      {formatBytes(doc.byteSize) && <span>{formatBytes(doc.byteSize)}</span>}
                      {doc.fileName && <span className="break-all font-mono">{doc.fileName}</span>}
                    </div>
                    {doc.supersedesDocumentId && (
                      <div className="mt-0.5 text-[10px] text-[var(--muted)]">
                        {t('Supersedes', '替代')} <span className="font-mono">{doc.supersedesDocumentId.slice(0, 8)}…</span>
                      </div>
                    )}
                    {doc.snapshotDigest && (
                      <div className="mt-0.5 font-mono text-[10px] text-[var(--muted)]" title={doc.snapshotDigest}>
                        digest: {doc.snapshotDigest.slice(0, 16)}…
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {canWrite && doc.status === 'DRAFT' && (
                      <button type="button" className="fo-btn min-h-[34px] px-2.5 text-[11px]" data-testid={`documents-edit-open-${doc.id}`} onClick={() => openEditDraft(doc)}>
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" /> {t('Edit draft', '编辑草稿')}
                      </button>
                    )}
                    {canWrite && doc.status === 'DRAFT' && (
                      <button type="button" className="fo-btn fo-btn-primary min-h-[34px] px-2.5 text-[11px]" data-testid={`documents-issue-${doc.id}`} onClick={() => openAction({ kind: 'issue', document: doc })}>
                        <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" /> {t('Issue', '出具')}
                      </button>
                    )}
                    {canWrite && doc.status === 'ISSUED' && !doc.publishedToCustomer && (
                      <button type="button" className="fo-btn fo-btn-primary min-h-[34px] px-2.5 text-[11px]" data-testid={`documents-publish-${doc.id}`} onClick={() => openAction({ kind: 'publish', document: doc })}>
                        <Send className="h-3.5 w-3.5" aria-hidden="true" /> {t('Publish', '发布给客户')}
                      </button>
                    )}
                    {canWrite && (doc.status === 'ISSUED' || doc.status === 'SUPERSEDED') && (
                      <button type="button" className="fo-btn min-h-[34px] px-2.5 text-[11px]" data-testid={`documents-supersede-${doc.id}`} onClick={() => openAction({ kind: 'supersede', document: doc })}>
                        {t('New version', '生成新版本')}
                      </button>
                    )}
                    {canDownload && doc.status !== 'DRAFT' && doc.status !== 'CANCELLED' && (
                      <>
                        <DownloadButton
                          compact
                          label="PDF"
                          title={t('Download PDF', '下载 PDF')}
                          onClick={() => downloadOrderDocument(doc.id, 'pdf')}
                          testId={`documents-download-pdf-${doc.id}`}
                        />
                        <DownloadButton
                          compact
                          label="HTML"
                          title={t('Download HTML', '下载 HTML')}
                          onClick={() => downloadOrderDocument(doc.id, 'html')}
                          testId={`documents-download-html-${doc.id}`}
                        />
                      </>
                    )}
                    {doc.status === 'DRAFT' && (
                      <span className="text-[10px] text-[var(--muted)]" data-testid={`documents-draft-note-${doc.id}`}>
                        {t('Drafts cannot be downloaded; issue first.', '草稿不可下载；请先出具。')}
                      </span>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-3 space-y-1 text-[11px] leading-relaxed text-[var(--muted)]">
          <div>
            {t(
              'HS codes and customs declaration elements are verified by authorised staff; the system never classifies or declares them automatically. Formal document language does not follow the UI locale.',
              'HS Code 与申报要素由授权人员核实，系统不自动归类或申报；正式单据语言不随界面语言变化。'
            )}
          </div>
          <div>
            {t(
              'Customs print (PDF) is generated from the current order, customs and packing facts and is audited; it never creates or mutates a document version. Draft editing is limited to note, terms, buyerReference and consignee; prices, totals, customs facts and template content stay immutable.',
              '报关打印（PDF）按当前订单、报关与装箱事实生成并审计，不创建或修改单据版本；草稿仅可改备注、条款、买方参考号与收货人，价格、金额、报关数据与模板内容不可变。'
            )}
          </div>
        </div>
      </SectionCard>

      {generateOpen && (
        <div className="fixed inset-0 z-[100] flex items-end justify-center bg-black/40 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={t('Generate document', '生成单据')}>
          <div className="relative z-10 w-full max-w-lg overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
            <div className="flex items-center justify-between border-b border-[var(--line)] px-4 py-3">
              <h2 className="text-sm font-extrabold">{t('Generate trade document', '生成贸易单据')}</h2>
              <button type="button" className="fo-btn min-h-[36px] text-xs" onClick={() => setGenerateOpen(false)} disabled={generateBusy}>
                {t('Close', '关闭')}
              </button>
            </div>
            <div className="space-y-3 px-4 py-4">
              <InlineAlert tone="info">
                {t(
                  'The draft snapshots the approved order lines, prices, packing and customs facts, consignee/exporter defaults and template version, and is stored as a real PDF (HTML can be rendered on demand). It can be reviewed and limited fields edited before issuing. CI amounts are checked against the approved snapshot.',
                  '草稿将快照已批准订单行、价格、装箱/报关事实、收货人/出口商默认资料及模板版本，并以真实 PDF 存储（HTML 可按需渲染）；出具前可核对并有限编辑；CI 金额会与已批准快照校验。'
                )}
              </InlineAlert>
              <FormField id="doc-generate-type" label={t('Document type', '单据类型')} required>
                <select id="doc-generate-type" value={docType} onChange={event => setDocType(event.target.value as DocType)} className={inputClass} data-testid="documents-generate-type">
                  <option value="PI">{t('Proforma invoice (PI)', '形式发票 (PI)')}</option>
                  <option value="CI">{t('Commercial invoice (CI)', '商业发票 (CI)')}</option>
                  <option value="PL">{t('Packing list (PL)', '装箱单 (PL)')}</option>
                </select>
              </FormField>
              {templateVersions.length > 0 && (
                <FormField id="doc-generate-template" label={t('Published template version (optional)', '已发布模板版本（可选）')} hint={t('Only PUBLISHED template versions can be used; templates are managed by an administrator.', '仅可使用已发布模板版本；模板由管理员维护。')}>
                  <select id="doc-generate-template" value={templateVersionId} onChange={event => setTemplateVersionId(event.target.value)} className={inputClass} data-testid="documents-generate-template">
                    <option value="">{t('Default template', '默认模板')}</option>
                    {templateVersions.map(version => (
                      <option key={version.id} value={version.id}>
                        {version.label}
                      </option>
                    ))}
                  </select>
                </FormField>
              )}
              {missing.length > 0 && (
                <InlineAlert tone="warning">
                  {t(`Required documents still missing: ${missing.join(', ')}. Generate, issue and publish them before dispatch.`, `仍缺必需单据：${missing.join('、')}；请先出具并发布后再出库。`)}
                </InlineAlert>
              )}
              {generateError && (
                <InlineAlert tone="danger" live="assertive" testId="documents-generate-error">
                  {generateError}
                </InlineAlert>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-[var(--line)] bg-[var(--subtle-bg)]/50 px-4 py-3">
              <button type="button" className="fo-btn min-h-[42px]" onClick={() => setGenerateOpen(false)} disabled={generateBusy}>
                {t('Cancel', '取消')}
              </button>
              <button type="button" className="fo-btn fo-btn-primary min-h-[42px] inline-flex items-center gap-1.5" onClick={() => void submitGenerate()} disabled={generateBusy} data-testid="documents-generate-submit">
                {generateBusy && <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                {t('Generate draft', '生成草稿')}
              </button>
            </div>
          </div>
        </div>
      )}

      {editDoc && (
        <div className="fixed inset-0 z-[100] flex items-end justify-center bg-black/40 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={t('Edit document draft', '编辑单据草稿')} data-testid="documents-edit-dialog">
          <div className="relative z-10 flex max-h-[94dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
            <div className="flex items-start justify-between gap-2 border-b border-[var(--line)] px-4 py-3">
              <div>
                <h2 className="text-sm font-extrabold">{t('Edit document draft', '编辑单据草稿')}</h2>
                <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--muted)]">
                  {t(
                    'Draft-only: note, terms, buyerReference and consignee (name/address/contact/phone/email) can be edited. Prices, totals, customs facts and template content are immutable (PATCH rejects other fields); issued versions require a new version. Leave a field blank to keep its current value (except note, which is prefilled).',
                    '仅草稿可编辑：备注、条款、买方参考号与收货人（name/address/contact/phone/email）。价格、金额、报关数据与模板内容不可改（PATCH 会拒绝其他字段）；已出具版本需生成新版本。除已预填的备注外，留空表示保持当前值。'
                  )}
                </p>
              </div>
              <button type="button" className="fo-btn min-h-[36px] text-xs" onClick={() => setEditDoc(null)} disabled={editBusy} data-testid="documents-edit-close">
                {t('Close', '关闭')}
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--muted)]">
                <FinanceBadge kind="docType" value={editDoc.docType} />
                <span className="font-mono font-bold">v{editDoc.version}</span>
                <span className="font-mono">{editDoc.documentNo}</span>
              </div>
              <FormField id="documents-edit-note" label={t('Note', '备注')} hint={t('Prefilled with the current note. Clear it to remove the note.', '已预填当前备注；清空可移除备注。')}>
                <textarea id="documents-edit-note" value={editNote} onChange={event => setEditNote(event.target.value)} rows={2} maxLength={1000} className={inputClass} data-testid="documents-edit-note" />
              </FormField>
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField id="documents-edit-terms" label={t('Terms (blank = keep current)', '条款（留空=保持当前）')}>
                  <textarea id="documents-edit-terms" value={editTerms} onChange={event => setEditTerms(event.target.value)} rows={3} maxLength={2000} className={inputClass} data-testid="documents-edit-terms" />
                </FormField>
                <FormField id="documents-edit-buyer-ref" label={t('Buyer reference (blank = keep current)', '买方参考号（留空=保持当前）')}>
                  <input id="documents-edit-buyer-ref" value={editBuyerReference} onChange={event => setEditBuyerReference(event.target.value)} maxLength={120} className={inputClass} data-testid="documents-edit-buyer-reference" />
                </FormField>
              </div>
              <div className="rounded-xl border border-[var(--line)] p-3">
                <SubHeading title={t('Consignee (blank = keep current)', '收货人（留空=保持当前）')} hint={t('Only provided fields are updated; existing fields stay unchanged.', '仅更新填写的字段，未填写字段保持不变。')} />
                <div className="grid gap-3 sm:grid-cols-2">
                  <FormField id="documents-edit-consignee-name" label={t('Consignee name', '收货人名称')}>
                    <input id="documents-edit-consignee-name" value={editConsignee.name} onChange={event => setEditConsignee(prev => ({ ...prev, name: event.target.value }))} maxLength={160} className={inputClass} data-testid="documents-edit-consignee-name" />
                  </FormField>
                  <FormField id="documents-edit-consignee-contact" label={t('Contact person', '联系人')}>
                    <input id="documents-edit-consignee-contact" value={editConsignee.contact} onChange={event => setEditConsignee(prev => ({ ...prev, contact: event.target.value }))} maxLength={120} className={inputClass} data-testid="documents-edit-consignee-contact" />
                  </FormField>
                  <FormField id="documents-edit-consignee-phone" label={t('Phone', '电话')}>
                    <input id="documents-edit-consignee-phone" value={editConsignee.phone} onChange={event => setEditConsignee(prev => ({ ...prev, phone: event.target.value }))} maxLength={60} className={inputClass} data-testid="documents-edit-consignee-phone" />
                  </FormField>
                  <FormField id="documents-edit-consignee-email" label={t('Email', '邮箱')}>
                    <input id="documents-edit-consignee-email" value={editConsignee.email} onChange={event => setEditConsignee(prev => ({ ...prev, email: event.target.value }))} maxLength={160} className={inputClass} data-testid="documents-edit-consignee-email" />
                  </FormField>
                </div>
                <FormField id="documents-edit-consignee-address" label={t('Address', '地址')} className="mt-2">
                  <textarea id="documents-edit-consignee-address" value={editConsignee.address} onChange={event => setEditConsignee(prev => ({ ...prev, address: event.target.value }))} rows={2} maxLength={500} className={inputClass} data-testid="documents-edit-consignee-address" />
                </FormField>
              </div>
              {editError && (
                <InlineAlert tone="danger" live="assertive" testId="documents-edit-error">
                  {editError}
                </InlineAlert>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-[var(--line)] bg-[var(--subtle-bg)]/50 px-4 py-3">
              <button type="button" className="fo-btn min-h-[42px]" onClick={() => setEditDoc(null)} disabled={editBusy}>
                {t('Cancel', '取消')}
              </button>
              <button type="button" className="fo-btn fo-btn-primary min-h-[42px] inline-flex items-center gap-1.5" onClick={() => void submitEditDraft()} disabled={editBusy} data-testid="documents-edit-submit">
                {editBusy && <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                {t('Save draft changes', '保存草稿修改')}
              </button>
            </div>
          </div>
        </div>
      )}

      {pending && (
        <ConfirmDialog
          open
          title={
            pending.kind === 'issue'
              ? t('Issue document version', '出具单据版本')
              : pending.kind === 'publish'
                ? t('Publish document to customer', '发布单据给客户')
                : t('Create a new document version', '生成新版本单据')
          }
          description={
            <>
              {pending.document.docType} v{pending.document.version} · <span className="font-mono">{pending.document.documentNo}</span>
            </>
          }
          confirmLabel={
            pending.kind === 'issue'
              ? t('Issue & freeze version', '出具并冻结版本')
              : pending.kind === 'publish'
                ? t('Publish to customer', '发布给客户')
                : t('Create new draft version', '生成新草稿版本')
          }
          tone={pending.kind === 'supersede' ? 'danger' : 'default'}
          busy={actionBusy}
          error={actionDialogError}
          onCancel={() => {
            if (!actionBusy) setPending(null);
          }}
          onConfirm={() => void submitAction()}
          testId="documents-action-dialog"
        >
          <div className="space-y-2">
            <InlineAlert tone={pending.kind === 'supersede' ? 'warning' : 'info'}>
              {pending.kind === 'issue'
                ? t('Issuing freezes the snapshot: the version cannot be edited afterwards. Any change requires a new version that supersedes it.', '出具后快照冻结，不可再修改；如需变更须生成新版本替代。')
                : pending.kind === 'publish'
                  ? t('Publishing makes this issued version downloadable by the customer for this company (PDF or HTML of the same immutable snapshot). Drafts and internal versions stay hidden; draft downloads are rejected until issued.', '发布后该已出具版本可供本企业客户下载（同一不可变快照的 PDF 或 HTML）；草稿与内部版本保持不可见，出具前下载会被拒绝。')
                  : t('A new draft version is created with the same snapshot; the current version becomes SUPERSEDED. Already-issued historical versions are never overwritten.', '将基于当前快照生成新草稿版本，当前版本标记为 SUPERSEDED；历史已出具版本不会被覆盖。')}
            </InlineAlert>
            {pending.kind === 'publish' && (
              <div className="flex items-start gap-2 text-[11px] text-[var(--muted)]">
                <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{t('The customer sees the document type, version, issue/publish date, format and file name, and can download PDF or HTML. Storage paths are never exposed; drafts and unpublished versions are 404 for customers.', '客户可见单据类型、版本、出具/发布时间、格式与文件名，并可下载 PDF 或 HTML；不暴露存储路径；草稿与未发布版本对客户返回 404。')}</span>
              </div>
            )}
          </div>
        </ConfirmDialog>
      )}
    </div>
  );
};

export default DocumentsOrderPanel;
