# Framework integration checklist

[Documentation](../../../README.md) · [简体中文](../../../zh/how-to/observability/collectors.md)

[Collector development and packaging](develop-collector.md)

Follow [Client Installation](../platform/client-install.md) first. The standard build includes the scripts described below. A deployment can publish a subset. Follow Linux steps inside WSL. Windows collector availability does not imply device execution support.

| Selection | What to verify |
| --- | --- |
| OpenCode | Install as the CLI user. Restart an existing service and send two prompts in one session. Find both inputs and related tools in one trace |
| JiuwenSwarm personal and enterprise | Linux, macOS and Windows installers are available. Once the new extension is loaded, rerun the installer to change the endpoint and key for new sessions without restarting. Use a [stable ID](../../reference/README.md) for enterprise catalog matching |
| Claude Code, CodeAgent, DeepSeek Harness | Check OTLP Logs for session events. Reopen the shell after CodeAgent wrapper installation on Linux/macOS. Check Claude context separately |
| OpenClaw, Hermes | Verify plugins under the actual service user and restart the correct process |
| xiaoO, Qwen Code, QwenPaw | Check hooks or plugins in the Agent environment on Linux/macOS. QwenPaw setup needs Python 3.11+. Run a new tool call |
| Qoder CN, Codex | Linux, macOS and Windows scripts are available. Sign in to the Agent and run a task. Enable [Qoder request correlation](inference-gateway.md) separately |
| Trae IDE | Verify global Hooks, local execution permissions and VSIX loading. Use a fresh session with tools and delegation |
| WorkBuddy | On Windows check the scheduled task user and session directory. The macOS export utility is a separate workflow |
| Pi Agent, AcTrail | Pi on Linux/macOS needs Node.js 22.19+ and Pi CLI 0.82.1+. For AcTrail on Linux/WSL check `actraild` and `otel-http` |
| MCTS (xGovernor) | Provide the absolute repository path on the MCTS host. Start with `agent-insight-mcts-run` and inspect traces and collaboration. Use WSL on Windows |
| Dify | Run in the deployment directory. Verify endpoint access from both `api` and `worker`. Avoid container-local loopback for a remote server. Use WSL on Windows |
| LangChain / LangGraph | Copy the environment and exporter setup. Pass `config` to `invoke` or `ainvoke`. Set `AGENT_INSIGHT_LANGCHAIN_FRAMEWORK=langgraph` for LangGraph |
| LlamaIndex | Install under the application interpreter and register at startup. Wait for streaming completion before checking tokens |
| AutoGen | Select AutoGen alone, check the SDK package, install in the application environment, register and run a multi-Agent task |

## Validate a new integration

Review the [build entry point](../../../../deploy/collectors/build-client-install.mjs) and the release manifest (`manifest.json`). Keep conversion in the framework extension. Extend existing tests with sanitized multi-turn, model, tool, delegation, retry and failure samples. Verify IDs, hierarchy, timing, tokens and platform parsing. Then execute the real install command and check plugin loading, permissions and network connectivity.
