import { randomUUID } from 'node:crypto';
import { ApplicationError, createErrorReporter } from '../../../../packages/core/foundation/common/errors/runtime';
import { createLogger } from '../../../../packages/core/foundation/common/logging/runtime';
import { migratePlatformStorage } from '../../../../packages/core/foundation/storage/platform-runtime';
import { databaseConfig, loggingConfig, storageAdapters } from './config';

async function migrate() {
  const requestId = randomUUID();
  const reporter = createErrorReporter(createLogger(loggingConfig()));
  let configuration: ReturnType<typeof databaseConfig>;
  try {
    configuration = databaseConfig();
  } catch (error) {
    const safeMessage = error instanceof Error && /^(Invalid OBS_[A-Z_]+|OBS_[A-Z_]+ is required)$/.test(error.message)
      ? error.message : 'Storage migration configuration is invalid.';
    reporter.capture(new ApplicationError({ code: 'STORAGE_MIGRATION_CONFIG_INVALID', category: 'invalid-input', retryable: false, safeMessage }),
      { requestId, module: 'storage-migration', instanceId: process.env.OBS_INSTANCE_ID });
    process.exitCode = 1;
    return;
  }
  try {
    await migratePlatformStorage(configuration, storageAdapters());
  } catch (error) {
    reporter.capture(new ApplicationError({ code: 'STORAGE_MIGRATION_FAILED', category: 'internal', retryable: false,
      safeMessage: 'Storage migration failed. Check the storage migration log before retrying.' }, { cause: error }),
      { requestId, module: 'storage-migration', instanceId: process.env.OBS_INSTANCE_ID });
    process.exitCode = 1;
  }
}

void migrate();
