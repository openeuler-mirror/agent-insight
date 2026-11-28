import type { LoggingPolicy } from '../../../../packages/core/foundation/common/logging/rotation';
import type { LogLevel } from '../../../../packages/core/foundation/common/logging/logger';

export function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(name + ' is required');
  return value;
}

export function positiveInt(name: string, fallback: number, min = 1, max = Number.MAX_SAFE_INTEGER): number {
  const raw = process.env[name];
  const result = raw === undefined ? fallback : Number(raw);
  if (!Number.isSafeInteger(result) || result < min || result > max) throw new Error('Invalid ' + name);
  return result;
}

export function databaseConfig() {
  const clickhouseDatabase = process.env.OBS_CLICKHOUSE_DATABASE ?? 'default';
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(clickhouseDatabase)) throw new Error('Invalid OBS_CLICKHOUSE_DATABASE');
  const user = process.env.OBS_CLICKHOUSE_USER;
  const password = process.env.OBS_CLICKHOUSE_PASSWORD;
  if (password && !user) throw new Error('OBS_CLICKHOUSE_USER is required');
  return { databaseUrl: required('OBS_DATABASE_URL'), clickhouseUrl: required('OBS_CLICKHOUSE_URL'),
    clickhouseDatabase, clickhouseCredentials: user ? { user, password: password ?? '' } : undefined };
}

export function loggingConfig(): LoggingPolicy {
  const minLevel = process.env.OBS_LOG_LEVEL ?? 'warn';
  if (!['debug', 'info', 'warn', 'error'].includes(minLevel)) throw new Error('Invalid OBS_LOG_LEVEL');
  const directory = process.env.OBS_LOG_DIRECTORY;
  return { minLevel: minLevel as LogLevel, destination: directory ? {
    kind: 'file', directory, maxFileBytes: positiveInt('OBS_LOG_MAX_FILE_BYTES', 8 * 1024 ** 2, 1024),
    maxTotalBytes: positiveInt('OBS_LOG_MAX_TOTAL_BYTES', 128 * 1024 ** 2), retentionDays: positiveInt('OBS_LOG_RETENTION_DAYS', 7),
  } : { kind: 'stdout' } };
}
