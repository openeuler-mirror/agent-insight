IF EXISTS (SELECT 1 FROM diagnosis_execution_index WHERE OCTET_LENGTH(project_id)<>CHAR_LENGTH(project_id) OR OCTET_LENGTH(method_key)<>CHAR_LENGTH(method_key))
  THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Incompatible identifier in diagnosis_execution_index'; END IF;

IF EXISTS (SELECT 1 FROM diagnosis_native_heads WHERE OCTET_LENGTH(project_id)<>CHAR_LENGTH(project_id))
  THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Incompatible identifier in diagnosis_native_heads'; END IF;

IF EXISTS (SELECT 1 FROM diagnosis_native_documents WHERE OCTET_LENGTH(project_id)<>CHAR_LENGTH(project_id))
  THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Incompatible identifier in diagnosis_native_documents'; END IF;

IF EXISTS (SELECT 1 FROM diagnosis_native_operations WHERE OCTET_LENGTH(project_id)<>CHAR_LENGTH(project_id))
  THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Incompatible identifier in diagnosis_native_operations'; END IF;

IF EXISTS (SELECT 1 FROM evaluation_task_serial_guards WHERE OCTET_LENGTH(project_id)<>CHAR_LENGTH(project_id) OR OCTET_LENGTH(workspace_id)<>CHAR_LENGTH(workspace_id))
  THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Incompatible identifier in evaluation_task_serial_guards'; END IF;

IF EXISTS (SELECT 1 FROM platform_agent_interactions WHERE OCTET_LENGTH(project_id)<>CHAR_LENGTH(project_id) OR OCTET_LENGTH(workspace_id)<>CHAR_LENGTH(workspace_id))
  THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Incompatible identifier in platform_agent_interactions'; END IF;

IF EXISTS (SELECT 1 FROM evaluation_trajectory_operations WHERE OCTET_LENGTH(operation_key)<>CHAR_LENGTH(operation_key))
  THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Incompatible identifier in evaluation_trajectory_operations'; END IF;

IF EXISTS (SELECT 1 FROM workbench_quality_operations WHERE OCTET_LENGTH(operation_key)<>CHAR_LENGTH(operation_key))
  THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Incompatible identifier in workbench_quality_operations'; END IF;

IF EXISTS (SELECT 1 FROM evaluation_experiment_score_adjustments WHERE CHAR_LENGTH(result_id)>348)
  THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Incompatible identifier in evaluation_experiment_score_adjustments'; END IF;

IF EXISTS (SELECT 1 FROM observation_ras_events WHERE OCTET_LENGTH(CONVERT(task_id USING utf16))>1024 OR OCTET_LENGTH(CONVERT(delivery_id USING utf16))>1024)
  THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Incompatible identifier in observation_ras_events'; END IF;

ALTER TABLE diagnosis_execution_index
  MODIFY project_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_nopad_bin NOT NULL,
  MODIFY method_key VARCHAR(200) CHARACTER SET ascii COLLATE ascii_nopad_bin NOT NULL,
  DROP INDEX project_id,
  DROP PRIMARY KEY,
  DROP COLUMN internal_row_id,
  ADD PRIMARY KEY (project_id, workspace_id, owner_id, method_key, execution_id);

ALTER TABLE diagnosis_native_heads
  MODIFY project_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_nopad_bin NOT NULL,
  DROP INDEX project_id,
  DROP PRIMARY KEY,
  DROP COLUMN internal_row_id,
  ADD PRIMARY KEY (project_id, workspace_id, owner_id, kind, subject_id);

ALTER TABLE diagnosis_native_documents
  MODIFY project_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_nopad_bin NOT NULL,
  DROP INDEX project_id,
  DROP PRIMARY KEY,
  DROP COLUMN internal_row_id,
  ADD PRIMARY KEY (project_id, workspace_id, owner_id, kind, record_id);

ALTER TABLE diagnosis_native_operations
  MODIFY project_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_nopad_bin NOT NULL,
  DROP INDEX project_id,
  DROP PRIMARY KEY,
  DROP COLUMN internal_row_id,
  ADD PRIMARY KEY (project_id, workspace_id, owner_id, kind, operation_key);

ALTER TABLE evaluation_task_serial_guards
  MODIFY project_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_nopad_bin NOT NULL,
  MODIFY workspace_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_nopad_bin NOT NULL,
  DROP INDEX project_id,
  DROP PRIMARY KEY,
  DROP COLUMN internal_row_id,
  ADD PRIMARY KEY (project_id, workspace_id, owner_id, serial_key);

ALTER TABLE platform_agent_interactions
  MODIFY project_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_nopad_bin NOT NULL,
  MODIFY workspace_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_nopad_bin NOT NULL,
  DROP INDEX project_id,
  DROP PRIMARY KEY,
  DROP COLUMN internal_row_id,
  ADD PRIMARY KEY (project_id, workspace_id, owner_id, scope_kind, scope_id, request_id);

ALTER TABLE evaluation_trajectory_operations
  MODIFY operation_key VARCHAR(300) CHARACTER SET ascii COLLATE ascii_nopad_bin NOT NULL,
  DROP INDEX project_id,
  DROP PRIMARY KEY,
  DROP COLUMN internal_row_id,
  ADD PRIMARY KEY (project_id, workspace_id, owner_id, run_kind, operation_key);

ALTER TABLE workbench_quality_operations
  MODIFY operation_key VARCHAR(256) CHARACTER SET ascii COLLATE ascii_nopad_bin NOT NULL,
  DROP INDEX project_id,
  DROP PRIMARY KEY,
  DROP COLUMN internal_row_id,
  ADD PRIMARY KEY (project_id, workspace_id, owner_id, operation_kind, operation_key);

ALTER TABLE evaluation_experiment_score_adjustments
  MODIFY result_id VARCHAR(348) NOT NULL,
  DROP INDEX project_id,
  DROP PRIMARY KEY,
  DROP COLUMN internal_row_id,
  ADD PRIMARY KEY (project_id, workspace_id, owner_id, experiment_id, result_id);

ALTER TABLE observation_ras_events
  ADD COLUMN task_utf16 VARBINARY(1024),
  ADD COLUMN delivery_utf16 VARBINARY(1024);

UPDATE observation_ras_events
  SET task_utf16=CAST(CONVERT(task_id USING utf16) AS BINARY),
      delivery_utf16=CAST(CONVERT(delivery_id USING utf16) AS BINARY);

ALTER TABLE observation_ras_events
  DROP INDEX project_id,
  DROP PRIMARY KEY,
  DROP COLUMN internal_row_id,
  DROP COLUMN task_id,
  DROP COLUMN delivery_id,
  CHANGE task_utf16 task_id VARBINARY(1024) NOT NULL AFTER principal_id,
  CHANGE delivery_utf16 delivery_id VARBINARY(1024) NOT NULL AFTER task_id,
  ADD PRIMARY KEY (project_id, workspace_id, task_id, delivery_id);

ALTER TABLE diagnosis_native_jobs
  DROP INDEX diagnosis_active_execution_members,
  DROP COLUMN diagnosis_method_key,
  DROP COLUMN diagnosis_execution_id,
  ADD INDEX diagnosis_owner_history (project_id, workspace_id, owner_id, kind, created_at, job_id);
