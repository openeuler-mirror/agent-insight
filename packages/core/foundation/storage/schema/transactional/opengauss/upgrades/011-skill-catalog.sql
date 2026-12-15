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
  created_at timestamp with time zone NOT NULL,
  updated_at timestamp with time zone NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, name)
);

CREATE TABLE IF NOT EXISTS optimization_skill_versions (
  skill_id varchar(36) NOT NULL REFERENCES optimization_skills(skill_id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  content_digest varchar(80) NOT NULL,
  files_json text NOT NULL,
  change_log text,
  verification_status varchar(16) NOT NULL CHECK (verification_status IN ('not_required', 'pending', 'passed', 'failed')),
  verified_at timestamp with time zone,
  verified_by varchar(256),
  verification_note text,
  flow_json text,
  created_at timestamp with time zone NOT NULL,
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
