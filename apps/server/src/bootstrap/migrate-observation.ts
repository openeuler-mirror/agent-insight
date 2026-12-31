import { randomUUID } from 'node:crypto';
import { ApplicationError, createErrorReporter } from '../../../../packages/core/foundation/common/errors/runtime';
import { createLogger } from '../../../../packages/core/foundation/common/logging/runtime';
import { DEFAULT_PROJECT_ID } from '../../../../packages/core/foundation/common/context/deployment-project';
import { createPlatformStorage, migratePlatformStorage } from '../../../../packages/core/foundation/storage/runtime/platform-runtime';
import { createTraceSummaryProjection } from '../../../../packages/core/observation/adapters/clickhouse-trace-summaries';
import { createTraceVisibilityProjection } from '../../../../packages/core/observation/adapters/trace-visibility-projection';
import { artifactConfig, databaseConfig, loggingConfig, storageAdapters } from './config';

async function migrate() {
  const requestId = randomUUID();
  const reporter = createErrorReporter(createLogger(loggingConfig()));
  let configuration: ReturnType<typeof databaseConfig> & ReturnType<typeof artifactConfig>;
  try {
    configuration = { ...databaseConfig(), ...artifactConfig(process.env, process.cwd()) };
  } catch (error) {
    const safeMessage = error instanceof Error && /^(Invalid [A-Z_]+|[A-Z_]+ is required|POSTGRESQL_URL and OPENGAUSS_URL conflict|Transaction database configuration conflict|External transaction database URL is required)$/.test(error.message)
      ? error.message : 'Storage migration configuration is invalid.';
    reporter.capture(new ApplicationError({ code: 'STORAGE_MIGRATION_CONFIG_INVALID', category: 'invalid-input', retryable: false, safeMessage }),
      { requestId, module: 'storage-migration', instanceId: process.env.API_INSTANCE_ID });
    process.exitCode = 1;
    return;
  }
  try {
    await migratePlatformStorage(configuration, storageAdapters());
    const storage = createPlatformStorage({ ...configuration, adapters: storageAdapters() });
    try {
      const { transactional: { runner }, analytical: { client } } = storage;
      const context = { projectId: DEFAULT_PROJECT_ID, workspaceId: DEFAULT_PROJECT_ID, principalId: 'storage-migration', requestId };
      await createTraceSummaryProjection(runner, client).backfill(context);
      await createTraceVisibilityProjection(runner, client).backfill(context);
    } finally {
      await storage.close();
    }
  } catch (error) {
    reporter.capture(new ApplicationError({ code: 'STORAGE_MIGRATION_FAILED', category: 'internal', retryable: false,
      safeMessage: 'Storage migration failed. Check the storage migration log before retrying.' }, { cause: error }),
      { requestId, module: 'storage-migration', instanceId: process.env.API_INSTANCE_ID });
    process.exitCode = 1;
  }
}

void migrate();
