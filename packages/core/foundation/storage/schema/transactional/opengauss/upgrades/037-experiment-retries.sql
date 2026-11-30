CREATE TABLE IF NOT EXISTS evaluation_experiment_retries (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  experiment_id varchar(36) NOT NULL,
  retry_id varchar(36) NOT NULL,
  operation_key varchar(128) NOT NULL,
  target_kind varchar(12) NOT NULL CHECK (target_kind IN ('case', 'result')),
  target_id varchar(256) NOT NULL,
  case_id varchar(128) NOT NULL,
  evaluators_json text NOT NULL,
  runtime_key varchar(257),
  state varchar(12) NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'completed', 'failed')),
  lease_token varchar(36),
  lease_until timestamptz,
  error_json text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id, workspace_id, owner_id, operation_key),
  UNIQUE (project_id, workspace_id, retry_id),
  FOREIGN KEY (project_id, workspace_id, owner_id, experiment_id)
    REFERENCES evaluation_experiments (project_id, workspace_id, owner_id, experiment_id),
  CHECK ((state='running') = (lease_token IS NOT NULL AND lease_until IS NOT NULL)),
  CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
  CHECK ((state='failed') = (error_json IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS evaluation_experiment_retry_queue
  ON evaluation_experiment_retries (project_id, workspace_id, state, created_at, retry_id);
CREATE INDEX IF NOT EXISTS evaluation_experiment_retry_cases
  ON evaluation_experiment_retries (project_id, workspace_id, owner_id, experiment_id, case_id, created_at, retry_id);
CREATE UNIQUE INDEX IF NOT EXISTS evaluation_experiment_retry_active
  ON evaluation_experiment_retries (project_id, workspace_id, owner_id, experiment_id)
  WHERE state IN ('queued', 'running');
