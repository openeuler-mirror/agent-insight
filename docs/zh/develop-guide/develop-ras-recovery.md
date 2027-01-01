# RAS 恢复策略开发

[文档中心](../../README.md) · [English](../../en/develop-guide/develop-ras-recovery.md)

恢复是客户端运行时的一种动作。本文说明怎样复用已有的恢复机制，并以在 OpenCode 终端新增「摘要式恢复」为例：检测到终端回答异常并确认已经中断后，向同一个会话递交一次简短的交接请求，让 Agent 基于已经完成的工作继续执行。本文另外给出独立设备试验的恢复验收流程。

开发前阅读[模块接口与依赖规则](../how-to/platform/refactor-module-boundaries.md)、[Web 开发指南](../how-to/platform/extend-web.md)及[开发与验证 RAS 检测器](../how-to/reliability/ras-detectors.md)。为新策略写清适用故障、可执行动作、成功条件、动作次数、超时和失败去向。对能修改外部状态的 Agent 工具，继续使用框架已有权限和用户批准机制。恢复提示不重放有副作用的工具调用。

## 开始前

示例在仓库根目录下运行，需要 Bash 和 Node.js 22.13+。先执行 `npm ci`，按锁文件安装依赖。请使用独立的开发环境。首次启动平台还需要可连接的 ClickHouse、Python 3.11+ 和 pip。如果已有测试平台，可以直接部署用同一提交构建的 API、Web 和客户端。目录和依赖约定见 `AGENTS.md`、[模块接口与依赖规则](../how-to/platform/refactor-module-boundaries.md)和[Web 开发指南](../how-to/platform/extend-web.md)。

## 1. 沿已确认的故障执行恢复

| 当前实现 | 接入职责 |
| --- | --- |
| `packages/core/observation/interfaces/ras-runtime.ts` | 恢复要用到的类型契约：宿主控制接口 `HostControl`、可选的 Steering 桥接和失败原因 `SteeringFailure` |
| `apps/client/src/capabilities/ras/terminal-recovery.ts` 的 `createRecovery()` | 入参是 `HostControl`。维护干预预算，选择通知、中断、递交恢复提示、安全结束，并记录动作回执 |
| `extensions/observation/agent-runtimes/opencode/terminal.ts` 与 `steering.ts` | 适配当前会话的原生通知、中断确认与恢复请求。中断同时需要肯定响应和匹配的终态事件。OpenCode V2 另外提供 Steering 桥接，可以只停止本轮生成，并在下一轮注入提示 |
| `apps/client/src/bootstrap/opencode-plugin.ts` | 加载有效的配置快照后调用 `bindTerminalRas()`；配置变化时让旧的观察器失效 |
| `apps/client/src/bootstrap/terminal-ras.ts` 的 `bindTerminalRas()` | 只有确认异常证据已经持久化到队列，并且当前观察器仍然有效，才允许发出动作。检测器、恢复和事件构造在这里绑定到一起 |
| `apps/client/src/bootstrap/terminal-ras.ts` 的 `terminalEvent()` | 把动作阶段转换成受限的 RAS 事件，这些事件共用异常 ID、Trace 锚点和版本 |
| `packages/core/observation/adapters/ras-event-records.ts` 与 Trace 页面 | 验证动作回执、Trace 归属和读回 |
| `test/ST/e2e/core-e2e-005.mjs` | 首任务中断后，同一设备独立执行新的正常任务，验证设备恢复服务 |

终端的 `recovery_sent` 表明恢复请求已经被接收。要验收任务是否已经恢复，还要读取同一会话中恢复之后的回复和终态。独立设备试验走的是另一条路径：检查确认首任务已经被中断之后，再在同一客户端创建一个新任务。两个任务各有独立的任务 ID、会话 ID 和 Trace ID。

## 2. 复用已有的恢复机制

恢复由三部分组成。`strategies` 为每种故障给出提示文字，`HostControl` 描述宿主能执行的动作，`createRecovery()` 按固定的顺序检查条件并调用宿主。新增恢复能力时，多数情况只需要增加策略条目或调整宿主适配器；条件检查、干预预算和动作回执由执行器统一提供，可以直接复用。后面的示例只定制回答通道的提示文字，用的就是这种方式。

### 2.1 策略映射、宿主控制接口与执行器的关系

| 组成 | 位置 | 作用 |
| --- | --- | --- |
| `strategies` | `apps/client/src/capabilities/ras/terminal-recovery.ts` | 故障到提示文字的映射。键是故障类型 `fault` 或模式 `mode`，值是标签和指令。标签出现在通知和提示的开头，指令告诉 Agent 怎样继续 |
| `HostControl` | `packages/core/observation/interfaces/ras-runtime.ts` | 宿主控制接口。必须实现 `notify()`、`stop()` 和 `steer()`，可以选择提供 `steering` |
| `createRecovery()` | `apps/client/src/capabilities/ras/terminal-recovery.ts` | 恢复执行器。入参是 `HostControl`，返回的函数按固定的顺序完成检查、通知、中断、递交提示和记录回执 |
| `bindTerminalRas()` | `apps/client/src/bootstrap/terminal-ras.ts` | 把三者接到一起：用宿主适配器创建执行器，等异常证据写入队列之后才调用执行器 |

执行器每处理一条告警，先检查这几项：这个异常是否已经处理过，授权是否有效，本次尝试是否仍在进行，同一会话是否有干预正在进行，本次执行的干预次数是否已经用完。任何一项不通过，这次干预就结束。通过以后查策略映射，再按宿主能力选择路径。策略映射的写法如下。

```ts
    const [label, instruction] = strategies[finding.mode ?? finding.fault] ??
      ['重复生成', '请基于已有证据继续，明确列出不确定项，避免重复核对。'];
```

告警带有 `mode` 时按 `mode` 查找，否则按 `fault` 查找。没有登记的故障使用后面的默认提示，所以新检测器即使没有登记策略，也会按默认提示执行恢复。只告警的故障不能走到这里，要在 `bindTerminalRas()` 的 `recover` 中按故障类型直接返回。

### 2.2 为新增故障配置恢复策略

1. **核对检测器发出的 `fault` 和 `mode`**。策略表按这两个字段查找，检测器返回的证据必须与策略表的键一致。
2. **登记策略条目**。在 `strategies` 中加一行，键与 `fault` 或 `mode` 相同，值是标签和指令。指令是固定的模板，只描述应该怎样继续，不包含原始轨迹和凭据。登记之后，通知、提示文字、干预预算和回执都由执行器处理，不需要修改执行器。
3. **让事件通过校验**。`terminalEvent()` 对故障类型、级别和字段有白名单，新故障要加入白名单并补充字段校验，否则告警在构造事件时就会被拒绝。做法见 [RAS 检测器开发](develop-ras-detector.md)的「让告警通过出站校验」一节。
4. **决定是否发起动作**。需要恢复的故障，完成上面三步后就会按登记的策略执行。只告警的故障，在 `recover` 开头直接返回。

工具通道的故障和回答、推理通道的故障共用同一张策略表。

### 2.3 适配不同 Agent 的恢复能力

宿主的能力差异体现在 `HostControl` 的实现上，执行器不针对具体的 Agent 写分支。为一个 Agent 运行时适配恢复能力时，按下面的顺序做。

1. **实现必需的三个方法**。`notify(message, session)` 向用户显示提示；宿主没有提示能力时返回 `false`，执行器会记录 `notify_failed` 并继续。`stop(session)` 中断当前生成，只有确认已经中断之后才能返回 `true`。`steer(session, text)` 向同一个会话递交恢复提示，返回宿主是否已经接收。
2. **按需提供 `steering`**。不提供时，所有通道都走「通知、中断、递交提示」这条路径。提供时，推理通道和工具通道改为只停止本轮生成，并在下一轮注入提示；回答通道仍走原来的路径。
3. **把适配器交给 `bindTerminalRas()`**。适配器还要提供 `judge()`，供 L3 检测使用。`bindTerminalRas()` 负责等待证据写入队列、检查观察器是否仍然有效，然后才调用执行器。

OpenCode 的实现可以作为参照，位于 `extensions/observation/agent-runtimes/opencode/terminal.ts` 的 `openCodeTerminal()`。它的 `stop()` 要等原生接口返回肯定的响应，并且收到同一会话的中断事件，才返回 `true`；`steer()` 只在中断确认之后有效。OpenCode V2 在原生接口支持时另外创建 `steering`，V1 不提供，所以两个版本走的路径不同。

### 2.4 新增恢复动作

现有的动作有四种：通知用户 `notify_user`、中断输出 `abort_stream`、注入提示 `push_steering` 和安全结束 `safe_stop`，它们与动作阶段的对应关系写在 `terminalEvent()` 中。要增加一种新动作，依次修改下面几处，并保持「证据先持久化，再检查授权和预算，最后执行并记录回执」的顺序。

1. **扩展 `HostControl`**。在 `ras-runtime.ts` 中给 `HostControl` 增加一个可选方法，写法参照 `steering`，让不支持这个动作的宿主不必实现。
2. **在 `createRecovery()` 中调用**。在合适的路径上调用新方法。调用前沿用对 `authorized()`、`current()` 和干预预算的检查，调用后用 `record()` 记录结果。宿主没有提供这个方法时，走原有的路径。
3. **登记动作阶段**。在 `terminal-thinking.ts` 的 `terminalPhases` 中加入新的阶段名，并在 `terminalEvent()` 的 `action` 映射中加入对应的动作类型。失败阶段的名称以 `_failed` 结尾，事件中的 `ok` 字段据此计算。
4. **在宿主适配器中实现**。`bindTerminalRas()` 把整个适配器交给 `createRecovery()`，新增的字段会自动传入，只需要在宿主一侧实现。
5. **检查服务端的汇总逻辑**。`packages/core/observation/application/ras-events.ts` 汇总任务时，按动作类型和阶段判断恢复是否成功。新动作只有在能够证明任务已经恢复时才计为成功，否则要像 `interrupted` 一样排除在外。
6. **补充单元测试**。在 `test/UT/apps/client/opencode-thinking-loop.test.ts` 中用动作替身验证新动作的成功回执和失败回执。

## 3. 示例：为回答异常增加「摘要式恢复」

本例的提示文字由设备配置的开关决定，所以给 `createRecovery()` 返回的函数增加一个参数；条件检查、通知、中断和回执都沿用原有的流程，见[复用已有的恢复机制](#2-复用已有的恢复机制)。

在 `apps/client/src/capabilities/ras/recovery-prompt.ts` 中新增下面这个策略函数。原有的提示继续使用，作为其他场景的默认行为。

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

在 `terminal-recovery.ts` 中导入 `recoveryPrompt`。在 `createRecovery()` 返回函数的参数末尾加上 `summarizeOutput = false`，排在授权函数 `authorized` 之后。本例的回答通道 `llm_output` 始终走「中断整个调用，再递交提示」的路径，这条路径的动作顺序保持不变，如下所示。

1. 异常命中后，先进入本机的持久队列。然后依次检查：这个异常是否已经处理过，授权是否仍然有效，本次尝试是否还在进行，同一会话是否有正在进行的干预，以及本次执行的干预次数是否已经用完五次。任何一项不通过，都结束这次干预。
2. 按配置发送通知。然后再次检查授权，并尝试中断：等原生接口的响应和同一会话的中断事件都确认之后，才记录 `interrupted`。如果授权已撤销、目标已经切换，或者中断没有成功，就记录 `action_failed`，并结束这次干预。
3. 中断确认后第三次检查授权，未通过时记录 `recovery_failed`。通过后用已有适配器调用 `adapter.steer(id, recoveryPrompt(finding, summarizeOutput))`，保留原有的失败捕获及 `recovery_sent` / `recovery_failed` 回执。递交成功后，这个异常才记为已处理。通知结果和恢复结果分别记录。
4. 在 `apps/client/src/bootstrap/terminal-ras.ts` 的 `bindTerminalRas()` 中，从本次已经加载的快照里读取开关，把 `settings.recovery?.summarize_output === true` 作为上面新增参数的值传入。证据入队和观察器身份检查继续沿用：`recover` 先等待 `anomaly` 事件写入队列，再检查 `active()`。配置换版或观察器重建后，`active()` 返回 `false`，本次干预停止。

采用哪一种策略，由受信配置和已有的 `Finding.channel` 决定。提示内容保持为固定的模板，不包含原始轨迹和凭据。如果不同的故障交给不同的处理器处理，要显式登记每个处理器可以处理的模式和动作能力，并始终复用原生的会话身份核对和执行预算。

### 3.1 如何限定到某一种新故障

当前示例的开关按回答通道生效，这个通道上原有的回答异常都在它的作用范围内。如果新开关只适用于某一种新故障，在 `recoveryPrompt()` 中同时检查稳定的 `finding.fault` 和 `channel`，让其他异常仍走原来的分支。先确认新的检测器是否允许干预。监视器对每条告警都会调用 `actions.recover()`，所以只告警的检测器要在 `bindTerminalRas()` 的 `recover` 中按故障类型直接返回，做法见[RAS 检测器开发](develop-ras-detector.md)的「将告警接进真实终端」一节。需要执行动作的模式，必须明确登记可用的动作和回执，为 `terminalEvent()` 的校验、`anomalyKind`、`actionTypes` 和动作阶段添加对应的映射。持久化和授权检查由 `bindTerminalRas()` 的 `recover` 统一完成，不需要在检测器里重复。单元测试至少包含下面三项：「目标故障命中」「同通道其他故障沿用旧提示」「仅告警不发动作」。中断未经确认时，不能触发后续的请求。

## 4. 配置与发布

以下是新增开关 `recovery.summarize_output` 要改的位置，具体修改见 [逐个检查字段是否传到执行器](#41-逐个检查字段是否传到执行器)。

1. 在 `packages/core/foundation/device-management/ras-capability-service.ts` 的 `RasGlobalConfig.recovery`（类型定义）增加向后兼容的可选布尔字段 `summarize_output`，并在 `adapters/ras/builtin-defaults.json`（默认数据）设置默认 `false`。
2. 在 `adapters/ras/ras-configuration.ts` 的恢复区登记 `recovery.summarize_output`，补齐 `flattened()` 和 `nestedRasConfig()` 之间的双向转换。如果这个可选项缺失，就不要把它写入覆盖值，合并后使用默认值 `false`。同步修改 `apps/server/src/controllers/foundation/device-management/ras-capabilities.ts` 的边界校验和相应的 OpenAPI 字段。旧快照缺少这个字段时，沿用原来的恢复行为。类型填错时应当被拒绝。
3. 在设备配置区显示这个字段，它只对具备这种恢复动作的运行时生效。同步修改中英文词典和界面上的字段文案。发布 API、Web、设备客户端和安装器，给隔离设备同步配置，并确认 `ras_loaded` 中的引用和版本与本次运行对应。先在关闭开关的情况下跑一遍基线，再打开开关做对照。

### 4.1 逐个检查字段是否传到执行器

1. **登记默认值和页面字段**。在 `builtin-catalog.json` 的 `recovery.global` 和 `builtin-defaults.json` 的 `recovery` 各加入 `"summarize_output": false`。在 `ras-configuration.ts` 的 recovery 区的 `fields` 数组中追加下面的对象。设备页面 `ClientRasConfiguration.tsx` 按 schema 渲染。对非 OpenCode 平台过滤掉这个字段，并在保存入口限制平台，做法见 [限制设备配置的适用平台](#42-限制设备配置的适用平台)。

```ts
{ key: 'recovery.summarize_output', type: 'boolean',
  label: 'OpenCode output summary', labelZh: 'OpenCode 回答摘要恢复' }
```

页面的 `fieldLabel()` 默认只为检测器字段查词典。为这个键加上 `if (field.key === 'recovery.summarize_output') return t('platform.clientRasConfiguration.summarizeOutput');`，并在 `apps/web/src/i18n/zh.json` 和 `en.json` 中分别登记下面两个标签。

修改前：

```ts
  function fieldLabel(field: RasField) {
    if (field.key.startsWith('detectors.')) {
```

修改后：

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

2. **补齐双向转换**。在 `flattened()` 的 `...entries,` 之前插入下面的展开项。如果这个可选项缺失，就不要把它写入覆盖值；合并后使用默认值 `false`。

```ts
...(config.recovery.summarize_output === undefined ? [] :
  [['recovery.summarize_output', config.recovery.summarize_output] as const]),
```

在 `nestedRasConfig()` 返回的 `recovery` 中保留原有的通知字段，追加 `summarize_output: flat['recovery.summarize_output'] === true`。如果把缺失的值写成覆盖项，会破坏旧配置的合并。

3. **服务端边界校验**。在 `ras-capabilities.ts` 的 `change()` 中，构造 `result.config` 之前加上 `if ('summarize_output' in recovery && typeof recovery.summarize_output !== 'boolean') invalid();`。在结果的 `recovery` 对象中追加 `...(typeof recovery.summarize_output === 'boolean' && { summarize_output: recovery.summarize_output })`，防止控制器丢弃这个值。更新 OpenAPI 文件 `apps/server/rest-interfaces/foundation/device-management/ras-capabilities.openapi.json`：在 `notify_user_on_warning` 同级的 properties 中新增 `"summarize_output": {"type":"boolean"}`，并保持该字段可选。

4. **传到执行器**。在 `createRecovery()` 返回函数的参数列表末尾，使用 `authorized = () => true, summarizeOutput = false`。把原来整段 `const sent = ...` 替换成 `const sent = await adapter.steer(id, recoveryPrompt(finding, summarizeOutput)).catch(() => false);`。在 `apps/client/src/bootstrap/terminal-ras.ts` 的 `bindTerminalRas()` 中，`recover` 开头的入队确认和 `active()` 检查保持不变，把从 `const settings` 到 `await recovery(...);` 的内容替换为下面的代码。第 5 个参数仍然是授权函数，这里传入 `active`。

```ts
const settings = config as { recovery?: {
  notify_user_on_warning?: boolean; summarize_output?: boolean;
} };
await recovery(finding, current, actions.record,
  settings.recovery?.notify_user_on_warning !== false,
  active, settings.recovery?.summarize_output === true);
```

### 4.2 限制设备配置的适用平台

`ras-configuration.ts` 中的 `sections` 和 `fields` 在模块加载时生成，由所有平台共用。修改 `nativeRasSchema(platform)` 时，只在克隆后的返回值中做过滤，不要直接修改共享的数组。

1. **按平台过滤字段**。把原来的 `sections: structuredClone(sections)` 改为按平台过滤字段的写法。

修改前：

```ts
  return { platform, configVersion: version, title: titles[platform], defaults: flattened(builtinDefaults), sections: structuredClone(sections) };
```

修改后：

```ts
  return { platform, configVersion: version, title: titles[platform], defaults: flattened(builtinDefaults), sections: structuredClone(sections).map(section => ({ ...section, fields: section.fields.filter(field => platform === 'opencode' || field.key !== 'recovery.summarize_output') })) };
```

如果同时开发检测和恢复，要依次应用两项过滤，并让它们共用同一次保存校验。

2. **在保存入口校验平台**。在 `adapters/ras/device-configuration-storage.ts` 的 `save()` 中，保留 `validateRasOverrides(input.overrideDiff)`，紧接着检查传入的键是否都在该平台实际暴露的字段集合里。这样，即使直接调用保存接口，也绕不过页面上的限制。

```ts
const allowed = new Set(nativeRasSchema(platform).sections.flatMap(
  section => section.fields.map(field => field.key)));
if (Object.keys(input.overrideDiff).some(key => !allowed.has(key))) {
  throw deviceManagementError('DEVICE_CONFIGURATION_INVALID_OVERRIDE',
    'invalid-input', 'Unsupported device configuration field.');
}
```

回归测试中，分别读取 `opencode`、`openjiuwen` 和 `xiaoo` 的 schema，后两个平台的 schema 中不应出现新增的字段；向不支持的平台提交这个字段时应被拒绝；原有配置的保存和同步仍然成功。

## 5. 验收

先在仓库根目录验证策略选择，再扩展现有的回归测试，用动作替身验证授权撤销、超时、旧会话、重复通知和失败回执。下面两段内联脚本没有输出就表示通过。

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

### 5.1 用真实调度函数验证动作

下面的测试替换了终端 I/O，配置转换、干预预算和事件校验则走实际代码。异常入队由插件负责，需要在真机上另行验证。干预预算由当前的 `createRecovery()` 实例维护：它按会话记录已经处理过的异常，同一个异常只干预一次，每次执行最多自动干预五次，并且只保留最近 256 个会话的记录。进程重启后，不能据此认为同一个异常不会被重复干预。脚本没有输出就表示通过。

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

### 5.2 发布到隔离设备

在真机上验收，还需要 Linux 或 macOS 的测试账号、OpenCode 和浏览器。

1. 在仓库根目录执行下面的构建。第一条构建命令只检查 OpenCode 插件能否打包；第二条生成一个完整的发布目录，其中包含常驻客户端。请使用全新的路径，以免源码启动时复用旧的 `manifest.json`。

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

2. 编辑这份临时配置：把 `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` 设为上一步打印的绝对路径；填入隔离环境的 `CLICKHOUSE_URL`、库名和凭据；事务库可以使用默认的 SQLite。如果设备在另一台主机上，按部署指南配置一个设备可以访问的 `PLATFORM_PUBLIC_URL`。然后运行 `AGENT_INSIGHT_ENV_FILE="$dev/.env" bash scripts/start-source.sh "$dev"`。等待建表完成、API 就绪和 Web 启动，然后默认在 `http://127.0.0.1:4311` 登录。
3. 按[客户端安装与接入](../how-to/platform/client-install.md)，在 Linux 或 macOS 的测试账号下安装常驻客户端和 OpenCode 采集器。两者要使用同一个用户和同一个 `AGENT_INSIGHT_HOME`。先在「配置 → 客户端配置」（`/accessconfig/client`）确认设备在线，并且已经上报了 OpenCode。重新安装后要重启 OpenCode；如果是 v2 后台服务，在它空闲时执行 `opencode service restart`。
4. 在该设备的 OpenCode 配置页面中保存并同步。打开浏览器的网络面板，核对 `GET /v1/platform/reliability/config-schemas/opencode` 的返回中有新增的字段。从 `GET /v1/platform/reliability/clients/{clientId}/config?platform=opencode` 的返回中读取 `revision`、`effectiveConfig` 和 `fieldSources`。页面向同一个地址发送 PUT 请求，下面是一个请求示例，适用于**没有其他覆盖的独立设备**。把示例中的 0 换成刚才读到的修订号。`overrideDiff` 会替换整份设备覆盖，所以已有的覆盖要一并写进去。如果保存时发生冲突，重新读取后再保存。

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

5. 保存后，再发起一次新的模型调用，让插件加载快照。把 `delivery.configRef`、`configVersion` 与本机的 `ras-config/opencode.receipt.json` 对照。`written` 只表示文件已经写入磁盘；要等到出现相同版本的 `ras_loaded`，再判定动作。如果停在了写盘这一步，检查设备是否在线、插件版本、同一用户的状态目录，以及有没有加载错误。需要重新发送时，在页面上重新同步。账号接口 `/v1/platform/agent-ras/config` 不能代替设备覆盖。

上面的低阈值只在测试设备上使用。用可控的测试模型在回答通道连续输出 10 次 `abcdefghij`，并让这次生成保持可中断。下一次请求返回两句包含「已完成」「待确认」的摘要。如果观察到旧的调用已经正常结束，就要重新构造一个可中断的场景。先关闭新开关，在一个独立的新会话中检查旧提示；再打开开关，换另一个新会话测试。低阈值验证结束后，恢复原来的配置，并核对加载的版本。[RAS 检测器开发](develop-ras-detector.md)中的等待状态告警示例只记录事件，不能用它触发本例。

| 场景 | 证据 |
| --- | --- |
| 同会话恢复 | 先出现该会话的异常，再出现中断确认和一次恢复请求的回执。后续消息能从原会话读回，包含两项摘要，业务状态符合预期 |
| 中断或恢复失败 | 出错的阶段明确，执行次数有上限。失败时保留原有的证据，操作员可以从当前状态接手 |
| 配置变动或会话切换 | 旧观察器失效。目标会话及本次配置版本与派发的动作匹配 |
| 同设备新任务恢复 | 首次试验有终态中断证明。同一设备能接收新的正常任务，取得独立 Trace 与正常结果 |

仓库中的场景 005 可以验证同一设备再次执行任务，命令如下。它使用隔离的 SQLite、ClickHouse、浏览器和真实的 OpenCode。本例的终端策略，仍然需要在启用了新配置的真机终端上做同会话验收。

```bash
# 在 Git 工作区运行，需要 Docker Compose、Chrome、OpenCode v2
# 非默认路径可设置 CORE_E2E_CHROME_PATH 和 CORE_E2E_OPENCODE_BINARY
npm ci --prefix apps/web
npm ci --prefix test/support/core-e2e
CORE_E2E_ARTIFACTS="$(mktemp -d)" CORE_E2E_CASES=005 node --test test/ST/e2e/core-e2e.test.mjs
```

按终端打印的 `Evidence` 路径进入本次运行的 `005/` 目录。核对 `fault-report.json`、`interrupt-proof.json`、`recovery-report.json` 和 `reliability-evaluation.json`，并以 `result.json` 中各阶段的状态来判定。结果为跳过、BLOCKED，或者只有分数，都不能算作恢复验收通过。

## 清理

- 按 `Ctrl+C` 停止 [发布到隔离设备](#52-发布到隔离设备)中启动的平台。
- 在测试设备的「配置 → 客户端配置」中恢复原来的设备覆盖。
- 删除临时目录：`$release`、`$dev`，以及场景 005 的 `CORE_E2E_ARTIFACTS` 目录。`$dev/.env` 含有生成的凭据。

## 术语

| 术语 | 含义 |
| --- | --- |
| Finding | 检测器产生的一条异常证据，包含会话、通道、故障类型 `fault` 等字段。 |
| 观察器 | `bindTerminalRas()` 创建的对象。它把终端信号交给监视器和检测器，并通过传入的 `actions` 记录事件或发起恢复。 |
| 监视器 | `createRasMonitor()`。检测器返回告警后，监视器补上 `anomalyId`，记录 `anomaly` 事件，再调用 `actions.recover()`。 |
| 动作阶段 | 恢复过程中每一步记录的状态，例如 `notified`、`interrupted`、`recovery_sent`，失败时以 `_failed` 结尾。 |
| 干预预算 | 同一个异常只自动干预一次，每次执行最多自动干预五次，恢复提示也计入其中。预算由当前的 `createRecovery()` 实例维护。 |
| 授权函数 | `createRecovery()` 返回函数的第 5 个参数。通知前、中断前和递交提示前各检查一次，返回 `false` 时停止本次干预。 |
| 快照 | 插件本次加载生效的那份配置。动作只使用本次已加载的快照中的开关。 |
| 设备覆盖 | 按设备保存的配置差异，即请求中的 `overrideDiff`，优先于默认值。 |
| 终端适配器 | `extensions/observation/agent-runtimes/opencode/terminal.ts`。它把通知、中断和恢复请求转成 OpenCode 的原生调用。 |
| Steering 桥接 | `HostControl` 的可选能力 `steering`，由 OpenCode V2 提供，包含 `cut()` 和 `queue()`。有它时，推理通道和工具通道只停止本轮生成，并在下一轮注入提示。 |
| 安全结束 | 带 Steering 桥接时，推理通道连续第三次检测到异常，就不再递交恢复提示，而是停止本轮生成并留下一段交接说明，记录为 `safe_stopped`。它不算恢复成功。 |
