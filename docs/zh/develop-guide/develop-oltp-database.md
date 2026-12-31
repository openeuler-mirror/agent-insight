# OLTP 数据库适配器开发

[文档中心](../../README.md) · [English](../../en/develop-guide/develop-oltp-database.md)

本文先给出一套适用于不同数据库引擎的开发流程，再以 **GaussDB 集中式 V2.0-10.x 的厂商 ODBC 驱动**为例，独立地接入一次。开发者可以把示例中的连接、参数绑定、SQL 方言和初始化锁替换为目标数据库的实现，并沿用本文的装配步骤、事务契约和验收脚本。本文覆盖首次部署的完整过程：从在空库中建表，到实例就绪，再到业务读写。

**如何使用示例**。在仓库根目录使用 Bash 和 Node.js 22.13+。[示例方案与文件](#2-示例方案与文件)给出独立的连接、初始化和事务实现。完整的表结构需要按目标引擎生成；示例没有附带一套已经在 GaussDB 上验收过的全库 SQL。建议按章节顺序进行：

1. 先完成[从仓库整理空库建表脚本](#22-从仓库整理空库建表脚本)的对象清单和[配置联调](#3-配置联调)的环境准备。
2. 再完成驱动预检、空库初始化和目录对比。启动方式只走[源码启动自动初始化](#42-源码启动自动初始化)、[Compose 容器部署自动初始化](#43-compose-容器部署自动初始化)或[直接启动 API 的开发联调，手动初始化一次](#44-直接启动-api-的开发联调手动初始化一次)中的一种。
3. 最后做双实例联调，[从 API 做端到端验收](#5-从-api-做端到端验收)以直接启动两个 API 为例。

接入其他引擎时，可先按[任意 OLTP 数据库的接入流程](#1-任意-oltp-数据库的接入流程)完成能力表和接入点设计，再以[示例方案与文件](#2-示例方案与文件)的实现为骨架，最后沿用[从 API 做端到端验收](#5-从-api-做端到端验收)和[形成可发布的支持范围](#6-形成可发布的支持范围)中的验收步骤。

OLTP 是平台的事务存储，承载账号、评测集、实验、任务租约和回执。OTLP 是 Trace 上报协议，本文用它验证事务记录、后台索引、ClickHouse 和文件产物能够协同工作。

## 1. 任意 OLTP 数据库的接入流程

开发前阅读 `AGENTS.md`、[模块接口与依赖规则](../how-to/platform/refactor-module-boundaries.md)和 `design/platform/frontend-backend-separation/Agent-Insight前后端重构方案.md` 第 5.2 节。为目标引擎记录版本、兼容模式、架构、驱动版本、部署方式和支持范围。新增的适配器目录和建表 SQL 目录，要先按仓库要求评审，通过后再创建。

| 步骤 | 修改位置 | 完成标准 |
| --- | --- | --- |
| 配置连接 | `apps/server/src/bootstrap/config.ts`、`.env.example` | 新适配器有稳定的标识和专用的连接配置。API 与初始化入口采用同一套选择规则。其他事务库的配置与它互斥；显式选中它但缺少连接信息时，启动失败 |
| 接入驱动 | `packages/core/foundation/storage/adapters/transactional/<引擎>/` | 确认认证、TLS、连接时限和语句时限、参数绑定、结果类型和 SQLSTATE。用对应运行环境中的实际驱动验证 |
| 实现会话 | `interfaces/transactional/session.ts`、`runtime/statements.ts` | 实现 `TransactionRunner`、只读快照、写事务、行锁和批执行。通过 `readSqlBinding()` 取得可信的语句和参数。事务回调中的语句共用同一条连接 |
| 补齐业务 SQL | 对应业务模块的 `adapters/` 与 Foundation 数据库适配器 | 保持具名操作、参数、结果和授权范围不变；多处复用的方言处理放在 Foundation 中。仅个别语句有差异时，为这些语句提供精确的 SQL 绑定 |
| 编写建表脚本和就绪检查 | `schema/transactional/<引擎>/upgrades/` 和相应的 Foundation 适配器 | 空库可以建立完整结构；同一版本重复运行时，只校验已有的记录。就绪探针能够识别不完整的结构 |
| 接入部署入口 | `packages/core/foundation/storage/runtime/platform-runtime.ts` | 注册 `providers.transactional`，为目标库选择建表计划，并配置 `migratePlatformStorage()`。提供 `runner`、`check`、`listenForWork`，以及关闭连接的行为 |
| 验证与交付 | `test/UT/core/foundation/storage/`、`test/ST/foundation/storage/` 及现有业务 ST | 先证明数据库契约，再跑两实例业务联调。声明经过验证的引擎版本、驱动版本和部署形态 |

现有的 MariaDB 接入可以作为独立引擎的参照。其中 `session.ts` 管理连接和事务，`dialect.ts` 和 `returning.ts` 处理语句，`database.ts` 和 `baseline.ts` 管理表结构、就绪检查和方言映射。对应的测试在 `test/ST/foundation/storage/mariadb-transactions.test.mjs`。

### 1.1 逐项核对事务和 SQL

先用下列搜索定位语句定义、容器适配和业务调用，再按业务模块记录每项操作的验证结果。优先覆盖账号、评测集、实验、诊断和设备任务的关键写入。

```bash
rg -l 'defineStatement\(' packages/core
rg -n 'registerTransactions\(|lockRows\(|executeMany\(' packages/core
rg -n 'ON CONFLICT|RETURNING|FOR UPDATE|FOR SHARE|SKIP LOCKED|::jsonb' packages/core
```

| 特性 | 如何接到现有契约 |
| --- | --- |
| 参数和结果 | 把目录里的 `$n` 转为目标驱动的参数占位符，按出现顺序绑定，允许同一参数重复出现。测试 NULL、布尔值、Unicode、JSON、数组、二进制、UTC 时间及超大整数。核对 `WriteResult.rows` 和 `affectedRows` |
| 冲突和行锁 | 验证指定唯一约束上的冲突、带版本条件的更新，以及共享锁和排他锁。空结果不能保护首次创建，需要唯一键或等价的数据库协调机制。缺少原生 `RETURNING` 时，把取键、锁定、更新和回读放在同一个事务中 |
| 原子性和错误 | `executeMany()` 中任何一条语句失败，都会让整批回滚。把驱动错误映射为 `StorageTransactionFailure`。提交结果不明时保留 `STORAGE_COMMIT_UNKNOWN`，用原来的操作编号核对业务回执 |
| 初始化保护 | 首次部署由单个进程建表。初始化期间，适配器使用数据库级的排他保护；写事务先取得共享保护，再检查结构。DDL 会隐式提交的引擎应当记录初始化状态，让只建了部分表的实例保持未就绪状态 |
| 后台通知 | 先持久化任务和租约，再通知消费者。按引擎能力，选择数据库通知，或者进程内通知加定时扫描；验证多实例接手、重连后补查，以及回滚时不唤醒消费者 |
| 结构登记与失败检测 | 初始化成功后记录各建表脚本的版本和校验和。验证在空库、同版本重跑、缺表、缺约束和初始化中断这几种情况下的就绪结果 |

## 2. 示例方案与文件

示例使用的链路是 `Node.js → node-odbc → unixODBC → GaussDB 厂商 ODBC 驱动`。数据库采用 PG SQL 兼容模式，方便审查公共的业务语句。连接、参数绑定、事务、建表和就绪检查由新的 GaussDB 适配器实现。[GaussDB ODBC 接口与驱动](https://support.huaweicloud.com/centralized-devg-v10-gaussdb/gaussdb-42-0021.html) · [IBM node-odbc](https://github.com/IBM/node-odbc/blob/v2.6.0/README.md)

| 文件 | 职责 |
| --- | --- |
| `packages/core/foundation/storage/adapters/transactional/gaussdb/connection.ts` | 加载 ODBC、绑定参数、解析 SQLSTATE |
| 同目录 `database.ts` | 实现空库初始化、初始化锁和结构就绪检查 |
| 同目录 `session.ts` | 实现事务会话、结果映射和本地通知 |
| `packages/core/foundation/storage/schema/transactional/gaussdb/upgrades/` | 放构建完整 GaussDB 表结构所需的 SQL |
| `apps/server/src/bootstrap/config.ts`、`packages/core/foundation/storage/runtime/platform-runtime.ts` | 登记示例标识 `gaussdb` 和 `GAUSSDB_ODBC_CONNECTION` |

这个示例的每次事务使用一条独立的连接，便于确认回滚和连接隔离。上生产前，按实际的并发量验证建立连接的开销。如果需要连接池，要覆盖断链丢弃、事务状态复位、会话参数初始化和停机释放这几种情况。

### 2.1 连接与参数绑定

在 GaussDB 的构建环境中，安装目标架构的厂商驱动，以及它要求的 unixODBC。项目评审通过后，可以用 `npm install --save-optional --save-exact odbc@2.6.0` 把示例使用的 Node 绑定登记到依赖和锁文件中。按该版本的安装说明，处理原生模块的构建或预编译包。运行时，只在 GaussDB 的连接入口加载原生模块。[node-odbc 2.6.0](https://github.com/IBM/node-odbc/releases/tag/v2.6.0) · [GaussDB Linux ODBC 数据源配置](https://support.huaweicloud.com/intl/zh-cn/centralized-devg-v10-gaussdb/gaussdb-42-0982.html)

下面是 `connection.ts`。参数重排用于仓库中的具名业务语句；建表 DDL 由下一节的初始化入口单独运行。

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

数组示例绑定的是一维标量数组，依赖调用 SQL 中已有的 `::varchar[]` 这类明确类型。其他形状应在对应语句中显式编码。测试 `RETURNING` 的结果列、`bigint` 的精度、时间戳和连接端的字符集。如果 ODBC 返回的结果列类型与业务契约有差异，在适配器中按列元数据或按具名语句进行转换。对于包含裸 `?` 运算符、嵌套注释等额外语法的业务 SQL，优先提供精确的语句实现和测试。示例绑定器处理的是上面代码中所示的常见引用和占位符。

### 2.2 从仓库整理空库建表脚本

以当前提交运行后得到的完整 OLTP 结构为准。先在仓库根目录列出 PostgreSQL 和 openGauss 共用的参考计划。目录名 `opengauss` 沿用现有实现的命名，PostgreSQL 和 openGauss 适配器都读取这个目录。GaussDB 示例仍通过厂商 ODBC 初始化自己的方言目录。

```bash
rg --files packages/core/foundation/storage/schema/transactional/opengauss/upgrades -g '*.sql' | LC_ALL=C sort
```

1. **按完整计划核对结构。** 按文件名顺序执行全部文件，得到参考库（见[对照表、索引和约束](#45-对照表索引和约束)）。靠前的文件创建表，靠后的文件可能添加列、更换主键或增补索引。以实际写入数据库后的对象为准；文件编号中的空档沿用仓库的现状。ClickHouse 对应的目录是 `schema/analytical/clickhouse/upgrades/`，由现有的分析库入口初始化。
2. **为目标引擎编写 SQL。** 在已评审的 `schema/transactional/<引擎>/upgrades/` 中放入目标库可以执行的 `NNN-description.sql`。可以逐个文件改写，也可以把最终结构整理成一套首次建表脚本。按依赖关系安排顺序：先创建被引用的表和键，再创建依赖它们的表、外键和二级索引。内联约束和后置的 `ALTER TABLE` 都要计入。对参考计划中的 `INSERT`、`UPDATE` 和过程块，逐条判断它是只作用于已有的业务行，还是会留下空库也需要的固定记录、对象或默认值。用参考空库中的实际结果核对这些取舍。
3. **记录方言映射。** 每个参考对象都对应一个目标对象或等价实现。对字段长度、时间精度、NULL 与空字符串、排序规则、索引列顺序、表达式和条件、外键的更新与删除动作，逐项核对。如果某个引擎用生成列、触发器或辅助表来保证同一约束，在映射中列出这些对象和它们的验证用例，并一并纳入新库的建表计划。核验时，补充这些对象的目录查询或定义清单。现有 MariaDB 对条件唯一性的实现，可以参考 `schema/transactional/mariadb/upgrades/066-conditional-uniqueness.sql`。
4. **在隔离空库执行目标脚本。** 让初始化入口使用目标目录。仓库的 `readSchemaPlan()` 按文件名排序，并按文件内容计算校验和。首次初始化后，把登记表与目标目录逐项对照，再核对数据库中实际生效的结构。方言 SQL 和参考 SQL 的校验和，分别与各自的计划比对。

以链路标签绑定为例：参考计划中的 `009-observation-trace-tags.sql` 创建 `observation_trace_tag_bindings`，`072-execution-tags.sql` 增加 `span_id varchar(16) NOT NULL DEFAULT ''` 并重建主键。把这些整理成一次建表时，主键采用最终的顺序 `(project_id, workspace_id, principal_id, trace_id, span_id, tag_id)`，同时保留两条级联删除外键和 `observation_trace_tag_binding_catalog_idx`。另一类容易遗漏的是 `066-conditional-uniqueness.sql` 中的条件唯一索引，需要保留这个索引的业务键和生效条件。

#### 2.2.1 从最终表结构得到一段可审查的建表脚本

先在隔离参考库执行仓库计划，再用配套的 `pg_dump` 导出结构。结果保存在下面准备的临时目录中。

在仓库根目录准备一个独立的环境文件，并保留生成的引导令牌。[首次部署的初始化顺序](#4-首次部署的初始化顺序)和[从 API 做端到端验收](#5-从-api-做端到端验收)的预检和验收脚本也会读取这个文件。执行前，确认已经把原生绑定登记到依赖和锁文件中。安装后，在实际的 API 环境和初始化环境中各运行一次 `node -e "require('odbc'); console.log('ODBC loaded')"`，应当输出 `ODBC loaded`。可选依赖构建失败时，仅凭 npm 安装成功，不能证明驱动已经就绪。

```bash
npm ci
oltp_dev_dir="$(mktemp -d)"
bash scripts/prepare-deployment-env.sh "$oltp_dev_dir/.env" source
mkdir -p "$oltp_dev_dir/artifacts"
printf '环境文件 %s\n产物目录 %s\n' "$oltp_dev_dir/.env" "$oltp_dev_dir/artifacts"
```

在环境文件中加上 `OLTP_SCHEMA_REFERENCE_URL`。它只用于核对参考空库，禁止指向业务库。

下面的 `PGSERVICE` 是开发者预先配置好的**隔离参考库**的连接服务名，请替换为本机的名称。也可以在配置好 `PGHOST`、`PGPORT`、`PGDATABASE`、`PGUSER` 和私有口令文件之后，去掉 `PGSERVICE=insight_reference` 前缀。参考库可以先单独建好；目标库还没有建表时，不需要运行[对照表、索引和约束](#45-对照表索引和约束)的目标查询。先用下面的脚本只初始化参考库。脚本的连接信息从测试配置的 `OLTP_SCHEMA_REFERENCE_URL` 读取，成功时输出参考计划的文件数。`pg_dump` 成功时没有输出。请确认这两种连接方式指向同一个数据库和 schema。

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

如果应用 schema 不是 public，改用实际的名称。把导出文件作为核对的底稿，筛掉客户端元命令、所有权、参考库专用的设置，以及初始化器自己维护的登记表。检查独立的序列、列默认值和序列归属，按目标库的能力转换自增、布尔、二进制和时间类型。结构导出不含数据，固定记录按前面的步骤另行核对。参考目录的文件数和最终对象数以实际目录结果为准。

以第 009、072 号文件合并后的绑定表为例：先创建 `observation_trace_tag_targets` 和 `observation_trace_tags` 及其主键。下面的片段只放入目标计划一次。列顺序沿用最后追加 span_id 之后的结果。如果已经直接按最终状态建表，就不再执行原来修改主键的语句。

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

### 2.3 空库初始化与就绪检查

下面的 `example` 只用来演示分隔符，不加入业务的建表计划。每个文件必须至少有一条非空语句。在 GaussDB 初始化 SQL 文件中，在完整的顶层语句之间插入独立的 `-- agent-insight:statement` 行。示例通过 ODBC 每次查询只执行一条语句，所以初始化入口按这个标记把文件拆成单条语句，再逐条执行；过程体和字符串中的分号不影响拆分。现有的 MariaDB 适配器按分号拆分，并用 `DELIMITER` 行切换分隔符。例如：

```sql
CREATE TABLE example (id varchar(32) PRIMARY KEY, state varchar(10) NOT NULL);
-- agent-insight:statement
CREATE INDEX example_state ON example (state);
```

把下面的代码保存为 `database.ts`。使用目标引擎的咨询锁函数，保证只有一个进程执行初始化。初始化所用的 DDL 和脚本记录在同一个事务中提交。实例就绪前核对完整的建表记录；写事务在共享锁的保护下再次核对。示例采用事务式 DDL，请在目标库上验证：建表失败时，表和记录能够一同回滚。[GaussDB 咨询锁参考](https://support.huaweicloud.com/centralized-ref-v10-gaussdb/gaussdb-38-0075.html)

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

就绪查询要按目标引擎实际使用的关键对象补齐；完整的表结构按[对照表、索引和约束](#45-对照表索引和约束)对照验收。

### 2.4 实现事务会话

下面是 `session.ts`。它的公开形状与现有的 Foundation 运行时相同。通知只在成功提交后发布给本实例；其他实例通过持久任务、租约和已有的定时扫描接手。通过可注入的 `open`，可以在单元测试中验证事务顺序和失败语义。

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

优先验证实际驱动返回的状态码、超时、约束名，以及连接断开时的提交结果。对于依赖指定约束名的业务，需要用驱动诊断或目标引擎的目录查询来保留约束的身份。如果目标驱动返回 `08xxx`、`40003` 等结果不明状态，继续使用现有的原幂等键确认流程。

### 2.5 把新实现接到两个启动入口

在 `apps/server/src/bootstrap/config.ts` 的 `databaseConfig()` 中，把从 `const postgres` 到 `const transactional` 的事务配置块替换为下面的代码。沿用原有的 ClickHouse 配置和末尾的返回值。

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

在 `packages/core/foundation/storage/runtime/platform-runtime.ts` 中完成下面四项修改。

1. 导入 `createGaussDbRunner` 和 `initializeGaussDb`，它们分别来自 `../adapters/transactional/gaussdb/session` 和 `../adapters/transactional/gaussdb/database`。在 `TransactionalDatabase` 的外置适配器类型中加入 `'gaussdb'`。
2. 在 `plans()` 中用 `const dialect = adapter === 'sqlite' || adapter === 'gaussdb' ? adapter : 'opengauss';` 选择方言目录。
3. 在 `providers.transactional` 中增加下面的工厂。

```ts
    gaussdb({ database, schema }: TransactionConfig) {
      if (database.adapter !== 'gaussdb') throw new Error('Expected a GaussDB database');
      return createGaussDbRunner<WorkspaceContext>(database.connectionString, schema);
    },
```

4. 在 `migratePlatformStorage()` 中，在 MariaDB 分支之后、末尾的 `else` 之前，增加下面的分支。

```ts
  } else if (database.adapter === 'gaussdb') {
    await initializeGaussDb(database.connectionString, schema.transactional, migrateAnalytics);
```

## 3. 配置联调

在 `.env.example` 中加入 `GAUSSDB_ODBC_CONNECTION=`，登记 `gaussdb`。同步修改部署文档和配置文档。如果交付方式包括离线安装包，更新 `scripts/deploy-offline.sh` 等处的适配器白名单和环境文件生成逻辑。把 unixODBC、厂商驱动、DSN 配置和 CA 文件同时提供给 API 和初始化进程。按实际的镜像架构验证原生库可以加载。

使用隔离的事务测试库和角色，创建一个应用可用的空 schema，并确认初始化进程和 API 访问的是同一个 schema。GaussDB 示例的建库语句如下。其他引擎使用各自的数据库和用户创建语法。[GaussDB CREATE DATABASE](https://support.huaweicloud.com/centralized-ref-v10-gaussdb/gaussdb-38-0247.html)

```sql
CREATE DATABASE insight_gaussdb_dev
  WITH OWNER = insight_owner ENCODING = 'UTF8' DBCOMPATIBILITY = 'PG';
```

按对应版本的厂商文档，在运行用户可读的 `odbcinst.ini` 中登记驱动，在 `odbc.ini` 中登记数据源 `insight_gaussdb_dev`。填写驱动路径、主机、端口和数据库名，使用厂商支持的证书和身份验证配置，并限制数据源配置文件的访问权限。用 `odbcinst -j` 核对实际读取的位置。部署文件、终端历史和测试日志中应当避免暴露真实凭据。[GaussDB ODBC 连接手册](https://support.huaweicloud.com/intl/zh-cn/centralized-devg-v10-gaussdb/gaussdb-42-0982.html)

在 [从最终表结构得到一段可审查的建表脚本](#221-从最终表结构得到一段可审查的建表脚本)准备的环境文件中写入下面的配置。请使用实际的 DSN、测试账号、ClickHouse 库和绝对路径；两个 API 实例和初始化进程读取的是同一份配置。对于连接串中含有分号或大括号的凭据，按 ODBC 管理器的规则加引号。如果云实例的安全组有访问限制，按最小范围开放实际 API 和初始化进程的来源。[GaussDB 安全组配置](https://support.huaweicloud.com/usermanual-gaussdb/gaussdb_01_171.html)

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

清空其他外置库的连接配置和分项配置。ClickHouse 可以复用隔离的测试服务，或者按[部署 Agent Insight](../how-to/platform/deploy.md)中的方式运行仓库 Compose 的 ClickHouse 服务。确保测试账号有创建所需数据库对象的权限。

## 4. 首次部署的初始化顺序

标准的源码启动和标准的容器部署，都会由启动脚本自动调用数据库初始化。只有跳过启动脚本、直接启动 API 做开发联调时，才需要先手动运行一次初始化。外置 OLTP 的数据库实例、空库、账号和权限，要在运行平台启动脚本之前准备好。

### 4.1 驱动预检

下面的预检直接通过 ODBC 验证连接、数据库身份、参数绑定，以及两条连接之间的锁互斥。对于其他引擎，替换连接入口和两种锁语句，保留相同的断言。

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

### 4.2 源码启动自动初始化

按[配置联调](#3-配置联调)在部署目录中填写环境文件，并准备好可以访问的 OLTP 和 ClickHouse。等要接入的驱动、适配器和建表 SQL 都已纳入当前源码之后，在仓库根目录运行下面的命令。

```bash
AGENT_INSIGHT_ENV_FILE="$oltp_dev_dir/.env" bash scripts/start-source.sh "$oltp_dev_dir"
```

`scripts/start-source.sh` 按下面的顺序执行。

1. 加载部署配置，安装 API 和 Web 依赖，准备客户端安装包并构建 Web。
2. 运行仓库的 `apps/server/src/bootstrap/migrate-observation.ts`，为 OLTP 和 ClickHouse 建立平台表结构。使用外置数据库时，这一步连接前面已准备好的实例。
3. 初始化成功后启动 API，等待 `GET /ready` 返回成功，再启动 Web。

初始化失败时，脚本会在启动 API 之前退出。修正连接、权限或建表 SQL 后，再运行同一个启动脚本。源码启动所需的运行工具和依赖，见[部署 Agent Insight](../how-to/platform/deploy.md)中的「源码安装」。

### 4.3 Compose 容器部署自动初始化

准备一个包含新适配器、方言 SQL 和运行依赖的 API 镜像，并准备与之配套的 Web 镜像。在仓库根目录生成用于镜像部署的环境文件。

```bash
oltp_image_dir="$(mktemp -d)"
bash scripts/prepare-deployment-env.sh "$oltp_image_dir/.env" image
```

`deploy/compose/platform.yaml` 中的 `x-platform-api.env_file` 已经由两个进程共用。如果驱动或 DSN 通过挂载的方式交付，要在该共享配置的 volumes 中保留 `platform-data:/data`，再加上对应的只读挂载。DSN 中的驱动路径和证书路径，按容器内的文件系统填写。

在这个文件中设置 `AGENT_INSIGHT_API_IMAGE`、`AGENT_INSIGHT_WEB_IMAGE` 以及[配置联调](#3-配置联调)的 OLTP 配置。ODBC 驱动、DSN 和 CA 文件必须在 `migrate` 和 `api` 两个容器内都可以读取。使用配套 ClickHouse 时，保留已生成的账号和密码，把 `CLICKHOUSE_URL` 留空。使用外置 ClickHouse 时，把它设为容器可以访问的地址。

```bash
AGENT_INSIGHT_ENV_FILE="$oltp_image_dir/.env" bash scripts/start-image.sh "$oltp_image_dir"
```

`scripts/start-image.sh` 使用 `deploy/compose/platform.yaml` 中的服务依赖，按下面的顺序启动。

1. 使用配套 ClickHouse 时，Compose 先启动该服务并等待健康检查通过。外置 OLTP 和外置 ClickHouse 在执行脚本前准备就绪。
2. Compose 用 API 镜像运行一次性的 `migrate` 服务；该服务使用与 `api` 一致的数据库配置执行 `migrate-observation.ts`，初始化两个库的表结构。
3. `migrate` 成功退出后，Compose 启动 `api`。API 的 `/ready` 健康检查通过后，再启动 `web`；启动脚本等待服务就绪，并显示状态。

`migrate` 是仓库中现有的 Compose 服务名，退出码为 0 表示初始化完成。初始化失败时，Compose 会停在这一步；这时请检查 `migrate` 服务的日志。

### 4.4 直接启动 API 的开发联调，手动初始化一次

[从 API 做端到端验收](#5-从-api-做端到端验收)会直接启动两个 API 进程，以便分别指定端口和实例标识。走这条联调路径时，先在仓库根目录用同一份环境文件执行一次初始化，成功时没有输出。然后再启动两个 API。

```bash
node --env-file="$oltp_dev_dir/.env" --import tsx apps/server/src/bootstrap/migrate-observation.ts
```

要验收同一版本的重复初始化，可以在首次执行成功后再运行一次上面的命令。可以用 `SELECT version, checksum FROM agent_insight_schema_migrations ORDER BY version;` 核对建表脚本的登记结果。用隔离测试库验证两件事：初始化失败时会回滚；直接启动 API 后，未完成初始化的库会让 `/ready` 返回 503。

### 4.5 对照表、索引和约束

复用[从仓库整理空库建表脚本](#22-从仓库整理空库建表脚本)准备的隔离 PostgreSQL 参考库。如果跳过了独立导出这一步，此时另外准备一个隔离的 PostgreSQL 空库作为结构参考。把它的连接串作为本次核对用的 `OLTP_SCHEMA_REFERENCE_URL`，写入 [从最终表结构得到一段可审查的建表脚本](#221-从最终表结构得到一段可审查的建表脚本)准备的测试环境文件。目标库继续使用 `GAUSSDB_ODBC_CONNECTION`。提供的参考连接串只供下面的脚本使用；平台的事务库仍然由 `STORAGE_TRANSACTIONAL_ADAPTER` 和对应的连接配置来选择。

把下面的查询保存为 `$oltp_dev_dir/oltp-schema-catalog.sql`。它导出当前 schema 内的表、字段、索引和约束。请使用一个能读取应用对象定义的账号，并核对两端连接的 `current_schema()` 返回的都是各自的应用 schema。示例查询使用 PostgreSQL 和 GaussDB 的系统目录。其他引擎用各自的系统目录生成同样的四列结果。[GaussDB 系统信息函数](https://support.huaweicloud.com/intl/zh-cn/centralized-ref-v10-gaussdb/gaussdb-38-0065.html) · [索引目录](https://support.huaweicloud.com/intl/zh-cn/centralized-ref-v10-gaussdb/gaussdb-38-1236.html) · [约束目录](https://support.huaweicloud.com/centralized-ref-v10-gaussdb/gaussdb-38-1223.html)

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

在仓库根目录运行下面的脚本。第一步只在隔离参考库中执行仓库的完整参考计划。随后分别读取参考库和目标库，生成清单并列出对象差异。对目标库，这一步只做目录查询。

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

- **逐项核对差异。** 对照两个清单，逐个处理 `missing`、`extra` 和 `changed`。确认列的类型、顺序、默认值和非空性；索引的键顺序、唯一性、表达式和条件；以及主键、外键的引用列和删除动作、唯一约束和检查条件。定义中的默认表空间、隐式类型转换和自动生成的名称可能不同；按[从仓库整理空库建表脚本](#22-从仓库整理空库建表脚本)的映射记录等价关系。索引或约束出现 `[check]` 时，需要查明原因。GaussDB 还应当核对索引的 `indisusable` 和约束的 `consoft`，确认预期的约束确实在执行。
- **用数据证明约束生效。** 在隔离库中执行下表的正向和反向用例，核对成功时的结果、错误的类型以及回滚后的状态。某项规则由触发器等对象实现时，同样要验证冲突语义。
- **记录验收结果。** 保存当前的源码提交、两个库的版本、三份 JSON 清单以及已经审查过的差异。验收要求：每个参考对象都有可以说明的目标实现；应该启用的索引和约束都已生效；反向用例触发了预期的错误。`/ready` 用于确认必要的结构可用，完整性则由上述的对象核对和行为用例覆盖。现有的 `tools/compare-transactional-schemas.ts` 可以用来参考表、字段、非空性和主键的对照方式；完整的索引和约束使用本节的清单。

| 用例 | 预期结果 |
| --- | --- |
| 重复插入相同的 `observation_trace_tag_bindings` 复合主键 | 第二次插入发生唯一冲突。改变 `span_id` 后，只要保留合法的外键，就可以为同一 Trace 和标签新增关联 |
| 在同一项目插入两个管理员，再插入普通账号 | 第二个管理员被条件唯一性规则拒绝，普通账号可以插入 |
| 插入引用不存在账号的 `platform_local_sessions` | 写入被外键拒绝 |
| 写入 `device_command_deliveries.attempt = -1` | 写入被 `CHECK (attempt >= 0)` 拒绝 |
| 按评测任务队列的过滤条件查执行计划 | 所需的索引存在并且有效。在具有代表性的数据量下检查计划；空表上的顺序扫描是正常的候选计划 |

### 4.6 自动验证约束生效和失败回滚

在[对照表、索引和约束](#45-对照表索引和约束)的目录对比之后执行。下面的例子使用原生连接，在独立的事务中先验证一次合法写入，再让主键、唯一键、检查约束和外键依次失败。每次都回滚，并用新连接确认没有留下数据。参考的 SQLSTATE 对应示例的兼容模式。如果驱动只返回粗粒度的完整性错误，先读取驱动诊断，识别出具体的约束后再做映射，以免误把其他错误当成通过。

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

## 5. 从 API 做端到端验收

本节适用于任意已登记的事务引擎。下面的示例使用[直接启动 API 的开发联调，手动初始化一次](#44-直接启动-api-的开发联调手动初始化一次)的直接启动方式。先完成一次初始化，再在两个终端中分别启动 API；两个实例使用同一个环境文件，并共用 OLTP、ClickHouse 和产物目录。下面假定在每个终端中，`oltp_dev_dir` 都已经设置为 [从最终表结构得到一段可审查的建表脚本](#221-从最终表结构得到一段可审查的建表脚本)输出的目录。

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

在第三个终端中运行下面的脚本。脚本先确认两个实例都已就绪，再用同一个幂等键并发创建评测集，然后由 B 读取并发请求共同返回的版本。随后通过 A 上报一个最小的 OTLP Trace，由 B 读取受理回执和索引结果。测试数据写入隔离库。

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

## 6. 形成可发布的支持范围

1. **适配器单元测试。** 扩展 `test/UT/core/foundation/storage/sqlite-default.test.ts`，核对新配置的选择、缺值和冲突。为新引擎验证以下几项：重复和乱序的参数、字面量和引号、错误映射、读写事务、批执行中途失败、提交结果不明、事务结束后会话不可用，以及通知只在确认提交之后才发送。
2. **真实后端系统测试。** 沿用 `test/ST/foundation/storage/mariadb-transactions.test.mjs` 的组织方式，覆盖空库建表、同版本重复初始化、双连接锁、事务快照和失败回滚。让 `test/ST/observation/observation-multi-instance.test.mjs` 和 `test/ST/foundation/device-commands/device-command-delivery.test.mjs` 的测试装配能够指向隔离的新库，验证并发请求、任务接管和重复投递。现有测试中的引擎枚举和实例启动逻辑，需要随着新后端补齐。
3. **回归与发布。** 运行 `npm run check:types`，并在仓库根目录运行 `npm test`。记录已经通过的业务操作、数据库版本、驱动版本和操作系统。所有声明支持的操作，都应当在该数据库上通过。首次部署使用由同一份源码构建的 API 和初始化程序，按[首次部署的初始化顺序](#4-首次部署的初始化顺序)中对应的路径完成启动。检查各个实例的 `/ready` 之后，再运行双实例业务验收。

| 排查信号 | 优先检查 |
| --- | --- |
| 连接或 TLS 预检失败 | 原生驱动和驱动管理器的架构、动态库、DSN 路径、账号、证书及网络可达性 |
| `/health` 正常且 `/ready` 返回 503 | 事务库和分析库的建表记录、必要的表和权限。通过响应中的 `error_id` 关联服务日志 |
| SQL 能执行但结果偏差 | 精确核对受影响的行数、返回列的类型、冲突目标、比较规则和锁范围 |
| 初始化中止 | 根据失败的脚本和 SQLSTATE 修正 DDL 或权限，确认事务已经回滚，再重新执行初始化 |
| A 受理后 B 无法接手 | 核对共享库、产物目录、后台扫描、任务租约及过期回收行为 |

本文的示例已经在隔离的源码副本中通过 TypeScript 契约检查，并用模拟的 ODBC 连接验证了参数绑定、同版本重复初始化、失败回滚，以及提交结果不明时的处理。目标环境还需要补齐各个业务语句和完整的建表 SQL，并通过真实数据库上的系统测试，之后才能纳入平台的支持范围。

## 清理

- 直接启动的两个 API，在各自的终端中按 `Ctrl+C` 停止。用启动脚本或容器部署启动的，按各自的方式停止本次启动的服务。
- 删除临时目录 `$oltp_dev_dir` 和 `$oltp_image_dir`。两个目录中的 `.env` 含有生成的凭据。
- [从 API 做端到端验收](#5-从-api-做端到端验收)的脚本向隔离测试库写入了一个评测集和一条 Trace。按测试环境的管理方式删除这些数据或整个测试库，包括 GaussDB 测试库 `insight_gaussdb_dev`、ClickHouse 测试库 `insight_oltp_dev` 和隔离参考库。
- 按需移除 `odbc.ini` 中的测试数据源 `insight_gaussdb_dev`。

## 术语

| 术语 | 含义 |
| --- | --- |
| OLTP、事务库 | 平台的事务存储，承载账号、评测集、实验、任务租约和回执。 |
| OTLP | Trace 上报协议。本文用它验证事务记录、后台索引、ClickHouse 和文件产物能够协同工作。 |
| ODBC、unixODBC、DSN | ODBC 是访问数据库的标准接口。unixODBC 是 ODBC 驱动管理器，通过 `odbcinst.ini` 和 `odbc.ini` 找到驱动和数据源。DSN 是 `odbc.ini` 中登记的一组连接信息，示例连接串中的 `DSN=insight_gaussdb_dev` 引用它。 |
| 兼容模式 | GaussDB 的 `DBCOMPATIBILITY` 设置。示例建库时设为 `PG`，使数据库遵循 PostgreSQL 的语法行为，以便审查仓库的公共业务语句。 |
| 方言 | 不同数据库在 SQL 语法和类型上的差异。GaussDB 示例把参考计划改写为自己的方言目录。 |
| 参考计划、参考库 | 参考计划是仓库 `schema/transactional/opengauss/upgrades/` 下的建表文件，PostgreSQL 和 openGauss 共用。参考库是只在隔离环境执行这份计划得到的空库，用来和目标库对照结构，连接串放在 `OLTP_SCHEMA_REFERENCE_URL`。 |
| 初始化入口 | 示例中指 `initializeGaussDb()`。它执行建表计划，并把每个文件的版本和校验和写入登记表。 |
| 登记表 | `agent_insight_schema_migrations`。它记录已执行的建表脚本的版本和校验和，由初始化代码创建。 |
| 就绪检查 | `checkGaussDbReadiness()` 先核对登记表与建表计划一致，再查询各关键表。`/ready` 接口据此判断实例能否提供服务，未完成初始化时返回 503。 |
| 咨询锁 | 数据库提供的应用级锁，不依附于具体的表。示例在初始化时取排他咨询锁，保证只有一个进程建表；写事务先取共享咨询锁再检查结构，所以会等初始化结束。 |
| 共享锁、排他锁 | `lockRows()` 对查到的行加的锁，按模式在语句末尾追加 `FOR SHARE`（共享）或 `FOR UPDATE`（排他）。排他锁更严格，其他事务既不能修改这些行，也不能再加锁。 |
| 幂等键 | `Idempotency-Key` 请求头的值。相同内容重试时使用相同的幂等键，重复的请求返回同一个结果。 |
| 租约 | 后台实例领取任务时登记的占用标记，带有效期。实例失联后租约过期，其他实例通过后台扫描接手。 |
| 结果不明状态、`STORAGE_COMMIT_UNKNOWN` | 提交阶段出现连接断开等情况时，适配器无法确认事务是否已提交，返回的错误码是 `STORAGE_COMMIT_UNKNOWN`。此时不直接重试，按现有的原幂等键确认流程核对业务回执。 |
| SQLSTATE | 数据库标准的 5 位错误码，例如 `23505` 表示唯一约束冲突。示例用 `gaussDbState()` 从驱动错误中取出它。 |
