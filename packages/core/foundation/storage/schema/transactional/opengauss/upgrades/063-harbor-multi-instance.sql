ALTER TABLE benchmark_native_cases ADD COLUMN harbor_resume_at TIMESTAMPTZ;
UPDATE benchmark_native_cases SET harbor_resume_at=to_timestamp(CAST(record_json::jsonb->>'executionDeadline' AS DOUBLE PRECISION)/1000)
  WHERE (record_json::jsonb->'harborJob') IS NOT NULL AND (record_json::jsonb->'harborJob'->>'finish') IS NULL
    AND (record_json::jsonb->>'executionDeadline') IS NOT NULL;
CREATE INDEX benchmark_native_harbor_recovery ON benchmark_native_cases (project_id, harbor_resume_at)
  WHERE harbor_resume_at IS NOT NULL;

CREATE TABLE benchmark_harbor_imports (
  project_id VARCHAR(256) NOT NULL,
  dataset_id VARCHAR(128) NOT NULL,
  source_digest VARCHAR(64) NOT NULL,
  available_at TIMESTAMPTZ NOT NULL,
  ticket VARCHAR(36),
  attempts INTEGER NOT NULL DEFAULT 0,
  manifest_json TEXT,
  PRIMARY KEY (project_id, dataset_id)
);
