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
