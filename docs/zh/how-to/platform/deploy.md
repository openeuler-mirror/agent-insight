# 部署 Agent Insight

平台支持源码安装和镜像安装。两种方式共用仓库根目录的 `.env.example`。启动脚本读取部署目录下的 `.env`，首次启动时生成随机管理员初始密码及模型凭据加密密钥。部署目录默认取命令执行目录，也可以作为脚本的第一个参数传入。

**事务库默认是 SQLite。分析库必须有 ClickHouse。** SQLite 文件随平台运行，放在持久数据目录。ClickHouse 可以使用已有服务，也可以在镜像安装时由 Compose 启动。

## 选择数据库

| 用途 | 配置 | 默认行为 |
| --- | --- | --- |
| SQLite | `SQLITE_PATH` | 留空时在部署数据目录创建 `platform.sqlite3` |
| PostgreSQL | `POSTGRESQL_URL` | 填现有目标库的连接串，例如 `postgresql://platform@example.invalid:5432/agent_insight` |
| openGauss | `OPENGAUSS_URL` | 填兼容 PostgreSQL 协议的目标库连接串，例如 `postgresql://platform@example.invalid:5432/agent_insight` |
| MariaDB 11.4+ | `MARIADB_URL` | 使用已创建的独立库，例如 `mariadb://platform:example@example.invalid:3306/agent_insight?sslmode=verify-full` |
| ClickHouse | `CLICKHOUSE_URL`，以及 `CLICKHOUSE_DATABASE`、`CLICKHOUSE_USER`、`CLICKHOUSE_PASSWORD` | 源码启动时空地址使用 `http://127.0.0.1:8123`。镜像启动脚本在地址为空时使用配套 ClickHouse 容器 |

使用外置事务库时，先创建目标库并给平台账号授予执行建表和升级所需的权限。PostgreSQL、openGauss 和 MariaDB 的连接串只能选一个。连接错误会终止初始化。已有部署还可使用 `OBS_DATABASE_URL` 和原有 `OBS_CLICKHOUSE_*` 配置。

MariaDB 首次迁移使用空库。在支持 3072 字节 InnoDB 索引键的实例上，给迁移账号授予目标库的表、索引和触发器创建、升级权限及读写权限。升级至 066 前，确认迁移账号在目标库拥有 `CREATE ROUTINE` 和 `EXECUTE` 权限，供条件唯一触发器调用存储过程。连接默认验证服务端证书及主机名，自签 CA 可通过 `sslrootcert` 指定容器内可读的证书路径。仅在本机隔离测试中可显式使用 `sslmode=disable`。启用二进制日志时使用 ROW 或 MIXED 格式。源代码和镜像均通过 `npm run observation:migrate` 初始化，`/ready` 校验版本及迁移状态。MariaDB 先校验旧标识的长度和字符集，再将既有部署升级到 PostgreSQL/openGauss 的共同迁移基线。预检报告的异常值需要核实后重试。若报告公共版本缺少 MariaDB 方言登记或校验不符，使用包含匹配实现的版本重试，此类失败发生在写入迁移标记之前。恢复中断的 DDL 升级时使用升级前的备份。

MariaDB 逻辑备份须同时导出存储过程和触发器。以下示例备份 `agent_insight`，并还原到另一实例上预先创建的同名空库。将主机名和账号替换为实际值，确保备份账号能读取例程定义，目标实例上已有对应的定义者账号及权限。

```sh
mariadb-dump --host=SOURCE_HOST --user=BACKUP_USER --password --single-transaction --routines --triggers agent_insight > agent_insight.sql
mariadb --host=RESTORE_HOST --user=RESTORE_USER --password agent_insight < agent_insight.sql
```

066 的条件唯一约束依赖存储过程 `agent_insight_change_claim` 和 13 个触发器。平台事务库账号须能在当前库的 `information_schema.ROUTINES` 和 `information_schema.TRIGGERS` 中看到这些对象。恢复后启动 API，确认 `/ready` 通过再切换流量。遗漏存储过程或任一必需触发器时，就绪检查会报告结构不兼容。此时使用同时包含例程和触发器的完整备份重新恢复，再检查就绪状态。[mariadb-dump 参数说明](https://mariadb.com/docs/server/clients-and-utilities/backup-restore-and-import-clients/mariadb-dump)

SQLite 默认用于单机部署。新库文件和旧 `master` 的 `witty_insight.db` 使用不同的 schema，旧数据需要单独导入。切换事务库的连接配置也需要单独迁移数据。ClickHouse 继续保存 Trace、Span 和分析数据。

SQLite 的迁移记录在 API 打开数据库时校验一次。升级、恢复备份或切换 `SQLITE_PATH` 前，先停止所有访问该 SQLite 文件的 API 实例和其他进程，确认旧连接已关闭。然后执行迁移或切换到目标库，重新启动 API。每个实例打开数据库后重新校验，校验失败会阻止启动。

升级可见摘要或恢复备份时，先停用访问两库的旧版 API。恢复时使用同一时间点的事务库和 ClickHouse 备份，再执行 `npm run observation:migrate`。同步版本缺失或不一致时，查询会沿用回执校验路径。迁移命令会重建可见摘要索引，并根据原始 Span 修复已索引 Jiuwen Trace 的子 Agent 分类。

## 源码安装

准备 Node.js 22.13 或以上、npm、Bash 和一个可连接的 ClickHouse。构建完整的客户端安装包还需要 Python 3.11 或以上及 pip。已有安装产物时，可在 `.env` 中指定 `PLATFORM_INSTALL_ARTIFACT_DIRECTORY`。

在仓库根目录执行启动脚本。

```sh
bash scripts/start-source.sh
```

脚本首次运行会生成 `.env`。需要提前配置外置库时，可先运行 `bash scripts/prepare-deployment-env.sh .env source` 生成含初始密码和 `OBS_TOKEN` 的配置，填写连接参数后再启动。默认账号名是 `admin`，初始密码见 `PLATFORM_LOCAL_ACCOUNT_PASSWORD`。如果本机已经有 ClickHouse，默认来源是 `http://127.0.0.1:8123`，其他地址填入 `CLICKHOUSE_URL`。自行部署时，按官方指南安装 ClickHouse 并配置认证。[ClickHouse 官方部署指南](https://clickhouse.com/docs/install)

脚本分别安装平台和 Web 的 npm 依赖，生成客户端安装产物并构建 Web，然后执行数据库迁移。API 的 `/ready` 通过后启动 Web。默认入口是 `http://127.0.0.1:4311`。文件产物放在 `data/artifacts/`，日志从 `logs/` 查看。可以通过 `PLATFORM_DATA_DIRECTORY`、`PLATFORM_LOG_DIRECTORY` 指定路径。

默认在 `data/client-installers/<Git 提交号>/` 缓存完整安装包。切换提交后会重新构建。安装包源码有本地改动或部署包没有 Git 信息时，每次启动重新构建。构建 AutoGen 安装包需要 pip 能获取构建依赖。离线部署可在构建机上生成同版本安装包，并将 `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` 指向该目录。升级时一并更新这个自定义目录。

通过服务器 IP 访问时，在 `.env` 中把 `WEB_BIND_HOST` 设为服务器的监听 IP，把 `PLATFORM_LOCAL_ACCOUNT_ORIGIN` 设为浏览器访问的地址，例如 `http://192.0.2.40:4311`。登录时使用配置中的协议、主机和端口。也可以用反向代理提供 HTTPS，把该变量改为代理公开的 HTTPS 地址。

## 镜像安装

安装机需要 Docker Engine 和 Docker Compose v2。通过 `AGENT_INSIGHT_API_IMAGE` 和 `AGENT_INSIGHT_WEB_IMAGE` 指定同版本的镜像。通过 `AGENT_INSIGHT_ENV_FILE` 可以指定自定义的环境文件。

### 构建平台镜像

构建机需要 Docker Buildx 和基础镜像、npm、Debian、Python 依赖的下载权限。用 `docker buildx inspect --bootstrap` 核对支持的架构。按目标平台选择一条命令。

```sh
bash scripts/build-images.sh amd64  # Linux x86-64
bash scripts/build-images.sh arm64  # Linux ARM64
bash scripts/build-images.sh all    # 依次构建以上两种架构
```

脚本以所在仓库为构建上下文，按架构将 API 和 Web 镜像载入本机 Docker，核对架构并打印大小、耗时及对应启动命令。标签格式为 `<版本>-<架构>`，默认版本取 Git 短提交号，已跟踪文件有修改时追加 `-dirty`，无 Git 信息时用 `local`。可用 `--version` 指定版本。正式发布请使用干净的源码并固定版本。

Web 镜像交付 Next.js standalone 生产产物、静态资源和 Node.js 运行时。动态页面、登录跳转、`/install` 和 `/v1` 转发都依赖该运行时。API 镜像包含服务端代码、生产依赖、内置 Skill、Harbor 运行环境和预先生成的客户端安装包。构建缓存由 BuildKit 管理。

默认按架构导出一个包含 API 和 Web 的 `.tar.gz` 压缩包，并生成 `MD5SUMS`。输出目录默认为 `dist/images-<版本>-<架构或 all>-<UTC 时间>/`，可用 `--output` 指定新目录。只在本机构建并加载时加 `--load-only`。构建机需要 gzip 和 md5sum 或 md5。安装机可直接用 `docker load -i` 导入压缩包，无需手动解压。

### 离线导出和启动

构建机上指定一个不存在的输出目录。将整个输出目录及同版本的 `scripts/`、`deploy/`、`.env.example` 复制到安装机，保持仓库相对路径。另行预载同架构的 `clickhouse/clickhouse-server:26.8` 或配置外置 ClickHouse。

```sh
# 构建机
bash scripts/build-images.sh all --version v1 --output dist/images-v1

# 安装机，以下示例使用 amd64，校验失败时停止
(cd dist/images-v1 && md5sum -c MD5SUMS) &&
docker load -i dist/images-v1/agent-insight-v1-amd64.tar.gz &&
AGENT_INSIGHT_API_IMAGE=agent-insight-api:v1-amd64 \
AGENT_INSIGHT_WEB_IMAGE=agent-insight-web:v1-amd64 \
  bash scripts/start-image.sh
```

上述镜像名只对本次启动生效。后续沿用该版本时，将两个镜像名写入所选环境文件。

更新镜像后，重跑 `bash scripts/start-image.sh`，保留原有数据卷。维护时通过同一套 Compose 配置显式重启 `api` 服务，Compose 会接着重启共享网络的 Web 服务。

镜像启动脚本在未配置外置 ClickHouse 时启用配套 ClickHouse 容器，从镜像仓库拉取缺少的镜像。首次生成的 `.env` 已包含配套 ClickHouse 的账号和随机密码。沿用已有 `.env` 时，填写 `CLICKHOUSE_USER` 和 `CLICKHOUSE_PASSWORD` 以启用配套容器，或填写 `CLICKHOUSE_URL` 及对应认证参数以连接已有服务。外置数据库地址要能从容器内访问。Compose 在数据库可用后运行一次迁移容器，迁移成功后启动 API 和 Web。SQLite 与文件产物使用 `platform-data` 卷，配套 ClickHouse 使用自己的 `clickhouse-data` 卷。SQLite 的自定义路径应位于 API 容器挂载的数据目录内。在仓库根目录部署后，可以用下面的命令查看 API 和 Web 日志。

```sh
AGENT_INSIGHT_ENV_FILE="$PWD/.env" docker compose --project-directory "$PWD" --env-file .env -f deploy/compose/platform.yaml logs api web
```

默认发布口仅绑定宿主机的回环地址。通过服务器 IP 访问时，在 Compose 使用的 `.env` 中设置 `WEB_BIND_HOST` 和 `PLATFORM_LOCAL_ACCOUNT_ORIGIN`。独立账号登录支持 HTTP 和 HTTPS。使用入口代理时，同时转发 HTTP 和设备 WebSocket。客户端从浏览器访问的平台地址生成安装命令。

源码启动直接加载 `extensions/<模块>/skills/` 的内置 Skill，API 镜像已包含同样的目录和资源。诊断、Skill 测试集生成、Skill 生成和优化沿用各自的模型配置。

源码和镜像部署均可在 `.env` 中通过 `EVALUATION_MAX_DATASET_BYTES` 设置评测集文档上限，单位为字节，默认 `67108864`（64 MiB），可设为 `1024` 至 `67108864` 之间的整数。Trace 回流、创建评测集和保存编辑草稿共用这个上限。Trace 回流接口的请求体上限为 64 MiB。独立入口代理可将评测集写入接口的请求体上限设为 65 MiB，为草稿请求的外层 JSON 预留空间。使用外置 MariaDB 时，`max_allowed_packet` 也需要容纳整份文档对应的写入请求。

## 运行自定义评估器的 Skill 脚本

镜像部署使用独立的脚本执行服务。API 通过内部 HTTP 请求发送已固定的 Skill 文件、入口路径和用例 JSON，并将脚本标准输出交回评估器。只读取 Skill 附件时由 API 直接读取文件。

1. 在 Docker 主机为执行服务准备专用的 rootless Docker daemon，使用 cgroup v2 和 systemd，并确认 CPU、内存和进程数控制器已授权。脚本使用 1 vCPU、256 MiB 内存、48 个进程的上限，单次执行超时为 15 秒。
2. 在该 daemon 下提前拉取或导入 `python:3.11-slim` 和 `node:22-alpine`。构建同版本执行服务镜像，或用 `EVALUATION_SKILL_RUNNER_IMAGE` 指定已加载的镜像。

   ```sh
   docker build -f deploy/images/Dockerfile --target skill-runner -t agent-insight-skill-runner:local .
   ```

3. 在部署目录的 `.env` 设置 `EVALUATION_SKILL_RUNNER_DOCKER_SOCKET`，例如 `/run/user/1001/docker.sock`，并设置至少 32 个字符的随机 `EVALUATION_SKILL_RUNNER_TOKEN`。运行 `bash scripts/start-image.sh`。直接使用 Compose 时，在 `platform.yaml` 后追加 `-f deploy/compose/evaluator-skill-runner.yaml`。

执行服务通过独立 Compose 网络供 API 访问。它把 Skill 文件上传到 daemon 管理的临时卷，脚本容器以只读方式挂载该卷，并以非 root 用户在无网络的环境中运行。启动时会检查 Docker 类型、资源限制支持及两张解释器镜像。若单独部署执行服务，用 `EVALUATION_SKILL_RUNNER_URL` 和 `EVALUATION_SKILL_RUNNER_TOKEN` 连接，跨主机使用 HTTPS。源码启动也支持这组配置，未配置时沿用本机 Docker。 [Docker rootless 资源限制](https://docs.docker.com/engine/security/rootless/tips/#limiting-resources)

## 自定义 Benchmark 评测集

把 [评测集清单示例](../../../../deploy/config-examples/benchmark-datasets.example.yaml) 复制到部署目录的 `config/benchmark-datasets.yaml`，与部署目录下的 `.env` 一起保留。源码和镜像部署使用同一份清单。配置字段和路径优先级见 [自动导入评测集](harbor-benchmark.md#自动导入评测集)。

## 客户端安装

登录平台后打开「客户端安装」，选中 OpenCode 等框架，在 Agent 所在机器执行页面给出的 `curl` 命令。安装程序识别本机操作系统。OpenCode 安装脚本把平台地址及个人上报 Key 写到客户端的 `~/.agent-insight/.env`。

升级已有采集器时，重新执行所选框架的安装命令。安装器更新该框架由 Agent Insight 管理的插件或上报配置，对已知会冲突的旧组件做替换或备份停用。用户自定义配置和不同账号的待发数据应各自保留。已经运行的框架进程需要重新加载配置或在任务结束后重启。

普通 Agent 框架可以多选。选择 LangChain / LangGraph、LlamaIndex 或 AutoGen 时，页面会清空其他选择，只展示该框架的接入步骤。LangChain / LangGraph 提供 OTLP 环境变量和应用代码，LlamaIndex 提供一键安装和应用注册代码，AutoGen 提供 Python SDK 安装命令和应用配置。再点一次该选项即可收起。

在 Linux 或 macOS 接入普通 Agent 时，安装命令默认安装采集器和常驻客户端，相同的平台、账号和框架配置可反复使用同一条命令。在目标设备上执行时，脚本会自动向平台申请设备注册令牌。采集、常驻服务和 RAS 事件队列的失败分别报告，已成功完成的步骤保留。常驻客户端用已有的 OpenCode 可执行文件及用户配置运行任务。Linux 需要可用的 systemd 用户服务管理器。通过 SSH 安装时，脚本可连接当前用户已运行的 systemd 用户服务管理器。macOS 使用 LaunchAgent。安装程序将设备身份保存在 Agent Insight 客户端目录，使用经平台确认的 WebSocket 启动回执判断设备是否上线。重装时复用同一账号的设备身份。独立部署、DNS 或代理配置发生变化时，请确认脚本发布地址与控制台的公开地址一致。

源码和镜像都提供 `/install` 及同一套客户端产物。自定义 `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` 的部署需要发布包含常驻客户端的安装产物目录。常驻客户端主机需要 Node.js 20.3 或以上版本。设备通过平台公开的 HTTP 或 HTTPS 地址注册，分别使用 `ws://` 或 `wss://` 连接。使用入口代理时，需要转发设备 WebSocket。

用户名免登录安装默认关闭。仅在受控内网需要 ucode 等系统接入时，在平台的部署环境文件中设置 `PLATFORM_USERNAME_INSTALL_ENABLED=true`，保持 `PLATFORM_LOCAL_ACCOUNT=1` 并重启 API。启用后，能访问该入口的调用方可凭用户名获取个人采集 Key。详见[客户端安装与接入](client-install.md#3-用户名直连安装ucode)。

## 数据库依赖怎么交付

单机镜像安装可以随 Compose 提供必要的数据库服务，一键启动后各自使用持久卷。已有数据库的部署由用户填写连接信息，安装脚本负责验证和迁移。源码安装提供 ClickHouse 安装和连接指导，平台脚本检查数据库是否可用。Langfuse 也提供配套数据库的 Compose 环境，并支持连接用户自有的 ClickHouse。[Langfuse Compose](https://langfuse.com/self-hosting/deployment/docker-compose) · [使用自有 ClickHouse](https://langfuse.com/self-hosting/deployment/infrastructure/clickhouse)

## 平台内置 OpenCode

源码启动脚本用 npm 安装并检查锁定版本的 OpenCode v2，API 镜像已包含目标架构的可执行文件。两种方式都无需全局安装或编写 OpenCode 配置。离线导入镜像后无需下载 OpenCode，仍需能从 API 所在环境访问模型服务。

1. 登录任务所属账号，打开「模型注册」，保存并启用一个支持流式输出的模型。使用诊断工具时，模型还须支持工具调用。
2. 创建普通实验，选择平台 OpenCode 执行后评分，查看用例输出和评分。切换激活模型后，新任务直接生效，无需重启。
3. 若下发到用户设备，仍需在该设备安装并配置对应 Agent。平台不会向设备分发模型注册中的凭据。

每个 API 进程默认最多同时执行 2 个平台 OpenCode 任务，后续调用按顺序等待。例如两个 API 副本各用默认配置，最多同时执行 4 个任务。资源紧张时，可在部署使用的 `.env` 中设置 `AGENT_RUNTIME_MAX_CONCURRENCY=1`，然后重启源码服务或用原启动命令重新创建 API 容器。设备下发和直连模型的调用不占用这些名额。

以下操作会使用平台内置运行时。

- 评测中选择平台 OpenCode 的普通实验、单用例重试、独立评测任务、批量执行和灰度对比。
- 默认的 Trace 和用例诊断、产物诊断，以及调试工作台的单次和 A/B 执行。
- Skill 工作台按快照执行用例、从诊断生成优化草稿，以及对原版本和候选版本重新执行的行为复测。

仅对已有 Trace 评分、模型连接测试和普通模型评估可直接使用已有证据或模型接口。设备下发、Benchmark 沙箱及可选的远程交互服务有各自的执行环境。

未注册模型时平台仍可启动。需要模型的任务会提示缺少可用模型。多实例部署请共用事务库和设置加密密钥。如需覆盖内置运行时，请同时设置服务器上可执行文件的绝对路径 `EVALUATION_OPENCODE_BINARY`、配置文件的绝对路径 `EVALUATION_OPENCODE_CONFIG` 和模型标识 `EVALUATION_OPENCODE_MODEL`。

## 自定义模型服务

在「模型注册」填写自定义服务的 HTTP 或 HTTPS 地址、协议和模型名称，连接测试通过后即可保存。服务地址需要能从 API 服务所在的网络访问。源码和镜像启动脚本会在 `.env` 中补齐缺失或为空的 `PLATFORM_SETTINGS_ENCRYPTION_KEY`，后续部署沿用同一密钥。备份和迁移数据库时应同时保留该密钥。共用事务数据库的多个实例应事先配置同一个密钥。

直接使用 Docker Compose 时，先运行 `bash scripts/prepare-deployment-env.sh .env image` 初始化准备传给 Compose 的环境文件。已有部署使用自己的环境文件路径。

模型请求沿用平台通用协议，不根据模型名称指定推理等级，也不按网关地址注入专用参数。可配置推理等级留待独立功能接入；当前不主动发送推理等级字段，是否思考取决于上游模型的默认行为。

连接测试超时仅控制健康检查；诊断的生成调用使用任务预算。`MODEL_COMPLETION_TIMEOUT`、`MODEL_COMPLETION_TRUNCATED`、`MODEL_UPSTREAM_HTTP_ERROR` 分别表示生成超时、输出截断和上游 HTTP 拒绝。可用返回的错误编号或请求编号查找平台日志。
