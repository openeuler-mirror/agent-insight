CREATE TABLE IF NOT EXISTS foundation_fault_workers (
  project_id varchar(128) NOT NULL,
  worker_id varchar(128) NOT NULL,
  seen_at timestamptz NOT NULL,
  inventory_json text NOT NULL,
  PRIMARY KEY (project_id, worker_id)
);

CREATE TABLE IF NOT EXISTS foundation_fault_tasks (
  project_id varchar(128) NOT NULL,
  task_id varchar(36) NOT NULL,
  owner_id varchar(256) NOT NULL,
  platform varchar(128) NOT NULL,
  created_at timestamptz NOT NULL,
  next_claim_at timestamptz,
  payload_json jsonb NOT NULL,
  PRIMARY KEY (project_id, task_id)
);

CREATE INDEX IF NOT EXISTS foundation_fault_task_owner ON foundation_fault_tasks (project_id, owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS foundation_fault_task_queue ON foundation_fault_tasks (project_id, platform, next_claim_at, created_at)
  WHERE next_claim_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS foundation_fault_run_lookup ON foundation_fault_tasks USING gin ((payload_json->'runs'));
