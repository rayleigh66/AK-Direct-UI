/**
 * Test Kit v2 account / customer / pricing plan.
 *
 * Every value here is synthetic test data. Passwords and TOTP secrets are
 * NOT defined here: they are generated at install time with crypto randomness
 * and written only to the 0600 credentials file under test-kit/v2/.state.
 */

export const EMAIL_DOMAIN = 'testkit.invalid';

/** Internal accounts covering admin, business_admin combinations, sales scopes, finance, warehouse, dispatch, corrections and customer approval. */
export const INTERNAL_ACCOUNTS = [
  {
    key: 'admin',
    name: 'TK2 Admin (Bootstrap)',
    emailLocal: 'admin',
    role: 'admin',
    roles: ['admin'],
    directPermissions: [],
    purpose: 'Highest administrator: bootstrap, RBAC grants, floor-price exceptions, refund/reversal approvals, catalog/publish, inventory, templates.',
  },
  {
    key: 'bizadmin',
    name: 'TK2 Business Admin A (Default)',
    emailLocal: 'bizadmin-a',
    role: 'business_admin',
    roles: ['business_admin'],
    directPermissions: [],
    purpose: 'Default business_admin: customer approvals/assignment/suspension, promotions/tiers, floor price changes, price/fee approvals, liability confirmation.',
  },
  {
    key: 'bizadmin_ops',
    name: 'TK2 Business Admin B (Catalog + Stock)',
    emailLocal: 'bizadmin-b',
    role: 'business_admin',
    roles: ['business_admin'],
    directPermissions: ['catalog.publish', 'catalog.write', 'inventory.adjust', 'media.write'],
    purpose: 'business_admin plus direct catalog/media/inventory grants: different authorization combination covering product edits, publish and stock writes.',
  },
  {
    key: 'customer_approver',
    name: 'TK2 Customer Approver (Onboarding)',
    emailLocal: 'customer-approver',
    role: 'auditor',
    roles: ['auditor'],
    // F1 (followup router mounted at /api/admin before createAdminRouter) was fixed in be65b07
    // (routes now mounted at /api/admin/followups + /api/sales/followups), so this approver no
    // longer needs the `followups.write` workaround used on 02d118a.
    directPermissions: ['customers.approve', 'customers.read_all', 'notifications.read'],
    purpose: 'Least-privilege customer-onboarding approver: approves/rejects account-opening requests with CUSTOMER_APPROVE step-up; no other business powers.',
  },
  {
    key: 'sales_a',
    name: 'TK2 Sales A (Read-only, Onboarding)',
    emailLocal: 'sales-a',
    role: 'sales',
    roles: ['sales'],
    directPermissions: [],
    purpose: 'Plain salesperson without sales.write: reads assigned customers, creates customer profiles/account requests, cannot plan/confirm orders.',
  },
  {
    key: 'sales_b',
    name: 'TK2 Sales B (Sales Writer role)',
    emailLocal: 'sales-b',
    role: 'sales',
    roles: ['sales', 'sales_writer'],
    directPermissions: [],
    purpose: 'Owner of Customer A (Silver) and Customer B (Gold); holds the sales_writer role so can save plans and confirm orders.',
  },
  {
    key: 'sales_c',
    name: 'TK2 Sales C (Direct sales.write)',
    emailLocal: 'sales-c',
    role: 'sales',
    roles: ['sales'],
    directPermissions: ['sales.write'],
    purpose: 'Owner of Customer C (Basic) and suspended Customer D; sales.write granted directly (not via the sales_writer role) to cover a second write-authorization shape.',
  },
  {
    key: 'sales_writer',
    name: 'TK2 Sales Writer (Role only)',
    emailLocal: 'sales-writer',
    role: 'sales_writer',
    roles: ['sales_writer'],
    directPermissions: [],
    purpose: 'Pure sales_writer role: write grant without read scope. Used to prove scope isolation (cannot list or confirm unassigned customers).',
  },
  {
    key: 'auditor',
    name: 'TK2 Auditor',
    emailLocal: 'auditor',
    role: 'auditor',
    roles: ['auditor'],
    directPermissions: [],
    purpose: 'audit.read + catalog.read only: audit review and catalogue read; no order/finance/inventory write access.',
  },
  {
    key: 'finance',
    name: 'TK2 Finance Operator (Independent Finance Grants)',
    emailLocal: 'finance',
    role: 'sales',
    roles: ['sales'],
    directPermissions: [
      'finance.export',
      'finance.fee.approve',
      'finance.read',
      'finance.receipt.write',
      'finance.reconcile',
      'finance.refund.execute',
      'finance.refund.request',
      'orders.read_all',
    ],
    purpose: 'Independent finance authorization (not a role default): records receipts, settles orders, requests/executes refunds and reversals, approves fees, exports.',
  },
  {
    key: 'warehouse',
    name: 'TK2 Warehouse Operator (Pack / Docs / Logistics)',
    emailLocal: 'warehouse',
    role: 'sales',
    roles: ['sales'],
    directPermissions: [
      'after_sales.register',
      'fulfillment.document.write',
      'fulfillment.logistics.write',
      'fulfillment.pack',
      'inventory.adjust',
      'inventory.discrepancy.manage',
      'orders.read_all',
    ],
    purpose: 'Warehouse operator: stock registration/count, packing, documents, logistics and delivery confirmation; does NOT hold fulfillment.dispatch.',
  },
  {
    key: 'dispatcher',
    name: 'TK2 Dispatch Operator (Independent Dispatch + Correction Request)',
    emailLocal: 'dispatcher',
    role: 'sales',
    roles: ['sales'],
    directPermissions: [
      'after_sales.register',
      'fulfillment.dispatch',
      'fulfillment.document.write',
      'inventory.correction.request',
      'orders.read_all',
    ],
    purpose: 'Independent dispatch authorization: posts shipments and requests inventory corrections; does NOT hold pack/correction approval.',
  },
  {
    key: 'corrections',
    name: 'TK2 Correction Approver / Executor',
    emailLocal: 'corrections',
    role: 'sales',
    roles: ['sales'],
    directPermissions: [
      'inventory.adjust',
      'inventory.correction.approve',
      'inventory.correction.execute',
      'inventory.correction.request',
      'inventory.discrepancy.manage',
      'orders.read_all',
    ],
    purpose: 'Independent inventory-correction authority: approves and executes corrections with separate step-up tokens; also manages discrepancies/freezes.',
  },
];

export const CUSTOMERS = [
  {
    key: 'cust_a',
    shortName: 'TK2 Silver Customer A (TestKit)',
    country: 'USA',
    salesKey: 'sales_b',
    tierKey: 'silver',
    accounts: [
      { key: 'a1', letter: 'A' },
      { key: 'a2', letter: 'B' },
      { key: 'a3', letter: 'C' },
    ],
    buyerAuthorized: ['a1', 'a2'],
    buyerNotAuthorized: ['a3'],
    status: 'active',
    flags: ['silver_tier', 'multi_account', 'multi_buyer_confirmation', 'orders', 'overpayment', 'fulfillment'],
  },
  {
    key: 'cust_b',
    shortName: 'TK2 Gold Customer B (TestKit)',
    country: 'DEU',
    salesKey: 'sales_b',
    tierKey: 'gold',
    accounts: [{ key: 'b1', letter: 'A' }],
    buyerAuthorized: ['b1'],
    status: 'active',
    flags: ['gold_tier', 'price_change_approval', 'fee', 'after_sales', 'correction', 'fulfillment'],
  },
  {
    key: 'cust_c',
    shortName: 'TK2 Basic Customer C (TestKit)',
    country: 'FRA',
    salesKey: 'sales_c',
    tierKey: 'basic',
    accounts: [{ key: 'c1', letter: 'A' }],
    buyerAuthorized: ['c1'],
    status: 'active',
    flags: ['basic_tier', 'receipt_reversal', 'freeze_discrepancy', 'pending_order'],
  },
  {
    key: 'cust_d',
    shortName: 'TK2 Suspended Customer D (TestKit)',
    country: 'GBR',
    salesKey: 'sales_a',
    tierKey: 'basic',
    accounts: [{ key: 'd1', letter: 'A' }],
    buyerAuthorized: [],
    status: 'suspended',
    flags: ['suspended_company', 'suspended_account'],
  },
  {
    key: 'cust_e',
    shortName: 'TK2 Onboarding Customer E (TestKit)',
    country: 'ESP',
    salesKey: 'sales_a',
    tierKey: 'basic',
    accounts: [],
    buyerAuthorized: [],
    status: 'active',
    onboarding: true,
    flags: ['profile_without_accounts', 'account_request_approved', 'account_request_rejected_and_resubmitted'],
  },
];

export const TIERS = [
  { key: 'basic', code: 'tk2-basic', name: 'TK2 基础批发', nameEn: 'TK2 Basic', discountBp: 0, minPurchaseCents: 0, sortOrder: 1 },
  { key: 'silver', code: 'tk2-silver', name: 'TK2 银牌', nameEn: 'TK2 Silver', discountBp: 800, minPurchaseCents: 150000, sortOrder: 2 },
  { key: 'gold', code: 'tk2-gold', name: 'TK2 金牌', nameEn: 'TK2 Gold', discountBp: 1500, minPurchaseCents: 300000, sortOrder: 3 },
];

/**
 * Floor prices (set by business_admin with FLOOR_PRICE_CHANGE step-up).
 * The Sling signal SKU floor (2900) is deliberately above the fixed promo
 * price (2600) so the promotion exercises the BELOW_FLOOR path.
 * NOTE (015/016 + P15 order engine): the Carry-On floor is not set here because
 * a Gold (15%) tier price 12,900×0.85 = 10,965 would fall below 11,500 and block
 * the O3 order; the P3 floor remains documented for the 02d118a run.
 */
export const FLOOR_PRICES = [
  { productKey: 'sling07', colorKey: 'signal', cents: 2900, reason: 'TestKit: sling floor above fixed promo price (BELOW_FLOOR drill)' },
  { productKey: 'duffel06', colorKey: 'olive', cents: 6200, reason: 'TestKit: duffel floor below 15% promo price' },
  { productKey: 'meet05', colorKey: 'espresso', cents: 5900, reason: 'TestKit: briefcase margin floor' },
];

export const PROMOTIONS = [
  {
    key: 'promo_duffel',
    name: 'TK2 Weekender 15% Off (30 days)',
    discountType: 'PERCENTAGE',
    discountBp: 1500,
    tierStackable: false,
    skus: [{ productKey: 'duffel06', colorKey: 'olive' }, { productKey: 'duffel06', colorKey: 'black' }],
    window: { startOffsetMs: -3600_000, endOffsetMs: 30 * 86400_000 },
    activate: true,
  },
  {
    key: 'promo_sling',
    name: 'TK2 Sling Fixed $26.00 (below floor, exception required)',
    discountType: 'FIXED_UNIT_PRICE',
    fixedUnitPriceCents: 2600,
    tierStackable: false,
    skus: [{ productKey: 'sling07', colorKey: 'signal' }],
    window: { startOffsetMs: -3600_000, endOffsetMs: 14 * 86400_000 },
    activate: true,
  },
  {
    key: 'promo_expired',
    name: 'TK2 Expired Hiking Promo (ended 2 days ago)',
    discountType: 'PERCENTAGE',
    discountBp: 1000,
    tierStackable: false,
    skus: [{ productKey: 'trek02', colorKey: 'moss' }],
    window: { startOffsetMs: -10 * 86400_000, endOffsetMs: -2 * 86400_000 },
    activate: false,
    optional: true,
  },
];

export const FLOOR_EXCEPTION = {
  key: 'exception_sling_a',
  productKey: 'sling07',
  colorKey: 'signal',
  companyKey: 'cust_a',
  promotionKey: 'promo_sling',
  allowedMinUnitPriceCents: 2600,
  validFromOffsetMs: -30 * 60_000,
  validUntilOffsetMs: 7 * 86400_000,
  reason: 'TestKit: scoped BELOW_FLOOR exception for Customer A on the sling fixed-price promotion',
};

/** Company tier assignment happens through the settlement engine in production; the kit assigns the initial fixture tier directly. */
export const TIER_ASSIGNMENTS = { cust_a: 'silver', cust_b: 'gold', cust_c: 'basic', cust_d: 'basic', cust_e: 'basic' };
