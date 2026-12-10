CREATE TABLE IF NOT EXISTS observation_execution_filter_sets (
  project_id String,
  workspace_id String,
  owner_id String,
  set_key String,
  member_id String,
  revision UInt64,
  present UInt8
) ENGINE = MergeTree ORDER BY (project_id, workspace_id, owner_id, set_key, member_id, revision);
