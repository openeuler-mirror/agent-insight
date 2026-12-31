# 升级与回滚

[English](../../../en/how-to/platform/upgrade-and-rollback.md) · [安装部署](deploy.md) · [备份与恢复](backup-and-restore.md) · [配置参考](../../reference/platform/configuration.md)

本指南适用于前后端分离版本的部署。旧 `master` 的 SQLite 库需要单独导入。更换事务库类型也需要独立的数据迁移方案。

## 升级前

1. 记录原源码版本或 API、Web、评分镜像标签和摘要，以及部署目录、环境文件、数据库和数据卷。镜像部署还要保留 Compose 项目名，避免切换到空卷。准备好可重新启动的旧版本。
2. 暂停新任务和上报，等在途写入结束。停止访问同一组数据库的所有旧 API，包括其他实例。SQLite 还需关闭访问该文件的其他进程。按[备份与恢复](backup-and-restore.md)保存升级前的完整副本。
3. 检查新版本的[配置和权限要求](../../reference/platform/configuration.md)。使用自定义安装包目录时同步更新客户端产物。已有 Harbor Job 部署先更新执行设备的常驻客户端。

## 旧 Skill 工作台的自动修复任务

升级前请停止提交修复任务，尽量等已提交的任务完成，再停止全部旧 API。升级到事务库版本 `077` 时，仍在排队或执行的旧自动修复会被取消，执行租约同时清除。历史记录和原有文件保留，系统不会自动重发模型请求。

原提交人可在原项目和工作区用旧响应的 `optSessionId` 查询 `GET /v1/projects/{projectId}/optimization/skill-opt/sessions/{optSessionId}`。若 `session.cancellationReason` 为 `WORKBENCH_REPAIR_RETIRED`，请先核对 Skill 文件，再从相关用例或轨迹发起故障诊断，在根因报告中选择「前往 Skill 优化」。[查看操作步骤](../optimization/skills.md)

## 已有配置升级

如果旧部署设置了 `NODE_TLS_REJECT_UNAUTHORIZED=0`，请从 API 启动环境中移除该设置。它会关闭 API 主进程的默认 TLS 校验，OpenCode 子进程不继承该设置。使用企业 CA 的模型网关时，按[配置参考](../../reference/platform/configuration.md)为每个 API 实例配置 `NODE_EXTRA_CA_CERTS`，重启所有 API 实例后，用一次 OpenCode 任务确认模型连接正常。

两个启动脚本会在启动服务前原地升级选中的环境文件。非空新变量优先，空的新变量用旧值补齐。保留已有密码、令牌、加密密钥、监听地址和显式公开地址。若文件位于只读目录，先在可写位置升级，再由部署系统发布。

| 历史配置 | 当前配置 |
| --- | --- |
| `WEB_BIND_HOST`、`PLATFORM_LOCAL_ACCOUNT_ORIGIN` | `WEB_HOST`、`PLATFORM_PUBLIC_URL` |
| `OBS_HOST`、`OBS_PORT`、`OBS_INSTANCE_ID` | `API_HOST`、`API_PORT`、`API_INSTANCE_ID` |
| `OBS_TOKEN`、`OBS_ARTIFACT_DIRECTORY`、`OBS_LOG_DIRECTORY` | `PLATFORM_BOOTSTRAP_TOKEN`、`PLATFORM_ARTIFACT_DIRECTORY`、`PLATFORM_LOG_DIRECTORY` |
| `OBS_DATABASE_URL` | 按事务库适配器选择 `POSTGRESQL_URL`、`OPENGAUSS_URL` 或 `MARIADB_URL`，默认 PostgreSQL |
| `OBS_CLICKHOUSE_*`、`OBS_*_ADAPTER` | `CLICKHOUSE_*`、`STORAGE_*_ADAPTER` |
| `OBS_LOG_LEVEL`、`OBS_LOG_MAX_*`、`OBS_LOG_RETENTION_DAYS` | `LOG_LEVEL`、`LOG_MAX_*`、`LOG_RETENTION_DAYS` |
| `OBS_LEASE_MS`、`OBS_WORK_FALLBACK_MS`、`OBS_MAX_BODY_BYTES` | `WORKER_LEASE_MS`、`WORKER_FALLBACK_MS`、`OBSERVATION_MAX_BODY_BYTES` |

运行时只读取新名称。部署系统直接注入的环境变量、自定义 Compose 文件和脚本引用需要同步改名。原来只监听回环地址的部署若要开放 IP 直连，可设置 `WEB_HOST=0.0.0.0`，清空固定的 `PLATFORM_PUBLIC_URL`，并限制访问来源。

## 启动新版本

在新版仓库根目录执行与原部署方式对应的一条命令。示例沿用 `/opt/insight/.env`。若使用其他环境文件，在命令前加上原来的 `AGENT_INSIGHT_ENV_FILE`。

`EVALUATION_HARBOR_VERIFIER_IMAGE` 未设置或留空时，使用目标 API 版本随附的[默认仓库](../../../../extensions/evaluation/benchmarks/harbor/verifier-image.json)，无需向旧版 `.env` 补写此项。已有自定义仓库会继续生效。原先使用本地短名的部署请显式填写本地完整标签。使用默认或自定义仓库时，升级或回滚前请确认仓库已提供目标 API 所需的[评分镜像](deploy.md#准备评分镜像)。旧配置若依赖 Docker 隐式使用 `:latest`，需显式写出 `:latest` 才能沿用。固定标签或摘要时请核对兼容性。

- 源码部署会重新安装依赖、构建并启动服务。

```sh
bash scripts/start-source.sh /opt/insight
```

- 镜像部署先拉取或导入配套的 API 和 Web，将新标签写入所选文件并保留数据卷。只修改评分逻辑时可保留兼容的评分运行环境镜像。首次切换到纯运行环境镜像时须先升级 API 或一起升级。回滚到依赖镜像内评分文件的旧 API 时需恢复对应的旧评分镜像。单独运行 `docker restart` 不会重新加载配置或升级变量。

```sh
bash scripts/start-image.sh /opt/insight
```

由一个部署进程先执行迁移，成功后再启动其余实例。源码脚本和 Compose 的 `migrate` 服务均调用同一迁移入口。直接用 Compose 管理时，先用 `bash scripts/prepare-deployment-env.sh .env image` 准备实际使用的文件，并沿用原项目、配置和服务组合。

SQLite 在每个 API 实例打开数据库时校验迁移记录。MariaDB 升级前会检查旧标识长度和字符集。若预检失败或公共版本缺少对应方言登记、校验和不符，先处理异常数据或换用匹配版本，再重新执行。不得直接改迁移历史绕过校验。

迁移可见摘要时会重建索引，并利用原始 Span 修复已索引 Jiuwen Trace 的子 Agent 分类。同步版本缺失或不一致时查询仍会校验事务库回执。大库应为迁移预留时间。

## 验收与回滚

1. 确认 API 就绪。源码默认可在服务器执行 `curl -fsS http://127.0.0.1:4310/ready`。镜像部署检查启动输出中 `migrate` 成功退出且 API 和 Web 均为 `healthy`。
2. 用原账号登录，核对历史 Trace、实验和文件下载，测试已注册模型连接。确认客户端能重新上线后再开放流量。
3. 若升级失败，保持停写并保存日志。确认数据库未变更时，可恢复原版本和原配置。若已执行迁移、DDL 中断或状态不明，先停掉新版本，按[恢复步骤](backup-and-restore.md)还原同一时间点的数据、产物和密钥，再启动原版本并重复验收。备份之后新增的数据需另行核对。
