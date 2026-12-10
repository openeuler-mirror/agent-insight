DELIMITER //

ALTER TABLE platform_local_accounts
  DROP INDEX platform_local_accounts_single_admin,
  DROP COLUMN active_unique,
  ADD INDEX platform_local_accounts_single_admin (project_id)//

CREATE TRIGGER platform_local_accounts_single_admin_insert BEFORE INSERT ON platform_local_accounts
FOR EACH ROW
BEGIN
  DECLARE occupied INT;
  IF NEW.is_admin<>0 THEN
    SELECT 1 INTO occupied FROM agent_insight_schema_migrations ORDER BY version DESC LIMIT 1 FOR UPDATE;
    SELECT EXISTS (SELECT 1 FROM platform_local_accounts
      WHERE project_id=NEW.project_id AND is_admin<>0
        AND NOT (project_id=NEW.project_id AND username=NEW.username) LOCK IN SHARE MODE) INTO occupied;
    IF occupied THEN
      SIGNAL SQLSTATE '23000' SET MYSQL_ERRNO=1062, MESSAGE_TEXT='Duplicate entry for key ''platform_local_accounts_single_admin''';
    END IF;
  END IF;
END//

CREATE TRIGGER platform_local_accounts_single_admin_update BEFORE UPDATE ON platform_local_accounts
FOR EACH ROW
BEGIN
  DECLARE occupied INT;
  IF NEW.is_admin<>0 AND NOT (OLD.is_admin<>0 AND OLD.project_id<=>NEW.project_id) THEN
    SELECT 1 INTO occupied FROM agent_insight_schema_migrations ORDER BY version DESC LIMIT 1 FOR UPDATE;
    SELECT EXISTS (SELECT 1 FROM platform_local_accounts
      WHERE project_id=NEW.project_id AND is_admin<>0
        AND NOT (project_id=OLD.project_id AND username=OLD.username) LOCK IN SHARE MODE) INTO occupied;
    IF occupied THEN
      SIGNAL SQLSTATE '23000' SET MYSQL_ERRNO=1062, MESSAGE_TEXT='Duplicate entry for key ''platform_local_accounts_single_admin''';
    END IF;
  END IF;
END//

ALTER TABLE evaluation_configuration_parses
  DROP INDEX evaluation_configuration_parses_active,
  DROP COLUMN active_unique,
  ADD INDEX evaluation_configuration_parses_active (project_id, workspace_id, owner_id, configuration_id)//

CREATE TRIGGER evaluation_configuration_parses_active_insert BEFORE INSERT ON evaluation_configuration_parses
FOR EACH ROW
BEGIN
  DECLARE occupied INT;
  IF NEW.status IN ('pending','running') THEN
    SELECT 1 INTO occupied FROM evaluation_configurations
      WHERE project_id=NEW.project_id AND workspace_id=NEW.workspace_id AND owner_id=NEW.owner_id AND configuration_id=NEW.configuration_id FOR UPDATE;
    SELECT EXISTS (SELECT 1 FROM evaluation_configuration_parses
      WHERE project_id=NEW.project_id AND workspace_id=NEW.workspace_id AND owner_id=NEW.owner_id AND configuration_id=NEW.configuration_id AND status IN ('pending','running')
        AND NOT (project_id=NEW.project_id AND workspace_id=NEW.workspace_id AND owner_id=NEW.owner_id AND operation_key=NEW.operation_key) LOCK IN SHARE MODE) INTO occupied;
    IF occupied THEN
      SIGNAL SQLSTATE '23000' SET MYSQL_ERRNO=1062, MESSAGE_TEXT='Duplicate entry for key ''evaluation_configuration_parses_active''';
    END IF;
  END IF;
END//

CREATE TRIGGER evaluation_configuration_parses_active_update BEFORE UPDATE ON evaluation_configuration_parses
FOR EACH ROW
BEGIN
  DECLARE occupied INT;
  IF NEW.status IN ('pending','running') AND NOT (OLD.status IN ('pending','running') AND OLD.project_id<=>NEW.project_id AND OLD.workspace_id<=>NEW.workspace_id AND OLD.owner_id<=>NEW.owner_id AND OLD.configuration_id<=>NEW.configuration_id) THEN
    SELECT 1 INTO occupied FROM evaluation_configurations
      WHERE project_id=NEW.project_id AND workspace_id=NEW.workspace_id AND owner_id=NEW.owner_id AND configuration_id=NEW.configuration_id FOR UPDATE;
    SELECT EXISTS (SELECT 1 FROM evaluation_configuration_parses
      WHERE project_id=NEW.project_id AND workspace_id=NEW.workspace_id AND owner_id=NEW.owner_id AND configuration_id=NEW.configuration_id AND status IN ('pending','running')
        AND NOT (project_id=OLD.project_id AND workspace_id=OLD.workspace_id AND owner_id=OLD.owner_id AND operation_key=OLD.operation_key) LOCK IN SHARE MODE) INTO occupied;
    IF occupied THEN
      SIGNAL SQLSTATE '23000' SET MYSQL_ERRNO=1062, MESSAGE_TEXT='Duplicate entry for key ''evaluation_configuration_parses_active''';
    END IF;
  END IF;
END//

ALTER TABLE evaluation_experiment_retries
  DROP INDEX evaluation_experiment_retry_active,
  DROP COLUMN active_unique,
  ADD INDEX evaluation_experiment_retry_active (project_id, workspace_id, owner_id, experiment_id)//

CREATE TRIGGER evaluation_experiment_retry_active_insert BEFORE INSERT ON evaluation_experiment_retries
FOR EACH ROW
BEGIN
  DECLARE occupied INT;
  IF NEW.state IN ('queued','running') THEN
    SELECT 1 INTO occupied FROM evaluation_experiments
      WHERE project_id=NEW.project_id AND workspace_id=NEW.workspace_id AND owner_id=NEW.owner_id AND experiment_id=NEW.experiment_id FOR UPDATE;
    SELECT EXISTS (SELECT 1 FROM evaluation_experiment_retries
      WHERE project_id=NEW.project_id AND workspace_id=NEW.workspace_id AND owner_id=NEW.owner_id AND experiment_id=NEW.experiment_id AND state IN ('queued','running')
        AND NOT (project_id=NEW.project_id AND workspace_id=NEW.workspace_id AND owner_id=NEW.owner_id AND operation_key=NEW.operation_key) LOCK IN SHARE MODE) INTO occupied;
    IF occupied THEN
      SIGNAL SQLSTATE '23000' SET MYSQL_ERRNO=1062, MESSAGE_TEXT='Duplicate entry for key ''evaluation_experiment_retry_active''';
    END IF;
  END IF;
END//

CREATE TRIGGER evaluation_experiment_retry_active_update BEFORE UPDATE ON evaluation_experiment_retries
FOR EACH ROW
BEGIN
  DECLARE occupied INT;
  IF NEW.state IN ('queued','running') AND NOT (OLD.state IN ('queued','running') AND OLD.project_id<=>NEW.project_id AND OLD.workspace_id<=>NEW.workspace_id AND OLD.owner_id<=>NEW.owner_id AND OLD.experiment_id<=>NEW.experiment_id) THEN
    SELECT 1 INTO occupied FROM evaluation_experiments
      WHERE project_id=NEW.project_id AND workspace_id=NEW.workspace_id AND owner_id=NEW.owner_id AND experiment_id=NEW.experiment_id FOR UPDATE;
    SELECT EXISTS (SELECT 1 FROM evaluation_experiment_retries
      WHERE project_id=NEW.project_id AND workspace_id=NEW.workspace_id AND owner_id=NEW.owner_id AND experiment_id=NEW.experiment_id AND state IN ('queued','running')
        AND NOT (project_id=OLD.project_id AND workspace_id=OLD.workspace_id AND owner_id=OLD.owner_id AND operation_key=OLD.operation_key) LOCK IN SHARE MODE) INTO occupied;
    IF occupied THEN
      SIGNAL SQLSTATE '23000' SET MYSQL_ERRNO=1062, MESSAGE_TEXT='Duplicate entry for key ''evaluation_experiment_retry_active''';
    END IF;
  END IF;
END//

ALTER TABLE evaluation_task_jobs
  DROP INDEX evaluation_task_jobs_serial_active,
  DROP COLUMN active_unique,
  ADD INDEX evaluation_task_jobs_serial_active (project_id, workspace_id, owner_id, serial_key(100))//

CREATE TRIGGER evaluation_task_jobs_serial_active_insert BEFORE INSERT ON evaluation_task_jobs
FOR EACH ROW
BEGIN
  DECLARE occupied INT;
  IF NEW.serial_key IS NOT NULL AND NEW.state IN ('queued','running') THEN
    INSERT INTO evaluation_task_serial_guards (project_id, workspace_id, owner_id, serial_key)
      VALUES (NEW.project_id, NEW.workspace_id, NEW.owner_id, NEW.serial_key) ON DUPLICATE KEY UPDATE serial_key=VALUES(serial_key);
    SELECT EXISTS (SELECT 1 FROM evaluation_task_jobs
      WHERE project_id=NEW.project_id AND workspace_id=NEW.workspace_id AND owner_id=NEW.owner_id AND serial_key=NEW.serial_key AND serial_key IS NOT NULL AND state IN ('queued','running')
        AND NOT (project_id=NEW.project_id AND workspace_id=NEW.workspace_id AND owner_id=NEW.owner_id AND job_id=NEW.job_id) LOCK IN SHARE MODE) INTO occupied;
    IF occupied THEN
      SIGNAL SQLSTATE '23000' SET MYSQL_ERRNO=1062, MESSAGE_TEXT='Duplicate entry for key ''evaluation_task_jobs_serial_active''';
    END IF;
  END IF;
END//

CREATE TRIGGER evaluation_task_jobs_serial_active_update BEFORE UPDATE ON evaluation_task_jobs
FOR EACH ROW
BEGIN
  DECLARE occupied INT;
  IF NEW.serial_key IS NOT NULL AND NEW.state IN ('queued','running') AND NOT (OLD.serial_key IS NOT NULL AND OLD.state IN ('queued','running') AND OLD.project_id<=>NEW.project_id AND OLD.workspace_id<=>NEW.workspace_id AND OLD.owner_id<=>NEW.owner_id AND OLD.serial_key<=>NEW.serial_key) THEN
    INSERT INTO evaluation_task_serial_guards (project_id, workspace_id, owner_id, serial_key)
      VALUES (NEW.project_id, NEW.workspace_id, NEW.owner_id, NEW.serial_key) ON DUPLICATE KEY UPDATE serial_key=VALUES(serial_key);
    SELECT EXISTS (SELECT 1 FROM evaluation_task_jobs
      WHERE project_id=NEW.project_id AND workspace_id=NEW.workspace_id AND owner_id=NEW.owner_id AND serial_key=NEW.serial_key AND serial_key IS NOT NULL AND state IN ('queued','running')
        AND NOT (project_id=OLD.project_id AND workspace_id=OLD.workspace_id AND owner_id=OLD.owner_id AND job_id=OLD.job_id) LOCK IN SHARE MODE) INTO occupied;
    IF occupied THEN
      SIGNAL SQLSTATE '23000' SET MYSQL_ERRNO=1062, MESSAGE_TEXT='Duplicate entry for key ''evaluation_task_jobs_serial_active''';
    END IF;
  END IF;
END//
