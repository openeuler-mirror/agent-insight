# MariaDB 事务存储

平台可以通过 `MARIADB_URL` 选择 MariaDB 11.4 及以上版本。账号、设备、评测、任务、幂等回执和 Trace 可见性检查点使用 InnoDB。Span 和分析投影继续使用 ClickHouse。配置选择、Core 事务接口和服务入口与 PostgreSQL、openGauss 及 SQLite 共用。

## 模块与数据

- Server 读取连接配置。Foundation 在 `storage/runtime/platform-runtime.ts` 装配连接池、迁移、就绪检查和队列监听。业务模块通过现有具名语句读写数据，个别不等价的 SQL 表达式在所属业务模块登记 MariaDB 形式。
- `storage/schema/transactional/mariadb/upgrades/` 保存当前平台的版本化 DDL。字符串标识使用区分大小写及尾随空格的排序规则，长复合业务键使用完整唯一约束。条件唯一索引使用返回 NULL 的生成列。数据集先保留操作键，在同一事务内写入版本及其回执，以满足即时外键约束。
- 升级脚本 `002-harbor.sql` 增加设备的 Harbor 能力、导入租约和用例恢复时间，并从已有任务回填恢复时间。`003-diagnosis-execution-index.sql` 从已有诊断任务构建执行索引，按项目、工作区和账号隔离索引修订号。
- 管理连接使用命名锁串行执行升级。执行隐式提交的 DDL 之前，先提交迁移标记并等待持有架构共享锁的写事务结束。最后一次升级的历史和标记清理原子提交。迁移中断、版本超前或校验和不匹配时，就绪检查和业务写入失败。中断升级应恢复升级前的备份。
- 写事务使用 READ COMMITTED，读取快照使用 REPEATABLE READ。需要返回更新后记录的操作在同一事务中锁定目标主键、更新并读取结果。支持并发领取的任务使用 SKIP LOCKED。
- 队列通知与任务在同一事务内提交。每个涉及的队列递增持久化版本，本地实例在提交后唤醒，其他实例每 500 毫秒检查版本变化。已有的租约、回执和兜底扫描负责进程重启后的恢复。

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
