import { resolve } from 'node:path';
import type { WorkspaceContext } from '../../common/context/call-context';
import { createClickHouseHttp, createClickHouseReadiness } from '../adapters/analytical/clickhouse/http';
import { migrateClickHouse, requireClickHouseSchema } from '../adapters/analytical/clickhouse/maintenance';
import { createFilesystemArtifactStore } from '../adapters/artifacts/filesystem';
import { createMemoryCache } from '../adapters/cache/memory';
import { migratePostgres } from '../adapters/transactional/postgresql/maintenance';
import { createPostgresReadiness } from '../adapters/transactional/postgresql/readiness';
import { createPostgresWireRunner } from '../adapters/transactional/postgresql/session';
import { listenForPostgresWork } from '../adapters/transactional/postgresql/work-notifications';
import { createStorageRuntime } from './index';
import { readSchemaPlan, type SchemaMigration } from '../schema/schema-plan';

const schemaDirectory = resolve(__dirname, '../schema');

interface DatabaseConfig {
  readonly databaseUrl: string;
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

function plans() {
  return {
    transactional: readSchemaPlan(resolve(schemaDirectory, 'transactional/opengauss/upgrades')),
    analytical: readSchemaPlan(resolve(schemaDirectory, 'analytical/clickhouse/upgrades')),
  };
}

const providers = {
  transactional: {
    postgresql({ connectionString, schema }: { connectionString: string; schema: readonly SchemaMigration[] }) {
      const runner = createPostgresWireRunner<WorkspaceContext>(connectionString, schema);
      const readiness = createPostgresReadiness(connectionString, schema);
      return {
        store: {
          runner, check: readiness.check,
          listenForWork(listener: Parameters<typeof listenForPostgresWork>[1]) {
            return listenForPostgresWork(connectionString, listener);
          },
        },
        close: async () => { await Promise.all([runner.close(), readiness.close()]); },
      };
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
  artifacts: { filesystem(directory: string) { return { store: createFilesystemArtifactStore(directory) }; } },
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

export function createPlatformStorage(config: DatabaseConfig & {
  artifactDirectory: string;
  adapters?: AdapterNames;
}) {
  const schema = plans();
  return createStorageRuntime<RuntimeStores, RuntimeConfigs>(providers, {
    transactional: { adapter: config.adapters?.transactional ?? 'postgresql',
      config: { connectionString: config.databaseUrl, schema: schema.transactional } },
    analytical: { adapter: config.adapters?.analytical ?? 'clickhouse', config: {
      origin: config.clickhouseUrl, database: config.clickhouseDatabase, credentials: config.clickhouseCredentials, schema: schema.analytical,
    } },
    artifacts: { adapter: config.adapters?.artifacts ?? 'filesystem', config: config.artifactDirectory },
    cache: { adapter: config.adapters?.cache ?? 'memory', config: { maxEntries: 512, maxBytes: 2 * 1024 * 1024 } },
  });
}

export async function migratePlatformStorage(config: DatabaseConfig, adapters: Pick<AdapterNames, 'transactional' | 'analytical'> = {}) {
  if ((adapters.transactional && adapters.transactional !== 'postgresql') ||
      (adapters.analytical && adapters.analytical !== 'clickhouse')) throw new Error('No registered migration provider for the selected database');
  const schema = plans();
  await migratePostgres(config.databaseUrl, schema.transactional, () => migrateClickHouse({
    origin: config.clickhouseUrl, database: config.clickhouseDatabase, credentials: config.clickhouseCredentials, schema: schema.analytical,
  }));
}
