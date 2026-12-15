ALTER TABLE observation_execution_annotations ADD COLUMN IF NOT EXISTS final_result TEXT;
ALTER TABLE observation_execution_annotations ADD COLUMN IF NOT EXISTS rejudge_job_id VARCHAR(160);
