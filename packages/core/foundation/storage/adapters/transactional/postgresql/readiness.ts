import { Pool } from 'pg';
import type { SchemaMigration } from '../../../schema/schema-plan';
import { requireSchema } from './schema-guard';

const schemaCheck = `
  SELECT receipt_id FROM observation_batches WHERE false
  UNION ALL SELECT rejudge_job_id FROM observation_execution_annotations WHERE false
  UNION ALL SELECT dataset_id FROM evaluation_datasets WHERE false
  UNION ALL SELECT experiment_id FROM evaluation_experiments WHERE false
  UNION ALL SELECT job_id FROM evaluation_task_jobs WHERE false
  UNION ALL SELECT run_id FROM diagnosis_trace_runs WHERE false
  UNION ALL SELECT client_id FROM platform_registered_devices WHERE false
  UNION ALL SELECT token_digest FROM platform_external_identity_tokens WHERE false
  UNION ALL SELECT name FROM optimization_skills WHERE false
  UNION ALL SELECT candidate_id FROM optimization_candidates WHERE false
`;

export function createPostgresReadiness(connectionString: string, schema?: readonly SchemaMigration[]) {
  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 1_500,
    query_timeout: 1_500, statement_timeout: 1_500 });
  pool.on('error', () => {});

  return {
    async check() { if (schema) await requireSchema(pool, schema); await pool.query(schemaCheck); },
    close: () => pool.end(),
  };
}
