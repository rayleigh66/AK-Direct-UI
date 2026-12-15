import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ImagePlus,
  Images,
  LoaderCircle,
  RefreshCw,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import type {
  AdminProductDto,
  ImageCategory,
  ImageMatchSuggestion,
} from '../../typesV1Admin';
import { IMAGE_CATEGORIES } from '../../typesV1Admin';
import {
  listAdminProductsV1,
  matchProductImages,
  uploadProductImageV1,
} from '../../api/v1Admin';
import { describeUiError } from '../../components/v1/errors';
import {
  EmptyState,
  ErrorState,
  FileDropZone,
  InlineAlert,
  LoadingState,
  PageHeader,
  PermissionNotice,
  SectionCard,
  StatusBadge,
  type FileRejection,
} from '../../components/v1';
import { ProductImageManager } from './ProductImageManager';

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_QUEUE_FILES = 20;
const UPLOAD_CONCURRENCY = 3;

const CATEGORY_LABELS: Record<ImageCategory, { en: string; zh: string }> = {
  GALLERY: { en: 'Gallery', zh: '图库/轮播' },
  ANGLE: { en: 'Angle', zh: '角度' },
  DETAIL: { en: 'Detail', zh: '细节' },
  SCENE: { en: 'Scene', zh: '场景' },
  COLOR: { en: 'Colour', zh: '颜色' },
};

interface QueueItem {
  id: string;
  file: File;
  filename: string;
  previewUrl: string | null;
  match: ImageMatchSuggestion | null;
  matchLoading: boolean;
  matchError: string;
  targetProductId: string;
  targetSkuId: string;
  category: ImageCategory;
  status: 'pending' | 'uploading' | 'bound' | 'error';
  error: string;
  selected: boolean;
  boundImageId?: string;
}

function safeObjectUrl(file: File): string | null {
  try {
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      return URL.createObjectURL(file);
    }
  } catch {
    /* jsdom / restricted environments */
  }
  return null;
}

export interface ImageWorkbenchViewProps {
  /** media.write: upload, confirm/bind, gallery actions. */
  canMediaWrite?: boolean;
  /** catalog.read: list products/images and view history. */
  canRead?: boolean;
  /** catalog.publish: informational only — publishing itself lives in the product workbench. */
  canPublish?: boolean;
}

/**
 * P04 image workbench: drag / paste / multi-select upload queue, filename
 * matching suggestions (never auto-bound), explicit human confirmation with
 * per-file product/SKU/category selection, result feedback, and a product
 * image library with primary/order/binding/removal/history.
 */
export const ImageWorkbenchView: React.FC<ImageWorkbenchViewProps> = ({
  canMediaWrite = false,
  canRead = true,
  canPublish = false,
}) => {
  const { t, language } = useInternalLanguage();
  const [products, setProducts] = useState<AdminProductDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [uploadErrors, setUploadErrors] = useState<string[]>([]);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmSummary, setConfirmSummary] = useState<{ bound: number; failed: number } | null>(null);
  const [productSearch, setProductSearch] = useState('');
  const [selectedProductId, setSelectedProductId] = useState('');
  const previewUrls = useRef<string[]>([]);

  const loadProducts = useCallback(async () => {
    if (!canRead) return;
    setLoadError('');
    try {
      const items = await listAdminProductsV1();
      setProducts(items);
      setSelectedProductId(current => current || items[0]?.id || '');
    } catch (err) {
      setLoadError(describeUiError(err, language).message);
    } finally {
      setLoading(false);
    }
  }, [canRead, language]);

  useEffect(() => {
    void loadProducts();
  }, [loadProducts]);

  useEffect(
    () => () => {
      for (const url of previewUrls.current) {
        try {
          if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
            URL.revokeObjectURL(url);
          }
        } catch {
          /* ignore */
        }
      }
      previewUrls.current = [];
    },
    []
  );

  const productById = useMemo(() => {
    const map = new Map<string, AdminProductDto>();
    for (const product of products) map.set(product.id, product);
    return map;
  }, [products]);

  const filteredProducts = useMemo(() => {
    const needle = productSearch.trim().toLowerCase();
    if (!needle) return products;
    return products.filter(product =>
      `${product.productCode} ${product.title} ${product.titleEn} ${product.brandCode}`
        .toLowerCase()
        .includes(needle)
    );
  }, [productSearch, products]);

  const selectedProduct = selectedProductId ? productById.get(selectedProductId) : undefined;

  const handleRejected = (items: FileRejection[]) => {
    setUploadErrors(
      items.map(item => {
        const name = item.file?.name || t('file', '文件');
        if (item.reason === 'size') {
          return t(`${name}: larger than 4 MB per image.`, `${name}：超过单张 4 MB 上限。`);
        }
        if (item.reason === 'type') {
          return t(
            `${name}: only JPG, PNG and WebP are accepted (SVG/executables rejected).`,
            `${name}：仅接受 JPG/PNG/WebP（拒绝 SVG/可执行内容）。`
          );
        }
        if (item.reason === 'count') {
          return t(
            `${name}: over the limit of ${MAX_QUEUE_FILES} images per batch.`,
            `${name}：超过每批 ${MAX_QUEUE_FILES} 张上限。`
          );
        }
        return t(`${name}: the file is empty.`, `${name}：文件为空。`);
      })
    );
  };

  const addFiles = async (incoming: File[]) => {
    if (!canMediaWrite) {
      setUploadErrors([
        t(
          'Uploading and binding images requires the media.write permission.',
          '上传与绑定图片需要 media.write 权限。'
        ),
      ]);
      return;
    }
    setUploadErrors([]);
    setConfirmSummary(null);
    setNotice('');
    const room = Math.max(0, MAX_QUEUE_FILES - queue.length);
    const files = incoming.slice(0, room);
    if (incoming.length > room) {
      setUploadErrors([
        t(
          `Only ${room} more image(s) fit in this batch (limit ${MAX_QUEUE_FILES}).`,
          `本批次最多还能加入 ${room} 张图片（上限 ${MAX_QUEUE_FILES} 张）。`
        ),
      ]);
    }
    if (!files.length) return;
    const items: QueueItem[] = files.map((file, index) => {
      const previewUrl = safeObjectUrl(file);
      if (previewUrl) previewUrls.current.push(previewUrl);
      return {
        id: `${file.name}-${file.size}-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 6)}`,
        file,
        filename: file.name,
        previewUrl,
        match: null,
        matchLoading: true,
        matchError: '',
        targetProductId: '',
        targetSkuId: '',
        category: 'GALLERY',
        status: 'pending',
        error: '',
        selected: false,
      };
    });
    setQueue(current => [...current, ...items]);
    try {
      const { suggestions } = await matchProductImages(items.map(item => item.filename));
      const byName = new Map<string, ImageMatchSuggestion>();
      for (const suggestion of suggestions ?? []) {
        if (!byName.has(suggestion.filename)) byName.set(suggestion.filename, suggestion);
      }
      setQueue(current =>
        current.map(item => {
          if (!items.some(entry => entry.id === item.id)) return item;
          const suggestion = byName.get(item.filename);
          if (!suggestion) {
            return {
              ...item,
              matchLoading: false,
              match: {
                filename: item.filename,
                matchKind: 'NONE',
                suggestedProductId: null,
                suggestedSkuId: null,
                confidence: 'none',
                imageCategory: 'GALLERY',
                reason: 'unmatched',
              },
              selected: false,
            };
          }
          const product = suggestion.suggestedProductId
            ? products.find(entry => entry.id === suggestion.suggestedProductId)
            : undefined;
          const targetProductId = product ? product.id : '';
          const targetSkuId =
            product && suggestion.suggestedSkuId && product.skus.some(sku => sku.id === suggestion.suggestedSkuId)
              ? suggestion.suggestedSkuId
              : '';
          const category = suggestion.imageCategory ?? 'GALLERY';
          // Suggestions are only pre-filled into the form; binding happens only
          // after the operator explicitly confirms the selected rows.
          return {
            ...item,
            matchLoading: false,
            match: suggestion,
            targetProductId,
            targetSkuId,
            category,
            selected: !!targetProductId,
          };
        })
      );
    } catch (err) {
      const message = describeUiError(err, language).message;
      setQueue(current =>
        current.map(item =>
          items.some(entry => entry.id === item.id)
            ? {
                ...item,
                matchLoading: false,
                matchError: message,
                match: {
                  filename: item.filename,
                  matchKind: 'NONE',
                  suggestedProductId: null,
                  suggestedSkuId: null,
                  confidence: 'none',
                  imageCategory: 'GALLERY',
                  reason: 'unmatched',
                },
                selected: false,
              }
            : item
        )
      );
    }
  };

  const updateItem = (id: string, patch: Partial<QueueItem>) => {
    setQueue(current => current.map(item => (item.id === id ? { ...item, ...patch } : item)));
  };

  const removeItem = (id: string) => {
    setQueue(current => {
      const target = current.find(item => item.id === id);
      if (target?.previewUrl) {
        try {
          if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
            URL.revokeObjectURL(target.previewUrl);
          }
        } catch {
          /* ignore */
        }
      }
      return current.filter(item => item.id !== id);
    });
  };

  const selectableItems = queue.filter(item => item.status !== 'bound' && item.targetProductId);
  const selectedPending = queue.filter(
    item => item.selected && item.status !== 'bound' && !item.matchLoading
  );
  const allSelectableSelected =
    selectableItems.length > 0 && selectableItems.every(item => item.selected);

  const toggleSelectAll = () => {
    const next = !allSelectableSelected;
    setQueue(current =>
      current.map(item =>
        item.status === 'bound' || !item.targetProductId ? item : { ...item, selected: next }
      )
    );
  };

  const confirmBind = async () => {
    if (!canMediaWrite || confirmBusy) return;
    const items = queue.filter(
      item => item.selected && item.status !== 'bound' && !item.matchLoading
    );
    if (!items.length) return;
    const missingTarget = items.filter(item => !item.targetProductId);
    if (missingTarget.length) {
      setUploadErrors([
        t(
          `${missingTarget.length} selected file(s) have no target product. Choose a product or unselect them.`,
          `已选中有 ${missingTarget.length} 个文件未选择目标产品；请选择产品或取消勾选。`
        ),
      ]);
      return;
    }
    setConfirmBusy(true);
    setUploadErrors([]);
    setNotice('');
    setConfirmSummary(null);
    setQueue(current =>
      current.map(item =>
        items.some(entry => entry.id === item.id)
          ? { ...item, status: 'uploading', error: '' }
          : item
      )
    );
    const queueCopy = [...items];
    let bound = 0;
    let failed = 0;
    let firstProductId = '';
    const worker = async () => {
      while (queueCopy.length) {
        const item = queueCopy.shift();
        if (!item) break;
        try {
          const image = await uploadProductImageV1(item.targetProductId, item.file, {
            category: item.category,
            filename: item.filename,
            skuId: item.targetSkuId || undefined,
            source: 'FILE_NAME_MATCH',
          });
          bound += 1;
          if (!firstProductId) firstProductId = item.targetProductId;
          setQueue(current =>
            current.map(entry =>
              entry.id === item.id
                ? { ...entry, status: 'bound', boundImageId: image.id, selected: false, error: '' }
                : entry
            )
          );
        } catch (err) {
          failed += 1;
          const message = describeUiError(err, language).message;
          setQueue(current =>
            current.map(entry =>
              entry.id === item.id
                ? { ...entry, status: 'error', error: message, selected: true }
                : entry
            )
          );
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(UPLOAD_CONCURRENCY, items.length) }, () => worker())
    );
    setConfirmBusy(false);
    setConfirmSummary({ bound, failed });
    if (bound > 0) {
      setNotice(
        t(
          `${bound} image(s) bound and saved to the selected product(s).`,
          `已将 ${bound} 张图片绑定并保存到所选产品。`
        )
      );
      if (firstProductId) setSelectedProductId(firstProductId);
      await loadProducts();
    }
  };

  const gallerySaved = async (success: string) => {
    setNotice(success);
    await loadProducts();
  };

  if (!canRead && !canMediaWrite) {
    return (
      <div className="space-y-4" data-testid="image-workbench-view">
        <PageHeader
          title={t('Image workbench', '图片工作台')}
          description={t(
            'Drag, paste or select images, review filename-based suggestions, confirm bindings by hand, and manage primary/order/category/removal with history.',
            '拖拽/粘贴/多选上传图片，核对文件名匹配建议，人工确认后绑定，并管理主图/排序/分类/删除与历史。'
          )}
          testId="image-workbench-header"
        />
        <PermissionNotice
          required="media.write / catalog.read"
          title={t('No access to the image workbench', '无图片工作台访问权限')}
          message={t(
            'You need catalog.read to browse products and media.write to upload or bind images.',
            '查看产品需要 catalog.read；上传或绑定图片需要 media.write。'
          )}
          testId="image-workbench-permission"
        />
      </div>
    );
  }

  return (
    <div className="space-y-4" data-testid="image-workbench-view">
      <PageHeader
        title={t('Image workbench', '图片工作台')}
        eyebrow={t('Catalogue', '商品目录')}
        description={t(
          'Drag, paste or select images; filename matching only suggests a product/SKU — nothing is bound until you confirm. Then manage primary image, carousel order, angle/detail/scene/colour category, SKU binding, removal and history.',
          '拖拽/粘贴/多选上传图片；文件名只用于给出款号/SKU 建议，未经人工确认不会绑定。随后可设置主图、轮播顺序、角度/细节/场景/颜色分类、SKU 绑定、删除与查看历史。'
        )}
        meta={
          <>
            <StatusBadge
              tone={canMediaWrite ? 'success' : 'neutral'}
              label={
                canMediaWrite
                  ? t('media.write granted', '已授予 media.write')
                  : t('Read-only · media.write required', '只读 · 需要 media.write')
              }
              language={language}
            />
            {canPublish && (
              <StatusBadge
                tone="info"
                label={t('Publishing is done from the product workbench', '发布请在产品工作台执行')}
                language={language}
              />
            )}
            <span>
              {t(
                'JPG/PNG/WebP · ≤4 MB each · ≤20 per batch · SVG rejected',
                'JPG/PNG/WebP · 单张 ≤4 MB · 每批 ≤20 张 · 拒绝 SVG'
              )}
            </span>
          </>
        }
        testId="image-workbench-header"
      />

      {!canMediaWrite && (
        <PermissionNotice
          required="media.write"
          title={t('Image library is read-only', '图片库只读')}
          message={t(
            'Uploading, confirming bindings, setting primary images, reordering and removing require media.write. You can still browse products, images and history.',
            '上传、确认绑定、设置主图、排序与删除需要 media.write 权限；当前可浏览产品、图片与历史。'
          )}
          testId="image-workbench-permission"
        />
      )}

      {notice && (
        <div role="status" data-testid="image-workbench-notice">
          <InlineAlert tone="success">{notice}</InlineAlert>
        </div>
      )}

      <SectionCard
        title={t('1 · Upload queue and filename suggestions', '1 · 上传队列与文件名匹配建议')}
        description={t(
          'Drop images, paste a screenshot, or choose multiple files. Suggestions are pre-filled only when the filename matches a product/SKU code exactly or by clear prefix; ambiguous/unmatched files stay unassigned and must be chosen by hand. No image is uploaded or bound until you press “Confirm & bind selected”.',
          '可拖拽图片、粘贴截图或多选文件。仅当文件名精确匹配或明确前缀匹配款号/SKU 时才预填建议；歧义/未匹配文件保持未分配，需人工选择。只有点击“确认绑定所选”后才会真正上传并绑定。'
        )}
        testId="image-queue-card"
      >
        {canMediaWrite && (
          <FileDropZone
            label={t('Choose images', '选择图片')}
            dropLabel={t('Drag images here, or paste a screenshot', '拖拽图片到此处，或粘贴截图')}
            accept="image/jpeg,image/png,image/webp"
            multiple
            maxSizeBytes={MAX_IMAGE_BYTES}
            maxCount={MAX_QUEUE_FILES}
            pasteEnabled
            pasteHint={t('Ctrl/⌘+V paste image', 'Ctrl/⌘+V 粘贴图片')}
            helperText={t(
              'JPG / PNG / WebP only, up to 4 MB each and 20 images per batch. SVG and executable content are rejected. Match rules: exact SKU code → SKU; exact product code → product; SKU/product code + “-”/“_” prefix → prefix suggestion; ambiguous or unknown → manual selection.',
              '仅接受 JPG/PNG/WebP，单张不超过 4 MB，每批最多 20 张；拒绝 SVG 与可执行内容。匹配规则：精确 SKU 码→SKU；精确款号→产品；SKU/款号加“-”/“_”前缀→前缀建议；歧义或未知→人工选择。'
            )}
            busy={confirmBusy}
            disabled={!canMediaWrite}
            onFiles={files => void addFiles(files)}
            onRejected={handleRejected}
            testId="image-queue-dropzone"
            inputTestId="image-queue-input"
          />
        )}
        {uploadErrors.length > 0 && (
          <div role="alert" className="mt-2" data-testid="image-queue-errors">
            <InlineAlert tone="danger" title={t('Some files need attention', '部分文件需要处理')}>
              <ul className="list-disc space-y-0.5 pl-4">
                {uploadErrors.map((message, index) => (
                  <li key={index}>{message}</li>
                ))}
              </ul>
            </InlineAlert>
          </div>
        )}

        {queue.length === 0 ? (
          <div className="mt-3">
            <EmptyState
              compact
              icon={<Images className="h-4 w-4" />}
              title={t('No images in the queue', '队列中暂无图片')}
              description={t(
                'Add images above. You will review the suggested product/SKU binding and confirm it before anything is uploaded.',
                '请在上方添加图片。上传前会先展示建议的款号/SKU 绑定，并由你人工确认。'
              )}
              testId="image-queue-empty"
            />
          </div>
        ) : (
          <>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={toggleSelectAll}
                disabled={!selectableItems.length || confirmBusy}
                data-testid="image-queue-select-all"
                className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-3 text-[11px] font-bold disabled:opacity-50"
              >
                {allSelectableSelected
                  ? t('Unselect all', '取消全选')
                  : t('Select all with a target', '全选已选目标')}
              </button>
              <button
                type="button"
                onClick={() => void confirmBind()}
                disabled={!canMediaWrite || confirmBusy || !selectedPending.length}
                data-testid="image-queue-confirm"
                className="fo-btn-primary inline-flex min-h-[40px] items-center gap-1.5 rounded-[10px] px-4 text-xs font-bold disabled:opacity-50"
              >
                {confirmBusy ? (
                  <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                )}
                {confirmBusy
                  ? t('Binding…', '绑定中…')
                  : t(
                      `Confirm & bind selected (${selectedPending.length})`,
                      `确认绑定所选（${selectedPending.length} 张）`
                    )}
              </button>
              <span className="text-[10px] text-slate-500" data-testid="image-queue-pending">
                {t(
                  `${queue.filter(item => item.status === 'pending').length} waiting · ${queue.filter(item => item.status === 'bound').length} bound · ${queue.filter(item => item.status === 'error').length} failed`,
                  `待确认 ${queue.filter(item => item.status === 'pending').length} · 已绑定 ${queue.filter(item => item.status === 'bound').length} · 失败 ${queue.filter(item => item.status === 'error').length}`
                )}
              </span>
              <button
                type="button"
                onClick={() => {
                  setQueue(current => current.filter(item => item.status !== 'bound'));
                }}
                disabled={confirmBusy || !queue.some(item => item.status === 'bound')}
                data-testid="image-queue-clear-bound"
                className="ml-auto min-h-[36px] rounded-lg border border-slate-300 bg-white px-3 text-[11px] font-semibold disabled:opacity-50"
              >
                {t('Clear bound rows', '清除已绑定行')}
              </button>
            </div>

            {confirmSummary && (
              <div className="mt-2" data-testid="image-queue-result">
                <InlineAlert tone={confirmSummary.failed ? 'warning' : 'success'}>
                  {confirmSummary.failed
                    ? t(
                        `${confirmSummary.bound} image(s) bound; ${confirmSummary.failed} failed. Review the failed rows and retry.`,
                        `已绑定 ${confirmSummary.bound} 张，失败 ${confirmSummary.failed} 张；请检查失败行后重试。`
                      )
                    : t(
                        `${confirmSummary.bound} image(s) bound successfully.`,
                        `已成功绑定 ${confirmSummary.bound} 张图片。`
                      )}
                </InlineAlert>
              </div>
            )}

            <ul className="mt-3 space-y-2" data-testid="image-queue-list">
              {queue.map(item => {
                const match = item.match;
                const matchTone =
                  match?.matchKind === 'SKU_CODE' || match?.matchKind === 'PRODUCT_CODE'
                    ? 'success'
                    : match?.reason === 'ambiguous'
                      ? 'warning'
                      : 'neutral';
                const matchLabel = item.matchLoading
                  ? t('Matching filename…', '正在匹配文件名…')
                  : match?.matchKind === 'SKU_CODE'
                    ? t('Exact/prefix SKU suggestion', 'SKU 匹配建议')
                    : match?.matchKind === 'PRODUCT_CODE'
                      ? t('Exact/prefix product suggestion', '款号匹配建议')
                      : match?.reason === 'ambiguous'
                        ? t('Ambiguous — choose manually', '存在歧义 — 请人工选择')
                        : t('No match — choose manually', '未匹配 — 请人工选择');
                const selectedProduct = item.targetProductId
                  ? productById.get(item.targetProductId)
                  : undefined;
                const targetSku = item.targetSkuId
                  ? selectedProduct?.skus.find(sku => sku.id === item.targetSkuId)
                  : undefined;
                return (
                  <li
                    key={item.id}
                    data-testid="image-queue-item"
                    data-filename={item.filename}
                    className={`rounded-xl border p-2.5 text-[11px] ${
                      item.status === 'error'
                        ? 'border-rose-200 bg-rose-50/60'
                        : item.status === 'bound'
                          ? 'border-emerald-200 bg-emerald-50/40'
                          : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div className="flex flex-wrap items-start gap-2">
                      <div className="h-16 w-16 shrink-0 overflow-hidden rounded-lg bg-[#f3f3f1]">
                        {item.previewUrl ? (
                          <img src={item.previewUrl} alt="" className="h-full w-full object-cover" />
                        ) : (
                          <div className="grid h-full w-full place-items-center text-slate-400">
                            <ImagePlus className="h-4 w-4" aria-hidden="true" />
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <label className="inline-flex items-center gap-1.5 font-mono text-[11px] font-bold">
                            <input
                              type="checkbox"
                              checked={item.selected}
                              disabled={
                                !canMediaWrite ||
                                item.status === 'bound' ||
                                item.status === 'uploading' ||
                                !item.targetProductId
                              }
                              onChange={event => updateItem(item.id, { selected: event.target.checked })}
                              aria-label={t(
                                `Select ${item.filename} for binding`,
                                `勾选 ${item.filename} 以确认绑定`
                              )}
                              data-testid={`image-queue-select-${item.filename}`}
                            />
                            {item.filename}
                          </label>
                          <StatusBadge
                            tone={matchTone}
                            label={matchLabel}
                            language={language}
                            testId={`image-queue-match-${item.filename}`}
                          />
                          {item.status === 'bound' && (
                            <StatusBadge
                              kind="imageAction"
                              value="BOUND"
                              language={language}
                              testId={`image-queue-status-${item.filename}`}
                            />
                          )}
                          {item.status === 'uploading' && (
                            <StatusBadge
                              tone="info"
                              label={t('Binding…', '绑定中…')}
                              language={language}
                              testId={`image-queue-status-${item.filename}`}
                            />
                          )}
                          {item.status === 'error' && (
                            <StatusBadge
                              tone="danger"
                              label={t('Failed', '失败')}
                              language={language}
                              testId={`image-queue-status-${item.filename}`}
                            />
                          )}
                          <button
                            type="button"
                            onClick={() => removeItem(item.id)}
                            disabled={item.status === 'uploading' || confirmBusy}
                            aria-label={t(`Remove ${item.filename}`, `移除 ${item.filename}`)}
                            data-testid={`image-queue-remove-${item.filename}`}
                            className="ml-auto grid h-8 w-8 place-items-center rounded-lg border border-slate-300 bg-white disabled:opacity-40"
                          >
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                        {match && (match.suggestedProductCode || match.suggestedSkuCode) && (
                          <div className="text-[10px] text-slate-500">
                            {t('Suggestion', '建议')}:{' '}
                            <code className="font-mono">{match.suggestedProductCode ?? '—'}</code>
                            {match.suggestedSkuCode ? (
                              <>
                                {' / '}
                                <code className="font-mono">{match.suggestedSkuCode}</code>
                              </>
                            ) : null}
                            {match.confidence ? ` · ${match.confidence}` : ''}
                            {match.reason === 'ambiguous' ? ` · ${t('ambiguous', '存在歧义')}` : ''}
                          </div>
                        )}
                        {item.matchError && (
                          <div className="text-[10px] text-amber-800">
                            {t('Filename matching failed', '文件名匹配失败')}: {item.matchError}
                          </div>
                        )}
                        {item.status !== 'bound' && (
                          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                            <label className="text-[10px] font-bold text-slate-600">
                              {t('Target product', '目标产品')} *
                              <select
                                value={item.targetProductId}
                                disabled={!canMediaWrite || item.status === 'uploading'}
                                onChange={event => {
                                  updateItem(item.id, {
                                    targetProductId: event.target.value,
                                    targetSkuId: '',
                                    selected: !!event.target.value,
                                  });
                                }}
                                className="fo-input mt-0.5 h-9 text-[11px]"
                                data-testid={`image-queue-product-${item.filename}`}
                              >
                                <option value="">
                                  {t('Choose a product…', '请选择产品…')}
                                </option>
                                {products.map(product => (
                                  <option key={product.id} value={product.id}>
                                    {product.productCode} · {product.titleEn}
                                  </option>
                                ))}
                              </select>
                              {match?.suggestedProductCode &&
                                !products.some(product => product.id === match.suggestedProductId) && (
                                  <span className="mt-0.5 block text-[9px] text-amber-800">
                                    {t(
                                      `Suggested ${match.suggestedProductCode} is not in the loaded list.`,
                                      `建议的 ${match.suggestedProductCode} 不在已加载产品中。`
                                    )}
                                  </span>
                                )}
                            </label>
                            <label className="text-[10px] font-bold text-slate-600">
                              {t('Bind to SKU (optional)', '绑定到 SKU（可选）')}
                              <select
                                value={item.targetSkuId}
                                disabled={!canMediaWrite || !selectedProduct || item.status === 'uploading'}
                                onChange={event =>
                                  updateItem(item.id, { targetSkuId: event.target.value })
                                }
                                className="fo-input mt-0.5 h-9 text-[11px]"
                                data-testid={`image-queue-sku-${item.filename}`}
                              >
                                <option value="">
                                  {t('Upload only — do not bind SKU', '仅上传，不绑定 SKU')}
                                </option>
                                {(selectedProduct?.skus ?? []).map(sku => (
                                  <option key={sku.id} value={sku.id}>
                                    {sku.skuCode} · {sku.colorNameEn}
                                    {sku.sellableStatus === 'active' ? '' : ` (${t('discontinued', '停用')})`}
                                  </option>
                                ))}
                              </select>
                              {targetSku && (
                                <span className="mt-0.5 block text-[9px] text-emerald-800">
                                  {t('Will bind to', '将绑定到')} {targetSku.skuCode}
                                </span>
                              )}
                            </label>
                            <label className="text-[10px] font-bold text-slate-600">
                              {t('Category', '分类')}
                              <select
                                value={item.category}
                                disabled={!canMediaWrite || item.status === 'uploading'}
                                onChange={event =>
                                  updateItem(item.id, { category: event.target.value as ImageCategory })
                                }
                                className="fo-input mt-0.5 h-9 text-[11px]"
                                data-testid={`image-queue-category-${item.filename}`}
                              >
                                {IMAGE_CATEGORIES.map(category => (
                                  <option key={category} value={category}>
                                    {language === 'zh'
                                      ? CATEGORY_LABELS[category].zh
                                      : CATEGORY_LABELS[category].en}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <div className="flex items-end">
                              <span className="text-[10px] text-slate-500">
                                {t(
                                  'Binding is written only after you confirm the selected rows.',
                                  '仅当你确认所选行后才会写入绑定。'
                                )}
                              </span>
                            </div>
                          </div>
                        )}
                        {item.status === 'bound' && (
                          <div className="flex flex-wrap items-center gap-2 text-[10px] text-emerald-900">
                            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                            {t('Bound', '已绑定')} · {selectedProduct?.productCode ?? item.targetProductId}
                            {targetSku ? ` / ${targetSku.skuCode}` : ''}
                          </div>
                        )}
                        {item.status === 'error' && (
                          <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-2 py-1.5 text-[10px] font-semibold text-rose-800">
                            {item.error}
                          </div>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </SectionCard>

      <SectionCard
        title={t('2 · Product image library', '2 · 产品图片库')}
        description={t(
          'Pick a product to set the primary image, reorder the carousel, change categories, bind/unbind SKUs, remove images (soft delete with history) and review publish readiness signals.',
          '选择产品后可设置主图、调整轮播顺序、修改分类、绑定/解绑 SKU、删除图片（软删除并保留历史）并查看发布就绪提示。'
        )}
        testId="image-library-card"
      >
        {loadError ? (
          <ErrorState
            message={loadError}
            onRetry={() => {
              setLoading(true);
              void loadProducts();
            }}
            retryLabel={t('Retry', '重试')}
            testId="image-library-error"
          />
        ) : (
          <>
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="text-[11px] font-bold text-slate-700">
                {t('Search products', '搜索产品')}
                <input
                  value={productSearch}
                  onChange={event => setProductSearch(event.target.value)}
                  placeholder={t('Product code, name or brand', '款号、名称或品牌')}
                  className="fo-input mt-1"
                  data-testid="image-library-search"
                />
              </label>
              <label className="text-[11px] font-bold text-slate-700">
                {t('Product', '产品')}
                <select
                  value={selectedProductId}
                  onChange={event => setSelectedProductId(event.target.value)}
                  className="fo-input mt-1"
                  data-testid="image-library-product"
                >
                  <option value="">
                    {t('Choose a product…', '请选择产品…')}
                  </option>
                  {filteredProducts.map(product => (
                    <option key={product.id} value={product.id}>
                      {product.productCode} · {product.titleEn} ({product.images.length}{' '}
                      {t('images', '张图')})
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {loading ? (
              <LoadingState label={t('Loading products…', '正在加载产品…')} />
            ) : selectedProduct ? (
              <div className="mt-3">
                <ProductImageManager
                  product={selectedProduct}
                  canMediaWrite={canMediaWrite}
                  onSaved={gallerySaved}
                />
              </div>
            ) : (
              <div className="mt-3">
                <EmptyState
                  compact
                  icon={<Images className="h-4 w-4" />}
                  title={
                    products.length
                      ? t('Choose a product to manage its images', '请选择产品以管理图片')
                      : t('No products yet', '暂无产品')
                  }
                  description={
                    products.length
                      ? t(
                          'Pick a product above to view and manage its image library.',
                          '请在上方选择一个产品查看并管理图片库。'
                        )
                      : t(
                          'Create a draft product in the product workbench first.',
                          '请先在产品工作台创建草稿产品。'
                        )
                  }
                  testId="image-library-empty"
                />
              </div>
            )}
          </>
        )}
      </SectionCard>
    </div>
  );
};
