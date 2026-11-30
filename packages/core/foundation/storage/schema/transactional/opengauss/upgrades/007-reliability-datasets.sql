DO $$
BEGIN
  LOCK TABLE evaluation_dataset_revisions IN ACCESS EXCLUSIVE MODE;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'evaluation_dataset_revisions'::regclass
      AND conname = 'evaluation_dataset_revisions_dataset_kind_v2_check'
  ) THEN
    ALTER TABLE evaluation_dataset_revisions
      DROP CONSTRAINT IF EXISTS evaluation_dataset_revisions_dataset_kind_check,
      ADD CONSTRAINT evaluation_dataset_revisions_dataset_kind_v2_check
        CHECK (dataset_kind IN ('ideal_output', 'trajectory', 'reliability'));
  END IF;
END;
$$;
