CREATE TABLE IF NOT EXISTS evaluation_workbench_sessions (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  session_id varchar(96) NOT NULL,
  body_json text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id, workspace_id, owner_id, session_id)
);

CREATE TABLE IF NOT EXISTS evaluation_workbench_experiments (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  experiment_id varchar(96) NOT NULL,
  body_json text NOT NULL,
  due_at timestamptz,
  worker_token varchar(64),
  worker_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id, workspace_id, owner_id, experiment_id)
);
CREATE INDEX IF NOT EXISTS evaluation_workbench_due
  ON evaluation_workbench_experiments (project_id, workspace_id, due_at, experiment_id) WHERE due_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS evaluation_workbench_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  operation_key varchar(96) NOT NULL,
  request_digest varchar(64) NOT NULL,
  response_json text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, operation_key)
);
