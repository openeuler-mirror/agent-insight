---
title: "运行配置参考"
description: "平台运行目录、端口、数据库、模型与评测配置入口。"
keywords: ["Agent Insight", "运行配置", "环境变量", "数据库"]
changefreq: "monthly"
---

本页集中说明平台运行目录、端口、数据库与常用配置入口。各客户端进程分别读取自己的配置。完整候选项以所安装版本随附的 `.env.example` 为准；不要把历史文档中的变量直接复制到当前部署。

## 配置文件与优先级

平台先从启动环境确定 `AGENT_INSIGHT_HOME`，默认是当前运行用户的 `~/.agent-insight`，然后读取该目录下的 `.env`。`AGENT_INSIGHT_HOME` 应在启动命令、systemd 或 Docker 环境中指定，不能靠运行根内的 `.env` 选择运行根自身。

通过 npm CLI 启动时，平台端口优先级为 `--port`、进程环境 `AGENT_INSIGHT_PORT`、运行根 `.env`、默认 `3000`；运行时数据库连接由 Storage Core 配置文件管理，Web 不使用 `DATABASE_URL` 连接旧业务库。源码 `scripts/start.sh` 也保留这些显式启动覆盖。其他配置按各读取点处理，不把这一顺序泛化成所有独立服务的统一约定。

`.env.example` 是模板。首次启动可据此创建运行配置；修改模板不会改变已存在的运行根 `.env`。平台配置修改后通常需重启，前端构建变量还需重新构建。热更新例外见下方评测配置。

## 核心变量

| 变量 | 作用与默认值 | 设置位置与注意事项 |
| --- | --- | --- |
| `AGENT_INSIGHT_HOME` | 平台运行根，默认 `~/.agent-insight` | 启动环境；建议绝对路径，包含 `.env` 和 `data/`，不等于仓库目录 |
| `AGENT_INSIGHT_PORT` | 平台 HTTP 端口，默认 `3000` | 平台配置或启动环境；整数 `1`～`65535`，`--port` 可覆盖 |
| `AGENT_INSIGHT_STORAGE_CORE_URL` | 必需的本机 Storage Core HTTP 地址 | 事务库与 ClickHouse 的连接配置属于 Core；见 [Storage Core](./storage-core.md) |
| `AGENT_INSIGHT_STORAGE_CORE_CONTROLLER_FILE` | 私有控制器凭据文件 | 仅服务端读取；与 Core 的 `controller_key_file` 一致 |
| `DATABASE_URL` / `DB_HOST` / `DB_PORT` / `DB_NAME` / `DB_USER` / `DB_PASSWORD` | 历史数据库工具配置 | 仅用于显式离线迁移或隔离历史夹具；不能启用在线单库模式 |
| `AGENT_INSIGHT_CONFIG_DIR` | Benchmark 配置目录；空值使用安装目录的 `config/benchmark/` | 指定时使用绝对路径；不是平台运行根，也不替代运行根 `.env` |
| `NEXT_PUBLIC_URL_PREFIX` | 前端 URL 前缀 | 修改后须重新构建。源码启动使用构建产物中的前缀探测页面是否就绪。 |

旧 `AGENT_INSIGHT_DATA_DIR` 已移除，应改名为 `AGENT_INSIGHT_HOME` 并保留原根路径。平台端口使用 `AGENT_INSIGHT_PORT`。

## 模型与客户端

默认模型使用 `DEFAULT_MODEL_<N>_<FIELD>` 连续编号，从 `1` 开始；某组缺少 `NAME` 或 `PROVIDER` 时，不再读取后续组。建议同时明确填写 `BASE_URL` 和 `MODEL`，不要假定各调用路径会按提供商自动选择相同默认地址。`API_KEY` 可留空，留空不发送默认鉴权头；可选 `PROTOCOL` 为 `openai-compatible` / `anthropic`，缺省保留历史行为；可选 `HEADERS` 为自定义请求头 JSON，例如 `{"X-Tenant":"example"}`，同名头覆盖标准鉴权。由环境定义的模型在界面中只读，界面新增模型仍按[模型注册](../../how-to/platform/settings/model-registry.md)处理。

客户端的服务地址、API Key 和安装配置见[客户端安装](../../how-to/platform/settings/access-control.md)。每台客户端有自己的运行环境；不要把多台机器的运行根映射为同一个共享目录。需要多个平台实例时，每个实例使用独立运行根、数据库和端口。

## 内置 Agent 运行时

平台内置功能会探测服务部署环境中的 Agent 运行时。可执行文件查找顺序为：显式环境变量 → 安装根下的 bundled 路径 → `PATH`；显式配置的路径不存在时不会回落到其他来源。

| 变量 | 作用与默认值 | 设置位置与注意事项 |
| --- | --- | --- |
| `OPENCODE_BIN` | OpenCode 可执行文件路径；留空依次查找安装根 `node_modules/.bin/opencode` 与 `PATH` | 平台配置或启动环境；容器部署通常由镜像指向随包安装的可执行文件 |
| `AGENT_RUNTIME_PI_BIN` | Pi 可执行文件路径；留空依次查找安装根 `node_modules/.bin/pi` 与 `PATH` | 当前版本仅探测 Pi，尚未提供执行适配器 |

探测只读取服务进程可访问的文件系统，不调用模型、不安装或升级依赖。页面入口与能力边界见[Agent 运行时](../../how-to/platform/settings/agent-runtimes.md)。

## 评测服务与业务配置

| 配置 | 范围 | 生效方式 |
| --- | --- | --- |
| `evaluator.yaml` / `evaluator.local.yaml` | 平台处理客户端回传的 Harbor Trial 结果 | `maxConcurrency` 默认 1，限制平台同时校验并入库的结果数。每用户上限可通过 `platform.local.yaml` 的 `benchmarks.scheduling.maxEvaluationConcurrencyPerUser` 设置 |
| `AGENT_INSIGHT_BENCHMARK_EXECUTOR_CALLBACK_BASE_URL` | 客户端执行回传所用的平台地址覆盖 | 为空时从实验请求地址推导 |
| `platform.yaml` / `platform.local.yaml` | Benchmark 配置目录中的默认业务配置与本机覆盖 | 数据来源、自动导入等以此配置为准，详见 Benchmark 部署指南 |

`platform.yaml` 默认启用 SWE-bench Verified 自动导入。`bash scripts/start.sh` 会导入 `benchmarks.datasets` 中设置 `autoImport: true` 的 Harbor 题集。`platform.local.yaml` 中的 `benchmarks.datasets` 会替换整个默认列表。若本机覆盖文件只包含旧的 SWE-bench 配置，可移除该覆盖段以使用默认值。`hub` 指定 Harbor Hub 题集，可附加 `@ref` 固定版本。也可用 `source` 指向本地任务目录。Hub 来源需要平台主机安装 Harbor CLI，首次下载后重启直接使用已导入的快照。显示名称 `name` 按需填写。相对路径以当前 Benchmark 配置目录为基准。[SWE-bench 部署指南](../../how-to/evaluation/benchmarks/deploy-swe-bench.md) · [Benchmark 通用服务部署](../../how-to/evaluation/benchmarks/deploy-services.md)

## 运维入口

- [常见问题](../../how-to/platform/faq.md)：路径、权限、端口及启动问题。
- [备份与恢复](../../how-to/platform/backup-and-restore.md)：平台、外部存储和客户端的备份边界。
- [升级与回滚](../../how-to/platform/upgrade-and-rollback.md)：安装时数据库同步和版本配套要求。

本页未穷举所有采集器、性能与诊断参数；应使用对应功能指南以及当前安装版本的配置模板，不要把未列出解释为已废弃。

[English](../../../en/reference/platform/configuration.md)

升级前，如本机的 `platform.local.yaml` 或 `evaluator.local.yaml` 配置了 `benchmarks.zsoft-l1`，请移除该配置段。ZSoft 旧接入已下线。

## 数据库存储配置

数据库连接的唯一用户配置为项目内 `config/storage.local.json`。样例、逐字段说明、TLS、权限和一键安装见 [Storage Core 配置指南](../../how-to/platform/storage-core.md#配置数据库并一键安装)。`runtime.home` 决定运行目录；数据库连接不从旧 `.env` 推断。

在 `config/storage.local.json` 顶层设置 `"max_concurrent_requests": 96` 可启用 96 个 Core HTTP 请求槽，取值为 1–256 的整数。省略时使用 64；显式填写非法值时记录警告，本次运行使用 64，保留原配置。停止并重新启动 Core/Web 后，访问 Core 的 `GET /v1/health`，核对 `http.capacity`。数据库连接池单独配置。详见 [Core 请求容量](./storage-core.md#core-请求容量与采集重试021)。
