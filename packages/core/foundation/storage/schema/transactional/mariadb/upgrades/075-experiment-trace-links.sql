ALTER TABLE evaluation_experiments ADD COLUMN trace_links_json LONGTEXT;
ALTER TABLE evaluation_experiments ADD COLUMN trace_link_due_ms BIGINT;
CREATE INDEX evaluation_experiment_trace_due ON evaluation_experiments (project_id, workspace_id, trace_link_due_ms);
UPDATE evaluation_experiments SET trace_link_due_ms=0
  WHERE deleted_at IS NULL AND state IN ('running','completed','failed')
    AND view_plan_json LIKE '%"openjiuwen"%' AND results_json LIKE '%"sourceTrial"%';
