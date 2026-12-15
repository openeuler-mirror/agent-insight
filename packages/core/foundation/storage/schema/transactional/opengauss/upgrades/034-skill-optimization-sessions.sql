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
