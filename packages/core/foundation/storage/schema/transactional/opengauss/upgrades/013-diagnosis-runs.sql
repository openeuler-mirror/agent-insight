CREATE TABLE IF NOT EXISTS diagnosis_trace_runs (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  run_id varchar(64) NOT NULL,
  operation_key varchar(256) NOT NULL,
  input_digest varchar(64) NOT NULL,
  report_json text NOT NULL,
  created_at timestamp with time zone NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, run_id),
  UNIQUE (project_id, workspace_id, owner_id, operation_key)
);
