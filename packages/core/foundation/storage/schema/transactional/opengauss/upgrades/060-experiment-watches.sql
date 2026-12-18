CREATE TABLE IF NOT EXISTS evaluation_experiment_watches (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  experiment_id varchar(36) NOT NULL,
  enabled_at timestamptz NOT NULL,
  next_scan_at timestamptz NOT NULL,
  scan_cursor varchar(32),
  stopped_at timestamptz,
  lease_token varchar(36),
  lease_until timestamptz,
  PRIMARY KEY (project_id, workspace_id, owner_id, experiment_id),
  FOREIGN KEY (project_id, workspace_id, owner_id, experiment_id)
    REFERENCES evaluation_experiments (project_id, workspace_id, owner_id, experiment_id) ON DELETE CASCADE,
  CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
  CHECK (stopped_at IS NULL OR lease_token IS NULL)
);

CREATE INDEX IF NOT EXISTS evaluation_experiment_watches_due
  ON evaluation_experiment_watches (project_id, workspace_id, next_scan_at, experiment_id)
  WHERE stopped_at IS NULL;
