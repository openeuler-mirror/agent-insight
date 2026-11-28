CREATE TABLE IF NOT EXISTS observation_trace_snapshots (
  project_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  operation_key varchar(512) NOT NULL,
  evidence text NOT NULL,
  PRIMARY KEY (project_id, principal_id, operation_key)
);
