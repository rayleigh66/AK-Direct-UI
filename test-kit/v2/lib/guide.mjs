/**
 * Human-readable login + 2FA guide (0600, never printed to stdout).
 * Contains the one-time synthetic credentials generated for the batch.
 */
import { KIT_VERSION, otpauthUri } from './core.mjs';
import { BRAND, PRODUCTS } from '../data/catalog.mjs';
import { INTERNAL_ACCOUNTS } from './plan.mjs';

export function buildLoginGuide({ state, creds, target, plan = null }) {
  const lines = [];
  const push = (line = '') => lines.push(line);
  push(`# AOKING Direct V1.0 · Test Kit v2 — Login & 2FA Guide (0600, synthetic only)`);
  push('');
  push(`- Batch: **${state.batchId}** · Install: \`${state.installId}\` · Kit: v${KIT_VERSION}`);
  push(`- Target: ${target.baseUrl} · project \`${target.project}\` · database \`${target.dbName}\``);
  push(`- Brand: \`${BRAND.id}\` (${BRAND.nameEn}) — ${BRAND.marker}`);
  push(`- Generated: ${new Date().toISOString()}`);
  push('');
  push('> **TEST DATA ONLY — NOT FOR PRODUCTION.** This file holds one-time synthetic passwords and TOTP secrets.');
  push('> It is written 0600 under `test-kit/v2/.state/` (git-ignored) and is never printed by the CLI.');
  push('> Never commit, paste, screenshot or send this file. Do not reuse these passwords anywhere else.');
  push('> Regenerate a fresh kit/stack for a fresh set of random credentials; there are no default/fixed passwords.');
  push('');
  push('## 1. Internal accounts (real TOTP enforced)');
  push('');
  push('Internal (`@testkit.invalid`) accounts must complete a **real RFC 6238 TOTP** flow: first sign-in is');
  push('`enrollment_required` → `POST /api/auth/mfa/enroll/start` → `enroll/verify` with a real code; later sign-ins');
  push('require the TOTP challenge. The installer already enrolled every account through that real flow and saved');
  push('the authenticator secret below, so you can sign in immediately with any TOTP app (or `scripts/v1/totp.mjs`).');
  push('');
  push('| Key | Name | Login e-mail | Roles | Direct permission grants | Password | 2FA |');
  push('| --- | --- | --- | --- | --- | --- | --- |');
  for (const def of INTERNAL_ACCOUNTS) {
    const acc = creds.internal?.[def.key] || {};
    const st = state.accounts?.[def.key] || {};
    const roles = (st.roles || def.roles).join(', ');
    const direct = (st.directPermissions || def.directPermissions || []).join(', ') || '—';
    push(`| ${def.key} | ${def.name} | \`${acc.email || st.email || ''}\` | ${roles} | ${direct} | \`${acc.password || ''}\` | TOTP enrolled (secret below) |`);
  }
  push('');
  push('### 1.1 TOTP secrets (add to authenticator app; synthetic)');
  push('');
  push('| Key | E-mail | TOTP secret (Base32) | otpauth URI |');
  push('| --- | --- | --- | --- |');
  for (const def of INTERNAL_ACCOUNTS) {
    const acc = creds.internal?.[def.key] || {};
    const email = acc.email || state.accounts?.[def.key]?.email || '';
    const uri = acc.totpSecret ? otpauthUri({ secret: acc.totpSecret, account: email }) : '';
    push(`| ${def.key} | \`${email}\` | \`${acc.totpSecret || ''}\` | ${uri ? `\`${uri}\`` : ''} |`);
  }
  push('');
  push('Recovery codes (10, one-time; stored in `credentials-*.json`): `recoveryCodes` per account. Do not reuse a');
  push('recovery code; the server enforces one-time consumption.');
  push('');
  push('### 1.2 How 2FA sign-in and step-up work');
  push('');
  push('1. `GET /api/auth/csrf` → CSRF token/cookie.');
  push('2. `POST /api/auth/login {username,password}` → `mfa.state` is `enrollment_required` (fresh) or `verify_required`.');
  push('3. Fresh: `POST /api/auth/mfa/enroll/start` → `{secret, otpauthUri}`; compute a real 6-digit TOTP; `POST /api/auth/mfa/enroll/verify {code}`');
  push('   → full session + 10 one-time recovery codes.');
  push('4. Later: `POST /api/auth/mfa/verify {code}` (or `{recoveryCode}`) → full session.');
  push('5. High-risk actions need a **one-time step-up token**: `POST /api/auth/step-up {action, target, params, password, totpCode}`');
  push('   then send `X-Step-Up-Token` on the protected request. Tokens are bound to action+target+params+session and expire.');
  push('   TOTP codes are replay-protected per account (`last_used_step`): wait for the next 30s window between operations.');
  push('   The kit uses only this real flow — there is **no test bypass, fixed code or weakened MFA**.');
  push('');
  push('6. To sign in through the web UI (`' + (target.baseUrl || '') + '`), open the login page, enter the e-mail/password above,');
  push('   then enter the current TOTP code from your authenticator app. Customer usernames (e.g. `AK######A`) use the');
  push('   customer sign-in flow (no TOTP unless the customer enables it).');
  push('');
  push('## 2. Customer companies & accounts');
  push('');
  push('| Key | Company (code) | Status | Tier | Assigned sales | Account key | Username | Password | Buyer confirmation |');
  push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const [key, cust] of Object.entries(state.customers || {})) {
    const c = creds.customers || {};
    const accKeys = Object.keys(cust.accounts || {});
    if (!accKeys.length) {
      push(`| ${key} | ${cust.shortName} (${cust.code}) | ${cust.status} | ${cust.tierKey || '—'} | ${cust.assignedSalesKey || '—'} | — | — | — | onboarding profile (no account yet) |`);
      continue;
    }
    for (const [i, accKey] of accKeys.entries()) {
      const acc = cust.accounts[accKey];
      const secret = c[`${key}.${accKey}`] || {};
      const authorized = (cust.buyerAuthorized || []).includes(accKey) ? 'yes' : 'no';
      push(`| ${key} | ${cust.shortName} (${cust.code}) | ${cust.status} | ${cust.tierKey || '—'} | ${cust.assignedSalesKey || '—'} | ${accKey} | \`${acc.username}\` | \`${secret.password || ''}\` | ${authorized} |`);
    }
  }
  push('');
  push('- Customer accounts are first created with a one-time temporary password (must-change). The installer signs in');
  push('  once and replaces it with a random strong password from this file; the temporary password is deleted.');
  push('- Buyer confirmation ("确认账户"): only accounts with a buyer authorization may accept plans/confirm orders.');
  push('  `cust_a` has two authorised buyers (`a1`, `a2`) and one unauthorised account (`a3`) to exercise multi-buyer confirmation.');
  push('- `cust_d` is suspended (company + account): sign-in must be rejected. `cust_e` demonstrates onboarding: profile created');
  push('  by `sales_a`, account request A approved by `customer_approver` (real CUSTOMER_APPROVE step-up), request B rejected');
  push('  with a note, then resubmitted and approved.');
  push('');
  push('## 3. Synthetic catalogue (test brand only)');
  push('');
  push(`Brand \`${BRAND.id}\` — products and images carry the \`TK2-\` prefix, “AOKING TESTKIT” woven labels and a “TEST DATA” watermark.`);
  push('They are **not** part of the real `brand-aoking` catalogue; customers only see the brand granted to them.');
  push('');
  push(`- Products: ${PRODUCTS.length} · images: ${state.counts?.images ?? '—'} (≥6 angles per product + colour-front per extra colour) · SKUs: ${state.counts?.skus ?? '—'}`);
  push('- Angles per product: front, 45°, side, back, material detail, function detail; each extra colour has a colour-front view bound to its SKU.');
  push('- Coverage: published/unpublished, in stock / low stock / out of stock / frozen / open discrepancy, multi-warehouse,');
  push('  multi-colour, multi-price, floor prices, active promotions, expired promotion draft, scoped BELOW_FLOOR exception.');
  push('- Images are served from `GET /api/media/:id` (auth required) and are stored in the stack media volume.');
  push('');
  push('## 4. Seeded business scenarios (all synthetic; no real messages sent)');
  push('');
  push('See `test-kit/v2/lib/scenarios.mjs` and `docs/v1/TEST_KIT_V2.md` for the full graph. Summary:');
  push('- customer onboarding (approve / reject / resubmit), buyer confirmation authorisations, suspended customer;');
  push('- quote/order: cart → submit → sales plan → price approval → buyer acceptance → confirmation → reservations;');
  push('- pricing: tier 8%/15%, 15% duffel promotion, scoped floor exception (BELOW_FLOOR blocked vs allowed), expired promo;');
  push('- finance: receipts + allocations, approved fee, settlement, overpayment refund (admin approve + finance execute),');
  push('  receipt reversal (admin approve + finance execute), ledgers, tier promotion, bank accounts;');
  push('- fulfilment: PI document template/rule/generate/issue/publish, packing cartons, multi-warehouse dispatch,');
  push('  logistics, delivery confirmation, customer receipt confirmation;');
  push('- after-sales: case registration, liability confirmation, AFTER_SALES_RETURN correction (request → approve → execute)');
  push('  with real step-ups, case completion and stats;');
  push('- inventory: stock-count discrepancies, ACTIVE SKU freeze, freeze release, correction execution;');
  push('- notifications/audit/analytics: outbox worker run (in-app only), notifications queries, analytics overview, audit logs.');
  push('');
  push('## 5. Lifecycle commands (no secrets are printed)');
  push('');
  push('```sh');
  push('scripts/v1/testkit-stack.sh up');
  push('scripts/v1/testkit-stack.sh kit --preview');
  push('scripts/v1/testkit-stack.sh kit --install');
  push('scripts/v1/testkit-stack.sh kit --status');
  push('scripts/v1/testkit-stack.sh kit --verify');
  push('scripts/v1/testkit-stack.sh kit --uninstall');
  push('scripts/v1/testkit-stack.sh kit --retire');
  push('```');
  push('');
  push('`--uninstall` physically removes kit-owned rows only when the batch has **no** business transactions; otherwise it');
  push('refuses and instructs `--retire` (safe deactivation/archive: accounts disabled, products unpublished, promotions');
  push('disabled, floor exception revoked; orders/finance/audit evidence preserved). Tables, volumes and non-kit data are never deleted.');
  push('');
  return lines.join('\n') + '\n';
}
