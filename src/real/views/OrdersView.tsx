import { useCustomerLanguage } from '../../i18n/customerLanguage';
import {
  customerUsd,
  customerDate,
  customerMessage,
  customerSystemNote,
  customerContent,
  customerEnumLabel,
  customerHistoryEventLabel,
  customerHistoryEventDetail,
  customerPriceNote,
  hasCustomerMessage,
} from '../../i18n/customerMessages';
import { customerErrorMessage } from '../../i18n/customerErrors';
import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ClipboardList, RefreshCw, ShieldAlert } from 'lucide-react';
import {
  cancelCustomerOrder,
  confirmSalesOrder,
  decidePlanAcceptance,
  getAdminCompany,
  getAdminOrder,
  getCustomerOrder,
  getSalesOrder,
  listAdminOrders,
  listCustomerOrders,
  listSalesOrders,
  listSalesUsers,
  listSalesWarehouses,
  modifyOrderLines,
  requestOrderExtension,
  requestOrderRelease,
  saveSalesPlan,
} from '../api';
import { usdFromCents } from '../cart';
import type {
  AdminCustomerCompanyDto,
  AdminSalesUserDto,
  CustomerOrderDto,
  InternalOrderDto,
  InternalPlanDto,
  WarehouseDto,
} from '../types';
import { ErrorBlock, LoadingBlock } from '../RealWorkspace';
import { OrderStatusBadge } from '../../components/ui/OrderStatusBadge';
import type { OrderStatus } from '../../types';
import { shippingMethodLabel } from '../../utils/orderStatus';
import { QuantityField } from '../../components/ui/QuantityField';
import { HelpTooltip } from '../../components/ui/HelpTooltip';
import {
  ORDER_DRAWER_SECTION_KEYS,
  OrderDrawer,
  readOrderUrl,
  writeOrderUrl,
  type OrderDrawerSection,
  type OrderSectionKey,
} from '../components/v1/OrderDrawer';
import { formatEnglishDate, formatEnglishDateTime } from '../../utils/dateDisplay';
import { useInternalLanguage } from '../internalLanguage';
import { StatusBadge, describeUiError } from '../components/v1';
import { isStepUpCancelled, useStepUp } from '../components/v1Ops';
import {
  adminProxyConfirmOrder,
  adminProxyRequestExtension,
  adminProxyRequestRelease,
  adminProxySavePlan,
} from '../api/v1Pricing';
import {
  ApprovalKindBadge,
  BelowFloorBadge,
  PriceBreakdownDetails,
  PriceSourceBadge,
  PricingModeBadge,
  mergeBreakdowns,
  readLinePricing,
  readOrderPricing,
  readPlanPricing,
  readProxyIdentity,
} from './v1Pricing/orderPricing';

export type OrderView = CustomerOrderDto | InternalOrderDto;

/**
 * A drawer section panel. Static nodes render as-is; functions receive the
 * currently loaded order so later modules can fetch their own section data by
 * order id (e.g. `finance: order => <FinanceOrderPanel orderId={order.id} />`).
 * Render props are only invoked while an order detail is loaded; before that
 * the section shows the standard placeholder/loading state.
 */
export type OrderSectionContent = React.ReactNode | ((order: OrderView) => React.ReactNode);

function isInternal(order: OrderView): order is InternalOrderDto {
  return 'company' in order;
}

function pieces(order: OrderView): number {
  return order.lines.reduce((sum, line) => sum + line.quantity, 0);
}

export const OrdersView: React.FC<{
  scope: 'customer' | 'sales' | 'admin';
  /**
   * Panel slots supplied by later modules (finance / fulfillment / documents /
   * after-sales / logs). Missing panels render an honest placeholder; the
   * overview keeps all current order data and actions.
   */
  extraSections?: Partial<Record<OrderSectionKey, OrderSectionContent>>;
  /** Notified when the operator switches drawer sections (for deep links). */
  onSectionChange?: (key: OrderSectionKey) => void;
  /**
   * P11: highest administrator with `orders.operate_on_behalf` may operate on
   * behalf of the current salesperson (save plan / confirm / request extension
   * or release). Buyer plan acceptance is never proxied. Defaults to false so
   * legacy admin supervision stays read-only.
   */
  canOperateOnBehalf?: boolean;
}> = ({ scope, extraSections, onSectionChange, canOperateOnBehalf = false }) => {
  const { t, locale } = useCustomerLanguage();
  const [orders, setOrders] = useState<OrderView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<OrderView | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [lineDrafts, setLineDrafts] = useState<Record<string, string>>({});
  // Keep the raw error object/string so customer error codes/messages can be mapped.
  const [actionError, setActionError] = useState<unknown>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [adminDrawerOpen, setAdminDrawerOpen] = useState(false);
  const [adminDrawerKind, setAdminDrawerKind] = useState<'order' | 'customer'>('order');
  const [customerOrder, setCustomerOrder] = useState<InternalOrderDto | null>(null);
  const [customerCompany, setCustomerCompany] = useState<AdminCustomerCompanyDto | null>(null);
  const [customerLoading, setCustomerLoading] = useState(false);
  const [customerError, setCustomerError] = useState('');
  const [salesUsers, setSalesUsers] = useState<AdminSalesUserDto[]>([]);
  const [warehouses, setWarehouses] = useState<WarehouseDto[]>([]);
  const [planDrafts, setPlanDrafts] = useState<
    Record<string, { quantity: string; unitPrice: string }>
  >({});
  const [allocations, setAllocations] = useState<
    Record<string, Array<{ warehouseId: string; quantity: string }>>
  >({});
  const [rejectReason, setRejectReason] = useState('');
  const [extensionHours, setExtensionHours] = useState('24');
  const [extensionReason, setExtensionReason] = useState('');
  const [releaseReason, setReleaseReason] = useState('');
  const [verificationNote, setVerificationNote] = useState('');
  const [verifiedUnpaid, setVerifiedUnpaid] = useState(false);
  const [verifiedNotShipped, setVerifiedNotShipped] = useState(false);
  const detailRequest = useRef(0);
  const customerRequest = useRef(0);
  const deepLinkHandled = useRef(false);
  const [activeSection, setActiveSection] = useState<string>('overview');
  const { language } = useInternalLanguage();
  const stepUp = useStepUp();
  // P11 privileged proxy mode: only admin scope + explicit permission flag.
  const isProxyMode = scope === 'admin' && canOperateOnBehalf;
  const canActAsSales = scope === 'sales' || isProxyMode;
  const [proxyPlanReason, setProxyPlanReason] = useState('');
  const [proxyConfirmReason, setProxyConfirmReason] = useState('');

  // Action feedback lives at the top of the scrollable drawer body. Move the
  // body back to that position so a success/error after a long form is visible.
  useEffect(() => {
    if (!notice && !actionError) return;
    const body = document.querySelector('[data-testid="order-detail-drawer-body"]');
    (body as HTMLElement | null)?.scrollTo?.({ top: 0, behavior: 'smooth' });
  }, [notice, actionError]);

  const displayDate = (value: string | null | undefined) => scope === 'customer' ? customerDate(locale, value) : formatEnglishDate(value);
  const displayDateTime = (value: string | null | undefined) => scope === 'customer' ? customerDate(locale, value, true) : formatEnglishDateTime(value);
  const displayUsd = (cents: number) => scope === 'customer' ? customerUsd(locale, cents) : usdFromCents(cents);
  const text = (en: string, zh: string) => (scope === 'customer' ? t(en) : language === 'zh' ? zh : en);
  // Customer product/colour names prefer maintained zh-CN content; other
  // locales fall back to English per R09-S02 (never invent translations).
  const productLabel = (line: { productTitleEn: string; productTitle: string }) =>
    scope === 'customer' ? customerContent(locale, line.productTitleEn, line.productTitle) : line.productTitleEn;
  const colorLabel = (line: { colorNameEn: string; colorName: string }) =>
    scope === 'customer' ? customerContent(locale, line.colorNameEn, line.colorName) : line.colorNameEn;
  const perPiece = () => (scope === 'customer' ? t('/ pc') : '/ pc');
  // P15: customer-safe mapping for pricing/floor/approval codes before ui-ux
  // adds dedicated customer keys; unknown codes still fall back to a generic
  // localized message (never raw server text).
  const customerErrorKeyForCode = (code: string): string | undefined => {
    if (
      code === 'floor_price_reapproval_required' ||
      code === 'floor_price_blocked' ||
      code === 'below_floor_approval_required' ||
      code === 'plan_price_stale' ||
      code === 'pricing_snapshot_stale' ||
      code === 'approval_superseded' ||
      code === 'approval_expired' ||
      code === 'approval_not_pending'
    ) {
      return 'The plan changed. Reload and review the latest version.';
    }
    if (code === 'catalog_unavailable' || code === 'sku_frozen') {
      return 'The current plan is not awaiting acceptance.';
    }
    return undefined;
  };
  // Internal order-history labels (new P15/P11 event types stay readable instead
  // of leaking raw enum names to staff).
  const internalEventLabel = (eventType: string): string => {
    const map: Record<string, [string, string]> = {
      SUBMITTED: ['Submitted', '已提交'],
      LINES_MODIFIED: ['Quantities modified', '数量已修改'],
      CANCELLED: ['Cancelled', '已取消'],
      ADMIN_CANCELLED: ['Cancelled by administrator', '管理员取消'],
      PLAN_SUBMITTED: ['Plan submitted', '方案已提交'],
      PLAN_ACCEPTED: ['Plan accepted by buyer', '采购已认可方案'],
      PLAN_REJECTED: ['Plan returned by buyer', '采购已退回方案'],
      CONFIRMED: ['Confirmed', '已确认'],
      PRICE_APPROVAL_REQUESTED: ['Price approval requested', '已发起改价审批'],
      PRICE_APPROVAL_APPROVED: ['Price change approved', '改价已批准'],
      PRICE_APPROVAL_REJECTED: ['Price change rejected', '改价已驳回'],
      PRICE_CHANGE_APPROVAL_REQUESTED: ['Price approval requested', '已发起改价审批'],
      PRICE_CHANGE_APPROVAL_APPROVED: ['Price change approved', '改价已批准'],
      PRICE_CHANGE_APPROVAL_REJECTED: ['Price change rejected', '改价已驳回'],
      BELOW_FLOOR_APPROVAL_REQUESTED: ['Below-floor approval requested', '已发起低于底价审批'],
      BELOW_FLOOR_APPROVAL_APPROVED: ['Below-floor price approved by admin', '最高管理员已批准低于底价'],
      BELOW_FLOOR_APPROVAL_REJECTED: ['Below-floor price rejected by admin', '最高管理员已驳回低于底价'],
      BELOW_FLOOR_APPROVED: ['Below-floor price approved by admin', '最高管理员已批准低于底价'],
      BELOW_FLOOR_REJECTED: ['Below-floor price rejected by admin', '最高管理员已驳回低于底价'],
      RESERVATION_EXPIRED: ['Reservation expired', '预占已过期'],
      RESERVATION_EXTENDED: ['Reservation extended', '预占已延期'],
      RESERVATION_RELEASED: ['Reservation released', '预占已释放'],
      PROXY_OPERATION: ['Admin on-behalf operation', '管理员代操作'],
      ADMIN_PROXY_OPERATION: ['Admin on-behalf operation', '管理员代操作'],
      PRICING_SNAPSHOT_CREATED: ['Pricing snapshot created', '已生成价格快照'],
      FLOOR_PRICE_REAPPROVAL_REQUIRED: ['Floor-price re-approval required', '需按新底价重新审批'],
      PLAN_PRICE_APPROVAL_SUPERSEDED: ['Price approval superseded', '价格审批已失效'],
    };
    const entry = map[eventType];
    return entry ? text(entry[0], entry[1]) : eventType;
  };
  // Customer errors: map stable codes/known messages; never echo raw server text.
  // Internal staff keep the server message (English) or a Chinese summary.
  const localizedError = (value: unknown) => {
    if (scope === 'customer') {
      const ui = describeUiError(value, 'en');
      // ui-ux owns dedicated four-language customer copy for P15 price-change
      // re-approval; use it (never expose floor/approval internals).
      if (
        ui.code === 'floor_price_reapproval_required' ||
        ui.code === 'price_changed' ||
        ui.code === 'price_changed_since_quote'
      ) {
        return customerErrorMessage(value, locale);
      }
      const key = customerErrorKeyForCode(ui.code);
      if (key && hasCustomerMessage(key)) return t(key);
      return customerErrorMessage(value, locale);
    }
    // Local validation messages are already localized strings.
    if (typeof value === 'string') return value;
    // Internal staff: known server codes get actionable bilingual copy (incl.
    // P15 floor/re-approval codes with top-level SKU details); unknown codes
    // keep the raw server message (English) or a localized generic summary.
    return describeUiError(value, language).message;
  };
  // Customer-visible drawer section label: localized only when the dictionary
  // has the key; future panels appear only once a panel is supplied.
  const customerSectionLabel = (en: string, fallbackEn: string) =>
    hasCustomerMessage(en) ? t(en) : hasCustomerMessage(fallbackEn) ? t(fallbackEn) : en;

  const loadList = async (): Promise<void> => {
    setError('');
    const items =
      scope === 'customer'
        ? await listCustomerOrders()
        : scope === 'sales'
          ? await listSalesOrders()
          : await listAdminOrders();
    setOrders(items);
  };

  const sectionFromUrl = (value: string | null): string => {
    return value && (ORDER_DRAWER_SECTION_KEYS as readonly string[]).includes(value)
      ? value
      : 'overview';
  };

  const load = () => {
    setLoading(true);
    setError('');
    loadList()
      .then(() => {
        if (deepLinkHandled.current) return;
        deepLinkHandled.current = true;
        const { orderId, section } = readOrderUrl();
        if (!orderId) return;
        // Deep link / refresh restore: open the drawer and requested section
        // directly from `?order=<id>&section=<key>` without pushing history.
        setActiveSection(sectionFromUrl(section));
        void loadDetail(orderId, { fromUrl: true });
      })
      .catch((err: Error) => setError(err))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    deepLinkHandled.current = false;
    setActiveSection('overview');
    setAdminDrawerOpen(false);
    setSelectedId(null);
    setDetail(null);
    setAdminDrawerKind('order');
  }, [scope]);

  useEffect(load, [scope]);

  // Browser back/forward: opening an order pushed a history entry, so Back
  // closes the drawer and clears the detail; Forward re-opens it.
  useEffect(() => {
    const onPopState = () => {
      const { orderId, section } = readOrderUrl();
      if (orderId) {
        setActiveSection(sectionFromUrl(section));
        void loadDetail(orderId, { fromUrl: true });
        return;
      }
      setAdminDrawerOpen(false);
      setSelectedId(null);
      setDetail(null);
      setAdminDrawerKind('order');
      setActiveSection('overview');
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
    // loadDetail is stable for the lifetime of a scope render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);

  useEffect(() => {
    if (scope !== 'admin') return;
    listSalesUsers()
      .then(setSalesUsers)
      .catch(() => setSalesUsers([]));
  }, [scope]);

  useEffect(() => {
    // P11: admin proxy confirmation uses the same warehouse allocation list.
    if (!canActAsSales) return;
    listSalesWarehouses()
      .then(setWarehouses)
      .catch(() => setWarehouses([]));
  }, [canActAsSales]);

  // When the warehouse list arrives after a detail was opened, default empty
  // allocation rows to the first active warehouse so on-behalf confirmation
  // (and normal sales confirmation) does not start with an unselected row.
  useEffect(() => {
    const first = warehouses.find(item => item.active)?.id;
    if (!first) return;
    setAllocations(prev => {
      let changed = false;
      const next: typeof prev = {};
      for (const [skuId, rows] of Object.entries(prev)) {
        next[skuId] = rows.map(row => {
          if (!row.warehouseId) {
            changed = true;
            return { ...row, warehouseId: first };
          }
          return row;
        });
      }
      return changed ? next : prev;
    });
  }, [warehouses]);

  const loadDetail = async (
    id: string,
    options: { preserveFeedback?: boolean; preserveDrafts?: boolean; fromUrl?: boolean } = {}
  ): Promise<void> => {
    const token = ++detailRequest.current;
    // One unified order drawer for staff and customers (P08/U01).
    setAdminDrawerKind('order');
    setAdminDrawerOpen(true);
    setCustomerError('');
    if (!options.fromUrl) {
      // Keep the URL in sync when the drawer was opened from code (e.g. the
      // customer-details "back to order" action) rather than a list click.
      writeOrderUrl(id, activeSection, 'replace');
    }
    setSelectedId(id);
    setDetailLoading(true);
    if (!options.preserveFeedback) {
      setActionError('');
      setNotice('');
      setProxyPlanReason('');
      setProxyConfirmReason('');
      setCancelOpen(false);
      setExtensionReason('');
      setReleaseReason('');
      setVerificationNote('');
      setVerifiedUnpaid(false);
      setVerifiedNotShipped(false);
    }
    try {
      const item =
        scope === 'customer'
          ? await getCustomerOrder(id)
          : scope === 'sales'
            ? await getSalesOrder(id)
            : await getAdminOrder(id);
      if (token !== detailRequest.current) return;
      setDetail(item);
      if (!options.preserveDrafts) {
        setLineDrafts(
          Object.fromEntries(item.lines.map(line => [line.skuId, String(line.quantity)]))
        );
        const planLines = item.currentPlan?.lines;
        const draftLines = planLines?.length ? planLines : item.lines;
        setPlanDrafts(
          Object.fromEntries(
            draftLines.map(line => {
              const unitPriceCents =
                'unitPriceCents' in line ? line.unitPriceCents : line.referenceUnitPriceCents;
              return [
                line.skuId,
                {
                  quantity: String(line.quantity),
                  unitPrice: (unitPriceCents / 100).toFixed(2),
                },
              ];
            })
          )
        );
        const firstWarehouse = warehouses[0]?.id ?? '';
        setAllocations(
          Object.fromEntries(
            draftLines.map(line => [
              line.skuId,
              [{ warehouseId: firstWarehouse, quantity: String(line.quantity) }],
            ])
          )
        );
      }
    } catch (err) {
      if (token !== detailRequest.current) return;
      setActionError(err);
      setDetail(null);
    } finally {
      if (token === detailRequest.current) setDetailLoading(false);
    }
  };

  const openOrder = (order: OrderView) => {
    setActiveSection('overview');
    writeOrderUrl(order.id, null, 'push');
    void loadDetail(order.id, { fromUrl: true });
  };

  const changeSection = (key: string) => {
    setActiveSection(key);
    const { orderId } = readOrderUrl();
    if (orderId) writeOrderUrl(orderId, key, 'replace');
    if (
      key === 'overview' ||
      key === 'finance' ||
      key === 'fulfillment' ||
      key === 'documents' ||
      key === 'afterSales' ||
      key === 'logs'
    ) {
      onSectionChange?.(key as OrderSectionKey);
    }
  };

  const openCustomer = (order: InternalOrderDto) => {
    const token = ++customerRequest.current;
    setCustomerOrder(order);
    setCustomerCompany(null);
    setCustomerError('');
    setCustomerLoading(true);
    setAdminDrawerKind('customer');
    setAdminDrawerOpen(true);
    getAdminCompany(order.company.id)
      .then(company => {
        if (token === customerRequest.current) setCustomerCompany(company);
      })
      .catch(err => {
        if (token === customerRequest.current) {
          setCustomerError(
            err instanceof Error ? err.message : 'The customer details could not be loaded.'
          );
        }
      })
      .finally(() => {
        if (token === customerRequest.current) setCustomerLoading(false);
      });
  };

  const closeAdminDrawer = () => setAdminDrawerOpen(false);

  const clearAdminDrawer = () => {
    setAdminDrawerOpen(false);
    setSelectedId(null);
    setDetail(null);
    setCustomerOrder(null);
    setCustomerCompany(null);
    setCustomerError('');
    setActiveSection('overview');
    const { orderId } = readOrderUrl();
    if (orderId) writeOrderUrl(null, null, 'replace');
  };

  const salesperson = (id?: string | null) => {
    if (!id) return text('Unassigned', '未分配');
    const user = salesUsers.find(item => item.id === id);
    return user ? `${user.name} · ${user.email}` : id;
  };

  const refreshAll = async (id?: string, preserveFeedback = false) => {
    await loadList();
    if (id) {
      await loadDetail(id, {
        preserveFeedback,
        preserveDrafts: preserveFeedback,
      });
    }
  };

  const saveLines = async () => {
    if (!detail || busy) return;
    setBusy(true);
    setActionError('');
    setNotice('');
    try {
      const changed = detail.lines
        .map(line => ({ skuId: line.skuId, quantity: Number(lineDrafts[line.skuId]) }))
        .filter((line, index) => line.quantity !== detail.lines[index].quantity);
      if (!changed.length) {
        setActionError(scope === 'customer' ? 'Change at least one quantity first.' : text('Change at least one quantity first.', '请先修改至少一个数量。'));
        return;
      }
      const updated = await modifyOrderLines(detail.id, detail.revision, changed);
      setDetail(updated);
      setLineDrafts(
        Object.fromEntries(updated.lines.map(line => [line.skuId, String(line.quantity)]))
      );
      setNotice(
        scope === 'customer' ? 'Order quantities updated. Reference total recalculated.' : text(
          'Order quantities updated. Reference total recalculated.',
          '订单数量已更新，参考总额已重新计算。'
        )
      );
      await loadList();
    } catch (err) {
      setActionError(err);
      await refreshAll(detail.id, true).catch(() => {});
    } finally {
      setBusy(false);
    }
  };

  const confirmCancel = async () => {
    if (!detail || busy) return;
    setBusy(true);
    setActionError('');
    setNotice('');
    try {
      const updated = await cancelCustomerOrder(
        detail.id,
        detail.revision,
        cancelReason.trim() || 'Customer cancelled before confirmation.'
      );
      setDetail(updated);
      setCancelOpen(false);
      setNotice(scope === 'customer' ? 'Order cancelled.' : text('Order cancelled.', '订单已取消。'));
      await loadList();
    } catch (err) {
      setActionError(err);
      await refreshAll(detail.id, true).catch(() => {});
    } finally {
      setBusy(false);
    }
  };

  const idempotencyKey = () =>
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

  // P11: on-behalf target is always the order's current salesperson (may be
  // unassigned); the real actor is the administrator running the operation.
  const proxyTargetLabel = (order: OrderView): string => {
    if (!isInternal(order)) return text('Unassigned salesperson', '未分配业务员');
    const id = order.currentAssignedSalesUserId ?? order.assignedSalesUserId;
    return id ? salesperson(id) : text('Unassigned salesperson', '未分配业务员');
  };

  const proxySuccessText = (
    proxy: { operatorLabel?: string; onBehalfOfLabel?: string | null; reason?: string } | undefined,
    fallbackReason: string,
    actionEn: string,
    actionZh: string,
    order: OrderView
  ): string => {
    const operator = proxy?.operatorLabel ?? text('Current administrator', '当前管理员');
    const onBehalf = proxy?.onBehalfOfLabel ?? proxyTargetLabel(order);
    const reason = proxy?.reason ?? fallbackReason;
    return text(
      `On-behalf operation completed (${actionEn}). Real operator: ${operator}; on behalf of: ${onBehalf}; reason: ${reason}. Written to audit and order/status history; the buyer still must accept the plan themselves when required.`,
      `代操作已完成（${actionZh}）。真实操作者：${operator}；被代理对象：${onBehalf}；原因：${reason}。已写入审计与订单/状态历史；需要买方认可时仍由采购账号自行处理。`
    );
  };

  const proxyNotice = (order: OrderView, proxy: { operatorLabel?: string; onBehalfOfLabel?: string | null; reason?: string } | undefined, fallbackReason: string) => {
    const operator = proxy?.operatorLabel ?? text('Current administrator', '当前管理员');
    const onBehalf = proxy?.onBehalfOfLabel ?? proxyTargetLabel(order);
    const reason = proxy?.reason ?? fallbackReason;
    return {
      operator,
      onBehalf,
      reason,
    };
  };

  const buildPlanLines = (order: InternalOrderDto) =>
    order.lines.map(line => {
      const draft = planDrafts[line.skuId];
      return {
        skuId: line.skuId,
        quantity: Number(draft?.quantity ?? line.quantity),
        unitPriceCents: Math.round(Number(draft?.unitPrice ?? '0') * 100),
      };
    });

  const savePlan = async () => {
    if (!detail || busy || !isInternal(detail)) return;
    const lines = buildPlanLines(detail);
    if (isProxyMode) {
      const reason = proxyPlanReason.trim();
      if (!reason) {
        setActionError(
          text(
            'Enter the on-behalf operation reason before saving the plan (it is bound to the step-up token and audit).',
            '请先填写代操作原因后再保存方案（原因会绑定 step-up token 并写入审计）。'
          )
        );
        return;
      }
      const body = {
        expectedRevision: detail.revision,
        expectedPlanVersion: detail.currentPlan?.version ?? 0,
        lines,
        reason,
        idempotencyKey: idempotencyKey(),
      };
      setBusy(true);
      setActionError('');
      setNotice('');
      try {
        const result = await stepUp.run({
          action: 'ORDER_OPERATE_ON_BEHALF',
          target: `order:${detail.id}`,
          params: { ...body },
          meta: {
            actionLabel: text('Admin on-behalf: save sales plan', '管理员代操作：保存销售方案'),
            targetLabel: `${detail.orderNo} · ${proxyTargetLabel(detail)}`,
            summary: (
              <span>
                {text('Real operator', '真实操作者')}: <strong>{text('Current administrator', '当前管理员')}</strong> ·{' '}
                {text('on behalf of', '被代理')}: <strong>{proxyTargetLabel(detail)}</strong> ·{' '}
                {text('plan lines', '方案行')}: {lines.length}
              </span>
            ),
            reasonRequired: true,
            reasonLabel: text(
              'On-behalf operation reason (bound to this request; written to audit and order history)',
              '代操作原因（绑定本次请求；写入审计与订单历史）'
            ),
            riskNote: text(
              'You are acting as the real operator on behalf of the current salesperson. The buyer must still accept the plan themselves; proxy cannot accept or reject a plan for the buyer. Every permission, floor-price and BELOW_FLOOR rule is re-checked on the server.',
              '您正以真实操作者身份代当前业务员操作；采购账号仍须自行认可方案，管理员不能代买方接受或拒绝。服务端会重新校验所有权限、底价与 BELOW_FLOOR 规则。'
            ),
          },
          initialReason: reason,
          execute: async ({ stepUpToken }) => adminProxySavePlan(detail.id, body, stepUpToken),
        });
        setDetail(result.order);
        const proxy = result.proxy;
        const info = proxyNotice(result.order, proxy, reason);
        setNotice(
          text(
            `Plan v${((result.plan as { version?: number } | undefined)?.version ?? (result.order.currentPlan?.version ?? 0))} saved via admin on-behalf operation. Real operator: ${info.operator}; on behalf of: ${info.onBehalf}; reason: ${info.reason}. Written to audit and order history; the buyer still must accept.`,
            `方案 v${((result.plan as { version?: number } | undefined)?.version ?? (result.order.currentPlan?.version ?? 0))} 已由管理员代操作保存。真实操作者：${info.operator}；被代理：${info.onBehalf}；原因：${info.reason}。已写入审计与订单历史；仍需采购账号认可。`
          )
        );
        setProxyPlanReason('');
        await loadList();
      } catch (err) {
        if (isStepUpCancelled(err)) {
          setNotice(
            text(
              'Re-authentication cancelled; the plan was not saved and nothing was written.',
              '已取消再次验证；方案未保存，未写入任何数据。'
            )
          );
        } else {
          setActionError(err);
          await refreshAll(detail.id, true).catch(() => {});
        }
      } finally {
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    setActionError('');
    setNotice('');
    try {
      const result = await saveSalesPlan(detail.id, {
        expectedRevision: detail.revision,
        expectedPlanVersion: detail.currentPlan?.version ?? 0,
        lines,
        idempotencyKey: idempotencyKey(),
      });
      setDetail(result.order);
      setNotice(
        text(
          `Plan v${result.plan.version} saved. ${
            result.plan.priceApprovalStatus === 'PENDING'
              ? 'A business administrator must approve the price change.'
              : result.plan.priceApprovalStatus === 'REJECTED'
                ? 'The current price state is still declined; change the price to request a new approval.'
                : 'The plan is ready for the buyer confirmer.'
          }`,
          `方案 v${result.plan.version} 已保存。`
        )
      );
      await loadList();
    } catch (err) {
      setActionError(err);
      await refreshAll(detail.id, true).catch(() => {});
    } finally {
      setBusy(false);
    }
  };

  const decidePlan = async (outcome: 'ACCEPTED' | 'REJECTED') => {
    if (!detail || busy || !detail.currentPlan) return;
    setBusy(true);
    setActionError('');
    setNotice('');
    try {
      const updated = await decidePlanAcceptance(detail.id, {
        expectedRevision: detail.revision,
        expectedPlanVersion: detail.currentPlan.version,
        planDigest: detail.currentPlan.planDigest,
        outcome,
        reason: outcome === 'REJECTED' ? rejectReason.trim() : undefined,
        idempotencyKey: idempotencyKey(),
      });
      setDetail(updated);
      setRejectReason('');
      setNotice(
        outcome === 'ACCEPTED'
          ? (scope === 'customer' ? 'Plan accepted. Sales can now confirm the order.' : text('Plan accepted. Sales can now confirm the order.', '方案已认可，业务员现在可以确认订单。'))
          : (scope === 'customer' ? 'Plan returned to sales.' : text('Plan returned to sales.', '方案已退回业务员。'))
      );
      await loadList();
    } catch (err) {
      setActionError(err);
      await refreshAll(detail.id, true).catch(() => {});
    } finally {
      setBusy(false);
    }
  };

  const confirmWithAllocations = async () => {
    if (!detail || busy || !detail.currentPlan || !detail.acceptance) return;
    const payload = detail.currentPlan.lines.flatMap(line =>
      (allocations[line.skuId] ?? [])
        .filter(row => row.warehouseId && Number(row.quantity) > 0)
        .map(row => ({
          skuId: line.skuId,
          warehouseId: row.warehouseId,
          quantity: Number(row.quantity),
        }))
    );
    if (isProxyMode) {
      const reason = proxyConfirmReason.trim();
      if (!reason) {
        setActionError(
          text(
            'Enter the on-behalf operation reason before confirming the order (it is bound to the step-up token and audit).',
            '请先填写代操作原因后再确认订单（原因会绑定 step-up token 并写入审计）。'
          )
        );
        return;
      }
      const body = {
        expectedRevision: detail.revision,
        expectedPlanVersion: detail.currentPlan.version,
        planDigest: detail.currentPlan.planDigest,
        acceptanceId: detail.acceptance.id,
        allocations: payload,
        reason,
        idempotencyKey: idempotencyKey(),
      };
      setBusy(true);
      setActionError('');
      setNotice('');
      try {
        const result = await stepUp.run({
          action: 'ORDER_OPERATE_ON_BEHALF',
          target: `order:${detail.id}`,
          params: { ...body },
          meta: {
            actionLabel: text('Admin on-behalf: confirm order', '管理员代操作：确认订单'),
            targetLabel: `${detail.orderNo} · ${proxyTargetLabel(detail)}`,
            summary: (
              <span>
                {text('Real operator', '真实操作者')}: <strong>{text('Current administrator', '当前管理员')}</strong> ·{' '}
                {text('on behalf of', '被代理')}: <strong>{proxyTargetLabel(detail)}</strong> ·{' '}
                {text('allocations', '分仓行')}: {payload.length}
              </span>
            ),
            reasonRequired: true,
            reasonLabel: text(
              'On-behalf operation reason (bound to this request; written to audit and order history)',
              '代操作原因（绑定本次请求；写入审计与订单历史）'
            ),
            riskNote: text(
              'The buyer already accepted this exact plan; you are confirming it as the real operator on behalf of the current salesperson. Floor-price revalidation, BELOW_FLOOR approval/exception checks, SKU freezes and stock reservations are re-checked in the confirmation transaction.',
              '采购账号已认可该方案；您正以真实操作者身份代当前业务员确认订单。确认事务会重新校验底价、BELOW_FLOOR 审批/例外、SKU 冻结与库存预留。'
            ),
          },
          initialReason: reason,
          execute: async ({ stepUpToken }) => adminProxyConfirmOrder(detail.id, body, stepUpToken),
        });
        setDetail(result.order);
        const info = proxyNotice(result.order, result.proxy, reason);
        setNotice(
          text(
            `Order confirmed and stock reserved via admin on-behalf operation. Real operator: ${info.operator}; on behalf of: ${info.onBehalf}; reason: ${info.reason}. Written to audit and order history.`,
            `订单已由管理员代操作确认并预占库存。真实操作者：${info.operator}；被代理：${info.onBehalf}；原因：${info.reason}。已写入审计与订单历史。`
          )
        );
        setProxyConfirmReason('');
        await loadList();
      } catch (err) {
        if (isStepUpCancelled(err)) {
          setNotice(
            text(
              'Re-authentication cancelled; the order was not confirmed and nothing was written.',
              '已取消再次验证；订单未确认，未写入任何数据。'
            )
          );
        } else {
          setActionError(err);
          await refreshAll(detail.id, true).catch(() => {});
        }
      } finally {
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    setActionError('');
    setNotice('');
    try {
      const updated = await confirmSalesOrder(detail.id, {
        expectedRevision: detail.revision,
        expectedPlanVersion: detail.currentPlan.version,
        planDigest: detail.currentPlan.planDigest,
        acceptanceId: detail.acceptance.id,
        allocations: payload,
        idempotencyKey: idempotencyKey(),
      });
      setDetail(updated);
      setNotice(text('Order confirmed and stock reserved.', '订单已确认并预占库存。'));
      await loadList();
    } catch (err) {
      setActionError(err);
      await refreshAll(detail.id, true).catch(() => {});
    } finally {
      setBusy(false);
    }
  };

  const submitExtension = async () => {
    if (!detail || busy || !detail.confirmation?.reservation) return;
    if (!extensionReason.trim()) {
      setActionError(text('Enter a reason for the extension request.', '请填写延期原因。'));
      return;
    }
    if (
      !Number.isInteger(Number(extensionHours)) ||
      Number(extensionHours) < 1 ||
      Number(extensionHours) > 240
    ) {
      setActionError(
        text('Enter a whole number of hours from 1 to 240.', '请输入 1 至 240 的整数小时。')
      );
      return;
    }
    if (isProxyMode) {
      const reason = extensionReason.trim();
      const body = {
        expectedRevision: detail.revision,
        expectedReservationVersion: detail.confirmation.reservation.version,
        additionalHours: Number(extensionHours),
        reason,
        idempotencyKey: idempotencyKey(),
      };
      setBusy(true);
      setActionError('');
      setNotice('');
      try {
        const result = await stepUp.run({
          action: 'ORDER_OPERATE_ON_BEHALF',
          target: `order:${detail.id}`,
          params: { ...body },
          meta: {
            actionLabel: text('Admin on-behalf: request reservation extension', '管理员代操作：申请预占延期'),
            targetLabel: `${detail.orderNo} · ${proxyTargetLabel(detail)}`,
            summary: (
              <span>
                {text('Real operator', '真实操作者')}: <strong>{text('Current administrator', '当前管理员')}</strong> ·{' '}
                {text('on behalf of', '被代理')}: <strong>{proxyTargetLabel(detail)}</strong> ·{' '}
                {text('extension hours', '延期小时')}: {Number(extensionHours)}
              </span>
            ),
            reasonRequired: true,
            reasonLabel: text(
              'Extension / on-behalf reason (bound to this request; written to audit and order history)',
              '延期/代操作原因（绑定本次请求；写入审计与订单历史）'
            ),
            riskNote: text(
              'The extension request is submitted for approval exactly like a salesperson request; it does not extend the reservation by itself, and the usual approval permission is still required to decide it.',
              '延期申请与业务员提交完全相同，仍需审批后才能生效；审批仍需相应审批权限。'
            ),
          },
          initialReason: reason,
          execute: async ({ stepUpToken }) => adminProxyRequestExtension(detail.id, body, stepUpToken),
        });
        setDetail(result.order);
        const info = proxyNotice(result.order, result.proxy, reason);
        setExtensionReason('');
        setNotice(
          text(
            `Extension request submitted for approval via admin on-behalf operation. Real operator: ${info.operator}; on behalf of: ${info.onBehalf}; reason: ${info.reason}.`,
            `延期申请已由管理员代操作提交审批。真实操作者：${info.operator}；被代理：${info.onBehalf}；原因：${info.reason}。`
          )
        );
        await loadList();
      } catch (err) {
        if (isStepUpCancelled(err)) {
          setNotice(
            text(
              'Re-authentication cancelled; no extension request was submitted.',
              '已取消再次验证；未提交延期申请。'
            )
          );
        } else {
          setActionError(err);
          await refreshAll(detail.id, true).catch(() => {});
        }
      } finally {
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    setActionError('');
    setNotice('');
    try {
      const result = await requestOrderExtension(detail.id, {
        expectedRevision: detail.revision,
        expectedReservationVersion: detail.confirmation.reservation.version,
        additionalHours: Number(extensionHours),
        reason: extensionReason.trim(),
        idempotencyKey: idempotencyKey(),
      });
      setDetail(result.order);
      setExtensionReason('');
      setNotice(text('Extension request submitted for approval.', '延期申请已提交审批。'));
      await loadList();
    } catch (err) {
      setActionError(err);
      await refreshAll(detail.id, true).catch(() => {});
    } finally {
      setBusy(false);
    }
  };

  const submitRelease = async () => {
    if (!detail || busy || !detail.confirmation?.reservation) return;
    if (!verifiedUnpaid || !verifiedNotShipped) {
      setActionError(
        text(
          'Confirm that payment was verified as unpaid and the goods as not shipped.',
          '请确认已核实未付款且未发货。'
        )
      );
      return;
    }
    if (!releaseReason.trim()) {
      setActionError(text('Enter a release reason.', '请填写释放原因。'));
      return;
    }
    if (!verificationNote.trim()) {
      setActionError(
        text('Record the manual verification note.', '请填写人工核实说明。')
      );
      return;
    }
    if (isProxyMode) {
      const reason = releaseReason.trim();
      const body = {
        expectedRevision: detail.revision,
        expectedReservationVersion: detail.confirmation.reservation.version,
        reason,
        paymentVerification: 'unpaid' as const,
        shipmentVerification: 'not_shipped' as const,
        verificationNote: verificationNote.trim(),
        idempotencyKey: idempotencyKey(),
      };
      setBusy(true);
      setActionError('');
      setNotice('');
      try {
        const result = await stepUp.run({
          action: 'ORDER_OPERATE_ON_BEHALF',
          target: `order:${detail.id}`,
          params: { ...body },
          meta: {
            actionLabel: text('Admin on-behalf: request reservation release', '管理员代操作：申请释放预占'),
            targetLabel: `${detail.orderNo} · ${proxyTargetLabel(detail)}`,
            summary: (
              <span>
                {text('Real operator', '真实操作者')}: <strong>{text('Current administrator', '当前管理员')}</strong> ·{' '}
                {text('on behalf of', '被代理')}: <strong>{proxyTargetLabel(detail)}</strong> ·{' '}
                {text('unpaid & not shipped verified', '已核实未付款且未发货')}
              </span>
            ),
            reasonRequired: true,
            reasonLabel: text(
              'Release / on-behalf reason (bound to this request; written to audit and order history)',
              '释放/代操作原因（绑定本次请求；写入审计与订单历史）'
            ),
            riskNote: text(
              'The release request is submitted for approval exactly like a salesperson request; it does not release the reservation by itself, and the usual approval permission is still required to decide it.',
              '释放申请与业务员提交完全相同，仍需审批后才能释放预占；审批仍需相应审批权限。'
            ),
          },
          initialReason: reason,
          execute: async ({ stepUpToken }) => adminProxyRequestRelease(detail.id, body, stepUpToken),
        });
        setDetail(result.order);
        const info = proxyNotice(result.order, result.proxy, reason);
        setReleaseReason('');
        setVerificationNote('');
        setVerifiedUnpaid(false);
        setVerifiedNotShipped(false);
        setNotice(
          text(
            `Release request submitted for approval via admin on-behalf operation. Real operator: ${info.operator}; on behalf of: ${info.onBehalf}; reason: ${info.reason}.`,
            `释放申请已由管理员代操作提交审批。真实操作者：${info.operator}；被代理：${info.onBehalf}；原因：${info.reason}。`
          )
        );
        await loadList();
      } catch (err) {
        if (isStepUpCancelled(err)) {
          setNotice(
            text(
              'Re-authentication cancelled; no release request was submitted.',
              '已取消再次验证；未提交释放申请。'
            )
          );
        } else {
          setActionError(err);
          await refreshAll(detail.id, true).catch(() => {});
        }
      } finally {
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    setActionError('');
    setNotice('');
    try {
      const result = await requestOrderRelease(detail.id, {
        expectedRevision: detail.revision,
        expectedReservationVersion: detail.confirmation.reservation.version,
        reason: releaseReason.trim(),
        paymentVerification: 'unpaid',
        shipmentVerification: 'not_shipped',
        verificationNote: verificationNote.trim(),
        idempotencyKey: idempotencyKey(),
      });
      setDetail(result.order);
      setReleaseReason('');
      setVerificationNote('');
      setVerifiedUnpaid(false);
      setVerifiedNotShipped(false);
      setNotice(text('Release request submitted for approval.', '释放申请已提交审批。'));
      await loadList();
    } catch (err) {
      setActionError(err);
      await refreshAll(detail.id, true).catch(() => {});
    } finally {
      setBusy(false);
    }
  };

  const updateAllocation = (
    skuId: string,
    index: number,
    patch: { warehouseId?: string; quantity?: string }
  ) => {
    setAllocations(prev => ({
      ...prev,
      [skuId]: (prev[skuId] ?? []).map((row, rowIndex) =>
        rowIndex === index ? { ...row, ...patch } : row
      ),
    }));
  };

  const addAllocationRow = (skuId: string, quantity: number) => {
    setAllocations(prev => ({
      ...prev,
      [skuId]: [
        ...(prev[skuId] ?? []),
        { warehouseId: warehouses[0]?.id ?? '', quantity: String(quantity) },
      ],
    }));
  };

  const removeAllocationRow = (skuId: string, index: number) => {
    setAllocations(prev => ({
      ...prev,
      [skuId]: (prev[skuId] ?? []).filter((_row, rowIndex) => rowIndex !== index),
    }));
  };

  if (loading) {
    return (
      <LoadingBlock
        label={scope === 'customer' ? t('Loading orders…') : text('Loading orders…', '正在加载订单…')}
      />
    );
  }
  if (error) return <ErrorBlock message={localizedError(error)} onRetry={load} />;

  const renderCustomerDetail = () => {
    const order = customerOrder;
    if (!order) return null;
    const company = customerCompany;
    const assignedSalesUserId = company?.assignedSalesUserId ?? order.currentAssignedSalesUserId;
    return (
      <div data-testid="customer-detail" className="space-y-4">
        {customerLoading ? (
          <LoadingBlock label={text('Loading customer details…', '正在加载客户资料…')} />
        ) : (
          <>
            {customerError && (
              <ErrorBlock
                message={localizedError(customerError)}
                onRetry={() => openCustomer(order)}
              />
            )}
            <div className="grid gap-2 text-xs sm:grid-cols-2" data-testid="customer-detail-company">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="text-slate-400">{text('Customer code', '客户编码')}</div>
                <div className="font-mono font-semibold">
                  {company?.customerCode ?? order.company.customerCode}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="text-slate-400">{text('Customer name', '客户简称')}</div>
                <div className="font-semibold">
                  {company?.shortName ?? order.company.shortName}
                </div>
              </div>
              {company && (
                <>
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <div className="text-slate-400">{text('Country', '国家')}</div>
                    <div className="font-semibold">{company.countryAlpha3}</div>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <div className="text-slate-400">{text('Status', '状态')}</div>
                    <div className="font-semibold">
                      {company.status === 'active'
                        ? text('Active', '启用')
                        : text('Suspended', '已停用')}
                    </div>
                  </div>
                  {company.internalNickname && (
                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                      <div className="text-slate-400">
                        {text('Internal nickname', '内部简称')}
                      </div>
                      <div className="font-semibold">{company.internalNickname}</div>
                    </div>
                  )}
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <div className="text-slate-400">{text('Created', '创建时间')}</div>
                    <div className="font-semibold">{displayDate(company.createdAt)}</div>
                  </div>
                </>
              )}
            </div>
            <div
              className="rounded-xl border border-slate-200 p-3 text-xs"
              data-testid="customer-detail-order"
            >
              <div className="text-slate-400">{text('Related order', '关联订单')}</div>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <span className="font-mono font-bold">{order.orderNo}</span>
                <OrderStatusBadge status={order.status as OrderStatus} language={language} />
                <span className="ml-auto text-slate-500">
                  {displayDate(order.submittedAt)}
                </span>
              </div>
              <div className="mt-2 grid gap-1 text-slate-600">
                <div>
                  {text('Submitted by', '下单账号')}{' '}
                  <span className="font-mono">{order.submittedByUsername}</span>
                </div>
                <div>
                  {text('Reference total', '参考总额')}{' '}
                  {displayUsd(order.referenceTotalCents)}
                </div>
                <div>
                  {text('Expected ship', '预计发货')}{' '}
                  {displayDate(order.expectedShipDate)}
                </div>
              </div>
            </div>
            <div
              className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs"
              data-testid="customer-detail-salesperson"
            >
              <div className="text-slate-400">{text('Assigned salesperson', '负责业务员')}</div>
              <div className="font-semibold">{salesperson(assignedSalesUserId)}</div>
            </div>
            <button
              type="button"
              onClick={() => void loadDetail(order.id)}
              data-testid="customer-detail-back"
              className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-300 px-3 text-xs font-semibold"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> {text('Back to order', '返回订单')}
            </button>
          </>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <section className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-2">
          <ClipboardList className="w-5 h-5 text-[#ff681e]" />
          <h2 className="text-base font-extrabold">
            {scope === 'customer'
              ? t('My company orders')
              : scope === 'sales'
                ? text('Pending orders', '待确认订单')
                : text('Order supervision', '订单监督')}
          </h2>
          <span className="text-[11px] text-slate-500">
            {scope === 'customer'
              ? t('All accounts of your company can see these orders.')
              : scope === 'sales'
                ? text('Only customers assigned to you.', '仅显示分配给你的客户订单。')
                : text(
                    'Read-only supervision of all customer orders.',
                    '只读监管全部客户订单。'
                  )}
          </span>
          {scope === 'admin' && isProxyMode && (
            <span
              data-testid="admin-proxy-enabled-badge"
              className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-900"
            >
              {text(
                'On-behalf enabled (pending confirmations / active reservations)',
                '已启用代操作（待确认订单/有效预占）'
              )}
            </span>
          )}
          <button
            type="button"
            onClick={() => void refreshAll(selectedId ?? undefined)}
            className="ml-auto min-h-[38px] px-3 rounded-xl border border-slate-300 text-xs font-semibold flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" /> {text('Refresh', '刷新')}
          </button>
        </div>
      </section>

      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">
          {scope === 'customer' ? t(notice) : notice}
        </div>
      )}
      {actionError !== null && actionError !== '' && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
          {localizedError(actionError)}
        </div>
      )}

      {!orders.length ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-500">
          {text('No orders yet.', '暂无订单。')}
        </div>
      ) : (
        <div className="space-y-2">
          {orders.map(order => (
            <div
              key={order.id}
              role="button"
              tabIndex={0}
              onClick={event => {
                event.currentTarget.focus({ preventScroll: true });
                openOrder(order);
              }}
              onKeyDown={event => {
                if (event.target !== event.currentTarget) return;
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  openOrder(order);
                }
              }}
              data-testid={scope === 'customer' ? 'customer-order-card' : 'internal-order-card'}
              data-order-no={order.orderNo}
              className={`w-full cursor-pointer text-left bg-white border rounded-2xl p-4 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#ff681e] ${
                selectedId === order.id
                  ? 'border-[#ff681e]'
                  : 'border-slate-200 hover:border-slate-300'
              }`}
            >
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-mono font-bold">{order.orderNo}</span>
                <OrderStatusBadge
                  status={order.status as OrderStatus}
                  language={scope === 'customer' ? 'en' : language} customerLocale={scope === 'customer' ? locale : undefined}
                  testId={`internal-order-status-${order.id}`}
                />
                {isInternal(order) &&
                  (scope === 'admin' ? (
                    <button
                      type="button"
                      onClick={event => {
                        event.stopPropagation();
                        openCustomer(order);
                      }}
                      onKeyDown={event => event.stopPropagation()}
                      data-testid="admin-order-customer-link"
                      data-company-code={order.company.customerCode}
                      aria-label={`Open customer details for ${order.company.customerCode} ${order.company.shortName}`}
                      className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600 underline-offset-2 hover:bg-slate-200 hover:underline"
                    >
                      {order.company.customerCode} · {order.company.shortName}
                    </button>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full bg-slate-100 text-[10px] font-semibold text-slate-600">
                      {order.company.customerCode} · {order.company.shortName}
                    </span>
                  ))}
                <span className="ml-auto text-slate-500">{displayDate(order.submittedAt)}</span>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-slate-600">
                <span>
                  {order.lines.length} {text('lines', '行')} · {pieces(order)} PCS
                </span>
                <span>
                  {text('Reference', '参考')} {displayUsd(order.referenceTotalCents)}
                </span>
                <span>
                  {scope === 'customer' ? t(order.shippingMethod) : order.shippingMethod} ·{' '}
                  {order.destinationCountryAlpha3} · {displayDate(order.expectedShipDate)}
                </span>
                {isInternal(order) && (
                  <span>{text('Buyer', '下单人')} {order.submittedByUsername}</span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {(() => {
        // P15 order pricing view model (reads additive backend fields; legacy
        // 4B-05 orders without them keep their existing rendering).
        const orderPricing = detail ? readOrderPricing(detail) : null;
        const planPricing = detail?.currentPlan
          ? readPlanPricing(detail.currentPlan, detail.currentPlan.priceApprovalStatus)
          : null;
        const proxyIdentity = detail ? readProxyIdentity(detail) : null;
        const skuCodeFor = (skuId: string): string =>
          detail?.lines.find(item => item.skuId === skuId)?.skuCode ??
          detail?.currentPlan?.lines.find(item => item.skuId === skuId)?.skuCode ??
          skuId;
        const proxyCanAct =
          isProxyMode &&
          (detail?.status === 'PENDING_CONFIRMATION' ||
            (detail?.status === 'CONFIRMED' && !!detail?.confirmation?.reservation));
        const orderContent = detail ? (
          <div data-testid="order-detail" className="space-y-4">
              {scope !== 'customer' && proxyCanAct && (
                <div
                  data-testid="proxy-mode-banner"
                  className="space-y-1 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950"
                >
                  <div className="font-bold">
                    {text('Admin on-behalf operation mode (P11)', '管理员代操作模式（P11）')}
                  </div>
                  <div>
                    {text(
                      `Real operator: current administrator. On behalf of: ${proxyTargetLabel(detail)} (current salesperson of this order). You may save the plan, confirm the order after buyer acceptance, or request a reservation extension/release. You cannot accept or reject a plan on behalf of the buyer. Every operation requires a reason and step-up re-authentication, and is written to audit and order/status history.`,
                      `真实操作者：当前管理员；被代理对象：${proxyTargetLabel(detail)}（订单当前归属业务员）。可代业务员保存方案、在采购认可后确认订单、或申请预占延期/释放；不能代买方接受或拒绝方案。每次操作必须填写原因并再次验证，且写入审计与订单/状态历史。`
                    )}
                  </div>
                  <div className="text-[10px]">
                    {text(
                      'On-behalf operations never bypass price, floor, BELOW_FLOOR, SKU-freeze, stock or state rules: the server re-checks everything.',
                      '代操作不会绕过价格、底价、BELOW_FLOOR、SKU 冻结、库存或状态校验：服务端会全部重验。'
                    )}
                  </div>
                </div>
              )}
              {scope !== 'customer' &&
                (orderPricing?.privileged || proxyIdentity?.privileged) && (
                  <div
                    data-testid="last-proxy-operation"
                    className="space-y-0.5 rounded-xl border border-amber-200 bg-white p-3 text-[11px] text-slate-700"
                  >
                    <div className="font-bold text-amber-900">
                      {text('Privileged on-behalf operation recorded', '已记录管理员代操作')}
                    </div>
                    {proxyIdentity?.operatedByLabel && (
                      <div>
                        {text('Real operator', '真实操作者')}: {proxyIdentity.operatedByLabel}
                      </div>
                    )}
                    <div>
                      {text('On behalf of', '被代理对象')}:{' '}
                      {proxyIdentity?.onBehalfOfLabel ?? text('Unassigned salesperson', '未分配业务员')}
                    </div>
                    {proxyIdentity?.reason && (
                      <div className="break-words">
                        {text('Reason', '原因')}: {proxyIdentity.reason}
                      </div>
                    )}
                    {proxyIdentity?.source && (
                      <div className="font-mono text-[10px] text-slate-500">{proxyIdentity.source}</div>
                    )}
                  </div>
                )}
              <div className="flex flex-wrap items-center gap-2">
                <div>
                  <div className="text-[10px] font-mono text-slate-400">
                    {text('Order', '订单')}
                  </div>
                  <div className="text-lg font-extrabold font-mono">{detail.orderNo}</div>
                </div>
                <OrderStatusBadge
                  status={detail.status as OrderStatus}
                  language={scope === 'customer' ? 'en' : language} customerLocale={scope === 'customer' ? locale : undefined}
                />
                <span className="text-[11px] text-slate-500">
                  {text('Revision', '版本')} {detail.revision} ·{' '}
                  {text('updated', '更新于')} {displayDate(detail.updatedAt)}
                </span>
              </div>

              {isInternal(detail) && (
                <div className="grid sm:grid-cols-3 gap-2 text-xs">
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                    <div className="text-slate-400">{text('Customer company', '客户公司')}</div>
                    {scope === 'admin' ? (
                      <button
                        type="button"
                        onClick={() => openCustomer(detail)}
                        data-testid="admin-order-customer-detail"
                        className="font-semibold text-left underline decoration-dotted underline-offset-2 hover:decoration-[#ff681e]"
                      >
                        {detail.company.customerCode} · {detail.company.shortName}
                      </button>
                    ) : (
                      <div className="font-semibold">
                        {detail.company.customerCode} · {detail.company.shortName}
                      </div>
                    )}
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                    <div className="text-slate-400">{text('Submitted by', '提交人')}</div>
                    <div className="font-mono font-semibold">{detail.submittedByUsername}</div>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                    <div className="text-slate-400">{text('Current salesperson (access scope)', '当前销售负责人（访问范围）')}</div>
                    <div className="text-[11px] font-semibold break-all">
                      {scope === 'admin'
                        ? salesperson(detail.currentAssignedSalesUserId)
                        : detail.currentAssignedSalesUserId ?? text('Unassigned', '未分配')}
                    </div>
                    <div className="text-[10px] text-slate-400 mt-1">
                      {text('Submitted under', '提交时归属')}{' '}
                      {scope === 'admin'
                        ? salesperson(detail.assignedSalesUserId)
                        : detail.assignedSalesUserId ?? text('no salesperson', '无销售')}{' '}
                      ({text('audit snapshot', '审计快照')})
                    </div>
                  </div>
                </div>
              )}

              <div className="space-y-2">
                {detail.lines.map(line => {
                  const pricing = readLinePricing(line, 'order');
                  const lineTotal = pricing.totalCents ?? line.lineReferenceCents;
                  const unit = pricing.effectiveUnitCents ?? line.referenceUnitPriceCents;
                  return (
                    <div
                      key={line.id}
                      className="p-3 rounded-xl border border-slate-200 flex flex-wrap items-center gap-2 text-xs"
                      data-price-source={
                        scope !== 'customer' ? pricing.priceSource ?? undefined : undefined
                      }
                      data-below-floor={
                        scope !== 'customer' && pricing.belowFloor ? 'true' : undefined
                      }
                    >
                      <span
                        className="w-4 h-4 rounded-full border border-slate-300"
                        style={{ backgroundColor: line.colorHex }}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="font-mono text-[10px] text-slate-400">
                          {line.productCode} · {line.skuCode}
                        </div>
                        <div className="font-semibold truncate">
                          {productLabel(line)} · {colorLabel(line)}
                        </div>
                      </div>
                      {scope === 'customer' &&
                      detail.status === 'PENDING_CONFIRMATION' &&
                      !detail.currentPlan ? (
                        <label className="text-[11px] text-slate-500">
                          {text('Qty', '数量')}
                          <QuantityField
                            min={10}
                            value={lineDrafts[line.skuId] ?? ''}
                            onValueChange={value =>
                              setLineDrafts(prev => ({ ...prev, [line.skuId]: value }))
                            }
                            className="ml-1 w-20 h-9 px-2 rounded-lg border border-slate-300 text-center"
                            testId="order-line-qty"
                            ariaLabel={scope === 'customer' ? customerMessage(locale, 'Quantity for {sku}', {sku: line.skuCode}) : text(`Quantity for ${line.skuCode}`, `${line.skuCode} 的数量`)}
                          />
                        </label>
                      ) : (
                        <span className="font-semibold">{line.quantity} PCS</span>
                      )}
                      <span className="w-24 text-right">
                        <div className="font-bold" data-testid={`order-line-total-${line.skuCode}`}>
                          {displayUsd(lineTotal)}
                        </div>
                        <div className="text-[10px] text-slate-400" data-testid={`order-line-unit-${line.skuCode}`}>
                          {displayUsd(unit)} {perPiece()}
                        </div>
                      </span>
                      {scope !== 'customer' && (
                        <div className="flex w-full flex-wrap items-center gap-1.5 border-t border-slate-100 pt-1.5">
                          <PriceSourceBadge
                            source={pricing.priceSource}
                            language={language}
                            testId={`order-line-source-${line.skuCode}`}
                          />
                          {pricing.blockedPolicy && (
                            <StatusBadge
                              tone="warning"
                              label={text(
                                'Policy price blocked — fell back to base price',
                                '策略价被底价阻断 — 已回退基础价'
                              )}
                              language={language}
                              testId={`order-line-blocked-${line.skuCode}`}
                            />
                          )}
                          {pricing.belowFloor && (
                            <BelowFloorBadge
                              language={language}
                              testId={`order-line-below-floor-${line.skuCode}`}
                            />
                          )}
                          {pricing.floorCents !== null && pricing.floorCents !== undefined && (
                            <StatusBadge
                              tone={pricing.belowFloor ? 'warning' : 'neutral'}
                              label={`${text('Floor', '底价')} ${displayUsd(pricing.floorCents)}`}
                              language={language}
                              testId={`order-line-floor-${line.skuCode}`}
                            />
                          )}
                          {pricing.baseUnitCents !== undefined &&
                            pricing.effectiveUnitCents !== undefined &&
                            pricing.baseUnitCents !== pricing.effectiveUnitCents && (
                              <span className="text-[10px] text-slate-500" data-testid={`order-line-base-${line.skuCode}`}>
                                {text('Base', '基础价')} {displayUsd(pricing.baseUnitCents)} →{' '}
                                {displayUsd(pricing.effectiveUnitCents)}
                              </span>
                            )}
                          {pricing.exceptionId && (
                            <StatusBadge
                              tone="info"
                              label={`${text('Floor exception', '低价例外')} ${pricing.exceptionId.slice(0, 8)}`}
                              language={language}
                              testId={`order-line-exception-${line.skuCode}`}
                            />
                          )}
                          {pricing.tierDiscountBp !== null && pricing.tierDiscountBp !== undefined && (
                            <span className="text-[10px] text-slate-500" data-testid={`order-line-tier-${line.skuCode}`}>
                              {text('Tier discount', '等级折扣')} {(pricing.tierDiscountBp / 100).toFixed(2)}%
                            </span>
                          )}
                          <PriceBreakdownDetails
                            breakdown={mergeBreakdowns(pricing.breakdown)}
                            language={language}
                            testId={`order-line-breakdown-${line.skuCode}`}
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
                <div className="flex flex-wrap items-center justify-end gap-3 text-xs pt-1">
                  <span className="text-slate-500">{text('Reference total', '参考总额')}</span>
                  <span className="text-base font-extrabold text-[#ff681e]">
                    {displayUsd(detail.referenceTotalCents)}
                  </span>
                </div>
                {scope !== 'customer' && orderPricing && (orderPricing.pricingMode || orderPricing.snapshotId) && (
                  <div
                    className="flex flex-wrap items-center justify-end gap-1.5 text-[10px] text-slate-500"
                    data-testid="order-pricing-meta"
                  >
                    {orderPricing.pricingMode && (
                      <PricingModeBadge
                        mode={orderPricing.pricingMode}
                        language={language}
                        testId="order-pricing-mode"
                      />
                    )}
                    {orderPricing.snapshotId && (
                      <span className="font-mono" data-testid="order-pricing-snapshot">
                        {text('Snapshot', '快照')} {orderPricing.snapshotId.slice(0, 8)}
                      </span>
                    )}
                    <span>
                      {text(
                        'Reference prices are computed at submission and are never rewritten by later base-price, tier, promotion or floor changes.',
                        '参考价按提交时价格计算；后续基础价、等级、促销或底价变化不会改写已提交参考价。'
                      )}
                    </span>
                  </div>
                )}
                <p className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500">
                  <span>{text('Reference prices only.', '仅为参考报价。')}</span>
                  <HelpTooltip label={text('Reference pricing details', '参考价格说明')} align="right">
                    {scope === 'customer' ? customerPriceNote(locale, detail.priceNote) : detail.priceNote}
                  </HelpTooltip>
                </p>
              </div>

              {detail.currentPlan && (
                <div
                  data-testid="order-plan"
                  className="rounded-xl border border-slate-200 p-3 space-y-2 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold">
                      {text('Sales plan', '销售方案')} v{detail.currentPlan.version}
                    </span>
                    <span
                      className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold"
                      data-plan-status={detail.currentPlan.status}
                    >
                      {scope === 'customer'
                        ? customerEnumLabel(locale, 'planStatus', detail.currentPlan.status)
                        : detail.currentPlan.status}
                    </span>
                    <span
                      className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800"
                      data-price-approval={detail.currentPlan.priceApprovalStatus}
                    >
                      {text('Price approval', '价格审批')}:{' '}
                      {scope === 'customer'
                        ? customerEnumLabel(locale, 'priceApproval', detail.currentPlan.priceApprovalStatus)
                        : detail.currentPlan.priceApprovalStatus}
                    </span>
                    {scope !== 'customer' && planPricing?.approvalKind && (
                      <ApprovalKindBadge
                        kind={planPricing.approvalKind}
                        language={language}
                        testId="plan-approval-kind"
                      />
                    )}
                    {scope !== 'customer' && planPricing?.belowFloor && (
                      <BelowFloorBadge language={language} testId="plan-below-floor-badge" />
                    )}
                    {scope !== 'customer' && planPricing?.approvalId && (
                      <span
                        className="font-mono text-[10px] text-slate-400"
                        data-testid="plan-approval-id"
                      >
                        {text('Approval', '审批')} {planPricing.approvalId.slice(0, 8)}
                      </span>
                    )}
                    <span className="ml-auto font-extrabold text-[#ff681e]">
                      {displayUsd(detail.currentPlan.totalCents)}
                    </span>
                  </div>
                  <div className="space-y-1">
                    {detail.currentPlan.lines.map(line => {
                      const pricing = readLinePricing(line, 'plan');
                      const baseUnit = pricing.baseUnitCents ?? pricing.referenceUnitCents;
                      return (
                        <div
                          key={`plan-${line.skuId}`}
                          className="rounded-lg border border-slate-100 p-2"
                          data-price-source={
                            scope !== 'customer' ? pricing.priceSource ?? undefined : undefined
                          }
                          data-below-floor={
                            scope !== 'customer' && pricing.belowFloor ? 'true' : undefined
                          }
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-[10px] text-slate-400">
                              {line.productCode} · {line.skuCode}
                            </span>
                            <span className="min-w-0 flex-1 truncate font-semibold">
                              {productLabel(line)}
                            </span>
                            <span>{line.quantity} PCS</span>
                            <span className="w-20 text-right" data-testid={`plan-unit-${line.skuCode}`}>
                              {displayUsd(line.unitPriceCents)} {perPiece()}
                            </span>
                            <span
                              className="w-24 text-right font-bold"
                              data-testid={`plan-total-${line.skuCode}`}
                            >
                              {displayUsd(pricing.totalCents ?? line.lineTotalCents)}
                            </span>
                            {line.priceChanged &&
                              (scope !== 'customer' ||
                                locale === 'en' ||
                                hasCustomerMessage('price changed')) && (
                                <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
                                  {text('price changed', '已改价')}
                                </span>
                              )}
                          </div>
                          {scope !== 'customer' && (
                            <div className="mt-1 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-1.5">
                              <PriceSourceBadge
                                source={pricing.priceSource}
                                language={language}
                                testId={`plan-line-source-${line.skuCode}`}
                              />
                              {pricing.blockedPolicy && (
                                <StatusBadge
                                  tone="warning"
                                  label={text(
                                    'Policy price blocked — fell back to base price',
                                    '策略价被底价阻断 — 已回退基础价'
                                  )}
                                  language={language}
                                  testId={`plan-line-blocked-${line.skuCode}`}
                                />
                              )}
                              {pricing.belowFloor && (
                                <BelowFloorBadge
                                  language={language}
                                  testId={`plan-line-below-floor-${line.skuCode}`}
                                />
                              )}
                              {pricing.floorCents !== null && pricing.floorCents !== undefined && (
                                <StatusBadge
                                  tone={pricing.belowFloor ? 'warning' : 'neutral'}
                                  label={`${text('Floor', '底价')} ${displayUsd(pricing.floorCents)}`}
                                  language={language}
                                  testId={`plan-line-floor-${line.skuCode}`}
                                />
                              )}
                              {pricing.baseUnitCents !== null &&
                                pricing.baseUnitCents !== undefined &&
                                pricing.baseUnitCents !== line.unitPriceCents && (
                                  <span
                                    className="text-[10px] text-slate-500"
                                    data-testid={`plan-line-base-${line.skuCode}`}
                                  >
                                    {text('Base', '基础价')} {displayUsd(pricing.baseUnitCents)}
                                    {pricing.tierDiscountBp !== null && pricing.tierDiscountBp !== undefined
                                      ? ` · ${text('Tier', '等级')} ${(pricing.tierDiscountBp / 100).toFixed(2)}%`
                                      : ''}
                                    {pricing.promotionId
                                      ? ` · ${text('Promotion', '促销')} ${pricing.promotionId.slice(0, 8)}`
                                      : ''}
                                    {' → '}
                                    {displayUsd(line.unitPriceCents)}
                                  </span>
                                )}
                              {pricing.manualOverride && (
                                <StatusBadge
                                  tone="warning"
                                  label={text('Manual override', '人工改价')}
                                  language={language}
                                  testId={`plan-line-manual-${line.skuCode}`}
                                />
                              )}
                              {pricing.exceptionId && (
                                <StatusBadge
                                  tone="info"
                                  label={`${text('Floor exception', '低价例外')} ${pricing.exceptionId.slice(0, 8)}`}
                                  language={language}
                                  testId={`plan-line-exception-${line.skuCode}`}
                                />
                              )}
                              {baseUnit !== undefined && baseUnit !== line.unitPriceCents && !pricing.baseUnitCents && (
                                <span className="text-[10px] text-slate-500">
                                  {text('Reference', '参考价')} {displayUsd(baseUnit)}
                                </span>
                              )}
                              <PriceBreakdownDetails
                                breakdown={mergeBreakdowns(pricing.breakdown)}
                                language={language}
                                testId={`plan-line-breakdown-${line.skuCode}`}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {planPricing?.pending && (
                    <div
                      className="rounded-lg bg-amber-50 p-2 text-amber-800 space-y-1"
                      data-testid="price-approval-pending-note"
                    >
                      {planPricing.approvalKind === 'BELOW_FLOOR' && scope !== 'customer' ? (
                        <>
                          <div className="font-bold">
                            {text(
                              'BELOW_FLOOR approval pending — highest administrator only',
                              '低于底价审批待处理 — 仅最高管理员'
                            )}
                          </div>
                          <div>
                            {text(
                              'This plan contains a manual price below the floor. Only the highest administrator with pricing.exception.approve (plus step-up re-authentication) can approve it; orders.approve_price alone is not sufficient. The approval is bound to this plan version and price fingerprint and cannot be reused for another plan. The buyer cannot accept until it is approved.',
                              '本方案包含低于底价的人工单价，仅具备 pricing.exception.approve 的最高管理员并在再次验证后可以批准；仅 orders.approve_price 权限不足。审批绑定本方案版本与价格指纹，不能复用于其他方案；审批通过前采购账号不能认可。'
                            )}
                          </div>
                          {planPricing.belowFloorSkuIds.length > 0 && (
                            <div
                              className="break-all font-mono text-[10px]"
                              data-testid="plan-below-floor-skus"
                            >
                              {text('Below-floor SKU(s)', '低于底价 SKU')}:{' '}
                              {planPricing.belowFloorSkuIds.map(skuCodeFor).join(', ')}
                            </div>
                          )}
                          {planPricing.requestedByLabel && (
                            <div className="text-[10px]">
                              {text('Requested by', '申请人')}: {planPricing.requestedByLabel}
                              {planPricing.requestedAt ? ` · ${displayDateTime(planPricing.requestedAt)}` : ''}
                            </div>
                          )}
                        </>
                      ) : (
                        <div>
                          {text(
                            'A business administrator must approve this price change before the buyer can accept.',
                            '业务管理员必须先批准本次改价，采购账号才能认可。'
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  {planPricing?.rejected && (
                    <div
                      className="rounded-lg bg-rose-50 p-2 text-rose-800 space-y-1"
                      data-testid="price-approval-rejected-note"
                    >
                      {planPricing.approvalKind === 'BELOW_FLOOR' && scope !== 'customer' ? (
                        <>
                          <div className="font-bold">
                            {text('BELOW_FLOOR price rejected', '低于底价审批已驳回')}
                          </div>
                          <div>
                            {text(
                              'The highest administrator declined the below-floor price. Sales must raise the price to at least the current floor, or the highest administrator must create a scoped, time-limited floor-price exception before resubmitting.',
                              '最高管理员已驳回低于底价的申请。业务员需将价格调整至不低于当前底价，或由最高管理员创建限定范围与期限的低价例外后重新提交。'
                            )}
                          </div>
                          {planPricing.decidedByLabel && (
                            <div className="text-[10px]">
                              {text('Decided by', '审批人')}: {planPricing.decidedByLabel}
                              {planPricing.decidedAt ? ` · ${displayDateTime(planPricing.decidedAt)}` : ''}
                              {planPricing.decisionNote ? ` · ${planPricing.decisionNote}` : ''}
                            </div>
                          )}
                        </>
                      ) : (
                        <div>
                          {text(
                            'The price change was declined. Sales must submit a new price state.',
                            '改价已被驳回，业务员必须提交新的价格状态。'
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  {planPricing?.superseded && scope !== 'customer' && (
                    <div
                      className="rounded-lg bg-slate-100 p-2 text-slate-700"
                      data-testid="price-approval-superseded-note"
                    >
                      {text(
                        'The previous price approval is SUPERSEDED (the plan/price changed, or a stricter BELOW_FLOOR request replaced it) and can no longer be used. Save a new plan version to request a fresh approval.',
                        '原价格审批已失效（方案/价格已变更，或被更严格的 BELOW_FLOOR 审批取代），不能继续使用；请保存新的方案版本重新申请审批。'
                      )}
                    </div>
                  )}
                  {planPricing?.approved && planPricing.approvalKind === 'BELOW_FLOOR' && scope !== 'customer' && (
                    <div
                      className="rounded-lg bg-emerald-50 p-2 text-emerald-800"
                      data-testid="below-floor-approved-note"
                    >
                      {text(
                        'BELOW_FLOOR price approved by the highest administrator. The approval is bound to this exact plan version/fingerprint and is re-validated at acceptance/confirmation; it cannot be reused for another plan.',
                        '最高管理员已批准低于底价。该审批仅绑定本方案版本/价格指纹，并在接受/确认时再次校验；不能复用于其他方案。'
                      )}
                    </div>
                  )}
                  {scope !== 'customer' && planPricing?.approved && planPricing.decidedByLabel && (
                    <div
                      className="text-[10px] text-slate-500"
                      data-testid="plan-approval-decision"
                    >
                      {text('Approved by', '批准人')}: {planPricing.decidedByLabel}
                      {planPricing.decidedAt ? ` · ${displayDateTime(planPricing.decidedAt)}` : ''}
                      {planPricing.decisionNote ? ` · ${planPricing.decisionNote}` : ''}
                    </div>
                  )}
                  {detail.acceptance && (
                    <div
                      className="rounded-lg bg-emerald-50 p-2 text-emerald-800"
                      data-acceptance-outcome={detail.acceptance.outcome}
                    >
                      {text('Buyer acceptance', '采购认可')}:{' '}
                      {scope === 'customer'
                        ? customerEnumLabel(locale, 'acceptance', detail.acceptance.outcome)
                        : detail.acceptance.outcome}{' '}
                      · {displayDate(detail.acceptance.decidedAt)}
                    </div>
                  )}
                  {detail.currentPlan.status === 'REJECTED' &&
                    detail.currentPlan.priceApprovalStatus !== 'REJECTED' && (
                      <div className="rounded-lg bg-rose-50 p-2 text-rose-800">
                        {text(
                          'The buyer returned this plan to sales.',
                          '采购账号已将方案退回业务员。'
                        )}
                      </div>
                    )}
                  {scope === 'customer' &&
                    detail.status === 'PENDING_CONFIRMATION' &&
                    (detail.canAcceptPlan || detail.canRejectPlan) && (
                      <div className="space-y-2 border-t border-slate-100 pt-2">
                        <div className="flex flex-wrap gap-2">
                          {detail.canAcceptPlan && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void decidePlan('ACCEPTED')}
                              data-testid="order-plan-accept"
                              className="min-h-[40px] rounded-xl bg-emerald-600 px-4 text-xs font-bold text-white disabled:opacity-50"
                            >
                              {text('Accept this plan', '认可该方案')}
                            </button>
                          )}
                          {detail.canRejectPlan && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void decidePlan('REJECTED')}
                              data-testid="order-plan-reject"
                              className="min-h-[40px] rounded-xl border border-rose-300 px-4 text-xs font-bold text-rose-700 disabled:opacity-50"
                            >
                              {text('Reject and return to sales', '拒绝并退回业务员')}
                            </button>
                          )}
                        </div>
                        {detail.canRejectPlan && (
                          <input
                            value={rejectReason}
                            onChange={event => setRejectReason(event.target.value)}
                            maxLength={1000}
                            placeholder={text('Rejection reason (optional)', '拒绝原因（选填）')}
                            className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs"
                            data-testid="order-plan-reject-reason"
                          />
                        )}
                      </div>
                    )}
                </div>
              )}

              {detail.confirmation && (
                <div
                  data-testid="order-confirmation"
                  className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900 space-y-1"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold">{text('Confirmed order', '已确认订单')}</span>
                    {scope !== 'customer' && orderPricing?.pricingMode && (
                      <PricingModeBadge
                        mode={orderPricing.pricingMode}
                        language={language}
                        testId="confirmation-pricing-mode"
                      />
                    )}
                    {scope !== 'customer' && orderPricing?.belowFloor && (
                      <BelowFloorBadge language={language} testId="confirmation-below-floor" />
                    )}
                    {scope !== 'customer' && orderPricing?.snapshotId && (
                      <span
                        className="font-mono text-[10px] text-emerald-900/80"
                        data-testid="confirmation-snapshot"
                      >
                        {text('Snapshot', '快照')} {orderPricing.snapshotId.slice(0, 8)}
                      </span>
                    )}
                    <span className="ml-auto text-base font-extrabold">
                      {displayUsd(detail.confirmation.finalTotalCents)}
                    </span>
                  </div>
                  {scope !== 'customer' && (
                    <div
                      className="text-[10px] leading-relaxed text-emerald-900/80"
                      data-testid="confirmation-snapshot-note"
                    >
                      {text(
                        'Final prices are locked in an immutable confirmation snapshot (engine version + per-line source/base/tier/promotion/floor/exception + price fingerprint). Later base-price, tier, promotion or floor changes never rewrite this confirmed order; any change must follow cancellation/refund/reconfirmation rules. Historical deals and approved snapshots are never recalculated.',
                        '成交价已锁定在不可变的确认快照中（引擎版本 + 每行来源/基础价/等级/促销/底价/例外 + 价格指纹）。之后基础价、等级、促销或底价变化不会改写本已确认订单；如需变更须走取消/退款/重新确认规则。历史成交与已审批快照永不重算。'
                      )}
                    </div>
                  )}
                  {scope !== 'customer' &&
                    Array.isArray(detail.confirmation.finalLines) &&
                    detail.confirmation.finalLines.length > 0 && (
                      <div
                        className="space-y-1 border-t border-emerald-200 pt-1.5"
                        data-testid="confirmation-final-lines"
                      >
                        <div className="text-[10px] font-bold text-emerald-900/80">
                          {text('Final lines (locked snapshot)', '最终成交行（已锁定快照）')}
                        </div>
                        {detail.confirmation.finalLines.map(line => {
                          const pricing = readLinePricing(line, 'final');
                          return (
                            <div
                              key={`final-${line.skuId}`}
                              className="rounded-lg border border-emerald-200 bg-white/70 p-2"
                              data-price-source={pricing.priceSource ?? undefined}
                              data-below-floor={pricing.belowFloor ? 'true' : undefined}
                            >
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono text-[10px] text-slate-500">
                                  {line.productCode} · {line.skuCode}
                                </span>
                                <span className="min-w-0 flex-1 truncate font-semibold">
                                  {productLabel(line)}
                                </span>
                                <span>{line.quantity} PCS</span>
                                <span className="font-mono" data-testid={`final-unit-${line.skuCode}`}>
                                  {displayUsd(pricing.effectiveUnitCents ?? line.unitPriceCents)} {perPiece()}
                                </span>
                                <span className="font-bold" data-testid={`final-total-${line.skuCode}`}>
                                  {displayUsd(pricing.totalCents ?? line.lineTotalCents)}
                                </span>
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                                <PriceSourceBadge
                                  source={pricing.priceSource}
                                  language={language}
                                  testId={`final-line-source-${line.skuCode}`}
                                />
                                {pricing.belowFloor && (
                                  <BelowFloorBadge
                                    language={language}
                                    testId={`final-line-below-floor-${line.skuCode}`}
                                  />
                                )}
                                {pricing.floorCents !== null && pricing.floorCents !== undefined && (
                                  <StatusBadge
                                    tone={pricing.belowFloor ? 'warning' : 'neutral'}
                                    label={`${text('Floor', '底价')} ${displayUsd(pricing.floorCents)}`}
                                    language={language}
                                    testId={`final-line-floor-${line.skuCode}`}
                                  />
                                )}
                                {pricing.exceptionId && (
                                  <StatusBadge
                                    tone="info"
                                    label={`${text('Floor exception', '低价例外')} ${pricing.exceptionId.slice(0, 8)}`}
                                    language={language}
                                    testId={`final-line-exception-${line.skuCode}`}
                                  />
                                )}
                                {pricing.tierDiscountBp !== null && pricing.tierDiscountBp !== undefined && (
                                  <span className="text-[10px] text-slate-500">
                                    {text('Tier', '等级')} {(pricing.tierDiscountBp / 100).toFixed(2)}% ·{' '}
                                    {text('Base', '基础价')} {displayUsd(pricing.baseUnitCents ?? pricing.referenceUnitCents ?? line.referenceUnitPriceCents)}
                                  </span>
                                )}
                                <PriceBreakdownDetails
                                  breakdown={mergeBreakdowns(pricing.breakdown)}
                                  language={language}
                                  testId={`final-line-breakdown-${line.skuCode}`}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  {detail.confirmation.reservation && (
                    <div className="grid gap-1 sm:grid-cols-2">
                      <div>
                        {text('Reservation', '预占')}:{' '}
                        <span
                          data-testid="reservation-status"
                          data-reservation-status={detail.confirmation.reservation.effectiveStatus}
                          className={
                            detail.confirmation.reservation.effectiveStatus === 'EXPIRED'
                              ? 'font-bold text-rose-700'
                              : 'font-bold'
                          }
                        >
                          {scope === 'customer'
                            ? customerEnumLabel(
                                locale,
                                'reservation',
                                detail.confirmation.reservation.effectiveStatus
                              )
                            : detail.confirmation.reservation.effectiveStatus}
                        </span>
                      </div>
                      <div>
                        {text('Expires', '到期')}:{' '}
                        {displayDateTime(detail.confirmation.reservation.expiresAt)}
                      </div>
                      <div>
                        {text('Hard deadline', '最迟期限')}:{' '}
                        {displayDateTime(detail.confirmation.reservation.hardDeadlineAt)}
                      </div>
                      <div>
                        {text('Approved extension', '已批延期')}:{' '}
                        {detail.confirmation.reservation.totalExtensionHours}h
                      </div>
                      {detail.confirmation.reservation.overdue && (
                        <div className="font-bold text-rose-700 sm:col-span-2">
                          {text(
                            'This reservation is overdue. Stock is still held and requires an approved extension or release.',
                            '预占已逾期。库存仍被占用，需要审批延期或释放。'
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {canActAsSales &&
                isInternal(detail) &&
                detail.status === 'PENDING_CONFIRMATION' && (
                  <div
                    data-testid="sales-plan-editor"
                    className="rounded-xl border border-slate-200 p-3 space-y-2 text-xs"
                  >
                    <div className="font-bold">
                      {text('Build the complete plan', '拟定完整方案')}
                    </div>
                    <div className="text-[10px] text-slate-500">
                      {text(
                        'Every line is required. Any manual unit-price change, in either direction, creates a new price approval.',
                        '必须包含全部订单行。任何人工单价改动（升降皆然）都会生成新的价格审批。'
                      )}
                    </div>
                    {detail.lines.map(line => (
                      <div
                        key={`plan-edit-${line.skuId}`}
                        className="flex flex-wrap items-center gap-2"
                      >
                        <span className="min-w-0 flex-1 truncate font-mono text-[10px]">
                          {line.skuCode}
                        </span>
                        <label className="text-[10px] text-slate-500">
                          {text('Qty', '数量')}
                          <input
                            type="number"
                            min={10}
                            value={planDrafts[line.skuId]?.quantity ?? ''}
                            onChange={event =>
                              setPlanDrafts(prev => ({
                                ...prev,
                                [line.skuId]: {
                                  ...(prev[line.skuId] ?? { unitPrice: '' }),
                                  quantity: event.target.value,
                                },
                              }))
                            }
                            data-testid={`plan-qty-${line.skuCode}`}
                            className="ml-1 h-9 w-20 rounded-lg border border-slate-300 px-2 text-center"
                          />
                        </label>
                        <label className="text-[10px] text-slate-500">
                          {text('USD / pc', '美元单价')}
                          <input
                            type="number"
                            min={0.01}
                            step="0.01"
                            value={planDrafts[line.skuId]?.unitPrice ?? ''}
                            onChange={event =>
                              setPlanDrafts(prev => ({
                                ...prev,
                                [line.skuId]: {
                                  ...(prev[line.skuId] ?? { quantity: '' }),
                                  unitPrice: event.target.value,
                                },
                              }))
                            }
                            data-testid={`plan-price-${line.skuCode}`}
                            className="ml-1 h-9 w-24 rounded-lg border border-slate-300 px-2 text-right"
                          />
                        </label>
                      </div>
                    ))}
                    {isProxyMode && (
                      <div className="space-y-1 rounded-lg border border-amber-300 bg-amber-50 p-2 text-[10px] text-amber-950" data-testid="proxy-plan-note">
                        <div className="font-bold">
                          {text('On-behalf save: real operator = current administrator; on behalf of = current salesperson.','代操作保存：真实操作者=当前管理员；被代理=订单当前归属业务员。')}
                        </div>
                        <label className="block font-bold">
                          {text('On-behalf reason (required; bound to step-up & audit)', '代操作原因（必填；绑定再次验证与审计）')} *
                          <textarea
                            value={proxyPlanReason}
                            onChange={event => setProxyPlanReason(event.target.value)}
                            maxLength={500}
                            rows={2}
                            data-testid="proxy-plan-reason"
                            className="fo-input mt-1 min-h-[56px] w-full text-[11px]"
                            placeholder={text('e.g. Salesperson is offline; owner asked admin to save the plan','例如：业务员离线，负责人请管理员代保存方案')}
                          />
                        </label>
                        <div>
                          {text('A reason and step-up re-authentication are required. The buyer still must accept; proxy cannot accept/reject on the buyer\'s behalf. Price/floor/BELOW_FLOOR rules are re-checked on the server.','必须填写原因并通过再次验证；采购账号仍须自行认可，管理员不能代买方接受/拒绝；服务端会重验价格/底价/BELOW_FLOOR 规则。')}
                        </div>
                      </div>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void savePlan()}
                      data-testid="sales-plan-save"
                      data-proxy={isProxyMode ? 'true' : undefined}
                      className="min-h-[40px] rounded-xl bg-slate-900 px-4 text-xs font-bold text-white disabled:opacity-50"
                    >
                      {isProxyMode
                        ? text(
                            `Save plan v${(detail.currentPlan?.version ?? 0) + 1} on behalf (step-up)`,
                            `代操作保存方案 v${(detail.currentPlan?.version ?? 0) + 1}（需再次验证）`
                          )
                        : text(
                            `Save plan v${(detail.currentPlan?.version ?? 0) + 1}`,
                            `保存方案 v${(detail.currentPlan?.version ?? 0) + 1}`
                          )}
                    </button>
                  </div>
                )}

              {canActAsSales &&
                isInternal(detail) &&
                detail.status === 'PENDING_CONFIRMATION' &&
                detail.currentPlan?.status === 'ACCEPTED' &&
                detail.acceptance && (
                  <div
                    data-testid="sales-confirm"
                    className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 space-y-2 text-xs"
                  >
                    <div className="font-bold">
                      {text('Confirm with warehouse allocation', '按仓库分配并正式确认')}
                    </div>
                    <div className="text-[10px] text-emerald-900">
                      {text(
                        'Each line allocation must add up to the accepted quantity. A shortage in any warehouse fails the whole order.',
                        '每行分仓数量合计必须等于已认可数量。任一仓库存不足则整单失败。'
                      )}
                    </div>
                    {isProxyMode && (
                      <div className="space-y-1 rounded-lg border border-amber-300 bg-amber-50 p-2 text-[10px] text-amber-950" data-testid="proxy-confirm-note">
                        <div className="font-bold">
                          {text('On-behalf confirm: real operator = current administrator; on behalf of = current salesperson. The buyer already accepted this exact plan; you are only confirming it.','代操作确认：真实操作者=当前管理员；被代理=订单当前归属业务员。采购账号已认可该方案，此处仅执行确认。')}
                        </div>
                        <label className="block font-bold">
                          {text('On-behalf reason (required; bound to step-up & audit)', '代操作原因（必填；绑定再次验证与审计）')} *
                          <textarea
                            value={proxyConfirmReason}
                            onChange={event => setProxyConfirmReason(event.target.value)}
                            maxLength={500}
                            rows={2}
                            data-testid="proxy-confirm-reason"
                            className="fo-input mt-1 min-h-[56px] w-full text-[11px]"
                            placeholder={text('e.g. Buyer accepted; salesperson unavailable, admin confirming to secure stock','例如：采购已认可，业务员不在，管理员代确认以锁定库存')}
                          />
                        </label>
                        <div>
                          {text('The confirmation transaction re-checks floor price, BELOW_FLOOR approval/exception, SKU freezes, availability and reservations. A stale approval or changed floor returns an explicit error and nothing is written.','确认事务会重新校验底价、BELOW_FLOOR 审批/例外、SKU 冻结、可售与预留；审批失效或底价变化会返回明确错误且不写入。')}
                        </div>
                      </div>
                    )}
                    {detail.currentPlan.lines.map(line => (
                      <div key={`alloc-${line.skuId}`} className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="min-w-0 flex-1 truncate font-mono text-[10px]">
                            {line.skuCode} · {line.quantity} PCS
                          </span>
                          <button
                            type="button"
                            onClick={() => addAllocationRow(line.skuId, 0)}
                            data-testid={`alloc-add-${line.skuCode}`}
                            className="rounded-lg border border-emerald-300 px-2 py-1 text-[10px] font-semibold"
                          >
                            {text('Add warehouse', '添加仓库')}
                          </button>
                        </div>
                        {(allocations[line.skuId] ?? []).map((row, index) => (
                          <div key={`${line.skuId}-${index}`} className="flex flex-wrap items-center gap-2">
                            <select
                              value={row.warehouseId}
                              onChange={event =>
                                updateAllocation(line.skuId, index, {
                                  warehouseId: event.target.value,
                                })
                              }
                              data-testid={`alloc-warehouse-${line.skuCode}-${index}`}
                              className="h-9 min-w-[150px] rounded-lg border border-emerald-300 px-2"
                            >
                              <option value="">{text('Select warehouse', '选择仓库')}</option>
                              {warehouses.filter(item => item.active).map(warehouse => (
                                <option key={warehouse.id} value={warehouse.id}>
                                  {warehouse.code} · {warehouse.nameEn}
                                </option>
                              ))}
                            </select>
                            <input
                              type="number"
                              min={1}
                              value={row.quantity}
                              onChange={event =>
                                updateAllocation(line.skuId, index, {
                                  quantity: event.target.value,
                                })
                              }
                              data-testid={`alloc-qty-${line.skuCode}-${index}`}
                              className="h-9 w-20 rounded-lg border border-emerald-300 px-2 text-center"
                            />
                            <button
                              type="button"
                              onClick={() => removeAllocationRow(line.skuId, index)}
                              className="rounded-lg border border-emerald-300 px-2 py-1 text-[10px]"
                            >
                              {text('Remove', '移除')}
                            </button>
                          </div>
                        ))}
                      </div>
                    ))}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void confirmWithAllocations()}
                      data-testid="sales-confirm-submit"
                      data-proxy={isProxyMode ? 'true' : undefined}
                      className="min-h-[42px] rounded-xl bg-emerald-700 px-4 text-xs font-bold text-white disabled:opacity-50"
                    >
                      {isProxyMode
                        ? text('Confirm order on behalf (step-up)', '代操作确认订单（需再次验证）')
                        : text('Confirm order and reserve stock', '确认订单并预占库存')}
                    </button>
                  </div>
                )}

              {canActAsSales &&
                isInternal(detail) &&
                detail.status === 'CONFIRMED' &&
                detail.confirmation?.reservation && (
                  <div
                    data-testid="sales-reservation-actions"
                    className="rounded-xl border border-slate-200 p-3 space-y-3 text-xs"
                  >
                    {isProxyMode && (
                      <div className="rounded-lg border border-amber-300 bg-amber-50 p-2 text-[10px] text-amber-950" data-testid="proxy-reservation-note">
                        {text(
                          'On-behalf reservation operation: real operator = current administrator; on behalf of = current salesperson. The reason you enter is bound to the step-up token and audit. Requests still require the normal approval; proxy cannot approve on behalf of an approver.',
                          '代操作预占申请：真实操作者=当前管理员；被代理=订单当前归属业务员。填写的原因会绑定再次验证与审计。申请仍需正常审批；管理员不能代审批人批准。'
                        )}
                      </div>
                    )}
                    <div>
                      <div className="font-bold">{text('Request extension', '申请延期')}</div>
                      <div className="mt-1 flex flex-wrap items-center gap-2">
                        <input
                          type="number"
                          min={1}
                          max={240}
                          value={extensionHours}
                          onChange={event => setExtensionHours(event.target.value)}
                          data-testid="extension-hours"
                          className="h-9 w-20 rounded-lg border border-slate-300 px-2 text-center"
                        />
                        <input
                          value={extensionReason}
                          onChange={event => setExtensionReason(event.target.value)}
                          maxLength={1000}
                          placeholder={text('Reason', '原因')}
                          data-testid="extension-reason"
                          className="h-9 min-w-[180px] flex-1 rounded-lg border border-slate-300 px-2"
                        />
                        <button
                          type="button"
                          disabled={busy || detail.pendingExtensionRequest}
                          onClick={() => void submitExtension()}
                          data-testid="extension-submit"
                          className="min-h-[36px] rounded-lg bg-slate-900 px-3 font-semibold text-white disabled:opacity-50"
                        >
                          {text('Request', '提交')}
                        </button>
                      </div>
                    </div>
                    <div>
                      <div className="font-bold">
                        {text('Request full release / exception cancellation', '申请整单释放/异常取消')}
                      </div>
                      <div className="mt-1 space-y-1">
                        <textarea
                          value={releaseReason}
                          onChange={event => setReleaseReason(event.target.value)}
                          maxLength={500}
                          placeholder={text('Release reason', '释放原因')}
                          data-testid="release-reason"
                          className="w-full rounded-lg border border-slate-300 p-2"
                          rows={2}
                        />
                        <textarea
                          value={verificationNote}
                          onChange={event => setVerificationNote(event.target.value)}
                          maxLength={1000}
                          placeholder={text(
                            'Manual verification note: explicitly confirm unpaid and not shipped',
                            '人工核实说明：必须明确未付款、未出库'
                          )}
                          data-testid="release-verification-note"
                          className="w-full rounded-lg border border-slate-300 p-2"
                          rows={2}
                        />
                        <label className="flex items-center gap-2 text-[11px]">
                          <input
                            type="checkbox"
                            checked={verifiedUnpaid}
                            onChange={event => setVerifiedUnpaid(event.target.checked)}
                            data-testid="release-verify-unpaid"
                            className="h-4 w-4"
                          />
                          {text(
                            'I manually verified that payment is unpaid.',
                            '我已人工核实付款状态为未付款。'
                          )}
                        </label>
                        <label className="flex items-center gap-2 text-[11px]">
                          <input
                            type="checkbox"
                            checked={verifiedNotShipped}
                            onChange={event => setVerifiedNotShipped(event.target.checked)}
                            data-testid="release-verify-not-shipped"
                            className="h-4 w-4"
                          />
                          {text(
                            'I manually verified that the goods are not shipped.',
                            '我已人工核实货物未出库。'
                          )}
                        </label>
                        <div className="text-[10px] text-rose-700">
                          {text(
                            'Only a verified unpaid / not-shipped order may use this path. Payment or shipment evidence blocks it.',
                            '仅核实为未付款、未出库的订单可走此路径；已付款或已出库会被拒绝。'
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={busy || detail.pendingReleaseRequest}
                          onClick={() => void submitRelease()}
                          data-testid="release-submit"
                          className="min-h-[36px] rounded-lg border border-rose-300 px-3 font-semibold text-rose-700 disabled:opacity-50"
                        >
                          {text('Submit for approval', '提交审批')}
                        </button>
                      </div>
                    </div>
                  </div>
                )}

              <div className="grid sm:grid-cols-2 gap-2 text-xs">
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="text-slate-400">{text('Delivery', '交付')}</div>
                  <div className="font-semibold">
                    {scope === 'customer'
                      ? t(detail.shippingMethod)
                      : shippingMethodLabel(detail.shippingMethod, language)}{' '}
                    · {detail.destinationCountryAlpha3} ·{' '}
                    {text('expected ship', '预计发货')} {displayDate(detail.expectedShipDate)}
                  </div>
                  {detail.shippingRequirements && (
                    <div className="text-slate-600 mt-1">{detail.shippingRequirements}</div>
                  )}
                </div>
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="text-slate-400">{text('Status note', '状态说明')}</div>
                  <div className="text-slate-600">{scope === 'customer' ? customerSystemNote(locale, detail.customerVisibleNote) : detail.customerVisibleNote}</div>
                  {detail.cancelReason && (
                    <div className="text-rose-700 mt-1">
                      {text('Cancellation', '取消原因')}:{' '}
                      {scope === 'customer'
                        ? customerSystemNote(locale, detail.cancelReason)
                        : detail.cancelReason}
                    </div>
                  )}
                </div>
              </div>

              <div>
                <div className="text-xs font-bold text-slate-700 mb-1">{text('History', '历史')}</div>
                <div className="space-y-1">
                  {detail.history.map((event, index) => {
                    // Customer timeline: localized event label + detail with the
                    // server's English label stripped; user-entered reasons stay
                    // verbatim. Internal staff keep the raw audit reason.
                    const customerDetail =
                      scope === 'customer'
                        ? customerHistoryEventDetail(locale, event.eventType, event.reason)
                        : '';
                    return (
                      <div
                        key={`${event.eventType}-${index}`}
                        className="p-2 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-600 flex flex-wrap gap-2"
                        data-event-type={event.eventType}
                      >
                        <span className="font-semibold">
                          {scope === 'customer'
                            ? customerHistoryEventLabel(locale, event.eventType)
                            : internalEventLabel(event.eventType)}
                        </span>
                        {scope === 'customer' ? (
                          customerDetail ? <span className="break-words">{customerDetail}</span> : null
                        ) : (
                          <span>{event.reason}</span>
                        )}
                        {'actorLabel' in event && scope !== 'customer' && (
                          <span className="text-slate-400">{text('by', '由')} {event.actorLabel}</span>
                        )}
                        {scope !== 'customer' &&
                          (() => {
                            const details = (event as { details?: Record<string, unknown> }).details ?? {};
                            const proxy =
                              details.proxy && typeof details.proxy === 'object'
                                ? (details.proxy as Record<string, unknown>)
                                : {};
                            const privileged =
                              details.privileged === true ||
                              proxy.privileged === true ||
                              details.proxy === true;
                            if (!privileged) return null;
                            const operator = String(
                              details.operatorLabel ??
                                proxy.operatorLabel ??
                                details.actorLabel ??
                                ('actorLabel' in event ? event.actorLabel : '—')
                            );
                            const onBehalf = String(
                              details.onBehalfOfLabel ??
                                proxy.onBehalfOfLabel ??
                                details.onBehalfOfUserId ??
                                proxy.onBehalfOfUserId ??
                                '—'
                            );
                            const reason = String(
                              details.reason ?? proxy.reason ?? event.reason ?? '—'
                            );
                            return (
                              <span
                                className="inline-flex flex-wrap items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[9px] font-bold text-amber-900"
                                data-testid="history-proxy-badge"
                              >
                                {text('Admin on-behalf', '管理员代操作')} ·{' '}
                                {text('operator', '操作者')} {operator} ·{' '}
                                {text('on behalf of', '被代理')} {onBehalf} ·{' '}
                                {text('reason', '原因')} {reason}
                              </span>
                            );
                          })()}
                        <span className="ml-auto text-slate-400">{displayDate(event.createdAt)}</span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {scope === 'customer' && detail.status === 'PENDING_CONFIRMATION' && (
                <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-100">
                  {!detail.currentPlan && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void saveLines()}
                      className="min-h-[42px] px-4 rounded-xl bg-slate-900 text-white text-xs font-bold disabled:opacity-50"
                      data-testid="order-modify-save"
                    >
                      {text('Save quantity changes', '保存数量变更')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setCancelOpen(true)}
                    className="min-h-[42px] px-4 rounded-xl border border-rose-300 text-rose-700 text-xs font-bold"
                    data-testid="order-cancel-open"
                  >
                    {text('Cancel order', '取消订单')}
                  </button>
                  <span className="text-[10px] text-slate-500 self-center">
                    {detail.currentPlan
                      ? text(
                          'A plan is active. Reject it or cancel the order to return to sales.',
                          '方案已提交。可拒绝方案或取消订单退回业务员。'
                        )
                      : text(
                          'Only pending-confirmation orders can be changed or cancelled.',
                          '只有待确认订单可以修改或取消。'
                        )}
                  </span>
                </div>
              )}

              {scope === 'customer' && cancelOpen && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 space-y-2">
                  <div className="text-xs font-semibold text-rose-800">
                    {text('Cancel this pending order? This cannot be undone.', '取消该待确认订单？此操作不可撤销。')}
                  </div>
                  <input
                    value={cancelReason}
                    onChange={event => setCancelReason(event.target.value)}
                    maxLength={500}
                    placeholder={text('Reason (optional, max 500 characters)', '原因（选填，最多 500 字符）')}
                    className="w-full h-10 px-3 rounded-xl border border-rose-200 text-xs"
                    data-testid="order-cancel-reason"
                  />
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void confirmCancel()}
                      className="min-h-[40px] px-4 rounded-xl bg-rose-600 text-white text-xs font-bold disabled:opacity-50"
                      data-testid="order-cancel-confirm"
                    >
                      {text('Confirm cancellation', '确认取消')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setCancelOpen(false)}
                      className="min-h-[40px] px-4 rounded-xl border border-rose-300 text-xs font-semibold"
                    >
                      {text('Keep order', '保留订单')}
                    </button>
                  </div>
                </div>
              )}

              {canActAsSales && detail.status === 'PENDING_CONFIRMATION' && (
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 text-[10px] text-slate-500">
                  {detail.currentPlan?.status === 'ACCEPTED'
                    ? text(
                        'The buyer accepted the current plan. Use the allocation panel above to confirm.',
                        '采购账号已认可当前方案。请在上方分仓面板中正式确认。'
                      )
                    : text(
                        'Save a complete plan first. A changed price needs business approval before the buyer can accept.',
                        '请先保存完整方案。改价需业务管理员审批后，采购账号才能认可。'
                      )}
                </div>
              )}

              {scope === 'admin' && !proxyCanAct && (
                <div className="flex items-start gap-2 rounded-xl bg-slate-50 border border-slate-200 p-3 text-[11px] text-slate-600">
                  <ShieldAlert className="w-4 h-4 mt-0.5 shrink-0" />
                  {isProxyMode
                    ? text(
                        'Administrator supervision is read-only for this order state. Price, extension and release decisions are in the Approvals tab and require the explicit approval permissions. On-behalf operations are available only for pending-confirmation orders and confirmed orders with an active reservation.',
                        '当前订单状态下管理员监督为只读。价格、延期与释放审批在“审批”页，需显式审批权限；代操作仅适用于待确认订单及含有效预占的已确认订单。'
                      )
                    : text(
                        'Administrator supervision is read-only. Price, extension and release decisions are in the Approvals tab and require the explicit approval permissions.',
                        '管理员监督为只读。价格、延期与释放审批在“审批”页，需显式审批权限。'
                      )}
                </div>
              )}
          </div>
        ) : null;

        const isCustomerScope = scope === 'customer';
        // Resolve a section panel for the currently loaded order. Static nodes
        // pass through; render props receive the loaded order and are only
        // invoked once `detail` exists (never with a half-loaded order). While
        // the order is still loading, a customer panel shows the standard
        // loading block and an internal panel keeps its honest placeholder.
        const resolveSection = (value: OrderSectionContent | undefined): React.ReactNode => {
          if (typeof value === 'function') {
            if (!detail) {
              return isCustomerScope ? (
                <LoadingBlock label={t('Loading order detail…')} />
              ) : undefined;
            }
            return value(detail);
          }
          return value;
        };
        const internalSections: Array<[OrderSectionKey, string, string]> = [
          ['finance', 'Finance', '财务'],
          ['fulfillment', 'Fulfillment', '履约'],
          ['documents', 'Documents', '单据'],
          ['afterSales', 'After-sales', '售后'],
          ['logs', 'Logs', '日志'],
        ];
        const customerFallbackLabels: Record<string, string> = {
          finance: 'Payment recorded',
          fulfillment: 'Delivery',
          documents: 'Order details',
          afterSales: 'Order details',
          logs: 'History',
        };
        const drawerSections: OrderDrawerSection[] = isCustomerScope
          ? [
              { key: 'overview', label: customerSectionLabel('Order details', 'Order details') },
              ...internalSections
                .filter(([key]) => {
                  const value = extraSections?.[key];
                  return value !== undefined && value !== null;
                })
                .map(([key, en]) => ({
                  key,
                  label: customerSectionLabel(en, customerFallbackLabels[key] ?? 'Order details'),
                  content: resolveSection(extraSections?.[key]),
                })),
            ]
          : [
              { key: 'overview', label: text('Overview', '概览') },
              ...internalSections.map(([key, en, zh]) => ({
                key,
                label: text(en, zh),
                content: resolveSection(extraSections?.[key]),
              })),
            ];
        const drawerTestId =
          adminDrawerKind === 'customer' ? 'customer-detail-drawer' : 'order-detail-drawer';
        const drawerCloseTestId = `${adminDrawerKind}-drawer-close`;

        if (adminDrawerKind === 'customer') {
          return (
            <OrderDrawer
              open={adminDrawerOpen}
              onClose={closeAdminDrawer}
              onClosed={clearAdminDrawer}
              testId={drawerTestId}
              closeTestId={drawerCloseTestId}
              closeLabel={text('Close', '关闭')}
              title={text('Customer details', '客户资料')}
              subtitle={
                customerOrder
                  ? `${customerOrder.company.customerCode} · ${customerOrder.company.shortName}`
                  : undefined
              }
            >
              {renderCustomerDetail()}
            </OrderDrawer>
          );
        }

        return (
          <OrderDrawer
            open={adminDrawerOpen}
            onClose={closeAdminDrawer}
            onClosed={clearAdminDrawer}
            testId={drawerTestId}
            closeTestId={drawerCloseTestId}
            closeLabel={text('Close', '关闭')}
            title={detail?.orderNo ?? text('Order details', '订单详情')}
            subtitle={
              <>
                {text('Order details', '订单详情')}
                {detail && isInternal(detail)
                  ? ` · ${detail.company.customerCode} · ${detail.company.shortName}`
                  : ''}
              </>
            }
            status={
              detail ? (
                <OrderStatusBadge
                  status={detail.status as OrderStatus}
                  language={isCustomerScope ? 'en' : language}
                  customerLocale={isCustomerScope ? locale : undefined}
                />
              ) : undefined
            }
            badges={
              detail ? (
                <>
                  <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-bold text-slate-600">
                    {text('Revision', '版本')} {detail.revision}
                  </span>
                  <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-bold text-slate-600">
                    {text('Submitted', '提交')} {displayDate(detail.submittedAt)}
                  </span>
                  {detail.currentPlan && (
                    <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-bold text-sky-800">
                      {scope === 'customer' ? t('Sales plan') : text('Plan', '方案')} v
                      {detail.currentPlan.version}
                    </span>
                  )}
                  {detail.confirmation && (
                    <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                      {scope === 'customer' ? t('Confirmed') : text('Confirmed', '已确认')}
                    </span>
                  )}
                  {isCustomerScope === false && orderPricing?.pricingMode && (
                    <PricingModeBadge
                      mode={orderPricing.pricingMode}
                      language={language}
                      testId="drawer-pricing-mode"
                    />
                  )}
                  {isCustomerScope === false && orderPricing?.belowFloor && (
                    <BelowFloorBadge language={language} testId="drawer-below-floor" />
                  )}
                  {isCustomerScope === false &&
                    (orderPricing?.privileged || proxyIdentity?.privileged) && (
                      <StatusBadge
                        tone="warning"
                        label={text('Admin on-behalf recorded', '含管理员代操作')}
                        language={language}
                        testId="drawer-proxy-badge"
                      />
                    )}
                </>
              ) : undefined
            }
            meta={
              detail ? (
                <>
                  {isInternal(detail) ? (
                    <>
                      {text('Submitted by', '提交人')} {detail.submittedByUsername}
                      {scope === 'sales' && detail.currentAssignedSalesUserId
                        ? ` · ${text('Assigned', '负责')} ${salesperson(detail.currentAssignedSalesUserId)}`
                        : ''}
                    </>
                  ) : (
                    <>
                      {t('Expected ship')} {displayDate(detail.expectedShipDate)}
                    </>
                  )}
                </>
              ) : undefined
            }
            sections={drawerSections}
            activeSection={activeSection}
            onSectionChange={changeSection}
            placeholderLabel={section =>
              text(
                `${section.label} is not connected yet. It will be provided by a later module.`,
                `${section.label}分节尚未接入，将由后续模块提供面板。`
              )
            }
          >
            {notice && (
              <div
                role="status"
                data-testid="order-drawer-notice"
                className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800"
              >
                {scope === 'customer' ? t(notice) : notice}
              </div>
            )}
            {actionError !== null && actionError !== '' && detail && (
              <div
                role="alert"
                data-testid="order-drawer-error"
                className="mb-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800"
              >
                {localizedError(actionError)}
              </div>
            )}
            {detailLoading ? (
              <LoadingBlock
                label={
                  scope === 'customer'
                    ? t('Loading order detail…')
                    : text('Loading order detail…', '正在加载订单详情…')
                }
              />
            ) : orderContent ? (
              orderContent
            ) : (
              <ErrorBlock
                message={localizedError(
                  actionError || text('The order could not be loaded.', '订单加载失败。')
                )}
                onRetry={() => selectedId && void loadDetail(selectedId)}
              />
            )}
          </OrderDrawer>
        );
      })()}
    </div>
  );
};
