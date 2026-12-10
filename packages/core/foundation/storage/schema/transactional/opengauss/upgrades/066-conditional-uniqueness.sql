CREATE UNIQUE INDEX IF NOT EXISTS platform_local_accounts_single_admin
  ON platform_local_accounts (project_id) WHERE is_admin;

CREATE UNIQUE INDEX IF NOT EXISTS evaluation_configuration_parses_active
  ON evaluation_configuration_parses (project_id, workspace_id, owner_id, configuration_id)
  WHERE status IN ('pending', 'running');

CREATE UNIQUE INDEX IF NOT EXISTS evaluation_experiment_retry_active
  ON evaluation_experiment_retries (project_id, workspace_id, owner_id, experiment_id)
  WHERE state IN ('queued', 'running');

CREATE UNIQUE INDEX IF NOT EXISTS evaluation_task_jobs_serial_active
  ON evaluation_task_jobs(project_id,workspace_id,owner_id,serial_key)
  WHERE serial_key IS NOT NULL AND state IN ('queued','running');
