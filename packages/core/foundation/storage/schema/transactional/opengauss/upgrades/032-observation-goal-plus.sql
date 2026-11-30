CREATE TABLE IF NOT EXISTS observation_goal_plus_sources (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  source_id varchar(160) NOT NULL,
  workspace_fingerprint varchar(71) NOT NULL,
  collector_version varchar(80) NOT NULL,
  label varchar(160),
  last_seen_at timestamptz NOT NULL,
  scan_completed_at timestamptz,
  semantic_checkpoint_json text,
  PRIMARY KEY (project_id, workspace_id, principal_id, source_id)
);

CREATE TABLE IF NOT EXISTS observation_goal_plus_snapshots (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  source_id varchar(160) NOT NULL,
  snapshot_id varchar(71) NOT NULL,
  kind varchar(16) NOT NULL,
  entity_key varchar(64) NOT NULL,
  revision integer NOT NULL,
  observed_at timestamptz NOT NULL,
  body_json text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, principal_id, source_id, snapshot_id),
  FOREIGN KEY (project_id, workspace_id, principal_id, source_id)
    REFERENCES observation_goal_plus_sources (project_id, workspace_id, principal_id, source_id)
);

CREATE INDEX IF NOT EXISTS obs_goal_plus_latest_snapshot_idx
  ON observation_goal_plus_snapshots (
    project_id, workspace_id, principal_id, source_id, kind, entity_key, revision DESC, observed_at DESC, snapshot_id DESC
  );
