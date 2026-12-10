IF EXISTS (SELECT 1 FROM platform_setting_documents WHERE project_id=':storage' AND owner_id IN
  ('platform_local_accounts_single_admin','evaluation_configuration_parses_active','evaluation_experiment_retry_active','evaluation_task_jobs_serial_active'))
  THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Reserved conditional uniqueness namespace is already occupied'; END IF;

DELIMITER //

-- Claims share the same InnoDB transaction as the protected row. Do not read peer business rows here.
CREATE PROCEDURE agent_insight_change_claim(IN rule_name VARCHAR(64), IN previous_key CHAR(64), IN next_key CHAR(64))
MODIFIES SQL DATA
BEGIN
  DECLARE duplicate_message VARCHAR(128);
  DECLARE EXIT HANDLER FOR 1062
  BEGIN
    SET duplicate_message = CONCAT('Duplicate entry for key ', CHAR(39), rule_name, CHAR(39));
    SIGNAL SQLSTATE '23000' SET MYSQL_ERRNO=1062, MESSAGE_TEXT=duplicate_message;
  END;
  IF NOT (previous_key <=> next_key) THEN
    -- When a row moves between scopes, take the two claim keys in ascending order.
    IF previous_key IS NOT NULL AND (next_key IS NULL OR previous_key < next_key) THEN
      DELETE FROM platform_setting_documents
        WHERE project_id=':storage' AND owner_id=rule_name AND setting_key=previous_key;
    END IF;
    IF next_key IS NOT NULL THEN
      INSERT INTO platform_setting_documents(project_id,owner_id,setting_key,payload_json)
        VALUES (':storage',rule_name,next_key,'true');
    END IF;
    IF previous_key IS NOT NULL AND next_key IS NOT NULL AND previous_key > next_key THEN
      DELETE FROM platform_setting_documents
        WHERE project_id=':storage' AND owner_id=rule_name AND setting_key=previous_key;
    END IF;
  END IF;
END//

INSERT INTO platform_setting_documents(project_id,owner_id,setting_key,payload_json)
  SELECT ':storage','platform_local_accounts_single_admin',SHA2(HEX(project_id),256),'true'
  FROM platform_local_accounts WHERE is_admin<>0//

DROP TRIGGER platform_local_accounts_single_admin_insert//

CREATE TRIGGER platform_local_accounts_single_admin_insert AFTER INSERT ON platform_local_accounts
FOR EACH ROW CALL agent_insight_change_claim('platform_local_accounts_single_admin',
  NULL,
  IF(NEW.is_admin<>0,
    SHA2(HEX(NEW.project_id),256), NULL))//

DROP TRIGGER platform_local_accounts_single_admin_update//

CREATE TRIGGER platform_local_accounts_single_admin_update AFTER UPDATE ON platform_local_accounts
FOR EACH ROW CALL agent_insight_change_claim('platform_local_accounts_single_admin',
  IF(OLD.is_admin<>0,
    SHA2(HEX(OLD.project_id),256), NULL),
  IF(NEW.is_admin<>0,
    SHA2(HEX(NEW.project_id),256), NULL))//

CREATE TRIGGER platform_local_accounts_single_admin_delete AFTER DELETE ON platform_local_accounts
FOR EACH ROW CALL agent_insight_change_claim('platform_local_accounts_single_admin',
  IF(OLD.is_admin<>0,
    SHA2(HEX(OLD.project_id),256), NULL),
  NULL)//

INSERT INTO platform_setting_documents(project_id,owner_id,setting_key,payload_json)
  SELECT ':storage','evaluation_configuration_parses_active',SHA2(CONCAT_WS(':', HEX(project_id), HEX(workspace_id), HEX(owner_id), HEX(configuration_id)),256),'true'
  FROM evaluation_configuration_parses WHERE status IN ('pending','running')//

DROP TRIGGER evaluation_configuration_parses_active_insert//

CREATE TRIGGER evaluation_configuration_parses_active_insert AFTER INSERT ON evaluation_configuration_parses
FOR EACH ROW CALL agent_insight_change_claim('evaluation_configuration_parses_active',
  NULL,
  IF(NEW.status IN ('pending','running'),
    SHA2(CONCAT_WS(':', HEX(NEW.project_id), HEX(NEW.workspace_id), HEX(NEW.owner_id), HEX(NEW.configuration_id)),256), NULL))//

DROP TRIGGER evaluation_configuration_parses_active_update//

CREATE TRIGGER evaluation_configuration_parses_active_update AFTER UPDATE ON evaluation_configuration_parses
FOR EACH ROW CALL agent_insight_change_claim('evaluation_configuration_parses_active',
  IF(OLD.status IN ('pending','running'),
    SHA2(CONCAT_WS(':', HEX(OLD.project_id), HEX(OLD.workspace_id), HEX(OLD.owner_id), HEX(OLD.configuration_id)),256), NULL),
  IF(NEW.status IN ('pending','running'),
    SHA2(CONCAT_WS(':', HEX(NEW.project_id), HEX(NEW.workspace_id), HEX(NEW.owner_id), HEX(NEW.configuration_id)),256), NULL))//

CREATE TRIGGER evaluation_configuration_parses_active_delete AFTER DELETE ON evaluation_configuration_parses
FOR EACH ROW CALL agent_insight_change_claim('evaluation_configuration_parses_active',
  IF(OLD.status IN ('pending','running'),
    SHA2(CONCAT_WS(':', HEX(OLD.project_id), HEX(OLD.workspace_id), HEX(OLD.owner_id), HEX(OLD.configuration_id)),256), NULL),
  NULL)//

-- InnoDB cascades skip child DELETE triggers.
CREATE TRIGGER evaluation_configuration_parses_parent_delete AFTER DELETE ON evaluation_configurations
FOR EACH ROW CALL agent_insight_change_claim('evaluation_configuration_parses_active',
  SHA2(CONCAT_WS(':', HEX(OLD.project_id), HEX(OLD.workspace_id), HEX(OLD.owner_id), HEX(OLD.configuration_id)),256), NULL)//

INSERT INTO platform_setting_documents(project_id,owner_id,setting_key,payload_json)
  SELECT ':storage','evaluation_experiment_retry_active',SHA2(CONCAT_WS(':', HEX(project_id), HEX(workspace_id), HEX(owner_id), HEX(experiment_id)),256),'true'
  FROM evaluation_experiment_retries WHERE state IN ('queued','running')//

DROP TRIGGER evaluation_experiment_retry_active_insert//

CREATE TRIGGER evaluation_experiment_retry_active_insert AFTER INSERT ON evaluation_experiment_retries
FOR EACH ROW CALL agent_insight_change_claim('evaluation_experiment_retry_active',
  NULL,
  IF(NEW.state IN ('queued','running'),
    SHA2(CONCAT_WS(':', HEX(NEW.project_id), HEX(NEW.workspace_id), HEX(NEW.owner_id), HEX(NEW.experiment_id)),256), NULL))//

DROP TRIGGER evaluation_experiment_retry_active_update//

CREATE TRIGGER evaluation_experiment_retry_active_update AFTER UPDATE ON evaluation_experiment_retries
FOR EACH ROW CALL agent_insight_change_claim('evaluation_experiment_retry_active',
  IF(OLD.state IN ('queued','running'),
    SHA2(CONCAT_WS(':', HEX(OLD.project_id), HEX(OLD.workspace_id), HEX(OLD.owner_id), HEX(OLD.experiment_id)),256), NULL),
  IF(NEW.state IN ('queued','running'),
    SHA2(CONCAT_WS(':', HEX(NEW.project_id), HEX(NEW.workspace_id), HEX(NEW.owner_id), HEX(NEW.experiment_id)),256), NULL))//

CREATE TRIGGER evaluation_experiment_retry_active_delete AFTER DELETE ON evaluation_experiment_retries
FOR EACH ROW CALL agent_insight_change_claim('evaluation_experiment_retry_active',
  IF(OLD.state IN ('queued','running'),
    SHA2(CONCAT_WS(':', HEX(OLD.project_id), HEX(OLD.workspace_id), HEX(OLD.owner_id), HEX(OLD.experiment_id)),256), NULL),
  NULL)//

INSERT INTO platform_setting_documents(project_id,owner_id,setting_key,payload_json)
  SELECT ':storage','evaluation_task_jobs_serial_active',SHA2(CONCAT_WS(':', HEX(project_id), HEX(workspace_id), HEX(owner_id), HEX(serial_key)),256),'true'
  FROM evaluation_task_jobs WHERE serial_key IS NOT NULL AND state IN ('queued','running')//

DROP TRIGGER evaluation_task_jobs_serial_active_insert//

CREATE TRIGGER evaluation_task_jobs_serial_active_insert AFTER INSERT ON evaluation_task_jobs
FOR EACH ROW CALL agent_insight_change_claim('evaluation_task_jobs_serial_active',
  NULL,
  IF(NEW.serial_key IS NOT NULL AND NEW.state IN ('queued','running'),
    SHA2(CONCAT_WS(':', HEX(NEW.project_id), HEX(NEW.workspace_id), HEX(NEW.owner_id), HEX(NEW.serial_key)),256), NULL))//

DROP TRIGGER evaluation_task_jobs_serial_active_update//

CREATE TRIGGER evaluation_task_jobs_serial_active_update AFTER UPDATE ON evaluation_task_jobs
FOR EACH ROW CALL agent_insight_change_claim('evaluation_task_jobs_serial_active',
  IF(OLD.serial_key IS NOT NULL AND OLD.state IN ('queued','running'),
    SHA2(CONCAT_WS(':', HEX(OLD.project_id), HEX(OLD.workspace_id), HEX(OLD.owner_id), HEX(OLD.serial_key)),256), NULL),
  IF(NEW.serial_key IS NOT NULL AND NEW.state IN ('queued','running'),
    SHA2(CONCAT_WS(':', HEX(NEW.project_id), HEX(NEW.workspace_id), HEX(NEW.owner_id), HEX(NEW.serial_key)),256), NULL))//

CREATE TRIGGER evaluation_task_jobs_serial_active_delete AFTER DELETE ON evaluation_task_jobs
FOR EACH ROW CALL agent_insight_change_claim('evaluation_task_jobs_serial_active',
  IF(OLD.serial_key IS NOT NULL AND OLD.state IN ('queued','running'),
    SHA2(CONCAT_WS(':', HEX(OLD.project_id), HEX(OLD.workspace_id), HEX(OLD.owner_id), HEX(OLD.serial_key)),256), NULL),
  NULL)//
