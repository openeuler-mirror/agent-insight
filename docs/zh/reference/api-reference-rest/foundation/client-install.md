# 客户端安装

## 端点

### 下载客户端安装脚本

`GET /install`

脚本识别操作系统并连接部署配置的公开源地址。普通 Agent 一键安装传入固定设备安装 Key，由脚本申请一次性注册令牌。仅采集时传入个人上报 Key。

#### 返回

- `200` — 含部署源地址的 Bash 脚本。返回 Cache-Control: no-store。
  - `Content-Type: application/octet-stream`
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

### 下载指定操作系统及框架的客户端安装脚本

`GET /v1/platform/installers/{installerKey}`

独立账号可使用个人上报 Key 下载组合安装器。固定安装 Key 可下载 standard 或 auto 采集器脚本，脚本内使用当前账号的个人上报 Key。独立账号模式可通过 PLATFORM_USERNAME_INSTALL_ENABLED=true 启用用户名免登录下载，默认关闭。

#### 参数

- `installerKey` (enum)，路径，必填，取值 `"standard"`、`"auto"`、`"codex"`、`"deepseek-harness"`、`"mcts-xgovernor"`、`"pi-agent"`、`"ras-client"` — 设备选择。Linux 和 macOS 支持所有变体。Windows 支持 standard, auto, codex, pi-agent。
- `platform` (enum)，查询，必填，取值 `"linux"`、`"macos"`、`"windows"` — 操作系统：`linux`、`macos` 或 `windows`。
- `frameworks` (array of string)，查询，最小 1 项 — standard 至少提交一个框架。auto 可在下载后由终端选择。专用安装器忽略此参数。Windows 禁用 Dify 和 MCTS 组合。
- `opencode-major` (enum)，查询，取值 `"1"`、`"2"` — 安装命令显式指定 OpenCode 插件主版本，优先级高于脚本内的版本探测。仅对含 opencode 的 standard、auto 选择生效，其它安装器忽略。缺省时按 OPENCODE_BIN、DEVICE_OPENCODE_BINARY 或 opencode --version 探测，无法探测时沿用托管插件的主版本，首次安装默认 1.x。
- `username` (string)，查询，范围 1 到 128 个字符 — 用户名免登录下载。仅启用该功能的独立账号模式及 standard、auto 安装器支持。用户名不存在时创建无密码账号并签发该账号的采集 Key。管理员账号返回 409，禁用账号返回 403。携带 Bearer 时按其凭据处理。

#### 返回

- `200` — 安装脚本。Windows 使用 PowerShell，其余系统使用 Bash。
  - 响应头 `Cache-Control` (enum)，取值 `"no-store"`
  - 响应头 `Content-Disposition` (string) — 附件文件名。
  - `Content-Type: application/octet-stream`
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 安装器、平台、框架组合、OpenCode 主版本或用户名无效。包含 INSTALLER_UNSUPPORTED、INSTALLER_FRAMEWORKS_INVALID、INSTALLER_OPENCODE_MAJOR_INVALID、INSTALL_ACCOUNT_VARIANT_UNSUPPORTED、ACCOUNT_USERNAME_INVALID。
  - `403` — 用户名对应的账号已被禁用（INSTALL_ACCOUNT_DISABLED），或当前账号不支持个人采集。
  - `409` — 用户名对应管理员账号，不允许免登录安装（INSTALL_ACCOUNT_FORBIDDEN）。
  - `503` — 用户名免登录安装未开启、未使用独立账号模式，或账号无法签发采集 Key（INSTALL_ACCOUNT_UNAVAILABLE）。

### 获取当前账号的客户端安装权限和可用资产

`POST /v1/platform/installers/{installerKey}`

独立账号登录后发起。个人上报 Key 用于下载采集器和上报 OTLP。固定设备安装 Key 用于换取注册令牌和下载采集器。响应禁止缓存。

#### 参数

- `installerKey` (enum)，路径，必填，取值 `"standard"`、`"auto"`、`"codex"`、`"deepseek-harness"`、`"mcts-xgovernor"`、`"pi-agent"`、`"ras-client"` — 设备选择。Linux 和 macOS 支持所有变体。Windows 支持 standard, auto, codex, pi-agent。
- `platform` (enum)，查询，必填，取值 `"linux"`、`"macos"`、`"windows"` — 操作系统：`linux`、`macos` 或 `windows`。
- `frameworks` (array of string)，查询，最小 1 项 — standard 至少提交一个框架。auto 可在下载后由终端选择。专用安装器忽略此参数。Windows 禁用 Dify 和 MCTS 组合。

#### 返回

- `200` — 当前账号的个人上报 Key、固定设备安装 Key 和资产状态
  返回一个对象，字段如下：
    - `apiKey` (string)，必填 — 当前账号的个人上报 Key。
    - `username` (string) — 免登录下载时使用的用户名。
    - `frameworks` (object)，必填 — 各操作系统下可用的框架列表。
      - `linux` (array of string)，必填 — Linux 下可用的框架列表。
      - `windows` (array of string)，必填 — Windows 下可用的框架列表。
      - `macos` (array of string) — macOS 下可用的框架列表。
    - `autoGen` (object) — 自动生成安装器的信息。
      - `filename` (string)，必填 — 自动生成的安装器文件名。
    - `deviceInstallKey` (string) — 账号凭据版本和平台签名配置有效期间可复用的设备安装 Key。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `401` — 登录会话无效
  - `403` — 当前账号不支持个人采集

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/platform/installers/standard?platform=linux&frameworks=%5B%27opencode%27%5D"
  -b "ai_account_session=<AccountSession>"
```

响应：

```json
{
  "apiKey": "<个人上报 Key>",
  "username": "user-1",
  "frameworks": {
    "linux": [
      "opencode",
      "claude"
    ],
    "windows": [
      "opencode"
    ],
    "macos": [
      "opencode"
    ]
  },
  "autoGen": {
    "filename": "insight-auto-install.sh"
  },
  "deviceInstallKey": "<设备安装 Key>"
}
```

### 下载已注册的安装资产或采集器资源

`GET /v1/platform/install-assets/{assetKey}`

仅可下载构建目录中与资产目录白名单匹配的制品。资产内容和跳转地址不包含凭据。harbor-runtime 要求 file 为 linux-amd64.tar.gz 或 linux-arm64.tar.gz，使用登记后取得的采集 Key 认证，按发布清单流式下载。

#### 参数

- `assetKey` (enum)，路径，必填，取值 `"bundle"`、`"claude"`、`"claude-context-uploader"`、`"codex.assets"`、`"deepseek-harness.assets"`、`"example-messages"`、`"harbor-runtime"`、`"hermes-plugin"`、`"jiuwen-extension"`、`"llamaindex-collector"`、`"mcts-xgovernor.assets"`、`"openclaw-watcher"`、`"opencode"`、`"opencode-commands.si-optimizer"`、`"opencode-offline-fix"`、`"opencode-tui"`、`"opencode-upgrade"`、`"opencode-uploader"`、`"opencode-v1"`、`"pi-agent.assets"`、`"qoder-desktop-vsix"`、`"qoder-jetbrains-plugin"`、`"qwencode-collector"`、`"qwenpaw-collector"`、`"trae"`、`"workbuddy-collector"` — 安装资产标识，取值为已登记的资产键，例如 `bundle`。
- `file` (string)，查询，匹配 `^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$` — file 仅为当前资产的已登记文件标识。禁止路径、任意文件读取或目录遍历。所需文件标识 bundle = ras, client; codex.assets = codex-collector-bundle.zip, install-modules.cjs, trace-transport.cjs, codex-trace-core.cjs, config-core.cjs, hook-handler.cjs, relay.cjs, install.cjs, uninstall.cjs, self-check.cjs, build-vsix.cjs, extension-package.json, extension.cjs, ide-trace-core.cjs, extension.vsixmanifest, Content_Types.xml; deepseek-harness.assets = package.json, index.js, cordis.patch.yml, process-lock.mjs, dsh-context-source.mjs, dsh-context-details.mjs, replay-compat.mjs; mcts-xgovernor.assets = mcts-xgovernor-collector.zip; pi-agent.assets = pi-agent-bundle.zip, package.json, pi-agent-insight.ts, pi-trace-core.cjs, self-check.cjs, uninstall.cjs, install.cjs, trace-transport.cjs, install-modules.cjs, pi-trace-helpers.cjs, collaboration-transport.cjs; qwencode-collector = configure.mjs, install.mjs; workbuddy-collector = workbuddy_setup.mjs, collector.mjs, session-registry.mjs, mapper.cjs, sdk-log.cjs, trace-transport.cjs。

#### 返回

- `200` — 文件内容。返回已注册资产的实际媒体类型，附件文件名由平台生成。
  - 响应头 `Content-Disposition` (string)
  - 响应头 `X-Checksum-Sha256` (string)，匹配 `^[a-f0-9]{64}$` — harbor-runtime 离线包的 SHA-256，客户端在解压前校验。
  - 响应头 `X-Content-Type-Options` (enum)，取值 `"nosniff"`
  - `Content-Type: application/octet-stream`
  - `Content-Type: application/zip`
  - `Content-Type: application/gzip`
  - `Content-Type: application/x-gzip`
  - `Content-Type: application/x-tar`
  - `Content-Type: application/yaml`
  - `Content-Type: application/x-yaml`
  - `Content-Type: application/xml`
  - `Content-Type: application/javascript`
  - `Content-Type: text/plain`
  - `Content-Type: text/javascript`
  - `Content-Type: text/x-python`
  - `Content-Type: text/x-shellscript`
  - `Content-Type: text/markdown`
  - `Content-Type: text/yaml`
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `404` — 标准错误响应

### 为当前账号生成短时一次性安装令牌

`POST /v1/platform/reliability/install-tokens`

登录会话或客户端的固定设备安装 Key 可获取与项目、账号和用途绑定的一次性令牌。令牌可通过 HTTP 或 HTTPS 申请，注册或重装成功后失效。

#### 参数

- 请求体（JSON，必填）：
  - `platform` (enum)，必填，取值 `"linux"`、`"macos"` — 目标操作系统：`linux` 或 `macos`。
  - `installCollectors` (boolean) — 生成含采集安装权限的设备令牌。此方式要求当前账号支持个人采集 Key。
  - `name` (string)，范围 1 到 128 个字符 — 可选客户端显示名称。
  - `expiresInSeconds` (integer)，范围 60 到 3600，默认 `600` — 令牌有效期，单位为秒，默认 600，范围 60 到 3600。

#### 返回

- `201` — 本次生成的安装令牌和到期时间
  - 响应头 `Cache-Control` (enum)，取值 `"no-store"`
  返回一个对象，字段如下：
    - `installToken` (string)，必填，最小 1 个字符 — 一次性安装令牌，用于设备注册。
    - `expiresAt` (string)，必填，format date-time — 令牌的到期时间。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/platform/reliability/install-tokens"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "platform": "linux",
    "expiresInSeconds": 600
  }'
```

响应：

```json
{
  "installToken": "<一次性安装令牌>",
  "expiresAt": "2026-05-12T09:40:00.000Z"
}
```
