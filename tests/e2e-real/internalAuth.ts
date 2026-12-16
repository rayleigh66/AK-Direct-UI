import { expect, type APIRequestContext, type Page } from '@playwright/test';
import {
  getMfaAccount,
  markRecoveryCodeUsed,
  nextTotp,
  recordTotpStep,
  saveMfaEnrollment,
  sleep,
} from './mfaState';

/**
 * Real P09 internal sign-in helpers for the Real Playwright suite.
 *
 * Internal accounts always use the real second factor: first login enrolls a
 * TOTP secret through `real-auth-mfa-enroll`, shows the one-time recovery codes
 * and then reaches the workspace; later logins verify a real TOTP code on
 * `real-auth-mfa-challenge`. No test bypass or fixed code exists.
 */

export function isInternalUsername(username: string): boolean {
  return username.includes('@');
}

const TERMINAL_OR_MFA = [
  'real-auth-mfa-challenge',
  'real-auth-mfa-enroll',
  'recovery-codes-panel',
  'internal-shell',
  'real-auth-change-password',
];

async function isVisible(page: Page, testId: string): Promise<boolean> {
  return page.getByTestId(testId).isVisible().catch(() => false);
}

async function waitForAny(page: Page, ids: string[], timeout = 25_000): Promise<string> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    for (const id of ids) {
      if (await isVisible(page, id)) return id;
    }
    await page.waitForTimeout(120);
  }
  throw new Error(`Timed out waiting for ${ids.join(', ')} at ${page.url()}`);
}

async function waitForOutcome(page: Page, ids: string[], timeout = 25_000): Promise<string> {
  // Give React a moment to clear a previous error and for the request to land.
  await page.waitForTimeout(320);
  return waitForAny(page, ids, timeout);
}

async function skipPasswordReminderIfShown(page: Page): Promise<void> {
  if (await isVisible(page, 'real-auth-change-password')) {
    await page.getByTestId('skip-password-reminder').click();
    await expect(page.getByTestId('internal-shell')).toBeVisible({ timeout: 20_000 });
  }
}

async function completeMfa(page: Page, email: string): Promise<void> {
  for (let guard = 0; guard < 8; guard += 1) {
    const phase = await waitForAny(page, TERMINAL_OR_MFA, 25_000);
    if (phase === 'internal-shell' || phase === 'real-auth-change-password') return;

    if (phase === 'recovery-codes-panel') {
      const codes: string[] = [];
      for (let index = 0; index < 10; index += 1) {
        codes.push((await page.getByTestId(`recovery-code-${index}`).innerText()).trim());
      }
      const current = getMfaAccount(email);
      if (current) saveMfaEnrollment(email, current.secret, codes);
      await page.getByTestId('recovery-codes-saved').check();
      await page.getByTestId('recovery-codes-continue').click();
      return;
    }

    if (phase === 'real-auth-mfa-enroll') {
      const secretElement = page.getByTestId('mfa-enroll-secret');
      await secretElement.waitFor({ timeout: 15_000 });
      const secret = (await secretElement.innerText()).trim();
      saveMfaEnrollment(email, secret, []);
      let progressed = false;
      for (let attempt = 0; attempt < 4 && !progressed; attempt += 1) {
        const { code, step } = await nextTotp(email);
        await page.getByTestId('mfa-enroll-code-input').fill(code);
        await page.getByTestId('mfa-enroll-verify-submit').click();
        const outcome = await waitForOutcome(page, [
          'recovery-codes-panel',
          'internal-shell',
          'real-auth-change-password',
          'real-auth-mfa-challenge',
          'mfa-enroll-error',
        ]);
        recordTotpStep(email, step);
        if (outcome === 'mfa-enroll-error') continue;
        progressed = true;
      }
      if (!progressed) throw new Error(`MFA enrollment verification failed for ${email}`);
      continue;
    }

    if (phase === 'real-auth-mfa-challenge') {
      let verified = false;
      for (let attempt = 0; attempt < 4 && !verified; attempt += 1) {
        const { code, step } = await nextTotp(email);
        await page.getByTestId('mfa-code-input').fill(code);
        await page.getByTestId('mfa-verify-submit').click();
        const outcome = await waitForOutcome(page, [
          'internal-shell',
          'real-auth-change-password',
          'recovery-codes-panel',
          'mfa-error',
        ]);
        recordTotpStep(email, step);
        if (outcome === 'mfa-error') {
          await page.waitForTimeout(250);
          continue;
        }
        verified = true;
      }
      if (!verified) throw new Error(`MFA verification failed for ${email}`);
      continue;
    }
  }
  throw new Error(`MFA sign-in did not complete for ${email}`);
}

/**
 * Signs an internal user in through the real login + MFA UI. Existing accounts
 * go through the TOTP challenge; a fresh account without a saved secret goes
 * through enrollment and the one-time recovery-code screen. The recovery codes
 * are saved in the shared state file before clicking "I have saved these codes".
 */
export async function signInInternal(
  page: Page,
  email: string,
  password: string,
  options: { skipReminder?: boolean } = {}
): Promise<void> {
  if (!(await isVisible(page, 'real-auth-login'))) {
    await page.goto('/');
  }
  await expect(page.getByTestId('real-auth-login')).toBeVisible({ timeout: 20_000 });
  await page.locator('input[autocomplete="username"]').fill(email);
  await page.locator('input[autocomplete="current-password"]').fill(password);
  const submit = page.getByTestId('real-auth-login-submit');
  if (await submit.count()) await submit.click();
  else await page.getByRole('button', { name: /Sign in/ }).click();

  await completeMfa(page, email);
  if (options.skipReminder !== false) {
    await skipPasswordReminderIfShown(page);
    await expect(page.getByTestId('internal-shell')).toBeVisible({ timeout: 20_000 });
  } else {
    await waitForAny(page, ['internal-shell', 'real-auth-change-password', 'recovery-codes-panel'], 20_000);
  }
}

/** Signs in with a one-time recovery code on the MFA challenge screen. */
export async function signInInternalWithRecoveryCode(
  page: Page,
  email: string,
  password: string,
  recoveryCode: string
): Promise<void> {
  if (!(await isVisible(page, 'real-auth-login'))) {
    await page.goto('/');
  }
  await expect(page.getByTestId('real-auth-login')).toBeVisible({ timeout: 20_000 });
  await page.locator('input[autocomplete="username"]').fill(email);
  await page.locator('input[autocomplete="current-password"]').fill(password);
  await page.getByRole('button', { name: /Sign in/ }).click();
  await page.getByTestId('real-auth-mfa-challenge').waitFor({ timeout: 25_000 });
  await page.getByTestId('mfa-method-recovery').click();
  await page.getByTestId('mfa-recovery-input').fill(recoveryCode);
  await page.getByTestId('mfa-verify-submit').click();
  await waitForAny(page, ['internal-shell', 'real-auth-change-password', 'mfa-error', 'real-auth-mfa-enroll'], 25_000);
  if (await isVisible(page, 'mfa-error')) {
    throw new Error(`Recovery-code sign-in failed: ${(await page.getByTestId('mfa-error').innerText()).trim()}`);
  }
  markRecoveryCodeUsed(email, recoveryCode);
  await skipPasswordReminderIfShown(page);
  await expect(page.getByTestId('internal-shell')).toBeVisible({ timeout: 20_000 });
}

/**
 * API sign-in for internal accounts used by test setup (e.g. creating an order
 * fixture with the admin or salesperson session). It performs the same real
 * enrollment/challenge calls as the UI; the shared TOTP state coordinates the
 * replay-protected time steps with the browser logins.
 */
export async function internalApiLogin(
  request: APIRequestContext,
  email: string,
  password: string
): Promise<string> {
  const csrfResponse = await request.get('/api/auth/csrf');
  expect(csrfResponse.status(), 'GET /api/auth/csrf').toBe(200);
  const token = (await csrfResponse.json()).csrfToken as string;
  const login = await request.post('/api/auth/login', {
    headers: { 'X-CSRF-Token': token },
    data: { username: email, password },
  });
  expect(login.status(), `POST /api/auth/login for ${email}`).toBe(200);
  const body = await login.json();
  if (body.user) return token;
  const mfa = body.mfa as { state?: string } | undefined;
  if (!mfa) throw new Error(`Unexpected login response for ${email}`);
  if (mfa.state === 'enrollment_required') {
    const start = await request.post('/api/auth/mfa/enroll/start', {
      headers: { 'X-CSRF-Token': token },
      data: {},
    });
    expect(start.status(), 'POST /api/auth/mfa/enroll/start').toBe(200);
    const { secret } = (await start.json()) as { secret: string };
    saveMfaEnrollment(email, secret, []);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const { code, step } = await nextTotp(email);
      const verify = await request.post('/api/auth/mfa/enroll/verify', {
        headers: { 'X-CSRF-Token': token },
        data: { code },
      });
      recordTotpStep(email, step);
      if (verify.status() === 200) {
        const verified = (await verify.json()) as { recoveryCodes?: string[] };
        if (Array.isArray(verified.recoveryCodes)) {
          saveMfaEnrollment(email, secret, verified.recoveryCodes);
        }
        return token;
      }
      await sleep(250);
    }
    throw new Error(`API MFA enrollment failed for ${email}`);
  }
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const { code, step } = await nextTotp(email);
    const verify = await request.post('/api/auth/mfa/verify', {
      headers: { 'X-CSRF-Token': token },
      data: { code },
    });
    recordTotpStep(email, step);
    if (verify.status() === 200) return token;
    await sleep(250);
  }
  throw new Error(`API MFA verification failed for ${email}`);
}

/** Returns the admin cookie/CSRF pair captured by the seed script, when present. */
export function seededAdminSession(): { cookie: string; token: string } | null {
  const cookie = process.env.REAL_E2E_ADMIN_COOKIE;
  const token = process.env.REAL_E2E_ADMIN_CSRF;
  if (!cookie || !token) return null;
  return { cookie, token };
}
