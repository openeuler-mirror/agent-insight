# OLTP database adapter development

[Documentation](../../README.md) · [简体中文](../../zh/develop-guide/develop-oltp-database.md)

This guide first gives a development process that applies to different database engines, and then uses **the vendor ODBC driver of GaussDB Centralized V2.0-10.x** as the example to carry out a standalone integration. Developers can replace the connection, parameter binding, SQL dialect and initialization lock in the example with the implementation of the target database, and reuse the assembly steps, transaction contract and acceptance scripts in this guide. This guide covers the whole first deployment: from creating tables in an empty database, to a ready instance, and then to business reads and writes.

**How to use the example**. Use Bash and Node.js 22.13+ in the repository root. [Example design and files](#2-example-design-and-files) gives a standalone connection, initialization and transaction implementation. The complete table structure needs to be generated for the target engine; the example does not include a full set of database-wide SQL that has already been accepted on GaussDB. Work through the sections in order:

1. First complete the object inventory in [Assemble the empty-database schema scripts from the repository](#22-assemble-the-empty-database-schema-scripts-from-the-repository) and the environment preparation in [Configure the integration environment](#3-configure-the-integration-environment).
2. Then finish the driver precheck, the empty-database initialization and the catalog comparison. Use only one of the startup methods in [Automatic initialization with source startup](#42-automatic-initialization-with-source-startup), [Automatic initialization with Compose container deployment](#43-automatic-initialization-with-compose-container-deployment) or [Development integration by starting the API directly, with one manual initialization](#44-development-integration-by-starting-the-api-directly-with-one-manual-initialization).
3. Finally run the two-instance integration; [End-to-end acceptance from the API](#5-end-to-end-acceptance-from-the-api) takes starting two APIs directly as its example.

When integrating another engine, first complete the capability table and the integration point design as in [Integration process for any OLTP database](#1-integration-process-for-any-oltp-database), then use the implementation in [Example design and files](#2-example-design-and-files) as the skeleton, and finally reuse the acceptance steps in [End-to-end acceptance from the API](#5-end-to-end-acceptance-from-the-api) and [Form a publishable support scope](#6-form-a-publishable-support-scope).

OLTP is the platform's transactional storage. It holds accounts, datasets, experiments, task leases and receipts. OTLP is the Trace reporting protocol; this guide uses it to verify that transaction records, background indexing, ClickHouse and file artifacts work together.

## 1. Integration process for any OLTP database

Before development, read `AGENTS.md`, [Develop and review modules in the frontend/backend refactor](../how-to/platform/refactor-module-boundaries.md) and section 5.2 of `design/platform/frontend-backend-separation/Agent-Insight前后端重构方案.md`. Record the version, compatibility mode, architecture, driver version, deployment form and support scope for the target engine. Review the new adapter directory and the new schema SQL directory as the repository requires, and create them only after the review passes.

| Step | Where to change | Definition of done |
| --- | --- | --- |
| Configure the connection | `apps/server/src/bootstrap/config.ts`, `.env.example` | The new adapter has a stable identifier and its own connection settings. The API and the initialization entry point use the same selection rule. Other transactional database settings are mutually exclusive with it; when it is selected explicitly but the connection information is missing, startup fails |
| Integrate the driver | `packages/core/foundation/storage/adapters/transactional/<engine>/` | Confirm authentication, TLS, the connection timeout and the statement timeout, parameter binding, result types and SQLSTATE. Verify with the actual driver in the corresponding runtime environment |
| Implement the session | `interfaces/transactional/session.ts`, `runtime/statements.ts` | Implement `TransactionRunner`, read-only snapshots, write transactions, row locks and batch execution. Obtain trusted statements and their parameters through `readSqlBinding()`. Statements in a transaction callback share the same connection |
| Complete the business SQL | The `adapters/` of the corresponding business module and the Foundation database adapter | Keep the named operations, parameters, results and authorization scope unchanged; put dialect handling that is reused in several places in Foundation. When only individual statements differ, provide precise SQL bindings for those statements |
| Write the schema scripts and the readiness check | `schema/transactional/<engine>/upgrades/` and the corresponding Foundation adapter | An empty database can get the complete structure; when the same version is run again, only the existing records are verified. The readiness probe can recognize an incomplete structure |
| Connect the deployment entry point | `packages/core/foundation/storage/runtime/platform-runtime.ts` | Register `providers.transactional`, select the schema plan for the target database, and configure `migratePlatformStorage()`. Provide `runner`, `check` and `listenForWork`, together with the behavior that closes the connection |
| Verify and deliver | `test/UT/core/foundation/storage/`, `test/ST/foundation/storage/` and the existing business STs | First prove the database contract, then run the two-instance business integration. Declare the engine version, driver version and deployment form that have been verified |

The existing MariaDB integration can serve as a reference for a standalone engine. In it, `session.ts` manages connections and transactions, `dialect.ts` and `returning.ts` handle statements, and `database.ts` and `baseline.ts` manage the table structure, the readiness check and the dialect mapping. The corresponding test is `test/ST/foundation/storage/mariadb-transactions.test.mjs`.

### 1.1 Check transactions and SQL item by item

First use the following searches to locate statement definitions, container adaptation and business calls, then record the verification result of each operation by business module. Cover the key writes of accounts, datasets, experiments, diagnosis and device tasks first.

```bash
rg -l 'defineStatement\(' packages/core
rg -n 'registerTransactions\(|lockRows\(|executeMany\(' packages/core
rg -n 'ON CONFLICT|RETURNING|FOR UPDATE|FOR SHARE|SKIP LOCKED|::jsonb' packages/core
```

| Feature | How to connect it to the existing contract |
| --- | --- |
| Parameters and results | Convert the `$n` in the catalog into the target driver's parameter placeholders, bind them in order of appearance, and allow the same parameter to appear more than once. Test NULL, booleans, Unicode, JSON, arrays, binary data, UTC times and very large integers. Check `WriteResult.rows` and `affectedRows` |
| Conflicts and row locks | Verify conflicts on a specified unique constraint, updates with a version condition, and shared locks and exclusive locks. An empty result cannot protect a first-time creation; a unique key or an equivalent database coordination mechanism is needed. When native `RETURNING` is unavailable, put fetching the key, locking, updating and reading back in the same transaction |
| Atomicity and errors | A failure of any statement in `executeMany()` rolls back the whole batch. Map driver errors to `StorageTransactionFailure`. Keep `STORAGE_COMMIT_UNKNOWN` when the commit result is unknown, and use the original operation ID to check the business receipt |
| Initialization protection | In the first deployment, a single process creates the tables. During initialization, the adapter uses database-level exclusive protection; a write transaction acquires shared protection first and then checks the structure. Engines whose DDL commits implicitly should record the initialization state so that an instance with only some of its tables created stays not ready |
| Background notification | Notify consumers only after the task and lease have been persisted. Choose database notification, or in-process notification plus scheduled scanning, according to the engine's capability; verify takeover by multiple instances, catch-up queries after reconnection, and that a rollback does not wake consumers |
| Schema registration and failure detection | After initialization succeeds, record the version and checksum of each schema script. Verify the readiness result in each of these cases: an empty database, a rerun of the same version, missing tables, missing constraints and an interrupted initialization |

## 2. Example design and files

The example uses the chain `Node.js → node-odbc → unixODBC → GaussDB vendor ODBC driver`. The database uses the PG SQL compatibility mode to make the shared business statements easier to review. The connection, parameter binding, transactions, table creation and readiness check are implemented by the new GaussDB adapter. [GaussDB ODBC interface and driver](https://support.huaweicloud.com/centralized-devg-v10-gaussdb/gaussdb-42-0021.html) · [IBM node-odbc](https://github.com/IBM/node-odbc/blob/v2.6.0/README.md)

| File | Responsibility |
| --- | --- |
| `packages/core/foundation/storage/adapters/transactional/gaussdb/connection.ts` | Load ODBC, bind parameters and parse SQLSTATE |
| `database.ts` in the same directory | Implements empty-database initialization, the initialization lock and the structure readiness check |
| `session.ts` in the same directory | Implements the transaction session, result mapping and local notification |
| `packages/core/foundation/storage/schema/transactional/gaussdb/upgrades/` | Holds the SQL needed to build the complete GaussDB table structure |
| `apps/server/src/bootstrap/config.ts`, `packages/core/foundation/storage/runtime/platform-runtime.ts` | Register the example identifier `gaussdb` and `GAUSSDB_ODBC_CONNECTION` |

This example uses one standalone connection for each transaction, which makes it easy to confirm rollback and connection isolation. Before going to production, verify the cost of setting up connections against the actual concurrency. If you need a connection pool, cover these cases: discarding broken connections, resetting transaction state, initializing session parameters and releasing connections at shutdown.

### 2.1 Connection and parameter binding

In the GaussDB build environment, install the vendor driver for the target architecture and the unixODBC it requires. After the project review passes, you can use `npm install --save-optional --save-exact odbc@2.6.0` to register the Node binding used by the example in the dependencies and the lock file. Handle the native module build or the prebuilt package according to the installation instructions for that version. At runtime, the native module is loaded only at the GaussDB connection entry point. [node-odbc 2.6.0](https://github.com/IBM/node-odbc/releases/tag/v2.6.0) · [GaussDB Linux ODBC data source configuration](https://support.huaweicloud.com/intl/zh-cn/centralized-devg-v10-gaussdb/gaussdb-42-0982.html)

Below is `connection.ts`. Parameter reordering applies to the named business statements in the repository; the schema DDL is run separately by the initialization entry point in the next section.

```ts
import { createRequire } from 'node:module';

type Row = Record<string, unknown>;
type Result = Row[] & { count: number; columns: readonly { name: string; dataType: number }[] };
export type OpenGaussDb = (connectionString: string) => Promise<GaussDbConnection>;

export interface GaussDbConnection {
  query(sql: string, params?: unknown[]): Promise<Result>;
  beginTransaction(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  close(): Promise<void>;
}

const load = createRequire(import.meta.url);

export async function openGaussDb(connectionString: string): Promise<GaussDbConnection> {
  const odbc = load('odbc') as {
    connect(options: {
      connectionString: string; connectionTimeout: number; loginTimeout: number;
    }): Promise<GaussDbConnection>;
  };
  const connection = await odbc.connect({ connectionString, loginTimeout: 3, connectionTimeout: 3 });
  try {
    await connection.query("SET TIME ZONE 'UTC'");
    return connection;
  } catch (error) {
    await connection.close().catch(() => undefined);
    throw error;
  }
}

function bindValue(value: unknown): unknown {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (typeof value === 'bigint') return String(value);
  if (Array.isArray(value)) {
    const members = value.map(member => {
      if (member == null) return 'NULL';
      if (!['string', 'number', 'boolean', 'bigint'].includes(typeof member)) {
        throw new Error('Unsupported GaussDB array parameter');
      }
      return '"' + String(member).replace(/["\\]/g, '\\$&') + '"';
    });
    return '{' + members.join(',') + '}';
  }
  return typeof value === 'object' ? JSON.stringify(value) : value;
}

const sqlToken = /[eE]'(?:''|\\[\s\S]|[^'\\])*'|'(?:''|[^'])*'|"(?:""|[^"])*"|--[^\n]*|\/\*[\s\S]*?\*\/|(\$(?:[A-Za-z_]\w*)?\$)[\s\S]*?\1|\$(\d+)\b/g;

export function bindGaussDb(sql: string, values: readonly unknown[]) {
  const params: unknown[] = [];
  const text = sql.replace(sqlToken, (token: string, _delimiter: string | undefined, position?: string) => {
    if (position === undefined) return token;
    const index = Number(position) - 1;
    if (!Number.isSafeInteger(index) || index < 0 || index >= values.length) {
      throw new Error('Invalid GaussDB parameter position');
    }
    params.push(bindValue(values[index]));
    return '?';
  });
  return { text, params };
}

export function gaussDbState(error: unknown): string | undefined {
  const detail = error as { odbcErrors?: { state?: string }[]; code?: string } | undefined;
  return detail?.odbcErrors?.[0]?.state ?? detail?.code;
}
```

The array example binds a one-dimensional scalar array and relies on explicit types such as `::varchar[]` that already exist in the calling SQL. Other shapes should be encoded explicitly in the corresponding statements. Test the result columns of `RETURNING`, the precision of `bigint`, timestamps and the character set on the connection side. If ODBC's return types for result columns differ from the business contract, convert them in the adapter by column metadata or by named statement. For business SQL that contains extra syntax such as a bare `?` operator or nested comments, prefer providing a precise statement implementation and tests. The example binder handles the common quoting and placeholders shown in the code above.

### 2.2 Assemble the empty-database schema scripts from the repository

Take the complete OLTP structure produced by running the current commit as the baseline. First list the reference plan shared by PostgreSQL and openGauss in the repository root. The directory name `opengauss` follows the existing implementation's naming; both the PostgreSQL and openGauss adapters read this directory. The GaussDB example still initializes its own dialect directory through the vendor ODBC.

```bash
rg --files packages/core/foundation/storage/schema/transactional/opengauss/upgrades -g '*.sql' | LC_ALL=C sort
```

1. **Check the structure against the complete plan.** Execute all the files in file name order to get the reference database (see [Compare tables, indexes and constraints](#45-compare-tables-indexes-and-constraints)). Early files create tables, and later files may add columns, replace primary keys or add indexes. Take the objects that actually land in the database as the baseline; the gaps in the file numbering follow the current state of the repository. The corresponding ClickHouse directory is `schema/analytical/clickhouse/upgrades/`, which is initialized by the existing analytical database entry point.
2. **Write the SQL for the target engine.** Place `NNN-description.sql` files that the target database can execute in the reviewed `schema/transactional/<engine>/upgrades/`. You can rewrite the files one by one, or organize the final structure into one set of first-time schema scripts. Order them by dependency: create the referenced tables and keys first, then the tables that depend on them, the foreign keys and the secondary indexes. Count both inline constraints and later `ALTER TABLE` statements. For each `INSERT`, `UPDATE` and procedure block in the reference plan, decide one by one whether it acts only on existing business rows or leaves behind fixed records, objects or default values that an empty database also needs. Check these decisions against the actual result in the reference empty database.
3. **Record the dialect mapping.** Each reference object maps to a target object or an equivalent implementation. Check item by item the field length, time precision, NULL versus empty string, collation, index column order, expressions and conditions, and the update and delete actions of foreign keys. When an engine guarantees the same constraint with a generated column, a trigger or a helper table, list these objects and their verification cases in the mapping, and include them in the new database's schema plan as well. When verifying, add catalog queries or a definition list for these objects. For the existing MariaDB implementation of conditional uniqueness, refer to `schema/transactional/mariadb/upgrades/066-conditional-uniqueness.sql`.
4. **Run the target scripts in an isolated empty database.** Have the initialization entry point use the target directory. The repository's `readSchemaPlan()` sorts by file name and computes the checksum from the file content. After the first initialization, compare the registry table with the target directory item by item, then check the structure that is actually in effect in the database. Compare the checksums of the dialect SQL and of the reference SQL with their respective plans.

Take trace tag bindings as an example. In the reference plan, `009-observation-trace-tags.sql` creates `observation_trace_tag_bindings`, and `072-execution-tags.sql` adds `span_id varchar(16) NOT NULL DEFAULT ''` and rebuilds the primary key. When organizing this into a single table creation, the primary key uses the final order `(project_id, workspace_id, principal_id, trace_id, span_id, tag_id)`, and the two cascading-delete foreign keys and `observation_trace_tag_binding_catalog_idx` are kept. Another kind that is easy to miss is the conditional unique index in `066-conditional-uniqueness.sql`; the business key and the effective condition of this index need to be kept.

#### 2.2.1 Derive a reviewable schema script from the final table structure

First run the repository plan in an isolated reference database, then export the structure with the matching `pg_dump`. The result is saved in the temporary directory prepared below.

Prepare a standalone environment file in the repository root and keep the generated bootstrap token. The precheck and acceptance scripts in [Initialization order of the first deployment](#4-initialization-order-of-the-first-deployment) and [End-to-end acceptance from the API](#5-end-to-end-acceptance-from-the-api) also read this file. Before running, confirm that the native binding has been registered in the dependencies and the lock file. After installation, run `node -e "require('odbc'); console.log('ODBC loaded')"` once in the actual API environment and once in the initialization environment; it should print `ODBC loaded`. When the build of an optional dependency fails, a successful npm installation by itself cannot prove that the driver is ready.

```bash
npm ci
oltp_dev_dir="$(mktemp -d)"
bash scripts/prepare-deployment-env.sh "$oltp_dev_dir/.env" source
mkdir -p "$oltp_dev_dir/artifacts"
printf '环境文件 %s\n产物目录 %s\n' "$oltp_dev_dir/.env" "$oltp_dev_dir/artifacts"
```

Add `OLTP_SCHEMA_REFERENCE_URL` to the environment file. It is used only for checking against the reference empty database, and it must never point to a business database.

`PGSERVICE` below is the connection service name of the **isolated reference database** that the developer has configured in advance; replace it with the name used on your machine. You can also remove the `PGSERVICE=insight_reference` prefix after you have configured `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER` and a private password file. The reference database can be built on its own first; when the target database has no tables yet, there is no need to run the target query in [Compare tables, indexes and constraints](#45-compare-tables-indexes-and-constraints). First use the script below to initialize only the reference database. The script reads the connection information from `OLTP_SCHEMA_REFERENCE_URL` in the test configuration, and prints the number of reference plan files on success. `pg_dump` prints nothing when it succeeds. Confirm that both connection methods point to the same database and schema.

```bash
node --env-file="$oltp_dev_dir/.env" --import tsx --input-type=commonjs - <<'JS'
const { readSchemaPlan } = require('./packages/core/foundation/storage/schema/schema-plan.ts');
const { migratePostgres } = require('./packages/core/foundation/storage/adapters/transactional/postgresql/maintenance.ts');
const url = process.env.OLTP_SCHEMA_REFERENCE_URL;
if (!url) throw Error('请配置隔离的参考空库');
const plan = readSchemaPlan('packages/core/foundation/storage/schema/transactional/opengauss/upgrades');
console.log('参考计划文件数', plan.length);
migratePostgres(url, plan, async()=>{}).catch(e=>{ console.error(e.code ?? e.name); process.exitCode=1; });
JS
PGSERVICE=insight_reference pg_dump --schema-only --no-owner --no-privileges \
  --schema=public --file="$oltp_dev_dir/reference-ddl.sql"
```

For an application schema other than public, use its actual name. Use the export file as the working draft for the comparison, and filter out client meta-commands, ownership, settings specific to the reference database, and the registry table that the initializer maintains itself. Check standalone sequences, column defaults and sequence ownership, and convert auto-increment, boolean, binary and time types according to the target database's capabilities. The structure export contains no data; check the fixed records separately as in the earlier steps. Take the actual catalog results as the baseline for the number of files in the reference directory and the number of final objects.

Take the binding table after merging files 009 and 072 as an example: first create `observation_trace_tag_targets` and `observation_trace_tags` with their primary keys. Put the following fragment into the target plan only once. The column order follows the result of appending span_id last. If the table has already been created directly in its final state, do not run the original statement that changes the primary key.

```sql
CREATE TABLE observation_trace_tag_bindings (
  project_id varchar(128) NOT NULL,
  workspace_id varchar(128) NOT NULL,
  principal_id varchar(128) NOT NULL,
  trace_id varchar(32) NOT NULL,
  tag_id varchar(36) NOT NULL,
  span_id varchar(16) NOT NULL DEFAULT '',
  PRIMARY KEY (project_id, workspace_id, principal_id, trace_id, span_id, tag_id),
  FOREIGN KEY (project_id, workspace_id, principal_id, trace_id)
    REFERENCES observation_trace_tag_targets (project_id, workspace_id, principal_id, trace_id) ON DELETE CASCADE,
  FOREIGN KEY (project_id, workspace_id, principal_id, tag_id)
    REFERENCES observation_trace_tags (project_id, workspace_id, principal_id, id) ON DELETE CASCADE
);
-- agent-insight:statement
CREATE INDEX observation_trace_tag_binding_catalog_idx
  ON observation_trace_tag_bindings (project_id, workspace_id, principal_id, tag_id);
```

### 2.3 Empty-database initialization and readiness check

The `example` below only demonstrates the separator and is not added to the business schema plan. Each file must contain at least one non-empty statement. Insert a standalone `-- agent-insight:statement` line between the complete top-level statements of the GaussDB initialization SQL files. The example executes only one statement per query through ODBC, so the initialization entry point splits each file into single statements at this marker and then executes them one by one; semicolons inside procedure bodies and strings do not affect the split. The existing MariaDB adapter splits on semicolons and uses `DELIMITER` lines to switch the delimiter. For example:

```sql
CREATE TABLE example (id varchar(32) PRIMARY KEY, state varchar(10) NOT NULL);
-- agent-insight:statement
CREATE INDEX example_state ON example (state);
```

Save the code below as `database.ts`. Use the target engine's advisory lock function to make sure that only one process performs the initialization. The DDL used for initialization is committed in the same transaction as the script records. Before the instance is ready, check the complete schema records; write transactions check them again under the protection of the shared lock. The example uses transactional DDL, so verify on the target database that, when table creation fails, the tables and the records roll back together. [GaussDB advisory lock reference](https://support.huaweicloud.com/centralized-ref-v10-gaussdb/gaussdb-38-0075.html)

```ts
import { assertSchemaHistory, type SchemaMigration } from '../../../schema/schema-plan';
import { storageSchemaIncompatible } from '../../../runtime/transaction-failure';
import { gaussDbState, openGaussDb, type GaussDbConnection, type OpenGaussDb } from './connection';

const historyTable = 'agent_insight_schema_migrations';
const lockKey = '527883216032051713';

async function history(connection: GaussDbConnection) {
  const rows = await connection.query(`SELECT version, checksum FROM ${historyTable} ORDER BY version`);
  return Array.from(rows, ({ version, checksum }) => ({ version: String(version), checksum: String(checksum) }));
}

export async function requireGaussDbSchema(
  connection: GaussDbConnection, plan: readonly SchemaMigration[], writing = false,
) {
  if (writing) {
    await connection.query('SELECT pg_advisory_xact_lock_shared(CAST(? AS bigint))', [lockKey]);
  }
  let applied;
  try {
    applied = await history(connection);
  } catch (error) {
    if (!['42P01', '42703', '42S02', '42S22'].includes(gaussDbState(error) ?? '')) throw error;
    throw storageSchemaIncompatible(error);
  }
  try {
    assertSchemaHistory(applied, plan);
    if (applied.length !== plan.length) throw new Error('Incomplete GaussDB schema initialization');
  } catch (error) {
    throw storageSchemaIncompatible(error);
  }
}

export async function checkGaussDbReadiness(connection: GaussDbConnection, plan: readonly SchemaMigration[]) {
  await requireGaussDbSchema(connection, plan);
  await connection.query(`
    SELECT receipt_id FROM observation_batches WHERE 1=0
    UNION ALL SELECT dataset_id FROM evaluation_datasets WHERE 1=0
    UNION ALL SELECT experiment_id FROM evaluation_experiments WHERE 1=0
    UNION ALL SELECT job_id FROM evaluation_task_jobs WHERE 1=0
    UNION ALL SELECT run_id FROM diagnosis_trace_runs WHERE 1=0
    UNION ALL SELECT client_id FROM platform_registered_devices WHERE 1=0
  `);
}

export function splitGaussDbInitializationSql(sql: string) {
  return sql.split(/^-- agent-insight:statement[ \t]*\r?$/m).map(part => part.trim()).filter(Boolean);
}

export async function initializeGaussDb(
  connectionString: string, plan: readonly SchemaMigration[], initializeAnalytical: () => Promise<void>,
  open: OpenGaussDb = openGaussDb,
) {
  const connection = await open(connectionString);
  try {
    await connection.query('SELECT pg_advisory_lock(CAST(? AS bigint))', [lockKey]);
    await connection.beginTransaction();
    try {
      await connection.query(`CREATE TABLE IF NOT EXISTS ${historyTable} (
        version varchar(160) PRIMARY KEY, checksum varchar(64) NOT NULL
      )`);
      const applied = await history(connection);
      assertSchemaHistory(applied, plan);
      if (applied.length > 0 && applied.length !== plan.length) {
        throw storageSchemaIncompatible(new Error('Incomplete GaussDB schema initialization'));
      }
      if (!applied.length) {
        for (const step of plan) {
          const statements = splitGaussDbInitializationSql(step.sql);
          if (!statements.length) throw new Error('Empty initialization file: ' + step.version);
          for (const statement of statements) await connection.query(statement);
          await connection.query(`INSERT INTO ${historyTable} (version, checksum) VALUES (?, ?)`,
            [step.version, step.checksum]);
        }
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback().catch(() => undefined);
      throw error;
    }
    await initializeAnalytical();
  } finally {
    await connection.close();
  }
}
```

Complete the readiness query with the key objects that the target engine actually uses; accept the complete table structure by comparison as in [Compare tables, indexes and constraints](#45-compare-tables-indexes-and-constraints).

### 2.4 Implement the transaction session

Below is `session.ts`. Its public shape is the same as the existing Foundation runtime. Notifications are published to this instance only after a successful commit; other instances take over through persistent tasks, leases and the existing scheduled scanning. With the injectable `open`, you can verify the transaction order and failure semantics in unit tests.

```ts
import type { RequestContext } from '../../../../common/context/call-context';
import type { ReadSession, Statement, TransactionRunner, WriteSession } from '../../../interfaces/transactional/session';
import { readSqlBinding } from '../../../runtime/statements';
import { normalizeStorageTransactionFailure } from '../../../runtime/transaction-failure';
import { createLocalWorkNotifications, workNotification, type WorkQueue } from '../../../runtime/work-notifications';
import type { SchemaMigration } from '../../../schema/schema-plan';
import { bindGaussDb, gaussDbState, openGaussDb, type GaussDbConnection, type OpenGaussDb } from './connection';
import { checkGaussDbReadiness, requireGaussDbSchema } from './database';

type Kind = 'read' | 'lock' | 'write';

function normalizeDriverError(error: unknown) {
  const state = gaussDbState(error);
  if (!state) return error;
  const code = ['HYT00', 'HYT01', 'HY008'].includes(state) ? '57014' : state;
  return Object.assign(new Error('GaussDB driver operation failed'), { code, cause: error });
}

export function createGaussDbRunner<C extends RequestContext>(
  connectionString: string, schema: readonly SchemaMigration[], open: OpenGaussDb = openGaussDb,
) {
  const notifications = createLocalWorkNotifications();
  const pending = new Set<Promise<unknown>>();
  let closing = false;

  function track<T>(work: () => Promise<T>): Promise<T> {
    if (closing) return Promise.reject(new Error('GaussDB adapter is closing'));
    const running = work();
    pending.add(running);
    const finish = () => { pending.delete(running); };
    void running.then(finish, finish);
    return running;
  }

  async function run<T>(context: C, writing: boolean, work: (session: WriteSession) => Promise<T>) {
    let connection: GaussDbConnection | undefined;
    let phase: 'connect' | 'begin' | 'work' | 'commit' = 'connect';
    let active = false;
    let statementFailure: unknown;
    const events = new Set<WorkQueue>();

    async function exec<P, R>(statement: Statement<Kind, P, R>, input: P, kind: Kind, suffix = '') {
      if (!connection || !active || statement.kind !== kind || (!writing && kind !== 'read')) {
        throw new Error('Invalid GaussDB storage session');
      }
      try {
        context.signal?.throwIfAborted();
        if (Object.is(statement, workNotification)) {
          events.add(input as WorkQueue);
          return { rows: [] as R[], affectedRows: 0 };
        }
        const binding = readSqlBinding(statement);
        if (!binding) throw new Error('Unknown storage statement');
        const bound = bindGaussDb(binding.sql + suffix, binding.params(input));
        const result = await connection.query(bound.text, bound.params);
        const affectedRows = kind === 'write' ? (result.columns.length ? result.length : result.count) : 0;
        if (!Number.isSafeInteger(affectedRows) || affectedRows < 0) {
          throw new Error('GaussDB returned an unavailable affected row count');
        }
        return { rows: Array.from(result) as R[], affectedRows };
      } catch (error) {
        statementFailure = normalizeStorageTransactionFailure(normalizeDriverError(error), 'work', context.signal?.aborted);
        throw statementFailure;
      }
    }

    const session: WriteSession = {
      query: async (statement, input) => (await exec(statement, input, 'read')).rows,
      lockRows: async (statement, input, mode) =>
        (await exec(statement, input, 'lock', mode === 'shared' ? ' FOR SHARE' : ' FOR UPDATE')).rows,
      execute: (statement, input) => exec(statement, input, 'write'),
      async executeMany(statement, inputs) {
        const rows = [];
        let affectedRows = 0;
        for (const input of inputs) {
          const result = await exec(statement, input, 'write');
          rows.push(...result.rows);
          affectedRows += result.affectedRows;
        }
        return { rows, affectedRows };
      },
    };

    try {
      context.signal?.throwIfAborted();
      connection = await open(connectionString);
      phase = 'begin';
      await connection.beginTransaction();
      if (!writing) await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await requireGaussDbSchema(connection, schema, writing);
      phase = 'work';
      active = true;
      const value = await work(session);
      active = false;
      if (statementFailure) throw statementFailure;
      context.signal?.throwIfAborted();
      phase = 'commit';
      await connection.commit();
      for (const queue of events) notifications.publish(queue);
      return value;
    } catch (error) {
      await connection?.rollback().catch(() => undefined);
      if (statementFailure || (phase === 'work' && !context.signal?.aborted) ||
          (error instanceof Error && 'reason' in error && error.reason === 'schema-incompatible')) {
        throw statementFailure ?? error;
      }
      throw normalizeStorageTransactionFailure(
        normalizeDriverError(error), !writing && phase === 'commit' ? 'work' : phase, context.signal?.aborted,
      );
    } finally {
      active = false;
      await connection?.close().catch(() => undefined);
    }
  }

  const runner: TransactionRunner<C> & { close(): Promise<void> } = {
    read: <T>(context: C, work: (session: ReadSession) => Promise<T>) => track(() => run(context, false, work)),
    transaction: (context, work) => track(() => run(context, true, work)),
    async close() {
      closing = true;
      await Promise.allSettled(pending);
    },
  };
  return {
    store: {
      runner,
      check: () => track(async () => {
        const connection = await open(connectionString);
        try {
          await checkGaussDbReadiness(connection, schema);
        } finally {
          await connection.close();
        }
      }),
      listenForWork: notifications.listen,
    },
    close: runner.close,
  };
}
```

Verify first the status codes, timeouts and constraint names returned by the actual driver, and the commit result when the connection breaks. For business logic that depends on a specific constraint name, keep the identity of the constraint through driver diagnostics or the target engine's catalog queries. If the target driver returns an unknown-result state such as `08xxx` or `40003`, continue to use the existing confirmation process with the original idempotency key.

### 2.5 Connect the new implementation to the two startup entry points

In `databaseConfig()` in `apps/server/src/bootstrap/config.ts`, replace the transaction configuration block from `const postgres` through `const transactional` with the code below. Keep the original ClickHouse configuration and the return value at the end.

```ts
  const postgres = env.POSTGRESQL_URL;
  const gauss = env.OPENGAUSS_URL;
  const gaussDb = env.GAUSSDB_ODBC_CONNECTION;
  const maria = mariaConnectionString(env);
  const configured = env.STORAGE_TRANSACTIONAL_ADAPTER;
  if (postgres && gauss) throw new Error('POSTGRESQL_URL and OPENGAUSS_URL conflict');
  if ([postgres, gauss, gaussDb, maria].filter(Boolean).length > 1) {
    throw new Error('Transaction database configuration conflict');
  }
  if (configured && !['sqlite', 'postgresql', 'opengauss', 'gaussdb', 'mariadb'].includes(configured)) {
    throw new Error('Invalid STORAGE_TRANSACTIONAL_ADAPTER');
  }
  const external = maria || gaussDb || gauss || postgres;
  const adapter: 'postgresql' | 'opengauss' | 'gaussdb' | 'mariadb' =
    maria ? 'mariadb' : gaussDb ? 'gaussdb' : gauss ? 'opengauss' : 'postgresql';
  if (configured && external && configured !== adapter) throw new Error('Transaction database configuration conflict');
  if (!external && configured && configured !== 'sqlite') throw new Error('External transaction database URL is required');
  const transactional = external ? { adapter, connectionString: external }
    : { adapter: 'sqlite' as const, filename: env.SQLITE_PATH || 'data/platform.sqlite3' };
```

Make the four changes below in `packages/core/foundation/storage/runtime/platform-runtime.ts`.

1. Import `createGaussDbRunner` and `initializeGaussDb`. They come from `../adapters/transactional/gaussdb/session` and `../adapters/transactional/gaussdb/database` respectively. Add `'gaussdb'` to the external adapter type of `TransactionalDatabase`.
2. In `plans()`, use `const dialect = adapter === 'sqlite' || adapter === 'gaussdb' ? adapter : 'opengauss';` to select the dialect directory.
3. Add the factory below to `providers.transactional`.

```ts
    gaussdb({ database, schema }: TransactionConfig) {
      if (database.adapter !== 'gaussdb') throw new Error('Expected a GaussDB database');
      return createGaussDbRunner<WorkspaceContext>(database.connectionString, schema);
    },
```

4. In `migratePlatformStorage()`, add the branch below after the MariaDB branch and before the final `else`.

```ts
  } else if (database.adapter === 'gaussdb') {
    await initializeGaussDb(database.connectionString, schema.transactional, migrateAnalytics);
```

## 3. Configure the integration environment

Add `GAUSSDB_ODBC_CONNECTION=` to `.env.example` to register `gaussdb`. Update the deployment documents and the configuration documents accordingly. If the delivery includes an offline installation package, update the adapter allowlist and the environment file generation logic in places such as `scripts/deploy-offline.sh`. Provide unixODBC, the vendor driver, the DSN configuration and the CA file to both the API and the initialization process. Verify that the native library can be loaded on the actual image architecture.

Use an isolated transactional test database and role, create an empty schema that the application can use, and confirm that the initialization process and the API access the same schema. The database creation statement of the GaussDB example is below. Other engines use their own database and user creation syntax. [GaussDB CREATE DATABASE](https://support.huaweicloud.com/centralized-ref-v10-gaussdb/gaussdb-38-0247.html)

```sql
CREATE DATABASE insight_gaussdb_dev
  WITH OWNER = insight_owner ENCODING = 'UTF8' DBCOMPATIBILITY = 'PG';
```

Following the vendor documentation for your version, register the driver in an `odbcinst.ini` that the running user can read, and register the data source `insight_gaussdb_dev` in `odbc.ini`. Fill in the driver path, the host, the port and the database name, use the certificate and authentication configuration supported by the vendor, and restrict access to the data source configuration file. Use `odbcinst -j` to check the actual locations that are read. Deployment files, terminal history and test logs should avoid exposing real credentials. [GaussDB ODBC connection guide](https://support.huaweicloud.com/intl/zh-cn/centralized-devg-v10-gaussdb/gaussdb-42-0982.html)

Write the following configuration into the environment file prepared in [Derive a reviewable schema script from the final table structure](#221-derive-a-reviewable-schema-script-from-the-final-table-structure). Use the actual DSN, test account, ClickHouse database and absolute paths; the two API instances and the initialization process read the same configuration. For credentials that contain semicolons or braces, quote them in the connection string according to the ODBC manager's rules. If the cloud instance's security group restricts access, open access to the sources of the actual API and initialization process at the minimum scope. [GaussDB security group configuration](https://support.huaweicloud.com/usermanual-gaussdb/gaussdb_01_171.html)

```dotenv
STORAGE_TRANSACTIONAL_ADAPTER=gaussdb
GAUSSDB_ODBC_CONNECTION="DSN=insight_gaussdb_dev;UID=insight_owner;PWD=replace_with_test_password"
POSTGRESQL_URL=
OPENGAUSS_URL=
MARIADB_URL=
CLICKHOUSE_URL=http://127.0.0.1:8123
CLICKHOUSE_DATABASE=insight_oltp_dev
CLICKHOUSE_USER=replace_with_clickhouse_test_user
CLICKHOUSE_PASSWORD=replace_with_clickhouse_test_password
PLATFORM_ARTIFACT_DIRECTORY=/absolute/path/to/local-test/artifacts
API_HOST=127.0.0.1
```

Clear the connection settings and itemized settings of the other external databases. ClickHouse can reuse an isolated test service, or you can run the ClickHouse service of the repository's Compose file as described in [Deploy Agent Insight](../how-to/platform/deploy.md). Make sure the test account has permission to create the required database objects.

## 4. Initialization order of the first deployment

With both the standard source startup and the standard container deployment, the startup script calls database initialization automatically. Only when you skip the startup script and start the API directly for development integration do you need to run the initialization once manually first. Prepare the database instance, empty database, account and permissions of the external OLTP before running the platform startup script.

### 4.1 Driver precheck

The precheck below verifies the connection, the database identity, parameter binding, and the mutual exclusion of locks between two connections, directly through ODBC. For other engines, replace the connection entry point and the two lock statements, and keep the same assertions.

```bash
node --env-file="$oltp_dev_dir/.env" --import tsx --input-type=commonjs - <<'JS'
const assert = require('node:assert/strict');
const { openGaussDb, bindGaussDb } = require('./packages/core/foundation/storage/adapters/transactional/gaussdb/connection.ts');

async function main() {
  const connectionString = process.env.GAUSSDB_ODBC_CONNECTION;
  assert.ok(connectionString, '需要 GaussDB ODBC 连接配置');
  const sql = bindGaussDb("SELECT $2::int AS n, '$1' AS literal, $2::int AS again", ['unused', 7]);
  assert.deepEqual(sql.params, [7, 7]);
  const a = await openGaussDb(connectionString);
  try {
    const b = await openGaussDb(connectionString);
    try {
      const info = await a.query("SELECT current_database() AS db, current_setting('sql_compatibility') AS mode");
      assert.equal(String(info[0].mode), 'PG');
      const rows = await a.query(sql.text, sql.params);
      assert.equal(Number(rows[0].n), 7);
      assert.equal(rows[0].literal, '$1');
      assert.equal(Number(rows[0].again), 7);
      const key = ['527883216032051713'];
      const locked = row => [true, 1, '1', 't', 'true'].includes(row.locked);
      const tryShared = 'SELECT pg_try_advisory_xact_lock_shared(CAST(? AS bigint)) AS locked';
      assert.equal(locked((await a.query('SELECT pg_try_advisory_lock(CAST(? AS bigint)) AS locked', key))[0]), true);
      await b.beginTransaction();
      assert.equal(locked((await b.query(tryShared, key))[0]), false);
      await a.query('SELECT pg_advisory_unlock(CAST(? AS bigint))', key);
      assert.equal(locked((await b.query(tryShared, key))[0]), true);
      await b.rollback();
      console.log('GaussDB ODBC 驱动、重复参数绑定与初始化锁预检通过');
    } finally {
      await b.close();
    }
  } finally {
    await a.close();
  }
}

main().catch(error => { console.error(error.code ?? error.name, '检查 DSN、TLS、驱动和事务锁'); process.exitCode = 1; });
JS
```

### 4.2 Automatic initialization with source startup

Fill in the environment file in the deployment directory as in [Configure the integration environment](#3-configure-the-integration-environment), and prepare a reachable OLTP database and ClickHouse. After the driver, adapter and schema SQL to be integrated are all included in the current source, run the command below in the repository root.

```bash
AGENT_INSIGHT_ENV_FILE="$oltp_dev_dir/.env" bash scripts/start-source.sh "$oltp_dev_dir"
```

`scripts/start-source.sh` runs in the order below.

1. Load the deployment configuration, install the API and Web dependencies, prepare the client installer and build the Web app.
2. Run the repository's `apps/server/src/bootstrap/migrate-observation.ts` to create the platform table structure for OLTP and ClickHouse. When an external database is used, this step connects to the instance prepared earlier.
3. After the initialization succeeds, start the API, wait for `GET /ready` to return success, and then start the Web app.

If the initialization fails, the script exits before it starts the API. Fix the connection, the permissions or the schema SQL, and then run the same startup script again. For the runtime tools and dependencies required by the source startup, see "Source installation" in [Deploy Agent Insight](../how-to/platform/deploy.md).

### 4.3 Automatic initialization with Compose container deployment

Prepare an API image that contains the new adapter, the dialect SQL and the runtime dependencies, and prepare the Web image that goes with it. In the repository root, generate the environment file used for the image deployment.

```bash
oltp_image_dir="$(mktemp -d)"
bash scripts/prepare-deployment-env.sh "$oltp_image_dir/.env" image
```

`x-platform-api.env_file` in `deploy/compose/platform.yaml` is already shared by both processes. If the driver or the DSN is delivered through mounts, keep `platform-data:/data` in the volumes of that shared configuration and add the corresponding read-only mount. Fill in the driver path and the certificate path in the DSN according to the file system inside the container.

In this file, set `AGENT_INSIGHT_API_IMAGE`, `AGENT_INSIGHT_WEB_IMAGE` and the OLTP configuration from [Configure the integration environment](#3-configure-the-integration-environment). The ODBC driver, DSN and CA file must be readable in both the `migrate` and `api` containers. When using the bundled ClickHouse, keep the generated account and password, and leave `CLICKHOUSE_URL` empty. When using an external ClickHouse, set it to an address that the container can reach.

```bash
AGENT_INSIGHT_ENV_FILE="$oltp_image_dir/.env" bash scripts/start-image.sh "$oltp_image_dir"
```

`scripts/start-image.sh` uses the service dependencies in `deploy/compose/platform.yaml` and starts the services in the order below.

1. When using the bundled ClickHouse, Compose starts that service first and waits for its health check to pass. The external OLTP and external ClickHouse are ready before the script is run.
2. Compose runs the one-off `migrate` service from the API image. This service executes `migrate-observation.ts` with the same database configuration as `api` and initializes the table structure of both databases.
3. After `migrate` exits successfully, Compose starts `api`. After the API's `/ready` health check passes, `web` starts. The startup script then waits for the services to be ready and shows the status.

`migrate` is an existing Compose service name in the repository; an exit code of 0 means the initialization is complete. If the initialization fails, Compose stops at this step; at this point, check the logs of the `migrate` service.

### 4.4 Development integration by starting the API directly, with one manual initialization

[End-to-end acceptance from the API](#5-end-to-end-acceptance-from-the-api) starts two API processes directly, so that the port and the instance identifier can be specified for each of them separately. On this integration path, first run the initialization once in the repository root with the same environment file; it prints nothing on success. Then start the two APIs.

```bash
node --env-file="$oltp_dev_dir/.env" --import tsx apps/server/src/bootstrap/migrate-observation.ts
```

To accept the repeated initialization of the same version, you can run the command above once more after the first run succeeds. You can use `SELECT version, checksum FROM agent_insight_schema_migrations ORDER BY version;` to check the registration of the schema scripts. Use the isolated test database to verify the rollback when initialization fails, and that, after the API is started directly, a database whose initialization is not complete makes `/ready` return 503.

### 4.5 Compare tables, indexes and constraints

Reuse the isolated PostgreSQL reference database prepared in [Assemble the empty-database schema scripts from the repository](#22-assemble-the-empty-database-schema-scripts-from-the-repository). If you skipped the standalone export step, prepare another isolated empty PostgreSQL database as the structure reference at this point. Write its connection string as the `OLTP_SCHEMA_REFERENCE_URL` for this comparison, into the test environment file prepared in [Derive a reviewable schema script from the final table structure](#221-derive-a-reviewable-schema-script-from-the-final-table-structure). The target database continues to use `GAUSSDB_ODBC_CONNECTION`. The reference connection string is provided only for the script below; the platform's transactional database is still selected by `STORAGE_TRANSACTIONAL_ADAPTER` and the corresponding connection settings.

Save the following query as `$oltp_dev_dir/oltp-schema-catalog.sql`. It exports the tables, columns, indexes and constraints in the current schema. Use an account that can read the application's object definitions, and confirm that `current_schema()` on both connections returns the respective application schema. The example query uses the system catalogs of PostgreSQL and GaussDB. Other engines use their own system catalogs to produce the same four-column result. [GaussDB system information functions](https://support.huaweicloud.com/intl/zh-cn/centralized-ref-v10-gaussdb/gaussdb-38-0065.html) · [Index catalog](https://support.huaweicloud.com/intl/zh-cn/centralized-ref-v10-gaussdb/gaussdb-38-1236.html) · [Constraint catalog](https://support.huaweicloud.com/intl/zh-cn/centralized-ref-v10-gaussdb/gaussdb-38-1223.html)

```sql
WITH app_tables AS (
  SELECT c.oid AS table_oid, CAST(c.relname AS text) AS table_name
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = current_schema() AND c.relkind IN ('r', 'p')
)
SELECT CAST('table' AS text) AS kind, t.table_name,
       t.table_name AS object_name, CAST('' AS text) AS definition
FROM app_tables t
UNION ALL
SELECT 'column', t.table_name, CAST(a.attname AS text),
       'position=' || CAST(ROW_NUMBER() OVER (PARTITION BY t.table_oid ORDER BY a.attnum) AS text)
       || ' type=' || pg_catalog.format_type(a.atttypid, a.atttypmod)
       || CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE ' NULL' END
       || COALESCE(' DEFAULT ' || pg_catalog.pg_get_expr(d.adbin, d.adrelid), '')
FROM app_tables t
JOIN pg_catalog.pg_attribute a ON a.attrelid = t.table_oid
LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
WHERE a.attnum > 0 AND NOT a.attisdropped
UNION ALL
SELECT 'index', t.table_name, CAST(i.relname AS text),
       CASE WHEN x.indisvalid AND x.indisready THEN '[usable] ' ELSE '[check] ' END
       || pg_catalog.pg_get_indexdef(x.indexrelid)
FROM app_tables t
JOIN pg_catalog.pg_index x ON x.indrelid = t.table_oid
JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid
UNION ALL
SELECT 'constraint', t.table_name, CAST(k.conname AS text),
       CASE WHEN k.convalidated THEN '[validated] ' ELSE '[check] ' END
       || pg_catalog.pg_get_constraintdef(k.oid)
FROM app_tables t
JOIN pg_catalog.pg_constraint k ON k.conrelid = t.table_oid
WHERE k.contype IN ('p', 'u', 'f', 'c', 'x')
ORDER BY 1, 2, 3;
```

Run the script below in the repository root. The first step runs the repository's complete reference plan only in the isolated reference database. It then reads the reference database and the target database in turn, generates the inventories and lists the object differences. For the target database, this step only queries the catalog.

```bash
node --env-file="$oltp_dev_dir/.env" --import tsx --input-type=commonjs - "$oltp_dev_dir" <<'JS'
const assert = require('node:assert/strict');
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { Client } = require('pg');
const { migratePostgres } = require('./packages/core/foundation/storage/adapters/transactional/postgresql/maintenance.ts');
const { readSchemaPlan } = require('./packages/core/foundation/storage/schema/schema-plan.ts');
const { openGaussDb } = require('./packages/core/foundation/storage/adapters/transactional/gaussdb/connection.ts');

const directory = process.argv[2];
const sql = readFileSync(join(directory, 'oltp-schema-catalog.sql'), 'utf8');
const planDir = 'packages/core/foundation/storage/schema/transactional/opengauss/upgrades';

function catalog(rows) {
  const key = row => [row.kind, row.table_name, row.object_name].join('/');
  const entries = new Map(Array.from(rows, raw => {
    const row = Object.fromEntries(Object.entries(raw).map(([k,v]) => [k.toLowerCase(),v]));
    assert.ok(row.kind && row.table_name && row.object_name, '检查目录查询列别名');
    return [key(row), row.definition ?? ''];
  }));
  assert.equal(entries.size, rows.length, '对象标识出现重复');
  assert.ok(entries.has('table/evaluation_datasets/evaluation_datasets'), '检查当前 schema 和目录权限');
  return entries;
}

async function main() {
  const referenceUrl = process.env.OLTP_SCHEMA_REFERENCE_URL;
  const targetDsn = process.env.GAUSSDB_ODBC_CONNECTION;
  assert.ok(referenceUrl && targetDsn, '需要隔离参考库和目标 ODBC 连接配置');
  await migratePostgres(referenceUrl, readSchemaPlan(planDir), async () => {});

  const client = new Client({ connectionString: referenceUrl, connectionTimeoutMillis: 5000 });
  let reference;
  try {
    await client.connect();
    reference = catalog((await client.query(sql)).rows);
  } finally {
    await client.end();
  }
  const target = await openGaussDb(targetDsn);
  let actual;
  try {
    actual = catalog(await target.query(sql));
  } finally {
    await target.close();
  }

  const sortedObject = map => Object.fromEntries([...map.keys()].sort().map(key => [key, map.get(key)]));
  const missing = [...reference.keys()].filter(key => !actual.has(key)).sort();
  const extra = [...actual.keys()].filter(key => !reference.has(key)).sort();
  const changed = [...reference.keys()].filter(key => actual.has(key) && reference.get(key) !== actual.get(key)).sort();
  const report = { missing, extra, changed };
  for (const [file, body] of [
    ['schema-reference.json', sortedObject(reference)],
    ['schema-target.json', sortedObject(actual)],
    ['schema-diff.json', report],
  ]) writeFileSync(join(directory, file), JSON.stringify(body, null, 2) + '\n');

  console.log('缺失', missing.length, '新增', extra.length, '定义差异', changed.length);
  const unusable = [...actual].filter(([,v]) => String(v).startsWith('[check]')).map(([k]) => k);
  if (unusable.length) console.error('未生效的索引或约束', unusable);
  if (missing.length || extra.length || changed.length || unusable.length) process.exitCode = 1;
}

main().catch(error => { console.error(error.code ?? error.name, error.message); process.exitCode = 1; });
JS
```

- **Check the differences item by item.** Compare the two inventories and handle each `missing`, `extra` and `changed` entry. Confirm column types, order, defaults and nullability; index key order, uniqueness, expressions and conditions; and primary keys, foreign key referenced columns and delete actions, unique constraints and check conditions. The default table space, implicit type conversions and automatically generated names in the definitions may differ; record the equivalences in the mapping from [Assemble the empty-database schema scripts from the repository](#22-assemble-the-empty-database-schema-scripts-from-the-repository). If `[check]` appears for an index or a constraint, find out why. For GaussDB, also check `indisusable` on indexes and `consoft` on constraints, and confirm that the expected constraints are actually enforced.
- **Prove that the constraints take effect with data.** Run the positive and negative cases in the table below in the isolated database, and check the result in the success case, the type of error and the state after rollback. When a rule is implemented by a trigger or a similar object, verify the conflict semantics in the same way.
- **Record the acceptance result.** Save the current source commit, both database versions, the three JSON inventories and the reviewed differences. Acceptance requires all of the following: every reference object has an explainable target implementation; the indexes and constraints that should be enabled are all in effect; and the negative cases trigger the expected errors. `/ready` is used to confirm that the required structure is available, while completeness is covered by the object comparison and the behavioral cases above. `tools/compare-transactional-schemas.ts` can be used as a reference for how tables, columns, nullability and primary keys are compared; use the inventories in this section for the complete indexes and constraints.

| Case | Expected result |
| --- | --- |
| Insert the same `observation_trace_tag_bindings` composite primary key twice | The second insert hits a unique conflict. After changing `span_id`, a new binding for the same Trace and tag can be inserted as long as the foreign keys stay valid |
| Insert two administrators in the same project, then insert a regular account | The second administrator is rejected by the conditional uniqueness rule, and the regular account can be inserted |
| Insert a `platform_local_sessions` row that references a nonexistent account | The write is rejected by the foreign key |
| Write `device_command_deliveries.attempt = -1` | The write is rejected by `CHECK (attempt >= 0)` |
| Look at the execution plan with the filter conditions of the evaluation task queue | The required index exists and is valid. Check the plan with a representative amount of data; a sequential scan on an empty table is a normal candidate plan |

### 4.6 Automatically verify that constraints take effect and that failures roll back

Run this after the catalog comparison in [Compare tables, indexes and constraints](#45-compare-tables-indexes-and-constraints). The example below uses the native connection to first verify a valid write in a standalone transaction, and then make the primary key, a unique key, a check constraint and a foreign key fail in turn. Each one is rolled back, and a new connection confirms that no data is left behind. The reference SQLSTATE values correspond to the compatibility mode of the example. If the driver only returns a coarse-grained integrity error, read the driver diagnostics first, identify the specific constraint, and then do the mapping, so that no other error is mistaken for a pass.

```bash
node --env-file="$oltp_dev_dir/.env" --import tsx --input-type=commonjs - <<'JS'
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { openGaussDb, gaussDbState } = require('./packages/core/foundation/storage/adapters/transactional/gaussdb/connection.ts');
const connect = () => openGaussDb(process.env.GAUSSDB_ODBC_CONNECTION);
const project = 'guide-' + randomUUID();
const insert = `INSERT INTO device_command_deliveries
 (project_id,client_id,message_id,request_key,fingerprint,envelope,attempt)
 VALUES (?,?,?,?,?,?,?)`;
const args = (msg,key,n) => [project,'device',msg,key,'a'.repeat(64),'{}',n];
(async()=>{
  for (const [statement,params,expected] of [
    [insert,args('m1','k2',0),'23505'],
    [insert,args('m2','k1',0),'23505'],
    [insert,args('m3','k3',-1),'23514'],
    [`INSERT INTO platform_local_sessions
      (project_id,encoded_digest,username,revision,password_setup,expires_at)
      VALUES (?,?,?,0,FALSE,CURRENT_TIMESTAMP)`,[project,'x'.repeat(43),'missing-user'],'23503'],
  ]) {
    const c=await connect();
    try {
      await c.beginTransaction();
      try {
        await c.query(insert,args('m1','k1',0));
        await assert.rejects(c.query(statement,params),e=>gaussDbState(e)===expected);
      } finally { await c.rollback(); }
    } finally { await c.close(); }
  }
  const check=await connect();
  try {
    const rows=await check.query('SELECT message_id FROM device_command_deliveries WHERE project_id=?',[project]);
    assert.equal(rows.length,0);
    console.log('主键、唯一键、检查约束、外键及回滚通过');
  } finally { await check.close(); }
})().catch(e=>{console.error(gaussDbState(e) ?? e.name);process.exitCode=1;});
JS
```

## 5. End-to-end acceptance from the API

This section applies to any registered transactional engine. The example below uses the direct startup method from [Development integration by starting the API directly, with one manual initialization](#44-development-integration-by-starting-the-api-directly-with-one-manual-initialization). Complete one initialization first, then start the API in two separate terminals; the two instances use the same environment file and share the OLTP database, ClickHouse and the artifact directory. The following assumes that, in every terminal, `oltp_dev_dir` has been set to the directory printed in [Derive a reviewable schema script from the final table structure](#221-derive-a-reviewable-schema-script-from-the-final-table-structure).

```bash
# 终端 A
API_PORT=4310 API_INSTANCE_ID=oltp-a \
  node --env-file="$oltp_dev_dir/.env" --import tsx apps/server/src/bootstrap/http.ts
```

```bash
# 终端 B
API_PORT=4312 API_INSTANCE_ID=oltp-b \
  node --env-file="$oltp_dev_dir/.env" --import tsx apps/server/src/bootstrap/http.ts
```

Run the following script in a third terminal. The script first confirms that both instances are ready, then creates a dataset concurrently with the same idempotency key, and then has B read the version returned jointly by the concurrent requests. It then reports a minimal OTLP Trace through A, and has B read the acceptance receipt and the indexing result. The test data is written to the isolated database.

```bash
node --env-file="$oltp_dev_dir/.env" --input-type=commonjs - <<'JS'
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

const a = 'http://127.0.0.1:4310';
const b = 'http://127.0.0.1:4312';
const base = '/v1/projects/default';
const token = process.env.PLATFORM_BOOTSTRAP_TOKEN;
assert.ok(token, '需要联调环境的 PLATFORM_BOOTSTRAP_TOKEN');

async function request(origin, path, status, options = {}) {
  const response = await fetch(origin + path, {
    ...options,
    headers: { Authorization: 'Bearer ' + token, ...options.headers },
    signal: AbortSignal.timeout(12000),
  });
  const data = await response.json();
  assert.equal(response.status, status, [path, data.code, data.error_id].filter(Boolean).join(' '));
  return data;
}

function post(body, key) {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(body),
  };
}

async function main() {
  assert.equal((await request(a, '/ready', 200)).instanceId, 'oltp-a');
  assert.equal((await request(b, '/ready', 200)).instanceId, 'oltp-b');

  const datasets = base + '/evaluation/datasets';
  const draft = post({
    name: 'OLTP 联调评测集 ' + randomUUID(),
    cases: [{ id: 'probe', input: '返回 OK', expectedOutput: 'OK' }],
  }, randomUUID());
  const [first, replay] = await Promise.all([request(a, datasets, 201, draft), request(b, datasets, 201, draft)]);
  assert.equal(replay.id, first.id);
  assert.equal(replay.digest, first.digest);
  const saved = await request(b, datasets + '/' + first.id + '?revision=' + first.revision, 200);
  assert.equal(saved.digest, first.digest);
  assert.equal(saved.cases[0].expectedOutput, 'OK');

  const traceId = randomBytes(16).toString('hex');
  const start = BigInt(Date.now()) * 1_000_000n;
  const observation = base + '/observation';
  const packet = {
    resourceSpans: [{
      resource: { attributes: [{ key: 'service.name', value: { stringValue: 'oltp-guide' } }] },
      scopeSpans: [{ scope: { name: 'oltp-guide' }, spans: [{
        traceId, spanId: randomBytes(8).toString('hex'), name: 'oltp-smoke', kind: 1,
        startTimeUnixNano: String(start), endTimeUnixNano: String(start + 1000n),
      }] }],
    }],
  };
  const receipt = await request(a, observation + '/traces', 202, post(packet, randomUUID()));
  assert.ok(receipt.receiptId);
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const state = await request(b, observation + '/trace-batches/' + receipt.receiptId, 200);
    assert.notEqual(state.state, 'failed');
    if (state.state === 'indexed') {
      const trace = await request(b, observation + '/traces/' + traceId, 200);
      assert.equal(trace.traceId, traceId);
      console.log('OLTP 双实例幂等写入、跨实例读回和 Trace 索引验证通过');
      return;
    }
    await delay(500);
  }
  assert.fail('30 秒内未完成 Trace 索引');
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
JS
```

## 6. Form a publishable support scope

1. **Adapter unit tests.** Extend `test/UT/core/foundation/storage/sqlite-default.test.ts` to check the selection of the new configuration, missing values and conflicts. For the new engine, verify the following: repeated and out-of-order parameters, literals and quotes, error mapping, read and write transactions, a failure in the middle of a batch execution, an unknown commit result, a session that cannot be used after the transaction ends, and notifications that are sent only after the commit is confirmed.
2. **System tests on the real backend.** Follow the organization of `test/ST/foundation/storage/mariadb-transactions.test.mjs`, and cover creating tables in an empty database, repeated initialization of the same version, two-connection locks, transaction snapshots and rollback on failure. Make the test setup of `test/ST/observation/observation-multi-instance.test.mjs` and `test/ST/foundation/device-commands/device-command-delivery.test.mjs` point to the isolated new database, and verify concurrent requests, task takeover and duplicate delivery. The engine enumeration and the instance startup logic in the existing tests need to be completed for the new backend.
3. **Regression and release.** Run `npm run check:types`, and run `npm test` in the repository root. Record the business operations that have passed, the database version, the driver version and the operating system. All operations declared as supported should pass on that database. The first deployment uses an API and an initializer built from the same source; complete the startup along the corresponding path in [Initialization order of the first deployment](#4-initialization-order-of-the-first-deployment). After you have checked the `/ready` result of each instance, run the two-instance business acceptance.

| Signal | Check first |
| --- | --- |
| The connection or TLS precheck fails | The architecture of the native driver and the driver manager, dynamic libraries, DSN path, account, certificate and network reachability |
| `/health` is normal and `/ready` returns 503 | The schema records, the required tables and the permissions of the transactional database and the analytical database. Correlate the service logs through the `error_id` in the response |
| The SQL executes but the results deviate | Check precisely the number of affected rows, the types of the returned columns, the conflict target, the comparison rules and the lock scope |
| The initialization aborts | Fix the DDL or the permissions according to the failed script and the SQLSTATE, confirm that the transaction has rolled back, and then run the initialization again |
| B cannot take over after A accepts | Check the shared database, artifact directory, background scanning, task leases and expiry reclaim behavior |

The example in this guide has passed the TypeScript contract check in an isolated copy of the source, and parameter binding, repeated initialization of the same version, rollback on failure and the handling of an unknown commit result have been verified with a simulated ODBC connection. The target environment still needs the business statements and the complete schema SQL to be completed, and it becomes part of the platform's support scope only after system tests on the real database.

## Clean up

- Stop the two directly started APIs by pressing `Ctrl+C` in their respective terminals. If you used the startup script or the container deployment, stop the services started this time in their respective way.
- Delete the temporary directories `$oltp_dev_dir` and `$oltp_image_dir`. The `.env` files in both directories contain generated credentials.
- The script in [End-to-end acceptance from the API](#5-end-to-end-acceptance-from-the-api) wrote one dataset and one Trace to the isolated test database. Delete this data or the whole test database according to the test environment's management practice, including the GaussDB test database `insight_gaussdb_dev`, the ClickHouse test database `insight_oltp_dev` and the isolated reference database.
- If needed, remove the test data source `insight_gaussdb_dev` from `odbc.ini`.

## Glossary

| Term | Meaning |
| --- | --- |
| OLTP, transactional database | The platform's transactional storage. It holds accounts, datasets, experiments, task leases and receipts. |
| OTLP | The Trace reporting protocol. This guide uses it to verify that transaction records, background indexing, ClickHouse and file artifacts work together. |
| ODBC, unixODBC, DSN | ODBC is a standard interface for accessing databases. unixODBC is an ODBC driver manager that finds drivers and data sources through `odbcinst.ini` and `odbc.ini`. A DSN is a set of connection information registered in `odbc.ini`; `DSN=insight_gaussdb_dev` in the example connection string refers to it. |
| Compatibility mode | GaussDB's `DBCOMPATIBILITY` setting. The example sets it to `PG` when creating the database, so that the database follows PostgreSQL's syntax behavior and the repository's shared business statements are easier to review. |
| Dialect | Differences in SQL syntax and types between databases. The GaussDB example rewrites the reference plan into its own dialect directory. |
| Reference plan, reference database | The reference plan is the set of schema files under `schema/transactional/opengauss/upgrades/` in the repository, shared by PostgreSQL and openGauss. The reference database is the empty database obtained by running this plan only in an isolated environment; it is used to compare the structure with the target database, and its connection string is in `OLTP_SCHEMA_REFERENCE_URL`. |
| Initialization entry point | In the example, this is `initializeGaussDb()`. It runs the schema plan and writes the version and checksum of each file into the registry table. |
| Registry table | `agent_insight_schema_migrations`. It records the version and checksum of each executed schema script, and it is created by the initialization code. |
| Readiness check | `checkGaussDbReadiness()` first checks that the registry table matches the schema plan, and then queries each key table. The `/ready` endpoint uses it to decide whether the instance can serve; it returns 503 when the initialization is not complete. |
| Advisory lock | An application-level lock provided by the database that is not attached to a specific table. The example takes an exclusive advisory lock during initialization so that only one process creates the tables; a write transaction acquires a shared advisory lock before checking the structure, so it waits for the initialization to finish. |
| Shared lock, exclusive lock | The locks that `lockRows()` places on the rows it finds; depending on the mode, `FOR SHARE` (shared) or `FOR UPDATE` (exclusive) is appended to the statement. An exclusive lock is stricter: other transactions can neither modify these rows nor lock them again. |
| Idempotency key | The value of the `Idempotency-Key` request header. A retry of the same content uses the same idempotency key, and a duplicate request returns the same result. |
| Lease | The occupancy marker that a background instance registers when it claims a task; it has an expiry time. After an instance goes offline, the lease expires and other instances take over through background scanning. |
| Unknown-result state, `STORAGE_COMMIT_UNKNOWN` | When something like a connection drop occurs during the commit phase, the adapter cannot confirm whether the transaction was committed, and the error code it returns is `STORAGE_COMMIT_UNKNOWN`. In this case, do not retry directly; check the business receipt with the existing confirmation process using the original idempotency key. |
| SQLSTATE | The database standard's 5-character error code; for example, `23505` means a unique constraint conflict. The example uses `gaussDbState()` to extract it from a driver error. |
