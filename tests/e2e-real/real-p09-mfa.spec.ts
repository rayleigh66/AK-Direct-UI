import { expect, test, type Page } from '@playwright/test';
import { signInInternalWithRecoveryCode } from './internalAuth';
import { nextTotp, recordTotpStep, saveMfaEnrollment } from './mfaState';

const FRESH_EMAIL = process.env.REAL_E2E_FRESH_ADMIN_EMAIL ?? '';
const FRESH_PASSWORD = process.env.REAL_E2E_FRESH_ADMIN_PASSWORD ?? '';

async function signOut(page: Page): Promise<void> {
  await page.getByRole('button', { name: /Sign out/ }).click();
  await expect(page.getByTestId('real-auth-login')).toBeVisible({ timeout: 15_000 });
}

async function submitPassword(page: Page, email: string, password: string): Promise<void> {
  await expect(page.getByTestId('real-auth-login')).toBeVisible({ timeout: 20_000 });
  await page.locator('input[autocomplete="username"]').fill(email);
  await page.locator('input[autocomplete="current-password"]').fill(password);
  await page.getByTestId('real-auth-login-submit').click();
}

/**
 * P09 real second-factor coverage for internal accounts:
 * password → first-time TOTP enrollment (real RFC 6238 secret) → one-time
 * recovery codes (acknowledgement gated) → first-login password reminder →
 * workspace; then TOTP challenge with a rejected wrong code and a valid code;
 * then a one-time recovery-code sign-in and reuse rejection.
 *
 * The fresh internal account is created by the seed script without any 2FA
 * enrollment, so no fixed secret or bypass is involved. Only one fresh account
 * exists per run, so this flow runs once on desktop 1440; the mobile MFA screen
 * layout is covered by the existing responsive/test-id contract and a follow-up
 * mobile pass when a second fresh account is seeded.
 */
test('internal first login enrolls real TOTP, shows recovery codes once and later verifies TOTP/recovery codes', async ({
  page,
}, testInfo) => {
  test.skip(!FRESH_EMAIL || !FRESH_PASSWORD, 'Fresh P09 internal admin credentials are required.');
  test.skip(testInfo.project.name !== 'real-desktop-1440', 'One P09 enrollment pass at desktop 1440.');

  const email = FRESH_EMAIL;
  await page.goto('/');
  await submitPassword(page, email, FRESH_PASSWORD);

  // 1) First-time mandatory enrollment: the one-time secret is shown and a real
  //    TOTP code computed from it completes the enrollment.
  const enroll = page.getByTestId('real-auth-mfa-enroll');
  await expect(enroll).toBeVisible({ timeout: 25_000 });
  const secret = (await page.getByTestId('mfa-enroll-secret').innerText()).trim();
  expect(secret).toMatch(/^[A-Z2-7]{16,}$/);
  saveMfaEnrollment(email, secret, []);
  const first = await nextTotp(email);
  await page.getByTestId('mfa-enroll-code-input').fill(first.code);
  await page.getByTestId('mfa-enroll-verify-submit').click();
  recordTotpStep(email, first.step);

  // 2) Recovery codes are shown exactly once; continue is gated by acknowledgement.
  await expect(page.getByTestId('recovery-codes-panel')).toBeVisible({ timeout: 25_000 });
  const recoveryCodes: string[] = [];
  for (let index = 0; index < 10; index += 1) {
    const code = (await page.getByTestId(`recovery-code-${index}`).innerText()).trim();
    expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    recoveryCodes.push(code);
  }
  expect(new Set(recoveryCodes).size).toBe(10);
  saveMfaEnrollment(email, secret, recoveryCodes);
  const continueButton = page.getByTestId('recovery-codes-continue');
  await expect(continueButton).toBeDisabled();
  await page.getByTestId('recovery-codes-saved').check();
  await expect(continueButton).toBeEnabled();
  await continueButton.click();

  // 3) The fresh internal account has mustChangePassword: the P02.1 reminder
  //    follows MFA. The account now has verified 2FA, so the 12-character
  //    policy applies; the reminder can be skipped.
  await expect(page.getByTestId('real-auth-change-password')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('password-policy-hint')).toContainText('12');
  await page.getByTestId('skip-password-reminder').click();
  await expect(page.getByTestId('internal-shell')).toBeVisible({ timeout: 20_000 });
  await signOut(page);

  // 4) Later login uses the TOTP challenge: a wrong code is rejected and the
  //    real current code succeeds.
  await submitPassword(page, email, FRESH_PASSWORD);
  await expect(page.getByTestId('real-auth-mfa-challenge')).toBeVisible({ timeout: 25_000 });
  const valid = await nextTotp(email);
  const wrongCode = String((Number(valid.code) + 1) % 1_000_000).padStart(6, '0');
  await page.getByTestId('mfa-code-input').fill(wrongCode);
  await page.getByTestId('mfa-verify-submit').click();
  await expect(page.getByTestId('mfa-error')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('real-auth-mfa-challenge')).toBeVisible();
  const retry = await nextTotp(email);
  await page.getByTestId('mfa-code-input').fill(retry.code);
  await page.getByTestId('mfa-verify-submit').click();
  recordTotpStep(email, retry.step);
  await expect(page.getByTestId('internal-shell')).toBeVisible({ timeout: 25_000 });
  await signOut(page);

  // 5) Recovery code sign-in works once; reusing the same code is rejected.
  const recoveryCode = recoveryCodes[0];
  await signInInternalWithRecoveryCode(page, email, FRESH_PASSWORD, recoveryCode);
  await expect(page.getByTestId('internal-shell')).toBeVisible();
  await signOut(page);

  await submitPassword(page, email, FRESH_PASSWORD);
  await expect(page.getByTestId('real-auth-mfa-challenge')).toBeVisible({ timeout: 25_000 });
  await page.getByTestId('mfa-method-recovery').click();
  await page.getByTestId('mfa-recovery-input').fill(recoveryCode);
  await page.getByTestId('mfa-verify-submit').click();
  await expect(page.getByTestId('mfa-error')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('real-auth-mfa-challenge')).toBeVisible();
});
