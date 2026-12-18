ALTER TABLE observation_trace_tag_bindings ADD COLUMN span_id varchar(16) NOT NULL DEFAULT '';
ALTER TABLE observation_trace_tag_bindings DROP CONSTRAINT observation_trace_tag_bindings_pkey;
ALTER TABLE observation_trace_tag_bindings ADD PRIMARY KEY (project_id, workspace_id, principal_id, trace_id, span_id, tag_id);
