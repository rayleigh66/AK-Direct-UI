-- AOKING Direct V1.0 · 012_v1_finance.sql
-- Scope: P18–P23 — finance permissions & bank accounts, receipt vouchers and
-- allocations, fee approvals, whole-order settlement and fulfilment lock,
-- refund requests/executions, settlement/receipt reversals, post-settlement
-- reviews & anomalies, order risk freezes, offline-purchase approval, customer
-- purchase ledger and sales-performance ledger, and order finance events.
--
-- Additive only. Migrations 001–011 are never edited. Idempotent on re-run.
-- Runtime grants are listed in docs/v1/V1_ARCHITECTURE.md.
--
-- Cross-domain contract (implemented in V1 services, enforced in DB where
-- feasible; exact rules are in V1_ARCHITECTURE.md §8–§9):
--   * Effective goods cash  = SUM(active receipt_allocations.goods_amount_cents)
--                             - SUM(executed GOODS refund_executions.amount_cents)
--   * Pending overpayment   = SUM(active receipt_allocations.overpayment_cents)
--                             - SUM(executed OVERPAYMENT refund_executions.amount_cents)
--   * Coverage              = effective goods cash + approved unapplied fees
--   * Settlement requires coverage = order total, no active settlement, no
--     dispatch facts, and is executed only by a `finance.reconcile` holder.
--     Settlement writes purchase/performance ledgers, tier recalculation,
--     order dimension states (financial_state, risk_state via 013's
--     inventory_state/fulfillment_state), reservation fulfilment lock, audit
--     and mandatory outbox rows in ONE transaction.
--   * Dispatch (013) is permitted only when financial_state = 'SETTLED' and
--     risk_state = 'NORMAL' and no ACTIVE risk freeze exists. Overpayment
--     pending refund or any approved-but-unexecuted refund blocks dispatch
--     (conservative LEGACY-VERIFY default for overpayment; see ADR).
--   * Reversals are append-only corrections: settlement reversal never edits
--     the original settlement amounts; it marks the settlement REVERSED,
--     un-applies allocations/fees, appends negative purchase/performance
--     entries, clears the fulfilment lock and freezes remaining dispatch.
--     Receipt reversal corrects a mis-recorded bank receipt only while its
--     allocation is not applied to an ACTIVE settlement.
--   * Purchase ledger and performance ledger are separate:
--       purchase_ledger      -> customer tier effective purchase (incl. offline)
--       sales_performance_ledger -> personal net received goods cash; excludes
--       approved fee, overpayment, and is attributed to the ORIGINAL salesperson
--       for refunds/reversals (R09-Q11/Q12). Overpayment refunds never create
--       purchase/performance negative entries (R04-Q10).

-- ===========================================================================
-- Order financial / risk dimensions (orthogonal to orders.status)
-- ===========================================================================

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS financial_state text NOT NULL DEFAULT 'UNPAID';
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS risk_state text NOT NULL DEFAULT 'NORMAL';
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS financial_state_updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_financial_state_check;
ALTER TABLE orders
  ADD CONSTRAINT orders_financial_state_check
  CHECK (financial_state IN (
    'UNPAID', 'PARTIALLY_PAID', 'PAID_PENDING_RECONCILE', 'SETTLED',
    'OVERPAID_PENDING_REFUND', 'REFUND_PENDING', 'PARTIALLY_REFUNDED',
    'FULLY_REFUNDED', 'REVERSED'
  ));
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_risk_state_check;
ALTER TABLE orders
  ADD CONSTRAINT orders_risk_state_check
  CHECK (risk_state IN ('NORMAL', 'FROZEN'));

CREATE INDEX IF NOT EXISTS orders_financial_state_idx
  ON orders(financial_state, updated_at DESC);
CREATE INDEX IF NOT EXISTS orders_risk_state_idx
  ON orders(risk_state, updated_at DESC)
  WHERE risk_state = 'FROZEN';

-- ===========================================================================
-- Bank accounts and receipts (R05-Q01)
-- ===========================================================================
-- Only masked account metadata is stored; full bank details stay in offline
-- configuration. A receipt's bank reference is unique per receiving account,
-- which is the duplicate-bank-transaction guard (AT21). A single real payment
-- spanning multiple orders is NOT auto-split: every receipt and allocation
-- belongs to exactly one order, and the API rejects cross-order input.

CREATE TABLE IF NOT EXISTS finance_bank_accounts (
  id uuid PRIMARY KEY,
  code text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{1,31}$'),
  display_name text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 120),
  bank_name text NOT NULL CHECK (length(btrim(bank_name)) BETWEEN 1 AND 120),
  account_last4 char(4) NOT NULL CHECK (account_last4 ~ '^[0-9]{4}$'),
  currency char(3) NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  active boolean NOT NULL DEFAULT true,
  created_by_user_id uuid REFERENCES internal_users(id),
  updated_by_user_id uuid REFERENCES internal_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS receipts (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  company_id uuid NOT NULL REFERENCES customer_companies(id),
  bank_account_id uuid NOT NULL REFERENCES finance_bank_accounts(id),
  bank_reference text NOT NULL CHECK (length(btrim(bank_reference)) BETWEEN 1 AND 128),
  payer_name text NOT NULL CHECK (length(btrim(payer_name)) BETWEEN 1 AND 200),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0 AND amount_cents <= 9000000000000),
  currency char(3) NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  received_at timestamptz NOT NULL,
  voucher_storage_key text NOT NULL CHECK (length(voucher_storage_key) BETWEEN 1 AND 500),
  voucher_mime_type text NOT NULL
    CHECK (voucher_mime_type IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  voucher_byte_size integer NOT NULL CHECK (voucher_byte_size > 0 AND voucher_byte_size <= 10485760),
  voucher_sha256 text NOT NULL CHECK (voucher_sha256 ~ '^[a-f0-9]{64}$'),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 1000),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVERSED')),
  reversed_at timestamptz,
  recorded_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  recorded_by_label text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (bank_account_id, bank_reference),
  CHECK (status <> 'REVERSED' OR reversed_at IS NOT NULL),
  CHECK (status <> 'ACTIVE' OR reversed_at IS NULL)
);
CREATE INDEX IF NOT EXISTS receipts_order_idx ON receipts(order_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS receipts_company_idx ON receipts(company_id, received_at DESC);
CREATE INDEX IF NOT EXISTS receipts_bank_date_idx ON receipts(bank_account_id, received_at DESC);

-- ===========================================================================
-- Settlement (整单核销) and allocation / fee application snapshots
-- ===========================================================================
-- One ACTIVE settlement per order; a reversed settlement stays as history and
-- a re-settlement gets the next settlement_seq.

CREATE TABLE IF NOT EXISTS order_settlements (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  company_id uuid NOT NULL REFERENCES customer_companies(id),
  settlement_seq integer NOT NULL CHECK (settlement_seq > 0),
  order_total_cents bigint NOT NULL CHECK (order_total_cents > 0 AND order_total_cents <= 9000000000000),
  goods_cash_cents bigint NOT NULL CHECK (goods_cash_cents >= 0),
  approved_fee_cents bigint NOT NULL CHECK (approved_fee_cents >= 0),
  total_covered_cents bigint NOT NULL,
  -- Overpayment identified at settlement time; not counted in goods cash,
  -- performance or purchase, tracked for refund approval.
  overpayment_pending_cents bigint NOT NULL DEFAULT 0 CHECK (overpayment_pending_cents >= 0),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVERSED')),
  settled_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  settled_by_label text NOT NULL,
  settled_at timestamptz NOT NULL DEFAULT now(),
  reversed_at timestamptz,
  reversal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, settlement_seq),
  CHECK (total_covered_cents = goods_cash_cents + approved_fee_cents),
  CHECK (total_covered_cents = order_total_cents),
  CHECK (status <> 'REVERSED' OR reversed_at IS NOT NULL),
  CHECK (status <> 'ACTIVE' OR reversed_at IS NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS order_settlements_one_active
  ON order_settlements(order_id) WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS order_settlements_order_idx
  ON order_settlements(order_id, settlement_seq DESC);
CREATE INDEX IF NOT EXISTS order_settlements_settled_idx
  ON order_settlements(settled_at DESC);

CREATE TABLE IF NOT EXISTS receipt_allocations (
  id uuid PRIMARY KEY,
  receipt_id uuid NOT NULL UNIQUE REFERENCES receipts(id),
  order_id uuid NOT NULL REFERENCES orders(id),
  company_id uuid NOT NULL REFERENCES customer_companies(id),
  receipt_amount_cents bigint NOT NULL CHECK (receipt_amount_cents > 0 AND receipt_amount_cents <= 9000000000000),
  goods_amount_cents bigint NOT NULL CHECK (goods_amount_cents >= 0),
  overpayment_cents bigint NOT NULL CHECK (overpayment_cents >= 0),
  -- Set when included in an ACTIVE settlement; cleared (un-applied) when that
  -- settlement is reversed. Never set while the allocation is reversed.
  applied_settlement_id uuid REFERENCES order_settlements(id),
  allocated_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  allocated_by_label text NOT NULL,
  allocated_at timestamptz NOT NULL DEFAULT now(),
  reversed_at timestamptz,
  reversal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (goods_amount_cents + overpayment_cents = receipt_amount_cents),
  CHECK (reversed_at IS NULL OR applied_settlement_id IS NULL)
);
CREATE INDEX IF NOT EXISTS receipt_allocations_order_idx
  ON receipt_allocations(order_id, allocated_at);
CREATE INDEX IF NOT EXISTS receipt_allocations_applied_idx
  ON receipt_allocations(applied_settlement_id);

CREATE TABLE IF NOT EXISTS settlement_allocations (
  settlement_id uuid NOT NULL REFERENCES order_settlements(id),
  allocation_id uuid NOT NULL REFERENCES receipt_allocations(id),
  applied_goods_cents bigint NOT NULL CHECK (applied_goods_cents > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (settlement_id, allocation_id)
);
CREATE INDEX IF NOT EXISTS settlement_allocations_allocation_idx
  ON settlement_allocations(allocation_id);

-- Bank fee difference: manager approves (`finance.fee.approve`, R05-Q03),
-- finance-authorized user applies it at settlement (`finance.reconcile`).
-- Approval alone never settles. An APPROVED fee not yet applied may be
-- CANCELLED by a fee approver before re-settlement (audited); an applied fee
-- is only corrected through settlement reversal. Fees count toward covered
-- goods (settlement) but NEVER toward performance (R09-Q11).
CREATE TABLE IF NOT EXISTS fee_approvals (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  company_id uuid NOT NULL REFERENCES customer_companies(id),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0 AND amount_cents <= 9000000000000),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
  bank_reference text CHECK (bank_reference IS NULL OR length(bank_reference) BETWEEN 1 AND 128),
  evidence_storage_key text CHECK (evidence_storage_key IS NULL OR length(evidence_storage_key) <= 500),
  evidence_sha256 text CHECK (evidence_sha256 IS NULL OR evidence_sha256 ~ '^[a-f0-9]{64}$'),
  status text NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  requested_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  requested_by_label text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by_user_id uuid REFERENCES internal_users(id),
  decided_by_label text,
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) <= 1000),
  applied_settlement_id uuid REFERENCES order_settlements(id),
  applied_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'PENDING' OR (decided_by_user_id IS NULL AND decided_at IS NULL)),
  CHECK (status NOT IN ('APPROVED', 'REJECTED', 'CANCELLED') OR (decided_by_user_id IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (status <> 'CANCELLED' OR applied_settlement_id IS NULL),
  CHECK ((applied_settlement_id IS NULL) = (applied_at IS NULL))
);
CREATE INDEX IF NOT EXISTS fee_approvals_order_idx
  ON fee_approvals(order_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS fee_approvals_queue_idx
  ON fee_approvals(status, requested_at);
CREATE UNIQUE INDEX IF NOT EXISTS fee_approvals_bank_ref_once
  ON fee_approvals(order_id, bank_reference)
  WHERE bank_reference IS NOT NULL AND status IN ('PENDING', 'APPROVED');

CREATE TABLE IF NOT EXISTS settlement_fee_applications (
  settlement_id uuid NOT NULL REFERENCES order_settlements(id),
  fee_approval_id uuid NOT NULL REFERENCES fee_approvals(id),
  applied_cents bigint NOT NULL CHECK (applied_cents > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (settlement_id, fee_approval_id)
);
CREATE INDEX IF NOT EXISTS settlement_fee_applications_fee_idx
  ON settlement_fee_applications(fee_approval_id);

-- ===========================================================================
-- Reversals (冲销): settlement or receipt, admin approval + step-up
-- ===========================================================================
-- Approval is admin-only (`finance.reversal.approve`, and the key is
-- admin-only grantable) and consumes a bound step-up challenge. Execution is
-- performed by a `finance.reconcile` holder and appends corrections; original
-- rows are never edited or deleted. Only one open/approved reversal per target.

CREATE TABLE IF NOT EXISTS finance_reversals (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  company_id uuid NOT NULL REFERENCES customer_companies(id),
  target_type text NOT NULL CHECK (target_type IN ('SETTLEMENT', 'RECEIPT')),
  target_id uuid NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
  status text NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'EXECUTED')),
  requested_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  requested_by_label text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by_user_id uuid REFERENCES internal_users(id),
  decided_by_label text,
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) <= 1000),
  approval_step_up_challenge_id uuid REFERENCES step_up_challenges(id),
  executed_by_user_id uuid REFERENCES internal_users(id),
  executed_by_label text,
  executed_at timestamptz,
  execution_note text CHECK (execution_note IS NULL OR length(execution_note) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'PENDING' OR (decided_at IS NULL AND decided_by_user_id IS NULL AND approval_step_up_challenge_id IS NULL)),
  CHECK (status NOT IN ('APPROVED', 'REJECTED', 'CANCELLED', 'EXECUTED') OR (decided_by_user_id IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (status NOT IN ('APPROVED', 'EXECUTED') OR approval_step_up_challenge_id IS NOT NULL),
  CHECK (status <> 'EXECUTED' OR (executed_by_user_id IS NOT NULL AND executed_at IS NOT NULL)),
  CHECK (status = 'EXECUTED' OR executed_at IS NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS finance_reversals_one_open
  ON finance_reversals(target_type, target_id)
  WHERE status IN ('PENDING', 'APPROVED');
CREATE INDEX IF NOT EXISTS finance_reversals_order_idx
  ON finance_reversals(order_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS finance_reversals_queue_idx
  ON finance_reversals(status, requested_at);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'order_settlements_reversal_fk'
       AND conrelid = 'order_settlements'::regclass
  ) THEN
    ALTER TABLE order_settlements
      ADD CONSTRAINT order_settlements_reversal_fk
      FOREIGN KEY (reversal_id) REFERENCES finance_reversals(id);
  END IF;
END $$;

-- ===========================================================================
-- Refunds (R05-Q04/Q05, R09-Q08): request -> admin approval + step-up ->
-- finance-authorized execution with real refund voucher
-- ===========================================================================
-- GOODS refunds are capped by effective goods cash; OVERPAYMENT refunds by
-- pending overpayment. Only GOODS refunds create negative purchase/performance
-- entries, attributed to the original salesperson and dated at actual refund
-- time (cross-month refund deducts in the current period; R09-Q12). Overpayment
-- refunds never touch purchase/performance (R04-Q10). One execution per
-- approved request; request amount must equal executed amount.

CREATE TABLE IF NOT EXISTS refund_requests (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  company_id uuid NOT NULL REFERENCES customer_companies(id),
  refund_kind text NOT NULL CHECK (refund_kind IN ('GOODS', 'OVERPAYMENT')),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0 AND amount_cents <= 9000000000000),
  currency char(3) NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
  status text NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'EXECUTED')),
  requested_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  requested_by_label text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by_user_id uuid REFERENCES internal_users(id),
  decided_by_label text,
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) <= 1000),
  approval_step_up_challenge_id uuid REFERENCES step_up_challenges(id),
  executed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'PENDING' OR (decided_at IS NULL AND decided_by_user_id IS NULL AND approval_step_up_challenge_id IS NULL)),
  CHECK (status NOT IN ('APPROVED', 'REJECTED', 'CANCELLED', 'EXECUTED') OR (decided_by_user_id IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (status NOT IN ('APPROVED', 'EXECUTED') OR approval_step_up_challenge_id IS NOT NULL),
  CHECK (status <> 'EXECUTED' OR executed_at IS NOT NULL),
  CHECK (status = 'EXECUTED' OR executed_at IS NULL),
  CHECK (status <> 'REJECTED' OR decision_note IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS refund_requests_order_idx
  ON refund_requests(order_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS refund_requests_queue_idx
  ON refund_requests(status, requested_at);
CREATE INDEX IF NOT EXISTS refund_requests_approved_idx
  ON refund_requests(order_id) WHERE status = 'APPROVED';

CREATE TABLE IF NOT EXISTS refund_executions (
  id uuid PRIMARY KEY,
  refund_request_id uuid NOT NULL UNIQUE REFERENCES refund_requests(id),
  order_id uuid NOT NULL REFERENCES orders(id),
  company_id uuid NOT NULL REFERENCES customer_companies(id),
  refund_kind text NOT NULL CHECK (refund_kind IN ('GOODS', 'OVERPAYMENT')),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0 AND amount_cents <= 9000000000000),
  bank_account_id uuid NOT NULL REFERENCES finance_bank_accounts(id),
  bank_reference text NOT NULL CHECK (length(btrim(bank_reference)) BETWEEN 1 AND 128),
  paid_at timestamptz NOT NULL,
  voucher_storage_key text NOT NULL CHECK (length(voucher_storage_key) BETWEEN 1 AND 500),
  voucher_mime_type text NOT NULL
    CHECK (voucher_mime_type IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  voucher_byte_size integer NOT NULL CHECK (voucher_byte_size > 0 AND voucher_byte_size <= 10485760),
  voucher_sha256 text NOT NULL CHECK (voucher_sha256 ~ '^[a-f0-9]{64}$'),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 1000),
  recorded_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  recorded_by_label text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (bank_account_id, bank_reference)
);
CREATE INDEX IF NOT EXISTS refund_executions_order_idx
  ON refund_executions(order_id, paid_at DESC);

-- ===========================================================================
-- Post-settlement review, anomalies and order risk freezes (R05-Q07/Q08)
-- ===========================================================================
-- Spot checks are independent of dispatch: an order with no review and no
-- anomaly still dispatches. Finding an anomaly freezes the remaining dispatch
-- (blocking un-dispatched stock; already-dispatched facts stay true and enter
-- the anomaly queue). Resolving the anomaly releases the freeze.

CREATE TABLE IF NOT EXISTS finance_reviews (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  company_id uuid NOT NULL REFERENCES customer_companies(id),
  settlement_id uuid REFERENCES order_settlements(id),
  review_type text NOT NULL DEFAULT 'POST_SETTLEMENT_SPOT_CHECK'
    CHECK (review_type IN ('POST_SETTLEMENT_SPOT_CHECK', 'ANOMALY_FOLLOWUP')),
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'PASSED', 'EXCEPTION_FOUND', 'CLOSED')),
  findings text NOT NULL DEFAULT '' CHECK (length(findings) <= 2000),
  checked_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  checked_by_label text NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  closed_by_user_id uuid REFERENCES internal_users(id),
  close_note text CHECK (close_note IS NULL OR length(close_note) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'CLOSED' OR closed_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS finance_reviews_order_idx
  ON finance_reviews(order_id, checked_at DESC);
CREATE INDEX IF NOT EXISTS finance_reviews_status_idx
  ON finance_reviews(status, checked_at);

CREATE TABLE IF NOT EXISTS finance_anomalies (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  company_id uuid NOT NULL REFERENCES customer_companies(id),
  source_type text NOT NULL CHECK (source_type IN ('REVIEW', 'REVERSAL', 'MANUAL', 'FROZEN_DISPATCH', 'REFUND')),
  source_id uuid,
  severity text NOT NULL CHECK (severity IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'INVESTIGATING', 'RESOLVED', 'DISMISSED')),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 2000),
  detected_by_user_id uuid REFERENCES internal_users(id),
  detected_by_label text,
  detected_at timestamptz NOT NULL DEFAULT now(),
  resolved_by_user_id uuid REFERENCES internal_users(id),
  resolved_by_label text,
  resolved_at timestamptz,
  resolution_note text CHECK (resolution_note IS NULL OR length(resolution_note) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status NOT IN ('RESOLVED', 'DISMISSED') OR (resolved_at IS NOT NULL AND resolved_by_user_id IS NOT NULL)),
  CHECK (status IN ('RESOLVED', 'DISMISSED') OR (resolved_at IS NULL AND resolved_by_user_id IS NULL))
);
CREATE INDEX IF NOT EXISTS finance_anomalies_order_idx
  ON finance_anomalies(order_id, detected_at DESC);
CREATE INDEX IF NOT EXISTS finance_anomalies_open_idx
  ON finance_anomalies(status, severity, detected_at);
CREATE UNIQUE INDEX IF NOT EXISTS finance_anomalies_one_open_per_order
  ON finance_anomalies(order_id)
  WHERE status IN ('OPEN', 'INVESTIGATING');

CREATE TABLE IF NOT EXISTS order_risk_freezes (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  company_id uuid NOT NULL REFERENCES customer_companies(id),
  freeze_type text NOT NULL CHECK (freeze_type IN ('FINANCE_ANOMALY', 'REFUND_AFTER_SETTLEMENT', 'SECURITY', 'OTHER')),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'RELEASED')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
  anomaly_id uuid REFERENCES finance_anomalies(id),
  created_by_user_id uuid REFERENCES internal_users(id),
  created_by_label text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  released_by_user_id uuid REFERENCES internal_users(id),
  released_by_label text,
  released_at timestamptz,
  release_note text CHECK (release_note IS NULL OR length(release_note) <= 1000),
  CHECK (status <> 'RELEASED' OR (released_at IS NOT NULL AND released_by_user_id IS NOT NULL)),
  CHECK (status <> 'ACTIVE' OR (released_at IS NULL AND released_by_user_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS order_risk_freezes_one_active
  ON order_risk_freezes(order_id, freeze_type) WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS order_risk_freezes_order_idx
  ON order_risk_freezes(order_id, created_at DESC);

-- ===========================================================================
-- Offline purchase approval (R04-Q05, R09-Q11) + purchase/performance ledgers
-- ===========================================================================
-- A salesperson (current owner) requests; a manager verifies/approves (admin
-- may approve; a requester may not approve their own request unless admin).
-- Approval writes purchase_ledger (customer effective purchase) and
-- sales_performance_ledger (original salesperson) in the same transaction,
-- with (company_id, invoice_no) and voucher SHA-256 uniqueness preventing
-- duplicate counting against platform orders. Offline purchase never creates
-- order receipts/settlements.

CREATE TABLE IF NOT EXISTS offline_purchase_requests (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES customer_companies(id),
  -- Attribution: the salesperson credited with the approved offline purchase.
  sales_user_id uuid NOT NULL REFERENCES internal_users(id),
  purchase_date date NOT NULL,
  amount_cents bigint NOT NULL CHECK (amount_cents > 0 AND amount_cents <= 9000000000000),
  currency char(3) NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  invoice_no text NOT NULL CHECK (length(btrim(invoice_no)) BETWEEN 1 AND 80),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  voucher_storage_key text NOT NULL CHECK (length(voucher_storage_key) BETWEEN 1 AND 500),
  voucher_mime_type text NOT NULL
    CHECK (voucher_mime_type IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  voucher_byte_size integer NOT NULL CHECK (voucher_byte_size > 0 AND voucher_byte_size <= 10485760),
  voucher_sha256 text NOT NULL CHECK (voucher_sha256 ~ '^[a-f0-9]{64}$'),
  status text NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  requested_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  requested_by_label text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by_user_id uuid REFERENCES internal_users(id),
  decided_by_label text,
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, invoice_no),
  UNIQUE (voucher_sha256),
  CHECK (status <> 'PENDING' OR (decided_by_user_id IS NULL AND decided_at IS NULL)),
  CHECK (status NOT IN ('APPROVED', 'REJECTED', 'CANCELLED') OR (decided_by_user_id IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (status <> 'REJECTED' OR decision_note IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS offline_purchase_requests_company_idx
  ON offline_purchase_requests(company_id, purchase_date DESC);
CREATE INDEX IF NOT EXISTS offline_purchase_requests_queue_idx
  ON offline_purchase_requests(status, requested_at);
CREATE INDEX IF NOT EXISTS offline_purchase_requests_sales_idx
  ON offline_purchase_requests(sales_user_id, purchase_date DESC);

-- Customer effective purchase ledger (tier basis). `effective_at` is the
-- posting time used by the rolling window; refund/reversal rows reference the
-- original positive entry and are uniquely sourced so an event can never be
-- deducted twice. Refund of overpayment creates NO row here.
CREATE TABLE IF NOT EXISTS purchase_ledger (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES customer_companies(id),
  order_id uuid REFERENCES orders(id),
  offline_purchase_id uuid REFERENCES offline_purchase_requests(id),
  entry_kind text NOT NULL
    CHECK (entry_kind IN ('ORDER_PURCHASE', 'ORDER_REFUND', 'ORDER_REVERSAL', 'OFFLINE_PURCHASE')),
  amount_cents bigint NOT NULL CHECK (amount_cents <> 0),
  effective_at timestamptz NOT NULL,
  source_type text NOT NULL CHECK (length(source_type) BETWEEN 1 AND 64),
  source_id uuid NOT NULL,
  original_entry_id uuid REFERENCES purchase_ledger(id),
  sales_user_id uuid REFERENCES internal_users(id),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 1000),
  created_by_user_id uuid REFERENCES internal_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (entry_kind, source_id),
  CHECK (
    (entry_kind IN ('ORDER_PURCHASE', 'OFFLINE_PURCHASE') AND amount_cents > 0)
    OR (entry_kind IN ('ORDER_REFUND', 'ORDER_REVERSAL') AND amount_cents < 0)
  ),
  CHECK (entry_kind NOT IN ('ORDER_PURCHASE', 'ORDER_REFUND', 'ORDER_REVERSAL') OR order_id IS NOT NULL),
  CHECK (entry_kind <> 'OFFLINE_PURCHASE' OR offline_purchase_id IS NOT NULL),
  CHECK (entry_kind NOT IN ('ORDER_REFUND', 'ORDER_REVERSAL') OR original_entry_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS purchase_ledger_company_idx
  ON purchase_ledger(company_id, effective_at DESC);
CREATE INDEX IF NOT EXISTS purchase_ledger_order_idx
  ON purchase_ledger(order_id);
CREATE INDEX IF NOT EXISTS purchase_ledger_offline_idx
  ON purchase_ledger(offline_purchase_id);

-- Personal performance ledger (R07-Q01/R09-Q11/Q12). Positive only at
-- settlement and equals the ACTUAL goods cash applied (fee and overpayment
-- excluded); attributed to the salesperson of the order/settlement; refund and
-- reversal rows are negative, dated at the actual event, and attributed to
-- the ORIGINAL positive entry's salesperson. Offline purchases are credited to
-- `sales_user_id` at approval. No payroll/commission is computed here.
CREATE TABLE IF NOT EXISTS sales_performance_ledger (
  id uuid PRIMARY KEY,
  sales_user_id uuid NOT NULL REFERENCES internal_users(id),
  company_id uuid NOT NULL REFERENCES customer_companies(id),
  order_id uuid REFERENCES orders(id),
  offline_purchase_id uuid REFERENCES offline_purchase_requests(id),
  entry_kind text NOT NULL
    CHECK (entry_kind IN ('ORDER_NET_RECEIPT', 'ORDER_REFUND', 'ORDER_REVERSAL', 'OFFLINE_PURCHASE')),
  amount_cents bigint NOT NULL CHECK (amount_cents <> 0),
  effective_at timestamptz NOT NULL,
  source_type text NOT NULL CHECK (length(source_type) BETWEEN 1 AND 64),
  source_id uuid NOT NULL,
  original_entry_id uuid REFERENCES sales_performance_ledger(id),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 1000),
  created_by_user_id uuid REFERENCES internal_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (entry_kind, source_id),
  CHECK (
    (entry_kind IN ('ORDER_NET_RECEIPT', 'OFFLINE_PURCHASE') AND amount_cents > 0)
    OR (entry_kind IN ('ORDER_REFUND', 'ORDER_REVERSAL') AND amount_cents < 0)
  ),
  CHECK (entry_kind NOT IN ('ORDER_NET_RECEIPT', 'ORDER_REFUND', 'ORDER_REVERSAL') OR order_id IS NOT NULL),
  CHECK (entry_kind <> 'OFFLINE_PURCHASE' OR offline_purchase_id IS NOT NULL),
  CHECK (entry_kind NOT IN ('ORDER_REFUND', 'ORDER_REVERSAL') OR original_entry_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS sales_performance_ledger_sales_idx
  ON sales_performance_ledger(sales_user_id, effective_at DESC);
CREATE INDEX IF NOT EXISTS sales_performance_ledger_company_idx
  ON sales_performance_ledger(company_id, effective_at DESC);
CREATE INDEX IF NOT EXISTS sales_performance_ledger_order_idx
  ON sales_performance_ledger(order_id);
CREATE INDEX IF NOT EXISTS sales_performance_ledger_offline_idx
  ON sales_performance_ledger(offline_purchase_id);

-- Append-only financial event stream per order (human-readable audit trail
-- alongside audit_logs; drives customer-visible payment history and timeline
-- projections without exposing internal notes).
CREATE TABLE IF NOT EXISTS order_finance_events (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  company_id uuid NOT NULL REFERENCES customer_companies(id),
  event_type text NOT NULL CHECK (event_type IN (
    'RECEIPT_RECORDED', 'ALLOCATION_RECORDED', 'RECEIPT_REVERSED',
    'FEE_REQUESTED', 'FEE_APPROVED', 'FEE_REJECTED', 'FEE_CANCELLED',
    'SETTLEMENT_EXECUTED', 'SETTLEMENT_REVERSED',
    'OVERPAYMENT_DETECTED', 'REFUND_REQUESTED', 'REFUND_APPROVED',
    'REFUND_REJECTED', 'REFUND_EXECUTED',
    'RISK_FROZEN', 'RISK_RELEASED', 'REVIEW_OPENED', 'REVIEW_CLOSED',
    'ANOMALY_OPENED', 'ANOMALY_RESOLVED'
  )),
  from_financial_state text,
  to_financial_state text,
  amount_cents bigint,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_type text NOT NULL CHECK (actor_type IN ('internal', 'system')),
  actor_id uuid,
  actor_label text NOT NULL,
  source_type text,
  source_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_finance_events_order_idx
  ON order_finance_events(order_id, created_at);
CREATE INDEX IF NOT EXISTS order_finance_events_type_idx
  ON order_finance_events(event_type, created_at DESC);

-- ===========================================================================
-- Fulfilment lock on the existing reservation (R06-Q10)
-- ===========================================================================
-- Settlement sets fulfillment_locked_at + settlement id. The 4B-05 expiry
-- scan MUST skip reservations with fulfillment_locked_at IS NOT NULL and must
-- not release them by payment deadline; 013's replacement release function
-- rejects release while locked or while any funds are retained. Reversal
-- clears both columns and sets a risk freeze instead (stock stays reserved).

ALTER TABLE order_reservations
  ADD COLUMN IF NOT EXISTS fulfillment_locked_at timestamptz;
ALTER TABLE order_reservations
  ADD COLUMN IF NOT EXISTS fulfillment_lock_settlement_id uuid REFERENCES order_settlements(id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'order_reservations_v1_fulfillment_lock_check'
       AND conrelid = 'order_reservations'::regclass
  ) THEN
    ALTER TABLE order_reservations
      ADD CONSTRAINT order_reservations_v1_fulfillment_lock_check
      CHECK ((fulfillment_locked_at IS NULL) = (fulfillment_lock_settlement_id IS NULL));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS order_reservations_fulfillment_lock_idx
  ON order_reservations(fulfillment_locked_at)
  WHERE fulfillment_locked_at IS NOT NULL;

-- ===========================================================================
-- P18–P23 · Finance permissions and role defaults
-- ===========================================================================
-- Admin-only by default AND restricted from being granted to non-admin
-- subjects (enforced by the RBAC grant API): finance.refund.approve,
-- finance.reversal.approve, finance.review, finance.bank_accounts.manage.
-- Manager default: only finance.fee.approve + offline_purchase.approve.
-- No default receipt/reconcile/refund execution/export; no default for
-- business_admin or sales on finance.receipt.write / finance.reconcile /
-- finance.export / finance.refund.* / finance.reversal.approve.
-- Scope for independently granted finance keys: holders with
-- customers.read_all/orders.read_all (admin/manager) act on all orders;
-- a salesperson acts only on companies currently assigned to them; object
-- access is always revalidated server-side (404 for out-of-scope orders).

INSERT INTO permissions (id, description) VALUES
  ('finance.read', 'Read internal finance ledgers, receipts, settlement and refund detail'),
  ('finance.bank_accounts.manage', 'Create and edit company receiving bank accounts (admin only)'),
  ('finance.receipt.write', 'Record real payment receipts and allocations (finance-authorised staff)'),
  ('finance.reconcile', 'Execute whole-order settlement, apply approved fees and execute approved reversals'),
  ('finance.fee.approve', 'Approve or reject bank-fee difference requests'),
  ('finance.refund.request', 'Request a goods or overpayment refund'),
  ('finance.refund.approve', 'Approve or reject refund requests (admin only, step-up required)'),
  ('finance.refund.execute', 'Register actual refund vouchers and execute approved refunds'),
  ('finance.reversal.approve', 'Approve settlement/receipt reversals (admin only, step-up required)'),
  ('finance.export', 'Export finance detail and reconciliation reports'),
  ('finance.review', 'Perform post-settlement spot checks and manage finance anomalies/risk freezes'),
  ('offline_purchase.request', 'Submit an offline purchase for approval'),
  ('offline_purchase.approve', 'Verify and approve offline purchases')
ON CONFLICT (id) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id) VALUES
  ('admin', 'finance.read'),
  ('admin', 'finance.bank_accounts.manage'),
  ('admin', 'finance.receipt.write'),
  ('admin', 'finance.reconcile'),
  ('admin', 'finance.fee.approve'),
  ('admin', 'finance.refund.request'),
  ('admin', 'finance.refund.approve'),
  ('admin', 'finance.refund.execute'),
  ('admin', 'finance.reversal.approve'),
  ('admin', 'finance.export'),
  ('admin', 'finance.review'),
  ('admin', 'offline_purchase.request'),
  ('admin', 'offline_purchase.approve')
ON CONFLICT DO NOTHING;

-- business_admin: fee approval + offline purchase approval only (R05-Q03,
-- R04-Q05). It may request refunds and request offline purchases. No default
-- finance.read / receipt.write / reconcile / export / refund execution /
-- reversal approval.
INSERT INTO role_permissions (role_id, permission_id) VALUES
  ('business_admin', 'finance.fee.approve'),
  ('business_admin', 'finance.refund.request'),
  ('business_admin', 'offline_purchase.request'),
  ('business_admin', 'offline_purchase.approve')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id) VALUES
  ('sales', 'finance.refund.request'),
  ('sales', 'offline_purchase.request')
ON CONFLICT DO NOTHING;

INSERT INTO system_metadata (key, value)
VALUES ('schema_version', 'v1.0')
ON CONFLICT (key)
DO UPDATE SET value = EXCLUDED.value, updated_at = now();
