CREATE TABLE IF NOT EXISTS optimization_generator_sessions (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  session_id varchar(80) NOT NULL,
  operation_key varchar(256),
  original_title varchar(120) NOT NULL,
  title varchar(120) NOT NULL,
  updated_at timestamp with time zone NOT NULL,
  deleted_at timestamp with time zone,
  content_json text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, session_id),
  UNIQUE (project_id, workspace_id, owner_id, operation_key)
);

CREATE INDEX IF NOT EXISTS optimization_generator_sessions_owner_time
  ON optimization_generator_sessions (project_id, workspace_id, owner_id, updated_at DESC, session_id);
