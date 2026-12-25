UPDATE workbench_quality_records
SET status = 'optimization_cancelled',
    state_json = json_set(state_json, '$.status', 'optimization_cancelled',
                          '$.cancellationReason', 'WORKBENCH_REPAIR_RETIRED',
                          '$.updatedAt', strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
    lease_token = NULL,
    lease_until = NULL
WHERE record_kind = 'repair' AND status IN ('queued', 'running');
