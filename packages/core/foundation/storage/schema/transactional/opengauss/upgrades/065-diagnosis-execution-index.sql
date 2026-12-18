CREATE TABLE IF NOT EXISTS diagnosis_execution_index_heads (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  revision bigint NOT NULL DEFAULT 0,
  published_revision bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, workspace_id, owner_id)
);
CREATE TABLE IF NOT EXISTS diagnosis_execution_index (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  method_key varchar(200) NOT NULL,
  execution_id varchar(256) NOT NULL,
  revision bigint NOT NULL,
  present integer NOT NULL,
  PRIMARY KEY (project_id, workspace_id, owner_id, method_key, execution_id)
);
CREATE INDEX IF NOT EXISTS diagnosis_execution_index_changes
  ON diagnosis_execution_index(project_id, workspace_id, owner_id, revision);
WITH members AS (
  SELECT DISTINCT project_id,workspace_id,owner_id,input_json::json->'binding'->'descriptor'->'ref'->>'key' AS method_key,COALESCE(input_json::json->'submission'->>'executionId',input_json::json->'diagnosis'->>'executionId',input_json::json->'submission'->'evidence'->0->>'traceId',input_json::json->'diagnosis'->'evidence'->0->>'traceId') AS execution_id
  FROM diagnosis_native_jobs WHERE kind='diagnosis' AND status IN ('pending','running','done')
    AND input_json::json->'binding'->'descriptor'->'ref'->>'key' IS NOT NULL AND COALESCE(input_json::json->'submission'->>'executionId',input_json::json->'diagnosis'->>'executionId',input_json::json->'submission'->'evidence'->0->>'traceId',input_json::json->'diagnosis'->'evidence'->0->>'traceId') IS NOT NULL
)
INSERT INTO diagnosis_execution_index(project_id,workspace_id,owner_id,method_key,execution_id,revision,present)
SELECT project_id,workspace_id,owner_id,method_key,execution_id,
  ROW_NUMBER() OVER (PARTITION BY project_id,workspace_id,owner_id ORDER BY method_key,execution_id),1 FROM members;
INSERT INTO diagnosis_execution_index_heads(project_id,workspace_id,owner_id,revision,published_revision)
SELECT project_id,workspace_id,owner_id,MAX(revision),0 FROM diagnosis_execution_index GROUP BY project_id,workspace_id,owner_id;

CREATE INDEX IF NOT EXISTS diagnosis_active_execution_members ON diagnosis_native_jobs
  (project_id,workspace_id,owner_id,(input_json::json->'binding'->'descriptor'->'ref'->>'key'),(COALESCE(input_json::json->'submission'->>'executionId',input_json::json->'diagnosis'->>'executionId',input_json::json->'submission'->'evidence'->0->>'traceId',input_json::json->'diagnosis'->'evidence'->0->>'traceId'))) WHERE kind='diagnosis' AND status IN ('pending','running','done');
