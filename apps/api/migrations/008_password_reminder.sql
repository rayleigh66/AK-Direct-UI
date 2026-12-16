-- Account-scoped first-password reminder dismissal. Existing passwords remain unchanged.
ALTER TABLE customer_users ADD COLUMN password_reminder_dismissed_at timestamptz;
ALTER TABLE internal_users ADD COLUMN password_reminder_dismissed_at timestamptz;
