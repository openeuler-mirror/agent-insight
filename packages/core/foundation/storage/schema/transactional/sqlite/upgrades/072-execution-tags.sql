CREATE TABLE observation_trace_tag_bindings_v68 (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  trace_id varchar(32) NOT NULL,
  span_id varchar(16) NOT NULL DEFAULT '',
  tag_id varchar(36) NOT NULL,
  PRIMARY KEY (project_id, workspace_id, principal_id, trace_id, span_id, tag_id),
  FOREIGN KEY (project_id, workspace_id, principal_id, trace_id)
    REFERENCES observation_trace_tag_targets (project_id, workspace_id, principal_id, trace_id) ON DELETE CASCADE,
  FOREIGN KEY (project_id, workspace_id, principal_id, tag_id)
    REFERENCES observation_trace_tags (project_id, workspace_id, principal_id, id) ON DELETE CASCADE
);

INSERT INTO observation_trace_tag_bindings_v68 (project_id,workspace_id,principal_id,trace_id,tag_id)
  SELECT project_id,workspace_id,principal_id,trace_id,tag_id FROM observation_trace_tag_bindings;
DROP TABLE observation_trace_tag_bindings;
ALTER TABLE observation_trace_tag_bindings_v68 RENAME TO observation_trace_tag_bindings;
CREATE INDEX observation_trace_tag_binding_catalog_idx
  ON observation_trace_tag_bindings (project_id, workspace_id, principal_id, tag_id);
