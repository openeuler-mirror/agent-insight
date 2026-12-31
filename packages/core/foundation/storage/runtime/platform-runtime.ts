import { createMariaRunner } from '../adapters/transactional/mariadb/session';
import { migrateMaria } from '../adapters/transactional/mariadb/database';
import { resolve } from 'node:path';
import type { WorkspaceContext } from '../../common/context/call-context';
import { createClickHouseHttp, createClickHouseReadiness } from '../adapters/analytical/clickhouse/http';
import { migrateClickHouse, requireClickHouseSchema } from '../adapters/analytical/clickhouse/maintenance';
import { createS3ArtifactStore } from '../adapters/artifacts/s3';
import type { S3Configuration } from '../adapters/artifacts/s3/config';
import { createFilesystemArtifactStore } from '../adapters/artifacts/filesystem';
import { createMemoryCache } from '../adapters/cache/memory';
import { openGaussStatement } from '../adapters/transactional/opengauss/statements';
import { openGaussMigrationSql } from '../adapters/transactional/opengauss/migration-sql';
import { migratePostgres } from '../adapters/transactional/postgresql/maintenance';
import { createPostgresReadiness } from '../adapters/transactional/postgresql/readiness';
import { createPostgresWireRunner } from '../adapters/transactional/postgresql/session';
import { listenForPostgresWork } from '../adapters/transactional/postgresql/work-notifications';
import { createSqliteRunner } from '../adapters/transactional/sqlite/session';
import { migrateSqlite } from '../adapters/transactional/sqlite/maintenance';
import { createLocalWorkNotifications, type WorkListener } from './work-notifications';
import { createStorageRuntime } from './index';
import { readSchemaPlan, type SchemaMigration } from '../schema/schema-plan';

const schemaDirectory = resolve(__dirname, '../schema');

type TransactionalDatabase =
  | { readonly adapter: 'sqlite'; readonly filename: string }
  | { readonly adapter: 'postgresql' | 'opengauss' | 'mariadb'; readonly connectionString: string };

type DatabaseConfig = ({ readonly transactional: TransactionalDatabase } | { readonly databaseUrl: string }) & {
  readonly clickhouseUrl: string;
  readonly clickhouseDatabase: string;
  readonly clickhouseCredentials?: { user: string; password: string };
}

interface AdapterNames {
  readonly transactional?: string;
  readonly analytical?: string;
  readonly artifacts?: string;
  readonly cache?: string;
}

function transactionDatabase(config: DatabaseConfig, requested?: string): TransactionalDatabase {
  const database = 'transactional' in config ? config.transactional
    : { adapter: 'postgresql' as const, connectionString: config.databaseUrl };
  if (requested && requested !== database.adapter) throw new Error('Transaction database configuration conflict');
  return database;
}

function plans(adapter: TransactionalDatabase['adapter']) {
  const dialect = adapter === 'sqlite' ? 'sqlite' : 'opengauss';
  return {
    transactional: readSchemaPlan(resolve(schemaDirectory, 'transactional', dialect, 'upgrades')),
    analytical: readSchemaPlan(resolve(schemaDirectory, 'analytical/clickhouse/upgrades')),
  };
}

type ArtifactConfig = { artifactDirectory?: string; artifactS3?: S3Configuration };

type TransactionConfig = { database: TransactionalDatabase; schema: readonly SchemaMigration[] };

function postgres({ database, schema }: TransactionConfig) {
  if (database.adapter !== 'postgresql' && database.adapter !== 'opengauss') throw new Error('Expected a PostgreSQL protocol database');
  const { connectionString } = database;
  const local = database.adapter === 'opengauss' ? createLocalWorkNotifications() : undefined;
  const runner = createPostgresWireRunner<WorkspaceContext>(connectionString, schema,
    database.adapter === 'opengauss' ? openGaussStatement : undefined, local?.publish);
  const readiness = createPostgresReadiness(connectionString, schema);
  return {
    store: {
      runner, check: readiness.check,
      listenForWork: (listener: WorkListener) => listenForPostgresWork(connectionString, listener, local?.listen),
    },
    close: async () => { await Promise.all([runner.close(), readiness.close()]); },
  };
}

const providers = {
  transactional: {
    mariadb({ database, schema }: TransactionConfig) {
      if (database.adapter !== 'mariadb') throw new Error('Expected a MariaDB database');
      return createMariaRunner<WorkspaceContext>(database.connectionString, schema);
    },
    postgresql: postgres,
    opengauss: postgres,
    sqlite({ database, schema }: TransactionConfig) {
      if (database.adapter !== 'sqlite') throw new Error('Expected a SQLite database path');
      const notifications = createLocalWorkNotifications();
      const runner = createSqliteRunner<WorkspaceContext>(database.filename, schema, notifications.publish);
      return { store: { runner, check: runner.check, listenForWork: notifications.listen }, close: runner.close };
    },
  },
  analytical: {
    clickhouse({ origin, database, credentials, schema }: {
      origin: string; database: string; credentials?: { user: string; password: string }; schema: readonly SchemaMigration[];
    }) {
      const client = createClickHouseHttp(origin, database, credentials);
      const ready = createClickHouseReadiness(origin, database, credentials);
      const readinessClient = createClickHouseHttp(origin, database, credentials, 2_000);
      return {
        store: {
          client,
          async check() {
            await Promise.all([ready(), requireClickHouseSchema(readinessClient, schema)]);
          },
        },
      };
    },
  },
  artifacts: {
    filesystem({ artifactDirectory }: ArtifactConfig) {
      if (!artifactDirectory) throw new Error('PLATFORM_ARTIFACT_DIRECTORY is required');
      return { store: createFilesystemArtifactStore(artifactDirectory) };
    },
    s3({ artifactS3 }: ArtifactConfig) {
      if (!artifactS3) throw new Error('S3 artifact configuration is required');
      return createS3ArtifactStore(artifactS3);
    },
  },
  cache: { memory(options: { maxEntries: number; maxBytes: number }) { return { store: createMemoryCache(options) }; } },
};

type BuiltinFactories = {
  transactional: typeof providers.transactional.postgresql;
  analytical: typeof providers.analytical.clickhouse;
  artifacts: typeof providers.artifacts.filesystem;
  cache: typeof providers.cache.memory;
};
type RuntimeConfigs = { [K in keyof BuiltinFactories]: Parameters<BuiltinFactories[K]>[0] };
type RuntimeStores = { [K in keyof BuiltinFactories]: ReturnType<BuiltinFactories[K]>['store'] };

export function createPlatformStorage(config: DatabaseConfig & ArtifactConfig & {
  adapters?: AdapterNames;
}) {
  const database = transactionDatabase(config, config.adapters?.transactional);
  const schema = plans(database.adapter);
  return createStorageRuntime<RuntimeStores, RuntimeConfigs>(providers, {
    transactional: { adapter: database.adapter, config: { database, schema: schema.transactional } },
    analytical: { adapter: config.adapters?.analytical ?? 'clickhouse', config: {
      origin: config.clickhouseUrl, database: config.clickhouseDatabase, credentials: config.clickhouseCredentials, schema: schema.analytical,
    } },
    artifacts: { adapter: config.adapters?.artifacts ?? 'filesystem', config: {
      artifactDirectory: config.artifactDirectory, artifactS3: config.artifactS3,
    } },
    cache: { adapter: config.adapters?.cache ?? 'memory', config: { maxEntries: 512, maxBytes: 2 * 1024 * 1024 } },
  });
}

export async function migratePlatformStorage(config: DatabaseConfig, adapters: Pick<AdapterNames, 'transactional' | 'analytical'> = {}) {
  const database = transactionDatabase(config, adapters.transactional);
  if (adapters.analytical && adapters.analytical !== 'clickhouse') {
    throw new Error('No registered migration provider for the selected analytics database');
  }
  const schema = plans(database.adapter);
  const migrateAnalytics = () => migrateClickHouse({
    origin: config.clickhouseUrl, database: config.clickhouseDatabase, credentials: config.clickhouseCredentials, schema: schema.analytical,
  });
  if (database.adapter === 'sqlite') {
    await migrateSqlite(database.filename, schema.transactional);
    await migrateAnalytics();
  } else if (database.adapter === 'mariadb') {
    await migrateMaria(database.connectionString, schema.transactional,
      readSchemaPlan(resolve(schemaDirectory, 'transactional/mariadb/upgrades')));
    await migrateAnalytics();
  } else {
    await migratePostgres(database.connectionString, schema.transactional, migrateAnalytics,
      database.adapter === 'opengauss' ? openGaussMigrationSql : undefined);
  }
}
