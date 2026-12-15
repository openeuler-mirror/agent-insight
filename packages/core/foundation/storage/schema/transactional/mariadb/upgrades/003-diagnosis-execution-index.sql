CREATE TABLE diagnosis_execution_index_heads (
  project_id VARCHAR(128) NOT NULL,
  workspace_id VARCHAR(128) NOT NULL,
  owner_id VARCHAR(256) NOT NULL,
  revision BIGINT NOT NULL DEFAULT 0,
  published_revision BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, workspace_id, owner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

CREATE TABLE diagnosis_execution_index (
  project_id VARCHAR(128) NOT NULL,
  workspace_id VARCHAR(128) NOT NULL,
  owner_id VARCHAR(256) NOT NULL,
  method_key VARCHAR(200) NOT NULL,
  execution_id VARCHAR(256) NOT NULL,
  revision BIGINT NOT NULL,
  present INTEGER NOT NULL,
  internal_row_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  UNIQUE (project_id, workspace_id, owner_id, method_key, execution_id),
  INDEX diagnosis_execution_index_changes (project_id, workspace_id, owner_id, revision)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;

ALTER TABLE diagnosis_native_jobs
  ADD COLUMN diagnosis_method_key LONGTEXT GENERATED ALWAYS AS
    (JSON_VALUE(input_json, '$.binding.descriptor.ref.key')) VIRTUAL,
  ADD COLUMN diagnosis_execution_id LONGTEXT GENERATED ALWAYS AS
    (COALESCE(JSON_VALUE(input_json, '$.submission.executionId'), JSON_VALUE(input_json, '$.diagnosis.executionId'),
      JSON_VALUE(input_json, '$.submission.evidence[0].traceId'), JSON_VALUE(input_json, '$.diagnosis.evidence[0].traceId'))) VIRTUAL,
  ADD INDEX diagnosis_active_execution_members
    (project_id, workspace_id, owner_id, diagnosis_method_key(64), diagnosis_execution_id(128), kind, status);

INSERT INTO diagnosis_execution_index (project_id, workspace_id, owner_id, method_key, execution_id, revision, present)
SELECT project_id, workspace_id, owner_id, method_key, execution_id,
  ROW_NUMBER() OVER (PARTITION BY project_id, workspace_id, owner_id ORDER BY method_key, execution_id), 1
FROM (
  SELECT DISTINCT project_id, workspace_id, owner_id, diagnosis_method_key AS method_key, diagnosis_execution_id AS execution_id
  FROM diagnosis_native_jobs
  WHERE kind='diagnosis' AND status IN ('pending','running','done')
    AND diagnosis_method_key IS NOT NULL AND diagnosis_execution_id IS NOT NULL
) AS members;

INSERT INTO diagnosis_execution_index_heads (project_id, workspace_id, owner_id, revision, published_revision)
SELECT project_id, workspace_id, owner_id, MAX(revision), 0
FROM diagnosis_execution_index GROUP BY project_id, workspace_id, owner_id;
