import { useCustomerLanguage } from '../../i18n/customerLanguage';
import { customerContent, customerMessage } from '../../i18n/customerMessages';
import React, { useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, ImageOff, ShoppingBag, ZoomIn, X } from 'lucide-react';
import type { CustomerProductDto } from '../types';
import { normalizeCustomerSkuPricing } from './v1Ops/customerPricing';
import { CustomerPriceInline, CustomerPriceBreakdown } from './v1Ops/CustomerPriceDisplay';

/** Customer-visible images only; do not infer a colour from an unbound photo. */
export function galleryImages(product: CustomerProductDto) {
  return [...product.images].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.sortOrder - b.sortOrder);
}

export const ProductGallery: React.FC<{
  product: CustomerProductDto;
  onBack: () => void;
  onOrder: () => void;
}> = ({ product, onBack, onOrder }) => {
  const { t, locale } = useCustomerLanguage();
  const images = useMemo(() => galleryImages(product), [product]);
  const active = product.skus.filter(sku => sku.sellableStatus === 'active');
  const [index, setIndex] = useState(0);
  const [colourId, setColourId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const zoom = useRef<HTMLDialogElement>(null);
  const current = images[index];
  const selectedSku = active.find(sku => sku.id === colourId);
  const activePricing = active.map(sku => normalizeCustomerSkuPricing(sku, sku.basePriceCents));
  const minPrice = activePricing.length
    ? activePricing.reduce((best, price) => price.effectiveUnitPriceCents < best.effectiveUnitPriceCents ? price : best)
    : null;
  const selectedPrice = selectedSku ? normalizeCustomerSkuPricing(selectedSku, selectedSku.basePriceCents) : null;
  const enginePricing = Boolean(selectedPrice?.isEngine || minPrice?.isEngine);
  const canOrder = active.some(sku => sku.available >= 10);

  const selectImage = (next: number) => {
    setIndex(next);
    setColourId(null);
    setNotice('');
  };
  const step = (delta: number) => {
    if (images.length > 1) selectImage((index + delta + images.length) % images.length);
  };

  return (
    <section data-testid="catalog-gallery" className="space-y-4">
      <button type="button" onClick={onBack} data-testid="catalog-gallery-back"
        className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 hover:border-[#ff681e]">
        <ArrowLeft className="h-4 w-4" />{t("Back to catalogue")}
      </button>
      <div className="grid min-w-0 gap-5 rounded-2xl border border-slate-200 bg-white p-3 sm:p-5 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] lg:gap-8 lg:p-7">
        <div className="min-w-0 space-y-3">
          <div className="relative flex aspect-[4/3] items-center justify-center overflow-hidden rounded-xl bg-[#f3f3f1]"
            data-testid="catalog-gallery-image"
            onTouchStart={event => { const t = event.touches[0]; swipeStart.current = t ? { x: t.clientX, y: t.clientY } : null; }}
            onTouchCancel={() => { swipeStart.current = null; }}
            onTouchEnd={event => {
              const start = swipeStart.current;
              swipeStart.current = null;
              const end = event.changedTouches[0];
              if (!start || !end) return;
              const dx = end.clientX - start.x;
              const dy = end.clientY - start.y;
              if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1);
            }}>
            {current ? (
              <img src={current.url} alt={customerMessage(locale, '{product} – image {index} of {total}', {product: customerContent(locale, product.titleEn, product.title), index: index + 1, total: images.length})}
                className="h-full w-full object-contain" draggable={false} />
            ) : <div className="flex flex-col items-center gap-2 text-sm text-slate-500"><ImageOff className="h-8 w-8" />{t("No product image")}</div>}
            {current && <>
              <button type="button" aria-label={t("Enlarge image")} data-testid="gallery-zoom"
                className="absolute right-3 top-3 grid h-11 w-11 place-items-center rounded-full bg-white shadow-sm"
                onClick={() => zoom.current?.showModal()}><ZoomIn className="h-5 w-5" /></button>
              <dialog ref={zoom} aria-label={t("Enlarged product image")} data-testid="gallery-zoom-dialog"
                onTouchStart={event => event.stopPropagation()} onTouchEnd={event => event.stopPropagation()}
                className="fixed inset-0 m-auto h-[90dvh] w-[94vw] overflow-hidden rounded-2xl bg-white backdrop:bg-black/70">
                <div className="h-full overflow-auto" tabIndex={0}>
                  <img src={current.url} alt={customerContent(locale, product.titleEn, product.title)} className="w-[180%] max-w-none" />
                </div>
                <button type="button" aria-label={t("Close")} onClick={() => zoom.current?.close()}
                  className="absolute right-3 top-3 grid h-11 w-11 place-items-center rounded-full bg-white shadow">
                  <X className="h-5 w-5" />
                </button>
              </dialog>
            </>}
            {images.length > 1 && <>
              <button type="button" onClick={() => step(-1)} aria-label={t("Previous image")} data-testid="catalog-gallery-prev" className="absolute left-2 top-1/2 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full border border-slate-200 bg-white/95 shadow-sm"><ChevronLeft className="h-5 w-5" /></button>
              <button type="button" onClick={() => step(1)} aria-label={t("Next image")} data-testid="catalog-gallery-next" className="absolute right-2 top-1/2 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full border border-slate-200 bg-white/95 shadow-sm"><ChevronRight className="h-5 w-5" /></button>
            </>}
            {images.length > 0 && <span aria-live="polite" data-testid="catalog-gallery-counter" className="absolute bottom-2 right-2 rounded-full bg-white/95 px-2.5 py-1 text-xs font-semibold text-slate-700">{index + 1} / {images.length}</span>}
          </div>
          {images.length > 1 && <div className="flex gap-2 overflow-x-auto pb-1" aria-label={t("Product images")}>
            {images.map((image, i) => <button type="button" key={image.id} onClick={() => selectImage(i)}
              aria-label={customerMessage(locale, 'View image {index}', {index: i + 1})} aria-pressed={index === i}
              className={`h-16 w-16 shrink-0 overflow-hidden rounded-lg border-2 bg-[#f3f3f1] ${index === i ? 'border-[#ff681e]' : 'border-slate-200'}`}>
              <img src={image.url} alt="" className="h-full w-full object-contain" loading="lazy" draggable={false} />
            </button>)}
          </div>}
        </div>
        <div className="min-w-0 space-y-4 lg:py-3">
          <div>
            <div className="break-all font-mono text-xs text-slate-500">{product.productCode} · {product.brandName}</div>
            <h2 tabIndex={-1} data-testid="catalog-gallery-heading" className="mt-2 break-words text-2xl font-extrabold outline-none sm:text-3xl">{customerContent(locale, product.titleEn, product.title)}</h2>
          </div>
          <p className="break-words text-sm leading-relaxed text-slate-600">{customerContent(locale, product.descriptionEn, product.description)}</p>
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              {selectedPrice ? (
                <CustomerPriceInline
                  price={selectedPrice}
                  locale={locale}
                  testId="catalog-gallery-price"
                  amountClassName="text-2xl font-extrabold text-[#ff681e]"
                />
              ) : minPrice ? (
                <CustomerPriceInline
                  price={minPrice}
                  locale={locale}
                  from
                  testId="catalog-gallery-price"
                  amountClassName="text-2xl font-extrabold text-[#ff681e]"
                />
              ) : (
                <span className="text-2xl font-extrabold text-[#ff681e]">{t("Unavailable")}</span>
              )}
              {(selectedPrice || minPrice) && (
                <span className="text-xs text-slate-500">
                  {enginePricing ? t('/ pc') : t('/ pc · reference USD')}
                </span>
              )}
            </div>
            {selectedPrice?.isEngine && (
              <p className="text-[11px] text-slate-500" data-testid="catalog-gallery-price-note">
                {t('Prices may change before the order is confirmed. If the price changes, sales will submit a revised plan for your acceptance.')}
              </p>
            )}
            {selectedPrice?.isEngine && (
              <CustomerPriceBreakdown
                price={selectedPrice}
                locale={locale}
                skuCode={selectedSku?.skuCode}
                testId="catalog-gallery-price-details"
              />
            )}
          </div>
          <dl className="grid grid-cols-2 gap-2 text-xs">
            {[["Material", product.material], ["Size / capacity", product.capacityOrSize]].map(([label, value]) => <div key={label} className="min-w-0 rounded-xl border border-slate-200 bg-slate-50 p-3"><dt className="text-slate-500">{t(label)}</dt><dd className="mt-1 break-words font-semibold">{value || '—'}</dd></div>)}
          </dl>
          <div className="space-y-2">
            <p className="text-xs font-bold text-slate-700">{t("Colours")}</p>
            <div className="flex flex-wrap gap-2">
              {active.map(sku => <button key={sku.id} type="button" aria-pressed={colourId === sku.id} data-testid="catalog-gallery-colour" data-sku-code={sku.skuCode}
                onClick={() => {
                  setColourId(sku.id);
                  const match = images.findIndex(image => image.id === sku.imageId || (!!sku.imageUrl && image.url === sku.imageUrl));
                  if (match >= 0) { setIndex(match); setNotice(''); }
                  else { setIndex(0); setNotice('No colour-specific image is available. Showing the product image.'); }
                }}
                className={`flex min-h-10 max-w-full items-center gap-2 rounded-full border px-3 py-1.5 text-xs ${colourId === sku.id ? 'border-[#ff681e] bg-[#fff7f2]' : 'border-slate-200'}`}>
                <span className="h-4 w-4 shrink-0 rounded-full border border-slate-300" style={{ backgroundColor: sku.colorHex }} /><span className="break-words">{customerContent(locale, sku.colorNameEn, sku.colorName)}</span>
              </button>)}
            </div>
            {notice && <p role="status" className="text-xs text-slate-500">{t(notice)}</p>}
            {selectedSku && <p className="text-xs text-slate-600">{selectedSku.skuCode} · {customerMessage(locale, '{count} PCS available', {count: selectedSku.available})}</p>}
          </div>
          <button type="button" disabled={!canOrder} onClick={event => { event.currentTarget.focus({ preventScroll: true }); onOrder(); }} data-testid="catalog-gallery-order" className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#ff681e] px-4 text-sm font-bold text-white hover:bg-[#e95b15] disabled:cursor-not-allowed disabled:opacity-50">
            <ShoppingBag className="h-4 w-4" /> {canOrder ? t("Order now") : t("Restocking")}
          </button>
          <p className="text-xs text-slate-500">{t("MOQ: 10 PCS per SKU. Order requests do not reserve stock.")}</p>
        </div>
      </div>
    </section>
  );
};
