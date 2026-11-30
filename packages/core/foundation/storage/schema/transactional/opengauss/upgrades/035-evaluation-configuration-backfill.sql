CREATE TABLE IF NOT EXISTS evaluation_configuration_backfills (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  operation_key varchar(128) NOT NULL,
  request_digest varchar(64) NOT NULL,
  lease_token varchar(36) NOT NULL,
  lease_until timestamptz NOT NULL,
  result_json text,
  PRIMARY KEY (project_id, workspace_id, owner_id, operation_key)
);
