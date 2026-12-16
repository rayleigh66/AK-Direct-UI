import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ClipboardPaste,
  History,
  Minus,
  Plus,
  RefreshCw,
  Search,
  ShoppingCart,
  Trash2,
} from 'lucide-react';
import type { AuthUserDto } from '../../../auth/api';
import { useCustomerLanguage } from '../../../i18n/customerLanguage';
import {
  customerContent,
  customerDate,
  customerText,
  customerUsd,
  type CustomerLocale,
} from '../../../i18n/customerMessages';
import { customerErrorMessage } from '../../../i18n/customerErrors';
import { useInternalLanguage } from '../../internalLanguage';
import { listCustomerProducts } from '../../api';
import {
  addCustomerQuickOrderToCart,
  getCustomerQuickOrderReorder,
  getMyCartRevision,
  getSalesQuickOrderReorder,
  previewCustomerQuickOrder,
  previewCustomerQuickOrderList,
  previewSalesQuickOrder,
  previewSalesQuickOrderList,
} from '../../api/v1Analytics';
import { listCompanyOptionsForSales } from '../../api/v1Ops';
import type { CustomerProductDto } from '../../types';
import type {
  QuickOrderImportRowErrorDto,
  QuickOrderItemInput,
  QuickOrderLineDto,
  QuickOrderListImportPreviewDto,
  QuickOrderPreviewDto,
  QuickOrderReasonDto,
} from '../../typesV1Analytics';
import type { CustomerCompanyOptionDto } from '../../typesV1Ops';
import { PageHeader } from '../../components/v1Ops/PageHeader';
import { SectionCard } from '../../components/v1Ops/SectionCard';
import { Tabs } from '../../components/v1Ops/Tabs';
import { DataTable } from '../../components/v1Ops/DataTable';
import { StatusBadge } from '../../components/v1Ops/StatusBadge';
import { EmptyState, ErrorState, InlineAlert, PermissionNotice } from '../../components/v1Ops/states';
import { errorCode, errorDetails, errorTechnical, opsErrorMessage } from '../../components/v1Ops/errors';
import { useAsyncData, useDebouncedValue } from '../../components/v1Ops/useAsyncData';
import { formatCents, formatDateOnly } from './period';
import { useRealCart } from '../../cart';

export interface QuickOrderViewProps {
  user: AuthUserDto;
  /** Shell navigation callback receiving an ID-only deep link (e.g. `/?tab=cart`). */
  onNavigate?: (link: string) => void;
  /** Internal (sales/manager/admin) preview: preselect a current customer company. */
  companyId?: string | null;
  /** Called after the customer's shared cart changed (so the shell can refresh the cart badge). */
  onCartChanged?: () => void;
}

type QuickTab = 'reorder' | 'search' | 'paste';

interface SelectionLine {
  skuId: string;
  quantity: number;
}

interface SearchCandidate {
  skuId: string;
  skuCode: string;
  productCode: string;
  productTitle: string;
  productTitleZh: string;
  colorName: string;
  colorNameZh: string;
  brandName: string;
  available: number;
}

const DEFAULT_MOQ = 10;

function useOptionalCart(): ReturnType<typeof useRealCart> | null {
  try {
    return useRealCart();
  } catch {
    return null;
  }
}

function roundUpToMoq(quantity: number, moq = DEFAULT_MOQ): number {
  if (!Number.isFinite(quantity) || quantity <= 0) return moq;
  if (quantity <= moq) return moq;
  return Math.ceil(quantity / moq) * moq;
}

/**
 * P32 quick order (R09-S02 / U05).
 *
 * Customer mode (four languages through `customerMessages`): reorder history,
 * SKU search (authorised published products only) and pasted-list import feed
 * one selection table. Every preview revalidates the CURRENT price, MOQ,
 * available stock, freeze state and brand authorisation — historical paid
 * prices are shown for reference only and never reused. “Add to cart” first
 * checks the whole selection on the server, then applies lines through the
 * authoritative shared-cart service with `expectedRevision`; on
 * `quick_order_blocked` nothing is written and the blocked lines are
 * highlighted; on `cart_revision_conflict` the latest cart is loaded and the
 * customer is asked to review and retry. Lines are not ordered and stock is
 * not reserved until the customer submits an order request from the cart.
 *
 * Internal mode (sales/manager/admin with `analytics.read`): read-only preview
 * for a currently assigned customer — same current-price/stock/MOQ/brand
 * revalidation; only the customer can add lines to the shared cart.
 */
export const QuickOrderView: React.FC<QuickOrderViewProps> = ({ user, onNavigate, companyId, onCartChanged }) => {
  const isCustomer = user.type === 'customer';
  const { t: ti, language } = useInternalLanguage();
  const customer = useCustomerLanguage();
  const zh = language === 'zh';
  const locale: CustomerLocale = customer.locale;
  const cartCtx = isCustomer ? useOptionalCart() : null;

  /** Internal: bilingual; customer: four-language key from customerMessages. */
  const text = useCallback(
    (en: string, zhText: string, params?: Record<string, string | number>): string => {
      if (isCustomer) {
        if (!params) return customerText(locale, en);
        let resolved = customerText(locale, en);
        for (const [key, value] of Object.entries(params)) {
          resolved = resolved.split(`{${key}}`).join(String(value));
        }
        return resolved;
      }
      return ti(en, zhText);
    },
    [isCustomer, locale, ti]
  );

  const can = (permission: string) => user.permissions.includes(permission);
  const canPreviewInternal = isCustomer || can('analytics.read');

  const [tab, setTab] = useState<QuickTab>('reorder');
  const [items, setItems] = useState<SelectionLine[]>([]);
  const [qtyDrafts, setQtyDrafts] = useState<Record<string, string>>({});
  const [qtyErrors, setQtyErrors] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<QuickOrderPreviewDto | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [importErrors, setImportErrors] = useState<QuickOrderImportRowErrorDto[]>([]);
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const [adding, setAdding] = useState(false);
  const [reorderLoading, setReorderLoading] = useState(false);
  const [reorderError, setReorderError] = useState('');
  const [reorderLoaded, setReorderLoaded] = useState(false);

  // Search
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearch = useDebouncedValue(searchQuery, 350);
  const [searchResults, setSearchResults] = useState<SearchCandidate[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState('');

  // Paste / list import
  const [pasteText, setPasteText] = useState('');
  const [pasteBusy, setPasteBusy] = useState(false);
  const [pasteError, setPasteError] = useState('');

  // Internal: customer company selector
  const [selectedCompanyId, setSelectedCompanyId] = useState<string>(companyId ?? '');
  const companiesState = useAsyncData<CustomerCompanyOptionDto[]>(
    () => (isCustomer ? Promise.resolve([]) : listCompanyOptionsForSales()),
    [isCustomer],
    { enabled: !isCustomer && canPreviewInternal }
  );
  const companies = companiesState.data ?? [];
  const effectiveCompanyId = isCustomer ? null : selectedCompanyId || companies[0]?.id || null;

  useEffect(() => {
    if (isCustomer) return;
    if (companyId) {
      setSelectedCompanyId(companyId);
      return;
    }
    if (!selectedCompanyId && companies.length > 0) setSelectedCompanyId(companies[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isCustomer, companyId, companies]);

  const previewRequestRef = useRef(0);

  const applyPreviewToSelection = useCallback((result: QuickOrderPreviewDto) => {
    const nextItems: SelectionLine[] = result.lines.map(line => ({
      skuId: line.skuId,
      quantity: Math.max(1, Math.floor(line.quantity)),
    }));
    setItems(nextItems);
    setQtyDrafts(Object.fromEntries(result.lines.map(line => [line.skuId, String(line.quantity)])));
    setQtyErrors({});
    setPreview(result);
  }, []);

  /* ------------------------------ reorder -------------------------------- */
  const loadReorder = useCallback(async () => {
    if (!canPreviewInternal) return;
    if (!isCustomer && !effectiveCompanyId) return;
    setReorderLoading(true);
    setReorderError('');
    try {
      const result = isCustomer
        ? await getCustomerQuickOrderReorder({ limit: 50 })
        : await getSalesQuickOrderReorder(effectiveCompanyId as string, { limit: 50 });
      setImportErrors([]);
      applyPreviewToSelection(result);
      setReorderLoaded(true);
      setPreviewError('');
    } catch (err) {
      setReorderError(isCustomer ? customerErrorMessage(err, locale, 'Quick order could not be loaded.') : opsErrorMessage(err, ti));
    } finally {
      setReorderLoading(false);
    }
  }, [canPreviewInternal, isCustomer, effectiveCompanyId, applyPreviewToSelection, locale, ti]);

  useEffect(() => {
    if (tab === 'reorder' && !reorderLoaded) void loadReorder();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, reorderLoaded, effectiveCompanyId]);

  /* ------------------------------ preview effect -------------------------- */
  const triggerPreview = useCallback(async () => {
    if (!canPreviewInternal) return;
    if (!isCustomer && !effectiveCompanyId) return;
    if (items.length === 0) {
      setPreview(null);
      setPreviewError('');
      setPreviewLoading(false);
      return;
    }
    const requestId = ++previewRequestRef.current;
    setPreviewLoading(true);
    setPreviewError('');
    try {
      const result = isCustomer
        ? await previewCustomerQuickOrder(items)
        : await previewSalesQuickOrder(effectiveCompanyId as string, items);
      if (requestId !== previewRequestRef.current) return;
      setPreview(result);
    } catch (err) {
      if (requestId !== previewRequestRef.current) return;
      setPreview(null);
      if (isCustomer) {
        const code = errorCode(err);
        if (code === 'account_inactive' || code === 'customer_inactive' || code === 'company_inactive') {
          setPreviewError(customerErrorMessage(err, locale, 'Quick order could not be loaded.'));
        } else if (code === 'invalid_quantity' || code === 'invalid_items') {
          setPreviewError(customerText(locale, 'Quantity must be a whole number of at least {count}.').split('{count}').join(String(DEFAULT_MOQ)));
        } else {
          setPreviewError(customerErrorMessage(err, locale, 'Quick order could not be loaded.'));
        }
      } else {
        setPreviewError(opsErrorMessage(err, ti));
      }
    } finally {
      if (requestId === previewRequestRef.current) setPreviewLoading(false);
    }
  }, [canPreviewInternal, isCustomer, effectiveCompanyId, items, locale, ti]);

  useEffect(() => {
    if (items.length === 0) {
      previewRequestRef.current += 1;
      return;
    }
    const timer = window.setTimeout(() => {
      void triggerPreview();
    }, 350);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);

  /* ------------------------------ SKU search ------------------------------ */
  useEffect(() => {
    if (tab !== 'search') return;
    const query = debouncedSearch.trim();
    if (query.length < 2) {
      setSearchResults([]);
      setSearchError('');
      setSearchLoading(false);
      return;
    }
    let cancelled = false;
    setSearchLoading(true);
    setSearchError('');
    listCustomerProducts({ search: query })
      .then((products: CustomerProductDto[]) => {
        if (cancelled) return;
        const rows: SearchCandidate[] = [];
        for (const product of products) {
          for (const sku of product.skus ?? []) {
            if (sku.sellableStatus !== 'active') continue;
            rows.push({
              skuId: sku.id,
              skuCode: sku.skuCode,
              productCode: product.productCode,
              productTitle: product.titleEn || product.title,
              productTitleZh: product.title,
              colorName: sku.colorNameEn || sku.colorName,
              colorNameZh: sku.colorName,
              brandName: product.brandName,
              available: sku.available,
            });
          }
        }
        setSearchResults(rows.slice(0, 60));
      })
      .catch(err => {
        if (cancelled) return;
        setSearchResults([]);
        setSearchError(isCustomer ? customerErrorMessage(err, locale, 'Quick order could not be loaded.') : opsErrorMessage(err, ti));
      })
      .finally(() => {
        if (!cancelled) setSearchLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tab, debouncedSearch, locale, ti, isCustomer]);

  const isInSelection = (skuId: string) => items.some(item => item.skuId === skuId);

  const addSkuToSelection = (skuId: string) => {
    setNotice('');
    setActionError('');
    setItems(current => {
      if (current.some(item => item.skuId === skuId)) return current;
      return [...current, { skuId, quantity: DEFAULT_MOQ }];
    });
    setQtyDrafts(current => (current[skuId] !== undefined ? current : { ...current, [skuId]: String(DEFAULT_MOQ) }));
    setQtyErrors(current => {
      if (!(skuId in current)) return current;
      const next = { ...current };
      delete next[skuId];
      return next;
    });
  };

  /* ------------------------------ paste import ---------------------------- */
  const checkPastedList = async () => {
    if (pasteBusy || !canPreviewInternal) return;
    const raw = pasteText.trim();
    setPasteError('');
    setNotice('');
    setActionError('');
    if (!raw) {
      setPasteError(isCustomer ? customerText(locale, 'The list is empty. Paste at least one SKU code.') : ti('The list is empty. Paste at least one SKU code.', '清单为空，请至少粘贴一个 SKU 编码。'));
      return;
    }
    if (!isCustomer && !effectiveCompanyId) return;
    setPasteBusy(true);
    try {
      const result: QuickOrderListImportPreviewDto = isCustomer
        ? await previewCustomerQuickOrderList({ text: raw })
        : await previewSalesQuickOrderList(effectiveCompanyId as string, { text: raw });
      setImportErrors(result.importErrors ?? []);
      setPreviewError('');
      applyPreviewToSelection(result);
      setNotice('');
    } catch (err) {
      setPasteError(
        isCustomer
          ? customerErrorMessage(err, locale, 'The list could not be checked. Please retry.')
          : opsErrorMessage(err, ti)
      );
    } finally {
      setPasteBusy(false);
    }
  };

  /* ------------------------------ selection edits ------------------------- */
  const setLineQuantity = (skuId: string, raw: string) => {
    setQtyDrafts(current => ({ ...current, [skuId]: raw }));
    setNotice('');
    setActionError('');
    const line = preview?.lines.find(entry => entry.skuId === skuId);
    const moq = line?.moq ?? line?.minQuantity ?? DEFAULT_MOQ;
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) {
      setQtyErrors(current => ({
        ...current,
        [skuId]: isCustomer
          ? customerText(locale, 'Quantity must be a whole number of at least {count}.').split('{count}').join(String(moq))
          : ti('Quantity must be a whole number of at least {count}.', '数量必须为不小于 {count} 的整数。').split('{count}').join(String(moq)),
      }));
      return;
    }
    const quantity = Number(trimmed);
    if (!Number.isInteger(quantity) || quantity < 1) {
      setQtyErrors(current => ({
        ...current,
        [skuId]: isCustomer
          ? customerText(locale, 'Quantity must be a whole number of at least {count}.').split('{count}').join(String(moq))
          : ti('Quantity must be a whole number of at least {count}.', '数量必须为不小于 {count} 的整数。').split('{count}').join(String(moq)),
      }));
      return;
    }
    setQtyErrors(current => {
      if (!(skuId in current)) return current;
      const next = { ...current };
      delete next[skuId];
      return next;
    });
    // Below-MOQ values are still sent to the server so the current MOQ rule is
    // reported by the authoritative preview (rather than silently changing the
    // customer's number).
    setItems(current => current.map(item => (item.skuId === skuId ? { ...item, quantity } : item)));
  };

  const stepQuantity = (skuId: string, direction: 1 | -1) => {
    const line = preview?.lines.find(entry => entry.skuId === skuId);
    const moq = line?.moq ?? line?.minQuantity ?? DEFAULT_MOQ;
    const current = items.find(item => item.skuId === skuId)?.quantity ?? moq;
    const next = Math.max(moq, current + direction * moq);
    setQtyErrors(cur => {
      if (!(skuId in cur)) return cur;
      const copy = { ...cur };
      delete copy[skuId];
      return copy;
    });
    setQtyDrafts(cur => ({ ...cur, [skuId]: String(next) }));
    setItems(cur => cur.map(item => (item.skuId === skuId ? { ...item, quantity: next } : item)));
  };

  const removeLine = (skuId: string) => {
    setItems(current => current.filter(item => item.skuId !== skuId));
    setQtyDrafts(current => {
      const next = { ...current };
      delete next[skuId];
      return next;
    });
    setQtyErrors(current => {
      if (!(skuId in current)) return current;
      const next = { ...current };
      delete next[skuId];
      return next;
    });
    setNotice('');
    setActionError('');
  };

  const clearSelection = () => {
    setItems([]);
    setQtyDrafts({});
    setQtyErrors({});
    setPreview(null);
    setPreviewError('');
    setImportErrors([]);
    setNotice('');
    setActionError('');
  };

  /* ------------------------------ add to cart ----------------------------- */
  const handleAddToCart = async () => {
    if (!isCustomer || adding || !preview) return;
    setNotice('');
    setActionError('');
    if (items.length === 0) {
      setActionError(customerText(locale, 'Select at least one SKU to preview current prices.'));
      return;
    }
    if (Object.keys(qtyErrors).length > 0) {
      setActionError(customerText(locale, 'Fix the blocked lines or remove them before adding to the cart.'));
      return;
    }
    if (!preview.totals.allEligible) {
      setActionError(customerText(locale, 'Fix the blocked lines or remove them before adding to the cart.'));
      return;
    }
    setAdding(true);
    try {
      // Always read the latest revision so the shared cart is not overwritten
      // based on a stale in-memory copy.
      const cart = await getMyCartRevision();
      const result = await addCustomerQuickOrderToCart({ expectedRevision: cart.revision, items });
      setNotice(
        text('Added to the shared cart ({count} lines). Review the cart and submit an order request when ready.', '已加入共享购物车（{count} 行）。请核对购物车，确认无误后提交订单申请。', {
          count: result.addedSkuIds.length,
        })
      );
      setItems([]);
      setQtyDrafts({});
      setQtyErrors({});
      setPreview(null);
      setImportErrors([]);
      setPasteText('');
      try {
        await cartCtx?.refresh?.();
      } catch {
        /* the shell badge will refresh on the next cart view */
      }
      onCartChanged?.();
    } catch (err) {
      const code = errorCode(err);
      if (code === 'quick_order_blocked') {
        const blockedPreview = errorDetails(err).preview as QuickOrderPreviewDto | undefined;
        if (blockedPreview && Array.isArray(blockedPreview.lines)) {
          setPreview(blockedPreview);
          setItems(blockedPreview.lines.map(line => ({ skuId: line.skuId, quantity: line.quantity })));
          setQtyDrafts(Object.fromEntries(blockedPreview.lines.map(line => [line.skuId, String(line.quantity)])));
        }
        setActionError(customerText(locale, 'Some lines cannot be added at current prices or stock. Nothing was added; review the highlighted lines.'));
      } else if (code === 'cart_revision_conflict') {
        setActionError(customerText(locale, 'The cart changed in another session. The latest cart was loaded; review and add again.'));
        try {
          await cartCtx?.refresh?.();
        } catch {
          /* ignore refresh failure */
        }
        onCartChanged?.();
        void triggerPreview();
      } else if (code === 'account_inactive' || code === 'customer_inactive' || code === 'company_inactive') {
        setActionError(customerErrorMessage(err, locale, 'Quick order could not be loaded.'));
      } else {
        setActionError(customerErrorMessage(err, locale, 'Quick order could not be loaded.'));
      }
    } finally {
      setAdding(false);
    }
  };

  /* ------------------------------ display helpers ------------------------- */
  const lineOf = (skuId: string): QuickOrderLineDto | undefined => preview?.lines.find(line => line.skuId === skuId);
  const productName = (line: QuickOrderLineDto): string =>
    isCustomer
      ? customerContent(locale, line.productTitleEn || line.productTitle, line.productTitle)
      : zh
        ? line.productTitle
        : line.productTitleEn || line.productTitle;
  const colorName = (line: QuickOrderLineDto): string =>
    isCustomer
      ? customerContent(locale, line.colorNameEn || line.colorName, line.colorName)
      : zh
        ? line.colorName
        : line.colorNameEn || line.colorName;
  const money = (cents: number | null | undefined): string =>
    cents === null || cents === undefined ? '—' : isCustomer ? customerUsd(locale, cents) : formatCents(cents);
  const dateLabel = (value: string | null | undefined): string =>
    !value ? '—' : isCustomer ? customerDate(locale, value) : formatDateOnly(value);

  const reasonText = (reason: QuickOrderReasonDto, line: QuickOrderLineDto): string => {
    const moq = line.moq ?? line.minQuantity ?? DEFAULT_MOQ;
    const map: Record<string, { en: string; zh: string }> = {
      sku_not_found: { en: 'This SKU is no longer available.', zh: '该 SKU 已不可订购。' },
      product_unavailable: { en: 'This product is no longer available.', zh: '该商品已不可订购。' },
      brand_not_authorized: { en: 'This product is not authorised for your company.', zh: '贵企业未获授权订购该商品。' },
      sku_unavailable: { en: 'This SKU is discontinued.', zh: '该 SKU 已停售。' },
      sku_frozen: { en: 'This SKU is temporarily frozen and cannot be ordered.', zh: '该 SKU 暂时冻结，无法订购。' },
      insufficient_stock: { en: 'Not enough stock is available for the requested quantity.', zh: '当前可售库存不足以满足所需数量。' },
      below_moq: { en: 'The quantity is below the minimum order quantity (MOQ {moq} PCS).', zh: '数量低于最小起订量（MOQ {moq} PCS）。' },
      price_unavailable: { en: 'The current price is not available for this SKU. Please contact your sales representative.', zh: '该 SKU 当前暂无可用价格，请联系业务员。' },
    };
    const known = map[reason.code];
    if (!known) {
      return isCustomer ? customerText(locale, 'This line cannot be ordered right now.') : ti('This line cannot be ordered right now.', '该行当前无法订购。');
    }
    let resolved = isCustomer ? customerText(locale, known.en) : ti(known.en, known.zh);
    resolved = resolved.split('{moq}').join(String(moq));
    return resolved;
  };

  const lineReasons = (line: QuickOrderLineDto): string[] => {
    const out = line.reasons.map(reason => reasonText(reason, line));
    if (line.pricingBlockers.length > 0 && !line.reasons.some(reason => reason.code === 'price_unavailable')) {
      out.push(
        isCustomer
          ? customerText(locale, 'This line cannot be ordered at the current price. Please contact your sales representative.')
          : ti('This line cannot be ordered at the current price. Please contact your sales representative.', '该行按当前价格无法订购，请联系业务员。')
      );
    }
    return out;
  };

  const importErrorMessage = (message: string, row: number): string => {
    const unknown = /^Unknown SKU code: (.+)\.$/.exec(message);
    if (unknown) {
      return isCustomer
        ? customerText(locale, 'Unknown SKU code: {sku}.').split('{sku}').join(unknown[1])
        : ti('Unknown SKU code: {sku}.', '未知 SKU 编码：{sku}。').split('{sku}').join(unknown[1]);
    }
    if (/^Invalid SKU code format\.$/.test(message)) {
      return isCustomer ? customerText(locale, 'Invalid SKU code format.') : ti('Invalid SKU code format.', 'SKU 编码格式无效。');
    }
    if (/^Invalid quantity\.$/.test(message)) {
      return isCustomer ? customerText(locale, 'Invalid quantity.') : ti('Invalid quantity.', '数量无效。');
    }
    if (/^No valid import rows/i.test(message)) {
      return isCustomer ? customerText(locale, 'The list is empty. Paste at least one SKU code.') : ti('The list is empty. Paste at least one SKU code.', '清单为空，请至少粘贴一个 SKU 编码。');
    }
    return isCustomer
      ? customerText(locale, 'Row {row} could not be imported.').split('{row}').join(String(row))
      : ti('Row {row} could not be imported.', '第 {row} 行无法导入。').split('{row}').join(String(row));
  };

  const priceSourceNote = (line: QuickOrderLineDto): string | null => {
    if (!line.priceSource) return null;
    if (line.priceSource === 'promotion_stacked' || line.priceSource === 'promotion') {
      return isCustomer ? customerText(locale, 'Promotion applied') : ti('Promotion applied', '已应用促销');
    }
    if (line.priceSource === 'tier') {
      return isCustomer ? customerText(locale, 'Tier discount applied') : ti('Tier discount applied', '已应用等级折扣');
    }
    return null;
  };

  const selectedLines = items.map(item => ({ item, line: lineOf(item.skuId) }));
  const localQtyErrorCount = Object.keys(qtyErrors).length;
  const allEligible = Boolean(preview && preview.totals.allEligible && localQtyErrorCount === 0 && items.length > 0);
  const blockedCount = preview ? preview.totals.blockedLines + localQtyErrorCount : localQtyErrorCount;
  const eligibleCount = preview ? preview.totals.eligibleLines : 0;

  const nonCustomer = !isCustomer;
  if (nonCustomer && !canPreviewInternal) {
    return (
      <PermissionNotice
        required="analytics.read"
        testId="quick-order-permission-notice"
        message={ti(
          'The sales quick-order preview requires analytics.read and a currently assigned customer. Only the customer can add lines to the shared cart.',
          '销售快速订货预览需要 analytics.read 权限及当前归属客户；仅客户本人可将行加入共享购物车。'
        )}
      />
    );
  }

  if (nonCustomer && companiesState.error && !effectiveCompanyId) {
    return (
      <ErrorState
        title={ti('Customers could not be loaded', '客户列表加载失败')}
        message={opsErrorMessage(companiesState.error, ti)}
        technicalDetail={errorTechnical(companiesState.error)}
        onRetry={companiesState.reload}
        testId="quick-order-company-error"
      />
    );
  }

  const renderLineActions = (skuId: string) => (
    <button
      type="button"
      onClick={() => removeLine(skuId)}
      aria-label={text('Remove {sku}', '移除 {sku}', { sku: lineOf(skuId)?.skuCode ?? skuId })}
      data-testid={`quick-order-remove-${skuId}`}
      className="fo-btn inline-flex min-h-[36px] items-center gap-1 !px-2.5 !text-[11px]"
    >
      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
      {text('Remove', '移除')}
    </button>
  );

  return (
    <div data-testid="quick-order-view" data-mode={isCustomer ? 'customer' : 'sales'} className="space-y-4">
      <PageHeader
        title={
          isCustomer
            ? text('Quick order', '快速订货')
            : text('Quick order preview (sales)', '快速订货预览（销售）')
        }
        eyebrow={isCustomer ? text('P32 · Quick order', 'P32 · 快速订货') : text('Read-only preview', '只读预览')}
        description={
          isCustomer
            ? text(
                'Order faster by reordering history, searching SKUs or pasting a list. Current prices, MOQ, stock and brand authorisation are rechecked on every preview and when adding to the cart; historical prices are never reused.',
                '可通过历史复购、搜索 SKU 或粘贴清单快速订货。每次预览及加入购物车时都会重新校验当前价格、起订量、库存与品牌授权；不沿用历史成交价。'
              )
            : text(
                'Read-only preview for a current customer. Only the customer can add lines to the shared cart.',
                '当前客户的只读预览；仅客户本人可将行加入共享购物车。'
              )
        }
        meta={
          <>
            {isCustomer ? (
              <span className="inline-flex items-center gap-1" data-testid="quick-order-mode-note">
                <ShoppingCart className="h-3.5 w-3.5" aria-hidden="true" />
                {text(
                  'Prices are current reference prices; final prices are confirmed by sales. Submitting an order request does not reserve stock.',
                  '以上为当前参考价，最终价格由业务员确认；提交订单申请不锁定库存。'
                )}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1" data-testid="quick-order-mode-note">
                <Search className="h-3.5 w-3.5" aria-hidden="true" />
                {text('Read-only preview', '只读预览')} ·{' '}
                {text(
                  'The customer adds these lines to the shared cart; current prices, MOQ, stock and brand authorisation are rechecked by the server.',
                  '由客户本人将这些行加入共享购物车；服务端会重新校验当前价格、起订量、库存与品牌授权。'
                )}
              </span>
            )}
          </>
        }
        actions={
          <>
            {!isCustomer && (
              <label className="block text-[11px] font-semibold text-[var(--muted)]">
                {ti('Customer company', '客户企业')}
                <select
                  value={effectiveCompanyId ?? ''}
                  onChange={event => {
                    setSelectedCompanyId(event.target.value);
                    setItems([]);
                    setQtyDrafts({});
                    setQtyErrors({});
                    setPreview(null);
                    setPreviewError('');
                    setImportErrors([]);
                    setReorderLoaded(false);
                    setReorderError('');
                    setNotice('');
                    setActionError('');
                  }}
                  data-testid="quick-order-company"
                  className="fo-input mt-0.5 !h-10 !min-h-[40px] !w-auto min-w-[200px] !py-1 !text-[11px]"
                >
                  {companies.length === 0 && <option value="">{ti('No current customers to preview.', '暂无可预览的当前归属客户。')}</option>}
                  {companies.map(company => (
                    <option key={company.id} value={company.id}>
                      {(company.customerCode ?? company.companyCode ?? company.id) + ' · ' + (company.shortName ?? company.id)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button
              type="button"
              onClick={() => {
                setNotice('');
                setActionError('');
                if (tab === 'reorder' && isCustomer) {
                  void loadReorder();
                } else if (items.length > 0) {
                  void triggerPreview();
                } else if (tab === 'reorder') {
                  setReorderLoaded(false);
                  void loadReorder();
                }
              }}
              disabled={previewLoading || reorderLoading}
              data-testid="quick-order-refresh"
              className="fo-btn inline-flex min-h-[42px] items-center gap-1.5 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${previewLoading || reorderLoading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
              {text('Refresh', '刷新')}
            </button>
          </>
        }
      />

      {notice && (
        <InlineAlert tone="success" live="polite" testId="quick-order-notice">
          {notice}
          {isCustomer && (
            <div className="mt-1.5">
              <button
                type="button"
                onClick={() => {
                  if (onNavigate) onNavigate('/?tab=cart');
                  else window.location.assign('/?tab=cart');
                }}
                data-testid="quick-order-review-cart"
                className="fo-btn fo-btn-primary inline-flex min-h-[36px] items-center gap-1 !px-2.5 !text-[11px]"
              >
                {text('Review cart', '查看购物车')}
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
        </InlineAlert>
      )}
      {actionError && (
        <InlineAlert tone="danger" live="assertive" testId="quick-order-error">
          {actionError}
        </InlineAlert>
      )}

      {!isCustomer && companies.length === 0 && !companiesState.loading && (
        <EmptyState
          icon={<Search className="h-5 w-5" />}
          title={ti('No current customers to preview.', '暂无可预览的当前归属客户。')}
          description={ti(
            'Quick-order preview is available for customers currently assigned to you. After a transfer the former owner can no longer preview that customer.',
            '仅可为当前归属你负责的客户预览快速订货；客户转交后原负责人无法再预览。'
          )}
          testId="quick-order-no-companies"
        />
      )}

      {(!nonCustomer || effectiveCompanyId) && (
        <>
          <Tabs
            tabs={[
              { key: 'reorder', label: text('Reorder history', '历史复购'), testId: 'quick-order-tab-reorder' },
              { key: 'search', label: text('Search SKUs', '搜索 SKU'), testId: 'quick-order-tab-search' },
              { key: 'paste', label: text('Paste a list', '粘贴清单'), testId: 'quick-order-tab-paste' },
            ]}
            active={tab}
            onChange={next => {
              setTab(next as QuickTab);
              setNotice('');
              setActionError('');
            }}
            ariaLabel={text('Quick order sources', '快速订货来源')}
            testId="quick-order-tabs"
          />

          {/* ------------------------------ Reorder ------------------------- */}
          {tab === 'reorder' && (
            <div role="tabpanel" id="v1ops-panel-reorder" aria-labelledby="v1ops-tab-reorder" className="space-y-3" data-testid="quick-order-reorder-panel">
              {reorderError ? (
                <ErrorState
                  title={text('Quick order could not be loaded.', '快速订货加载失败。')}
                  message={reorderError}
                  onRetry={() => void loadReorder()}
                  testId="quick-order-reorder-error"
                />
              ) : reorderLoading && !reorderLoaded ? (
                <div className="fo-card py-10 text-center text-xs text-[var(--muted)]" data-testid="quick-order-reorder-loading">
                  {text('Loading quick order…', '正在加载快速订货…')}
                </div>
              ) : reorderLoaded && items.length === 0 && !preview ? (
                <EmptyState
                  icon={<History className="h-5 w-5" />}
                  title={text('No confirmed orders yet.', '暂无已确认订单。')}
                  description={text('Your confirmed order history will appear here for quick reordering.', '已确认的订单会显示在这里，便于快速复购。')}
                  action={{
                    label: text('Search SKUs', '搜索 SKU'),
                    onClick: () => setTab('search'),
                    testId: 'quick-order-reorder-empty-search',
                  }}
                  testId="quick-order-reorder-empty"
                />
              ) : (
                <InlineAlert tone="info" testId="quick-order-reorder-note">
                  {text(
                    'Reorder suggestions come from your latest confirmed order per SKU and are revalidated at current prices, MOQ, stock and brand authorisation. Last paid price is for reference only and is not reused.',
                    '复购建议来自每个 SKU 最近一次已确认订单，并按当前价格、起订量、库存与品牌授权重新校验。上次成交价仅供参考，不会沿用。'
                  )}
                </InlineAlert>
              )}
            </div>
          )}

          {/* ------------------------------ Search -------------------------- */}
          {tab === 'search' && (
            <div role="tabpanel" id="v1ops-panel-search" aria-labelledby="v1ops-tab-search" className="space-y-3" data-testid="quick-order-search-panel">
              <div className="fo-card p-3 sm:p-4">
                <label htmlFor="quick-order-search-input" className="block text-[11px] font-semibold text-[var(--muted)]">
                  {text('Search by product code, name or colour', '按商品款号、名称或颜色搜索')}
                  <div className="relative mt-1">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" aria-hidden="true" />
                    <input
                      id="quick-order-search-input"
                      type="search"
                      value={searchQuery}
                      onChange={event => setSearchQuery(event.target.value)}
                      placeholder={text('Search authorised published products by product code, name or colour.', '按商品款号、名称或颜色搜索已授权且已发布的商品。')}
                      data-testid="quick-order-search-input"
                      className="fo-input !pl-8"
                      autoComplete="off"
                    />
                  </div>
                </label>
                <p className="mt-1.5 text-[10px] leading-relaxed text-[var(--muted)]">
                  {text(
                    'Only products that are published and authorised for your company are searchable. The MOQ is applied as the default quantity; current price and stock are shown after adding to the selection below.',
                    '仅可搜索已发布且贵企业已获授权的商品；默认按起订量填入数量；加入下方待订清单后显示当前价格与库存。'
                  )}
                </p>
              </div>
              {searchError && (
                <InlineAlert tone="danger" live="assertive" testId="quick-order-search-error">
                  {searchError}
                </InlineAlert>
              )}
              {searchLoading ? (
                <div className="fo-card py-8 text-center text-xs text-[var(--muted)]" data-testid="quick-order-search-loading">
                  {text('Searching…', '搜索中…')}
                </div>
              ) : debouncedSearch.trim().length < 2 ? (
                <div className="fo-card py-6 text-center text-xs text-[var(--muted)]" data-testid="quick-order-search-hint">
                  {text('Search authorised published products by product code, name or colour.', '按商品款号、名称或颜色搜索已授权且已发布的商品。')}
                </div>
              ) : searchResults.length === 0 && !searchError ? (
                <EmptyState
                  icon={<Search className="h-5 w-5" />}
                  title={text('No matching SKUs are available for your company.', '贵企业暂无可匹配的 SKU。')}
                  description={text('Try another product code, name or colour. Only authorised published products are searchable.', '可尝试其他款号、名称或颜色；仅可搜索已授权且已发布的商品。')}
                  testId="quick-order-search-empty"
                />
              ) : (
                <ul className="space-y-2" data-testid="quick-order-search-results">
                  {searchResults.map(candidate => {
                    const inSelection = isInSelection(candidate.skuId);
                    return (
                      <li key={candidate.skuId} data-testid={`quick-order-result-${candidate.skuId}`} className="fo-card flex flex-wrap items-center justify-between gap-3 p-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="min-w-0 break-words text-sm font-bold">
                              {isCustomer
                                ? customerContent(locale, candidate.productTitle, candidate.productTitleZh)
                                : zh
                                  ? candidate.productTitleZh
                                  : candidate.productTitle}
                            </span>
                            <span className="rounded bg-[var(--subtle-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--ink-soft)]">
                              {isCustomer
                                ? customerContent(locale, candidate.colorName, candidate.colorNameZh)
                                : zh
                                  ? candidate.colorNameZh
                                  : candidate.colorName}
                            </span>
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-[var(--muted)]">
                            <span className="font-mono">{candidate.skuCode}</span>
                            <span>{candidate.productCode}</span>
                            <span>{candidate.brandName}</span>
                            <span>
                              {text('MOQ {count}', '起订量 {count}', { count: DEFAULT_MOQ })} ·{' '}
                              {text('Available: {count} PCS', '可售：{count} PCS', { count: candidate.available })}
                            </span>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => addSkuToSelection(candidate.skuId)}
                          disabled={inSelection}
                          aria-label={text('Add {sku} to selection', '将 {sku} 加入待订清单', { sku: candidate.skuCode })}
                          data-testid={`quick-order-add-${candidate.skuId}`}
                          className={`fo-btn inline-flex min-h-[38px] items-center gap-1.5 !px-3 !text-[11px] disabled:opacity-50 ${
                            inSelection ? '' : 'fo-btn-primary'
                          }`}
                        >
                          {inSelection ? <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" /> : <Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                          {inSelection ? text('Added to selection', '已加入待订清单') : text('Add to selection', '加入待订清单')}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}

          {/* ------------------------------ Paste --------------------------- */}
          {tab === 'paste' && (
            <div role="tabpanel" id="v1ops-panel-paste" aria-labelledby="v1ops-tab-paste" className="space-y-3" data-testid="quick-order-paste-panel">
              <SectionCard
                title={text('Paste a list', '粘贴清单')}
                description={text(
                  'Paste one SKU per line as SKU,quantity (quantity optional, defaults to MOQ 10). Maximum 500 rows. Lines starting with # and header rows are ignored.',
                  '每行一个 SKU，可写为“SKU,数量”（数量可省略，默认按起订量 10 计）。最多 500 行；以 # 开头的行与表头行会被忽略。'
                )}
                testId="quick-order-paste-card"
              >
                <label htmlFor="quick-order-paste-input" className="sr-only">
                  {text('Paste a list', '粘贴清单')}
                </label>
                <textarea
                  id="quick-order-paste-input"
                  value={pasteText}
                  onChange={event => setPasteText(event.target.value)}
                  rows={6}
                  placeholder={'SKU-CODE-001,10\nSKU-CODE-002,20\n# comment'}
                  data-testid="quick-order-paste-input"
                  className="fo-input min-h-[140px] resize-y font-mono text-xs"
                  spellCheck={false}
                  autoComplete="off"
                />
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void checkPastedList()}
                    disabled={pasteBusy}
                    data-testid="quick-order-paste-check"
                    className="fo-btn fo-btn-primary inline-flex min-h-[42px] items-center gap-1.5 disabled:opacity-50"
                  >
                    {pasteBusy ? <RefreshCw className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <ClipboardPaste className="h-4 w-4" aria-hidden="true" />}
                    {pasteBusy ? text('Checking current prices…', '正在核对当前价格…') : text('Check list', '校验清单')}
                  </button>
                  <span className="text-[10px] text-[var(--muted)]">
                    {text(
                      'The pasted list is parsed and priced by the server; malformed, unknown or duplicate rows are reported below and are not added.',
                      '粘贴清单由服务端解析并按当前价核价；格式错误、未知或重复行会在下方提示且不会加入清单。'
                    )}
                  </span>
                </div>
                {pasteError && (
                  <div role="alert" data-testid="quick-order-paste-error" className="mt-2">
                    <InlineAlert tone="danger">{pasteError}</InlineAlert>
                  </div>
                )}
                {importErrors.length > 0 && (
                  <div className="mt-3" data-testid="quick-order-import-errors">
                    <InlineAlert tone="warning" title={text('Import errors ({count})', '导入错误（{count}）', { count: importErrors.length })}>
                      <ul className="mt-1 list-disc space-y-0.5 pl-5">
                        {importErrors.map((error, index) => (
                          <li key={`${error.row}-${index}`} data-testid={`quick-order-import-error-${error.row}`}>
                            {text('Row {row}: {message}', '第 {row} 行：{message}', {
                              row: error.row,
                              message: importErrorMessage(error.message, error.row),
                            })}
                          </li>
                        ))}
                      </ul>
                    </InlineAlert>
                  </div>
                )}
              </SectionCard>
            </div>
          )}

          {/* ------------------------------ Selection & preview -------------- */}
          <section className="fo-card space-y-3 p-3 sm:p-4" data-testid="quick-order-selection" aria-label={text('Your selection', '待订清单')}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-bold">{text('Your selection', '待订清单')}</h2>
                {items.length > 0 && (
                  <span className="rounded-full bg-[var(--orange-pale)] px-2 py-0.5 text-[10px] font-bold text-[var(--orange-deep)]" data-testid="quick-order-line-count">
                    {items.length}
                  </span>
                )}
                {previewLoading && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-[var(--muted)]" data-testid="quick-order-preview-loading" role="status">
                    <RefreshCw className="h-3 w-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                    {text('Checking current prices…', '正在核对当前价格…')}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void triggerPreview()}
                  disabled={previewLoading || items.length === 0}
                  data-testid="quick-order-recheck"
                  className="fo-btn inline-flex min-h-[38px] items-center gap-1.5 !text-[11px] disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${previewLoading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
                  {text('Recheck prices', '重新核价')}
                </button>
                {items.length > 0 && (
                  <button
                    type="button"
                    onClick={clearSelection}
                    data-testid="quick-order-clear"
                    className="fo-btn inline-flex min-h-[38px] items-center gap-1.5 !text-[11px]"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    {text('Clear selection', '清空待订清单')}
                  </button>
                )}
              </div>
            </div>

            {previewError && (
              <InlineAlert
                tone="danger"
                live="assertive"
                testId="quick-order-preview-error"
                action={
                  <button type="button" onClick={() => void triggerPreview()} className="fo-btn min-h-[34px] !text-[11px]">
                    {text('Retry', '重试')}
                  </button>
                }
              >
                {previewError}
              </InlineAlert>
            )}

            {items.length === 0 ? (
              <EmptyState
                icon={<ShoppingCart className="h-5 w-5" />}
                title={text('Select at least one SKU to preview current prices.', '请至少选择一个 SKU 以核对当前价格。')}
                description={text(
                  'Use reorder history, SKU search or a pasted list to add lines. Current price, MOQ, stock, freeze and brand authorisation are always rechecked by the server.',
                  '可通过历史复购、SKU 搜索或粘贴清单添加行；当前价格、起订量、库存、冻结与品牌授权始终由服务端重新校验。'
                )}
                testId="quick-order-selection-empty"
              />
            ) : (
              <DataTable<(typeof selectedLines)[number]>
                testId="quick-order-lines-table"
                caption={text('Your selection', '待订清单')}
                loading={previewLoading && !preview}
                rowKey={entry => entry.item.skuId}
                rowTestId={entry => `quick-order-line-${entry.item.skuId}`}
                columns={[
                  {
                    key: 'item',
                    header: text('Product / SKU', '商品 / SKU'),
                    render: ({ item, line }) => (
                      <div className="min-w-0">
                        <div className="break-words text-xs font-semibold">
                          {line ? productName(line) : item.skuId}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-[var(--muted)]">
                          <span className="font-mono font-semibold">{line?.skuCode ?? item.skuId}</span>
                          {line && <span>{colorName(line)}</span>}
                        </div>
                        {line?.lastOrderedAt && (
                          <div className="mt-0.5 text-[10px] text-[var(--muted)]" data-testid={`quick-order-last-${item.skuId}`}>
                            {text('Last ordered: {date}', '最近订购：{date}', { date: dateLabel(line.lastOrderedAt) })}
                            {line.lastPaidUnitPriceCents !== null && line.lastPaidUnitPriceCents !== undefined
                              ? ` · ${text('Last paid {amount} (reference only)', '上次成交价 {amount}（仅供参考）', { amount: money(line.lastPaidUnitPriceCents) })}`
                              : ''}
                          </div>
                        )}
                      </div>
                    ),
                  },
                  {
                    key: 'price',
                    header: text('Current price', '当前价格'),
                    align: 'right',
                    render: ({ line }) => (
                      <div className="text-right">
                        <div className="tabular-nums text-xs font-semibold" data-testid={`quick-order-price-${line?.skuId ?? 'x'}`}>
                          {line ? money(line.unitPriceCents) : '—'}
                        </div>
                        {line && priceSourceNote(line) && (
                          <div className="text-[9px] text-[var(--muted)]">{priceSourceNote(line)}</div>
                        )}
                        {line && line.lineTotalCents !== null && (
                          <div className="tabular-nums text-[10px] text-[var(--muted)]">{money(line.lineTotalCents)}</div>
                        )}
                      </div>
                    ),
                  },
                  {
                    key: 'moq',
                    header: text('MOQ', '起订量'),
                    align: 'right',
                    hideOnMobile: true,
                    render: ({ line }) => (
                      <span className="tabular-nums text-[11px]">{line ? text('MOQ {count}', '起订量 {count}', { count: line.moq ?? line.minQuantity ?? DEFAULT_MOQ }) : '—'}</span>
                    ),
                  },
                  {
                    key: 'stock',
                    header: text('Available', '可售'),
                    align: 'right',
                    hideOnMobile: true,
                    render: ({ line }) => (
                      <span className="tabular-nums text-[11px]" data-testid={`quick-order-stock-${line?.skuId ?? 'x'}`}>
                        {line ? text('Available: {count} PCS', '可售：{count} PCS', { count: line.stockAvailable }) : '—'}
                      </span>
                    ),
                  },
                  {
                    key: 'quantity',
                    header: text('Quantity', '数量'),
                    render: ({ item, line }) => {
                      const moq = line?.moq ?? line?.minQuantity ?? DEFAULT_MOQ;
                      const value = qtyDrafts[item.skuId] ?? String(item.quantity);
                      const localError = qtyErrors[item.skuId];
                      return (
                        <div className="space-y-1">
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => stepQuantity(item.skuId, -1)}
                              aria-label={`−${moq}`}
                              data-testid={`quick-order-dec-${item.skuId}`}
                              className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-[var(--line)] text-[var(--ink-soft)] hover:bg-[var(--subtle-bg)]"
                            >
                              <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <input
                              type="text"
                              inputMode="numeric"
                              value={value}
                              onChange={event => setLineQuantity(item.skuId, event.target.value)}
                              aria-label={text('Quantity for {sku}', '{sku} 的数量', { sku: line?.skuCode ?? item.skuId })}
                              data-testid={`quick-order-qty-${item.skuId}`}
                              className={`h-9 w-[72px] rounded-lg border px-2 text-center font-mono text-xs ${
                                localError ? 'border-rose-400 bg-rose-50' : 'border-[var(--line)] bg-white'
                              }`}
                            />
                            <button
                              type="button"
                              onClick={() => stepQuantity(item.skuId, 1)}
                              aria-label={`+${moq}`}
                              data-testid={`quick-order-inc-${item.skuId}`}
                              className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-[var(--line)] text-[var(--ink-soft)] hover:bg-[var(--subtle-bg)]"
                            >
                              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                          <div className="text-[10px] text-[var(--muted)]">
                            {text('MOQ {count}', '起订量 {count}', { count: moq })}
                          </div>
                          {(localError || (line && !line.eligible && line.reasons.length > 0 && line.reasons.some(reason => reason.code === 'below_moq'))) && (
                            <div className="text-[10px] font-semibold text-rose-700" data-testid={`quick-order-qty-error-${item.skuId}`}>
                              {localError ??
                                text('The quantity is below the minimum order quantity (MOQ {moq} PCS).', '数量低于最小起订量（MOQ {moq} PCS）。', { moq })}
                            </div>
                          )}
                        </div>
                      );
                    },
                  },
                  {
                    key: 'status',
                    header: text('Status', '状态'),
                    render: ({ line }) => {
                      if (!line) {
                        return <span className="text-[11px] text-[var(--muted)]">{text('Checking current prices…', '正在核对当前价格…')}</span>;
                      }
                      const reasons = lineReasons(line);
                      return (
                        <div className="space-y-1" data-testid={`quick-order-status-${line.skuId}`}>
                          {line.eligible ? (
                            <StatusBadge value="active" label={text('Eligible', '可订')} tone="success" />
                          ) : (
                            <>
                              <StatusBadge value="blocked" label={text('Blocked', '受阻')} tone="danger" />
                              <ul className="list-disc space-y-0.5 pl-4 text-[10px] leading-snug text-rose-800">
                                {reasons.map((reason, index) => (
                                  <li key={index}>{reason}</li>
                                ))}
                              </ul>
                            </>
                          )}
                        </div>
                      );
                    },
                  },
                  {
                    key: 'actions',
                    header: '',
                    align: 'right',
                    render: ({ item }) => renderLineActions(item.skuId),
                  },
                ]}
                rows={selectedLines}
                empty={<EmptyState title={text('Select at least one SKU to preview current prices.', '请至少选择一个 SKU 以核对当前价格。')} testId="quick-order-lines-empty" />}
              />
            )}

            {items.length > 0 && (
              <>
                {selectedLines.some(entry => entry.line?.lastOrderedAt) && (
                  <p className="text-[10px] leading-relaxed text-[var(--muted)]" data-testid="quick-order-history-note">
                    {text('Last paid price is for reference only and is not reused.', '上次成交价仅供参考，不会沿用。')}
                  </p>
                )}
                <div
                  className="sticky bottom-0 z-10 -mx-1 space-y-2 rounded-xl border border-[var(--line)] bg-white/95 p-3 shadow-sm backdrop-blur"
                  data-testid="quick-order-summary"
                >
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px]">
                    <span className="inline-flex items-center gap-1 text-[var(--muted)]">
                      <span className="font-semibold text-[var(--ink-soft)]">{text('Eligible lines', '可订行数')}:</span>
                      <span className="tabular-nums font-bold text-emerald-700" data-testid="quick-order-eligible-count">{eligibleCount}</span>
                    </span>
                    <span className="inline-flex items-center gap-1 text-[var(--muted)]">
                      <span className="font-semibold text-[var(--ink-soft)]">{text('Blocked lines', '受阻行数')}:</span>
                      <span className={`tabular-nums font-bold ${blockedCount > 0 ? 'text-rose-700' : 'text-[var(--ink-soft)]'}`} data-testid="quick-order-blocked-count">{blockedCount}</span>
                    </span>
                    <span className="inline-flex items-baseline gap-1.5">
                      <span className="font-semibold text-[var(--ink-soft)]">{text('Estimated total', '预估合计')}:</span>
                      <span className="tabular-nums text-base font-extrabold" data-testid="quick-order-total">
                        {money(preview?.totals.eligibleTotalCents ?? 0)}
                      </span>
                      {blockedCount > 0 && (
                        <span className="text-[10px] text-[var(--muted)]">
                          {text('(eligible lines only; blocked lines are excluded)', '（仅含可订行，受阻行不计入）')}
                        </span>
                      )}
                    </span>
                  </div>
                  {preview && (
                    <div className="text-[11px]" data-testid="quick-order-eligibility-note">
                      {allEligible ? (
                        <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          {text('All lines are eligible at current prices and stock.', '全部行均符合当前价格与库存条件。')}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-semibold text-amber-800">
                          <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                          {text('Fix the blocked lines or remove them before adding to the cart.', '请先修正或移除受阻行，再加入购物车。')}
                        </span>
                      )}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    {isCustomer ? (
                      <button
                        type="button"
                        onClick={() => void handleAddToCart()}
                        disabled={adding || previewLoading || !allEligible}
                        data-testid="quick-order-add-to-cart"
                        className="fo-btn fo-btn-primary inline-flex min-h-[46px] items-center gap-2 px-4 disabled:opacity-40"
                      >
                        {adding ? (
                          <RefreshCw className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                        ) : (
                          <ShoppingCart className="h-4 w-4" aria-hidden="true" />
                        )}
                        {adding ? text('Adding to cart…', '正在加入购物车…') : text('Add to cart', '加入购物车')}
                      </button>
                    ) : (
                      <span className="text-[11px] font-semibold text-[var(--muted)]" data-testid="quick-order-readonly-note">
                        {text(
                          'Read-only preview: only the customer can add these lines to the shared cart.',
                          '只读预览：仅客户本人可将这些行加入共享购物车。'
                        )}
                      </span>
                    )}
                    <span className="text-[10px] leading-relaxed text-[var(--muted)]">
                      {text('Current prices and stock are rechecked when adding to the cart. Historical paid prices are not reused.', '加入购物车时会重新校验当前价格与库存；不沿用历史成交价。')}
                    </span>
                  </div>
                </div>
              </>
            )}
          </section>
        </>
      )}
    </div>
  );
};
