# Develop and release a collector

[Documentation](../../../README.md) · [简体中文](../../../zh/how-to/observability/develop-collector.md)

For installation see the [framework checklist](collectors.md). A collector needs source conversion, installable assets, platform parsing and a user-facing installation choice. Follow JiuwenSwarm as an example.

## Where each change belongs

1. Place collection logic in the [runtime extension](../../../../extensions/observation/agent-runtimes/jiuwen/). Start with a redacted fixture identifying session, request, parent and child Agents, model calls, tools and completion. Preserve source timing and delegation. Map to [OTLP fields](../../reference/otlp-attributes.md) and reuse ingestion endpoints.
2. Decode source-specific semantics in an observation adapter such as the [Jiuwen mapper](../../../../packages/core/observation/adapters/jiuwen-otlp.ts). Distinguish iterations by one Agent from delegation to another. When filtering health checks, preserve valid Traces in mixed batches.
3. Prepare assets using the [framework build](../../../../deploy/collectors/build-jiuwen.mjs), register with [registerCollector](../../../../deploy/collectors/register-collector.mjs) and add the step to the [release build](../../../../deploy/collectors/build-client-install.mjs). `unix` covers Linux and macOS by default. Declare platform exceptions explicitly and supply Windows scripts separately.
4. Align framework names, OS choices and selection behavior across the [install contract](../../../../apps/server/rest-interfaces/foundation/device-management/client-install.openapi.json), [personal command assembly](../../../../packages/core/foundation/device-management/adapters/personal-installers.ts) and [Web client](../../../../apps/web/src/lib/api/modules/foundation/device-management/client-install.ts). The current `extensions/observation/agent-runtimes/registry.json` is empty. Use release artifacts to verify availability.

## Check the release

Run at the repository root with build prerequisites. The destination must be absent or empty. This checks scripts and assets referenced by the manifest without installing anything in the user profile.

```sh
set -eu
release=$(mktemp -d)
node deploy/collectors/build-client-install.mjs "$release"
node - "$release" <<'JS'
const fs = require('node:fs');
const path = require('node:path');
const root = process.argv[2];
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
for (const item of [...manifest.installers, ...manifest.assets]) {
  const file = path.join(root, item.path);
  if (!fs.statSync(file).isFile() || !fs.statSync(file).size) throw Error(item.path);
}
for (const row of manifest.installers) {
  console.log(row.variant, row.frameworks.join(','), row.platform, row.path);
}
console.log(manifest.installers.length, manifest.assets.length);
JS
```

| Standard installer in the default build | Systems |
| --- | --- |
| Codex, JiuwenSwarm, Qoder | Linux, macOS, Windows |
| CodeAgent, DeepSeek Harness, Hermes, MCTS, OpenClaw, Pi Agent, Qwen Code, QwenPaw, Trae, xiaoO | Linux, macOS |
| AcTrail | Linux |
| WorkBuddy | Windows |

The table covers only standard `manifest.installers` entries. The server assembles OpenCode from collector and uploader assets. Claude Code and Dify have separate logic. Inspect `assets` for LlamaIndex and AutoGen. LangChain / LangGraph requires application configuration. `ras-client` is a separate variant. Check native OS support, version compatibility and task dispatch independently.

## Acceptance checklist

```sh
node --import tsx --test test/UT/core/observation/collector-integration-mock.test.ts test/UT/core/observation/otlp-wire.test.ts test/UT/apps/server/observation/observation-otlp-http.test.ts test/UT/apps/web/foundation/client-install.test.ts
```

- **Source**. Extend existing tests with redacted raw logs or Hook events. Verify identity, parents, durations, input, output, usage, errors and missing fields. Prebuilt Spans alone skip source conversion.
- **Delivery**. Simulate interruptions, offline backlog, retries and reordered arrivals. Restart within one session and check continuity, deduplication and isolation of new sessions.
- **Installation**. Serve the new artifacts and copy the command from the page. Run as the actual Agent user. Reinstall and check single plugin activation and device reuse. Fail one selection and verify the others still work.
- **Display**. Send two requests separated by a noticeable pause. Exercise a tool and a child Agent. After indexing, compare list, detail, duration filters and usage with the source. Include a failure. Record versions, OS and Trace IDs. Keep real-device checks open when only builds or unit tests have run.
