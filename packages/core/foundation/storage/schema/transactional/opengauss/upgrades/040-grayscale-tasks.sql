CREATE TABLE IF NOT EXISTS evaluation_grayscale_tasks (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  task_id varchar(96) NOT NULL,
  operation_key varchar(128) NOT NULL,
  request_digest varchar(64) NOT NULL,
  definition_json text NOT NULL,
  task_name varchar(120) NOT NULL,
  task_description varchar(1000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(project_id,workspace_id,owner_id,task_id),
  UNIQUE(project_id,workspace_id,owner_id,operation_key)
);
CREATE TABLE IF NOT EXISTS evaluation_task_serial_guards (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  serial_key varchar(400) NOT NULL,
  PRIMARY KEY(project_id,workspace_id,owner_id,serial_key)
);
CREATE TABLE IF NOT EXISTS evaluation_task_cancel_operations (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  job_kind varchar(40) NOT NULL,
  operation_key varchar(128) NOT NULL,
  scope_key varchar(320) NOT NULL,
  job_id varchar(96) NOT NULL,
  PRIMARY KEY(project_id,workspace_id,owner_id,job_kind,operation_key)
);
