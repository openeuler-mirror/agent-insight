CREATE TABLE IF NOT EXISTS optimization_candidates (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  candidate_id varchar(96) NOT NULL,
  skill_id varchar(36) NOT NULL,
  base_version integer NOT NULL,
  session_id varchar(96),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  payload_json text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, candidate_id)
);
CREATE INDEX IF NOT EXISTS optimization_candidates_by_skill
  ON optimization_candidates(project_id, workspace_id, owner_id, skill_id, base_version, created_at DESC);
