CREATE TABLE IF NOT EXISTS platform_device_install_tokens (
  project_id varchar(128) NOT NULL,
  token_hash varchar(64) NOT NULL,
  owner_id varchar(256) NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (project_id, token_hash)
);

CREATE TABLE IF NOT EXISTS platform_registered_devices (
  project_id varchar(128) NOT NULL,
  client_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  credential_hash varchar(64) NOT NULL,
  name text NOT NULL,
  hostname text,
  agent_version text,
  platforms_json text NOT NULL,
  capability_revision varchar(256),
  last_seen_at timestamptz NOT NULL,
  disconnected boolean NOT NULL DEFAULT false,
  PRIMARY KEY (project_id, client_id),
  UNIQUE (project_id, credential_hash)
);

CREATE INDEX IF NOT EXISTS platform_registered_devices_owner ON platform_registered_devices(project_id, owner_id);
