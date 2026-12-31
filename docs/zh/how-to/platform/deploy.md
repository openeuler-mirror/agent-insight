# 部署 Agent Insight

[English](../../../en/how-to/platform/deploy.md) · [配置参考](../../reference/platform/configuration.md) · [升级与回滚](upgrade-and-rollback.md) · [备份与恢复](backup-and-restore.md)

单机默认使用 **SQLite** 保存事务数据。**ClickHouse 必需**，用于 Trace、Span 和分析数据。两种部署方式都启动 Web 和 API。以下命令均在仓库根目录执行。已有部署请先看[升级与回滚](upgrade-and-rollback.md)。

| 现场条件 | 选择 | 需要准备 |
| --- | --- | --- |
| 有 Docker，可联网，没有数据库 | [镜像安装](#镜像安装) | Docker Engine、Compose v2 和配套的 API、Web 镜像。启动脚本可拉起配套 ClickHouse |
| 单机离线，未安装 Compose | [用 GitCode 手动生成单机离线包](#用-gitcode-手动生成单机离线包) | Linux 和 Docker Engine，默认包含 PostgreSQL 与 ClickHouse |
| 离线服务器 | [离线导出和启动](#离线导出和启动) | 同架构平台镜像、同版本部署脚本和配置文件，另备 ClickHouse 镜像或服务 |
| 从源码构建 | [源码安装](#源码安装) | Node.js、npm、Bash、Python 3.11+、可连接的 ClickHouse 及下述安装依赖 |
| 已有数据库 | [选择数据库](#选择数据库) | 两种方式都可使用外置数据库。先填连接信息再启动 |

**实验所需的 Docker 环境**

- **服务端**执行普通实验、给已有 Trace 或 Skill 实验评分、运行 Benchmark 追加评估器时，需要启动 Docker，确保 API 能访问该 Docker 并已[准备评分镜像](#准备评分镜像)。源码部署也适用。仅使用 Benchmark 官方评分时，可省去服务端评分镜像。
- **执行设备**运行 [Harbor Benchmark](harbor-benchmark.md) 时需要安装并启动 Docker。仅采集 Trace 或为普通实验在本机作答时，设备无需安装 Docker。

## 选择部署目录和环境文件

第一个参数是部署目录，省略时使用当前目录。默认读取部署目录的 `.env`。文件不存在时，启动脚本根据 [.env.example](../../../../.env.example) 生成配置、管理员初始密码、引导令牌和加密密钥。已有文件请保留。修改 `.env.example` 不会更新已有的 `.env`。

启动脚本会自动配置 [Harbor Benchmark](harbor-benchmark.md)。首次安装或升级时，若 `EVALUATION_BENCHMARK_SIGNING_KEY` 缺失或为空，脚本会生成独立的签名密钥并写入部署用的 `.env`。重启时复用原值。请将该文件与题集数据一同备份。多实例部署应在启动前共享同一密钥和题集存储。

要提前填写镜像标签、端口或数据库连接，可先生成配置。按部署方式二选一。

```sh
bash scripts/prepare-deployment-env.sh .env image
# 或在源码部署时执行
bash scripts/prepare-deployment-env.sh .env source
```

也可以在启动命令前设置 `AGENT_INSIGHT_ENV_FILE`。相对路径从部署目录解析。以下两个示例分别使用 `/opt/insight/config/source.env` 和 `/etc/insight/platform.env`。后文示例使用默认目录和文件，请按实际部署替换。

```sh
AGENT_INSIGHT_ENV_FILE=config/source.env bash scripts/start-source.sh /opt/insight
AGENT_INSIGHT_ENV_FILE=/etc/insight/platform.env bash scripts/start-image.sh /opt/insight
```

- 源码启动通过 Node 的 `--env-file` 读取文件。已导出的同名变量优先。数据和日志的相对路径从部署目录解析。
- 镜像启动用 Compose 的 `--env-file` 解析镜像名、端口映射等，用 `env_file` 把配置传给迁移和 API 容器。Compose 显式指定的容器变量优先。宿主机变量只有配置了传递才会进入容器。

## 访问地址和端口

默认监听全部 IPv4 网卡的 4311 端口。只需本机访问时设置 `WEB_HOST=127.0.0.1`。如需通过 `http://192.0.2.40:3000` 访问，修改所选环境文件中的 Web 端口。

```dotenv
WEB_HOST=0.0.0.0
WEB_PORT=3000
PLATFORM_PUBLIC_URL=
```

HTTP 直连 IP 时 `PLATFORM_PUBLIC_URL` 留空。请限制明文 HTTP 的访问范围。使用域名、HTTPS 或反向代理时填浏览器实际访问的源，并转发设备 WebSocket。详见[网络与访问地址](../../reference/platform/configuration.md#网络与访问地址)。

## 选择数据库

- **SQLite** 适合单机。留空全部外置事务库连接串和 MariaDB 分项配置即可。旧 `master` 的 `witty_insight.db` 需要单独导入，不能直接用作 `platform.sqlite3`。
- **PostgreSQL、openGauss、MariaDB** 先创建目标库并授权，然后只填写 `POSTGRESQL_URL`、`OPENGAUSS_URL`、`MARIADB_URL` 中适用的一项。MariaDB 也可以留空连接串，向 API 和迁移进程分别注入主机、端口、库名、账号和原始密码。更换连接串不会搬迁数据。参见[连接示例及 MariaDB 要求](../../reference/platform/configuration.md#数据库)。
- **已有 ClickHouse** 填写 `CLICKHOUSE_URL`、`CLICKHOUSE_DATABASE`、`CLICKHOUSE_USER` 和 `CLICKHOUSE_PASSWORD`。镜像部署请使用容器可达的地址。外置库连接失败时启动会停止。

连接串按 `协议://用户名:密码@主机:端口/库名` 填写。上表的数据库用户名是 `demo_user`，原始密码是 `demo_mima`，目标库名是 `agent_insight`。将密码写入连接串时，对其中的特殊字符做 URL 编码，例如 `@` 写成 `%40`、`#` 写成 `%23`、`%` 写成 `%25`。末尾的 `?sslmode=verify-full` 表示客户端要验证数据库的 TLS 证书和主机名。

主机和端口取决于哪里发起连接。以名为 `postgresql` 的容器、端口映射 `127.0.0.1:15432:5432` 为例，同一 Docker 自定义网络内的 API 容器填写 `postgresql:5432`，在宿主机上运行的程序填写 `127.0.0.1:15432`。数据库部署在另一台服务器时，填写连接方可访问的数据库域名或 IP 及其监听端口。

### 升级已运行过 Harbor 预发布版的数据库

先停止所有旧版 API 和写入任务，备份事务库、ClickHouse 和归档目录，在副本上演练升级。只用一个部署进程执行迁移。源码部署运行 `npm run observation:migrate`，镜像部署使用随版本提供的迁移入口。

正式迁移顺序是 `073-account-session-deadlines.sql`、`074-device-result-saved.sql`、`075-experiment-trace-links.sql`。已执行正式 073 的库会按顺序补齐后两项。预发布库如果在 072 后执行了旧版设备结果迁移，或同时执行了旧版 Trace 迁移，迁移程序会核对全部历史文件名和校验和。完全匹配时，程序补建账号会话字段并更新旧编号，保留已保存的结果和 Trace 关联，不重复执行这两项 SQL。

迁移成功后，核对事务库 `agent_insight_schema_migrations` 中上述三条记录，启动新版 API 并确认 `/ready` 返回 200 后再恢复流量。若历史校验失败，保留备份并检查实际版本和校验和，禁止手工删除记录或跳过校验。回退旧版服务前先恢复升级前的备份。

## 选择制品存储

默认继续使用文件系统。新部署可以为所有 API 实例和迁移进程配置相同的 [S3 兼容存储](../../reference/platform/configuration.md#制品存储)。例如，使用 MinIO 时在部署环境文件中设置以下三项，并通过 Secret 注入 `OBS_ACCESS_KEY` 和 `OBS_SECRET_KEY`。

```dotenv
STORAGE_ARTIFACT_ADAPTER=s3
OBS_URL=https://storage.example.com:9000
OBS_BUCKET=agent-insight
```

使用独立的私有桶，授予检查桶、读写和删除对象及分段上传所需权限。桶不存在时还需建桶权限。每个存储实例在首次写入时检查桶，并发写入共享这次检查。检查成功后，后续写入直接上传。如果检查失败，或上传时服务端返回 `NoSuchBucket`，本次写入会报错，下一次写入会重新检查桶。

上传前会在系统临时目录暂存完整制品，请为并发写入预留空间。部署后写入一份测试制品，再从另一个实例读取，确认桶权限和内容。就绪检查不验证对象存储连通性。

并发写入相同制品时，每次分段上传使用独立的上传 ID。授予 `s3:AbortMultipartUpload` 权限，以便在请求失败时清理本次上传。建议配置桶的生命周期规则，定期清理进程意外退出后遗留的未完成上传。

导入旧版数据时，`online_witty.py` 从选定的 API 容器读取制品配置。使用 S3 时，在线迁移将账号台账保存在该容器共享的 `/data` 卷中，以便重试时识别已导入的账号。使用 `--show-target` 核对 S3 端点和桶名，更换端点或桶后需重新确认目标。直连导入脚本 `direct_witty.py` 默认使用文件系统。若目标使用 S3，请在脚本的执行环境中设置 `STORAGE_ARTIFACT_ADAPTER=s3` 和相同的 `OBS_*` 变量。两种模式的迁移报告均记录 S3 端点和桶名，不记录密钥。

切换适配器不会复制历史制品，也不会从另一后端补读。已有数据的部署应保留原配置，直至停写、备份、复制并核对全部对象。回退前同步切换后新增的制品。保留平台数据卷，SQLite、Harbor 等仍有独立的本地文件。客户端安装包目录不受此设置影响。

## 镜像安装

准备本机 Docker Engine、Compose v2 和配套的 API、Web 镜像。使用 `AGENT_INSIGHT_API_IMAGE` 和 `AGENT_INSIGHT_WEB_IMAGE` 指定镜像，默认分别为 `agent-insight-api:local` 和 `agent-insight-web:local`。需要服务端评分时，请同时[准备评分镜像](#准备评分镜像)。

启动脚本通过本机 Unix 套接字复用部署用的 Docker，自动识别套接字所属组并验证 API 能访问同一个 Docker。**仅 API 获得 Docker 管理权限**，请使用可信 API 镜像。只读挂载仍允许调用 Docker 管理接口。评分容器按题创建，禁网且不挂载套接字。详见[服务端评分](harbor-benchmark.md#普通实验的服务端评分)。

```sh
bash scripts/start-image.sh
```

`CLICKHOUSE_URL` 留空时，脚本启用配套 ClickHouse，Compose 会尝试拉取本机缺少的镜像。首次生成的镜像配置已包含数据库账号和随机密码。沿用已有文件时须填写 `CLICKHOUSE_USER` 和 `CLICKHOUSE_PASSWORD`。数据库就绪后先运行迁移容器，再启动 API 和 Web。SQLite 和文件产物使用 `platform-data` 卷，配套 ClickHouse 使用 `clickhouse-data` 卷。

默认使用 Docker 命名卷。如需将数据保存到指定的宿主机目录，请在启动前完成[配置宿主机挂载目录](#配置宿主机挂载目录)。

### 准备评分镜像

源码和镜像部署都由 API 按需启动评分容器。请在 API 访问的 Docker 中准备镜像，无需单独启动评分服务。

| 部署方式 | 准备步骤 |
| --- | --- |
| 在线部署（默认） | `EVALUATION_HARBOR_VERIFIER_IMAGE` 未设置或留空时，API 从随附的 [verifier-image.json](../../../../extensions/evaluation/benchmarks/harbor/verifier-image.json) 读取 `repository`，当前为华为云 SWR 的 `swr.cn-east-3.myhuaweicloud.com/agent-insight-2/agent-insight-verifier` |
| 本地构建或导入 | 将 `EVALUATION_HARBOR_VERIFIER_IMAGE` 设为本地完整标签，如 `agent-insight-verifier:v1.0.0-amd64`。可[只构建评分镜像](harbor-benchmark.md#普通实验的服务端评分)，或导入 `build-images.sh` 导出的整包 |
| Docker Hub 或其他镜像仓库 | 确认仓库已发布所需版本和架构的镜像，在部署目录的 `.env` 填写带命名空间的仓库名 |
| GitCode 单机离线包 | 打包时勾选「Harbor 评测沙箱」。安装脚本导入对应的 UBI9 镜像，强制使用 `never`，无需配置仓库 |

默认配置如下，无需手动填写。要覆盖默认仓库，请在部署目录的 `.env` 中将第一项设为仓库名，例如 `registry.example.com:5000/team/agent-insight-verifier`。启动命令中显式设置的环境变量优先于 `.env`。

```dotenv
EVALUATION_HARBOR_VERIFIER_IMAGE=
EVALUATION_HARBOR_VERIFIER_PULL_POLICY=missing
```

使用默认仓库或只填仓库名时，API 启动时读取[评分运行环境版本清单](../../../../extensions/evaluation/benchmarks/harbor/verifier-runtime.json)的最后一个版本，并按 API 进程架构补全标签。例如版本为 `v1.0.0` 时，x86-64 使用标签 `v1.0.0-amd64`，ARM64 使用标签 `v1.0.0-arm64`。升级或回滚 API 时可沿用同一份配置。

如果仓库使用自定义标签，或需要固定镜像，请显式填写 `:标签` 或 `@sha256:摘要`。API 会原样使用，包括显式指定的 `:latest`。修改配置后重新运行启动脚本。

API 先对解析后的镜像名执行 `docker image inspect`，本地已有则直接复用。只有镜像名包含 `/`、策略为 `missing` 且本地缺失时，才会执行 `docker pull --quiet`。显式填写不含 `/` 的本地镜像名，或将拉取策略设为 `never`，即可禁止联网拉取评分镜像。

启动时的后台拉取失败只记日志。需要评分的实验会在下发前按策略重试并自检。若拉取失败，检查镜像名、仓库访问权限及网络。私有仓库可由已登录的部署账号在同一 Docker 中提前执行 `docker pull <完整镜像名>`，再用 `docker image inspect <完整镜像名>` 确认，随后重试实验。若自检失败，检查架构、只读挂载和 seccomp 支持。

### 构建平台镜像

构建机需要 Docker Buildx 和基础镜像、npm、Debian、Python 依赖的下载权限。用 `docker buildx inspect --bootstrap` 核对支持的架构。按目标平台选择一条命令。

```sh
bash scripts/build-images.sh amd64  # Linux x86-64
bash scripts/build-images.sh arm64  # Linux ARM64
bash scripts/build-images.sh all    # 依次构建以上两种架构
```

脚本以所在仓库为构建上下文，按架构将 API、Web 和评分镜像载入本机 Docker，核对架构并打印大小、耗时及对应启动命令。评分镜像独立使用 `<运行环境版本>-<架构>`。构建前用 Python 3 校验版本清单。`--version` 只设置 API、Web 和导出包版本，默认版本取 Git 短提交号，已跟踪文件有修改时追加 `-dirty`，无 Git 信息时用 `local`。可用 `--version` 指定版本。正式发布请使用干净的源码并固定版本。

Web 镜像交付 Next.js standalone 生产产物、静态资源和 Node.js 运行时。动态页面、登录跳转、`/install` 和 `/v1` 转发都依赖该运行时。API 镜像包含服务端代码、生产依赖、内置 Skill、Harbor 运行环境和预先生成的客户端安装包。构建缓存由 BuildKit 管理。

Web 和 API 分开部署时，在 **Web 容器的运行环境**中设置 `AGENT_INSIGHT_API_URL`，例如 `http://api:4310`。Web 在请求时读取该地址，供 `/install`、`/v1` 及其子路径转发和会话校验使用。可包含路径前缀。协议须为 HTTP 或 HTTPS，含凭据、查询串或片段的地址会导致请求失败。更新地址后重启 Web 即可复用原镜像。`PLATFORM_PUBLIC_URL` 仍填写用户访问的公开地址。

未设置或留空时默认使用 `http://127.0.0.1:4310`。配套 Compose 与离线部署共享 API 的网络，沿用默认值。源码启动脚本根据 `API_HOST` 和 `API_PORT` 自动生成此地址。

默认按架构导出一个包含 API、Web 和评分镜像的 `.tar.gz` 压缩包，并生成 `MD5SUMS`。输出目录默认为 `dist/images-<版本>-<架构或 all>-<UTC 时间>/`，可用 `--output` 指定新目录。只在本机构建并加载时加 `--load-only`。构建机需要 gzip 和 md5sum 或 md5。安装机可直接用 `docker load -i` 导入压缩包，无需手动解压。

### 发布评分镜像到仓库

仅供维护者使用。`build-images.sh` 和 GitCode 离线打包流程都不会推送评分镜像。需要为联网部署提供下载时，在有发布权限的构建机上登录目标仓库，替换下方占位符。对已构建、自检通过且尚未发布的本地镜像，分别以 `amd64` 和 `arm64` 执行。

```sh
arch=amd64
repo=docker.io/your-team/agent-insight-verifier
version=$(python3 -IB deploy/images/verifier_version.py) &&
docker tag "agent-insight-verifier:$version-$arch" "$repo:$version-$arch" &&
docker push "$repo:$version-$arch"
```

记录推送返回的摘要，核对目标架构并验证部署端可拉取。已发布标签不可覆盖。基础镜像、OpenCode 或其他运行依赖变化时，按[版本规则](../../../../AGENTS.md#评测沙箱镜像版本管理)追加新版本。仅修改评分业务代码时更新 API 即可。

### 用 GitCode 手动生成单机离线包

目标机需要 Linux 和 Docker Engine，无需 Compose 或外网。构建机需要联网。将[工作流 YAML](../../../../.atomgit/workflows/package-offline.yml) 和打包脚本一起合入默认分支 `master`，即可在 Actions 中使用[手动工作流](https://docs.gitcode.com/docs/help/home/org_project/pipeline/running-pipelines/manually-trigger-pipeline/)。

1. 进入 **Actions → Agent Insight 离线镜像 → 运行**，选择 `master`。执行机开始构建时检出当前仓库 `master` 的最新提交。日志和制品内的 `source-commit` 记录实际提交。只有手动运行会打包，同一流水线最多同时执行一次，其他请求排队。
2. 选择目标架构，`x86_64` 选 `amd64`，`aarch64` 选 `arm64`。PostgreSQL、ClickHouse 和 Harbor 评测沙箱默认勾选。换用 MariaDB 或 openGauss 时先取消 PostgreSQL。同选多个事务库会在下载前终止。勾选「仅校验选项和触发权限」只检查参数，不产生制品。
3. 运行成功后从运行详情的制品区下载 ZIP。保存期设为 7 天，请及时转存并核对仓库的下载权限。不要把客户密码、模型密钥或现有部署目录放进制品。
4. 解压 ZIP，把全部文件传到目标机空目录，按 `INSTALL.txt` 校验、解包和安装。每台主机支持一套此类部署，适用于新装。备份和恢复必须同时保留对应的 `.env` 和数据卷。

Web 和 API 始终打包。其余镜像按勾选项添加。

- 默认打包 5 个镜像。只取消「Harbor 评测沙箱」时打包 4 个，平台可以正常启动，依赖沙箱的服务端评分不可用。
- 事务库均不选时使用 API 卷中的 SQLite。取消 ClickHouse 时需在安装前配置外部 ClickHouse。全部取消时只打包 Web 和 API。
- 在命令行运行 `WITH_VERIFIER=false bash scripts/package-offline.sh amd64 --plan` 可预览不含评测沙箱的组合。此类离线包的文件名带有 `-no-verifier` 后缀。

```bash
sha256sum -c SHA256SUMS && md5sum -c MD5SUMS
# 校验通过后，在只含本次制品的目录中执行
tar -xf agent-insight-*.tar
cd agent-insight-*/
bash deploy.sh init
# 按需编辑 .env，再启动
bash deploy.sh install
bash deploy.sh status
```

**勾选评测沙箱时**，两种架构的离线包都包含 `agent-insight-verifier:<运行环境版本>-ubi9-<架构>`，与 API 共用 Node.js 和 Python 3.12 镜像层。评分按用例启动临时容器，无需单独构建。离线包禁止拉取评分镜像。安装时核对镜像摘要，`bash deploy.sh check` 可单独执行禁网评分自检。

勾选时，安装脚本一次导入全部镜像，自动复用平台所在的 Docker，无需配置额外套接字。启动前检查 API 的 Docker 访问权限。运行 `bash deploy.sh check` 或首次评分前的环境检查时，才会验证评分容器的资源限制和 seccomp 支持。只有 API 挂载 Docker 套接字，具备管理该 Docker 的权限。更新已有容器的挂载时需执行 `bash deploy.sh restart`。

**取消评测沙箱时**，安装和启动跳过评分自检，API 不挂载 Docker 套接字。评分不会回退到宿主机执行。

默认 Web 端口按 4311 至 4330 依次尝试并写回 `.env`。指定 `WEB_PORT` 后占用会报错。后端、数据库默认不发布端口。需要时配置 `API_PUBLISH_PORT`、`POSTGRES_PUBLISH_PORT`（其他事务库用 `TRANSACTIONAL_PUBLISH_PORT`）、`CLICKHOUSE_HTTP_PUBLISH_PORT` 和 `CLICKHOUSE_TCP_PUBLISH_PORT`。后端和数据库映射默认只监听本机回环地址。未打包 ClickHouse 时在启动前填写容器可达的 `CLICKHOUSE_URL`、数据库名及凭据。运行 `bash deploy.sh restart` 应用端口变更。离线包不包含独立的自定义评估脚本执行服务。

**维护构建依赖**　AMD64 使用 openEuler x86 执行机，ARM64 使用 GitCode 托管 ARM 执行机。两者需 Git、Bash、GNU tar、ar、curl、xz、gzip 和 Python 3.8+，无需 Docker 守护进程。源码编译访问 Node.js、npm 和 Python 包源。勾选评测沙箱时还会从 download.docker.com 和 deb.debian.org 下载按架构锁定 SHA-256 的 Docker CLI 和 libseccomp。离线包使用 Dockerfile 的独立 `offline-runtime` 阶段，常规构建继续使用原有的 `runtime` 阶段。上海一公开 SWR 快照含 UBI9、Harbor、Python、PostgreSQL 和 ClickHouse。若快照缺少选中的 MariaDB 或 openGauss，构建会从 `mirror.gcr.io` 按架构及固定摘要下载。源不可用或校验失败会中止，不会静默省略镜像。

镜像依赖升级或外部源不稳时，维护者可在可信的联网维护机上使用[依赖快照工具](../../../../tools/prepare_offline_deps.py)。维护机需要 Docker Buildx 和目标架构的原生或模拟执行能力。在仓库根目录按需执行以下命令。

```bash
python3 tools/prepare_offline_deps.py amd64 --extra
python3 tools/prepare_offline_deps.py arm64 --extra
```

`--extra` 将 MariaDB 和 openGauss 一并放入快照。脚本只生成本地镜像。核对镜像只含第三方依赖后由维护者推送到 `swr.cn-east-3.myhuaweicloud.com/agent-insight-2/agent-insight-build-deps`，确认可匿名拉取，按架构把推送返回的清单摘要更新到 [BUNDLES](../../../../deploy/images/offline_images.py)。日常打包无需 SWR 登录。若 Dockerfile 或 .dockerignore 变化，先核对两种构建的运行时、文件范围和启动参数，更新打包脚本及对应 SHA-256 校验，再重新验证两种架构。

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
EVALUATION_HARBOR_VERIFIER_IMAGE=agent-insight-verifier:v1.0.0-amd64 \
  bash scripts/start-image.sh
```

上述镜像名只对本次启动生效。后续沿用该版本时，将三个镜像名写入所选环境文件。

## 源码安装

准备 Node.js 22.13 或以上、npm、Bash、Python 3.11 或以上和可连接的 ClickHouse。脚本不会安装 ClickHouse。地址留空时连接 `http://127.0.0.1:8123`。参见 [ClickHouse 安装指南](https://clickhouse.com/docs/install)。构建完整客户端安装包还需 pip。

```sh
bash scripts/start-source.sh
```

源码启动会检查服务端 Harbor 的评分接口和数据集导出命令。优先复用已有环境，缺失时通过 uv 或 Python 3.12 的 venv 和 pip 自动安装，安装失败会停止启动。自动安装的版本与 API 镜像一致（0.27.0），保存在部署数据目录的 `platform-runtime/` 下，重启时复用。离线部署可提前准备兼容环境，通过 `EVALUATION_HARBOR_PYTHON` 和 `EVALUATION_HARBOR_CLI` 指定解释器与命令路径。显式指定的路径校验失败时会提示修正。

源码启动脚本不会构建评分镜像。启用服务端评分时，请确保 API 运行账号可使用 Docker CLI 访问部署用的 Docker，并按[准备评分镜像](#准备评分镜像)选择本地镜像或配置仓库。

随后脚本安装平台和 Web 依赖，生成客户端安装包，构建 Web，执行数据库迁移，等待 API 的 `/ready` 通过后启动 Web。进程在前台运行。

默认在 `data/client-installers/<Git 提交号>/` 缓存完整安装包。切换提交后会重新构建。安装包源码有本地改动或部署包没有 Git 信息时，每次启动重新构建。构建 AutoGen 安装包需要 pip 能获取构建依赖。构建 Linux 客户端的 [Harbor 离线包](harbor-benchmark.md) 需要访问 GitHub 发布文件和 files.pythonhosted.org，或已缓存锁文件指定的依赖。离线部署可在构建机上生成同版本安装包，并将 `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` 指向该目录。升级时一并更新这个自定义目录。离线源码部署还需准备 npm 和构建依赖。

## 登录和验证

独立账号、组织登录和 IDaaS 的平台会话默认在连续 8 小时无操作或登录满 7 天时到期，以较早者为准。点击、键盘输入和滚动可续期，后台轮询和切换标签页不会续期。会话到期后自动进入登录页，重新登录可回到原链接。尚未提交的表单内容不会自动保存。

源码和镜像部署均可在所选环境文件中设置 `PLATFORM_SESSION_IDLE_SECONDS`（默认 `28800`）和 `PLATFORM_SESSION_MAX_SECONDS`（默认 `604800`）。两者均为 1 至 31536000 之间的整数秒，空闲时限不能超过总时限。API 启动时读取，配置无效会阻止启动。所有实例使用相同配置。升级时执行常规数据库迁移，已有会话按原期限到期，新登录的会话支持续期。首次设密仍限 10 分钟，项目令牌不受这两个参数影响。

1. 通过 `http://服务器IP:4311` 或配置的公开地址登录。首次默认账号为 `admin`，初始密码见所选文件的 `PLATFORM_LOCAL_ACCOUNT_PASSWORD`。
2. 确认能打开链路追踪和客户端安装页。为远程设备复制安装命令前，请核对命令里的地址能从设备访问。
3. 源码部署查看 `logs/server.log` 和 `logs/web.log`。镜像部署可用以下命令查看日志，示例使用仓库根目录的默认文件。

```sh
AGENT_INSIGHT_ENV_FILE="$PWD/.env" docker compose --project-directory "$PWD" --env-file .env -f deploy/compose/platform.yaml logs api web
```

源码和镜像部署均可在 `.env` 中通过 `EVALUATION_MAX_DATASET_BYTES` 设置评测集文档上限，单位为字节，默认 `67108864`（64 MiB），可设为 `1024` 至 `67108864` 之间的整数。Trace 回流、创建评测集和保存编辑草稿共用这个上限。Trace 回流接口的请求体上限为 64 MiB。独立入口代理可将评测集写入接口的请求体上限设为 65 MiB，为草稿请求的外层 JSON 预留空间。使用外置 MariaDB 时，`max_allowed_packet` 也需要容纳整份文档对应的写入请求。

### 配置宿主机挂载目录

`bash scripts/start-image.sh` 加载仓库根目录下的 `deploy/compose/platform.yaml`。镜像部署的挂载路径由该文件中的 `volumes` 决定。`.env` 中的 `PLATFORM_DATA_DIRECTORY` 用于源码启动。下面以宿主机目录 `/data/agent-insight/container-database` 为例。

**1. 准备目录。** 首次部署时，在 Linux 宿主机以有权设置目录属主的账号执行。平台数据目录需要对 API 和迁移容器可写，以便保存文件产物和迁移回执。以下 UID 和 GID 对应项目 API 镜像的 `node` 用户和配套 ClickHouse 镜像的 `clickhouse` 用户；自定义镜像请使用其实际 UID 和 GID。

```bash
data_root=/data/agent-insight/container-database
install -d -m 0750 -o 1000 -g 1000 "$data_root/platform"
install -d -m 0750 -o 101 -g 101 "$data_root/clickhouse"
```

**2. 替换 Compose 中对应的挂载项。** 下表每行替换原有的一条，保留所在位置与缩进。冒号左侧是宿主机目录，右侧是容器内路径。已有数据的部署切换到新路径前，应先备份并将原卷数据一致地迁入新目录；直接挂载空目录会让服务从空目录启动。

| 在 `deploy/compose/platform.yaml` 中的位置 | 仓库默认挂载项 | 替换为 |
| --- | --- | --- |
| `x-platform-api.volumes`（API 和 `migrate` 共用） | `- platform-data:/data` | `- /data/agent-insight/container-database/platform:/data` |
| `services.clickhouse.volumes`（配套 ClickHouse） | `- clickhouse-data:/var/lib/clickhouse` | `- /data/agent-insight/container-database/clickhouse:/var/lib/clickhouse` |

Web 前端随镜像交付，`services.web` 无需数据挂载。使用默认文件系统时，API 将页面访问的文件产物写入容器内的 `/data/artifacts`，在此示例中对应宿主机的 `/data/agent-insight/container-database/platform/artifacts`。执行 `direct_witty.py` 时，`--target-data-dir` 对应挂到 `/data` 的宿主机目录，本例正好是工具的默认值。使用外置 ClickHouse 时，其数据目录由该实例的部署配置决定。

**3. 核对实际挂载。** 运行 `bash scripts/start-image.sh` 后，在宿主机执行以下命令。示例使用项目名 `agent-insight`；自定义部署请换成实际容器名。应看到表中的路径，Web 显示「无挂载」。

```bash
docker inspect --format '{{.Name}}  {{range .Mounts}}{{.Source}} -> {{.Destination}} {{else}}无挂载{{end}}' \
  agent-insight-api-1 agent-insight-migrate-1 agent-insight-clickhouse-1 agent-insight-web-1
```

## 运行自定义评估器的 Skill 脚本

首次切换到纯运行环境镜像时，请先升级 API 或将两者一起升级。旧版 API 依赖镜像内的评分文件。新版 API 随附评分程序和安全脚本，每次评分时将两者只读挂载到沙箱的 `/app`。以后只改评分逻辑时，更新并重启 API 即可。运行依赖变化时，请确认仓库已有对应版本的镜像。显式固定标签或摘要的部署还需更新配置。

首次使用或镜像 ID 变化后，评分环境检查会验证代码注入、OpenCode、脚本限制和示例评分。自定义评估器使用[评分镜像](#准备评分镜像)内的 OpenCode，通过 API 调用已注册的模型，在禁网容器中执行绑定的 Skill 脚本。无需在设备上安装评分工具或向容器传入模型密钥。新评分的 Trace 包含模型和工具调用详情，历史记录保持原样。

### 可选的独立脚本执行服务

使用 Harbor 评分时跳过本节。以下步骤仅适用于单独部署脚本执行服务的场景。

API 通过内部 HTTP 请求发送已固定的 Skill 文件、入口路径和用例 JSON，并将脚本标准输出交回评估器。只读取 Skill 附件时由 API 直接读取文件。

1. 在 Docker 主机为执行服务准备专用的 rootless Docker daemon，使用 cgroup v2 和 systemd，并确认 CPU、内存和进程数控制器已授权。脚本使用 1 vCPU、256 MiB 内存、48 个进程的上限，单次执行超时为 15 秒。
2. 在该 daemon 下提前拉取或导入 `python:3.11-slim` 和 `node:22-alpine`。构建同版本执行服务镜像，或用 `EVALUATION_SKILL_RUNNER_IMAGE` 指定已加载的镜像。

   ```sh
   docker build -f deploy/images/Dockerfile --target skill-runner -t agent-insight-skill-runner:local .
   ```

3. 在部署目录的 `.env` 设置 `EVALUATION_SKILL_RUNNER_DOCKER_SOCKET`，例如 `/run/user/1001/docker.sock`，并设置至少 32 个字符的随机 `EVALUATION_SKILL_RUNNER_TOKEN`。运行 `bash scripts/start-image.sh`。直接使用 Compose 时，在 `platform.yaml` 后追加 `-f deploy/compose/evaluator-skill-runner.yaml`。

执行服务通过独立 Compose 网络供 API 访问。它把 Skill 文件上传到 daemon 管理的临时卷，脚本容器以只读方式挂载该卷，并以非 root 用户在无网络的环境中运行。启动时会检查 Docker 类型、资源限制支持及两张解释器镜像。若单独部署执行服务，用 `EVALUATION_SKILL_RUNNER_URL` 和 `EVALUATION_SKILL_RUNNER_TOKEN` 连接，跨主机使用 HTTPS。源码启动也支持这组配置，未配置时沿用本机 Docker。 [Docker rootless 资源限制](https://docs.docker.com/engine/security/rootless/tips/#limiting-resources)

## 客户端安装

登录平台后打开「客户端安装」，选中 OpenCode 等框架，在 Agent 所在机器执行页面给出的 `curl` 命令。安装程序识别本机操作系统。OpenCode 安装脚本把平台地址及个人上报 Key 写到客户端的 `~/.agent-insight/.env`。

升级已有采集器时，重新执行所选框架的安装命令。安装器更新该框架由 Agent Insight 管理的插件或上报配置，对已知会冲突的旧组件做替换或备份停用。用户自定义配置和不同账号的待发数据应各自保留。已经运行的框架进程需要重新加载配置或在任务结束后重启。

普通 Agent 框架可以多选。选择 LangChain / LangGraph、LlamaIndex 或 AutoGen 时，页面会清空其他选择，只展示该框架的接入步骤。LangChain / LangGraph 提供 OTLP 环境变量和应用代码，LlamaIndex 提供一键安装和应用注册代码，AutoGen 提供 Python SDK 安装命令和应用配置。再点一次该选项即可收起。

在 Linux 或 macOS 接入普通 Agent 时，安装命令默认安装采集器和常驻客户端，相同的平台、账号和框架配置可反复使用同一条命令。在目标设备上执行时，脚本会自动向平台申请设备注册令牌。采集、常驻服务和 RAS 事件队列的失败分别报告，已成功完成的步骤保留。常驻客户端用已有的 OpenCode 可执行文件及用户配置运行任务。Linux 优先使用当前用户的 systemd 服务管理器。探测不到可用的管理器时启动独立后台进程。容器重建后请按[持久卷和设备恢复说明](client-install.md#5-容器与持久卷)重新启动。macOS 使用 LaunchAgent。安装程序将设备身份保存在 Agent Insight 客户端目录，使用经平台确认的 WebSocket 启动回执判断设备是否上线。重装时复用同一账号的设备身份。独立部署、DNS 或代理配置发生变化时，请确认脚本发布地址与控制台的公开地址一致。

源码和镜像都提供 `/install` 及同一套客户端产物。自定义 `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` 的部署需要发布包含常驻客户端的安装产物目录。常驻客户端主机需要 Node.js 20.3 或以上版本。设备通过平台公开的 HTTP 或 HTTPS 地址注册，分别使用 `ws://` 或 `wss://` 连接。使用入口代理时，需要转发设备 WebSocket。

用户名免登录安装默认关闭。仅在受控内网需要 ucode 等系统接入时，在平台的部署环境文件中设置 `PLATFORM_USERNAME_INSTALL_ENABLED=true`，保持 `PLATFORM_LOCAL_ACCOUNT=1` 并重新执行启动脚本。启用后，能访问该入口的调用方可凭用户名获取个人采集 Key。详见[客户端安装与接入](client-install.md#3-用户名直连安装ucode)。

## 自定义 Benchmark 评测集

源码部署自动准备 Harbor Python 环境，并在 `PLATFORM_DATA_DIRECTORY` 下创建 `harbor/`。API 镜像内置 Harbor，默认将题集写入持久卷的 `/data/harbor`。如需调整，在 `.env` 中设置 `EVALUATION_HARBOR_STORE`。在线部署默认在后台导入 SWE-bench Verified。单机离线包默认不联网下载题集。

把 [评测集清单示例](../../../../deploy/config-examples/benchmark-datasets.example.yaml) 复制到部署目录的 `config/benchmark-datasets.yaml`，与部署目录下的 `.env` 一起保留。源码和镜像部署使用同一份清单。配置字段和路径优先级见 [自动导入评测集](harbor-benchmark.md#自动导入评测集)。

## 平台内置 OpenCode

源码启动脚本用 npm 安装并检查锁定版本的 OpenCode v2，API 镜像已包含目标架构的可执行文件。两种方式都无需全局安装或编写 OpenCode 配置。离线导入镜像后无需下载 OpenCode，仍需能从 API 所在环境访问模型服务。

1. 登录任务所属账号，打开「模型注册」，保存并启用一个支持流式输出的模型。使用诊断工具时，模型还须支持工具调用。
2. 创建普通实验，选择平台 OpenCode 执行后评分，查看用例输出和评分。切换激活模型后，新任务直接生效，无需重启。
3. 若下发到用户设备，仍需在该设备安装并配置对应 Agent。平台不会向设备分发模型注册中的凭据。

每个 API 进程默认最多同时执行 2 个平台 OpenCode 任务，后续调用按顺序等待。例如两个 API 副本各用默认配置，最多同时执行 4 个任务。资源紧张时，可在部署使用的 `.env` 中设置 `AGENT_RUNTIME_MAX_CONCURRENCY=1`，然后重启源码服务或用原启动命令重新创建 API 容器。设备下发和直连模型的调用不占用这些名额。

以下操作会使用平台内置运行时。

- 评测中选择平台 OpenCode 的普通实验、单用例重试、独立评测任务、批量执行和灰度对比。
- 默认的 Trace 和用例诊断、产物诊断，以及调试工作台的单次和 A/B 执行。
- 执行目标为平台运行时的 Skill 快照任务。

下发到在线设备的实验由该设备的 Agent 执行。已有轨迹可用于诊断并生成优化版本。无法重新下发时，可以下载候选 ZIP 到自己的环境验证。详见 [Skill 优化](../optimization/skills.md)。

已有 Trace 可直接复用作答证据，评分时仍需[评分镜像](#准备评分镜像)。模型连接测试直接调用模型接口。设备下发、Benchmark 沙箱及可选的远程交互服务有各自的执行环境。

未注册模型时平台仍可启动。需要模型的任务会提示缺少可用模型。多实例部署请共用事务库和设置加密密钥，详见 [配置参考](../../reference/platform/configuration.md)。

## 自定义模型服务

源码从 `extensions/<模块>/skills/` 加载内置 Skill，API 镜像已包含相同资源。在「模型注册」填写 API 可以访问的 HTTP 或 HTTPS 地址、协议和模型名称，测试通过后保存。备份时保留 `PLATFORM_SETTINGS_ENCRYPTION_KEY`，多实例使用同一密钥。

当前平台不会按模型名指定推理等级或按网关注入专用参数。连接测试超时只控制健康检查，诊断生成使用任务预算。`MODEL_COMPLETION_TIMEOUT`、`MODEL_COMPLETION_TRUNCATED`、`MODEL_UPSTREAM_HTTP_ERROR` 分别表示生成超时、输出截断、上游 HTTP 拒绝。使用错误编号或请求编号查询日志。

## 旧版 SQLite 数据试迁

### 指定两个数据库的连接串直接迁移

在 Linux 部署机上准备 Python 3.9 或更高版本、Docker、与目标平台版本匹配的 API 镜像，以及 `witty_insight.db` 的一致性快照。确认目标数据库可连接后，执行 `tools/data-migration/direct_witty.py`。脚本按指定地址直连数据库，Web 和 API 服务均可关闭。从项目根目录执行以下命令，将路径、端口、库名和数据库用户名换成实际值。

```bash
source_db=/data/agent-insight/old-database/witty_insight.db
pg_user=agent_insight
gauss_user=agent_insight
maria_user=agent_insight
ch_user=agent_insight
ch_url=http://127.0.0.1:8123/default
```

**选择一种组合执行一条命令。** 工具提示输入所选事务库和 ClickHouse 的密码；SQLite 只提示 ClickHouse 密码。下面每条命令默认扫描整份快照并回读，重复运行使用相同的数据库、平台文件目录和快照。

```bash
# PostgreSQL + ClickHouse
python3 -B tools/data-migration/direct_witty.py --source "$source_db" \
  --postgresql postgresql://127.0.0.1:15432/agent_insight "$pg_user" --clickhouse "$ch_url" "$ch_user"

# openGauss + ClickHouse
python3 -B tools/data-migration/direct_witty.py --source "$source_db" \
  --opengauss opengauss://127.0.0.1:15433/agent_insight "$gauss_user" --clickhouse "$ch_url" "$ch_user"

# MariaDB + ClickHouse（此地址用于本机回环连接）
python3 -B tools/data-migration/direct_witty.py --source "$source_db" \
  --mariadb 'mariadb://127.0.0.1:13306/agent_insight?sslmode=disable' "$maria_user" --clickhouse "$ch_url" "$ch_user"

# SQLite + ClickHouse（目标文件是新版平台的 SQLite 文件）
python3 -B tools/data-migration/direct_witty.py --source "$source_db" \
  --sqlite /data/agent-insight/container-database/platform/platform.sqlite3 --clickhouse "$ch_url" "$ch_user"
```

PostgreSQL 兼容已有的 `--postgresql http://主机:端口 用户名` 写法。MariaDB 默认用 `sslmode=verify-full` 校验证书。SQLite 文件需要位于容器用户可写的宿主机目录中。自定义 Docker 网络可传 `--network 网络名` 并填写网络内可达的数据库地址。完整连接串仍可通过 `--transactional-url`、`--clickhouse-url` 或 `WITTY_TRANSACTIONAL_URL`、`WITTY_CLICKHOUSE_URL` 提供。空库由同版本迁移器建表，数据库账号需要相应权限。

平台文件产物保存在宿主机目录，默认使用 `/data/agent-insight/container-database/platform`。已有部署使用其他平台卷时，传入 `--target-data-dir /实际平台数据目录`。直连工具从目标事务库读取账号归属。旧附件可放在源数据库旁边的 `witty-artifacts/`，也可使用 `--artifact-dir` 指定。镜像名默认读取项目配置中的 `AGENT_INSIGHT_API_IMAGE`，也可用 `--worker-image` 指定。

### 查看迁移结果

全量迁移完成后，终端会打印总耗时和本次报告目录。报告默认保存在源快照旁的 `witty-online-*/` 下，也可以用 `--report-parent` 指定已有目录。

| 文件 | 用途 |
| --- | --- |
| `summary.json` | `outcomes` 按旧库行统计新增、复用、部分适配、跳过、失败和未处理，六项之和等于源库总行数。`elapsed_seconds` 记录从输入凭据后到逐行对账结束的秒数。 |
| `skipped-reasons.txt` | 按原因和源表汇总跳过行数。 |
| `coverage.jsonl` | 按源表和 SQLite rowid 查询每一行的结果和原因。 |
| `apply.jsonl`、`verify.jsonl` | 分别记录写入和回读结果，用于排查具体对象。 |

使用同一份快照、相同目标库和平台数据目录重新执行原命令，可以复用已迁入的数据。部分字段或关联已迁入的源行在重跑时仍可能计为部分适配。

需要抽样时，在所选命令末尾加 `--sample 1`，这会实际写入样本。需要单独复核一次已有写入时，在原全量命令末尾加 `--verify-report /实际报告目录/apply.jsonl`。脚本会回读该报告登记的对象，单独统计校验耗时，并为全量报告生成带 `recheck-` 前缀的校验结果。

抽样和全量迁移都用完整的旧账号清单检查重名及改名冲突。抽样只处理选中数据的账号。回读时会核对新增和复用账号的身份标识，账号缺失或身份变化会报告失败。Trace 按每页 100 个 Span 回读，校验正文、属性、时间和父子关系。旧报告缺少 Span 摘要时，工具从原快照重新计算。

### 账号归属和数据适配范围

同一项目里的同名账号（含管理员和禁用账号）沿用目标库的身份标识、密码、权限和状态。未初始化管理员时，工具先按平台原生身份标识迁移普通用户的业务数据，登录名仍可由平台初始化。已有管理员时，缺少的普通账号按新版密码设置流程建档。归属有歧义或空库无法同时保留禁用状态时，记录原因。原系统私有 Benchmark 题集只在有明确可用的管理员归属时迁入；缺少该归属只跳过相关记录。

实验历史仅写入原账号的原生实验。对缺少题库绑定的已完成 SWE-bench 实验，工具逐用例核对冻结配置、任务载荷、原始题库摘要、最终评估回执和评分，再校验附件。原题库名称已丢失时，实验中的题库标签显示原题库 ID。新版清单摘要按实际迁入的用例计算，旧题库摘要记录在写入报告的 `sourceDatasetHash`。原用户的已完成普通评分实验还需要完整的 Trace、Span、评估器和评分范围。历史评分任务的排序时间采用旧实验创建时间。写入回执使用 `native-benchmark-from-frozen-runs` 或 `native-score-only-history` 标明这两类补迁。

工具逐项报告无法保持原状态的实验、缺失的原始数据集、超出新版清单大小或评估器数量限制的记录。评估重试链有唯一最终结果时只迁移该结果，早期尝试保留在逐行报告中。重复执行同一份快照会校验已有实验内容。所有业务记录的归属与原生读取结果以本次回读报告为准。

对于含未登记故障模式的可靠性数据集，工具按原账号写入通过原生校验的用例，保留原用例 ID 和顺序。全部用例都依赖未登记模式时跳过整份数据集。已完成且冻结记录可验证的 SWE-bench 实验可以连同结果和附件导入，旧评论另列为跳过。查看 `summary.json` 的 `partial_projections` 可找到源数据集 ID、已回读的用例数、遗漏用例的 ID、序号及故障模式，以及各实验遗漏的评论 ID。嵌套用例数与 SQLite 行数分别统计。

全量迁移会按原账号恢复私有技能的完整文件、生成器会话的工作区文件和消息正文，以及可核对基线的旧版优化会话与 Skill 工作台会话。旧会话只作为历史记录迁入，不能在原工作台继续编辑。新的优化任务从「持续优化 → Skill 优化」发起。将旧应用目录里的 `data/storage/skills/<技能ID>/v<旧版本>/` 按原相对路径复制到 `witty-artifacts/` 下。工具按照旧版本清单读取文件，并核对 `SKILL.md` 和数据库正文。对从 v0 起算的技能，新版版本号整体加一，对应关系保存在 `partial_projections`。缺少文件时，技能及依赖该版本的记录会列出具体原因。

旧版优化会话仅恢复原生可表示的计划与条目字段。消息结构块、优化暂存文件、未映射的会话和计划字段可在 `skipped-reasons.txt` 及 `summary.json` 的 `partial_projections` 中查看。旧版工作台会话仅恢复可验证的同账号关联。旧任务保留原始状态。再次运行会核对目标记录，用户后来编辑的内容将报告差异。

对 `ExecutionSkill`，工具按原账号在迁入的执行 Span 上回读技能名。已核实的关系行计入已适配，投影名为 `skill-name-in-existing-span-only`。这项计数包括已存在的技能名；旧关系的主技能标记、版本和创建时间仍保存在源库。
