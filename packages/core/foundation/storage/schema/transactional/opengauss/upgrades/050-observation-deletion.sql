CREATE TABLE IF NOT EXISTS observation_trace_mutation_guards (
  project_id varchar(128) NOT NULL,
  trace_id varchar(32) NOT NULL,
  PRIMARY KEY (project_id, trace_id)
);
CREATE TABLE IF NOT EXISTS observation_trace_deletions (
  project_id varchar(128) NOT NULL,
  trace_id varchar(32) NOT NULL,
  span_id varchar(16) NOT NULL,
  removed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  purged_at timestamptz,
  lease_until timestamptz,
  purge_token varchar(36),
  PRIMARY KEY (project_id, trace_id, span_id)
);
CREATE INDEX IF NOT EXISTS observation_trace_deletions_pending ON observation_trace_deletions
  (project_id, removed_at) WHERE purged_at IS NULL;
