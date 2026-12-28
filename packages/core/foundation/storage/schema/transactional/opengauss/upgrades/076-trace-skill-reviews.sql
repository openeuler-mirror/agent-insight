CREATE TABLE evaluation_trace_skill_reviews (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  experiment_id varchar(36) NOT NULL,
  skill_digest varchar(64) NOT NULL,
  stale integer NOT NULL DEFAULT 0,
  body_json text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, skill_digest, experiment_id),
  FOREIGN KEY (project_id, workspace_id, owner_id, experiment_id)
    REFERENCES evaluation_experiments (project_id, workspace_id, owner_id, experiment_id) ON DELETE CASCADE
);

ALTER TABLE optimization_skill_versions ADD COLUMN optimization_verification varchar(12)
  CHECK (optimization_verification IN ('manual', 'platform'));
