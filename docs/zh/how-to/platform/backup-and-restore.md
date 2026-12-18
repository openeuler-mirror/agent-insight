# 备份与恢复

[English](../../../en/how-to/platform/backup-and-restore.md) · [安装部署](deploy.md) · [升级与回滚](upgrade-and-rollback.md) · [配置参考](../../reference/platform/configuration.md)

恢复一条历史 Trace 需要匹配的事务库记录和 ClickHouse 数据。请在同一个停写窗口保存下表中的内容。只有 SQLite 文件或平台镜像无法恢复完整平台。

| 对象 | 源码部署 | 镜像部署 |
| --- | --- | --- |
| 配置和密钥 | 所选环境文件、部署目录的 `config/`、外部注入的密钥 | 同左，另记 Compose 项目名、镜像摘要及实际卷名 |
| 事务库 | 默认 `data/platform.sqlite3` 或自定义路径 | 默认 `platform-data` 卷中的 `/data/platform.sqlite3` |
| 分析数据 | 外部 ClickHouse 备份 | 配套 `clickhouse-data` 卷或外部 ClickHouse 备份 |
| 文件产物 | 默认 `data/artifacts/` 或自定义目录 | `platform-data` 卷中的 `/data/artifacts/` |

使用外置事务库时，另行备份实际的 PostgreSQL、openGauss 或 MariaDB 数据库。若使用外置文件存储、Harbor 题集目录或签名密钥，一并保存。单独保管加密后的配置备份，限制读取权限。`PLATFORM_SETTINGS_ENCRYPTION_KEY` 丢失后，重新生成密钥无法解密原模型凭据。

## 执行备份

1. 暂停上报、设备任务和实验，等待写入完成，停止所有 API 实例。记录备份时间、版本和一条已知 Trace 的 ID，便于恢复后核对。
2. 源码部署停止前台进程，确认没有其他进程打开 SQLite，再备份整个数据目录。若有自定义路径，另外备份对应文件和目录。以下示例仅覆盖默认目录中的配置、SQLite 和产物，备份文件名须未被使用。

```sh
(
  set -eu
  cd /opt/insight
  umask 077
  test ! -e ../insight-platform-backup.tar.gz
  tar -czf ../insight-platform-backup.tar.gz .env data
  tar -tzf ../insight-platform-backup.tar.gz
)
```

3. 镜像部署在仓库根目录沿用原部署目录、环境文件和 Compose 项目。以下示例适用于配套 ClickHouse。外置 ClickHouse 时移除 `--profile bundled-clickhouse`，另行备份外置库。停止容器后，对实际的持久卷做离线快照或完整归档，保留原文件权限和属主。不要执行 `down -v`。

```sh
export AGENT_INSIGHT_ENV_FILE=/opt/insight/.env
docker compose --project-directory /opt/insight --env-file "$AGENT_INSIGHT_ENV_FILE" \
  -f deploy/compose/platform.yaml --profile bundled-clickhouse stop
```

4. 外部数据库使用对应数据库的备份工具或托管快照，保证恢复点处于同一停写窗口。保存备份清单、文件校验值和恢复所需版本。先在隔离环境演练恢复，再结束维护。

### MariaDB 逻辑备份

导出必须包含存储过程和触发器。替换示例主机和账号。备份账号需要读取例程定义的权限。第二条命令仅在恢复时执行，目标应为另一实例上的同名空库，已准备好定义者账号和所需权限。

```sh
mariadb-dump --host=SOURCE_HOST --user=BACKUP_USER --password --single-transaction --routines --triggers agent_insight > agent_insight.sql
mariadb --host=RESTORE_HOST --user=RESTORE_USER --password agent_insight < agent_insight.sql
```

066 的条件唯一约束依赖存储过程 `agent_insight_change_claim` 和 13 个触发器。平台事务库账号须能在当前库的 `information_schema.ROUTINES` 和 `information_schema.TRIGGERS` 中看到这些对象。恢复后启动 API，确认 `/ready` 通过再切换流量。遗漏存储过程或任一必需触发器时，就绪检查会报告结构不兼容。此时使用同时包含例程和触发器的完整备份重新恢复，再检查就绪状态。[mariadb-dump 参数说明](https://mariadb.com/docs/server/clients-and-utilities/backup-restore-and-import-clients/mariadb-dump)

## 恢复与验收

1. 保持停写，在隔离目录、空卷或独立数据库中恢复。保留原副本，先核对版本和备份校验值。避免测试实例连接到生产数据库或设备。
2. 还原同一时间点的事务库、ClickHouse、产物、环境文件和密钥。SQLite 恢复整个离线副本，避免混入其他版本的 `-wal` 或 `-shm` 文件。检查挂载路径和服务账号读写权限。
3. 先用与备份匹配的版本和原启动方式启动，让一个部署进程执行迁移。确认 API 就绪、原账号可登录，按 ID 查找历史 Trace 并打开 Span，下载一份历史产物，测试模型连接。
4. 结果符合预期后再恢复流量和设备连接。若历史记录缺失，先检查实际数据库、数据卷和时间点。若模型解密失败，先核对原加密密钥。
