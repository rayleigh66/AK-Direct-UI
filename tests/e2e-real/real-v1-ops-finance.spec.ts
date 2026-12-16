import { expect, test, type Page } from '@playwright/test';
import { openInternalTab } from './internalNav';
import { signInInternal } from './internalAuth';
import { completeStepUp, csrfToken, uniqueSuffix } from './v1Support';
import { nextTotp, recordTotpStep } from './mfaState';

/**
 * V1 operations / finance / fulfilment real-browser coverage:
 *   - Workbench, notifications, security centre + audit, team create validation.
 *   - Finance: bank account creation, export download, sales read-only tabs.
 *   - Fulfilment / after-sales / order-deletion pages, dialogs and sales boundaries.
 *   - P30/P31/P32/P35 frontend mounts (analytics/performance/followups/
 *     quick-order/audit-ops) plus their backend APIs under the real admin/sales
 *     sessions (f7c8b5f+).
 *
 * Real internal login + real TOTP are used throughout; no auth bypass.
 */

const ADMIN_EMAIL = process.env.REAL_E2E_ADMIN_EMAIL ?? '';
const ADMIN_PASSWORD = process.env.REAL_E2E_ADMIN_PASSWORD ?? '';
const SALES_EMAIL = process.env.REAL_E2E_SALES_EMAIL ?? '';
const SALES_PASSWORD = process.env.REAL_E2E_SALES_PASSWORD ?? '';
const NIL_UUID = '00000000-0000-0000-0000-000000000000';

async function signOut(page: Page): Promise<void> {
  await page.getByRole('button', { name: /Sign out/ }).click();
  await expect(page.getByTestId('real-auth-login')).toBeVisible();
}

/**
 * P32 sales quick-order: `/reorder` requires a scoped companyId. Pick the first
 * customer visible to the sales user; if none is assigned yet on this fresh
 * stack, the API correctly answers 400 (documented validation, not a pass).
 */
async function salesQuickOrder(
  page: Page
): Promise<{ status: number; companyId: string | null }> {
  const list = await page.request.get('/api/sales/customers');
  const body = await list.json().catch(() => ({}));
  const companyId = (body.companies?.[0]?.id as string | undefined) ?? null;
  const res = companyId
    ? await page.request.get(`/api/sales/quick-order/reorder?companyId=${encodeURIComponent(companyId)}`)
    : await page.request.get('/api/sales/quick-order/reorder');
  return { status: res.status(), companyId };
}

/** Issue a real step-up token over the API (password + real TOTP). */
async function apiStepUp(
  page: Page,
  csrf: string,
  email: string,
  password: string,
  action: string,
  target: string,
  params: Record<string, unknown>
): Promise<string> {
  const { code, step } = await nextTotp(email);
  const res = await page.request.post('/api/auth/step-up', {
    headers: { 'X-CSRF-Token': csrf },
    data: { action, target, params, password, code },
  });
  expect(res.status(), `step-up ${action}`).toBe(200);
  recordTotpStep(email, step);
  return (await res.json()).stepUpToken as string;
}

test.describe('V1 back-office pages (ops / finance / fulfilment)', () => {
  test('workbench, notifications, security+audit and team validation work; sales is denied admin views', async ({
    page,
  }, testInfo) => {
    test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Real-auth admin credentials are required.');
    test.skip(!SALES_EMAIL || !SALES_PASSWORD, 'Real-auth sales credentials are required.');
    test.skip(testInfo.project.name !== 'real-desktop-1440', 'One admin pass at desktop 1440.');
    await page.goto('/');
    await signInInternal(page, ADMIN_EMAIL, ADMIN_PASSWORD);

    // Workbench: real state-derived to-dos.
    await openInternalTab(page, 'workbench');
    await expect(page.getByTestId('workbench-view')).toBeVisible();
    await expect(page.getByTestId('workbench-cards')).toBeVisible();
    await expect(page.getByTestId('workbench-total')).toContainText(/Total open to-dos|总待办/i);
    await expect(page.getByTestId('workbench-card-pending_confirmation')).toBeVisible();
    await page.getByTestId('workbench-refresh').click();
    await expect(page.getByTestId('workbench-asof')).toBeVisible({ timeout: 20_000 });

    // Notifications: list or empty state, plus preferences dialog.
    await openInternalTab(page, 'notifications');
    await expect(page.getByTestId('notifications-view')).toBeVisible();
    // A fresh stack can legitimately have zero notifications: accept either the
    // real table or the rendered empty-state heading (no testid on that branch).
    await expect
      .poll(
        async () => {
          if (await page.getByTestId('notifications-table').isVisible().catch(() => false)) {
            return 'table';
          }
          const text = await page.getByTestId('notifications-view').innerText().catch(() => '');
          return /no notifications yet|暂无消息|aucune notification|sin notificaciones/i.test(text)
            ? 'empty'
            : 'loading';
        },
        { timeout: 20_000 }
      )
      .not.toBe('loading');
    await page.getByTestId('notifications-preferences').click();
    await expect(page.getByTestId('notification-prefs-body')).toBeVisible({ timeout: 20_000 });
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('notification-prefs-body')).toBeHidden({ timeout: 10_000 });

    // Security centre: my security panel + audit log (real login events).
    await openInternalTab(page, 'security');
    await expect(page.getByTestId('security-center')).toBeVisible();
    await expect(page.getByTestId('security-panel-my')).toBeVisible();
    await page.getByTestId('security-tab-audit').click();
    await expect(page.getByTestId('security-panel-audit')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('security-panel-audit')).toContainText(/login|登录/i, {
      timeout: 25_000,
    });

    // Team: real users load; creating a sales account requires real step-up and
    // delivers the one-time initial password exactly once.
    await openInternalTab(page, 'team');
    await expect(page.getByTestId('team-view')).toBeVisible();
    await expect(page.getByTestId('team-table')).toBeVisible({ timeout: 20_000 });
    const employeeEmail = `v1-e2e-${uniqueSuffix()}@example.test`;
    await page.getByTestId('team-create').click();
    await page.getByTestId('team-create-name').fill('V1 E2E Employee');
    await page.getByTestId('team-create-email').fill(employeeEmail);
    await page.getByTestId('team-create-submit').click();
    await completeStepUp(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    await expect(page.getByTestId('team-credential-dialog')).toBeVisible({ timeout: 25_000 });
    await expect(page.getByTestId('credential-username')).toContainText(employeeEmail);
    await expect(page.getByTestId('credential-password')).not.toBeEmpty();
    // Close stays disabled until the operator confirms the credential was saved.
    await expect(page.getByTestId('credential-close')).toBeDisabled();
    await page.getByTestId('credential-saved').check();
    await page.getByTestId('credential-close').click();
    await expect(page.getByTestId('team-table')).toContainText(employeeEmail, { timeout: 20_000 });

    // Sales cannot open security/team and the APIs deny it directly.
    await signOut(page);
    await signInInternal(page, SALES_EMAIL, SALES_PASSWORD);
    await expect(page.getByTestId('real-tab-security')).toHaveCount(0);
    await expect(page.getByTestId('real-tab-team')).toHaveCount(0);
    const audit = await page.request.get('/api/admin/audit-logs');
    expect(audit.status(), 'sales audit log').toBe(403);
    const users = await page.request.get('/api/admin/users');
    expect(users.status(), 'sales team users').toBe(403);
  });

  test('finance workbench creates a bank account and downloads an export; sales sees only refund/offline tabs', async ({
    page,
  }, testInfo) => {
    test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Real-auth admin credentials are required.');
    test.skip(!SALES_EMAIL || !SALES_PASSWORD, 'Real-auth sales credentials are required.');
    test.skip(testInfo.project.name !== 'real-desktop-1440', 'One admin pass at desktop 1440.');
    const unique = uniqueSuffix();
    await page.goto('/');
    await signInInternal(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    await openInternalTab(page, 'finance');
    await expect(page.getByTestId('finance-workbench')).toBeVisible();
    for (const sub of ['reconcile', 'receipts', 'refunds', 'reversals', 'reviews', 'offline', 'ledger', 'exports']) {
      await expect(page.getByTestId(`finance-subtab-${sub}`)).toBeVisible();
    }

    // Bank account creation (receipts panel).
    await page.getByTestId('finance-subtab-receipts').click();
    await expect(page.getByTestId('finance-receipts-panel')).toBeVisible();
    await page.getByTestId('finance-bank-account-add').click();
    await expect(page.getByTestId('finance-bank-code')).toBeVisible();
    const display = `V1 E2E Bank ${unique}`;
    await page.getByTestId('finance-bank-code').fill(`E2EB${unique.slice(-6)}`);
    await page.getByTestId('finance-bank-display').fill(display);
    await page.getByTestId('finance-bank-name').fill('QA Test Bank');
    await page.getByTestId('finance-bank-last4').fill('4242');
    await page.getByTestId('finance-bank-submit').click();
    await expect(page.getByTestId('finance-bank-accounts')).toContainText(display, {
      timeout: 20_000,
    });

    // Finance export form renders with the audit/scope notice (creation is
    // covered by its own regression test below because of a known P23 defect).
    await page.getByTestId('finance-subtab-exports').click();
    await expect(page.getByTestId('finance-export-form')).toBeVisible();
    await expect(page.getByTestId('finance-export-submit')).toBeVisible();

    // Sales has only the refund-requester and offline-purchase tabs.
    await signOut(page);
    await signInInternal(page, SALES_EMAIL, SALES_PASSWORD);
    await openInternalTab(page, 'finance');
    await expect(page.getByTestId('finance-workbench')).toBeVisible();
    await expect(page.getByTestId('finance-subtab-refunds')).toBeVisible();
    await expect(page.getByTestId('finance-subtab-offline')).toBeVisible();
    for (const sub of ['reconcile', 'receipts', 'reversals', 'reviews', 'ledger', 'exports']) {
      await expect(page.getByTestId(`finance-subtab-${sub}`)).toHaveCount(0);
    }
    await expect(page.getByTestId('finance-receipt-record-open')).toHaveCount(0);
    const csrf = await csrfToken(page);
    const reconcile = await page.request.get('/api/admin/finance/reconciliation');
    expect(reconcile.status(), 'sales reconciliation').toBe(403);
    const bank = await page.request.post('/api/admin/finance/bank-accounts', {
      headers: { 'X-CSRF-Token': csrf },
      data: { code: 'NOPE', displayName: 'Nope', bankName: 'Nope', accountLast4: '0000' },
    });
    expect(bank.status(), 'sales bank-account write').toBe(403);
  });

  test('finance export creates CSV and XLSX files, downloads them and denies another user', async ({
    page,
  }, testInfo) => {
    test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Real-auth admin credentials are required.');
    test.skip(!SALES_EMAIL || !SALES_PASSWORD, 'Real-auth sales credentials are required.');
    test.skip(testInfo.project.name !== 'real-desktop-1440', 'One admin pass at desktop 1440.');
    const unique = uniqueSuffix();
    await page.goto('/');
    await signInInternal(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    await openInternalTab(page, 'finance');
    await page.getByTestId('finance-subtab-exports').click();
    await expect(page.getByTestId('finance-export-form')).toBeVisible();

    // CSV export through the real UI: create, wait for the row, download the file.
    await page.getByTestId('finance-export-submit').click();
    const downloadButton = page.locator('[data-testid^="finance-export-download-"]').first();
    await expect(downloadButton).toBeVisible({ timeout: 30_000 });
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 20_000 }),
      downloadButton.click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.csv$/i);

    // XLSX export through the API (same service): completed file + real PK bytes.
    const csrf = await csrfToken(page);
    const xlsx = await page.request.post('/api/admin/finance/exports', {
      headers: { 'X-CSRF-Token': csrf },
      data: {
        reportType: 'FINANCE_DETAIL',
        format: 'XLSX',
        idempotencyKey: `qa-xlsx-${unique}`,
      },
    });
    expect([200, 201], 'XLSX export create').toContain(xlsx.status());
    const xlsxBody = await xlsx.json();
    expect(xlsxBody.export.status).toBe('completed');
    expect(xlsxBody.export.fileName).toMatch(/\.xlsx$/);
    const xlsxDownload = await page.request.get(xlsxBody.export.downloadPath);
    expect(xlsxDownload.status(), 'XLSX download').toBe(200);
    const bytes = await xlsxDownload.body();
    expect(bytes.subarray(0, 2).toString('utf8')).toBe('PK');

    // A different internal user cannot read or download the admin's export.
    await signOut(page);
    await signInInternal(page, SALES_EMAIL, SALES_PASSWORD);
    // Sales lacks finance.export: the download/read endpoint denies it (403)
    // or hides it (404) — either way it must never return file bytes.
    const salesDownload = await page.request.get(xlsxBody.export.downloadPath);
    expect([403, 404], 'sales export download denied').toContain(salesDownload.status());
    const salesRead = await page.request.get(`/api/admin/finance/exports/${xlsxBody.export.id}`);
    expect([403, 404], 'sales export read denied').toContain(salesRead.status());
  });

  test('fulfilment, after-sales and order-deletion pages open and validate; sales gets limited modes', async ({
    page,
  }, testInfo) => {
    test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Real-auth admin credentials are required.');
    test.skip(!SALES_EMAIL || !SALES_PASSWORD, 'Real-auth sales credentials are required.');
    test.skip(testInfo.project.name !== 'real-desktop-1440', 'One admin pass at desktop 1440.');
    await page.goto('/');
    await signInInternal(page, ADMIN_EMAIL, ADMIN_PASSWORD);

    // Fulfilment workbench: tabs + document settings + corrections create modal.
    await openInternalTab(page, 'fulfillment');
    await expect(page.getByTestId('fulfillment-workbench')).toBeVisible();
    for (const sub of ['dispatch', 'packing', 'documents', 'logistics', 'corrections']) {
      await expect(page.getByTestId(`fulfillment-subtab-${sub}`)).toBeVisible();
    }
    await page.getByTestId('fulfillment-subtab-documents').click();
    await expect(page.getByTestId('document-settings')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('fulfillment-subtab-corrections').click();
    await expect(page.getByTestId('corrections-panel')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('corrections-create-open').click();
    await expect(page.getByTestId('corrections-create-reason')).toBeVisible({ timeout: 15_000 });
    await page
      .getByRole('dialog', { name: 'Request inventory correction' })
      .getByRole('button', { name: 'Close' })
      .click();
    await expect(page.getByTestId('corrections-create-reason')).toBeHidden({ timeout: 10_000 });

    // After-sales: empty register submit is rejected with a visible validation error.
    await openInternalTab(page, 'after-sales');
    await expect(page.getByTestId('after-sales-view')).toBeVisible();
    await page.getByTestId('after-sales-register-open').click();
    await expect(page.getByTestId('after-sales-register-order')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('after-sales-register-submit').click();
    await expect(page.getByTestId('after-sales-register-error')).toBeVisible({ timeout: 15_000 });
    await page
      .getByRole('dialog', { name: 'Register after-sales case' })
      .getByRole('button', { name: 'Close' })
      .click();
    await expect(page.getByTestId('after-sales-register-order')).toBeHidden({ timeout: 10_000 });

    // Order deletion: admin direct form + sales request form exist for admin.
    await openInternalTab(page, 'order-deletion');
    await expect(page.getByTestId('order-deletion-view')).toBeVisible();
    await page.getByTestId('order-deletion-tab-direct').click();
    await expect(page.getByTestId('delete-direct-form')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('order-deletion-tab-request').click();
    await expect(page.getByTestId('delete-request-form')).toBeVisible({ timeout: 20_000 });

    // Sales boundaries: no dispatch, no after-sales liability decision, no admin delete.
    await signOut(page);
    await signInInternal(page, SALES_EMAIL, SALES_PASSWORD);
    await openInternalTab(page, 'fulfillment');
    await expect(page.getByTestId('fulfillment-workbench')).toBeVisible();
    // Sales may view the dispatch queue/packing/documents/logistics (read scope)
    // but never receives fulfillment.dispatch: the server rejects the write.
    await expect(page.getByTestId('fulfillment-subtab-dispatch')).toBeVisible();
    await expect(page.getByTestId('fulfillment-subtab-packing')).toBeVisible();
    await expect(page.getByTestId('fulfillment-queue')).toBeVisible({ timeout: 20_000 });
    const csrf = await csrfToken(page);
    const dispatch = await page.request.post(
      `/api/admin/fulfillment/orders/${NIL_UUID}/dispatches`,
      { headers: { 'X-CSRF-Token': csrf }, data: { warehouseId: NIL_UUID, lines: [] } }
    );
    expect(dispatch.status(), 'sales dispatch write').toBe(403);

    await openInternalTab(page, 'after-sales');
    await expect(page.getByTestId('after-sales-view')).toBeVisible();
    await expect(page.getByTestId('after-sales-register-open')).toBeVisible();
    const liability = await page.request.post(`/api/admin/after-sales/${NIL_UUID}/liability`, {
      headers: { 'X-CSRF-Token': csrf },
      data: { outcome: 'CONFIRMED', note: 'forbidden' },
    });
    expect(liability.status(), 'sales after-sales liability decision').toBe(403);

    await openInternalTab(page, 'order-deletion');
    await expect(page.getByTestId('order-deletion-view')).toBeVisible();
    await expect(page.getByTestId('order-deletion-tab-request')).toBeVisible();
    await expect(page.getByTestId('order-deletion-tab-direct')).toHaveCount(0);
    const directDelete = await page.request.post(`/api/admin/orders/${NIL_UUID}/delete`, {
      headers: { 'X-CSRF-Token': csrf },
      data: { kind: 'DELETE', reason: 'forbidden' },
    });
    expect(directDelete.status(), 'sales direct delete').toBe(403);
  });

  test('maintenance mode blocks business writes with 503, keeps reads/ops alive and recovers after end; audit export and quick-order respond', async ({
    page,
  }, testInfo) => {
    test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Real-auth admin credentials are required.');
    test.skip(!SALES_EMAIL || !SALES_PASSWORD, 'Real-auth sales credentials are required.');
    test.skip(testInfo.project.name !== 'real-desktop-1440', 'One admin pass at desktop 1440.');
    await page.goto('/');
    await signInInternal(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    const csrf = await csrfToken(page);
    const unique = uniqueSuffix();

    const created = await page.request.post('/api/admin/ops/maintenance-windows', {
      headers: { 'X-CSRF-Token': csrf },
      data: { mode: 'MAINTENANCE', reason: `QA E2E maintenance ${unique}` },
    });
    expect(created.status(), 'create maintenance window').toBe(201);
    const windowId = (await created.json()).window.id as string;
    const target = `maintenance:${windowId}`;
    let ended = false;
    try {
      const approveToken = await apiStepUp(page, csrf, ADMIN_EMAIL, ADMIN_PASSWORD, 'MAINTENANCE_APPROVE', target, {});
      const approved = await page.request.post(`/api/admin/ops/maintenance-windows/${windowId}/approve`, {
        headers: { 'X-CSRF-Token': csrf, 'X-Step-Up-Token': approveToken },
        data: {},
      });
      expect(approved.status(), 'approve maintenance window').toBe(200);
      expect((await approved.json()).window.status).toBe('APPROVED');

      // Without step-up the start is rejected (high-risk action).
      const noStepUp = await page.request.post(`/api/admin/ops/maintenance-windows/${windowId}/start`, {
        headers: { 'X-CSRF-Token': csrf },
        data: {},
      });
      expect(noStepUp.status(), 'start without step-up').toBeGreaterThanOrEqual(400);

      const startToken = await apiStepUp(page, csrf, ADMIN_EMAIL, ADMIN_PASSWORD, 'MAINTENANCE_APPROVE', target, {});
      const started = await page.request.post(`/api/admin/ops/maintenance-windows/${windowId}/start`, {
        headers: { 'X-CSRF-Token': csrf, 'X-Step-Up-Token': startToken },
        data: {},
      });
      expect(started.status(), 'start maintenance window').toBe(200);
      expect((await started.json()).window.status).toBe('ACTIVE');

      // Business writes are blocked with 503 maintenance_mode...
      const blocked = await page.request.post('/api/admin/catalog/products', {
        headers: { 'X-CSRF-Token': csrf },
        data: {
          brandId: 'brand-aoking',
          productCode: `MW-${unique}`,
          title: 'Maintenance blocked write',
          titleEn: 'Maintenance blocked write',
          category: 'Business Backpacks',
        },
      });
      expect(blocked.status(), 'write during maintenance').toBe(503);
      expect((await blocked.json()).error.code).toBe('maintenance_mode');

      // ...while health, operator metadata and read endpoints stay available.
      expect((await page.request.get('/api/health')).status()).toBe(200);
      expect((await page.request.get('/api/admin/ops/maintenance-windows')).status()).toBe(200);
      expect((await page.request.get('/api/admin/analytics/overview')).status()).toBe(200);

      // Ending the window restores writes.
      const endedRes = await page.request.post(`/api/admin/ops/maintenance-windows/${windowId}/end`, {
        headers: { 'X-CSRF-Token': csrf },
        data: { notes: 'QA E2E maintenance complete' },
      });
      expect(endedRes.status(), 'end maintenance window').toBe(200);
      expect((await endedRes.json()).window.status).toBe('COMPLETED');
      ended = true;
      const after = await page.request.post('/api/admin/catalog/products', {
        headers: { 'X-CSRF-Token': csrf },
        data: {
          brandId: 'brand-aoking',
          productCode: `MW-AFTER-${unique}`,
          title: 'Write after maintenance',
          titleEn: 'Write after maintenance',
          category: 'Business Backpacks',
        },
      });
      expect(after.status(), 'write after maintenance end').toBe(201);
    } finally {
      if (!ended) {
        await page.request
          .post(`/api/admin/ops/maintenance-windows/${windowId}/end`, {
            headers: { 'X-CSRF-Token': csrf },
            data: { notes: 'QA cleanup' },
          })
          .catch(() => {});
      }
    }

    // Audit export through the P35 jobs endpoint + real download.
    const audit = await page.request.post('/api/admin/ops/audit-exports', {
      headers: { 'X-CSRF-Token': csrf },
      data: { format: 'CSV', idempotencyKey: `qa-audit-${unique}` },
    });
    expect([200, 201], 'audit export create').toContain(audit.status());
    const auditBody = await audit.json();
    expect(auditBody.export.status).toBe('completed');
    expect(auditBody.export.reportType).toBe('AUDIT_LOGS');
    const auditDownload = await page.request.get(auditBody.export.downloadPath);
    expect(auditDownload.status(), 'audit export download').toBe(200);
    expect((await auditDownload.text()).length).toBeGreaterThan(0);
    expect((await page.request.get('/api/admin/ops/audit-exports')).status()).toBe(200);

    // P32 quick-order: real sales session can list reorder data for a scoped
    // customer (or gets the documented 400 validation when no customer is
    // assigned on a fresh stack).
    await signOut(page);
    await signInInternal(page, SALES_EMAIL, SALES_PASSWORD);
    const quickOrder = await salesQuickOrder(page);
    expect(quickOrder.status, 'sales quick-order reorder').toBe(quickOrder.companyId ? 200 : 400);
    const preview = await page.request.post('/api/sales/quick-order/preview', {
      headers: { 'X-CSRF-Token': await csrfToken(page) },
      data: { companyId: quickOrder.companyId, items: [] },
    });
    expect([200, 400, 422], 'sales quick-order preview validation').toContain(preview.status());
  });

  test('P30/P31/P32/P35 frontend views are mounted and their backend APIs answer real auth', async ({
    page,
  }, testInfo) => {
    test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Real-auth admin credentials are required.');
    test.skip(!SALES_EMAIL || !SALES_PASSWORD, 'Real-auth sales credentials are required.');
    test.skip(testInfo.project.name !== 'real-desktop-1440', 'One admin pass at desktop 1440.');
    await page.goto('/');
    await signInInternal(page, ADMIN_EMAIL, ADMIN_PASSWORD);

    // f7c8b5f mounts the P30/P31/P32/P35 navigation entries and views.
    for (const tab of ['analytics', 'performance', 'followups', 'quick-order', 'audit-ops']) {
      await expect(page.getByTestId(`real-tab-${tab}`), `admin tab ${tab}`).toBeVisible();
    }
    await openInternalTab(page, 'analytics');
    await expect(page.getByTestId('analytics-dashboard')).toBeVisible({ timeout: 20_000 });
    await openInternalTab(page, 'performance');
    await expect(page.getByTestId('performance-view')).toBeVisible({ timeout: 20_000 });
    await openInternalTab(page, 'followups');
    await expect(page.getByTestId('followups-view')).toBeVisible({ timeout: 20_000 });
    await openInternalTab(page, 'audit-ops');
    await expect(page.getByTestId('audit-ops-view')).toBeVisible({ timeout: 20_000 });

    // P30/P31/P32/P35 backend read endpoints answer the real admin/sales sessions.
    for (const path of [
      '/api/admin/analytics/overview',
      '/api/admin/sales-targets',
      '/api/admin/ops/maintenance-windows',
      '/api/admin/ops/thresholds',
      '/api/admin/ops/audit-exports',
      '/api/admin/exports',
      '/api/admin/audit-logs',
    ]) {
      const res = await page.request.get(path);
      expect(res.status(), `admin GET ${path}`).toBe(200);
    }

    await signOut(page);
    await signInInternal(page, SALES_EMAIL, SALES_PASSWORD);
    const targets = await page.request.get('/api/sales/sales-targets');
    expect(targets.status(), 'sales GET /api/sales/sales-targets').toBe(200);
    const quickOrder = await salesQuickOrder(page);
    expect(quickOrder.status, 'sales P32 quick-order reorder').toBe(quickOrder.companyId ? 200 : 400);
    if (!quickOrder.companyId) console.log('NO_ASSIGNED_SALES_COMPANY quick-order=400');
  });
});
