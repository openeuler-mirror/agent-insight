# Qwen Code native OTLP

Build the Linux and macOS installer with `node deploy/collectors/build-qwencode.mjs <distribution directory>`. The platform supplies the project Trace URL and capture credential when it runs the installer. For a manual installation, download `configure.mjs` and `install.mjs` into the same directory. Set `AGENT_INSIGHT_OTLP_TRACES_URL` to the full project Trace URL and `AGENT_INSIGHT_CAPTURE_TOKEN` to the reporting credential, then run `node install.mjs`.

The installer writes native HTTP OTLP Trace and Log settings to `~/.qwen/.env`. The Bearer credential applies to those two signals. Unrelated environment settings and user hooks are preserved. Restart Qwen Code after installation. Qwen Code handles batching and retries in its native exporter. The previous Agent Insight Hook queue is left on disk for its original deployment and credential.
