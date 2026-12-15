ALTER TABLE evaluation_experiments ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE evaluation_experiments ADD COLUMN IF NOT EXISTS plan_revision bigint NOT NULL DEFAULT 1;
CREATE TABLE IF NOT EXISTS evaluation_experiment_management_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  operation_key varchar(128) NOT NULL,
  experiment_id varchar(36) NOT NULL,
  request_digest varchar(64) NOT NULL,
  response_json text NOT NULL,
  PRIMARY KEY(project_id,workspace_id,owner_id,operation_key)
);
CREATE TABLE IF NOT EXISTS evaluation_experiment_cancellations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  experiment_id varchar(36) NOT NULL,
  cancellation_id varchar(36) NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(project_id,workspace_id,owner_id,experiment_id),
  UNIQUE(project_id,workspace_id,owner_id,cancellation_id)
);
