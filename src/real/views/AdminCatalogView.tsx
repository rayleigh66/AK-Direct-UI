import React, { useEffect, useMemo, useState } from 'react';
import {
  BadgeDollarSign,
  ChevronDown,
  ChevronUp,
  Images,
  LayoutGrid,
  List,
  Plus,
  Search,
  Upload,
} from 'lucide-react';
import { SelectAllOnFocusInput } from '../../components/ui/SelectAllOnFocusInput';
import { getPendingOrderImpact, listAdminBrands, listSeries, listTags } from '../api';
import {
  createProductV1,
  createSkuV1,
  listAdminProductsV1,
  publishProductV1,
  unpublishProductV1,
  updateProductV1,
  updateSkuV1,
  type SkuWriteInput,
} from '../api/v1Admin';
import type { BrandDto, OrderImpactDto, OrderImpactKind, SeriesDto, TagDto } from '../types';
import type { AdminProductDto, AdminSkuDto } from '../typesV1Admin';
import { usdFromCents } from '../cart';
import { ErrorBlock, LoadingBlock } from '../RealWorkspace';
import { Localized, useInternalLanguage } from '../internalLanguage';
import {
  ConfirmDialog,
  InlineAlert,
  PublishChecklist,
  StatusBadge,
  describeUiError,
  missingSkuCodesFromError,
  type PublishBlocker,
} from '../components/v1';
import { ProductPackagingPanel } from './v1Admin/ProductPackagingPanel';
import { ProductHistoryPanel } from './v1Admin/ProductHistoryPanel';
import { ProductImageManager } from './v1Admin/ProductImageManager';

const inputClass =
  'w-full h-10 px-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#ff681e] disabled:bg-slate-50 disabled:text-slate-500';
const usd = (cents: number) => (cents / 100).toFixed(2);

export interface AdminCatalogViewProps {
  /** catalog.write: create/edit product & SKU content, packaging, translations. */
  canWrite: boolean;
  /** catalog.publish: publish / unpublish. Defaults to canWrite for legacy callers. */
  canPublish?: boolean;
  /** media.write: image upload/bind/primary/reorder/remove. Defaults to canWrite. */
  canMediaWrite?: boolean;
  /** pricing.base.write: edit SKU base price (and create SKUs). Defaults to canWrite. */
  canPriceWrite?: boolean;
  /** catalog.read: view change history. */
  canReadHistory?: boolean;
  /** Optional navigation callbacks wired by the workspace. */
  onOpenImport?: () => void;
  onOpenMedia?: () => void;
  /** Jump to the Pricing & promotions workbench (tier/promotion/floor/exception/quote). */
  onOpenPricing?: () => void;
}

export const AdminCatalogView: React.FC<AdminCatalogViewProps> = ({
  canWrite,
  canPublish = canWrite,
  canMediaWrite = canWrite,
  canPriceWrite = canWrite,
  canReadHistory = true,
  onOpenImport,
  onOpenMedia,
  onOpenPricing,
}) => {
  const { t, language } = useInternalLanguage();
  const [products, setProducts] = useState<AdminProductDto[]>([]);
  const [brands, setBrands] = useState<BrandDto[]>([]);
  const [series, setSeries] = useState<SeriesDto[]>([]);
  const [tags, setTags] = useState<TagDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [viewMode, setViewMode] = useState<'grid' | 'list'>(() => {
    try {
      return window.localStorage.getItem('aoking.real.adminCatalogView') === 'grid' ? 'grid' : 'list';
    } catch {
      return 'list';
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem('aoking.real.adminCatalogView', viewMode);
    } catch {
      /* preference is a convenience */
    }
  }, [viewMode]);

  const refresh = async (): Promise<void> => {
    const [productItems, brandItems, seriesItems, tagItems] = await Promise.all([
      listAdminProductsV1(),
      listAdminBrands(),
      listSeries(),
      listTags(),
    ]);
    setProducts(productItems);
    setBrands(brandItems.filter(brand => brand.active));
    setSeries(seriesItems);
    setTags(tagItems);
  };

  const load = () => {
    setLoading(true);
    setError('');
    refresh()
      .catch((err: Error) => setError(describeUiError(err, language).message))
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  const run = async (action: () => Promise<unknown>, success: string) => {
    setError('');
    setNotice('');
    try {
      await action();
      await refresh();
      setNotice(success);
    } catch (err) {
      setError(describeUiError(err, language).message);
    }
  };

  /** Refresh after a panel already performed its own API call + local error handling. */
  const onSaved = async (success: string) => {
    setError('');
    setNotice('');
    try {
      await refresh();
      setNotice(success);
    } catch (err) {
      setError(describeUiError(err, language).message);
    }
  };

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return products;
    return products.filter(product =>
      `${product.productCode} ${product.title} ${product.titleEn} ${product.brandCode}`
        .toLowerCase()
        .includes(needle)
    );
  }, [products, search]);

  // P15 price-display summary: base price is the default price; the floor is
  // the minimum sellable price. Effective prices come from the pricing engine
  // (tier + promotions + scoped exceptions) in the workbench.
  const skuPriceStats = useMemo(() => {
    const skus = products.flatMap(product => product.skus);
    const withFloor = skus.filter(sku => typeof sku.floorPriceCents === 'number').length;
    return { total: skus.length, withFloor, withoutFloor: skus.length - withFloor };
  }, [products]);

  if (loading) return <LoadingBlock label="Loading products… / 正在加载商品…" />;

  return (
    <Localized>
    <div className="space-y-4">
      {error && <ErrorBlock message={error} onRetry={load} />}
      {notice && (
        <div
          role="status"
          data-testid="product-notice"
          className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800"
        >
          {notice}
        </div>
      )}
      {!canWrite && (
        <InlineAlert tone="info" testId="product-readonly-note">
          {t(
            'Read-only catalogue. Creating and editing products requires catalog.write; publishing requires catalog.publish; images require media.write; base prices require pricing.base.write.',
            '产品目录为只读。新建与编辑产品需要 catalog.write；发布需要 catalog.publish；图片需要 media.write；基础价需要 pricing.base.write。'
          )}
        </InlineAlert>
      )}

      <section className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 h-10 px-3 rounded-xl border border-slate-300 text-sm flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-slate-400" aria-hidden="true" />
            <input
              value={search}
              onChange={event => setSearch(event.target.value)}
              placeholder="Search product code, name or brand"
              aria-label="Search product code, name or brand"
              className="flex-1 outline-none bg-transparent"
              data-testid="admin-product-search"
            />
          </label>
          <div className="inline-flex rounded-xl border border-slate-300 bg-white p-0.5" role="group" aria-label="Product view / 商品视图">
            <button
              type="button"
              aria-pressed={viewMode === 'grid'}
              onClick={() => setViewMode('grid')}
              data-testid="admin-product-view-grid"
              className={`flex min-h-8 items-center gap-1 rounded-[8px] px-2.5 text-[11px] font-bold ${viewMode === 'grid' ? 'bg-slate-900 text-white' : 'text-slate-500'}`}
            >
              <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" /> Grid / 网格
            </button>
            <button
              type="button"
              aria-pressed={viewMode === 'list'}
              onClick={() => setViewMode('list')}
              data-testid="admin-product-view-list"
              className={`flex min-h-8 items-center gap-1 rounded-[8px] px-2.5 text-[11px] font-bold ${viewMode === 'list' ? 'bg-slate-900 text-white' : 'text-slate-500'}`}
            >
              <List className="h-3.5 w-3.5" aria-hidden="true" /> List / 列表
            </button>
          </div>
          {onOpenImport && (
            <button
              type="button"
              onClick={onOpenImport}
              data-testid="product-open-import"
              className="h-10 px-3 rounded-xl border border-slate-300 bg-white text-xs font-bold flex items-center gap-1.5"
            >
              <Upload className="w-4 h-4" aria-hidden="true" /> {t('Import products', '导入产品')}
            </button>
          )}
          {onOpenMedia && (
            <button
              type="button"
              onClick={onOpenMedia}
              data-testid="product-open-media"
              className="h-10 px-3 rounded-xl border border-slate-300 bg-white text-xs font-bold flex items-center gap-1.5"
            >
              <Images className="w-4 h-4" aria-hidden="true" /> {t('Image workbench', '图片工作台')}
            </button>
          )}
          {onOpenPricing && (
            <button
              type="button"
              onClick={onOpenPricing}
              data-testid="catalog-open-pricing"
              className="h-10 px-3 rounded-xl border border-slate-300 bg-white text-xs font-bold flex items-center gap-1.5"
            >
              <BadgeDollarSign className="w-4 h-4" aria-hidden="true" />{' '}
              {t('Pricing & promotions', '定价与促销')}
            </button>
          )}
          {canWrite && (
            <button
              type="button"
              onClick={() => setShowCreate(value => !value)}
              data-testid="product-new"
              className="h-10 px-4 rounded-xl bg-[#ff681e] text-white text-sm font-bold flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" aria-hidden="true" /> New product / 新建商品
            </button>
          )}
        </div>
        {showCreate && canWrite && (
          <CreateProductForm
            brands={brands}
            series={series}
            tags={tags}
            onSubmit={async input => {
              await run(() => createProductV1(input), 'Product created as a draft. / 商品已创建（默认下架）。');
              setShowCreate(false);
            }}
          />
        )}
      </section>

      <section
        data-testid="catalog-price-summary"
        className="rounded-2xl border border-slate-200 bg-white p-3 text-[11px] text-slate-600 space-y-1"
      >
        <div className="font-bold text-slate-700">
          {t('Price display (P15 pricing engine)', '价格展示（P15 定价引擎）')}
        </div>
        <div>
          {t(
            'Base price is the default price for a SKU. Floor price is the minimum sellable unit price: automatic tier/promotion prices below the floor are blocked and fall back to the base price unless a scoped floor exception applies. Effective prices, customer tiers, promotions, floor exceptions and quote previews are managed in Pricing & promotions; historical orders and confirmed snapshots are never rewritten by later price changes.',
            '基础价是 SKU 的默认价格；底价是最低可售单价：自动等级/促销价低于底价会被阻断并回退基础价（除非命中限定范围的低价例外）。有效价、客户等级、促销、低价例外与试算在“定价与促销”中管理；历史订单与已确认快照不会因后续改价而改写。'
          )}
        </div>
        {skuPriceStats.total > 0 && (
          <div className="flex flex-wrap items-center gap-1.5" data-testid="catalog-price-stats">
            <span className="rounded-full bg-slate-100 px-2 py-0.5 font-semibold text-slate-700">
              {t(`SKUs: ${skuPriceStats.total}`, `SKU：${skuPriceStats.total}`)}
            </span>
            <span className="rounded-full bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-700">
              {t(`Floor set: ${skuPriceStats.withFloor}`, `已设底价：${skuPriceStats.withFloor}`)}
            </span>
            <span
              className={`rounded-full px-2 py-0.5 font-semibold ${
                skuPriceStats.withoutFloor > 0
                  ? 'bg-amber-50 text-amber-800'
                  : 'bg-slate-100 text-slate-600'
              }`}
              data-testid="catalog-floor-missing-count"
            >
              {t(`Floor not set: ${skuPriceStats.withoutFloor}`, `未设底价：${skuPriceStats.withoutFloor}`)}
            </span>
            {onOpenPricing && (
              <button
                type="button"
                onClick={onOpenPricing}
                data-testid="catalog-pricing-link"
                className="ml-auto min-h-[30px] rounded-lg border border-slate-300 px-2.5 text-[10px] font-bold text-slate-700"
              >
                {t('Open pricing workbench', '打开定价工作台')}
              </button>
            )}
          </div>
        )}
      </section>

      <div className={viewMode === 'grid' ? 'grid gap-3 sm:grid-cols-2 xl:grid-cols-3' : 'space-y-3'} data-testid="admin-product-view" data-view-mode={viewMode}>
        {visible.map(product => (
          <ProductCard
            key={product.id}
            layout={viewMode}
            product={product}
            brands={brands}
            series={series}
            tags={tags}
            canWrite={canWrite}
            canPublish={canPublish}
            canMediaWrite={canMediaWrite}
            canPriceWrite={canPriceWrite}
            canReadHistory={canReadHistory}
            expanded={expanded === product.id}
            onToggle={() => setExpanded(expanded === product.id ? null : product.id)}
            run={run}
            onSaved={onSaved}
            onOpenMedia={onOpenMedia}
          />
        ))}
        {!visible.length && (
          <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-500">
            {search.trim()
              ? t(
                  'No products match this search. Clear the search to see all products.',
                  '没有匹配的商品，请清除搜索条件查看全部商品。'
                )
              : t(
                  'No products yet. Create the first draft product or import a template.',
                  '暂无商品，请先新建草稿或导入模板。'
                )}
          </div>
        )}
      </div>
    </div>
  </Localized>
  );
};

/* ------------------------------------------------------------------ */
/* Create form                                                         */
/* ------------------------------------------------------------------ */

const CreateProductForm: React.FC<{
  brands: BrandDto[];
  series: SeriesDto[];
  tags: TagDto[];
  onSubmit: (input: Record<string, unknown>) => Promise<void>;
}> = ({ brands, series, tags, onSubmit }) => {
  const [form, setForm] = useState({
    brandId: brands[0]?.id ?? '',
    productCode: '',
    title: '',
    titleEn: '',
    category: 'Business Backpacks',
    material: '',
    capacityOrSize: '',
    seriesId: '',
    tagIds: [] as string[],
  });
  const [busy, setBusy] = useState(false);
  const set = (key: keyof typeof form, value: unknown) =>
    setForm(current => ({ ...current, [key]: value }));

  return (
    <Localized>
    <form
      className="grid sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100"
      onSubmit={async event => {
        event.preventDefault();
        setBusy(true);
        try {
          await onSubmit({
            ...form,
            seriesId: form.seriesId || null,
            brandId: form.brandId,
          });
        } finally {
          setBusy(false);
        }
      }}
    >
      <label className="text-xs font-semibold text-slate-700">
        Brand / 品牌
        <select
          value={form.brandId}
          onChange={event => set('brandId', event.target.value)}
          className={`${inputClass} mt-1`}
          required
        >
          {brands.map(brand => (
            <option key={brand.id} value={brand.id}>
              {brand.nameEn}
            </option>
          ))}
        </select>
      </label>
      <label className="text-xs font-semibold text-slate-700">
        Product code / 手工款号
        <input
          value={form.productCode}
          onChange={event => set('productCode', event.target.value)}
          className={`${inputClass} mt-1 font-mono`}
          data-testid="product-code"
          required
        />
      </label>
      <label className="text-xs font-semibold text-slate-700">
        Chinese name / 中文名称
        <input
          value={form.title}
          onChange={event => set('title', event.target.value)}
          className={`${inputClass} mt-1`}
          data-testid="product-title-zh"
          required
        />
      </label>
      <label className="text-xs font-semibold text-slate-700">
        English name
        <input
          value={form.titleEn}
          onChange={event => set('titleEn', event.target.value)}
          className={`${inputClass} mt-1`}
          data-testid="product-title-en"
          required
        />
      </label>
      <label className="text-xs font-semibold text-slate-700">
        Category
        <input
          value={form.category}
          onChange={event => set('category', event.target.value)}
          className={`${inputClass} mt-1`}
          required
        />
      </label>
      <label className="text-xs font-semibold text-slate-700">
        Series
        <select
          value={form.seriesId}
          onChange={event => set('seriesId', event.target.value)}
          className={`${inputClass} mt-1`}
        >
          <option value="">No series</option>
          {series.map(item => (
            <option key={item.id} value={item.id}>
              {item.nameEn}
            </option>
          ))}
        </select>
      </label>
      <label className="text-xs font-semibold text-slate-700">
        Material
        <input
          value={form.material}
          onChange={event => set('material', event.target.value)}
          className={`${inputClass} mt-1`}
        />
      </label>
      <label className="text-xs font-semibold text-slate-700">
        Size / capacity
        <input
          value={form.capacityOrSize}
          onChange={event => set('capacityOrSize', event.target.value)}
          className={`${inputClass} mt-1`}
        />
      </label>
      <div className="sm:col-span-2 flex flex-wrap gap-2">
        {tags.map(tag => (
          <label
            key={tag.id}
            className="px-2.5 py-1 rounded-full border border-slate-200 text-[11px] flex items-center gap-1.5"
          >
            <input
              type="checkbox"
              checked={form.tagIds.includes(tag.id)}
              onChange={event =>
                set(
                  'tagIds',
                  event.target.checked
                    ? [...form.tagIds, tag.id]
                    : form.tagIds.filter(id => id !== tag.id)
                )
              }
            />
            {tag.nameEn}
          </label>
        ))}
      </div>
      <button
        type="submit"
        disabled={busy}
        data-testid="product-create-submit"
        className="sm:col-span-2 h-11 rounded-xl bg-slate-900 text-white text-sm font-bold disabled:opacity-50"
      >
        {busy ? 'Creating…' : 'Create draft / 创建草稿'}
      </button>
    </form>
  </Localized>
  );
};

/* ------------------------------------------------------------------ */
/* Product card                                                        */
/* ------------------------------------------------------------------ */

interface DestructiveRequest {
  kind: OrderImpactKind;
  targetId: string;
  description: string;
  success: string;
  action: (token?: string) => Promise<unknown>;
}

const ProductCard: React.FC<{
  layout: 'grid' | 'list';
  product: AdminProductDto;
  brands: BrandDto[];
  series: SeriesDto[];
  tags: TagDto[];
  canWrite: boolean;
  canPublish: boolean;
  canMediaWrite: boolean;
  canPriceWrite: boolean;
  canReadHistory: boolean;
  expanded: boolean;
  onToggle: () => void;
  run: (action: () => Promise<unknown>, success: string) => Promise<void>;
  onSaved: (success: string) => Promise<void>;
  onOpenMedia?: () => void;
}> = ({
  layout,
  product,
  brands,
  series,
  tags,
  canWrite,
  canPublish,
  canMediaWrite,
  canPriceWrite,
  canReadHistory,
  expanded,
  onToggle,
  run,
  onSaved,
  onOpenMedia,
}) => {
  const { t, language } = useInternalLanguage();
  const primary = product.images.find(image => image.isPrimary) ?? product.images[0];
  const activeSkus = product.skus.filter(sku => sku.sellableStatus === 'active');
  const activeSkuCount = activeSkus.length;
  const [impact, setImpact] = useState<
    (DestructiveRequest & { preview: OrderImpactDto }) | null
  >(null);
  const [impactError, setImpactError] = useState('');
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<{
    message: string;
    blockers: PublishBlocker[];
  } | null>(null);

  const blockers: PublishBlocker[] = [];
  if (!activeSkuCount) {
    blockers.push({
      code: 'publish_requires_sku',
      label: t('Add at least one active SKU.', '至少需要一个启用中的 SKU。'),
    });
  }
  if (!product.images.length) {
    blockers.push({
      code: 'publish_requires_image',
      label: t('Add at least one product image.', '至少需要一张产品图片。'),
    });
  } else if (!product.images.some(image => image.isPrimary)) {
    blockers.push({
      code: 'publish_requires_primary_image',
      label: t('Set a primary image.', '请设置主图。'),
    });
  }
  const missingImageSkus = activeSkus.filter(
    sku => !sku.imageId || !product.images.some(image => image.id === sku.imageId)
  );
  if (missingImageSkus.length) {
    blockers.push({
      code: 'publish_requires_sku_image',
      label: t(
        'Every active SKU needs a bound image.',
        '每个启用中的 SKU 都需要绑定一张图片。'
      ),
      target: missingImageSkus.map(sku => sku.skuCode).join(', '),
    });
  }

  const requestDestructive = async (request: DestructiveRequest) => {
    setImpactError('');
    try {
      const preview = await getPendingOrderImpact(request.kind, request.targetId);
      if (preview.affectedOrders.length === 0) {
        await run(() => request.action(undefined), request.success);
        return;
      }
      setImpact({ ...request, preview });
    } catch (err) {
      setImpactError(describeUiError(err, language).message);
    }
  };

  const confirmImpact = async () => {
    if (!impact) return;
    await run(() => impact.action(impact.preview.impactToken), impact.success);
    setImpact(null);
  };

  const publish = async () => {
    if (!canPublish || publishing || product.published) return;
    setPublishing(true);
    setPublishError(null);
    setImpactError('');
    try {
      await publishProductV1(product.id);
      await onSaved(t('Product published.', '商品已发布。'));
    } catch (err) {
      const ui = describeUiError(err, language);
      const missing = missingSkuCodesFromError(err);
      const reasons = Array.isArray(ui.details.reasons)
        ? (ui.details.reasons as Array<Record<string, unknown>>)
        : [];
      const serverBlockers: PublishBlocker[] = reasons.map(reason => ({
        code: String(reason.code ?? ''),
        label: String(reason.message ?? ui.message),
        target: Array.isArray(reason.skuCodes) ? reason.skuCodes.map(String).join(', ') : undefined,
      }));
      if (!serverBlockers.length) {
        if (ui.code.startsWith('publish_requires') || ui.code.startsWith('publish_condition')) {
          serverBlockers.push({
            code: ui.code,
            label: ui.message,
            target: missing.length ? missing.join(', ') : undefined,
          });
        }
      }
      setPublishError({ message: ui.message, blockers: serverBlockers });
    } finally {
      setPublishing(false);
    }
  };

  const onPublishClick = () => {
    if (!product.published) {
      void publish();
      return;
    }
    void requestDestructive({
      kind: 'product_unpublish',
      targetId: product.id,
      description:
        'Unpublishing this product cancels every pending-confirmation order that contains it.',
      success: 'Product unpublished and affected pending orders cancelled.',
      action: token =>
        unpublishProductV1(product.id, {
          confirmAffectedOrders: true,
          impactToken: token,
        }),
    });
  };

  return (
    <Localized>
    <section
      className={`overflow-hidden rounded-2xl border border-[var(--card-border)] bg-white shadow-[var(--shadow)] ${
        layout === 'grid' && expanded ? 'sm:col-span-2 xl:col-span-3' : ''
      }`}
      data-testid="admin-product-card"
      data-product-code={product.productCode}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className={`w-full gap-3 p-3 text-left sm:p-4 ${
          layout === 'grid' ? 'flex flex-col items-stretch' : 'flex items-center'
        }`}
      >
        <div className={`overflow-hidden rounded-xl bg-[#f3f3f1] ${
          layout === 'grid' ? 'h-40 w-full' : 'h-14 w-14 shrink-0'
        }`}>
          {primary && <img src={primary.url} alt="" className="w-full h-full object-cover" />}
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[10px] font-mono text-slate-400">
            {product.productCode} · {product.brandCode}
          </div>
          <div className="text-sm font-bold truncate">{product.titleEn}</div>
          <div className="text-[11px] text-slate-500 truncate">{product.title}</div>
        </div>
        <div className={`text-[11px] text-slate-500 ${layout === 'grid' ? 'flex w-full items-center justify-between text-left' : 'hidden text-right sm:block'}`}>
          <div>
            {t(
              `${product.skus.length} SKU · ${activeSkuCount} active`,
              `${product.skus.length} 个 SKU · ${activeSkuCount} 个启用`
            )}
          </div>
          <div>{t(`${product.images.length} images`, `${product.images.length} 张图片`)}</div>
        </div>
        <span
          className={`text-[10px] font-bold px-2 py-1 rounded-full border ${
            product.published
              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
              : 'bg-slate-50 text-slate-600 border-slate-200'
          }`}
        >
          {product.published ? 'Published' : 'Draft'}
        </span>
        {expanded ? <ChevronUp className="w-4 h-4 shrink-0" aria-hidden="true" /> : <ChevronDown className="w-4 h-4 shrink-0" aria-hidden="true" />}
      </button>

      {expanded && (
        <div className="border-t border-slate-100 p-3 sm:p-4 space-y-5">
          <ProductEditor
            product={product}
            brands={brands}
            series={series}
            tags={tags}
            canWrite={canWrite}
            onSaved={onSaved}
          />

          <ProductImageManager
            product={product}
            canMediaWrite={canMediaWrite}
            onSaved={onSaved}
            onOpenWorkbench={onOpenMedia}
          />

          <SkuManager
            product={product}
            canWrite={canWrite}
            canMediaWrite={canMediaWrite}
            canPriceWrite={canPriceWrite}
            onSaved={onSaved}
            requestDestructive={requestDestructive}
          />

          <ProductPackagingPanel
            product={product}
            canWrite={canWrite}
            onSaved={onSaved}
          />

          <section
            className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-4 space-y-3"
            data-testid="publish-section"
            aria-labelledby={`publish-title-${product.id}`}
          >
            <div className="flex flex-wrap items-center gap-2">
              <h3 id={`publish-title-${product.id}`} className="text-xs font-extrabold text-slate-800">
                {t('Publish', '发布')}
              </h3>
              <StatusBadge kind="publish" value={product.published ? 'published' : 'draft'} language={language} />
              {!canPublish && (
                <span className="rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">
                  {t('Read-only · catalog.publish required', '只读 · 需要 catalog.publish')}
                </span>
              )}
            </div>
            <PublishChecklist
              blockers={blockers}
              serverBlockers={publishError?.blockers ?? []}
              ready={blockers.length === 0}
              language={language}
              title={t('Publish readiness', '发布检查')}
              testId="publish-checklist"
            />
            {publishError && (
              <div role="alert" data-testid="publish-error">
                <InlineAlert tone="danger" title={t('Publish was rejected', '发布未通过')}>
                  {publishError.message}
                </InlineAlert>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                data-testid={product.published ? 'product-unpublish' : 'product-publish'}
                onClick={onPublishClick}
                disabled={
                  !canPublish ||
                  publishing ||
                  (!product.published && blockers.length > 0)
                }
                aria-busy={publishing || undefined}
                title={
                  !canPublish
                    ? t('Publishing requires catalog.publish.', '发布需要 catalog.publish 权限。')
                    : !product.published && blockers.length > 0
                      ? t(
                          'Fix the publish blockers listed above first.',
                          '请先补齐上方列出的发布条件。'
                        )
                      : undefined
                }
                className={`h-10 px-4 rounded-xl text-sm font-bold disabled:opacity-50 ${
                  product.published
                    ? 'bg-white border border-slate-300'
                    : 'bg-[#ff681e] text-[#151515]'
                }`}
              >
                {publishing
                  ? t('Publishing…', '发布中…')
                  : product.published
                    ? 'Unpublish / 下架'
                    : 'Publish / 上架'}
              </button>
              <span className="text-[11px] text-slate-500 self-center">
                {canPublish
                  ? t(
                      'Publishing re-checks SKUs, main image and every active SKU colour image on the server.',
                      '发布时服务端会再次校验 SKU、主图与每个启用颜色的图片。'
                    )
                  : t(
                      'Ask an administrator to grant catalog.publish to publish or unpublish.',
                      '如需发布或下架，请联系管理员授予 catalog.publish 权限。'
                    )}
              </span>
            </div>
            {impactError && (
              <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-[11px] text-rose-800">
                {impactError}
              </div>
            )}
          </section>

          <ProductHistoryPanel
            product={product}
            refreshKey={product.updatedAt}
            canRead={canReadHistory}
          />

          <ConfirmDialog
            open={!!impact}
            title={t('Pending orders will be cancelled', '待确认订单将被取消')}
            description={impact?.description}
            tone="danger"
            confirmLabel={
              impact
                ? t(
                    `Confirm and cancel ${impact.preview.affectedOrders.length} order(s)`,
                    `确认取消 ${impact.preview.affectedOrders.length} 个订单`
                  )
                : ''
            }
            cancelLabel={t('Keep current state', '保持当前状态')}
            onCancel={() => setImpact(null)}
            onConfirm={async () => {
              await confirmImpact();
            }}
            testId="impact-dialog"
          >
            {impact && (
              <>
                <div className="max-h-48 space-y-1 overflow-y-auto">
                  {impact.preview.affectedOrders.map(order => (
                    <div
                      key={order.id}
                      className="rounded-lg border border-rose-200 bg-rose-50 p-2 text-[11px] text-rose-800 flex flex-wrap gap-2"
                    >
                      <span className="font-mono font-bold">{order.orderNo}</span>
                      <span>{order.companyCode}</span>
                      <span className="ml-auto">{usdFromCents(order.referenceTotalCents)}</span>
                    </div>
                  ))}
                </div>
                <p className="text-[11px] text-slate-500">
                  The backend re-checks this exact set inside the transaction. If another order is
                  submitted or cancelled first, the action is rejected and you must review again.
                  Customers and their assigned salesperson receive a pending notification record;
                  no email is sent in this phase.
                </p>
              </>
            )}
          </ConfirmDialog>
        </div>
      )}
    </section>
  </Localized>
  );
};

/* ------------------------------------------------------------------ */
/* Product editor (basics + multilingual)                              */
/* ------------------------------------------------------------------ */

const MANAGED_LOCALES = ['zh-CN', 'es', 'fr'] as const;
type ManagedLocale = (typeof MANAGED_LOCALES)[number];
const LOCALE_LABEL: Record<ManagedLocale, string> = {
  'zh-CN': '中文 (zh-CN)',
  es: 'Español (es)',
  fr: 'Français (fr)',
};

interface TranslationForm {
  title: string;
  description: string;
  style: string;
  material: string;
  capacityOrSize: string;
  category: string;
}

const EMPTY_TRANSLATION: TranslationForm = {
  title: '',
  description: '',
  style: '',
  material: '',
  capacityOrSize: '',
  category: '',
};

function translationsFromProduct(product: AdminProductDto): Record<ManagedLocale, TranslationForm> {
  const result = {} as Record<ManagedLocale, TranslationForm>;
  for (const locale of MANAGED_LOCALES) {
    const entry = product.translations?.[locale];
    result[locale] = entry
      ? {
          title: entry.title ?? '',
          description: entry.description ?? '',
          style: entry.style ?? '',
          material: entry.material ?? '',
          capacityOrSize: entry.capacityOrSize ?? '',
          category: entry.category ?? '',
        }
      : { ...EMPTY_TRANSLATION };
  }
  return result;
}

const ProductEditor: React.FC<{
  product: AdminProductDto;
  brands: BrandDto[];
  series: SeriesDto[];
  tags: TagDto[];
  canWrite: boolean;
  onSaved: (success: string) => Promise<void>;
}> = ({ product, brands, series, tags, canWrite, onSaved }) => {
  const { t, language } = useInternalLanguage();
  const [form, setForm] = useState({
    productCode: product.productCode,
    brandId: product.brandId,
    title: product.title,
    titleEn: product.titleEn,
    description: product.description,
    descriptionEn: product.descriptionEn,
    category: product.category,
    style: product.style ?? '',
    material: product.material,
    capacityOrSize: product.capacityOrSize,
    seriesId: product.seriesId ?? '',
    tagIds: product.tagIds,
  });
  const [translations, setTranslations] = useState<Record<ManagedLocale, TranslationForm>>(() =>
    translationsFromProduct(product)
  );
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setForm({
      productCode: product.productCode,
      brandId: product.brandId,
      title: product.title,
      titleEn: product.titleEn,
      description: product.description,
      descriptionEn: product.descriptionEn,
      category: product.category,
      style: product.style ?? '',
      material: product.material,
      capacityOrSize: product.capacityOrSize,
      seriesId: product.seriesId ?? '',
      tagIds: product.tagIds,
    });
    setTranslations(translationsFromProduct(product));
    setFormError('');
  }, [product]);

  const setTranslation = (locale: ManagedLocale, key: keyof TranslationForm, value: string) => {
    setTranslations(current => ({
      ...current,
      [locale]: { ...current[locale], [key]: value },
    }));
  };

  const submit = async () => {
    if (!canWrite || busy) return;
    setFormError('');
    const payloadTranslations: Record<string, Record<string, string> | null> = {};
    for (const locale of MANAGED_LOCALES) {
      const entry = translations[locale];
      const values = {
        title: entry.title.trim(),
        description: entry.description,
        style: entry.style,
        material: entry.material,
        capacityOrSize: entry.capacityOrSize,
        category: entry.category,
      };
      const any = Object.values(values).some(value => value.trim() !== '');
      const existed = !!product.translations?.[locale];
      if (any && !values.title) {
        setFormError(
          t(
            `Enter a title for ${LOCALE_LABEL[locale]} before saving its translation.`,
            `保存 ${LOCALE_LABEL[locale]} 资料前请填写标题。`
          )
        );
        return;
      }
      if (any) payloadTranslations[locale] = values;
      else if (existed) payloadTranslations[locale] = null;
    }
    setBusy(true);
    try {
      await updateProductV1(product.id, {
        ...form,
        seriesId: form.seriesId || null,
        translations: payloadTranslations,
      });
      await onSaved(t('Product saved.', '商品已保存。'));
    } catch (err) {
      setFormError(describeUiError(err, language).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Localized>
    <form
      className="grid sm:grid-cols-2 gap-3"
      data-testid="product-editor"
      onSubmit={event => {
        event.preventDefault();
        void submit();
      }}
    >
      <label className="text-xs font-semibold text-slate-700">
        Product code
        <input
          value={form.productCode}
          onChange={event => setForm({ ...form, productCode: event.target.value })}
          className={`${inputClass} mt-1 font-mono`}
          disabled={!canWrite}
        />
      </label>
      <label className="text-xs font-semibold text-slate-700">
        Brand
        <select
          value={form.brandId}
          onChange={event => setForm({ ...form, brandId: event.target.value })}
          className={`${inputClass} mt-1`}
          disabled={!canWrite}
        >
          {brands.map(brand => (
            <option key={brand.id} value={brand.id}>
              {brand.nameEn}
            </option>
          ))}
        </select>
      </label>
      <label className="text-xs font-semibold text-slate-700">
        中文名称
        <input
          value={form.title}
          onChange={event => setForm({ ...form, title: event.target.value })}
          className={`${inputClass} mt-1`}
          disabled={!canWrite}
        />
      </label>
      <label className="text-xs font-semibold text-slate-700">
        English name
        <input
          value={form.titleEn}
          onChange={event => setForm({ ...form, titleEn: event.target.value })}
          className={`${inputClass} mt-1`}
          disabled={!canWrite}
        />
      </label>
      <label className="text-xs font-semibold text-slate-700">
        Category
        <input
          value={form.category}
          onChange={event => setForm({ ...form, category: event.target.value })}
          className={`${inputClass} mt-1`}
          disabled={!canWrite}
        />
      </label>
      <label className="text-xs font-semibold text-slate-700">
        {t('Style', '风格')}
        <input
          value={form.style}
          onChange={event => setForm({ ...form, style: event.target.value })}
          className={`${inputClass} mt-1`}
          disabled={!canWrite}
          data-testid="product-style"
        />
      </label>
      <label className="text-xs font-semibold text-slate-700">
        Series
        <select
          value={form.seriesId}
          onChange={event => setForm({ ...form, seriesId: event.target.value })}
          className={`${inputClass} mt-1`}
          disabled={!canWrite}
        >
          <option value="">No series</option>
          {series.map(item => (
            <option key={item.id} value={item.id}>
              {item.nameEn}
            </option>
          ))}
        </select>
      </label>
      <label className="text-xs font-semibold text-slate-700">
        Material
        <input
          value={form.material}
          onChange={event => setForm({ ...form, material: event.target.value })}
          className={`${inputClass} mt-1`}
          disabled={!canWrite}
        />
      </label>
      <label className="text-xs font-semibold text-slate-700">
        Size / capacity
        <input
          value={form.capacityOrSize}
          onChange={event => setForm({ ...form, capacityOrSize: event.target.value })}
          className={`${inputClass} mt-1`}
          disabled={!canWrite}
        />
      </label>
      <label className="text-xs font-semibold text-slate-700 sm:col-span-2">
        English description
        <textarea
          value={form.descriptionEn}
          onChange={event => setForm({ ...form, descriptionEn: event.target.value })}
          className="w-full min-h-[70px] p-3 rounded-xl border border-slate-300 text-sm mt-1 disabled:bg-slate-50"
          disabled={!canWrite}
        />
      </label>
      <label className="text-xs font-semibold text-slate-700 sm:col-span-2">
        {t('Chinese description', '中文描述')}
        <textarea
          value={form.description}
          onChange={event => setForm({ ...form, description: event.target.value })}
          className="w-full min-h-[70px] p-3 rounded-xl border border-slate-300 text-sm mt-1 disabled:bg-slate-50"
          disabled={!canWrite}
        />
      </label>
      <div className="sm:col-span-2 flex flex-wrap gap-2">
        {tags.map(tag => (
          <label
            key={tag.id}
            className="px-2.5 py-1 rounded-full border border-slate-200 text-[11px] flex items-center gap-1.5"
          >
            <input
              type="checkbox"
              checked={form.tagIds.includes(tag.id)}
              disabled={!canWrite}
              onChange={event =>
                setForm({
                  ...form,
                  tagIds: event.target.checked
                    ? [...form.tagIds, tag.id]
                    : form.tagIds.filter(id => id !== tag.id),
                })
              }
            />
            {tag.nameEn}
          </label>
        ))}
      </div>

      <details
        open
        className="sm:col-span-2 rounded-xl border border-slate-200 bg-[#fcfcfb] p-3"
        data-testid="product-translations"
      >
        <summary className="cursor-pointer text-xs font-bold text-slate-700">
          {t('Multilingual content (zh-CN / es / fr)', '多语言资料（中文 / 西语 / 法语）')}
          <span className="ml-2 font-normal text-slate-500">
            {t(
              'Empty locales fall back to English for customers. A locale with any value needs a title; clearing all values removes that translation.',
              '留空的语种在客户侧回退英文；任一字段有值时必须填写标题；全部清空即删除该语种资料。'
            )}
          </span>
        </summary>
        <div className="mt-3 grid gap-3 lg:grid-cols-3">
          {MANAGED_LOCALES.map(locale => {
            const entry = translations[locale];
            const maintained = Object.values(entry).some(value => value.trim() !== '');
            return (
              <fieldset
                key={locale}
                className="min-w-0 rounded-xl border border-slate-200 bg-white p-3"
                data-testid={`product-translation-${locale}`}
              >
                <legend className="px-1 text-[11px] font-extrabold text-slate-700">
                  {LOCALE_LABEL[locale]}{' '}
                  <span className="font-normal text-slate-500">
                    {maintained ? t('(maintained)', '（已维护）') : t('(empty)', '（未维护）')}
                  </span>
                </legend>
                <div className="space-y-2">
                  <label className="block text-[10px] font-bold text-slate-600">
                    {t('Title', '标题')} *
                    <input
                      value={entry.title}
                      onChange={event => setTranslation(locale, 'title', event.target.value)}
                      disabled={!canWrite}
                      className={`${inputClass} mt-1`}
                      data-testid={`product-translation-${locale}-title`}
                    />
                  </label>
                  <label className="block text-[10px] font-bold text-slate-600">
                    {t('Description', '描述')}
                    <textarea
                      value={entry.description}
                      onChange={event => setTranslation(locale, 'description', event.target.value)}
                      disabled={!canWrite}
                      rows={2}
                      className="fo-input mt-1 min-h-[56px] resize-y text-[11px]"
                    />
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block text-[10px] font-bold text-slate-600">
                      {t('Style', '风格')}
                      <input
                        value={entry.style}
                        onChange={event => setTranslation(locale, 'style', event.target.value)}
                        disabled={!canWrite}
                        className={`${inputClass} mt-1`}
                      />
                    </label>
                    <label className="block text-[10px] font-bold text-slate-600">
                      {t('Material', '材质')}
                      <input
                        value={entry.material}
                        onChange={event => setTranslation(locale, 'material', event.target.value)}
                        disabled={!canWrite}
                        className={`${inputClass} mt-1`}
                      />
                    </label>
                    <label className="block text-[10px] font-bold text-slate-600">
                      {t('Size / capacity', '规格 / 容量')}
                      <input
                        value={entry.capacityOrSize}
                        onChange={event => setTranslation(locale, 'capacityOrSize', event.target.value)}
                        disabled={!canWrite}
                        className={`${inputClass} mt-1`}
                      />
                    </label>
                    <label className="block text-[10px] font-bold text-slate-600">
                      {t('Category', '分类')}
                      <input
                        value={entry.category}
                        onChange={event => setTranslation(locale, 'category', event.target.value)}
                        disabled={!canWrite}
                        className={`${inputClass} mt-1`}
                      />
                    </label>
                  </div>
                </div>
              </fieldset>
            );
          })}
        </div>
      </details>

      {formError && (
        <div
          role="alert"
          data-testid="product-editor-error"
          className="sm:col-span-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
        >
          {formError}
        </div>
      )}
      {canWrite && (
        <button
          type="submit"
          disabled={busy}
          data-testid="product-save"
          className="sm:col-span-2 h-10 rounded-xl bg-slate-900 text-white text-sm font-bold disabled:opacity-50"
        >
          {busy ? t('Saving…', '保存中…') : 'Save product / 保存商品'}
        </button>
      )}
    </form>
    </Localized>
  );
};

/* ------------------------------------------------------------------ */
/* SKU manager                                                         */
/* ------------------------------------------------------------------ */

const SkuManager: React.FC<{
  product: AdminProductDto;
  canWrite: boolean;
  canMediaWrite: boolean;
  canPriceWrite: boolean;
  onSaved: (success: string) => Promise<void>;
  requestDestructive: (request: DestructiveRequest) => Promise<void>;
}> = ({ product, canWrite, canMediaWrite, canPriceWrite, onSaved, requestDestructive }) => {
  const { t, language } = useInternalLanguage();
  const [adding, setAdding] = useState(false);
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    skuCode: '',
    colorName: '',
    colorNameEn: '',
    colorHex: '#1c1c1e',
    price: '38.00',
    imageId: '',
  });

  const canCreate = canWrite && canPriceWrite;

  const create = async () => {
    if (!canCreate || busy) return;
    setFormError('');
    setBusy(true);
    try {
      await createSkuV1(product.id, {
        skuCode: form.skuCode,
        colorName: form.colorName,
        colorNameEn: form.colorNameEn,
        colorHex: form.colorHex,
        basePriceCents: Math.round(Number(form.price) * 100),
        imageId: canMediaWrite && form.imageId ? form.imageId : undefined,
      });
      await onSaved(t('SKU created.', 'SKU 已创建。'));
      setAdding(false);
      setForm({
        skuCode: '',
        colorName: '',
        colorNameEn: '',
        colorHex: '#1c1c1e',
        price: '38.00',
        imageId: '',
      });
    } catch (err) {
      setFormError(describeUiError(err, language).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Localized>
    <div className="space-y-2" data-testid="sku-manager">
      <div className="flex flex-wrap items-center gap-2">
        <div className="text-xs font-bold text-slate-700">
          SKUs / 规格 <span className="text-slate-400 font-normal">({product.skus.length})</span>
        </div>
        {canWrite && (
          <button
            type="button"
            onClick={() => setAdding(value => !value)}
            disabled={!canPriceWrite}
            title={
              canPriceWrite
                ? undefined
                : t(
                    'Creating a SKU requires pricing.base.write (a base price is mandatory).',
                    '创建 SKU 需要 pricing.base.write 权限（基础价为必填）。'
                  )
            }
            data-testid="sku-new"
            className="h-9 px-3 rounded-xl border border-slate-300 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
          >
            <Plus className="w-4 h-4" aria-hidden="true" /> New SKU / 新增
          </button>
        )}
        {!canPriceWrite && canWrite && (
          <span className="text-[10px] font-semibold text-amber-800" data-testid="sku-price-permission-note">
            {t(
              'Creating or repricing SKUs requires pricing.base.write.',
              '新建 SKU 或改价需要 pricing.base.write 权限。'
            )}
          </span>
        )}
      </div>

      {product.skus.map(sku => (
        <SkuRow
          key={sku.id}
          product={product}
          sku={sku}
          canWrite={canWrite}
          canMediaWrite={canMediaWrite}
          canPriceWrite={canPriceWrite}
          onSaved={onSaved}
          requestDestructive={requestDestructive}
        />
      ))}

      {adding && canWrite && (
        <form
          className="grid sm:grid-cols-2 gap-3 p-3 rounded-xl bg-slate-50 border border-slate-200"
          onSubmit={event => {
            event.preventDefault();
            void create();
          }}
        >
          <label className="text-xs font-semibold text-slate-700">
            SKU code
            <input
              value={form.skuCode}
              onChange={event => setForm({ ...form, skuCode: event.target.value })}
              className={`${inputClass} mt-1 font-mono`}
              data-testid="sku-code"
              required
            />
          </label>
          <label className="text-xs font-semibold text-slate-700">
            Colour EN
            <input
              value={form.colorNameEn}
              onChange={event => setForm({ ...form, colorNameEn: event.target.value })}
              className={`${inputClass} mt-1`}
              data-testid="sku-color-en"
              required
            />
          </label>
          <label className="text-xs font-semibold text-slate-700">
            颜色中文
            <input
              value={form.colorName}
              onChange={event => setForm({ ...form, colorName: event.target.value })}
              className={`${inputClass} mt-1`}
              data-testid="sku-color-zh"
              required
            />
          </label>
          <label className="text-xs font-semibold text-slate-700">
            USD price
            <SelectAllOnFocusInput
              type="number"
              min="0.01"
              step="0.01"
              value={form.price}
              onChange={event => setForm({ ...form, price: event.target.value })}
              className={`${inputClass} mt-1`}
              data-testid="sku-price"
              required
              disabled={!canPriceWrite}
            />
          </label>
          <label className="text-xs font-semibold text-slate-700">
            Colour hex
            <input
              value={form.colorHex}
              onChange={event => setForm({ ...form, colorHex: event.target.value })}
              className={`${inputClass} mt-1 font-mono`}
            />
          </label>
          <label className="text-xs font-semibold text-slate-700">
            SKU image
            <select
              value={form.imageId}
              onChange={event => setForm({ ...form, imageId: event.target.value })}
              className={`${inputClass} mt-1`}
              disabled={!canMediaWrite}
              title={
                canMediaWrite
                  ? undefined
                  : t('Binding an image requires media.write.', '绑定图片需要 media.write 权限。')
              }
            >
              <option value="">Use product image</option>
              {product.images.map((image, index) => (
                <option key={image.id} value={image.id}>
                  {image.originalFilename || t(`Image ${index + 1}`, `图片 ${index + 1}`)}
                </option>
              ))}
            </select>
          </label>
          {formError && (
            <div role="alert" className="sm:col-span-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              {formError}
            </div>
          )}
          <button
            type="submit"
            disabled={busy || !canCreate}
            data-testid="sku-create-submit"
            className="sm:col-span-2 h-10 rounded-xl bg-slate-900 text-white text-sm font-bold disabled:opacity-50"
          >
            {busy ? t('Creating…', '创建中…') : 'Create SKU / 创建规格'}
          </button>
        </form>
      )}
    </div>
    </Localized>
  );
};

const SkuRow: React.FC<{
  product: AdminProductDto;
  sku: AdminSkuDto;
  canWrite: boolean;
  canMediaWrite: boolean;
  canPriceWrite: boolean;
  onSaved: (success: string) => Promise<void>;
  requestDestructive: (request: DestructiveRequest) => Promise<void>;
}> = ({ product, sku, canWrite, canMediaWrite, canPriceWrite, onSaved, requestDestructive }) => {
  const { t, language } = useInternalLanguage();
  const [editing, setEditing] = useState(false);
  const [price, setPrice] = useState(usd(sku.basePriceCents));
  const [colorName, setColorName] = useState(sku.colorName);
  const [colorNameEn, setColorNameEn] = useState(sku.colorNameEn);
  const [colorEs, setColorEs] = useState(sku.translations?.es?.colorName ?? '');
  const [colorFr, setColorFr] = useState(sku.translations?.fr?.colorName ?? '');
  const [imageId, setImageId] = useState(sku.imageId ?? '');
  const [editError, setEditError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setPrice(usd(sku.basePriceCents));
    setColorName(sku.colorName);
    setColorNameEn(sku.colorNameEn);
    setColorEs(sku.translations?.es?.colorName ?? '');
    setColorFr(sku.translations?.fr?.colorName ?? '');
    setImageId(sku.imageId ?? '');
  }, [sku]);

  const canEdit = canWrite || canPriceWrite || canMediaWrite;
  const boundImage = sku.imageId
    ? product.images.find(image => image.id === sku.imageId)
    : undefined;

  const startEdit = () => {
    setEditError('');
    setPrice(usd(sku.basePriceCents));
    setColorName(sku.colorName);
    setColorNameEn(sku.colorNameEn);
    setColorEs(sku.translations?.es?.colorName ?? '');
    setColorFr(sku.translations?.fr?.colorName ?? '');
    setImageId(sku.imageId ?? '');
    setEditing(true);
  };

  const save = async () => {
    if (busy) return;
    setEditError('');
    const input: SkuWriteInput = {};
    if (canWrite) {
      if (colorName.trim() !== sku.colorName) input.colorName = colorName.trim();
      if (colorNameEn.trim() !== sku.colorNameEn) input.colorNameEn = colorNameEn.trim();
      const origEs = sku.translations?.es?.colorName ?? '';
      const origFr = sku.translations?.fr?.colorName ?? '';
      const es = colorEs.trim();
      const fr = colorFr.trim();
      const translations: Record<string, { colorName: string } | null> = {};
      if (es !== origEs) translations.es = es ? { colorName: es } : null;
      if (fr !== origFr) translations.fr = fr ? { colorName: fr } : null;
      if (Object.keys(translations).length) input.translations = translations;
    }
    if (canPriceWrite) {
      const nextCents = Math.round(Number(price) * 100);
      if (!Number.isFinite(nextCents) || nextCents <= 0) {
        setEditError(t('Enter a positive USD base price.', '请输入大于 0 的 USD 基础价。'));
        return;
      }
      if (nextCents !== sku.basePriceCents) input.basePriceCents = nextCents;
    }
    if (canMediaWrite && (imageId || '') !== (sku.imageId ?? '')) {
      input.imageId = imageId || null;
    }
    if (!Object.keys(input).length) {
      setEditError(t('No changes to save.', '没有需要保存的修改。'));
      return;
    }
    setBusy(true);
    try {
      await updateSkuV1(sku.id, input);
      await onSaved(t('SKU saved.', 'SKU 已保存。'));
      setEditing(false);
    } catch (err) {
      setEditError(describeUiError(err, language).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Localized>
    <div className="p-3 rounded-xl border border-slate-200 text-xs space-y-2" data-testid="sku-row">
      <div className="flex flex-wrap items-center gap-2">
        <span
          className="w-5 h-5 rounded-full border border-slate-300"
          style={{ backgroundColor: sku.colorHex }}
          aria-hidden="true"
        />
        <span className="font-mono text-[10px] text-slate-400">{sku.skuCode}</span>
        <span className="font-semibold">{sku.colorNameEn}</span>
        <span className="text-[10px] text-slate-500">{sku.colorName}</span>
        <span
          className="ml-auto font-bold"
          data-testid={`sku-price-base-${sku.skuCode}`}
          data-price-kind="base"
        >
          <span className="mr-1 text-[9px] font-semibold text-slate-400">
            {t('Base', '基础价')}
          </span>
          ${usd(sku.basePriceCents)}
        </span>
        {typeof sku.floorPriceCents === 'number' ? (
          <span
            className="rounded-full border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[9px] font-bold text-slate-600"
            data-testid={`sku-price-floor-${sku.skuCode}`}
            data-price-kind="floor"
          >
            {t('Floor', '底价')} ${usd(sku.floorPriceCents)}
          </span>
        ) : (
          <span
            className="rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[9px] font-bold text-amber-800"
            data-testid={`sku-price-floor-unset-${sku.skuCode}`}
            data-price-kind="floor-unset"
          >
            {t('Floor not set', '未设底价')}
          </span>
        )}
        <span
          className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
            sku.sellableStatus === 'active'
              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
              : 'bg-slate-50 text-slate-500 border-slate-200'
          }`}
        >
          {sku.sellableStatus === 'active'
            ? t('active', '启用')
            : sku.sellableStatus === 'discontinued'
              ? t('discontinued', '停用')
              : sku.sellableStatus}
        </span>
        {boundImage ? (
          <span
            className="rounded-full border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[9px] font-bold text-emerald-800"
            data-testid={`sku-image-state-${sku.skuCode}`}
          >
            {t('Image bound', '已绑定图片')}
          </span>
        ) : (
          <span
            className="rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[9px] font-bold text-amber-900"
            data-testid={`sku-image-state-${sku.skuCode}`}
          >
            {t('No image bound', '未绑定图片')}
          </span>
        )}
        {canEdit && (
          <button
            type="button"
            onClick={() => (editing ? setEditing(false) : startEdit())}
            aria-expanded={editing}
            data-testid={`sku-edit-${sku.skuCode}`}
            className="px-2 py-1 rounded-lg border border-slate-300 text-[10px] font-semibold"
          >
            {editing ? t('Close', '收起') : t('Edit', '编辑')}
          </button>
        )}
      </div>
      {editing && canEdit && (
        <form
          className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5"
          onSubmit={event => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <label className="text-[11px] font-semibold text-slate-600">
              {t('English colour name', '颜色英文名')}
              <input
                value={colorNameEn}
                onChange={event => setColorNameEn(event.target.value)}
                disabled={!canWrite}
                className={`${inputClass} mt-1`}
                data-testid={`sku-edit-color-en-${sku.skuCode}`}
              />
            </label>
            <label className="text-[11px] font-semibold text-slate-600">
              {t('Chinese colour name', '颜色中文名')}
              <input
                value={colorName}
                onChange={event => setColorName(event.target.value)}
                disabled={!canWrite}
                className={`${inputClass} mt-1`}
                data-testid={`sku-edit-color-zh-${sku.skuCode}`}
              />
            </label>
            <label className="text-[11px] font-semibold text-slate-600">
              {t('Spanish colour name', '颜色西语名')}
              <input
                value={colorEs}
                onChange={event => setColorEs(event.target.value)}
                disabled={!canWrite}
                placeholder={t('Falls back to English', '留空回退英文')}
                className={`${inputClass} mt-1`}
              />
            </label>
            <label className="text-[11px] font-semibold text-slate-600">
              {t('French colour name', '颜色法语名')}
              <input
                value={colorFr}
                onChange={event => setColorFr(event.target.value)}
                disabled={!canWrite}
                placeholder={t('Falls back to English', '留空回退英文')}
                className={`${inputClass} mt-1`}
              />
            </label>
            <label className="text-[11px] font-semibold text-slate-600">
              Price USD
              <SelectAllOnFocusInput
                type="number"
                min="0.01"
                step="0.01"
                value={price}
                onChange={event => setPrice(event.target.value)}
                className={`${inputClass} mt-1`}
                disabled={!canPriceWrite}
                data-testid={`sku-edit-price-${sku.skuCode}`}
              />
            </label>
            <label className="text-[11px] font-semibold text-slate-600">
              {t('Bound image', '绑定图片')}
              <select
                value={imageId}
                onChange={event => setImageId(event.target.value)}
                disabled={!canMediaWrite}
                className={`${inputClass} mt-1`}
                data-testid={`sku-edit-image-${sku.skuCode}`}
              >
                <option value="">{t('No image bound', '未绑定图片')}</option>
                {product.images.map((image, index) => (
                  <option key={image.id} value={image.id}>
                    {image.originalFilename || t(`Image ${index + 1}`, `图片 ${index + 1}`)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {!canPriceWrite && (
            <p className="text-[10px] font-semibold text-amber-800">
              {t(
                'Base price is read-only: changing it requires pricing.base.write.',
                '基础价只读：修改需要 pricing.base.write 权限。'
              )}
            </p>
          )}
          {editError && (
            <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-2 py-1.5 text-[11px] text-rose-800">
              {editError}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={busy}
              data-testid={`sku-save-${sku.skuCode}`}
              className="min-h-[38px] px-3 rounded-xl bg-slate-900 text-white font-bold disabled:opacity-50"
            >
              {busy ? t('Saving…', '保存中…') : 'Save'}
            </button>
            {canWrite && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (sku.sellableStatus !== 'active') {
                    void (async () => {
                      setBusy(true);
                      setEditError('');
                      try {
                        await updateSkuV1(sku.id, { sellableStatus: 'active' });
                        await onSaved(t('SKU status updated.', 'SKU 状态已更新。'));
                        setEditing(false);
                      } catch (err) {
                        setEditError(describeUiError(err, language).message);
                      } finally {
                        setBusy(false);
                      }
                    })();
                    return;
                  }
                  void requestDestructive({
                    kind: 'sku_discontinue',
                    targetId: sku.id,
                    description:
                      'Discontinuing this SKU cancels every pending-confirmation order that contains it.',
                    success: 'SKU discontinued and affected pending orders cancelled.',
                    action: token =>
                      updateSkuV1(sku.id, {
                        sellableStatus: 'discontinued',
                        confirmAffectedOrders: true,
                        impactToken: token,
                      }),
                  });
                }}
                className="min-h-[38px] px-3 rounded-xl border border-slate-300 font-semibold disabled:opacity-50"
              >
                {sku.sellableStatus === 'active' ? 'Discontinue' : 'Reactivate'}
              </button>
            )}
          </div>
        </form>
      )}
    </div>
  </Localized>
  );
};
