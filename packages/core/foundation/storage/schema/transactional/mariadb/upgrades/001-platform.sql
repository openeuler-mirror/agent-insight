CREATE TABLE observation_batches (
  receipt_id varchar(36) PRIMARY KEY,
  sequence_id BIGINT UNIQUE AUTO_INCREMENT,
  project_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  source varchar(32) NOT NULL,
  receipt_key varchar(512) NOT NULL,
  content_digest char(64) NOT NULL,
  artifact_ref LONGTEXT NOT NULL,
  raw_bytes bigint NOT NULL CHECK (raw_bytes > 0),
  state varchar(16) NOT NULL DEFAULT 'accepted' CHECK (state IN ('accepted', 'indexed', 'failed')),
  received_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  lease_token varchar(36),
  lease_until DATETIME(6),
  attempts integer NOT NULL DEFAULT 0,
  retry_after DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  error_id varchar(36),
  UNIQUE (project_id, principal_id, source, receipt_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX observation_batches_queue ON observation_batches (project_id, state, retry_after, sequence_id);

CREATE TABLE observation_trace_batches (
  project_id varchar(128) NOT NULL,
  trace_id varchar(32) NOT NULL,
  receipt_id varchar(36) NOT NULL REFERENCES observation_batches(receipt_id),
  PRIMARY KEY (project_id, trace_id, receipt_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_datasets (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  dataset_id varchar(36) NOT NULL,
  revision bigint NOT NULL CHECK (revision > 0),
  created_at DATETIME(6) NOT NULL, deleted_at DATETIME(6), generation_source varchar(12) NOT NULL DEFAULT 'manual',
  PRIMARY KEY (project_id, workspace_id, owner_id, dataset_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_dataset_revisions (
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
  tags_json LONGTEXT NOT NULL,
  dataset_kind varchar(20) NOT NULL CHECK (dataset_kind IN ('ideal_output', 'trajectory', 'reliability')),
  case_count integer NOT NULL CHECK (case_count >= 0),
  fields_json LONGTEXT NOT NULL,
  cases_json LONGTEXT NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, dataset_id, revision),
  FOREIGN KEY (project_id, workspace_id, owner_id, dataset_id)
    REFERENCES evaluation_datasets (project_id, workspace_id, owner_id, dataset_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_dataset_operations (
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
   
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE observation_trace_snapshots (
  project_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  operation_key varchar(512) NOT NULL,
  evidence LONGTEXT NOT NULL,
  PRIMARY KEY (project_id, principal_id, operation_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE device_command_deliveries (
  project_id varchar(128) NOT NULL,
  client_id varchar(128) NOT NULL,
  message_id varchar(128) NOT NULL,
  request_key varchar(128) NOT NULL,
  fingerprint char(64) NOT NULL,
  envelope LONGTEXT NOT NULL,
  state varchar(16) NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'received', 'processed', 'failed')),
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  result LONGTEXT,
  queued_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  lease_until DATETIME(6),
  PRIMARY KEY (project_id, client_id, message_id),
  UNIQUE (project_id, client_id, request_key),
  CHECK ((state IN ('processed', 'failed')) = (result IS NOT NULL)),
  CHECK (state = 'queued' OR lease_until IS NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX device_command_deliveries_claim
  ON device_command_deliveries (project_id, client_id, state, queued_at, message_id);

CREATE TABLE evaluation_experiments (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  experiment_id varchar(36) NOT NULL,
  name varchar(100) NOT NULL,
  plan_json LONGTEXT NOT NULL,
  view_plan_json LONGTEXT NOT NULL,
  create_key varchar(128) NOT NULL,
  request_digest varchar(64) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  state varchar(16) NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'queued', 'running', 'completed', 'failed', 'cancelled')),
  job_id varchar(36),
  queued_at DATETIME(6),
  lease_token varchar(36),
  lease_until DATETIME(6),
  execution_target varchar(128),
  runtime_version varchar(128),
  total_cases integer NOT NULL CHECK (total_cases >= 0),
  completed_cases integer NOT NULL DEFAULT 0 CHECK (completed_cases >= 0 AND completed_cases <= total_cases),
  results_json LONGTEXT,
  error_id varchar(36),
  error_code varchar(128), deleted_at DATETIME(6), plan_revision bigint NOT NULL DEFAULT 1,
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX evaluation_experiments_claim
  ON evaluation_experiments (project_id, workspace_id, state, queued_at, job_id);

CREATE TABLE evaluation_experiment_starts (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  operation_key varchar(128) NOT NULL,
  experiment_id varchar(36) NOT NULL,
  job_id varchar(36) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, operation_key),
  FOREIGN KEY (project_id, workspace_id, owner_id, experiment_id)
    REFERENCES evaluation_experiments (project_id, workspace_id, owner_id, experiment_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE platform_setting_documents (
  project_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  setting_key varchar(80) NOT NULL,
  payload_json LONGTEXT NOT NULL,
  PRIMARY KEY (project_id, owner_id, setting_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE observation_trace_tags (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  id varchar(36) NOT NULL,
  kind varchar(16) NOT NULL CHECK (kind IN ('version','business')),
  name varchar(120) NOT NULL,
  description LONGTEXT,
  color varchar(7) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, principal_id, id),
  UNIQUE (project_id, workspace_id, principal_id, kind, name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE observation_trace_tag_targets (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  trace_id varchar(32) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, principal_id, trace_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE observation_trace_tag_bindings (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX observation_trace_tag_binding_catalog_idx
  ON observation_trace_tag_bindings (project_id, workspace_id, principal_id, tag_id);

CREATE TABLE observation_ras_events (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  task_id varchar(512) NOT NULL,
  delivery_id varchar(512) NOT NULL,
  event_at DATETIME(6) NOT NULL,
  fingerprint varchar(64) NOT NULL,
  event_json LONGTEXT NOT NULL,
  internal_row_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  UNIQUE (project_id, workspace_id, task_id, delivery_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX observation_ras_events_recent_idx
  ON observation_ras_events (project_id, workspace_id, event_at);

CREATE TABLE observation_telemetry_batches (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  signal_kind varchar(16) NOT NULL CHECK (signal_kind IN ('logs','metrics')),
  digest varchar(64) NOT NULL,
  artifact_ref LONGTEXT NOT NULL,
  record_count integer NOT NULL,
  received_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (project_id, workspace_id, principal_id, signal_kind, digest)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_experiment_comments (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  experiment_id varchar(36) NOT NULL,
  comment_id varchar(36) NOT NULL,
  target_kind varchar(12) NOT NULL CHECK (target_kind IN ('experiment', 'case', 'result')),
  target_id LONGTEXT NOT NULL,
  body varchar(2000) NOT NULL,
  author_id varchar(128) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, experiment_id, comment_id),
  FOREIGN KEY (project_id, workspace_id, owner_id, experiment_id)
    REFERENCES evaluation_experiments (project_id, workspace_id, owner_id, experiment_id) ON DELETE CASCADE,
  CHECK ((target_kind = 'experiment') = (target_id = ''))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_experiment_score_adjustments (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  experiment_id varchar(36) NOT NULL,
  result_id LONGTEXT NOT NULL,
  score numeric(4,1) NOT NULL CHECK (score >= 0 AND score <= 100),
  reason varchar(1000) NOT NULL,
  reviewer_id varchar(128) NOT NULL,
  reviewed_at DATETIME(6) NOT NULL,
  internal_row_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  UNIQUE (project_id, workspace_id, owner_id, experiment_id, result_id),
  FOREIGN KEY (project_id, workspace_id, owner_id, experiment_id)
    REFERENCES evaluation_experiments (project_id, workspace_id, owner_id, experiment_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_custom_evaluator_catalogs (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  revision bigint NOT NULL CHECK (revision >= 0),
  catalog_json LONGTEXT NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_custom_evaluator_skill_assets (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  digest varchar(64) NOT NULL,
  import_token varchar(36) NOT NULL,
  name varchar(128) NOT NULL,
  artifact_json LONGTEXT NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, digest),
  UNIQUE (project_id, workspace_id, owner_id, import_token)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE optimization_skills (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  skill_id varchar(36) NOT NULL UNIQUE,
  name varchar(128) NOT NULL,
  description LONGTEXT NOT NULL,
  category varchar(128) NOT NULL,
  origin varchar(16) NOT NULL CHECK (origin IN ('uploaded', 'generated')),
  enabled boolean NOT NULL,
  active_version integer NOT NULL CHECK (active_version > 0),
  latest_version integer NOT NULL CHECK (latest_version >= active_version),
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE optimization_skill_versions (
  skill_id varchar(36) NOT NULL REFERENCES optimization_skills(skill_id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  content_digest varchar(80) NOT NULL,
  files_json LONGTEXT NOT NULL,
  change_log LONGTEXT,
  verification_status varchar(16) NOT NULL CHECK (verification_status IN ('not_required', 'pending', 'passed', 'failed')),
  verified_at DATETIME(6),
  verified_by varchar(256),
  verification_note LONGTEXT,
  flow_json LONGTEXT,
  created_at DATETIME(6) NOT NULL,
  PRIMARY KEY (skill_id, version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE optimization_skill_write_receipts (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  operation_key varchar(256) NOT NULL,
  request_digest varchar(64) NOT NULL,
  receipt_json LONGTEXT NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, operation_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_configuration_owners (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_configurations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  configuration_id varchar(36) NOT NULL,
  position bigint NOT NULL,
  config_json LONGTEXT NOT NULL,
  document_content LONGTEXT,
  PRIMARY KEY (project_id, workspace_id, owner_id, configuration_id),
  FOREIGN KEY (project_id, workspace_id, owner_id)
    REFERENCES evaluation_configuration_owners (project_id, workspace_id, owner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_configuration_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  operation varchar(16) NOT NULL CHECK (operation IN ('create', 'replace')),
  operation_key varchar(128) NOT NULL,
  request_digest varchar(64) NOT NULL,
  result_json LONGTEXT NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, operation, operation_key),
  FOREIGN KEY (project_id, workspace_id, owner_id)
    REFERENCES evaluation_configuration_owners (project_id, workspace_id, owner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE diagnosis_trace_runs (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  run_id varchar(64) NOT NULL,
  operation_key varchar(256) NOT NULL,
  input_digest varchar(64) NOT NULL,
  report_json LONGTEXT NOT NULL,
  created_at DATETIME(6) NOT NULL, experiment_id varchar(256), case_id varchar(256),
  PRIMARY KEY (project_id, workspace_id, owner_id, run_id),
  UNIQUE (project_id, workspace_id, owner_id, operation_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX diagnosis_trace_runs_case
  ON diagnosis_trace_runs (project_id, workspace_id, owner_id, experiment_id(48), case_id(48), created_at DESC);

CREATE TABLE platform_device_install_tokens (
  project_id varchar(128) NOT NULL,
  token_hash varchar(64) NOT NULL,
  owner_id varchar(256) NOT NULL,
  expires_at DATETIME(6) NOT NULL,
  PRIMARY KEY (project_id, token_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE platform_registered_devices (
  project_id varchar(128) NOT NULL,
  client_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  credential_hash varchar(64) NOT NULL,
  name LONGTEXT NOT NULL,
  hostname LONGTEXT,
  agent_version LONGTEXT,
  platforms_json LONGTEXT NOT NULL,
  capability_revision varchar(256),
  last_seen_at DATETIME(6) NOT NULL,
  disconnected boolean NOT NULL DEFAULT false,
  PRIMARY KEY (project_id, client_id),
  UNIQUE (project_id, credential_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX platform_registered_devices_owner ON platform_registered_devices(project_id, owner_id);

CREATE TABLE evaluation_trace_backflow_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  operation_key varchar(128) NOT NULL,
  request_digest varchar(64) NOT NULL,
  plan_json LONGTEXT NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, operation_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE platform_usage_events (
  project_id varchar(128) NOT NULL,
  principal_id varchar(256) NOT NULL,
  event_id varchar(64) NOT NULL,
  feature_key varchar(64) NOT NULL,
  event_key varchar(64) NOT NULL,
  occurred_at DATETIME(6) NOT NULL,
  PRIMARY KEY (project_id, principal_id, event_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX platform_usage_events_time ON platform_usage_events (project_id, occurred_at);

CREATE TABLE observation_framework_sessions (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  session_key varchar(64) NOT NULL,
  state_json LONGTEXT NOT NULL,
  PRIMARY KEY (project_id, workspace_id, principal_id, session_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE observation_framework_context_items (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  session_key varchar(64) NOT NULL,
  digest varchar(64) NOT NULL,
  body_json LONGTEXT NOT NULL,
  position integer NOT NULL CHECK (position >= 1 AND position <= 512),
  PRIMARY KEY (project_id, workspace_id, principal_id, session_key, digest),
  UNIQUE (project_id, workspace_id, principal_id, session_key, position),
  FOREIGN KEY (project_id, workspace_id, principal_id, session_key)
    REFERENCES observation_framework_sessions (project_id, workspace_id, principal_id, session_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_recorded_batches (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  batch_id varchar(36) NOT NULL,
  name varchar(120) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  config_json LONGTEXT NOT NULL,
  rows_json LONGTEXT NOT NULL,
  create_key varchar(128) NOT NULL,
  create_digest varchar(64) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, batch_id),
  UNIQUE (project_id, workspace_id, owner_id, create_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_recorded_batch_runs (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  batch_id varchar(36) NOT NULL,
  run_id varchar(36) NOT NULL,
  sources_json LONGTEXT NOT NULL,
  state varchar(16) NOT NULL CHECK (state IN ('queued', 'running', 'completed', 'cancelled')),
  queued_at DATETIME(6) NOT NULL,
  lease_token varchar(36),
  lease_until DATETIME(6),
  PRIMARY KEY (project_id, workspace_id, owner_id, batch_id, run_id),
  FOREIGN KEY (project_id, workspace_id, owner_id, batch_id)
    REFERENCES evaluation_recorded_batches (project_id, workspace_id, owner_id, batch_id),
  CHECK ((state = 'running') = (lease_token IS NOT NULL AND lease_until IS NOT NULL)),
  CHECK ((lease_token IS NULL) = (lease_until IS NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX evaluation_recorded_batch_queue
  ON evaluation_recorded_batch_runs (project_id, workspace_id, state, queued_at, run_id);

CREATE TABLE evaluation_recorded_batch_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  batch_id varchar(36) NOT NULL,
  operation_key varchar(128) NOT NULL,
  request_digest varchar(64) NOT NULL,
  result_json LONGTEXT NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, batch_id, operation_key),
  FOREIGN KEY (project_id, workspace_id, owner_id, batch_id)
    REFERENCES evaluation_recorded_batches (project_id, workspace_id, owner_id, batch_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE optimization_generator_sessions (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  session_id varchar(80) NOT NULL,
  operation_key varchar(256),
  original_title varchar(120) NOT NULL,
  title varchar(120) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  deleted_at DATETIME(6),
  content_json LONGTEXT NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, session_id),
  UNIQUE (project_id, workspace_id, owner_id, operation_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX optimization_generator_sessions_owner_time
  ON optimization_generator_sessions (project_id, workspace_id, owner_id, updated_at DESC, session_id);

CREATE TABLE observation_reported_collaborations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  collaboration_id varchar(128) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, principal_id, collaboration_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE observation_reported_collaboration_events (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  collaboration_id varchar(128) NOT NULL,
  event_id varchar(128) NOT NULL,
  received_at DATETIME(6) NOT NULL,
  fingerprint varchar(64) NOT NULL,
  body_json LONGTEXT NOT NULL,
  PRIMARY KEY (project_id, workspace_id, principal_id, collaboration_id, event_id),
  FOREIGN KEY (project_id, workspace_id, principal_id, collaboration_id)
    REFERENCES observation_reported_collaborations (project_id, workspace_id, principal_id, collaboration_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX obs_collaboration_event_order_idx
  ON observation_reported_collaboration_events (project_id, workspace_id, principal_id, collaboration_id, received_at, event_id);

CREATE TABLE observation_reported_collaboration_bindings (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  collaboration_id varchar(128) NOT NULL,
  session_key varchar(64) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  fingerprint varchar(64) NOT NULL,
  body_json LONGTEXT NOT NULL,
  PRIMARY KEY (project_id, workspace_id, principal_id, collaboration_id, session_key),
  FOREIGN KEY (project_id, workspace_id, principal_id, collaboration_id)
    REFERENCES observation_reported_collaborations (project_id, workspace_id, principal_id, collaboration_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE observation_execution_annotations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  execution_id varchar(49) NOT NULL,
  query_text LONGTEXT,
  label LONGTEXT,
  feedback_json LONGTEXT, final_result LONGTEXT, rejudge_job_id VARCHAR(160),
  PRIMARY KEY (project_id, workspace_id, principal_id, execution_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE benchmark_native_experiments (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  experiment_id varchar(80) NOT NULL,
  create_key varchar(256) NOT NULL,
  create_digest varchar(71) NOT NULL,
  record_json LONGTEXT NOT NULL,
  created_at DATETIME(6) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, experiment_id),
  UNIQUE (project_id, workspace_id, owner_id, create_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE benchmark_native_preparations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  preparation_id varchar(80) NOT NULL,
  record_json LONGTEXT NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, preparation_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE benchmark_native_cases (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  experiment_id varchar(80) NOT NULL,
  run_id varchar(80) NOT NULL,
  evaluation_id varchar(80),
  client_id varchar(256) NOT NULL,
  state varchar(30) NOT NULL,
  available_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  record_json LONGTEXT NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (project_id, run_id),
  UNIQUE (project_id, evaluation_id),
  FOREIGN KEY (project_id, workspace_id, owner_id, experiment_id)
    REFERENCES benchmark_native_experiments (project_id, workspace_id, owner_id, experiment_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX benchmark_native_case_owner
  ON benchmark_native_cases (project_id, workspace_id, owner_id, experiment_id, created_at, run_id);

CREATE INDEX benchmark_native_case_device
  ON benchmark_native_cases (project_id, workspace_id, owner_id, client_id(48), state, available_at, created_at);

CREATE INDEX benchmark_native_case_work
  ON benchmark_native_cases (project_id, state, available_at, created_at);

CREATE TABLE benchmark_native_devices (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  client_id varchar(256) NOT NULL,
  polled_at DATETIME(6) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, client_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_trajectory_runs (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  run_kind varchar(20) NOT NULL,
  run_id varchar(96) NOT NULL,
  metadata_json LONGTEXT NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (project_id, workspace_id, owner_id, run_kind, run_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_trajectory_jobs (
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
  result_json LONGTEXT NOT NULL,
  input_json LONGTEXT NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  lease_token varchar(64),
  lease_until DATETIME(6),
  PRIMARY KEY (project_id, workspace_id, owner_id, run_kind, result_id),
  FOREIGN KEY (project_id, workspace_id, owner_id, run_kind, run_id)
    REFERENCES evaluation_trajectory_runs (project_id, workspace_id, owner_id, run_kind, run_id)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX evaluation_trajectory_jobs_run_idx
  ON evaluation_trajectory_jobs (project_id, workspace_id, owner_id, run_kind, run_id, created_at);

CREATE INDEX evaluation_trajectory_jobs_queue_idx
  ON evaluation_trajectory_jobs (project_id, workspace_id, status, lease_until, created_at);

CREATE TABLE evaluation_trajectory_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  run_kind varchar(20) NOT NULL,
  operation_key varchar(300) NOT NULL,
  request_digest varchar(64) NOT NULL,
  response_id varchar(96) NOT NULL,
  internal_row_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  UNIQUE (project_id, workspace_id, owner_id, run_kind, operation_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_trajectory_datasets (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  run_kind varchar(20) NOT NULL,
  run_id varchar(96) NOT NULL,
  revision varchar(96) NOT NULL,
  dataset_json LONGTEXT NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, run_kind, run_id, revision),
  FOREIGN KEY (project_id, workspace_id, owner_id, run_kind, run_id)
    REFERENCES evaluation_trajectory_runs (project_id, workspace_id, owner_id, run_kind, run_id)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_workbench_sessions (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  session_id varchar(96) NOT NULL,
  body_json LONGTEXT NOT NULL,
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (project_id, workspace_id, owner_id, session_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_workbench_experiments (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  experiment_id varchar(96) NOT NULL,
  body_json LONGTEXT NOT NULL,
  due_at DATETIME(6),
  worker_token varchar(64),
  worker_until DATETIME(6),
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (project_id, workspace_id, owner_id, experiment_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX evaluation_workbench_due
  ON evaluation_workbench_experiments (project_id, workspace_id, due_at, experiment_id);

CREATE TABLE evaluation_workbench_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  operation_key varchar(96) NOT NULL,
  request_digest varchar(64) NOT NULL,
  response_json LONGTEXT NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, operation_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE workbench_quality_records (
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
  state_json LONGTEXT NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  lease_token varchar(64),
  lease_until DATETIME(6),
  PRIMARY KEY (project_id, workspace_id, owner_id, record_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX workbench_quality_asset_lookup_idx
  ON workbench_quality_records(project_id, workspace_id, owner_id, record_kind, asset_name(48), asset_version, session_id(48), created_at DESC);

CREATE INDEX workbench_quality_claim_idx
  ON workbench_quality_records(project_id, workspace_id, record_kind, status, lease_until, created_at);

CREATE TABLE workbench_quality_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  operation_kind varchar(16) NOT NULL,
  operation_key varchar(256) NOT NULL,
  request_digest varchar(64) NOT NULL,
  response_id varchar(128) NOT NULL,
  internal_row_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  UNIQUE (project_id, workspace_id, owner_id, operation_kind, operation_key),
  FOREIGN KEY (project_id, workspace_id, owner_id, response_id)
    REFERENCES workbench_quality_records(project_id, workspace_id, owner_id, record_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE diagnosis_native_jobs (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  kind varchar(24) NOT NULL,
  job_id varchar(80) NOT NULL,
  subject_id varchar(256) NOT NULL,
  fingerprint varchar(64) NOT NULL,
  status varchar(16) NOT NULL,
  input_json LONGTEXT NOT NULL,
  result_json LONGTEXT,
  error_json LONGTEXT,
  request_id varchar(256) NOT NULL,
  lease_token varchar(80),
  lease_until DATETIME(6),
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  started_at DATETIME(6),
  finished_at DATETIME(6),
  PRIMARY KEY (project_id, workspace_id, owner_id, kind, job_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX diagnosis_native_job_queue
  ON diagnosis_native_jobs(project_id, workspace_id, kind, status, created_at);

CREATE TABLE diagnosis_native_heads (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  kind varchar(24) NOT NULL,
  subject_id varchar(256) NOT NULL,
  job_id varchar(80),
  internal_row_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  UNIQUE (project_id, workspace_id, owner_id, kind, subject_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE diagnosis_native_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  kind varchar(24) NOT NULL,
  operation_key varchar(256) NOT NULL,
  fingerprint varchar(64) NOT NULL,
  record_id varchar(80) NOT NULL,
  internal_row_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  UNIQUE (project_id, workspace_id, owner_id, kind, operation_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE diagnosis_native_documents (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  kind varchar(24) NOT NULL,
  record_id varchar(256) NOT NULL,
  subject_id varchar(256) NOT NULL,
  payload_json LONGTEXT NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  internal_row_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  UNIQUE (project_id, workspace_id, owner_id, kind, record_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX diagnosis_native_documents_history
  ON diagnosis_native_documents(project_id, workspace_id, owner_id, kind, created_at, record_id(48));

CREATE TABLE evaluation_dataset_generations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  dataset_id varchar(36) NOT NULL,
  job_id varchar(36) NOT NULL,
  request_key varchar(36) NOT NULL,
  config_json LONGTEXT NOT NULL,
  request_digest varchar(64) NOT NULL,
  status varchar(12) NOT NULL CHECK (status IN ('queued', 'running', 'published', 'failed', 'deleted')),
  stage varchar(12) NOT NULL,
  summary_json LONGTEXT,
  error_json LONGTEXT,
  generated_count integer NOT NULL DEFAULT 0,
  source_json LONGTEXT,
  deletion_id varchar(36),
  lease_token varchar(36),
  lease_until DATETIME(6),
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (project_id, workspace_id, owner_id, dataset_id),
  UNIQUE (project_id, workspace_id, owner_id, request_key),
  UNIQUE (project_id, workspace_id, owner_id, deletion_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX evaluation_dataset_generation_claim
  ON evaluation_dataset_generations (project_id, workspace_id, created_at, dataset_id);

CREATE TABLE evaluation_external_skill_scores (
  project_id varchar(128) NOT NULL,
  skill_name varchar(256) NOT NULL,
  score double precision NOT NULL,
  PRIMARY KEY (project_id, skill_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_external_score_imports (
  project_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  operation_key varchar(128) NOT NULL,
  request_digest varchar(64) NOT NULL,
  result_count integer NOT NULL,
  PRIMARY KEY (project_id, owner_id, operation_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_external_score_import_guard (
  project_id varchar(128) PRIMARY KEY
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE observation_goal_plus_sources (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  source_id varchar(160) NOT NULL,
  workspace_fingerprint varchar(71) NOT NULL,
  collector_version varchar(80) NOT NULL,
  label varchar(160),
  last_seen_at DATETIME(6) NOT NULL,
  scan_completed_at DATETIME(6),
  semantic_checkpoint_json LONGTEXT,
  PRIMARY KEY (project_id, workspace_id, principal_id, source_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE observation_goal_plus_snapshots (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  source_id varchar(160) NOT NULL,
  snapshot_id varchar(71) NOT NULL,
  kind varchar(16) NOT NULL,
  entity_key varchar(64) NOT NULL,
  revision integer NOT NULL,
  observed_at DATETIME(6) NOT NULL,
  body_json LONGTEXT NOT NULL,
  PRIMARY KEY (project_id, workspace_id, principal_id, source_id, snapshot_id),
  FOREIGN KEY (project_id, workspace_id, principal_id, source_id)
    REFERENCES observation_goal_plus_sources (project_id, workspace_id, principal_id, source_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX obs_goal_plus_latest_snapshot_idx
  ON observation_goal_plus_snapshots (
    project_id, workspace_id, principal_id, source_id, kind, entity_key, revision DESC, observed_at DESC, snapshot_id DESC
  );

CREATE TABLE platform_local_accounts (
  project_id VARCHAR(128) NOT NULL,
  username VARCHAR(128) NOT NULL,
  principal_id VARCHAR(128) NOT NULL,
  password_salt BLOB NOT NULL,
  password_hash BLOB NOT NULL,
  is_admin BOOLEAN NOT NULL DEFAULT FALSE,
  needs_password_setup BOOLEAN NOT NULL,
  disabled BOOLEAN NOT NULL DEFAULT FALSE,
  revision INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  password_updated_at DATETIME(6),
  PRIMARY KEY (project_id, username),
  UNIQUE (project_id, principal_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

ALTER TABLE platform_local_accounts ADD active_unique TINYINT GENERATED ALWAYS AS (IF(is_admin, 1, NULL)) PERSISTENT;

CREATE UNIQUE INDEX platform_local_accounts_single_admin
  ON platform_local_accounts (project_id, active_unique);

CREATE TABLE platform_local_sessions (
  project_id VARCHAR(128) NOT NULL,
  encoded_digest VARCHAR(43) NOT NULL,
  username VARCHAR(128) NOT NULL,
  revision INTEGER NOT NULL,
  password_setup BOOLEAN NOT NULL,
  expires_at DATETIME(6) NOT NULL,
  PRIMARY KEY (project_id, encoded_digest),
  FOREIGN KEY (project_id, username) REFERENCES platform_local_accounts (project_id, username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX platform_local_sessions_account ON platform_local_sessions (project_id, username);

CREATE INDEX platform_local_sessions_expiration ON platform_local_sessions (project_id, expires_at);

CREATE TABLE platform_local_login_limits (
  project_id VARCHAR(128) PRIMARY KEY,
  window_start DATETIME(6) NOT NULL,
  attempts INTEGER NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE optimization_sessions (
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
  details LONGTEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX optimization_sessions_by_skill ON optimization_sessions
  (project_id, workspace_id, owner_id, skill_id, base_version, updated_at DESC);

CREATE TABLE evaluation_configuration_backfills (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  operation_key varchar(128) NOT NULL,
  request_digest varchar(64) NOT NULL,
  lease_token varchar(36) NOT NULL,
  lease_until DATETIME(6) NOT NULL,
  result_json LONGTEXT,
  PRIMARY KEY (project_id, workspace_id, owner_id, operation_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_configuration_parses (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  operation_key varchar(128) NOT NULL,
  configuration_id varchar(36) NOT NULL,
  request_id varchar(128) NOT NULL,
  status varchar(16) NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'failed')),
  lease_token varchar(36),
  lease_until DATETIME(6),
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (project_id, workspace_id, owner_id, operation_key),
  FOREIGN KEY (project_id, workspace_id, owner_id, configuration_id)
    REFERENCES evaluation_configurations (project_id, workspace_id, owner_id, configuration_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

ALTER TABLE evaluation_configuration_parses ADD active_unique TINYINT GENERATED ALWAYS AS (IF(status IN ('pending', 'running'), 1, NULL)) PERSISTENT;

CREATE UNIQUE INDEX evaluation_configuration_parses_active
  ON evaluation_configuration_parses (project_id, workspace_id, owner_id, configuration_id, active_unique);

CREATE INDEX evaluation_configuration_parses_queue
  ON evaluation_configuration_parses (project_id, workspace_id, created_at);

CREATE TABLE evaluation_experiment_retries (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  experiment_id varchar(36) NOT NULL,
  retry_id varchar(36) NOT NULL,
  operation_key varchar(128) NOT NULL,
  target_kind varchar(12) NOT NULL CHECK (target_kind IN ('case', 'result')),
  target_id varchar(256) NOT NULL,
  case_id varchar(128) NOT NULL,
  evaluators_json LONGTEXT NOT NULL,
  runtime_key varchar(257),
  state varchar(12) NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'completed', 'failed')),
  lease_token varchar(36),
  lease_until DATETIME(6),
  error_json LONGTEXT,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (project_id, workspace_id, owner_id, operation_key),
  UNIQUE (project_id, workspace_id, retry_id),
  FOREIGN KEY (project_id, workspace_id, owner_id, experiment_id)
    REFERENCES evaluation_experiments (project_id, workspace_id, owner_id, experiment_id),
  CHECK ((state='running') = (lease_token IS NOT NULL AND lease_until IS NOT NULL)),
  CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
  CHECK ((state='failed') = (error_json IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX evaluation_experiment_retry_queue
  ON evaluation_experiment_retries (project_id, workspace_id, state, created_at, retry_id);

CREATE INDEX evaluation_experiment_retry_cases
  ON evaluation_experiment_retries (project_id, workspace_id, owner_id, experiment_id, case_id, created_at, retry_id);

ALTER TABLE evaluation_experiment_retries ADD active_unique TINYINT GENERATED ALWAYS AS (IF(state IN ('queued', 'running'), 1, NULL)) PERSISTENT;

CREATE UNIQUE INDEX evaluation_experiment_retry_active
  ON evaluation_experiment_retries (project_id, workspace_id, owner_id, experiment_id, active_unique);

CREATE TABLE evaluation_task_jobs (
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
  input_json LONGTEXT NOT NULL,
  view_json LONGTEXT NOT NULL,
  result_json LONGTEXT,
  error_json LONGTEXT,
  lease_token varchar(36),
  lease_until DATETIME(6),
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (project_id,workspace_id,owner_id,job_id),
  UNIQUE (project_id,workspace_id,owner_id,job_kind,operation_key),
  UNIQUE (project_id,workspace_id,job_id),
  CHECK ((state='running') = (lease_token IS NOT NULL AND lease_until IS NOT NULL)),
  CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
  CHECK ((state='failed') = (error_json IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX evaluation_task_jobs_queued
  ON evaluation_task_jobs(project_id,workspace_id,job_kind,state,created_at,job_id);

CREATE INDEX evaluation_task_jobs_scope
  ON evaluation_task_jobs(project_id,workspace_id,owner_id,job_kind,scope_key(48),created_at,job_id);

ALTER TABLE evaluation_task_jobs ADD active_unique TINYINT GENERATED ALWAYS AS (IF(serial_key IS NOT NULL AND state IN ('queued','running'), 1, NULL)) PERSISTENT;

CREATE UNIQUE INDEX evaluation_task_jobs_serial_active
  ON evaluation_task_jobs(project_id,workspace_id,owner_id,serial_key, active_unique);

CREATE TABLE evaluation_trigger_sets (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  skill_id varchar(36) NOT NULL,
  next_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (project_id,workspace_id,owner_id,skill_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_trigger_set_versions (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  skill_id varchar(36) NOT NULL,
  set_id varchar(36) NOT NULL,
  version integer NOT NULL,
  payload_json LONGTEXT NOT NULL,
  deleted_at DATETIME(6),
  PRIMARY KEY (project_id,workspace_id,owner_id,skill_id,set_id),
  UNIQUE (project_id,workspace_id,owner_id,skill_id,version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_trigger_set_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  skill_id varchar(36) NOT NULL,
  operation_key varchar(160) NOT NULL,
  request_digest varchar(64) NOT NULL,
  payload_json LONGTEXT NOT NULL,
  PRIMARY KEY (project_id,workspace_id,owner_id,skill_id,operation_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_experiment_management_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  operation_key varchar(128) NOT NULL,
  experiment_id varchar(36) NOT NULL,
  request_digest varchar(64) NOT NULL,
  response_json LONGTEXT NOT NULL,
  PRIMARY KEY(project_id,workspace_id,owner_id,operation_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_experiment_cancellations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  experiment_id varchar(36) NOT NULL,
  cancellation_id varchar(36) NOT NULL,
  expires_at DATETIME(6) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY(project_id,workspace_id,owner_id,experiment_id),
  UNIQUE(project_id,workspace_id,owner_id,cancellation_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_grayscale_tasks (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  task_id varchar(96) NOT NULL,
  operation_key varchar(128) NOT NULL,
  request_digest varchar(64) NOT NULL,
  definition_json LONGTEXT NOT NULL,
  task_name varchar(120) NOT NULL,
  task_description varchar(1000),
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY(project_id,workspace_id,owner_id,task_id),
  UNIQUE(project_id,workspace_id,owner_id,operation_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_task_serial_guards (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  serial_key varchar(400) NOT NULL,
  internal_row_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  UNIQUE (project_id,workspace_id,owner_id,serial_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_task_cancel_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  job_kind varchar(40) NOT NULL,
  operation_key varchar(128) NOT NULL,
  scope_key varchar(320) NOT NULL,
  job_id varchar(96) NOT NULL,
  PRIMARY KEY(project_id,workspace_id,owner_id,job_kind,operation_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE platform_external_identity_tokens (
  project_id varchar(128) NOT NULL,
  provider varchar(64) NOT NULL,
  token_digest varchar(43) NOT NULL,
  kind varchar(16) NOT NULL CHECK (kind IN ('state', 'completion', 'session')),
  binding_digest varchar(43),
  payload LONGTEXT NOT NULL,
  expires_at DATETIME(6) NOT NULL,
  PRIMARY KEY (project_id, provider, token_digest)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX platform_external_identity_expiration
  ON platform_external_identity_tokens(project_id, provider, expires_at);

CREATE TABLE platform_task_model_sessions (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  task_id varchar(256) NOT NULL,
  session_json LONGTEXT NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  expires_at DATETIME(6) NOT NULL,
  sealed_at DATETIME(6),
  result_json LONGTEXT,
  PRIMARY KEY(project_id, workspace_id, owner_id, task_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE platform_task_model_calls (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  task_id varchar(256) NOT NULL,
  call_id varchar(36) NOT NULL,
  input_text LONGTEXT NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  lease_until DATETIME(6) NOT NULL,
  ended_at DATETIME(6),
  result_json LONGTEXT,
  PRIMARY KEY(project_id, workspace_id, owner_id, task_id, call_id),
  FOREIGN KEY(project_id,workspace_id,owner_id,task_id)
    REFERENCES platform_task_model_sessions(project_id,workspace_id,owner_id,task_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE platform_agent_interactions (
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
  expires_at DATETIME(6) NOT NULL,
  state varchar(16) NOT NULL CHECK (state IN ('pending','sending','answered','closed')),
  reply_key varchar(256),
  reply_digest varchar(64),
  internal_row_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  UNIQUE (project_id,workspace_id,owner_id,scope_kind,scope_id,request_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX platform_agent_interaction_expiration
  ON platform_agent_interactions(project_id,workspace_id,expires_at);

CREATE TABLE observation_inference_sources (
  id varchar(36) PRIMARY KEY,
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  endpoint_key LONGTEXT NOT NULL,
  config_json LONGTEXT NOT NULL,
  kind varchar(10) NOT NULL CHECK (kind IN ('pull','push')),
  enabled boolean NOT NULL,
  due_at bigint NOT NULL DEFAULT 0,
  poll_token varchar(36),
  poll_until bigint NOT NULL DEFAULT 0,
  UNIQUE (project_id, workspace_id, owner_id, endpoint_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX observation_inference_poll_due ON observation_inference_sources (project_id, workspace_id, due_at);

CREATE TABLE observation_inference_links (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  execution_id varchar(64) NOT NULL,
  source_id varchar(36) NOT NULL REFERENCES observation_inference_sources(id) ON DELETE CASCADE,
  model varchar(256) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, execution_id, source_id, model)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX observation_inference_links_by_source
  ON observation_inference_links (project_id, workspace_id, owner_id, source_id, execution_id);

CREATE TABLE observation_trace_mutation_guards (
  project_id varchar(128) NOT NULL,
  trace_id varchar(32) NOT NULL,
  PRIMARY KEY (project_id, trace_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE observation_trace_deletions (
  project_id varchar(128) NOT NULL,
  trace_id varchar(32) NOT NULL,
  span_id varchar(16) NOT NULL,
  removed_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  purged_at DATETIME(6),
  lease_until DATETIME(6),
  purge_token varchar(36),
  PRIMARY KEY (project_id, trace_id, span_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX observation_trace_deletions_pending ON observation_trace_deletions
  (project_id, removed_at);

CREATE TABLE foundation_fault_workers (
  project_id varchar(128) NOT NULL,
  worker_id varchar(128) NOT NULL,
  seen_at DATETIME(6) NOT NULL,
  inventory_json LONGTEXT NOT NULL,
  PRIMARY KEY (project_id, worker_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE foundation_fault_tasks (
  project_id varchar(128) NOT NULL,
  task_id varchar(36) NOT NULL,
  owner_id varchar(256) NOT NULL,
  platform varchar(128) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  next_claim_at DATETIME(6),
  payload_json JSON NOT NULL,
  PRIMARY KEY (project_id, task_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX foundation_fault_task_owner ON foundation_fault_tasks (project_id, owner_id, created_at DESC);

CREATE INDEX foundation_fault_task_queue ON foundation_fault_tasks (project_id, platform, next_claim_at, created_at);

CREATE TABLE optimization_candidates (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  candidate_id varchar(96) NOT NULL,
  skill_id varchar(36) NOT NULL,
  base_version integer NOT NULL,
  session_id varchar(96),
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  payload_json LONGTEXT NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, candidate_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX optimization_candidates_by_skill
  ON optimization_candidates(project_id, workspace_id, owner_id, skill_id, base_version, created_at DESC);

CREATE TABLE evaluation_experiment_watches (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  experiment_id varchar(36) NOT NULL,
  enabled_at DATETIME(6) NOT NULL,
  next_scan_at DATETIME(6) NOT NULL,
  scan_cursor varchar(32),
  stopped_at DATETIME(6),
  lease_token varchar(36),
  lease_until DATETIME(6),
  PRIMARY KEY (project_id, workspace_id, owner_id, experiment_id),
  FOREIGN KEY (project_id, workspace_id, owner_id, experiment_id)
    REFERENCES evaluation_experiments (project_id, workspace_id, owner_id, experiment_id) ON DELETE CASCADE,
  CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
  CHECK (stopped_at IS NULL OR lease_token IS NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX evaluation_experiment_watches_due
  ON evaluation_experiment_watches (project_id, workspace_id, next_scan_at, experiment_id);

CREATE TABLE observation_trace_visibility_projects (
  project_id VARCHAR(128) PRIMARY KEY,
  generation VARCHAR(36) NOT NULL,
  epoch BIGINT NOT NULL,
  ready BOOLEAN NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE observation_trace_visibility_pending (
  project_id VARCHAR(128) NOT NULL,
  trace_id VARCHAR(32) NOT NULL,
  epoch BIGINT NOT NULL,
  PRIMARY KEY (project_id, trace_id),
  FOREIGN KEY (project_id) REFERENCES observation_trace_visibility_projects (project_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX observation_trace_visibility_pending_epoch
  ON observation_trace_visibility_pending (project_id, epoch, trace_id);

CREATE TABLE agent_insight_work_versions (queue_name VARCHAR(64) PRIMARY KEY, revision BIGINT UNSIGNED NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE evaluation_dataset_operation_keys (
  project_id VARCHAR(128) NOT NULL, workspace_id VARCHAR(128) NOT NULL,
  owner_id VARCHAR(128) NOT NULL, operation_key VARCHAR(128) NOT NULL,
  PRIMARY KEY(project_id,workspace_id,owner_id,operation_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;
