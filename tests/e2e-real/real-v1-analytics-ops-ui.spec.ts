import { expect, test, type Page } from '@playwright/test';
import { openInternalTab } from './internalNav';
import { signInInternal } from './internalAuth';

/**
 * P30/P31/P32/P35 frontend UI real-browser smoke (frontend-ops views).
 * Requires the integration SHA that mounts `analytics`, `performance`,
 * `followups`, `quick-order` and `audit-ops` tabs and the security overview.
 * Positive paths + role/permission boundaries; real TOTP login throughout.
 */

const ADMIN_EMAIL = process.env.REAL_E2E_ADMIN_EMAIL ?? '';
const ADMIN_PASSWORD = process.env.REAL_E2E_ADMIN_PASSWORD ?? '';
const SALES_EMAIL = process.env.REAL_E2E_SALES_EMAIL ?? '';
const SALES_PASSWORD = process.env.REAL_E2E_SALES_PASSWORD ?? '';

async function signOut(page: Page): Promise<void> {
  await page.getByRole('button', { name: /Sign out/ }).click();
  await expect(page.getByTestId('real-auth-login')).toBeVisible();
}

test.describe('V1 P30/P31/P32/P35 frontend UI', () => {
  test('P30 analytics dashboard shows KPIs/N-A, tabs, period and export; sales gets scoped view', async ({
    page,
  }, testInfo) => {
    test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Real-auth admin credentials are required.');
    test.skip(!SALES_EMAIL || !SALES_PASSWORD, 'Real-auth sales credentials are required.');
    test.skip(testInfo.project.name !== 'real-desktop-1440', 'One admin pass at desktop 1440.');
    await page.goto('/');
    await signInInternal(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    await openInternalTab(page, 'analytics');
    await expect(page.getByTestId('analytics-dashboard')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('analytics-kpi-grid')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('analytics-kpi-confirmedTotal')).toBeVisible();
    // Missing history must render as N/A, never as an invented zero.
    await expect(page.getByTestId('analytics-kpi-outstanding-na').first()).toBeVisible();

    await page.getByTestId('analytics-period-last_month').click();
    await expect(page.getByTestId('analytics-period-label')).toBeVisible();
    await page.getByTestId('analytics-tab-orders').click();
    // The table wrapper is always rendered; an empty result also renders its
    // own empty-state inside it (assert the wrapper to avoid strict-mode clash).
    await expect(page.getByTestId('analytics-orders-table')).toBeVisible({ timeout: 20_000 });
    // Per-tab analytics exports exist on orders/customers/SKUs/inventory/
    // after-sales/performance (the overview tab intentionally has no export).
    await expect(page.getByTestId('export-orders-run')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('export-orders-run').click();
    await expect(page.getByTestId('export-orders-notice')).toBeVisible({ timeout: 25_000 });
    await page.getByTestId('analytics-tab-inventory').click();
    await expect(page.getByTestId('analytics-inventory-table')).toBeVisible({ timeout: 20_000 });

    // Sales analytics: scoped banner, no sales filter (cannot read other owners).
    await signOut(page);
    await signInInternal(page, SALES_EMAIL, SALES_PASSWORD);
    await openInternalTab(page, 'analytics');
    await expect(page.getByTestId('analytics-dashboard')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('analytics-sales-scope-banner')).toBeVisible();
    await expect(page.getByTestId('analytics-filter-sales')).toHaveCount(0);
  });

  test('P31 targets/ranking/follow-ups and P35 audit-ops + security overview render for admin', async ({
    page,
  }, testInfo) => {
    test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Real-auth admin credentials are required.');
    test.skip(testInfo.project.name !== 'real-desktop-1440', 'One admin pass at desktop 1440.');
    await page.goto('/');
    await signInInternal(page, ADMIN_EMAIL, ADMIN_PASSWORD);

    // P31 targets & ranking.
    await openInternalTab(page, 'performance');
    await expect(page.getByTestId('performance-view')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('targets-create')).toBeVisible();
    await expect(
      page.getByTestId('targets-table').or(page.getByTestId('targets-missing-card')).first()
    ).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('performance-tab-ranking').click();
    await expect(page.getByTestId('ranking-panel')).toBeVisible({ timeout: 20_000 });
    await expect(
      page.getByTestId('ranking-table').or(page.getByTestId('ranking-empty')).first()
    ).toBeVisible({ timeout: 20_000 });

    // P31 follow-ups & notes.
    await openInternalTab(page, 'followups');
    await expect(page.getByTestId('followups-view')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('followups-company-select')).toBeVisible();
    await expect(page.getByTestId('followups-tab-notes')).toBeVisible();

    // P35 audit/ops: permission-filtered tabs, audit table, maintenance create,
    // thresholds and channels/alerts.
    await openInternalTab(page, 'audit-ops');
    await expect(page.getByTestId('audit-ops-view')).toBeVisible({ timeout: 20_000 });
    for (const tab of ['audit', 'archives', 'backups', 'maintenance', 'thresholds', 'alerts']) {
      await expect(page.getByTestId(`audit-ops-tab-${tab}`)).toBeVisible();
    }
    await page.getByTestId('audit-ops-tab-audit').click();
    await expect(
      page.getByTestId('audit-table').or(page.getByTestId('audit-empty')).first()
    ).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('audit-ops-tab-maintenance').click();
    await expect(page.getByTestId('maintenance-create')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('audit-ops-tab-thresholds').click();
    await expect(page.getByTestId('thresholds-save-business')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('audit-ops-tab-alerts').click();
    await expect(page.getByTestId('channels-summary')).toBeVisible({ timeout: 20_000 });

    // Security overview tab + jump to audit-ops.
    await openInternalTab(page, 'security');
    await page.getByTestId('security-tab-overview').click();
    await expect(
      page.getByTestId('security-panel-overview').or(page.getByTestId('security-overview-body')).first()
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('security-open-audit-ops')).toBeVisible();
  });

  test('P32 quick-order is read-only for sales and never offers add-to-cart', async ({ page }, testInfo) => {
    test.skip(!SALES_EMAIL || !SALES_PASSWORD, 'Real-auth sales credentials are required.');
    test.skip(testInfo.project.name !== 'real-desktop-1440', 'One sales pass at desktop 1440.');
    await page.goto('/');
    await signInInternal(page, SALES_EMAIL, SALES_PASSWORD);
    await openInternalTab(page, 'quick-order');
    const view = page.getByTestId('quick-order-view');
    await expect(view).toBeVisible({ timeout: 20_000 });
    await expect(view).toHaveAttribute('data-mode', 'sales');
    // Sales sees a read-only preview (the note sits inside the live preview
    // region); the customer-only add-to-cart action must never be rendered.
    await expect(view).toContainText(/Read-only preview|The customer adds these lines/i);
    await expect(page.getByTestId('quick-order-add-to-cart')).toHaveCount(0);
    await expect(
      page.getByTestId('quick-order-company').or(view.getByRole('combobox', { name: /Customer company/i })).first()
    ).toBeVisible({ timeout: 20_000 });
  });
});
