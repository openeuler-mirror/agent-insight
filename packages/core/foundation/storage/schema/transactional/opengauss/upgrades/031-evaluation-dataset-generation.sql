ALTER TABLE evaluation_datasets ADD COLUMN IF NOT EXISTS generation_source varchar(12) NOT NULL DEFAULT 'manual';

CREATE TABLE IF NOT EXISTS evaluation_dataset_generations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  dataset_id varchar(36) NOT NULL,
  job_id varchar(36) NOT NULL,
  request_key varchar(36) NOT NULL,
  config_json text NOT NULL,
  request_digest varchar(64) NOT NULL,
  status varchar(12) NOT NULL CHECK (status IN ('queued', 'running', 'published', 'failed', 'deleted')),
  stage varchar(12) NOT NULL,
  summary_json text,
  error_json text,
  generated_count integer NOT NULL DEFAULT 0,
  source_json text,
  deletion_id varchar(36),
  lease_token varchar(36),
  lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (project_id, workspace_id, owner_id, dataset_id),
  UNIQUE (project_id, workspace_id, owner_id, request_key),
  UNIQUE (project_id, workspace_id, owner_id, deletion_id)
);
CREATE INDEX IF NOT EXISTS evaluation_dataset_generation_claim
  ON evaluation_dataset_generations (project_id, workspace_id, created_at, dataset_id)
  WHERE status IN ('queued', 'running');

CREATE TABLE IF NOT EXISTS evaluation_external_skill_scores (
  project_id varchar(128) NOT NULL,
  skill_name varchar(256) NOT NULL,
  score double precision NOT NULL,
  PRIMARY KEY (project_id, skill_name)
);
CREATE TABLE IF NOT EXISTS evaluation_external_score_imports (
  project_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  operation_key varchar(128) NOT NULL,
  request_digest varchar(64) NOT NULL,
  result_count integer NOT NULL,
  PRIMARY KEY (project_id, owner_id, operation_key)
);
CREATE TABLE IF NOT EXISTS evaluation_external_score_import_guard (
  project_id varchar(128) PRIMARY KEY
);
