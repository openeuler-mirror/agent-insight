# RAS recovery strategy development

[Documentation](../../README.md) · [简体中文](../../zh/develop-guide/develop-ras-recovery.md)

Recovery is an action of the client runtime. This guide explains how to reuse the existing recovery mechanism and uses adding "summary recovery" to the OpenCode terminal as its example: after an abnormal terminal answer is detected and the interruption has been confirmed, one short handover request is submitted to the same session, so that the Agent continues from the work it has already finished. The guide also gives a recovery acceptance procedure for standalone device trials.

Before you start, read [Develop and review modules in the frontend/backend refactor](../how-to/platform/refactor-module-boundaries.md), [Extend a Web page](../how-to/platform/extend-web.md) and [Develop and verify a RAS detector](../how-to/reliability/ras-detectors.md). For a new strategy, write down the faults it applies to, the actions it can take, the success condition, the number of actions, the timeout and where failures go. For Agent tools that can change external state, keep using the framework's existing permissions and user approval mechanisms. The recovery prompt does not replay tool calls that have side effects.

## Before you start

The example runs from the repository root and needs Bash and Node.js 22.13+. Run `npm ci` first to install dependencies from the lock file. Use a separate development environment. Starting the platform for the first time also requires a reachable ClickHouse, Python 3.11+ and pip. If you already have a test platform, you can deploy the API, Web app and client built from the same commit directly. For directory and dependency conventions, see `AGENTS.md`, [Develop and review modules in the frontend/backend refactor](../how-to/platform/refactor-module-boundaries.md) and [Extend a Web page](../how-to/platform/extend-web.md).

## 1. Run recovery after a confirmed fault

| Current implementation | Responsibility when integrating |
| --- | --- |
| `packages/core/observation/interfaces/ras-runtime.ts` | The type contract that recovery uses: the host control interface `HostControl`, the optional Steering bridge and the failure reasons `SteeringFailure` |
| `createRecovery()` in `apps/client/src/capabilities/ras/terminal-recovery.ts` | Takes a `HostControl`. Maintains the intervention budget, chooses notification, interruption, submitting the recovery prompt and safe stop, and records action receipts |
| `extensions/observation/agent-runtimes/opencode/terminal.ts` and `steering.ts` | Adapts native notification, interruption confirmation and recovery requests for the current session. An interruption needs both an affirmative response and a matching terminal-state event. OpenCode V2 also provides a Steering bridge that can stop only the current generation and inject a prompt in the next one |
| `apps/client/src/bootstrap/opencode-plugin.ts` | Loads the effective configuration snapshot and then calls `bindTerminalRas()`; invalidates the old observer when the configuration changes |
| `bindTerminalRas()` in `apps/client/src/bootstrap/terminal-ras.ts` | An action is allowed only after it has been confirmed that the anomaly evidence has been persisted to the queue and that the current observer is still valid. Detectors, recovery and event construction are bound together here |
| `terminalEvent()` in `apps/client/src/bootstrap/terminal-ras.ts` | Turns the action stages into restricted RAS events; these events share the anomaly ID, Trace anchor and version |
| `packages/core/observation/adapters/ras-event-records.ts` and the Trace page | Validates action receipts, Trace ownership and read-back |
| `test/ST/e2e/core-e2e-005.mjs` | After the first task is interrupted, the same device independently runs a new normal task to verify the device recovery service |

The terminal's `recovery_sent` shows that the recovery request has been accepted. To accept whether the task has recovered, also read the replies after the recovery and the final state in the same session. Standalone device trials take a different path: after a check confirms that the first task has been interrupted, a new task is created on the same client. The two tasks have their own task ID, session ID and Trace ID.

## 2. Reuse the existing recovery mechanism

Recovery consists of three parts. `strategies` gives the prompt text for each fault, `HostControl` describes the actions a host can perform, and `createRecovery()` checks the conditions in a fixed order and calls the host. When adding a recovery capability, most cases only need a new strategy entry or an adjusted host adapter; the condition checks, the intervention budget and the action receipts are provided by the executor and can be reused directly. The example later only customizes the prompt text of the answer channel, and it works in exactly this way.

### 2.1 How the strategy map, the host control interface and the executor relate

| Part | Location | Role |
| --- | --- | --- |
| `strategies` | `apps/client/src/capabilities/ras/terminal-recovery.ts` | The mapping from faults to prompt text. The key is the fault type `fault` or the pattern `mode`, and the value is a label and an instruction. The label appears at the start of the notification and the prompt, and the instruction tells the Agent how to continue |
| `HostControl` | `packages/core/observation/interfaces/ras-runtime.ts` | The host control interface. `notify()`, `stop()` and `steer()` must be implemented, and `steering` is optional |
| `createRecovery()` | `apps/client/src/capabilities/ras/terminal-recovery.ts` | The recovery executor. It takes a `HostControl`, and the function it returns performs the checks, the notification, the interruption, the submission of the prompt and the recording of receipts in a fixed order |
| `bindTerminalRas()` | `apps/client/src/bootstrap/terminal-ras.ts` | Connects the three: it creates the executor with the host adapter and calls the executor only after the anomaly evidence has been written to the queue |

For every alert it processes, the executor first checks these items: whether the anomaly has already been handled, whether the authorization is valid, whether the attempt is still in progress, whether an intervention is in progress in the same session, and whether the interventions allowed for this execution have been used up. If any check fails, the intervention ends. After the checks pass, it looks up the strategy map and then chooses a path by the capabilities of the host. The strategy map is used as follows.

```ts
    const [label, instruction] = strategies[finding.mode ?? finding.fault] ??
      ['重复生成', '请基于已有证据继续，明确列出不确定项，避免重复核对。'];
```

When the alert carries a `mode`, the lookup uses `mode`; otherwise it uses `fault`. A fault that is not registered uses the default prompt that follows, so a new detector without a registered strategy still runs recovery with the default prompt. An alert-only fault must not reach this point; it has to return directly by fault type in `recover` in `bindTerminalRas()`.

### 2.2 Configure a recovery strategy for a new fault

1. **Check the `fault` and `mode` the detector emits**. The strategy table is looked up by these two fields, and the evidence returned by the detector must match a key of the table.
2. **Register the strategy entry**. Add one line to `strategies` whose key is the `fault` or the `mode` and whose value is a label and an instruction. The instruction is a fixed template that only describes how to continue and contains no raw trajectory or credentials. After registration, the notification, the prompt text, the intervention budget and the receipts are all handled by the executor, and the executor does not need to be changed.
3. **Make the event pass validation**. `terminalEvent()` has an allowlist of fault types, levels and fields. Add the new fault to the allowlist and add the field validation; otherwise the alert is rejected when the event is built. See the section "Make the alert pass outbound validation" in [RAS detector development](develop-ras-detector.md).
4. **Decide whether to take an action**. A fault that needs recovery runs with the registered strategy once the three steps above are done. An alert-only fault returns directly at the beginning of `recover`.

Faults on the tool channel and faults on the answer and reasoning channels share the same strategy table.

### 2.3 Adapt the recovery capabilities of different Agents

The capability differences of hosts are expressed in the implementation of `HostControl`; the executor has no branches for specific Agents. To adapt recovery for an Agent runtime, proceed in the following order.

1. **Implement the three required methods**. `notify(message, session)` shows a message to the user; when the host has no way to show a message, it returns `false`, and the executor records `notify_failed` and continues. `stop(session)` interrupts the current generation, and it may return `true` only after the interruption has been confirmed. `steer(session, text)` submits the recovery prompt to the same session and returns whether the host has accepted it.
2. **Provide `steering` when needed**. Without it, every channel takes the path "notify, interrupt, submit the prompt". With it, the reasoning channel and the tool channel only stop the current generation and inject the prompt in the next one; the answer channel still takes the original path.
3. **Hand the adapter to `bindTerminalRas()`**. The adapter also has to provide `judge()`, which is used by L3 detection. `bindTerminalRas()` waits for the evidence to be written to the queue and checks that the observer is still valid, and only then calls the executor.

The OpenCode implementation can serve as a reference; it is `openCodeTerminal()` in `extensions/observation/agent-runtimes/opencode/terminal.ts`. Its `stop()` returns `true` only after the native interface gives an affirmative response and the interruption event of the same session has been received; `steer()` takes effect only after the interruption has been confirmed. OpenCode V2 additionally creates `steering` when the native interface supports it, and V1 does not provide it, so the two versions take different paths.

### 2.4 Add a new recovery action

There are four existing actions: notify the user `notify_user`, abort the output `abort_stream`, inject a prompt `push_steering` and safe stop `safe_stop`. Their mapping to the action stages is written in `terminalEvent()`. To add a new action, change the following places in turn, and keep the order "persist the evidence first, then check the authorization and the budget, then perform the action and record the receipt".

1. **Extend `HostControl`**. Add an optional method to `HostControl` in `ras-runtime.ts`, following the way `steering` is written, so that a host which does not support the action does not have to implement it.
2. **Call it in `createRecovery()`**. Call the new method on the appropriate path. Before the call, reuse the checks of `authorized()`, `current()` and the intervention budget; after the call, record the result with `record()`. When the host does not provide the method, take the original path.
3. **Register the action stage**. Add the new stage name to `terminalPhases` in `terminal-thinking.ts`, and add the matching action type to the `action` mapping in `terminalEvent()`. The name of a failed stage ends with `_failed`, and the `ok` field of the event is computed from it.
4. **Implement it in the host adapter**. `bindTerminalRas()` hands the whole adapter to `createRecovery()`, so the new field is passed in automatically and only needs to be implemented on the host side.
5. **Check the summary logic on the server**. When `packages/core/observation/application/ras-events.ts` summarizes a task, it decides whether the recovery succeeded by the action type and the stage. Count the new action as success only if it can prove that the task has recovered; otherwise exclude it, as `interrupted` is excluded.
6. **Add unit tests**. In `test/UT/apps/client/opencode-thinking-loop.test.ts`, verify the success receipt and the failure receipt of the new action with action stand-ins.

## 3. Example: add summary recovery for abnormal answers

The prompt text in this example is decided by a configuration switch, so the function returned by `createRecovery()` gets one more parameter. The condition checks, the notification, the interruption and the receipts all follow the existing flow; see [Reuse the existing recovery mechanism](#2-reuse-the-existing-recovery-mechanism).

Add the strategy function below in `apps/client/src/capabilities/ras/recovery-prompt.ts`. The existing prompt continues to be used as the default behavior for other scenarios.

```ts
import type { Finding } from './terminal-thinking';

export function recoveryPrompt(finding: Finding, summarizeOutput: boolean): string {
  const prefix = 'Agent Insight RAS ' + finding.level;
  if (finding.channel === 'llm_output') {
    return prefix + (summarizeOutput
      ? ' 已中断异常回答。请只用已有结果，按「已完成」「待确认」各写一句。若需要新操作，先说明并等待用户确认。'
      : ' 已中断异常回答。请简要说明已完成的内容，避免重复输出。');
  }
  return prefix + ' 已中断重复推理。请基于已有证据继续，明确列出不确定项，避免重复核对。';
}
```

Import `recoveryPrompt` in `terminal-recovery.ts`. At the end of the parameter list of the function that `createRecovery()` returns, add `summarizeOutput = false`, after the authorization function `authorized`. The answer channel `llm_output` in this example always takes the path that interrupts the whole call and then submits a prompt. The action order on that path stays unchanged, as follows.

1. After an anomaly is hit, it first goes into the local persistent queue. Then the following are checked in turn: whether this anomaly has already been handled, whether the authorization is still valid, whether the attempt is still in progress, whether the same session has an intervention in progress, and whether the five interventions allowed per execution have been used up. If any check fails, this intervention ends.
2. Send a notification as configured. Then check the authorization again and try to interrupt: record `interrupted` only after both the response of the native interface and the interruption event of the same session have been confirmed. If the authorization has been revoked, the target has already switched, or the interruption did not succeed, record `action_failed` and end this intervention.
3. After the interruption is confirmed, check the authorization a third time; when it fails, record `recovery_failed`. When it passes, call `adapter.steer(id, recoveryPrompt(finding, summarizeOutput))` through the existing adapter, and keep the existing failure handling and the `recovery_sent` / `recovery_failed` receipts. Only after the prompt has been submitted is the anomaly marked as handled. The notification result and the recovery result are recorded separately.
4. In `bindTerminalRas()` in `apps/client/src/bootstrap/terminal-ras.ts`, read the switch from the snapshot loaded in this run, and pass `settings.recovery?.summarize_output === true` as the value of the new parameter above. The evidence enqueueing and the observer identity check continue to be used: `recover` first waits for the `anomaly` event to be written to the queue, and then checks `active()`. After a configuration change or an observer rebuild, `active()` returns `false` and this intervention stops.

Which strategy is used is decided by the trusted configuration and the existing `Finding.channel`. Keep the prompt content a fixed template that contains neither raw trajectories nor credentials. If different faults are handled by different handlers, explicitly register the patterns each handler can handle and its action capabilities, and always reuse the native session identity check and the execution budget.

### 3.1 How to limit the strategy to one new fault

The switch in the current example applies to the answer channel, so all the existing abnormal answers on that channel are within its scope. If the new switch applies only to one new fault, check both the stable `finding.fault` and `channel` in `recoveryPrompt()`, and let other anomalies take the original branch. First confirm whether the new detector allows intervention. The monitor calls `actions.recover()` for every alert, so an alert-only detector must return directly by fault type in `recover` in `bindTerminalRas()`; see the section "Connect the alert to the real terminal" in [RAS detector development](develop-ras-detector.md). A pattern that needs actions must explicitly register its available actions and receipts, and add the matching mappings for the validation in `terminalEvent()`, `anomalyKind`, `actionTypes` and the action stages. Persistence and the authorization check are done once by `recover` in `bindTerminalRas()`, so the detector does not need to repeat them. Unit tests must cover at least these three cases: "the target fault is hit", "other faults on the same channel use the old prompt" and "alert only, no action". When an interruption has not been confirmed, it must not trigger a subsequent request.

## 4. Configuration and release

The following are the places to change for the new switch `recovery.summarize_output`. See [Make the field pass conversion and validation and reach the executor](#41-make-the-field-pass-conversion-and-validation-and-reach-the-executor) for the exact changes.

1. In `RasGlobalConfig.recovery` (the type definition) in `packages/core/foundation/device-management/ras-capability-service.ts`, add the backward-compatible optional boolean field `summarize_output`, and set its default to `false` in `adapters/ras/builtin-defaults.json` (the default data).
2. In the recovery section of `adapters/ras/ras-configuration.ts`, register `recovery.summarize_output` and complete the two-way conversion between `flattened()` and `nestedRasConfig()`. If this optional field is missing, do not write it into the override values; the default `false` is used after merging. Update the boundary validation in `apps/server/src/controllers/foundation/device-management/ras-capabilities.ts` and the matching OpenAPI field. An old snapshot without the field keeps the original recovery behavior. A value of the wrong type should be rejected.
3. Show this field in the device configuration section; it takes effect only for runtimes that have this recovery action. Update the Chinese and English dictionaries and the field text in the interface. Release the API, Web app, device client and installer, sync the configuration to the isolated device, and confirm that the reference and version in `ras_loaded` match this run. First run a baseline with the switch off, then turn it on for the comparison.

### 4.1 Make the field pass conversion and validation and reach the executor

1. **Register the default and the page field**. Add `"summarize_output": false` to `recovery.global` in `builtin-catalog.json` and to `recovery` in `builtin-defaults.json`. Append the object below to the `fields` array of the recovery section in `ras-configuration.ts`. The device page `ClientRasConfiguration.tsx` renders by schema. Filter this field out for non-OpenCode platforms, and restrict the platform at the save entry point as described in [Limit the setting to supported platforms](#42-limit-the-setting-to-supported-platforms).

```ts
{ key: 'recovery.summarize_output', type: 'boolean',
  label: 'OpenCode output summary', labelZh: 'OpenCode 回答摘要恢复' }
```

By default, `fieldLabel()` on the page looks up the dictionary only for detector fields. Add `if (field.key === 'recovery.summarize_output') return t('platform.clientRasConfiguration.summarizeOutput');` for this key, and register the two labels below in `apps/web/src/i18n/zh.json` and `en.json` respectively.

Before:

```ts
  function fieldLabel(field: RasField) {
    if (field.key.startsWith('detectors.')) {
```

After:

```ts
  function fieldLabel(field: RasField) {
    if (field.key === 'recovery.summarize_output') return t('platform.clientRasConfiguration.summarizeOutput');
    if (field.key.startsWith('detectors.')) {
```

```json
"platform.clientRasConfiguration.summarizeOutput": "OpenCode 回答摘要恢复"
```

```json
"platform.clientRasConfiguration.summarizeOutput": "OpenCode output summary"
```

2. **Complete the two-way conversion**. Insert the spread below before `...entries,` in `flattened()`. If this optional field is missing, do not write it into the override values; the default `false` is used after merging.

```ts
...(config.recovery.summarize_output === undefined ? [] :
  [['recovery.summarize_output', config.recovery.summarize_output] as const]),
```

In the `recovery` returned by `nestedRasConfig()`, keep the original notification fields and append `summarize_output: flat['recovery.summarize_output'] === true`. If you write a missing value as an override, it breaks the merging of old configurations.

3. **Server boundary validation**. In `change()` in `ras-capabilities.ts`, add `if ('summarize_output' in recovery && typeof recovery.summarize_output !== 'boolean') invalid();` before `result.config` is constructed. Append `...(typeof recovery.summarize_output === 'boolean' && { summarize_output: recovery.summarize_output })` to the `recovery` object in the result, so that the controller does not drop this value. In the OpenAPI file `apps/server/rest-interfaces/foundation/device-management/ras-capabilities.openapi.json`, add `"summarize_output": {"type":"boolean"}` to the properties at the same level as `notify_user_on_warning`, and keep the field optional.

4. **Pass it to the executor**. At the end of the parameter list of the function that `createRecovery()` returns, use `authorized = () => true, summarizeOutput = false`. Replace the whole original `const sent = ...` statement with `const sent = await adapter.steer(id, recoveryPrompt(finding, summarizeOutput)).catch(() => false);`. In `bindTerminalRas()` in `apps/client/src/bootstrap/terminal-ras.ts`, keep the enqueue confirmation and the `active()` check at the beginning of `recover`, and replace the content from `const settings` to `await recovery(...);` with the code below. The fifth argument is still the authorization function; here it is `active`.

```ts
const settings = config as { recovery?: {
  notify_user_on_warning?: boolean; summarize_output?: boolean;
} };
await recovery(finding, current, actions.record,
  settings.recovery?.notify_user_on_warning !== false,
  active, settings.recovery?.summarize_output === true);
```

### 4.2 Limit the setting to supported platforms

`sections` and `fields` in `ras-configuration.ts` are generated when the module loads and are shared by all platforms. When you change `nativeRasSchema(platform)`, filter only a cloned return value; do not modify the shared arrays directly.

1. **Filter the fields by platform**. Change the original `sections: structuredClone(sections)` to a version that filters the fields by platform.

Before:

```ts
  return { platform, configVersion: version, title: titles[platform], defaults: flattened(builtinDefaults), sections: structuredClone(sections) };
```

After:

```ts
  return { platform, configVersion: version, title: titles[platform], defaults: flattened(builtinDefaults), sections: structuredClone(sections).map(section => ({ ...section, fields: section.fields.filter(field => platform === 'opencode' || field.key !== 'recovery.summarize_output') })) };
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

In the regression tests, read the schemas of `opencode`, `openjiuwen` and `xiaoo` separately; the new field should not appear in the last two. Submitting the field for an unsupported platform should be rejected, while saving and syncing the existing configuration should still succeed.

## 5. Acceptance

From the repository root, first verify the strategy selection, then extend the existing regression tests to verify authorization revocation, timeouts, old sessions, duplicate notifications and failure receipts with action stand-ins. The two inline scripts below pass when they print nothing.

```bash
node --import tsx --input-type=commonjs - <<'JS'
const assert = require('node:assert/strict');
const { recoveryPrompt } = require('./apps/client/src/capabilities/ras/recovery-prompt.ts');
const finding = { level: 'L1', channel: 'llm_output' };
assert.match(recoveryPrompt(finding, true), /已完成.*待确认/);
assert.match(recoveryPrompt(finding, false), /简要说明/);
assert.match(recoveryPrompt({ ...finding, channel: 'llm_reasoning' }, true), /基于已有证据继续/);
JS
node --import tsx --test test/UT/apps/client/opencode-thinking-loop.test.ts test/UT/apps/client/device-control.test.ts test/UT/core/observation/observation-ras-events.test.ts
```

### 5.1 Verify the actions with the real scheduling function

The test below replaces the terminal I/O, while the configuration conversion, the intervention budget and the event validation go through the real code. Enqueueing anomalies is the plugin's responsibility and needs to be verified separately on a real machine. The intervention budget is maintained by the current `createRecovery()` instance. It records the handled anomalies per session: each anomaly is intervened on only once, each execution is automatically intervened on at most five times, and only the most recent 256 sessions are kept. After a process restart, you cannot conclude from this that the same anomaly will not be intervened on again. The script passes when it prints nothing.

```bash
node --import tsx --input-type=commonjs - <<'JS'
const assert = require('node:assert/strict');
const { createRecovery } = require('./apps/client/src/capabilities/ras/terminal-recovery.ts');
const { terminalEvent, validateEvent } = require('./apps/client/src/bootstrap/terminal-ras.ts');
const { nativeRasSchema, nestedRasConfig, validateRasOverrides } =
  require('./packages/core/foundation/device-management/adapters/ras/ras-configuration.ts');
const { randomUUID } = require('node:crypto');
const key = 'recovery.summarize_output';
const defaults = nativeRasSchema('opencode').defaults;
assert.equal(defaults[key], false);
assert.throws(() => validateRasOverrides({[key]:'true'}));
const config = nestedRasConfig({...defaults, [key]:true});
assert.equal(config.recovery.summarize_output, true);
const f = { anomalyId:randomUUID(), session:'s1', message:'m1', part:'p1',
  level:'L1', channel:'llm_output', fault:'text_repetition', start:0, end:100,
  mode:'suffix_cycle', count:5, threshold:5, period:10 };
async function run(stop, authorized, sent) {
  const phases=[], prompts=[];
  const recover = createRecovery({
    async notify(){ return true; },
    async stop(id){ assert.equal(id,f.session); return stop; },
    async steer(id,text){ assert.equal(id,f.session); prompts.push(text); return sent; },
  });
  const record = (finding,phase) => {
    const e = terminalEvent(finding,phase,'ras-config@1-1-demo');
    validateEvent(JSON.parse(JSON.stringify(e)));
    assert.equal(e.payload.anomaly_id,f.anomalyId);
    phases.push(phase);
  };
  for(let i=0;i<2;i++) await recover(f,()=>true,record,true,authorized,config.recovery.summarize_output);
  return {phases,prompts};
}
(async()=>{
  const ok=await run(true,()=>true,true);
  assert.deepEqual(ok.phases,['notified','interrupted','recovery_sent']);
  assert.equal(ok.prompts.length,1);
  assert.match(ok.prompts[0],/已完成.*待确认/);
  assert.deepEqual(await run(false,()=>true,true),{phases:['notified','action_failed'],prompts:[]});
  // 授权在通知前、中断前和递交提示前各检查一次，第三次不通过
  let checks=0;
  assert.deepEqual(await run(true,()=>++checks<3,true),
    {phases:['notified','interrupted','recovery_failed'],prompts:[]});
  assert.equal((await run(true,()=>true,false)).phases.at(-1),'recovery_failed');
  // 同一次执行内最多自动干预五次
  let budget=0;
  const limited=createRecovery({ async notify(){ return true; }, async stop(){ return true; },
    async steer(){ budget++; return true; } });
  for(let i=0;i<6;i++) await limited({...f,anomalyId:randomUUID()},()=>true,()=>{},true);
  assert.equal(budget,5);
  // 带 Steering 桥接的推理通道：第三次异常时安全结束，不再递交提示
  const cuts=[], queued=[], phases=[];
  const bridge=createRecovery({ async notify(){ return true; }, async stop(){ return true; }, async steer(){ return true; },
    steering:{ cut(id,msg,final){ cuts.push(!!final); return true; },
      queue(id,entry){ queued.push(entry.text); entry.deliver(true); return true; } } });
  const record=(finding,phase)=>{
    validateEvent(JSON.parse(JSON.stringify(terminalEvent(finding,phase,'ras-config@1-1-demo'))));
    phases.push(phase);
  };
  for(let i=0;i<3;i++) await bridge({...f,channel:'llm_reasoning',anomalyId:randomUUID()},()=>true,record,false);
  assert.deepEqual(cuts,[false,false,true]);
  assert.equal(queued.length,2);
  assert.deepEqual(phases,['interrupted','recovery_sent','interrupted','recovery_sent','interrupted','safe_stopped']);
})().catch(e=>{ console.error(e); process.exitCode=1; });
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
    "detectors.llm_thinking_loop.enabled": true,
    "detectors.llm_thinking_loop.detection_start_chars": 100,
    "detectors.llm_thinking_loop.window_max_chars": 100,
    "detectors.llm_thinking_loop.loop_repeat_threshold": 5,
    "detectors.llm_thinking_loop.semantic_content_enabled": false,
    "recovery.summarize_output": true,
    "recovery.notify_user_on_warning": true
  },
  "sync": true
}
```

5. After saving, make a new model call so that the plugin loads the snapshot. Compare `delivery.configRef` and `configVersion` with the local `ras-config/opencode.receipt.json`. `written` only means that the file has been written to disk; wait until `ras_loaded` of the same version appears before you judge the action. If it stops at the write step, check whether the device is online, the plugin version, the state directory of the same user, and whether there are any load errors. To resend, sync again on the page. The account interface `/v1/platform/agent-ras/config` cannot replace device overrides.

Use the low threshold above only on the test device. Use a controllable test model to emit `abcdefghij` 10 times in a row on the answer channel, and keep the generation interruptible. Have the next request return a summary of two sentences containing `已完成` (completed) and `待确认` (to be confirmed). If you find that the old call has already ended normally, rebuild an interruptible scenario. First turn the new switch off and check the old prompt in a separate new session; then turn the switch on and test in another new session. After the low-threshold verification, restore the original configuration and check the loaded version. The wait-status alert example in [RAS detector development](develop-ras-detector.md) only records events, so it cannot be used to trigger this example.

| Scenario | Evidence |
| --- | --- |
| Recovery in the same session | An anomaly of the session appears first, followed by the interruption confirmation and one recovery request receipt. The subsequent messages can be read back from the original session, contain the two summary items, and the business state meets the expectation |
| Interruption or recovery fails | The failing stage is clear, and the number of executions has an upper bound. The original evidence is kept on failure, and the operator can take over from the current state |
| Configuration change or session switch | The old observer becomes invalid. The target session and the configuration version of this run match the action dispatched |
| New task recovers on the same device | The first trial has proof of a terminal-state interruption. The same device can receive a new normal task and obtain an independent Trace and a normal result |

Scenario 005 in the repository can verify that the same device runs a task again. The command is below. It uses an isolated SQLite, ClickHouse, a browser and the real OpenCode. The terminal strategy in this example still needs same-session acceptance on a real terminal with the new configuration enabled.

```bash
# 在 Git 工作区运行，需要 Docker Compose、Chrome、OpenCode v2
# 非默认路径可设置 CORE_E2E_CHROME_PATH 和 CORE_E2E_OPENCODE_BINARY
npm ci --prefix apps/web
npm ci --prefix test/support/core-e2e
CORE_E2E_ARTIFACTS="$(mktemp -d)" CORE_E2E_CASES=005 node --test test/ST/e2e/core-e2e.test.mjs
```

Follow the `Evidence` path printed in the terminal to the `005/` directory of this run. Check `fault-report.json`, `interrupt-proof.json`, `recovery-report.json` and `reliability-evaluation.json`, and judge by the stage states in `result.json`. A skipped result, a BLOCKED result, or a score alone does not count as passing the recovery acceptance.

## Clean up

- Press `Ctrl+C` to stop the platform started in [Release to an isolated device](#52-release-to-an-isolated-device).
- In "Configuration → Client Config" on the test device, restore the original device override.
- Delete the temporary directories: `$release`, `$dev`, and the `CORE_E2E_ARTIFACTS` directory of scenario 005. `$dev/.env` contains generated credentials.

## Glossary

| Term | Meaning |
| --- | --- |
| Finding | One piece of anomaly evidence produced by a detector. It contains fields such as the session, channel and fault type `fault`. |
| Observer | The object created by `bindTerminalRas()`. It hands terminal signals to the monitor and the detectors, and records events or starts recovery through the `actions` passed in. |
| Monitor | `createRasMonitor()`. After a detector returns an alert, the monitor adds an `anomalyId`, records an `anomaly` event and then calls `actions.recover()`. |
| Action stage | The state recorded for each step of a recovery, for example `notified`, `interrupted` and `recovery_sent`. On failure, the name ends with `_failed`. |
| Intervention budget | Each anomaly is automatically intervened on only once, and each execution is automatically intervened on at most five times, including the recovery prompt. The budget is maintained by the current `createRecovery()` instance. |
| Authorization function | The fifth parameter of the function that `createRecovery()` returns. It is checked before the notification, before the interruption and before the prompt is submitted; the intervention stops when it returns `false`. |
| Snapshot | The configuration that the plugin has loaded and that is in effect in this run. Actions use only the switches in the snapshot loaded in this run. |
| Device override | The configuration differences saved per device, that is, `overrideDiff` in the request. They take precedence over the defaults. |
| Terminal adapter | `extensions/observation/agent-runtimes/opencode/terminal.ts`. It turns notifications, interruptions and recovery requests into OpenCode's native calls. |
| Steering bridge | The optional `steering` capability of `HostControl`, provided by OpenCode V2. It has `cut()` and `queue()`. When it is available, the reasoning channel and the tool channel stop only the current generation and inject a prompt in the next one. |
| Safe stop | With a Steering bridge, when the reasoning channel hits an anomaly for the third time in a row, no recovery prompt is submitted. Instead the current generation is stopped, a handover note is left, and the stage is recorded as `safe_stopped`. It does not count as a successful recovery. |
