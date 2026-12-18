# 内置 OpenCode 的宿主接入 Trace 采集

ucode 等宿主可能内置 OpenCode 和 Node.js，终端中没有对应命令。接入时分别确定插件主版本和上传器运行时。用户操作见[客户端安装](../../docs/zh/how-to/platform/client-install.md)。

## 安装契约

- 在客户端安装页选定宿主使用的主版本。Linux、macOS 的设备安装器接受 `--opencode-major 1` 或 `--opencode-major 2`。Windows 和用户名直连使用同一[安装接口](../../apps/server/rest-interfaces/client-install.openapi.json)的 `opencode-major` 参数。无效值返回 HTTP 400 和 `INSTALLER_OPENCODE_MAJOR_INVALID`。终端交互选择后，仅在选中 OpenCode 时将版本传给第二次下载。
- 已指定主版本时跳过探测。自动模式按 `OPENCODE_BIN`、`DEVICE_OPENCODE_BINARY`、PATH 查找 OpenCode。设备安装器复用当前平台的 `service.json` 中仍可执行的路径，包括只装采集器、设备令牌申请失败后继续安装的场景。识别到不支持的主版本时停止安装。
- 无法识别时保留上次托管安装的主版本。兼容仅记录探测输出的旧清单和已知旧插件摘要。首次安装选择 1.x 并提示如何指定 2.x。切换宿主版本后应重新执行安装，无法自动探测的宿主必须同步更新指定值。

## 分发和启动

由平台按用户生成安装脚本，使用宿主实际加载的 `OPENCODE_CONFIG_DIR`，按用户隔离 `AGENT_INSIGHT_HOME`。不要在公共安装包中内置账号密钥。安装器需要 Node.js 执行。它校验发布资产摘要和插件入口，原子替换受管文件并执行安装后探测。v1 使用默认导出的插件函数，v2 使用带 `setup` 的对象和配套提示入口。两个版本共用上传器。用户已配置的 `ras-judge` 保持不变，JSONC 中的注释不算配置。

宿主启动前将 `AGENT_INSIGHT_NODE_BIN` 设为可信 Node.js 或 Bun 可执行文件的绝对路径，也可写入用户的 `AGENT_INSIGHT_HOME/.env`。进程环境优先。文件名为 `bun` 或 `bun.exe` 时使用 `bun run`，其他名称按 Node.js 调用。显式路径不可用时自动查找运行时。显式运行时无法创建进程时排除该路径，立即重试一次。进程启动后的网络或鉴权错误由上传器处理。无可用运行时时继续本地采集并记录诊断日志。

## 接入验收

1. 检查 `opencode-release.json` 中的 `major` 与宿主一致。重启宿主，检查 `logs/opencode_plugin.log` 记录的运行时和启动结果。
2. 执行带工具调用的任务，在平台按账号和会话检查 Trace。继续同一会话，确认两轮内容和工具调用可见。
3. 升级内置组件后重复验证。若出现 `uploaderRuntime.fallback`，检查运行时路径和解释器。若出现 `runtimeUnavailable=1`，修正路径或执行权限并重启宿主，确认积压数据上传。
