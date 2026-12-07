---
title: "客户端安装"
description: "生成客户端接入命令并获取当前账号 API Key"
keywords: ["Agent Insight", "客户端安装", "访问控制", "身份认证"]
changefreq: monthly
---

<a id="客户端安装"></a>
客户端安装用于生成客户端接入命令、提供当前账号的接入凭证，并明确平台地址与上报路径，是运行数据能否进入 Agent Insight 的关键配置页面。

> **Note**
> Agent 已完成登记、模型已完成注册，但链路追踪仍无数据时，通常应优先检查安装命令、API Key 归属与上报地址配置。

页面不会直接信任浏览器保存的历史登录信息。进入平台后会先向当前服务刷新账号和 API Key，
刷新完成前不生成可复制的一键安装命令；因此服务重建、数据库切换或平台地址变化后，无需先
手工退出登录，但必须重新打开本页并复制一条新命令。

## Dify 统一接入

在上方框架选择器勾选 **Dify**，复制同一张 Linux / macOS / WSL 命令卡中的 curl 命令。在 Dify 源码根目录或 Compose 的 `docker` 目录执行；也可通过 `AGENT_INSIGHT_DIFY_DIR` 指定已有部署目录。无需安装采集插件或修改 Dify 源码。

自动配置适用于通过部署目录普通 `.env` 文件提供环境变量的 Dify Docker Compose 部署，需要 Docker Compose v2 与 Python 3。脚本保留已有配置，在 `.env` 中维护独立配置块，首次变更前生成权限为 600 的备份。随后检查 Compose 渲染出的环境变量，只重新加载 API、Worker 和已存在的原生 Agent 运行服务，核对运行中容器的环境变量，并从这些容器向接收端发送不包含业务 Span 的空 OTLP 请求以检查连接与鉴权。配置未注入时恢复原环境文件；重建或连接检查失败时明确报错并保留备份，不报告接入成功。重复执行相同配置不追加重复配置块或备份。

**Dify 容器可达的上报地址** 留空时沿用当前平台地址；Docker Desktop 自动将本机 `localhost` 转为 `host.docker.internal`。Linux Docker 应填写容器可达的完整 Trace URL，也可设置 `AGENT_INSIGHT_DIFY_ENDPOINT`。自定义地址不能包含账号、密码或 API Key 参数。身份未刷新完成时不提供可复制命令。

只有 Workflow 的部署会明确提示缺少原生 Agent 运行服务；部署 Agent 服务后重新执行同一命令。配置生效和空请求通过只证明连接及鉴权，仍需在 Dify 执行真实任务，到链路追踪中确认业务数据。

源码直接启动、Kubernetes、自定义环境文件或不能自动识别的 Compose 部署，请按 [Dify 接入文档](../../observability/develop-trace-collector.md#dify-原生-otlp-接入)配置 API/Worker 与 Agent 运行服务的进程环境。Docker 环境须重新创建相关容器使环境变量生效，单纯 `docker restart` 不会更新它们。两组分别覆盖外层 Workflow 与 Agent 内部模型/工具轨迹。内容采集、Metrics 与 Landlock 环境要求见 [Dify 原生 OTLP 接入](../../observability/develop-trace-collector.md#dify-原生-otlp-接入)。

## 平台登录模式

平台支持三种互不混用的部署级登录路径：

| 名称 | 配置 | 用户行为 |
| --- | --- | --- |
| 本地登录 | `LOGIN_MODE=standalone`（默认） | 输入账号和一次性激活凭据（或密码）登录；账号由管理员创建，首次登录必须改密，可以主动退出 |
| 历史组织集成 | `ORGANIZATION_MODE=true`、`ORG_*` | 依赖上游网关 Cookie，并可联动组织 Skill 接口 |
| IDaaS OAuth 登录 | `LOGIN_MODE=idaas_oauth`、`IDAAS_OAUTH_*` | 跳转统一身份认证，以 UUID 归属数据，侧边栏优先显示人员账号，可退出当前网页账号 |

历史组织集成是以前为特定应用保留的组织接口能力；IDaaS OAuth 登录是独立的 OAuth 2.0 授权码登录。两者不共享配置、接口或 Cookie，也不支持同时开启。冲突配置会显示登录配置错误，不会降级为本地登录。

### 本地账号与密码

`LOGIN_MODE=standalone` 不再支持登录即注册：

- 管理员在 **配置 → 账号管理** 中创建、批量导入或停用账号；新建与批量导入的账号使用服务端生成的随机一次性激活凭据，首次登录后必须改密。
- 账号名支持邮箱形式或普通账号形式：普通账号仅允许字母、数字、`.`、`_`、`-`；不接受内部空白、控制字符以及 `$`、`|`、逗号等符号。
- **账号管理** 入口只对管理员显示：管理员身份由 `AGENT_INSIGHT_ADMIN_USERS` 决定，未配置时只有 `admin` 能看到；直接访问页面会提示仅管理员可用，账号管理接口也会拒绝非管理员请求。
- 批量导入支持每行一个账号，也接受逗号或空格分隔；弹窗内可下载 CSV 模版，模版表头 `username` 在导入时自动跳过，已存在的账号会被跳过。导入结果会列出每个新账号的激活凭据。
- 账号管理页的 **重置密码** 由管理员直接设置新密码，保存后旧密码立即失效；用户下次登录只获得改密用途的短时凭据，改密完成后才拿到正式 API Key。改密凭据绑定账号当前的密码版本，重置前签发、尚未过期的旧凭据会随重置立即失效。
- 账号管理页的 **停用** 会保留账号记录与用户名，但该账号无法再登录、旧 API Key 立即失效；账号名下的历史业务数据（Trace、评测、Skill 等）归属不变。停用后不能用同一用户名重新建号，避免继承前一个账号的历史数据。不能停用当前登录的账号。
- 升级前创建、尚未设置密码（`passwordHash` 为空）的存量账号不能再只凭用户名登录：浏览器或 Agent 已持有的旧 API Key 仍可恢复并完成设密，管理员也可重置后下发新的激活凭据。新建与批量导入的账号始终使用随机激活凭据，不走这条兼容路径。
- 服务启动时会确保 `admin` 账号存在，但不再使用可预测的默认口令。设置可选的 `AGENT_INSIGHT_ADMIN_PASSWORD` 可预先指定初始密码；未设置时服务端生成随机一次性激活凭据并写入 `<数据目录>/.admin_activation_password`（0600）。登录后仍会要求改密。
- 同一来源和账号在 5 分钟内连续失败 5 次后会暂时拒绝登录；默认不信任客户端可伪造的转发头，所有来源归并到同一桶。仅当部署在可信反向代理之后且代理会覆盖 `X-Forwarded-For` 时，设置 `AGENT_INSIGHT_TRUST_PROXY_HEADERS=true`。
- 账号管理、修改密码和密码登录只在 standalone 模式生效；`organization` 与 `idaas_oauth` 行为保持不变。

IDaaS OAuth 登录需要由部署方在服务端配置：

```env
LOGIN_MODE=idaas_oauth
ORGANIZATION_MODE=false
IDAAS_OAUTH_AUTHORIZATION_URL=
IDAAS_OAUTH_TOKEN_URL=
IDAAS_OAUTH_USERINFO_URL=
IDAAS_OAUTH_CLIENT_ID=
IDAAS_OAUTH_CLIENT_SECRET=
IDAAS_OAUTH_REDIRECT_URI=
IDAAS_OAUTH_SCOPE=
```

可选地区访问限制使用以下配置。每个值的完整注释同时见仓根 `.env.example`：

```env
# 是否启用地区访问限制；仅 IDaaS 模式生效
IDAAS_REGION_ACCESS_ENABLED=false

# 获取 IAM access token 的完整 HTTP(S) 地址
IDAAS_REGION_ACCESS_IAM_URL=

# 使用 UUID 或主管编号查询人员信息的完整 HTTP(S) 地址
IDAAS_REGION_ACCESS_PERSON_URL=

# IAM 项目/租户标识
IDAAS_REGION_ACCESS_IAM_PROJECT=

# IAM 服务账号，不是登录用户账号
IDAAS_REGION_ACCESS_IAM_ACCOUNT=

# IAM 服务账号密钥，只能由部署环境注入
IDAAS_REGION_ACCESS_IAM_SECRET=

# IAM 企业/租户标识
IDAAS_REGION_ACCESS_IAM_ENTERPRISE=

# 是否校验地区接口 TLS 证书；当前内网默认 false
IDAAS_REGION_ACCESS_TLS_VERIFY=false
```

真实 endpoint、client ID、client secret、redirect URI 和 scope 只进入部署环境，不提交到代码仓。callback 推荐使用部署地址下的 `/callback`，同时兼容原 `/api/auth/idaas-oauth/callback`；环境变量必须与 IDaaS 登记值完全一致。IDaaS 返回的 UUID 会去除首尾空白、保持原始大小写并直接作为本地账号；首次登录自动创建用户并注入现有示例，后续登录复用该 UUID 的数据。地区限制开启后，平台在创建用户前固定以 `{ uuids: [uuid] }` 查询人员信息，并在已有账号恢复时复查。同一人员响应中的 `w3Account` 会保存到 UUID 对应用户的 `externalAccount` 字段，只用于侧边栏展示和运维反查；接口未返回时仍显示 UUID。已有用户会在下次成功登录或恢复会话时自动补齐。欧盟地区显示“您的地区暂无法使用”；IAM/人员接口异常、空数据或关键字段缺失时失败关闭，显示“地区信息校验失败，请稍后重试”。

运维人员可按外部账号查询对应 UUID：`SELECT username FROM "User" WHERE "externalAccount" = ?`。真实账号值只存在部署数据库中，不进入代码仓。

网页登录没有固定的空闲或绝对过期时间。浏览器会在当前 origin 的 `localStorage` 中保存 UUID 和 API Key，重新打开页面时使用两者恢复登录；API Key 有效且数据库用户仍存在时无需重新走 IDaaS。连续导航或刷新打断恢复请求、或者遇到临时网络/服务故障时，平台会保留本地凭据并短暂重试，不会当作退出登录；只有服务端明确返回身份无效或地区限制时才清除本地凭据。清理站点数据、改用其他协议/域名/IP/端口、API Key 或用户被删除、数据库被重置，或者部署切换登录模式时，需要重新登录。OAuth state 的 5 分钟有效期和 callback 登录票据的 60 秒有效期只约束单次授权跳转，不是网页会话时长；重新走 OAuth 时是否再次输入账号密码，由公司 IDaaS 的 SSO 会话策略决定。

地区 IAM token 在服务进程内缓存 10 小时，人员记录缓存 2 小时；这不是网页登录时长。`IDAAS_REGION_ACCESS_TLS_VERIFY=false` 只关闭地区 IAM/人员请求的证书校验，不影响其他 HTTPS 请求。

登录入口返回 `IDaaS OAuth login is not configured` 时，查看 `server.log` 中的 `[Auth/IDaaS]` 行。日志会指出缺少或无效的环境变量名，例如 `Missing IDAAS_OAUTH_SCOPE` 或 `Invalid IDAAS_OAUTH_TOKEN_URL`，但不会打印环境变量值和 client secret。

本机部署使用 localhost callback 前，需确认 IDaaS 允许登记该地址。首版使用 client secret 而不使用 PKCE，因此每台本机部署实例都必须安全保存 client secret；大规模使用时优先集中部署。

## 功能定位

客户端安装承担六项核心职责：

- 按所选框架生成可直接执行的 Linux curl 或 Windows PowerShell 接入命令
- 提供当前账号对应的 API Key
- 展示服务端地址与上报路径等接入参数
- 为链路采集与数据归属提供统一入口
- 选择 OpenCode 时，在 Agent 主机安装普通观测插件与同进程 Agent RAS
- 为生成 Trace 和 Benchmark 实验提供受控 Agent 执行、Artifact 上传与状态回调通道

## 页面结构

客户端安装页面由两个主要区域组成：

1. **安装命令区**
   普通 Agent 框架可多选，共用一条安装命令。选择 **LangChain / LangGraph 接入** 会展开 Langfuse 环境变量，选择 **LlamaIndex Trace Collector** 会展开安装命令和应用注册代码。任一 Python 选项都会清空原有 Agent 选择，再点一次即可收起。
2. **凭证与接入信息区**
   展示当前 API Key、账号信息、平台地址与所选框架的上报路径。

### 脚本安装的常驻客户端（Agent RAS）

常驻客户端由一键接入脚本安装，页面不再单独提供安装区。它与 Trace 采集器的职责不同：

| | Trace 采集器 | 常驻客户端 |
|---|---|---|
| 作用 | 上报运行数据 | 接收配置下发、执行受控任务 |
| 形态 | 随 Agent 平台运行 | 独立常驻进程 |
| 守护 | 无 | systemd / launchd 自动重启 |
| 凭证 | 账号 API Key | 设备凭证（一机一把，可单独撤销） |
| 支持平台 | 全部 | 仅 Linux 与 macOS |

> **Note**
> 安装 Trace 采集器（`/api/ingest/setup`）时会**顺带注册常驻客户端**，本机随即出现在「客户端配置」页。
> 该步骤失败只告警不中断 —— Trace 采集照常工作，只是本机暂时无法在配置页管理；
> 排除告警原因后，重新执行页面生成的一键接入命令即可。
> 注册步骤默认安装当前 Insight 服务端随附的客户端版本，不会被执行命令目录中的旧项目副本覆盖；
> 重跑命令会刷新注册与设备凭证，并按机器标识复用原有客户端记录。

若安装时报「缺少执行器运行时」或「制品不完整」，需先由服务端部署方修复制品来源，再重跑客户端安装命令；反复重试同一份残缺安装包无法解决。通过 `scripts/start.sh` 部署的服务需更新代码并重新构建、启动，确保 bundle 从完整项目根目录读取。服务端缺少必需文件时，bundle 接口返回 503 和缺失清单，不再返回残缺压缩包。`Telemetry: READY` 仅表示 Trace 采集器就绪，不代表常驻客户端注册成功。

Linux 会按实际权限与既有安装选择 systemd 层级：root 安装或检测到历史
`/etc/systemd/system/agent-insight-client.service` 时使用系统级服务，普通用户新装使用
`~/.config/systemd/user/agent-insight-client.service`。安装器会在刷新设备凭证前确认对应的
systemd manager 可用；普通用户若遇到历史系统级服务，会先退出并提示使用 root 重跑，避免旧进程
继续持有随后被撤销的凭证。macOS 仍使用当前用户的 `~/Library/LaunchAgents`。

WSL 或切换 Linux 用户后，终端可能缺少 `XDG_RUNTIME_DIR`、`DBUS_SESSION_BUS_ADDRESS`。安装器会为用户级 `systemctl` 自动补全缺失值：默认使用当前进程 UID 对应的 `/run/user/<uid>` 及其 `bus`，并检查目录和 Unix socket 均属于该用户；已有配置保持不变。这适用于注册前检查、安装、重启、状态查询与卸载，无需先手动 export，也不写入 shell 配置或 `.env`。

若仍出现 `Failed to connect to bus`，请确认当前用户的 systemd user manager 已启动、bus 存在，或检查已有会话环境变量是否指向了其他用户。自动补全不会创建缺失的 user manager；预检失败时不会刷新设备凭证。注册输出中的 `user=` 才是绑定的平台账号，不要求它与 Linux 用户名一致。

安装完成后客户端会：

- 注册为系统服务，崩溃后由操作系统自动拉起，不随 Agent 平台启停
- 主动建立出站 WSS 控制连接（不监听任何入站端口）
- 自动发现本机 IP、Agent 平台、可用模型并上报
- 按能力白名单接收普通实验和 `RUN_BENCHMARK_CASE`；Benchmark 在隔离 Git 工作区运行并按 Manifest 收集 Artifact
- **同时纳管故障注入能力** —— 本机会一并出现在「实验」与「故障注入」页面，
  无需再单独执行 FI Worker 的安装命令

客户端每 30 秒完整刷新一次 Agent、模型与故障注入能力；配置变化或手动刷新也会立即重新探测。刷新发现新增、恢复或失效的 Agent Runtime 时，会同时更新 Benchmark 本地执行能力，无需重启常驻客户端。
每轮探测使用 `~/.agent-insight/client/tmp/inventory-*` 独立临时目录并在成功、失败或超时后清理，
安装包也暂存在同一客户端目录下，不会持续向系统 `/tmp` 遗留 OpenCode/OpenTUI 的临时 `.so`。

> **Note**
> 该命令默认会一并安装故障注入组件。系统 Python 只用于创建 Agent Insight 管理的专用 venv，
> FI 包、CLI 与 xiaoO Hook 均在 `~/.agent-insight/fault-injection/runtimes/<id>/venv/` 中运行，
> 不会写入系统 Python 或用户项目自己的虚拟环境。若本机没有 Python 3.11+ 或不支持 `venv`，安装会跳过这一步并给出提示，
> **客户端仍然正常上线**：实验页能看到本机，只是标记「FI 未就绪」并说明原因（如缺 python3）。
> 装好 Python 后重跑同一条命令即可补齐。
>
> 在 Homebrew / Debian 等 PEP 668「受管控 Python」环境下，安装器不会尝试全局 pip，
> 因而不需要 `--break-system-packages`，也不会出现 `externally-managed-environment` 安装错误。

客户端只接受固定动作白名单（配置写入、普通实验 Case、`RUN_BENCHMARK_CASE` 等），服务端**不能**下发任意命令、任意文件路径或任意下载地址。Benchmark 任务中的仓库、revision、策略和 Artifact Collector 还会经过协议校验；客户端不开放 Benchmark 入站端口。

> **Note**
> 未安装 Python 或故障注入组件的主机同样可以正常上线，只是「故障注入能力」显示为不可用，不影响配置下发与观测。

### 客户端配置与故障检测推理服务

首次打开客户端的平台配置时，服务端按“客户端 × 平台”初始化唯一记录。并发读取复用已创建的记录，
不会重置已有修订号或覆盖配置；数据库超时等其他错误仍正常报出。

在「客户端配置」页选择客户端与平台后，可填写 **故障检测推理服务 URL**。
该字段非必填，默认留空；填写时必须使用有效的 `http://` 或 `https://` 完整地址。

点击 **保存并通知同步** 后，在线的常驻客户端会拉取配置快照，原子写入
`~/.agent-insight/ras/<platform>/client-config.json`，服务端与常驻客户端无需重启。
客户端故障检测程序可从文件的 `config.inference.fault_mode_classification_service_url` 读取地址：

```json
{
  "config": {
    "inference": {
      "fault_mode_classification_service_url": "https://classifier.example/classify"
    }
  }
}
```

留空表示未配置；清空后再次保存同步，会将文件中的地址更新为空字符串。
各客户端与平台分别保存该字段。自定义 `AGENT_INSIGHT_HOME` 时，文件位于该目录下的
`ras/<platform>/client-config.json`。
此前使用旧驼峰字段名保存的地址会自动保留；重新保存同步后，客户端文件使用新的蛇形字段名。

**仅保存** 只保存服务端配置，不触发客户端写入。**本地已写入** 表示客户端落盘完成；
该 URL 供故障检测程序读取，落盘不代表已发起或完成推理调用。客户端离线时配置仍会保存，
待其在线后再次点击保存同步。

### 安装命令区

安装命令区通常包含：

- **Linux curl 命令**：在 Agent 所在 Linux 主机的 Bash / Zsh 终端执行
- **Windows PowerShell 命令**：在 Windows Agent 主机的 PowerShell 中执行
- **Langfuse Python SDK 环境变量**：用于已经接入 Langfuse Python SDK 或 LangChain CallbackHandler 的项目
- **复制按钮**：用于复制已包含当前账号 API Key 的接入命令
- **说明提示区**：提醒身份验证完成后再复制命令，平台地址或服务变化后应重新获取命令

### 凭证与接入信息区

凭证与接入信息区通常包含：

- **当前 API Key 面板**：展示当前账号的接入凭证，并提供复制能力
- **接入信息面板**：展示邮箱、平台地址、API Key 状态，并根据已选框架展示实际使用的主上报通道

主上报通道会随框架选择实时变化；多选框架共用同一通道时，页面只展示一次，并在通道下列出对应框架。未选择任何框架时，页面提示将在终端中继续选择。当前三类主通道为：

| 主上报通道 | 接口路径 | 主要数据形态 |
| --- | --- | --- |
| **OTLP Logs** | `/api/ingest/otel/v1/logs` | 框架产生的日志事件流 |
| **OTLP Traces** | `/api/ingest/otel/v1/traces` | 标准 OTLP Span 批次 |
| **JSON 会话快照** | `/api/ingest/upload` | 客户端聚合后的完整或增量会话 |

Langfuse/LangGraph 不在上方框架选择器中，其环境变量配置区单独展示兼容入口 `/api/public/otel/v1/traces`。上下文补传、会话完成通知和历史兼容路径由安装脚本自动配置，不作为额外主通道重复展示。

<p align="center">
  <img src="../../../../images/config/client_config.png" alt="客户端安装页" style="width: 100%; max-width: 1120px; height: auto; border: 1px solid #e5e7eb; border-radius: 12px; background: #ffffff;" />
</p>

该页面的核心目标是完成“命令生成、凭证提供、地址确认、接入执行”这一最短闭环。

## 关键配置项说明

| 配置项 | 说明 |
| --- | --- |
| **安装命令** | 按所选框架和目标系统生成的 Linux curl 或 Windows PowerShell 接入脚本入口，已包含当前账号 API Key。 |
| **API Key** | 当前账号的接入凭证，用于绑定上报身份与数据归属。 |
| **平台地址** | Agent Insight 服务端地址，客户端通过该地址上报执行数据。 |
| **当前上报通道** | 根据已选框架显示 OTLP Logs、OTLP Traces 或 JSON 会话快照入口；同一入口会自动去重。 |
| **当前账号** | 当前登录态对应的用户身份，用于确认数据归属是否正确。 |
| **API Key 状态** | 当前凭证的展示状态，用于辅助判断是否需要重新复制或更新。 |
| **Langfuse 环境变量** | 将已有 Langfuse 上报目标重定向到 Agent Insight；`LANGFUSE_PUBLIC_KEY` 填当前 Agent Insight 用户名，`LANGFUSE_SECRET_KEY` 填该用户的 Agent Insight API Key，二者不对应时平台会拒绝上报；`session_id` 继续按 Langfuse 原语义作为跨 trace 会话归组字段。 |

## API Key 归属机制

API Key 决定客户端上报数据的身份归属与接入上下文。错误的 API Key 或错误的登录态通常会导致：

- 数据归属到其他账号
- 当前 Workspace 无法看到对应 Trace
- 客户端执行正常，但平台侧表现为“未接入”或“无数据”

> **Warning**
> 账号或平台地址切换后，应重新打开本页并复制新命令，不要复用浏览器历史、聊天记录或终端历史中的旧命令。
> `/api/ingest/setup` 会在下发脚本前校验命令中的 API Key；Key 不属于当前服务时返回 401，
> `curl -f` 不会继续执行安装脚本。

## 操作流程

### 流程一：首次接入客户端

1. 在 [Agent 概览](../manage-agents.md) 中完成目标 Agent 登记。
2. 进入 **客户端安装** 页面。
3. 在安装命令区选择要接入的框架。
4. 根据目标 Agent 的系统复制 **Linux** 或 **Windows (PowerShell)** 一键接入命令。
5. 在目标 Agent 主机对应的 Bash / Zsh 或 PowerShell 环境执行该命令。
6. 脚本写入当前账号 API Key；选择 OpenCode 时同时安装普通观测插件和 Agent RAS。
7. 触发一次最小执行。
8. 在 [链路追踪](../../observability/view-traces.md) 中确认首条 Trace 是否生成。

接入脚本会绑定生成它的 Agent Insight 服务端版本，不直接跟随 npm `latest`。因此普通
Trace 与 RAS 事件来自同一套客户端组件，并使用同一个账号 API Key。OpenCode 尚未安装时
也可以先执行接入命令；配置和插件会预先落位，之后安装 OpenCode 即可加载。之后重启
Agent Insight 只会同步平台地址；已写入的客户端 API Key 不会被内部 `admin` Key 覆盖。

OpenCode uploader 优先复用 `~/.agent-insight/client/config.json` 中的 `clientId` 和设备凭据，把 Trace 关联到已注册客户端。设备凭据只会发回签发它的协议、域名与端口；切换 Host 时 uploader 只使用当前 API Key，不会把旧平台的设备凭据带到新平台。每次重新执行一键接入都会按本机指纹复用客户端记录并换发设备凭据，因而同一 Host 服务重建后也不会继续沿用数据库中已不存在的旧凭据。服务端同时收到 API Key 与设备凭据时，任一有效即可完成上报；失效的那份不会用于客户端绑定，两份都有效但属于不同账号时仍会返回 403。正式客户端未安装成功时仍可使用兼容 `~/.agent-insight/client.json` 上传 Trace，但该文件中的自报 ID 不建立可信客户端绑定。链路追踪列表提供默认隐藏的 **IP** 列。Agent Insight 直接部署在公网 `IP:3000` 时，带有效 API Key 或设备凭证的 OpenCode uploader 无需额外配置：外部电脑运行 OpenCode，显示这台电脑访问服务端时的公网出口 IP；服务端本机运行 OpenCode 并通过自身公网地址上报，显示该服务端公网 IP。没有有效 API Key 或设备凭证的未认证上传不建立这项可信 IP 绑定，显示 `—`。hostname 和本地网卡 IP 只作为历史排障快照。这里没有新增插件或后台进程。完整部署矩阵、代理配置要求和查看步骤见 [链路追踪](../../observability/view-traces.md) 中的“OpenCode Trace 公网 IP”。

### 流程二：重新部署或迁移客户端

1. 进入 **客户端安装** 页面。
2. 等待当前账号、API Key 与平台地址显示为已就绪。
3. 重新选择框架并复制 **Linux** 命令。
4. 在新的运行环境执行初始化命令。
5. 脚本校验当前 API Key，并为本机重新换发该 Host 的设备凭据。
6. 触发一次验证执行并观察链路数据是否恢复。

### 流程三：接入已有 Langfuse Python SDK 项目

适用于项目代码已经使用 Langfuse Python SDK、LangChain CallbackHandler 或兼容的 Langfuse OTLP 上报方式。

1. 进入 **客户端安装** 页面。
2. 复制 **Langfuse Python SDK** 区域中的环境变量。
3. 在目标项目运行环境中设置这些变量。
4. 重新运行一次真实 agent 请求。
5. 在 [链路追踪](../../observability/view-traces.md) 中确认是否出现新的 Trace。

Agent Insight 会按 Langfuse traceId 生成执行记录；Langfuse `session_id` 只是跨 trace 的会话归组字段，不参与生成 Agent Insight 执行 ID。Langfuse 兼容上报会校验 `LANGFUSE_PUBLIC_KEY` / `LANGFUSE_SECRET_KEY`：public key 必须是 Agent Insight 用户名，secret key 必须是该用户的 Agent Insight API Key。

应用必须先创建并挂载 Langfuse `CallbackHandler`；只有已经埋点的应用才能通过环境变量切换接收端。安装页同时提供 `LANGFUSE_OTEL_COMPRESSION=none`：Langfuse Python SDK 5 默认使用 gzip，而当前接收端要求未压缩 OTLP。使用 SDK 5 时请保留该配置；仅设置地址和凭据会导致压缩批次被拒绝。

### 流程四：接入 Pi Agent

Pi Agent 采集器以 `@earendil-works/pi-coding-agent` 0.82.1 为最低基线，并接受后续
语义化版本；Node.js 要求 22.19.0 或更高版本，Linux/macOS 还需提供 `unzip`。在运行 Pi
的终端执行：

```bash
export AGENT_INSIGHT_API_KEY="<当前账号 API Key>"
installer="$(mktemp)"
curl --fail --show-error --location --proto '=https' --tlsv1.2 \
  "https://<Agent Insight 地址>/api/ingest/setup/pi-agent" --output "$installer"
sed -n '1,160p' "$installer"  # 先检查下载的脚本内容
sh "$installer"
rm -f "$installer"
```

生产部署请使用受信任证书的 HTTPS 地址；下载完成后先检查脚本内容，再执行。

安装脚本从当前 Agent Insight 服务下载一个包含固定 allowlist 内容的
`pi-agent-bundle.zip`，先与脚本内嵌的 SHA-256 对比，校验通过后才解压并执行安装；旧的
逐文件下载路径仅为已保存的旧脚本保留兼容，新脚本不再使用。该摘要可以发现传输损坏或版本
错配，但不是独立代码签名。安装完成
后文件位于 `~/.agent-insight/collectors/`，并执行 `pi install` 与 self-check。API Key 只写入
权限为 `0600` 的本地 `config.json`，不会出现在资产下载 URL 中；上传前会脱敏 API Key、
常见密钥赋值文本以及本机绝对路径。

手工安装时可直接把 `pi-agent` package 和相邻的 `shared/trace-transport.cjs` 放入
`~/.agent-insight/collectors/`，创建同样的 `config.json`，再执行：

```bash
pi install "$HOME/.agent-insight/collectors/pi-agent"
node "$HOME/.agent-insight/collectors/pi-agent/scripts/self-check.cjs"
```

普通卸载保留本地 spool。`--purge` 只删除当前 API Key 对应的 Pi spool；删除所有 Pi
spool 必须显式追加 `--purge-all --yes`：

```bash
node "$HOME/.agent-insight/collectors/pi-agent/scripts/uninstall.cjs"
```

### 流程五：接入 Codex CLI 与 VS Code-family 编辑器

1. 确认目标机器安装了兼容的 Codex CLI、Node.js 20 或更高版本。
2. 以当前 Agent Insight API Key 和服务端地址运行 Codex setup 命令。
3. 启动 Codex，运行 `/hooks`，逐项核对 Agent Insight handler 的绝对路径并选择
   Trust。安装器不会代替 Codex 写入信任状态。
4. 退出并重新启动 Codex，运行
   `node ~/.agent-insight/collectors/codex/self-check.cjs`。
5. 对 IDE 场景，确认 `openeuler.agent-insight-codex-trace` 已通过 VSIX 安装到 VS Code、
   Cursor 或 Windsurf。
6. 触发一次最小 Codex 任务，在链路追踪中确认 Agent、Tool 和 LLM 节点。

Codex setup 不把 API Key写入 Hook command。凭据和 relay install secret 只保存在权限受限的
collector config 中。若 `config.toml` 已配置非空 `[otel]` exporter，setup 会保留原配置并
报告 `otel_conflict`；在明确选择 exporter 策略前，原生 Token/TTFT 数据不会进入 relay。
安装载荷由 Agent Insight 服务端以单个 ZIP 提供；安装脚本会在解压和执行前核对内嵌的
SHA-256。摘要不匹配时安装立即停止，不会运行包内的 `install.cjs`。

编辑器 Settings 中的 `cloudAgentId` 是用户手工关联值，事件会标记 `source=user`。只有
Codex 原生 OTel 真正提供 `auth.agent_id` 或 `auth.task_id` 时，平台才把它计为自动 Cloud
关联证据。

### 流程六：接入 Goal Plus

Goal Plus 应已经安装在 Pi 中。Agent Insight 不安装或修改 Goal Plus 本体；在客户端安装页
只勾选 **Pi Agent** 即可。一键命令会配置 Pi 主采集器，并静默内置一个默认休眠的
Goal Plus worker/关系观察器：

- Pi Agent 采集器：上传 Pi 原生主 Trace，并上报本次 Goal Plus task 的主 Session 绑定；
- Goal Plus collector：从 `.gp` 发现 Pi worker，上传 worker Trace、worker 绑定和主从关系。

配置完成后，继续在 Pi 中按原方式执行 `/goal-plus`。普通 Pi Trace 采集逻辑不变；只有真实
Goal Plus start task 会生成主绑定，resume、pause、summary 等管理命令不会创建关系。

要在主 Trace 下看到 worker，不需要手工 attach。执行真实 `/goal-plus` start 后，Pi 扩展会从
当前工作目录（或 `GOAL_PLUS_ROOT`）定位 `.gp`，并核验 Goal ID 与当前 Pi native session 的
start invocation；通过后自动完成 source 登记、首次 scan 和 watcher 启动。

观察器的 `activation.status=ACTIVE` 和 `ready=true` 表示 worker/关系 collector 的凭证、当前 schema、工作区和 watcher
均已就绪。未检测到 `.gp` 或该 collector 失败时，Pi 主 Trace 仍可正常出现，但 worker 不会挂到
主 Trace 下。当前适配只接受重构后的 `agent_harness`、`runtime_provider`、`execution_scope`、
`session_handle` 格式，不兼容旧 `host` / `host_handle` 格式。

Pi 主采集器和 Goal Plus worker 观察器不允许使用不同账号。每次执行 Pi 一键接入都会用当前
API Key 和端点覆盖两者的 managed config，并重启已有 Goal Plus watcher；切换 Agent Insight
账号后应重新执行该接入命令，旧账号配置不会继续保留。

### 流程七：排查“无数据上报”

1. 回到客户端安装页确认当前账号、API Key 与平台地址。
2. 确认执行命令的机器就是目标 Agent 实际运行环境。
3. 确认客户端已完成至少一次真实执行。
4. 确认服务端地址与上报路径可达。
5. 进入链路追踪确认是否已有新 Trace 写入。

## 维护建议

### 环境隔离

开发、测试、生产环境建议分别完成独立接入，并为 Agent 使用清晰的环境命名，避免接入配置混用。

### 凭证复核

涉及账号切换、客户端重装、环境迁移时，建议重新复制 API Key，而不是复用历史命令或旧凭证。

### 接入验证最小闭环

每次接入完成后，建议立即执行一次最小请求，并在链路追踪中确认首条 Trace 是否成功生成，以缩短排障路径。

## 常见异常

### 命令执行成功，但平台中没有 Trace

常见原因包括：

- 执行环境不是目标 Agent 的实际运行环境
- API Key 错误、过期或归属错误
- 平台地址不可达
- 客户端尚未产生真实执行
- 上报路径配置异常

### 页面中的 API Key 与预期不一致

页面会在恢复历史登录态时从当前服务刷新 API Key。若刷新后仍与预期不一致，说明当前平台地址、
账号或服务端数据库不是预期环境；请先确认浏览器地址和页面账号，不要通过反复退出登录掩盖环境错配。

## 下一步

- 完成 Agent 资产登记： [Agent 概览](../manage-agents.md)
- 验证链路是否成功上报： [链路追踪](../../observability/view-traces.md)
- 继续完成整体接入流程： [5 分钟上手](../../../tutorial/platform/01-quick-start.md)
- 配置后续模型能力： [模型注册](./model-registry.md)
