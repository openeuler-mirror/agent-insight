CREATE TABLE IF NOT EXISTS platform_local_accounts (
  project_id VARCHAR(128) NOT NULL,
  username VARCHAR(128) NOT NULL,
  principal_id VARCHAR(128) NOT NULL,
  password_salt BYTEA NOT NULL,
  password_hash BYTEA NOT NULL,
  is_admin BOOLEAN NOT NULL DEFAULT FALSE,
  needs_password_setup BOOLEAN NOT NULL,
  disabled BOOLEAN NOT NULL DEFAULT FALSE,
  revision INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  password_updated_at TIMESTAMPTZ,
  PRIMARY KEY (project_id, username),
  UNIQUE (project_id, principal_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS platform_local_accounts_single_admin
  ON platform_local_accounts (project_id) WHERE is_admin;

CREATE TABLE IF NOT EXISTS platform_local_sessions (
  project_id VARCHAR(128) NOT NULL,
  encoded_digest VARCHAR(43) NOT NULL,
  username VARCHAR(128) NOT NULL,
  revision INTEGER NOT NULL,
  password_setup BOOLEAN NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (project_id, encoded_digest),
  FOREIGN KEY (project_id, username) REFERENCES platform_local_accounts (project_id, username)
);
CREATE INDEX IF NOT EXISTS platform_local_sessions_account ON platform_local_sessions (project_id, username);
CREATE INDEX IF NOT EXISTS platform_local_sessions_expiration ON platform_local_sessions (project_id, expires_at);

CREATE TABLE IF NOT EXISTS platform_local_login_limits (
  project_id VARCHAR(128) PRIMARY KEY,
  window_start TIMESTAMPTZ NOT NULL,
  attempts INTEGER NOT NULL
);
