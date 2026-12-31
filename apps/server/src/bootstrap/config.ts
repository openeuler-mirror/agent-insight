import { isIPv6 } from 'node:net';
import { s3Configuration } from '../../../../packages/core/foundation/storage/adapters/artifacts/s3/config';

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

function mariaConnectionString(env: NodeJS.ProcessEnv): string | undefined {
  if (env.MARIADB_URL) return env.MARIADB_URL;

  const host = env.MARIADB_HOST;
  const database = env.MARIADB_DATABASE;
  const user = env.MARIADB_RUNTIME_USER;
  const password = env.MARIADB_RUNTIME_PASSWORD;
  if (!host && !env.MARIADB_PORT && !database && !user && !password) return undefined;
  if (!host) throw new Error('MARIADB_HOST is required');
  if (!database) throw new Error('MARIADB_DATABASE is required');
  if (!user) throw new Error('MARIADB_RUNTIME_USER is required');
  if (!password) throw new Error('MARIADB_RUNTIME_PASSWORD is required');

  const port = env.MARIADB_PORT || '3306';
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw new Error('Invalid MARIADB_PORT');
  const address = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  const ipv6 = isIPv6(address) && !address.includes('%');
  if (!ipv6 && !/^[a-zA-Z0-9_.-]+$/.test(host)) throw new Error('Invalid MARIADB_HOST');

  // The adapter decodes each URL component once. A literal "%40" in a secret must stay "%40".
  const credentials = encodeURIComponent(user) + ':' + encodeURIComponent(password);
  const server = ipv6 ? `[${address}]` : host;
  return `mariadb://${credentials}@${server}:${port}/${encodeURIComponent(database)}?sslmode=verify-full`;
}

export function databaseConfig(env: NodeJS.ProcessEnv = process.env) {
  const clickhouseDatabase = env.CLICKHOUSE_DATABASE || 'default';
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(clickhouseDatabase)) throw new Error('Invalid CLICKHOUSE_DATABASE');
  const user = env.CLICKHOUSE_USER;
  const password = env.CLICKHOUSE_PASSWORD;
  if (password && !user) throw new Error('CLICKHOUSE_USER is required');
  const clickhouseUrl = env.CLICKHOUSE_URL;
  if (!clickhouseUrl) throw new Error('CLICKHOUSE_URL is required');

  const postgres = env.POSTGRESQL_URL;
  const gauss = env.OPENGAUSS_URL;
  const maria = mariaConnectionString(env);
  const configured = env.STORAGE_TRANSACTIONAL_ADAPTER;
  if (postgres && gauss) throw new Error('POSTGRESQL_URL and OPENGAUSS_URL conflict');
  if (maria && (postgres || gauss)) throw new Error('Transaction database configuration conflict');
  if (configured && !['sqlite', 'postgresql', 'opengauss', 'mariadb'].includes(configured)) {
    throw new Error('Invalid STORAGE_TRANSACTIONAL_ADAPTER');
  }
  const external = maria || gauss || postgres;
  const adapter: 'postgresql' | 'opengauss' | 'mariadb' = maria ? 'mariadb' : gauss ? 'opengauss' : 'postgresql';
  if (configured && external && configured !== adapter) throw new Error('Transaction database configuration conflict');
  if (!external && configured && configured !== 'sqlite') throw new Error('External transaction database URL is required');
  const transactional = external ? { adapter, connectionString: external }
    : { adapter: 'sqlite' as const, filename: env.SQLITE_PATH || 'data/platform.sqlite3' };
  return { transactional, clickhouseUrl, clickhouseDatabase,
    clickhouseCredentials: user ? { user, password: password ?? '' } : undefined };
}

export function artifactConfig(env: NodeJS.ProcessEnv = process.env, defaultDirectory?: string) {
  if (env.STORAGE_ARTIFACT_ADAPTER === 's3') return { artifactS3: s3Configuration(env) };
  if (env.STORAGE_ARTIFACT_ADAPTER && env.STORAGE_ARTIFACT_ADAPTER !== 'filesystem') {
    throw new Error('Invalid STORAGE_ARTIFACT_ADAPTER');
  }
  const artifactDirectory = env.PLATFORM_ARTIFACT_DIRECTORY || defaultDirectory;
  if (!artifactDirectory) throw new Error('PLATFORM_ARTIFACT_DIRECTORY is required');
  return { artifactDirectory };
}

export function storageAdapters() {
  return {
    transactional: process.env.STORAGE_TRANSACTIONAL_ADAPTER || undefined,
    analytical: process.env.STORAGE_ANALYTICAL_ADAPTER || undefined,
    artifacts: process.env.STORAGE_ARTIFACT_ADAPTER || undefined,
    cache: process.env.STORAGE_CACHE_ADAPTER || undefined,
  };
}
