# 各框架接入检查表

[文档中心](../../../README.md) · [English](../../../en/how-to/observability/collectors.md)

[采集器开发与安装包检查](develop-collector.md)

先执行[客户端安装](../platform/client-install.md)。下表说明仓库标准发布脚本和接入步骤。实际部署可能仅包含部分安装包。操作系统指执行安装命令的环境。WSL 按 Linux 操作。Windows 有采集包不代表支持常驻设备下发。

| 选择项 | 操作和验收 |
| --- | --- |
| OpenCode | 在运行 CLI 的用户下安装，重启已运行的服务。在同一会话连续问两次，检查同一 Trace 中两次输入与各自的工具调用 |
| JiuwenSwarm 个人版、企业版 | Linux、macOS、Windows 均有安装脚本。加载新版扩展后，重新执行安装命令即可更新新会话的上报地址和 Key，无需重启。多 Agent 部署按[稳定 ID](../../reference/README.md)匹配企业目录 |
| Claude Code、CodeAgent、DeepSeek Harness | 核对 OTLP Logs，平台可据会话事件生成 Trace。在 Linux / macOS 上为 CodeAgent 安装包装器后重开终端。Claude Code 还需检查补充上下文 |
| OpenClaw、Hermes | 核对实际 Gateway 或 Agent 服务使用的插件配置，按安装输出启用插件并重启服务 |
| xiaoO、Qwen Code、QwenPaw | 在 Linux / macOS 的 Agent 环境配置 Hook 或插件。QwenPaw 构建脚本需要 Python 3.11+。重开进程观察工具调用 |
| Qoder CN、Codex | 有 Linux、macOS、Windows 安装脚本。先在真实账号完成框架登录，运行新任务。Qoder 的[请求关联](inference-gateway.md)需另行启用 |
| Trae IDE | 检查全局 Hooks、命令自动执行权限及 VSIX 加载状态。用新会话核对工具和子 Agent |
| WorkBuddy | Windows 安装脚本使用计划任务持续采集。检查任务使用的用户和会话目录。macOS 的本机导出工具不等同于 Windows 常驻采集 |
| Pi Agent、AcTrail | Pi 在 Linux / macOS 需要 Node.js 22.19+ 和 Pi CLI 0.82.1+。AcTrail 在 Linux / WSL 检查 `actraild` 与 `otel-http` |
| MCTS（xGovernor） | 在 MCTS 主机指定仓库绝对路径，用 `agent-insight-mcts-run` 启动，检查 Trace 和协作图。Windows 使用 WSL |
| Dify | 在部署目录运行，确保 `api` 和 `worker` 均能访问 OTLP 地址。跨容器不能把平台地址写成自己的回环地址。Windows 使用 WSL |
| LangChain / LangGraph | 复制环境变量和导出器配置，调用 `invoke` 或 `ainvoke` 时传递页面示例中的 `config`。LangGraph 可设 `AGENT_INSIGHT_LANGCHAIN_FRAMEWORK=langgraph` |
| LlamaIndex | 在应用实际 Python 环境安装，在入口执行页面生成的注册代码。流式请求等到流结束再核对 Token |
| AutoGen | 单独选择 AutoGen，检查 SDK 安装包状态，在应用解释器中安装，按页面示例配置，运行一次多 Agent 任务 |

## 新采集器怎样验证

先核对[安装包构建入口](../../../../deploy/collectors/build-client-install.mjs)和发布目录中的 `manifest.json`。框架数据转换放在对应扩展目录。复用现有测试，提供脱敏原始样本，覆盖多轮、模型、工具、子 Agent、重试和异常。断言 Span 身份、父子关系、时间、Token 与平台解析结果，再通过实际安装命令验证插件能被 Agent 加载。单测无法覆盖用户机器的权限、插件版本和网络。
