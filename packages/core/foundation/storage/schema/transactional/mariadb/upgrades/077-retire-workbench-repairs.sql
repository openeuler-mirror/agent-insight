-- Shield split surrogate escapes in old issue text while JSON_SET reads the snapshot.
UPDATE workbench_quality_records
SET status = 'optimization_cancelled',
    state_json = REPLACE(JSON_SET(
      REPLACE(state_json, CONCAT(CHAR(92), 'u'), CONCAT(CHAR(92), 'u005cu')),
      '$.status', 'optimization_cancelled',
      '$.cancellationReason', 'WORKBENCH_REPAIR_RETIRED',
      '$.updatedAt', CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')
    ), CONCAT(CHAR(92), 'u005cu'), CONCAT(CHAR(92), 'u')),
    updated_at = UTC_TIMESTAMP(3),
    lease_token = NULL,
    lease_until = NULL
WHERE record_kind = 'repair' AND status IN ('queued', 'running');
