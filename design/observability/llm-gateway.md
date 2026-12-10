# 客户端模型网关迁移

## 需求与范围

在 Linux 和原生 Windows 上为 OpenCode 1.x／2.x 与 Qoder CN CLI 提供本机模型网关。采集安装准备网关组件，用户显式启用时才备份并改写支持的模型地址。已安装的网关可重装，配置可用本机备份恢复。Qoder 桌面版和 JetBrains 继续通过各自的采集器上报。

## 设计

- `apps/client/src/capabilities/llm-gateway/` 保存 Linux 与 Windows 共用的 Node.js 转发、配置和发布实现。`apps/client/cli/` 提供 Shell 和 PowerShell 命令。发布构建把两类入口、共同定位模块和运行时打包进客户端安装清单。安装器验证制品并切换版本，保留已启用网关的进程和模型配置。准备失败时采集安装继续，并提示重新安装网关组件。
- 用户显式配置时，仅改写当前 Agent 支持的显式 HTTP 模型地址。网关在回环地址监听，通过原上游地址和模型认证发送请求。每次尝试产生一个网关调用 ID，模型服务返回的响应 ID 独立记录。网关透传响应流，客户端内部关联头仅供本机使用。
- OpenCode 复用本地请求记录，Qoder CN CLI 复用本机网关 journal。可核实的调用随 LLM Span 上报，无法核实归属的调用只写到所属 Trace 的根 Span。使用现有 OTLP Trace、Span 属性和 Trace 查询接口。平台配置 `AGENT_INSIGHT_INFERENCE_ANALYSIS_ORIGIN` 后，Trace 详情提供推理分析链接。ID 仍可在详情中读取或复制。
- 首次配置备份原件，后续配置时生成还原原始上游地址的最新备份。还原前关闭 Agent，恢复对应的配置文件，然后重启 Agent。备份和包含上游配置的文件归当前用户保管，报表不包含模型凭据。

## 开发与验收

1. 准备和显式启用。先用隔离目录复现安装不改配置、启用后才能转发、同版本重装复用正在运行的网关、配置恢复可用。迁入 master 的运行时，适配重构分支的分发清单和安装入口。
2. Windows Qoder CN CLI。补齐 PowerShell 安装产物，复用 CLI 采集配置。验证首次安装、重装和自定义路径，检查其他配置不被覆盖。
3. OTLP 与 Trace。扩展原有采集和前端测试，核对流式、重试、服务 ID 缺失及未归属调用。验证现有查询接口能读回 ID，界面的两个 ID 分开显示，分析链接传递选中的 ID。
4. 实际运行。先用本地协议上游核对 HTTP 及 SSE，再在 Linux 和原生 Windows 分别运行 OpenCode 和 Qoder CN CLI，检查模型请求与 Trace 的 ID 一致、重装保留配置、恢复后直连。分别记录实际框架、系统和测试上游。
