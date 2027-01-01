# RAS detector development

[Documentation](../../README.md) · [简体中文](../../zh/develop-guide/develop-ras-detector.md)

This guide covers the development of runtime RAS detection, including the extension mechanism of detector plugins and an example of adding a detector. The integration points are the OpenCode terminal's input signals, detector plugins, configuration snapshot and event chain. The example implements one rule: when a test Agent outputs the same wait status three times in a row, an alert is recorded. The rule only records evidence and does not start a recovery. Post-hoc fault diagnosis needs to be connected separately through `extensions/diagnosis/analyzers/` and its diagnosis protocol.

## Before you start

The example runs from the repository root and needs Bash and Node.js 22.13+. Run `npm ci` first to install dependencies from the lock file. Use a separate development environment. Starting the platform for the first time also requires a reachable ClickHouse, Python 3.11+ and pip. If you already have a test platform, you can deploy the API, Web app and client built from the same commit directly. For directory and dependency conventions, see `AGENTS.md`, [Develop and review modules in the frontend/backend refactor](../how-to/platform/refactor-module-boundaries.md) and [Extend a Web page](../how-to/platform/extend-web.md).

## 1. Define the detection semantics first

For each new detection pattern, first write down the following: a stable `anomalyKind`, the input events and their units, the applicable frameworks, the hit condition, the evidence anchor, the alert level, and how to handle missing evidence. For streaming input, define the routing keys for the session, the message, the channel and the segment, set a cache limit, and discard old state at tool boundaries, at the end of a call, on retries, on configuration version changes and on disconnections. Also prepare counterexamples of these kinds: normal, hit, chunked and boundary.

| Current entry point | What to check |
| --- | --- |
| `packages/core/observation/interfaces/ras-runtime.ts` | The type contract of the detector runtime: signal `Signal`, detector `Detector`, plugin `DetectorPlugin` and evidence `Anomaly` |
| `apps/client/src/capabilities/ras/opencode-thinking-loop.mjs` | The local incremental rule `createThinkingLoopDetector()`, called by the streaming plugin; the fault trial runner uses it too |
| `apps/client/src/capabilities/ras/ras-detectors.ts` | Detector plugin factories. Each factory reads its own configuration and returns a `DetectorPlugin` |
| `apps/client/src/capabilities/ras/ras-monitor.ts` and `terminal-thinking.ts` | The monitor dispatches signals to detectors and accepts only the first alert per attempt; `terminalDetectors()` discovers every exported factory of `ras-detectors.ts` |
| `extensions/observation/agent-runtimes/opencode/terminal.ts` | The mapping from v1/v2 native events to normalized signals |
| `apps/client/src/bootstrap/opencode-plugin.ts` and `terminal-ras.ts` | Loading the effective snapshot, binding detectors and recovery through `bindTerminalRas()`, building canonical events and validating the local outbound queue |
| `packages/core/foundation/device-management/ras-detector-policy.ts` | Validates the enabled parameters by detector name. The device side uses it when loading plugins and the server side when saving configuration |
| `packages/core/foundation/device-management/adapters/ras/` | The detector catalog, defaults and device override snapshot |
| `packages/core/observation/application/ras-events.ts`, `adapters/ras-event-records.ts` | Event intake, association with device tasks, idempotency and queries |
| `apps/web/src/components/modules/observation/TraceRasDetails.tsx` and `apps/web/src/lib/modules/observation/trace-reliability.ts` | Fault types, Trace anchors and event display |

Adding a catalog entry only changes the capability catalog that people read. You must also bind the detector to the runtime that actually consumes the input. The terminal plugin discovers detectors from the factories exported by `ras-detectors.ts`; the isolated trial runner in `apps/client/src/capabilities/ras/opencode-reliability.mjs` is a separate entry point. The OpenCode terminal in a Harbor reliability experiment goes through the same entry point as the terminal plugin.

## 2. Extension mechanism of detector plugins

Detectors are connected to the runtime as plugins. The framework normalizes terminal events into signals, dispatches signals by subscription, manages the life cycle of detectors, and handles recording, persistence and recovery scheduling after an alert is produced. Developers implement the plugin itself, together with the validation and registration for the new fault type. The following explains the contracts first, then how plugins are discovered, how they subscribe to signals and when they are created and reset, and finally what each side is responsible for.

### 2.1 Contracts: Signal, DetectorPlugin and Anomaly

The three types are all defined in `packages/core/observation/interfaces/ras-runtime.ts`. Signals are produced by the framework, evidence is filled in by detectors, and plugins are implemented by developers.

| Contract | Main content | Provided by |
| --- | --- | --- |
| `Signal` | Events produced by normalizing the terminal hooks, distinguished by `kind`. `stream_chunk` carries the channel, session, message, part and text; `after_tool_call`, `tool_exception` and `before_tool_call` carry the tool name, input and result; `before_model_call`, `after_model_call` and `model_exception` mark the boundaries and exceptions of model calls; `invoke_reset` and `finish` carry only the session | The framework. `extensions/observation/agent-runtimes/opencode/terminal.ts` maps OpenCode native events into signals |
| `DetectorPlugin` | The declaration of a plugin: the name `name`, the subscribed signal kinds `signals` and the factory `create()` | Developers, exported from `ras-detectors.ts` |
| `Detector` | The return value of `create()`. `observe(signal, context)` processes one signal and returns evidence; `reset(boundary)` cleans up state at a boundary | Developers, one instance per session |
| `Anomaly` | One piece of evidence: the session, message, part, position `start` and `end`, channel `channel`, level `level`, fault type `fault`, and the optional `mode`, `count`, `threshold` and `period` | Developers fill in the business fields, and the framework adds `anomalyId` |

The plugin and detector interfaces are defined as follows.

```ts
/** One instance per session. Reset attempt state without losing execution-wide history. */
export interface Detector {
  observe(signal: Signal, context: DetectorContext): Anomaly | void | Promise<Anomaly | void>;
  reset(boundary: 'attempt' | 'execution'): void;
}

export interface DetectorPlugin {
  readonly name: string;
  readonly signals: readonly Signal['kind'][];
  create(): Detector;
}
```

Evidence records only bounded information such as positions and counts. Tool arguments and the raw text of model output stay inside the process and must not be written into evidence; the event sent to the platform is generated by `terminalEvent()` from a fixed set of fields and does not contain them.

`observe()` may return synchronously or return a Promise. Its second parameter `context` is provided by the framework and has three methods. `current()` tells whether the attempt is still valid; an asynchronous detector must check it before producing a result. `invalidate()` makes the monitor discard all state of the attempt in this session, and is called when a snapshot does not match the text already processed. `judge(evidence, prompt, allowed)` hands a piece of text to the model judge; when the verdict is in `allowed`, it returns the evidence with the verdict added, and otherwise it returns `undefined`. Detection at level L3 uses it; the framework queues the calls, and each call times out after 30 seconds.

### 2.2 Plugin auto-discovery

The terminal plugin does not keep a list of detectors. `terminalDetectors(config)` in `terminal-thinking.ts` iterates over every export of `ras-detectors.ts`, treats each export as a factory and calls it once with the effective configuration. A factory returns a `DetectorPlugin`, or `undefined` when the rule is not enabled or a parameter is invalid. When a factory throws, the framework logs a warning and skips it, and the other detectors are loaded as usual.

Therefore, `ras-detectors.ts` must export factory functions only. Do not add `export` to helper functions, or they will be called as factories. The three existing factories are `analysisParalysis()`, `thinkingLoop()` and `repeatedTools()`; their plugin names are `analysis_paralysis`, `llm_thinking_loop` and `repeat_tool`, the same as the keys under `detectors` in the configuration. `activePolicy()` and the parameter validation both read the configuration by this name.

When another runtime is connected, it can pass additional plugins to `bindTerminalRas()` through the `plugins` parameter. Once the configuration is enabled, these plugins are handed to the monitor together with the discovered ones. A runtime can also submit `Signal` objects to the observer directly.

### 2.3 Signal subscription

A plugin declares the signal kinds it wants to receive in `signals`. `createRasMonitor(plugins, actions)` builds the route table by signal kind once when the monitor is created, and from then on each signal is handed only to the plugins that subscribe to its kind. A plugin that subscribes to several kinds has to check `signal.kind` itself in `observe()`; `repeatedTools()` does this to tell `after_tool_call` from `tool_exception`.

When the monitor is created, each plugin is checked: `name` must not be empty and must differ from the other plugins, and `signals` must not be empty. Otherwise `INVALID_RAS_DETECTOR` is thrown, the whole observer fails to be created, and the terminal plugin falls back to collecting only, without intervention. So the name of a new plugin must differ from the existing plugins.

`before_model_call`, `before_tool_call`, `invoke_reset` and `finish` mark the boundaries of attempts and executions. They are handled by the monitor and trigger the cleanup introduced under [Life cycle](#24-life-cycle).

### 2.4 Life cycle

The monitor manages detectors at three levels.

- **Session**. When a session receives its first signal, the monitor calls `create()` once for each plugin and obtains one set of detector instances for the session. A plugin whose `create()` throws is skipped in this session, and a warning is logged. The monitor keeps at most 64 sessions at the same time and ends the oldest one when the limit is exceeded.
- **Attempt**. An attempt ends when a new model call starts, when the message ID changes, when the tool phase begins, when a stream chunk arrives after the tool phase, when `invoke_reset` is received, or when a detector calls `invalidate()`. At that point the monitor calls `reset('attempt')` on every detector and invalidates the earlier asynchronous results. After an alert on the answer or reasoning channel is accepted, the attempt accepts no further alerts and late results from other detectors are discarded; on the tool channel, each tool result is counted separately.
- **Execution**. When `finish` is received at the end of a session, or when the observer is closed, the monitor calls `reset('execution')` and discards the set of instances. History that has to span attempts can be kept in the instance, left alone by `reset('attempt')`, and discarded together with the instance when the execution ends; `repeatedTools()` handles its tool call history this way.

Stream chunks are also divided by channel and part. When the part ID changes within a channel, the monitor only invalidates the asynchronous results of the previous part and does not call `reset()`; a plugin should keep state per channel and part, as `streamPlugin()` does. When the `observe()` or `reset()` of a single detector throws, the monitor catches the exception and logs a warning, and the other detectors are not affected.

### 2.5 What developers implement and what the framework provides

| Provided by the framework | Implemented by developers |
| --- | --- |
| Normalizing OpenCode native events into `Signal` (`terminal.ts`) | Exporting the plugin factory from `ras-detectors.ts`, declaring `name`, `signals` and `create()` |
| Dispatching signals by subscription; creating detector instances for each session; calling `reset()` at attempt boundaries and execution boundaries; isolating the exceptions of a single detector | The detection logic and bounded state in `observe()`, and the cleanup in `reset()` |
| Alert arbitration: only the first valid alert is accepted per attempt, and each tool result is counted separately on the tool channel; adding `anomalyId`; discarding late results | Filling in the business fields of `Anomaly`, such as `fault`, `mode`, `level`, `start` and `end`; a new pattern requires extending the `Anomaly` type |
| Queueing `context.judge()` calls, timing them out and recording the `judge_*` stages | Preparing the judge prompt and the list of allowed verdicts when a model judge is needed |
| Allowing intervention only after the alert has been persisted (`bindTerminalRas()`); outbound validation (`terminalEvent()`, `validateEvent()`); recovery scheduling (`createRecovery()`) | Registering the parameter validation in `ras-detector-policy.ts`; registering the new fault type in `terminalEvent()`; returning directly in `recover` for an alert-only detector; registering the catalog entry, the defaults and the page text |

## 3. Example: detect repeated wait status

Implement a pure state detector in `apps/client/src/capabilities/ras/wait-status.ts`. The example recognizes only a complete test protocol line `STATUS_WAITING` that ends with a newline. When any other complete line arrives, the consecutive count is reset to zero. The detector processes the text character by character, so nothing is counted twice when the text arrives in chunks; the cache keeps at most the marker length plus one character.

```ts
const marker = 'STATUS_WAITING';

export function createWaitStatusDetector(threshold: number) {
  if (!Number.isInteger(threshold) || threshold < 2 || threshold > 20) {
    throw new Error('Invalid wait status threshold');
  }
  let position = 0;
  let lineStart = 0;
  let matchedStart = 0;
  let fragment = '';
  let count = 0;
  let emitted = false;

  return (delta: string) => {
    if (emitted) return;
    for (const char of delta) {
      position++;
      if (char !== '\n') {
        if (fragment.length <= marker.length) fragment += char;
        continue;
      }
      if (fragment === marker || fragment === marker + '\r') {
        if (count === 0) matchedStart = lineStart;
        count++;
      } else {
        count = 0;
      }
      fragment = '';
      lineStart = position;
      if (count >= threshold) {
        emitted = true;
        return { start: matchedStart, end: position, count, threshold };
      }
    }
  };
}
```

### 3.1 Connect the alert to the real terminal

The terminal plugin discovers detectors through factories; see [Plugin auto-discovery](#22-plugin-auto-discovery). So a new detector does not need any change to `terminal-thinking.ts`. The connection takes four steps.

1. **Extend the evidence type**. In `packages/core/observation/interfaces/ras-runtime.ts`, add the new pattern to `mode` in the `Anomaly` type.

Before:

```ts
  detector?: 'analysis_paralysis'; mode?: 'suffix_cycle' | 'similar_clauses'; count?: number; threshold?: number; period?: number };
```

After:

```ts
  detector?: 'analysis_paralysis'; mode?: 'suffix_cycle' | 'similar_clauses' | 'wait_status_lines'; count?: number; threshold?: number; period?: number };
```

2. **Register the parameter check**. Add one branch to `switch (name)` in `packages/core/foundation/device-management/ras-detector-policy.ts`. The device side uses this function when it loads plugins, and the server side uses it when it saves configuration. A detector whose name is not registered gets no parameter check. The threshold must be an integer from 2 to 20, the same requirement as in `createWaitStatusDetector()`.

```ts
    case 'wait_status':
      if (!integer('threshold', 2) || Number(policy.threshold) > 20) return 'threshold';
      break;
```

3. **Export the plugin factory**. Import the detector at the top of `apps/client/src/capabilities/ras/ras-detectors.ts`, then append the following factory at the end of the file. `activePolicy()` reads `config.detectors.wait_status`. When a parameter is invalid, it skips this detector and logs a warning, and the other detectors keep running. `signals` declares a subscription to `stream_chunk`. `create()` creates a new detector instance for each session. The monitor calls `reset()` at attempt boundaries such as a new message or the start of the tool phase; here the scanner is created again.

```ts
import { createWaitStatusDetector } from './wait-status';

export function waitStatus(config: any): DetectorPlugin | undefined {
  const wait = activePolicy(config, 'wait_status');
  if (!wait) return;
  return { name: 'wait_status', signals: ['stream_chunk'], create() {
    let scan = createWaitStatusDetector(wait.threshold);
    let chars = 0;
    return {
      reset() { scan = createWaitStatusDetector(wait.threshold); chars = 0; },
      observe(signal) {
        if (signal.kind !== 'stream_chunk' || signal.channel !== 'llm_output') return;
        let delta = signal.text;
        if (signal.snapshot) {
          const all = Array.from(delta);
          if (all.length <= chars) return;
          delta = all.slice(chars).join('');
        }
        chars += Array.from(delta).length;
        const hit = scan(delta);
        if (!hit) return;
        const { session, message, part } = signal;
        return { ...hit, session, message, part, channel: 'llm_output', level: 'L1',
          fault: 'llm_wait_status_repeat', mode: 'wait_status_lines' };
      },
    };
  } };
}
```

The `message.part.updated` event of OpenCode V2 pushes the full text so far with `snapshot: true`; only `message.part.delta` pushes the new part. The `chars` variable above records how many characters have been processed, so a snapshot only contributes the part beyond `chars`. A complete streaming plugin should also do what `streamPlugin()` does: check that the beginning of the snapshot matches the text already processed, and call `context.invalidate()` to discard old state when it does not.

4. **Record only, without recovery**. For every alert, the monitor first records an `anomaly` event and then calls `actions.recover()`. This example does not start a recovery, so add one line at the beginning of `recover` in `actions`, inside `bindTerminalRas()` in `apps/client/src/bootstrap/terminal-ras.ts`:

```ts
    async recover(finding, current) {
      if (finding.fault === 'llm_wait_status_repeat') return;
```

The object returned by the plugin does not need an `anomalyId`; the monitor adds it. An alert is recorded only while `current()` is still true and the attempt has not produced another alert yet.

### 3.2 Make the alert pass outbound validation

Make the following five changes in `terminalEvent()` in `apps/client/src/bootstrap/terminal-ras.ts`. The checks below rely on two facts: each `STATUS_WAITING` line is 15 or 16 code points including the newline, and the detector emits one alert the first time the threshold is reached.

1. **Add the new fault type to the fault allowlist**.

Before:

```ts
        !['normal', 'unknown', 'text_repetition', 'semantic_deadlock', 'text_degradation', 'analysis_paralysis'].includes(fault))) ||
```

After:

```ts
        !['normal', 'unknown', 'text_repetition', 'semantic_deadlock', 'text_degradation', 'analysis_paralysis', 'llm_wait_status_repeat'].includes(fault))) ||
```

2. **Validate the fields of the new alert**. Add the following check right after `const tool = channel === 'tool';`. The `waiting` variable is also used in later steps, so it has to be defined early.

```ts
const waiting = fault === 'llm_wait_status_repeat';
if (waiting && (phase !== 'anomaly' || level !== 'L1' || channel !== 'llm_output' ||
    mode !== 'wait_status_lines' || period !== undefined || !anomalyId ||
    typeof count !== 'number' || !Number.isSafeInteger(count) || count < 2 || count > 20 ||
    threshold !== count || end - start < 15 * count || end - start > 16 * count)) {
  throw Error('INVALID_EVENT');
}
```

3. **Make the new alert skip the validation of the old rules**. The existing validation stays unchanged.

Before:

```ts
  if (local && (judge || fault !== 'text_repetition' || typeof count !== 'number' || typeof threshold !== 'number' || !Number.isSafeInteger(count) ||
```

After:

```ts
  if (local && !waiting && (judge || fault !== 'text_repetition' || typeof count !== 'number' || typeof threshold !== 'number' || !Number.isSafeInteger(count) ||
```

4. **Replace `anomalyKind` and `actionTypes` in the return value**. The new alert has no actions, so it does not carry `actionTypes`. `terminalEvent()` first computes the fault kind `kind` and then writes it into the event, so two places change.

Before:

```ts
  const kind = tool ? (fault === 'global_circuit_breaker' || (fault === 'ping_pong' && level === 'critical')
    ? 'tool_call_loop' : 'repeat_tool_call') : fault === 'analysis_paralysis' ? fault :
      level === 'L3' ? 'llm_thinking_dead_loop' : 'llm_thinking_loop';
```

After:

```ts
  const kind = waiting ? 'llm_wait_status_repeat' : tool ? (fault === 'global_circuit_breaker' || (fault === 'ping_pong' && level === 'critical')
    ? 'tool_call_loop' : 'repeat_tool_call') : fault === 'analysis_paralysis' ? fault :
      level === 'L3' ? 'llm_thinking_dead_loop' : 'llm_thinking_loop';
```

Before:

```ts
    ...(!judge && { anomalyKind: kind, actionTypes: action }),
```

After:

```ts
    ...(!judge && { anomalyKind: kind, ...(!waiting && { actionTypes: action }) }),
```

5. **Do not write `period` for the new alert**. The new alert has no period.

Before:

```ts
      ...(local && { mode, count, threshold, ...(level === 'L1' && { period }) }),
```

After:

```ts
      ...(local && { mode, count, threshold, ...(!waiting && level === 'L1' && { period }) }),
```

If `period: undefined` is constructed first, the property disappears after the event is written to disk as JSON, and the deep comparison in `validateEvent()` can then fail when the event is rebuilt. The existing validation of identity, time, scope and canonical objects stays unchanged.

If the fault trial runner also needs to run this rule, assemble the same detector separately where it consumes native events, and verify it with a pinned task snapshot. The configuration saved by the terminal plugin and the configuration pinned by the trial are two separate entry points. A Harbor reliability experiment on OpenCode V2 takes its fixed configuration from the environment variable `INSIGHT_HARBOR_RAS` and shares `bindTerminalRas()` with the terminal plugin, so the new detector takes effect automatically and needs no separate connection.

## 4. Register the configuration and the page

### 4.1 Register the catalog entry and the defaults

In `domains` of `packages/core/foundation/device-management/adapters/ras/builtin-catalog.json`, register the domain `wait_status`. It contains `label.zh/en`, `kinds: ["llm_wait_status_repeat"]`, `kindLabels` and `configSchema.properties`. There are two configuration fields: the boolean `enabled` and the integer `threshold`, with a minimum of 2 and a maximum of 20. Append the object below to the `domains` array. The example declares only the detection capability. To select the submode through fault trials, you also need to add the matching trial catalog and runner.

```json
{
  "id": "wait_status",
  "order": 40,
  "label": {
    "zh": "OpenCode 等待状态",
    "en": "OpenCode wait status"
  },
  "kinds": [
    "llm_wait_status_repeat"
  ],
  "kindLabels": {
    "llm_wait_status_repeat": {
      "zh": "等待状态重复",
      "en": "Repeated wait status"
    }
  },
  "configSchema": {
    "type": "object",
    "additionalProperties": false,
    "properties": {
      "enabled": {
        "type": "boolean",
        "title": "Enabled",
        "default": false
      },
      "threshold": {
        "type": "integer",
        "title": "Threshold",
        "minimum": 2,
        "maximum": 20,
        "default": 3
      }
    }
  },
  "configDefaults": {
    "enabled": false,
    "threshold": 3
  },
  "enabledByDefault": false,
  "version": 1,
  "submodes": []
}
```

The example omits keys such as `detection_skill`, which the existing three domains all have. These keys are used by fault trials; the current TypeScript code does not read them, so this example can leave them out.

In `detectors` of `builtin-defaults.json`, add the same default `{"enabled":false,"threshold":3}`. The device validates with the same types, and it uses the disabled default when an early snapshot lacks these fields.

### 4.2 Add the page text

After the catalog entry is registered, two places follow automatically and need no changes: `ras-configuration.ts` generates the device configuration fields and snapshot values from the catalog, and `apps/client/src/capabilities/ras/ras-config.ts` validates the device, version and checksum on the device and writes atomically. What needs manual work is the page text:

1. **Fault name**. Add the text key `traceRas.kind.llm_wait_status_repeat` to `apps/web/src/i18n/zh.json` and `en.json`, with `等待状态重复` and `Repeated wait status` respectively. Also add `'llm_wait_status_repeat'` to the `kinds` array at the top of `apps/web/src/components/modules/observation/TraceRasDetails.tsx`; if you do not, the page shows the raw ID.
2. **Field label**. The page `ClientRasConfiguration.tsx` looks up the dictionary key `platform.clientRasConfiguration.detector.threshold` by the last segment of the field name. Fill in `连续次数阈值` and `Consecutive line threshold` in the two dictionaries.
3. **Scope of application**. Currently, a new catalog entry goes into the configuration schema shared by all platforms, while this example is implemented only for OpenCode. So state its scope in the platform schema and help text, and restrict its display on other platforms as described in the next section.

Finally, check the scope, the labels, and how events are displayed on the page.

### 4.3 Limit the setting to supported platforms

`sections` and `fields` in `ras-configuration.ts` are generated when the module loads and are shared by all platforms. When you change `nativeRasSchema(platform)`, filter only a cloned return value; do not modify the shared arrays directly.

1. **Filter the fields by platform**.

Before:

```ts
  return { platform, configVersion: version, title: titles[platform], defaults: flattened(builtinDefaults), sections: structuredClone(sections) };
```

After:

```ts
  return { platform, configVersion: version, title: titles[platform], defaults: flattened(builtinDefaults), sections: structuredClone(sections).filter(section => platform === 'opencode' || section.key !== 'detectors.wait_status') };
```

If you develop detection and recovery at the same time, apply the two filters in turn and let them share one save validation.

2. **Validate the platform at the save entry point**. In `save()` in `adapters/ras/device-configuration-storage.ts`, keep `validateRasOverrides(input.overrideDiff)` and then immediately check that every key submitted is in the set of fields actually exposed for that platform. Then even calling the save interface directly cannot bypass the page restriction.

```ts
const allowed = new Set(nativeRasSchema(platform).sections.flatMap(
  section => section.fields.map(field => field.key)));
if (Object.keys(input.overrideDiff).some(key => !allowed.has(key))) {
  throw deviceManagementError('DEVICE_CONFIGURATION_INVALID_OVERRIDE',
    'invalid-input', 'Unsupported device configuration field.');
}
```

3. **Add regression tests**. The existing case in `ras-config-receipts.test.ts` already verifies that an invalid detector parameter is rejected with the error code `DEVICE_CONFIGURATION_INVALID_OVERRIDE`. It does not yet cover the per-platform filtering in `nativeRasSchema()`. You can add a case to the same file that verifies the following points: read the schemas of `opencode`, `openjiuwen` and `xiaoo` separately, and the new field should not appear in the last two; submitting the field for an unsupported platform should be rejected; saving and syncing the existing configuration should still succeed.

The server also validates the new field by platform when it saves a device override.

## 5. Acceptance

Add the assertions below to the existing detection regression tests, or first run a smoke check from the repository root. When the first script prints nothing, it has passed.

```bash
node --import tsx --input-type=commonjs - <<'JS'
const assert = require('node:assert/strict');
const { createWaitStatusDetector } = require('./apps/client/src/capabilities/ras/wait-status.ts');
const scan = createWaitStatusDetector(3);
assert.equal(scan('STATUS_WAI'), undefined);
assert.equal(scan('TING\nSTATUS_WAITING\n'), undefined);
assert.deepEqual(scan('STATUS_WAITING\n'), { start: 0, end: 45, count: 3, threshold: 3 });
assert.equal(scan('STATUS_WAITING\n'), undefined);
assert.equal(createWaitStatusDetector(3)('STATUS_WAITING\n正常进展\nSTATUS_WAITING\n'), undefined);
assert.throws(() => createWaitStatusDetector(21));
JS
node --import tsx --test test/UT/apps/client/opencode-thinking-loop.test.ts test/UT/apps/client/device-control.test.ts test/UT/core/foundation/device-management/ras-config-receipts.test.ts test/UT/core/observation/observation-ras-events.test.ts
```

### 5.1 Check the real event and the replay

Run this after [Example: detect repeated wait status](#3-example-detect-repeated-wait-status) and [Register the configuration and the page](#4-register-the-configuration-and-the-page) are done. The test covers device configuration conversion, terminal input, event construction, a JSON round trip, outbound validation, and the way `bindTerminalRas()` handles an alert-only detector. If any of these layers is left unconnected, an assertion fails. When the script prints nothing, it has passed.

```bash
node --import tsx --input-type=commonjs - <<'JS'
const assert = require('node:assert/strict');
const { createTerminalThinking } = require('./apps/client/src/capabilities/ras/terminal-thinking.ts');
const { bindTerminalRas, terminalEvent, validateEvent } = require('./apps/client/src/bootstrap/terminal-ras.ts');
const { nativeRasSchema, nestedRasConfig, validateRasOverrides } =
  require('./packages/core/foundation/device-management/adapters/ras/ras-configuration.ts');
const defaults = nativeRasSchema('opencode').defaults;
assert.equal(defaults['detectors.wait_status.enabled'], false);
assert.throws(() => validateRasOverrides({'detectors.wait_status.threshold': 21}));
const config = nestedRasConfig({...defaults, 'detectors.wait_status.enabled':true,
  'detectors.llm_thinking_loop.enabled':false});
const out = [];
let judged = 0, recovered = 0;
const observer = createTerminalThinking(config, {
  record(f,p) { out.push(JSON.parse(JSON.stringify(terminalEvent(f,p,'ras-config@1-1-demo')))); },
  async judge() { judged++; return ''; }, async recover() { recovered++; },
});
const push = (text, more={}) => observer.push({session:'s1', message:'m1', part:'p1',
  channel:'llm_output', text, ...more});
const line = 'STATUS_WAITING\n';
push(line.repeat(2));
push(line, {session:'s2'});
push(line, {channel:'llm_reasoning'});
assert.equal(out.length,0);
push(line.repeat(3), {snapshot:true});
push(line.repeat(3), {snapshot:true});
assert.equal(out.length,1);
validateEvent(out[0]);
assert.equal(out[0].anomalyKind,'llm_wait_status_repeat');
assert.equal(out[0].actionTypes,undefined);
assert.equal(out[0].payload.end,45);
assert.throws(() => validateEvent({...out[0],payload:{...out[0].payload,count:9}}));
observer.reset('s1');
push(line);
assert.equal(out.length,1);
assert.equal(judged,0);
// 监视器对每条告警都会调用一次 recover；不发起恢复由 bindTerminalRas() 决定
assert.equal(recovered,1);
observer.close();
const events = [], host = [];
const bound = bindTerminalRas({ path: '.', config,
  receipt: { platform: 'opencode', configVersion: 'ras-config@1-1-demo',
    async persist(event) { events.push(JSON.parse(JSON.stringify(event))); } },
  adapter: { async notify() { host.push('notify'); return true; }, async stop() { host.push('stop'); return true; },
    async steer() { host.push('steer'); return true; }, async judge() { host.push('judge'); return ''; } },
  active: () => true, unavailable() {} });
await bound.observe({ kind: 'stream_chunk', session: 's3', message: 'm1', part: 'p1',
  channel: 'llm_output', text: line.repeat(3) });
assert.equal(events.length, 1);
assert.equal(events[0].type, 'anomaly');
assert.deepEqual(host, []);
bound.close();
JS
```

### 5.2 Release to an isolated device

To run the acceptance on a real machine, you also need a Linux or macOS test account, OpenCode and a browser.

1. Run the following builds from the repository root. The first build command only checks whether the OpenCode plugin can be packaged. The second generates a full release directory that contains the resident client. Use a brand-new path, so that the source startup does not reuse an old `manifest.json`.

```bash
npm run check:types
node deploy/collectors/build-opencode.mjs "$(mktemp -d)"
release=$(mktemp -d)
node deploy/collectors/build-client-install.mjs "$release"
printf '安装包目录 %s\n' "$release"
dev=$(mktemp -d)
bash scripts/prepare-deployment-env.sh "$dev/.env" source
printf '联调配置 %s\n' "$dev/.env"
```

2. Edit this temporary configuration: set `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` to the absolute path printed in the previous step; fill in the `CLICKHOUSE_URL`, database name and credentials of the isolated environment; leave the transactional database at the default SQLite. If the device is on another host, configure a `PLATFORM_PUBLIC_URL` that the device can reach, as described in the deployment guide. Then run `AGENT_INSIGHT_ENV_FILE="$dev/.env" bash scripts/start-source.sh "$dev"`. Wait for the tables to be created, the API to become ready and the Web app to start, then sign in at `http://127.0.0.1:4311` by default.
3. Following [Install a collector and device client](../how-to/platform/client-install.md), install the resident client and the OpenCode collector under a Linux or macOS test account. The two must use the same user and the same `AGENT_INSIGHT_HOME`. First confirm in "Configuration → Client Config" (`/accessconfig/client`) that the device is online and has reported OpenCode. After reinstalling, restart OpenCode; if it runs as the v2 background service, run `opencode service restart` while it is idle.
4. Save and sync in the OpenCode configuration on that device. Open the browser's network panel and check that the response of `GET /v1/platform/reliability/config-schemas/opencode` contains the new field. Read `revision`, `effectiveConfig` and `fieldSources` from the response of `GET /v1/platform/reliability/clients/{clientId}/config?platform=opencode`. The page sends a PUT request to the same address. Below is a sample request for a **standalone device with no other overrides**. Replace the 0 in the sample with the revision you just read. `overrideDiff` replaces the whole device override, so include any existing overrides in it as well. If the save runs into a conflict, read the data again and then save.

```json
{
  "expectedRevision": 0,
  "overrideDiff": {
    "enabled": true,
    "detectors.wait_status.enabled": true,
    "detectors.wait_status.threshold": 3,
    "detectors.llm_thinking_loop.enabled": false
  },
  "sync": true
}
```

5. After saving, make a new model call so that the plugin loads the snapshot. Compare `delivery.configRef` and `configVersion` with the local `ras-config/opencode.receipt.json`. `written` only means that the file has been written to disk; wait until `ras_loaded` of the same version appears before you judge the action. If it stops at the write step, check whether the device is online, the plugin version, the state directory of the same user, and whether there are any load errors. To resend, sync again on the page. The account interface `/v1/platform/agent-ras/config` cannot replace device overrides.

Use a test model with fixed output to emit three `STATUS_WAITING` lines one by one, with the last line also ending in a newline. The `modelFixture()` in the repository's E2E fixture `test/support/core-e2e/harness.mjs` is one approach you can refer to: it starts a local OpenAI-compatible endpoint that returns preset text and then points OpenCode's model provider at this endpoint. Check that the same Trace has only one alert of this type, with `start=0`, `end=45` and `count=threshold=3`, and that there is no associated interruption or recovery action. If a real model changes the output format, check the raw output first, and then decide whether an alert was missed. Next, turn the switch off and test again in a new session; the same output should not produce this alert. Finally, restore the original device override and check the load receipt.

Then verify that no alert is raised in these three cases: only two lines are emitted; two messages with two lines each; two lines each in the reasoning and the answer. To simulate a disconnection after events have been persisted, stop the platform or disconnect the device network, restore the connection after the events are persisted, and check that after reconnecting, only one event with the same deliveryId appears. Also test that the old segment count is discarded when the policy changes.

## Clean up

- Press `Ctrl+C` to stop the platform started in [Release to an isolated device](#52-release-to-an-isolated-device).
- In "Configuration → Client Config" on the test device, restore the original device override, or delete the configuration of this test device.
- Delete the temporary directories: `rm -rf "$release" "$dev"`. The `.env` in the development directory contains generated credentials.

## Glossary

| Term | Meaning |
| --- | --- |
| Observer | The object created by `bindTerminalRas()`. Inside it, `createRasMonitor()` dispatches terminal signals by kind to the enabled detector plugins, and each session has its own set of detector instances. There are two channels: reasoning `llm_reasoning` and answer `llm_output`. |
| Stream isolation | Within one session, the reasoning channel and the answer channel are counted separately and do not affect each other. When the message changes, the old state is discarded. |
| Snapshot | The `message.part.updated` event of OpenCode V2 pushes the full text so far with `snapshot: true`, not the new part. The built-in streaming plugin recognizes snapshots by the number of characters already received and the trailing text, and passes only the new part to the local rule as `delta`. A custom streaming plugin has to handle snapshots itself. |
| Finding | The evidence record of one hit. Its type is `Anomaly` in `ras-runtime.ts`, and it contains the channel, position, level `level`, fault type `fault` and pattern `mode`. The monitor adds an `anomalyId` to it. |
| L1 / L2 / L3 | Alert levels. L1 and L2 are decided by local rules, and L3 is decided by a model judge. |
| Signal | An event produced by normalizing the terminal hooks. Its type is `Signal`, for example `stream_chunk`, `after_tool_call` and `finish`. |
| Detector plugin | A `DetectorPlugin`. It declares a name `name`, the subscribed signal kinds `signals` and a factory `create()`. Every factory exported by `ras-detectors.ts` is discovered by `terminalDetectors()`. |
| Attempt | The processing between two boundaries, for example the streamed output of one model call or the tool phase that follows it. Each attempt accepts only the first valid alert on the answer or reasoning channel. |
| Monitor | `createRasMonitor()`. After a detector returns an alert, the monitor adds an `anomalyId`, records an `anomaly` event and then calls `actions.recover()`. Only the first valid alert is accepted per attempt. |
| Outbound validation | `terminalEvent()` converts a Finding into a RAS event sent to the platform. Before forwarding, `validateEvent()` rebuilds the event and compares it field by field; an event that does not match the rules is not sent. |
