CREATE TABLE IF NOT EXISTS evaluation_experiments (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  experiment_id varchar(36) NOT NULL,
  name varchar(100) NOT NULL,
  plan_json text NOT NULL,
  view_plan_json text NOT NULL,
  create_key varchar(128) NOT NULL,
  request_digest varchar(64) NOT NULL,
  created_at timestamptz NOT NULL,
  state varchar(16) NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'queued', 'running', 'completed', 'failed', 'cancelled')),
  job_id varchar(36),
  queued_at timestamptz,
  lease_token varchar(36),
  lease_until timestamptz,
  execution_target varchar(128),
  runtime_version varchar(128),
  total_cases integer NOT NULL CHECK (total_cases >= 0),
  completed_cases integer NOT NULL DEFAULT 0 CHECK (completed_cases >= 0 AND completed_cases <= total_cases),
  results_json text,
  error_id varchar(36),
  error_code varchar(128),
  PRIMARY KEY (project_id, workspace_id, owner_id, experiment_id),
  UNIQUE (project_id, workspace_id, owner_id, create_key),
  UNIQUE (project_id, workspace_id, job_id),
  CHECK ((job_id IS NULL) = (queued_at IS NULL)),
  CHECK (state <> 'draft' OR job_id IS NULL),
  CHECK (state IN ('draft', 'cancelled') OR job_id IS NOT NULL),
  CHECK ((state = 'running') = (lease_token IS NOT NULL AND lease_until IS NOT NULL)),
  CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
  CHECK ((execution_target IS NULL) = (runtime_version IS NULL)),
  CHECK ((state IN ('completed', 'failed')) = (results_json IS NOT NULL)),
  CHECK ((state = 'failed') = (error_id IS NOT NULL)),
  CHECK ((error_id IS NULL) = (error_code IS NULL))
);

CREATE INDEX IF NOT EXISTS evaluation_experiments_claim
  ON evaluation_experiments (project_id, workspace_id, state, queued_at, job_id);

CREATE TABLE IF NOT EXISTS evaluation_experiment_starts (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  operation_key varchar(128) NOT NULL,
  experiment_id varchar(36) NOT NULL,
  job_id varchar(36) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, operation_key),
  FOREIGN KEY (project_id, workspace_id, owner_id, experiment_id)
    REFERENCES evaluation_experiments (project_id, workspace_id, owner_id, experiment_id)
);
