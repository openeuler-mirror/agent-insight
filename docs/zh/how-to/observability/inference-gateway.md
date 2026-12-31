# 关联本机模型请求和 Trace

[文档中心](../../../README.md) · [English](../../../en/how-to/observability/inference-gateway.md)

适用于 OpenCode 和 Qoder CN CLI。安装采集器时准备网关组件，模型地址保持原样。只有需要关联推理请求时才启用。先在项目中用原配置跑通一次模型请求，关闭正在使用这份配置的 Agent。

安装 OpenCode 采集器时可加 `--model-proxy enable`（Windows 在安装器 URL 追加 `&model-proxy=enable`）启用全局配置的转发。项目配置仍需在项目目录手工启用，见[客户端安装](../platform/client-install.md)。

## 显式启用

在 Agent 项目目录执行对应命令。以下以 OpenCode 为例。只启用 Qoder CN CLI 时把 `opencode` 改成 `qoder`，同时启用用 `opencode,qoder`。修改过 `AGENT_INSIGHT_HOME` 时使用实际路径。

```sh
sh ~/.agent-insight/model-proxy.sh opencode
sh ~/.agent-insight/model-proxy.sh status
```

Windows PowerShell 5.1 或 7 使用以下命令。

```powershell
& "$env:USERPROFILE\.agent-insight\model-proxy.ps1" opencode
& "$env:USERPROFILE\.agent-insight\model-proxy.ps1" status
```

记录命令打印的配置和备份位置。网关监听本机回环地址，转发到原上游。Qoder 使用自定义配置目录时要传入同样的 `--config-dir`，重启机器后先重新启用网关再启动 Qoder。

## 排查“0 个模型地址”

启用命令的 stderr 会逐条列出被跳过的配置、字段路径和原因；stdout JSON 的 `unsupported[]` 保留同样信息。`0 个模型地址` 不一定是配置目录错误，常见原因：

- `missing_file`：传入的配置文件不存在；核对配置目录和实际文件名。
- `unsupported_provider`：协议无法从 `npm`（原生 `providers` 组为 `package`，可带 `aisdk:` 前缀）确认。当前识别 OpenAI chat/completions 方言的 `@ai-sdk/openai`、`@ai-sdk/openai-compatible`、`@ai-sdk/deepseek`、`@ai-sdk/xai`、`@ai-sdk/groq`、`@openrouter/ai-sdk-provider`、`@opencode/ai/providers/openai-compatible`、`@opencode/ai/providers/openai`，以及 Anthropic 的 `@ai-sdk/anthropic`、`@opencode/ai/providers/anthropic`。其它包不会猜测协议，会跳过。
- `missing_explicit_endpoint`：provider 没有显式 `baseURL`（OpenCode）或 `baseUrl`（Qoder）。
- `missing_environment_variable`：`{env:VAR}` 指向的环境变量为空或未设置。
- `invalid_upstream`：地址不是 http(s)，或带有用户名、密码、查询串、片段。
- `unknown_managed_endpoint`：地址指向网关自己的 `/managed/...` 路径，避免回环接管。

要让未识别的 OpenAI 方言 provider 接管，可改用 `@ai-sdk/openai-compatible`；无法确认方言时不猜测。修复配置后重新运行启用命令，确认 stderr 中模型地址数大于 0。

## 验证与恢复

1. 重新打开 Agent，运行一个模型任务。进入 Trace 详情的推理分析和对应模型 Span。
2. 对照网关生成的 `X-Request-Id` 和上游响应返回的请求 ID。它们用于关联同一次调用，值可以不同。每次实际重试都有自己的 ID。上游未返回 ID 时该项可能为空。无法定位到具体模型 Span 的请求只显示在整条 Trace 上。
3. 外部分析页面需要部署方设置 `AGENT_INSIGHT_INFERENCE_ANALYSIS_ORIGIN`。入口指向该地址的 `/model-performance?GlobalTrackNO=<ID>`。
4. 要恢复直连，先关闭 Agent。检查启用后新增的配置，再将提示中的 `latest.jsonc` 恢复到对应配置文件。`original.jsonc` 是首次备份。重启 Agent，确认目标为原始地址。备份可能含密钥，请留在本机。
