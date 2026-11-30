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
  created_at timestamptz NOT NULL,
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
  reviewed_at timestamptz NOT NULL,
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
