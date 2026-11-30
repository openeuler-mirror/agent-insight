export { loggingConfig } from '../../../../packages/core/foundation/common/logging/config';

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

export function storageAdapters() {
  return {
    transactional: process.env.OBS_TRANSACTIONAL_ADAPTER,
    analytical: process.env.OBS_ANALYTICAL_ADAPTER,
    artifacts: process.env.OBS_ARTIFACT_ADAPTER,
    cache: process.env.OBS_CACHE_ADAPTER,
  };
}
