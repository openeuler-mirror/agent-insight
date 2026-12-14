IF EXISTS (SELECT 1 FROM platform_setting_documents WHERE project_id=':storage' AND owner_id='work-notifications')
  THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Reserved work notification namespace is already occupied'; END IF;

INSERT INTO platform_setting_documents (project_id,owner_id,setting_key,payload_json)
  SELECT ':storage','work-notifications',queue_name,CAST(revision AS CHAR) FROM agent_insight_work_versions;

DROP TABLE agent_insight_work_versions;

DROP TABLE evaluation_dataset_operation_keys;
