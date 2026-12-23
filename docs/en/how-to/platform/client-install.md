# Install a collector and device client

[简体中文](../../../zh/how-to/platform/client-install.md) · [Deployment](deploy.md)

[Framework checklist](../observability/collectors.md)

## Connect a device

1. Open the Web URL reachable from the actual Agent environment, normally port 4311. Sign in as the trace owner. Standard deployments prepare the installer artifacts. Keep any custom `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` in sync with the release.
2. Open **Configuration → Client Installation**. Select one or more Agents. LangChain / LangGraph, LlamaIndex and AutoGen each have a separate flow. Follow the displayed Python registration steps for those integrations.
3. Run the complete copied command as the Agent user. Keep the embedded credential private. The standard Linux/macOS command installs the collector and the resident client. It requires Node.js 20.3+ and uses `/usr/bin/flock` on Linux or `/usr/bin/lockf` on macOS. Windows users should follow the available PowerShell steps.
4. Check each installation result separately. Linux uses user systemd when available and a detached process otherwise. macOS uses a LaunchAgent. The installer waits for WebSocket readiness. A collector can still report if the resident process fails.
5. Restart the Agent and run a new task. Find the trace under **Trace Analysis**. Check device status and advertised capabilities under **Client Config**. Reinstall with the same platform, account, user and state directory to reuse the device.

![Select a collector, with the command hidden](../../../images/install.en.png)

## Paths and framework setup

**OpenCode major version**. Choose automatic detection, 1.x or 2.x on the installation page. For a host that bundles OpenCode, such as ucode, select its actual version. Restart the host and run a new task to verify collection.

With no framework selected, the terminal prompts you to choose one. See the 2.x selection in [light mode](../../../images/install-opencode-auto-en-light.png) or [dark mode](../../../images/install-opencode-auto-en-dark.png).

- On Linux or macOS, append `--opencode-major 1` or `--opencode-major 2` to the copied command. For Windows, username-based installation or direct downloads, append `&opencode-major=1` or `&opencode-major=2` to the installer URL. Terminal selection carries the choice forward only when OpenCode is selected.
- An explicit version takes priority. Automatic detection checks `OPENCODE_BIN`, `DEVICE_OPENCODE_BINARY`, each `opencode` on PATH and the device executable saved for the same platform, in that order. It skips failed or unparseable version probes and stops on a recognized but unsupported major version. If all probes fail, the installer keeps the managed version or installs 1.x on a new machine. Reinstall when switching major versions.
- After adding or removing a custom `ras-judge`, reinstall with the same configuration directory as the host and restart OpenCode. Use `opencode.json` or `opencode.jsonc` for v2, which ignores legacy `config.json` by default. The installer retires only an unchanged default judge it can verify. If it reports multiple definitions, check `agents/ras-judge.md` and the model, steps and permissions loaded by the host.
- OpenCode 2.x may load `~/.opencode` only for some projects. The installer keeps the global judge unless you explicitly select that directory or a file in it as a global source. If automatic version detection fails, the installer also keeps the existing managed judge. Confirm the host version, select it on the installation page and reinstall.
- If Node.js is missing from the host's PATH, set `AGENT_INSIGHT_NODE_BIN` to an absolute executable path such as `C:\ucode\runtime\node.exe` in the host environment or `~/.agent-insight/.env`. The host environment takes precedence. Renamed Node.js binaries and Bun are supported. The install command itself still requires Node.js. After restart, check `~/.agent-insight/logs/opencode_plugin.log`. The `uploaderRuntime.fallback` entry indicates automatic discovery was attempted. If you see `runtimeUnavailable=1`, check the path and permissions.

### Files and other frameworks

- `AGENT_INSIGHT_HOME` defaults to `~/.agent-insight`. It contains OpenCode uploader settings and the platform-specific `device-client/<origin hash>/` directory. Keep `identity.json` private. `service.json` contains absolute paths.
- OpenCode loads `plugins/opencode-collector.js` under `OPENCODE_CONFIG_DIR` or the default `~/.config/opencode`. The default respects `XDG_CONFIG_HOME`. For OpenCode or Qoder, [enable request correlation](../observability/inference-gateway.md) separately.
- JiuwenSwarm loads `extensions/agent-insight-observability` under `JIUWENSWARM_DATA_DIR` (default `~/.jiuwenswarm`). Restart AgentServer. The installer refreshes an existing enterprise copy under `application_plugins`.
  - In Enterprise, keep the existing HTTP instrumentation setting (`OPENJIUWEN_OTEL_GLOBAL_INSTRUMENT_ENABLE`). After upgrading the platform, reinstall the collector in the data directory used by AgentServer and restart AgentServer. Send two prompts in a new session. Look for one session in the Trace list and both turns and model calls in the detail view. Standalone HTTP requests are filtered out. HTTP calls within an execution can still appear as child spans.
  - The platform rebuilds historical summaries during upgrade. Previously separate Trace IDs stay separate. If an experiment times out waiting for a Trace, verify that the collector and experiment belong to the same account. Match the session and request IDs in the device receipt to a completed main Agent turn. An Agent name or HTTP call alone cannot confirm the match.
- Enable global Hooks and local automatic execution in Trae. Restart the configured Gateway for OpenClaw.

## Containers and persistent volumes

Install inside the environment running the Agent. For an existing JiuwenSwarm volume mounted at `/data/jiuwen`, export these variables before running the copied command.

```sh
export JIUWENSWARM_DATA_DIR=/data/jiuwen
export AGENT_INSIGHT_HOME=/data/jiuwen/agent-insight
```

Retain both directories, the UID, mount paths, working directory and runtime dependencies. Changing a variable does not move existing files. Recreating a Pod stops the resident process. For one registered platform run the following in its own supervised process, alongside AgentServer. Do not share one device identity between running replicas.

```sh
set -- "$AGENT_INSIGHT_HOME"/device-client/*/service.json
[ "$#" -eq 1 ] && [ -f "$1" ] || exit 1
exec node "$(dirname "$1")/device-client.cjs" "$1"
```

For multiple platforms select the matching configuration explicitly. Verify both a new trace and online status after restart.

## Controlled integrations

Username-based collector installation is disabled by default. Enabling `PLATFORM_USERNAME_INSTALL_ENABLED` in local account mode can expose a user's collection key to callers who know the username. Restrict network access. See [the operator guide](../../../zh/how-to/platform/client-install.md#3-用户名直连安装ucode) for the supported variants and restrictions.
