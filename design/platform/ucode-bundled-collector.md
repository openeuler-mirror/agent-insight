# 内置 OpenCode 的宿主接入 Trace 采集

ucode 等宿主可能内置 OpenCode 和 Node.js，终端中没有对应命令。接入时分别确定插件主版本和上传器运行时。用户操作见[客户端安装](../../docs/zh/how-to/platform/client-install.md)。

## 安装契约

- 在客户端安装页选定宿主使用的主版本。Linux、macOS 的设备安装器接受 `--opencode-major 1` 或 `--opencode-major 2`。Windows 和用户名直连使用同一[安装接口](../../apps/server/rest-interfaces/foundation/device-management/client-install.openapi.json)的 `opencode-major` 参数。无效值返回 HTTP 400 和 `INSTALLER_OPENCODE_MAJOR_INVALID`。终端交互选择后，仅在选中 OpenCode 时将版本传给第二次下载。
- 已指定主版本时跳过探测。自动模式依次尝试 `OPENCODE_BIN`、`DEVICE_OPENCODE_BINARY`、PATH 中的各个 OpenCode 和当前平台私有 `service.json` 中保存的路径。设备注册和独立采集器脚本共用探测逻辑，注册失败后仍可独立安装采集器。逐个执行 `--version`，跳过不可执行、超时、异常退出或输出无法解析的候选。首次识别到版本即停止查找，主版本不受支持时拒绝安装。
- 无法识别时保留上次托管安装的主版本。兼容仅记录探测输出的旧清单和已知旧插件摘要。首次安装选择 1.x 并提示如何指定 2.x。切换宿主版本后应重新执行安装，无法自动探测的宿主必须同步更新指定值。

## 分发和启动

由平台按用户生成安装脚本，使用宿主实际加载的 `OPENCODE_CONFIG_DIR`，按用户隔离 `AGENT_INSIGHT_HOME`。不要在公共安装包中内置账号密钥。安装器需要 Node.js 执行。它校验发布资产摘要和插件入口，原子替换受管文件并执行安装后探测。v1 使用默认导出的插件函数，v2 使用带 `setup` 的对象和配套提示入口。两个版本共用上传器。

### 裁判配置与重装

- 根据安装时的宿主环境识别 `opencode.json`、`opencode.jsonc`、`agent/` 和 `agents/`，以及 `OPENCODE_CONFIG` 和 `OPENCODE_CONFIG_CONTENT` 指定的配置。JSONC 注释和其他字段中的同名文本不算裁判定义。
- v1 检查 `~/.opencode` 和全局目录（包括 `config.json`），并将 `OPENCODE_CONFIG_DIR` 作为附加目录。v2 用该变量替换全局目录，默认忽略旧的 `config.json`。v1 使用 `agent`，v2 支持 `agents` 和 `agent`。只有对象形式的同名配置才作为内联裁判定义。
- v2 可能按项目路径加载 `~/.opencode`。该目录中的定义仅触发检查提示，安装器仍为其他项目安装或保留全局裁判。显式用 `OPENCODE_CONFIG_DIR` 指向该目录或用 `OPENCODE_CONFIG` 指向其中的文件时，对应配置按全局来源处理。
- 未指定主版本且自动探测失败时，即使发现同名配置，也保留已托管的裁判及 `judgeDigest`，提示用户检查宿主。再次安装时以明确指定或探测到的主版本判断替代定义。
- 新增自定义裁判后重装，只有内容与旧清单 `judgeDigest` 一致的默认文件可以退出加载。文件删除和清单变更共用升级快照，探测失败时一并恢复。撤销自定义配置后重装，按所选主版本重新生成默认权限和摘要。缺少归属证据或用户改过的文件始终保留。
- 安装器分别报告插件入口探测和裁判文件处理结果。它不会启动用户项目或执行模型请求。项目级配置、模型权限和最终合并结果需要在宿主中核对。

### 上传器运行时

宿主启动前将 `AGENT_INSIGHT_NODE_BIN` 设为可信 Node.js 或 Bun 可执行文件的绝对路径，也可写入用户的 `AGENT_INSIGHT_HOME/.env`。进程环境优先。文件名为 `bun` 或 `bun.exe` 时使用 `bun run`，其他名称按 Node.js 调用。显式路径不可用时自动查找运行时。显式运行时无法创建进程时排除该路径，立即重试一次。进程启动后的网络或鉴权错误由上传器处理。无可用运行时时继续本地采集并记录诊断日志。

## 接入验收

1. 检查 `opencode-release.json` 中的 `major` 与宿主一致。重启宿主，检查 `logs/opencode_plugin.log` 记录的运行时和启动结果。
2. 执行带工具调用的任务，在平台按账号和会话检查 Trace。继续同一会话，确认两轮内容和工具调用可见。
3. 升级内置组件后重复验证。若出现 `uploaderRuntime.fallback`，检查运行时路径和解释器。若出现 `runtimeUnavailable=1`，修正路径或执行权限并重启宿主，确认积压数据上传。
