# OLAP database adapter development

[Documentation](../../README.md) · [简体中文](../../zh/develop-guide/develop-olap-database.md)

The goal is to let deployers choose a new analytical database that takes over the current ClickHouse capabilities: observability projections, Trace browsing, analytical statistics and cleanup. This guide verifies through an isolated first deployment whether the new database can replace ClickHouse directly. The transactional database keeps providing publication receipts, account ownership, deletion state and task coordination, and the file artifact store keeps saving raw data and pinned snapshots.

Before you start, read `AGENTS.md` and [Develop and review modules in the frontend/backend refactor](../how-to/platform/refactor-module-boundaries.md). New drivers and database SQL directories go through review before they are added. This guide uses the unique key and sequence columns of Apache Doris 4.x as one example of a physical implementation; the product support range is defined by the actual acceptance matrix.

## Development environment and acceptance boundary

In the repository root, use Bash and Node.js 22.13+ to run `npm ci`. Starting the full source package also requires Python 3.11+ and pip. Prepare two isolated empty environments for comparison: one with the original ClickHouse and one configured with only the new analytical database. The two environments use separate OLTP databases, artifact directories and test accounts. [Prepare the schema plan and dialect of the new database](#2-prepare-the-schema-plan-and-dialect-of-the-new-database) can first verify the read and write semantics of one table locally; [Assemble and deploy for the first time](#3-assemble-and-deploy-for-the-first-time) completes the replacement of all entry points; [Prove that the replacement works](#4-prove-that-the-replacement-works) then runs acceptance against a real database. The `doris` adapter, `DORIS_URL` and the driver integration code in the example all need to be added; the current version has no out-of-the-box Doris switch.

## 1. List the replacement scope from the current call chain

| Layer | Current source | What the new backend must deliver |
| --- | --- | --- |
| Analytical interface | `packages/core/foundation/storage/interfaces/analytical/store.ts` | Keep the publication and replay semantics of queries, appends and deletes |
| Connection and initialization | `packages/core/foundation/storage/adapters/analytical/clickhouse/{http,maintenance}.ts` | Driver, statement binding, batch writes, connection timeouts, a read-only readiness check and empty-database initialization |
| Factory and configuration | `packages/core/foundation/storage/runtime/platform-runtime.ts`, `apps/server/src/bootstrap/config.ts` | Select the factory, schema plan and initialization implementation through `STORAGE_ANALYTICAL_ADAPTER` |
| Span projection | `packages/core/observation/adapters/clickhouse-projection.ts` | Read and write by project, Trace, Span and publication receipt; keep latest-row selection, stable ordering, pagination and pinned versions |
| Summaries and visibility | The same module's `clickhouse-trace-summaries.ts` and `trace-visibility-projection.ts` | Read by summary revision, visibility generation and checkpoint. Advance the checkpoint only after publishing the index to the same generation |
| Browsing and aggregation | `clickhouse-browser-index.ts`, `clickhouse-browser-facts.ts`, `clickhouse-parameters.ts` | Trace lists, filters, usage, statistics, tool durations and cross-account visibility |
| Deletion | `trace-deletion-records.ts` | Hide data first according to the authorized transactional state, and return the cleanup result of the analytical data with the original receipt. Late writes are still constrained by the published deletion state |
| Server assembly | `apps/server/src/bootstrap/{http,migrate-observation}.ts` | The API and the database initialization process use the same Observation backend; the latter runs summary and visibility initialization through the matching projections |

The signature of the current `AnalyticalQueryClient.execute()` looks generic, but its call sites already contain ClickHouse SQL, `JSONEachRow` and external tables inside queries. When integrating a different dialect, dispatch from the named operations or the Observation projection contracts to the matching backend implementation. The driver only handles the connection and parameter binding for the target database. The project, account, publication receipt and pagination cursor in the raw query input must be read from the trusted request context and the OLTP database, following the validation of the existing operations.

```bash
rg -n 'AnalyticalQueryClient|registerAnalyticalOperations|createAnalyticalStore' packages/core apps/server/src
rg --files packages/core/foundation/storage/schema/analytical/clickhouse/upgrades | LC_ALL=C sort
rg -n 'JSONEachRow|argMax| FINAL|mutations_sync|summary_versions|checkpoints' packages/core/observation/adapters
```

## 2. Prepare the schema plan and dialect of the new database

Use the seven SQL files of the existing analytical database as the structural reference. Initialize ClickHouse in an isolated environment and export the final table definitions. Then record, for each table, the logical key, the version, the publication condition, the rule for taking the latest row, the partitioning and the query indexes. Put the target DDL in `schema/analytical/<engine>/upgrades/`, and make sure an empty database is fully initialized and that the same version can be run again. The code of the initialization entry point can reuse the existing version and checksum check logic; the target plan records its own checksums.

Read the files from `001-observation.sql` through `007-trace-host.sql` under `packages/core/foundation/storage/schema/analytical/clickhouse/upgrades/` one by one. Save the final DDL with catalog queries of the target database or `SHOW CREATE TABLE`, and also check `agent_insight_schema_migrations(version, checksum)`, the ledger table created by the initialization code. File names use a unique three-digit number and a lowercase hyphenated name. After `readSchemaPlan()` reads the files, execute them one by one, and write the completion record only after confirming that the target object can be queried. Start a separate initialization process to prevent concurrent table creation. If the DDL commits implicitly, check the actual definition of the existing objects before retrying.

| Table | Semantics to preserve |
| --- | --- |
| `observation_spans` | The project, Trace, Span and receipt form the key; the same Span can come from different receipts. Reads use published receipts and select the version with the existing ordering |
| `observation_inference_samples` | Samples are kept by project, workspace, account, source, sampling millisecond and model. Implement the original 30-day TTL or a matching expiry cleanup, and verify the boundary separately. In the current repository this table has only DDL |
| `observation_trace_summaries` | Different summary revisions of the same Trace can coexist, and reads select only the published revision. The key also includes execution_key. The tuple arrays skills, agents and models, tools must be unpackable and keep nulls and order. `007-trace-host.sql` adds the nullable column `trace_host` to this table; the new database must include it too |
| `observation_trace_visibility` | Generations are stored separately from Trace ownership; keep the largest epoch by project, generation and trace_id. The account, revision and nullable IP in owners are read and written as a group |
| `observation_trace_visibility_checkpoints` | Advance the checkpoint only after the data is queryable. For the same project and generation, take the latest by revision = epoch × 2 + ready. This keeps half-written batches of projections out of browsing results |
| `observation_execution_filter_sets` | Isolate by project, workspace, account, filter set and member. Keep the revision history and select the last present value within the target version; do not fold away historical members early |

Implement and verify in the order below.

1. Implement the basic driver, initialization, readiness check and shutdown. Either fix the target table names or validate them strictly, and bind query values through driver parameters. Avoid floating-point precision loss when storing nanoseconds, integer sequence numbers and digests.
2. Rewrite the writes and read-back. Express the logical behavior of `ReplacingMergeTree`, `FINAL` and `argMax` explicitly through unique keys, version comparison or window ordering. For content that differs but has the same key and version, keep the caller's conflict decision. Complete the handling of empty arrays, interrupted batch writes, concurrent publication and duplicate acceptance.
3. Rewrite the external parameter tables used inside queries. For a small number of keys, use a collection built through parameter binding; for a large number of conditions, use a controlled query input table with a scope and a call ID. Tie temporary resources to the query's life cycle, and do not reuse the catalog or conditions of another request across requests.
4. Rewrite summaries, filters, ownership filters, statistics and cleanup. First compare completion counts, quantiles, error rates, null values and time boundaries against the baseline results. Run a separate load test for the query plans and latency of the different engine.

### 2.1 Small example: verify in Doris that the newer projection is kept by sequence number

The following creates a probe table in a **separate Doris test database** to verify one low-level capability. The real Span table needs complete fields, real receipt keys, publication filters and the cleanup contract. The single-replica property is used only for single-node testing. [Doris unique key and sequence column](https://doris.apache.org/docs/4.x/key-features/unique-key/)

```sql
CREATE TABLE IF NOT EXISTS insight_olap_projection_probe (
  project_id VARCHAR(64) NOT NULL,
  trace_id VARCHAR(32) NOT NULL,
  span_id VARCHAR(16) NOT NULL,
  receipt_id VARCHAR(36) NOT NULL,
  sequence_id BIGINT NOT NULL,
  label VARCHAR(32)
)
UNIQUE KEY(project_id, trace_id, span_id, receipt_id)
DISTRIBUTED BY HASH(trace_id) BUCKETS 1
PROPERTIES (
  "replication_num" = "1",
  "enable_unique_key_merge_on_write" = "true",
  "function_column.sequence_col" = "sequence_id"
);

INSERT INTO insight_olap_projection_probe VALUES
  ('fixture','00000000000000000000000000000001','0000000000000001','fixture-receipt',2,'new');
INSERT INTO insight_olap_projection_probe VALUES
  ('fixture','00000000000000000000000000000001','0000000000000001','fixture-receipt',1,'old');
SELECT sequence_id, label FROM insight_olap_projection_probe WHERE project_id = 'fixture';
```

Only `2, new` is expected. Replay the same second version again; the result is still one row. When integrating batch writes, track stable labels and content identifiers at the call layer. Publish the receipt only after confirming that the records in the target database are queryable, and cover the case where the commit has already been accepted but is not visible yet. [Doris batch loading and transactions](https://doris.apache.org/docs/4.x/key-features/load-transaction/)

### 2.2 Small example: rewrite `observation.read-spans`

Put the code below in `packages/core/observation/adapters/doris-projection.ts`. This code can serve as the Doris Span query under Observation. It reads only the publication receipts that the caller has already pinned, and keeps the ordering semantics for session snapshots and sequence numbers in `latestSpanSql`. The write side extracts `snapshot_end_ns` and `snapshot_not_running` from the Span by the same rule: for an ordinary Span, `snapshot_end_ns` is 0 and `snapshot_not_running` is 1. Nanosecond values are bound as decimal strings to an exact integer column that is wide enough.

```ts
import type { ObservationSpan } from '../interfaces/trace-service';

type DorisSpanQuery = (
  sql: string, params: readonly string[],
) => Promise<readonly { span_json: string }[]>;

export async function readDorisSpans(
  query: DorisSpanQuery,
  projectId: string,
  traceIds: readonly string[],
  receiptIds: readonly string[],
): Promise<ObservationSpan[]> {
  if (traceIds.length === 0 || receiptIds.length === 0) return [];
  const marks = (values: readonly string[]) => values.map(() => '?').join(',');
  const rows = await query(`
    SELECT span_json FROM (
      SELECT trace_id, span_id, span_json, ROW_NUMBER() OVER (
        PARTITION BY trace_id, span_id
        ORDER BY snapshot_end_ns DESC, snapshot_not_running DESC, sequence_id DESC
      ) AS row_rank
      FROM observation_spans
      WHERE project_id = ? AND trace_id IN (${marks(traceIds)})
        AND receipt_id IN (${marks(receiptIds)})
    ) candidates
    WHERE row_rank = 1
    ORDER BY trace_id, span_id
  `, [projectId, ...traceIds, ...receiptIds]);
  return rows.map(row => JSON.parse(row.span_json) as ObservationSpan);
}
```

Use this function in the Doris branch of the `observation.read-spans` handler. Keep that operation's input validation, and take `projectId` from the authorized `context`. Pagination, details and summaries must share the same selection rule. Use the same Span under different receipts to verify that a late-arriving old response does not replace an existing completion snapshot. For ordinary Spans, the sequence number decides. When the number of receipts is large, switch to a bounded association collection and keep the filtering behavior above.

### 2.3 Connect reads and writes to the same columns

Append the row mapping below to the same file. The project, receipt and sequence number come from the original `observation.project-spans` handler. The target table defines the columns `project_id, trace_id, span_id, receipt_id, sequence_id, snapshot_end_ns, snapshot_not_running, span_json` in the order of the array; the first four columns form the composite key. The project column holds at least 128 characters, Trace and Span are 32 and 16 hexadecimal characters, and the receipt is 36 characters. The sequence number and nanosecond columns must cover the range of UInt64; choose an exact numeric type that is wide enough for the engine, and never sort them as strings. Use a text type that can hold a complete Span for the JSON column. Verify that the dialect supports the chosen sequence column type, and reject values that are out of range. The probe table above is only used to verify out-of-order behavior.

```ts
export function dorisSpanRow(project: string, receipt: string, seq: string, span: ObservationSpan) {
  const a = span.attributes;
  const snapshot = a['agent_insight.session_turn'] === true || a['agent_insight.session_root'] === true;
  const end = span.endTimeUnixNano ?? '0';
  const ns = snapshot && /^\d{1,20}$/.test(end) && BigInt(end) <= 18446744073709551615n ? end : '0';
  return [project, span.traceId, span.spanId, receipt, seq, ns,
    snapshot && a.traceStatus === 'running' ? 0 : 1, JSON.stringify(span)] as const;
}
```

In the new projection factory, keep the `parseInput` and `contract` of the four operations as well as the final `createAnalyticalStore` scope check, and replace `handler.run` one by one.

| Operation | Implementation and counterexamples |
| --- | --- |
| `observation.project-spans` | Run eight-parameter INSERTs with explicit column names in batches, with parameters from `dorisSpanRow(context.projectId, input.receiptId, input.sequenceId, span)`. Keep the key, revision and digest of `identifyReplay`. Allow OLTP publication only after the whole batch is queryable. Simulate a failure in the second batch and replay it |
| `observation.read-spans` | Return `readDorisSpans(query, context.projectId, input.traceIds, input.receiptIds)`. The driver adapter layer converts the result into an array of rows. An empty collection must never widen the query |
| `observation.span-page` | First pin the visible receipts and select the latest rows, then take the page with the original cursor, limit and anchor. Compare count, root, sessionTurns, structure hints and statistics with the original return values. Cover parent-child relationships across pages, logging frameworks, tools and sub-agents |
| `observation.related-log-traces` | Reproduce the current framework, log source, parent session, self-exclusion and project filters item by item. Check cross-Trace associations and ordering |

The following uses Node's built-in SQLite to run real window queries, so that the row mapping and read-back are tested first instead of only checking SQL strings. The keys used in the test are abbreviated and bypass the upper-layer input validation. SQLite verifies only the local logic; Doris table creation, parameter types, visibility and concurrency still need to be verified on the target instance.

```bash
node --import tsx --input-type=commonjs - <<'JS'
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { dorisSpanRow, readDorisSpans } = require('./packages/core/observation/adapters/doris-projection.ts');
const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE observation_spans(
  project_id TEXT, trace_id TEXT, span_id TEXT, receipt_id TEXT, sequence_id INTEGER,
  snapshot_end_ns INTEGER, snapshot_not_running INTEGER, span_json TEXT,
  PRIMARY KEY(project_id,trace_id,span_id,receipt_id))`);
const trace='a'.repeat(32), id='b'.repeat(16);
const query = async(sql,params)=>db.prepare(sql).all(...params);
const put = (project,receipt,seq,end,status) => db.prepare('INSERT INTO observation_spans VALUES(?,?,?,?,?,?,?,?)')
  .run(...dorisSpanRow(project,receipt,String(seq),{traceId:trace,spanId:id,name:receipt,
    startTimeUnixNano:'1',endTimeUnixNano:end,attributes:{'agent_insight.session_turn':true,traceStatus:status}}));
put('p','done',1,'9007199254740993','ok');
put('p','late',2,'9007199254740992','ok');
put('p','running',3,'9007199254740993','running');
put('p','unpublished',4,'9007199254740994','ok');
put('other','done',5,'9007199254740995','ok');
(async()=>{
  const read=ids=>readDorisSpans(query,'p',[trace],ids);
  assert.deepEqual(await read([]),[]);
  assert.deepEqual((await read(['done','late','running'])).map(x=>x.name),['done']);
  assert.equal((await read(['late']))[0].name,'late');
  assert.equal((await read(['done','unpublished']))[0].name,'unpublished');
  console.log('项目隔离、发布过滤、纳秒比较与完成态优先通过');
})().catch(e=>{ console.error(e); process.exitCode=1; }).finally(()=>db.close());
JS
```

## 3. Assemble and deploy for the first time

1. In the analytical configuration of `databaseConfig()`, add a branch with a discriminant field, for example `{adapter:'doris', connectionString}`. Register `DORIS_URL=` and the adapter option in `.env.example`. Only the ClickHouse branch reads and validates `CLICKHOUSE_URL`. Selecting the new database explicitly without the required configuration should fail.
2. Register the target factory in `providers.analytical` in `platform-runtime.ts`, and make it read the schema plan from the target directory. Change the `migratePlatformStorage()` branch, which is currently limited to ClickHouse, so that it dispatches by the selected analytical database. The factory's `check` validates the key tables, columns and version. If the driver has a different shape, extract the runtime's analytical types into a separate contract, and keep the ClickHouse branch.
3. Share one Observation factory selection logic between the API entry point and the initialization entry point. Each backend must provide the same projection, browsing, visibility and deletion capabilities. Use `rg` to check, one by one, the call sites listed in the tables above that use the ClickHouse factory directly.
4. Update the default ClickHouse address logic in `scripts/start-source.sh`, and the selection, environment passthrough, initialization and health-check dependency of the bundled ClickHouse in `scripts/start-image.sh` and `deploy/compose/platform.yaml`. In the image, make the one-off initialization process and the API use the same configuration and driver. After the external OLAP database is prepared, the source script and Compose should initialize automatically and then start the API and Web app.

### 3.1 Avoid the API still using ClickHouse after initialization succeeds

- In `config.ts`, keep the parsing of the transactional configuration. Move the ClickHouse required-field check that `databaseConfig()` currently has into the ClickHouse branch as a whole. When `doris` is selected explicitly, read only `DORIS_URL`, validate the protocol, host, database name and the TLS options the driver supports, and reject unknown adapters. Do not write the complete connection string into error messages. Both paths must be consistent with `storageAdapters().analytical`.
- In `platform-runtime.ts`, make `plans(transactionalAdapter, analyticalAdapter)` select both directories from an allowlist, and pass these two arguments to both `createPlatformStorage` and `migratePlatformStorage`. Keep the transactional engine's original coordination order and replace only the analytical initialization callback. Currently the type of `BuiltinFactories.analytical` is inferred from `typeof providers.analytical.clickhouse`. Change that item to a factory signature that accepts a unified configuration union and returns a unified store union. Both factories receive the same union, check the discriminant field inside the function and narrow the type. On the store side, use `{adapter:'clickhouse',client,check}` or `{adapter:'doris',client,check}`, and return `{store,close}` from the outer layer, where `close` closes the pool and waits for in-flight queries to finish.
- In `apps/server/src/bootstrap/`, select a set of factories uniformly by `storage.analytical.adapter`, and check this with `rg -n 'projector|createTrace.*Projection|analytical:' apps/server/src/bootstrap/{http,migrate-observation}.ts`. Five places in the API must all switch: summaries, visibility, Span projection, the browsing index and deletion. Keep the browsing index's account permission and experiment source callbacks, and keep `storage.analytical.check`. The initialization entry point selects summaries and visibility the same way, calls `backfill(context)` twice in the original order, and finally calls `storage.close()`.
- `deployment_settings` in `scripts/start-image.sh` decides whether ClickHouse is bundled through the Compose environment. Add a separate branch for the registered external Doris: fail directly when the URL is missing, and skip `--profile bundled-clickhouse`. In the shared `x-platform-api`, check the `env_file` passthrough and handle the default value of `CLICKHOUSE_URL`. Do not make a Doris deployment depend on the ClickHouse health check. The default ClickHouse deployment should still be able to start on its own.

### 3.2 Prepare a temporary configuration

The example deployment configuration uses a separate environment file. The variables below are used after the new adapter has been integrated.

```dotenv
STORAGE_ANALYTICAL_ADAPTER=doris
DORIS_URL=mysql://insight_test:replace_with_encoded_password@doris.example.invalid:9030/insight_olap_test
```

For production connections, set authentication, certificate validation and the connection timeout according to the selected driver. As part of the deployment, also check the raw artifact store and the transactional database connection.

The source and the image use the same commit, which includes the target driver and SQL. When preparing the deployment directory, choose `source` for the source code and `image` for containers. Run the following command from the repository root.

```bash
olap_dir=$(mktemp -d)
bash scripts/prepare-deployment-env.sh "$olap_dir/.env" source
mkdir -p "$olap_dir/artifacts"
printf '配置文件 %s\n' "$olap_dir/.env"
```

Write the two variables from [Assemble and deploy for the first time](#3-assemble-and-deploy-for-the-first-time) into the temporary configuration, fill in the target address, and keep `CLICKHOUSE_URL` empty. For a two-instance development run, also set `SQLITE_PATH` and `PLATFORM_ARTIFACT_DIRECTORY` to the actual absolute paths of `platform.sqlite3` and `artifacts` under the directory created in this run; on the same host, the two processes share these two items. When deploying across hosts, use a shared external OLTP database and a shared artifact store instead.

### 3.3 Driver integration sample

The following `packages/core/foundation/storage/adapters/analytical/doris/client.ts` uses the repository's existing `mariadb` Node driver to connect to a **TLS-enabled MySQL-compatible endpoint**, as a driver candidate that still needs to be verified. First confirm that the target service's authentication, certificates, connection initialization and statement cancellation are compatible with this driver. If the target environment is not compatible, implement the same parameter binding and close interface with the native SDK of that environment. Do not reuse the transactional database's MariaDB version check, session initialization SQL or local time zone conversion.

```ts
import { createPool } from 'mariadb';

export function createDorisClient(value: string) {
  const url = new URL(value);
  const database = url.pathname.slice(1);
  if (url.protocol !== 'mysql:' || !url.hostname || !url.username || !url.password ||
      !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(database) || url.search || url.hash || url.port === '0') {
    throw Error('Invalid DORIS_URL');
  }
  const pool = createPool({
    host: url.hostname.replace(/^\[|\]$/g,''), port: Number(url.port || 9030),
    user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database,
    ssl: { rejectUnauthorized: true }, connectionLimit: 4,
    connectTimeout: 5000, acquireTimeout: 5000, queryTimeout: 15000,
    multipleStatements: false, bigIntAsNumber: false, decimalAsNumber: false,
  });
  async function run(sql: string, params: readonly (string | number)[] = []) {
    const conn = await pool.getConnection();
    try { return await conn.query(sql, [...params]); }
    finally { await conn.release(); }
  }
  return { run, close: () => pool.end() };
}
```

The temporary configuration was created in [Prepare a temporary configuration](#32-prepare-a-temporary-configuration). Use a trusted CA, and URL-encode special characters in the credentials. Run the probe SQL from [Prepare the schema plan and dialect of the new database](#2-prepare-the-schema-plan-and-dialect-of-the-new-database) in the same test database, then run the script below. BIGINT values returned by the driver may be of type bigint, so the script below compares them as decimal text. After the driver is verified, pass `(sql, params) => db.run(sql, params)` to `readDorisSpans` in the Observation adapter; writes also bind the same row mapping through `db.run`. A production implementation adds a result shape check to every query, controls retries by error type, and calls `db.close()` when the platform shuts down.

```bash
node --env-file="$olap_dir/.env" --import tsx --input-type=commonjs - <<'JS'
const assert = require('node:assert/strict');
const { createDorisClient } = require('./packages/core/foundation/storage/adapters/analytical/doris/client.ts');
const db = createDorisClient(process.env.DORIS_URL);
(async()=>{
  const rows = await db.run('SELECT sequence_id, label FROM insight_olap_projection_probe WHERE project_id=?',['fixture']);
  assert.equal(rows.length,1);
  assert.equal(String(rows[0].sequence_id),'2');
  assert.equal(rows[0].label,'new');
  console.log('驱动连接、参数查询和乱序写入验证通过');
})().catch(e=>{console.error(e.code ?? e.name);process.exitCode=1;}).finally(()=>db.close());
JS
```

### 3.4 First start and two-instance preparation

First prepare an empty database, permissions and a connection on the external target database. Choose one of the three methods below, so that the ports do not conflict.

1. **Source start**. Run `AGENT_INSIGHT_ENV_FILE="$olap_dir/.env" bash scripts/start-source.sh "$olap_dir"`. The script installs dependencies and builds, initializes both databases and the indexes automatically, starts the API and waits for `/ready`, and then starts the Web app.
2. **Container deployment**. Create another empty directory, generate the configuration in the `image` mode above, and specify the new API image, the Web image and a target database reachable from the containers. Run `AGENT_INSIGHT_ENV_FILE="$olap_dir/.env" bash scripts/start-image.sh "$olap_dir"`. The startup order is: the one-off `migrate` exits successfully → the API becomes ready → the Web app starts. Check the Compose service status and the initialization logs, and confirm that the bundled ClickHouse is not started.
3. **Direct two-instance development run**. Run the commands below manually only when you skip the startup scripts. First complete the initialization in one terminal. Then run the matching commands in terminals A and B; in each terminal, first set `olap_dir` to the directory of the configuration file printed in [Prepare a temporary configuration](#32-prepare-a-temporary-configuration). Two initializations should leave exactly the same versions and checksums.

```bash
node --env-file="$olap_dir/.env" --import tsx apps/server/src/bootstrap/migrate-observation.ts
# 终端 A
API_PORT=4310 API_INSTANCE_ID=olap-a node --env-file="$olap_dir/.env" --import tsx apps/server/src/bootstrap/http.ts
# 终端 B
API_PORT=4312 API_INSTANCE_ID=olap-b node --env-file="$olap_dir/.env" --import tsx apps/server/src/bootstrap/http.ts
```

## 4. Prove that the replacement works

```bash
npm run check:types
node --import tsx --test test/UT/core/observation/trace-summary-versions.test.ts test/UT/core/observation/trace-visibility-projection.test.ts test/UT/core/observation/trace-browser-visibility.test.ts test/UT/core/observation/trace-browser-candidates.test.ts
```

### 4.1 Cross-instance writes and pinned snapshots

Start two instances directly as in method 3 of [First start and two-instance preparation](#34-first-start-and-two-instance-preparation), then set the same `olap_dir` in a third terminal and run the script below. This uses the platform batch API `/observation/traces`; after calling it, you need to obtain the 202 receipt it returns. The standard OTLP endpoint returns 200 on success and cannot be used to poll that receipt. This test uses bootstrap credentials only in an isolated deployment.

```bash
node --env-file="$olap_dir/.env" --input-type=commonjs - <<'JS'
const assert = require('node:assert/strict');
const {randomUUID,randomBytes}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const token=process.env.PLATFORM_BOOTSTRAP_TOKEN;
assert.ok(token);
const a='http://127.0.0.1:4310', b='http://127.0.0.1:4312';
const root='/v1/projects/default/observation';
async function call(base,path,status,body,key) {
  const r=await fetch(base+path,{method:body?'POST':'GET',signal:AbortSignal.timeout(12000),
    headers:{Authorization:'Bearer '+token,...(body && {'Content-Type':'application/json','Idempotency-Key':key})},
    body:body && JSON.stringify(body)});
  const data=await r.json();
  assert.equal(r.status,status,[path,data.code,data.error_id].filter(Boolean).join(' '));
  return data;
}
async function wait(id){
  for(let i=0;i<60;i++){
    const r=await call(b,root+'/trace-batches/'+id,200);
    if(r.state==='indexed') return;
    assert.notEqual(r.state,'failed');
    await delay(500);
  }
  assert.fail('索引超时 '+id);
}
(async()=>{
  for(const base of [a,b]) assert.equal((await call(base,'/ready',200)).status,'ready');
  const traceId=randomBytes(16).toString('hex'), parent=randomBytes(8).toString('hex');
  const now=BigInt(Date.now())*1000000n;
  const packet=(spanId,parentSpanId)=>({resourceSpans:[{resource:{attributes:[
    {key:'service.name',value:{stringValue:'olap-probe'}}]}, scopeSpans:[{scope:{name:'guide'},spans:[{
      traceId,spanId,parentSpanId,name:'probe',kind:1,startTimeUnixNano:String(now),
      endTimeUnixNano:String(now+1000n)}]}]}]});
  const key=randomUUID(), p=packet(parent), route=root+'/traces';
  const r=await call(a,route,202,p,key);
  assert.equal((await call(b,route,202,p,key)).receiptId,r.receiptId);
  await wait(r.receiptId);
  const path=route+'/'+traceId, first=await call(b,path,200);
  assert.equal(first.spans.length,1);
  const snap=path+'/snapshots', rev={revision:first.revision}, sk=randomUUID();
  const frozen=await call(a,snap,201,rev,sk);
  const child=packet(randomBytes(8).toString('hex'),parent);
  await call(b,route,409,child,key);
  await wait((await call(b,route,202,child,randomUUID())).receiptId);
  const second=await call(a,path,200);
  assert.equal(second.spans.length,2);
  assert.notEqual(second.revision,first.revision);
  assert.deepEqual(await call(b,snap,201,rev,sk),frozen);
  await call(b,snap,409,rev,randomUUID());
  console.log(traceId,'重放、冲突、跨实例读取和固定快照通过');
})().catch(e=>{ console.error(e); process.exitCode=1; });
JS
```

### 4.2 Compare with the original implementation

After defining the test setup for the new backend, use `test/ST/observation/observation-multi-instance.test.mjs` as the baseline. The existing test starts ClickHouse itself and uses the query fixtures that go with it, so the setup must be extended to select the new database directly. Run both backends with the same pinned OTLP batch, the same OLTP authorization and the same filter parameters. Record at least the following results in the acceptance.

- The results of writes, visibility, Span details and pinned revision snapshots are consistent. Half-batch failures and replays across two instances are not counted twice.
- Project and account isolation, effective deletion flags, reports that arrive late after deletion, pagination cursors and aggregate results are consistent.
- Start from an environment configured with only the target OLAP database: initialization succeeds and `/ready` passes. In the same environment, verify that when a table is missing, the database is unreachable or a timeout occurs, startup or the readiness check exposes the failure.
- Record object coverage, query result differences and the latency of the critical path. The sequence-number probe in the example covers only the out-of-order write semantics of one table; whether the replacement is complete is judged by the real database and the two-instance business results.

| Failure | Where to look, in order |
| --- | --- |
| `CLICKHOUSE_URL is required` is still reported | Check whether configuration parsing entered the original branch first, and whether initialization and the API come from the same build |
| A batch is accepted but never indexed | Check the work lease, batch write visibility, summary publication and the visibility checkpoint in that order, correlating receiptId and error_id |
| Details are correct but the list is empty | With the same account, check ownership, summary revisions, generations, filter sets and the time window; do not substitute an administrator's results for a regular user's results |
| The same Trace shows old content | Check nanosecond precision, the running-state flag and sequence ordering, and confirm that the query restricts to published receipts first and then selects the latest rows |

## Clean up

- For instances started directly, press `Ctrl+C` in their respective terminals. For those started with a startup script or container deployment, stop the services started in this run in the corresponding way.
- Delete the development directory `$olap_dir`. Its `.env` contains generated credentials.
- Delete the probe table `insight_olap_projection_probe` in the Doris test database. Handle the test database itself according to the test environment's management practice.

## Glossary

| Term | Meaning |
| --- | --- |
| OLAP, analytical database | The database that stores observability data and handles queries and statistics. The current implementation is ClickHouse. |
| OLTP, transactional database | The database that stores publication receipts, account ownership, deletion state and task coordination. |
| Observation projection | The adapters that write observability data to and read it from the analytical database's tables. They come in several groups: Span, summary, visibility, browsing and deletion. Each analytical backend must provide the same projections. |
| Batch | A group of Spans reported at one time. The platform returns a publication receipt after it accepts a batch. |
| Publication receipt | The identifier returned after a batch is accepted. Queries read only the data that belongs to published receipts, and the same Span can come from different receipts. |
| `identifyReplay` | The write operation identifies one write by receipt ID, sequence number and content digest, which is used to tell whether a repeated call is a replay of the same write. |
| Summary revision | The version of a Trace summary. Different summary revisions of the same Trace can coexist, and reads select only the published revision. |
| Pinned snapshot | A Trace view frozen at a particular summary revision. The Trace can keep changing afterwards while the snapshot content stays the same. |
| Backfill | The initialization entry point calls `backfill(context)` on the summary projection and the visibility projection to compute summaries and visibility data for existing Traces. |
| Visibility generation | The backfill batch that a project's visibility data belongs to. A new generation starts when a backfill begins. |
| epoch | A counter that increases each time the visibility of a project changes. Only the ownership record with the largest epoch is kept for each Trace. |
| Checkpoint | A record of the epoch up to which the data of a generation has been fully written and is queryable. The checkpoint is advanced only after the data is queryable, which keeps half-written batches of projections out of browsing results. |
| Schema plan | The ordered list of SQL migration files executed for a database. When `readSchemaPlan()` reads them, it records the version and checksum of each file. |
| Dialect | The differences of the target database in SQL syntax and types. |
| Work lease | The claim that a background instance records in the transactional database when it takes a batch. If the lease expires without being renewed, the instance's results for that batch are discarded. |
