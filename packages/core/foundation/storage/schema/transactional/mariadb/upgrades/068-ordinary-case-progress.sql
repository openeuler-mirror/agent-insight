ALTER TABLE evaluation_experiments ADD COLUMN case_progress_json LONGTEXT;
ALTER TABLE evaluation_experiment_retries ADD COLUMN case_progress_json LONGTEXT;
