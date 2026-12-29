# 客户端安装与接入

[文档中心](../../../README.md) · [English](../../../en/how-to/platform/client-install.md) · [部署指南](deploy.md)

[各框架接入检查表](../observability/collectors.md)

## 1. 前提

- 从 Agent 所在机器访问平台 Web 地址（默认端口 4311）。不要把管理员电脑上的 `localhost` 地址复制到另一台机器。
- 标准部署已准备安装产物。自定义 `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` 时，目录内的清单、采集器和客户端需与发布版本一致。
- 常驻客户端需要 Node.js 20.3 或更高。Linux 需要 `/usr/bin/flock`，macOS 使用 `/usr/bin/lockf`。以运行 Agent 的用户和环境安装。Windows 请按页面提供的 PowerShell 步骤安装。

## 2. 网页登录安装

1. 以数据所属账号登录，打开 **配置 → 客户端安装**（`/accessconfig/install`）。普通 Agent 可以多选。LangChain / LangGraph、LlamaIndex、AutoGen 单独选择，再点一次收起。
2. 选择对应系统，复制页面的完整命令。Linux / macOS 普通 Agent 的一键命令默认安装采集器和常驻客户端。安装 Key 与个人上报 Key 用途不同，不要手工替换参数。命令含凭据，请勿公开。
3. 逐项检查安装输出。采集、常驻服务和 RAS 队列分别报告。Linux 优先使用用户 systemd，探测不到时使用独立后台进程。macOS 使用 LaunchAgent。安装器等待 WebSocket 上线确认。
4. 按下方框架说明确认是否需要重启 Agent，然后在新会话中做一次任务。回到 **链路追踪** 核对输入和输出。要下发任务，再到 **客户端配置** 检查设备和框架能力。常驻客户端启动失败时，已成功安装的采集器仍可上报。
5. 升级时使用同一平台、账号、运行用户和数据目录重装，检查设备 ID 是否保持一致。更改环境变量不会搬迁已安装的文件。

**常驻客户端安装时会检查 Harbor。** 使用网页的一键命令登记设备时，安装器先检查本机 Harbor 和 `harbor-atif2otel`。未安装 Harbor 时，通过 `uv tool install harbor --with harbor-atif2otel` 安装，多个平台可共用。终端显示检查、复用或安装、验证等进度，等待期间每 10 秒显示已用时间。只有 Linux 在线安装失败或缺少安装工具时，才从当前平台下载对应架构的离线包。macOS 仅支持复用或在线安装。单独安装采集器（`--key`）会跳过这一步。

看到 `Harbor ready.` 表示环境可用。如果安装器提示 Harbor 安装失败，采集器和常驻服务仍可运行。请按 [Harbor 安装说明](harbor-benchmark.md) 排查后重新执行一键命令。实验运行时只检查环境。

![选择框架，安装命令已遮挡](../../../images/install.png)

## 3. 用户名直连安装（ucode）

默认关闭。**启用后，任何能访问该入口的人只需知道用户名，就能获取该账号的采集 Key。** 仅限受控内网，先限制入口访问范围。确认平台使用独立账号模式（`PLATFORM_LOCAL_ACCOUNT=1`），在部署目录的 `.env`（镜像部署使用 Compose 指定的环境文件）中设置 `PLATFORM_USERNAME_INSTALL_ENABLED=true`，再重启 API。

以下示例使用普通账号 `zhangsan`。输入 Agent 所在机器能访问的 Web 地址和实际用户名。

Linux / macOS：

```bash
read -rp '平台 Web 地址: ' platform_url
read -rp '用户名: ' username
curl -fsSG "${platform_url%/}/v1/platform/installers/standard?platform=linux&frameworks=opencode" --data-urlencode "username=$username" | bash
```

Windows PowerShell：

```powershell
$platformUrl = (Read-Host '平台 Web 地址').TrimEnd('/')
$username = [uri]::EscapeDataString((Read-Host '用户名'))
Invoke-RestMethod -Uri "$platformUrl/v1/platform/installers/standard?platform=windows&frameworks=opencode&username=$username" -OutFile "$env:TEMP\ai-setup.ps1"
powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\ai-setup.ps1"
```

- 只支持 `standard` 和 `auto`。用户名会规范化（去空格、转小写）；不存在时自动建号，账号没有密码，登录 Web 端前需管理员重置密码。
- 账号禁用返回 403，管理员账号返回 409，非独立账号模式返回 503。请求同时带 `Authorization` 时以凭证为准，忽略用户名。
- 脚本最后一行是 `exit $LASTEXITCODE`，不要用 `| Invoke-Expression` 执行，否则窗口会直接关闭，请用上面的 `-File` 子进程方式。

## 4. 安装参数

两个参数都只对含 OpenCode 的选择生效，未选 OpenCode 时忽略。

| 参数 | Linux / macOS | Windows、用户名直连 |
| --- | --- | --- |
| OpenCode 主版本 | 命令末尾加 `--opencode-major 1` 或 `--opencode-major 2` | 安装器 URL 后追加 `&opencode-major=1` 或 `&opencode-major=2` |
| 模型网关 | 命令末尾加 `--model-proxy enable` | 安装器 URL 后追加 `&model-proxy=enable` |

在页面选定后，直接下载的安装脚本会按选择生成，无需手工追加 URL 参数。

**OpenCode 主版本**。在客户端安装页选择自动识别、1.x 或 2.x。内置 OpenCode 的宿主（如 ucode）按宿主实际使用的主版本选择，重启宿主后发起新任务验证。

[选中 OpenCode 并指定 1.x 的示例（浅色）](../../../images/install-opencode-zh-light.png) · [深色示例](../../../images/install-opencode-zh-dark.png)

- 在终端选择框架时，指定的主版本仍然有效。自动识别依次尝试 `OPENCODE_BIN`、`DEVICE_OPENCODE_BINARY`、PATH 中的各个 `opencode` 和同一平台保存的设备路径。遇到失效路径或无法识别的输出会继续尝试，识别到不支持的主版本会停止安装。全部探测失败时沿用托管插件的主版本，首次安装默认 1.x。切换主版本后请重新安装。
- 添加或撤销自定义 `ras-judge` 后，请使用与宿主相同的配置目录重新安装并重启 OpenCode。v2 建议在 `opencode.json` 或 `opencode.jsonc` 中配置，默认不读取旧的 `config.json`。安装器仅移除能确认归属且未被修改的默认裁判。若提示有多个定义，请检查 `agents/ras-judge.md` 和宿主实际加载的模型、步数及权限。
- OpenCode 2.x 可能只在部分项目中加载 `~/.opencode`。除非显式将该目录或其中的配置文件设为全局来源，安装器会保留全局裁判。若自动探测不到版本，已有托管裁判也会保留。请确认宿主主版本后在安装页选定版本并重装。

**模型网关**。在 **配置 → 客户端安装** 勾选「安装时启用模型网关」，或使用 `--model-proxy enable`，只处理当前 OpenCode 版本的全局配置。

- 执行前必须完全退出 OpenCode，否则改写会被回写覆盖。
- 同一模型服务有多份全局配置时，安装器只改写最终生效的地址。依赖环境变量的地址不接入网关，安装时会提示跳过。
- 安装输出逐项列出原配置和对应的备份路径。默认备份目录为 `~/.agent-insight/inference-proxy/backups/`，自定义目录以安装输出为准。项目地址不变。若只有项目配置了模型地址，请在项目目录执行安装输出中的 `model-proxy` 命令，无需重装。
- 启用失败只打印警告，不影响采集器安装。不勾选时保留当前模型地址，已启用的转发仍然生效。要恢复直连，请按[本地网关指南](../observability/inference-gateway.md)还原对应的配置备份。

**Node.js 路径**。宿主的 PATH 中没有 Node.js 时，在宿主环境或 `~/.agent-insight/.env` 设置 `AGENT_INSIGHT_NODE_BIN` 为可执行文件绝对路径，例如 `C:\ucode\runtime\node.exe`。宿主环境优先，安装命令本身仍需 Node.js。支持改名的 Node.js 和 Bun。重启后检查 `~/.agent-insight/logs/opencode_plugin.log`：出现 `uploaderRuntime.fallback` 表示已尝试自动查找，`runtimeUnavailable=1` 表示需修正路径或权限。

### 默认位置

| 位置 | 内容 |
| --- | --- |
| `~/.agent-insight/` | 可用 `AGENT_INSIGHT_HOME` 指定。OpenCode 的 `.env` 和 `opencode-uploader.cjs` |
| `~/.agent-insight/device-client/<平台地址哈希>/` | 常驻程序 `device-client.cjs`、`identity.json`、`service.json`、设备运行数据和 RAS 配置 |
| `~/.config/opencode/plugins/opencode-collector.js` | OpenCode 插件。优先 `OPENCODE_CONFIG_DIR`，否则按 `XDG_CONFIG_HOME` 定位 |
| `~/.jiuwenswarm/extensions/agent-insight-observability/` | 九问扩展及 `capture.json`。数据根由 `JIUWENSWARM_DATA_DIR` 指定，发现配置在该根下的 `config/.env` |
| `~/.config/systemd/user/`、`~/Library/LaunchAgents/` | 系统服务启动项，独立于客户端数据目录 |

## 5. 容器与持久卷

在实际运行九问的容器内安装。现有数据根为 `/data/jiuwen` 时，在同一终端先导出变量，再粘贴页面命令。

```sh
export JIUWENSWARM_DATA_DIR=/data/jiuwen
export AGENT_INSIGHT_HOME=/data/jiuwen/agent-insight
```

九问和客户端的数据目录都要挂载持久卷。只保留九问插件无法保留设备身份。Pod 重建会终止后台进程，请保留原挂载路径、运行 UID、Node.js 和工作目录，并在启动时用独立受管进程恢复客户端。单一平台示例：

```sh
set -- "$AGENT_INSIGHT_HOME"/device-client/*/service.json
[ "$#" -eq 1 ] && [ -f "$1" ] || exit 1
exec node "$(dirname "$1")/device-client.cjs" "$1"
```

不要在同一身份已有进程时再运行，也不要用它替换 AgentServer 的启动命令。多平台需明确选择对应配置路径，不同 Pod 副本不能并发共享同一设备身份。Pod 重建后分别验证一条真实 Trace 和设备在线状态。

企业网关用于执行任务的配置需单独维护。

### 多个平台共用九问企业版 Worker

共享环境可以保留原平台的默认采集配置，只让另一个平台发起的实验按会话单独上报。普通实验、Skill 实验、Benchmark 和可靠性实验都支持。以下步骤仅用于企业版。

1. 先确认原平台的新会话可正常上报。暂停新实验，等现有任务结束，再按 [企业版工具桥安装说明](harbor-benchmark.md) 升级共享工具桥。普通数据集也需要这套中继的客户端配置，但不会启用沙箱工具转发。
2. 在可以访问 Worker 共享卷的执行设备上设置以下变量，使用**新增平台**的常驻客户端安装命令，并选中九问采集器。使用同一次登记的采集 Key。若 Worker 能直接访问平台地址，可省略最后一行。私网入口只填协议和主机端口，需事先确认该入口指向新增平台。

```sh
export JIUWENSWARM_DATA_DIR=/data/jiuwen
export AGENT_INSIGHT_JIUWEN_TRACE_ROUTING=1
export AGENT_INSIGHT_JIUWEN_WORKER_ORIGIN=https://worker-ingest.example.com
```

3. 安装器保留两份插件的 `capture.json` 和原发现配置，在共享卷 `insight-harbor-rail/` 单独写入权限为 0600 的目标文件。重装时沿用该设备的路由开关。密钥轮换后用相同的私网入口重新登记。不要用新增平台的默认安装模式覆盖共享采集器。
4. 首次升级时让所有 AgentServer Worker 加载 0.3.0 及以上采集插件，确认 SDK 支持导出扩展接口。共享卷的 `trace-routing-v1.ready` 只证明有兼容的采集器加载过，混合版本部署需逐个确认。若回滚插件，先停用新增平台的实验设备。
5. 在原平台发起一次日常会话，在新增平台各发起一次普通实验和 Skill A/B 实验。按会话和请求编号检查各自平台的 Trace，验证 A、B 两组都可以独立评分。路由异常时先检查中继版本、共享目录、文件权限和登记凭据。历史 Trace 不会自动迁移。

## 6. 验证与排查

- **OpenCode / Qoder** 重启 Agent，用新会话执行一次任务。需要关联模型请求时，确认已启用[本地网关](../observability/inference-gateway.md)，再到 Trace 详情的推理分析里核对请求 ID。

- **JiuwenSwarm 个人版和企业版** 首次安装或从旧版升级到采集插件 0.3.0 时，已运行的 AgentServer 和 Worker 需要重启一次以加载新版扩展。后续更新平台、项目或个人 Key 时，在同一数据目录重新执行安装页的 `curl` 命令即可，无需重启。新会话读取更新后的 `capture.json`，原会话和排队中的 Trace 仍用原地址和 Key。若原 Key 已撤销，请新建会话。文件缺失或损坏时，新会话暂停上报。重新安装后请用新会话验证。
  - 企业版应在 Worker 所在环境或其实际挂载的数据卷执行安装命令。若已有 `application_plugins/agent-insight-observability`，安装器同时更新该副本。只更新宿主机客户端不会改变独立容器内的配置。热更新需要 Jiuwen SDK 支持导出扩展接口，且 Worker 已加载此插件。单独配置的 `agent_observability` 导出器仍按自身配置工作。
  - 企业版可以保留现有的 HTTP 自动采集设置（`OPENJIUWEN_OTEL_GLOBAL_INSTRUMENT_ENABLE`）。用新会话连续提问两次，确认列表只出现一条会话，详情中能看到两轮输入和模型调用。独立 HTTP 请求不会单列为 Agent 会话，执行过程内仍可能看到 HTTP 子节点。
  - 平台升级时会重建历史摘要。已分成不同 Trace ID 的旧会话不会自动合并。若实验等待 Trace 超时，先核对采集器与实验的所属账号，再核对回执与主 Agent 已完成轮次的会话 ID 和请求 ID。仅看到同名 Agent 或接口调用不能确认关联成功。
- **Trae** 启用全局 Hooks 并在设置中允许本地自动运行。用新会话核对多轮消息和工具节点。
- **OpenClaw** 核对 Gateway 所用的配置和插件，重启同一个 Gateway。
- **Python 框架** 按页面复制应用注册代码或环境变量，重启 Python 进程，并触发一次真实调用。

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 页面提示「平台尚未配置客户端发布产物」 | 产物未构建或自定义目录缺少 `manifest.json` | 构建并挂载发布产物后重启 API |
| 用户名直连返回 503 `INSTALL_ACCOUNT_UNAVAILABLE` | 直连安装未开启、非独立账号模式，或账号无法签发采集 Key | 确认部署适合开启，再检查 `PLATFORM_USERNAME_INSTALL_ENABLED=true` 和 `PLATFORM_LOCAL_ACCOUNT=1` |
| 用户名直连返回 409 `INSTALL_ACCOUNT_FORBIDDEN` | 用了管理员账号 | 换普通用户名 |
| 用户名直连返回 403 `INSTALL_ACCOUNT_DISABLED` | 账号被禁用 | 先启用账号 |
| 返回 400 `INSTALL_ACCOUNT_VARIANT_UNSUPPORTED` | 用了 `standard`/`auto` 之外的安装器 | 改用 `standard` 或 `auto` |
| 返回 400 `INSTALLER_MODEL_PROXY_INVALID` | `model-proxy` 取值不是 `enable` | 修正参数或去掉该参数 |
| 安装时网关未启用 | 未选 OpenCode，或网关组件不可用 | 选择 OpenCode 后重装，或在 OpenCode 全局配置目录手工执行 `model-proxy` |
| 安装后插件未生效 | 未重启 Agent | 重启 opencode；使用常驻服务时按提示执行 `opencode service restart` |
| 日志报 `must default export an object with server()` | OpenCode 版本与插件不匹配 | 核对安装和运行时使用的 OpenCode 主版本，在运行环境中重装采集器 |
| 平台看不到 Trace | 普通账号只看自己的；也可能上报失败 | 用管理员确认，检查 `~/.agent-insight/.env` 与上传日志 |

## 7. 相关文档

- 用户名直连设计：[客户端一键安装](../../../../design/platform/frontend-backend-separation/Agent-Insight前后端重构方案.md#客户端一键安装)
- 模型请求关联：[本地网关](../observability/inference-gateway.md)
- 部署与端口说明：[deploy.md](deploy.md)
