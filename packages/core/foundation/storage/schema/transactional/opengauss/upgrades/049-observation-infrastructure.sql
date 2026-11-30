CREATE TABLE IF NOT EXISTS observation_inference_sources (
  id varchar(36) PRIMARY KEY,
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  endpoint_key text NOT NULL,
  config_json text NOT NULL,
  kind varchar(10) NOT NULL CHECK (kind IN ('pull','push')),
  enabled boolean NOT NULL,
  due_at bigint NOT NULL DEFAULT 0,
  poll_token varchar(36),
  poll_until bigint NOT NULL DEFAULT 0,
  UNIQUE (project_id, workspace_id, owner_id, endpoint_key)
);
CREATE INDEX IF NOT EXISTS observation_inference_poll_due ON observation_inference_sources (project_id, workspace_id, due_at) WHERE enabled AND kind='pull';

CREATE TABLE IF NOT EXISTS observation_inference_links (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  execution_id varchar(64) NOT NULL,
  source_id varchar(36) NOT NULL REFERENCES observation_inference_sources(id) ON DELETE CASCADE,
  model varchar(256) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, execution_id, source_id, model)
);
CREATE INDEX IF NOT EXISTS observation_inference_links_by_source
  ON observation_inference_links (project_id, workspace_id, owner_id, source_id, execution_id);
