# Agent 平台接入

[文档中心](../../README.md) · [English](../../en/develop-guide/develop-agent-platform.md)

Agent 平台指 OpenCode、DeepSeek Harness 这类执行环境。先确定要接入的能力，再沿对应入口实现。以下示例以虚构的 `example-harness` 把脱敏运行记录转换成标准 OTLP Trace。

| 能力 | 当前实现参照 | 完成判据 |
| --- | --- | --- |
| 观测采集 | OpenCode 的采集事件与 OTLP Trace。DeepSeek Harness 的原生日志和服务端转换 | 安装后能完整采集，重复上报和重启后的会话一致 |
| 设备执行型评测 | `apps/client/src/capabilities/execution/native-opencode-evaluation.ts` 和对应设备协议 | 可发现设备上的 Agent、模型。下发任务、取消和回传结果均可验证 |
| 平台内置执行 | `packages/core/foundation/agent-runtime/interfaces/agent-runtime.ts` 及 OpenCode 实现 | 平台自己的诊断、优化等调用方通过 `AgentRuntime` 获取新运行时能力 |
| 专项能力 | Harbor、RAS 各自的执行与能力入口 | 单独验证所声明的能力和版本，再对用户开放 |

新增框架目录前先经过评审。下面先介绍观测采集，再介绍设备执行。

## 开始前

示例在仓库根目录下运行，需要 Bash 和 Node.js 22.13+。先执行 `npm ci`，按锁文件安装依赖。请使用独立的开发环境。首次启动平台还需要可连接的 ClickHouse、Python 3.11+ 和 pip。如果已有测试平台，可以直接部署用同一提交构建的 API、Web 和客户端。目录和依赖约定见 `AGENTS.md`、[模块接口与依赖规则](../how-to/platform/refactor-module-boundaries.md) 和 [Web 开发指南](../how-to/platform/extend-web.md)。

## 1. 设计数据契约

准备几组脱敏后的源事件，至少包含以下 6 种情况：正常作答、失败、工具调用、子 Agent 调用、同一会话的多轮请求、断线后补报。记录源会话 ID、请求 ID、根执行和父子关系分别来自哪里，并确认这些标识在什么范围内唯一。时间字段使用原始的执行时间，并明确区分事件发生、采集和上报这三个时间。

- 运行时采集和源格式映射放在 `extensions/observation/agent-runtimes/<框架>/`。本机回读和手工导出命令放 `apps/client/cli/`。
- 若框架可生成普通 OTLP Trace，优先沿用 `packages/core/observation/application/trace-input.ts` 的标准解析。私有 OTLP Logs 可参照 `adapters/framework-otlp-logs.ts`、`application/deepseek-log-trace.ts`，并接到 Logs 受理和投影链路。
- Resource 写 `service.name` 与 `agent_insight.framework`。Span 保留 `gen_ai.agent.id`、`gen_ai.agent.name`、`gen_ai.conversation.id`、输入输出及状态。关联多个请求时，只为正确的顶层请求使用 `agent_insight.session_turn`。详细映射见 [OTLP 字段与多轮 Trace](../reference/otlp-attributes.md)。

## 2. 示例：从一条运行记录生成 Trace

在通过评审的示例框架目录下创建 `otlp.ts`，内容如下。示例的源记录已经脱敏。`sourceId` 代表一次安装或一个采集实例，在同一来源下保持不变。时间字段使用纳秒精度的字符串。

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

接实际框架时，先从运行环境或 Hook 读取并验证源事件，再把它们映射到这类结构。子 Span 的 ID 由源工具调用或模型调用 ID 生成，`parentSpanId` 指向实际父调用。同一个事件重试上报时，沿用原来的 ID 和内容。对于同一请求的增量事件，采用源端去重和完成边界，避免同批同 ID 的不一致副本。另外检查 Unicode、Token 数和纳秒值在读取时是否丢失精度。

## 3. 打包、上报和配置

1. 参考 `deploy/collectors/build-deepseek-harness.mjs`、`register-collector.mjs` 和 `build-client-install.mjs` 的做法发布框架资源：在安装包清单 `manifest.json` 中登记安装脚本、文件资源和支持的系统，再用清单确认框架确实已包含在安装包里。具体做法见 [发布可执行的 Linux 和 macOS 安装器](#32-发布可执行的-linux-和-macos-安装器)。当前 `extensions/observation/agent-runtimes/registry.json` 为空。
2. 在以下三处核对新框架的声明：安装 API `apps/server/rest-interfaces/foundation/device-management/client-install.openapi.json`、`packages/core/foundation/device-management/adapters/personal-installers.ts` 和 `apps/web/src/lib/api/modules/foundation/device-management/client-install.ts`。新增的界面名称、错误提示和帮助文案要同时登记到中英文词典。Windows 和 Unix 的安装产物要分别核对。
3. 从平台安装页（`/accessconfig/install`）获取采集地址和个人采集 Key。Trace 上传用 `POST /v1/projects/default/observation/otlp/v1/traces`，Logs 使用对应的 `/logs` 后缀。请求头带上 `Authorization: Bearer <采集 Key>`，`Content-Type` 按实际使用的编码填写。沿用已有上传器的离线缓冲和重试方式，避免把访问凭据写入用户日志或打包产物。
4. 构建新的安装资产后，把输出目录的路径设为 `PLATFORM_INSTALL_ARTIFACT_DIRECTORY`，再按现有的源码启动或镜像启动方式发布。安装器应可重复执行，并能识别渲染资源、版本和运行用户。

### 3.1 把转换器接到一次真实上报

在 `otlp.ts` 同目录增加 `report.ts`。示例约定：框架在每轮结束时启动一个子进程，把一条脱敏后的 Run JSON 写入它的标准输入，然后关闭输入流。输入的大小由调用方控制，示例只适合处理小记录。相同内容重试时使用相同的幂等键。私有部署使用 HTTPS；本机示例只允许访问回环地址的 HTTP。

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

### 3.2 发布可执行的 Linux 和 macOS 安装器

将以下代码保存为 `deploy/collectors/build-example-harness.mjs`。在仓库根目录执行，执行前先创建输出目录。脚本使用与当前 OpenCode 构建相同的 esbuild。这个脚本只负责部署上报程序，框架一侧仍需绑定任务结束时的 Hook。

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

- 在 `deploy/collectors/build-client-install.mjs` 的 `collectors` 加入 `'example-harness'`。在 `packages/core/foundation/device-management/client-install-input.ts` 的 `installerFrameworks` 加入相同值。本例通过 `standard` 安装器的 frameworks 选项指定框架，不需要新增专用 variant（安装器的种类，见术语表）或独立的资产下载键。当前安装 OpenAPI 只按格式校验 frameworks，示例名 `example-harness` 已符合格式。因此，只走标准入口时，不要把它加进专用 variant 的枚举。标准安装的路径由 `personal-installers.ts` 从已发布的清单中读取。
- 在 Web 的 `client-install.ts` 中给 `supportedFrameworks` 加 `'example-harness': 'Example Harness'`，给 `collectorFrameworks` 加 `'example-harness': ['traces']`。检查框架可选项和目标地址。仅发布声明支持的系统，Windows 未交付时检查页面不会推荐对应命令。
- 先在临时的用户目录下，验证 Linux 和 macOS 两个平台的安装清单和安装脚本。本终端设置的 `AGENT_INSIGHT_HOME` 只用于下面的冒烟测试；在真机上安装时，请打开新的终端。以下命令成功时没有输出。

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

### 3.3 连到测试平台

按下面的步骤连接测试平台。

1. 构建完整的安装包，然后用 [发布可执行的 Linux 和 macOS 安装器](#32-发布可执行的-linux-和-macos-安装器)中同样的清单检查方法，确认完整安装包也包含这个框架。

```bash
full=$(mktemp -d)
node deploy/collectors/build-client-install.mjs "$full"
```

2. 准备一份隔离部署用的配置。

```bash
dev=$(mktemp -d)
bash scripts/prepare-deployment-env.sh "$dev/.env" source
```

3. 编辑上一步生成的临时配置：把 `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` 设为 `$full` 的**实际绝对路径**，并填写测试 ClickHouse 的连接配置。生成的登录信息要保留。
4. 执行下面的命令启动平台。如果已有部署了新安装包的测试平台，也可以直接使用那个平台。

```bash
AGENT_INSIGHT_ENV_FILE="$dev/.env" bash scripts/start-source.sh "$dev"
```

5. 登录平台，在客户端安装页（`/accessconfig/install`）获取个人采集 Key。
6. 回到 [发布可执行的 Linux 和 macOS 安装器](#32-发布可执行的-linux-和-macos-安装器)中用过的那个终端，执行下面的重放测试。命令里的地址按实际的部署方式替换。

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

预期两次都输出 `accepted`，并且 Trace ID 和 Span ID 相同。接口返回 HTTP 200 和一个空的 JSON；索引是异步完成的，记录可能不会立刻出现。用同一个账号打开链路追踪页面（`/trace`），按 Trace ID 查找，核对来源、输入、输出和那条业务 Span。保持会话不变，把 `requestId` 改为 `turn-2` 并更新时间，再上报一次，预期 Trace ID 不变，并新增第二个 Span。排查问题时：返回 401，先检查个人采集 Key 和项目；返回 400，检查纳秒字符串和请求格式；返回成功但查不到记录，核对查询的时间范围、登录账号，以及后台索引是否已完成。

接入真实框架时，在任务完成的回调里执行 `node <安装目录>/report.cjs`，把 JSON 写入子进程的标准输入，然后等待子进程退出并检查退出码。`AGENT_INSIGHT_OTLP_TRACES_URL` 和 `AGENT_INSIGHT_CAPTURE_TOKEN` 这两个环境变量由框架运行时的凭据管理功能注入给子进程。个人安装器在安装时导出的变量不会自动保留到下一次启动的 Agent 进程中，所以需要由框架注入。连接失败时，保留已脱敏的原始记录，并做有限次数的重试；遇到配置错误或权限错误，先修复问题，再补报。这个最小实现没有包含常驻的上报队列，也没有采集原生的工具事件。正式交付前，按[设计数据契约](#1-设计数据契约)中的数据契约补齐所承诺的能力，再用[验收](#5-验收)的步骤验收。

## 4. 如需支持平台下发执行

1. 在 `apps/client/src/capabilities/execution/device-platforms.ts` 中实现探测：找到新平台的可执行文件，并获取稳定的 Agent ID、可用模型和版本。
2. 在 `packages/core/foundation/device-protocol/evaluation-execution.ts` 中查看 `NativeEvaluationAgent` 及其版本能力的定义。新平台按它实际支持的输入、输出和 Trace 证明来登记。执行逻辑写在设备端的 `capabilities/execution/` 目录下，并在 `apps/client/cli/execute-evaluations.ts` 中装配 `createEvaluationCommandHandler()`。确认、取消和重投沿用现有设备 WebSocket 的机制。
3. 核对 `packages/core/evaluation/application/experiment-device-targets.ts` 和 `adapters/device-execution.ts` 中设备候选的筛选和结果的验收逻辑。实验中要固定设备、Agent、模型和用例的版本。配置好工作目录和超时时间后，核对原生 Trace 或 OTLP 回执；再按平台声明的能力，选择结果评估器或轨迹评估器。
4. 如果要替换平台内置的运行时，需要另外实现 Foundation 的运行时 Provider，并在启动装配时明确启用它。注意区分平台自身的执行配置和被测设备上的配置。

实现设备执行时，要在 `isNativeEvaluationAgent()` 和 `NativeEvaluationAgent` 两处同步加入对新平台和合法 Agent ID 的判断。设备发现要返回 `evaluationAgents` 和实际可用的模型。客户端 CLI 的原生 `execute(input, signal)` 按 `input.runtime?.platform` 分派到对应的平台；复用 `harborDeviceEvaluationVersion` 之前，先核对结果契约。没有安装执行器的设备不广播这项能力。用下面的命令找到 OpenCode、九问（`openjiuwen`）和 xiaoO（`xiaoo`）的分支代码，参照它们补全测试。

```bash
rg -n 'isNativeEvaluationAgent|harborDeviceEvaluationVersion|evaluationAgents|runtime\?\.platform' apps/client packages/core test/UT
```

以新平台为执行目标，创建一个只含一个用例的普通实验，并固定设备、Agent 和模型。选择这台设备实际运行，输入「只回答 STATUS_OK」，预期输出 `STATUS_OK`，评估器选择已有的完全匹配评估器。核对以下几点：设备接到了任务，任务到达终态，实际输出正确，Trace 已关联，评估得分为 100。选择不支持该能力的设备时，任务不应被派发。取消任务后，设备上的本地执行要中止；设备重连后，同一条命令不能重复启动。如果只接入采集，做到[打包、上报和配置](#3-打包上报和配置)并用[验收](#5-验收)验收即可，不要在平台上把设备标记为支持原生评测。

## 5. 验收

在仓库根目录运行下面的测试。它验证三件事：源记录的映射、同一会话的 ID 是否一致、平台能否实际解析。完整的上报链路还要在隔离部署中检查。第一个脚本成功时没有输出。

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

在真机上，用安装页给出的命令安装一次，再重新安装一次。执行两轮任务，其中一轮要调用工具和子 Agent；然后再提交一次会失败的任务。在平台上检查 Trace 列表、来源、调用树、耗时、用量和失败状态。断网期间让上报积压，恢复网络后重连，核对历史记录没有丢失，也没有重复。如果声明了设备执行能力，再验证一次正常任务、一次取消任务和一次重发任务，以及对应的实验评分。记录框架版本、操作系统、安装包版本、设备和 Trace 标识。

## 清理

- 按 `Ctrl+C` 停止 [连到测试平台](#33-连到测试平台)中启动的平台。
- 删除联调产生的临时文件和目录：[发布可执行的 Linux 和 macOS 安装器](#32-发布可执行的-linux-和-macos-安装器)的 `$release` 和作为 `AGENT_INSIGHT_HOME` 的目录，以及[连到测试平台](#33-连到测试平台)中的 `$full`、`$dev` 和 `$sample`。`$dev/.env` 含有生成的凭据。
- 真机验证时安装的文件位于 `$AGENT_INSIGHT_HOME/example-harness/`，测试结束后删除该目录。

## 术语

| 术语 | 含义 |
| --- | --- |
| 安装器 | 用户从平台安装页下载并执行的脚本，负责把上报程序部署到本机。 |
| variant | 安装器的种类。`standard` 是通用安装器，通过 `frameworks` 选项决定安装哪个框架；`codex`、`pi-agent` 等是专用 variant。 |
| 个人采集 Key | 从平台安装页获取的上报凭据，放在 `Authorization` 请求头中。 |
| 幂等键 | `Idempotency-Key` 请求头的值。相同内容重试时使用相同的幂等键。 |
