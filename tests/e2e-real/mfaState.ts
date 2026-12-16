import fs from 'node:fs';
import path from 'node:path';
import { generateTotpAtStep, totpTimeStep } from '../../scripts/v1/totp.mjs';

/**
 * Shared TOTP state for the Real E2E run (P09).
 *
 * Every internal account is enrolled with a real RFC 6238 secret returned once
 * by the backend. The backend rejects replay: a TOTP time step must be strictly
 * greater than the last accepted step for that account, and a code may be at
 * most one step in the future (±1 window). This helper therefore records the
 * last accepted step per account in a small 0600 JSON file shared by the seed
 * scripts and the Playwright workers, and always computes a code for the next
 * allowed step (waiting for the clock to advance only when the next two steps
 * are already consumed).
 *
 * There is no fixed secret or bypass: the secret comes from the real
 * enrollment flow, and every code is verified by the backend exactly like a
 * human authenticator app.
 */

export interface MfaAccountState {
  secret: string;
  lastStep: number | null;
  recoveryCodes: string[];
}

interface MfaStateFile {
  version: 1;
  accounts: Record<string, MfaAccountState>;
}

export function stateFilePath(): string {
  return process.env.QA_MFA_STATE_FILE || '/tmp/akdv1-qa-mfa-state.json';
}

function emptyState(): MfaStateFile {
  return { version: 1, accounts: {} };
}

function readState(): MfaStateFile {
  try {
    const parsed = JSON.parse(fs.readFileSync(stateFilePath(), 'utf8')) as Partial<MfaStateFile>;
    if (parsed && typeof parsed === 'object' && parsed.accounts && typeof parsed.accounts === 'object') {
      return { version: 1, accounts: parsed.accounts };
    }
  } catch {
    /* a missing or partial state file simply starts empty */
  }
  return emptyState();
}

function writeState(state: MfaStateFile): void {
  const target = stateFilePath();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, target);
}

export function getMfaAccount(email: string): MfaAccountState | undefined {
  return readState().accounts[email.trim().toLowerCase()];
}

export function saveMfaEnrollment(email: string, secret: string, recoveryCodes: string[]): void {
  const key = email.trim().toLowerCase();
  const state = readState();
  const current = state.accounts[key];
  state.accounts[key] = {
    secret,
    lastStep: current?.lastStep ?? null,
    recoveryCodes,
  };
  writeState(state);
}

export function recordTotpStep(email: string, step: number): void {
  const key = email.trim().toLowerCase();
  const state = readState();
  const current = state.accounts[key];
  if (!current) return;
  current.lastStep = current.lastStep === null || current.lastStep === undefined
    ? step
    : Math.max(current.lastStep, step);
  writeState(state);
}

export function markRecoveryCodeUsed(email: string, recoveryCode: string): void {
  const key = email.trim().toLowerCase();
  const state = readState();
  const current = state.accounts[key];
  if (!current) return;
  const normalized = recoveryCode.trim().toUpperCase();
  current.recoveryCodes = current.recoveryCodes.filter(code => code.trim().toUpperCase() !== normalized);
  writeState(state);
}

export function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Returns a TOTP code for the earliest step that the backend will accept for
 * this account: current step (or current+1 when the current step was already
 * consumed), waiting for the next 30-second window only if both steps in the
 * current window are already used. The caller must call `recordTotpStep`
 * after the backend accepted the code.
 */
export async function nextTotp(email: string): Promise<{ code: string; step: number }> {
  const key = email.trim().toLowerCase();
  for (;;) {
    const account = readState().accounts[key];
    if (!account?.secret) {
      throw new Error(`No TOTP enrollment state for ${email}. Enroll the account before signing in.`);
    }
    const nowStep = totpTimeStep(Date.now(), 30);
    const lastStep = account.lastStep ?? -1;
    const target = Math.max(nowStep, lastStep + 1);
    if (target <= nowStep + 1) {
      return {
        code: generateTotpAtStep(account.secret, target) as string,
        step: target,
      };
    }
    // target-1 is the step that must become current before target is inside the ±1 window.
    const waitMs = (target - 1) * 30_000 - Date.now() + 350;
    await sleep(Math.max(waitMs, 300));
  }
}
