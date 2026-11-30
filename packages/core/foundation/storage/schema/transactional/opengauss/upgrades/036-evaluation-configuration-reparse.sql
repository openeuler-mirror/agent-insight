CREATE TABLE IF NOT EXISTS evaluation_configuration_parses (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  operation_key varchar(128) NOT NULL,
  configuration_id varchar(36) NOT NULL,
  request_id varchar(128) NOT NULL,
  status varchar(16) NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'failed')),
  lease_token varchar(36),
  lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (project_id, workspace_id, owner_id, operation_key),
  FOREIGN KEY (project_id, workspace_id, owner_id, configuration_id)
    REFERENCES evaluation_configurations (project_id, workspace_id, owner_id, configuration_id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS evaluation_configuration_parses_active
  ON evaluation_configuration_parses (project_id, workspace_id, owner_id, configuration_id)
  WHERE status IN ('pending', 'running');

CREATE INDEX IF NOT EXISTS evaluation_configuration_parses_queue
  ON evaluation_configuration_parses (project_id, workspace_id, created_at)
  WHERE status IN ('pending', 'running');
