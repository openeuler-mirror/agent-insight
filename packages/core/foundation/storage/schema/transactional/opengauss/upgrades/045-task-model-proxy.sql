CREATE TABLE IF NOT EXISTS platform_task_model_sessions (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  task_id varchar(256) NOT NULL,
  session_json text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at timestamptz NOT NULL,
  sealed_at timestamptz,
  result_json text,
  PRIMARY KEY(project_id, workspace_id, owner_id, task_id)
);

CREATE TABLE IF NOT EXISTS platform_task_model_calls (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  task_id varchar(256) NOT NULL,
  call_id varchar(36) NOT NULL,
  input_text text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  lease_until timestamptz NOT NULL,
  ended_at timestamptz,
  result_json text,
  PRIMARY KEY(project_id, workspace_id, owner_id, task_id, call_id),
  FOREIGN KEY(project_id,workspace_id,owner_id,task_id)
    REFERENCES platform_task_model_sessions(project_id,workspace_id,owner_id,task_id) ON DELETE CASCADE
);
