CREATE TABLE IF NOT EXISTS evaluation_custom_evaluator_skill_imports (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  import_token varchar(36) NOT NULL,
  digest varchar(64) NOT NULL,
  folder varchar(512) NOT NULL,
  expires_at_ms bigint NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, import_token)
);
