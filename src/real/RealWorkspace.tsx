import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  Boxes,
  ClipboardList,
  Image as ImageIcon,
  LayoutDashboard,
  ListTodo,
  LogOut,
  Package,
  RefreshCw,
  Settings2,
  Shield,
  ShieldCheck,
  ShoppingCart,
  Sparkles,
  Trash2,
  Truck,
  Upload,
  UserPlus,
  Users,
  Wallet,
  BarChart3,
  Target,
  ListChecks,
  Zap,
  Wrench,
} from 'lucide-react';
import { CustomerLanguageSelect, useCustomerLanguage } from '../i18n/customerLanguage';
import { customerMessage } from '../i18n/customerMessages';
import type { AuthUserDto } from '../auth/api';
import { CustomerCatalogView } from './views/CustomerCatalogView';
import { AccountSettingsView } from './views/AccountSettingsView';
import { CataloguePreviewView } from './views/CataloguePreviewView';
import { AdminCatalogView } from './views/AdminCatalogView';
import { AdminCustomersView } from './views/AdminCustomersView';
import { InventoryView } from './views/InventoryView';
import { ImportView } from './views/ImportView';
import { SetupView } from './views/SetupView';
import { CartView } from './views/CartView';
import { OrdersView } from './views/OrdersView';
import { ApprovalsView } from './views/ApprovalsView';
import { TierPreviewView } from './views/TierPreviewView';
import { ImageWorkbenchView } from './views/v1Admin/ImageWorkbenchView';
import { FinanceWorkbenchView, FINANCE_VIEW_PERMISSIONS } from './views/v1Finance/FinanceWorkbenchView';
import { FinanceOrderPanel } from './views/v1Finance/FinanceOrderPanel';
import { PricingWorkbenchView } from './views/v1Pricing';
import {
  AfterSalesOrderPanel,
  AfterSalesView,
  DocumentsOrderPanel,
  FulfillmentOrderPanel,
  FulfillmentWorkbenchView,
  OrderActivityPanel,
  AFTER_SALES_VIEW_PERMISSIONS,
  FULFILLMENT_VIEW_PERMISSIONS,
} from './views/v1Fulfillment';
import { ProductImportView } from './views/v1Admin/ProductImportView';
import {
  AnalyticsDashboardView,
  FollowUpsView,
  PerformanceTargetsView,
  QuickOrderView,
} from './views/v1Analytics';
import {
  CustomerNotificationBell,
  CustomerNotificationsView,
  CustomerRequestsView,
  NotificationsView,
  AuditOpsView,
  OrderDeletionView,
  SecurityCenterView,
  TeamView,
  WorkbenchView,
} from './views/v1Ops';
import { NotificationBell, StepUpProvider } from './components/v1Ops';
import { parseV1DeepLink } from './components/v1Ops/deepLink';
import { RealCartProvider, useRealCart } from './cart';
import { RealSidebar, type RealSidebarGroup } from './RealSidebar';
import { RealTopbar } from './RealTopbar';
import { BrandLockup } from '../components/BrandLockup';
import { formatCartBadge } from '../utils/cartCount';
import {
  InternalLanguageProvider,
  translateInternalText,
  useInternalLanguage,
} from './internalLanguage';

type TabKey =
  | 'catalog'
  | 'cart'
  | 'orders'
  | 'products'
  | 'media'
  | 'product-import'
  | 'inventory'
  | 'import'
  | 'setup'
  | 'tiers'
  | 'pricing'
  | 'customers'
  | 'customer-requests'
  | 'team'
  | 'workbench'
  | 'notifications'
  | 'order-deletion'
  | 'finance'
  | 'fulfillment'
  | 'after-sales'
  | 'security'
  | 'analytics'
  | 'performance'
  | 'followups'
  | 'quick-order'
  | 'audit-ops'
  | 'approvals'
  | 'preview'
  | 'account';

const TAB_LABELS: Record<TabKey, { en: string; zh: string; icon: React.ReactNode }> = {
  account: { en: 'Account settings', zh: '账户设置', icon: <Settings2 className="w-4 h-4" /> },
  preview: { en: 'Customer preview', zh: '客户视角', icon: <Package className="w-4 h-4" /> },
  catalog: { en: 'Catalogue', zh: '商品目录', icon: <Package className="w-4 h-4" /> },
  cart: { en: 'Cart', zh: '购物车', icon: <ShoppingCart className="w-4 h-4" /> },
  orders: { en: 'Orders', zh: '订单', icon: <ClipboardList className="w-4 h-4" /> },
  products: { en: 'Products', zh: '商品', icon: <Package className="w-4 h-4" /> },
  media: { en: 'Image workbench', zh: '图片工作台', icon: <ImageIcon className="w-4 h-4" /> },
  'product-import': { en: 'Product import', zh: '产品导入', icon: <Upload className="w-4 h-4" /> },
  inventory: { en: 'Inventory', zh: '库存', icon: <Boxes className="w-4 h-4" /> },
  import: { en: 'Import', zh: '导入', icon: <Upload className="w-4 h-4" /> },
  setup: { en: 'Setup', zh: '基础设置', icon: <Settings2 className="w-4 h-4" /> },
  tiers: { en: 'Customer tiers', zh: '客户等级与折扣', icon: <Sparkles className="w-4 h-4" /> },
  pricing: { en: 'Pricing & promotions', zh: '定价与促销', icon: <Wallet className="w-4 h-4" /> },
  customers: { en: 'Customers', zh: '客户管理', icon: <Users className="w-4 h-4" /> },
  'customer-requests': { en: 'Customer requests', zh: '客户申请与归属', icon: <UserPlus className="w-4 h-4" /> },
  team: { en: 'Team & access', zh: '团队与权限', icon: <Users className="w-4 h-4" /> },
  workbench: { en: 'Workbench', zh: '工作台', icon: <LayoutDashboard className="w-4 h-4" /> },
  notifications: { en: 'Notifications', zh: '消息中心', icon: <Bell className="w-4 h-4" /> },
  'order-deletion': { en: 'Delete / archive', zh: '删除与归档', icon: <Trash2 className="w-4 h-4" /> },
  finance: { en: 'Finance', zh: '财务', icon: <Wallet className="w-4 h-4" /> },
  fulfillment: { en: 'Fulfilment', zh: '履约', icon: <Truck className="w-4 h-4" /> },
  'after-sales': { en: 'After-sales', zh: '售后', icon: <RefreshCw className="w-4 h-4" /> },
  security: { en: 'Security & audit', zh: '安全与审计', icon: <Shield className="w-4 h-4" /> },
  approvals: { en: 'Approvals', zh: '审批', icon: <ShieldCheck className="w-4 h-4" /> },
  analytics: { en: 'Analytics', zh: '经营分析', icon: <BarChart3 className="w-4 h-4" /> },
  performance: { en: 'Targets & performance', zh: '目标与业绩', icon: <Target className="w-4 h-4" /> },
  followups: { en: 'Follow-ups & notes', zh: '跟进与备注', icon: <ListChecks className="w-4 h-4" /> },
  'quick-order': { en: 'Quick order', zh: '快速订货', icon: <Zap className="w-4 h-4" /> },
  'audit-ops': { en: 'Audit & operations', zh: '审计与运维', icon: <Wrench className="w-4 h-4" /> },
};

const CartBadge: React.FC<{ onOpen: () => void }> = ({ onOpen }) => {
  const { cart } = useRealCart();
  const { t, locale } = useCustomerLanguage();
  const count = cart?.itemCount ?? 0;
  const badge = formatCartBadge(count);
  if (!cart) return null;
  return (
    <button
      type="button"
      onClick={onOpen}
      data-testid="cart-badge"
      aria-label={customerMessage(locale, count === 1 ? 'Cart, {count} SKU line' : 'Cart, {count} SKU lines', {count})}
      className="fo-btn flex min-h-[42px] items-center gap-2 border-[var(--line)] bg-white text-[var(--ink)]"
    >
      <span className="relative">
        <ShoppingCart className="w-4 h-4" />
        {count > 0 && (
          <span
            data-testid="cart-badge-count"
            className="absolute -right-2 -top-2 grid h-4 min-w-[16px] place-items-center rounded-full bg-[var(--orange)] px-1 text-[9px] font-bold text-[var(--ink)]"
          >
            {badge}
          </span>
        )}
      </span>
      <span className="hidden sm:inline">{t('Cart')}</span>
    </button>
  );
};

const INTERNAL_GROUPS: Array<{
  label: { en: string; zh: string };
  keys: TabKey[];
}> = [
  { label: { en: 'Workbench', zh: '工作台' }, keys: ['workbench', 'notifications'] },
  { label: { en: 'Insights', zh: '经营' }, keys: ['analytics', 'performance', 'followups'] },
  { label: { en: 'Catalogue', zh: '商品目录' }, keys: ['products', 'media', 'product-import', 'preview'] },
  { label: { en: 'Operations', zh: '运营' }, keys: ['inventory', 'import', 'setup'] },
  { label: { en: 'Customers', zh: '客户' }, keys: ['customers', 'customer-requests', 'team'] },
  { label: { en: 'Orders', zh: '订单' }, keys: ['orders', 'approvals', 'order-deletion', 'quick-order'] },
  { label: { en: 'Pricing', zh: '定价' }, keys: ['tiers', 'pricing'] },
  { label: { en: 'Finance', zh: '财务' }, keys: ['finance'] },
  { label: { en: 'Fulfilment', zh: '履约' }, keys: ['fulfillment', 'after-sales'] },
  { label: { en: 'Security', zh: '安全' }, keys: ['security', 'audit-ops'] },
  { label: { en: 'Account', zh: '账户' }, keys: ['account'] },
];

const CustomerWorkspaceShell: React.FC<{
  user: AuthUserDto;
  onSignOut: () => void | Promise<void>;
  tabs: TabKey[];
  activeTab: TabKey;
  setActiveTab: (tab: TabKey) => void;
  renderTab: () => React.ReactNode;
  onBrowseCatalogue: () => void;
  notificationBell?: React.ReactNode;
}> = ({ user, onSignOut, tabs, activeTab, setActiveTab, renderTab, onBrowseCatalogue, notificationBell }) => {
  const { t } = useCustomerLanguage();
  return (
  <div className="flex min-h-screen flex-col bg-[var(--bg)] text-[var(--ink)]">
    <header className="sticky top-0 z-40 border-b border-[var(--line)] bg-white/95 backdrop-blur">
      <div className="mx-auto flex w-full max-w-[1660px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6 lg:px-10">
        <div className="flex min-w-0 items-center gap-3">
          <BrandLockup
            testId="brand-lockup"
            onClick={onBrowseCatalogue}
            actionLabel={t('AOKING Direct — Return to catalogue')}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {notificationBell}
          <CustomerLanguageSelect />
          <CartBadge onOpen={() => setActiveTab('cart')} />
          <div
            data-testid="real-user-meta"
            className="max-w-[180px] text-right text-[11px] leading-tight sm:max-w-none"
          >
            <div className="truncate font-semibold">{user.displayName}</div>
            <div className="truncate font-mono text-[var(--muted)]">{user.username}</div>
          </div>
          <button
            type="button"
            onClick={() => void onSignOut()}
            aria-label={t('Sign out')}
            className="fo-btn flex min-h-[42px] items-center gap-2"
          >
            <LogOut className="w-4 h-4" />
            <span className="hidden sm:inline">{t('Sign out')}</span>
          </button>
        </div>
      </div>
      {tabs.length > 1 && (
        <nav
          className="mx-auto flex w-full max-w-[1660px] gap-1 overflow-x-auto px-3 pb-2 sm:px-6 lg:px-10"
          aria-label={t('Customer sections')}
        >
          {tabs.map(tab => {
            const label = TAB_LABELS[tab];
            const active = tab === activeTab;
            return (
              <button
                key={tab}
                type="button"
                onClick={() => setActiveTab(tab)}
                aria-current={active ? 'page' : undefined}
                data-testid={`real-tab-${tab}`}
                className={`flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-[10px] px-3.5 text-xs font-bold transition-colors ${
                  active
                    ? 'bg-[var(--nav-active-bg)] text-white'
                    : 'text-[var(--muted)] hover:bg-[var(--subtle-bg)] hover:text-[var(--ink)]'
                }`}
              >
                <span className={active ? 'text-[var(--orange)]' : ''}>{label.icon}</span>
                {t(label.en)}
              </button>
            );
          })}
        </nav>
      )}
    </header>

    <main className="mx-auto w-full max-w-[1660px] flex-1 px-3 py-4 sm:px-6 sm:py-6 lg:px-10">
      {renderTab()}
    </main>
  </div>
  );
};

const InternalWorkspaceShell: React.FC<{
  user: AuthUserDto;
  onSignOut: () => void | Promise<void>;
  tabs: TabKey[];
  activeTab: TabKey;
  setActiveTab: (tab: TabKey) => void;
  renderTab: () => React.ReactNode;
  notificationBell?: React.ReactNode;
}> = ({ user, onSignOut, tabs, activeTab, setActiveTab, renderTab, notificationBell }) => {
  const { language, setLanguage } = useInternalLanguage();
  const [navigationOpen, setNavigationOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!navigationOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setNavigationOpen(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const sidebar = document.getElementById('real-sidebar');
      const focusable = Array.from(
        sidebar?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        ) ?? []
      );
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKeyDown);
      requestAnimationFrame(() => menuButtonRef.current?.focus());
    };
  }, [navigationOpen]);

  useEffect(() => {
    const media = window.matchMedia('(min-width: 1024px)');
    const closeOnDesktop = () => {
      if (media.matches) setNavigationOpen(false);
    };
    closeOnDesktop();
    media.addEventListener('change', closeOnDesktop);
    return () => media.removeEventListener('change', closeOnDesktop);
  }, []);

  const groups = useMemo<RealSidebarGroup[]>(() => {
    const grouped = INTERNAL_GROUPS.map(group => ({
      label: language === 'zh' ? group.label.zh : group.label.en,
      items: group.keys
        .filter(key => tabs.includes(key))
        .map(key => ({
          key,
          label: language === 'zh' ? TAB_LABELS[key].zh : TAB_LABELS[key].en,
          icon: TAB_LABELS[key].icon,
        })),
    })).filter(group => group.items.length > 0);
    const groupedKeys = new Set(INTERNAL_GROUPS.flatMap(group => group.keys));
    const leftovers = tabs.filter(key => !groupedKeys.has(key));
    if (leftovers.length) {
      grouped.push({
        label: language === 'zh' ? '其他' : 'Workspace',
        items: leftovers.map(key => ({
          key,
          label: language === 'zh' ? TAB_LABELS[key].zh : TAB_LABELS[key].en,
          icon: TAB_LABELS[key].icon,
        })),
      });
    }
    return grouped;
  }, [language, tabs]);

  const activeLabel = TAB_LABELS[activeTab];

  return (
    <div
      data-testid="internal-shell"
      className="min-h-screen bg-[var(--bg)] text-[var(--ink)]"
    >
      <RealSidebar
        groups={groups}
        activeKey={activeTab}
        open={navigationOpen}
        language={language}
        onSelect={key => {
          setActiveTab(key as TabKey);
          setNavigationOpen(false);
        }}
        onClose={() => setNavigationOpen(false)}
      />
      <div className="flex min-h-screen flex-col lg:pl-[248px]">
        <RealTopbar
          user={user}
          title={language === 'zh' ? activeLabel.zh : activeLabel.en}
          language={language}
          onLanguageChange={setLanguage}
          onSignOut={onSignOut}
          onOpenNavigation={() => setNavigationOpen(true)}
          navigationOpen={navigationOpen}
          menuButtonRef={menuButtonRef}
          notificationActions={notificationBell}
        />
        <main className="mx-auto w-full min-w-0 max-w-[1660px] flex-1 px-3 py-4 sm:px-6 sm:py-6 lg:px-10">
          {renderTab()}
        </main>
      </div>
    </div>
  );
};

const WorkspaceShell: React.FC<{
  user: AuthUserDto;
  onSignOut: () => void | Promise<void>;
  onUserChange: (user: AuthUserDto) => void;
}> = ({ user, onSignOut, onUserChange }) => {
  const isCustomer = user.type === 'customer';
  const can = (permission: string) => user.permissions.includes(permission);
  const canAny = (...permissions: string[]) => permissions.some(permission => can(permission));
  const { refresh: refreshCart } = useRealCart();
  const canPreview = !isCustomer && user.roles.some(role => role === 'admin' || role === 'business_admin') && can('orders.manage_confirmers');
  const canApprove =
    can('orders.approve_price') ||
    can('orders.approve_extension') ||
    can('orders.approve_release') ||
    can('orders.manage_confirmers');
  const canCatalogAdmin =
    can('catalog.manage') || canAny('catalog.write', 'media.write', 'catalog.publish');
  const canReadCatalogueAsManager =
    can('catalog.read') && canAny('orders.read_all', 'sales.read_all', 'customers.read_all');

  const tabs = useMemo<TabKey[]>(() => {
    if (isCustomer) return ['catalog', 'cart', 'orders', 'quick-order', 'notifications', 'account'];
    const result: TabKey[] = [];
    if (canCatalogAdmin || canReadCatalogueAsManager) {
      result.push('products', 'media', 'product-import');
    }
    if (can('catalog.manage')) {
      result.push('inventory', 'import', 'setup');
    } else if (canAny('inventory.read', 'inventory.manage', 'inventory.adjust', 'inventory.discrepancy.manage')) {
      result.push('inventory');
    }
    if (canAny('catalog.manage', 'pricing.tier.manage', 'pricing.base.write', 'pricing.floor.write', 'promotions.manage')) {
      result.push('tiers');
    }
    if (
      canAny(
        'catalog.read',
        'pricing.base.write',
        'pricing.floor.write',
        'pricing.tier.manage',
        'promotions.manage',
        'pricing.exception.approve'
      )
    ) {
      result.push('pricing');
    }
    if (canAny('companies.manage', 'customers.read_all')) result.push('customers');
    if (canAny('customers.request', 'customers.approve', 'customers.assign', 'customers.suspend', 'customers.profile.write')) {
      result.push('customer-requests');
    }
    if (canAny('accounts.manage_sales', 'rbac.manage', 'security.manage')) {
      result.push('team');
    }
    const canReadOrders = canAny('sales.read_all', 'orders.read_all', 'sales.read_assigned');
    if (canReadOrders) {
      // Administrators keep their catalogue workspace first; sales and business
      // managers land on Orders. This preserves the 4B navigation contract.
      if (canCatalogAdmin) result.push('orders');
      else result.unshift('orders');
    }
    if (canApprove) result.push('approvals');
    if (canAny('orders.delete.approve', 'orders.delete.request', 'orders.read_all', 'sales.read_all')) {
      result.push('order-deletion');
    }
    if (canAny(...FINANCE_VIEW_PERMISSIONS)) result.push('finance');
    if (canAny(...FULFILLMENT_VIEW_PERMISSIONS)) result.push('fulfillment');
    if (canAny(...AFTER_SALES_VIEW_PERMISSIONS)) result.push('after-sales');
    if (canAny('rbac.manage', 'security.manage', 'audit.read')) result.push('security');
    if (
      canAny(
        'audit.read',
        'audit.export',
        'audit.archive.manage',
        'ops.backup.manage',
        'ops.maintenance.manage',
        'thresholds.business.manage',
        'thresholds.finance_security.manage',
        'alerts.manage',
        'notifications.config.manage'
      )
    ) {
      result.push('audit-ops');
    }
    if (can('analytics.read')) result.push('analytics', 'performance', 'quick-order');
    if (can('followups.write')) result.push('followups');
    if (can('notifications.read')) result.push('workbench', 'notifications');
    if (canPreview) result.push('preview');
    result.push('account');
    return result;
  }, [isCustomer, user.permissions, canApprove, canPreview, canCatalogAdmin, canReadCatalogueAsManager]);

  const defaultTab = useMemo<TabKey>(() => {
    if (isCustomer) return tabs[0] ?? 'catalog';
    if (canCatalogAdmin) return tabs[0] ?? 'products';
    if (tabs.includes('orders')) return 'orders';
    return tabs[0] ?? 'account';
  }, [isCustomer, tabs, canCatalogAdmin]);

  const [activeTab, setActiveTab] = useState<TabKey>(() => {
    const link = parseV1DeepLink();
    if (link.tab && tabs.includes(link.tab as TabKey)) return link.tab as TabKey;
    if (link.orderId && tabs.includes('orders')) return 'orders';
    if (link.notificationId && tabs.includes('notifications')) return 'notifications';
    return defaultTab;
  });
  const [deepLink, setDeepLink] = useState(() => parseV1DeepLink());
  const [catalogHomeRevision, setCatalogHomeRevision] = useState(0);

  // Keep browser history/deep links faithful. OrdersView manages ?order= and
  // section while open; the workspace owns ?tab= and notification targets.
  useEffect(() => {
    const handlePopState = () => {
      const link = parseV1DeepLink();
      setDeepLink(link);
      if (link.tab && tabs.includes(link.tab as TabKey)) setActiveTab(link.tab as TabKey);
      else if (link.orderId && tabs.includes('orders')) setActiveTab('orders');
      else if (link.notificationId && tabs.includes('notifications')) setActiveTab('notifications');
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [tabs]);

  useEffect(() => {
    if (!tabs.includes(activeTab)) setActiveTab(defaultTab);
  }, [tabs, activeTab, defaultTab]);

  const navigateTab = (tab: TabKey, params?: Record<string, string>) => {
    if (!tabs.includes(tab)) return;
    const query = new URLSearchParams();
    query.set('tab', tab);
    for (const [key, value] of Object.entries(params ?? {})) {
      if (value) query.set(key, value);
    }
    const target = `/?${query.toString()}`;
    const parsed = parseV1DeepLink(target);
    setDeepLink(parsed);
    setActiveTab(tab);
    try {
      window.history.pushState({ tab }, '', target);
    } catch {
      /* history is optional in embedded/test contexts */
    }
  };

  const navigateLink = (target: string) => {
    if (!target.startsWith('/')) {
      if (tabs.includes(target as TabKey)) navigateTab(target as TabKey);
      return;
    }
    const parsed = parseV1DeepLink(target);
    if (!parsed.tab || !tabs.includes(parsed.tab as TabKey)) return;
    setDeepLink(parsed);
    setActiveTab(parsed.tab as TabKey);
    try {
      window.history.pushState({ tab: parsed.tab }, '', target);
    } catch {
      /* history is optional in embedded/test contexts */
    }
  };

  // Explicit tab selection updates the URL with replaceState so refresh/back
  // restore the active workspace without adding a history entry per click.
  const selectTab = (tab: TabKey) => {
    if (!tabs.includes(tab)) return;
    setActiveTab(tab);
    setDeepLink(current => ({
      ...current,
      tab,
      orderId: tab === 'orders' ? current.orderId : null,
      notificationId: tab === 'notifications' ? current.notificationId : null,
    }));
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('tab', tab);
      if (tab !== 'orders') {
        url.searchParams.delete('order');
        url.searchParams.delete('section');
      }
      if (tab !== 'notifications') url.searchParams.delete('notification');
      window.history.replaceState({ tab }, '', `${url.pathname}${url.search}${url.hash}`);
    } catch {
      /* history is optional in embedded/test contexts */
    }
  };

  // Explicit brand-home navigation resets only the catalogue view, not the
  // company cart provider or authenticated session. The gallery Back button
  // still preserves the previous filters and scroll position.
  const browseCatalogueHome = () => {
    setCatalogHomeRevision(revision => revision + 1);
    selectTab('catalog');
    requestAnimationFrame(() => window.scrollTo(0, 0));
  };

  const orderScope: 'customer' | 'admin' | 'sales' = isCustomer
    ? 'customer'
    : canAny('orders.read_all', 'sales.read_all')
      ? 'admin'
      : 'sales';

  const renderTab = () => (
    <>
      {activeTab === 'catalog' && isCustomer && <CustomerCatalogView key={catalogHomeRevision} />}
      {activeTab === 'account' && <AccountSettingsView user={user} onUserChange={onUserChange} />}
      {activeTab === 'preview' && canPreview && <CataloguePreviewView />}
      {activeTab === 'cart' && isCustomer && (
        <CartView
          user={user}
          onBrowse={() => selectTab('catalog')}
          onViewOrders={() => selectTab('orders')}
        />
      )}
      {activeTab === 'notifications' && isCustomer && (
        <CustomerNotificationsView
          key={deepLink.notificationId ?? 'customer-notifications'}
          user={user}
          initialNotificationId={deepLink.notificationId}
          onNavigate={navigateLink}
        />
      )}
      {activeTab === 'orders' && (
        <OrdersView
          scope={orderScope}
          canOperateOnBehalf={can('orders.operate_on_behalf')}
          extraSections={{
            finance: order => (
              <FinanceOrderPanel orderId={order.id} scope={orderScope} can={can} />
            ),
            fulfillment: order => (
              <FulfillmentOrderPanel orderId={order.id} scope={orderScope} can={can} />
            ),
            documents: order => (
              <DocumentsOrderPanel orderId={order.id} scope={orderScope} can={can} />
            ),
            afterSales: order => (
              <AfterSalesOrderPanel orderId={order.id} scope={orderScope} can={can} />
            ),
            logs: order => (
              <OrderActivityPanel orderId={order.id} scope={orderScope} can={can} />
            ),
          }}
        />
      )}
      {activeTab === 'approvals' && (
        <ApprovalsView
          canApprovePrice={can('orders.approve_price')}
          canApproveBelowFloor={can('pricing.exception.approve')}
          canApproveExtension={can('orders.approve_extension')}
          canApproveRelease={can('orders.approve_release')}
          canManageConfirmers={can('orders.manage_confirmers')}
        />
      )}
      {activeTab === 'products' && (
        <AdminCatalogView
          canWrite={can('catalog.write')}
          canPublish={can('catalog.publish')}
          canMediaWrite={can('media.write')}
          canPriceWrite={can('pricing.base.write')}
          canReadHistory={canAny('catalog.read', 'catalog.manage')}
          onOpenImport={() => selectTab('product-import')}
          onOpenMedia={() => selectTab('media')}
          onOpenPricing={
            canAny(
              'catalog.read',
              'catalog.manage',
              'pricing.base.write',
              'pricing.floor.write',
              'pricing.tier.manage',
              'promotions.manage',
              'pricing.exception.approve'
            )
              ? () => selectTab('pricing')
              : undefined
          }
        />
      )}
      {activeTab === 'media' && (
        <ImageWorkbenchView
          canMediaWrite={can('media.write')}
          canRead={canAny('catalog.read', 'catalog.manage')}
          canPublish={can('catalog.publish')}
        />
      )}
      {activeTab === 'product-import' && (
        <ProductImportView
          canWrite={can('catalog.write')}
          canPriceWrite={can('pricing.base.write')}
          canRead={canAny('catalog.read', 'catalog.manage')}
        />
      )}
      {activeTab === 'inventory' && (
        <InventoryView
          canManage={can('inventory.manage')}
          canRead={canAny('inventory.read', 'inventory.manage')}
          canAdjust={can('inventory.adjust')}
          canDiscrepancyManage={can('inventory.discrepancy.manage')}
          canReadDiscrepancies={canAny('inventory.read', 'inventory.manage', 'inventory.discrepancy.manage')}
          internal={!isCustomer}
        />
      )}
      {activeTab === 'import' && <ImportView />}
      {activeTab === 'setup' && <SetupView />}
      {activeTab === 'tiers' && <TierPreviewView />}
      {activeTab === 'pricing' && (
        <PricingWorkbenchView
          canBaseWrite={can('pricing.base.write')}
          canFloorWrite={can('pricing.floor.write')}
          canTierManage={can('pricing.tier.manage')}
          canPromotionsManage={can('promotions.manage')}
          canExceptionApprove={can('pricing.exception.approve')}
          canRead={canAny('catalog.read', 'catalog.manage')}
        />
      )}
      {activeTab === 'customers' && (
        <AdminCustomersView
          canManageCompanies={can('companies.manage')}
          canManageAccounts={can('accounts.manage')}
          canManageBrands={can('brands.manage')}
          canReadCatalog={canAny('catalog.read', 'catalog.manage')}
        />
      )}
      {activeTab === 'customer-requests' && (
        <CustomerRequestsView user={user} onNavigate={navigateLink} />
      )}
      {activeTab === 'team' && <TeamView user={user} onNavigate={navigateLink} />}
      {activeTab === 'workbench' && <WorkbenchView user={user} onNavigate={navigateLink} />}
      {activeTab === 'notifications' && (
        <NotificationsView
          key={deepLink.notificationId ?? 'notifications'}
          user={user}
          initialNotificationId={deepLink.notificationId}
          onNavigate={navigateLink}
        />
      )}
      {activeTab === 'order-deletion' && (
        <OrderDeletionView
          user={user}
          onNavigate={(tab, params) => navigateTab(tab as TabKey, params)}
        />
      )}
      {activeTab === 'finance' && (
        <FinanceWorkbenchView
          can={can}
          scope={canAny('orders.read_all', 'sales.read_all') ? 'admin' : 'sales'}
        />
      )}
      {activeTab === 'fulfillment' && (
        <FulfillmentWorkbenchView
          can={can}
          scope={canAny('orders.read_all', 'sales.read_all') ? 'admin' : 'sales'}
        />
      )}
      {activeTab === 'after-sales' && (
        <AfterSalesView
          can={can}
          scope={canAny('orders.read_all', 'sales.read_all') ? 'admin' : 'sales'}
        />
      )}
      {activeTab === 'analytics' && (
        <AnalyticsDashboardView user={user} onNavigate={navigateLink} />
      )}
      {activeTab === 'performance' && (
        <PerformanceTargetsView user={user} onNavigate={navigateLink} />
      )}
      {activeTab === 'followups' && (
        <FollowUpsView
          user={user}
          initialCompanyId={deepLink.params.customer ?? null}
          onNavigate={navigateLink}
        />
      )}
      {activeTab === 'quick-order' && (
        <QuickOrderView
          user={user}
          onNavigate={navigateLink}
          onCartChanged={() => void refreshCart()}
        />
      )}
      {activeTab === 'audit-ops' && <AuditOpsView user={user} onNavigate={navigateLink} />}
      {activeTab === 'security' && (
        <SecurityCenterView
          user={user}
          onSignOut={onSignOut}
          onUserChange={onUserChange}
          onNavigate={tab => {
            if (tab === 'audit-ops') navigateTab('audit-ops');
            else navigateLink(tab);
          }}
        />
      )}
    </>
  );

  if (isCustomer) {
    return (
      <CustomerWorkspaceShell
        onBrowseCatalogue={browseCatalogueHome}
        user={user}
        onSignOut={onSignOut}
        tabs={tabs}
        activeTab={activeTab}
        setActiveTab={selectTab}
        renderTab={renderTab}
        notificationBell={<CustomerNotificationBell user={user} onNavigate={navigateLink} />}
      />
    );
  }

  return (
    <InternalWorkspaceShell
      user={user}
      onSignOut={onSignOut}
      tabs={tabs}
      activeTab={activeTab}
      setActiveTab={selectTab}
      renderTab={renderTab}
      notificationBell={<NotificationBell user={user} onNavigate={navigateLink} />}
    />
  );
};

export const RealWorkspace: React.FC<{
  user: AuthUserDto;
  onSignOut: () => void | Promise<void>;
  onUserChange: (user: AuthUserDto) => void;
}> = ({ user, onSignOut, onUserChange }) => (
  <RealCartProvider user={user}>
    <InternalLanguageProvider userKey={user.username}>
      <StepUpProvider>
        <WorkspaceShell user={user} onSignOut={onSignOut} onUserChange={onUserChange} />
      </StepUpProvider>
    </InternalLanguageProvider>
  </RealCartProvider>
);

export const LoadingBlock: React.FC<{ label?: string }> = ({ label = 'Loading…' }) => {
  const { language } = useInternalLanguage();
  const customer = useCustomerLanguage();
  return (
    <div className="flex items-center gap-2 py-10 text-xs text-[var(--muted)] justify-center">
      <RefreshCw className="w-4 h-4 animate-spin" />
      {customer.active ? customer.t(label) : translateInternalText(label, language)}
    </div>
  );
};

export const ErrorBlock: React.FC<{ message: string; onRetry?: () => void }> = ({
  message,
  onRetry,
}) => {
  const { t, language } = useInternalLanguage();
  const customer = useCustomerLanguage();
  const needsChineseSummary = !customer.active && language === 'zh' && !/[\u3400-\u9fff]/.test(message);
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800"
    >
      {needsChineseSummary ? (
        <div className="min-w-0 flex-1">
          <div>{t('The operation failed. Please retry or contact an administrator.', '操作失败，请重试或联系管理员。')}</div>
          <details className="mt-1 text-[10px]">
            <summary className="cursor-pointer font-semibold">{t('Technical detail', '技术详情')}</summary>
            <pre className="mt-1 whitespace-pre-wrap break-all font-mono">{message}</pre>
          </details>
        </div>
      ) : (
        <span className="flex-1">{customer.active ? customer.t(message) : message}</span>
      )}
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="rounded-lg bg-rose-600 px-3 py-1.5 font-semibold text-white"
        >
          {customer.active ? customer.t('Retry') : t('Retry', '重试')}
        </button>
      )}
    </div>
  );
};
