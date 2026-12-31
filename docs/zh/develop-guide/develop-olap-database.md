# OLAP 数据库适配器开发

[文档中心](../../README.md) · [English](../../en/develop-guide/develop-olap-database.md)

目标是让部署方可以选择新的分析库，由它承担当前 ClickHouse 的观测投影、Trace 浏览、分析统计和清理这几项能力。本文通过一套隔离环境中的首次部署，验证新分析库能否直接替换 ClickHouse。事务库继续提供发布回执、账号归属、删除状态和任务协调，文件产物存储继续保存原始数据和固定快照。

开发前阅读 `AGENTS.md` 和[模块接口与依赖规则](../how-to/platform/refactor-module-boundaries.md)。新增驱动和数据库 SQL 目录之前，先进行评审。本文用 Apache Doris 4.x 的唯一键和顺序列作为一个物理实现的示例；产品的支持范围以实际的验收矩阵为准。

## 开发环境和验收边界

在仓库根目录下用 Bash 和 Node.js 22.13+ 执行 `npm ci`。用源码整包启动平台还需要 Python 3.11+ 和 pip。准备两套隔离的空环境作为对照：一套使用原来的 ClickHouse，另一套只配置新的分析库。两套环境分别使用独立的 OLTP、产物目录和测试账号。[整理新库的建表计划与方言](#2-整理新库的建表计划与方言)可以先在本地验证一张表的读写语义；[装配和首次部署](#3-装配和首次部署)完成所有入口的替换；[证明可以替换](#4-证明可以替换)再用真实数据库验收。示例中的 `doris`、`DORIS_URL` 以及驱动接入代码都需要新增，当前版本没有开箱即用的 Doris 开关。

## 1. 从当前调用链列出替换范围

| 层 | 当前源码 | 新后端必须交付 |
| --- | --- | --- |
| 分析接口 | `packages/core/foundation/storage/interfaces/analytical/store.ts` | 保持查询、追加、删除的发布和重放语义 |
| 连接与初始化 | `packages/core/foundation/storage/adapters/analytical/clickhouse/{http,maintenance}.ts` | 驱动、语句绑定、批写入、连接时限、只读就绪检查和空库初始化 |
| 工厂与配置 | `packages/core/foundation/storage/runtime/platform-runtime.ts`、`apps/server/src/bootstrap/config.ts` | 由 `STORAGE_ANALYTICAL_ADAPTER` 选择工厂、建表计划和初始化实现 |
| Span 投影 | `packages/core/observation/adapters/clickhouse-projection.ts` | 按项目、Trace、Span 和发布回执读写，保留最新行选择、稳定排序、分页和固定版本 |
| 摘要与可见性 | 同模块的 `clickhouse-trace-summaries.ts`、`trace-visibility-projection.ts` | 按摘要修订、可见性代次与检查点读取。向同一代次发布索引后再推进检查点 |
| 浏览与聚合 | `clickhouse-browser-index.ts`、`clickhouse-browser-facts.ts`、`clickhouse-parameters.ts` | Trace 列表、筛选、用量、统计、工具耗时及跨账号可见性 |
| 删除 | `trace-deletion-records.ts` | 先按已授权的事务状态隐藏，将分析数据清理结果按原有回执返回。迟到写入仍受已发布删除状态约束 |
| Server 装配 | `apps/server/src/bootstrap/{http,migrate-observation}.ts` | API 与数据库初始化进程选用同一套 Observation 后端，后者用对应投影执行摘要及可见性初始化 |

当前 `AnalyticalQueryClient.execute()` 的签名看起来是通用的，但各个调用处已经包含了 ClickHouse SQL、`JSONEachRow` 和查询内的外部表。接入不同方言时，要从具名操作或 Observation 的投影契约分派到对应的后端实现。驱动只负责目标数据库的连接和参数绑定。查询原始输入中的项目、账号、发布回执和分页游标，要从可信的请求上下文和 OLTP 中读取，并沿用现有操作的校验。

```bash
rg -n 'AnalyticalQueryClient|registerAnalyticalOperations|createAnalyticalStore' packages/core apps/server/src
rg --files packages/core/foundation/storage/schema/analytical/clickhouse/upgrades | LC_ALL=C sort
rg -n 'JSONEachRow|argMax| FINAL|mutations_sync|summary_versions|checkpoints' packages/core/observation/adapters
```

## 2. 整理新库的建表计划与方言

以现有分析库的七个 SQL 文件作为结构参考。在隔离环境中初始化 ClickHouse 并导出最终的表定义，然后为每张表记录逻辑键、版本、发布条件、取最新行的规则、分区和查询索引。把目标 DDL 放到 `schema/analytical/<引擎>/upgrades/`，确保空库能够完整初始化，同一个版本也能再次运行。初始化入口的代码可以沿用现有的版本和校验和检查逻辑，目标计划记录自己的校验和。

逐个读取 `packages/core/foundation/storage/schema/analytical/clickhouse/upgrades/` 下从 `001-observation.sql` 到 `007-trace-host.sql` 的文件。用目标库目录查询或 `SHOW CREATE TABLE` 保存最终的 DDL，同时核对 `agent_insight_schema_migrations(version, checksum)` 这张由初始化代码创建的登记表。文件名使用不重复的三位编号和小写短横线名称。`readSchemaPlan()` 读取文件后逐项执行，确认目标对象可以查询之后，再写入完成记录。单独启动一个初始化进程，防止并发建表。如果 DDL 是隐式提交的，重试之前先核对已经存在的对象的实际定义。

| 表 | 要保留的语义 |
| --- | --- |
| `observation_spans` | 项目、Trace、Span、回执构成键，同一 Span 可以来自不同回执。读取使用已发布的回执，并按现有排序选择版本 |
| `observation_inference_samples` | 按项目、工作区、账号、来源、采样毫秒及模型保留样本。实现原 30 天 TTL 或配套过期清理，并单独验证边界。当前仓库中此表只有 DDL |
| `observation_trace_summaries` | 同一 Trace 的不同摘要修订可共存，读取只选发布的修订。键还包括 execution_key。skills、agents 及 models、tools 元组数组须可解包、保留空值与顺序。`007-trace-host.sql` 为此表增加了可空列 `trace_host`，新库也要包含 |
| `observation_trace_visibility` | 代次与 Trace 归属分开，按项目、generation、trace_id 保留最大 epoch。owners 的账号、修订与可空 IP 需成组读写 |
| `observation_trace_visibility_checkpoints` | 数据可查后再推进检查点，同一项目和 generation 按 revision = epoch × 2 + ready 取最新，阻止半批投影进入浏览结果 |
| `observation_execution_filter_sets` | 按项目、工作区、账号、筛选集和成员隔离，保留 revision 历史，选择目标版本内最后的 present 值，不能提前折叠掉历史成员 |

按下面的顺序实现并验收。

1. 实现基础驱动、初始化、就绪检查和关闭。目标表名要么固定，要么严格校验；查询值通过驱动参数绑定。保存纳秒、整数序号和摘要时，要避免浮点精度损失。
2. 改写写入和读回。把原来 `ReplacingMergeTree`、`FINAL`、`argMax` 的逻辑行为，用唯一键、版本比较或窗口排序显式地实现出来。对于键相同、版本相同但内容不同的情况，沿用调用方的冲突判定。补齐对空数组、批写中断、并发发布和重复受理这几种情况的处理。
3. 改写查询内的外部参数表。对于小批量的键，可以使用通过参数绑定构造的集合；对于大批量的条件，可以使用带作用域和调用 ID 的受控查询输入表。临时资源要与查询的生命周期绑定，避免跨请求复用其他请求的目录或条件。
4. 改写摘要、筛选、归属过滤、统计和清理。完成数、分位数、错误率、空值和时间边界，先与基准结果对照。对不同引擎的查询计划和延时，另外做压力测试。

### 2.1 小例子：Doris 验证按序号保留新投影

下面在**独立的 Doris 测试库**中创建一张探针表，验证其中一项底层能力。实际的 Span 表需要完整的字段、真实的回执键、发布过滤和清理契约。单副本的属性只用于单节点测试。[Doris 唯一键与顺序列](https://doris.apache.org/docs/4.x/key-features/unique-key/)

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

预期只返回 `2, new`。再重放一次相同的第二版，返回的仍然是一行。接入批量写入时，在调用层跟踪稳定的标签和内容标识。确认目标库中的记录可以查询之后，再发布回执；要覆盖提交已经被受理、但还不可见的情况。[Doris 批量加载与事务](https://doris.apache.org/docs/4.x/key-features/load-transaction/)

### 2.2 小例子：改写 `observation.read-spans`

把下面的代码放到 `packages/core/observation/adapters/doris-projection.ts`。这段代码可以作为 Observation 下的 Doris Span 查询。它只读取调用者已经固定的发布回执，并保持 `latestSpanSql` 中对会话快照和序号的排序语义。写入端按同样的规则从 Span 中提取 `snapshot_end_ns` 和 `snapshot_not_running`：普通 Span 的 `snapshot_end_ns` 为 0，`snapshot_not_running` 为 1。纳秒值以十进制字符串的形式，绑定到足够宽的精确整数列上。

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

在 `observation.read-spans` 处理器的 Doris 分支中使用这个函数，沿用该操作的入参校验，`projectId` 取自已授权的 `context`。分页、详情和摘要也要共用同一个选择规则。用回执不同、Span 相同的数据，验证旧回复晚到时不会替换已有的完成快照。普通 Span 则由序号决定。回执数量很大时，改用有界的关联集合，并保留上面的过滤行为。

### 2.3 把读写逻辑接到同一组字段

在同一个文件中追加下面的行映射。项目、回执和序号来自 `observation.project-spans` 原来的处理器。目标表按数组中的顺序定义 `project_id, trace_id, span_id, receipt_id, sequence_id, snapshot_end_ns, snapshot_not_running, span_json` 这几列，前四列构成复合键。项目列至少要能容纳 128 个字符，Trace 和 Span 分别是 32 位和 16 位十六进制字符串，回执是 36 个字符。序号和纳秒列需要覆盖 UInt64 的取值范围，按引擎选择足够宽的精确数值类型，禁止按字符串排序。JSON 列选用能容纳完整 Span 的文本类型。要验证方言是否支持所选的顺序列类型，超出范围的值必须拒绝。前面的探针表只用来验证乱序行为。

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

在新的投影工厂中，沿用这四项操作的 `parseInput`、`contract` 以及最后的 `createAnalyticalStore` 作用域检查，逐项替换 `handler.run`。

| 操作 | 实现和反例 |
| --- | --- |
| `observation.project-spans` | 分批执行显式列名的八参数 INSERT，参数为 `dorisSpanRow(context.projectId, input.receiptId, input.sequenceId, span)`。保留 `identifyReplay` 的 key、revision、digest。整批可查后才允许 OLTP 发布。模拟在第二批失败并重放 |
| `observation.read-spans` | 返回 `readDorisSpans(query, context.projectId, input.traceIds, input.receiptIds)`。驱动适配层将结果转换为行数组，空集合禁止扩大查询 |
| `observation.span-page` | 先固定可见回执并选最新，再按原游标、limit 和锚点取页。对照原返回的 count、root、sessionTurns、结构提示和统计。覆盖跨页父子、日志框架、工具与子 Agent |
| `observation.related-log-traces` | 逐项复刻当前框架、日志来源、父会话、排除自身和项目过滤。检查跨 Trace 关联和排序 |

下面借助 Node 内置的 SQLite 执行真实的窗口查询，先测试行映射和读回，避免只检查 SQL 字符串。测试中使用的键是缩写，绕过了上层的入参校验。SQLite 只用来验证局部逻辑；Doris 的建表、参数类型、可见性和并发，仍然需要在目标实例上验证。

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

## 3. 装配和首次部署

1. 在 `databaseConfig()` 的分析配置中，增加一个带判别字段的分支，例如 `{adapter:'doris', connectionString}`。在 `.env.example` 中登记 `DORIS_URL=` 和适配器选项。只有 ClickHouse 分支读取并校验 `CLICKHOUSE_URL`。显式选择新库但缺少配置时，应当失败。
2. 在 `platform-runtime.ts` 的 `providers.analytical` 中注册目标工厂，让它从目标目录读取建表计划。把 `migratePlatformStorage()` 中当前只支持 ClickHouse 的分支，改为按已选的分析库分派。工厂的 `check` 校验关键的表、字段和版本。如果驱动的形状不同，把运行时分析端的类型抽到独立的契约中，并保留 ClickHouse 分支。
3. 在 API 入口和初始化入口中共用同一套 Observation 工厂选择逻辑。每种后端都要提供相同的投影、浏览、可见性和删除能力。用 `rg` 逐个核对上面各表中直接使用 ClickHouse 工厂的调用点。
4. 同步修改 `scripts/start-source.sh` 中 ClickHouse 缺省地址的逻辑，以及 `scripts/start-image.sh`、`deploy/compose/platform.yaml` 中配套 ClickHouse 的选择、环境透传、初始化和健康检查依赖。在镜像方式下，要让一次性的初始化进程和 API 使用同一份配置和驱动。准备好外置的 OLAP 之后，源码脚本和 Compose 应当自动完成初始化，然后再启动 API 和 Web。

### 3.1 避免初始化成功后 API 仍走 ClickHouse

- 在 `config.ts` 中保留事务配置的解析。把 `databaseConfig()` 原有的 ClickHouse 必填检查，整体移到 ClickHouse 分支中。显式选择 `doris` 时只读取 `DORIS_URL`，校验协议、主机、库名以及驱动支持的 TLS 选项，并拒绝未知的适配器。不要把完整的连接串写进报错信息。这两条路径都要与 `storageAdapters().analytical` 保持一致。
- 在 `platform-runtime.ts` 中，让 `plans(transactionalAdapter, analyticalAdapter)` 从白名单中选择两个目录，并把这两个参数同时传给 `createPlatformStorage` 和 `migratePlatformStorage`。保留事务引擎原有的协调顺序，只替换分析库的初始化回调。当前 `BuiltinFactories.analytical` 的类型是从 `typeof providers.analytical.clickhouse` 推导出来的；把这一项改为这样的工厂签名：接受统一的配置联合类型，返回统一的存储联合类型。两个工厂都接收同一个联合类型，在函数内部检查判别字段并收窄类型。存储一侧建议使用 `{adapter:'clickhouse',client,check}` 或 `{adapter:'doris',client,check}`，外层返回 `{store,close}`，其中 `close` 关闭连接池并等待正在进行的查询完成。
- 在 `apps/server/src/bootstrap/` 中，统一按 `storage.analytical.adapter` 选择一组工厂，并用 `rg -n 'projector|createTrace.*Projection|analytical:' apps/server/src/bootstrap/{http,migrate-observation}.ts` 核查。API 中的摘要、可见性、Span 投影、浏览索引、删除这五处都要切换。保留浏览索引的账号权限和实验来源回调，以及 `storage.analytical.check`。初始化入口同样选择摘要和可见性，按原来的顺序调用两次 `backfill(context)`，最后调用 `storage.close()`。
- `scripts/start-image.sh` 中的 `deployment_settings` 通过 Compose 环境判断是否附带 ClickHouse。为已登记的外部 Doris 增加一个独立的分支：缺少 URL 时直接失败，并跳过 `--profile bundled-clickhouse`。在共享的 `x-platform-api` 中核对 `env_file` 的透传，并处理 `CLICKHOUSE_URL` 的默认值。不要让 Doris 部署依赖 ClickHouse 的健康检查。默认的 ClickHouse 部署仍然应当能够独立启动。

### 3.2 准备临时配置

示例的部署配置使用一个独立的环境文件。下面的变量要在新适配器接入完成之后使用。

```dotenv
STORAGE_ANALYTICAL_ADAPTER=doris
DORIS_URL=mysql://insight_test:replace_with_encoded_password@doris.example.invalid:9030/insight_olap_test
```

生产环境的连接，按所选的驱动设置身份验证、证书校验和连接超时。部署时一并核对原始产物的存储和事务库的连接。

源码和镜像使用同一个提交，其中包含目标驱动和 SQL。准备部署目录时，源码方式选 `source`，容器方式选 `image`。在仓库根目录执行下面的命令。

```bash
olap_dir=$(mktemp -d)
bash scripts/prepare-deployment-env.sh "$olap_dir/.env" source
mkdir -p "$olap_dir/artifacts"
printf '配置文件 %s\n' "$olap_dir/.env"
```

把[装配和首次部署](#3-装配和首次部署)的两个变量写入临时配置，填入目标地址，并保持 `CLICKHOUSE_URL` 为空。如果是双实例联调，还要把 `SQLITE_PATH` 和 `PLATFORM_ARTIFACT_DIRECTORY` 分别设为本次目录下 `platform.sqlite3` 和 `artifacts` 的实际绝对路径；两个进程在同一台主机上共用这两项。跨主机部署时，改用共享的外部 OLTP 和共享的产物存储。

### 3.3 驱动接入示例

下面的 `packages/core/foundation/storage/adapters/analytical/doris/client.ts` 用仓库已有的 `mariadb` Node 驱动，连接**启用了 TLS 的 MySQL 兼容端点**，作为一个有待验证的驱动方案。先确认目标服务的认证、证书、连接初始化和取消语句与这个驱动兼容。如果目标环境不兼容，就用目标环境的原生 SDK 实现同样的参数绑定和关闭接口。不要复用事务库的 MariaDB 版本检查、会话初始化 SQL 或本地时区转换。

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

临时配置已经在 [准备临时配置](#32-准备临时配置)中创建。使用可信的 CA，凭据中的特殊字符要做 URL 编码。在同一个测试库中执行[整理新库的建表计划与方言](#2-整理新库的建表计划与方言)的探针 SQL，然后运行下面的脚本。驱动返回的 BIGINT 可能是 bigint 类型，下面的脚本按十进制文本进行比较。驱动验证通过后，在 Observation 适配器中把 `(sql, params) => db.run(sql, params)` 传给 `readDorisSpans`；写入也通过 `db.run` 绑定同一个行映射。生产环境的实现要给每个查询加上结果形状检查，按错误类型控制重试，并在平台关闭时调用 `db.close()`。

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

### 3.4 首次启动和双实例准备

先在外部目标库中准备好空数据库、权限和连接。下面三种方式任选其一，以免发生端口冲突。

1. **源码启动**。执行 `AGENT_INSIGHT_ENV_FILE="$olap_dir/.env" bash scripts/start-source.sh "$olap_dir"`。脚本会依次安装依赖并构建、自动初始化两个库和索引、启动 API 并等待 `/ready`、启动 Web。
2. **容器部署**。另外新建一个空目录，用上面的 `image` 模式生成配置，指定新的 API 镜像、Web 镜像，以及容器可以访问的目标库。执行 `AGENT_INSIGHT_ENV_FILE="$olap_dir/.env" bash scripts/start-image.sh "$olap_dir"`。启动顺序是：一次性的 `migrate` 成功退出 → API 就绪 → Web 启动。查看 Compose 的服务状态和初始化日志，确认没有启动配套的 ClickHouse。
3. **直接双实例联调**。只有在跳过启动脚本时，才手动执行下面的命令。先在一个终端中完成初始化。然后在 A、B 两个终端中分别执行对应的命令；每个终端都要先把 `olap_dir` 设为 [准备临时配置](#32-准备临时配置)打印的配置文件所在的目录。两次初始化应留下完全相同的版本和校验和。

```bash
node --env-file="$olap_dir/.env" --import tsx apps/server/src/bootstrap/migrate-observation.ts
# 终端 A
API_PORT=4310 API_INSTANCE_ID=olap-a node --env-file="$olap_dir/.env" --import tsx apps/server/src/bootstrap/http.ts
# 终端 B
API_PORT=4312 API_INSTANCE_ID=olap-b node --env-file="$olap_dir/.env" --import tsx apps/server/src/bootstrap/http.ts
```

## 4. 证明可以替换

```bash
npm run check:types
node --import tsx --test test/UT/core/observation/trace-summary-versions.test.ts test/UT/core/observation/trace-visibility-projection.test.ts test/UT/core/observation/trace-browser-visibility.test.ts test/UT/core/observation/trace-browser-candidates.test.ts
```

### 4.1 跨实例写入与固定快照

按[首次启动和双实例准备](#34-首次启动和双实例准备)中第 3 种方式直接启动两个实例，然后在第三个终端中设置同一个 `olap_dir`，再运行下面的脚本。这里使用平台的批次 API `/observation/traces`，调用后需要取得它返回的 202 回执。标准 OTLP 接口成功时返回 200，不能用来轮询这个回执。这个测试只在隔离部署中使用引导凭据。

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

### 4.2 与原实现对照

定义好新后端的测试装配之后，以 `test/ST/observation/observation-multi-instance.test.mjs` 为基准。现有测试会自行启动 ClickHouse，并使用与之配套的查询夹具，因此需要扩展装配，才能直接选择新库。用同一批固定的 OTLP 数据、同一套 OLTP 授权和相同的筛选参数，分别运行两个后端。验收时至少记录下面几项结果。

- 写入、可见性、Span 详情和固定修订快照的结果一致。半批失败和两实例重放的情况不需要重复计数。
- 项目和账号隔离、生效的删除标志、删除后迟到的上报、分页游标和聚合结果一致。
- 从只配置了目标 OLAP 的环境启动，初始化成功并且 `/ready` 通过。在同一环境中验证：缺表、无法连接和超时的情况下，启动或就绪检查能够暴露失败。
- 记录对象覆盖情况、查询结果差异和关键路径的延时。示例中的序号探针只覆盖了单表乱序写入的语义；能否完整替换，以真实数据库和两实例的业务结果为准。

| 失败表现 | 排查顺序 |
| --- | --- |
| 仍报 `CLICKHOUSE_URL is required` | 检查配置解析是否先进入了原分支，初始化与 API 是否来自同一构建 |
| 批次受理后一直未索引 | 依次核对工作租约、批写可见性、摘要发布及 visibility 检查点，关联 receiptId 和 error_id |
| 详情正确但列表为空 | 用同一账号检查所有权、摘要修订、代次、筛选集合和时间窗，避免用管理员结果代替普通用户结果 |
| 同一 Trace 显示旧内容 | 检查纳秒精度、运行态标识和序号排序，确认查询先限制已发布回执再选最新 |

## 清理

- 直接启动的实例，在各自的终端中按 `Ctrl+C` 停止。用启动脚本或容器部署启动的，按各自的方式停止本次启动的服务。
- 删除联调目录 `$olap_dir`。其中的 `.env` 含有生成的凭据。
- 删除 Doris 测试库中的探针表 `insight_olap_projection_probe`。测试库本身按测试环境的管理方式处理。

## 术语

| 术语 | 含义 |
| --- | --- |
| OLAP、分析库 | 保存观测数据并承担查询和统计的数据库，当前实现为 ClickHouse。 |
| OLTP、事务库 | 保存发布回执、账号归属、删除状态和任务协调的数据库。 |
| 观测投影 | 把观测数据按分析库的表结构写入并读回的适配器，分为 Span、摘要、可见性、浏览和删除等几组。每种分析库后端都要提供相同的投影。 |
| 批次 | 一次上报的一组 Span。平台受理批次后返回发布回执。 |
| 发布回执 | 批次受理后返回的标识。查询只读取已发布回执对应的数据，同一个 Span 可以来自不同的回执。 |
| `identifyReplay` | 写入操作用回执 ID、序号和内容摘要标识一次写入，用来识别重复的调用是否为同一次重放。 |
| 摘要修订 | 一条 Trace 摘要的版本。同一 Trace 的不同摘要修订可以共存，读取时只选已发布的修订。 |
| 固定快照 | 按某个摘要修订冻结下来的 Trace 视图。之后 Trace 继续变化，快照内容不变。 |
| 回填 | 初始化入口调用摘要投影和可见性投影的 `backfill(context)`，为已有的 Trace 补算摘要和可见性数据。 |
| 可见性代次 | 一个项目的可见性数据所属的回填批次。开始回填时开启新的代次。 |
| epoch | 项目内每次可见性变化时递增的计数。同一 Trace 只保留最大 epoch 的归属记录。 |
| 检查点 | 记录某个代次下到哪个 epoch 为止的数据已经写完并可查询。数据可查后再推进检查点，阻止半批投影进入浏览结果。 |
| 建表计划 | 某个库按顺序执行的 SQL 迁移文件列表。读取 `readSchemaPlan()` 时记录每个文件的版本和校验和。 |
| 方言 | 目标数据库在 SQL 语法和类型上的差异。 |
| 工作租约 | 后台实例领取批次时在事务库登记的占用标记。租约到期且未续租时，该实例的处理结果会被丢弃。 |
