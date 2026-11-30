CREATE TABLE iam_web_accounts (
  principal_id VARCHAR(256) PRIMARY KEY,
  password_verifier TEXT,
  must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0,1)),
  password_changed_ms BIGINT NOT NULL DEFAULT 0 CHECK (password_changed_ms >= 0),
  disabled_at_ms BIGINT,
  CHECK (disabled_at_ms IS NULL OR disabled_at_ms >= 0),
  FOREIGN KEY (principal_id) REFERENCES iam_principals (principal_id)
);
