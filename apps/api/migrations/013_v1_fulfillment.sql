-- AOKING Direct V1.0 · 013_v1_fulfillment.sql
-- Scope: P24–P29 — multi-warehouse actual dispatch with atomic stock deduction,
-- packing cartons/items, document templates & versions, order documents,
-- logistics/delivery evidence, after-sales event register & liability, and the
-- inventory correction engine (dispatch error, count resolution, remaining
-- reservation release, after-sales return/replacement).
--
-- Additive only. Migrations 001–012 are never edited; 007 is not modified.
-- Idempotent on re-run. Runtime grants are listed in
-- docs/v1/V1_ARCHITECTURE.md ("运行时授权清单").
--
-- SECURITY DEFINER functions in this file (all REVOKE ALL FROM PUBLIC; only the
-- provisioned runtime role is granted EXECUTE by provision-runtime-role.ts):
--   1. aoking_dispatch_inventory(...)          — NEW: deduct on_hand+reserved
--      for one dispatch line, write dispatch ledger + inventory movement.
--   2. aoking_apply_inventory_correction(...)  — NEW: apply an APPROVED
--      correction atomically (on_hand, reserved, release remaining, reverse
--      dispatch, after-sales return/replacement), write ledgers + movements.
--   3. aoking_release_inventory(...)           — SAME signature as 007,
--      replaced with V1 guards (no release after settlement / dispatch / with
--      retained funds). Rollback-safe: an older API image calling the old
--      path still satisfies these guards when the V1 tables are empty, and the
--      grant signature is unchanged.
--
-- State dimensions (kept separate from orders.status):
--   orders.inventory_state    NONE -> RESERVED -> FULFILLMENT_LOCKED ->
--                             PARTIALLY_DISPATCHED -> EXHAUSTED | RELEASED
--   orders.fulfillment_state  NOT_STARTED -> READY -> PACKING ->
--                             PARTIALLY_DISPATCHED -> DISPATCHED -> DELIVERED
--                             -> COMPLETED
--   orders.financial_state / risk_state (012) stay independent.
-- Main status: all warehouses dispatched -> SHIPPED; delivery confirmed with
-- customer confirmation or real signed evidence -> COMPLETED (delivered_at and
-- completed_at set; DELIVERED remains a legacy label and is not required).
-- No timeout auto-completion.

-- ===========================================================================
-- Order fulfilment/inventory dimensions and promised ship date
-- ===========================================================================

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS inventory_state text NOT NULL DEFAULT 'NONE';
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS fulfillment_state text NOT NULL DEFAULT 'NOT_STARTED';
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS promised_ship_date date;
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS shipped_at timestamptz;
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS delivered_at timestamptz;
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS completed_at timestamptz;

ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_inventory_state_check;
ALTER TABLE orders
  ADD CONSTRAINT orders_inventory_state_check
  CHECK (inventory_state IN (
    'NONE', 'RESERVED', 'FULFILLMENT_LOCKED', 'PARTIALLY_DISPATCHED', 'EXHAUSTED', 'RELEASED'
  ));
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_fulfillment_state_check;
ALTER TABLE orders
  ADD CONSTRAINT orders_fulfillment_state_check
  CHECK (fulfillment_state IN (
    'NOT_STARTED', 'READY', 'PACKING', 'PARTIALLY_DISPATCHED', 'DISPATCHED', 'DELIVERED', 'COMPLETED'
  ));

CREATE INDEX IF NOT EXISTS orders_fulfillment_queue_idx
  ON orders(fulfillment_state, promised_ship_date, expected_ship_date)
  WHERE status = 'CONFIRMED';
CREATE INDEX IF NOT EXISTS orders_promised_ship_idx
  ON orders(promised_ship_date)
  WHERE promised_ship_date IS NOT NULL AND completed_at IS NULL;

-- Extend main-status history vocabulary for shipment and completion.
ALTER TABLE order_status_history
  DROP CONSTRAINT IF EXISTS order_status_history_event_type_check;
ALTER TABLE order_status_history
  ADD CONSTRAINT order_status_history_event_type_check
  CHECK (event_type IN (
    'SUBMITTED', 'LINES_MODIFIED', 'CANCELLED', 'ADMIN_CANCELLED',
    'PLAN_SUBMITTED', 'PLAN_ACCEPTED', 'PLAN_REJECTED',
    'PRICE_APPROVED', 'PRICE_REJECTED', 'CONFIRMED',
    'RESERVATION_EXPIRED', 'RESERVATION_EXTENDED', 'RESERVATION_RELEASED',
    'SOFT_DELETED', 'ARCHIVED',
    'SHIPPED', 'DELIVERED', 'COMPLETED'
  ));

-- Allow the V1 release path to record that funds were verified as refunded
-- (`refunded`) when no net customer funds remain (R09-Q08). The actual fund
-- and dispatch facts are enforced inside aoking_release_inventory, not by
-- this checkbox value.
ALTER TABLE order_release_requests
  DROP CONSTRAINT IF EXISTS order_release_requests_payment_verification_check;
ALTER TABLE order_release_requests
  ADD CONSTRAINT order_release_requests_payment_verification_check
  CHECK (payment_verification IN ('unpaid', 'refunded'));

-- ===========================================================================
-- Dispatch (P24): per-warehouse actual outbound records & immutable ledger
-- ===========================================================================
-- Each `shipment_dispatches` row is one actual outbound event for one warehouse
-- of one order. Lines point at the 4B-05 reservation lines; cumulative
-- effective dispatched = SUM(DISPATCH) - SUM(CORRECTION_REVERSE) and may never
-- exceed the reservation line quantity. Ledger rows are append-only and are
-- written only by the SECURITY DEFINER functions, so a replay/retry cannot
-- double-deduct on_hand or reserved.

CREATE TABLE IF NOT EXISTS shipment_dispatches (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  company_id uuid NOT NULL REFERENCES customer_companies(id),
  reservation_id uuid NOT NULL REFERENCES order_reservations(id),
  warehouse_id uuid NOT NULL REFERENCES warehouses(id),
  warehouse_code text NOT NULL CHECK (length(warehouse_code) BETWEEN 1 AND 32),
  status text NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED', 'VOIDED_BY_CORRECTION')),
  posted_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  posted_by_label text NOT NULL,
  posted_at timestamptz NOT NULL DEFAULT now(),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shipment_dispatches_order_idx
  ON shipment_dispatches(order_id, posted_at);
CREATE INDEX IF NOT EXISTS shipment_dispatches_reservation_idx
  ON shipment_dispatches(reservation_id);
CREATE INDEX IF NOT EXISTS shipment_dispatches_warehouse_idx
  ON shipment_dispatches(warehouse_id, posted_at DESC);

CREATE TABLE IF NOT EXISTS shipment_dispatch_lines (
  id uuid PRIMARY KEY,
  dispatch_id uuid NOT NULL REFERENCES shipment_dispatches(id),
  order_id uuid NOT NULL REFERENCES orders(id),
  reservation_id uuid NOT NULL REFERENCES order_reservations(id),
  reservation_line_id uuid NOT NULL REFERENCES order_reservation_lines(id),
  order_item_id uuid REFERENCES order_items(id),
  order_final_line_id uuid REFERENCES order_final_lines(id),
  sku_id uuid NOT NULL REFERENCES product_skus(id),
  product_code text NOT NULL,
  sku_code text NOT NULL,
  warehouse_id uuid NOT NULL REFERENCES warehouses(id),
  quantity integer NOT NULL CHECK (quantity > 0 AND quantity <= 1000000),
  unit_price_cents integer NOT NULL CHECK (unit_price_cents > 0 AND unit_price_cents <= 100000000),
  line_total_cents bigint NOT NULL CHECK (line_total_cents > 0 AND line_total_cents <= 9000000000000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (dispatch_id, reservation_line_id),
  CHECK (line_total_cents = unit_price_cents::bigint * quantity)
);
CREATE INDEX IF NOT EXISTS shipment_dispatch_lines_order_idx
  ON shipment_dispatch_lines(order_id);
CREATE INDEX IF NOT EXISTS shipment_dispatch_lines_reservation_line_idx
  ON shipment_dispatch_lines(reservation_line_id);

-- ===========================================================================
-- After-sales events & liability (P28; R06-Q12, R06-S01, R07-Q06/Q07)
-- ===========================================================================
-- Lightweight V1 after-sales: one case = one reported event; lines carry the
-- reported issue quantity, actual returned quantity, actual replacement
-- quantity and the final completed (handled) quantity. Stats per SKU/type use
-- each line's completed_quantity exactly once (never additive event counters).
-- Returns into stock and replacements out of stock go through approved
-- inventory corrections (see below); finance refunds remain separate.

CREATE TABLE IF NOT EXISTS after_sales_cases (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES customer_companies(id),
  order_id uuid NOT NULL REFERENCES orders(id),
  -- Current responsible salesperson snapshot at registration (for stats);
  -- visibility follows the company's current assignment (AT04).
  sales_user_id uuid NOT NULL REFERENCES internal_users(id),
  order_sales_user_id uuid REFERENCES internal_users(id),
  reported_by_type text NOT NULL CHECK (reported_by_type IN ('customer', 'internal')),
  reported_by_user_id uuid,
  reported_by_label text NOT NULL,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN (
    'OPEN', 'IN_REVIEW', 'LIABILITY_CONFIRMED', 'IN_PROGRESS', 'COMPLETED', 'REJECTED', 'CANCELLED'
  )),
  summary text NOT NULL CHECK (length(btrim(summary)) BETWEEN 1 AND 1000),
  liability_status text NOT NULL DEFAULT 'PENDING'
    CHECK (liability_status IN ('PENDING', 'CONFIRMED', 'NOT_APPLICABLE')),
  liability_owner_type text
    CHECK (liability_owner_type IS NULL OR liability_owner_type IN ('COMPANY', 'CARRIER', 'WAREHOUSE', 'INTERNAL', 'CUSTOMER', 'OTHER')),
  liability_owner_note text CHECK (liability_owner_note IS NULL OR length(liability_owner_note) <= 1000),
  liability_confirmed_by_user_id uuid REFERENCES internal_users(id),
  liability_confirmed_by_label text,
  liability_confirmed_at timestamptz,
  liability_note text CHECK (liability_note IS NULL OR length(liability_note) <= 1000),
  opened_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (reported_by_type <> 'customer' OR reported_by_user_id IS NOT NULL),
  CHECK (liability_status <> 'CONFIRMED' OR (liability_confirmed_by_user_id IS NOT NULL AND liability_confirmed_at IS NOT NULL)),
  CHECK (status NOT IN ('COMPLETED', 'REJECTED', 'CANCELLED') OR closed_at IS NOT NULL),
  CHECK (status IN ('COMPLETED', 'REJECTED', 'CANCELLED') OR closed_at IS NULL)
);
CREATE INDEX IF NOT EXISTS after_sales_cases_order_idx
  ON after_sales_cases(order_id, opened_at DESC);
CREATE INDEX IF NOT EXISTS after_sales_cases_company_idx
  ON after_sales_cases(company_id, opened_at DESC);
CREATE INDEX IF NOT EXISTS after_sales_cases_sales_idx
  ON after_sales_cases(sales_user_id, opened_at DESC);
CREATE INDEX IF NOT EXISTS after_sales_cases_status_idx
  ON after_sales_cases(status, opened_at);

CREATE TABLE IF NOT EXISTS after_sales_case_lines (
  id uuid PRIMARY KEY,
  case_id uuid NOT NULL REFERENCES after_sales_cases(id),
  order_id uuid NOT NULL REFERENCES orders(id),
  order_item_id uuid REFERENCES order_items(id),
  sku_id uuid NOT NULL REFERENCES product_skus(id),
  product_code text NOT NULL,
  sku_code text NOT NULL,
  issue_type text NOT NULL CHECK (issue_type IN (
    'EXCHANGE', 'RETURN', 'SHORT_SHIPMENT_RESHIP', 'WRONG_ITEM', 'DAMAGED', 'OTHER'
  )),
  issue_quantity integer NOT NULL CHECK (issue_quantity > 0 AND issue_quantity <= 1000000),
  -- Actuals updated only by aoking_apply_inventory_correction (quantity moved
  -- into stock / replacement shipped out of stock). `completed_quantity` is
  -- the final handled quantity for statistics (set by the service; counted
  -- once per line, never as an additive event sum).
  returned_quantity integer NOT NULL DEFAULT 0 CHECK (returned_quantity >= 0),
  replacement_quantity integer NOT NULL DEFAULT 0 CHECK (replacement_quantity >= 0),
  completed_quantity integer NOT NULL DEFAULT 0 CHECK (completed_quantity >= 0),
  unit_price_cents integer CHECK (unit_price_cents IS NULL OR (unit_price_cents > 0 AND unit_price_cents <= 100000000)),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (returned_quantity <= issue_quantity),
  CHECK (replacement_quantity <= issue_quantity),
  CHECK (completed_quantity <= issue_quantity)
);
CREATE INDEX IF NOT EXISTS after_sales_case_lines_case_idx
  ON after_sales_case_lines(case_id);
CREATE INDEX IF NOT EXISTS after_sales_case_lines_sku_idx
  ON after_sales_case_lines(sku_id, issue_type);

CREATE TABLE IF NOT EXISTS after_sales_case_events (
  id uuid PRIMARY KEY,
  case_id uuid NOT NULL REFERENCES after_sales_cases(id),
  case_line_id uuid REFERENCES after_sales_case_lines(id),
  event_type text NOT NULL CHECK (event_type IN (
    'REGISTERED', 'LIABILITY_CONFIRMED', 'RETURN_RECEIVED', 'REPLACEMENT_DISPATCHED',
    'COMPLETED', 'REJECTED', 'CANCELLED', 'NOTE_ADDED'
  )),
  quantity integer CHECK (quantity IS NULL OR quantity > 0),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_type text NOT NULL CHECK (actor_type IN ('internal', 'customer', 'system')),
  actor_id uuid,
  actor_label text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS after_sales_case_events_case_idx
  ON after_sales_case_events(case_id, created_at);

-- ===========================================================================
-- Inventory correction requests (P29; R06-Q09, R09-Q10, R09-Q15)
-- ===========================================================================
-- Manager/admin approves (`inventory.correction.approve`); an independently
-- granted inventory operator executes (`inventory.correction.execute`) via
-- aoking_apply_inventory_correction; admin is notified (mandatory outbox).
-- No stock, ledger, dispatch, return or replacement row is ever deleted or
-- overwritten: corrections append reversing/compensating entries.
-- Line kinds and their exact delta shapes (enforced by CHECK):
--   ADJUST_ON_HAND             delta_on_hand = ±quantity, delta_reserved = 0
--   REVERSE_DISPATCH           delta_on_hand = +q, delta_reserved = +q
--   RELEASE_RESERVED           delta_on_hand = 0, delta_reserved = -q
--   AFTER_SALES_RETURN_IN      delta_on_hand = +q, delta_reserved = 0
--   AFTER_SALES_REPLACEMENT_OUT delta_on_hand = -q, delta_reserved = 0

CREATE TABLE IF NOT EXISTS inventory_correction_requests (
  id uuid PRIMARY KEY,
  request_type text NOT NULL CHECK (request_type IN (
    'DISPATCH_ERROR', 'STOCK_COUNT_RESOLUTION', 'RELEASE_REMAINING_RESERVATION',
    'AFTER_SALES_RETURN', 'AFTER_SALES_REPLACEMENT', 'OTHER'
  )),
  order_id uuid REFERENCES orders(id),
  company_id uuid REFERENCES customer_companies(id),
  discrepancy_id uuid REFERENCES inventory_discrepancies(id),
  after_sales_case_id uuid REFERENCES after_sales_cases(id),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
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
  executed_at timestamptz,
  executed_by_user_id uuid REFERENCES internal_users(id),
  executed_by_label text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'PENDING' OR (decided_by_user_id IS NULL AND decided_at IS NULL)),
  CHECK (status NOT IN ('APPROVED', 'REJECTED', 'CANCELLED') OR (decided_by_user_id IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (status <> 'REJECTED' OR decision_note IS NOT NULL),
  CHECK ((executed_at IS NULL) = (executed_by_user_id IS NULL)),
  CHECK (executed_at IS NULL OR status = 'APPROVED')
);
CREATE INDEX IF NOT EXISTS inventory_correction_requests_queue_idx
  ON inventory_correction_requests(status, requested_at);
CREATE INDEX IF NOT EXISTS inventory_correction_requests_order_idx
  ON inventory_correction_requests(order_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS inventory_correction_requests_discrepancy_idx
  ON inventory_correction_requests(discrepancy_id) WHERE discrepancy_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS inventory_correction_requests_case_idx
  ON inventory_correction_requests(after_sales_case_id) WHERE after_sales_case_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS inventory_correction_lines (
  id uuid PRIMARY KEY,
  request_id uuid NOT NULL REFERENCES inventory_correction_requests(id),
  line_number integer NOT NULL CHECK (line_number > 0),
  sku_id uuid NOT NULL REFERENCES product_skus(id),
  warehouse_id uuid NOT NULL REFERENCES warehouses(id),
  line_kind text NOT NULL CHECK (line_kind IN (
    'ADJUST_ON_HAND', 'REVERSE_DISPATCH', 'RELEASE_RESERVED',
    'AFTER_SALES_RETURN_IN', 'AFTER_SALES_REPLACEMENT_OUT'
  )),
  quantity integer NOT NULL CHECK (quantity > 0 AND quantity <= 1000000),
  delta_on_hand integer NOT NULL,
  delta_reserved integer NOT NULL,
  reference_dispatch_line_id uuid REFERENCES shipment_dispatch_lines(id),
  reference_reservation_line_id uuid REFERENCES order_reservation_lines(id),
  reference_after_sales_case_line_id uuid REFERENCES after_sales_case_lines(id),
  reference_discrepancy_id uuid REFERENCES inventory_discrepancies(id),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (request_id, line_number),
  CHECK (
    (line_kind = 'ADJUST_ON_HAND' AND delta_reserved = 0 AND delta_on_hand <> 0 AND quantity = abs(delta_on_hand))
    OR (line_kind = 'REVERSE_DISPATCH' AND delta_on_hand = quantity AND delta_reserved = quantity AND reference_dispatch_line_id IS NOT NULL)
    OR (line_kind = 'RELEASE_RESERVED' AND delta_on_hand = 0 AND delta_reserved = -quantity AND reference_reservation_line_id IS NOT NULL)
    OR (line_kind = 'AFTER_SALES_RETURN_IN' AND delta_on_hand = quantity AND delta_reserved = 0 AND reference_after_sales_case_line_id IS NOT NULL)
    OR (line_kind = 'AFTER_SALES_REPLACEMENT_OUT' AND delta_on_hand = -quantity AND delta_reserved = 0 AND reference_after_sales_case_line_id IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS inventory_correction_lines_request_idx
  ON inventory_correction_lines(request_id, line_number);
CREATE INDEX IF NOT EXISTS inventory_correction_lines_sku_idx
  ON inventory_correction_lines(sku_id, warehouse_id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'inventory_discrepancies_resolution_correction_fk'
       AND conrelid = 'inventory_discrepancies'::regclass
  ) THEN
    ALTER TABLE inventory_discrepancies
      ADD CONSTRAINT inventory_discrepancies_resolution_correction_fk
      FOREIGN KEY (resolution_correction_id) REFERENCES inventory_correction_requests(id);
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- Dispatch ledger (append-only; written only by aoking_dispatch_inventory /
-- aoking_apply_inventory_correction)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS shipment_dispatch_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dispatch_id uuid NOT NULL REFERENCES shipment_dispatches(id),
  dispatch_line_id uuid NOT NULL REFERENCES shipment_dispatch_lines(id),
  correction_line_id uuid REFERENCES inventory_correction_lines(id),
  order_id uuid NOT NULL REFERENCES orders(id),
  reservation_id uuid NOT NULL REFERENCES order_reservations(id),
  reservation_line_id uuid NOT NULL REFERENCES order_reservation_lines(id),
  sku_id uuid NOT NULL REFERENCES product_skus(id),
  warehouse_id uuid NOT NULL REFERENCES warehouses(id),
  action text NOT NULL CHECK (action IN ('DISPATCH', 'CORRECTION_REVERSE')),
  quantity integer NOT NULL CHECK (quantity > 0 AND quantity <= 1000000),
  on_hand_before integer NOT NULL CHECK (on_hand_before >= 0),
  on_hand_after integer NOT NULL CHECK (on_hand_after >= 0),
  reserved_before integer NOT NULL CHECK (reserved_before >= 0),
  reserved_after integer NOT NULL CHECK (reserved_after >= 0),
  version_after bigint NOT NULL CHECK (version_after > 0),
  actor_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (action <> 'DISPATCH' OR correction_line_id IS NULL),
  CHECK (action <> 'CORRECTION_REVERSE' OR correction_line_id IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS shipment_dispatch_ledger_one_dispatch
  ON shipment_dispatch_ledger(dispatch_line_id) WHERE action = 'DISPATCH';
CREATE UNIQUE INDEX IF NOT EXISTS shipment_dispatch_ledger_one_reverse
  ON shipment_dispatch_ledger(correction_line_id)
  WHERE action = 'CORRECTION_REVERSE';
CREATE INDEX IF NOT EXISTS shipment_dispatch_ledger_reservation_line_idx
  ON shipment_dispatch_ledger(reservation_line_id);
CREATE INDEX IF NOT EXISTS shipment_dispatch_ledger_order_idx
  ON shipment_dispatch_ledger(order_id, created_at);

-- ---------------------------------------------------------------------------
-- Correction ledger (append-only; one row per applied correction line)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS inventory_correction_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  correction_request_id uuid NOT NULL REFERENCES inventory_correction_requests(id),
  correction_line_id uuid NOT NULL UNIQUE REFERENCES inventory_correction_lines(id),
  order_id uuid,
  sku_id uuid NOT NULL REFERENCES product_skus(id),
  warehouse_id uuid NOT NULL REFERENCES warehouses(id),
  line_kind text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  delta_on_hand integer NOT NULL,
  delta_reserved integer NOT NULL,
  on_hand_before integer NOT NULL CHECK (on_hand_before >= 0),
  on_hand_after integer NOT NULL CHECK (on_hand_after >= 0),
  unsellable_before integer NOT NULL CHECK (unsellable_before >= 0),
  unsellable_after integer NOT NULL CHECK (unsellable_after >= 0),
  reserved_before integer NOT NULL CHECK (reserved_before >= 0),
  reserved_after integer NOT NULL CHECK (reserved_after >= 0),
  version_after bigint NOT NULL CHECK (version_after > 0),
  dispatch_ledger_id uuid REFERENCES shipment_dispatch_ledger(id),
  actor_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inventory_correction_ledger_request_idx
  ON inventory_correction_ledger(correction_request_id);
CREATE INDEX IF NOT EXISTS inventory_correction_ledger_sku_idx
  ON inventory_correction_ledger(sku_id, warehouse_id, created_at DESC);

-- ===========================================================================
-- P25 · Packing cartons (whole cartons, tail cartons, mixed SKUs)
-- ===========================================================================
-- Carton facts are drafts until PACKED; once the order is dispatched the
-- packing snapshot is frozen for documents. `measured_weight_kg` (actual
-- weighing) takes precedence over computed gross weight when present. CBM is
-- generated from cm dimensions (cm³ / 1,000,000) so it cannot drift. Totals
-- are validated against order/dispatch quantities inside the service
-- transaction; no weight or quantity may be fabricated.

CREATE TABLE IF NOT EXISTS packing_cartons (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  carton_no text NOT NULL CHECK (length(btrim(carton_no)) BETWEEN 1 AND 64),
  carton_type text NOT NULL CHECK (carton_type IN ('FULL', 'TAIL', 'MIXED')),
  sort_order integer NOT NULL DEFAULT 0,
  length_cm numeric(8, 2) CHECK (length_cm IS NULL OR (length_cm > 0 AND length_cm <= 1000)),
  width_cm numeric(8, 2) CHECK (width_cm IS NULL OR (width_cm > 0 AND width_cm <= 1000)),
  height_cm numeric(8, 2) CHECK (height_cm IS NULL OR (height_cm > 0 AND height_cm <= 1000)),
  cbm numeric GENERATED ALWAYS AS (length_cm * width_cm * height_cm / 1000000.0) STORED,
  gross_weight_kg numeric(10, 3) CHECK (gross_weight_kg IS NULL OR (gross_weight_kg > 0 AND gross_weight_kg <= 100000)),
  net_weight_kg numeric(10, 3) CHECK (net_weight_kg IS NULL OR (net_weight_kg > 0 AND net_weight_kg <= 100000)),
  measured_weight_kg numeric(10, 3) CHECK (measured_weight_kg IS NULL OR (measured_weight_kg > 0 AND measured_weight_kg <= 100000)),
  shipping_marks text NOT NULL DEFAULT '' CHECK (length(shipping_marks) <= 500),
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PACKED', 'CANCELLED')),
  created_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  updated_by_user_id uuid REFERENCES internal_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, carton_no),
  CHECK (gross_weight_kg IS NULL OR net_weight_kg IS NULL OR gross_weight_kg >= net_weight_kg),
  CHECK (status <> 'PACKED' OR (
    length_cm IS NOT NULL AND width_cm IS NOT NULL AND height_cm IS NOT NULL
    AND gross_weight_kg IS NOT NULL AND net_weight_kg IS NOT NULL
  ))
);
CREATE INDEX IF NOT EXISTS packing_cartons_order_idx
  ON packing_cartons(order_id, sort_order, carton_no);

CREATE TABLE IF NOT EXISTS packing_carton_items (
  id uuid PRIMARY KEY,
  carton_id uuid NOT NULL REFERENCES packing_cartons(id),
  order_id uuid NOT NULL REFERENCES orders(id),
  sku_id uuid NOT NULL REFERENCES product_skus(id),
  order_item_id uuid REFERENCES order_items(id),
  quantity integer NOT NULL CHECK (quantity > 0 AND quantity <= 1000000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (carton_id, sku_id)
);
CREATE INDEX IF NOT EXISTS packing_carton_items_order_idx
  ON packing_carton_items(order_id, sku_id);

-- ===========================================================================
-- P26 · Document templates/versions, required-doc rules, order documents
-- ===========================================================================
-- Admin configures templates (`fulfillment.template.manage`); manager maintains
-- business default information (`fulfillment.defaults.manage`, non-secret).
-- Required documents per shipping method are configured by admin. Issued
-- document versions are immutable (snapshot + digest); changes create a new
-- version that supersedes the old one. CI goods amounts must match the
-- approved order snapshot. Only documents explicitly published to the customer
-- (`published_to_customer = true`, status ISSUED/SUPERSEDED) are downloadable by
-- the order's company; drafts and internal attachments are never exposed.

CREATE TABLE IF NOT EXISTS document_templates (
  id uuid PRIMARY KEY,
  doc_type text NOT NULL CHECK (doc_type IN ('PI', 'CI', 'PL')),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  active boolean NOT NULL DEFAULT true,
  created_by_user_id uuid REFERENCES internal_users(id),
  updated_by_user_id uuid REFERENCES internal_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS document_templates_type_idx
  ON document_templates(doc_type, active);

CREATE TABLE IF NOT EXISTS document_template_versions (
  id uuid PRIMARY KEY,
  template_id uuid NOT NULL REFERENCES document_templates(id),
  version integer NOT NULL CHECK (version > 0),
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED', 'RETIRED')),
  body_format text NOT NULL DEFAULT 'HTML' CHECK (body_format IN ('HTML', 'TEXT')),
  body_template text NOT NULL CHECK (length(body_template) BETWEEN 1 AND 200000),
  checksum text NOT NULL CHECK (checksum ~ '^[a-f0-9]{64}$'),
  change_note text NOT NULL DEFAULT '' CHECK (length(change_note) <= 1000),
  published_by_user_id uuid REFERENCES internal_users(id),
  published_by_label text,
  published_at timestamptz,
  created_by_user_id uuid REFERENCES internal_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (template_id, version),
  CHECK (status = 'DRAFT' OR (published_by_user_id IS NOT NULL AND published_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS document_template_versions_template_idx
  ON document_template_versions(template_id, version DESC);

CREATE TABLE IF NOT EXISTS document_required_rules (
  id uuid PRIMARY KEY,
  shipping_method text NOT NULL CHECK (shipping_method IN ('Express', 'Air', 'Sea', 'Customer Pickup', 'Other')),
  doc_type text NOT NULL CHECK (doc_type IN ('PI', 'CI', 'PL')),
  required boolean NOT NULL DEFAULT true,
  active boolean NOT NULL DEFAULT true,
  updated_by_user_id uuid REFERENCES internal_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shipping_method, doc_type)
);

CREATE TABLE IF NOT EXISTS order_documents (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  company_id uuid NOT NULL REFERENCES customer_companies(id),
  doc_type text NOT NULL CHECK (doc_type IN ('PI', 'CI', 'PL')),
  version integer NOT NULL CHECK (version > 0),
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'ISSUED', 'SUPERSEDED', 'CANCELLED')),
  document_no text NOT NULL CHECK (length(btrim(document_no)) BETWEEN 1 AND 80),
  template_version_id uuid REFERENCES document_template_versions(id),
  -- Immutable full content snapshot (order/final lines/prices, consignee,
  -- exporter, bank refs, packing/customs facts, terms). Drafts may be edited
  -- only before ISSUED; after ISSUED any change creates a new version.
  snapshot jsonb NOT NULL,
  snapshot_digest text NOT NULL CHECK (snapshot_digest ~ '^[a-f0-9]{64}$'),
  storage_key text CHECK (storage_key IS NULL OR length(storage_key) <= 500),
  storage_mime_type text CHECK (storage_mime_type IS NULL OR storage_mime_type IN ('application/pdf', 'text/html')),
  storage_byte_size integer CHECK (storage_byte_size IS NULL OR (storage_byte_size > 0 AND storage_byte_size <= 20971520)),
  checksum text CHECK (checksum IS NULL OR checksum ~ '^[a-f0-9]{64}$'),
  issued_by_user_id uuid REFERENCES internal_users(id),
  issued_by_label text,
  issued_at timestamptz,
  published_to_customer boolean NOT NULL DEFAULT false,
  published_at timestamptz,
  published_by_user_id uuid REFERENCES internal_users(id),
  supersedes_document_id uuid REFERENCES order_documents(id),
  created_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, doc_type, version),
  CHECK (status <> 'ISSUED' OR (issued_by_user_id IS NOT NULL AND issued_at IS NOT NULL)),
  CHECK (status NOT IN ('SUPERSEDED', 'CANCELLED') OR issued_at IS NOT NULL),
  CHECK (published_to_customer = false OR (status IN ('ISSUED', 'SUPERSEDED') AND published_at IS NOT NULL AND published_by_user_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS order_documents_order_idx
  ON order_documents(order_id, doc_type, version DESC);
CREATE INDEX IF NOT EXISTS order_documents_customer_idx
  ON order_documents(company_id, doc_type, published_at DESC)
  WHERE published_to_customer;

-- Manager-maintained business default information for documents (exporter /
-- consignor / notify party / bank reference / default terms). Non-secret only;
-- credentials never live here.
CREATE TABLE IF NOT EXISTS business_defaults (
  key text PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_.]{1,63}$'),
  value jsonb NOT NULL,
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  updated_by_user_id uuid REFERENCES internal_users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ===========================================================================
-- P27 · Logistics, history, delivery evidence and fulfilment events
-- ===========================================================================
-- The responsible salesperson updates transport/carrier/forwarder/tracking/
-- ETA manually; every change appends history. Delivery is completed only by
-- the customer's confirmation or by internal staff with real signed evidence;
-- there is no timeout auto-complete. Editing logistics never edits dispatch or
-- inventory ledgers.

CREATE TABLE IF NOT EXISTS order_logistics (
  order_id uuid PRIMARY KEY REFERENCES orders(id),
  transport_mode text NOT NULL CHECK (transport_mode IN ('Express', 'Air', 'Sea', 'Customer Pickup', 'Other')),
  carrier text NOT NULL DEFAULT '' CHECK (length(carrier) <= 120),
  forwarder text NOT NULL DEFAULT '' CHECK (length(forwarder) <= 120),
  tracking_no text NOT NULL DEFAULT '' CHECK (length(tracking_no) <= 120),
  tracking_url text CHECK (tracking_url IS NULL OR (length(tracking_url) <= 500 AND tracking_url ~ '^https?://')),
  eta_date date,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'IN_TRANSIT', 'DELIVERED', 'EXCEPTION')),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_by_user_id uuid REFERENCES internal_users(id),
  updated_by_label text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS order_logistics_history (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  version integer NOT NULL CHECK (version > 0),
  changed_fields text[] NOT NULL DEFAULT '{}'::text[],
  before_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  after_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_type text NOT NULL CHECK (actor_type IN ('internal', 'system')),
  actor_id uuid,
  actor_label text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, version)
);
CREATE INDEX IF NOT EXISTS order_logistics_history_order_idx
  ON order_logistics_history(order_id, version DESC);

CREATE TABLE IF NOT EXISTS delivery_evidence (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  company_id uuid NOT NULL REFERENCES customer_companies(id),
  evidence_type text NOT NULL CHECK (evidence_type IN ('CUSTOMER_CONFIRMATION', 'SIGNED_POD', 'COURIER_PROOF', 'OTHER')),
  confirmed_by_type text NOT NULL CHECK (confirmed_by_type IN ('customer', 'internal')),
  customer_user_id uuid REFERENCES customer_users(id),
  internal_user_id uuid REFERENCES internal_users(id),
  actor_label text NOT NULL,
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 1000),
  file_storage_key text CHECK (file_storage_key IS NULL OR length(file_storage_key) <= 500),
  file_mime_type text CHECK (file_mime_type IS NULL OR file_mime_type IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  file_byte_size integer CHECK (file_byte_size IS NULL OR (file_byte_size > 0 AND file_byte_size <= 10485760)),
  file_sha256 text CHECK (file_sha256 IS NULL OR file_sha256 ~ '^[a-f0-9]{64}$'),
  captured_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (confirmed_by_type = 'customer' AND customer_user_id IS NOT NULL AND internal_user_id IS NULL)
    OR (confirmed_by_type = 'internal' AND internal_user_id IS NOT NULL AND customer_user_id IS NULL)
  ),
  CHECK (evidence_type <> 'CUSTOMER_CONFIRMATION' OR confirmed_by_type = 'customer'),
  -- Internal completion must be backed by real signed/acceptance evidence.
  CHECK (confirmed_by_type <> 'internal' OR (file_storage_key IS NOT NULL AND file_sha256 IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS delivery_evidence_order_idx
  ON delivery_evidence(order_id, created_at DESC);

CREATE TABLE IF NOT EXISTS order_fulfillment_events (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  company_id uuid NOT NULL REFERENCES customer_companies(id),
  event_type text NOT NULL CHECK (length(event_type) BETWEEN 1 AND 80),
  from_inventory_state text,
  to_inventory_state text,
  from_fulfillment_state text,
  to_fulfillment_state text,
  dispatch_id uuid REFERENCES shipment_dispatches(id),
  warehouse_id uuid REFERENCES warehouses(id),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_type text NOT NULL CHECK (actor_type IN ('internal', 'customer', 'system')),
  actor_id uuid,
  actor_label text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_fulfillment_events_order_idx
  ON order_fulfillment_events(order_id, created_at);
CREATE INDEX IF NOT EXISTS order_fulfillment_events_type_idx
  ON order_fulfillment_events(event_type, created_at DESC);

-- ===========================================================================
-- Inventory movement vocabulary + reference columns
-- ===========================================================================
ALTER TABLE inventory_movements
  DROP CONSTRAINT IF EXISTS inventory_movements_movement_type_check;
ALTER TABLE inventory_movements
  ADD CONSTRAINT inventory_movements_movement_type_check
  CHECK (movement_type IN (
    'initial', 'adjustment', 'import', 'reserve', 'release', 'dispatch', 'return', 'correction'
  ));

ALTER TABLE inventory_movements
  ADD COLUMN IF NOT EXISTS dispatch_id uuid REFERENCES shipment_dispatches(id);
ALTER TABLE inventory_movements
  ADD COLUMN IF NOT EXISTS dispatch_line_id uuid REFERENCES shipment_dispatch_lines(id);
ALTER TABLE inventory_movements
  ADD COLUMN IF NOT EXISTS correction_request_id uuid REFERENCES inventory_correction_requests(id);
ALTER TABLE inventory_movements
  ADD COLUMN IF NOT EXISTS correction_line_id uuid REFERENCES inventory_correction_lines(id);
ALTER TABLE inventory_movements
  ADD COLUMN IF NOT EXISTS after_sales_case_line_id uuid REFERENCES after_sales_case_lines(id);

CREATE INDEX IF NOT EXISTS inventory_movements_dispatch_idx
  ON inventory_movements(dispatch_id) WHERE dispatch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS inventory_movements_correction_idx
  ON inventory_movements(correction_request_id) WHERE correction_request_id IS NOT NULL;

-- ===========================================================================
-- SECURITY DEFINER function 1: aoking_dispatch_inventory
-- ===========================================================================
-- Deducts the ACTUAL outbound quantity from on_hand and reserved for one
-- dispatch line, validating: dispatch header/line consistency, order state
-- (CONFIRMED, financial_state SETTLED, risk_state NORMAL, no ACTIVE risk
-- freeze), reservation fulfilment lock, reservation line ownership,
-- cumulative dispatched <= reserved line quantity, expected inventory version
-- and reserved value, and the 004 DB stock invariants. Writes exactly one
-- dispatch ledger row (unique per dispatch line) and one 'dispatch' inventory
-- movement. The service updates order dimensions/status/events in the same
-- transaction after each line succeeds.

CREATE OR REPLACE FUNCTION aoking_dispatch_inventory(
  p_dispatch_id uuid,
  p_dispatch_line_id uuid,
  p_expected_inventory_version bigint,
  p_expected_reserved integer,
  p_actor_id uuid
) RETURNS TABLE(
  out_on_hand_before integer,
  out_on_hand_after integer,
  out_reserved_before integer,
  out_reserved_after integer,
  out_version_after bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_actor_label text;
  v_dispatch_status text;
  v_dispatch_order_id uuid;
  v_dispatch_reservation_id uuid;
  v_dispatch_warehouse_id uuid;
  v_line_order_id uuid;
  v_line_reservation_id uuid;
  v_line_reservation_line_id uuid;
  v_line_sku_id uuid;
  v_line_warehouse_id uuid;
  v_line_quantity integer;
  v_order_status text;
  v_financial_state text;
  v_risk_state text;
  v_inventory_state text;
  v_fulfillment_state text;
  v_reservation_status text;
  v_reservation_locked_at timestamptz;
  v_rl_quantity integer;
  v_rl_sku_id uuid;
  v_rl_warehouse_id uuid;
  v_dispatched integer;
  v_on_hand integer;
  v_reserved integer;
  v_unsellable integer;
  v_version bigint;
  v_on_hand_after integer;
  v_reserved_after integer;
  v_ledger_id uuid;
BEGIN
  IF p_actor_id IS NULL THEN
    RAISE EXCEPTION 'invalid_actor';
  END IF;
  SELECT COALESCE(iu.name, iu.email)
    INTO v_actor_label
    FROM internal_users iu
   WHERE iu.id = p_actor_id AND iu.status = 'active';
  IF v_actor_label IS NULL THEN
    RAISE EXCEPTION 'invalid_actor';
  END IF;

  SELECT d.status, d.order_id, d.reservation_id, d.warehouse_id
    INTO v_dispatch_status, v_dispatch_order_id, v_dispatch_reservation_id, v_dispatch_warehouse_id
    FROM shipment_dispatches d
   WHERE d.id = p_dispatch_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'dispatch_not_found';
  END IF;
  IF v_dispatch_status <> 'POSTED' THEN
    RAISE EXCEPTION 'dispatch_not_posted';
  END IF;

  SELECT l.order_id, l.reservation_id, l.reservation_line_id, l.sku_id,
         l.warehouse_id, l.quantity
    INTO v_line_order_id, v_line_reservation_id, v_line_reservation_line_id,
         v_line_sku_id, v_line_warehouse_id, v_line_quantity
    FROM shipment_dispatch_lines l
   WHERE l.id = p_dispatch_line_id AND l.dispatch_id = p_dispatch_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'dispatch_line_not_found';
  END IF;
  IF v_line_order_id <> v_dispatch_order_id
     OR v_line_reservation_id <> v_dispatch_reservation_id
     OR v_line_warehouse_id <> v_dispatch_warehouse_id
     OR v_line_quantity IS NULL OR v_line_quantity <= 0 THEN
    RAISE EXCEPTION 'dispatch_line_mismatch';
  END IF;

  -- Canonical lock order for V1 dispatch: order -> reservation -> inventory.
  SELECT o.status, o.financial_state, o.risk_state, o.inventory_state, o.fulfillment_state
    INTO v_order_status, v_financial_state, v_risk_state, v_inventory_state, v_fulfillment_state
    FROM orders o
   WHERE o.id = v_line_order_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found';
  END IF;
  IF v_order_status <> 'CONFIRMED' THEN
    RAISE EXCEPTION 'order_not_dispatchable';
  END IF;
  IF v_financial_state <> 'SETTLED' THEN
    RAISE EXCEPTION 'order_not_settled';
  END IF;
  IF v_risk_state <> 'NORMAL' OR EXISTS (
    SELECT 1 FROM order_risk_freezes f
     WHERE f.order_id = v_line_order_id AND f.status = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'order_risk_frozen';
  END IF;
  IF v_inventory_state NOT IN ('FULFILLMENT_LOCKED', 'PARTIALLY_DISPATCHED')
     OR v_fulfillment_state NOT IN ('READY', 'PACKING', 'PARTIALLY_DISPATCHED') THEN
    RAISE EXCEPTION 'order_not_ready_for_dispatch';
  END IF;

  SELECT r.status, r.fulfillment_locked_at
    INTO v_reservation_status, v_reservation_locked_at
    FROM order_reservations r
   WHERE r.id = v_line_reservation_id AND r.order_id = v_line_order_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'reservation_not_found';
  END IF;
  IF v_reservation_status NOT IN ('ACTIVE', 'EXPIRED') THEN
    RAISE EXCEPTION 'reservation_not_active';
  END IF;
  IF v_reservation_locked_at IS NULL THEN
    RAISE EXCEPTION 'reservation_not_fulfillment_locked';
  END IF;

  SELECT rl.quantity, rl.sku_id, rl.warehouse_id
    INTO v_rl_quantity, v_rl_sku_id, v_rl_warehouse_id
    FROM order_reservation_lines rl
   WHERE rl.id = v_line_reservation_line_id
     AND rl.reservation_id = v_line_reservation_id
     AND rl.order_id = v_line_order_id
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'reservation_line_not_found';
  END IF;
  IF v_rl_sku_id <> v_line_sku_id OR v_rl_warehouse_id <> v_line_warehouse_id THEN
    RAISE EXCEPTION 'reservation_line_mismatch';
  END IF;

  SELECT COALESCE(SUM(CASE WHEN dl.action = 'DISPATCH' THEN dl.quantity ELSE -dl.quantity END), 0)::int
    INTO v_dispatched
    FROM shipment_dispatch_ledger dl
   WHERE dl.reservation_line_id = v_line_reservation_line_id;
  IF v_dispatched + v_line_quantity > v_rl_quantity THEN
    RAISE EXCEPTION 'dispatch_exceeds_reservation';
  END IF;

  SELECT b.on_hand, b.reserved, b.unsellable, b.version
    INTO v_on_hand, v_reserved, v_unsellable, v_version
    FROM inventory_balances b
   WHERE b.sku_id = v_line_sku_id AND b.warehouse_id = v_line_warehouse_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'inventory_not_found';
  END IF;
  IF v_version <> p_expected_inventory_version OR v_reserved <> p_expected_reserved THEN
    RAISE EXCEPTION 'inventory_conflict';
  END IF;
  IF v_reserved < v_line_quantity THEN
    RAISE EXCEPTION 'reserved_insufficient';
  END IF;
  IF v_on_hand < v_line_quantity THEN
    RAISE EXCEPTION 'on_hand_insufficient';
  END IF;

  v_on_hand_after := v_on_hand - v_line_quantity;
  v_reserved_after := v_reserved - v_line_quantity;
  IF v_on_hand_after < 0 OR v_reserved_after < 0
     OR v_on_hand_after < v_reserved_after + v_unsellable THEN
    RAISE EXCEPTION 'inventory_invariant_violation';
  END IF;

  INSERT INTO shipment_dispatch_ledger
    (dispatch_id, dispatch_line_id, order_id, reservation_id, reservation_line_id,
     sku_id, warehouse_id, action, quantity, on_hand_before, on_hand_after,
     reserved_before, reserved_after, version_after, actor_id)
  VALUES
    (p_dispatch_id, p_dispatch_line_id, v_line_order_id, v_line_reservation_id,
     v_line_reservation_line_id, v_line_sku_id, v_line_warehouse_id, 'DISPATCH',
     v_line_quantity, v_on_hand, v_on_hand_after, v_reserved, v_reserved_after,
     v_version + 1, p_actor_id)
  ON CONFLICT (dispatch_line_id) WHERE action = 'DISPATCH' DO NOTHING
  RETURNING id INTO v_ledger_id;
  IF v_ledger_id IS NULL THEN
    RAISE EXCEPTION 'dispatch_already_applied';
  END IF;

  UPDATE inventory_balances
     SET on_hand = v_on_hand_after,
         reserved = v_reserved_after,
         version = v_version + 1,
         updated_at = now(),
         updated_by = p_actor_id
   WHERE sku_id = v_line_sku_id AND warehouse_id = v_line_warehouse_id;

  INSERT INTO inventory_movements
    (id, sku_id, warehouse_id, movement_type, delta_on_hand, delta_unsellable,
     on_hand_before, on_hand_after, unsellable_before, unsellable_after,
     reserved_before, reserved_after, reason, actor_type, actor_id, actor_label,
     dispatch_id, dispatch_line_id)
  VALUES
    (gen_random_uuid(), v_line_sku_id, v_line_warehouse_id, 'dispatch',
     -v_line_quantity, 0, v_on_hand, v_on_hand_after, v_unsellable, v_unsellable,
     v_reserved, v_reserved_after, 'dispatch', 'internal', p_actor_id, v_actor_label,
     p_dispatch_id, p_dispatch_line_id);

  out_on_hand_before := v_on_hand;
  out_on_hand_after := v_on_hand_after;
  out_reserved_before := v_reserved;
  out_reserved_after := v_reserved_after;
  out_version_after := v_version + 1;
  RETURN NEXT;
END;
$$;

-- ===========================================================================
-- SECURITY DEFINER function 2: aoking_apply_inventory_correction
-- ===========================================================================
-- Applies an APPROVED correction request exactly once. Locks all involved
-- balances in (sku_id, warehouse_id) order, then applies lines in
-- line_number order with per-line invariant checks. Line semantics:
--   ADJUST_ON_HAND              on_hand ± q; validates latest balance.
--   REVERSE_DISPATCH            restores on_hand + reserved and appends a
--                               CORRECTION_REVERSE dispatch ledger row.
--   RELEASE_RESERVED            releases only remaining reserved stock for a
--                               reservation line (never > reserved remaining),
--                               appends the 007 reservation release ledger row;
--                               requires no ACTIVE settlement, no pending
--                               overpayment, and financial_state not SETTLED /
--                               OVERPAID_PENDING_REFUND (admin/manager
--                               resolution for partial dispatch or cancellation
--                               after refunds).
--   AFTER_SALES_RETURN_IN       on_hand + q; increments line returned_quantity.
--   AFTER_SALES_REPLACEMENT_OUT on_hand - q; increments replacement_quantity;
--                               never consumes reserved stock.
-- Every line writes one inventory_correction_ledger row (unique per line) and
-- one inventory_movements row. Marks the request executed in the same call.

CREATE OR REPLACE FUNCTION aoking_apply_inventory_correction(
  p_correction_request_id uuid,
  p_actor_id uuid
) RETURNS TABLE(
  out_correction_line_id uuid,
  out_on_hand_before integer,
  out_on_hand_after integer,
  out_reserved_before integer,
  out_reserved_after integer,
  out_unsellable_before integer,
  out_unsellable_after integer,
  out_version_after bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_actor_label text;
  v_req record;
  v_lock record;
  v_line record;
  v_on_hand integer;
  v_reserved integer;
  v_unsellable integer;
  v_version bigint;
  v_delta_oh integer;
  v_delta_res integer;
  v_on_hand_after integer;
  v_reserved_after integer;
  v_ledger_id uuid;
  v_dispatch_ledger_id uuid;
  v_movement_type text;
  v_dispatch_id uuid;
  v_dispatch_line_id uuid;
  v_case_line_id uuid;
  -- scalar reference values (kept as scalars so each branch is unambiguous)
  v_disc_sku_id uuid;
  v_disc_warehouse_id uuid;
  v_disc_status text;
  v_dl_id uuid;
  v_dl_dispatch_id uuid;
  v_dl_order_id uuid;
  v_dl_reservation_id uuid;
  v_dl_reservation_line_id uuid;
  v_dl_sku_id uuid;
  v_dl_warehouse_id uuid;
  v_dl_quantity integer;
  v_res_status text;
  v_rl_id uuid;
  v_rl_reservation_id uuid;
  v_rl_order_id uuid;
  v_rl_quantity integer;
  v_rl_sku_id uuid;
  v_rl_warehouse_id uuid;
  v_rel_res_status text;
  v_asl_id uuid;
  v_asl_case_id uuid;
  v_asl_order_id uuid;
  v_asl_sku_id uuid;
  v_asl_issue_quantity integer;
  v_asl_returned_quantity integer;
  v_asl_replacement_quantity integer;
  v_case_status text;
  v_existing integer;
  v_remaining integer;
  v_eff_goods bigint;
  v_eff_overpay bigint;
  v_fin_state text;
  v_res_ledger_id uuid;
  v_line_count integer;
BEGIN
  IF p_actor_id IS NULL THEN
    RAISE EXCEPTION 'invalid_actor';
  END IF;
  SELECT COALESCE(iu.name, iu.email)
    INTO v_actor_label
    FROM internal_users iu
   WHERE iu.id = p_actor_id AND iu.status = 'active';
  IF v_actor_label IS NULL THEN
    RAISE EXCEPTION 'invalid_actor';
  END IF;

  SELECT r.*
    INTO v_req
    FROM inventory_correction_requests r
   WHERE r.id = p_correction_request_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'correction_not_found';
  END IF;
  IF v_req.status <> 'APPROVED' THEN
    RAISE EXCEPTION 'correction_not_approved';
  END IF;
  IF v_req.executed_at IS NOT NULL THEN
    RAISE EXCEPTION 'correction_already_executed';
  END IF;

  SELECT COUNT(*)::int INTO v_line_count
    FROM inventory_correction_lines cl
   WHERE cl.request_id = p_correction_request_id;
  IF v_line_count = 0 THEN
    RAISE EXCEPTION 'correction_empty';
  END IF;

  -- Lock every touched balance in a deterministic order before applying lines.
  FOR v_lock IN
    SELECT DISTINCT cl.sku_id, cl.warehouse_id
      FROM inventory_correction_lines cl
     WHERE cl.request_id = p_correction_request_id
     ORDER BY cl.sku_id, cl.warehouse_id
  LOOP
    PERFORM 1
      FROM inventory_balances b
     WHERE b.sku_id = v_lock.sku_id AND b.warehouse_id = v_lock.warehouse_id
     FOR UPDATE;
  END LOOP;

  FOR v_line IN
    SELECT cl.*
      FROM inventory_correction_lines cl
     WHERE cl.request_id = p_correction_request_id
     ORDER BY cl.line_number
  LOOP
    v_delta_oh := v_line.delta_on_hand;
    v_delta_res := v_line.delta_reserved;
    v_dispatch_ledger_id := NULL;
    v_dispatch_id := NULL;
    v_dispatch_line_id := NULL;
    v_case_line_id := NULL;
    v_movement_type := 'correction';

    SELECT b.on_hand, b.reserved, b.unsellable, b.version
      INTO v_on_hand, v_reserved, v_unsellable, v_version
      FROM inventory_balances b
     WHERE b.sku_id = v_line.sku_id AND b.warehouse_id = v_line.warehouse_id
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'inventory_not_found';
    END IF;

    IF v_line.line_kind = 'ADJUST_ON_HAND' THEN
      IF v_line.reference_discrepancy_id IS NOT NULL THEN
        SELECT d.sku_id, d.warehouse_id, d.status
          INTO v_disc_sku_id, v_disc_warehouse_id, v_disc_status
          FROM inventory_discrepancies d
         WHERE d.id = v_line.reference_discrepancy_id
         FOR SHARE;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'discrepancy_not_found';
        END IF;
        IF v_disc_sku_id <> v_line.sku_id OR v_disc_warehouse_id <> v_line.warehouse_id THEN
          RAISE EXCEPTION 'correction_reference_mismatch';
        END IF;
        IF v_disc_status <> 'OPEN' THEN
          RAISE EXCEPTION 'discrepancy_not_open';
        END IF;
      ELSIF v_req.request_type = 'STOCK_COUNT_RESOLUTION' THEN
        RAISE EXCEPTION 'correction_reference_mismatch';
      END IF;
      IF v_req.discrepancy_id IS NOT NULL
         AND v_line.reference_discrepancy_id IS DISTINCT FROM v_req.discrepancy_id THEN
        RAISE EXCEPTION 'correction_reference_mismatch';
      END IF;

    ELSIF v_line.line_kind = 'REVERSE_DISPATCH' THEN
      SELECT dl.id, dl.dispatch_id, dl.order_id, dl.reservation_id,
             dl.reservation_line_id, dl.sku_id, dl.warehouse_id, dl.quantity
        INTO v_dl_id, v_dl_dispatch_id, v_dl_order_id, v_dl_reservation_id,
             v_dl_reservation_line_id, v_dl_sku_id, v_dl_warehouse_id, v_dl_quantity
        FROM shipment_dispatch_lines dl
       WHERE dl.id = v_line.reference_dispatch_line_id
       FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'dispatch_line_not_found';
      END IF;
      IF v_dl_sku_id <> v_line.sku_id OR v_dl_warehouse_id <> v_line.warehouse_id
         OR v_dl_quantity <> v_line.quantity THEN
        RAISE EXCEPTION 'correction_reference_mismatch';
      END IF;
      IF v_req.order_id IS NULL OR v_dl_order_id <> v_req.order_id THEN
        RAISE EXCEPTION 'correction_reference_mismatch';
      END IF;
      SELECT r.status INTO v_res_status
        FROM order_reservations r
       WHERE r.id = v_dl_reservation_id AND r.order_id = v_dl_order_id
       FOR SHARE;
      IF NOT FOUND OR v_res_status NOT IN ('ACTIVE', 'EXPIRED') THEN
        RAISE EXCEPTION 'reservation_not_reversible';
      END IF;
      SELECT COALESCE(SUM(CASE WHEN dl2.action = 'DISPATCH' THEN dl2.quantity ELSE -dl2.quantity END), 0)::int
        INTO v_existing
        FROM shipment_dispatch_ledger dl2
       WHERE dl2.reservation_line_id = v_dl_reservation_line_id;
      IF v_existing < v_line.quantity THEN
        RAISE EXCEPTION 'dispatch_not_reversible';
      END IF;
      v_dispatch_id := v_dl_dispatch_id;
      v_dispatch_line_id := v_dl_id;

    ELSIF v_line.line_kind = 'RELEASE_RESERVED' THEN
      SELECT rl.id, rl.reservation_id, rl.order_id, rl.quantity, rl.sku_id, rl.warehouse_id
        INTO v_rl_id, v_rl_reservation_id, v_rl_order_id, v_rl_quantity, v_rl_sku_id, v_rl_warehouse_id
        FROM order_reservation_lines rl
       WHERE rl.id = v_line.reference_reservation_line_id
       FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'reservation_line_not_found';
      END IF;
      IF v_rl_sku_id <> v_line.sku_id OR v_rl_warehouse_id <> v_line.warehouse_id THEN
        RAISE EXCEPTION 'correction_reference_mismatch';
      END IF;
      IF v_req.order_id IS NULL OR v_rl_order_id <> v_req.order_id THEN
        RAISE EXCEPTION 'correction_reference_mismatch';
      END IF;
      SELECT r.status INTO v_rel_res_status
        FROM order_reservations r
       WHERE r.id = v_rl_reservation_id AND r.order_id = v_rl_order_id
       FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'reservation_not_found';
      END IF;
      IF v_rel_res_status NOT IN ('ACTIVE', 'EXPIRED') THEN
        RAISE EXCEPTION 'reservation_not_releasable';
      END IF;
      SELECT o.financial_state INTO v_fin_state
        FROM orders o WHERE o.id = v_rl_order_id FOR SHARE;
      IF v_fin_state IN ('SETTLED', 'OVERPAID_PENDING_REFUND') OR EXISTS (
        SELECT 1 FROM order_settlements s
         WHERE s.order_id = v_rl_order_id AND s.status = 'ACTIVE'
      ) THEN
        RAISE EXCEPTION 'order_settled';
      END IF;
      SELECT
        COALESCE((SELECT SUM(a.goods_amount_cents) FROM receipt_allocations a
                   WHERE a.order_id = v_rl_order_id AND a.reversed_at IS NULL), 0)
        - COALESCE((SELECT SUM(re.amount_cents) FROM refund_executions re
                     WHERE re.order_id = v_rl_order_id AND re.refund_kind = 'GOODS'), 0),
        COALESCE((SELECT SUM(a.overpayment_cents) FROM receipt_allocations a
                   WHERE a.order_id = v_rl_order_id AND a.reversed_at IS NULL), 0)
        - COALESCE((SELECT SUM(re.amount_cents) FROM refund_executions re
                     WHERE re.order_id = v_rl_order_id AND re.refund_kind = 'OVERPAYMENT'), 0)
        INTO v_eff_goods, v_eff_overpay;
      IF v_eff_overpay > 0 THEN
        RAISE EXCEPTION 'overpayment_not_refunded';
      END IF;
      SELECT COALESCE(SUM(CASE WHEN dl2.action = 'DISPATCH' THEN dl2.quantity ELSE -dl2.quantity END), 0)::int
        INTO v_existing
        FROM shipment_dispatch_ledger dl2
       WHERE dl2.reservation_line_id = v_rl_id;
      v_remaining := v_rl_quantity - v_existing;
      IF v_remaining < v_line.quantity THEN
        RAISE EXCEPTION 'release_exceeds_remaining_reservation';
      END IF;
      IF EXISTS (
        SELECT 1 FROM order_reservation_ledger l
         WHERE l.reservation_line_id = v_rl_id AND l.action = 'release'
      ) THEN
        RAISE EXCEPTION 'reservation_already_released';
      END IF;
      IF v_reserved < v_line.quantity THEN
        RAISE EXCEPTION 'reserved_insufficient';
      END IF;
      INSERT INTO order_reservation_ledger
        (reservation_id, reservation_line_id, order_id, action, quantity,
         inventory_before, inventory_after, version_after, actor_id)
      VALUES
        (v_rl_reservation_id, v_rl_id, v_rl_order_id, 'release', v_line.quantity,
         v_reserved, v_reserved - v_line.quantity, v_version + 1, p_actor_id)
      ON CONFLICT (reservation_line_id, action) DO NOTHING
      RETURNING id INTO v_res_ledger_id;
      IF v_res_ledger_id IS NULL THEN
        RAISE EXCEPTION 'reservation_already_released';
      END IF;
      v_movement_type := 'release';

    ELSIF v_line.line_kind IN ('AFTER_SALES_RETURN_IN', 'AFTER_SALES_REPLACEMENT_OUT') THEN
      SELECT cl.id, cl.case_id, cl.order_id, cl.sku_id, cl.issue_quantity,
             cl.returned_quantity, cl.replacement_quantity
        INTO v_asl_id, v_asl_case_id, v_asl_order_id, v_asl_sku_id, v_asl_issue_quantity,
             v_asl_returned_quantity, v_asl_replacement_quantity
        FROM after_sales_case_lines cl
       WHERE cl.id = v_line.reference_after_sales_case_line_id
       FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'after_sales_line_not_found';
      END IF;
      IF v_asl_sku_id <> v_line.sku_id THEN
        RAISE EXCEPTION 'correction_reference_mismatch';
      END IF;
      IF v_req.order_id IS NULL OR v_asl_order_id <> v_req.order_id THEN
        RAISE EXCEPTION 'correction_reference_mismatch';
      END IF;
      IF v_req.after_sales_case_id IS NOT NULL AND v_req.after_sales_case_id <> v_asl_case_id THEN
        RAISE EXCEPTION 'correction_reference_mismatch';
      END IF;
      SELECT c.status INTO v_case_status
        FROM after_sales_cases c WHERE c.id = v_asl_case_id FOR SHARE;
      IF NOT FOUND OR v_case_status IN ('REJECTED', 'CANCELLED') THEN
        RAISE EXCEPTION 'after_sales_case_closed';
      END IF;
      IF v_line.line_kind = 'AFTER_SALES_RETURN_IN' THEN
        IF v_asl_returned_quantity + v_line.quantity > v_asl_issue_quantity THEN
          RAISE EXCEPTION 'after_sales_quantity_exceeded';
        END IF;
        UPDATE after_sales_case_lines
           SET returned_quantity = returned_quantity + v_line.quantity,
               updated_at = now()
         WHERE id = v_asl_id;
        v_movement_type := 'return';
      ELSE
        IF v_asl_replacement_quantity + v_line.quantity > v_asl_issue_quantity THEN
          RAISE EXCEPTION 'after_sales_quantity_exceeded';
        END IF;
        UPDATE after_sales_case_lines
           SET replacement_quantity = replacement_quantity + v_line.quantity,
               updated_at = now()
         WHERE id = v_asl_id;
        v_movement_type := 'correction';
      END IF;
      v_case_line_id := v_asl_id;
    ELSE
      RAISE EXCEPTION 'correction_kind_unknown';
    END IF;

    v_on_hand_after := v_on_hand + v_delta_oh;
    v_reserved_after := v_reserved + v_delta_res;
    IF v_on_hand_after < 0 OR v_reserved_after < 0
       OR v_on_hand_after < v_reserved_after + v_unsellable THEN
      RAISE EXCEPTION 'inventory_invariant_violation';
    END IF;

    IF v_line.line_kind = 'REVERSE_DISPATCH' THEN
      INSERT INTO shipment_dispatch_ledger
        (dispatch_id, dispatch_line_id, correction_line_id, order_id, reservation_id,
         reservation_line_id, sku_id, warehouse_id, action, quantity,
         on_hand_before, on_hand_after, reserved_before, reserved_after,
         version_after, actor_id)
      VALUES
        (v_dispatch_id, v_dispatch_line_id, v_line.id, v_dl_order_id, v_dl_reservation_id,
         v_dl_reservation_line_id, v_line.sku_id, v_line.warehouse_id, 'CORRECTION_REVERSE',
         v_line.quantity, v_on_hand, v_on_hand_after, v_reserved, v_reserved_after,
         v_version + 1, p_actor_id)
      ON CONFLICT (correction_line_id) WHERE action = 'CORRECTION_REVERSE' DO NOTHING
      RETURNING id INTO v_dispatch_ledger_id;
      IF v_dispatch_ledger_id IS NULL THEN
        RAISE EXCEPTION 'correction_already_applied';
      END IF;
    END IF;

    UPDATE inventory_balances
       SET on_hand = v_on_hand_after,
           reserved = v_reserved_after,
           version = v_version + 1,
           updated_at = now(),
           updated_by = p_actor_id
     WHERE sku_id = v_line.sku_id AND warehouse_id = v_line.warehouse_id;

    INSERT INTO inventory_movements
      (id, sku_id, warehouse_id, movement_type, delta_on_hand, delta_unsellable,
       on_hand_before, on_hand_after, unsellable_before, unsellable_after,
       reserved_before, reserved_after, reason, actor_type, actor_id, actor_label,
       dispatch_id, dispatch_line_id, correction_request_id, correction_line_id,
       after_sales_case_line_id)
    VALUES
      (gen_random_uuid(), v_line.sku_id, v_line.warehouse_id, v_movement_type,
       v_delta_oh, 0, v_on_hand, v_on_hand_after, v_unsellable, v_unsellable,
       v_reserved, v_reserved_after, 'correction', 'internal', p_actor_id, v_actor_label,
       v_dispatch_id, v_dispatch_line_id, p_correction_request_id, v_line.id,
       v_case_line_id);

    INSERT INTO inventory_correction_ledger
      (correction_request_id, correction_line_id, order_id, sku_id, warehouse_id,
       line_kind, quantity, delta_on_hand, delta_reserved, on_hand_before,
       on_hand_after, unsellable_before, unsellable_after, reserved_before,
       reserved_after, version_after, dispatch_ledger_id, actor_id)
    VALUES
      (p_correction_request_id, v_line.id, v_req.order_id, v_line.sku_id,
       v_line.warehouse_id, v_line.line_kind, v_line.quantity, v_delta_oh, v_delta_res,
       v_on_hand, v_on_hand_after, v_unsellable, v_unsellable, v_reserved,
       v_reserved_after, v_version + 1, v_dispatch_ledger_id, p_actor_id);

    out_correction_line_id := v_line.id;
    out_on_hand_before := v_on_hand;
    out_on_hand_after := v_on_hand_after;
    out_reserved_before := v_reserved;
    out_reserved_after := v_reserved_after;
    out_unsellable_before := v_unsellable;
    out_unsellable_after := v_unsellable;
    out_version_after := v_version + 1;
    RETURN NEXT;
  END LOOP;

  UPDATE inventory_correction_requests
     SET executed_at = now(),
         executed_by_user_id = p_actor_id,
         executed_by_label = v_actor_label,
         updated_at = now()
   WHERE id = p_correction_request_id AND executed_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'correction_already_executed';
  END IF;
END;
$$;

-- ===========================================================================
-- SECURITY DEFINER function 3: aoking_release_inventory (replaces 007 body)
-- ===========================================================================
-- Same 9-argument signature as 007 so the grant and every old caller keep
-- working. V1 adds DB-level guards on top of 4B-05 checks:
--   * reservation must not be fulfilment locked (settled order);
--   * no ACTIVE settlement for the order;
--   * no effective dispatch facts (SUM effective dispatched = 0);
--   * no retained customer funds: effective goods cash <= 0 and pending
--     overpayment <= 0 (so partially paid/overpaid orders cannot be released
--     by an ordinary manager approval; R09-Q08 requires actual refund first).
-- With V1 finance/dispatch tables empty (4B-05 data / old app image) all
-- guards pass and behaviour is identical to 007.

CREATE OR REPLACE FUNCTION aoking_release_inventory(
  p_reservation_id uuid,
  p_order_id uuid,
  p_release_request_id uuid,
  p_sku_id uuid,
  p_warehouse_id uuid,
  p_quantity integer,
  p_expected_inventory_version bigint,
  p_expected_reserved integer,
  p_actor_id uuid
) RETURNS TABLE(reserved_before integer, reserved_after integer, version_after bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_status text;
  v_locked_at timestamptz;
  v_line_count integer;
  v_line_quantity integer;
  v_inserted integer;
  v_on_hand integer;
  v_reserved integer;
  v_unsellable integer;
  v_version bigint;
  v_effective_dispatched integer;
  v_eff_goods bigint;
  v_eff_overpay bigint;
BEGIN
  IF p_quantity IS NULL OR p_quantity <= 0 THEN
    RAISE EXCEPTION 'invalid_quantity';
  END IF;
  SELECT r.status, r.fulfillment_locked_at
    INTO v_status, v_locked_at
    FROM order_reservations r
   WHERE r.id = p_reservation_id AND r.order_id = p_order_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'reservation_not_found';
  END IF;
  IF v_status NOT IN ('ACTIVE', 'EXPIRED') THEN
    RAISE EXCEPTION 'reservation_not_releasable';
  END IF;
  -- Release is only executable against the same order's approved execution
  -- record. A direct SQL caller cannot release stock without that approval.
  IF NOT EXISTS (
    SELECT 1
      FROM order_release_requests q
     WHERE q.id = p_release_request_id
       AND q.order_id = p_order_id
       AND q.status = 'APPROVED'
       AND q.executed_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'release_not_approved';
  END IF;

  -- --- V1 guards (R06-Q10, R09-Q08, R09-Q15) -------------------------------
  IF v_locked_at IS NOT NULL THEN
    RAISE EXCEPTION 'reservation_fulfillment_locked';
  END IF;
  IF EXISTS (
    SELECT 1 FROM order_settlements s
     WHERE s.order_id = p_order_id AND s.status = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'order_settled';
  END IF;
  SELECT COALESCE(SUM(CASE WHEN dl.action = 'DISPATCH' THEN dl.quantity ELSE -dl.quantity END), 0)::int
    INTO v_effective_dispatched
    FROM shipment_dispatch_ledger dl
   WHERE dl.order_id = p_order_id;
  IF v_effective_dispatched > 0 THEN
    RAISE EXCEPTION 'order_has_dispatch';
  END IF;
  SELECT
    COALESCE((SELECT SUM(a.goods_amount_cents) FROM receipt_allocations a
               WHERE a.order_id = p_order_id AND a.reversed_at IS NULL), 0)
    - COALESCE((SELECT SUM(re.amount_cents) FROM refund_executions re
                 WHERE re.order_id = p_order_id AND re.refund_kind = 'GOODS'), 0),
    COALESCE((SELECT SUM(a.overpayment_cents) FROM receipt_allocations a
               WHERE a.order_id = p_order_id AND a.reversed_at IS NULL), 0)
    - COALESCE((SELECT SUM(re.amount_cents) FROM refund_executions re
                 WHERE re.order_id = p_order_id AND re.refund_kind = 'OVERPAYMENT'), 0)
    INTO v_eff_goods, v_eff_overpay;
  IF v_eff_goods > 0 THEN
    RAISE EXCEPTION 'funds_not_returned';
  END IF;
  IF v_eff_overpay > 0 THEN
    RAISE EXCEPTION 'overpayment_not_refunded';
  END IF;
  IF EXISTS (
    SELECT 1 FROM refund_requests rr
     WHERE rr.order_id = p_order_id AND rr.status = 'APPROVED'
  ) THEN
    RAISE EXCEPTION 'refund_pending';
  END IF;

  -- --- 4B-05 checks (unchanged) --------------------------------------------
  SELECT COUNT(*)::int, COALESCE(SUM(rl.quantity), 0)::int
    INTO v_line_count, v_line_quantity
    FROM order_reservation_lines rl
   WHERE rl.reservation_id = p_reservation_id
     AND rl.order_id = p_order_id
     AND rl.sku_id = p_sku_id
     AND rl.warehouse_id = p_warehouse_id;
  IF v_line_count = 0 OR v_line_quantity <> p_quantity THEN
    RAISE EXCEPTION 'reservation_line_mismatch';
  END IF;
  SELECT b.on_hand, b.reserved, b.unsellable, b.version
    INTO v_on_hand, v_reserved, v_unsellable, v_version
    FROM inventory_balances b
   WHERE b.sku_id = p_sku_id AND b.warehouse_id = p_warehouse_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'inventory_not_found';
  END IF;
  IF v_version <> p_expected_inventory_version OR v_reserved <> p_expected_reserved THEN
    RAISE EXCEPTION 'inventory_conflict';
  END IF;
  IF v_reserved < p_quantity THEN
    RAISE EXCEPTION 'reservation_inconsistent';
  END IF;
  INSERT INTO order_reservation_ledger
    (reservation_id, reservation_line_id, order_id, action, quantity,
     inventory_before, inventory_after, version_after, actor_id)
  SELECT p_reservation_id, rl.id, p_order_id, 'release', rl.quantity,
         v_reserved, v_reserved - p_quantity, v_version + 1, p_actor_id
    FROM order_reservation_lines rl
   WHERE rl.reservation_id = p_reservation_id
     AND rl.order_id = p_order_id
     AND rl.sku_id = p_sku_id
     AND rl.warehouse_id = p_warehouse_id
  ON CONFLICT (reservation_line_id, action) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  IF v_inserted <> v_line_count THEN
    RAISE EXCEPTION 'reservation_already_released';
  END IF;
  UPDATE inventory_balances
     SET reserved = v_reserved - p_quantity,
         version = v_version + 1,
         updated_at = now(),
         updated_by = p_actor_id
   WHERE sku_id = p_sku_id AND warehouse_id = p_warehouse_id;
  reserved_before := v_reserved;
  reserved_after := v_reserved - p_quantity;
  version_after := v_version + 1;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION aoking_dispatch_inventory(uuid, uuid, bigint, integer, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION aoking_apply_inventory_correction(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION aoking_release_inventory(
  uuid, uuid, uuid, uuid, uuid, integer, bigint, integer, uuid
) FROM PUBLIC;

-- ===========================================================================
-- P24–P29 · Fulfilment & after-sales permissions and role defaults
-- ===========================================================================
-- * admin: all fulfilment/after-sales/correction capabilities.
-- * business_admin: business defaults + approval of corrections + after-sales
--   liability + registration; dispatch/pack/document/logistics/after-sales
--   liability-confirm defaults as per R06/R07; NO default dispatch, NO default
--   correction execution, NO default document/packing/logistics write (those
--   are independently granted "销售执行授权").
-- * sales: responsible salesperson may pack, issue PI/CI/PL, maintain
--   logistics/delivery evidence, register after-sales, request corrections
--   (all scoped to currently assigned customers); dispatch, correction
--   approval/execution and liability confirmation stay independent.
-- * auditor / sales_writer: unchanged.

INSERT INTO permissions (id, description) VALUES
  ('fulfillment.dispatch', 'Register actual warehouse dispatch and deduct stock (independent grant, scoped to current customers for sales)'),
  ('fulfillment.pack', 'Maintain packing cartons and carton item data'),
  ('fulfillment.document.write', 'Generate, issue and publish PI/CI/PL order documents'),
  ('fulfillment.logistics.write', 'Maintain logistics, delivery evidence and complete delivery'),
  ('fulfillment.template.manage', 'Manage document templates and required-document rules (admin only)'),
  ('fulfillment.defaults.manage', 'Maintain business default information used in documents'),
  ('inventory.correction.request', 'Request an inventory/dispatch/after-sales stock correction'),
  ('inventory.correction.approve', 'Approve or reject inventory correction requests'),
  ('inventory.correction.execute', 'Execute approved inventory corrections (independent inventory staff grant)'),
  ('after_sales.register', 'Register an after-sales event for an order/customer'),
  ('after_sales.liability.confirm', 'Confirm after-sales liability ownership')
ON CONFLICT (id) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id) VALUES
  ('admin', 'fulfillment.dispatch'),
  ('admin', 'fulfillment.pack'),
  ('admin', 'fulfillment.document.write'),
  ('admin', 'fulfillment.logistics.write'),
  ('admin', 'fulfillment.template.manage'),
  ('admin', 'fulfillment.defaults.manage'),
  ('admin', 'inventory.correction.request'),
  ('admin', 'inventory.correction.approve'),
  ('admin', 'inventory.correction.execute'),
  ('admin', 'after_sales.register'),
  ('admin', 'after_sales.liability.confirm')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id) VALUES
  ('business_admin', 'fulfillment.defaults.manage'),
  ('business_admin', 'inventory.correction.request'),
  ('business_admin', 'inventory.correction.approve'),
  ('business_admin', 'after_sales.register'),
  ('business_admin', 'after_sales.liability.confirm')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id) VALUES
  ('sales', 'fulfillment.pack'),
  ('sales', 'fulfillment.document.write'),
  ('sales', 'fulfillment.logistics.write'),
  ('sales', 'inventory.correction.request'),
  ('sales', 'after_sales.register')
ON CONFLICT DO NOTHING;

INSERT INTO system_metadata (key, value)
VALUES ('schema_version', 'v1.0')
ON CONFLICT (key)
DO UPDATE SET value = EXCLUDED.value, updated_at = now();
