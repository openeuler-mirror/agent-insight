CREATE TABLE IF NOT EXISTS observation_trace_visibility (
  project_id String,
  generation String,
  trace_id String,
  epoch UInt64,
  project_revision String,
  project_observed_ip Nullable(String),
  owners Array(Tuple(String, String, Nullable(String)))
)
ENGINE = ReplacingMergeTree(epoch)
ORDER BY (project_id, generation, trace_id);
