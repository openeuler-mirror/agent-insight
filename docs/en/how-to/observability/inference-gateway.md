# Correlate model requests with traces

[Documentation](../../../README.md) · [简体中文](../../../zh/how-to/observability/inference-gateway.md)

Installing an OpenCode or Qoder CN CLI collector prepares gateway components and leaves the model endpoint intact. Confirm that your original configuration works, then close the Agent before enabling local forwarding.

Installing the OpenCode collector with `--model-proxy enable` (or `&model-proxy=enable` appended to the installer URL on Windows) enables forwarding for global settings only. For project settings, run the manual command below in the project directory. See [client installation](../platform/client-install.md).

## Enable explicitly

Run the following in your Agent project. Substitute `qoder` for Qoder CN CLI or `opencode,qoder` for both. Use the actual installation path if you set `AGENT_INSIGHT_HOME`.

```sh
sh ~/.agent-insight/model-proxy.sh opencode
sh ~/.agent-insight/model-proxy.sh status
```

Windows PowerShell 5.1 or 7:

```powershell
& "$env:USERPROFILE\.agent-insight\model-proxy.ps1" opencode
& "$env:USERPROFILE\.agent-insight\model-proxy.ps1" status
```

Record the configuration and backup paths printed by the command. The gateway listens on loopback and forwards to the original provider. Use the matching `--config-dir` for a custom Qoder directory. After a reboot, enable forwarding before starting Qoder.

## Verify and restore

1. Restart the Agent, run a model request, then open inference analysis and the model span.
2. Compare the gateway’s `X-Request-Id` with the upstream response ID for that call. Their values may differ. Retries receive distinct IDs. Providers may omit an ID. Requests without reliable span attribution appear at trace level.
3. For external analysis, the operator sets `AGENT_INSIGHT_INFERENCE_ANALYSIS_ORIGIN`. The destination path is `/model-performance?GlobalTrackNO=<ID>`.
4. To restore direct access, close the Agent. Preserve any later edits, then restore the indicated `latest.jsonc` to the matching configuration file. `original.jsonc` holds the first backup. Restart and confirm the original endpoint. Keep backups private because they can contain keys.
