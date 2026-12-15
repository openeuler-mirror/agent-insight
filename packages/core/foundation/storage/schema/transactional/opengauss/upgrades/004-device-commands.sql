CREATE TABLE IF NOT EXISTS device_command_deliveries (
  project_id varchar(128) NOT NULL,
  client_id varchar(128) NOT NULL,
  message_id varchar(128) NOT NULL,
  request_key varchar(128) NOT NULL,
  fingerprint char(64) NOT NULL,
  envelope text NOT NULL,
  state varchar(16) NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'received', 'processed', 'failed')),
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  result text,
  queued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_until timestamptz,
  PRIMARY KEY (project_id, client_id, message_id),
  UNIQUE (project_id, client_id, request_key),
  CHECK ((state IN ('processed', 'failed')) = (result IS NOT NULL)),
  CHECK (state = 'queued' OR lease_until IS NULL)
);
CREATE INDEX IF NOT EXISTS device_command_deliveries_claim
  ON device_command_deliveries (project_id, client_id, state, queued_at, message_id);
