# 平台部署配置参考

[安装部署](../../how-to/platform/deploy.md) · [环境变量升级](../../how-to/platform/upgrade-and-rollback.md) · [English](../../../en/reference/platform/configuration.md)

[.env.example](../../../../.env.example) 列出通用配置。以下默认值适用于启动脚本新建的环境文件。`AGENT_INSIGHT_ENV_FILE` 在启动前由 Shell 指定，默认读取部署目录的 `.env`，相对路径从部署目录解析。客户端的 `~/.agent-insight/.env` 单独管理。

## 网络与访问地址

| 配置 | 源码部署 | 镜像部署 |
| --- | --- | --- |
| `WEB_HOST`、`WEB_PORT` | Web 监听 `0.0.0.0:4311` | 宿主机发布地址和端口，默认 `0.0.0.0:4311`，映射到容器的 4311 |
| `API_HOST`、`API_PORT` | 默认 `127.0.0.1:4310`，构建 Web 时确定转发目标 | 固定为共享网络的 `127.0.0.1:4310`，不对外发布 |
| `PLATFORM_PUBLIC_URL` | 默认留空，支持 IP 或 localhost 直连 | 同左 |
| `AGENT_INSIGHT_INFERENCE_ANALYSIS_ORIGIN` | 可选，Trace 详情的推理分析跳转地址 | 同左 |

`PLATFORM_PUBLIC_URL` 留空时，独立账号使用 HTTP 直连的 IPv4、IPv6 或 localhost 和端口校验请求来源，安装脚本也采用这个地址。从其他设备安装客户端时，请用该设备能访问的服务器 IP 打开安装页。仅允许本机访问时设置 `WEB_HOST=127.0.0.1`。HTTP 不加密登录和安装凭据，应限制网络访问范围。

使用域名、HTTPS 或反向代理时，将 `PLATFORM_PUBLIC_URL` 设为浏览器实际打开的源，例如 `https://insight.example.invalid`，不带路径、查询参数或片段。代理需同时转发 HTTP 和设备 WebSocket。此时对外端口可以与 `WEB_PORT` 不同。协议、主机或端口不匹配时登录和生成个人安装命令会被拒绝，检查浏览器地址和该配置是否一致。

## 账号和密钥

| 配置 | 默认值与作用 |
| --- | --- |
| `PLATFORM_LOCAL_ACCOUNT` | `1`，启用独立账号 |
| `PLATFORM_LOCAL_ACCOUNT_ADMIN`、`PLATFORM_LOCAL_ACCOUNT_PASSWORD` | 初始管理员 `admin`，创建文件时生成随机密码 |
| `PLATFORM_USERNAME_INSTALL_ENABLED` | `false`。仅受控内网可考虑设为 `true`，启用后能访问入口的调用方可凭用户名获取个人采集 Key |
| `PLATFORM_BOOTSTRAP_TOKEN` | 随机生成的平台引导令牌，勿分发给客户端 |
| `PLATFORM_SETTINGS_ENCRYPTION_KEY` | 模型凭据加密密钥。缺失或为空时自动生成，共用事务库的实例须使用同一密钥。恢复数据时必须找回原值 |

## 平台 OpenCode

默认使用内置可执行文件。运行时读取任务所属账号在「模型注册」激活的模型、协议、地址及已配置的鉴权信息，自动生成仅本次执行可读的临时配置，结束后清理。无需在环境文件中填写模型密钥。备份和多实例部署须保留相同的 `PLATFORM_SETTINGS_ENCRYPTION_KEY`。

默认校验 TLS 证书链和主机名。模型网关使用企业 CA 时，在启动 API 前设置 `NODE_EXTRA_CA_CERTS`，指向 PEM 格式的 CA 证书文件。源码部署可在启动环境中设置，容器部署需将文件只读挂载到每个 API 容器并使用容器内可读的绝对路径，如 `/etc/agent-insight/enterprise-ca.pem`。更新证书或配置后重启所有 API 实例。

API 将非空的 `NODE_EXTRA_CA_CERTS` 传给 OpenCode 子进程，相对路径以 API 工作目录为基准转成绝对路径。未设置或仅含空白时使用默认信任库。子进程不继承 `NODE_TLS_REJECT_UNAUTHORIZED`。CA 文件不可用、证书不受信任或主机名不匹配时，平台不会关闭校验重试。

API 启动时读取 `AGENT_RUNTIME_MAX_CONCURRENCY`，默认值为 `2`。如设置该变量，必须填写正整数，留空、零、负数或小数会导致 API 启动失败。每个 API 进程单独计数，所有账号的普通执行、工具会话和 Skill 工作区执行共享名额。内置和手动指定的 OpenCode 均受此限制。子 Agent 不单独计数，该配置不限制 CPU 或内存。

名额用满时，调用按到达该进程的顺序等待。等待期间可以取消，不创建 OpenCode 进程或临时工作区。获得名额后才开始计算 OpenCode 执行超时，业务任务自身的截止时间和租约仍然有效。调用结束并完成清理后，下一项才能使用该名额。

仅在需要固定外部运行时时同时设置 `EVALUATION_OPENCODE_BINARY`、`EVALUATION_OPENCODE_CONFIG` 和 `EVALUATION_OPENCODE_MODEL`，依次为可执行文件绝对路径、OpenCode v2 配置文件绝对路径和 `provider/model`。该模式覆盖账号模型选择。镜像部署时路径须在容器内可用。恢复默认模式请删除这三项，留空也会触发配置校验。

## 数据库

| 配置 | 默认值与作用 |
| --- | --- |
| `SQLITE_PATH` | 默认使用源码数据目录的 `platform.sqlite3` 或容器的 `/data/platform.sqlite3`。容器内自定义路径应位于持久卷内 |
| `POSTGRESQL_URL` | 例如 `postgresql://platform@example.invalid:5432/agent_insight` |
| `OPENGAUSS_URL` | 例如 `postgresql://platform@example.invalid:5432/agent_insight`，使用 PostgreSQL 协议 |
| `MARIADB_URL` | MariaDB 11.4+，例如 `mariadb://platform:example@example.invalid:3306/agent_insight?sslmode=verify-full` |
| `CLICKHOUSE_URL` | HTTP 接口地址。留空时源码使用 `http://127.0.0.1:8123`，镜像使用配套服务 `http://clickhouse:8123` |
| `CLICKHOUSE_DATABASE`、`CLICKHOUSE_USER`、`CLICKHOUSE_PASSWORD` | 默认库 `default`。镜像首次生成配置时使用 `agent_insight` 和随机密码。外置库填写实际账号 |
| `CLICKHOUSE_PORT` | 仅控制配套 ClickHouse 发布到宿主机回环地址的端口，默认 `8123` |

最多配置一个外置事务库。连接串与 MariaDB 分项配置全部留空时使用 SQLite。切换连接不会自动迁移数据。`STORAGE_TRANSACTIONAL_ADAPTER`、`STORAGE_ANALYTICAL_ADAPTER`、`STORAGE_ARTIFACT_ADAPTER`、`STORAGE_CACHE_ADAPTER` 通常留空，显式指定事务库适配器时须与所选数据库一致。

### MariaDB 部署条件

API 与数据库迁移进程优先使用完整的 `MARIADB_URL`，保留原有编码和连接参数。若密钥服务单独注入密码，请将 `MARIADB_URL` 留空，分别为两个进程提供以下环境变量，按各自权限配置账号。

| 环境变量 | 取值 |
| --- | --- |
| `MARIADB_HOST` | 主机名或 IP 地址，例如 `db.example.invalid` |
| `MARIADB_PORT` | 可选，默认为 `3306`，范围为 1 到 65535 |
| `MARIADB_DATABASE` | 目标库名，例如 `agent_insight` |
| `MARIADB_RUNTIME_USER` | 连接账号 |
| `MARIADB_RUNTIME_PASSWORD` | 密钥服务注入的原始密码，无需 URL 编码。例如密码中的 `%40` 会保留为三个字符 |

分项配置会校验 TLS 证书和主机名。需要指定 `sslrootcert`、连接超时等参数时，使用完整连接串。分项配置缺少必填值会阻止启动或迁移。

首次使用空库，InnoDB 须支持 3072 字节索引键。迁移账号需要表、索引和触发器的创建、升级及读写权限。升级至 066 前授予目标库 `CREATE ROUTINE` 和 `EXECUTE` 权限。启用二进制日志时使用 ROW 或 MIXED 格式。默认校验证书及主机名，自签 CA 可通过 `sslrootcert` 指向 API 和迁移进程都能读取的证书。仅在本机隔离测试中使用 `sslmode=disable`。

## 制品存储

| 变量 | 取值和用途 |
| --- | --- |
| `STORAGE_ARTIFACT_ADAPTER` | 留空或 `filesystem` 使用 `PLATFORM_ARTIFACT_DIRECTORY`。设为 `s3` 使用 S3 兼容桶 |
| `OBS_URL` | S3 必填。服务地址，如 `https://storage.example.com:9000` 或 `storage.example.com:9000`，不含路径、凭据和查询参数 |
| `OBS_BUCKET` | S3 必填。部署专用桶，所有实例使用同一个桶 |
| `OBS_ACCESS_KEY`、`OBS_SECRET_KEY` | S3 必填。通过密钥管理服务注入 |
| `OBS_REGION` | 签名和建桶区域，默认 `default`。按服务提供方要求填写 |
| `OBS_SECURE` | 仅在地址省略协议时生效。`true`、`1`、`yes` 使用 HTTPS，其余使用 HTTP |
| `OBS_TLS_VERIFY` | 默认开启证书校验。`false`、`0`、`no`、`off` 只会关闭制品客户端的校验，限隔离测试使用 |

常规 MinIO 地址采用路径寻址。华为云 OBS 区域域名可带桶名前缀。前缀必须与 `OBS_BUCKET` 一致，否则配置校验失败。客户端会去重后按虚拟主机方式寻址。使用 HTTPS 时建议使用无点桶名。对象键由工作空间摘要和制品 ID 组成，与文件系统的相对路径一致。连接超时为 5 秒，空闲超时为 60 秒，客户端关闭自动重试。参见[部署步骤](../../how-to/platform/deploy.md#选择制品存储)。

## 文件、镜像和日志

| 配置 | 默认值与作用 |
| --- | --- |
| `PLATFORM_DATA_DIRECTORY`、`PLATFORM_ARTIFACT_DIRECTORY` | 源码默认 `./data` 及其 `artifacts/` 子目录。镜像将 `platform-data` 挂到 `/data`，产物在 `/data/artifacts` |
| `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` | 源码可指定预构建的完整客户端安装包目录。镜像固定为 `/app/client-installers` |
| `AGENT_INSIGHT_API_IMAGE`、`AGENT_INSIGHT_WEB_IMAGE` | 默认 `agent-insight-api:local`、`agent-insight-web:local` |
| `EVALUATION_HARBOR_STORE` | 题集快照目录。源码部署默认使用 `PLATFORM_DATA_DIRECTORY` 下的 `harbor/`，相对路径以部署目录为准。容器默认使用持久卷中的 `/data/harbor` |
| `EVALUATION_BENCHMARK_SIGNING_KEY` | 任务签名密钥。部署脚本在缺失或留空时生成并保存到 `.env`，自定义值至少 32 字节。多个 API 实例须共用同一密钥和题集存储 |
| `EVALUATION_HARBOR_IMPORTS` | 可选的[评测集导入清单](../../how-to/platform/harbor-benchmark.md#自动导入评测集)。在线部署默认后台导入 SWE-bench Verified，单机离线包默认使用空清单 |
| `EVALUATION_HARBOR_VERIFIER_IMAGE` | 未设置或留空时，API 启动时读取 [verifier-image.json](../../../../extensions/evaluation/benchmarks/harbor/verifier-image.json) 中的 `repository`（华为云 SWR）。填写带命名空间的仓库名时，API 按运行环境版本和自身架构自动补全标签。显式标签或摘要保持原样。见[准备评分镜像](../../how-to/platform/deploy.md#准备评分镜像) |
| `EVALUATION_HARBOR_VERIFIER_PULL_POLICY` | 默认 `missing`，仅在本地缺少默认或自定义仓库镜像时拉取。`never` 仅使用本地镜像，离线包强制使用此策略 |
| `EVALUATION_HARBOR_PYTHON`、`EVALUATION_HARBOR_CLI` | 源码部署可指定服务端 Harbor 解释器和命令路径。留空时启动脚本自动查找或安装，API 镜像已内置 |
| `EVALUATION_HARBOR_GRADING_CONCURRENCY` | 每个 API 进程的并行评分上限，默认 4，范围 1～64 |
| `EVALUATION_HARBOR_TRACE_WAIT_MS` | 设备回执需要 Trace 证据时等待索引的最长时间，默认 120000 毫秒，范围 0～3600000。Benchmark 追加评分单独等待最多 120 秒 |
| `CLICKHOUSE_IMAGE` | 配套镜像默认 `clickhouse/clickhouse-server:26.8` |
| `PLATFORM_LOG_DIRECTORY`、`LOG_LEVEL` | 源码默认 `./logs`，容器写标准输出。级别默认 `warn`，可用 `debug`、`info`、`warn`、`error`。日志级别不区分大小写，忽略首尾空白。 |
| `LOG_MAX_FILE_BYTES`、`LOG_MAX_TOTAL_BYTES`、`LOG_RETENTION_DAYS` | 文件日志默认单文件 8 MiB、合计 128 MiB、保留 7 天 |

## 后台任务和请求限制

| 配置 | 默认值与范围 |
| --- | --- |
| `API_INSTANCE_ID` | 默认随机生成，多实例需各自唯一 |
| `WORKER_LEASE_MS` | 任务租约 20000 ms，范围 1000–300000 |
| `WORKER_FALLBACK_MS` | 兜底扫描间隔 10000 ms，范围 100–60000 |
| `OBSERVATION_MAX_BODY_BYTES` | 观测请求默认 32 MiB，范围 1 KiB–128 MiB |
| `EVALUATION_MAX_DATASET_BYTES` | 评测集文档默认 64 MiB，范围 1 KiB–64 MiB |

Trace 回流、创建评测集和保存草稿共用文档上限。回流请求体上限为 64 MiB，入口代理可允许 65 MiB。外置 MariaDB 的 `max_allowed_packet` 也须容纳整份文档。
