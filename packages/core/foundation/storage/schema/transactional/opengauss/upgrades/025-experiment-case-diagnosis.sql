ALTER TABLE diagnosis_trace_runs ADD COLUMN IF NOT EXISTS experiment_id varchar(256);
ALTER TABLE diagnosis_trace_runs ADD COLUMN IF NOT EXISTS case_id varchar(256);
CREATE INDEX IF NOT EXISTS diagnosis_trace_runs_case
  ON diagnosis_trace_runs (project_id, workspace_id, owner_id, experiment_id, case_id, created_at DESC);
