CREATE TABLE IF NOT EXISTS observation_framework_sessions (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  session_key varchar(64) NOT NULL,
  state_json text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, principal_id, session_key)
);

CREATE TABLE IF NOT EXISTS observation_framework_context_items (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  session_key varchar(64) NOT NULL,
  digest varchar(64) NOT NULL,
  body_json text NOT NULL,
  position integer NOT NULL CHECK (position >= 1 AND position <= 512),
  PRIMARY KEY (project_id, workspace_id, principal_id, session_key, digest),
  UNIQUE (project_id, workspace_id, principal_id, session_key, position),
  FOREIGN KEY (project_id, workspace_id, principal_id, session_key)
    REFERENCES observation_framework_sessions (project_id, workspace_id, principal_id, session_key)
);
