---
title: "显式接入模型转发与推理分析"
description: "为 OpenCode 和 Qoder CN CLI 显式配置本地模型转发，关联 Trace 与推理请求。"
---

# 显式接入模型转发与推理分析

采集插件安装与模型转发分别启用。平台的 curl 安装命令会在客户端准备转发组件，但不会改写模型地址。未执行下述命令时，原有采集和模型连接方式保持不变。

## 1. 安装采集组件

在运行 Agent 的客户端，从平台「客户端安装」页获取并执行对应命令。Unix/macOS/Linux 客户端需要 curl、sh 和 Node.js 20+。转发进程运行在客户端，只监听 `127.0.0.1`，无需在平台服务器开放模型代理端口。Windows 支持 Windows PowerShell 5.1/PowerShell 7 与 Node.js 20+；选择 OpenCode 或 Qoder 时，普通安装与 auto 安装都会准备转发组件。

转发组件是可选项。其下载或准备失败只会告警，不会中断采集安装；组件下载设置了连接和总时限。出现告警后可照常使用原有采集，待平台连接恢复后重新安装，再按需显式启用模型转发。

## 2. 显式配置模型转发

关闭 Agent，在使用该 Agent 的项目目录运行：

```sh
sh ~/.agent-insight/model-proxy.sh opencode
# 或 Qoder CN CLI
sh ~/.agent-insight/model-proxy.sh qoder
# 两种同时配置
sh ~/.agent-insight/model-proxy.sh opencode,qoder
```

### Windows PowerShell 入口

标准输出和错误输出按字节并发透传，退出前等待输出完成，保留 UTF-8 内容和底层命令退出码。

安装脚本下载本批次的版本元数据与组件，检查 SHA-256、长度、JS 和 PowerShell 语法，在隔离目录执行 prepare，再发布版本目录、共同定位模块和 `model-proxy.ps1`，最后切换 `inference-runtime.json`。不要求管理员权限或创建符号链接。无清单的旧安装仍兼容原有 `inference-runtime/` 目录。

安装与重装均不接管模型地址，也不重启已启用的旧网关。组件准备成功后，按终端提示显式配置。下载、校验、prepare 或发布失败只告警，采集安装继续；发布失败会恢复已替换的稳定入口并保留旧清单、旧版本目录。服务更新造成摘要不一致时，重新运行安装以取得一致批次。已发布的旧版本不自动删除。

在 Agent 项目目录中运行，支持 Windows PowerShell 5.1 和 PowerShell 7：

```powershell
& "$env:USERPROFILE\.agent-insight\model-proxy.ps1" opencode
& "$env:USERPROFILE\.agent-insight\model-proxy.ps1" qoder --config-dir 'D:\Agent Config'
& "$env:USERPROFILE\.agent-insight\model-proxy.ps1" 'opencode,qoder'
& "$env:USERPROFILE\.agent-insight\model-proxy.ps1" status
```

入口优先使用 `AGENT_INSIGHT_HOME`，未设置时以入口脚本所在目录为安装目录；自定义安装时也应使用对应位置的脚本。相对安装路径按当前 PowerShell 工作目录解析，入口不会切换项目目录。需要传递 JSON、空字符串或复杂参数时，使用 PowerShell 字符串数组并以 `@数组变量` 展开。

入口只读取清单中的 Node 路径用于启动，共同定位模块负责版本和路径校验。清单指定的 Node 不可用时明确失败，不回退 PATH；只有旧目录安装允许旧 `node-path` 失效时回退 PATH Node。要求 Node.js 20+。成功返回 0，参数错误返回 2，入口错误返回 1；底层配置命令的非零退出码原样返回。`status` 不触发配置改写。

自定义了 `AGENT_INSIGHT_HOME` 时用对应目录替换 `~/.agent-insight`。命令会先备份配置，登记原始模型服务地址，启动本地转发进程，再将支持的 base URL 替换为本地地址；凭据仍由 Agent 原配置提供。终端会打印每份配置的备份位置及未支持的字段。备份可能包含模型密钥，请按凭据文件保管。

- `original.jsonc`：首次配置的原件，后续不覆盖。
- `latest.jsonc`：保留用户后续配置变更，同时将已接管地址还原为其原始上游地址，便于人工恢复。

OpenCode 1.x 处理 `provider.*.options.baseURL`，2.x 处理 `providers.*.settings.baseURL`。支持 OpenAI compatible、OpenAI Responses 和 Anthropic Messages 的 HTTP 接口；默认内置 Provider、没有显式 URL、远程配置、仅内存配置和显式 WebSocket 等非 HTTP 传输不会自动接管。OpenCode 全局配置、自定义配置路径及当前项目祖先目录中的配置按命令实际报告为准。

Qoder CN CLI 处理 `providers.*.baseUrl`，支持显式的 OpenAI/Anthropic compatible Provider。使用自定义配置目录时传递相同参数，例如：

```sh
sh ~/.agent-insight/model-proxy.sh qoder --config-dir /path/to/qoder-config
```

Qoder Desktop、JetBrains 插件仍可采集，但其自定义模型地址接入与响应 ID 未验证，本功能不会改写其数据库、插件 XML 或可执行文件。

## 3. 重启 Agent 并使用

同一 Provider 下切换模型仍走同一已配置入口。新增 Provider、更换上游地址或增加项目配置后，重新执行第 2 步；命令会识别已接管地址，不会把代理地址再次登记为上游，并更新最新备份。没有后台扫描自动接管新模型。

OpenCode 启动/请求钩子可按已登记地址重启转发进程；手动停止后，当前会话下一次请求或重启 OpenCode 可重新拉起。Qoder CN CLI 无自动启动钩子，重启机器或手动停止进程后，先重新执行显式配置命令，再运行 CLI。

若需停用，关闭 Agent，将终端打印的 `latest.jsonc` 人工恢复到对应配置文件，核对近期修改后重启 Agent。没有自动卸载或回退命令；已有 Trace 数据不受此配置操作影响。

## 4. 配置推理页面入口

在平台进程或容器环境中设置：

```sh
AGENT_INSIGHT_INFERENCE_ANALYSIS_ORIGIN=http://192.0.2.20:8080
```

只填协议、主机和端口，修改后重启平台；无需重建前端。未配置时仍可查看关联 ID。打开「链路追踪」详情中的「推理分析」可查看整条 Trace 的请求列表；LLM 节点详情中的同名按钮只列出该节点的已确认请求。每个链接传递单个 ID：`/model-performance?GlobalTrackNO=<X-Request-Id>`，重试分别保留。

网关会读取模型服务响应头中的 `X-Request-Id`（大小写不敏感），作为**服务请求 ID**单独保存，不会替换网关为每次尝试生成的调用 ID。LLM 节点详情在只有一条服务 ID 时直接展示并可复制，多条时引导到「推理分析」逐次查看；「推理分析」同时提供服务 ID 的查询链接。该链接使用同一 `AGENT_INSIGHT_INFERENCE_ANALYSIS_ORIGIN` 和 `/model-performance?GlobalTrackNO=<服务 ID>` 格式，ID 会进行 URL 编码。服务未返回、响应头不可见或值冲突时不生成链接，并明确显示“未提供”。

流式调用在收到响应头后立即记录；之后即使 4xx/5xx、超时或取消，只要响应头已到达就保留真实服务 ID。已接入的 OpenCode 1.x/2.x 与 Qoder CN CLI 经本地网关时支持该能力；OpenCode 直连仅在 SDK/fetch 能看到响应头且归属可证明时记录；Qoder Desktop/JetBrains 与 OTLP/日志型采集器当前不支持，详见[支持路径](../../reference/observability/inference-correlation.md#支持路径)。

Qoder CLI 的成功响应通过会话及唯一服务响应 ID 回填 LLM；失败、缺失或重复响应 ID 无法证明节点归属时，仅列入整条 Trace，不按时间猜测。无法归属的模型服务响应 ID 同样只保留在 Trace 级未分配调用中。OpenCode 用原生会话、消息及 HTTP attempt 证据关联，缺失或冲突证据同样只保留 Trace 关联。历史无网关 ID 的 Trace 不会补造 ID。

推理服务接收方式及失败边界见 [统一推理请求关联契约](../../reference/observability/inference-correlation.md)。
