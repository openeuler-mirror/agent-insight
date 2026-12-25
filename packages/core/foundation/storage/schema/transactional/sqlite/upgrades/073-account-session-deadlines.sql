ALTER TABLE platform_local_sessions ADD COLUMN absolute_expires_at TEXT;
ALTER TABLE platform_external_identity_tokens ADD COLUMN absolute_expires_at TEXT;
