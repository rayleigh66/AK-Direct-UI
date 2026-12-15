-- AOKING Direct V1.0 · 011_v1_commercial.sql
-- Scope: P09–P17 — 2FA / recovery codes / step-up, employee accounts and access
-- grants, customer account requests and sales-assignment history, order logical
-- delete/archive, SKU floor price + history + exceptions, customer tiers and
-- migration, promotions, the unified price engine snapshots, price-approval
-- extensions, in-app notification categories + transactional outbox, generic
-- action idempotency, and audit-log extensions.
--
-- Additive only. Migrations 001–010 are never edited. Idempotent on re-run.
-- Every new table/column is granted explicitly in provision-runtime-role.ts;
-- the canonical list is in docs/v1/V1_ARCHITECTURE.md ("运行时授权清单").
--
-- Key cross-domain facts:
--   * 012 `orders.financial_state`, `orders.risk_state`, 013 `inventory_state`,
--     `fulfillment_state` are separate dimensions; this file only adds
--     soft-delete/archive flags and pricing columns to `orders`.
--   * `domain_outbox` is the single V1 transactional outbox for finance,
--     fulfilment, after-sales, security and commercial events. Legacy
--     `order_notifications` is kept for 4B-05 compatibility and drained by the
--     same worker.
--   * `v1_action_idempotency` is the shared idempotency store for non-order
--     V1 actions (finance receipts/refunds/reversals, inventory corrections,
--     dispatches, imports, exports, admin actions). Order-scoped actions keep
--     using `order_action_idempotency` from 007.
--   * `SECURITY_ENCRYPTION_KEY` (32-byte base64 or 64 hex, injected explicitly,
--     fail-closed in production) encrypts TOTP secrets and, in 014, channel
--     credentials. Only ciphertext + key version are stored.

-- ===========================================================================
-- P09 · 2FA, recovery codes, step-up re-authentication
-- ===========================================================================

ALTER TABLE internal_users
  ADD COLUMN IF NOT EXISTS mfa_required boolean NOT NULL DEFAULT true;
ALTER TABLE internal_users
  ADD COLUMN IF NOT EXISTS created_by_user_id uuid REFERENCES internal_users(id);
ALTER TABLE internal_users
  ADD COLUMN IF NOT EXISTS updated_by_user_id uuid REFERENCES internal_users(id);
ALTER TABLE internal_users
  ADD COLUMN IF NOT EXISTS status_changed_at timestamptz;
ALTER TABLE internal_users
  ADD COLUMN IF NOT EXISTS status_changed_by_user_id uuid REFERENCES internal_users(id);
ALTER TABLE internal_users
  ADD COLUMN IF NOT EXISTS status_reason text CHECK (status_reason IS NULL OR length(status_reason) <= 500);

ALTER TABLE customer_users
  ADD COLUMN IF NOT EXISTS mfa_required boolean NOT NULL DEFAULT false;
ALTER TABLE customer_users
  ADD COLUMN IF NOT EXISTS created_by_user_id uuid REFERENCES internal_users(id);
ALTER TABLE customer_users
  ADD COLUMN IF NOT EXISTS status_changed_at timestamptz;
ALTER TABLE customer_users
  ADD COLUMN IF NOT EXISTS status_changed_by_user_id uuid REFERENCES internal_users(id);
ALTER TABLE customer_users
  ADD COLUMN IF NOT EXISTS status_reason text CHECK (status_reason IS NULL OR length(status_reason) <= 500);

ALTER TABLE customer_companies
  ADD COLUMN IF NOT EXISTS created_by_user_id uuid REFERENCES internal_users(id);
ALTER TABLE customer_companies
  ADD COLUMN IF NOT EXISTS updated_by_user_id uuid REFERENCES internal_users(id);
ALTER TABLE customer_companies
  ADD COLUMN IF NOT EXISTS status_changed_at timestamptz;
ALTER TABLE customer_companies
  ADD COLUMN IF NOT EXISTS status_changed_by_user_id uuid REFERENCES internal_users(id);
ALTER TABLE customer_companies
  ADD COLUMN IF NOT EXISTS status_reason text CHECK (status_reason IS NULL OR length(status_reason) <= 500);

-- Session authentication level. `mfa_pending = true` marks a password-only
-- session that may only call the MFA enrollment/verification and logout
-- endpoints; business routes must fail closed. Existing 4B sessions keep
-- mfa_pending = false; V1 middleware additionally requires internal users to
-- have a verified MFA enrollment/verification.
ALTER TABLE auth_sessions
  ADD COLUMN IF NOT EXISTS mfa_verified_at timestamptz;
ALTER TABLE auth_sessions
  ADD COLUMN IF NOT EXISTS mfa_pending boolean NOT NULL DEFAULT false;
ALTER TABLE auth_sessions
  ADD COLUMN IF NOT EXISTS revoked_reason text CHECK (revoked_reason IS NULL OR length(revoked_reason) <= 200);

ALTER TABLE internal_user_roles
  ADD COLUMN IF NOT EXISTS granted_by_user_id uuid REFERENCES internal_users(id);
ALTER TABLE internal_user_roles
  ADD COLUMN IF NOT EXISTS granted_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE IF NOT EXISTS mfa_enrollments (
  id uuid PRIMARY KEY,
  user_type text NOT NULL CHECK (user_type IN ('internal', 'customer')),
  internal_user_id uuid REFERENCES internal_users(id),
  customer_user_id uuid REFERENCES customer_users(id),
  method text NOT NULL DEFAULT 'TOTP' CHECK (method IN ('TOTP')),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACTIVE', 'REVOKED')),
  -- AES-256-GCM ciphertext (nonce + tag + ciphertext, base64) under
  -- SECURITY_ENCRYPTION_KEY; never plaintext, never logged or returned.
  secret_ciphertext text NOT NULL,
  secret_key_version integer NOT NULL DEFAULT 1 CHECK (secret_key_version > 0),
  -- Last accepted TOTP time-step; verification updates it with a strict
  -- `last_used_step < new_step` predicate so a code cannot be replayed.
  last_used_step bigint CHECK (last_used_step IS NULL OR last_used_step >= 0),
  verified_at timestamptz,
  revoked_at timestamptz,
  revoked_by_user_id uuid REFERENCES internal_users(id),
  revoke_reason text CHECK (revoke_reason IS NULL OR length(revoke_reason) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (user_type = 'internal' AND internal_user_id IS NOT NULL AND customer_user_id IS NULL)
    OR (user_type = 'customer' AND customer_user_id IS NOT NULL AND internal_user_id IS NULL)
  ),
  CHECK (status <> 'ACTIVE' OR verified_at IS NOT NULL),
  CHECK (status <> 'REVOKED' OR revoked_at IS NOT NULL),
  CHECK (status = 'REVOKED' OR revoked_at IS NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS mfa_enrollments_internal_one_open
  ON mfa_enrollments(internal_user_id)
  WHERE internal_user_id IS NOT NULL AND status IN ('PENDING', 'ACTIVE');
CREATE UNIQUE INDEX IF NOT EXISTS mfa_enrollments_customer_one_open
  ON mfa_enrollments(customer_user_id)
  WHERE customer_user_id IS NOT NULL AND status IN ('PENDING', 'ACTIVE');
CREATE INDEX IF NOT EXISTS mfa_enrollments_internal_idx
  ON mfa_enrollments(internal_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS mfa_recovery_codes (
  id uuid PRIMARY KEY,
  user_type text NOT NULL CHECK (user_type IN ('internal', 'customer')),
  internal_user_id uuid REFERENCES internal_users(id),
  customer_user_id uuid REFERENCES customer_users(id),
  batch_id uuid NOT NULL,
  -- Hash of a high-entropy one-time code (HMAC-SHA256 with the server key /
  -- SHA-256 of a >= 128-bit code). Consumed atomically:
  -- UPDATE ... SET used_at = now() WHERE code_hash = $1 AND used_at IS NULL
  --   AND revoked_at IS NULL RETURNING id.
  code_hash text NOT NULL UNIQUE CHECK (code_hash ~ '^[a-f0-9]{64}$'),
  used_at timestamptz,
  used_ip_hash text,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (user_type = 'internal' AND internal_user_id IS NOT NULL AND customer_user_id IS NULL)
    OR (user_type = 'customer' AND customer_user_id IS NOT NULL AND internal_user_id IS NULL)
  ),
  CHECK (used_at IS NULL OR revoked_at IS NULL)
);
CREATE INDEX IF NOT EXISTS mfa_recovery_codes_internal_idx
  ON mfa_recovery_codes(internal_user_id, used_at);
CREATE INDEX IF NOT EXISTS mfa_recovery_codes_customer_idx
  ON mfa_recovery_codes(customer_user_id, used_at);
CREATE INDEX IF NOT EXISTS mfa_recovery_codes_batch_idx
  ON mfa_recovery_codes(batch_id);

-- High-risk operations (R08-Q04): refund approval, settlement reversal,
-- floor-price change, permission/role change, logical delete/archive,
-- webhook/alert test, restore/maintenance approval, privileged direct delete.
-- A step-up challenge is bound to the session, actor, purpose and a canonical
-- digest of the target+params; it is short-lived and consumed exactly once in
-- the same transaction as the high-risk change (SELECT ... FOR UPDATE, then
-- status = 'CONSUMED'), so replay/other-account/other-action reuse fails.
CREATE TABLE IF NOT EXISTS step_up_challenges (
  id uuid PRIMARY KEY,
  auth_session_id uuid NOT NULL REFERENCES auth_sessions(id) ON DELETE CASCADE,
  internal_user_id uuid NOT NULL REFERENCES internal_users(id),
  purpose text NOT NULL CHECK (length(purpose) BETWEEN 1 AND 64),
  action_digest text NOT NULL CHECK (action_digest ~ '^[a-f0-9]{64}$'),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CONSUMED', 'EXPIRED')),
  verified_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  consumed_action text CHECK (consumed_action IS NULL OR length(consumed_action) <= 80),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > verified_at),
  CHECK (status <> 'CONSUMED' OR consumed_at IS NOT NULL),
  CHECK (status = 'CONSUMED' OR consumed_at IS NULL)
);
CREATE INDEX IF NOT EXISTS step_up_challenges_actor_idx
  ON step_up_challenges(internal_user_id, status, expires_at);
CREATE INDEX IF NOT EXISTS step_up_challenges_session_idx
  ON step_up_challenges(auth_session_id);

-- Append-only grant/revoke history. A grant/revoke of a role or permission is
-- high risk: it needs `rbac.manage` + step-up, revokes the affected user's
-- sessions, and notifies the affected user and admin.
CREATE TABLE IF NOT EXISTS access_change_history (
  id uuid PRIMARY KEY,
  subject_type text NOT NULL CHECK (subject_type IN ('INTERNAL_USER', 'ROLE')),
  subject_id text NOT NULL,
  change_type text NOT NULL CHECK (change_type IN (
    'ROLE_GRANT', 'ROLE_REVOKE', 'PERMISSION_GRANT', 'PERMISSION_REVOKE',
    'ROLE_PERMISSION_GRANT', 'ROLE_PERMISSION_REVOKE'
  )),
  target_id text NOT NULL,
  reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 1000),
  actor_user_id uuid NOT NULL REFERENCES internal_users(id),
  actor_label text NOT NULL,
  step_up_challenge_id uuid NOT NULL REFERENCES step_up_challenges(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS access_change_history_subject_idx
  ON access_change_history(subject_type, subject_id, created_at DESC);
CREATE INDEX IF NOT EXISTS access_change_history_actor_idx
  ON access_change_history(actor_user_id, created_at DESC);

-- ===========================================================================
-- P10 · Employee accounts, customer account requests, ownership history
-- ===========================================================================
-- Customer profile (customer_companies) and login accounts (customer_users)
-- stay independent. A salesperson creates/updates a profile for a current or
-- new customer, submits an account-opening request, a manager/admin approves
-- and receives a one-time temporary password (never stored), the customer
-- signs in with the first-login reminder (skippable, P02.1) and MFA rules.

CREATE TABLE IF NOT EXISTS customer_account_requests (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES customer_companies(id),
  account_letter char(1) NOT NULL CHECK (account_letter ~ '^[A-Z]$'),
  contact_name text CHECK (contact_name IS NULL OR length(contact_name) <= 120),
  contact_email text CHECK (contact_email IS NULL OR length(contact_email) <= 320),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 1000),
  status text NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  requested_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  requested_by_label text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  resubmitted_from_request_id uuid REFERENCES customer_account_requests(id),
  decided_by_user_id uuid REFERENCES internal_users(id),
  decided_by_label text,
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) <= 1000),
  resulting_customer_user_id uuid REFERENCES customer_users(id),
  -- Time at which the one-time temporary password was generated and shown to
  -- the approver for secure delivery. The plaintext is never persisted.
  credential_issued_at timestamptz,
  credential_delivery_note text CHECK (credential_delivery_note IS NULL OR length(credential_delivery_note) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'PENDING' OR (decided_at IS NULL AND decided_by_user_id IS NULL)),
  CHECK (status NOT IN ('APPROVED', 'REJECTED') OR (decided_by_user_id IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (status <> 'APPROVED' OR (resulting_customer_user_id IS NOT NULL AND credential_issued_at IS NOT NULL)),
  CHECK (status <> 'REJECTED' OR decision_note IS NOT NULL)
);
-- One open request per company+account letter; rejected requests may be
-- resubmitted as a new row linked via resubmitted_from_request_id.
CREATE UNIQUE INDEX IF NOT EXISTS customer_account_requests_one_pending
  ON customer_account_requests(company_id, account_letter)
  WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS customer_account_requests_company_idx
  ON customer_account_requests(company_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS customer_account_requests_queue_idx
  ON customer_account_requests(status, requested_at);

ALTER TABLE customer_users
  ADD COLUMN IF NOT EXISTS account_request_id uuid REFERENCES customer_account_requests(id);
ALTER TABLE customer_users
  ADD COLUMN IF NOT EXISTS is_primary_contact boolean NOT NULL DEFAULT false;

-- Current owner lives on customer_companies.assigned_sales_user_id; orders
-- keep the submission-time snapshot. Every reassignment writes a history row
-- in the same transaction, cancels stale pending sales notifications and
-- revokes nothing about historical performance attribution.
CREATE TABLE IF NOT EXISTS sales_assignment_history (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES customer_companies(id),
  previous_sales_user_id uuid REFERENCES internal_users(id),
  new_sales_user_id uuid REFERENCES internal_users(id),
  changed_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  changed_by_label text NOT NULL,
  reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (previous_sales_user_id IS DISTINCT FROM new_sales_user_id)
);
CREATE INDEX IF NOT EXISTS sales_assignment_history_company_idx
  ON sales_assignment_history(company_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sales_assignment_history_sales_idx
  ON sales_assignment_history(new_sales_user_id, created_at DESC);

-- ===========================================================================
-- P11 · Order logical delete / archive
-- ===========================================================================
-- Logical delete only removes an order from normal lists; order number,
-- lines, snapshots, reservations, finance, approvals, performance and logs
-- are preserved. DELETE is only permitted for a CANCELLED order with no
-- retained customer funds, no active settlement, no dispatch facts and a
-- released/absent reservation. Any dispatched order can only be ARCHIVED.
-- Admin may execute directly (no ordinary approval) but still needs step-up,
-- a reason, audit and notifications; manager approval also requires step-up.
-- Requesters can never approve their own request unless admin direct-executes
-- (`privileged_direct = true`).

CREATE TABLE IF NOT EXISTS order_delete_requests (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  company_id uuid NOT NULL REFERENCES customer_companies(id),
  request_kind text NOT NULL CHECK (request_kind IN ('DELETE', 'ARCHIVE')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
  order_status_snapshot text NOT NULL REFERENCES order_statuses(id),
  status text NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'EXECUTED')),
  requested_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  requested_by_label text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by_user_id uuid REFERENCES internal_users(id),
  decided_by_label text,
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) <= 1000),
  executed_by_user_id uuid REFERENCES internal_users(id),
  executed_by_label text,
  executed_at timestamptz,
  step_up_challenge_id uuid REFERENCES step_up_challenges(id),
  privileged_direct boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'PENDING' OR (decided_at IS NULL AND decided_by_user_id IS NULL AND executed_at IS NULL AND executed_by_user_id IS NULL AND step_up_challenge_id IS NULL)),
  CHECK (status NOT IN ('APPROVED', 'EXECUTED') OR (decided_by_user_id IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (status NOT IN ('APPROVED', 'EXECUTED') OR step_up_challenge_id IS NOT NULL),
  CHECK (status <> 'EXECUTED' OR (executed_by_user_id IS NOT NULL AND executed_at IS NOT NULL)),
  CHECK (status NOT IN ('APPROVED', 'EXECUTED') OR privileged_direct OR decided_by_user_id <> requested_by_user_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS order_delete_requests_one_open
  ON order_delete_requests(order_id)
  WHERE status IN ('PENDING', 'APPROVED');
CREATE INDEX IF NOT EXISTS order_delete_requests_order_idx
  ON order_delete_requests(order_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS order_delete_requests_queue_idx
  ON order_delete_requests(status, requested_at);

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS soft_deleted_at timestamptz;
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS soft_deleted_by_user_id uuid REFERENCES internal_users(id);
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS soft_delete_reason text CHECK (soft_delete_reason IS NULL OR length(soft_delete_reason) <= 1000);
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS soft_delete_request_id uuid REFERENCES order_delete_requests(id);
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS archived_by_user_id uuid REFERENCES internal_users(id);
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS archive_reason text CHECK (archive_reason IS NULL OR length(archive_reason) <= 1000);

CREATE INDEX IF NOT EXISTS orders_active_list_idx
  ON orders(company_id, submitted_at DESC)
  WHERE soft_deleted_at IS NULL AND archived_at IS NULL;
CREATE INDEX IF NOT EXISTS orders_soft_deleted_idx
  ON orders(soft_deleted_at DESC)
  WHERE soft_deleted_at IS NOT NULL;

-- Extend the event vocabulary for logical delete/archive (SHIPPED/DELIVERED/
-- COMPLETED are added in 013). `to_status` repeats the unchanged main status.
ALTER TABLE order_status_history
  DROP CONSTRAINT IF EXISTS order_status_history_event_type_check;
ALTER TABLE order_status_history
  ADD CONSTRAINT order_status_history_event_type_check
  CHECK (event_type IN (
    'SUBMITTED', 'LINES_MODIFIED', 'CANCELLED', 'ADMIN_CANCELLED',
    'PLAN_SUBMITTED', 'PLAN_ACCEPTED', 'PLAN_REJECTED',
    'PRICE_APPROVED', 'PRICE_REJECTED', 'CONFIRMED',
    'RESERVATION_EXPIRED', 'RESERVATION_EXTENDED', 'RESERVATION_RELEASED',
    'SOFT_DELETED', 'ARCHIVED'
  ));

-- ===========================================================================
-- P11/P15 · Order pricing mode / price-source vocabulary extension
-- ===========================================================================
-- 4B-05 orders keep `base_reference` / `base_price`. V1 engine orders use
-- `v1_engine`; the winning mechanism is recorded per item/plan/final line.

ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_pricing_mode_check;
ALTER TABLE orders
  ADD CONSTRAINT orders_pricing_mode_check
  CHECK (pricing_mode IN ('base_reference', 'v1_engine'));

ALTER TABLE order_items DROP CONSTRAINT IF EXISTS order_items_price_source_check;
ALTER TABLE order_items
  ADD CONSTRAINT order_items_price_source_check
  CHECK (price_source IN ('base_price', 'tier_discount', 'promotion', 'tier_promotion', 'manual_override'));

-- ===========================================================================
-- P12–P14 · Commercial configuration: floor price, tiers, promotions
-- ===========================================================================
-- Customer tiers: threshold is the rolling effective purchase amount; discount
-- is in basis points (0..10000). The legacy summary's 50% cap and stacking
-- limits are LEGACY-VERIFY and are enforced as CONFIGURABLE policy through
-- 014 `threshold_settings` (`PRICING/tier_max_discount_bp`,
-- `PRICING/promotion_max_discount_bp`, `PRICING/tier_*`, `PRICING/rounding_mode`)
-- rather than hard constraints here. Deactivating a tier requires a
-- replacement tier; affected customers are migrated in the same transaction
-- and every move is recorded in customer_tier_history + tier_migration_batches.

CREATE TABLE IF NOT EXISTS customer_tiers (
  id uuid PRIMARY KEY,
  code text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9][a-z0-9_-]{1,39}$'),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  name_en text NOT NULL CHECK (length(btrim(name_en)) BETWEEN 1 AND 80),
  discount_bp integer NOT NULL CHECK (discount_bp >= 0 AND discount_bp <= 10000),
  min_purchase_cents bigint NOT NULL CHECK (min_purchase_cents >= 0 AND min_purchase_cents <= 9000000000000),
  active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  replaced_by_tier_id uuid REFERENCES customer_tiers(id),
  disabled_at timestamptz,
  disabled_by_user_id uuid REFERENCES internal_users(id),
  created_by_user_id uuid REFERENCES internal_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (replaced_by_tier_id IS NULL OR replaced_by_tier_id <> id),
  CHECK (active OR replaced_by_tier_id IS NOT NULL),
  CHECK (active OR disabled_at IS NOT NULL),
  CHECK (active = (disabled_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS customer_tiers_active_threshold
  ON customer_tiers(min_purchase_cents)
  WHERE active;

CREATE TABLE IF NOT EXISTS tier_migration_batches (
  id uuid PRIMARY KEY,
  from_tier_id uuid NOT NULL REFERENCES customer_tiers(id),
  to_tier_id uuid NOT NULL REFERENCES customer_tiers(id),
  affected_company_count integer NOT NULL CHECK (affected_company_count >= 0),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
  performed_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  performed_by_label text NOT NULL,
  performed_at timestamptz NOT NULL DEFAULT now(),
  CHECK (from_tier_id <> to_tier_id)
);
CREATE INDEX IF NOT EXISTS tier_migration_batches_from_idx
  ON tier_migration_batches(from_tier_id, performed_at DESC);

CREATE TABLE IF NOT EXISTS customer_tier_history (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES customer_companies(id),
  previous_tier_id uuid REFERENCES customer_tiers(id),
  new_tier_id uuid NOT NULL REFERENCES customer_tiers(id),
  change_reason text NOT NULL CHECK (change_reason IN (
    'INITIAL', 'PURCHASE_PROMOTION', 'NO_PURCHASE_DOWNGRADE',
    'TIER_DISABLED_MIGRATION', 'REFUND_RECALC', 'ADMIN_CORRECTION'
  )),
  purchase_amount_snapshot_cents bigint CHECK (purchase_amount_snapshot_cents IS NULL OR purchase_amount_snapshot_cents >= 0),
  window_start date,
  window_end date,
  refund_deduction_cents bigint CHECK (refund_deduction_cents IS NULL OR refund_deduction_cents >= 0),
  note text CHECK (note IS NULL OR length(note) <= 1000),
  changed_by_user_id uuid REFERENCES internal_users(id),
  changed_by_label text,
  migration_batch_id uuid REFERENCES tier_migration_batches(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (previous_tier_id IS NULL OR previous_tier_id <> new_tier_id),
  CHECK (window_start IS NULL OR window_end IS NULL OR window_end >= window_start)
);
CREATE INDEX IF NOT EXISTS customer_tier_history_company_idx
  ON customer_tier_history(company_id, created_at DESC);

ALTER TABLE customer_companies
  ADD COLUMN IF NOT EXISTS tier_id uuid REFERENCES customer_tiers(id);
ALTER TABLE customer_companies
  ADD COLUMN IF NOT EXISTS tier_assigned_at timestamptz;
ALTER TABLE customer_companies
  ADD COLUMN IF NOT EXISTS tier_achieved_at timestamptz;

-- SKU floor price (minimum transactable unit price). NULL = no floor.
-- Editing the floor requires `pricing.floor.write`, step-up, a history row,
-- audit, and a mandatory admin notification; it never rewrites historical
-- deals or pending approvals. `pricing.exception.approve` (admin only) may
-- grant limited, time-boxed exceptions per SKU (+ optional company).
ALTER TABLE product_skus
  ADD COLUMN IF NOT EXISTS floor_price_cents integer
  CHECK (floor_price_cents IS NULL OR (floor_price_cents > 0 AND floor_price_cents <= 100000000));

CREATE TABLE IF NOT EXISTS sku_price_history (
  id uuid PRIMARY KEY,
  sku_id uuid NOT NULL REFERENCES product_skus(id),
  old_base_price_cents integer,
  new_base_price_cents integer NOT NULL,
  change_source text NOT NULL CHECK (change_source IN ('MANUAL', 'IMPORT')),
  import_batch_id uuid REFERENCES product_import_batches(id),
  reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 500),
  changed_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  changed_by_label text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (old_base_price_cents IS NULL OR (old_base_price_cents > 0 AND old_base_price_cents <= 100000000)),
  CHECK (new_base_price_cents > 0 AND new_base_price_cents <= 100000000),
  CHECK (old_base_price_cents IS DISTINCT FROM new_base_price_cents)
);
CREATE INDEX IF NOT EXISTS sku_price_history_sku_idx
  ON sku_price_history(sku_id, created_at DESC);

CREATE TABLE IF NOT EXISTS sku_floor_price_history (
  id uuid PRIMARY KEY,
  sku_id uuid NOT NULL REFERENCES product_skus(id),
  old_floor_price_cents integer,
  new_floor_price_cents integer,
  change_source text NOT NULL CHECK (change_source IN ('MANUAL', 'ADMIN_CORRECTION')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
  changed_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  changed_by_label text NOT NULL,
  step_up_challenge_id uuid NOT NULL REFERENCES step_up_challenges(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (old_floor_price_cents IS NULL OR (old_floor_price_cents > 0 AND old_floor_price_cents <= 100000000)),
  CHECK (new_floor_price_cents IS NULL OR (new_floor_price_cents > 0 AND new_floor_price_cents <= 100000000)),
  CHECK (old_floor_price_cents IS DISTINCT FROM new_floor_price_cents)
);
CREATE INDEX IF NOT EXISTS sku_floor_price_history_sku_idx
  ON sku_floor_price_history(sku_id, created_at DESC);

CREATE TABLE IF NOT EXISTS floor_price_exceptions (
  id uuid PRIMARY KEY,
  sku_id uuid NOT NULL REFERENCES product_skus(id),
  -- NULL = any company; otherwise the exception applies only to that company.
  company_id uuid REFERENCES customer_companies(id),
  -- Optional policy binding (R09-Q05 "绑定 SKU/策略"): NULL = any tier /
  -- promotion; when set, the exception only relaxes that strategy's result.
  tier_id uuid REFERENCES customer_tiers(id),
  -- FK to promotions(id) is added right after the promotions table is created
  -- in this same migration (forward reference would fail on a fresh database).
  promotion_id uuid,
  -- The floor is relaxed to this minimum unit price for the window. It must
  -- be positive and lower than the SKU floor at creation time. The engine
  -- accepts any effective unit price >= allowed_min_unit_price_cents.
  allowed_min_unit_price_cents integer NOT NULL CHECK (allowed_min_unit_price_cents > 0 AND allowed_min_unit_price_cents <= 100000000),
  valid_from timestamptz NOT NULL,
  valid_until timestamptz NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVOKED')),
  created_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  created_by_label text NOT NULL,
  step_up_challenge_id uuid NOT NULL REFERENCES step_up_challenges(id),
  revoked_by_user_id uuid REFERENCES internal_users(id),
  revoked_by_label text,
  revoked_at timestamptz,
  revoke_reason text CHECK (revoke_reason IS NULL OR length(revoke_reason) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_until > valid_from),
  CHECK (status <> 'REVOKED' OR (revoked_at IS NOT NULL AND revoked_by_user_id IS NOT NULL)),
  CHECK (status <> 'ACTIVE' OR (revoked_at IS NULL AND revoked_by_user_id IS NULL))
);
CREATE INDEX IF NOT EXISTS floor_price_exceptions_sku_idx
  ON floor_price_exceptions(sku_id, status, valid_from, valid_until);
CREATE INDEX IF NOT EXISTS floor_price_exceptions_company_idx
  ON floor_price_exceptions(company_id) WHERE company_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS pricing_policy_versions (
  id uuid PRIMARY KEY,
  policy_type text NOT NULL CHECK (policy_type IN (
    'BASE_PRICE', 'FLOOR_PRICE', 'TIER', 'PROMOTION', 'FLOOR_EXCEPTION', 'ENGINE_CONFIG'
  )),
  policy_id text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  effective_from timestamptz NOT NULL DEFAULT now(),
  snapshot jsonb NOT NULL,
  reason text CHECK (reason IS NULL OR length(reason) <= 1000),
  created_by_user_id uuid REFERENCES internal_users(id),
  created_by_label text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (policy_type, policy_id, version)
);
CREATE INDEX IF NOT EXISTS pricing_policy_versions_lookup_idx
  ON pricing_policy_versions(policy_type, policy_id, version DESC);

-- Promotions: FIXED_UNIT_PRICE or PERCENTAGE, normalized to a unit price by the
-- engine. Scope is explicit SKUs; windows are timezone-labelled and stored as
-- UTC instants; overlapping windows for the same SKU are rejected inside the
-- configuration transaction (serialized by locking the affected SKUs), and
-- default stacking with tier is OFF (`tier_stackable = false`). Promotion
-- expiry never rewrites a submitted reference price or a pending approval.
CREATE TABLE IF NOT EXISTS promotions (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 1000),
  discount_type text NOT NULL CHECK (discount_type IN ('FIXED_UNIT_PRICE', 'PERCENTAGE')),
  fixed_unit_price_cents integer CHECK (fixed_unit_price_cents IS NULL OR (fixed_unit_price_cents > 0 AND fixed_unit_price_cents <= 100000000)),
  discount_bp integer CHECK (discount_bp IS NULL OR (discount_bp > 0 AND discount_bp <= 10000)),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  timezone text NOT NULL DEFAULT 'UTC' CHECK (length(timezone) BETWEEN 1 AND 64),
  tier_stackable boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'ACTIVE', 'DISABLED')),
  disabled_at timestamptz,
  disabled_by_user_id uuid REFERENCES internal_users(id),
  created_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  created_by_label text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  CHECK (
    (discount_type = 'FIXED_UNIT_PRICE' AND fixed_unit_price_cents IS NOT NULL AND discount_bp IS NULL)
    OR (discount_type = 'PERCENTAGE' AND discount_bp IS NOT NULL AND fixed_unit_price_cents IS NULL)
  ),
  CHECK (status <> 'DISABLED' OR disabled_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS promotions_window_idx
  ON promotions(status, starts_at, ends_at);

CREATE TABLE IF NOT EXISTS promotion_skus (
  promotion_id uuid NOT NULL REFERENCES promotions(id),
  sku_id uuid NOT NULL REFERENCES product_skus(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (promotion_id, sku_id)
);
CREATE INDEX IF NOT EXISTS promotion_skus_sku_idx ON promotion_skus(sku_id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'floor_price_exceptions_promotion_fk'
       AND conrelid = 'floor_price_exceptions'::regclass
  ) THEN
    ALTER TABLE floor_price_exceptions
      ADD CONSTRAINT floor_price_exceptions_promotion_fk
      FOREIGN KEY (promotion_id) REFERENCES promotions(id);
  END IF;
END $$;

-- ===========================================================================
-- P12/P15 · Price-engine snapshots and approval extensions
-- ===========================================================================
-- The engine is deterministic and integer-cents only (see V1_ARCHITECTURE.md
-- §7): base -> tier discount -> promotion (non-stacked unless the promotion is
-- `tier_stackable` and policy allows) -> floor check / valid exception ->
-- manual override -> approval. Rounding is HALF_UP on non-negative integer
-- rationals at each step; policy thresholds are versioned. Every plan built by
-- the engine stores an immutable snapshot (inputs + per-line breakdown +
-- fingerprint) so later policy changes cannot rewrite historical quotes. The
-- existing 4B-05 `order_plan_lines.price_changed` / `order_plans.price_fingerprint`
-- / `order_price_approvals` binding remain authoritative for approvals.

CREATE TABLE IF NOT EXISTS order_pricing_snapshots (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  plan_id uuid REFERENCES order_plans(id),
  plan_version integer NOT NULL CHECK (plan_version > 0),
  company_id uuid NOT NULL REFERENCES customer_companies(id),
  pricing_mode text NOT NULL DEFAULT 'v1_engine' CHECK (pricing_mode IN ('v1_engine', 'base_reference')),
  engine_version text NOT NULL DEFAULT 'v1' CHECK (length(engine_version) BETWEEN 1 AND 32),
  rounding_mode text NOT NULL DEFAULT 'HALF_UP' CHECK (rounding_mode IN ('HALF_UP')),
  tier_id uuid REFERENCES customer_tiers(id),
  tier_discount_bp integer CHECK (tier_discount_bp IS NULL OR (tier_discount_bp >= 0 AND tier_discount_bp <= 10000)),
  promotion_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  exception_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  below_floor boolean NOT NULL DEFAULT false,
  -- Full immutable engine input snapshot: base prices, tier, active
  -- promotions, floor values, valid exceptions, policy versions, round mode.
  input_snapshot jsonb NOT NULL,
  computed_total_cents bigint NOT NULL CHECK (computed_total_cents > 0 AND computed_total_cents <= 9000000000000),
  price_fingerprint text NOT NULL CHECK (price_fingerprint ~ '^[a-f0-9]{64}$'),
  created_by_user_id uuid REFERENCES internal_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, plan_version)
);
CREATE INDEX IF NOT EXISTS order_pricing_snapshots_order_idx
  ON order_pricing_snapshots(order_id, plan_version DESC);
CREATE UNIQUE INDEX IF NOT EXISTS order_pricing_snapshots_plan_idx
  ON order_pricing_snapshots(plan_id) WHERE plan_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS order_pricing_snapshot_lines (
  id uuid PRIMARY KEY,
  snapshot_id uuid NOT NULL REFERENCES order_pricing_snapshots(id),
  line_number integer NOT NULL CHECK (line_number > 0),
  order_item_id uuid REFERENCES order_items(id),
  sku_id uuid NOT NULL REFERENCES product_skus(id),
  quantity integer NOT NULL CHECK (quantity >= 10 AND quantity <= 1000000),
  base_unit_price_cents integer NOT NULL CHECK (base_unit_price_cents > 0 AND base_unit_price_cents <= 100000000),
  tier_discount_bp integer CHECK (tier_discount_bp IS NULL OR (tier_discount_bp >= 0 AND tier_discount_bp <= 10000)),
  tier_unit_price_cents integer CHECK (tier_unit_price_cents IS NULL OR (tier_unit_price_cents > 0 AND tier_unit_price_cents <= 100000000)),
  promotion_id uuid REFERENCES promotions(id),
  promotion_unit_price_cents integer CHECK (promotion_unit_price_cents IS NULL OR (promotion_unit_price_cents > 0 AND promotion_unit_price_cents <= 100000000)),
  effective_unit_price_cents integer NOT NULL CHECK (effective_unit_price_cents > 0 AND effective_unit_price_cents <= 100000000),
  floor_price_cents integer CHECK (floor_price_cents IS NULL OR (floor_price_cents > 0 AND floor_price_cents <= 100000000)),
  below_floor boolean NOT NULL DEFAULT false,
  floor_exception_id uuid REFERENCES floor_price_exceptions(id),
  price_source text NOT NULL CHECK (price_source IN ('base_price', 'tier_discount', 'promotion', 'tier_promotion', 'manual_override')),
  manual_override boolean NOT NULL DEFAULT false,
  line_total_cents bigint NOT NULL CHECK (line_total_cents > 0 AND line_total_cents <= 9000000000000),
  breakdown jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (snapshot_id, line_number),
  UNIQUE (snapshot_id, sku_id),
  CHECK (line_total_cents = effective_unit_price_cents::bigint * quantity),
  CHECK (
    (floor_price_cents IS NULL AND below_floor = false)
    OR (floor_price_cents IS NOT NULL AND below_floor = (effective_unit_price_cents < floor_price_cents))
  ),
  CHECK (manual_override = (price_source = 'manual_override'))
);
CREATE INDEX IF NOT EXISTS order_pricing_snapshot_lines_snapshot_idx
  ON order_pricing_snapshot_lines(snapshot_id, line_number);

ALTER TABLE order_plans
  ADD COLUMN IF NOT EXISTS pricing_mode text NOT NULL DEFAULT 'base_reference'
  CHECK (pricing_mode IN ('base_reference', 'v1_engine'));
ALTER TABLE order_plans
  ADD COLUMN IF NOT EXISTS pricing_snapshot_id uuid REFERENCES order_pricing_snapshots(id);
ALTER TABLE order_plans
  ADD COLUMN IF NOT EXISTS below_floor boolean NOT NULL DEFAULT false;

ALTER TABLE order_plan_lines
  ADD COLUMN IF NOT EXISTS base_unit_price_cents integer
  CHECK (base_unit_price_cents IS NULL OR (base_unit_price_cents > 0 AND base_unit_price_cents <= 100000000));
ALTER TABLE order_plan_lines
  ADD COLUMN IF NOT EXISTS price_source text
  CHECK (price_source IS NULL OR price_source IN ('base_price', 'tier_discount', 'promotion', 'tier_promotion', 'manual_override'));
ALTER TABLE order_plan_lines
  ADD COLUMN IF NOT EXISTS promotion_id uuid REFERENCES promotions(id);
ALTER TABLE order_plan_lines
  ADD COLUMN IF NOT EXISTS floor_price_cents integer
  CHECK (floor_price_cents IS NULL OR (floor_price_cents > 0 AND floor_price_cents <= 100000000));
ALTER TABLE order_plan_lines
  ADD COLUMN IF NOT EXISTS below_floor boolean NOT NULL DEFAULT false;
ALTER TABLE order_plan_lines
  ADD COLUMN IF NOT EXISTS floor_exception_id uuid REFERENCES floor_price_exceptions(id);
ALTER TABLE order_plan_lines
  ADD COLUMN IF NOT EXISTS pricing_breakdown jsonb NOT NULL DEFAULT '{}'::jsonb;

-- Approval kind: PRICE_CHANGE is decided with `orders.approve_price` (manager or
-- admin); BELOW_FLOOR is decided ONLY with `pricing.exception.approve` (admin)
-- and is bound to the same fingerprint/epoch. Legacy rows default to
-- PRICE_CHANGE. `below_floor_sku_ids` lists every SKU violating the floor at
-- request time; `floor_snapshot` preserves the floor/exception view used.
ALTER TABLE order_price_approvals
  ADD COLUMN IF NOT EXISTS approval_kind text NOT NULL DEFAULT 'PRICE_CHANGE'
  CHECK (approval_kind IN ('PRICE_CHANGE', 'BELOW_FLOOR'));
ALTER TABLE order_price_approvals
  ADD COLUMN IF NOT EXISTS below_floor_sku_ids uuid[] NOT NULL DEFAULT '{}'::uuid[];
ALTER TABLE order_price_approvals
  ADD COLUMN IF NOT EXISTS pricing_snapshot_id uuid REFERENCES order_pricing_snapshots(id);
ALTER TABLE order_price_approvals
  ADD COLUMN IF NOT EXISTS floor_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE order_final_lines
  ADD COLUMN IF NOT EXISTS base_unit_price_cents integer
  CHECK (base_unit_price_cents IS NULL OR (base_unit_price_cents > 0 AND base_unit_price_cents <= 100000000));
ALTER TABLE order_final_lines
  ADD COLUMN IF NOT EXISTS price_source text
  CHECK (price_source IS NULL OR price_source IN ('base_price', 'tier_discount', 'promotion', 'tier_promotion', 'manual_override'));
ALTER TABLE order_final_lines
  ADD COLUMN IF NOT EXISTS pricing_breakdown jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE order_confirmations
  ADD COLUMN IF NOT EXISTS pricing_snapshot_id uuid REFERENCES order_pricing_snapshots(id);
ALTER TABLE order_confirmations
  ADD COLUMN IF NOT EXISTS below_floor boolean NOT NULL DEFAULT false;

-- ===========================================================================
-- P16 · In-app notifications + transactional outbox (V1)
-- ===========================================================================
-- Business transactions write domain_outbox rows atomically; a separate
-- worker resolves recipients against CURRENT state at delivery time, creates
-- in-app `notifications` rows, and records one `notification_deliveries` row
-- per external channel attempt (014). Mandatory events (settlement, logical
-- delete, permission change, floor-price change, inventory correction, security)
-- cannot be switched off by user preferences. Dedupe formula (application):
--   outbox:v1:<eventId>:<recipientType>:<recipientId>:<channel>
-- Deep links are same-origin relative paths only (Lead contract):
--   /?tab=<tab>&order=<orderUuid>   or   /?tab=notifications&notification=<id>
-- containing only IDs; no tokens, customer names, amounts or SKU details.
-- Re-authorisation happens when the link is opened; a reassigned customer's
-- former owner cannot see the notification detail.

CREATE TABLE IF NOT EXISTS notification_categories (
  id text PRIMARY KEY CHECK (id ~ '^[a-z][a-z0-9_]{1,39}$'),
  label_zh text NOT NULL,
  label_en text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true
);

INSERT INTO notification_categories (id, label_zh, label_en, sort_order) VALUES
  ('order', '订单', 'Orders', 10),
  ('finance', '财务', 'Finance', 20),
  ('approval', '审批', 'Approvals', 30),
  ('inventory', '库存', 'Inventory', 40),
  ('security', '安全', 'Security', 50),
  ('system', '系统', 'System', 60)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS domain_outbox (
  id uuid PRIMARY KEY,
  -- Free text validated against the application event registry (no DB enum,
  -- so new finance/fulfilment/after-sales events do not require a migration).
  event_type text NOT NULL CHECK (length(event_type) BETWEEN 1 AND 80),
  category_id text NOT NULL REFERENCES notification_categories(id),
  aggregate_type text NOT NULL CHECK (length(aggregate_type) BETWEEN 1 AND 64),
  aggregate_id text NOT NULL CHECK (length(aggregate_id) BETWEEN 1 AND 128),
  order_id uuid,
  company_id uuid,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Deterministic dedupe key; a replayed business transaction cannot create a
  -- second event for the same logical occurrence.
  dedupe_key text NOT NULL UNIQUE CHECK (length(dedupe_key) BETWEEN 8 AND 255),
  mandatory boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending', 'in_flight', 'retry', 'delivered', 'dead_letter', 'uncertain', 'cancelled'
  )),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 8 CHECK (max_attempts >= 1 AND max_attempts <= 20),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_attempt_at timestamptz,
  locked_at timestamptz,
  locked_by text,
  lease_expires_at timestamptz,
  last_error_code text CHECK (last_error_code IS NULL OR length(last_error_code) <= 64),
  last_error_summary text CHECK (last_error_summary IS NULL OR length(last_error_summary) <= 500),
  delivered_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz,
  replay_count integer NOT NULL DEFAULT 0 CHECK (replay_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'delivered' OR delivered_at IS NOT NULL),
  CHECK (status <> 'cancelled' OR cancelled_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS domain_outbox_dispatch_idx
  ON domain_outbox(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS domain_outbox_aggregate_idx
  ON domain_outbox(aggregate_type, aggregate_id);
CREATE INDEX IF NOT EXISTS domain_outbox_order_idx
  ON domain_outbox(order_id);
CREATE INDEX IF NOT EXISTS domain_outbox_company_idx
  ON domain_outbox(company_id);
CREATE INDEX IF NOT EXISTS domain_outbox_created_idx
  ON domain_outbox(created_at DESC);

CREATE TABLE IF NOT EXISTS notifications (
  id uuid PRIMARY KEY,
  outbox_id uuid REFERENCES domain_outbox(id),
  recipient_type text NOT NULL CHECK (recipient_type IN ('internal', 'customer')),
  recipient_id uuid NOT NULL,
  internal_user_id uuid REFERENCES internal_users(id),
  customer_user_id uuid REFERENCES customer_users(id),
  company_id uuid REFERENCES customer_companies(id),
  order_id uuid REFERENCES orders(id),
  category_id text NOT NULL REFERENCES notification_categories(id),
  event_type text NOT NULL CHECK (length(event_type) BETWEEN 1 AND 80),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
  deep_link text,
  dedupe_key text CHECK (dedupe_key IS NULL OR length(dedupe_key) BETWEEN 8 AND 255),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (recipient_type = 'internal' AND internal_user_id = recipient_id AND customer_user_id IS NULL)
    OR (recipient_type = 'customer' AND customer_user_id = recipient_id AND internal_user_id IS NULL)
  ),
  CHECK (
    deep_link IS NULL OR (
      length(deep_link) <= 500
      AND deep_link LIKE '/%'
      AND deep_link NOT LIKE '%://%'
      AND deep_link NOT LIKE '%token%'
    )
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS notifications_internal_dedupe
  ON notifications(internal_user_id, dedupe_key)
  WHERE internal_user_id IS NOT NULL AND dedupe_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS notifications_customer_dedupe
  ON notifications(customer_user_id, dedupe_key)
  WHERE customer_user_id IS NOT NULL AND dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS notifications_internal_bell_idx
  ON notifications(internal_user_id, created_at DESC)
  WHERE internal_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS notifications_customer_bell_idx
  ON notifications(customer_user_id, created_at DESC)
  WHERE customer_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS notifications_outbox_idx
  ON notifications(outbox_id);

-- Read state is separate from the message (bell unread / mark read / mark all
-- read). Reading a notification never completes a derived to-do; to-dos only
-- disappear when the underlying business state changes.
CREATE TABLE IF NOT EXISTS notification_reads (
  notification_id uuid PRIMARY KEY REFERENCES notifications(id),
  recipient_type text NOT NULL CHECK (recipient_type IN ('internal', 'customer')),
  recipient_id uuid NOT NULL,
  read_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notification_reads_recipient_idx
  ON notification_reads(recipient_type, recipient_id, read_at DESC);

-- Shared idempotency store for non-order V1 actions. `result` stores the first
-- safe response; a replay with the same (scope, actor, key) and digest returns
-- it, while a different payload is a 409 conflict. Insert in the same
-- transaction as the state change. Order-scoped actions keep using 007's
-- `order_action_idempotency` (which also binds company/authorization).
CREATE TABLE IF NOT EXISTS v1_action_idempotency (
  id uuid PRIMARY KEY,
  scope text NOT NULL CHECK (length(scope) BETWEEN 1 AND 80),
  actor_type text NOT NULL CHECK (actor_type IN ('customer', 'internal', 'system')),
  actor_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 128),
  payload_digest text NOT NULL CHECK (payload_digest ~ '^[a-f0-9]{64}$'),
  resource_type text,
  resource_id text,
  result jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (scope, actor_type, actor_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS v1_action_idempotency_resource_idx
  ON v1_action_idempotency(resource_type, resource_id);

-- ===========================================================================
-- Audit extension (R08-Q04/Q07)
-- ===========================================================================
-- audit_logs remains append-only for the runtime role (INSERT + SELECT only).
-- V1 records actor role, request/session correlation, source, before/after
-- values, privileged on-behalf operations and the consumed step-up challenge.
-- Archival markers (archived_at / archive_run_id) are added in 014.
ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS actor_role text;
ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS session_id uuid;
ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS request_id text CHECK (request_id IS NULL OR length(request_id) <= 128);
ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS ip_hash text;
ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS user_agent_hash text;
ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS on_behalf_of_user_id uuid;
ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS step_up_challenge_id uuid;
ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS reason text CHECK (reason IS NULL OR length(reason) <= 1000);
ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS privileged boolean NOT NULL DEFAULT false;
ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'api'
  CHECK (source IN ('api', 'worker', 'cli', 'system'));
ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS before_data jsonb;
ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS after_data jsonb;

CREATE INDEX IF NOT EXISTS audit_logs_target_idx
  ON audit_logs(target_type, target_id);
CREATE INDEX IF NOT EXISTS audit_logs_request_idx
  ON audit_logs(request_id);
CREATE INDEX IF NOT EXISTS audit_logs_privileged_idx
  ON audit_logs(created_at DESC)
  WHERE privileged;

-- ===========================================================================
-- P09–P17 · Permissions and role defaults
-- ===========================================================================
-- Additions only. Existing 4B-02/4B-05 permissions are untouched. Recorded
-- policy (see V1_ARCHITECTURE.md §3):
--   * admin: all V1 capabilities + the three order approval keys (it already
--     holds orders.manage_confirmers). Admin does NOT receive `sales.write`;
--     privileged proxy order operations use `orders.operate_on_behalf` (R02-Q08)
--     so the 4B-02 rule "ordinary admin has no sales.write" and its tests
--     stay intact.
--   * business_admin: reads all customers/orders, manages sales accounts,
--     customer requests/assignment/suspension, approves logical delete,
--     sets floor/tier/promotion defaults, but has NO default sales.write,
--     finance receipt/reconcile/export/refund, inventory adjust, dispatch,
--     catalogue write/publish, low-price exception, RBAC or security grants.
--   * sales: may create/update profiles for current/new customers, request
--     account opening, request logical delete, and read own notifications;
--     all money/stock/dispatch/approval actions stay independently granted.
--   * auditor / sales_writer: unchanged.

INSERT INTO permissions (id, description) VALUES
  ('accounts.manage_sales', 'Create, edit, suspend and restore salesperson accounts'),
  ('rbac.manage', 'Grant and revoke roles and permissions (step-up required)'),
  ('security.manage', 'Reset MFA/recovery codes, revoke sessions and manage security controls (step-up required)'),
  ('customers.read_all', 'Read all customer companies and account requests'),
  ('customers.profile.write', 'Create and edit customer profiles (scoped to current/new customers for sales)'),
  ('customers.request', 'Submit a customer account-opening request'),
  ('customers.approve', 'Approve or reject customer account-opening requests'),
  ('customers.assign', 'Reassign a customer company to another salesperson'),
  ('customers.suspend', 'Suspend or restore customer companies and customer accounts'),
  ('orders.read_all', 'Read all orders and order details for supervision'),
  ('orders.operate_on_behalf', 'Privileged admin proxy: operate on any order on behalf of the current salesperson with audit'),
  ('orders.delete.request', 'Request logical delete or archive of an order'),
  ('orders.delete.approve', 'Approve logical delete or archive of an order (step-up required)'),
  ('pricing.floor.write', 'Set or modify a SKU floor price (step-up + admin notification required)'),
  ('pricing.exception.approve', 'Approve limited, time-boxed floor-price exceptions and below-floor price approvals'),
  ('pricing.tier.manage', 'Create, edit, deactivate and migrate customer tiers'),
  ('notifications.read', 'Read own in-app notifications and manage own read state')
ON CONFLICT (id) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id) VALUES
  -- admin: every V1 commercial/security capability.
  ('admin', 'accounts.manage_sales'),
  ('admin', 'rbac.manage'),
  ('admin', 'security.manage'),
  ('admin', 'customers.read_all'),
  ('admin', 'customers.profile.write'),
  ('admin', 'customers.request'),
  ('admin', 'customers.approve'),
  ('admin', 'customers.assign'),
  ('admin', 'customers.suspend'),
  ('admin', 'orders.read_all'),
  ('admin', 'orders.operate_on_behalf'),
  ('admin', 'orders.delete.request'),
  ('admin', 'orders.delete.approve'),
  ('admin', 'pricing.floor.write'),
  ('admin', 'pricing.exception.approve'),
  ('admin', 'pricing.tier.manage'),
  ('admin', 'notifications.read')
ON CONFLICT DO NOTHING;

-- 4B-05 approvals: admin may also decide price/extension/release (R02 table);
-- manager keeps the existing grants from 007.
INSERT INTO role_permissions (role_id, permission_id) VALUES
  ('admin', 'orders.approve_price'),
  ('admin', 'orders.approve_extension'),
  ('admin', 'orders.approve_release')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id) VALUES
  -- business_admin defaults (R02/R04/R05/R07/R09). Deliberately excludes:
  -- sales.write, finance.*, inventory.adjust, fulfillment.dispatch,
  -- catalog.write/publish, pricing.exception.approve, rbac.manage,
  -- security.manage.
  ('business_admin', 'accounts.manage_sales'),
  ('business_admin', 'customers.read_all'),
  ('business_admin', 'customers.profile.write'),
  ('business_admin', 'customers.request'),
  ('business_admin', 'customers.approve'),
  ('business_admin', 'customers.assign'),
  ('business_admin', 'customers.suspend'),
  ('business_admin', 'orders.read_all'),
  ('business_admin', 'sales.read_all'),
  ('business_admin', 'orders.delete.request'),
  ('business_admin', 'orders.delete.approve'),
  ('business_admin', 'pricing.floor.write'),
  ('business_admin', 'pricing.tier.manage'),
  ('business_admin', 'promotions.manage'),
  ('business_admin', 'notifications.read')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id) VALUES
  -- sales: existing 003 sales.write, 004 catalog.read/inventory.read and
  -- 002 sales.read_assigned are preserved; only the new scoped/read keys below.
  ('sales', 'customers.profile.write'),
  ('sales', 'customers.request'),
  ('sales', 'orders.delete.request'),
  ('sales', 'notifications.read')
ON CONFLICT DO NOTHING;

INSERT INTO system_metadata (key, value)
VALUES ('schema_version', 'v1.0')
ON CONFLICT (key)
DO UPDATE SET value = EXCLUDED.value, updated_at = now();
