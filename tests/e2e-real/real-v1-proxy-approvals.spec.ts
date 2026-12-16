import { expect, test } from '@playwright/test';
import { openInternalTab } from './internalNav';
import { signInInternal } from './internalAuth';

/**
 * P11 admin on-behalf (proxy) UI smoke + approvals workbench entry.
 *
 * Uses existing real orders on the isolated stack (run after real-orders /
 * real-order-confirmation in the full suite, or on the retained QA volume).
 * Verifies the admin sees the proxy-mode banner/badge on an actionable order,
 * gets the sales-plan controls, and is never offered buyer accept/reject; the
 * approvals workbench renders for the highest administrator and is not a sales
 * tab. The BELOW_FLOOR approval happy path is covered by PG/unit tests
 * (orderConfirmation, v1BelowFloorApprovals) and is recorded as not E2E-run.
 */

const ADMIN_EMAIL = process.env.REAL_E2E_ADMIN_EMAIL ?? '';
const ADMIN_PASSWORD = process.env.REAL_E2E_ADMIN_PASSWORD ?? '';
const SALES_EMAIL = process.env.REAL_E2E_SALES_EMAIL ?? '';
const SALES_PASSWORD = process.env.REAL_E2E_SALES_PASSWORD ?? '';

async function signOut(page: import('@playwright/test').Page): Promise<void> {
  await page.getByRole('button', { name: /Sign out/ }).click();
  await expect(page.getByTestId('real-auth-login')).toBeVisible();
}

test('P11 admin on-behalf banner/controls + approvals workbench; buyer actions stay customer-only', async ({
  page,
}, testInfo) => {
  test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Real-auth admin credentials are required.');
  test.skip(!SALES_EMAIL || !SALES_PASSWORD, 'Real-auth sales credentials are required.');
  test.skip(testInfo.project.name !== 'real-desktop-1440', 'One admin pass at desktop 1440.');
  await page.goto('/');
  await signInInternal(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await openInternalTab(page, 'orders');
  const pendingCard = page.getByTestId('internal-order-card').filter({ hasText: /Pending/i }).first();
  const anyCard = page.getByTestId('internal-order-card').first();
  await expect(anyCard).toBeVisible({ timeout: 20_000 });
  const hasPending = (await pendingCard.count()) > 0;
  test.skip(!hasPending, 'No pending order exists on this stack; run real-orders/real-order-confirmation first.');
  await pendingCard.click();
  const drawer = page.getByTestId('order-detail-drawer');
  await expect(drawer).toBeVisible({ timeout: 20_000 });
  await expect(drawer.getByTestId('proxy-mode-banner')).toBeVisible({ timeout: 20_000 });
  await expect(drawer.getByTestId('proxy-mode-banner')).toContainText(/on-behalf|代操作/i);
  await expect(page.getByTestId('admin-proxy-enabled-badge')).toBeVisible();
  // Proxy mode gives the admin the sales plan editor, but never buyer acceptance.
  await expect(drawer.getByTestId('sales-plan-editor')).toBeVisible({ timeout: 20_000 });
  await expect(drawer.getByTestId('sales-plan-save')).toBeVisible();
  await expect(drawer.getByTestId('order-plan-accept')).toHaveCount(0);
  await expect(drawer.getByTestId('order-plan-reject')).toHaveCount(0);
  await page.getByTestId('order-drawer-close').click();
  await expect(drawer).toBeHidden();

  // Approvals workbench renders for the highest administrator.
  await openInternalTab(page, 'approvals');
  await expect(page.getByTestId('approval-status-filter')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('expiry-scan')).toBeVisible();

  await signOut(page);
  await signInInternal(page, SALES_EMAIL, SALES_PASSWORD);
  await expect(page.getByTestId('real-tab-approvals')).toHaveCount(0);
});
