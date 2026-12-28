-- Keep nested snapshots as JSON. openGauss Lite does not support jsonb concatenation.
-- Hide and restore Unicode escapes so PostgreSQL can retain a NUL or a split
-- surrogate in a saved issue without decoding it into a database string.
UPDATE workbench_quality_records
SET status = 'optimization_cancelled',
    state_json = (SELECT replace(json_object_agg(k, v)::text, E'\\u005cu', E'\\u') FROM (
      SELECT key AS k, value AS v FROM json_each(replace(state_json, E'\\u', E'\\u005cu')::json)
      WHERE key NOT IN ('status', 'cancellationReason', 'updatedAt')
      UNION ALL SELECT 'status', '"optimization_cancelled"'::json
      UNION ALL SELECT 'cancellationReason', '"WORKBENCH_REPAIR_RETIRED"'::json
      UNION ALL SELECT 'updatedAt', to_json(to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
    ) properties),
    updated_at = date_trunc('milliseconds', CURRENT_TIMESTAMP),
    lease_token = NULL,
    lease_until = NULL
WHERE record_kind = 'repair' AND status IN ('queued', 'running');
