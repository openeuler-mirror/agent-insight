CREATE TABLE IF NOT EXISTS observation_spans (
  project_id String,
  trace_id FixedString(32),
  span_id FixedString(16),
  receipt_id String,
  sequence_id UInt64,
  span_json String
)
ENGINE = ReplacingMergeTree(sequence_id)
ORDER BY (project_id, trace_id, span_id, receipt_id)
