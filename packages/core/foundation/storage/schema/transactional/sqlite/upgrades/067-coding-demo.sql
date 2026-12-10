CREATE TABLE IF NOT EXISTS coding_demo_sessions (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  session_id varchar(128) NOT NULL,
  active boolean NOT NULL DEFAULT true,
  payload_json text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, session_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS coding_demo_current_session
  ON coding_demo_sessions(project_id, workspace_id, owner_id) WHERE active;

ALTER TABLE platform_registered_devices ADD COLUMN command_capabilities_json text;
