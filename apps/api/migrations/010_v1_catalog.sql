-- AOKING Direct V1.0 · 010_v1_catalog.sql
-- Scope: P03–P08 (product/SKU multilingual data, packaging & customs defaults
-- with SKU overrides, field/image change history, product import batches/rows,
-- image workbench matching, manual stock / stock-count discrepancy / SKU freeze,
-- and the V1 permission split for catalogue and inventory).
--
-- Additive only. Migrations 001–009 are never edited. Every statement is
-- idempotent so a manual re-run is safe. The runtime DB role is granted on this
-- file's new tables/columns by provision-runtime-role.ts; the exact list lives
-- in docs/v1/V1_ARCHITECTURE.md ("运行时授权清单").
--
-- Cross-domain keys used by later migrations/services:
--   products(id), product_skus(id), product_images(id), product_code, sku_code
--   product_import_batches(id) — referenced by catalog_change_events.import_batch_id
--   inventory_discrepancies(id) / inventory_sku_freezes(id) — referenced by 013
--     inventory_correction_requests.discrepancy_id / after-sales flows.

-- ---------------------------------------------------------------------------
-- P03 · Multilingual product / SKU / series / tag / category data
-- ---------------------------------------------------------------------------

-- Product style is a first-class field (U09 template: category, style,
-- specification, material, description). Existing title/title_en/description/
-- description_en/material/capacity_or_size/category stay untouched for 4B-03
-- readers; V1 translations carry the per-locale values.
ALTER TABLE products
  ADD COLUMN IF NOT EXISTS style text NOT NULL DEFAULT '';
ALTER TABLE product_skus
  ADD COLUMN IF NOT EXISTS sort_order integer NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS product_translations (
  product_id uuid NOT NULL REFERENCES products(id),
  locale text NOT NULL CHECK (locale IN ('en', 'zh-CN', 'es', 'fr')),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  style text NOT NULL DEFAULT '',
  material text NOT NULL DEFAULT '',
  capacity_or_size text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT '',
  updated_by_user_id uuid REFERENCES internal_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (product_id, locale)
);
CREATE INDEX IF NOT EXISTS product_translations_locale_idx
  ON product_translations(locale);

CREATE TABLE IF NOT EXISTS sku_translations (
  sku_id uuid NOT NULL REFERENCES product_skus(id),
  locale text NOT NULL CHECK (locale IN ('en', 'zh-CN', 'es', 'fr')),
  color_name text NOT NULL CHECK (length(btrim(color_name)) BETWEEN 1 AND 80),
  updated_by_user_id uuid REFERENCES internal_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sku_id, locale)
);

CREATE TABLE IF NOT EXISTS series_translations (
  series_id text NOT NULL REFERENCES series_definitions(id),
  locale text NOT NULL CHECK (locale IN ('en', 'zh-CN', 'es', 'fr')),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (series_id, locale)
);

CREATE TABLE IF NOT EXISTS feature_tag_translations (
  tag_id text NOT NULL REFERENCES feature_tags(id),
  locale text NOT NULL CHECK (locale IN ('en', 'zh-CN', 'es', 'fr')),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tag_id, locale)
);

-- Category is the existing free-text `products.category` value used as the
-- stable key; translations are keyed by that value so 4B-03 rows need no
-- backfill. Missing locale falls back to English per R09-S02.
CREATE TABLE IF NOT EXISTS catalog_category_translations (
  category_key text NOT NULL CHECK (length(btrim(category_key)) BETWEEN 1 AND 120),
  locale text NOT NULL CHECK (locale IN ('en', 'zh-CN', 'es', 'fr')),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (category_key, locale)
);

-- ---------------------------------------------------------------------------
-- P03 · Product packaging & customs defaults + SKU overrides
-- ---------------------------------------------------------------------------
-- Product defaults are the base values. A SKU override row stores NULL for
-- "inherit product default"; an empty string (`''`) for a text field is an
-- EXPLICIT clear (U09 clear protocol); `{}` for declaration_elements is an
-- explicit empty object. Numeric fields cannot be cleared, only inherited.
-- Packaging/customs facts used for an actual shipment are snapshotted in 013
-- (packing cartons / order documents) and never written back here.

CREATE TABLE IF NOT EXISTS product_packaging_defaults (
  product_id uuid PRIMARY KEY REFERENCES products(id),
  packaging_type text NOT NULL DEFAULT '' CHECK (length(packaging_type) <= 80),
  units_per_carton integer CHECK (units_per_carton IS NULL OR (units_per_carton > 0 AND units_per_carton <= 100000)),
  carton_length_cm numeric(8, 2) CHECK (carton_length_cm IS NULL OR (carton_length_cm > 0 AND carton_length_cm <= 1000)),
  carton_width_cm numeric(8, 2) CHECK (carton_width_cm IS NULL OR (carton_width_cm > 0 AND carton_width_cm <= 1000)),
  carton_height_cm numeric(8, 2) CHECK (carton_height_cm IS NULL OR (carton_height_cm > 0 AND carton_height_cm <= 1000)),
  carton_gross_weight_kg numeric(10, 3) CHECK (carton_gross_weight_kg IS NULL OR (carton_gross_weight_kg > 0 AND carton_gross_weight_kg <= 100000)),
  carton_net_weight_kg numeric(10, 3) CHECK (carton_net_weight_kg IS NULL OR (carton_net_weight_kg > 0 AND carton_net_weight_kg <= 100000)),
  -- CBM = cm³ / 1,000,000; derived so the three dimensions can never disagree.
  carton_cbm numeric GENERATED ALWAYS AS
    (carton_length_cm * carton_width_cm * carton_height_cm / 1000000.0) STORED,
  hs_code text NOT NULL DEFAULT '' CHECK (length(hs_code) <= 32),
  customs_name_en text NOT NULL DEFAULT '' CHECK (length(customs_name_en) <= 200),
  customs_name_zh text NOT NULL DEFAULT '' CHECK (length(customs_name_zh) <= 200),
  customs_material text NOT NULL DEFAULT '' CHECK (length(customs_material) <= 200),
  customs_origin_country text CHECK (customs_origin_country IS NULL OR customs_origin_country = '' OR customs_origin_country ~ '^[A-Z]{3}$'),
  customs_unit text NOT NULL DEFAULT '' CHECK (length(customs_unit) <= 32),
  customs_usage text NOT NULL DEFAULT '' CHECK (length(customs_usage) <= 200),
  declaration_elements jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by_user_id uuid REFERENCES internal_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (carton_gross_weight_kg IS NULL OR carton_net_weight_kg IS NULL OR carton_gross_weight_kg >= carton_net_weight_kg)
);

CREATE TABLE IF NOT EXISTS sku_packaging_overrides (
  sku_id uuid PRIMARY KEY REFERENCES product_skus(id),
  packaging_type text CHECK (packaging_type IS NULL OR length(packaging_type) <= 80),
  units_per_carton integer CHECK (units_per_carton IS NULL OR (units_per_carton > 0 AND units_per_carton <= 100000)),
  carton_length_cm numeric(8, 2) CHECK (carton_length_cm IS NULL OR (carton_length_cm > 0 AND carton_length_cm <= 1000)),
  carton_width_cm numeric(8, 2) CHECK (carton_width_cm IS NULL OR (carton_width_cm > 0 AND carton_width_cm <= 1000)),
  carton_height_cm numeric(8, 2) CHECK (carton_height_cm IS NULL OR (carton_height_cm > 0 AND carton_height_cm <= 1000)),
  carton_gross_weight_kg numeric(10, 3) CHECK (carton_gross_weight_kg IS NULL OR (carton_gross_weight_kg > 0 AND carton_gross_weight_kg <= 100000)),
  carton_net_weight_kg numeric(10, 3) CHECK (carton_net_weight_kg IS NULL OR (carton_net_weight_kg > 0 AND carton_net_weight_kg <= 100000)),
  carton_cbm numeric GENERATED ALWAYS AS
    (carton_length_cm * carton_width_cm * carton_height_cm / 1000000.0) STORED,
  hs_code text CHECK (hs_code IS NULL OR length(hs_code) <= 32),
  customs_name_en text CHECK (customs_name_en IS NULL OR length(customs_name_en) <= 200),
  customs_name_zh text CHECK (customs_name_zh IS NULL OR length(customs_name_zh) <= 200),
  customs_material text CHECK (customs_material IS NULL OR length(customs_material) <= 200),
  customs_origin_country text CHECK (customs_origin_country IS NULL OR customs_origin_country = '' OR customs_origin_country ~ '^[A-Z]{3}$'),
  customs_unit text CHECK (customs_unit IS NULL OR length(customs_unit) <= 32),
  customs_usage text CHECK (customs_usage IS NULL OR length(customs_usage) <= 200),
  declaration_elements jsonb,
  updated_by_user_id uuid REFERENCES internal_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (carton_gross_weight_kg IS NULL OR carton_net_weight_kg IS NULL OR carton_gross_weight_kg >= carton_net_weight_kg)
);

-- ---------------------------------------------------------------------------
-- P04/P06 · Image workbench, filename matching, image change history
-- ---------------------------------------------------------------------------
-- Product image bytes keep the 4B-03 limits (<= 4 MiB, jpeg/png/webp) and the
-- public/private storage namespace split. Private attachments (finance
-- vouchers, delivery evidence, after-sales evidence, exports) never live in
-- product_images and are served only through authorised download routes.

CREATE TABLE IF NOT EXISTS media_upload_batches (
  id uuid PRIMARY KEY,
  source text NOT NULL CHECK (source IN ('UPLOAD', 'PASTE', 'FILE_NAME_MATCH')),
  status text NOT NULL DEFAULT 'STAGED'
    CHECK (status IN ('STAGED', 'PARTIALLY_CONFIRMED', 'CONFIRMED', 'CANCELLED')),
  item_count integer NOT NULL DEFAULT 0 CHECK (item_count >= 0 AND item_count <= 500),
  note text CHECK (note IS NULL OR length(note) <= 500),
  created_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS media_upload_batches_creator_idx
  ON media_upload_batches(created_by_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS media_upload_items (
  id uuid PRIMARY KEY,
  batch_id uuid NOT NULL REFERENCES media_upload_batches(id),
  original_filename text NOT NULL CHECK (length(btrim(original_filename)) BETWEEN 1 AND 255),
  storage_key text NOT NULL UNIQUE,
  mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  byte_size integer NOT NULL CHECK (byte_size > 0 AND byte_size <= 4194304),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  width_px integer CHECK (width_px IS NULL OR (width_px > 0 AND width_px <= 20000)),
  height_px integer CHECK (height_px IS NULL OR (height_px > 0 AND height_px <= 20000)),
  -- Filename matching is only a SUGGESTION. Binding happens only after an
  -- explicit human confirmation that sets status = 'BOUND' (R03-Q04).
  match_kind text NOT NULL DEFAULT 'NONE' CHECK (match_kind IN ('PRODUCT_CODE', 'SKU_CODE', 'NONE')),
  suggested_product_id uuid REFERENCES products(id),
  suggested_sku_id uuid REFERENCES product_skus(id),
  matched_product_id uuid REFERENCES products(id),
  matched_sku_id uuid REFERENCES product_skus(id),
  image_category text NOT NULL DEFAULT 'GALLERY'
    CHECK (image_category IN ('GALLERY', 'ANGLE', 'DETAIL', 'SCENE', 'COLOR')),
  status text NOT NULL DEFAULT 'STAGED'
    CHECK (status IN ('STAGED', 'BOUND', 'REJECTED', 'SKIPPED')),
  bound_image_id uuid REFERENCES product_images(id),
  bound_sku_id uuid REFERENCES product_skus(id),
  error_code text CHECK (error_code IS NULL OR length(error_code) <= 64),
  confirmed_by_user_id uuid REFERENCES internal_users(id),
  confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'BOUND' OR (bound_image_id IS NOT NULL AND matched_product_id IS NOT NULL AND confirmed_by_user_id IS NOT NULL AND confirmed_at IS NOT NULL)),
  CHECK (status <> 'REJECTED' OR confirmed_at IS NOT NULL),
  CHECK (match_kind <> 'SKU_CODE' OR suggested_sku_id IS NOT NULL),
  CHECK (match_kind <> 'PRODUCT_CODE' OR suggested_product_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS media_upload_items_batch_idx
  ON media_upload_items(batch_id, created_at);
CREATE INDEX IF NOT EXISTS media_upload_items_status_idx
  ON media_upload_items(batch_id, status);

ALTER TABLE product_images
  ADD COLUMN IF NOT EXISTS image_category text NOT NULL DEFAULT 'GALLERY';
ALTER TABLE product_images
  ADD COLUMN IF NOT EXISTS width_px integer;
ALTER TABLE product_images
  ADD COLUMN IF NOT EXISTS height_px integer;
ALTER TABLE product_images
  ADD COLUMN IF NOT EXISTS original_filename text;
ALTER TABLE product_images
  ADD COLUMN IF NOT EXISTS upload_batch_id uuid REFERENCES media_upload_batches(id);
ALTER TABLE product_images
  ADD COLUMN IF NOT EXISTS removed_by_user_id uuid REFERENCES internal_users(id);
ALTER TABLE product_images
  ADD COLUMN IF NOT EXISTS removed_reason text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'product_images_v1_image_category_check'
       AND conrelid = 'product_images'::regclass
  ) THEN
    ALTER TABLE product_images
      ADD CONSTRAINT product_images_v1_image_category_check
      CHECK (image_category IN ('GALLERY', 'ANGLE', 'DETAIL', 'SCENE', 'COLOR'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'product_images_v1_dimensions_check'
       AND conrelid = 'product_images'::regclass
  ) THEN
    ALTER TABLE product_images
      ADD CONSTRAINT product_images_v1_dimensions_check
      CHECK ((width_px IS NULL OR (width_px > 0 AND width_px <= 20000))
         AND (height_px IS NULL OR (height_px > 0 AND height_px <= 20000)));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS product_images_batch_idx
  ON product_images(upload_batch_id);
CREATE INDEX IF NOT EXISTS product_images_category_idx
  ON product_images(product_id, image_category)
  WHERE removed_at IS NULL;

-- Append-only history for every image field/binding change; removed images are
-- soft-removed (removed_at) and retained while referenced by history, orders or
-- documents. Clearing orphan storage is an offline maintenance task that must
-- keep references recorded here.
CREATE TABLE IF NOT EXISTS product_image_history (
  id uuid PRIMARY KEY,
  product_id uuid NOT NULL REFERENCES products(id),
  image_id uuid NOT NULL REFERENCES product_images(id),
  action text NOT NULL CHECK (action IN (
    'UPLOADED', 'BOUND', 'UNBOUND', 'REPLACED', 'PRIMARY_CHANGED',
    'REORDERED', 'REMOVED', 'RESTORED', 'METADATA_CHANGED'
  )),
  before_data jsonb,
  after_data jsonb,
  actor_type text NOT NULL CHECK (actor_type IN ('internal', 'system')),
  actor_id uuid,
  actor_label text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS product_image_history_product_idx
  ON product_image_history(product_id, created_at DESC);
CREATE INDEX IF NOT EXISTS product_image_history_image_idx
  ON product_image_history(image_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- P05/P06 · Product import (CSV/XLSX), preview diff, atomic commit, history
-- ---------------------------------------------------------------------------
-- The batch is the server-side preview snapshot. Commit re-checks permissions,
-- preview expiry, row-level expected versions and publish constraints inside
-- one transaction; a repeated commit returns the stored result. New products
-- are always DRAFT. Published products keep their published state only when
-- the full post-update catalogue still satisfies the publish conditions;
-- otherwise the whole batch is rejected. Imports can never publish, delete,
-- set floor price or alter reserved stock. Price columns require
-- `pricing.base.write` in addition to `catalog.write`.

CREATE TABLE IF NOT EXISTS product_import_batches (
  id uuid PRIMARY KEY,
  idempotency_key text NOT NULL UNIQUE CHECK (length(idempotency_key) BETWEEN 8 AND 128),
  payload_digest text NOT NULL CHECK (payload_digest ~ '^[a-f0-9]{64}$'),
  template_version text NOT NULL DEFAULT 'v1' CHECK (length(template_version) BETWEEN 1 AND 32),
  source_name text CHECK (source_name IS NULL OR length(source_name) <= 255),
  source_format text NOT NULL CHECK (source_format IN ('CSV', 'XLSX')),
  row_count integer NOT NULL CHECK (row_count >= 0 AND row_count <= 2000),
  status text NOT NULL DEFAULT 'PREVIEWED'
    CHECK (status IN ('PREVIEWED', 'COMMITTED', 'FAILED', 'CANCELLED')),
  created_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  created_by_label text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  preview_expires_at timestamptz NOT NULL,
  committed_at timestamptz,
  committed_by_user_id uuid REFERENCES internal_users(id),
  committed_by_label text,
  failure_code text CHECK (failure_code IS NULL OR length(failure_code) <= 64),
  failure_message text CHECK (failure_message IS NULL OR length(failure_message) <= 1000),
  CHECK (preview_expires_at > created_at),
  CHECK (status <> 'COMMITTED' OR (committed_at IS NOT NULL AND committed_by_user_id IS NOT NULL)),
  CHECK (status <> 'FAILED' OR failure_code IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS product_import_batches_creator_idx
  ON product_import_batches(created_by_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS product_import_batches_status_idx
  ON product_import_batches(status, created_at DESC);

CREATE TABLE IF NOT EXISTS product_import_rows (
  batch_id uuid NOT NULL REFERENCES product_import_batches(id),
  row_number integer NOT NULL CHECK (row_number > 0),
  sheet_name text NOT NULL CHECK (length(sheet_name) BETWEEN 1 AND 64),
  entity_type text NOT NULL CHECK (entity_type IN ('PRODUCT', 'SKU', 'PACKAGING', 'SKU_PACKAGING', 'INSTRUCTION')),
  operation text NOT NULL CHECK (operation IN ('CREATE', 'UPDATE', 'SKIP')),
  product_code text CHECK (product_code IS NULL OR length(product_code) BETWEEN 1 AND 64),
  sku_code text CHECK (sku_code IS NULL OR length(sku_code) BETWEEN 1 AND 64),
  -- CREATE/UPDATE = would change data; NO_CHANGE = identical; ERROR = blocked;
  -- SKIP = intentionally ignored (e.g. the non-persisted Instructions sheet).
  action text NOT NULL CHECK (action IN ('CREATE', 'UPDATE', 'NO_CHANGE', 'ERROR', 'SKIP')),
  error_code text CHECK (error_code IS NULL OR length(error_code) <= 64),
  error_message text CHECK (error_message IS NULL OR length(error_message) <= 1000),
  raw_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  normalized_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  before_data jsonb,
  diff jsonb NOT NULL DEFAULT '{}'::jsonb,
  price_change boolean NOT NULL DEFAULT false,
  resulting_product_id uuid,
  resulting_sku_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (batch_id, row_number),
  CHECK (entity_type <> 'SKU' OR sku_code IS NOT NULL),
  CHECK (entity_type <> 'PRODUCT' OR product_code IS NOT NULL),
  CHECK (action <> 'ERROR' OR error_code IS NOT NULL)
);

-- Persist the immutable committed result so a repeated commit returns the
-- original outcome instead of later catalogue state (mirrors 005 inventory).
CREATE TABLE IF NOT EXISTS product_import_commit_results (
  batch_id uuid PRIMARY KEY REFERENCES product_import_batches(id),
  committed_at timestamptz NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Append-only field change history. Price fields are recorded in 011's
-- sku_price_history / sku_floor_price_history; this table records the
-- remaining catalogue fields, packaging/customs, translations and images
-- (image actions also appear in product_image_history).
CREATE TABLE IF NOT EXISTS catalog_change_events (
  id uuid PRIMARY KEY,
  entity_type text NOT NULL CHECK (entity_type IN (
    'PRODUCT', 'SKU', 'TRANSLATION', 'PACKAGING_DEFAULT', 'SKU_PACKAGING_OVERRIDE', 'IMAGE'
  )),
  entity_id text NOT NULL,
  product_id uuid,
  sku_id uuid,
  field_name text NOT NULL CHECK (length(field_name) BETWEEN 1 AND 80),
  before_data jsonb,
  after_data jsonb,
  change_source text NOT NULL
    CHECK (change_source IN ('MANUAL', 'IMPORT', 'IMAGE_WORKBENCH', 'PUBLISH', 'SYSTEM')),
  import_batch_id uuid REFERENCES product_import_batches(id),
  actor_type text NOT NULL CHECK (actor_type IN ('internal', 'system')),
  actor_id uuid,
  actor_label text NOT NULL,
  reason text CHECK (reason IS NULL OR length(reason) <= 500),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS catalog_change_events_product_idx
  ON catalog_change_events(product_id, created_at DESC);
CREATE INDEX IF NOT EXISTS catalog_change_events_sku_idx
  ON catalog_change_events(sku_id, created_at DESC);
CREATE INDEX IF NOT EXISTS catalog_change_events_import_idx
  ON catalog_change_events(import_batch_id);
CREATE INDEX IF NOT EXISTS catalog_change_events_created_idx
  ON catalog_change_events(created_at DESC);

-- ---------------------------------------------------------------------------
-- P07 · Stock-count discrepancy and SKU sales freeze
-- ---------------------------------------------------------------------------
-- inventory_balances keeps its 004 invariant on_hand >= reserved + unsellable
-- (never relaxed). When a physical count is below the recorded on_hand the
-- operator records a discrepancy instead of writing a smaller on_hand; if the
-- count is below `reserved` the API MUST also insert an ACTIVE SKU freeze in
-- the same transaction so new sales/confirmation/cart additions are blocked
-- while the lock stays in place (R09-Q09). Resolution happens through an
-- approved 013 inventory correction (possibly RELEASE_RESERVED + on-hand
-- adjustment) and/or a manager release of the freeze; the old reservation
-- lines are never deleted or faked.

CREATE TABLE IF NOT EXISTS inventory_discrepancies (
  id uuid PRIMARY KEY,
  sku_id uuid NOT NULL REFERENCES product_skus(id),
  warehouse_id uuid NOT NULL REFERENCES warehouses(id),
  on_hand_recorded integer NOT NULL CHECK (on_hand_recorded >= 0),
  reserved_recorded integer NOT NULL CHECK (reserved_recorded >= 0),
  unsellable_recorded integer NOT NULL CHECK (unsellable_recorded >= 0),
  counted_on_hand integer NOT NULL CHECK (counted_on_hand >= 0),
  shortage_quantity integer NOT NULL CHECK (shortage_quantity > 0),
  counted_at timestamptz NOT NULL,
  counted_by_user_id uuid NOT NULL REFERENCES internal_users(id),
  counted_by_label text NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'RESOLVED', 'DISMISSED')),
  freeze_required boolean NOT NULL,
  resolution_correction_id uuid,
  resolved_by_user_id uuid REFERENCES internal_users(id),
  resolved_by_label text,
  resolved_at timestamptz,
  resolution_note text CHECK (resolution_note IS NULL OR length(resolution_note) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (on_hand_recorded >= reserved_recorded + unsellable_recorded),
  CHECK (shortage_quantity = on_hand_recorded - counted_on_hand),
  CHECK (freeze_required = (counted_on_hand < reserved_recorded)),
  CHECK (status <> 'OPEN' OR (resolved_at IS NULL AND resolved_by_user_id IS NULL)),
  CHECK (status = 'OPEN' OR resolved_at IS NOT NULL),
  CHECK (status <> 'RESOLVED' OR (resolution_note IS NOT NULL AND resolution_correction_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS inventory_discrepancies_sku_idx
  ON inventory_discrepancies(sku_id, warehouse_id, created_at DESC);
CREATE INDEX IF NOT EXISTS inventory_discrepancies_status_idx
  ON inventory_discrepancies(status, created_at DESC);

CREATE TABLE IF NOT EXISTS inventory_sku_freezes (
  id uuid PRIMARY KEY,
  sku_id uuid NOT NULL REFERENCES product_skus(id),
  discrepancy_id uuid REFERENCES inventory_discrepancies(id),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'RELEASED')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
  created_by_user_id uuid REFERENCES internal_users(id),
  created_by_label text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  released_by_user_id uuid REFERENCES internal_users(id),
  released_by_label text,
  released_at timestamptz,
  release_reason text CHECK (release_reason IS NULL OR length(release_reason) <= 1000),
  CHECK (status <> 'RELEASED' OR (released_at IS NOT NULL AND released_by_user_id IS NOT NULL)),
  CHECK (status <> 'ACTIVE' OR (released_at IS NULL AND released_by_user_id IS NULL))
);
-- At most one ACTIVE freeze per SKU; an active freeze blocks cart addition,
-- plan save/acceptance, order submission and confirmation until released.
CREATE UNIQUE INDEX IF NOT EXISTS inventory_sku_freezes_active
  ON inventory_sku_freezes(sku_id)
  WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS inventory_sku_freezes_sku_idx
  ON inventory_sku_freezes(sku_id, created_at DESC);
CREATE INDEX IF NOT EXISTS inventory_sku_freezes_discrepancy_idx
  ON inventory_sku_freezes(discrepancy_id);

-- ---------------------------------------------------------------------------
-- P06/P07 · V1 catalogue & inventory permission split
-- ---------------------------------------------------------------------------
-- Existing legacy keys (catalog.manage, inventory.manage) remain granted to
-- admin exactly as before so 4B tests keep passing. V1 routes use the granular
-- keys below; `catalog.manage`/`inventory.manage` must not bypass them:
--   * product/SKU content, packaging/customs, translations  -> catalog.write
--   * image workbench upload/bind/reorder/remove           -> media.write
--   * publish / unpublish                                  -> catalog.publish
--   * base wholesale price edit (incl. price columns in import) -> pricing.base.write
--   * stock register/adjust/import                         -> inventory.adjust
--   * discrepancy resolution & SKU freeze release          -> inventory.discrepancy.manage
-- Where a request changes both content and price, BOTH keys are required.
-- `sales` and `auditor` keep their 4B-03 grants unchanged.

INSERT INTO permissions (id, description) VALUES
  ('catalog.write', 'Create and edit product/SKU content, packaging & customs defaults/overrides and translations'),
  ('media.write', 'Upload, match, bind, reorder, replace and remove product images'),
  ('catalog.publish', 'Publish and unpublish catalogue products'),
  ('pricing.base.write', 'Edit SKU base wholesale prices (manual or via product import)'),
  ('inventory.adjust', 'Register, adjust and import physical/unsellable stock without approval'),
  ('inventory.discrepancy.manage', 'Review stock-count discrepancies and release or retain SKU sales freezes')
ON CONFLICT (id) DO NOTHING;

-- admin: full V1 catalogue/inventory capability.
INSERT INTO role_permissions (role_id, permission_id) VALUES
  ('admin', 'catalog.write'),
  ('admin', 'media.write'),
  ('admin', 'catalog.publish'),
  ('admin', 'pricing.base.write'),
  ('admin', 'inventory.adjust'),
  ('admin', 'inventory.discrepancy.manage')
ON CONFLICT DO NOTHING;

-- business_admin defaults (R04-Q06 base price; R09-Q09 discrepancy/freeze
-- coordination; read-only catalogue/inventory). Recording, publishing, media
-- and stock adjustment stay independently granted; no default inventory write.
INSERT INTO role_permissions (role_id, permission_id) VALUES
  ('business_admin', 'catalog.read'),
  ('business_admin', 'inventory.read'),
  ('business_admin', 'pricing.base.write'),
  ('business_admin', 'inventory.discrepancy.manage')
ON CONFLICT DO NOTHING;

-- sales: unchanged (catalog.read, inventory.read already granted in 004).
-- auditor: unchanged (catalog.read already granted in 004).
-- Explicit independent grants for business_admin/sales (catalog.write,
-- media.write, catalog.publish, inventory.adjust) are performed per account
-- by admin via `rbac.manage`; no role default is added here.

INSERT INTO system_metadata (key, value)
VALUES ('schema_version', 'v1.0')
ON CONFLICT (key)
DO UPDATE SET value = EXCLUDED.value, updated_at = now();
