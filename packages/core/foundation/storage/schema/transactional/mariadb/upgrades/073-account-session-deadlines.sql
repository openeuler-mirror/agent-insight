ALTER TABLE platform_local_sessions ADD COLUMN IF NOT EXISTS absolute_expires_at DATETIME(6);
ALTER TABLE platform_external_identity_tokens ADD COLUMN IF NOT EXISTS absolute_expires_at DATETIME(6);
