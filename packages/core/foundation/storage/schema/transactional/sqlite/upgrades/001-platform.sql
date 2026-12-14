CREATE TABLE IF NOT EXISTS observation_batches (
  receipt_id varchar(36) UNIQUE NOT NULL,
  sequence_id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  source varchar(32) NOT NULL,
  receipt_key varchar(512) NOT NULL,
  content_digest char(64) NOT NULL,
  artifact_ref text NOT NULL,
  raw_bytes bigint NOT NULL CHECK (raw_bytes > 0),
  state varchar(16) NOT NULL DEFAULT 'accepted' CHECK (state IN ('accepted', 'indexed', 'failed')),
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  lease_token varchar(36),
  lease_until TEXT,
  attempts integer NOT NULL DEFAULT 0,
  retry_after TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  error_id varchar(36),
  UNIQUE (project_id, principal_id, source, receipt_key)
);
CREATE TABLE IF NOT EXISTS observation_trace_batches (
  project_id varchar(128) NOT NULL,
  trace_id varchar(32) NOT NULL,
  receipt_id varchar(36) NOT NULL REFERENCES observation_batches(receipt_id),
  PRIMARY KEY (project_id, trace_id, receipt_id)
);
CREATE INDEX IF NOT EXISTS observation_batches_queue ON observation_batches (project_id, state, retry_after, sequence_id);

CREATE TABLE IF NOT EXISTS evaluation_datasets (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  dataset_id varchar(36) NOT NULL,
  revision bigint NOT NULL CHECK (revision > 0),
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, dataset_id)
);
CREATE TABLE IF NOT EXISTS evaluation_dataset_revisions (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  dataset_id varchar(36) NOT NULL,
  revision bigint NOT NULL CHECK (revision > 0),
  digest varchar(71) NOT NULL,
  name varchar(100) NOT NULL,
  description varchar(2000),
  target_agent varchar(128),
  target_skill varchar(128),
  tags_json text NOT NULL,
  dataset_kind varchar(20) NOT NULL CHECK (dataset_kind IN ('ideal_output', 'trajectory', 'reliability')),
  case_count integer NOT NULL CHECK (case_count >= 0),
  fields_json text NOT NULL,
  cases_json text NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, dataset_id, revision),
  FOREIGN KEY (project_id, workspace_id, owner_id, dataset_id)
    REFERENCES evaluation_datasets (project_id, workspace_id, owner_id, dataset_id)
);
CREATE TABLE IF NOT EXISTS evaluation_dataset_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  operation_key varchar(128) NOT NULL,
  request_digest varchar(64) NOT NULL,
  dataset_id varchar(36) NOT NULL,
  revision bigint NOT NULL CHECK (revision > 0),
  PRIMARY KEY (project_id, workspace_id, owner_id, operation_key),
  FOREIGN KEY (project_id, workspace_id, owner_id, dataset_id, revision)
    REFERENCES evaluation_dataset_revisions (project_id, workspace_id, owner_id, dataset_id, revision)
    DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS observation_trace_snapshots (
  project_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  operation_key varchar(512) NOT NULL,
  evidence text NOT NULL,
  PRIMARY KEY (project_id, principal_id, operation_key)
);

CREATE TABLE IF NOT EXISTS device_command_deliveries (
  project_id varchar(128) NOT NULL,
  client_id varchar(128) NOT NULL,
  message_id varchar(128) NOT NULL,
  request_key varchar(128) NOT NULL,
  fingerprint char(64) NOT NULL,
  envelope text NOT NULL,
  state varchar(16) NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'received', 'processed', 'failed')),
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  result text,
  queued_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  lease_until TEXT,
  PRIMARY KEY (project_id, client_id, message_id),
  UNIQUE (project_id, client_id, request_key),
  CHECK ((state IN ('processed', 'failed')) = (result IS NOT NULL)),
  CHECK (state = 'queued' OR lease_until IS NULL)
);
CREATE INDEX IF NOT EXISTS device_command_deliveries_claim
  ON device_command_deliveries (project_id, client_id, state, queued_at, message_id);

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
  created_at TEXT NOT NULL,
  state varchar(16) NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'queued', 'running', 'completed', 'failed', 'cancelled')),
  job_id varchar(36),
  queued_at TEXT,
  lease_token varchar(36),
  lease_until TEXT,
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
  CHECK ((state NOT IN ('completed', 'failed') OR results_json IS NOT NULL)
    AND (state NOT IN ('draft', 'queued') OR results_json IS NULL)),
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

ALTER TABLE evaluation_datasets ADD COLUMN deleted_at TEXT;

CREATE TABLE IF NOT EXISTS platform_setting_documents (
  project_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  setting_key varchar(80) NOT NULL,
  payload_json text NOT NULL,
  PRIMARY KEY (project_id, owner_id, setting_key)
);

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
  event_at TEXT NOT NULL,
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
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (project_id, workspace_id, principal_id, signal_kind, digest)
);

CREATE TABLE IF NOT EXISTS evaluation_experiment_comments (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  experiment_id varchar(36) NOT NULL,
  comment_id varchar(36) NOT NULL,
  target_kind varchar(12) NOT NULL CHECK (target_kind IN ('experiment', 'case', 'result')),
  target_id text NOT NULL,
  body varchar(2000) NOT NULL,
  author_id varchar(128) NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, experiment_id, comment_id),
  FOREIGN KEY (project_id, workspace_id, owner_id, experiment_id)
    REFERENCES evaluation_experiments (project_id, workspace_id, owner_id, experiment_id) ON DELETE CASCADE,
  CHECK ((target_kind = 'experiment') = (target_id = ''))
);

CREATE TABLE IF NOT EXISTS evaluation_experiment_score_adjustments (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  experiment_id varchar(36) NOT NULL,
  result_id text NOT NULL,
  score numeric(4,1) NOT NULL CHECK (score >= 0 AND score <= 100),
  reason varchar(1000) NOT NULL,
  reviewer_id varchar(128) NOT NULL,
  reviewed_at TEXT NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, experiment_id, result_id),
  FOREIGN KEY (project_id, workspace_id, owner_id, experiment_id)
    REFERENCES evaluation_experiments (project_id, workspace_id, owner_id, experiment_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS evaluation_custom_evaluator_catalogs (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  revision bigint NOT NULL CHECK (revision >= 0),
  catalog_json text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id)
);

CREATE TABLE IF NOT EXISTS evaluation_custom_evaluator_skill_assets (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  digest varchar(64) NOT NULL,
  import_token varchar(36) NOT NULL,
  name varchar(128) NOT NULL,
  artifact_json text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, digest),
  UNIQUE (project_id, workspace_id, owner_id, import_token)
);

CREATE TABLE IF NOT EXISTS optimization_skills (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  skill_id varchar(36) NOT NULL UNIQUE,
  name varchar(128) NOT NULL,
  description text NOT NULL,
  category varchar(128) NOT NULL,
  origin varchar(16) NOT NULL CHECK (origin IN ('uploaded', 'generated')),
  enabled boolean NOT NULL,
  active_version integer NOT NULL CHECK (active_version > 0),
  latest_version integer NOT NULL CHECK (latest_version >= active_version),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, name)
);

CREATE TABLE IF NOT EXISTS optimization_skill_versions (
  skill_id varchar(36) NOT NULL REFERENCES optimization_skills(skill_id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  content_digest varchar(80) NOT NULL,
  files_json text NOT NULL,
  change_log text,
  verification_status varchar(16) NOT NULL CHECK (verification_status IN ('not_required', 'pending', 'passed', 'failed')),
  verified_at TEXT,
  verified_by varchar(256),
  verification_note text,
  flow_json text,
  created_at TEXT NOT NULL,
  PRIMARY KEY (skill_id, version)
);

CREATE TABLE IF NOT EXISTS optimization_skill_write_receipts (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  operation_key varchar(256) NOT NULL,
  request_digest varchar(64) NOT NULL,
  receipt_json text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, operation_key)
);

CREATE TABLE IF NOT EXISTS evaluation_configuration_owners (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id)
);

CREATE TABLE IF NOT EXISTS evaluation_configurations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  configuration_id varchar(36) NOT NULL,
  position bigint NOT NULL,
  config_json text NOT NULL,
  document_content text,
  PRIMARY KEY (project_id, workspace_id, owner_id, configuration_id),
  FOREIGN KEY (project_id, workspace_id, owner_id)
    REFERENCES evaluation_configuration_owners (project_id, workspace_id, owner_id)
);

CREATE TABLE IF NOT EXISTS evaluation_configuration_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  operation varchar(16) NOT NULL CHECK (operation IN ('create', 'replace')),
  operation_key varchar(128) NOT NULL,
  request_digest varchar(64) NOT NULL,
  result_json text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, operation, operation_key),
  FOREIGN KEY (project_id, workspace_id, owner_id)
    REFERENCES evaluation_configuration_owners (project_id, workspace_id, owner_id)
);

CREATE TABLE IF NOT EXISTS diagnosis_trace_runs (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  run_id varchar(64) NOT NULL,
  operation_key varchar(256) NOT NULL,
  input_digest varchar(64) NOT NULL,
  report_json text NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, run_id),
  UNIQUE (project_id, workspace_id, owner_id, operation_key)
);

CREATE TABLE IF NOT EXISTS platform_device_install_tokens (
  project_id varchar(128) NOT NULL,
  token_hash varchar(64) NOT NULL,
  owner_id varchar(256) NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (project_id, token_hash)
);

CREATE TABLE IF NOT EXISTS platform_registered_devices (
  project_id varchar(128) NOT NULL,
  client_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  credential_hash varchar(64) NOT NULL,
  name text NOT NULL,
  hostname text,
  agent_version text,
  platforms_json text NOT NULL,
  capability_revision varchar(256),
  last_seen_at TEXT NOT NULL,
  disconnected boolean NOT NULL DEFAULT false,
  PRIMARY KEY (project_id, client_id),
  UNIQUE (project_id, credential_hash)
);

CREATE INDEX IF NOT EXISTS platform_registered_devices_owner ON platform_registered_devices(project_id, owner_id);

CREATE TABLE IF NOT EXISTS evaluation_trace_backflow_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  operation_key varchar(128) NOT NULL,
  request_digest varchar(64) NOT NULL,
  plan_json text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, operation_key)
);

CREATE TABLE IF NOT EXISTS platform_usage_events (
  project_id varchar(128) NOT NULL,
  principal_id varchar(256) NOT NULL,
  event_id varchar(64) NOT NULL,
  feature_key varchar(64) NOT NULL,
  event_key varchar(64) NOT NULL,
  occurred_at TEXT NOT NULL,
  PRIMARY KEY (project_id, principal_id, event_id)
);

CREATE INDEX IF NOT EXISTS platform_usage_events_time ON platform_usage_events (project_id, occurred_at);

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

CREATE TABLE IF NOT EXISTS evaluation_recorded_batches (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  batch_id varchar(36) NOT NULL,
  name varchar(120) NOT NULL,
  created_at TEXT NOT NULL,
  config_json text NOT NULL,
  rows_json text NOT NULL,
  create_key varchar(128) NOT NULL,
  create_digest varchar(64) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, batch_id),
  UNIQUE (project_id, workspace_id, owner_id, create_key)
);

CREATE TABLE IF NOT EXISTS evaluation_recorded_batch_runs (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  batch_id varchar(36) NOT NULL,
  run_id varchar(36) NOT NULL,
  sources_json text NOT NULL,
  state varchar(16) NOT NULL CHECK (state IN ('queued', 'running', 'completed', 'cancelled')),
  queued_at TEXT NOT NULL,
  lease_token varchar(36),
  lease_until TEXT,
  PRIMARY KEY (project_id, workspace_id, owner_id, batch_id, run_id),
  FOREIGN KEY (project_id, workspace_id, owner_id, batch_id)
    REFERENCES evaluation_recorded_batches (project_id, workspace_id, owner_id, batch_id),
  CHECK ((state = 'running') = (lease_token IS NOT NULL AND lease_until IS NOT NULL)),
  CHECK ((lease_token IS NULL) = (lease_until IS NULL))
);

CREATE INDEX IF NOT EXISTS evaluation_recorded_batch_queue
  ON evaluation_recorded_batch_runs (project_id, workspace_id, state, queued_at, run_id);

CREATE TABLE IF NOT EXISTS evaluation_recorded_batch_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  batch_id varchar(36) NOT NULL,
  operation_key varchar(128) NOT NULL,
  request_digest varchar(64) NOT NULL,
  result_json text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, batch_id, operation_key),
  FOREIGN KEY (project_id, workspace_id, owner_id, batch_id)
    REFERENCES evaluation_recorded_batches (project_id, workspace_id, owner_id, batch_id)
);

CREATE TABLE IF NOT EXISTS optimization_generator_sessions (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  session_id varchar(80) NOT NULL,
  operation_key varchar(256),
  original_title varchar(120) NOT NULL,
  title varchar(120) NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  content_json text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, session_id),
  UNIQUE (project_id, workspace_id, owner_id, operation_key)
);

CREATE INDEX IF NOT EXISTS optimization_generator_sessions_owner_time
  ON optimization_generator_sessions (project_id, workspace_id, owner_id, updated_at DESC, session_id);

CREATE TABLE IF NOT EXISTS observation_reported_collaborations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  collaboration_id varchar(128) NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, workspace_id, principal_id, collaboration_id)
);

CREATE TABLE IF NOT EXISTS observation_reported_collaboration_events (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  collaboration_id varchar(128) NOT NULL,
  event_id varchar(128) NOT NULL,
  received_at TEXT NOT NULL,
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
  created_at TEXT NOT NULL,
  fingerprint varchar(64) NOT NULL,
  body_json text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, principal_id, collaboration_id, session_key),
  FOREIGN KEY (project_id, workspace_id, principal_id, collaboration_id)
    REFERENCES observation_reported_collaborations (project_id, workspace_id, principal_id, collaboration_id)
);

CREATE TABLE IF NOT EXISTS observation_execution_annotations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  execution_id varchar(49) NOT NULL,
  query_text text,
  label text,
  feedback_json text,
  PRIMARY KEY (project_id, workspace_id, principal_id, execution_id)
);

ALTER TABLE diagnosis_trace_runs ADD COLUMN experiment_id varchar(256);
ALTER TABLE diagnosis_trace_runs ADD COLUMN case_id varchar(256);
CREATE INDEX IF NOT EXISTS diagnosis_trace_runs_case
  ON diagnosis_trace_runs (project_id, workspace_id, owner_id, experiment_id, case_id, created_at DESC);

CREATE TABLE IF NOT EXISTS benchmark_native_experiments (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  experiment_id varchar(80) NOT NULL,
  create_key varchar(256) NOT NULL,
  create_digest varchar(71) NOT NULL,
  record_json text NOT NULL,
  created_at TEXT NOT NULL,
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
  available_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  record_json text NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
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
  polled_at TEXT NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, client_id)
);

CREATE TABLE IF NOT EXISTS evaluation_trajectory_runs (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  run_kind varchar(20) NOT NULL,
  run_id varchar(96) NOT NULL,
  metadata_json text NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (project_id, workspace_id, owner_id, run_kind, run_id)
);

CREATE TABLE IF NOT EXISTS evaluation_trajectory_jobs (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  run_kind varchar(20) NOT NULL,
  run_id varchar(96) NOT NULL,
  result_id varchar(96) NOT NULL,
  dataset_id varchar(256),
  case_id varchar(256),
  task_id varchar(256),
  execution_id varchar(256),
  trace_id varchar(32),
  status varchar(16) NOT NULL,
  result_json text NOT NULL,
  input_json text NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  lease_token varchar(64),
  lease_until TEXT,
  PRIMARY KEY (project_id, workspace_id, owner_id, run_kind, result_id),
  FOREIGN KEY (project_id, workspace_id, owner_id, run_kind, run_id)
    REFERENCES evaluation_trajectory_runs (project_id, workspace_id, owner_id, run_kind, run_id)
    ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS evaluation_trajectory_jobs_run_idx
  ON evaluation_trajectory_jobs (project_id, workspace_id, owner_id, run_kind, run_id, created_at);
CREATE INDEX IF NOT EXISTS evaluation_trajectory_jobs_queue_idx
  ON evaluation_trajectory_jobs (project_id, workspace_id, status, lease_until, created_at);

CREATE TABLE IF NOT EXISTS evaluation_trajectory_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  run_kind varchar(20) NOT NULL,
  operation_key varchar(300) NOT NULL,
  request_digest varchar(64) NOT NULL,
  response_id varchar(96) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, run_kind, operation_key)
);

CREATE TABLE IF NOT EXISTS evaluation_trajectory_datasets (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  run_kind varchar(20) NOT NULL,
  run_id varchar(96) NOT NULL,
  revision varchar(96) NOT NULL,
  dataset_json text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, run_kind, run_id, revision),
  FOREIGN KEY (project_id, workspace_id, owner_id, run_kind, run_id)
    REFERENCES evaluation_trajectory_runs (project_id, workspace_id, owner_id, run_kind, run_id)
    ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS evaluation_workbench_sessions (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  session_id varchar(96) NOT NULL,
  body_json text NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (project_id, workspace_id, owner_id, session_id)
);

CREATE TABLE IF NOT EXISTS evaluation_workbench_experiments (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  experiment_id varchar(96) NOT NULL,
  body_json text NOT NULL,
  due_at TEXT,
  worker_token varchar(64),
  worker_until TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (project_id, workspace_id, owner_id, experiment_id)
);
CREATE INDEX IF NOT EXISTS evaluation_workbench_due
  ON evaluation_workbench_experiments (project_id, workspace_id, due_at, experiment_id) WHERE due_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS evaluation_workbench_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  operation_key varchar(96) NOT NULL,
  request_digest varchar(64) NOT NULL,
  response_json text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, operation_key)
);

CREATE TABLE IF NOT EXISTS workbench_quality_records (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  record_id varchar(128) NOT NULL,
  record_kind varchar(16) NOT NULL,
  asset_name varchar(128) NOT NULL,
  asset_version bigint NOT NULL,
  session_id varchar(256) NOT NULL,
  content_digest varchar(80) NOT NULL,
  status varchar(24) NOT NULL,
  state_json text NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  lease_token varchar(64),
  lease_until TEXT,
  PRIMARY KEY (project_id, workspace_id, owner_id, record_id)
);
CREATE INDEX IF NOT EXISTS workbench_quality_asset_lookup_idx
  ON workbench_quality_records(project_id, workspace_id, owner_id, record_kind, asset_name, asset_version, session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS workbench_quality_claim_idx
  ON workbench_quality_records(project_id, workspace_id, record_kind, status, lease_until, created_at);
CREATE TABLE IF NOT EXISTS workbench_quality_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  operation_kind varchar(16) NOT NULL,
  operation_key varchar(256) NOT NULL,
  request_digest varchar(64) NOT NULL,
  response_id varchar(128) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, operation_kind, operation_key),
  FOREIGN KEY (project_id, workspace_id, owner_id, response_id)
    REFERENCES workbench_quality_records(project_id, workspace_id, owner_id, record_id)
);

CREATE TABLE IF NOT EXISTS diagnosis_native_jobs (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  kind varchar(24) NOT NULL,
  job_id varchar(80) NOT NULL,
  subject_id varchar(256) NOT NULL,
  fingerprint varchar(64) NOT NULL,
  status varchar(16) NOT NULL,
  input_json text NOT NULL,
  result_json text,
  error_json text,
  request_id varchar(256) NOT NULL,
  lease_token varchar(80),
  lease_until TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  started_at TEXT,
  finished_at TEXT,
  PRIMARY KEY (project_id, workspace_id, owner_id, kind, job_id)
);
CREATE INDEX IF NOT EXISTS diagnosis_native_job_queue
  ON diagnosis_native_jobs(project_id, workspace_id, kind, status, created_at);
CREATE TABLE IF NOT EXISTS diagnosis_native_heads (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  kind varchar(24) NOT NULL,
  subject_id varchar(256) NOT NULL,
  job_id varchar(80),
  PRIMARY KEY (project_id, workspace_id, owner_id, kind, subject_id)
);
CREATE TABLE IF NOT EXISTS diagnosis_native_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  kind varchar(24) NOT NULL,
  operation_key varchar(256) NOT NULL,
  fingerprint varchar(64) NOT NULL,
  record_id varchar(80) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, kind, operation_key)
);
CREATE TABLE IF NOT EXISTS diagnosis_native_documents (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  kind varchar(24) NOT NULL,
  record_id varchar(256) NOT NULL,
  subject_id varchar(256) NOT NULL,
  payload_json text NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (project_id, workspace_id, owner_id, kind, record_id)
);
CREATE INDEX IF NOT EXISTS diagnosis_native_documents_history
  ON diagnosis_native_documents(project_id, workspace_id, owner_id, kind, created_at, record_id);

ALTER TABLE evaluation_datasets ADD COLUMN generation_source varchar(12) NOT NULL DEFAULT 'manual';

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
  lease_until TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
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

CREATE TABLE IF NOT EXISTS observation_goal_plus_sources (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  source_id varchar(160) NOT NULL,
  workspace_fingerprint varchar(71) NOT NULL,
  collector_version varchar(80) NOT NULL,
  label varchar(160),
  last_seen_at TEXT NOT NULL,
  scan_completed_at TEXT,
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
  observed_at TEXT NOT NULL,
  body_json text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, principal_id, source_id, snapshot_id),
  FOREIGN KEY (project_id, workspace_id, principal_id, source_id)
    REFERENCES observation_goal_plus_sources (project_id, workspace_id, principal_id, source_id)
);

CREATE INDEX IF NOT EXISTS obs_goal_plus_latest_snapshot_idx
  ON observation_goal_plus_snapshots (
    project_id, workspace_id, principal_id, source_id, kind, entity_key, revision DESC, observed_at DESC, snapshot_id DESC
  );

CREATE TABLE IF NOT EXISTS platform_local_accounts (
  project_id VARCHAR(128) NOT NULL,
  username VARCHAR(128) NOT NULL,
  principal_id VARCHAR(128) NOT NULL,
  password_salt BYTEA NOT NULL,
  password_hash BYTEA NOT NULL,
  is_admin BOOLEAN NOT NULL DEFAULT FALSE,
  needs_password_setup BOOLEAN NOT NULL,
  disabled BOOLEAN NOT NULL DEFAULT FALSE,
  revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  password_updated_at TEXT,
  PRIMARY KEY (project_id, username),
  UNIQUE (project_id, principal_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS platform_local_accounts_single_admin
  ON platform_local_accounts (project_id) WHERE is_admin;

CREATE TABLE IF NOT EXISTS platform_local_sessions (
  project_id VARCHAR(128) NOT NULL,
  encoded_digest VARCHAR(43) NOT NULL,
  username VARCHAR(128) NOT NULL,
  revision INTEGER NOT NULL,
  password_setup BOOLEAN NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (project_id, encoded_digest),
  FOREIGN KEY (project_id, username) REFERENCES platform_local_accounts (project_id, username)
);
CREATE INDEX IF NOT EXISTS platform_local_sessions_account ON platform_local_sessions (project_id, username);
CREATE INDEX IF NOT EXISTS platform_local_sessions_expiration ON platform_local_sessions (project_id, expires_at);

CREATE TABLE IF NOT EXISTS platform_local_login_limits (
  project_id VARCHAR(128) PRIMARY KEY,
  window_start TEXT NOT NULL,
  attempts INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS optimization_sessions (
  id varchar(64) PRIMARY KEY,
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  skill_id varchar(36) NOT NULL,
  skill_name varchar(128) NOT NULL,
  base_version integer NOT NULL,
  title varchar(120) NOT NULL,
  updated_at varchar(24) NOT NULL,
  revision integer NOT NULL DEFAULT 0,
  details text NOT NULL
);

CREATE INDEX IF NOT EXISTS optimization_sessions_by_skill ON optimization_sessions
  (project_id, workspace_id, owner_id, skill_id, base_version, updated_at DESC);

CREATE TABLE IF NOT EXISTS evaluation_configuration_backfills (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  operation_key varchar(128) NOT NULL,
  request_digest varchar(64) NOT NULL,
  lease_token varchar(36) NOT NULL,
  lease_until TEXT NOT NULL,
  result_json text,
  PRIMARY KEY (project_id, workspace_id, owner_id, operation_key)
);

CREATE TABLE IF NOT EXISTS evaluation_configuration_parses (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  operation_key varchar(128) NOT NULL,
  configuration_id varchar(36) NOT NULL,
  request_id varchar(128) NOT NULL,
  status varchar(16) NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'failed')),
  lease_token varchar(36),
  lease_until TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (project_id, workspace_id, owner_id, operation_key),
  FOREIGN KEY (project_id, workspace_id, owner_id, configuration_id)
    REFERENCES evaluation_configurations (project_id, workspace_id, owner_id, configuration_id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS evaluation_configuration_parses_active
  ON evaluation_configuration_parses (project_id, workspace_id, owner_id, configuration_id)
  WHERE status IN ('pending', 'running');

CREATE INDEX IF NOT EXISTS evaluation_configuration_parses_queue
  ON evaluation_configuration_parses (project_id, workspace_id, created_at)
  WHERE status IN ('pending', 'running');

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
  lease_until TEXT,
  error_json text,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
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

CREATE TABLE IF NOT EXISTS evaluation_task_jobs (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  job_id varchar(96) NOT NULL,
  job_kind varchar(40) NOT NULL,
  operation_key varchar(256) NOT NULL,
  request_digest varchar(64) NOT NULL,
  scope_key varchar(320) NOT NULL,
  serial_key varchar(400),
  state varchar(12) NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','succeeded','failed','cancelled')),
  input_json text NOT NULL,
  view_json text NOT NULL,
  result_json text,
  error_json text,
  lease_token varchar(36),
  lease_until TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (project_id,workspace_id,owner_id,job_id),
  UNIQUE (project_id,workspace_id,owner_id,job_kind,operation_key),
  UNIQUE (project_id,workspace_id,job_id),
  CHECK ((state='running') = (lease_token IS NOT NULL AND lease_until IS NOT NULL)),
  CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
  CHECK ((state='failed') = (error_json IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS evaluation_task_jobs_queued
  ON evaluation_task_jobs(project_id,workspace_id,job_kind,state,created_at,job_id);
CREATE INDEX IF NOT EXISTS evaluation_task_jobs_scope
  ON evaluation_task_jobs(project_id,workspace_id,owner_id,job_kind,scope_key,created_at,job_id);
CREATE UNIQUE INDEX IF NOT EXISTS evaluation_task_jobs_serial_active
  ON evaluation_task_jobs(project_id,workspace_id,owner_id,serial_key)
  WHERE serial_key IS NOT NULL AND state IN ('queued','running');

CREATE TABLE IF NOT EXISTS evaluation_trigger_sets (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  skill_id varchar(36) NOT NULL,
  next_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (project_id,workspace_id,owner_id,skill_id)
);
CREATE TABLE IF NOT EXISTS evaluation_trigger_set_versions (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  skill_id varchar(36) NOT NULL,
  set_id varchar(36) NOT NULL,
  version integer NOT NULL,
  payload_json text NOT NULL,
  deleted_at TEXT,
  PRIMARY KEY (project_id,workspace_id,owner_id,skill_id,set_id),
  UNIQUE (project_id,workspace_id,owner_id,skill_id,version)
);
CREATE TABLE IF NOT EXISTS evaluation_trigger_set_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  skill_id varchar(36) NOT NULL,
  operation_key varchar(160) NOT NULL,
  request_digest varchar(64) NOT NULL,
  payload_json text NOT NULL,
  PRIMARY KEY (project_id,workspace_id,owner_id,skill_id,operation_key)
);

ALTER TABLE evaluation_experiments ADD COLUMN deleted_at TEXT;
ALTER TABLE evaluation_experiments ADD COLUMN plan_revision bigint NOT NULL DEFAULT 1;
CREATE TABLE IF NOT EXISTS evaluation_experiment_management_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  operation_key varchar(128) NOT NULL,
  experiment_id varchar(36) NOT NULL,
  request_digest varchar(64) NOT NULL,
  response_json text NOT NULL,
  PRIMARY KEY(project_id,workspace_id,owner_id,operation_key)
);
CREATE TABLE IF NOT EXISTS evaluation_experiment_cancellations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  experiment_id varchar(36) NOT NULL,
  cancellation_id varchar(36) NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY(project_id,workspace_id,owner_id,experiment_id),
  UNIQUE(project_id,workspace_id,owner_id,cancellation_id)
);

CREATE TABLE IF NOT EXISTS evaluation_grayscale_tasks (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  task_id varchar(96) NOT NULL,
  operation_key varchar(128) NOT NULL,
  request_digest varchar(64) NOT NULL,
  definition_json text NOT NULL,
  task_name varchar(120) NOT NULL,
  task_description varchar(1000),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY(project_id,workspace_id,owner_id,task_id),
  UNIQUE(project_id,workspace_id,owner_id,operation_key)
);
CREATE TABLE IF NOT EXISTS evaluation_task_serial_guards (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  serial_key varchar(400) NOT NULL,
  PRIMARY KEY(project_id,workspace_id,owner_id,serial_key)
);
CREATE TABLE IF NOT EXISTS evaluation_task_cancel_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  job_kind varchar(40) NOT NULL,
  operation_key varchar(128) NOT NULL,
  scope_key varchar(320) NOT NULL,
  job_id varchar(96) NOT NULL,
  PRIMARY KEY(project_id,workspace_id,owner_id,job_kind,operation_key)
);

CREATE TABLE IF NOT EXISTS platform_external_identity_tokens (
  project_id varchar(128) NOT NULL,
  provider varchar(64) NOT NULL,
  token_digest varchar(43) NOT NULL,
  kind varchar(16) NOT NULL CHECK (kind IN ('state', 'completion', 'session')),
  binding_digest varchar(43),
  payload text NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (project_id, provider, token_digest)
);

CREATE INDEX IF NOT EXISTS platform_external_identity_expiration
  ON platform_external_identity_tokens(project_id, provider, expires_at);

CREATE TABLE IF NOT EXISTS platform_task_model_sessions (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  task_id varchar(256) NOT NULL,
  session_json text NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at TEXT NOT NULL,
  sealed_at TEXT,
  result_json text,
  PRIMARY KEY(project_id, workspace_id, owner_id, task_id)
);

CREATE TABLE IF NOT EXISTS platform_task_model_calls (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  task_id varchar(256) NOT NULL,
  call_id varchar(36) NOT NULL,
  input_text text NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  lease_until TEXT NOT NULL,
  ended_at TEXT,
  result_json text,
  PRIMARY KEY(project_id, workspace_id, owner_id, task_id, call_id),
  FOREIGN KEY(project_id,workspace_id,owner_id,task_id)
    REFERENCES platform_task_model_sessions(project_id,workspace_id,owner_id,task_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS platform_agent_interactions (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  scope_kind varchar(16) NOT NULL CHECK (scope_kind IN ('agent-stream','generator')),
  scope_id varchar(256) NOT NULL,
  request_id varchar(256) NOT NULL,
  provider varchar(64) NOT NULL,
  provider_session varchar(256) NOT NULL,
  provider_request varchar(256) NOT NULL,
  kind varchar(16) NOT NULL CHECK (kind IN ('question','permission')),
  expires_at TEXT NOT NULL,
  state varchar(16) NOT NULL CHECK (state IN ('pending','sending','answered','closed')),
  reply_key varchar(256),
  reply_digest varchar(64),
  PRIMARY KEY (project_id,workspace_id,owner_id,scope_kind,scope_id,request_id)
);
CREATE INDEX IF NOT EXISTS platform_agent_interaction_expiration
  ON platform_agent_interactions(project_id,workspace_id,expires_at);

CREATE TABLE IF NOT EXISTS observation_inference_sources (
  id varchar(36) PRIMARY KEY,
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  endpoint_key text NOT NULL,
  config_json text NOT NULL,
  kind varchar(10) NOT NULL CHECK (kind IN ('pull','push')),
  enabled boolean NOT NULL,
  due_at bigint NOT NULL DEFAULT 0,
  poll_token varchar(36),
  poll_until bigint NOT NULL DEFAULT 0,
  UNIQUE (project_id, workspace_id, owner_id, endpoint_key)
);
CREATE INDEX IF NOT EXISTS observation_inference_poll_due ON observation_inference_sources (project_id, workspace_id, due_at) WHERE enabled AND kind='pull';

CREATE TABLE IF NOT EXISTS observation_inference_links (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  execution_id varchar(64) NOT NULL,
  source_id varchar(36) NOT NULL REFERENCES observation_inference_sources(id) ON DELETE CASCADE,
  model varchar(256) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, execution_id, source_id, model)
);
CREATE INDEX IF NOT EXISTS observation_inference_links_by_source
  ON observation_inference_links (project_id, workspace_id, owner_id, source_id, execution_id);

CREATE TABLE IF NOT EXISTS observation_trace_mutation_guards (
  project_id varchar(128) NOT NULL,
  trace_id varchar(32) NOT NULL,
  PRIMARY KEY (project_id, trace_id)
);
CREATE TABLE IF NOT EXISTS observation_trace_deletions (
  project_id varchar(128) NOT NULL,
  trace_id varchar(32) NOT NULL,
  span_id varchar(16) NOT NULL,
  removed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  purged_at TEXT,
  lease_until TEXT,
  purge_token varchar(36),
  PRIMARY KEY (project_id, trace_id, span_id)
);
CREATE INDEX IF NOT EXISTS observation_trace_deletions_pending ON observation_trace_deletions
  (project_id, removed_at) WHERE purged_at IS NULL;

CREATE TABLE IF NOT EXISTS foundation_fault_workers (
  project_id varchar(128) NOT NULL,
  worker_id varchar(128) NOT NULL,
  seen_at TEXT NOT NULL,
  inventory_json text NOT NULL,
  PRIMARY KEY (project_id, worker_id)
);

CREATE TABLE IF NOT EXISTS foundation_fault_tasks (
  project_id varchar(128) NOT NULL,
  task_id varchar(36) NOT NULL,
  owner_id varchar(256) NOT NULL,
  platform varchar(128) NOT NULL,
  created_at TEXT NOT NULL,
  next_claim_at TEXT,
  payload_json TEXT NOT NULL,
  PRIMARY KEY (project_id, task_id)
);

CREATE INDEX IF NOT EXISTS foundation_fault_task_owner ON foundation_fault_tasks (project_id, owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS foundation_fault_task_queue ON foundation_fault_tasks (project_id, platform, next_claim_at, created_at)
  WHERE next_claim_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS optimization_candidates (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  candidate_id varchar(96) NOT NULL,
  skill_id varchar(36) NOT NULL,
  base_version integer NOT NULL,
  session_id varchar(96),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  payload_json text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, candidate_id)
);
CREATE INDEX IF NOT EXISTS optimization_candidates_by_skill
  ON optimization_candidates(project_id, workspace_id, owner_id, skill_id, base_version, created_at DESC);

ALTER TABLE observation_execution_annotations ADD COLUMN final_result TEXT;
ALTER TABLE observation_execution_annotations ADD COLUMN rejudge_job_id VARCHAR(160);

CREATE TABLE IF NOT EXISTS evaluation_experiment_watches (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  experiment_id varchar(36) NOT NULL,
  enabled_at TEXT NOT NULL,
  next_scan_at TEXT NOT NULL,
  scan_cursor varchar(32),
  stopped_at TEXT,
  lease_token varchar(36),
  lease_until TEXT,
  PRIMARY KEY (project_id, workspace_id, owner_id, experiment_id),
  FOREIGN KEY (project_id, workspace_id, owner_id, experiment_id)
    REFERENCES evaluation_experiments (project_id, workspace_id, owner_id, experiment_id) ON DELETE CASCADE,
  CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
  CHECK (stopped_at IS NULL OR lease_token IS NULL)
);

CREATE INDEX IF NOT EXISTS evaluation_experiment_watches_due
  ON evaluation_experiment_watches (project_id, workspace_id, next_scan_at, experiment_id)
  WHERE stopped_at IS NULL;
