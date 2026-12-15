import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { History } from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import type { AdminProductDto, CatalogHistoryEvent } from '../../typesV1Admin';
import { listProductHistory } from '../../api/v1Admin';
import { describeUiError } from '../../components/v1/errors';
import {
  HistoryTimeline,
  StatusBadge,
  type AuditTimelineItem,
} from '../../components/v1';

const FIELD_LABELS: Record<string, { en: string; zh: string }> = {
  title: { en: 'Chinese title', zh: '中文名称' },
  titleEn: { en: 'English title', zh: '英文名称' },
  description: { en: 'Chinese description', zh: '中文描述' },
  descriptionEn: { en: 'English description', zh: '英文描述' },
  category: { en: 'Category', zh: '分类' },
  style: { en: 'Style', zh: '风格' },
  material: { en: 'Material', zh: '材质' },
  capacityOrSize: { en: 'Size / capacity', zh: '规格 / 容量' },
  brandId: { en: 'Brand', zh: '品牌' },
  seriesId: { en: 'Series', zh: '系列' },
  tagIds: { en: 'Feature tags', zh: '标签' },
  productCode: { en: 'Product code', zh: '款号' },
  published: { en: 'Published state', zh: '发布状态' },
  publish: { en: 'Published state', zh: '发布状态' },
  status: { en: 'Status', zh: '状态' },
  skuCode: { en: 'SKU code', zh: 'SKU 编码' },
  colorName: { en: 'Chinese colour name', zh: '颜色中文名' },
  colorNameEn: { en: 'English colour name', zh: '颜色英文名' },
  colorHex: { en: 'Colour hex', zh: '颜色 HEX' },
  basePriceCents: { en: 'Base price (USD cents)', zh: '基础价（美分）' },
  sellableStatus: { en: 'SKU status', zh: 'SKU 状态' },
  imageId: { en: 'Bound image', zh: '绑定图片' },
  sortOrder: { en: 'Sort order', zh: '排序' },
  packagingType: { en: 'Packaging type', zh: '包装类型' },
  unitsPerCarton: { en: 'Units per carton', zh: '每箱数量' },
  cartonLengthCm: { en: 'Carton length (cm)', zh: '箱长（cm）' },
  cartonWidthCm: { en: 'Carton width (cm)', zh: '箱宽（cm）' },
  cartonHeightCm: { en: 'Carton height (cm)', zh: '箱高（cm）' },
  cartonGrossWeightKg: { en: 'Gross weight (kg)', zh: '毛重（kg）' },
  cartonNetWeightKg: { en: 'Net weight (kg)', zh: '净重（kg）' },
  cartonCbm: { en: 'Carton CBM', zh: '箱体积 CBM' },
  hsCode: { en: 'HS code', zh: 'HS Code' },
  customsNameEn: { en: 'Customs name (EN)', zh: '报关品名（英文）' },
  customsNameZh: { en: 'Customs name (ZH)', zh: '报关品名（中文）' },
  customsMaterial: { en: 'Customs material', zh: '报关材质' },
  customsOriginCountry: { en: 'Origin country', zh: '原产国' },
  customsUnit: { en: 'Customs unit', zh: '申报单位' },
  customsUsage: { en: 'Customs usage', zh: '申报用途' },
  declarationElements: { en: 'Declaration elements', zh: '申报要素' },
  locale: { en: 'Locale', zh: '语言' },
  image: { en: 'Image', zh: '图片' },
  imageCategory: { en: 'Image category', zh: '图片分类' },
  primary: { en: 'Primary image', zh: '主图' },
  order: { en: 'Image order', zh: '图片排序' },
};

const ENTITY_LABELS: Record<string, { en: string; zh: string }> = {
  PRODUCT: { en: 'Product', zh: '产品' },
  SKU: { en: 'SKU', zh: 'SKU' },
  TRANSLATION: { en: 'Translation', zh: '多语言资料' },
  PACKAGING_DEFAULT: { en: 'Packaging / customs default', zh: '包装/报关默认值' },
  SKU_PACKAGING_OVERRIDE: { en: 'SKU packaging override', zh: 'SKU 包装/报关覆盖' },
  IMAGE: { en: 'Image', zh: '图片' },
};

function fieldLabel(fieldName: string, language: 'en' | 'zh'): string {
  const direct = FIELD_LABELS[fieldName];
  if (direct) return language === 'zh' ? direct.zh : direct.en;
  const suffix = fieldName.includes('.') ? fieldName.split('.').pop() ?? fieldName : fieldName;
  const nested = FIELD_LABELS[suffix];
  if (nested) return language === 'zh' ? nested.zh : nested.en;
  return fieldName;
}

function formatHistoryValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    const text = JSON.stringify(value);
    return text.length > 240 ? `${text.slice(0, 240)}…` : text;
  } catch {
    return String(value);
  }
}

function actionFor(event: CatalogHistoryEvent, language: 'en' | 'zh'): string {
  const zh = language === 'zh';
  if (event.entityType === 'IMAGE') {
    const action = event.fieldName || 'image';
    return zh ? `图片变更：${action}` : `Image change: ${action}`;
  }
  if (
    event.fieldName === 'published' ||
    event.fieldName === 'publish' ||
    event.fieldName === 'unpublish' ||
    (event.entityType === 'PRODUCT' && event.changeSource === 'PUBLISH')
  ) {
    const after = event.after;
    const published =
      after === true || after === 'true' || after === 'published' || event.fieldName === 'publish';
    if (published) return zh ? '发布' : 'Published';
    return zh ? '下架' : 'Unpublished';
  }
  const entity = ENTITY_LABELS[event.entityType];
  const entityLabel = entity ? (zh ? entity.zh : entity.en) : event.entityType;
  return zh ? `${entityLabel}变更` : `${entityLabel} updated`;
}

function valueForDisplay(event: CatalogHistoryEvent): { before: unknown; after: unknown } {
  // Publish events often store booleans; render them as readable states.
  if (event.fieldName === 'published' || event.changeSource === 'PUBLISH') {
    const map = (value: unknown) => {
      if (value === true || value === 'true' || value === 'published') return 'Published';
      if (value === false || value === 'false' || value === 'draft') return 'Draft';
      return value;
    };
    return { before: map(event.before), after: map(event.after) };
  }
  return { before: event.before, after: event.after };
}

function toTimelineItem(
  event: CatalogHistoryEvent,
  language: 'en' | 'zh',
  product: AdminProductDto
): AuditTimelineItem {
  const zh = language === 'zh';
  const { before, after } = valueForDisplay(event);
  const sku = event.skuId ? product.skus.find(item => item.id === event.skuId) : undefined;
  const label = fieldLabel(event.fieldName, language);
  const targetPrefix = sku ? `${sku.skuCode} · ` : '';
  const entity = ENTITY_LABELS[event.entityType];
  const sourceLabel = (
    <StatusBadge kind="source" value={event.changeSource} language={language} size="sm" />
  );
  const changes =
    event.entityType === 'IMAGE'
      ? undefined
      : [
          {
            field: event.fieldName,
            label: `${targetPrefix}${label}`,
            before: formatHistoryValue(before),
            after: formatHistoryValue(after),
          },
        ];
  return {
    id: event.id,
    at: event.createdAt,
    actorLabel: event.actorType === 'system' ? (zh ? '系统' : 'System') : event.actorLabel,
    system: event.actorType === 'system',
    action: actionFor(event, language),
    summary:
      event.entityType === 'IMAGE' ? (
        <div className="space-y-0.5">
          <div>
            {zh ? '图片：' : 'Image: '}
            <code className="break-all font-mono text-[10px]">{event.entityId}</code>
          </div>
          <div className="break-all text-[10px] text-[var(--muted)]">
            {formatHistoryValue(before)} → {formatHistoryValue(after)}
          </div>
        </div>
      ) : (
        <div className="text-[10px] text-[var(--muted)]">
          {entity ? (zh ? entity.zh : entity.en) : event.entityType}
          {event.importBatchId ? ` · ${zh ? '导入批次' : 'Import batch'} ${event.importBatchId.slice(0, 8)}` : ''}
        </div>
      ),
    reason: event.reason || null,
    changes,
    sourceLabel,
    rawType: `${event.entityType} · ${event.fieldName}${event.entityId ? ` · ${event.entityId}` : ''}`,
  };
}

const PAGE_SIZE = 20;

export interface ProductHistoryPanelProps {
  product: AdminProductDto;
  /** Change this (e.g. product.updatedAt) to trigger a reload. */
  refreshKey?: string;
  /** Can the current user read history? catalog.read is enough. */
  canRead?: boolean;
}

/**
 * P06 change history: append-only field, packaging, translation, SKU status,
 * publish and image events with before → after, actor, reason, source and
 * import-batch traceability. Read-only.
 */
export const ProductHistoryPanel: React.FC<ProductHistoryPanelProps> = ({
  product,
  refreshKey,
  canRead = true,
}) => {
  const { t, language } = useInternalLanguage();
  const [events, setEvents] = useState<CatalogHistoryEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [entityType, setEntityType] = useState('');

  const load = useCallback(
    async (nextOffset: number, append: boolean) => {
      if (!canRead) return;
      if (append) setLoadingMore(true);
      else setLoading(true);
      setError('');
      try {
        const page = await listProductHistory(product.id, {
          limit: PAGE_SIZE,
          offset: nextOffset,
          entityType: entityType || undefined,
        });
        setTotal(page.total ?? page.events.length);
        setEvents(current => (append ? [...current, ...page.events] : page.events));
        setOffset(nextOffset + page.events.length);
      } catch (err) {
        setError(describeUiError(err, language).message);
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [canRead, entityType, language, product.id]
  );

  useEffect(() => {
    if (!canRead) return;
    void load(0, false);
    // refreshKey intentionally reloads when the product is refreshed after edits.
  }, [canRead, load, refreshKey]);

  const items = useMemo(
    () => events.map(event => toTimelineItem(event, language, product)),
    [events, language, product]
  );

  return (
    <section
      className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-4"
      data-testid="product-history-panel"
      aria-labelledby={`history-title-${product.id}`}
    >
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <History className="h-4 w-4 text-[var(--orange-deep)]" aria-hidden="true" />
        <h3 id={`history-title-${product.id}`} className="text-xs font-extrabold text-slate-800">
          {t('Change history', '变更历史')}
        </h3>
        <span className="text-[10px] text-slate-500">
          {t('Append-only · read-only', '只追加 · 只读')}
        </span>
        {canRead && total > 0 && (
          <span className="ml-auto text-[10px] text-slate-500">
            {t(`${events.length} of ${total} events shown`, `已显示 ${events.length}/${total} 条`)}
          </span>
        )}
      </div>
      {!canRead ? (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-[11px] text-slate-600">
          {t('You need catalog.read to view change history.', '查看变更历史需要 catalog.read 权限。')}
        </div>
      ) : (
        <>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <label className="text-[11px] font-bold text-slate-600">
              {t('Type', '类型')}
              <select
                value={entityType}
                onChange={event => setEntityType(event.target.value)}
                className="ml-1.5 h-8 rounded-lg border border-slate-300 bg-white px-2 text-[11px]"
                data-testid="product-history-filter"
              >
                <option value="">{t('All events', '全部事件')}</option>
                <option value="PRODUCT">{t('Product fields', '产品字段')}</option>
                <option value="SKU">{t('SKU fields', 'SKU 字段')}</option>
                <option value="TRANSLATION">{t('Translations', '多语言资料')}</option>
                <option value="PACKAGING_DEFAULT">{t('Packaging defaults', '包装/报关默认值')}</option>
                <option value="SKU_PACKAGING_OVERRIDE">{t('SKU packaging overrides', 'SKU 包装/报关覆盖')}</option>
                <option value="IMAGE">{t('Images', '图片')}</option>
              </select>
            </label>
            <button
              type="button"
              onClick={() => void load(0, false)}
              disabled={loading}
              data-testid="product-history-refresh"
              className="min-h-[34px] rounded-lg border border-slate-300 bg-white px-2.5 text-[11px] font-semibold disabled:opacity-50"
            >
              {t('Refresh', '刷新')}
            </button>
          </div>
          <HistoryTimeline
            items={items}
            loading={loading}
            loadingLabel={t('Loading change history…', '正在加载变更历史…')}
            error={error}
            onRetry={() => void load(0, false)}
            retryLabel={t('Retry', '重试')}
            empty={
              <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/60 py-6 text-center text-[11px] text-slate-500">
                {t('No change history yet.', '尚无变更记录。')}
              </div>
            }
            hasMore={events.length < total}
            onLoadMore={() => void load(offset, true)}
            loadingMore={loadingMore}
            loadMoreLabel={t('Load more events', '加载更多')}
            testId="product-history-timeline"
          />
        </>
      )}
    </section>
  );
};
