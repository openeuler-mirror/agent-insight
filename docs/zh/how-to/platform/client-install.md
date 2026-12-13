# 客户端安装与接入

本文说明两种安装采集器的方式：网页登录后自助安装，以及外部系统只给用户名的直连安装。

## 1. 前提

- 平台已启动：本分支 API 在 `4310`，Web 在 `4311`（Web 把 `/v1` 反代到 API）。
- 网页账号安装使用部署已配置的登录方式。用户名直连安装要求独立账号模式（`PLATFORM_LOCAL_ACCOUNT=1`），并需显式开启下文的部署开关。
- 已配置客户端安装产物目录 `PLATFORM_INSTALL_ARTIFACT_DIRECTORY`，目录里要有发布产物和 `manifest.json`。未配置时页面提示「平台尚未配置客户端发布产物」。

## 2. 网页登录安装

1. 浏览器打开平台地址，用本地账号登录。管理员默认账号由 `PLATFORM_LOCAL_ACCOUNT_ADMIN` 指定。
2. 左侧进入「客户端安装」（路径 `/accessconfig/install`）。
3. 选择安装方式：

   | 方式 | 说明 |
   | --- | --- |
   | 按框架选择 | 页面选具体 Agent 框架（如 OpenCode），生成对应安装命令 |
   | 终端选择框架 | 命令执行后在终端里选框架 |
   | 常驻客户端 | 设备常驻客户端，仅 Linux / macOS |
   | 离线安装包 | 直接下载产物文件 |

4. 选择目标平台（Linux / WSL、macOS、Windows PowerShell），复制页面给出的命令到目标机器执行。
   命令里带当前账号的采集 Key，等同于该账号的上报凭证。
   Linux 优先使用当前用户的 systemd 服务。服务管理器不可用时，安装器会启动独立后台进程，并等待设备通过 WebSocket 上线。
   安装器默认最多等待 120 秒，以设备完成 WebSocket 心跳和能力确认作为上线依据。客户端配置显示在线但框架数为 0 时，请先启动对应 Agent 服务，等待设备上报框架，再打开该框架的 RAS 配置。
   如果常驻客户端启动失败，安装器会提示检查设备日志，已安装的 Trace 采集器可以继续工作。
   在容器内运行时，后台进程会随容器退出。需要保留扩展和设备配置时，请将相应目录挂载到持久卷，并在容器启动流程中安排执行安装命令。
5. 重启对应的 Agent（如 opencode），跑一个任务产生数据。
6. 回到平台「链路追踪」查看结果：普通账号只看自己的 Trace，管理员可看全部。

## 3. 用户名直连安装（ucode）

用户名直连安装默认关闭。仅在受控内网使用时，在平台部署目录的 `.env` 中设置 `PLATFORM_USERNAME_INSTALL_ENABLED=true`，然后重启 API。镜像安装使用 Compose 指定的环境文件。启用后，能访问该入口的调用方可凭用户名获取该账号的采集 Key。

Linux / macOS：

```bash
curl -fsS "<平台地址>/v1/platform/installers/standard?platform=linux&frameworks=opencode&username=zhangsan" | bash
```

Windows PowerShell：

```powershell
Invoke-RestMethod -Uri "http://127.0.0.1:4311/v1/platform/installers/standard?platform=windows&frameworks=opencode&username=ZhangSan" -OutFile "$env:TEMP\ai-setup.ps1"
powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\ai-setup.ps1"
```

规则：

- 用户名不存在时自动建号，账号没有密码，只用于上报；登录 Web 端前需管理员重置密码。
- 用户名会规范化（去空格、转小写）。
- 账号被禁用返回 403，管理员账号返回 409，非独立账号模式返回 503。
- 只支持 `standard` 和 `auto` 两种安装器。
- 请求里同时带 `Authorization` 时以凭证为准，忽略用户名。

注意：安装脚本最后一行是 `exit $LASTEXITCODE`，不要在同一个 PowerShell 会话里用 `| Invoke-Expression` 执行，否则窗口会直接关闭。请用上面 `-File` 的子进程方式。

## 4. 安装脚本写了什么

以 OpenCode 为例：

| 路径 | 内容 |
| --- | --- |
| `~/.agent-insight/opencode-uploader.cjs` | 采集上传进程 |
| `~/.agent-insight/.env` | `AGENT_INSIGHT_PLATFORM_URL`、`AGENT_INSIGHT_API_KEY=aic1_...` |
| `~/.config/opencode/plugins/opencode-collector.js` | OpenCode 插件，重启后加载 |

Windows 下 `~` 对应 `%USERPROFILE%`。

## 5. 验证与排查

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 页面提示「平台尚未配置客户端发布产物」 | 未设置 `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` 或目录缺 `manifest.json` | 构建并挂载发布产物后重启 API |
| 用户名直连返回 503 `INSTALL_ACCOUNT_UNAVAILABLE` | 直连安装未开启、非独立账号模式，或账号无法签发采集 Key | 确认部署适合开启，再检查 `PLATFORM_USERNAME_INSTALL_ENABLED=true` 和 `PLATFORM_LOCAL_ACCOUNT=1` |
| 用户名直连返回 409 `INSTALL_ACCOUNT_FORBIDDEN` | 用了管理员账号 | 换普通用户名 |
| 用户名直连返回 403 `INSTALL_ACCOUNT_DISABLED` | 账号被禁用 | 先启用账号 |
| 返回 400 `INSTALL_ACCOUNT_VARIANT_UNSUPPORTED` | 用了 `standard`/`auto` 之外的安装器 | 改用 `standard` 或 `auto` |
| 安装后插件未生效 | 未重启 Agent | 重启 opencode；使用常驻服务时按提示执行 `opencode service restart` |
| 日志报 `must default export an object with server()` | opencode 版本与插件不匹配 | 换成产品配套的 opencode 版本 |
| Windows 上报返回 503 `TRACE_ARTIFACT_UNAVAILABLE` | 产物目录 `fsync` 在 Windows 报 `EPERM` | 本分支 Windows 本地限制，改在 Linux 验证 |
| 平台看不到 Trace | 普通账号只看自己的；也可能上报失败 | 用管理员确认，检查 `~/.agent-insight/.env` 与上传日志 |

## 6. 相关文档

- 用户名直连设计：[客户端一键安装](../../../../design/platform/frontend-backend-separation/Agent-Insight前后端重构方案.md#客户端一键安装)
- 部署与端口说明：[deploy.md](deploy.md)
