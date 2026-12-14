CREATE TABLE IF NOT EXISTS observation_inference_samples (
  project_id String,
  workspace_id String,
  owner_id String,
  source_id String,
  model String,
  sampled_at UInt64,
  sample_json String
)
ENGINE = ReplacingMergeTree
ORDER BY (project_id, workspace_id, owner_id, source_id, sampled_at, model)
TTL toDateTime(sampled_at / 1000) + INTERVAL 30 DAY
