CREATE TABLE IF NOT EXISTS observation_execution_annotations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  execution_id varchar(49) NOT NULL,
  query_text text,
  label text,
  feedback_json text,
  PRIMARY KEY (project_id, workspace_id, principal_id, execution_id)
);
