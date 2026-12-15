CREATE TABLE IF NOT EXISTS platform_agent_interactions (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  scope_kind varchar(16) NOT NULL CHECK (scope_kind IN ('agent-stream','generator')),
  scope_id varchar(256) NOT NULL,
  request_id varchar(256) NOT NULL,
  provider varchar(64) NOT NULL,
  provider_session varchar(256) NOT NULL,
  provider_request varchar(256) NOT NULL,
  kind varchar(16) NOT NULL CHECK (kind IN ('question','permission')),
  expires_at timestamptz NOT NULL,
  state varchar(16) NOT NULL CHECK (state IN ('pending','sending','answered','closed')),
  reply_key varchar(256),
  reply_digest varchar(64),
  PRIMARY KEY (project_id,workspace_id,owner_id,scope_kind,scope_id,request_id)
);
CREATE INDEX IF NOT EXISTS platform_agent_interaction_expiration
  ON platform_agent_interactions(project_id,workspace_id,expires_at);
