import { useCustomerLanguage } from '../../i18n/customerLanguage';
import { customerContent, customerMessage } from '../../i18n/customerMessages';
import { customerErrorMessage } from '../../i18n/customerErrors';
import { CustomerTierProgressPanel } from './v1Ops/CustomerTierProgressPanel';
import { extractPreviewTier, normalizeCustomerSkuPricing, type CustomerTierView } from './v1Ops/customerPricing';
import { CustomerPriceInline } from './v1Ops/CustomerPriceDisplay';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Check, Minus, Plus, Search, ShoppingBag } from 'lucide-react';
import { getCataloguePreview, listCustomerBrands, listCustomerProducts, listCustomerSeries, listCustomerTags } from '../api';
import { useRealCart } from '../cart';
import type {
  CustomerProductDto,
  CustomerBrandDto,
  CustomerSkuDto,
  SeriesDto,
  TagDto,
} from '../types';
import { ErrorBlock, LoadingBlock } from '../RealWorkspace';
import { QuantityField } from '../../components/ui/QuantityField';
import { SideDrawer } from '../../components/ui/SideDrawer';
import { HelpTooltip } from '../../components/ui/HelpTooltip';
import { stepQuantity } from '../../utils/quantity';
import { ProductGallery } from './ProductGallery';
import './customer-catalog.css';



export const CustomerCatalogView: React.FC<{ previewCompanyId?: string }> = ({ previewCompanyId }) => {
  const { t, locale } = useCustomerLanguage();
  const preview = Boolean(previewCompanyId);
  const loadGeneration = useRef(0);
  const [products, setProducts] = useState<CustomerProductDto[]>([]);
  const [brands, setBrands] = useState<CustomerBrandDto[]>([]);
  const [series, setSeries] = useState<SeriesDto[]>([]);
  const [tags, setTags] = useState<TagDto[]>([]);
  const [previewTier, setPreviewTier] = useState<unknown>(undefined);
  // Cached tier result so the panel remounts at full height when returning from the gallery.
  const [tierSnapshot, setTierSnapshot] = useState<CustomerTierView | null | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [brandId, setBrandId] = useState('');
  const [seriesId, setSeriesId] = useState('');
  const [tagId, setTagId] = useState('');
  const [selected, setSelected] = useState<CustomerProductDto | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const returnTo = useRef<{ id: string; scroll: number } | null>(null);
  const transitionId = useRef(0);
  const { cart, setItem } = useRealCart();
  const [skuQuantities, setSkuQuantities] = useState<Record<string, string>>({});
  const [addError, setAddError] = useState('');
  const [addingSku, setAddingSku] = useState<string | null>(null);
  const [addedSku, setAddedSku] = useState<string | null>(null);

  const load = () => {
    setLoading(true);
    setError('');
    // Explicit reloads (retry/company switch) refresh the cached tier snapshot too.
    setTierSnapshot(undefined);
    const generation = ++loadGeneration.current;
    const request = previewCompanyId
      ? getCataloguePreview(previewCompanyId)
      : Promise.all([
          listCustomerProducts(), listCustomerBrands(), listCustomerSeries(), listCustomerTags(),
        ]).then(([products, brands, series, tags]) => ({ products, brands, series, tags }));
    request.then(data => {
      if (generation !== loadGeneration.current) return;
      setProducts(data.products);
      setBrands(data.brands);
      setSeries(data.series);
      setTags(data.tags);
      setPreviewTier(previewCompanyId ? extractPreviewTier(data) : undefined);
    }).catch((err: Error) => {
      if (generation === loadGeneration.current) setError(err.message);
    }).finally(() => {
      if (generation === loadGeneration.current) setLoading(false);
    });
  };

  useEffect(() => {
    load();
    return () => { loadGeneration.current += 1; };
  }, [previewCompanyId]);

  useEffect(() => {
    if (!selected || !drawerOpen) return;
    const next: Record<string, string> = {};
    for (const sku of selected.skus) {
      const existing = preview ? undefined : cart?.items.find(item => item.skuId === sku.id);
      next[sku.id] = String(existing?.quantity ?? 10);
    }
    setSkuQuantities(next);
    setAddError('');
    setAddedSku(null);
    // Re-initialise on each order drawer opening; cart changes must not clear
    // the Added confirmation while the drawer stays open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, drawerOpen]);

  const addSku = async (sku: CustomerSkuDto) => {
    // Defence in depth: preview must never enter any cart mutation path.
    if (preview) return;
    const quantity = Number(skuQuantities[sku.id]);
    if (!Number.isInteger(quantity) || quantity < 10) {
      setAddError(t('Minimum 10 whole PCS per SKU.'));
      return;
    }
    if (quantity > sku.available) {
      setAddError(customerMessage(locale, 'Only {count} PCS are available for {sku}.', {count: sku.available, sku: sku.skuCode}));
      return;
    }
    setAddingSku(sku.id);
    setAddError('');
    setAddedSku(null);
    try {
      await setItem(sku.id, quantity);
      setAddedSku(sku.id);
    } catch (err) {
      setAddError(customerErrorMessage(err, locale, 'The SKU could not be added to the cart.'));
    } finally {
      setAddingSku(null);
    }
  };

  const findCard = (id: string) => Array.from(
    rootRef.current?.querySelectorAll<HTMLButtonElement>('[data-catalog-product-id]') ?? []
  ).find(card => card.dataset.catalogProductId === id);

  // Native shared-element transition is progressive enhancement. Without it
  // (or with reduced motion), the same gallery and focus/scroll behaviour work.
  const changeView = (
    from: HTMLElement | null | undefined,
    to: () => HTMLElement | null | undefined,
    update: () => void,
  ) => {
    const currentId = ++transitionId.current;
    const doc = document as unknown as {
      startViewTransition?: (callback: () => void) => {
        ready: Promise<void>; finished: Promise<void>; updateCallbackDone: Promise<void>;
      };
    };
    if (!from || !doc.startViewTransition || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      update();
      return;
    }
    const name = 'aoking-catalog-product-image';
    const clear = () => {
      if (transitionId.current !== currentId) return;
      from.style.removeProperty('view-transition-name');
      to()?.style.removeProperty('view-transition-name');
    };
    from.style.setProperty('view-transition-name', name);
    try {
      const transition = doc.startViewTransition(() => {
        if (!rootRef.current || transitionId.current !== currentId) return;
        flushSync(update);
        to()?.style.setProperty('view-transition-name', name);
      });
      // An unsupported/skipped animation must never prevent navigation.
      void transition.ready.catch(() => {});
      void transition.updateCallbackDone.catch(() => {});
      void transition.finished.then(clear, clear);
    } catch {
      clear();
      update();
    }
  };

  useLayoutEffect(() => {
    if (selected) {
      window.scrollTo(0, 0);
      rootRef.current?.querySelector<HTMLElement>('[data-testid="catalog-gallery-heading"]')?.focus({ preventScroll: true });
    } else if (returnTo.current) {
      const target = returnTo.current;
      window.scrollTo(0, target.scroll);
      findCard(target.id)?.focus({ preventScroll: true });
      returnTo.current = null;
    }
  }, [selected]);

  const openProduct = (product: CustomerProductDto, card: HTMLButtonElement) => {
    returnTo.current = { id: product.id, scroll: window.scrollY };
    changeView(
      card.querySelector<HTMLElement>('[data-catalog-shared-image]'),
      () => rootRef.current?.querySelector<HTMLElement>('[data-testid="catalog-gallery-image"]'),
      () => setSelected(product),
    );
  };

  const closeGallery = () => {
    if (!selected || drawerOpen) return;
    const id = selected.id;
    changeView(
      rootRef.current?.querySelector<HTMLElement>('[data-testid="catalog-gallery-image"]'),
      () => findCard(id)?.querySelector<HTMLElement>('[data-catalog-shared-image]'),
      () => setSelected(null),
    );
  };

  const closeProduct = () => setDrawerOpen(false);

  const stepSku = (sku: CustomerSkuDto, delta: number) => {
    setSkuQuantities(prev => ({
      ...prev,
      [sku.id]: stepQuantity(prev[sku.id] ?? '10', delta, 10, sku.available),
    }));
  };

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return products.filter(product => {
      if (brandId && product.brandId !== brandId) return false;
      if (seriesId && product.seriesId !== seriesId) return false;
      if (tagId && !product.tagIds.includes(tagId)) return false;
      if (
        needle &&
        !`${product.productCode} ${product.title} ${product.titleEn}`.toLowerCase().includes(needle)
      ) {
        return false;
      }
      return true;
    });
  }, [products, search, brandId, seriesId, tagId]);

  const hasEnginePricing = useMemo(
    () => products.some(product => product.skus.some(sku => normalizeCustomerSkuPricing(sku, sku.basePriceCents).isEngine)),
    [products]
  );

  if (loading) return <LoadingBlock label={t("Loading catalogue…")} />;
  if (error) return <ErrorBlock message={error} onRetry={load} />;
  if (!products.length) {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-500">{t("No authorised products are published for your company yet.")}
      </div>
    );
  }

  return (
    <div ref={rootRef} className="space-y-5">
      {selected ? (
        <ProductGallery
          key={selected.id}
          product={selected}
          onBack={closeGallery}
          onOrder={() => setDrawerOpen(true)}
        />
      ) : (<>
      <div>
        <h2 className="text-base font-extrabold">{t("Wholesale catalogue")}</h2>
        <p className="text-[11px] text-slate-500">
          {t(hasEnginePricing ? "Authorised products · your prices" : "Authorised products · reference USD prices")}
        </p>
      </div>
      {/* Keep the loaded tier snapshot across gallery open/return: remounting the
          panel with its loading placeholder used to collapse mobile list height
          and clamp the restored scroll position to 0 (task-37). */}
      <CustomerTierProgressPanel
        previewCompanyId={previewCompanyId}
        previewTier={preview ? previewTier : undefined}
        initialTier={tierSnapshot}
        onLoaded={setTierSnapshot}
      />
      <section className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 h-10 px-3 rounded-xl border border-slate-300 text-sm flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-slate-400" aria-hidden="true" />
            <input
              value={search}
              onChange={event => setSearch(event.target.value)}
              placeholder={t("Search product code or name")}
              aria-label={t("Search product code or name")}
              className="flex-1 outline-none bg-transparent"
              data-testid="catalog-search"
            />
          </label>
          <select
            value={brandId}
            onChange={event => setBrandId(event.target.value)}
            aria-label={t("Brand")}
            data-testid="catalog-brand-filter"
            className="h-10 px-3 rounded-xl border border-slate-300 text-sm bg-white"
          >
            <option value="">{t("All brands")}</option>
            {brands.map(brand => (
              <option key={brand.id} value={brand.id}>
                {brand.nameEn}
              </option>
            ))}
          </select>
          <select
            value={seriesId}
            onChange={event => setSeriesId(event.target.value)}
            aria-label={t("Series")}
            data-testid="catalog-series-filter"
            className="h-10 px-3 rounded-xl border border-slate-300 text-sm bg-white"
          >
            <option value="">{t("All series")}</option>
            {series.map(item => (
              <option key={item.id} value={item.id}>
                {customerContent(locale, item.nameEn, item.nameZh)}
              </option>
            ))}
          </select>
          <select
            value={tagId}
            onChange={event => setTagId(event.target.value)}
            aria-label={t("Features")}
            data-testid="catalog-tag-filter"
            className="h-10 px-3 rounded-xl border border-slate-300 text-sm bg-white"
          >
            <option value="">{t("All features")}</option>
            {tags.map(tag => (
              <option key={tag.id} value={tag.id}>
                {customerContent(locale, tag.nameEn, tag.nameZh)}
              </option>
            ))}
          </select>
        </div>
        <p className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
          <span>
            {customerMessage(locale, 'Showing {visible} of {total} authorised products.', {visible: visible.length, total: products.length})}
          </span>
          <HelpTooltip label={t("Catalogue price and visibility details")}>
            {hasEnginePricing
              ? t("Prices shown include your tier discount and active promotions. Final prices are confirmed by sales before the order is confirmed.")
              : t("Prices are reference USD wholesale prices in cents. Only products published for your authorised brands are shown.")}
          </HelpTooltip>
        </p>
      </section>

      {!visible.length ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 space-y-3" data-testid="catalog-no-results">
          <p>{t('No products match your search or filters.')}</p>
          <button
            type="button"
            onClick={() => { setSearch(''); setBrandId(''); setSeriesId(''); setTagId(''); }}
            className="min-h-[42px] rounded-xl border border-slate-300 px-4 text-xs font-semibold"
          >
            {t('Clear filters')}
          </button>
        </div>
      ) : (
      <div className="ak-catalog-grid" data-testid="catalog-grid">
        {visible.map(product => {
          const primary = product.images.find(image => image.isPrimary) ?? product.images[0];
          const active = product.skus.filter(sku => sku.sellableStatus === 'active');
          const activePricing = active.map(sku => ({ sku, price: normalizeCustomerSkuPricing(sku, sku.basePriceCents) }));
          const minPrice = activePricing.length
            ? activePricing.reduce((best, entry) => entry.price.effectiveUnitPriceCents < best.price.effectiveUnitPriceCents ? entry : best).price
            : null;
          const totalAvailable = active.reduce((sum, sku) => sum + sku.available, 0);
          return (
            <button
              key={product.id}
              type="button"
              onClick={event => {
                event.currentTarget.focus({ preventScroll: true });
                openProduct(product, event.currentTarget);
              }}
              data-testid="catalog-product-card"
              data-catalog-product-id={product.id}
              className="min-w-0 text-left bg-white border border-slate-200 rounded-2xl overflow-hidden hover:border-[#ff681e] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ff681e] transition-colors"
            >
              <div data-catalog-shared-image className="aspect-[4/3] bg-[#f3f3f1] overflow-hidden">
                {primary && (
                  <img
                    src={primary.url}
                    alt={customerContent(locale, product.titleEn, product.title)}
                    className="w-full h-full object-contain"
                    draggable={false}
                    loading="lazy"
                  />
                )}
              </div>
              <div className="p-2.5 sm:p-3 space-y-1.5">
                <div className="break-all text-[10px] font-mono text-slate-400">{product.productCode}</div>
                <div className="break-words line-clamp-2 text-sm font-bold leading-snug">{customerContent(locale, product.titleEn, product.title)}</div>
                <div className="text-xs text-slate-500 line-clamp-2">{customerContent(locale, product.descriptionEn, product.description)}</div>
                <div className="flex flex-wrap items-center justify-between gap-1 pt-1">
                  <span className="text-sm font-extrabold text-[#ff681e]">
                    {minPrice ? (
                      <CustomerPriceInline price={minPrice} locale={locale} suffix={t('/ pc')} testId="catalog-card-price" />
                    ) : t("Unavailable")}
                  </span>
                  <span
                    className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                      totalAvailable > 0
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-amber-50 text-amber-700 border border-amber-200'
                    }`}
                  >
                    {totalAvailable > 0 ? customerMessage(locale, '{count} available', {count: totalAvailable}) : t("Restocking")}
                  </span>
                </div>
              </div>
            </button>
          );
        })}
      </div>
      )}
      </>)}

      <SideDrawer
        open={drawerOpen}
        onClose={closeProduct}
        title={selected ? `${t('Order')} · ${customerContent(locale, selected.titleEn, selected.title)}` : t("Order product")}
        subtitle={selected ? `${selected.productCode} · ${selected.brandName}` : undefined}
        testId="catalog-detail"
        closeTestId="catalog-detail-close" closeLabel={t('Close')}
      >
        {selected && (
          <div className="space-y-4">
            {preview && <p role="status" data-testid="catalog-preview-readonly" className="rounded-xl border border-orange-200 bg-orange-50 p-3 text-xs text-orange-900">{t("Read-only preview. You can explore quantities, but nothing can be added to a real cart.")}</p>}
            <div className="space-y-2">
              <div className="text-xs font-bold text-slate-700">{t("Colours")}</div>
              {addError && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-[11px] text-rose-800"
                >
                  {addError}
                </div>
              )}
              {selected.skus.filter(sku => sku.sellableStatus === 'active').map(sku => {
                const inCart = preview ? undefined : cart?.items.find(item => item.skuId === sku.id);
                const disabled = sku.sellableStatus !== 'active' || sku.available < 10;
                const skuPrice = normalizeCustomerSkuPricing(sku, sku.basePriceCents);
                return (
                  <div
                    key={sku.id}
                    className="space-y-2 rounded-xl border border-slate-200 p-3"
                    data-testid="catalog-sku-row"
                    data-sku-code={sku.skuCode}
                  >
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span
                        className="h-5 w-5 rounded-full border border-slate-300"
                        style={{ backgroundColor: sku.colorHex }}
                      />
                      <span className="font-semibold">{customerContent(locale, sku.colorNameEn, sku.colorName)}</span>
                      <span className="font-mono text-[10px] text-slate-400">{sku.skuCode}</span>
                      {inCart && (
                        <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                          {customerMessage(locale, 'In cart: {count}', {count: inCart.quantity})}
                        </span>
                      )}
                      <span className="ml-auto text-right">
                        <CustomerPriceInline
                          price={skuPrice}
                          locale={locale}
                          testId={`catalog-sku-price-${sku.skuCode}`}
                          amountClassName="font-bold"
                        />
                        <span className="ml-2 text-[10px] text-slate-400">
                          {customerMessage(locale, '{count} pcs available', {count: sku.available})}
                        </span>
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[11px] text-slate-500">{t("Quantity (MOQ 10)")}</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() => stepSku(sku, -1)}
                          data-testid="catalog-qty-decrease"
                          aria-label={customerMessage(locale, 'Decrease quantity for {sku}', {sku: sku.skuCode})}
                          className="grid h-9 w-9 place-items-center rounded-lg border border-slate-300 bg-white text-slate-700 disabled:opacity-40"
                        >
                          <Minus className="h-3.5 w-3.5" />
                        </button>
                        <QuantityField
                          min={10}
                          max={sku.available}
                          value={skuQuantities[sku.id] ?? '10'}
                          onValueChange={value =>
                            setSkuQuantities(prev => ({ ...prev, [sku.id]: value }))
                          }
                          disabled={disabled}
                          className="h-9 w-16 rounded-lg border border-slate-300 px-1 text-center text-xs disabled:bg-slate-100"
                          testId="catalog-add-qty"
                          ariaLabel={customerMessage(locale, 'Quantity for {sku}', {sku: sku.skuCode})}
                        />
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() => stepSku(sku, 1)}
                          data-testid="catalog-qty-increase"
                          aria-label={customerMessage(locale, 'Increase quantity for {sku}', {sku: sku.skuCode})}
                          className="grid h-9 w-9 place-items-center rounded-lg border border-slate-300 bg-white text-slate-700 disabled:opacity-40"
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <button
                        type="button"
                        disabled={preview || disabled || addingSku === sku.id}
                        onClick={() => void addSku(sku)}
                        data-testid="catalog-add-submit"
                        className="min-h-[38px] rounded-xl bg-[#ff681e] px-3 text-xs font-bold text-white disabled:opacity-40"
                      >
                        {preview ? t("Preview only") : addingSku === sku.id
                          ? t("Saving…")
                          : inCart
                            ? t("Update cart")
                            : t("Add to cart")}
                      </button>
                      {addedSku === sku.id && (
                        <span className="flex items-center gap-1 text-[11px] text-emerald-700">
                          <Check className="h-3.5 w-3.5" />{t("Added to the company shared cart")}
                        </span>
                      )}
                      {disabled && (
                        <span className="text-[11px] text-amber-700">{t("Fewer than 10 PCS available.")}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="flex items-start gap-2 rounded-xl border border-[#ffeadb] bg-[#fff7f2] p-3 text-[11px] text-[#8a4d2c]">
              <ShoppingBag className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="flex flex-wrap items-center gap-1.5">
                <span>{t("Shared company cart · order requests do not reserve stock.")}</span>
                <HelpTooltip label={t("Shared cart and reservation details")} align="right">{t("The cart is shared by every account of your company. Submitting an order creates a pending request; it does not reserve stock.")}
                </HelpTooltip>
              </span>
            </div>
          </div>
        )}
      </SideDrawer>
    </div>
  );
};
