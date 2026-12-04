CREATE TABLE IF NOT EXISTS observation_trace_visibility_checkpoints (
  project_id String,
  generation String,
  epoch UInt64,
  ready UInt8,
  revision UInt64 MATERIALIZED epoch * 2 + ready
)
ENGINE = ReplacingMergeTree(revision)
ORDER BY (project_id, generation);
