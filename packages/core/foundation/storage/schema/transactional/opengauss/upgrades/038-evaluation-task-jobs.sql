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
  lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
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
  deleted_at timestamptz,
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
