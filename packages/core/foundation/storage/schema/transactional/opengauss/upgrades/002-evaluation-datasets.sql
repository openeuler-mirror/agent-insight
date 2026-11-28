CREATE TABLE IF NOT EXISTS evaluation_datasets (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  dataset_id varchar(36) NOT NULL,
  revision bigint NOT NULL CHECK (revision > 0),
  created_at timestamptz NOT NULL,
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
  dataset_kind varchar(20) NOT NULL CHECK (dataset_kind IN ('ideal_output', 'trajectory')),
  case_count integer NOT NULL CHECK (case_count >= 0),
  fields_json text NOT NULL,
  cases_json text NOT NULL,
  updated_at timestamptz NOT NULL,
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
