# MariaDB 事务存储

平台使用 `MARIADB_URL` 选择 MariaDB 11.4+ 和 InnoDB。账号、设备、评测、任务、幂等回执和 Trace 可见性检查点使用事务库。Span 和分析投影使用 ClickHouse。

## 共同的迁移计划

PostgreSQL、openGauss 和 MariaDB 从 `storage/schema/transactional/opengauss/upgrades/` 读取同一份有序版本和源文件校验和。公共版本 065 包含 96 张业务表、一张 `agent_insight_schema_migrations(version, checksum)` 和合计 787 个字段。三库的表名、字段名、字段顺序、可空性和主键列顺序一致。

MariaDB 的历史初始化路径使用 `storage/schema/transactional/mariadb/upgrades/`。已发布的 001–003 可从空库执行，已有部署从校验通过的版本继续升级。004 恢复 10 个完整复合主键并移除诊断 JSON 提取列，005 用事务内的条件唯一检查替代四个生成列，006 接管队列通知和幂等协调数据。适配器核对公共版本 065 的源文件指纹及实际数据库目录，全部匹配后，在同一事务内登记相应的 52 条公共基线记录。这些历史记录表示采纳等价基线。

从 066 开始，每个公共版本在 MariaDB 适配器登记公共 SQL 的 SHA-256。通用 SQL 显式标为 `shared`；方言版本在 MariaDB 迁移目录使用同名文件，并登记该文件的 SHA-256。运行迁移前一次性核对整个计划。缺少登记、缺少方言文件或文件校验不符时，迁移在打开连接前报出版本号。数据库历史记录始终使用公共版本及其校验和。066 在 PostgreSQL/openGauss 上确认既有的四个部分唯一索引，在 MariaDB 上从现有活动行回填占用记录并替换旧触发器。

数据库级命名锁串行执行维护。业务写事务共享锁定第一条历史记录，迁移在该记录上取得排他锁并检查数据边界。开始隐式提交的 DDL 前，迁移在历史表提交临时标记。校验和不匹配或 DDL 中断时，写入和就绪检查会失败。确认 DDL 中断后，从升级前的备份恢复。

## 主键和字段映射

| 主键涉及的表 | MariaDB 映射及取值边界 |
| --- | --- |
| `diagnosis_execution_index`、`diagnosis_native_heads`、`diagnosis_native_documents`、`diagnosis_native_operations` | 部署项目标识使用 ASCII；执行索引中的分析器键也使用 ASCII。执行标识、主体和文档标识保留 Unicode。 |
| `evaluation_task_serial_guards`、`platform_agent_interactions` | 项目和工作区标识使用 ASCII，与平台授权入口匹配。业务范围、串行键和请求标识保留 Unicode。 |
| `evaluation_trajectory_operations`、`workbench_quality_operations` | API 接受可打印 ASCII 幂等键。存储保留长度，并使用区分大小写和尾随空格的排序规则。 |
| `evaluation_experiment_score_adjustments` | 普通实验管理器生成 64 位十六进制结果 ID。列可容纳 348 个 Unicode 字符，这是为现有复合主键保留其他字段全长后的容量。 |
| `observation_ras_events` | `task_id` 和 `delivery_id` 各存为 `VARBINARY(1024)`。适配器按 UTF-16BE 编解码，对应业务入口允许的 512 个 UTF-16 单元，并保留末尾字符和空格。直接使用 SQL 读取文本时可用 `CONVERT(CAST(task_id AS CHAR CHARACTER SET utf16) USING utf8mb4)`。 |

迁移预检会指出含有超界值的表。来自自定义 SQL 或外部导入的数据需按提示核实后再升级。目标实例需要支持 3072 字节的 InnoDB 索引键。见 [InnoDB 限制](https://mariadb.com/docs/server/server-usage/storage-engines/innodb/innodb-limitations)。

## 并发与通知

- 单管理员、活动配置解析、活动实验重试和串行任务共用数据库级占用规则。MariaDB 以 `platform_setting_documents` 的保留项目 `:storage`、约束名和范围键摘要构成唯一主键。范围字段按原始字节转成十六进制、以冒号分隔后计算 SHA-256。INSERT、UPDATE、DELETE 触发器在业务行的同一事务中取得或释放占用，移动范围按键升序操作。配置被级联删除时由父表触发器释放占用。同一范围的并发写入通过 InnoDB 主键裁决，冲突返回 1062 和对应约束名。
- 数据集写入用数据库命名锁保留项目、工作区、所有者和幂等键的组合。版本和回执在同一事务提交，连接在提交或回滚后释放锁。
- 队列版本与业务写入一起提交，保存在 `platform_setting_documents` 保留的项目 `:storage`、所有者 `work-notifications` 下。该项目在业务项目标识取值范围之外。本地实例提交后立即唤醒，其他实例每 500 毫秒检查一次。
- 写事务使用 READ COMMITTED，快照读取使用 REPEATABLE READ。支持并发领取的任务使用 SKIP LOCKED。

## 目录归属复核记录

本次对 `78030dbd` 的复核认可驱动和迁移的模块归属。两个目录均已存在，具体职责如下。

| 已有目录（相对 `packages/core/foundation/`） | 职责和选择依据 |
| --- | --- |
| `storage/adapters/transactional/mariadb/` | 负责原生驱动连接、类型绑定、隔离级别、冲突映射及 MariaDB 迁移执行。PostgreSQL 协议适配器使用另一套会话与 DDL 事务语义；上层业务模块继续调用具名存储操作。 |
| `storage/schema/transactional/mariadb/upgrades/` | 保存已发布的物理基线以及逐版本的 MariaDB 方言 SQL。公共目录提供跨库版本和校验依据，MariaDB 的 InnoDB 触发器、存储过程及数据回填在此归档。 |

## 验证入口

运行 `npm run check:types` 和 `npm test`。使用 Docker 执行下列系统测试：

```sh
OBS_TEST_TRANSACTIONAL=mariadb node --import tsx --test --test-concurrency=1 \
  test/ST/foundation/storage/mariadb-transactions.test.mjs test/ST/evaluation/dataset-multi-instance.test.mjs \
  test/ST/foundation/device-commands/device-command-transport.test.mjs \
  test/ST/evaluation/ordinary-experiment-watch.test.mjs
```

设置 `HARBOR_TEST_MARIADB_URL` 指向专用的空 MariaDB 测试库，再运行 `node --import tsx --test test/ST/evaluation/harbor-recovery.test.mjs`，可验证跨进程导入租约、任务恢复和评分。

`OBS_TEST_MARIADB_SQL_MODE=ORACLE,STRICT_TRANS_TABLES` 可验证服务器启用 Oracle 兼容模式的部署。平台使用原生 MariaDB SQL，在自己的连接内使用严格写入、普通字符串和顺序赋值语义。

在三个已迁移的独立测试库上设置 `POSTGRESQL_URL`、`OPENGAUSS_URL` 和 `MARIADB_URL`，执行 `node --import tsx tools/compare-transactional-schemas.ts` 比对系统目录和迁移历史。工具返回 0 表示全部通过，1 表示存在差异，2 表示未完成检查。此检查覆盖表、字段顺序与可空性、有序主键和迁移校验和。条件唯一规则、旧数据兼容和多实例行为由系统测试覆盖。
