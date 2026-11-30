ALTER TABLE evaluation_datasets ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
