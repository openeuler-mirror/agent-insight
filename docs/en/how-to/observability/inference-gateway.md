---
title: "Explicit inference gateway setup"
description: "Opt OpenCode and Qoder CN CLI into local forwarding and inference analysis."
---

# Explicit inference gateway setup

## Windows PowerShell entry

Standard output and standard error stream concurrently as bytes. The entry waits for both streams before exiting, preserving UTF-8 content and the underlying command's exit code.

Windows PowerShell 5.1 and PowerShell 7 require Node.js 20+. Both normal and auto installation prepare forwarding components when OpenCode or Qoder is selected. Installation verifies component lengths, SHA-256 hashes and JavaScript/PowerShell syntax, runs preparation in an isolated staging directory, publishes the release, then switches `inference-runtime.json`. It never changes model URLs or restarts an existing gateway. Failure warns, preserves the old runtime and allows collector installation to continue. Old release directories are retained.

Close the Agent, enter its project directory, and explicitly configure forwarding:

```powershell
& "$env:USERPROFILE\.agent-insight\model-proxy.ps1" opencode
& "$env:USERPROFILE\.agent-insight\model-proxy.ps1" qoder --config-dir 'D:\Agent Config'
& "$env:USERPROFILE\.agent-insight\model-proxy.ps1" 'opencode,qoder'
& "$env:USERPROFILE\.agent-insight\model-proxy.ps1" status
```

Use the script in your configured `AGENT_INSIGHT_HOME` when customized. The entry resolves that environment variable first, otherwise its own directory, and preserves the project working directory. It supports Chinese characters, spaces and PowerShell argument arrays. `status` does not rewrite configuration. Argument errors return 2, entry errors return 1 and underlying command exit codes are preserved. The manifest selects the release and Node executable; an invalid manifest fails explicitly. Legacy installations without a manifest retain the fixed Unix runtime path and Node fallback. Background gateway startup creates no visible console window.

## Unix entry and shared behavior

Unix and Windows collector installers stage optional components without changing model URLs.

Gateway components are optional. Download or preparation failures warn and allow collector installation to continue; downloads have connection and total time limits. Existing collection remains usable. Rerun setup when the platform connection is available before explicitly enabling forwarding.

On the Agent machine, install from the client installation page, close the Agent, enter its project directory and run:

```sh
sh ~/.agent-insight/model-proxy.sh opencode
# Or: qoder / opencode,qoder
```

Requires curl, sh and Node.js 20+. Use your configured `AGENT_INSIGHT_HOME` if customized. The command backs up config, registers original upstreams, starts a loopback-only daemon and rewrites supported URLs. It prints backup paths and unsupported fields. Backups may contain credentials: protect them. `original.jsonc` stays immutable; `latest.jsonc` preserves later edits with original upstream URLs restored.

OpenCode 1.x supports `provider.*.options.baseURL`; 2.x supports `providers.*.settings.baseURL`. OpenAI compatible, Responses and Anthropic Messages HTTP are supported. Providers without explicit URLs, remote or inline-only config, and explicit non-HTTP transports such as WebSocket are not enrolled. Qoder CN CLI uses `providers.*.baseUrl`; pass its matching config flags, for example `--config-dir /path/to/config`. Desktop/JetBrains collection remains supported, but model takeover and response identity are unverified; their stores and executables are not rewritten.

Restart the Agent. Model switching under an enrolled provider keeps the same route. Rerun this command for new providers, changed upstreams or new project config. Already managed URLs are recognized; there is no automatic background enrollment. OpenCode hooks restart the daemon for known routes. After reboot or manually stopping the daemon, Qoder CN CLI users must rerun the explicit command before use.

To disable forwarding, close the Agent, manually restore each printed `latest.jsonc`, review later edits, then restart. There is no automatic uninstall/rollback; existing Trace data remains.

Set `AGENT_INSIGHT_INFERENCE_ANALYSIS_ORIGIN=http://192.0.2.20:8080` in the platform/container environment and restart the platform; no rebuild is needed. Use scheme, host and port only. Trace and LLM details offer inference analysis. Each link uses one `/model-performance?GlobalTrackNO=<UUID>`; retries are listed separately. IDs remain visible if the origin is unset.

The gateway also reads `X-Request-Id` from model response headers (case-insensitive) and stores it separately as the **service request ID**; it never replaces the gateway call ID generated per attempt. LLM detail shows a single service ID directly with copy support, points to inference analysis when multiple IDs exist, and the dialog offers a lookup link for the service ID. That link uses the same `AGENT_INSIGHT_INFERENCE_ANALYSIS_ORIGIN` and `/model-performance?GlobalTrackNO=<service ID>` format with URL encoding. No link is rendered when the service omits the header, headers are unavailable or values conflict; the UI says "not provided".

Streaming calls record the ID as soon as headers arrive. If the call later fails with 4xx/5xx, times out or is cancelled, the real service ID is retained whenever headers were received. OpenCode 1.x/2.x and Qoder CN CLI support this through the local gateway; OpenCode direct connect records it only when the SDK/fetch exposes headers and ownership is provable; Qoder Desktop/JetBrains and OTLP/log-based collectors are not supported. See [supported paths](../../reference/observability/inference-correlation.md#supported-paths).

Unknown or conflicting ownership stays Trace-only. Qoder failures or duplicate/missing response IDs cannot be assigned to a specific LLM, and unowned model service response IDs stay in Trace-only unassigned calls. Historical data without gateway IDs receives no fabricated IDs. See the [contract](../../reference/observability/inference-correlation.md) and [canonical Chinese guide](../../../zh/how-to/observability/inference-gateway.md).
