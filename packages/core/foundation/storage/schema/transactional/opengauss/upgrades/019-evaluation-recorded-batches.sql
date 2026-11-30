CREATE TABLE IF NOT EXISTS evaluation_recorded_batches (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  batch_id varchar(36) NOT NULL,
  name varchar(120) NOT NULL,
  created_at timestamptz NOT NULL,
  config_json text NOT NULL,
  rows_json text NOT NULL,
  create_key varchar(128) NOT NULL,
  create_digest varchar(64) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, batch_id),
  UNIQUE (project_id, workspace_id, owner_id, create_key)
);

CREATE TABLE IF NOT EXISTS evaluation_recorded_batch_runs (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  batch_id varchar(36) NOT NULL,
  run_id varchar(36) NOT NULL,
  sources_json text NOT NULL,
  state varchar(16) NOT NULL CHECK (state IN ('queued', 'running', 'completed', 'cancelled')),
  queued_at timestamptz NOT NULL,
  lease_token varchar(36),
  lease_until timestamptz,
  PRIMARY KEY (project_id, workspace_id, owner_id, batch_id, run_id),
  FOREIGN KEY (project_id, workspace_id, owner_id, batch_id)
    REFERENCES evaluation_recorded_batches (project_id, workspace_id, owner_id, batch_id),
  CHECK ((state = 'running') = (lease_token IS NOT NULL AND lease_until IS NOT NULL)),
  CHECK ((lease_token IS NULL) = (lease_until IS NULL))
);

CREATE INDEX IF NOT EXISTS evaluation_recorded_batch_queue
  ON evaluation_recorded_batch_runs (project_id, workspace_id, state, queued_at, run_id);

CREATE TABLE IF NOT EXISTS evaluation_recorded_batch_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  batch_id varchar(36) NOT NULL,
  operation_key varchar(128) NOT NULL,
  request_digest varchar(64) NOT NULL,
  result_json text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, batch_id, operation_key),
  FOREIGN KEY (project_id, workspace_id, owner_id, batch_id)
    REFERENCES evaluation_recorded_batches (project_id, workspace_id, owner_id, batch_id)
);
