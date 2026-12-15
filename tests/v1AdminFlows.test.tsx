// @vitest-environment jsdom
import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AuthApiError } from '../src/auth/api';
import type { AdminProductDto, InventoryDiscrepancyDto, ProductImportPreview, SkuFreezeDto } from '../src/real/typesV1Admin';

vi.mock('../src/real/api/v1Admin', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/real/api/v1Admin')>();
  return {
    ...actual,
    listAdminProductsV1: vi.fn(),
    matchProductImages: vi.fn(),
    uploadProductImageV1: vi.fn(),
    getProductImportTemplate: vi.fn(),
    previewProductImport: vi.fn(),
    commitProductImport: vi.fn(),
    downloadProductImportTemplateCsv: vi.fn(),
    listInventoryDiscrepancies: vi.fn(),
    listInventoryFreezes: vi.fn(),
    createInventoryDiscrepancy: vi.fn(),
    dismissInventoryDiscrepancy: vi.fn(),
    releaseInventoryFreeze: vi.fn(),
  };
});

import { InternalLanguageProvider } from '../src/real/internalLanguage';
import * as v1 from '../src/real/api/v1Admin';
import {
  ConfirmDialog,
  FileDropZone,
  PublishChecklist,
  StatusBadge,
  StepUpDialog,
} from '../src/real/components/v1';
import { ProductImportView } from '../src/real/views/v1Admin/ProductImportView';
import { ImageWorkbenchView } from '../src/real/views/v1Admin/ImageWorkbenchView';
import { InventoryDiscrepancyPanel } from '../src/real/views/v1Admin/InventoryDiscrepancyPanel';
import {
  buildImportErrorReport,
  buildPreviewPayload,
  csvCell,
  inferSheetFromFilename,
  parseCsvTable,
  tableToRecords,
  validateImportFiles,
  type ParsedImportFile,
} from '../src/real/views/v1Admin/productImportParsing';

const wrap = (node: React.ReactNode) => (
  <InternalLanguageProvider userKey="v1-admin-test">{node}</InternalLanguageProvider>
);

function textFile(name: string, content: string, type = 'text/csv'): File {
  const file = new File([content], name, { type });
  if (typeof file.text !== 'function') {
    Object.defineProperty(file, 'text', { value: async () => content });
  }
  return file;
}

function imageFile(name: string, content = 'fake-image-bytes', type = 'image/png'): File {
  return new File([content], name, { type });
}

function setFiles(input: HTMLElement, files: File[]) {
  Object.defineProperty(input, 'files', { configurable: true, value: files });
  fireEvent.change(input);
}

beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/* ------------------------------------------------------------------ */
/* CSV / import parsing                                                */
/* ------------------------------------------------------------------ */

describe('product import parsing (P05)', () => {
  it('parses quoted CSV cells, BOM, CRLF and embedded commas/newlines', () => {
    const table = parseCsvTable(
      '\uFEFFproductCode,title,note\r\nAK-1,"Travel, Pack","line1\nline2"\r\nAK-2,"Quote ""x""",\r\n'
    );
    expect(table).toEqual([
      ['productCode', 'title', 'note'],
      ['AK-1', 'Travel, Pack', 'line1\nline2'],
      ['AK-2', 'Quote "x"', ''],
    ]);
    const { records, headers } = tableToRecords(table);
    expect(headers).toEqual(['productCode', 'title', 'note']);
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({ productCode: 'AK-1', title: 'Travel, Pack' });
    expect(records[1].note).toBe('');
  });

  it('infers sheets from file names and validates files/rows', () => {
    expect(inferSheetFromFilename('products-2026.csv')).toBe('Products');
    expect(inferSheetFromFilename('SKUs.xlsx')).toBe('SKUs');
    expect(inferSheetFromFilename('packaging.csv')).toBe('Packaging');
    expect(inferSheetFromFilename('instructions.csv')).toBe('Instructions');
    expect(inferSheetFromFilename('mystery.csv')).toBeNull();

    const big = new File(['x'], 'big.csv');
    Object.defineProperty(big, 'size', { value: 6 * 1024 * 1024 });
    const { accepted, errors } = validateImportFiles([textFile('Products.csv', 'a,b\n1,2\n'), big, textFile('bad.txt', 'x')]);
    expect(accepted.map(file => file.name)).toEqual(['Products.csv']);
    expect(errors.join(' ')).toContain('5 MB');
    expect(errors.join(' ')).toContain('bad.txt');
  });

  it('builds the preview payload with mode, idempotency key and merged CSV sheets; rejects mixed formats and row overflow', () => {
    const csv: ParsedImportFile = {
      kind: 'csv',
      id: 'f1',
      name: 'Products.csv',
      size: 10,
      sheet: 'Products',
      inferred: 'Products',
      records: [{ productCode: 'AK-1' }],
      headers: ['productCode'],
      skippedEmptyRows: 0,
    };
    const ok = buildPreviewPayload({ files: [csv], mode: 'CREATE', idempotencyKey: 'key-1' });
    expect(ok.ok).toBe(true);
    expect(ok.payload).toMatchObject({
      format: 'CSV',
      mode: 'CREATE',
      sourceName: 'Products.csv',
      idempotencyKey: 'key-1',
      sheets: { Products: [{ productCode: 'AK-1' }] },
    });
    const xlsx: ParsedImportFile = {
      kind: 'xlsx',
      id: 'f2',
      name: 'book.xlsx',
      size: 10,
      sheets: { SKUs: [{ skuCode: 'AK-1-BLK' }] },
      sheetRowCounts: { SKUs: 1 },
    };
    expect(buildPreviewPayload({ files: [csv, xlsx], mode: 'UPSERT', idempotencyKey: 'k' }).error).toContain('Mix');
    const tooMany: ParsedImportFile = {
      ...csv,
      records: Array.from({ length: 2001 }, (_, index) => ({ productCode: `AK-${index}` })),
    };
    expect(buildPreviewPayload({ files: [tooMany], mode: 'UPSERT', idempotencyKey: 'k' }).error).toContain('2000');
  });

  it('neutralises spreadsheet formula injection in CSV error reports', () => {
    expect(csvCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(csvCell('+cmd')).toBe("'+cmd");
    expect(csvCell('normal, text')).toBe('"normal, text"');
    const report = buildImportErrorReport([
      {
        rowNumber: 2,
        sheetName: 'Products',
        entityType: 'PRODUCT',
        productCode: 'AK-1',
        skuCode: null,
        errorCode: 'formula_injection',
        errorMessage: '=HYPERLINK("http://evil")',
        rawData: { title: '@cmd' },
      },
    ]);
    expect(report.startsWith('\uFEFF')).toBe(true);
    expect(report).toContain("'=HYPERLINK");
    expect(report).not.toMatch(/\n=HYPERLINK/);
  });
});

/* ------------------------------------------------------------------ */
/* Shared dialogs / dropzone / badges                                  */
/* ------------------------------------------------------------------ */

describe('shared V1 components', () => {
  it('ConfirmDialog traps Esc, keeps errors visible and calls confirm once', async () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    const { rerender } = render(
      <ConfirmDialog
        open
        title="Remove image?"
        description="Soft-removed with history."
        tone="danger"
        confirmLabel="Remove"
        cancelLabel="Keep"
        error="Server rejected the removal."
        onCancel={onCancel}
        onConfirm={onConfirm}
        testId="test-confirm"
      />
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(within(dialog).getByRole('alert').textContent).toContain('Server rejected');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('test-confirm-cancel')));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('test-confirm-confirm'));
    expect(onConfirm).toHaveBeenCalledTimes(1);

    rerender(
      <ConfirmDialog
        open
        title="Busy"
        confirmLabel="Save"
        cancelLabel="Cancel"
        busy
        onCancel={onCancel}
        onConfirm={onConfirm}
        testId="test-confirm"
      />
    );
    expect((screen.getByTestId('test-confirm-confirm') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('test-confirm-cancel') as HTMLButtonElement).disabled).toBe(true);
  });

  it('StepUpDialog validates the code/reason and submits a one-time verification payload', async () => {
    const onVerify = vi.fn().mockResolvedValue(undefined);
    const Harness = () => {
      const [reason, setReason] = useState('');
      return (
        <StepUpDialog
          open
          meta={{ actionLabel: 'Approve refund', targetLabel: 'OD2611100001', reasonRequired: true }}
          reason={reason}
          onReasonChange={setReason}
          onCancel={vi.fn()}
          onVerify={onVerify}
          error=""
        />
      );
    };
    render(wrap(<Harness />));
    const submit = screen.getByTestId('step-up-dialog-submit') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    fireEvent.change(screen.getByTestId('step-up-dialog-code'), { target: { value: '123' } });
    fireEvent.change(screen.getByTestId('step-up-dialog-reason'), { target: { value: 'Verified with finance' } });
    fireEvent.submit(screen.getByTestId('step-up-dialog-form'));
    expect(await screen.findByTestId('step-up-dialog-error')).toBeTruthy();
    expect(onVerify).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('step-up-dialog-code'), { target: { value: '123456' } });
    fireEvent.submit(screen.getByTestId('step-up-dialog-form'));
    await waitFor(() =>
      expect(onVerify).toHaveBeenCalledWith({
        method: 'totp',
        code: '123456',
        reason: 'Verified with finance',
      })
    );
  });

  it('FileDropZone accepts valid files and reports rejected ones; StatusBadge and PublishChecklist map states', () => {
    const onFiles = vi.fn();
    const onRejected = vi.fn();
    render(
      <FileDropZone
        label="Choose images"
        dropLabel="Drop here"
        accept="image/png"
        multiple
        maxSizeBytes={16}
        onFiles={onFiles}
        onRejected={onRejected}
        testId="zone"
      />
    );
    const input = screen.getByTestId('zone-input');
    setFiles(input, [imageFile('ok.png', '12345'), imageFile('bad.gif', '123', 'image/gif')]);
    expect(onFiles).toHaveBeenCalledTimes(1);
    expect(onFiles.mock.calls[0][0].map((file: File) => file.name)).toEqual(['ok.png']);
    expect(onRejected.mock.calls[0][0][0]).toMatchObject({ reason: 'type' });

    const { unmount } = render(
      <div>
        <StatusBadge kind="publish" value="draft" language="zh" testId="badge" />
        <PublishChecklist
          language="en"
          blockers={[{ code: 'publish_requires_sku_image', label: 'Every active SKU needs a bound image.', target: 'AK-1-BLK' }]}
          testId="checklist"
        />
      </div>
    );
    expect(screen.getByTestId('badge').textContent).toBe('草稿');
    expect(screen.getByTestId('checklist-blocked').textContent).toContain('1 blocker');
    expect(screen.getByTestId('checklist').textContent).toContain('AK-1-BLK');
    unmount();
  });
});

/* ------------------------------------------------------------------ */
/* P05 Product import view                                             */
/* ------------------------------------------------------------------ */

function importPreview(): ProductImportPreview {
  return {
    batch: {
      id: 'batch-12345678',
      status: 'PREVIEWED',
      sourceName: 'Products.csv',
      sourceFormat: 'CSV',
      templateVersion: 'v1',
      rowCount: 1,
      createdAt: '2026-11-10T08:00:00.000Z',
      previewExpiresAt: '2026-11-10T08:30:00.000Z',
      committedAt: null,
    },
    rows: [
      {
        rowNumber: 1,
        sheetName: 'Products',
        entityType: 'PRODUCT',
        operation: 'CREATE',
        productCode: 'AK-NEW',
        skuCode: null,
        action: 'CREATE',
        errorCode: null,
        errorMessage: null,
        rawData: { productCode: 'AK-NEW', title: 'New pack' },
        normalizedData: { productCode: 'AK-NEW', title: 'New pack' },
        beforeData: null,
        diff: { title: { before: null, after: 'New pack' } },
        priceChange: false,
      },
    ],
    summary: { create: 1, update: 0, noChange: 0, error: 0, skip: 0, priceChanges: 0 },
  };
}

describe('ProductImportView (P05)', () => {
  it('parses a CSV, shows the server diff, commits atomically and reports the result', async () => {
    vi.mocked(v1.getProductImportTemplate).mockResolvedValue({
      templateVersion: 'v1',
      sheets: { Products: { columns: ['productCode', 'title'], required: ['productCode'] } },
    });
    vi.mocked(v1.previewProductImport).mockResolvedValue(importPreview());
    vi.mocked(v1.commitProductImport).mockResolvedValue({
      batchId: 'batch-12345678',
      alreadyCommitted: false,
      committedAt: '2026-11-10T08:05:00.000Z',
      summary: { create: 1, update: 0, noChange: 0, error: 0, skip: 0, priceChanges: 0 },
      createdProductIds: ['prod-new'],
    });
    const onOpenProduct = vi.fn();
    render(
      wrap(
        <ProductImportView
          canWrite
          canPriceWrite
          canRead
          onOpenProduct={onOpenProduct}
        />
      )
    );
    await screen.findByTestId('product-import-template-card');
    setFiles(
      screen.getByTestId('product-import-file'),
      [textFile('Products.csv', 'productCode,title,brand\nAK-NEW,New pack,AOKING\n')]
    );
    await screen.findByTestId('product-import-file-list');
    const previewButton = screen.getByTestId('product-import-preview') as HTMLButtonElement;
    await waitFor(() => expect(previewButton.disabled).toBe(false));
    fireEvent.click(previewButton);

    await screen.findByTestId('product-import-preview-card');
    expect(screen.getByTestId('import-summary-create').textContent).toContain('1');
    expect(screen.getByTestId('product-import-diff').textContent).toContain('New pack');
    expect(screen.getByTestId('product-import-ready')).toBeTruthy();
    expect(v1.previewProductImport).toHaveBeenCalledWith(
      expect.objectContaining({
        format: 'CSV',
        mode: 'UPSERT',
        sourceName: 'Products.csv',
        sheets: { Products: [{ productCode: 'AK-NEW', title: 'New pack', brand: 'AOKING' }] },
      })
    );

    fireEvent.click(screen.getByTestId('product-import-commit'));
    const dialog = await screen.findByTestId('product-import-commit-dialog');
    expect(dialog.textContent).toContain('Create');
    fireEvent.click(screen.getByTestId('product-import-commit-dialog-confirm'));
    await screen.findByTestId('product-import-result-banner');
    expect(v1.commitProductImport).toHaveBeenCalledWith('batch-12345678');
    expect(screen.getByTestId('product-import-result-banner').textContent).toContain('atomically');
    fireEvent.click(screen.getByTestId('product-import-open-product'));
    expect(onOpenProduct).toHaveBeenCalledWith('prod-new');
  });

  it('blocks commit when the preview has error rows and surfaces server error rows on 409', async () => {
    vi.mocked(v1.getProductImportTemplate).mockResolvedValue({ templateVersion: 'v1', sheets: {} });
    const preview = importPreview();
    preview.rows[0] = {
      ...preview.rows[0],
      action: 'ERROR',
      errorCode: 'formula_injection',
      errorMessage: 'Formula-like text rejected',
    };
    preview.summary = { create: 0, update: 0, noChange: 0, error: 1, skip: 0, priceChanges: 0 };
    vi.mocked(v1.previewProductImport).mockResolvedValue(preview);
    vi.mocked(v1.commitProductImport).mockRejectedValue(
      new AuthApiError(409, 'preview_stale', 'Data changed after preview', {
        error: { code: 'preview_stale', message: 'Data changed after preview' },
        errorRows: [1],
        staleRows: [1],
      })
    );
    render(wrap(<ProductImportView canWrite canPriceWrite canRead />));
    await screen.findByTestId('product-import-template-card');
    setFiles(screen.getByTestId('product-import-file'), [
      textFile('Products.csv', 'productCode,title\n=CMD(),Evil\n'),
    ]);
    await screen.findByTestId('product-import-file-list');
    const previewButton = screen.getByTestId('product-import-preview') as HTMLButtonElement;
    await waitFor(() => expect(previewButton.disabled).toBe(false));
    fireEvent.click(previewButton);

    await screen.findByTestId('product-import-preview-card');
    expect(screen.getByTestId('product-import-commit').hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('product-import-preview-card').textContent).toContain('Formula-like');
    expect(screen.getByTestId('product-import-error-report').hasAttribute('disabled')).toBe(false);
    expect(v1.commitProductImport).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ */
/* P04 Image workbench                                                 */
/* ------------------------------------------------------------------ */

const sampleProduct: AdminProductDto = {
  id: 'p1',
  brandId: 'brand-aoking',
  brandCode: 'AOKING',
  brandName: 'AOKING',
  productCode: 'AK-1',
  title: '旅行背包',
  titleEn: 'Travel pack',
  description: '',
  descriptionEn: '',
  category: 'Backpacks',
  material: '',
  capacityOrSize: '',
  seriesId: null,
  tagIds: [],
  published: false,
  publishedAt: null,
  images: [],
  createdAt: '2026-11-10T08:00:00.000Z',
  updatedAt: '2026-11-10T08:00:00.000Z',
  skus: [
    {
      id: 's1',
      productId: 'p1',
      skuCode: 'AK-1-BLK',
      colorName: '黑色',
      colorNameEn: 'Black',
      colorHex: '#000000',
      basePriceCents: 3800,
      sellableStatus: 'active',
      imageId: null,
      imageUrl: null,
    },
  ],
};

describe('ImageWorkbenchView (P04)', () => {
  it('suggests bindings without binding, then uploads only selected rows on explicit confirmation', async () => {
    vi.mocked(v1.listAdminProductsV1).mockResolvedValue([sampleProduct]);
    vi.mocked(v1.matchProductImages).mockResolvedValue({
      suggestions: [
        {
          filename: 'AK-1-BLK.png',
          matchKind: 'SKU_CODE',
          suggestedProductId: 'p1',
          suggestedProductCode: 'AK-1',
          suggestedSkuId: 's1',
          suggestedSkuCode: 'AK-1-BLK',
          confidence: 'exact',
          imageCategory: 'COLOR',
        },
        {
          filename: 'mystery.png',
          matchKind: 'NONE',
          suggestedProductId: null,
          suggestedSkuId: null,
          confidence: 'none',
          imageCategory: 'GALLERY',
          reason: 'unmatched',
        },
      ],
    });
    vi.mocked(v1.uploadProductImageV1).mockResolvedValue({
      id: 'img-1',
      productId: 'p1',
      url: '/api/media/img-1',
      mimeType: 'image/png',
      byteSize: 10,
      sortOrder: 0,
      isPrimary: true,
      createdAt: '2026-11-10T08:00:00.000Z',
    });

    render(wrap(<ImageWorkbenchView canMediaWrite canRead />));
    await screen.findByTestId('image-queue-card');
    setFiles(screen.getByTestId('image-queue-input'), [
      imageFile('AK-1-BLK.png'),
      imageFile('mystery.png'),
    ]);

    await waitFor(() => expect(screen.getAllByTestId('image-queue-item')).toHaveLength(2));
    expect(screen.getByTestId('image-queue-match-AK-1-BLK.png').textContent).toContain('SKU');
    expect(screen.getByTestId('image-queue-match-mystery.png').textContent).toContain('No match');
    // Suggested row is pre-filled and selected, but NOTHING is uploaded yet.
    expect(v1.uploadProductImageV1).not.toHaveBeenCalled();
    expect(screen.getByTestId('image-queue-confirm').textContent).toContain('(1)');
    const matchedSelect = screen.getByTestId('image-queue-sku-AK-1-BLK.png') as HTMLSelectElement;
    expect(matchedSelect.value).toBe('s1');
    const mysterySelect = screen.getByTestId('image-queue-product-mystery.png') as HTMLSelectElement;
    expect(mysterySelect.value).toBe('');

    fireEvent.click(screen.getByTestId('image-queue-confirm'));
    await waitFor(() => expect(v1.uploadProductImageV1).toHaveBeenCalledTimes(1));
    expect(v1.uploadProductImageV1).toHaveBeenCalledWith(
      'p1',
      expect.any(File),
      expect.objectContaining({
        category: 'COLOR',
        filename: 'AK-1-BLK.png',
        skuId: 's1',
        source: 'FILE_NAME_MATCH',
      })
    );
    await waitFor(() =>
      expect(screen.getByTestId('image-queue-result').textContent).toContain('1 image(s) bound')
    );
  });
});

/* ------------------------------------------------------------------ */
/* P07 Discrepancy & freeze panel                                      */
/* ------------------------------------------------------------------ */

const discrepancy: InventoryDiscrepancyDto = {
  id: 'd1',
  skuId: 'sku-1',
  skuCode: 'AK-1-BLK',
  productCode: 'AK-1',
  warehouseId: 'wh-a',
  warehouseCode: 'WH-A',
  onHandRecorded: 10,
  reservedRecorded: 8,
  unsellableRecorded: 0,
  countedOnHand: 5,
  shortageQuantity: 5,
  countedAt: '2026-11-10T08:00:00.000Z',
  countedBy: 'Warehouse A',
  reason: 'Cycle count shortage',
  status: 'OPEN',
  freezeRequired: true,
  activeFreezeId: 'f1',
  resolutionNote: null,
  resolvedBy: null,
  resolvedAt: null,
  createdAt: '2026-11-10T08:00:00.000Z',
};

const freeze: SkuFreezeDto = {
  id: 'f1',
  skuId: 'sku-1',
  skuCode: 'AK-1-BLK',
  discrepancyId: 'd1',
  status: 'ACTIVE',
  reason: 'Counted below reserved',
  createdBy: 'Warehouse A',
  createdAt: '2026-11-10T08:00:00.000Z',
  releasedBy: null,
  releasedAt: null,
  releaseReason: null,
};

describe('InventoryDiscrepancyPanel (P07)', () => {
  it('records a discrepancy below reserved with a freeze warning, and dismisses/releases with reasons', async () => {
    vi.mocked(v1.listInventoryDiscrepancies).mockResolvedValue([discrepancy]);
    vi.mocked(v1.listInventoryFreezes).mockResolvedValue([freeze]);
    vi.mocked(v1.createInventoryDiscrepancy).mockResolvedValue({
      discrepancy,
      freeze,
      freezeCreated: true,
      inventory: null,
    });
    vi.mocked(v1.dismissInventoryDiscrepancy).mockResolvedValue({ discrepancy: { ...discrepancy, status: 'DISMISSED' }, freeze: { ...freeze, status: 'RELEASED' } });
    vi.mocked(v1.releaseInventoryFreeze).mockResolvedValue({ freeze: { ...freeze, status: 'RELEASED' }, inventory: null });
    const onChanged = vi.fn().mockResolvedValue(undefined);
    const onNotice = vi.fn();

    render(
      wrap(
        <InventoryDiscrepancyPanel
          rows={[
            {
              skuId: 'sku-1',
              skuCode: 'AK-1-BLK',
              productId: 'p1',
              productCode: 'AK-1',
              productTitle: 'Travel pack',
              colorHex: '#000000',
              warehouseId: 'wh-a',
              warehouseCode: 'WH-A',
              warehouseName: 'Shanghai',
              onHand: 10,
              reserved: 8,
              unsellable: 0,
              available: 2,
              version: 1,
              updatedAt: '2026-11-10T08:00:00.000Z',
              frozen: true,
              activeFreezeId: 'f1',
              openDiscrepancyId: 'd1',
            },
          ]}
          canAdjust
          canDiscrepancyManage
          onChanged={onChanged}
          onNotice={onNotice}
        />
      )
    );

    await screen.findByTestId('discrepancy-row-d1');
    expect(screen.getByTestId('discrepancy-open-count').textContent).toBe('1');
    expect(screen.getByTestId('freeze-active-count').textContent).toBe('1');

    // Record a new discrepancy below reserved → freeze warning + API call.
    fireEvent.click(screen.getByTestId('discrepancy-record-open'));
    const recordDialog = await screen.findByTestId('discrepancy-record-dialog');
    fireEvent.change(within(recordDialog).getByTestId('discrepancy-record-counted'), { target: { value: '5' } });
    expect(within(recordDialog).getByTestId('discrepancy-freeze-warning').textContent).toContain('reserved');
    fireEvent.change(within(recordDialog).getByTestId('discrepancy-record-reason'), {
      target: { value: 'Cycle count found 5 pcs' },
    });
    fireEvent.click(within(recordDialog).getByTestId('discrepancy-record-submit'));
    await waitFor(() =>
      expect(v1.createInventoryDiscrepancy).toHaveBeenCalledWith({
        skuId: 'sku-1',
        warehouseId: 'wh-a',
        countedOnHand: 5,
        reason: 'Cycle count found 5 pcs',
      })
    );
    await waitFor(() => expect(onNotice).toHaveBeenCalled());
    expect(onNotice.mock.calls[0][0]).toContain('frozen');
    expect(onChanged).toHaveBeenCalled();

    // Dismiss with a required note.
    fireEvent.click(screen.getByTestId('discrepancy-dismiss-d1'));
    const dismissDialog = await screen.findByTestId('discrepancy-dismiss-dialog');
    fireEvent.click(within(dismissDialog).getByTestId('discrepancy-dismiss-dialog-confirm'));
    expect(await within(dismissDialog).findByTestId('discrepancy-dismiss-dialog-error')).toBeTruthy();
    fireEvent.change(within(dismissDialog).getByTestId('discrepancy-dismiss-note'), {
      target: { value: 'Recount confirmed; replenishment scheduled.' },
    });
    fireEvent.click(within(dismissDialog).getByTestId('discrepancy-dismiss-dialog-confirm'));
    await waitFor(() =>
      expect(v1.dismissInventoryDiscrepancy).toHaveBeenCalledWith('d1', 'Recount confirmed; replenishment scheduled.')
    );

    // Release the active freeze with a required reason.
    fireEvent.click(screen.getByTestId('discrepancy-release-d1'));
    const releaseDialog = await screen.findByTestId('freeze-release-dialog');
    fireEvent.change(within(releaseDialog).getByTestId('freeze-release-reason'), {
      target: { value: 'Manager verified replenishment' },
    });
    fireEvent.click(within(releaseDialog).getByTestId('freeze-release-dialog-confirm'));
    await waitFor(() =>
      expect(v1.releaseInventoryFreeze).toHaveBeenCalledWith('f1', 'Manager verified replenishment')
    );
  });
});
