CREATE TABLE IF NOT EXISTS platform_external_identity_tokens (
  project_id varchar(128) NOT NULL,
  provider varchar(64) NOT NULL,
  token_digest varchar(43) NOT NULL,
  kind varchar(16) NOT NULL CHECK (kind IN ('state', 'completion', 'session')),
  binding_digest varchar(43),
  payload text NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (project_id, provider, token_digest)
);

CREATE INDEX IF NOT EXISTS platform_external_identity_expiration
  ON platform_external_identity_tokens(project_id, provider, expires_at);
