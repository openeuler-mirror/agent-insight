import { groupJsonNullOperands } from './statements';

export function openGaussMigrationSql(sql: string): string {
  // openGauss 6 lacks ADD COLUMN IF NOT EXISTS. The canonical migration and its checksum stay the same.
  return groupJsonNullOperands(sql).replace(/^ALTER TABLE (\w+) ADD COLUMN IF NOT EXISTS (\w+) ([^;]+);$/gm,
    (_, table: string, column: string, definition: string) => `DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = '${table}'::regclass AND attname = '${column}' AND NOT attisdropped
  ) THEN
    ALTER TABLE ${table} ADD COLUMN ${column} ${definition};
  END IF;
END;
$$;`);
}
