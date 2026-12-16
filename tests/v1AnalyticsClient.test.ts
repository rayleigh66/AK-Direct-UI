// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addCustomerQuickOrderToCart,
  approveMaintenanceWindow,
  createAnalyticsExport,
  createAuditExport,
  downloadExportJob,
  endMaintenanceWindow,
  getAnalyticsInventory,
  getAnalyticsOrders,
  getAnalyticsOverview,
  getAnalyticsPerformance,
  getCustomerQuickOrderReorder,
  getSalesQuickOrderReorder,
  getSecuritySummary,
  listAlertIncidents,
  listAuditLogs,
  listExportJobs,
  listMaintenanceWindows,
  listThresholds,
  previewCustomerQuickOrderList,
  startMaintenanceWindow,
  updateThresholds,
  upsertSalesTarget,
} from '../src/real/api/v1Analytics';
import {
  centsToUsdInput,
  currentQuarterRange,
  defaultMonthRange,
  formatCents,
  formatInt,
  formatPercent,
  monthInputToStart,
  monthInputValue,
  parseUsdToCents,
  periodPresetRange,
  periodStartFor,
  validateCustomRange,
} from '../src/real/views/v1Analytics/period';
import { AuthApiError } from '../src/auth/api';

type FetchCall = { url: string; method: string; headers: Record<string, string>; body: unknown };

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

let calls: FetchCall[] = [];
let responder: (call: FetchCall) => Response | Promise<Response>;

function installFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers: Record<string, string> = {};
      new Headers(init?.headers ?? {}).forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
      const call: FetchCall = {
        url,
        method: (init?.method ?? 'GET').toUpperCase(),
        headers,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      };
      if (url === '/api/auth/csrf') return jsonResponse({ csrfToken: 'csrf-test-token' });
      calls.push(call);
      return responder(call);
    })
  );
  return vi.mocked(fetch);
}

function lastCall(): FetchCall {
  expect(calls.length).toBeGreaterThan(0);
  return calls[calls.length - 1];
}

beforeEach(() => {
  calls = [];
  responder = () => jsonResponse({});
  installFetch();
  window.localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('analytics period & money helpers', () => {
  const now = new Date('2026-12-16T10:30:00.000Z');

  it('computes UTC half-open preset ranges matching the API period semantics', () => {
    expect(periodPresetRange('this_month', now)).toEqual({ from: '2026-12-01', to: '2027-01-01' });
    expect(periodPresetRange('last_month', now)).toEqual({ from: '2026-11-01', to: '2026-12-01' });
    expect(periodPresetRange('this_quarter', now)).toEqual({ from: '2026-10-01', to: '2027-01-01' });
    expect(periodPresetRange('this_year', now)).toEqual({ from: '2026-01-01', to: '2027-01-01' });
    expect(periodPresetRange('last_30_days', now)).toEqual({ from: '2026-11-17', to: '2026-12-17' });
    expect(defaultMonthRange(now)).toEqual({ from: '2026-12-01', to: '2027-01-01' });
    expect(currentQuarterRange(now)).toEqual({ from: '2026-10-01', to: '2027-01-01' });
  });

  it('validates custom ranges (format, ordering, maximum span)', () => {
    expect(validateCustomRange('2026-12-01', '2027-01-01')).toBeNull();
    expect(validateCustomRange('2026-12-10', '2026-12-01')).toBe('to_before_from');
    expect(validateCustomRange('2026-12-01', '2026-12-01')).toBe('to_before_from');
    expect(validateCustomRange('not-a-date', '2026-12-01')).toBe('invalid_format');
    expect(validateCustomRange('2020-01-01', '2026-12-01')).toBe('too_large');
  });

  it('formats USD cents and N/A without converting missing values to zero', () => {
    expect(formatCents(123456)).toBe('$1,234.56');
    expect(formatCents(180000, { signed: true })).toBe('+$1,800.00');
    expect(formatCents(-20000, { signed: true })).toBe('−$200.00');
    expect(formatCents(null)).toBe('N/A');
    expect(formatCents(undefined)).toBe('N/A');
    expect(formatInt(null)).toBe('N/A');
    expect(formatPercent(90)).toBe('90%');
    expect(formatPercent(85.7, 1)).toBe('85.7%');
    expect(formatPercent(null)).toBe('N/A');
  });

  it('parses and edits USD target amounts as integer cents', () => {
    expect(parseUsdToCents('1200.50')).toBe(120050);
    expect(parseUsdToCents('1200')).toBe(120000);
    expect(parseUsdToCents('0.01')).toBe(1);
    expect(parseUsdToCents('0')).toBeNull();
    expect(parseUsdToCents('-5')).toBeNull();
    expect(parseUsdToCents('12.345')).toBeNull();
    expect(parseUsdToCents('abc')).toBeNull();
    expect(parseUsdToCents('')).toBeNull();
    expect(centsToUsdInput(120050)).toBe('1200.50');
    expect(centsToUsdInput(null)).toBe('');
  });

  it('derives target period starts and month input values in UTC', () => {
    expect(periodStartFor('MONTH', '2026-12-16')).toBe('2026-12-01');
    expect(periodStartFor('QUARTER', '2026-12-16')).toBe('2026-10-01');
    expect(periodStartFor('YEAR', '2026-12-16')).toBe('2026-01-01');
    expect(monthInputValue(now)).toBe('2026-12');
    expect(monthInputToStart('2026-12')).toBe('2026-12-01');
    expect(monthInputToStart('bad')).toBeNull();
  });
});

describe('analytics API client (P30/P31/P35/P32)', () => {
  it('uses /api/admin/analytics for all-scope and /api/sales/analytics for self scope', async () => {
    responder = () => jsonResponse({ scope: 'all', orders: {}, finance: {}, generatedAt: '', notes: [] });
    await getAnalyticsOverview('all', { from: '2026-12-01', to: '2027-01-01' });
    expect(lastCall()).toMatchObject({ method: 'GET', url: '/api/admin/analytics/overview?from=2026-12-01&to=2027-01-01' });

    responder = () => jsonResponse({ scope: 'self', orders: {}, finance: {}, generatedAt: '', notes: [] });
    await getAnalyticsOverview('self', { from: '2026-12-01', to: '2027-01-01' });
    expect(lastCall().url).toBe('/api/sales/analytics/overview?from=2026-12-01&to=2027-01-01');

    responder = () => jsonResponse({ rows: [], teamRanking: [], scope: 'all', period: {}, generatedAt: '', notes: [] });
    await getAnalyticsPerformance('all', { from: '2026-12-01', to: '2027-01-01', limit: 200 });
    expect(lastCall().url).toBe('/api/admin/analytics/performance?from=2026-12-01&to=2027-01-01&limit=200');
    await getAnalyticsPerformance('self', { from: '2026-12-01', to: '2027-01-01', limit: 200 });
    expect(lastCall().url).toBe('/api/sales/analytics/performance?from=2026-12-01&to=2027-01-01&limit=200');
  });

  it('encodes report filters, paging and the inventory snapshot (no from/to)', async () => {
    responder = () => jsonResponse({ rows: [], page: 2, pageSize: 25, total: 0, hasMore: false, notes: [] });
    await getAnalyticsOrders('all', {
      from: '2026-12-01',
      to: '2027-01-01',
      page: 2,
      pageSize: 25,
      status: 'CONFIRMED',
      q: 'acme trading',
      salesUserId: 'u-1',
    });
    const ordersUrl = new URL(lastCall().url, 'http://x');
    expect(ordersUrl.pathname).toBe('/api/admin/analytics/orders');
    expect(ordersUrl.searchParams.get('from')).toBe('2026-12-01');
    expect(ordersUrl.searchParams.get('page')).toBe('2');
    expect(ordersUrl.searchParams.get('pageSize')).toBe('25');
    expect(ordersUrl.searchParams.get('status')).toBe('CONFIRMED');
    expect(ordersUrl.searchParams.get('q')).toBe('acme trading');
    expect(ordersUrl.searchParams.get('salesUserId')).toBe('u-1');

    responder = () => jsonResponse({ rows: [], totals: {}, page: 1, pageSize: 25, total: 0, hasMore: false, asOf: '', notes: [] });
    await getAnalyticsInventory('all', {
      from: '2026-12-01',
      to: '2027-01-01',
      warehouseId: 'wh-1',
      frozen: 'true',
      page: 1,
      pageSize: 25,
    } as never);
    const invUrl = new URL(lastCall().url, 'http://x');
    expect(invUrl.pathname).toBe('/api/admin/analytics/inventory');
    expect(invUrl.searchParams.get('warehouseId')).toBe('wh-1');
    expect(invUrl.searchParams.get('frozen')).toBe('true');
    // Inventory is a live snapshot: the server rejects from/to, so the UI never sends them.
    expect(invUrl.searchParams.get('from')).toBeNull();
    expect(invUrl.searchParams.get('to')).toBeNull();
  });

  it('creates analytics/audit exports via POST with CSRF and idempotency key; lists own export jobs', async () => {
    responder = () => jsonResponse({ export: { id: 'exp-1' }, idempotentReplay: false }, 201);
    const createResult = await createAnalyticsExport('all', {
      reportType: 'ANALYTICS_ORDERS',
      format: 'XLSX',
      idempotencyKey: 'orders-2026-12-16-0001',
      params: { from: '2026-12-01', to: '2027-01-01', status: 'CONFIRMED' },
    });
    expect(createResult.export.id).toBe('exp-1');
    expect(lastCall()).toMatchObject({
      method: 'POST',
      url: '/api/admin/analytics/exports',
      headers: expect.objectContaining({ 'x-csrf-token': 'csrf-test-token', 'content-type': 'application/json' }),
      body: {
        reportType: 'ANALYTICS_ORDERS',
        format: 'XLSX',
        idempotencyKey: 'orders-2026-12-16-0001',
        params: { from: '2026-12-01', to: '2027-01-01', status: 'CONFIRMED' },
      },
    });

    responder = () => jsonResponse({ export: { id: 'exp-audit-1' }, idempotentReplay: false }, 201);
    await createAuditExport({ format: 'CSV', idempotencyKey: 'audit-2026-12-16-0001', params: { action: 'ORDER_DELETE_APPROVED', archived: 'true' } });
    expect(lastCall()).toMatchObject({
      method: 'POST',
      url: '/api/admin/ops/audit-exports',
      body: { format: 'CSV', idempotencyKey: 'audit-2026-12-16-0001', params: { action: 'ORDER_DELETE_APPROVED', archived: 'true' } },
    });

    responder = () => jsonResponse({ exports: [], limit: 50, offset: 0 });
    await listExportJobs({ reportType: 'AUDIT_LOGS', limit: 50, offset: 0 });
    expect(lastCall()).toMatchObject({ method: 'GET', url: '/api/admin/exports?reportType=AUDIT_LOGS&limit=50&offset=0' });
  });

  it('sends step-up tokens only in the X-Step-Up-Token header for maintenance and security-policy thresholds', async () => {
    responder = () => jsonResponse({ window: { id: 'win-1', status: 'APPROVED' } });
    await approveMaintenanceWindow('win-1', 'stepup-approve');
    expect(lastCall()).toMatchObject({
      method: 'POST',
      url: '/api/admin/ops/maintenance-windows/win-1/approve',
      headers: expect.objectContaining({ 'x-step-up-token': 'stepup-approve', 'x-csrf-token': 'csrf-test-token' }),
      body: {},
    });
    // The token never leaks into the URL or body.
    expect(lastCall().url).not.toContain('stepup-approve');
    expect(JSON.stringify(lastCall().body)).not.toContain('stepup-approve');

    responder = () => jsonResponse({ window: { id: 'win-1', status: 'ACTIVE' } });
    await startMaintenanceWindow('win-1', 'stepup-start');
    expect(lastCall()).toMatchObject({
      method: 'POST',
      url: '/api/admin/ops/maintenance-windows/win-1/start',
      headers: expect.objectContaining({ 'x-step-up-token': 'stepup-start' }),
      body: {},
    });

    responder = () => jsonResponse({ window: { id: 'win-1', status: 'COMPLETED' } });
    await endMaintenanceWindow('win-1', { notes: 'Service verified', backupRunId: 'b-1' });
    expect(lastCall()).toMatchObject({
      method: 'POST',
      url: '/api/admin/ops/maintenance-windows/win-1/end',
      body: { notes: 'Service verified', backupRunId: 'b-1' },
    });
    expect(lastCall().headers['x-step-up-token']).toBeUndefined();

    const updates = [
      { category: 'FINANCE', thresholdKey: 'receipt_variance_cents', value: 250 },
      { category: 'OPS', thresholdKey: 'backup_age_alert_hours', value: 26 },
    ];
    responder = () => jsonResponse({ updated: [], stepUpChallengeId: 'chal-1' });
    await updateThresholds(updates, 'stepup-policy');
    expect(lastCall()).toMatchObject({
      method: 'PATCH',
      url: '/api/admin/ops/thresholds',
      headers: expect.objectContaining({ 'x-step-up-token': 'stepup-policy' }),
      body: { updates },
    });
    // Without a token (business thresholds) no step-up header is sent.
    await updateThresholds([{ category: 'CUSTOMER', thresholdKey: 'active_days', value: 45 }]);
    expect(lastCall().body).toEqual({ updates: [{ category: 'CUSTOMER', thresholdKey: 'active_days', value: 45 }] });
    expect(lastCall().headers['x-step-up-token']).toBeUndefined();
  });

  it('builds ops, audit, targets and quick-order requests with the expected paths and bodies', async () => {
    responder = () => jsonResponse({ logs: [], total: 0, limit: 50, offset: 0, hasMore: false, filters: {} });
    await listAuditLogs({
      q: 'order',
      action: 'ORDER_DELETE_APPROVED',
      archived: 'true',
      archiveRunId: 'run-1',
      privileged: 'true',
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-16T00:00:00.000Z',
      limit: 50,
      offset: 50,
    });
    const auditUrl = new URL(lastCall().url, 'http://x');
    expect(auditUrl.pathname).toBe('/api/admin/audit-logs');
    expect(auditUrl.searchParams.get('q')).toBe('order');
    expect(auditUrl.searchParams.get('action')).toBe('ORDER_DELETE_APPROVED');
    expect(auditUrl.searchParams.get('archived')).toBe('true');
    expect(auditUrl.searchParams.get('archiveRunId')).toBe('run-1');
    expect(auditUrl.searchParams.get('privileged')).toBe('true');
    expect(auditUrl.searchParams.get('limit')).toBe('50');
    expect(auditUrl.searchParams.get('offset')).toBe('50');

    responder = () => jsonResponse({ windows: [] });
    await listMaintenanceWindows({ status: 'ACTIVE', limit: 100 });
    expect(lastCall().url).toBe('/api/admin/ops/maintenance-windows?status=ACTIVE&limit=100');

    responder = () => jsonResponse({ thresholds: [] });
    await listThresholds();
    expect(lastCall().url).toBe('/api/admin/ops/thresholds');

    responder = () => jsonResponse({ items: [], hasMore: false, limit: 100 });
    await listAlertIncidents({ status: 'open', category: 'backup', severity: 'warning', limit: 100 });
    expect(lastCall().url).toBe('/api/admin/alerts/incidents?status=open&category=backup&severity=warning&limit=100');

    responder = () => jsonResponse({});
    await getSecuritySummary();
    expect(lastCall().url).toBe('/api/admin/security/summary');

    responder = () => jsonResponse({ target: { id: 't-1' } });
    await upsertSalesTarget({ salesUserId: 'sales-1', periodType: 'MONTH', periodStart: '2026-12-01', targetAmountCents: 12000000, note: 'Focus' });
    expect(lastCall()).toMatchObject({
      method: 'PUT',
      url: '/api/admin/sales-targets',
      body: { salesUserId: 'sales-1', periodType: 'MONTH', periodStart: '2026-12-01', targetAmountCents: 12000000, note: 'Focus' },
    });

    responder = () => jsonResponse({ lines: [], totals: {}, notes: [] });
    await getCustomerQuickOrderReorder({ limit: 50 });
    expect(lastCall().url).toBe('/api/customer/quick-order/reorder?limit=50');
    await getSalesQuickOrderReorder('cust-1', { limit: 50 });
    expect(lastCall().url).toBe('/api/sales/quick-order/reorder?companyId=cust-1&limit=50');

    responder = () => jsonResponse({ lines: [], importErrors: [] });
    await previewCustomerQuickOrderList({ text: 'SKU-1,10' });
    expect(lastCall()).toMatchObject({ method: 'POST', url: '/api/customer/quick-order/list-import', body: { text: 'SKU-1,10' } });

    responder = () => jsonResponse({ cart: { revision: 8 }, addedSkuIds: ['sku-1'], preview: {} });
    await addCustomerQuickOrderToCart({ expectedRevision: 7, items: [{ skuId: 'sku-1', quantity: 20 }] });
    expect(lastCall()).toMatchObject({
      method: 'POST',
      url: '/api/customer/quick-order/add-to-cart',
      body: { expectedRevision: 7, items: [{ skuId: 'sku-1', quantity: 20 }] },
    });
  });

  it('downloads export files as authenticated blobs and maps 410 export_expired to an AuthApiError', async () => {
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    const createObjectURL = vi.fn(() => 'blob:export-1');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, writable: true, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, writable: true, configurable: true });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementationOnce(async () => {
      return new Response('order,amount\nOD1,1200\n', {
        status: 200,
        headers: {
          'Content-Type': 'text/csv',
          'Content-Disposition': 'attachment; filename="aoking-orders-exp-1.csv"',
        },
      });
    });
    const filename = await downloadExportJob('exp-1', '/api/admin/exports/exp-1/download');
    expect(filename).toBe('aoking-orders-exp-1.csv');
    expect(fetchMock).toHaveBeenCalledWith('/api/admin/exports/exp-1/download', {
      credentials: 'include',
      headers: { Accept: '*/*' },
    });
    expect(createObjectURL).toHaveBeenCalled();
    expect(clickSpy).toHaveBeenCalled();

    fetchMock.mockImplementationOnce(async () =>
      jsonResponse({ error: { code: 'export_expired', message: 'This export has expired.' } }, 410)
    );
    await expect(downloadExportJob('exp-old')).rejects.toMatchObject({
      status: 410,
      code: 'export_expired',
      message: 'This export has expired.',
    });
    fetchMock.mockImplementationOnce(async () =>
      jsonResponse({ error: { code: 'export_file_missing', message: 'The export file is no longer available.' } }, 410)
    );
    const missingError = await downloadExportJob('exp-missing').catch(error => error);
    expect(missingError).toBeInstanceOf(AuthApiError);
    expect(missingError).toMatchObject({ status: 410, code: 'export_file_missing' });

    clickSpy.mockRestore();
    Object.defineProperty(URL, 'createObjectURL', { value: originalCreate, writable: true, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: originalRevoke, writable: true, configurable: true });
  });
});
