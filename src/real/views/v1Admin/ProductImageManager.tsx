import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  History,
  ImagePlus,
  LoaderCircle,
  Star,
  Trash2,
} from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import type {
  AdminProductDto,
  AdminProductImageDto,
  ImageCategory,
  ImageHistoryEvent,
} from '../../typesV1Admin';
import { IMAGE_CATEGORIES } from '../../typesV1Admin';
import {
  listProductImageHistory,
  removeProductImageV1,
  reorderProductImages,
  setPrimaryProductImage,
  updateProductImageMeta,
  updateSkuV1,
  uploadProductImageV1,
} from '../../api/v1Admin';
import { describeUiError } from '../../components/v1/errors';
import {
  ConfirmDialog,
  EmptyState,
  FileDropZone,
  HistoryTimeline,
  InlineAlert,
  ModalShell,
  StatusBadge,
  type AuditTimelineItem,
  type FileRejection,
} from '../../components/v1';

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_FILES_PER_BATCH = 20;
const UPLOAD_CONCURRENCY = 3;

const CATEGORY_LABELS: Record<ImageCategory, { en: string; zh: string }> = {
  GALLERY: { en: 'Gallery', zh: '图库/轮播' },
  ANGLE: { en: 'Angle', zh: '角度' },
  DETAIL: { en: 'Detail', zh: '细节' },
  SCENE: { en: 'Scene', zh: '场景' },
  COLOR: { en: 'Colour', zh: '颜色' },
};

export interface ProductImageManagerProps {
  product: AdminProductDto;
  /** media.write: upload, bind, primary, reorder, metadata, delete. */
  canMediaWrite: boolean;
  /** Refresh parent after a change; resolves once the product list is reloaded. */
  onSaved: (success: string) => Promise<void>;
  onOpenWorkbench?: () => void;
}

function imageLabel(image: AdminProductImageDto, index: number, language: 'en' | 'zh'): string {
  return image.originalFilename || (language === 'zh' ? `图片 ${index + 1}` : `Image ${index + 1}`);
}

/**
 * P03/P04 image manager inside the product workbench: multi-file upload with
 * drag/drop/paste, explicit category + optional SKU binding (human-chosen),
 * primary/reorder/metadata/remove, and image history. Binding is never
 * automatic: every upload carries the operator's explicit category/SKU choice.
 */
export const ProductImageManager: React.FC<ProductImageManagerProps> = ({
  product,
  canMediaWrite,
  onSaved,
  onOpenWorkbench,
}) => {
  const { t, language } = useInternalLanguage();
  const [category, setCategory] = useState<ImageCategory>('GALLERY');
  const [bindSkuCode, setBindSkuCode] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadErrors, setUploadErrors] = useState<string[]>([]);
  const [rejections, setRejections] = useState<string[]>([]);
  const [actionError, setActionError] = useState('');
  const [busyImageId, setBusyImageId] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<AdminProductImageDto | null>(null);
  const [removeError, setRemoveError] = useState('');
  const [removing, setRemoving] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyEvents, setHistoryEvents] = useState<ImageHistoryEvent[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');

  const imageById = useMemo(() => {
    const map = new Map<string, AdminProductImageDto>();
    for (const image of product.images) map.set(image.id, image);
    return map;
  }, [product.images]);

  const skusByImage = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const sku of product.skus) {
      if (!sku.imageId) continue;
      const list = map.get(sku.imageId) ?? [];
      list.push(sku.id);
      map.set(sku.imageId, list);
    }
    return map;
  }, [product.skus]);

  const handleRejections = (items: FileRejection[]) => {
    setRejections(
      items.map(item => {
        const name = item.file?.name || t('file', '文件');
        if (item.reason === 'size') {
          return t(
            `${name}: larger than 4 MB (limit per image).`,
            `${name}：超过 4 MB 单张上限。`
          );
        }
        if (item.reason === 'type') {
          return t(
            `${name}: only JPG, PNG and WebP images are accepted (SVG and executables are rejected).`,
            `${name}：仅接受 JPG/PNG/WebP 图片（拒绝 SVG 与可执行内容）。`
          );
        }
        if (item.reason === 'count') {
          return t(
            `${name}: over the limit of ${MAX_FILES_PER_BATCH} images per batch.`,
            `${name}：超过每批 ${MAX_FILES_PER_BATCH} 张上限。`
          );
        }
        return t(`${name}: the file is empty.`, `${name}：文件为空。`);
      })
    );
  };

  const handleFiles = async (files: File[]) => {
    if (!canMediaWrite) {
      setUploadErrors([
        t(
          'Uploading images requires the media.write permission.',
          '上传图片需要 media.write 权限。'
        ),
      ]);
      return;
    }
    setRejections([]);
    setUploadErrors([]);
    setActionError('');
    setUploading(true);
    const queue = [...files];
    const errors: string[] = [];
    let uploaded = 0;
    const worker = async () => {
      while (queue.length) {
        const file = queue.shift();
        if (!file) break;
        try {
          await uploadProductImageV1(product.id, file, {
            category,
            filename: file.name,
            skuCode: bindSkuCode || undefined,
            source: 'UPLOAD',
          });
          uploaded += 1;
        } catch (err) {
          errors.push(`${file.name}: ${describeUiError(err, language).message}`);
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(UPLOAD_CONCURRENCY, files.length) }, () => worker())
    );
    setUploading(false);
    if (errors.length) setUploadErrors(errors);
    if (uploaded > 0) {
      await onSaved(
        bindSkuCode
          ? t(
              `${uploaded} image(s) uploaded and bound to ${bindSkuCode}.`,
              `已上传 ${uploaded} 张图片并绑定到 ${bindSkuCode}。`
            )
          : t(`${uploaded} image(s) uploaded.`, `已上传 ${uploaded} 张图片。`)
      );
    }
  };

  const runImageAction = async (
    imageId: string,
    action: () => Promise<unknown>,
    success: string
  ) => {
    if (!canMediaWrite || busyImageId) return;
    setActionError('');
    setBusyImageId(imageId);
    try {
      await action();
      await onSaved(success);
    } catch (err) {
      setActionError(describeUiError(err, language).message);
    } finally {
      setBusyImageId(null);
    }
  };

  const moveImage = async (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= product.images.length) return;
    const ids = product.images.map(image => image.id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    await runImageAction(
      product.images[index].id,
      () => reorderProductImages(product.id, ids),
      t('Image order saved.', '图片排序已保存。')
    );
  };

  const changeBinding = async (image: AdminProductImageDto, nextSkuId: string) => {
    if (!canMediaWrite || busyImageId) return;
    setActionError('');
    setBusyImageId(image.id);
    try {
      const current = skusByImage.get(image.id) ?? [];
      for (const skuId of current) {
        if (skuId === nextSkuId) continue;
        await updateSkuV1(skuId, { imageId: null });
      }
      if (nextSkuId && !current.includes(nextSkuId)) {
        await updateSkuV1(nextSkuId, { imageId: image.id });
      }
      await onSaved(
        nextSkuId
          ? t('Image binding updated.', '图片绑定已更新。')
          : t('Image unbound from SKU.', '已解除 SKU 图片绑定。')
      );
    } catch (err) {
      setActionError(describeUiError(err, language).message);
    } finally {
      setBusyImageId(null);
    }
  };

  const changeCategory = async (image: AdminProductImageDto, next: ImageCategory) => {
    if (next === image.category) return;
    await runImageAction(
      image.id,
      () => updateProductImageMeta(product.id, image.id, { category: next }),
      t('Image category updated.', '图片分类已更新。')
    );
  };

  const confirmRemove = async () => {
    if (!removeTarget || removing) return;
    setRemoveError('');
    setRemoving(true);
    try {
      await removeProductImageV1(product.id, removeTarget.id);
      setRemoveTarget(null);
      await onSaved(t('Image removed; history and old references are kept.', '图片已移除；历史与旧引用保留。'));
    } catch (err) {
      setRemoveError(describeUiError(err, language).message);
    } finally {
      setRemoving(false);
    }
  };

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    setHistoryError('');
    try {
      const page = await listProductImageHistory(product.id, { limit: 100 });
      setHistoryEvents(page.events ?? []);
    } catch (err) {
      setHistoryError(describeUiError(err, language).message);
    } finally {
      setHistoryLoading(false);
    }
  }, [language, product.id]);

  useEffect(() => {
    if (historyOpen) void loadHistory();
  }, [historyOpen, loadHistory]);

  const historyItems = useMemo<AuditTimelineItem[]>(
    () =>
      historyEvents.map(event => {
        const image = imageById.get(event.imageId);
        return {
          id: event.id,
          at: event.createdAt,
          actorLabel:
            event.actorType === 'system'
              ? language === 'zh'
                ? '系统'
                : 'System'
              : event.actorLabel,
          system: event.actorType === 'system',
          action: StatusLabel(event.action, language),
          summary: (
            <div className="space-y-0.5">
              <div className="break-all font-mono text-[10px]">{event.imageId}</div>
              {image?.originalFilename && (
                <div className="text-[10px] text-[var(--muted)]">{image.originalFilename}</div>
              )}
              <div className="break-all text-[10px] text-[var(--muted)]">
                {event.before ? JSON.stringify(event.before) : '—'} →{' '}
                {event.after ? JSON.stringify(event.after) : '—'}
              </div>
            </div>
          ),
          sourceLabel: <StatusBadge kind="imageAction" value={event.action} language={language} />,
          rawType: `${event.action} · ${event.imageId}`,
        };
      }),
    [historyEvents, imageById, language]
  );

  const activeSkus = product.skus;
  const boundSkus = activeSkus.filter(sku => sku.imageId);
  const unboundActive = activeSkus.filter(sku => sku.sellableStatus === 'active' && !sku.imageId);

  return (
    <section
      data-testid="product-image-manager"
      aria-labelledby={`images-title-${product.id}`}
      className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-4"
    >
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <ImagePlus className="h-4 w-4 text-[var(--orange-deep)]" aria-hidden="true" />
        <h3 id={`images-title-${product.id}`} className="text-xs font-extrabold text-slate-800">
          {t('Images', '图片')} <span className="font-normal text-slate-400">({product.images.length})</span>
        </h3>
        {product.images.some(image => image.isPrimary) ? (
          <StatusBadge
            tone="success"
            label={t('Primary image set', '已设置主图')}
            language={language}
            testId="image-primary-state"
          />
        ) : (
          <StatusBadge
            tone="warning"
            label={t('No primary image', '尚未设置主图')}
            language={language}
            testId="image-primary-state"
          />
        )}
        {unboundActive.length > 0 && (
          <StatusBadge
            tone="warning"
            label={t(
              `${unboundActive.length} active SKU(s) without image`,
              `${unboundActive.length} 个启用 SKU 未绑定图片`
            )}
            language={language}
            testId="image-unbound-skus"
          />
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setHistoryOpen(true)}
            data-testid="image-history-open"
            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 text-[11px] font-semibold"
          >
            <History className="h-3.5 w-3.5" aria-hidden="true" />
            {t('Image history', '图片历史')}
          </button>
          {onOpenWorkbench && (
            <button
              type="button"
              onClick={onOpenWorkbench}
              data-testid="image-open-workbench"
              className="min-h-[34px] rounded-lg border border-slate-300 bg-white px-2.5 text-[11px] font-semibold"
            >
              {t('Open image workbench', '打开图片工作台')}
            </button>
          )}
        </div>
      </div>

      {!canMediaWrite && (
        <div className="mb-3">
          <InlineAlert tone="info" testId="image-readonly-note">
            {t(
              'Read-only images. Uploading, binding, reordering and removing require media.write.',
              '图片只读。上传、绑定、排序与删除需要 media.write 权限。'
            )}
          </InlineAlert>
        </div>
      )}

      {canMediaWrite && (
        <div className="mb-3 space-y-2">
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="text-[11px] font-bold text-slate-700">
              {t('Upload category', '上传分类')}
              <select
                value={category}
                onChange={event => setCategory(event.target.value as ImageCategory)}
                className="fo-input mt-1"
                data-testid="image-upload-category"
                disabled={uploading}
              >
                {IMAGE_CATEGORIES.map(item => (
                  <option key={item} value={item}>
                    {language === 'zh' ? CATEGORY_LABELS[item].zh : CATEGORY_LABELS[item].en}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-[11px] font-bold text-slate-700">
              {t('Bind to SKU (optional, explicit)', '绑定到 SKU（可选，显式确认）')}
              <select
                value={bindSkuCode}
                onChange={event => setBindSkuCode(event.target.value)}
                className="fo-input mt-1"
                data-testid="image-upload-sku"
                disabled={uploading}
              >
                <option value="">{t('Upload only — do not bind', '仅上传，不绑定')}</option>
                {activeSkus.map(sku => (
                  <option key={sku.id} value={sku.skuCode}>
                    {sku.skuCode} · {sku.colorNameEn}
                    {sku.sellableStatus === 'active' ? '' : ` (${t('discontinued', '停用')})`}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <FileDropZone
            label={uploading ? t('Uploading…', '上传中…') : t('Upload images', '上传图片')}
            dropLabel={t('Drag images here, or paste a screenshot', '拖拽图片到此处，或粘贴截图')}
            accept="image/jpeg,image/png,image/webp"
            multiple
            maxSizeBytes={MAX_IMAGE_BYTES}
            maxCount={MAX_FILES_PER_BATCH}
            pasteEnabled
            pasteHint={t('Ctrl/⌘+V paste image', 'Ctrl/⌘+V 粘贴图片')}
            helperText={t(
              'JPG / PNG / WebP only, up to 4 MB per image and 20 images per batch. SVG and executable content are rejected. Uploads stay unbound unless you choose an explicit SKU; set the primary image and reorder below.',
              '仅接受 JPG/PNG/WebP，单张不超过 4 MB，每批最多 20 张；拒绝 SVG 与可执行内容。未选择 SKU 时只上传不绑定；主图与排序可在下方设置。'
            )}
            busy={uploading}
            disabled={!canMediaWrite}
            onFiles={files => void handleFiles(files)}
            onRejected={handleRejections}
            testId="image-upload-zone"
            inputTestId="image-upload"
          />
          {rejections.length > 0 && (
            <div role="alert" data-testid="image-rejections">
              <InlineAlert tone="danger" title={t('Some files were not accepted', '部分文件未被接受')}>
                <ul className="list-disc space-y-0.5 pl-4">
                  {rejections.map((message, index) => (
                    <li key={index}>{message}</li>
                  ))}
                </ul>
              </InlineAlert>
            </div>
          )}
          {uploadErrors.length > 0 && (
            <div role="alert" data-testid="image-upload-errors">
              <InlineAlert tone="danger" title={t('Upload failed for some files', '部分文件上传失败')}>
                <ul className="list-disc space-y-0.5 pl-4">
                  {uploadErrors.map((message, index) => (
                    <li key={index}>{message}</li>
                  ))}
                </ul>
              </InlineAlert>
            </div>
          )}
        </div>
      )}

      {actionError && (
        <div role="alert" className="mb-2">
          <InlineAlert tone="danger">{actionError}</InlineAlert>
        </div>
      )}

      {!product.images.length ? (
        <EmptyState
          compact
          icon={<ImagePlus className="h-4 w-4" />}
          title={t('No images yet', '尚无图片')}
          description={t(
            'Publishing requires a primary image and a bound image for every active SKU.',
            '发布需要主图，且每个启用中的 SKU 都需绑定图片。'
          )}
          testId="image-empty"
        />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" data-testid="image-grid">
          {product.images.map((image, index) => {
            const boundIds = skusByImage.get(image.id) ?? [];
            const boundSkuId = boundIds.length === 1 ? boundIds[0] : '';
            const busy = busyImageId === image.id;
            return (
              <li
                key={image.id}
                data-testid="image-card"
                data-image-id={image.id}
                className="overflow-hidden rounded-xl border border-slate-200 bg-white"
              >
                <div className="relative aspect-square bg-[#f3f3f1]">
                  <img src={image.url} alt="" className="h-full w-full object-cover" loading="lazy" />
                  {image.isPrimary && (
                    <span className="absolute left-1.5 top-1.5 rounded bg-[var(--orange)] px-1.5 py-0.5 text-[9px] font-extrabold text-[var(--ink)]">
                      PRIMARY
                    </span>
                  )}
                  <span className="absolute right-1.5 top-1.5 rounded bg-white/90 px-1.5 py-0.5 text-[9px] font-bold text-slate-700">
                    {CATEGORY_LABELS[image.category ?? 'GALLERY'][language === 'zh' ? 'zh' : 'en']}
                  </span>
                  {busy && (
                    <div className="absolute inset-0 grid place-items-center bg-white/60" aria-hidden="true">
                      <LoaderCircle className="h-5 w-5 animate-spin text-slate-600" />
                    </div>
                  )}
                </div>
                <div className="space-y-1.5 p-2">
                  <div className="truncate text-[10px] font-semibold text-slate-700" title={imageLabel(image, index, language)}>
                    {imageLabel(image, index, language)}
                  </div>
                  <div className="flex flex-wrap items-center gap-1 text-[10px] text-slate-500">
                    {image.widthPx && image.heightPx ? (
                      <span>{image.widthPx}×{image.heightPx}</span>
                    ) : null}
                    <span>{(image.byteSize / 1024).toFixed(0)} KB</span>
                    {boundIds.length > 0 ? (
                      <span className="font-bold text-emerald-700">
                        {boundIds
                          .map(id => product.skus.find(sku => sku.id === id)?.skuCode ?? id)
                          .join(', ')}
                      </span>
                    ) : (
                      <span className="font-bold text-amber-800">{t('Not bound to a SKU', '未绑定 SKU')}</span>
                    )}
                  </div>
                  {canMediaWrite && (
                    <>
                      <div className="grid grid-cols-2 gap-1.5">
                        <label className="text-[10px] font-bold text-slate-600">
                          {t('Category', '分类')}
                          <select
                            value={image.category ?? 'GALLERY'}
                            onChange={event => void changeCategory(image, event.target.value as ImageCategory)}
                            disabled={busy}
                            className="mt-0.5 h-8 w-full rounded-lg border border-slate-300 bg-white px-1 text-[10px]"
                            aria-label={t(`Category for image ${index + 1}`, `图片 ${index + 1} 的分类`)}
                            data-testid={`image-category-${image.id}`}
                          >
                            {IMAGE_CATEGORIES.map(item => (
                              <option key={item} value={item}>
                                {language === 'zh' ? CATEGORY_LABELS[item].zh : CATEGORY_LABELS[item].en}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="text-[10px] font-bold text-slate-600">
                          {t('Bind to SKU', '绑定 SKU')}
                          <select
                            value={boundSkuId}
                            onChange={event => void changeBinding(image, event.target.value)}
                            disabled={busy}
                            className="mt-0.5 h-8 w-full rounded-lg border border-slate-300 bg-white px-1 text-[10px]"
                            aria-label={t(`Bind image ${index + 1} to SKU`, `将图片 ${index + 1} 绑定到 SKU`)}
                            data-testid={`image-bind-${image.id}`}
                          >
                            <option value="">{t('Not bound', '不绑定')}</option>
                            {activeSkus.map(sku => (
                              <option key={sku.id} value={sku.id}>
                                {sku.skuCode} · {sku.colorNameEn}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        <button
                          type="button"
                          title="Set primary"
                          aria-label={t(`Set image ${index + 1} as primary`, `将图片 ${index + 1} 设为主图`)}
                          disabled={busy || image.isPrimary}
                          onClick={() =>
                            void runImageAction(
                              image.id,
                              () => setPrimaryProductImage(product.id, image.id),
                              t('Primary image set.', '主图已设置。')
                            )
                          }
                          data-testid={`image-primary-${image.id}`}
                          className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 text-[10px] font-semibold disabled:opacity-40"
                        >
                          <Star className="h-3 w-3" aria-hidden="true" />
                          {t('Primary', '主图')}
                        </button>
                        <button
                          type="button"
                          title="Move up"
                          aria-label={t(`Move image ${index + 1} up`, `上移图片 ${index + 1}`)}
                          disabled={busy || index === 0}
                          onClick={() => void moveImage(index, -1)}
                          className="inline-flex min-h-[32px] items-center rounded-lg border border-slate-300 bg-white px-2 text-[10px] font-semibold disabled:opacity-40"
                        >
                          <ArrowUp className="h-3 w-3" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          title="Move down"
                          aria-label={t(`Move image ${index + 1} down`, `下移图片 ${index + 1}`)}
                          disabled={busy || index === product.images.length - 1}
                          onClick={() => void moveImage(index, 1)}
                          className="inline-flex min-h-[32px] items-center rounded-lg border border-slate-300 bg-white px-2 text-[10px] font-semibold disabled:opacity-40"
                        >
                          <ArrowDown className="h-3 w-3" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          title="Remove"
                          aria-label={t(`Remove image ${index + 1}`, `删除图片 ${index + 1}`)}
                          disabled={busy}
                          onClick={() => {
                            setRemoveError('');
                            setRemoveTarget(image);
                          }}
                          data-testid={`image-remove-${image.id}`}
                          className="ml-auto inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-rose-200 bg-white px-2 text-[10px] font-semibold text-rose-700 disabled:opacity-40"
                        >
                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                          {t('Remove', '删除')}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {boundSkus.length > 0 && (
        <p className="mt-2 text-[10px] text-[var(--muted)]">
          {t(
            'Changing the primary image or removing the last primary/colour image may break publish readiness. Publish re-checks the server-side rules.',
            '更换主图或删除最后的主图/颜色图可能导致发布条件不满足；发布时服务端会再次校验。'
          )}
        </p>
      )}

      <ConfirmDialog
        open={!!removeTarget}
        title={t('Remove this image?', '确认移除这张图片？')}
        description={t(
          'The image is soft-removed and kept in history/references. If it is the primary image or the only image bound to an active SKU, publishing will fail until a replacement is set.',
          '图片将被软删除并保留历史/引用。若它是主图或某个启用 SKU 的唯一绑定图，补图前发布条件将不满足。'
        )}
        tone="danger"
        confirmLabel={removing ? t('Removing…', '移除中…') : t('Remove image', '移除图片')}
        cancelLabel={t('Keep image', '保留图片')}
        busy={removing}
        error={removeError}
        onCancel={() => {
          if (removing) return;
          setRemoveTarget(null);
          setRemoveError('');
        }}
        onConfirm={() => void confirmRemove()}
        testId="image-remove-dialog"
      />

      <ModalShell
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        labelledBy={`image-history-title-${product.id}`}
        testId="image-history-dialog"
        panelClassName="relative z-10 max-h-[90dvh] w-full overflow-y-auto rounded-t-2xl bg-white p-5 shadow-2xl outline-none sm:max-w-2xl sm:rounded-2xl"
      >
        <div className="mb-3 flex items-start justify-between gap-2">
          <div>
            <h2 id={`image-history-title-${product.id}`} className="text-base font-extrabold">
              {t('Image history', '图片历史')}
            </h2>
            <p className="mt-0.5 text-[11px] text-[var(--muted)]">
              {product.productCode} · {t('upload / bind / primary / reorder / remove', '上传 / 绑定 / 主图 / 排序 / 删除')}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setHistoryOpen(false)}
            data-testid="image-history-close"
            className="min-h-[36px] rounded-lg border border-slate-300 px-3 text-[11px] font-bold"
          >
            {t('Close', '关闭')}
          </button>
        </div>
        <HistoryTimeline
          items={historyItems}
          loading={historyLoading}
          loadingLabel={t('Loading image history…', '正在加载图片历史…')}
          error={historyError}
          onRetry={() => void loadHistory()}
          retryLabel={t('Retry', '重试')}
          empty={
            <div className="rounded-xl border border-dashed border-slate-200 py-6 text-center text-[11px] text-slate-500">
              {t('No image history yet.', '尚无图片历史。')}
            </div>
          }
          testId="image-history-timeline"
        />
      </ModalShell>
    </section>
  );
};

function StatusLabel(action: string, language: 'en' | 'zh'): string {
  const map: Record<string, { en: string; zh: string }> = {
    UPLOADED: { en: 'Image uploaded', zh: '图片上传' },
    BOUND: { en: 'Image bound', zh: '图片绑定' },
    UNBOUND: { en: 'Image unbound', zh: '图片解绑' },
    REPLACED: { en: 'Image replaced', zh: '图片替换' },
    PRIMARY_CHANGED: { en: 'Primary image changed', zh: '主图变更' },
    REORDERED: { en: 'Image order changed', zh: '图片排序变更' },
    REMOVED: { en: 'Image removed', zh: '图片移除' },
    RESTORED: { en: 'Image restored', zh: '图片恢复' },
    METADATA_CHANGED: { en: 'Image metadata changed', zh: '图片元数据变更' },
  };
  const item = map[action];
  if (item) return language === 'zh' ? item.zh : item.en;
  return action;
}
