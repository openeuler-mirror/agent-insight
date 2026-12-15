CREATE TABLE IF NOT EXISTS observation_trace_visibility_projects (
  project_id VARCHAR(128) PRIMARY KEY,
  generation VARCHAR(36) NOT NULL,
  epoch BIGINT NOT NULL,
  ready BOOLEAN NOT NULL
);

CREATE TABLE IF NOT EXISTS observation_trace_visibility_pending (
  project_id VARCHAR(128) NOT NULL,
  trace_id VARCHAR(32) NOT NULL,
  epoch BIGINT NOT NULL,
  PRIMARY KEY (project_id, trace_id),
  FOREIGN KEY (project_id) REFERENCES observation_trace_visibility_projects (project_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS observation_trace_visibility_pending_epoch
  ON observation_trace_visibility_pending (project_id, epoch, trace_id);
