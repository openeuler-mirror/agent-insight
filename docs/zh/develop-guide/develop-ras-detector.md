# RAS 检测器开发

[文档中心](../../README.md) · [English](../../en/develop-guide/develop-ras-detector.md)

本文介绍运行时 RAS 检测的开发，包括检测器插件的扩展机制和新增检测器的示例，接入点是 OpenCode 终端的输入信号、检测器插件、配置快照和事件链路。示例实现一条规则：测试 Agent 连续三次输出同一条等待状态时，记为一条告警。这条规则只记录证据，不发起恢复。事后的故障诊断需要另外接入 `extensions/diagnosis/analyzers/` 及其诊断协议。

## 开始前

示例在仓库根目录下运行，需要 Bash 和 Node.js 22.13+。先执行 `npm ci`，按锁文件安装依赖。请使用独立的开发环境。首次启动平台还需要可连接的 ClickHouse、Python 3.11+ 和 pip。如果已有测试平台，可以直接部署用同一提交构建的 API、Web 和客户端。目录和依赖约定见 `AGENTS.md`、[模块接口与依赖规则](../how-to/platform/refactor-module-boundaries.md) 和 [Web 开发指南](../how-to/platform/extend-web.md)。

## 1. 先确定检测语义

每增加一种新的检测模式，先写清楚下面几项：稳定的 `anomalyKind`、输入事件及其单位、适用的框架、命中条件、证据锚点、告警级别，以及没有证据时如何处理。对于流式输入，要明确按会话、消息、通道和片段分流的键，设定缓存上限，并在工具边界、调用结束、重试、配置换版和断线时丢弃旧状态。另外准备正常、命中、分块和边界这几类反例。

| 当前入口 | 要核对的内容 |
| --- | --- |
| `packages/core/observation/interfaces/ras-runtime.ts` | 检测器运行时的类型契约：信号 `Signal`、检测器 `Detector`、插件 `DetectorPlugin`、证据 `Anomaly` |
| `apps/client/src/capabilities/ras/opencode-thinking-loop.mjs` | 本地增量规则 `createThinkingLoopDetector()`，由流式插件调用；故障试验运行器也使用它 |
| `apps/client/src/capabilities/ras/ras-detectors.ts` | 检测器插件工厂。每个工厂读取自己的配置，返回一个 `DetectorPlugin` |
| `apps/client/src/capabilities/ras/ras-monitor.ts` 与 `terminal-thinking.ts` | 监视器把信号分发给检测器，每次尝试只接受第一个告警；`terminalDetectors()` 自动发现 `ras-detectors.ts` 导出的全部工厂 |
| `extensions/observation/agent-runtimes/opencode/terminal.ts` | v1/v2 原生事件到归一化信号的映射 |
| `apps/client/src/bootstrap/opencode-plugin.ts` 与 `terminal-ras.ts` | 加载有效快照、调用 `bindTerminalRas()` 绑定检测器与恢复、构造规范的事件、校验本机出站队列 |
| `packages/core/foundation/device-management/ras-detector-policy.ts` | 按检测器名称校验启用的参数。设备端加载插件和服务端保存配置共用这份校验 |
| `packages/core/foundation/device-management/adapters/ras/` | 检测器目录、默认值和设备覆盖快照 |
| `packages/core/observation/application/ras-events.ts`、`adapters/ras-event-records.ts` | 事件受理、按设备任务关联、幂等和查询 |
| `apps/web/src/components/modules/observation/TraceRasDetails.tsx` 与 `apps/web/src/lib/modules/observation/trace-reliability.ts` | 故障类型、Trace 锚点和事件展示 |

只增加目录项，改变的只是供人查看的能力目录。还必须把检测器绑定到实际消费这些输入的运行时上。终端插件从 `ras-detectors.ts` 导出的工厂发现检测器；`apps/client/src/capabilities/ras/opencode-reliability.mjs` 中的隔离试验运行器是另一个接入入口。Harbor 可靠性实验里的 OpenCode 终端与终端插件走同一个入口。

## 2. 检测器插件的扩展机制

检测器以插件的形式接入运行时。框架负责把终端事件归一化成信号、按订阅分发信号、管理检测器的生命周期，并在告警产生后完成记录、持久化和恢复调度；开发者实现插件本身，以及新故障类型对应的校验和登记。下面先说明接口契约，再说明插件怎样被发现、怎样订阅信号、何时被创建和重置，最后列出双方各自的职责。

### 2.1 接口契约：Signal、DetectorPlugin 与 Anomaly

三个类型都定义在 `packages/core/observation/interfaces/ras-runtime.ts`。信号由框架产生，证据由检测器填写，插件由开发者实现。

| 契约 | 主要内容 | 由谁提供 |
| --- | --- | --- |
| `Signal` | 终端钩子归一化后的事件，按 `kind` 区分。`stream_chunk` 带通道、会话、消息、片段和文本；`after_tool_call`、`tool_exception`、`before_tool_call` 带工具名、入参和结果；`before_model_call`、`after_model_call`、`model_exception` 标记模型调用的边界和异常；`invoke_reset`、`finish` 只带会话 | 框架。`extensions/observation/agent-runtimes/opencode/terminal.ts` 把 OpenCode 的原生事件映射成信号 |
| `DetectorPlugin` | 插件的声明：名称 `name`、订阅的信号类型 `signals`、工厂 `create()` | 开发者，在 `ras-detectors.ts` 中导出 |
| `Detector` | `create()` 的返回值。`observe(signal, context)` 处理一条信号并返回证据；`reset(boundary)` 在边界处清理状态 | 开发者，每个会话一个实例 |
| `Anomaly` | 一条证据：会话、消息、片段、位置 `start` 和 `end`、通道 `channel`、级别 `level`、故障类型 `fault`，以及可选的 `mode`、`count`、`threshold`、`period` | 开发者填写业务字段，框架补上 `anomalyId` |

插件和检测器的接口定义如下。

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

证据只记录位置、计数等有界信息。工具入参和模型输出的原文只留在进程内，不要写进证据；发给平台的事件由 `terminalEvent()` 按固定的字段生成，不包含这些原文。

`observe()` 可以同步返回，也可以返回 Promise。它的第二个参数 `context` 由框架提供，有三个方法。`current()` 判断本次尝试是否仍然有效，异步检测在得出结果前要先检查它。`invalidate()` 让监视器丢弃本会话本次尝试的全部状态，快照与已处理的文本不一致时调用。`judge(evidence, prompt, allowed)` 把一段文本交给模型裁判，结论在 `allowed` 之中时返回补充了结论的证据，其余情况返回 `undefined`；L3 级别的检测使用它，调用由框架排队，单次超时 30 秒。

### 2.2 插件的自动发现

终端插件不维护检测器清单。`terminal-thinking.ts` 中的 `terminalDetectors(config)` 遍历 `ras-detectors.ts` 的全部导出，把每个导出当作工厂，用当前生效的配置调用一次。工厂返回一个 `DetectorPlugin`；规则没有启用或参数不合法时返回 `undefined`。某个工厂抛出异常时，框架输出警告并跳过它，其余检测器照常加载。

因此，`ras-detectors.ts` 只导出工厂函数，辅助函数不要加 `export`，否则会被当作工厂调用。现有的三个工厂是 `analysisParalysis()`、`thinkingLoop()` 和 `repeatedTools()`，插件名分别是 `analysis_paralysis`、`llm_thinking_loop` 和 `repeat_tool`，与配置中 `detectors` 下的键相同；`activePolicy()` 和参数校验都按这个名称读取配置。

其他运行时接入时，可以把额外的插件通过 `plugins` 参数交给 `bindTerminalRas()`。配置启用后，这些插件与自动发现的插件一起交给监视器。运行时也可以直接向观察器提交 `Signal`。

### 2.3 信号订阅

插件在 `signals` 中声明要接收的信号类型。`createRasMonitor(plugins, actions)` 创建监视器时按信号类型建立一次路由表，之后每条信号只交给订阅了该类型的插件。一个插件订阅多种类型时，要在 `observe()` 中自行判断 `signal.kind`；`repeatedTools()` 就是这样区分 `after_tool_call` 和 `tool_exception` 的。

创建监视器时会检查每个插件：`name` 不能为空，也不能与其他插件重复；`signals` 不能为空。不满足时抛出 `INVALID_RAS_DETECTOR`，整个观察器创建失败，终端插件退回到只采集、不干预的状态。所以新插件的名称必须与现有插件不同。

`before_model_call`、`before_tool_call`、`invoke_reset` 和 `finish` 标记尝试或执行的边界，由监视器处理，用来触发[生命周期](#24-生命周期)中介绍的清理。

### 2.4 生命周期

监视器在三个层级上管理检测器。

- **会话**。一个会话收到第一条信号时，监视器为每个插件调用一次 `create()`，得到这个会话的一组检测器实例。`create()` 抛出异常的插件在这个会话中被跳过，并输出警告。监视器最多同时保留 64 个会话，超出时结束最早的会话。
- **尝试**。新的模型调用开始、消息编号变化、进入工具阶段、工具阶段之后又收到流式片段、收到 `invoke_reset`，或者检测器调用了 `invalidate()`，都表示一次尝试结束。这时监视器调用每个检测器的 `reset('attempt')`，并让之前的异步结果失效。回答或推理通道的告警被接受后，本次尝试不再接受新的告警，其他检测器的迟到结果会被丢弃；工具通道按每条工具结果分别计算。
- **执行**。会话结束时收到 `finish`，或者观察器被关闭时，监视器调用 `reset('execution')` 并丢弃这组实例。需要跨尝试保留的历史可以保存在实例里，在 `reset('attempt')` 时不清除，执行结束时随实例一起丢弃；`repeatedTools()` 的工具调用历史就是这样处理的。

流式片段还按通道和片段划分。同一通道的片段编号变化时，监视器只让上一片段的异步结果失效，不调用 `reset()`；插件应当像 `streamPlugin()` 那样按通道和片段分别保存状态。单个检测器的 `observe()` 或 `reset()` 抛出异常时，监视器捕获异常并输出警告，其他检测器不受影响。

### 2.5 开发者实现的部分与框架提供的部分

| 框架已经提供 | 开发者需要实现 |
| --- | --- |
| 把 OpenCode 的原生事件归一化成 `Signal`（`terminal.ts`） | 在 `ras-detectors.ts` 中导出插件工厂，声明 `name`、`signals` 和 `create()` |
| 按订阅分发信号；为每个会话创建检测器实例；在尝试边界和执行边界调用 `reset()`；隔离单个检测器的异常 | `observe()` 中的判定逻辑和有界状态，以及 `reset()` 中的清理 |
| 告警仲裁：每次尝试只接受第一个有效告警，工具通道按每条工具结果计算；补上 `anomalyId`；丢弃迟到结果 | 填写 `Anomaly` 的业务字段，如 `fault`、`mode`、`level`、`start` 和 `end`；新模式需要扩展 `Anomaly` 类型 |
| `context.judge()` 的排队、超时和 `judge_*` 阶段的记录 | 需要模型裁判时，准备判定提示和允许的结论列表 |
| 告警持久化之后才允许干预（`bindTerminalRas()`）；出站校验（`terminalEvent()`、`validateEvent()`）；恢复调度（`createRecovery()`） | 在 `ras-detector-policy.ts` 登记参数校验；在 `terminalEvent()` 登记新故障类型；只告警的检测器在 `recover` 中直接返回；登记目录、默认值和页面文案 |

## 3. 示例：检测连续的等待状态

在 `apps/client/src/capabilities/ras/wait-status.ts` 中实现一个纯状态检测器。示例只识别以换行结束的完整测试协议行 `STATUS_WAITING`，遇到其他完整的行，连续计数就清零。检测器按字符增量处理文本，这样文本分块到达时也不会重复累计；缓存最多保留标记长度加一个字符。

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

### 3.1 将告警接进真实终端

终端插件通过工厂发现检测器，做法见[插件的自动发现](#22-插件的自动发现)，所以新检测器不需要修改 `terminal-thinking.ts`。下面分四步接入。

1. **扩展证据类型**。在 `packages/core/observation/interfaces/ras-runtime.ts` 的 `Anomaly` 类型中，为 `mode` 加入新的模式。

修改前：

```ts
  detector?: 'analysis_paralysis'; mode?: 'suffix_cycle' | 'similar_clauses'; count?: number; threshold?: number; period?: number };
```

修改后：

```ts
  detector?: 'analysis_paralysis'; mode?: 'suffix_cycle' | 'similar_clauses' | 'wait_status_lines'; count?: number; threshold?: number; period?: number };
```

2. **登记参数校验**。在 `packages/core/foundation/device-management/ras-detector-policy.ts` 的 `switch (name)` 中追加一个分支。设备端加载插件和服务端保存配置共用这个函数；没有登记名称的检测器不会被校验参数。阈值的要求与 `createWaitStatusDetector()` 一致：2 到 20 的整数。

```ts
    case 'wait_status':
      if (!integer('threshold', 2) || Number(policy.threshold) > 20) return 'threshold';
      break;
```

3. **导出插件工厂**。在 `apps/client/src/capabilities/ras/ras-detectors.ts` 顶部导入检测器，并在文件末尾追加下面的工厂。`activePolicy()` 读取 `config.detectors.wait_status`；参数不合法时跳过这个检测器并输出警告，不影响其他检测器。`signals` 声明订阅 `stream_chunk`。`create()` 为每个会话创建一个新的检测器实例；监视器在换了消息、进入工具阶段等尝试边界时调用 `reset()`，这里重新创建扫描器。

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

OpenCode V2 的 `message.part.updated` 事件推送的是到当前为止的全量文本，带 `snapshot: true`；`message.part.delta` 推送的才是新增部分。上面的 `chars` 记录已经处理的字符数，遇到快照时只取超出 `chars` 的部分。完整的流式插件还应当像 `streamPlugin()` 那样核对快照的开头与已处理的文本是否一致，不一致时调用 `context.invalidate()` 丢弃旧状态。

4. **只记录、不恢复**。监视器对每条告警都会先记录 `anomaly` 事件，再调用 `actions.recover()`。本例不发起恢复，所以在 `apps/client/src/bootstrap/terminal-ras.ts` 的 `bindTerminalRas()` 中，`actions` 的 `recover` 开头加入一行：

```ts
    async recover(finding, current) {
      if (finding.fault === 'llm_wait_status_repeat') return;
```

插件返回的对象可以不带 `anomalyId`，监视器会统一补上。告警只在 `current()` 仍为真、并且本次尝试还没有别的告警时才会被记录。

### 3.2 让告警通过出站校验

在 `apps/client/src/bootstrap/terminal-ras.ts` 的 `terminalEvent()` 中做下面五处修改。下面的校验用到两个事实：`STATUS_WAITING` 每一行连换行符在内共 15 或 16 个码点；检测器在首次达到阈值时发出一条告警。

1. **把新故障类型加入 fault 白名单**。

修改前：

```ts
        !['normal', 'unknown', 'text_repetition', 'semantic_deadlock', 'text_degradation', 'analysis_paralysis'].includes(fault))) ||
```

修改后：

```ts
        !['normal', 'unknown', 'text_repetition', 'semantic_deadlock', 'text_degradation', 'analysis_paralysis', 'llm_wait_status_repeat'].includes(fault))) ||
```

2. **校验新告警的字段**。紧接 `const tool = channel === 'tool';` 新增下面的校验。`waiting` 在后面的步骤里还要使用，所以要放在靠前的位置。

```ts
const waiting = fault === 'llm_wait_status_repeat';
if (waiting && (phase !== 'anomaly' || level !== 'L1' || channel !== 'llm_output' ||
    mode !== 'wait_status_lines' || period !== undefined || !anomalyId ||
    typeof count !== 'number' || !Number.isSafeInteger(count) || count < 2 || count > 20 ||
    threshold !== count || end - start < 15 * count || end - start > 16 * count)) {
  throw Error('INVALID_EVENT');
}
```

3. **让新告警跳过旧规则的校验**。原有的校验保持不变。

修改前：

```ts
  if (local && (judge || fault !== 'text_repetition' || typeof count !== 'number' || typeof threshold !== 'number' || !Number.isSafeInteger(count) ||
```

修改后：

```ts
  if (local && !waiting && (judge || fault !== 'text_repetition' || typeof count !== 'number' || typeof threshold !== 'number' || !Number.isSafeInteger(count) ||
```

4. **替换返回值中的 `anomalyKind` 和 `actionTypes`**。新告警没有动作，所以不带 `actionTypes`。`terminalEvent()` 先算出故障种类 `kind`，再把它写入事件，所以要改两处。

修改前：

```ts
  const kind = tool ? (fault === 'global_circuit_breaker' || (fault === 'ping_pong' && level === 'critical')
    ? 'tool_call_loop' : 'repeat_tool_call') : fault === 'analysis_paralysis' ? fault :
      level === 'L3' ? 'llm_thinking_dead_loop' : 'llm_thinking_loop';
```

修改后：

```ts
  const kind = waiting ? 'llm_wait_status_repeat' : tool ? (fault === 'global_circuit_breaker' || (fault === 'ping_pong' && level === 'critical')
    ? 'tool_call_loop' : 'repeat_tool_call') : fault === 'analysis_paralysis' ? fault :
      level === 'L3' ? 'llm_thinking_dead_loop' : 'llm_thinking_loop';
```

修改前：

```ts
    ...(!judge && { anomalyKind: kind, actionTypes: action }),
```

修改后：

```ts
    ...(!judge && { anomalyKind: kind, ...(!waiting && { actionTypes: action }) }),
```

5. **不给新告警写 `period`**。新告警没有周期。

修改前：

```ts
      ...(local && { mode, count, threshold, ...(level === 'L1' && { period }) }),
```

修改后：

```ts
      ...(local && { mode, count, threshold, ...(!waiting && level === 'L1' && { period }) }),
```

如果先构造出了 `period: undefined`，事件以 JSON 形式写入磁盘后，这个属性会消失；重建事件时，`validateEvent()` 的深比较就可能因此失败。原有的身份、时间、范围和规范对象校验保持不变。

如果要让故障试验运行器也执行这条规则，需要在它消费原生事件的位置单独装配同一个检测器，并用固定的任务快照来验证。终端插件保存的配置和试验固定的配置，是两个不同的入口。Harbor 可靠性实验在 OpenCode V2 上通过环境变量 `INSIGHT_HARBOR_RAS` 取得固定的配置，再与终端插件共用 `bindTerminalRas()`，所以新检测器会自动生效，不需要另外接入。

## 4. 注册配置与界面

### 4.1 登记目录项和默认值

在 `packages/core/foundation/device-management/adapters/ras/builtin-catalog.json` 的 `domains` 中登记域 `wait_status`，它包含 `label.zh/en`、`kinds: ["llm_wait_status_repeat"]`、`kindLabels` 和 `configSchema.properties`。配置字段有两个：布尔值 `enabled`，以及最小为 2、最大为 20 的整数 `threshold`。把下面的对象追加到 `domains` 数组。这个示例只声明检测能力；如果要通过故障试验来选择子模式，还要另外补上相应的试验目录和运行器。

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

示例省略了现有三个域都带有的 `detection_skill` 等键。这些键供故障试验使用，当前的 TypeScript 代码不读取它们，本例可以不写。

在 `builtin-defaults.json` 的 `detectors` 中加入同样的默认值 `{"enabled":false,"threshold":3}`。设备端按相同的类型做校验；如果早期快照里缺少这些字段，就使用禁用的默认值。

### 4.2 补充页面文案

目录登记完成后，有两处代码会自动跟进，不需要修改：`ras-configuration.ts` 从目录生成设备配置字段和快照值；`apps/client/src/capabilities/ras/ras-config.ts` 在设备端校验设备、版本和校验和，并原子写入。需要手动处理的是页面文案：

1. **故障名称**。在 `apps/web/src/i18n/zh.json` 和 `en.json` 中加入文案键 `traceRas.kind.llm_wait_status_repeat`，分别填入「等待状态重复」和「Repeated wait status」。同时在 `apps/web/src/components/modules/observation/TraceRasDetails.tsx` 文件顶部的 `kinds` 数组中加入 `'llm_wait_status_repeat'`；如果不加，界面上会直接显示原始 ID。
2. **字段标签**。页面 `ClientRasConfiguration.tsx` 按字段名末段查找词典键 `platform.clientRasConfiguration.detector.threshold`，在两份词典中分别填「连续次数阈值」和「Consecutive line threshold」。
3. **适用范围**。目前，新增的目录项会进入所有平台共用的配置 schema，而本例只在 OpenCode 上有实现。因此需要在平台 schema 和帮助文案中写明适用范围，并按下一节的方法限制它在其他平台上的显示。

最后核对适用范围、标签，以及页面上事件的显示。

### 4.3 限制设备配置的适用平台

`ras-configuration.ts` 中的 `sections` 和 `fields` 在模块加载时生成，由所有平台共用。修改 `nativeRasSchema(platform)` 时，只在克隆后的返回值中做过滤，不要直接修改共享的数组。

1. **按平台过滤字段**。

修改前：

```ts
  return { platform, configVersion: version, title: titles[platform], defaults: flattened(builtinDefaults), sections: structuredClone(sections) };
```

修改后：

```ts
  return { platform, configVersion: version, title: titles[platform], defaults: flattened(builtinDefaults), sections: structuredClone(sections).filter(section => platform === 'opencode' || section.key !== 'detectors.wait_status') };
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

3. **补回归测试**。`ras-config-receipts.test.ts` 现有的用例已经验证：非法的检测器参数会被拒绝，错误码是 `DEVICE_CONFIGURATION_INVALID_OVERRIDE`。但它还没有覆盖 `nativeRasSchema()` 的按平台过滤。可以在同一文件中新增用例，验证以下几点：分别读取 `opencode`、`openjiuwen` 和 `xiaoo` 的 schema，后两个平台的 schema 中不应出现新增的字段；向不支持的平台提交这个字段时应被拒绝；原有配置的保存和同步仍然成功。

服务端在保存设备覆盖时，也会按平台核验新增的字段。

## 5. 验收

把下面的断言加入现有的检测回归测试，或者先在仓库根目录做一次冒烟验证。第一个脚本没有输出就表示通过。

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

### 5.1 检查实际事件与重放

完成[示例：检测连续的等待状态](#3-示例检测连续的等待状态)和[注册配置与界面](#4-注册配置与界面)后执行。这个测试覆盖了设备配置转换、终端输入、事件构造、JSON 往返、出站校验，以及 `bindTerminalRas()` 对只告警检测器的处理。如果其中任何一层没有接上，断言都会失败。脚本没有输出就表示通过。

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
    "detectors.wait_status.enabled": true,
    "detectors.wait_status.threshold": 3,
    "detectors.llm_thinking_loop.enabled": false
  },
  "sync": true
}
```

5. 保存后，再发起一次新的模型调用，让插件加载快照。把 `delivery.configRef`、`configVersion` 与本机的 `ras-config/opencode.receipt.json` 对照。`written` 只表示文件已经写入磁盘；要等到出现相同版本的 `ras_loaded`，再判定动作。如果停在了写盘这一步，检查设备是否在线、插件版本、同一用户的状态目录，以及有没有加载错误。需要重新发送时，在页面上重新同步。账号接口 `/v1/platform/agent-ras/config` 不能代替设备覆盖。

用一个输出固定的测试模型，逐行输出三条 `STATUS_WAITING`，最后一行也要带换行。仓库的 E2E 夹具 `test/support/core-e2e/harness.mjs` 中的 `modelFixture()` 是一种可以参考的做法：它启动一个本地的 OpenAI 兼容接口来返回预设的文本，再把 OpenCode 的模型提供方指向这个接口。检查同一条 Trace 上只有一条这种类型的告警，并且 `start=0`、`end=45`、`count=threshold=3`，没有关联的中断或恢复动作。如果真实模型改变了输出格式，先核对原始输出，再判断是不是漏报。然后关闭开关、重开会话再测一次，同样的输出不应产生这条告警。最后恢复原来的设备覆盖，并核对加载回执。

再验证下面三种情况不会产生告警：只输出两行；两条消息各有两行；推理和回答各输出两行。要模拟事件已经持久化之后断线，可以停止平台或断开设备网络，等事件持久化后再恢复连接；重连后，同一个 deliveryId 的事件应该只出现一个。另外测试策略切换时，旧的片段计数会被丢弃。

## 清理

- 按 `Ctrl+C` 停止 [发布到隔离设备](#52-发布到隔离设备)中启动的平台。
- 在测试设备的「配置 → 客户端配置」中恢复原来的设备覆盖，或者删除这个测试设备的配置。
- 删除临时目录：`rm -rf "$release" "$dev"`。联调目录的 `.env` 含有生成的凭据。

## 术语

| 术语 | 含义 |
| --- | --- |
| 观察器 | `bindTerminalRas()` 创建的对象。它内部由 `createRasMonitor()` 把终端信号按类型分发给已启用的检测器插件，每个会话各有一组检测器实例。通道有两个：推理 `llm_reasoning` 和回答 `llm_output`。 |
| 流隔离 | 同一会话中，推理和回答两个通道分别计数，互不影响。换了消息，旧的状态作废。 |
| 快照 | OpenCode V2 的 `message.part.updated` 事件推送的是到当前为止的全量文本，带 `snapshot: true`，而不是新增部分。内置的流式插件用已收到的字符数和末尾文本识别快照，只把新增的部分作为 `delta` 交给本地规则。自定义的流式插件要自行处理快照。 |
| Finding | 一次命中的证据记录，类型是 `ras-runtime.ts` 中的 `Anomaly`，包含通道、位置、级别 `level`、故障类型 `fault` 和模式 `mode`。监视器会为它补上 `anomalyId`。 |
| L1 / L2 / L3 | 告警级别。L1 和 L2 由本地规则判定，L3 由模型裁判判定。 |
| 信号 | 终端钩子归一化后的事件，类型是 `Signal`，例如 `stream_chunk`、`after_tool_call` 和 `finish`。 |
| 检测器插件 | `DetectorPlugin`，声明名称 `name`、订阅的信号类型 `signals` 和工厂 `create()`。`ras-detectors.ts` 导出的工厂会被 `terminalDetectors()` 自动发现。 |
| 尝试 | 两次边界之间的一段处理过程，例如一次模型调用的流式输出，或者它后面的工具阶段。回答或推理通道的每次尝试只接受第一个有效告警。 |
| 监视器 | `createRasMonitor()`。检测器返回告警后，监视器补上 `anomalyId`，记录 `anomaly` 事件，再调用 `actions.recover()`。每次尝试只接受第一个有效告警。 |
| 出站校验 | `terminalEvent()` 把 Finding 转换成发给平台的 RAS 事件。`validateEvent()` 在转发前重建事件并逐字段比对，不合规则的事件不会发出。 |
