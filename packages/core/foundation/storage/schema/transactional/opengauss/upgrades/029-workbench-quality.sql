CREATE TABLE IF NOT EXISTS workbench_quality_records (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  record_id varchar(128) NOT NULL,
  record_kind varchar(16) NOT NULL,
  asset_name varchar(128) NOT NULL,
  asset_version bigint NOT NULL,
  session_id varchar(256) NOT NULL,
  content_digest varchar(80) NOT NULL,
  status varchar(24) NOT NULL,
  state_json text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_token varchar(64),
  lease_until timestamptz,
  PRIMARY KEY (project_id, workspace_id, owner_id, record_id)
);
CREATE INDEX IF NOT EXISTS workbench_quality_asset_lookup_idx
  ON workbench_quality_records(project_id, workspace_id, owner_id, record_kind, asset_name, asset_version, session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS workbench_quality_claim_idx
  ON workbench_quality_records(project_id, workspace_id, record_kind, status, lease_until, created_at);
CREATE TABLE IF NOT EXISTS workbench_quality_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  operation_kind varchar(16) NOT NULL,
  operation_key varchar(256) NOT NULL,
  request_digest varchar(64) NOT NULL,
  response_id varchar(128) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, operation_kind, operation_key),
  FOREIGN KEY (project_id, workspace_id, owner_id, response_id)
    REFERENCES workbench_quality_records(project_id, workspace_id, owner_id, record_id)
);
