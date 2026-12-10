IF EXISTS (SELECT 1 FROM platform_setting_documents WHERE project_id=':storage' AND owner_id='coding_demo_current_session')
  THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Reserved conditional uniqueness namespace is already occupied'; END IF;

CREATE TABLE coding_demo_sessions (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(128) NOT NULL,
  session_id varchar(128) NOT NULL,
  active boolean NOT NULL DEFAULT true,
  payload_json LONGTEXT NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, session_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE INDEX coding_demo_current_session ON coding_demo_sessions(project_id, workspace_id, owner_id);

ALTER TABLE platform_registered_devices ADD COLUMN command_capabilities_json LONGTEXT;

CREATE TRIGGER coding_demo_current_session_insert AFTER INSERT ON coding_demo_sessions
FOR EACH ROW CALL agent_insight_change_claim('coding_demo_current_session',
  NULL,
  IF(NEW.active<>0, SHA2(CONCAT_WS(':', HEX(NEW.project_id), HEX(NEW.workspace_id), HEX(NEW.owner_id)),256), NULL));

CREATE TRIGGER coding_demo_current_session_update AFTER UPDATE ON coding_demo_sessions
FOR EACH ROW CALL agent_insight_change_claim('coding_demo_current_session',
  IF(OLD.active<>0, SHA2(CONCAT_WS(':', HEX(OLD.project_id), HEX(OLD.workspace_id), HEX(OLD.owner_id)),256), NULL),
  IF(NEW.active<>0, SHA2(CONCAT_WS(':', HEX(NEW.project_id), HEX(NEW.workspace_id), HEX(NEW.owner_id)),256), NULL));

CREATE TRIGGER coding_demo_current_session_delete AFTER DELETE ON coding_demo_sessions
FOR EACH ROW CALL agent_insight_change_claim('coding_demo_current_session',
  IF(OLD.active<>0, SHA2(CONCAT_WS(':', HEX(OLD.project_id), HEX(OLD.workspace_id), HEX(OLD.owner_id)),256), NULL),
  NULL);
