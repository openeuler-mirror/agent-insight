# Install a collector and device client

[简体中文](../../../zh/how-to/platform/client-install.md) · [Deployment](deploy.md)

[Framework checklist](../observability/collectors.md)

## 1. Prerequisites

- Use the Web URL reachable from the machine running the Agent (port 4311 by default). Do not copy a `localhost` address from an administrator machine.
- Standard deployments prepare the installer artifacts. With a custom `PLATFORM_INSTALL_ARTIFACT_DIRECTORY`, keep the manifest, collectors and client in that directory on the same release.
- The resident client needs Node.js 20.3 or later. Linux also needs `/usr/bin/flock`; macOS uses `/usr/bin/lockf`. Install as the user and environment that run the Agent.

## 2. Install from the Web page

1. Sign in and open **Configuration → Client Installation** (`/accessconfig/install`), then select frameworks and the operating system. LangChain / LangGraph, LlamaIndex and AutoGen are selected alone; click again to collapse them.
2. Copy the generated command and run it. The command embeds credentials: keep it private and do not replace its parameters.
3. Check the output: collectors, the resident service and the RAS queue report separately. Linux prefers the user systemd manager and falls back to a background process; macOS uses a LaunchAgent. An installed collector still reports when the resident process fails to start.
4. Restart the Agent, run one task in a new session, and verify input and output under **Trace Analysis**. To dispatch tasks, check device and framework capabilities under **Client Config**.
5. Upgrade with the same platform, account, user and data directory, then confirm the device ID is unchanged. Changing environment variables does not move installed files.

![Select a framework, with the command hidden](../../../images/install.png)

## 3. Username-based installation (ucode)

Disabled by default. For a controlled intranet on a deployment using standalone accounts, set `PLATFORM_USERNAME_INSTALL_ENABLED=true` in the deployment `.env` and restart the API. Once enabled, any caller that can reach this endpoint can obtain the account's collector key with only the username.

Linux / macOS:

```bash
curl -fsS "<platform URL>/v1/platform/installers/standard?platform=linux&frameworks=opencode&username=zhangsan" | bash
```

Windows PowerShell:

```powershell
Invoke-RestMethod -Uri "http://127.0.0.1:4311/v1/platform/installers/standard?platform=windows&frameworks=opencode&username=ZhangSan" -OutFile "$env:TEMP\ai-setup.ps1"
powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\ai-setup.ps1"
```

- Only `standard` and `auto` are supported. The username is normalized (trimmed, lowercased) and created when missing. Such accounts have no password and need an administrator reset before Web sign-in.
- A disabled account returns 403, an administrator account 409, and non-standalone account mode 503. When `Authorization` is also present, the credential wins and the username is ignored.
- The script ends with `exit $LASTEXITCODE`. Do not run it through `| Invoke-Expression` in the same PowerShell session, or the window closes immediately. Use the `-File` child process shown above.

## 4. Installation parameters

Both parameters apply only when OpenCode is selected and are ignored otherwise.

| Parameter | Linux / macOS | Windows and username-based |
| --- | --- | --- |
| OpenCode major version | Append `--opencode-major 1` or `--opencode-major 2` | Append `&opencode-major=1` or `&opencode-major=2` to the installer URL |
| Model gateway | Append `--model-proxy enable` | Append `&model-proxy=enable` to the installer URL |

Scripts downloaded from the page are generated with the options selected there, so no manual URL parameter is needed.

**OpenCode major version**. Choose automatic detection, 1.x or 2.x on the installation page. For a host that bundles OpenCode, such as ucode, select the version the host uses, then restart the host and run a new task.

- An explicit version wins. Automatic detection reads `--version` from `OPENCODE_BIN`, `DEVICE_OPENCODE_BINARY` and then `opencode` on PATH. Device reinstalls reuse the executable saved for that platform. If detection fails, the installer keeps the managed plugin version or installs 1.x on a new machine. Reinstall when switching major versions.
- After adding or removing a custom `ras-judge`, reinstall with the same configuration directory as the host and restart OpenCode. Use `opencode.json` or `opencode.jsonc` for v2, which ignores legacy `config.json` by default. The installer retires only an unchanged default judge it can verify. If it reports multiple definitions, check `agents/ras-judge.md` and the model, steps and permissions loaded by the host.
- OpenCode 2.x may load `~/.opencode` only for some projects. The installer keeps the global judge unless you explicitly select that directory or a file in it as a global source. If automatic version detection fails, the installer also keeps the existing managed judge. Confirm the host version, select it on the installation page and reinstall.

**Model gateway**. Enabling the gateway during installation with `--model-proxy enable` only affects the global configuration for the installed OpenCode version.

- Quit OpenCode completely before installing, otherwise the rewrite may be overwritten.
- The installer backs up original endpoints to `~/.agent-insight/inference-proxy/backups/`, rewrites the global OpenCode endpoint to the local gateway and starts it. Project endpoints stay unchanged. If only the project defines model endpoints, run the printed `model-proxy` command in the project directory instead of reinstalling.
- If activation fails, the installer prints a warning and keeps the collectors installed. Omitting the option preserves current endpoints, including existing gateway forwarding. To restore direct connections, restore the corresponding configuration backup as described in the [local gateway guide](../observability/inference-gateway.md).

**Node.js path**. If the host PATH has no Node.js, set `AGENT_INSIGHT_NODE_BIN` to an absolute executable path such as `C:\ucode\runtime\node.exe` in the host environment or `~/.agent-insight/.env`. The host environment takes precedence and the install command itself still requires Node.js. Renamed Node.js binaries and Bun are supported. After restart, check `~/.agent-insight/logs/opencode_plugin.log`: `uploaderRuntime.fallback` means automatic discovery ran, and `runtimeUnavailable=1` means the path or permissions need fixing.

### Default locations

| Location | Content |
| --- | --- |
| `~/.agent-insight/` | Overridable with `AGENT_INSIGHT_HOME`. Holds the OpenCode `.env` and `opencode-uploader.cjs` |
| `~/.agent-insight/device-client/<origin hash>/` | `device-client.cjs`, `identity.json`, `service.json`, device state and RAS configuration |
| `~/.config/opencode/plugins/opencode-collector.js` | OpenCode plugin. Uses `OPENCODE_CONFIG_DIR`, otherwise `XDG_CONFIG_HOME` |
| `~/.jiuwenswarm/extensions/agent-insight-observability/` | JiuwenSwarm extension and `capture.json`. The data root comes from `JIUWENSWARM_DATA_DIR` and its `config/.env` is detected |
| `~/.config/systemd/user/`, `~/Library/LaunchAgents/` | Service entries, independent of the client data directory |

## 5. Containers and persistent volumes

Install inside the container running JiuwenSwarm. For an existing data root at `/data/jiuwen`, export these variables in the same terminal before running the page command.

```sh
export JIUWENSWARM_DATA_DIR=/data/jiuwen
export AGENT_INSIGHT_HOME=/data/jiuwen/agent-insight
```

Keep the original mount paths, runtime UID, Node.js and working directory, and restore the client process during startup. Example for a single platform:

```sh
set -- "$AGENT_INSIGHT_HOME"/device-client/*/service.json
[ "$#" -eq 1 ] && [ -f "$1" ] || exit 1
exec node "$(dirname "$1")/device-client.cjs" "$1"
```

Do not run it while another process uses the same identity, and do not use it to replace the AgentServer start command. Select the matching configuration explicitly for each platform, and never share one device identity between running Pod replicas. After a rebuild, verify one real trace and the online status.

## 6. Verification and troubleshooting

- **OpenCode / Qoder** Restart the Agent and run one task in a new session. For request correlation, enable the [local gateway](../observability/inference-gateway.md) and compare request IDs in the inference analysis panel of the trace detail.
- **JiuwenSwarm** Restart AgentServer and check the loaded extension directory. Send two prompts in a new session: the list should show one session, and the detail both turns and model calls. Upgrades rebuild historical summaries and never merge previously separate trace IDs. If an experiment times out waiting for a trace, verify that the collector and the experiment share an account, then match the session and request IDs in the receipt to a completed main Agent turn.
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
