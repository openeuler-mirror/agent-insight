CREATE TABLE IF NOT EXISTS evaluation_trajectory_runs (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  run_kind varchar(20) NOT NULL,
  run_id varchar(96) NOT NULL,
  metadata_json text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id, workspace_id, owner_id, run_kind, run_id)
);

CREATE TABLE IF NOT EXISTS evaluation_trajectory_jobs (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  run_kind varchar(20) NOT NULL,
  run_id varchar(96) NOT NULL,
  result_id varchar(96) NOT NULL,
  dataset_id varchar(256),
  case_id varchar(256),
  task_id varchar(256),
  execution_id varchar(256),
  trace_id varchar(32),
  status varchar(16) NOT NULL,
  result_json text NOT NULL,
  input_json text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_token varchar(64),
  lease_until timestamptz,
  PRIMARY KEY (project_id, workspace_id, owner_id, run_kind, result_id),
  FOREIGN KEY (project_id, workspace_id, owner_id, run_kind, run_id)
    REFERENCES evaluation_trajectory_runs (project_id, workspace_id, owner_id, run_kind, run_id)
    ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS evaluation_trajectory_jobs_run_idx
  ON evaluation_trajectory_jobs (project_id, workspace_id, owner_id, run_kind, run_id, created_at);
CREATE INDEX IF NOT EXISTS evaluation_trajectory_jobs_queue_idx
  ON evaluation_trajectory_jobs (project_id, workspace_id, status, lease_until, created_at);

CREATE TABLE IF NOT EXISTS evaluation_trajectory_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  run_kind varchar(20) NOT NULL,
  operation_key varchar(300) NOT NULL,
  request_digest varchar(64) NOT NULL,
  response_id varchar(96) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, run_kind, operation_key)
);

CREATE TABLE IF NOT EXISTS evaluation_trajectory_datasets (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  run_kind varchar(20) NOT NULL,
  run_id varchar(96) NOT NULL,
  revision varchar(96) NOT NULL,
  dataset_json text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, run_kind, run_id, revision),
  FOREIGN KEY (project_id, workspace_id, owner_id, run_kind, run_id)
    REFERENCES evaluation_trajectory_runs (project_id, workspace_id, owner_id, run_kind, run_id)
    ON DELETE CASCADE
);
