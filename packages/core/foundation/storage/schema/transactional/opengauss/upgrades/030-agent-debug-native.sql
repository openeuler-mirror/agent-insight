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
  lease_until timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT clock_timestamp(),
  started_at timestamp with time zone,
  finished_at timestamp with time zone,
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
  created_at timestamp with time zone NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id, workspace_id, owner_id, kind, record_id)
);
CREATE INDEX IF NOT EXISTS diagnosis_native_documents_history
  ON diagnosis_native_documents(project_id, workspace_id, owner_id, kind, created_at, record_id);
