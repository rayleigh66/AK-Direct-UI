-- NULL means the account has not chosen a preference. Never backfill from a company.
ALTER TABLE customer_users ADD COLUMN preferred_locale text;
ALTER TABLE customer_users ADD CONSTRAINT customer_users_preferred_locale_check
  CHECK (preferred_locale IN ('en', 'zh-CN', 'es', 'fr')) NOT VALID;
ALTER TABLE customer_users VALIDATE CONSTRAINT customer_users_preferred_locale_check;
