# Install a collector and device client

[简体中文](../../../zh/how-to/platform/client-install.md) · [Deployment](deploy.md)

[Framework checklist](../observability/collectors.md)

## 1. Prerequisites

- Use the Web URL reachable from the machine running the Agent (port 4311 by default). Do not copy a `localhost` address from an administrator machine.
- Standard deployments prepare the installer artifacts. With a custom `PLATFORM_INSTALL_ARTIFACT_DIRECTORY`, keep the manifest, collectors and client in that directory on the same release.
- The resident client needs Node.js 20.3 or later. Linux also needs `/usr/bin/flock`; macOS uses `/usr/bin/lockf`. Install as the user and environment that run the Agent.

<a id="connect-a-device"></a>

## 2. Connect a device

1. Sign in as the trace owner.
2. Open **Configuration → Client Installation** (`/accessconfig/install`). Select the operating system and one or more Agents. LangChain / LangGraph, LlamaIndex and AutoGen each have a separate flow. Follow the displayed Python registration steps for those integrations.
3. Run the complete copied command as the Agent user. Keep the embedded credential private. The standard Linux/macOS command installs the collector and the resident client. Do not substitute a personal reporting key for the installation key. Windows users should follow the available PowerShell steps.
4. Check the collector, resident service and RAS queue results separately. Linux uses user systemd when available and a detached process otherwise. macOS uses a LaunchAgent. The installer waits for WebSocket readiness. A collector can still report if the resident process fails.
5. Check the framework instructions below for restart requirements and run a task in a new session. Find the trace under **Trace Analysis**. Check device status and advertised capabilities under **Client Config**. Reinstall with the same platform, account, user and state directory to reuse the device.

**Device enrollment checks Harbor.** The installer checks Harbor and `harbor-atif2otel`. If Harbor is absent, it runs `uv tool install harbor --with harbor-atif2otel` once for the local user across platforms. The terminal shows the current step and reports elapsed time every 10 seconds. On Linux only, an online failure or missing tools trigger a download from the current platform. macOS supports reuse and online installation. Collector-only installs (`--key`) skip this step.

Look for `Harbor ready.` in the output. A Harbor warning allows collectors and the resident client to continue. Follow the [Harbor setup guide](harbor-benchmark.md) and rerun the command to repair the installation. Experiments only check the existing environment.

![Select a collector, with the command hidden](../../../images/install.en.png)

<a id="controlled-integrations"></a>

## 3. Username-based installation (ucode)

Disabled by default. **Anyone who can reach this endpoint can obtain an account's collector key with just the username.** Restrict access to a controlled intranet first. Confirm standalone account mode (`PLATFORM_LOCAL_ACCOUNT=1`), set `PLATFORM_USERNAME_INSTALL_ENABLED=true` in the deployment `.env` (the environment file specified by Compose for image deployments), then restart the API.

Enter the Web URL reachable from the Agent and a regular username such as `zhangsan`.

Linux / macOS:

```bash
read -rp 'Platform Web URL: ' platform_url
read -rp 'Username: ' username
curl -fsSG "${platform_url%/}/v1/platform/installers/standard?platform=linux&frameworks=opencode" --data-urlencode "username=$username" | bash
```

Windows PowerShell:

```powershell
$platformUrl = (Read-Host 'Platform Web URL').TrimEnd('/')
$username = [uri]::EscapeDataString((Read-Host 'Username'))
Invoke-RestMethod -Uri "$platformUrl/v1/platform/installers/standard?platform=windows&frameworks=opencode&username=$username" -OutFile "$env:TEMP\ai-setup.ps1"
powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\ai-setup.ps1"
```

- Only `standard` and `auto` are supported. The username is normalized (trimmed, lowercased) and created when missing. Such accounts have no password and need an administrator reset before Web sign-in.
- A disabled account returns 403, an administrator account 409, and non-standalone account mode 503. When `Authorization` is also present, the credential wins and the username is ignored.
- The script ends with `exit $LASTEXITCODE`. Do not run it through `| Invoke-Expression` in the same PowerShell session, or the window closes immediately. Use the `-File` child process shown above.

<a id="paths-and-framework-setup"></a>

## 4. Paths and framework setup

Both parameters apply only when OpenCode is selected and are ignored otherwise.

| Parameter | Linux / macOS | Windows and username-based |
| --- | --- | --- |
| OpenCode major version | Append `--opencode-major 1` or `--opencode-major 2` | Append `&opencode-major=1` or `&opencode-major=2` to the installer URL |
| Model gateway | Append `--model-proxy enable` | Append `&model-proxy=enable` to the installer URL |

Scripts downloaded from the page are generated with the options selected there, so no manual URL parameter is needed.

**OpenCode major version**. Choose automatic detection, 1.x or 2.x on the installation page. For a host that bundles OpenCode, such as ucode, select the version the host uses, then restart the host and run a new task.

If no framework is selected, choose one in the terminal. The version choice carries over when you select OpenCode. See the 2.x example in [light mode](../../../images/install-opencode-auto-en-light.png) or [dark mode](../../../images/install-opencode-auto-en-dark.png).

- An explicit version takes priority. Automatic detection checks `OPENCODE_BIN`, `DEVICE_OPENCODE_BINARY`, each `opencode` on PATH and the device executable saved for the same platform, in that order. It skips failed or unparseable version probes and stops on a recognized but unsupported major version. If detection fails, the installer keeps the managed plugin version or installs 1.x on a new machine. Reinstall when switching major versions.
- After adding or removing a custom `ras-judge`, reinstall with the same configuration directory as the host and restart OpenCode. Use `opencode.json` or `opencode.jsonc` for v2, which ignores legacy `config.json` by default. The installer retires only an unchanged default judge it can verify. If it reports multiple definitions, check `agents/ras-judge.md` and the model, steps and permissions loaded by the host.
- OpenCode 2.x may load `~/.opencode` only for some projects. The installer keeps the global judge unless you explicitly select that directory or a file in it as a global source. If automatic version detection fails, the installer also keeps the existing managed judge. Confirm the host version, select it on the installation page and reinstall.

**Model gateway**. Enable the gateway on the Client Installation page or with `--model-proxy enable`. This affects only the global configuration for the selected OpenCode version.

- Quit OpenCode completely before installing, otherwise the rewrite may be overwritten.
- When multiple global configurations define the same provider, the installer rewrites only the effective endpoint. It skips addresses that depend on environment variables and prints a warning.
- The installer lists each configuration file alongside its backup. The default backup directory is `~/.agent-insight/inference-proxy/backups/`. For a custom directory, use the paths in the installation output. Project endpoints stay unchanged. If only the project defines model endpoints, run the printed `model-proxy` command in the project directory instead of reinstalling.
- If activation fails, the installer prints a warning and keeps the collectors installed. Omitting the option preserves current endpoints, including existing gateway forwarding. To restore direct connections, restore the corresponding configuration backup as described in the [local gateway guide](../observability/inference-gateway.md).

### Files and other frameworks

- Keep `identity.json` private. `service.json` contains absolute paths.
- JiuwenSwarm: On first install or migration to collector 0.3.0, restart any running AgentServer and Workers once to load the extension. In both Personal and Enterprise, rerun the installation page’s `curl` command against the same data directory to change platforms, projects or keys without restarting. New sessions read the updated `capture.json`. Existing sessions and queued spans retain their original endpoint and key. Start a new session if the old key has been revoked. A missing or invalid file stops reporting for new sessions. Reinstall and test with a fresh session.
  - Run the installer in the Worker environment or on its mounted data volume. The installer also refreshes an existing enterprise copy under `application_plugins`. Updating an unrelated host directory leaves containers unchanged. Hot reload requires a loaded extension and Jiuwen SDK exporter hooks. An independent `agent_observability` exporter continues to use its own settings.
  - In Enterprise, keep the existing HTTP instrumentation setting (`OPENJIUWEN_OTEL_GLOBAL_INSTRUMENT_ENABLE`). Send two prompts in a new session. Look for one session in the Trace list and both turns and model calls in the detail view. Standalone HTTP requests are filtered out. HTTP calls within an execution can still appear as child spans.
  - The platform rebuilds historical summaries during upgrade. Previously separate Trace IDs stay separate. If an experiment times out waiting for a Trace, verify that the collector and experiment belong to the same account. Match the session and request IDs in the device receipt to a completed main Agent turn. An Agent name or HTTP call alone cannot confirm the match.

**Node.js path**. If the host PATH has no Node.js, set `AGENT_INSIGHT_NODE_BIN` to an absolute executable path such as `C:\ucode\runtime\node.exe` in the host environment or `~/.agent-insight/.env`. The host environment takes precedence and the install command itself still requires Node.js. Renamed Node.js binaries and Bun are supported. After restart, check `~/.agent-insight/logs/opencode_plugin.log`: `uploaderRuntime.fallback` means automatic discovery ran, and `runtimeUnavailable=1` means the path or permissions need fixing.

### Default locations

| Location | Content |
| --- | --- |
| `~/.agent-insight/` | Overridable with `AGENT_INSIGHT_HOME`. Holds the OpenCode `.env` and `opencode-uploader.cjs` |
| `~/.agent-insight/device-client/<origin hash>/` | `device-client.cjs`, `identity.json`, `service.json`, device state and RAS configuration |
| `~/.config/opencode/plugins/opencode-collector.js` | OpenCode plugin. Uses `OPENCODE_CONFIG_DIR`, otherwise `XDG_CONFIG_HOME` |
| `~/.jiuwenswarm/extensions/agent-insight-observability/` | JiuwenSwarm extension and `capture.json`. The data root comes from `JIUWENSWARM_DATA_DIR` and its `config/.env` is detected |
| `~/.config/systemd/user/`, `~/Library/LaunchAgents/` | Service entries, independent of the client data directory |

<a id="containers-and-persistent-volumes"></a>

## 5. Containers and persistent volumes

Install inside the container running JiuwenSwarm. For an existing data root at `/data/jiuwen`, export these variables in the same terminal before running the page command.

```sh
export JIUWENSWARM_DATA_DIR=/data/jiuwen
export AGENT_INSIGHT_HOME=/data/jiuwen/agent-insight
```

Persist both directories to retain collection settings and device identity. Changing a variable does not move files. Recreating a Pod stops the client. Keep the original mount paths, UID, Node.js and working directory. For one platform, restart the client in a separate supervised process alongside AgentServer:

```sh
set -- "$AGENT_INSIGHT_HOME"/device-client/*/service.json
[ "$#" -eq 1 ] && [ -f "$1" ] || exit 1
exec node "$(dirname "$1")/device-client.cjs" "$1"
```

Do not run it while another process uses the same identity, and do not use it to replace the AgentServer start command. Select the matching configuration explicitly for each platform, and never share one device identity between running Pod replicas. After a rebuild, verify one real trace and the online status.

Maintain the Enterprise Gateway settings for task execution separately.

### Share JiuwenSwarm Enterprise Workers across platforms

Keep the original platform as the default and route sessions for regular, Skill, Benchmark and reliability experiments to the platform that started them.

1. Verify a new session on the original platform. Pause new experiments, wait for running tasks to finish and [upgrade the shared tool bridge](harbor-benchmark.md). Regular datasets also require the relay client settings but do not use sandbox tool forwarding.
2. On a device with access to the Worker volume, set the variables below. Replace the example origin with the new platform's private endpoint (scheme, host and optional port), or omit it if Workers can reach the platform directly. Run the **new platform's** resident client command with JiuwenSwarm selected and the collector key from the same enrollment.

```sh
export JIUWENSWARM_DATA_DIR=/data/jiuwen
export AGENT_INSIGHT_JIUWEN_TRACE_ROUTING=1
export AGENT_INSIGHT_JIUWEN_WORKER_ORIGIN=https://worker-ingest.example.com
```

3. The installer preserves both copies of `capture.json` and the original discovery settings. It writes a separate destination file with mode 0600 under `insight-harbor-rail/` on the shared volume. Reinstalls retain the device's routing setting. Re-enroll with the same private endpoint after key rotation. Do not overwrite the shared collector with the new platform's default installation.
4. Verify that every AgentServer Worker loads collector 0.3.0 or later and supports SDK exporter hooks. `trace-routing-v1.ready` confirms only that one compatible collector has loaded. Disable the new platform's experiment devices before rolling back.
5. Run a normal session on the original platform and a regular experiment and a Skill A/B experiment on the new one. Match traces by session and request IDs and confirm independent scoring for A and B. If routing fails, check the relay version, shared directory, permissions and enrollment credentials. Historical traces stay on their original platform.

## 6. Verification and troubleshooting

- **OpenCode / Qoder** Restart the Agent and run one task in a new session. For request correlation, enable the [local gateway](../observability/inference-gateway.md) and compare request IDs in the inference analysis panel of the trace detail.
- **JiuwenSwarm** Follow the [restart and verification steps](#files-and-other-frameworks) for your installation.
- **Trae** Enable global Hooks and local automatic execution, then check multiple turns and tool spans in a new session.
- **OpenClaw** Check the configuration and plugin used by the Gateway and restart that same Gateway.
- **Python frameworks** Register the application code or environment variables from the page, restart the Python process and make one real call.

| Symptom | Cause | Action |
| --- | --- | --- |
| The page reports no published client artifacts | Artifacts are not built, or a custom directory lacks `manifest.json` | Build and mount the release artifacts, then restart the API |
| Username installation returns 503 `INSTALL_ACCOUNT_UNAVAILABLE` | Username installation is off, account mode is not standalone, or no capture key can be issued | Confirm the deployment suits it, then check `PLATFORM_USERNAME_INSTALL_ENABLED=true` and `PLATFORM_LOCAL_ACCOUNT=1` |
| Username installation returns 409 `INSTALL_ACCOUNT_FORBIDDEN` | An administrator account was used | Use a regular username |
| Username installation returns 403 `INSTALL_ACCOUNT_DISABLED` | The account is disabled | Enable the account first |
| Returns 400 `INSTALL_ACCOUNT_VARIANT_UNSUPPORTED` | An installer other than `standard`/`auto` was used | Use `standard` or `auto` |
| Returns 400 `INSTALLER_MODEL_PROXY_INVALID` | `model-proxy` has a value other than `enable` | Fix or drop the parameter |
| The gateway is not enabled after installation | OpenCode was not selected, or gateway components are unavailable | Reinstall with OpenCode selected, or run `model-proxy` in the OpenCode configuration directory |
| The plugin has no effect | The Agent was not restarted | Restart opencode; with the resident service run `opencode service restart` |
| The log reports `must default export an object with server()` | The plugin does not match the OpenCode version | Check the major version used at install and runtime, then reinstall the collector in that environment |
| No trace appears on the platform | Regular accounts only see their own traces, or reporting failed | Check with an administrator, then inspect `~/.agent-insight/.env` and the upload log |

## 7. Related documents

- Username installation design: [client one-click installation](../../../../design/platform/frontend-backend-separation/Agent-Insight前后端重构方案.md#客户端一键安装)
- Request correlation: [local gateway](../observability/inference-gateway.md)
- Deployment and ports: [deploy.md](deploy.md)
