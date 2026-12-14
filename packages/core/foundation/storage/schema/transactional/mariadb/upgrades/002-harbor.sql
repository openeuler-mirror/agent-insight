ALTER TABLE benchmark_native_devices
  ADD COLUMN harbor_jobs BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN harbor_preparation BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE benchmark_native_cases
  ADD COLUMN harbor_resume_at DATETIME(6),
  ADD INDEX benchmark_native_harbor_recovery (project_id, harbor_resume_at);

UPDATE benchmark_native_cases
SET harbor_resume_at = TIMESTAMPADD(MICROSECOND,
  CAST(JSON_VALUE(record_json, '$.executionDeadline') AS SIGNED) * 1000, '1970-01-01 00:00:00')
WHERE JSON_TYPE(JSON_EXTRACT(record_json, '$.harborJob')) = 'OBJECT'
  AND JSON_VALUE(record_json, '$.harborJob.finish') IS NULL
  AND JSON_VALUE(record_json, '$.executionDeadline') IS NOT NULL;

CREATE TABLE benchmark_harbor_imports (
  project_id VARCHAR(256) NOT NULL,
  dataset_id VARCHAR(128) NOT NULL,
  source_digest VARCHAR(64) NOT NULL,
  available_at DATETIME(6) NOT NULL,
  ticket VARCHAR(36),
  attempts INTEGER NOT NULL DEFAULT 0,
  manifest_json LONGTEXT,
  PRIMARY KEY (project_id, dataset_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;
