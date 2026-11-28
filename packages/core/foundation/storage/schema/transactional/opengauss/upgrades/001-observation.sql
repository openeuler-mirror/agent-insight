CREATE TABLE IF NOT EXISTS observation_batches (
  receipt_id varchar(36) PRIMARY KEY,
  sequence_id bigserial UNIQUE NOT NULL,
  project_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  source varchar(32) NOT NULL,
  receipt_key varchar(512) NOT NULL,
  content_digest char(64) NOT NULL,
  artifact_ref text NOT NULL,
  raw_bytes bigint NOT NULL CHECK (raw_bytes > 0),
  state varchar(16) NOT NULL DEFAULT 'accepted' CHECK (state IN ('accepted', 'indexed', 'failed')),
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_token varchar(36),
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  retry_after timestamptz NOT NULL DEFAULT clock_timestamp(),
  error_id varchar(36),
  UNIQUE (project_id, principal_id, source, receipt_key)
);
CREATE TABLE IF NOT EXISTS observation_trace_batches (
  project_id varchar(128) NOT NULL,
  trace_id varchar(32) NOT NULL,
  receipt_id varchar(36) NOT NULL REFERENCES observation_batches(receipt_id),
  PRIMARY KEY (project_id, trace_id, receipt_id)
);
CREATE INDEX IF NOT EXISTS observation_batches_queue ON observation_batches (project_id, state, retry_after, sequence_id);
