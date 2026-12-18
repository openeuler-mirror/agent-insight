CREATE TABLE IF NOT EXISTS evaluation_trace_backflow_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  operation_key varchar(128) NOT NULL,
  request_digest varchar(64) NOT NULL,
  plan_json text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, operation_key)
);
