CREATE TABLE IF NOT EXISTS platform_usage_events (
  project_id varchar(128) NOT NULL,
  principal_id varchar(256) NOT NULL,
  event_id varchar(64) NOT NULL,
  feature_key varchar(64) NOT NULL,
  event_key varchar(64) NOT NULL,
  occurred_at timestamptz NOT NULL,
  PRIMARY KEY (project_id, principal_id, event_id)
);

CREATE INDEX IF NOT EXISTS platform_usage_events_time ON platform_usage_events (project_id, occurred_at);
