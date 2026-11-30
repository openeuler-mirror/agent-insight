CREATE TABLE IF NOT EXISTS observation_trace_tags (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  id varchar(36) NOT NULL,
  kind varchar(16) NOT NULL CHECK (kind IN ('version','business')),
  name varchar(120) NOT NULL,
  description text,
  color varchar(7) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, principal_id, id),
  UNIQUE (project_id, workspace_id, principal_id, kind, name)
);

CREATE TABLE IF NOT EXISTS observation_trace_tag_targets (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  trace_id varchar(32) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, principal_id, trace_id)
);

CREATE TABLE IF NOT EXISTS observation_trace_tag_bindings (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  trace_id varchar(32) NOT NULL,
  tag_id varchar(36) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, principal_id, trace_id, tag_id),
  FOREIGN KEY (project_id, workspace_id, principal_id, trace_id)
    REFERENCES observation_trace_tag_targets (project_id, workspace_id, principal_id, trace_id) ON DELETE CASCADE,
  FOREIGN KEY (project_id, workspace_id, principal_id, tag_id)
    REFERENCES observation_trace_tags (project_id, workspace_id, principal_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS observation_trace_tag_binding_catalog_idx
  ON observation_trace_tag_bindings (project_id, workspace_id, principal_id, tag_id);

CREATE TABLE IF NOT EXISTS observation_ras_events (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  task_id varchar(512) NOT NULL,
  delivery_id varchar(512) NOT NULL,
  event_at timestamptz NOT NULL,
  fingerprint varchar(64) NOT NULL,
  event_json text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, task_id, delivery_id)
);

CREATE INDEX IF NOT EXISTS observation_ras_events_recent_idx
  ON observation_ras_events (project_id, workspace_id, event_at);

CREATE TABLE IF NOT EXISTS observation_telemetry_batches (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  signal_kind varchar(16) NOT NULL CHECK (signal_kind IN ('logs','metrics')),
  digest varchar(64) NOT NULL,
  artifact_ref text NOT NULL,
  record_count integer NOT NULL,
  received_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (project_id, workspace_id, principal_id, signal_kind, digest)
);
