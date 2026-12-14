CREATE TABLE IF NOT EXISTS benchmark_native_experiments (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  experiment_id varchar(80) NOT NULL,
  create_key varchar(256) NOT NULL,
  create_digest varchar(71) NOT NULL,
  record_json text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, experiment_id),
  UNIQUE (project_id, workspace_id, owner_id, create_key)
);

CREATE TABLE IF NOT EXISTS benchmark_native_preparations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  preparation_id varchar(80) NOT NULL,
  record_json text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, preparation_id)
);

CREATE TABLE IF NOT EXISTS benchmark_native_cases (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  experiment_id varchar(80) NOT NULL,
  run_id varchar(80) NOT NULL,
  evaluation_id varchar(80),
  client_id varchar(256) NOT NULL,
  state varchar(30) NOT NULL,
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  record_json text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id, run_id),
  UNIQUE (project_id, evaluation_id),
  FOREIGN KEY (project_id, workspace_id, owner_id, experiment_id)
    REFERENCES benchmark_native_experiments (project_id, workspace_id, owner_id, experiment_id)
);
CREATE INDEX IF NOT EXISTS benchmark_native_case_owner
  ON benchmark_native_cases (project_id, workspace_id, owner_id, experiment_id, created_at, run_id);
CREATE INDEX IF NOT EXISTS benchmark_native_case_device
  ON benchmark_native_cases (project_id, workspace_id, owner_id, client_id, state, available_at, created_at);
CREATE INDEX IF NOT EXISTS benchmark_native_case_work
  ON benchmark_native_cases (project_id, state, available_at, created_at);

CREATE TABLE IF NOT EXISTS benchmark_native_devices (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  client_id varchar(256) NOT NULL,
  polled_at timestamptz NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, client_id)
);
