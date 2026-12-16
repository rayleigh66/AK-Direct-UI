import 'dotenv/config';
import pg from 'pg';
import { pathToFileURL } from 'node:url';
import { loadMigrationDatabaseUrl } from '../config/env.js';

const { Client } = pg;
const USER_PATTERN = /^[a-z_][a-z0-9_]{0,62}$/;
const RESERVE_INVENTORY_FUNCTION =
  'aoking_reserve_inventory(uuid, uuid, uuid, uuid, integer, bigint, bigint, integer, uuid)';
const RELEASE_INVENTORY_FUNCTION =
  'aoking_release_inventory(uuid, uuid, uuid, uuid, uuid, integer, bigint, integer, uuid)';
const V1_RUNTIME_GRANTS_SQL = (role: string) => `
-- RBAC 授予/撤销（现有仅 SELECT）
GRANT INSERT, DELETE ON internal_user_roles, internal_user_permissions, role_permissions TO ${role};
-- legacy outbox worker 回写发送时间（现有 UPDATE(status, cancelled_at)）
GRANT UPDATE (sent_at) ON order_notifications TO ${role};
-- 012 履约锁（现有列级 UPDATE 不含新列）
GRANT UPDATE (fulfillment_locked_at, fulfillment_lock_settlement_id) ON order_reservations TO ${role};
-- 其余既有表新列已由 4B 的表级/列级授权覆盖：
--   orders / customer_companies / customer_users / internal_users / auth_sessions /
--   product_skus / product_images / products / inventory_movements / audit_logs(INSERT)
--   / order_items / order_plans / order_plan_lines / order_price_approvals /
--   order_final_lines / order_confirmations / order_status_history / order_notifications(INSERT)
--   / inventory_import_* / order_release_requests(INSERT 列含 payment_verification) 等。

-- 010_v1_catalog.sql
GRANT SELECT ON product_translations, sku_translations, series_translations,
  feature_tag_translations, catalog_category_translations,
  product_packaging_defaults, sku_packaging_overrides,
  media_upload_batches, media_upload_items, product_image_history,
  product_import_batches, product_import_rows, product_import_commit_results,
  catalog_change_events, inventory_discrepancies, inventory_sku_freezes TO ${role};
GRANT INSERT, UPDATE, DELETE ON product_translations, sku_translations,
  series_translations, feature_tag_translations, catalog_category_translations TO ${role};
GRANT INSERT ON product_packaging_defaults, sku_packaging_overrides,
  media_upload_batches, media_upload_items, product_image_history,
  product_import_batches, product_import_rows, product_import_commit_results,
  catalog_change_events, inventory_discrepancies, inventory_sku_freezes TO ${role};
GRANT UPDATE (packaging_type, units_per_carton, carton_length_cm, carton_width_cm,
  carton_height_cm, carton_gross_weight_kg, carton_net_weight_kg, hs_code,
  customs_name_en, customs_name_zh, customs_material, customs_origin_country,
  customs_unit, customs_usage, declaration_elements, updated_by_user_id, updated_at)
  ON product_packaging_defaults, sku_packaging_overrides TO ${role};
-- Clearing a SKU packaging override (P03) replaces the row with the product
-- default; runtime needs DELETE on the override table only (not the defaults).
GRANT DELETE ON sku_packaging_overrides TO ${role};
GRANT UPDATE (status, item_count, note, updated_at) ON media_upload_batches TO ${role};
GRANT UPDATE (width_px, height_px, match_kind, suggested_product_id, suggested_sku_id,
  matched_product_id, matched_sku_id, image_category, status, bound_image_id,
  bound_sku_id, error_code, confirmed_by_user_id, confirmed_at, updated_at)
  ON media_upload_items TO ${role};
GRANT UPDATE (status, committed_at, committed_by_user_id, committed_by_label,
  failure_code, failure_message) ON product_import_batches TO ${role};
GRANT UPDATE (status, resolution_correction_id, resolved_by_user_id, resolved_by_label,
  resolved_at, resolution_note, updated_at) ON inventory_discrepancies TO ${role};
GRANT UPDATE (status, released_by_user_id, released_by_label, released_at, release_reason, reason)
  ON inventory_sku_freezes TO ${role};

-- 011_v1_commercial.sql
GRANT SELECT ON mfa_enrollments, mfa_recovery_codes, step_up_challenges,
  access_change_history, customer_account_requests, sales_assignment_history,
  order_delete_requests, customer_tiers, tier_migration_batches, customer_tier_history,
  sku_price_history, sku_floor_price_history, floor_price_exceptions,
  pricing_policy_versions, promotions, promotion_skus,
  order_pricing_snapshots, order_pricing_snapshot_lines,
  notification_categories, domain_outbox, notifications, notification_reads,
  v1_action_idempotency TO ${role};
GRANT INSERT ON mfa_enrollments, mfa_recovery_codes, step_up_challenges,
  access_change_history, customer_account_requests, sales_assignment_history,
  order_delete_requests, customer_tiers, tier_migration_batches, customer_tier_history,
  sku_price_history, sku_floor_price_history, floor_price_exceptions,
  pricing_policy_versions, promotions, promotion_skus,
  order_pricing_snapshots, order_pricing_snapshot_lines,
  domain_outbox, notifications, notification_reads, v1_action_idempotency TO ${role};
GRANT INSERT, DELETE ON promotion_skus TO ${role};
-- H-1 hardening: secret_ciphertext / secret_key_version are INSERT-only for the
-- runtime role. Re-enrollment revokes the pending row and inserts a new one;
-- ACTIVE TOTP secrets cannot be rewritten by the API role.
GRANT UPDATE (status, last_used_step, verified_at,
  revoked_at, revoked_by_user_id, revoke_reason, updated_at) ON mfa_enrollments TO ${role};
GRANT UPDATE (used_at, used_ip_hash, revoked_at) ON mfa_recovery_codes TO ${role};
GRANT UPDATE (status, consumed_at, consumed_action) ON step_up_challenges TO ${role};
GRANT UPDATE (status, decided_by_user_id, decided_by_label, decided_at, decision_note,
  resulting_customer_user_id, credential_issued_at, credential_delivery_note, updated_at)
  ON customer_account_requests TO ${role};
GRANT UPDATE (status, decided_by_user_id, decided_by_label, decided_at, decision_note,
  executed_by_user_id, executed_by_label, executed_at, step_up_challenge_id,
  privileged_direct, updated_at) ON order_delete_requests TO ${role};
GRANT UPDATE (code, name, name_en, discount_bp, min_purchase_cents, active, sort_order,
  replaced_by_tier_id, disabled_at, disabled_by_user_id, updated_at) ON customer_tiers TO ${role};
GRANT UPDATE (status, revoked_by_user_id, revoked_by_label, revoked_at, revoke_reason)
  ON floor_price_exceptions TO ${role};
GRANT UPDATE (name, note, discount_type, fixed_unit_price_cents, discount_bp,
  starts_at, ends_at, timezone, tier_stackable, status, disabled_at,
  disabled_by_user_id, updated_at) ON promotions TO ${role};
GRANT UPDATE (status, attempts, next_attempt_at, last_attempt_at, locked_at, locked_by,
  lease_expires_at, last_error_code, last_error_summary, delivered_at, completed_at,
  cancelled_at, replay_count, updated_at) ON domain_outbox TO ${role};
GRANT UPDATE (read_at) ON notification_reads TO ${role};
-- P24–P29: finishIdempotency records resource_type/resource_id/result after the
-- business write (all dispatch/document/logistics/after-sales/correction flows).
GRANT UPDATE (resource_type, resource_id, result) ON v1_action_idempotency TO ${role};

-- 012_v1_finance.sql
GRANT SELECT ON finance_bank_accounts, receipts, order_settlements, receipt_allocations,
  settlement_allocations, fee_approvals, settlement_fee_applications, finance_reversals,
  refund_requests, refund_executions, finance_reviews, finance_anomalies,
  order_risk_freezes, offline_purchase_requests, purchase_ledger,
  sales_performance_ledger, order_finance_events TO ${role};
GRANT INSERT ON finance_bank_accounts, receipts, order_settlements, receipt_allocations,
  settlement_allocations, fee_approvals, settlement_fee_applications, finance_reversals,
  refund_requests, refund_executions, finance_reviews, finance_anomalies,
  order_risk_freezes, offline_purchase_requests, purchase_ledger,
  sales_performance_ledger, order_finance_events TO ${role};
GRANT UPDATE (display_name, bank_name, account_last4, currency, active,
  updated_by_user_id, updated_at) ON finance_bank_accounts TO ${role};
GRANT UPDATE (status, reversed_at) ON receipts TO ${role};
GRANT UPDATE (status, reversed_at, reversal_id) ON order_settlements TO ${role};
GRANT UPDATE (applied_settlement_id, reversed_at, reversal_id) ON receipt_allocations TO ${role};
GRANT UPDATE (status, decided_by_user_id, decided_by_label, decided_at, decision_note,
  applied_settlement_id, applied_at, updated_at) ON fee_approvals TO ${role};
GRANT UPDATE (status, decided_by_user_id, decided_by_label, decided_at, decision_note,
  approval_step_up_challenge_id, executed_by_user_id, executed_by_label, executed_at,
  execution_note, updated_at) ON finance_reversals TO ${role};
GRANT UPDATE (status, decided_by_user_id, decided_by_label, decided_at, decision_note,
  approval_step_up_challenge_id, executed_at, updated_at) ON refund_requests TO ${role};
GRANT UPDATE (status, findings, closed_at, closed_by_user_id, close_note, updated_at)
  ON finance_reviews TO ${role};
GRANT UPDATE (status, resolved_by_user_id, resolved_by_label, resolved_at,
  resolution_note, description, updated_at) ON finance_anomalies TO ${role};
GRANT UPDATE (status, released_by_user_id, released_by_label, released_at, release_note, reason)
  ON order_risk_freezes TO ${role};
GRANT UPDATE (status, decided_by_user_id, decided_by_label, decided_at, decision_note,
  updated_at) ON offline_purchase_requests TO ${role};

-- 013_v1_fulfillment.sql
GRANT SELECT ON shipment_dispatches, shipment_dispatch_lines, shipment_dispatch_ledger,
  after_sales_cases, after_sales_case_lines, after_sales_case_events,
  inventory_correction_requests, inventory_correction_lines, inventory_correction_ledger,
  packing_cartons, packing_carton_items, document_templates, document_template_versions,
  document_required_rules, order_documents, business_defaults,
  order_logistics, order_logistics_history, delivery_evidence,
  order_fulfillment_events TO ${role};
GRANT INSERT ON shipment_dispatches, shipment_dispatch_lines,
  after_sales_cases, after_sales_case_events,
  packing_cartons, packing_carton_items, document_templates, document_template_versions,
  document_required_rules, order_documents, business_defaults,
  order_logistics, order_logistics_history, delivery_evidence,
  order_fulfillment_events TO ${role};
GRANT INSERT (id, case_id, order_id, order_item_id, sku_id, product_code, sku_code,
  issue_type, issue_quantity, unit_price_cents, description, created_at, updated_at)
  ON after_sales_case_lines TO ${role};
GRANT INSERT (id, request_type, order_id, company_id, discrepancy_id, after_sales_case_id,
  reason, evidence_storage_key, evidence_sha256, status, requested_by_user_id,
  requested_by_label, requested_at, created_at, updated_at)
  ON inventory_correction_requests TO ${role};
GRANT INSERT (id, request_id, line_number, sku_id, warehouse_id, line_kind, quantity,
  delta_on_hand, delta_reserved, reference_dispatch_line_id,
  reference_reservation_line_id, reference_after_sales_case_line_id,
  reference_discrepancy_id, note, created_at) ON inventory_correction_lines TO ${role};
GRANT UPDATE (status, note) ON shipment_dispatches TO ${role};
-- postDispatch locks reservation lines with SELECT ... FOR UPDATE (P24).
GRANT UPDATE (quantity) ON order_reservation_lines TO ${role};
GRANT UPDATE (status, liability_status, liability_owner_type, liability_owner_note,
  liability_confirmed_by_user_id, liability_confirmed_by_label, liability_confirmed_at,
  liability_note, closed_at, updated_at) ON after_sales_cases TO ${role};
GRANT UPDATE (completed_quantity, description, updated_at) ON after_sales_case_lines TO ${role};
GRANT UPDATE (status, decided_by_user_id, decided_by_label, decided_at, decision_note,
  updated_at) ON inventory_correction_requests TO ${role};
GRANT UPDATE (carton_no, carton_type, sort_order, length_cm, width_cm, height_cm,
  gross_weight_kg, net_weight_kg, measured_weight_kg, shipping_marks, status,
  updated_by_user_id, updated_at) ON packing_cartons TO ${role};
GRANT UPDATE (quantity) ON packing_carton_items TO ${role};
GRANT DELETE ON packing_carton_items TO ${role};
GRANT UPDATE (name, description, active, updated_by_user_id, updated_at)
  ON document_templates TO ${role};
GRANT UPDATE (body_template, checksum, change_note, status, published_by_user_id,
  published_by_label, published_at, updated_at) ON document_template_versions TO ${role};
GRANT UPDATE (required, active, updated_by_user_id, updated_at)
  ON document_required_rules TO ${role};
GRANT UPDATE (status, document_no, snapshot, snapshot_digest, storage_key,
  storage_mime_type, storage_byte_size, checksum, issued_by_user_id, issued_by_label,
  issued_at, published_to_customer, published_at, published_by_user_id,
  supersedes_document_id, updated_at) ON order_documents TO ${role};
GRANT UPDATE (value, description, updated_by_user_id, updated_at) ON business_defaults TO ${role};
-- Replaceable configuration / draft rows: document rule matrix and business
-- defaults are replaced atomically by the API; packing cartons are draft rows
-- that remain replaceable only until PACKED (then packing_locked). Runtime
-- needs DELETE only on these replaceable objects (never on payments, audit,
-- inventory evidence or locked documents).
GRANT DELETE ON document_required_rules, business_defaults, packing_cartons TO ${role};
GRANT UPDATE (transport_mode, carrier, forwarder, tracking_no, tracking_url, eta_date,
  status, version, updated_by_user_id, updated_by_label, updated_at)
  ON order_logistics TO ${role};

-- 014_v1_intelligence_ops.sql
GRANT SELECT ON sales_targets, customer_followups, customer_notes, customer_note_versions,
  threshold_settings, system_settings, notification_channels, wecom_user_mappings,
  notification_templates, notification_preferences, notification_deliveries,
  channel_health, alert_incidents, audit_retention_policies, audit_archive_runs,
  audit_archive_items, backup_runs, restore_drills, maintenance_windows,
  report_exports TO ${role};
GRANT INSERT ON sales_targets, customer_followups, customer_notes, customer_note_versions,
  threshold_settings, system_settings, notification_channels, wecom_user_mappings,
  notification_templates, notification_preferences, notification_deliveries,
  channel_health, alert_incidents, audit_archive_runs, audit_archive_items,
  backup_runs, restore_drills, maintenance_windows, report_exports TO ${role};
GRANT UPDATE (period_end, target_amount_cents, note, set_by_user_id, set_by_label, updated_at)
  ON sales_targets TO ${role};
GRANT UPDATE (followup_type, content, next_contact_at, status, completed_at,
  updated_by_user_id, updated_at) ON customer_followups TO ${role};
GRANT UPDATE (content, version, updated_by_user_id, updated_by_label, updated_at)
  ON customer_notes TO ${role};
GRANT UPDATE (value, description, updated_by_user_id, updated_at)
  ON threshold_settings, system_settings TO ${role};
GRANT UPDATE (name, status, config, credentials_ciphertext, credentials_key_version,
  allowed_hosts, event_types, last_tested_at, updated_by_user_id, updated_at)
  ON notification_channels TO ${role};
GRANT UPDATE (wecom_userid, active, mapped_by_user_id, updated_at)
  ON wecom_user_mappings TO ${role};
GRANT UPDATE (subject_template, body_template, active, updated_by_user_id, updated_at)
  ON notification_templates TO ${role};
GRANT UPDATE (in_app_enabled, email_enabled, webhook_enabled, updated_at)
  ON notification_preferences TO ${role};
GRANT UPDATE (status, attempts, next_attempt_at, last_attempt_at, locked_at, locked_by,
  lease_expires_at, delivered_at, provider_message_id, response_code,
  last_error_code, last_error_summary, replay_count, updated_at)
  ON notification_deliveries TO ${role};
GRANT UPDATE (last_success_at, last_failure_at, last_error_code, consecutive_failures,
  last_checked_at, updated_at) ON channel_health TO ${role};
GRANT UPDATE (status, first_notified_at, acknowledged_by_user_id, acknowledged_at,
  resolved_by_user_id, resolved_at, resolution_note, summary, severity, details, updated_at)
  ON alert_incidents TO ${role};
GRANT UPDATE (status, row_count, archive_storage_key, archive_sha256, encryption_key_ref,
  manifest, started_at, completed_at, error_code) ON audit_archive_runs TO ${role};
GRANT UPDATE (status, started_at, completed_at, source_snapshot_at, size_bytes,
  checksum_sha256, storage_location_ref, encryption_key_ref, manifest, rpo_minutes,
  error_code, notes, updated_at) ON backup_runs TO ${role};
GRANT UPDATE (status, started_at, completed_at, duration_seconds, verified_checks,
  rpo_minutes, rto_minutes, performed_by_user_id, notes, updated_at)
  ON restore_drills TO ${role};
GRANT UPDATE (status, approved_by_user_id, approved_by_label, approved_at,
  step_up_challenge_id, started_at, ended_at, backup_run_id, restore_drill_id,
  notes, updated_at) ON maintenance_windows TO ${role};
GRANT UPDATE (status, file_storage_key, file_mime_type, file_sha256, file_byte_size,
  row_count, expires_at, completed_at, error_code, updated_at)
  ON report_exports TO ${role};

-- 013 原子函数（与 007 一样在 provision 中 REVOKE PUBLIC 后仅授予 runtime）
REVOKE EXECUTE ON FUNCTION aoking_dispatch_inventory(uuid, uuid, bigint, integer, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION aoking_apply_inventory_correction(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION aoking_release_inventory(uuid, uuid, uuid, uuid, uuid, integer, bigint, integer, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION aoking_reserve_inventory(uuid, uuid, uuid, uuid, integer, bigint, bigint, integer, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION aoking_reserve_inventory(uuid, uuid, uuid, uuid, integer, bigint, bigint, integer, uuid) TO ${role};
GRANT EXECUTE ON FUNCTION aoking_release_inventory(uuid, uuid, uuid, uuid, uuid, integer, bigint, integer, uuid) TO ${role};
GRANT EXECUTE ON FUNCTION aoking_dispatch_inventory(uuid, uuid, bigint, integer, uuid) TO ${role};
GRANT EXECUTE ON FUNCTION aoking_apply_inventory_correction(uuid, uuid) TO ${role};
`;

export interface ProvisionRuntimeRoleInput {
  adminDatabaseUrl: string;
  runtimeUser: string;
  runtimePassword: string;
}

export interface ProvisionRuntimeRoleResult {
  runtimeUser: string;
  databaseName: string;
}

function quoteIdentifier(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function quoteLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function databaseNameFromUrl(value: string): string {
  const parsed = new URL(value);
  const name = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!name) throw new Error('Database URL must include a database name.');
  return name;
}

/**
 * Grants a least-privilege runtime role. The migrator/owner connection is used
 * only by the migration service; the API receives the runtime credentials.
 */
export async function provisionRuntimeRole(
  input: ProvisionRuntimeRoleInput
): Promise<ProvisionRuntimeRoleResult> {
  if (!USER_PATTERN.test(input.runtimeUser)) {
    throw new Error('RUNTIME_DB_USER must be a lowercase PostgreSQL identifier (max 63 chars).');
  }
  if (input.runtimePassword.length < 16) {
    throw new Error('RUNTIME_DB_PASSWORD must be at least 16 characters.');
  }

  const databaseName = databaseNameFromUrl(input.adminDatabaseUrl);
  const client = new Client({
    connectionString: input.adminDatabaseUrl,
    connectionTimeoutMillis: 5_000,
    application_name: 'aoking-direct-role-provisioner',
  });
  await client.connect();

  const role = quoteIdentifier(input.runtimeUser);
  const database = quoteIdentifier(databaseName);

  try {
    const currentUser = await client.query<{ current_user: string }>('SELECT current_user');
    if (currentUser.rows[0]?.current_user === input.runtimeUser) {
      throw new Error('RUNTIME_DB_USER must not be the migration/owner connection user.');
    }

    await client.query('BEGIN');
    const exists = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [
      input.runtimeUser,
    ]);
    const roleOptions = `LOGIN PASSWORD ${quoteLiteral(input.runtimePassword)} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`;
    if (exists.rowCount === 0) {
      await client.query(`CREATE ROLE ${role} WITH ${roleOptions}`);
    } else {
      await client.query(`ALTER ROLE ${role} WITH ${roleOptions}`);
    }

    // Reset prior grants so a rerun cannot leave broader privileges behind.
    await client.query(`REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM ${role}`);
    await client.query(`REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM ${role}`);
    await client.query(`REVOKE ALL ON SCHEMA public FROM ${role}`);
    await client.query(`REVOKE ALL ON DATABASE ${database} FROM ${role}`);

    await client.query(`GRANT CONNECT ON DATABASE ${database} TO ${role}`);
    await client.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
    await client.query(
      `GRANT SELECT ON schema_migrations, system_metadata TO ${role}`
    );
    await client.query(
      `GRANT SELECT ON internal_users, roles, permissions, role_permissions,
        internal_user_roles, internal_user_permissions, customer_companies,
        customer_users, brands, brand_grants, auth_sessions, login_attempts,
        audit_logs TO ${role}`
    );
    // Row-locking a static role during role-permission edits needs UPDATE on
    // at least one column; only (id, name) are writable so the role's
    // permission set/identity semantics stay controlled by the API.
    await client.query(`GRANT UPDATE (id, name) ON roles TO ${role}`);
    await client.query(
      `GRANT INSERT, UPDATE ON customer_companies, customer_users, internal_users TO ${role}`
    );
    await client.query(`GRANT INSERT, DELETE ON brand_grants TO ${role}`);
    await client.query(`GRANT INSERT, UPDATE, DELETE ON auth_sessions TO ${role}`);
    await client.query(`GRANT INSERT, UPDATE, DELETE ON login_attempts TO ${role}`);
    await client.query(`GRANT INSERT ON audit_logs TO ${role}`);

    // Phase 4B-03 catalogue and inventory. There is deliberately no DELETE on
    // products, SKUs, images, series, tags or warehouses: the API only
    // publishes/unpublishes, deactivates or soft-removes. Inventory reserved
    // stock is not writable by the API at all (column-level grants).
    await client.query(
      `GRANT SELECT ON series_definitions, feature_tags, products, product_images,
        product_skus, product_feature_tags, warehouses, inventory_balances,
        inventory_movements, inventory_import_batches, inventory_import_rows TO ${role}`
    );
    await client.query(
      `GRANT INSERT, UPDATE ON series_definitions, feature_tags, products,
        product_images, product_skus, warehouses TO ${role}`
    );
    await client.query(`GRANT INSERT, DELETE ON product_feature_tags TO ${role}`);
    await client.query(
      `GRANT INSERT (sku_id, warehouse_id, on_hand, unsellable, version, updated_at, updated_by)
        ON inventory_balances TO ${role}`
    );
    await client.query(
      `GRANT UPDATE (on_hand, unsellable, version, updated_at, updated_by)
        ON inventory_balances TO ${role}`
    );
    await client.query(`GRANT INSERT ON inventory_movements TO ${role}`);
    await client.query(
      `GRANT INSERT, UPDATE (status, committed_at) ON inventory_import_batches TO ${role}`
    );
    await client.query(
      `GRANT INSERT (batch_id, row_number, sku_id, warehouse_id, on_hand_new,
        unsellable_new, on_hand_before, unsellable_before, reserved_before,
        version_before) ON inventory_import_rows TO ${role}`
    );
    await client.query(
      `GRANT SELECT ON inventory_import_commit_results TO ${role}`
    );
    await client.query(
      `GRANT INSERT ON inventory_import_commit_results TO ${role}`
    );

    // Phase 4B-04 shared cart and orders. Orders, order lines and status
    // history are never deleted by the API. Cart items are the only deletable
    // rows (remove line / clear cart). Idempotency and notification outbox rows
    // are immutable once written in this phase.
    await client.query(`GRANT SELECT ON order_statuses TO ${role}`);
    await client.query(
      `GRANT SELECT, INSERT, UPDATE ON company_carts, order_sequences, orders TO ${role}`
    );
    await client.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON cart_items TO ${role}`
    );
    await client.query(
      `GRANT SELECT, INSERT ON order_items, order_idempotency,
        order_status_history, order_notifications TO ${role}`
    );
    // Reassignment invalidates unsent sales notifications for the former owner.
    await client.query(
      `GRANT UPDATE (status, cancelled_at) ON order_notifications TO ${role}`
    );
    // Product/price snapshots stay immutable; only the mutable quantity and its
    // derived reference line total may be updated on a pending order.
    await client.query(
      `GRANT UPDATE (quantity, line_reference_cents) ON order_items TO ${role}`
    );

    // Phase 4B-05 confirmation, approval, reservation and release. Every new
    // table is append-only or status-updated; none is deletable by the API.
    await client.query(
      `GRANT SELECT ON buyer_confirmation_authorizations, order_plans,
        order_plan_lines, order_price_approvals, order_plan_acceptances,
        order_reservations, order_reservation_lines, order_reservation_ledger,
        order_final_lines, order_confirmations, order_extension_requests,
        order_release_requests, order_deadline_reminders,
        order_action_idempotency TO ${role}`
    );
    await client.query(
      `GRANT INSERT ON order_plans, order_plan_lines, order_price_approvals,
        buyer_confirmation_authorizations, order_plan_acceptances,
        order_reservations, order_reservation_lines, order_final_lines,
        order_confirmations, order_extension_requests,
        order_deadline_reminders, order_action_idempotency TO ${role}`
    );
    // A release request may only be inserted in its PENDING state. Status,
    // decision and execution columns are reserved for the approval UPDATE
    // path, so the API role cannot forge an already-approved request that the
    // release bridge would accept.
    await client.query(
      `GRANT INSERT (id, order_id, company_id, requested_by_user_id,
        requested_by_label, reason, payment_verification, shipment_verification,
        verification_note, verified_by_user_id, verified_at,
        expected_reservation_version)
        ON order_release_requests TO ${role}`
    );
    await client.query(
      `GRANT UPDATE (status, version, revoked_by_user_id, revoked_at, revoke_reason)
        ON buyer_confirmation_authorizations TO ${role}`
    );
    await client.query(
      `GRANT UPDATE (status, decided_at) ON order_plans TO ${role}`
    );
    await client.query(
      `GRANT UPDATE (status, decided_by_user_id, decided_by_label, decided_at,
        decided_plan_version, decision_note)
        ON order_price_approvals TO ${role}`
    );
    await client.query(
      `GRANT UPDATE (invalidated_at, invalidation_reason) ON order_plan_acceptances TO ${role}`
    );
    await client.query(
      `GRANT UPDATE (status, reservation_version, expires_at, total_extension_hours,
        released_at, released_by_user_id, release_reason, updated_at)
        ON order_reservations TO ${role}`
    );
    await client.query(
      `GRANT UPDATE (status, decided_by_user_id, decided_by_label, decided_at,
        decision_note, previous_expires_at, new_expires_at)
        ON order_extension_requests TO ${role}`
    );
    await client.query(
      `GRANT UPDATE (status, decided_by_user_id, decided_by_label, decided_at,
        decision_note, executed_at)
        ON order_release_requests TO ${role}`
    );
    // Reservation, dispatch and inventory-correction lifecycle is the only
    // writer of aggregate reserved stock and inventory facts; those functions
    // are revoked from PUBLIC and granted only to the runtime role inside
    // V1_RUNTIME_GRANTS_SQL below. Direct `UPDATE inventory_balances SET
    // reserved = ...` remains denied by the original column-level grants.
    // V1 (010–014) least-privilege grants: exact column-level SQL from
    // docs/v1/V1_ARCHITECTURE.md §13.1–13.2, verified in an isolated PG 16.4 run.
    await client.query(V1_RUNTIME_GRANTS_SQL(role));
    await client.query('COMMIT');

    return { runtimeUser: input.runtimeUser, databaseName };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

const invokedPath = process.argv[1];
if (invokedPath && import.meta.url === pathToFileURL(invokedPath).href) {
  (async () => {
    try {
      const runtimeUser = process.env.RUNTIME_DB_USER?.trim();
      const runtimePassword = process.env.RUNTIME_DB_PASSWORD;
      if (!runtimeUser || !runtimePassword) {
        throw new Error('RUNTIME_DB_USER and RUNTIME_DB_PASSWORD are required.');
      }
      const result = await provisionRuntimeRole({
        adminDatabaseUrl: loadMigrationDatabaseUrl(),
        runtimeUser,
        runtimePassword,
      });
      console.log(
        `Runtime role provisioned: ${result.runtimeUser} (database ${result.databaseName}).`
      );
    } catch (error) {
      console.error(error instanceof Error ? error.message : 'Runtime role provisioning failed.');
      process.exitCode = 1;
    }
  })();
}
