# Agent platform integration

[Documentation](../../README.md) · [简体中文](../../zh/develop-guide/develop-agent-platform.md)

An Agent platform is an execution environment such as OpenCode or DeepSeek Harness. Decide which capability you want to integrate first, then implement it through the matching entry point. The example below uses a fictional `example-harness` to convert de-identified run records into standard OTLP Traces.

| Capability | Current implementation to refer to | Done when |
| --- | --- | --- |
| Observability collection | OpenCode's collection events and OTLP Trace. DeepSeek Harness's native logs and server-side conversion | After installation, collection is complete, and sessions stay consistent across duplicate reports and restarts |
| Device-side evaluation | `apps/client/src/capabilities/execution/native-opencode-evaluation.ts` and the matching device protocol | Agents and models on the device can be discovered. Dispatching tasks, cancelling them and returning results can all be verified |
| Built-in platform execution | `packages/core/foundation/agent-runtime/interfaces/agent-runtime.ts` and the OpenCode implementation | The platform's own callers, such as diagnosis and optimization, obtain the new runtime's capabilities through `AgentRuntime` |
| Specialized capabilities | The execution and capability entry points of Harbor and RAS | The declared capabilities and versions are verified on their own before they are opened to users |

New framework directories must pass a review before they are added. The sections below cover observability collection first and device execution second.

## Before you start

The example runs from the repository root and needs Bash and Node.js 22.13+. Run `npm ci` first to install dependencies from the lock file. Use a separate development environment. Starting the platform for the first time also requires a reachable ClickHouse, Python 3.11+ and pip. If you already have a test platform, you can deploy the API, Web app and client built from the same commit directly. For directory and dependency conventions, see `AGENTS.md`, [Develop and review modules in the frontend/backend refactor](../how-to/platform/refactor-module-boundaries.md) and [Extend a Web page](../how-to/platform/extend-web.md).

## 1. Design the data contract

Prepare several sets of de-identified source events. Include at least these six cases: a normal answer, a failure, a tool call, a sub-agent call, multiple turns in one session, and re-reporting after a disconnection. Record where the source session ID, the request ID, the root execution and the parent-child relationships come from, and confirm the scope in which each of these identifiers is unique. Use the original execution timestamps for time fields, and keep the time an event happened, the time it was collected and the time it was reported clearly distinct.

- Put runtime collection and source format mapping in `extensions/observation/agent-runtimes/<framework>/`. Put local read-back and manual export commands in `apps/client/cli/`.
- If the framework can produce ordinary OTLP Traces, reuse the standard parsing in `packages/core/observation/application/trace-input.ts` first. For private OTLP Logs, refer to `adapters/framework-otlp-logs.ts` and `application/deepseek-log-trace.ts`, and connect them to the Logs intake and projection pipeline.
- Set `service.name` and `agent_insight.framework` on the Resource. Spans keep `gen_ai.agent.id`, `gen_ai.agent.name`, `gen_ai.conversation.id`, the input, the output and the status. When several requests are linked, use `agent_insight.session_turn` only for the correct top-level request. For the detailed mapping, see [OTLP fields and multi-turn Traces](../reference/otlp-attributes.md).

## 2. Example: generate a Trace from one run record

Create `otlp.ts` with the following content in the example framework directory, which has passed review. The source records in the example are already de-identified. `sourceId` stands for one installation or collection instance and stays the same within the same source. Time fields are nanosecond-precision strings.

```ts
import { createHash } from 'node:crypto';

type Run = {
  sourceId: string; sessionId: string; requestId: string; agentId: string;
  startNs: string; endNs: string; input: string; output: string; failed?: boolean;
};

const framework = 'example-harness';
const attr = (key: string, stringValue: string) => ({ key, value: { stringValue } });
function identity(parts: readonly string[], width: number) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, width);
}

export function toOtlp(run: Run) {
  if (!run || typeof run.input !== 'string' || typeof run.output !== 'string' ||
      typeof run.startNs !== 'string' || typeof run.endNs !== 'string' ||
      (run.failed !== undefined && typeof run.failed !== 'boolean') ||
      ![run.sourceId, run.sessionId, run.requestId, run.agentId].every(value => typeof value === 'string' && value.trim()) ||
      !/^\d{1,20}$/.test(run.startNs) || !/^\d{1,20}$/.test(run.endNs) ||
      BigInt(run.startNs) < 1n || BigInt(run.endNs) > 18446744073709551615n ||
      BigInt(run.endNs) < BigInt(run.startNs)) throw new Error('Invalid example harness run');
  const scope = [framework, run.sourceId, run.sessionId];
  return { resourceSpans: [{
    resource: { attributes: [attr('service.name', framework), attr('agent_insight.framework', framework)] },
    scopeSpans: [{ scope: { name: framework }, spans: [{
      traceId: identity(scope, 32),
      spanId: identity([...scope, run.requestId], 16),
      name: 'agent.run', startTimeUnixNano: run.startNs, endTimeUnixNano: run.endNs,
      ...(run.failed && { status: { code: 2 } }),
      attributes: [
        attr('gen_ai.agent.id', run.agentId), attr('gen_ai.agent.name', run.agentId),
        attr('gen_ai.conversation.id', run.sessionId), attr('input', run.input), attr('output', run.output),
        { key: 'agent_insight.session_turn', value: { boolValue: true } },
      ],
    }] }],
  }] };
}
```

When connecting a real framework, read and validate source events from the runtime environment or a Hook first, then map them to structures like these. A child Span's ID is derived from the source tool call or model call ID, and `parentSpanId` points to the actual parent call. When the same event is reported again after a retry, keep its original ID and content. For incremental events of the same request, rely on source-side deduplication and completion boundaries, so that one batch does not contain inconsistent copies with the same ID. Also check that Unicode text, token counts and nanosecond values do not lose precision when they are read.

## 3. Package, report and configure

1. Refer to `deploy/collectors/build-deepseek-harness.mjs`, `register-collector.mjs` and `build-client-install.mjs` to publish the framework assets: register the installation script, the file resources and the supported systems in the installer manifest `manifest.json`, then use the manifest to confirm that the framework is actually included in the installer package. [Publish executable Linux and macOS installers](#32-publish-executable-linux-and-macos-installers) shows the concrete steps. `extensions/observation/agent-runtimes/registry.json` is currently empty.
2. Check the new framework's declarations in these three places: the installation API `apps/server/rest-interfaces/foundation/device-management/client-install.openapi.json`, `packages/core/foundation/device-management/adapters/personal-installers.ts` and `apps/web/src/lib/api/modules/foundation/device-management/client-install.ts`. Register new page names, error messages and help text in both the Chinese and the English dictionary. Check the Windows and Unix artifacts separately.
3. Get the collection address and your personal collection key from the platform's installation page (`/accessconfig/install`). Upload Traces with `POST /v1/projects/default/observation/otlp/v1/traces`; Logs use the matching `/logs` suffix. Send the `Authorization: Bearer <collection key>` header, and set `Content-Type` to match the encoding you actually use. Follow the offline buffering and retry approach of the existing uploaders, and never write access credentials into user logs or packaged artifacts.
4. After building the new installation assets, set `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` to the output directory and publish it with the existing source or image startup procedure. The installer should be safe to run repeatedly and should recognize the rendered assets, the version and the running user.

### 3.1 Connect the converter to one real report

Add `report.ts` in the same directory as `otlp.ts`. The example relies on this convention: at the end of each turn, the framework starts a child process, writes one de-identified Run JSON to its standard input and then closes the input stream. The caller controls the input size; the example suits small records only. A retry of the same content uses the same idempotency key. Private deployments use HTTPS; the local example allows HTTP to the loopback address only.

```ts
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { toOtlp } from './otlp';

async function main() {
  const endpoint = new URL(process.env.AGENT_INSIGHT_OTLP_TRACES_URL || '');
  const key = process.env.AGENT_INSIGHT_CAPTURE_TOKEN;
  if (!key || !(endpoint.protocol === 'https:' ||
    (endpoint.protocol === 'http:' && endpoint.hostname === '127.0.0.1'))) throw Error('config');
  const packet = toOtlp(JSON.parse(readFileSync(0, 'utf8')));
  const body = JSON.stringify(packet);
  const span = packet.resourceSpans[0].scopeSpans[0].spans[0];
  const result = await fetch(endpoint, {
    method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json',
      'Idempotency-Key': createHash('sha256').update(body).digest('hex') },
  });
  if (result.status !== 200) throw Error('HTTP ' + result.status);
  console.log('accepted', span.traceId, span.spanId);
}
main().catch(error => {
  console.error(/^HTTP \d+$/.test(error.message) ? error.message : '检查输入、采集配置及连接');
  process.exitCode = 1;
});
```

### 3.2 Publish executable Linux and macOS installers

Save the following code as `deploy/collectors/build-example-harness.mjs`. Run it from the repository root, and create the output directory before you run it. It uses the same esbuild as the current OpenCode build. The script only deploys the reporting program; the framework side still needs to bind the Hook that fires when a task completes.

```js
import { buildSync } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerCollector } from './register-collector.mjs';

const out = process.argv[2];
const path = join(out, 'manifest.json');
let manifest;
try { manifest = JSON.parse(readFileSync(path,'utf8')); }
catch (e) {
  if (e.code !== 'ENOENT') throw e;
  manifest = { version:1, installers:[], assets:[] };
}
if (manifest.version !== 1 || !Array.isArray(manifest.installers) ||
    !Array.isArray(manifest.assets)) throw Error('Invalid manifest');
const bundle = buildSync({
  entryPoints:['extensions/observation/agent-runtimes/example-harness/report.ts'],
  bundle:true, platform:'node', format:'cjs', target:'node22', write:false,
}).outputFiles[0].contents;
const name = 'agent-insight-example-harness-setup.sh';
const script = [
  '#!/usr/bin/env bash', 'set -eu', 'umask 077',
  'root="${AGENT_INSIGHT_HOME:-$HOME/.agent-insight}/example-harness"',
  'mkdir -p "$root"',
  'node - "$root" <<\'INSTALL_JS\'',
  "const fs=require('node:fs'), p=require('node:path').join(process.argv[2],'report.cjs');",
  "const tmp=p+'.'+process.pid;",
  "fs.writeFileSync(tmp,Buffer.from('"+Buffer.from(bundle).toString('base64')+"','base64'),{flag:'wx',mode:0o600});",
  'fs.renameSync(tmp,p);', 'INSTALL_JS', ''
].join('\n');
writeFileSync(join(out,name), script, {mode:0o755});
registerCollector(manifest,'example-harness',{unix:name});
writeFileSync(path,JSON.stringify(manifest,null,2)+'\n');
```

- Add `'example-harness'` to `collectors` in `deploy/collectors/build-client-install.mjs`. Add the same value to `installerFrameworks` in `packages/core/foundation/device-management/client-install-input.ts`. This example selects the framework through the `frameworks` option of the `standard` installer, so no dedicated variant (a kind of installer; see the Glossary) or separate asset download key is needed. The frameworks field of the current installation OpenAPI is validated by format only, and the example name `example-harness` already satisfies the format. Therefore, if you use only the standard entry point, do not add it to the dedicated variant enumeration. The standard installation path is handled by `personal-installers.ts`, which reads the published manifest.
- In the Web app's `client-install.ts`, add `'example-harness': 'Example Harness'` to `supportedFrameworks` and `'example-harness': ['traces']` to `collectorFrameworks`. Check the framework options and the target addresses. Publish only the systems you declare as supported; when Windows is not delivered, the check page does not recommend the corresponding command.
- First, in a temporary user directory, validate the installer manifests and the installation for both platforms, Linux and macOS. The `AGENT_INSIGHT_HOME` set in this terminal is used only for the smoke test below; open a new terminal for a real installation. The following command prints nothing when it succeeds.

```bash
release=$(mktemp -d)
node deploy/collectors/build-example-harness.mjs "$release"
export AGENT_INSIGHT_HOME="$(mktemp -d)"
node --import tsx --input-type=commonjs - "$release" <<'JS'
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { parseInstallerSelection } = require('./packages/core/foundation/device-management/client-install-input.ts');
const root = process.argv[2];
const { installers } = JSON.parse(fs.readFileSync(path.join(root,'manifest.json'),'utf8'));
for (const platform of ['linux','macos']) {
  const selection = parseInstallerSelection('standard',platform,'example-harness');
  const row = installers.find(r=>r.platform===platform && r.variant===selection.variant &&
    r.frameworks.length===1 && r.frameworks[0]===selection.frameworks[0]);
  assert.ok(row && fs.statSync(path.join(root,row.path)).size);
}
JS
bash "$release/agent-insight-example-harness-setup.sh"
node --check "$AGENT_INSIGHT_HOME/example-harness/report.cjs"
```

### 3.3 Connect to a test platform

Follow the steps below to connect to a test platform.

1. Build the full installer package, then use the same manifest check as in [Publish executable Linux and macOS installers](#32-publish-executable-linux-and-macos-installers) to confirm that the full package also contains this framework.

```bash
full=$(mktemp -d)
node deploy/collectors/build-client-install.mjs "$full"
```

2. Prepare a configuration for an isolated deployment.

```bash
dev=$(mktemp -d)
bash scripts/prepare-deployment-env.sh "$dev/.env" source
```

3. Edit the temporary configuration generated in the previous step: set `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` to the **actual absolute path** of `$full`, and fill in the connection settings for the test ClickHouse. Keep the generated login information.
4. Run the following command to start the platform. If you already have a test platform with the new package deployed, you can use that platform instead.

```bash
AGENT_INSIGHT_ENV_FILE="$dev/.env" bash scripts/start-source.sh "$dev"
```

5. Sign in to the platform and get your personal collection key from the client installation page (`/accessconfig/install`).
6. Return to the terminal you used in [Publish executable Linux and macOS installers](#32-publish-executable-linux-and-macos-installers) and run the replay test below. Replace the address in the command with the one for your actual deployment.

```bash
export AGENT_INSIGHT_OTLP_TRACES_URL=http://127.0.0.1:4310/v1/projects/default/observation/otlp/v1/traces
read -rsp '输入测试采集 Key ' AGENT_INSIGHT_CAPTURE_TOKEN
echo
export AGENT_INSIGHT_CAPTURE_TOKEN
sample=$(mktemp)
node - <<'JS' > "$sample"
const now=BigInt(Date.now())*1000000n;
console.log(JSON.stringify({sourceId:'fixture-01',sessionId:require('node:crypto').randomUUID(),
  requestId:'turn-1',agentId:'demo',startNs:String(now-1000000000n),endNs:String(now),
  input:'核对状态',output:'STATUS_OK'}));
JS
node "$AGENT_INSIGHT_HOME/example-harness/report.cjs" < "$sample"
node "$AGENT_INSIGHT_HOME/example-harness/report.cjs" < "$sample"
unset AGENT_INSIGHT_CAPTURE_TOKEN
```

Both runs are expected to print `accepted`, with the same Trace ID and Span ID. The endpoint returns HTTP 200 and an empty JSON body; indexing completes asynchronously, so the record may not appear immediately. Sign in with the same account, open Trace Analysis (`/trace`), find the Trace ID, and check the source, the input, the output and the business Span. Keeping the session unchanged, change `requestId` to `turn-2`, update the timestamps and report again; the Trace ID should stay the same and a second Span should be added. When troubleshooting: for a 401, check the personal collection key and the project first; for a 400, check the nanosecond strings and the request format; if the request succeeds but no record is found, check the time range of the query, the account you signed in with, and whether background indexing has finished.

When connecting a real framework, run `node <install directory>/report.cjs` in the callback that fires when a task completes, write the JSON to the child process's standard input, then wait for the child process to exit and check its exit code. The two environment variables `AGENT_INSIGHT_OTLP_TRACES_URL` and `AGENT_INSIGHT_CAPTURE_TOKEN` are injected into the child process by the framework runtime's credential management. Variables exported by the personal installer at installation time do not automatically persist into the next Agent process, which is why the framework must inject them. On a connection failure, keep the de-identified original record and retry a limited number of times; fix configuration or permission errors before reporting again. This minimal implementation has no persistent reporting queue and does not collect native tool events. Before delivery, complete the capabilities you promised according to the data contract in [Design the data contract](#1-design-the-data-contract), and run the acceptance steps in [Acceptance](#5-acceptance).

## 4. To support platform-dispatched execution

1. In `apps/client/src/capabilities/execution/device-platforms.ts`, implement detection: find the new platform's executable, and obtain its stable Agent ID, available models and version.
2. In `packages/core/foundation/device-protocol/evaluation-execution.ts`, look at the definition of `NativeEvaluationAgent` and its version capabilities. Register the new platform according to the inputs, outputs and Trace evidence it actually supports. Put the execution logic in the device's `capabilities/execution/` directory, and assemble `createEvaluationCommandHandler()` in `apps/client/cli/execute-evaluations.ts`. Reuse the existing device WebSocket mechanism for confirmation, cancellation and redelivery.
3. Check how device candidates are selected and how results are accepted in `packages/core/evaluation/application/experiment-device-targets.ts` and `adapters/device-execution.ts`. Pin the device, Agent, model and case version in the experiment. After configuring the working directory and the timeout, check the native Trace or OTLP receipt; then choose result or trajectory evaluators according to the capabilities the platform declares.
4. To replace the platform's built-in runtime, implement a separate runtime Provider in Foundation and enable it explicitly in the startup assembly. Keep the platform's own execution configuration separate from the configuration on the device under test.

When implementing device execution, add the checks for the new platform and valid Agent IDs to both `isNativeEvaluationAgent()` and `NativeEvaluationAgent`, and keep the two in sync. Device discovery must return `evaluationAgents` and the models actually available. The client CLI's native `execute(input, signal)` dispatches to a platform by `input.runtime?.platform`; check the result contract before you reuse `harborDeviceEvaluationVersion`. A device without an installed executor does not advertise this capability. Use the following command to find the OpenCode, 九问 (`openjiuwen`) and xiaoO (`xiaoo`) branch code, and complete the tests by referring to it.

```bash
rg -n 'isNativeEvaluationAgent|harborDeviceEvaluationVersion|evaluationAgents|runtime\?\.platform' apps/client packages/core test/UT
```

Create a normal experiment with a single case that targets the new platform, and pin the device, Agent and model. Choose to run it on this device, enter "Reply with STATUS_OK only" as the input, set the expected answer to `STATUS_OK`, and select the existing exact-match evaluator. Check the following points: the device receives the task, the task reaches its final state, the actual output is correct, the Trace is associated, and the evaluation score is 100. When a device without this capability is selected, the task should not be dispatched. After a task is cancelled, the local execution on the device must stop; after the device reconnects, the same command must not start again. If you integrate collection only, complete [Package, report and configure](#3-package-report-and-configure) and run the acceptance in [Acceptance](#5-acceptance); do not mark the device as supporting native evaluation in the platform.

## 5. Acceptance

Run the following tests from the repository root. They verify three things: the source record mapping, that IDs stay consistent within one session, and that the platform can actually parse the result. The complete reporting path still needs to be checked in an isolated deployment. The first script prints nothing when it succeeds.

```bash
node --import tsx --input-type=commonjs - <<'JS'
const assert = require('node:assert/strict');
const { toOtlp } = require('./extensions/observation/agent-runtimes/example-harness/otlp.ts');
const { parseOtlp } = require('./packages/core/observation/application/trace-input.ts');
const sample = { sourceId: 'fixture', sessionId: 'session', requestId: 'request',
  agentId: 'demo', startNs: '1000000000', endNs: '2000000000', input: '核对状态', output: '完成' };
const packet = toOtlp(sample);
assert.deepEqual(toOtlp(sample), packet);
const spans = parseOtlp(packet);
assert.ok(spans.some(span => span.attributes['agent_insight.framework'] === 'example-harness' &&
  span.attributes.output === '完成'));
const rootSpan = value => value.resourceSpans[0].scopeSpans[0].spans[0];
assert.notEqual(rootSpan(toOtlp({ ...sample, requestId: 'next' })).spanId, rootSpan(packet).spanId);
assert.equal(rootSpan(toOtlp({ ...sample, requestId: 'next' })).traceId, rootSpan(packet).traceId);
JS
```

```bash
npm run check:types
node --import tsx --test test/UT/core/observation/otlp-wire.test.ts test/UT/apps/server/observation/observation-otlp-http.test.ts test/UT/apps/web/foundation/client-install.test.ts
```

On a real machine, install once with the command from the installation page, then install again. Run two turns of a task, one of which calls a tool and a sub-agent; then submit one task that fails. Check the Trace list, source, call tree, duration, usage and failure status in the platform. Disconnect the network so that reports build up, then reconnect and confirm that no history is lost or duplicated. If you declare device execution, also verify one normal task, one cancellation, one resubmission and the corresponding experiment scores. Record the framework version, operating system, installer version, device and Trace identifiers.

## Clean up

- Press `Ctrl+C` to stop the platform started in [Connect to a test platform](#33-connect-to-a-test-platform).
- Delete the temporary files and directories created during the development run: `$release` and the directory used as `AGENT_INSIGHT_HOME` in [Publish executable Linux and macOS installers](#32-publish-executable-linux-and-macos-installers), and `$full`, `$dev` and `$sample` in [Connect to a test platform](#33-connect-to-a-test-platform). `$dev/.env` contains generated credentials.
- Files installed during the real-machine verification are in `$AGENT_INSIGHT_HOME/example-harness/`; delete that directory after testing.

## Glossary

| Term | Meaning |
| --- | --- |
| Installer | The script that users download from the platform's installation page and run. It deploys the reporting program to the local machine. |
| variant | The kind of installer. `standard` is the general installer, and its `frameworks` option decides which framework to install. `codex` and `pi-agent` are dedicated variants. |
| Personal collection key | The reporting credential obtained from the platform's installation page. It goes in the `Authorization` request header. |
| Idempotency key | The value of the `Idempotency-Key` request header. Retrying the same content uses the same idempotency key. |
