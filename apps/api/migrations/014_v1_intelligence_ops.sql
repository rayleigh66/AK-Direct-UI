-- AOKING Direct V1.0 · 014_v1_intelligence_ops.sql
-- Scope: P30–P38 — sales targets, customer follow-ups and notes (with version
-- history), configurable business/finance/security thresholds, system settings,
-- notification channels + templates + preferences + delivery attempts + WeCom
-- user mapping + channel health, alert incidents, audit retention/archive
-- metadata, backup/restore/maintenance metadata, and idempotent report exports.
--
-- Additive only. Migrations 001–013 are never edited. Idempotent on re-run.
-- Runtime grants are listed in docs/v1/V1_ARCHITECTURE.md.
--
-- This is the LAST V1 migration; schema_version is set to 'v1.0' here and in
-- 010–013. Readiness should require schema_version = 'v1.0' and this file.
--
-- Notification alignment (backend-intel/lead contract):
--   * outbox + deliveries status vocabulary (lowercase):
--       pending | in_flight | retry | delivered | dead_letter | uncertain | cancelled
--   * delivery channels: in_app | email | wecom_group_webhook | wecom_ws_alert
--   * dedupe key: outbox:v1:<eventId>:<recipientType>:<recipientId>:<channel>
--   * deep links: same-origin relative paths only
--       /?tab=<tab>&order=<orderUuid>   /?tab=notifications&notification=<id>
--     (IDs only; no tokens, customer names, amounts or SKU detail)
--   * mandatory events bypass notification_preferences and can never be
--     disabled; group Webhook messages carry only minimal task summaries.
--   * credentials/secrets are encrypted with SECURITY_ENCRYPTION_KEY (32-byte
--     base64 or 64 hex, explicitly injected, fail-closed in production);
--     ciphertext + key version only, never returned by API or written to logs.

-- ===========================================================================
-- P31 · Sales targets, customer follow-ups and notes
-- ===========================================================================

CREATE TABLE IF NOT EXISTS sales_targets (
  id uuid PRIMARY KEY,
  sales_user_id uuid NOT NULL REFERENCES internal_users(id),
  period_type text NOT NULL CHECK (period_type IN ('MONTH', 'QUARTER', 'YEAR')),
  period_start date NOT NULL,
  period_end date NOT NULL,
  target_amount_cents bigint NOT NULL CHECK (target_amount_cents > 0 AND target_amount_cents <= 9000000000000),
  currency char(3) NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  set_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  set_by_label text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (sales_user_id, period_type, period_start),
  CHECK (period_end >= period_start)
);
CREATE INDEX IF NOT EXISTS sales_targets_period_idx
  ON sales_targets(period_type, period_start, period_end);
CREATE INDEX IF NOT EXISTS sales_targets_sales_idx
  ON sales_targets(sales_user_id, period_start DESC);

-- Follow-up records belong to the customer's current salesperson (visibility:
-- current owner + manager/admin). Reminders are produced by a worker through
-- domain_outbox with dedupe key based on (followup id, next_contact_at).
CREATE TABLE IF NOT EXISTS customer_followups (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES customer_companies(id),
  sales_user_id uuid NOT NULL REFERENCES internal_users(id),
  followup_type text NOT NULL CHECK (followup_type IN ('CALL', 'EMAIL', 'VISIT', 'MESSAGE', 'OTHER')),
  content text NOT NULL CHECK (length(btrim(content)) BETWEEN 1 AND 2000),
  next_contact_at timestamptz,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'DONE', 'CANCELLED')),
  completed_at timestamptz,
  created_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  created_by_label text NOT NULL,
  updated_by_user_id uuid REFERENCES internal_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'DONE' OR completed_at IS NOT NULL),
  CHECK (status = 'DONE' OR completed_at IS NULL)
);
CREATE INDEX IF NOT EXISTS customer_followups_company_idx
  ON customer_followups(company_id, next_contact_at);
CREATE INDEX IF NOT EXISTS customer_followups_owner_idx
  ON customer_followups(sales_user_id, status, next_contact_at);
CREATE INDEX IF NOT EXISTS customer_followups_reminder_idx
  ON customer_followups(next_contact_at)
  WHERE status = 'OPEN' AND next_contact_at IS NOT NULL;

-- Notes are either INTERNAL (never exposed to customers) or CUSTOMER-visible.
-- Every create/update appends a full-content version row; note.content is the
-- current version and note.version equals the latest version number.
CREATE TABLE IF NOT EXISTS customer_notes (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES customer_companies(id),
  order_id uuid REFERENCES orders(id),
  visibility text NOT NULL CHECK (visibility IN ('INTERNAL', 'CUSTOMER')),
  content text NOT NULL CHECK (length(btrim(content)) BETWEEN 1 AND 5000),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  created_by_label text NOT NULL,
  updated_by_user_id uuid REFERENCES internal_users(id),
  updated_by_label text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS customer_notes_company_idx
  ON customer_notes(company_id, visibility, created_at DESC);
CREATE INDEX IF NOT EXISTS customer_notes_order_idx
  ON customer_notes(order_id) WHERE order_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS customer_note_versions (
  id uuid PRIMARY KEY,
  note_id uuid NOT NULL REFERENCES customer_notes(id),
  version integer NOT NULL CHECK (version > 0),
  content text NOT NULL CHECK (length(btrim(content)) BETWEEN 1 AND 5000),
  change_note text CHECK (change_note IS NULL OR length(change_note) <= 500),
  changed_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  changed_by_label text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (note_id, version)
);
CREATE INDEX IF NOT EXISTS customer_note_versions_note_idx
  ON customer_note_versions(note_id, version DESC);

-- ===========================================================================
-- P30/P31/P34/P35 · Configurable thresholds and system settings
-- ===========================================================================
-- Manager configures SALES/INVENTORY/CUSTOMER/FULFILLMENT/PRICING;
-- admin configures FINANCE/SECURITY/OPS (`thresholds.finance_security.manage`).
-- Every change is audited. Seeded values are initial CONFIGURABLE defaults;
-- values tagged LEGACY-VERIFY (tier/promotion caps, downgrade windows) remain
-- subject to Owner confirmation and are enforced from here instead of being
-- hard-coded in application logic or DB constraints.

CREATE TABLE IF NOT EXISTS threshold_settings (
  id uuid PRIMARY KEY,
  category text NOT NULL CHECK (category IN (
    'SALES', 'INVENTORY', 'CUSTOMER', 'FULFILLMENT', 'PRICING', 'FINANCE', 'SECURITY', 'OPS'
  )),
  threshold_key text NOT NULL CHECK (threshold_key ~ '^[a-z][a-z0-9_]{1,63}$'),
  value jsonb NOT NULL,
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  updated_by_user_id uuid REFERENCES internal_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (category, threshold_key)
);
CREATE INDEX IF NOT EXISTS threshold_settings_category_idx
  ON threshold_settings(category, threshold_key);

INSERT INTO threshold_settings (id, category, threshold_key, value, description) VALUES
  -- CUSTOMER (manager-managed, R07-Q08): activity classification only; never
  -- changes tier by itself.
  (gen_random_uuid(), 'CUSTOMER', 'active_days', '30'::jsonb,
   'Initial configurable default: customer is ACTIVE when last purchase is within N days'),
  (gen_random_uuid(), 'CUSTOMER', 'dormant_days', '90'::jsonb,
   'Initial configurable default: customer is DORMANT when no purchase for N days'),
  -- FULFILLMENT (manager-managed, R07-Q09): order promised ship date default
  -- and reminder lead times; overdue never releases stock.
  (gen_random_uuid(), 'FULFILLMENT', 'default_promised_ship_days', '7'::jsonb,
   'Initial configurable default: promised ship date = confirmation date + N days unless overridden'),
  (gen_random_uuid(), 'FULFILLMENT', 'promised_ship_overdue_notice_hours', '24'::jsonb,
   'Initial configurable default: remind when promised ship date passed by N hours'),
  (gen_random_uuid(), 'FULFILLMENT', 'reservation_expiring_notice_hours', '12'::jsonb,
   'Initial configurable default: remind before reservation expiry/expiration'),
  -- PRICING (manager-managed; LEGACY-VERIFY values pending Owner confirmation).
  (gen_random_uuid(), 'PRICING', 'tier_purchase_window_months', '12'::jsonb,
   'LEGACY-VERIFY initial default: rolling window for effective purchase amount (months)'),
  (gen_random_uuid(), 'PRICING', 'tier_downgrade_no_purchase_months', '18'::jsonb,
   'LEGACY-VERIFY initial default: no-purchase period before downgrade (months)'),
  (gen_random_uuid(), 'PRICING', 'tier_downgrade_interval_months', '12'::jsonb,
   'LEGACY-VERIFY initial default: interval for further downgrades (months)'),
  (gen_random_uuid(), 'PRICING', 'tier_max_discount_bp', '5000'::jsonb,
   'LEGACY-VERIFY initial default: maximum tier discount in basis points (5000 = 50%); engine rejects above policy'),
  (gen_random_uuid(), 'PRICING', 'promotion_max_discount_bp', '5000'::jsonb,
   'LEGACY-VERIFY initial default: maximum promotion discount in basis points; engine rejects above policy'),
  (gen_random_uuid(), 'PRICING', 'rounding_mode', '"HALF_UP"'::jsonb,
   'Initial default: integer-cents rounding HALF_UP at each engine step'),
  -- OPS thresholds (admin-managed; alerting only, never business authorization).
  (gen_random_uuid(), 'OPS', 'outbox_lag_alert_minutes', '15'::jsonb,
   'Initial default: alert when pending outbox events are older than N minutes'),
  (gen_random_uuid(), 'OPS', 'backup_age_alert_hours', '26'::jsonb,
   'Initial default: alert when the last successful full backup is older than N hours'),
  (gen_random_uuid(), 'OPS', 'backup_retention_days', '30'::jsonb,
   'Initial default: local daily-backup retention (offsite retention per Owner policy)'),
  (gen_random_uuid(), 'OPS', 'disk_usage_alert_percent', '85'::jsonb,
   'Initial default: alert when disk usage exceeds N%'),
  (gen_random_uuid(), 'OPS', 'api_error_rate_alert_percent', '5'::jsonb,
   'Initial default: alert when API 5xx rate exceeds N%'),
  -- SECURITY thresholds (admin-managed; alerting only).
  (gen_random_uuid(), 'SECURITY', 'failed_login_alert_threshold', '10'::jsonb,
   'Initial default: alert when failed logins for an account/ip window exceed N')
ON CONFLICT (category, threshold_key) DO NOTHING;

-- Non-secret system settings. Secrets/credentials NEVER live here: TOTP secrets
-- are in mfa_enrollments and channel credentials in notification_channels,
-- both encrypted under SECURITY_ENCRYPTION_KEY.
CREATE TABLE IF NOT EXISTS system_settings (
  key text PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_.]{2,79}$'),
  value jsonb NOT NULL,
  category text NOT NULL DEFAULT 'GENERAL' CHECK (length(category) BETWEEN 1 AND 40),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  updated_by_user_id uuid REFERENCES internal_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO system_settings (key, value, category, description) VALUES
  ('notifications.email.enabled', 'false'::jsonb, 'NOTIFICATIONS',
   'Master switch for outbound email; remains false until an Owner-approved SMTP channel is configured and tested'),
  ('notifications.webhook.enabled', 'false'::jsonb, 'NOTIFICATIONS',
   'Master switch for WeCom group webhooks; remains false until an Owner-approved channel + mapping is configured'),
  ('alerts.websocket.enabled', 'false'::jsonb, 'ALERTS',
   'Master switch for the wecom_ws_alert channel; remains false until real tenant credentials are verified'),
  ('security.internal_2fa_required', 'true'::jsonb, 'SECURITY',
   'R08-Q01: all internal accounts must complete 2FA before business routes (not configurable off for production)'),
  ('security.password_min_length_with_mfa', '12'::jsonb, 'SECURITY',
   'R08-Q02: minimum password length for accounts with 2FA enabled'),
  ('security.password_min_length_without_mfa', '15'::jsonb, 'SECURITY',
   'R08-Q02: minimum password length for accounts without 2FA (customers who opt out)'),
  ('security.step_up_ttl_seconds', '300'::jsonb, 'SECURITY',
   'Step-up re-authentication challenge lifetime; bound to session, actor, purpose and action digest'),
  ('customer.self_registration_enabled', 'false'::jsonb, 'CUSTOMER',
   'No customer self-registration; accounts open only through the staff request/approval flow'),
  ('order.soft_delete_requires_cancel', 'true'::jsonb, 'ORDER',
   'Logical DELETE is only allowed after cancellation and refund/release conditions are met; otherwise archive only')
ON CONFLICT (key) DO NOTHING;

-- ===========================================================================
-- P33/P34 · Notification channels, recipient mapping, templates, deliveries
-- ===========================================================================
-- `notification_channels` stores non-secret config in `config` and the encrypted
-- credential blob in `credentials_ciphertext` (+ key version). A channel can
-- only be enabled when credentials are present AND both an explicit host
-- allowlist and event-type allowlist are non-empty (SSRF / fan-out guard).
-- `wecom_user_mappings` maps internal users to WeCom UserIDs for @ mentions;
-- a missing mapping never causes a group broadcast — in-app still works and an
-- admin configuration alert is raised (R09-S01).

CREATE TABLE IF NOT EXISTS notification_channels (
  id uuid PRIMARY KEY,
  channel_type text NOT NULL CHECK (channel_type IN ('email', 'wecom_group_webhook', 'wecom_ws_alert')),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  status text NOT NULL DEFAULT 'disabled' CHECK (status IN ('disabled', 'enabled', 'testing')),
  -- Non-secret configuration only: allowed host, group/robot id, SMTP host/port/from,
  -- event filter, mention policy, etc. Never keys/tokens/passwords.
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  credentials_ciphertext text,
  credentials_key_version integer CHECK (credentials_key_version IS NULL OR credentials_key_version > 0),
  allowed_hosts text[] NOT NULL DEFAULT '{}'::text[],
  event_types text[] NOT NULL DEFAULT '{}'::text[],
  last_tested_at timestamptz,
  created_by_user_id uuid REFERENCES internal_users(id),
  updated_by_user_id uuid REFERENCES internal_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((credentials_ciphertext IS NULL) = (credentials_key_version IS NULL)),
  CHECK (
    status <> 'enabled' OR (
      credentials_ciphertext IS NOT NULL
      AND cardinality(allowed_hosts) >= 1
      AND cardinality(event_types) >= 1
    )
  ),
  CHECK (cardinality(allowed_hosts) <= 20),
  CHECK (cardinality(event_types) <= 100)
);
CREATE INDEX IF NOT EXISTS notification_channels_type_idx
  ON notification_channels(channel_type, status);

CREATE TABLE IF NOT EXISTS wecom_user_mappings (
  internal_user_id uuid PRIMARY KEY REFERENCES internal_users(id),
  wecom_userid text NOT NULL CHECK (length(btrim(wecom_userid)) BETWEEN 1 AND 128),
  active boolean NOT NULL DEFAULT true,
  mapped_by_user_id uuid REFERENCES internal_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS wecom_user_mappings_active_userid
  ON wecom_user_mappings(wecom_userid) WHERE active;

-- Message templates per channel + locale. Versions are immutable; activating a
-- new version flips `active` on the old row (kept for historical rendering).
-- Real customer email copy must be reviewed/approved by Owner before enabling
-- the email channel; no business copy is invented here.
CREATE TABLE IF NOT EXISTS notification_templates (
  id uuid PRIMARY KEY,
  template_key text NOT NULL CHECK (template_key ~ '^[a-z][a-z0-9_.]{1,79}$'),
  channel text NOT NULL CHECK (channel IN ('in_app', 'email', 'wecom_group_webhook', 'wecom_ws_alert')),
  locale text NOT NULL DEFAULT 'en' CHECK (locale IN ('en', 'zh-CN', 'es', 'fr')),
  subject_template text CHECK (subject_template IS NULL OR length(subject_template) <= 300),
  body_template text NOT NULL CHECK (length(body_template) BETWEEN 1 AND 20000),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  active boolean NOT NULL DEFAULT true,
  created_by_user_id uuid REFERENCES internal_users(id),
  updated_by_user_id uuid REFERENCES internal_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (template_key, channel, locale, version)
);
CREATE UNIQUE INDEX IF NOT EXISTS notification_templates_one_active
  ON notification_templates(template_key, channel, locale)
  WHERE active;

-- Per-user subscription preferences. Mandatory events (settlement, delete,
-- permission change, floor-price change, inventory correction, security and
-- alert incidents) bypass these switches and are always delivered in-app.
CREATE TABLE IF NOT EXISTS notification_preferences (
  internal_user_id uuid NOT NULL REFERENCES internal_users(id),
  category_id text NOT NULL REFERENCES notification_categories(id),
  in_app_enabled boolean NOT NULL DEFAULT true,
  email_enabled boolean NOT NULL DEFAULT false,
  webhook_enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (internal_user_id, category_id)
);

-- Per-recipient, per-channel delivery ledger. `in_app` rows link to the
-- materialised `notifications` row; external rows are attempted by the worker.
-- dedupe_key is globally unique so retries/fan-out cannot double-send.
CREATE TABLE IF NOT EXISTS notification_deliveries (
  id uuid PRIMARY KEY,
  outbox_id uuid REFERENCES domain_outbox(id),
  notification_id uuid REFERENCES notifications(id),
  channel text NOT NULL CHECK (channel IN ('in_app', 'email', 'wecom_group_webhook', 'wecom_ws_alert')),
  channel_id uuid REFERENCES notification_channels(id),
  recipient_type text NOT NULL CHECK (recipient_type IN ('internal', 'customer')),
  recipient_id uuid NOT NULL,
  internal_user_id uuid REFERENCES internal_users(id),
  customer_user_id uuid REFERENCES customer_users(id),
  destination text NOT NULL CHECK (length(destination) BETWEEN 1 AND 500),
  template_key text,
  template_version integer,
  locale text CHECK (locale IS NULL OR locale IN ('en', 'zh-CN', 'es', 'fr')),
  dedupe_key text NOT NULL UNIQUE CHECK (length(dedupe_key) BETWEEN 8 AND 255),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending', 'in_flight', 'retry', 'delivered', 'dead_letter', 'uncertain', 'cancelled'
  )),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 6 CHECK (max_attempts >= 1 AND max_attempts <= 20),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_attempt_at timestamptz,
  locked_at timestamptz,
  locked_by text,
  lease_expires_at timestamptz,
  delivered_at timestamptz,
  provider_message_id text,
  response_code integer,
  last_error_code text CHECK (last_error_code IS NULL OR length(last_error_code) <= 64),
  last_error_summary text CHECK (last_error_summary IS NULL OR length(last_error_summary) <= 500),
  replay_count integer NOT NULL DEFAULT 0 CHECK (replay_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (recipient_type = 'internal' AND internal_user_id = recipient_id AND customer_user_id IS NULL)
    OR (recipient_type = 'customer' AND customer_user_id = recipient_id AND internal_user_id IS NULL)
  ),
  CHECK (status <> 'delivered' OR delivered_at IS NOT NULL),
  CHECK (channel <> 'in_app' OR notification_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS notification_deliveries_dispatch_idx
  ON notification_deliveries(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS notification_deliveries_outbox_idx
  ON notification_deliveries(outbox_id);
CREATE INDEX IF NOT EXISTS notification_deliveries_channel_idx
  ON notification_deliveries(channel_id, created_at DESC);

CREATE TABLE IF NOT EXISTS channel_health (
  channel_id uuid PRIMARY KEY REFERENCES notification_channels(id) ON DELETE CASCADE,
  last_success_at timestamptz,
  last_failure_at timestamptz,
  last_error_code text CHECK (last_error_code IS NULL OR length(last_error_code) <= 64),
  consecutive_failures integer NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  last_checked_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- System alerts (R08-Q11, R08-S01). Delivered through in-app + email + the
-- WeCom WebSocket alert channel (and optionally a low-sensitivity Webhook
-- backup); an external cloud monitor independently probes the server. Failure
-- of one channel never blocks the others. `incident_key` dedupes an occurrence;
-- a resolved incident is not silently reopened (new key for a new occurrence).
CREATE TABLE IF NOT EXISTS alert_incidents (
  id uuid PRIMARY KEY,
  incident_key text NOT NULL UNIQUE CHECK (length(incident_key) BETWEEN 8 AND 200),
  category text NOT NULL CHECK (category IN ('system', 'finance', 'security', 'backup', 'outbox', 'external')),
  severity text NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  summary text NOT NULL CHECK (length(btrim(summary)) BETWEEN 1 AND 2000),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved')),
  source text NOT NULL CHECK (length(source) BETWEEN 1 AND 80),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  detected_at timestamptz NOT NULL DEFAULT now(),
  first_notified_at timestamptz,
  acknowledged_by_user_id uuid REFERENCES internal_users(id),
  acknowledged_at timestamptz,
  resolved_by_user_id uuid REFERENCES internal_users(id),
  resolved_at timestamptz,
  resolution_note text CHECK (resolution_note IS NULL OR length(resolution_note) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'acknowledged' OR acknowledged_at IS NOT NULL),
  CHECK (status <> 'resolved' OR resolved_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS alert_incidents_status_idx
  ON alert_incidents(status, severity, detected_at DESC);
CREATE INDEX IF NOT EXISTS alert_incidents_category_idx
  ON alert_incidents(category, detected_at DESC);

-- ===========================================================================
-- P35/P36 · Audit retention/archive, backup/restore and maintenance metadata
-- ===========================================================================
-- The runtime role has INSERT/SELECT on audit_logs and SELECT/INSERT on the
-- archive tables; it cannot DELETE audit rows or UPDATE them. Archiving is a
-- maintenance/worker path: it copies a period to encrypted offsite storage,
-- records the manifest/checksum/items, and marks `archived_at` via a dedicated
-- maintenance role. No deletion is enabled by default (R08-Q07; LEGACY-VERIFY
-- legal retention). Restore/major maintenance requires admin approval + step-up.

CREATE TABLE IF NOT EXISTS audit_retention_policies (
  category text PRIMARY KEY CHECK (category IN (
    'STANDARD', 'AUTH', 'SECURITY', 'CRITICAL_ORDER', 'CRITICAL_FINANCE', 'CRITICAL_INVENTORY'
  )),
  online_retention_days integer NOT NULL CHECK (online_retention_days > 0 AND online_retention_days <= 36500),
  archive_required boolean NOT NULL DEFAULT true,
  deletion_after_archive_allowed boolean NOT NULL DEFAULT false,
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  updated_by_user_id uuid REFERENCES internal_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Conservative initial policy: 365 online days for standard audit, 1825 days
-- for critical/auth/security evidence. The five-year figure is the PR #8 review
-- reference and remains a LEGACY-VERIFY/legal item; deletion is disabled.
INSERT INTO audit_retention_policies (category, online_retention_days, archive_required, deletion_after_archive_allowed, description) VALUES
  ('STANDARD', 365, true, false, 'R08-Q07: ordinary audit logs archived encrypted after 365 online days; no deletion enabled'),
  ('AUTH', 1825, true, false, 'Conservative 1825-day online minimum for authentication/security events; legal retention pending confirmation'),
  ('SECURITY', 1825, true, false, 'Conservative 1825-day online minimum for security events; legal retention pending confirmation'),
  ('CRITICAL_ORDER', 1825, true, false, 'Key order evidence retained separately; no deletion enabled'),
  ('CRITICAL_FINANCE', 1825, true, false, 'Key finance evidence retained separately; no deletion enabled'),
  ('CRITICAL_INVENTORY', 1825, true, false, 'Key inventory/dispatch evidence retained separately; no deletion enabled')
ON CONFLICT (category) DO NOTHING;

ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS archive_run_id uuid;

CREATE TABLE IF NOT EXISTS audit_archive_runs (
  id uuid PRIMARY KEY,
  category text NOT NULL REFERENCES audit_retention_policies(category),
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'completed', 'failed')),
  row_count bigint NOT NULL DEFAULT 0 CHECK (row_count >= 0),
  archive_storage_key text CHECK (archive_storage_key IS NULL OR length(archive_storage_key) <= 500),
  archive_sha256 text CHECK (archive_sha256 IS NULL OR archive_sha256 ~ '^[a-f0-9]{64}$'),
  encryption_key_ref text CHECK (encryption_key_ref IS NULL OR length(encryption_key_ref) <= 200),
  manifest jsonb NOT NULL DEFAULT '{}'::jsonb,
  started_at timestamptz,
  completed_at timestamptz,
  error_code text CHECK (error_code IS NULL OR length(error_code) <= 64),
  triggered_by_user_id uuid REFERENCES internal_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (period_end > period_start),
  CHECK (status <> 'completed' OR (completed_at IS NOT NULL AND archive_storage_key IS NOT NULL AND archive_sha256 IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS audit_archive_runs_status_idx
  ON audit_archive_runs(status, created_at DESC);

CREATE TABLE IF NOT EXISTS audit_archive_items (
  archive_run_id uuid NOT NULL REFERENCES audit_archive_runs(id),
  audit_log_id uuid NOT NULL REFERENCES audit_logs(id),
  audit_created_at timestamptz NOT NULL,
  PRIMARY KEY (archive_run_id, audit_log_id)
);
CREATE INDEX IF NOT EXISTS audit_archive_items_audit_idx
  ON audit_archive_items(audit_log_id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'audit_logs_archive_run_fk'
       AND conrelid = 'audit_logs'::regclass
  ) THEN
    ALTER TABLE audit_logs
      ADD CONSTRAINT audit_logs_archive_run_fk
      FOREIGN KEY (archive_run_id) REFERENCES audit_archive_runs(id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS audit_logs_archived_idx
  ON audit_logs(created_at)
  WHERE archived_at IS NULL;

-- Backup/restore metadata only: the actual encrypted offsite artifacts live in
-- the backup destination and are tracked by storage reference + checksum. No
-- backup credentials are stored in the database.
CREATE TABLE IF NOT EXISTS backup_runs (
  id uuid PRIMARY KEY,
  backup_type text NOT NULL CHECK (backup_type IN ('daily_full', 'hourly_wal', 'pre_upgrade', 'restore_drill', 'manual_full')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'completed', 'failed', 'verified')),
  started_at timestamptz,
  completed_at timestamptz,
  source_snapshot_at timestamptz,
  size_bytes bigint CHECK (size_bytes IS NULL OR size_bytes >= 0),
  checksum_sha256 text CHECK (checksum_sha256 IS NULL OR checksum_sha256 ~ '^[a-f0-9]{64}$'),
  storage_location_ref text CHECK (storage_location_ref IS NULL OR length(storage_location_ref) <= 500),
  encryption_key_ref text CHECK (encryption_key_ref IS NULL OR length(encryption_key_ref) <= 200),
  manifest jsonb NOT NULL DEFAULT '{}'::jsonb,
  rpo_minutes integer CHECK (rpo_minutes IS NULL OR rpo_minutes >= 0),
  error_code text CHECK (error_code IS NULL OR length(error_code) <= 64),
  notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status NOT IN ('completed', 'verified') OR (completed_at IS NOT NULL AND checksum_sha256 IS NOT NULL AND storage_location_ref IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS backup_runs_type_idx
  ON backup_runs(backup_type, completed_at DESC);

CREATE TABLE IF NOT EXISTS restore_drills (
  id uuid PRIMARY KEY,
  backup_run_id uuid REFERENCES backup_runs(id),
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'running', 'passed', 'failed')),
  started_at timestamptz,
  completed_at timestamptz,
  duration_seconds integer CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
  verified_checks jsonb NOT NULL DEFAULT '{}'::jsonb,
  rpo_minutes integer CHECK (rpo_minutes IS NULL OR rpo_minutes >= 0),
  rto_minutes integer CHECK (rto_minutes IS NULL OR rto_minutes >= 0),
  performed_by_user_id uuid REFERENCES internal_users(id),
  notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status NOT IN ('passed', 'failed') OR completed_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS restore_drills_status_idx
  ON restore_drills(status, created_at DESC);

-- Major maintenance / restore is approved by admin (R08-Q08), requires step-up
-- and runs under an active maintenance window; at most one ACTIVE window at a
-- time. The API fails closed for business writes while `ops.mode` is not
-- NORMAL (effective mode derived from ACTIVE maintenance_windows rows and this
-- table is the audit record).
CREATE TABLE IF NOT EXISTS maintenance_windows (
  id uuid PRIMARY KEY,
  mode text NOT NULL CHECK (mode IN ('MAINTENANCE', 'RESTORE')),
  status text NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED', 'APPROVED', 'ACTIVE', 'COMPLETED', 'CANCELLED')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
  requested_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  requested_by_label text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  approved_by_user_id uuid REFERENCES internal_users(id),
  approved_by_label text,
  approved_at timestamptz,
  step_up_challenge_id uuid REFERENCES step_up_challenges(id),
  started_at timestamptz,
  ended_at timestamptz,
  backup_run_id uuid REFERENCES backup_runs(id),
  restore_drill_id uuid REFERENCES restore_drills(id),
  notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status NOT IN ('APPROVED', 'ACTIVE', 'COMPLETED') OR (approved_by_user_id IS NOT NULL AND approved_at IS NOT NULL AND step_up_challenge_id IS NOT NULL)),
  CHECK (status NOT IN ('ACTIVE', 'COMPLETED') OR started_at IS NOT NULL),
  CHECK (status <> 'COMPLETED' OR ended_at IS NOT NULL),
  CHECK (status <> 'COMPLETED' OR backup_run_id IS NOT NULL OR mode = 'MAINTENANCE')
);
CREATE UNIQUE INDEX IF NOT EXISTS maintenance_windows_one_active
  ON maintenance_windows((status)) WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS maintenance_windows_status_idx
  ON maintenance_windows(status, created_at DESC);

-- ===========================================================================
-- P23/P30/P35 · Idempotent report/export jobs
-- ===========================================================================
-- Every export request (finance detail, reconciliation, analytics, after-sales
-- stats, audit) is persisted with scope + params digest + idempotency key.
-- Same key+params returns the original job; a different params digest with the
-- same key is a 409. The file is private; download re-checks the caller's
-- current permission, scope, ownership and expiry. No bearer tokens in URLs.
-- `scope`: SELF (sales own data), TEAM (manager business scope), ALL (admin).
CREATE TABLE IF NOT EXISTS report_exports (
  id uuid PRIMARY KEY,
  report_type text NOT NULL CHECK (report_type IN (
    'FINANCE_DETAIL', 'FINANCE_RECONCILIATION',
    'ANALYTICS_ORDERS', 'ANALYTICS_CUSTOMERS', 'ANALYTICS_SKU',
    'ANALYTICS_INVENTORY', 'ANALYTICS_PERFORMANCE', 'AFTER_SALES_STATS',
    'AUDIT_LOGS'
  )),
  format text NOT NULL DEFAULT 'CSV' CHECK (format IN ('CSV', 'XLSX')),
  scope text NOT NULL DEFAULT 'SELF' CHECK (scope IN ('SELF', 'TEAM', 'ALL')),
  requested_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  requested_by_label text NOT NULL,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 128),
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  params_digest text NOT NULL CHECK (params_digest ~ '^[a-f0-9]{64}$'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'completed', 'failed', 'expired')),
  file_storage_key text CHECK (file_storage_key IS NULL OR length(file_storage_key) <= 500),
  file_mime_type text CHECK (file_mime_type IS NULL OR file_mime_type IN ('text/csv', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/pdf')),
  file_sha256 text CHECK (file_sha256 IS NULL OR file_sha256 ~ '^[a-f0-9]{64}$'),
  file_byte_size integer CHECK (file_byte_size IS NULL OR (file_byte_size > 0 AND file_byte_size <= 104857600)),
  row_count integer CHECK (row_count IS NULL OR row_count >= 0),
  expires_at timestamptz,
  completed_at timestamptz,
  error_code text CHECK (error_code IS NULL OR length(error_code) <= 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (requested_by_user_id, idempotency_key),
  CHECK (status <> 'completed' OR (completed_at IS NOT NULL AND file_storage_key IS NOT NULL AND file_sha256 IS NOT NULL)),
  CHECK (status <> 'expired' OR expires_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS report_exports_requester_idx
  ON report_exports(requested_by_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS report_exports_status_idx
  ON report_exports(status, created_at);

-- ===========================================================================
-- P30–P38 · Intelligence & operations permissions and role defaults
-- ===========================================================================
-- * admin: all V1 intelligence/ops capabilities, including finance/security
--   thresholds, alerts, backup/restore/maintenance, audit export/archive,
--   channel configuration and system settings.
-- * business_admin: analytics read/export (business scope), sales targets,
--   business thresholds (SALES/INVENTORY/CUSTOMER/FULFILLMENT/PRICING),
--   follow-ups/notes; no alert/webhook channel config, no backup/restore, no
--   finance/security thresholds, no audit archive, no system settings.
-- * sales: analytics read/export scoped to own data + team ranking aggregates
--   (never other salespeople's customer/order detail), follow-ups/notes for
--   current customers.
-- * auditor: unchanged (audit.read); audit.export is admin-only by default and
--   may be explicitly granted.

INSERT INTO permissions (id, description) VALUES
  ('analytics.read', 'Read analytics dashboards, rankings and drill-downs within the caller scope'),
  ('analytics.export', 'Export analytics/after-sales reports within the caller scope'),
  ('targets.manage', 'Set and update salesperson monthly/quarterly/annual targets'),
  ('thresholds.business.manage', 'Configure SALES/INVENTORY/CUSTOMER/FULFILLMENT/PRICING thresholds and business defaults'),
  ('thresholds.finance_security.manage', 'Configure FINANCE/SECURITY/OPS alert thresholds (admin only)'),
  ('followups.write', 'Create and update customer follow-ups and internal/customer-visible notes'),
  ('notifications.config.manage', 'Configure notification channels, templates and WeCom user mappings (admin only, step-up for test sends)'),
  ('alerts.manage', 'Manage alert incidents, alert channels and test sends (admin only)'),
  ('audit.export', 'Export audit logs (admin only by default)'),
  ('audit.archive.manage', 'Run and manage audit encryption/archive jobs (admin only)'),
  ('ops.backup.manage', 'Record and manage backup/restore drill metadata and maintenance windows (admin only)'),
  ('ops.maintenance.manage', 'Approve and control maintenance/restore windows (admin only, step-up)'),
  ('settings.manage', 'Manage non-secret system settings (admin only)')
ON CONFLICT (id) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id) VALUES
  ('admin', 'analytics.read'),
  ('admin', 'analytics.export'),
  ('admin', 'targets.manage'),
  ('admin', 'thresholds.business.manage'),
  ('admin', 'thresholds.finance_security.manage'),
  ('admin', 'followups.write'),
  ('admin', 'notifications.config.manage'),
  ('admin', 'alerts.manage'),
  ('admin', 'audit.export'),
  ('admin', 'audit.archive.manage'),
  ('admin', 'ops.backup.manage'),
  ('admin', 'ops.maintenance.manage'),
  ('admin', 'settings.manage')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id) VALUES
  ('business_admin', 'analytics.read'),
  ('business_admin', 'analytics.export'),
  ('business_admin', 'targets.manage'),
  ('business_admin', 'thresholds.business.manage'),
  ('business_admin', 'followups.write')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id) VALUES
  ('sales', 'analytics.read'),
  ('sales', 'analytics.export'),
  ('sales', 'followups.write')
ON CONFLICT DO NOTHING;

INSERT INTO system_metadata (key, value)
VALUES ('schema_version', 'v1.0')
ON CONFLICT (key)
DO UPDATE SET value = EXCLUDED.value, updated_at = now();
