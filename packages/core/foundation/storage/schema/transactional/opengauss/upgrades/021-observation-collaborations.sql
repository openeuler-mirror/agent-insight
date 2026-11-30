CREATE TABLE IF NOT EXISTS observation_reported_collaborations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  collaboration_id varchar(128) NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (project_id, workspace_id, principal_id, collaboration_id)
);

CREATE TABLE IF NOT EXISTS observation_reported_collaboration_events (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  collaboration_id varchar(128) NOT NULL,
  event_id varchar(128) NOT NULL,
  received_at timestamptz NOT NULL,
  fingerprint varchar(64) NOT NULL,
  body_json text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, principal_id, collaboration_id, event_id),
  FOREIGN KEY (project_id, workspace_id, principal_id, collaboration_id)
    REFERENCES observation_reported_collaborations (project_id, workspace_id, principal_id, collaboration_id)
);

CREATE INDEX IF NOT EXISTS obs_collaboration_event_order_idx
  ON observation_reported_collaboration_events (project_id, workspace_id, principal_id, collaboration_id, received_at, event_id);

CREATE TABLE IF NOT EXISTS observation_reported_collaboration_bindings (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  collaboration_id varchar(128) NOT NULL,
  session_key varchar(64) NOT NULL,
  created_at timestamptz NOT NULL,
  fingerprint varchar(64) NOT NULL,
  body_json text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, principal_id, collaboration_id, session_key),
  FOREIGN KEY (project_id, workspace_id, principal_id, collaboration_id)
    REFERENCES observation_reported_collaborations (project_id, workspace_id, principal_id, collaboration_id)
);
