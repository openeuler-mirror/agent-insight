DO $$
DECLARE
  previous_constraint text;
BEGIN
  SELECT c.conname INTO STRICT previous_constraint
  FROM pg_constraint c
  JOIN pg_attribute state_column ON state_column.attrelid = c.conrelid AND state_column.attname = 'state'
  JOIN pg_attribute results_column ON results_column.attrelid = c.conrelid AND results_column.attname = 'results_json'
  WHERE c.conrelid = 'evaluation_experiments'::regclass
    AND c.contype = 'c' AND array_length(c.conkey, 1) = 2
    AND state_column.attnum = ANY(c.conkey) AND results_column.attnum = ANY(c.conkey);

  EXECUTE format('ALTER TABLE evaluation_experiments DROP CONSTRAINT %I', previous_constraint);
  ALTER TABLE evaluation_experiments ADD CONSTRAINT evaluation_experiments_results_state_check CHECK (
    (state NOT IN ('completed', 'failed') OR results_json IS NOT NULL)
    AND (state NOT IN ('draft', 'queued') OR results_json IS NULL)
  );
END;
$$;
