# 预置评估器开发

[文档中心](../../README.md) · [English](../../en/develop-guide/develop-preset-evaluator.md)

按本文实现一个「关键词包含」预置评估器：把它注册到平台，补上中英文的名称和描述，再用同一条 Trace 验证它能给出 100 分和 0 分。评分规则只依赖 Agent 的文本输出和预期答案，所以开发和验收都可以使用导入的 Trace，不需要运行 Agent，也不需要配置评判模型。从[确定评分规则和文件归属](#1-确定评分规则和文件归属)到[验证代码、注册与评分](#4-验证代码注册与评分)只需要 Node.js；[在本地启动 Web 和 API](#5-在本地启动-web-和-api)和[从目录到实验报告做端到端验收](#6-从目录到实验报告做端到端验收)需要可连接的 ClickHouse，以及装有 Python 3.11 和 pip 的完整源码构建环境。

本文适用于随平台代码发布的预置评估器。通过产品界面发布提示词、脚本或 Skill 的流程见仓库内的[评测集和自定义评估器](../how-to/evaluation/datasets-evaluators.md)。

## 1. 确定评分规则和文件归属

示例评估器的标识是 `preset-text-keyword-contains@1.0.0`。用例的预期答案就是要匹配的关键词。评估器先去掉关键词首尾的空白，再用 JavaScript 的 `String.includes()` 做区分大小写的子串匹配。命中得 100 分，未命中得 0 分。如果缺少输入、输入是空白或输入的类型不符合要求，评估器返回 `unscored`，此时成绩为空。这个规则适合用来检查输出中是否带有固定的标记。

路径均相对于仓库根目录。开始前先读 `AGENTS.md`、[模块接口与依赖规则](../how-to/platform/refactor-module-boundaries.md) 和 [Web 开发指南](../how-to/platform/extend-web.md)。

| 职责 | 文件 |
| --- | --- |
| Core 评估器契约 | `packages/core/evaluation/interfaces/evaluation-service.ts` |
| 新评估器实现 | `extensions/evaluation/evaluators/keyword-contains/index.ts` |
| 服务端登记 | `extensions/evaluation/evaluators/registry.json` |
| 类型、场景和展示元数据 | `apps/web/src/components/modules/evaluation/PresetEvaluatorPresentation.tsx` |
| 中英文名称和描述 | `apps/web/src/i18n/zh.json`、`apps/web/src/i18n/en.json` |
| 既有回归测试 | `test/UT/extensions/evaluation/builtin-evaluator-catalog.test.ts`、`test/UT/extensions/evaluation/deterministic-evaluators.test.ts` |

先按仓库的约定，评审拟新增的 `extensions/evaluation/evaluators/keyword-contains/` 目录。这个目录负责一条独立的评分规则，并沿用加载器按目录查找入口的约定。现有的 `exact-match/` 实现完全匹配，父目录下的 `result-metric.ts` 是多个指标共用的封装，这两处都可以作为参考。

## 2. 开发评分代码

目录方案评审通过后，把下面的代码保存为 `extensions/evaluation/evaluators/keyword-contains/index.ts`。

```ts
import { resultMetric } from '../result-metric';

export default resultMetric('preset-text-keyword-contains', ({ output, reference }) => {
  if (typeof output !== 'string' || !output.trim()) {
    return { reason: '关键词包含评估需要非空的文本输出。' };
  }
  if (typeof reference !== 'string' || !reference.trim()) {
    return { reason: '关键词必须是非空文本。' };
  }

  const matched = output.includes(reference.trim());
  return {
    score: matched ? 100 : 0,
    evidence: {
      verdict: matched ? 'pass' : 'fail',
      json: { matched },
    },
  };
});
```

- `resultMetric` 生成现有 `Evaluator` 契约所要求的 `evaluate(context, input, reader)` 方法，并固定 `version: '1.0.0'` 和 `required: ['output', 'reference']`；取消、缺失输入和结果封装都由它统一处理。传入的回调返回 `score` 时，结果是 `scored`，量程为 0 到 100；返回 `reason` 时，结果是 `unscored`。
- 示例把是否命中记录为结构化的证据。现有的实验详情会渲染 `verdict`，展开卡片后还能看到 `evidence.json`。如果一个规则有多个评分点，可以参考 `extensions/evaluation/evaluators/exact-match/index.ts` 中的 `evidence.points` 结构。
- 实验服务会把 `output` 和 `reference` 传给评估器。选择已有 Trace 时，实际输出来自选中的 Span，预期答案来自当次的标注或固定版本的评测集。如果要实现轨迹类的评估器，可以参考 `extensions/evaluation/evaluators/conversation-rules/index.ts`，它通过传入的证据读取器来读取 Trace。

## 3. 配置注册表和页面

### 3.1 登记服务端实现

在 `extensions/evaluation/evaluators/registry.json` 的数组中，把下面的对象追加到末尾。注意在上一条的末尾加上逗号。

```json
{
  "key": "preset-text-keyword-contains",
  "version": "1.0.0",
  "required": ["output", "reference"],
  "entry": "keyword-contains"
}
```

`entry` 指向评估器所在的目录，只能由小写字母、数字和起分隔作用的连字符组成。加载器 `extensions/evaluation/evaluators/index.ts` 从这个目录加载默认导出，并按顺序比对登记项和实现中的 `key`、`version` 和 `required`。如果登记项与实现不一致，或者同一个 `key` 和 `version` 登记了两次，API 装配注册表时都会失败。

API 在 `apps/server/src/bootstrap/http.ts` 中装配注册表。Web 从 `GET /v1/projects/{projectId}/evaluation/evaluators` 读取评估器的版本和所需输入；普通实验则按同样的 `key` 和 `version` 查找对应的执行实现。启用这个示例只需要上面这一条注册项，接口和存储都沿用现有的。

### 3.2 登记页面类型和双语名称

在 `apps/web/src/components/modules/evaluation/PresetEvaluatorPresentation.tsx` 的 `presetInfo` 对象中加入以下属性。场景和目标复用已有词条。

```ts
'preset-text-keyword-contains': {
  type: 'code',
  target: 'result',
  objectives: ['accuracy'],
  scenarios: ['keywordVerification'],
},
```

在两份 JSON 词典的根对象中分别加入下面这些同名属性，并根据插入的位置补上逗号。

**`apps/web/src/i18n/zh.json`**

```json
{
  "evaluation.presets.preset-text-keyword-contains.name": "关键词包含",
  "evaluation.presets.preset-text-keyword-contains.description": "检查 Agent 输出是否包含预期关键词，区分大小写。"
}
```

**`apps/web/src/i18n/en.json`**

```json
{
  "evaluation.presets.preset-text-keyword-contains.name": "Keyword Contains",
  "evaluation.presets.preset-text-keyword-contains.description": "Checks whether the agent output contains the expected keyword using a case-sensitive match."
}
```

`presetLabels()` 用这两个文案键查出名称和描述，评估器目录页和普通实验的评估器选择器共用这套名称。本示例使用固定的匹配规则。以后如果要提供用户可调整的 `matching` 参数，需要同时修改 `ExperimentEvaluatorPicker.tsx` 的表单和 `packages/core/evaluation/validation/experiment-input.ts` 的参数白名单，并在评估器中读取 `input.matching`。

## 4. 验证代码、注册与评分

在仓库根目录下按锁文件安装依赖，然后运行下面的冒烟脚本。脚本通过平台实际使用的注册表调用评估器，并验证结果对应的评估器和用例、分数量程、证据，以及缺少输入时的行为。

```bash
npm ci
node --import tsx --input-type=commonjs - <<'JS'
const assert = require('node:assert/strict');
const { createBuiltinEvaluatorRegistry } = require('./extensions/evaluation/evaluators/index.ts');

async function main() {
  const context = { projectId: 'test', principalId: 'test', requestId: 'keyword-guide' };
  const reader = { async read() { throw new Error('文本规则无需读取 Trace 证据'); } };
  const ref = { key: 'preset-text-keyword-contains', version: '1.0.0' };
  const registry = createBuiltinEvaluatorRegistry();
  const evaluator = registry.get(ref);
  assert.ok(evaluator);
  assert.deepEqual(registry.list().find(item => item.key === ref.key), {
    ...ref, required: ['output', 'reference'],
  });

  const samples = [
    { output: '状态码 STATUS_OK', reference: ' STATUS_OK ', score: 100 },
    { output: '状态码 STATUS_OK', reference: 'status_ok', score: 0 },
    { output: '状态码 STATUS_OK', reference: 'STATUS_ERROR', score: 0 },
    { output: '状态码 STATUS_OK' },
    { output: '状态码 STATUS_OK', reference: 42 },
    { output: '   ', reference: 'STATUS_OK' },
    { reference: 'STATUS_OK' },
  ];
  for (const { score, ...input } of samples) {
    const result = await evaluator.evaluate(context, { caseId: 'sample', ...input }, reader);
    assert.deepEqual(result.evaluator, ref);
    assert.equal(result.caseId, 'sample');
    assert.equal(result.score, score);
    if (score === undefined) {
      assert.equal(result.status, 'unscored');
      assert.ok(result.reason);
    } else {
      assert.equal(result.status, 'scored');
      assert.equal(result.minimum, 0);
      assert.equal(result.maximum, 100);
      assert.deepEqual(result.evidence.json, { matched: score === 100 });
    }
  }
  console.log('关键词包含评估器验证通过');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
JS
```

在现有的 `deterministic-evaluators.test.ts` 中加入命中、未命中和缺少输入三种情况的断言，沿用文件里已有的 `evaluate()` 辅助函数。两份测试文件都把登记顺序写死了，需要各自在预期 ID 数组中追加这个评估器的 ID：

1. `builtin-evaluator-catalog.test.ts` 使用带 judge 的完整清单，在 `preset-similarity-answer-match` 后追加。这份测试没有需要改名的用例。
2. `deterministic-evaluators.test.ts` 使用不带 judge 的注册表，并按 `preset-text-` 前缀过滤，在 `preset-text-entity-f1` 之后追加。该文件第 17 行的用例名中含有 three（指三个预置评估器），追加后要相应修改这个测试名称。

下面的用例可以直接加入第 2 份测试，即 `deterministic-evaluators.test.ts`。

```ts
test('keyword preset distinguishes misses from missing references', async () => {
  const key = 'preset-text-keyword-contains';
  const hit = await evaluate(key, '状态码 STATUS_OK', ' STATUS_OK ');
  assert.equal(hit.score, 100);
  assert.equal((await evaluate(key, '状态码 STATUS_OK', 'status_ok')).score, 0);
  assert.equal((await evaluate(key, '状态码 STATUS_OK')).status, 'unscored');
});
```

随后执行类型检查和回归测试。

```bash
npm run check:types
node --import tsx --test \
  test/UT/extensions/evaluation/builtin-evaluator-catalog.test.ts \
  test/UT/extensions/evaluation/deterministic-evaluators.test.ts \
  test/UT/apps/web/evaluation/experiment-evaluator-selection.test.ts \
  test/UT/apps/web/evaluation/scoring-evidence.test.ts
```

### 4.1 检查普通实验能否传入参考答案

下面的脚本使用平台真实的普通实验用例执行函数。它的输入和输出都是固定的，不需要数据库。整体验证分为三个阶段：注册表能加载评估器、普通实验能用它评分、Web 报告能读回结果。这个脚本对前两个阶段分别做了验证。

```bash
node --import tsx --input-type=commonjs - <<'JS'
const assert = require('node:assert/strict');
const { createBuiltinEvaluatorRegistry } = require('./extensions/evaluation/evaluators/index.ts');
const { evaluateExperimentCase } = require('./packages/core/evaluation/application/experiments.ts');
const ref = { key:'preset-text-keyword-contains', version:'1.0.0' };
const evaluator = createBuiltinEvaluatorRegistry().get(ref);
assert.ok(evaluator);
const ctx = { projectId:'default', workspaceId:'default', principalId:'tester', requestId:'guide' };
(async()=>{
  for (const [reference,score] of [['STATUS_OK',100],['STATUS_ERROR',0],[undefined,undefined]]) {
    const item = {id:'case-1', input:'查询演示订单状态', output:'状态码 STATUS_OK', reference};
    const results = await evaluateExperimentCase(ctx,'guide-run',item,[evaluator]);
    assert.equal(results.length,1);
    const [result]=results;
    assert.deepEqual(result.evaluator,ref);
    assert.equal(result.status,score===undefined?'unscored':'scored');
    assert.equal(result.score,score);
    if (score!==undefined) assert.equal(result.evidence.json.matched,score===100);
  }
  console.log('普通实验用例的评分和证据通过');
})().catch(e=>{console.error(e);process.exitCode=1;});
JS
```

如果预置规则需要自定义参数，还要为合法和非法的配置分别编写单元测试。`resultMetric()` 目前遇到 `input.config` 时会直接返回 `unscored`，所以在页面上增加配置控件之前，要先选用支持配置的实现。Web 词典和组件改完后，执行 `npm --prefix apps/web ci` 和 `npm --prefix apps/web run build`；也可以用下一节的完整启动脚本完成前端构建。

## 5. 在本地启动 Web 和 API

以下步骤以 **Node.js 22.13 或以上、Bash、SQLite 和可连接的 ClickHouse** 为例。可以使用已经安装了 ClickHouse 的开发环境，或者按[部署 Agent Insight](../how-to/platform/deploy.md)准备一个实例。完整的源码启动还会构建客户端安装包，所以请按部署指南准备好 Python 3.11、pip 和构建依赖。如果已有开发环境，可以只重启 API，然后使用更新后的 Web 源码，或者重新构建 Web。

在仓库根目录下，为本次联调生成一份独立的配置。后面的命令都在同一个终端里执行。

```bash
eval_dev_dir="$(mktemp -d)"
bash scripts/prepare-deployment-env.sh "$eval_dev_dir/.env" source
printf '本次联调配置文件 %s\n' "$eval_dev_dir/.env"
```

编辑这个文件中已有的配置项。平台的本地账号、初始密码和引导凭据由准备脚本生成，沿用生成的值即可。

| 配置项 | 联调取值 | 使用仓库 Compose 的 ClickHouse 时 |
| --- | --- | --- |
| `API_HOST`、`API_PORT` | `127.0.0.1`、`4310` | 同左 |
| `WEB_HOST`、`WEB_PORT` | `127.0.0.1`、`4311` | 同左 |
| `CLICKHOUSE_URL` | 实际 HTTP 地址，例如 `http://127.0.0.1:8123` | `http://127.0.0.1:18123` |
| `CLICKHOUSE_PORT` | 实际端口 | `18123` |
| `CLICKHOUSE_DATABASE`、`CLICKHOUSE_USER`、`CLICKHOUSE_PASSWORD` | 测试数据库名及可执行空库初始化的测试账号凭据 | `default`、`agent_insight` 和随机密码 |
| 外置事务库配置 | 留空，使用联调目录中的 SQLite | 同左 |

如果本机已经安装 Docker Compose v2，但还没有 ClickHouse，可以只启动仓库 Compose 文件中的 ClickHouse 服务，配置按上表最后一列填写。其中的随机密码可以用 `openssl rand -hex 24` 生成。然后运行下面的命令。

```bash
eval_dev_compose="insight-evaluator-$(date +%s)"
AGENT_INSIGHT_ENV_FILE="$eval_dev_dir/.env" docker compose \
  --project-name "$eval_dev_compose" --env-file "$eval_dev_dir/.env" \
  -f deploy/compose/platform.yaml --profile bundled-clickhouse up -d --wait clickhouse
```

如果端口被占用，请调整配置，后面的 URL 也要改用实际的端口。启动脚本会依次安装依赖、构建 Web、初始化数据库、启动 API 和 Web，并在前台持续运行。

```bash
AGENT_INSIGHT_ENV_FILE="$eval_dev_dir/.env" bash scripts/start-source.sh "$eval_dev_dir"
```

在另一个终端执行 `curl -fsS http://127.0.0.1:4310/ready`。命令成功返回后，用浏览器打开 Web 地址 `http://127.0.0.1:4311`。使用生成的配置中的 `PLATFORM_LOCAL_ACCOUNT_ADMIN` 和 `PLATFORM_LOCAL_ACCOUNT_PASSWORD` 登录，并按页面提示完成首次设置密码。如果启动出错，可以查看联调目录下的 `logs/server.log` 和 `logs/web.log`。

## 6. 从目录到实验报告做端到端验收

1. 登录后，在同一个浏览器标签页中打开 `http://127.0.0.1:4311/v1/projects/default/evaluation/evaluators`，这样可以复用登录会话。响应中的 `items` 应包含 `preset-text-keyword-contains`，它的版本是 `1.0.0`，必需输入是 `["output","reference"]`。这里地址里的 `default` 是 Web 默认的内部项目 ID。
2. 打开「评估与实验 → 评估器 → 预置评估器」（`/metrics`），按「关键词包含」或评估器 ID 搜索。核对它的类型、版本、场景和输入要求；然后把界面切换到英文，核对名称 `Keyword Contains` 和描述。
3. 把下面的内容保存为 `preset-keyword-contains.trace.json`。把其中的 `timestamp` 改成当前的 UTC 时间，这个时间可以在终端运行 `date -u +%Y-%m-%dT%H:%M:%SZ` 获得。在「链路追踪」（`/trace`）页面点击「导入 Trace」，上传这个文件，然后打开导入后得到的 Trace。确认 Agent 是 `build`，输入是 `查询演示订单状态`，`Answer` Span 的输出是 `状态码 STATUS_OK`。

```json
{
  "format": "agent-insight.trace-bundle",
  "version": 1,
  "rootExecutionId": "preset-keyword-contains-demo",
  "executions": [
    {
      "execution": {
        "id": "preset-keyword-contains-demo",
        "agentName": "build",
        "framework": "opencode",
        "query": "查询演示订单状态",
        "timestamp": "2026-12-27T00:00:00Z"
      },
      "session": {
        "interactions": [
          { "role": "assistant", "name": "Answer", "content": "状态码 STATUS_OK" }
        ]
      }
    }
  ]
}
```

4. 打开「评估与实验 → 实验 → 新建实验」（`/experiments/new`），进入实验创建向导，创建一个普通的单组实验：选中刚才导入的 Trace 所属的 Agent，评测集留空。在「作答来源」中选择「选择轨迹」，按导入后的 Trace ID 选中这条记录，并核对最终输出和所选的 Span。在「预期答案」中标注 `STATUS_OK`，然后保存。
5. 在「评估器与执行」中选择「关键词包含」`1.0.0`，然后启动实验。打开报告中的 Case 详情，展开「结果评测」卡片。确认机器分为 100，证据中的 `matched` 为 `true`，并且结果所关联的评估器版本与刚才选择的一致。
6. 用相同的配置再创建一个实验，复用同一条 Trace 和同一个输出 Span，但把预期答案改为 `STATUS_ERROR`。启动实验并查看结果：机器分应为 0，`matched` 应为 `false`。第三次创建实验时不标注预期答案，检查向导是否给出缺少参考答案的提示。服务端评分函数在缺少参考答案时的分支，已经由[验证代码、注册与评分](#4-验证代码注册与评分)的脚本验证过。

### 6.1 保留验收证据

刷新报告，重新打开这两个实验，记录以下信息：各自的实验 ID、共用的 Trace ID 和输出 Span ID、评估器版本、预期答案、机器分和证据。两个实验的预期答案不同，它们的结果应该各自保留、互不影响。如果两次都是 0 分，先检查所选 Span 的实际输出，以及其中字母的大小写。如果结果是未评分（`unscored`），先查看 reason，不要把缺少输入当成未命中。截图和网络请求记录中要去掉会话信息和认证信息。

## 7. 发布和版本维护

同一次交付要包含 Server 端的扩展实现和注册表，以及 Web 端的元数据和双语词典。使用镜像时，要从同一份源码构建并发布配套的 API 镜像和 Web 镜像。旧实验引用的 `key` 和 `version` 必须仍然可以解析；如果评分语义发生了变化，要登记新的版本，并保留旧的实现。当前的单指标目录只提供一个默认导出；要同时保留两个版本时，可以使用不同的入口目录。旧版本的结果、重新评估的结果和新版本的页面元数据，都应该纳入验收。另外，在当前的目录页面中，部分详情元数据只在评估器版本为 `1.0.0` 时展示。

要把示例扩展成模型评估器，可以参考 `extensions/evaluation/evaluators/result-judges/index.ts` 中的工厂函数和同一目录下的评估器：在清单中设置 `requiresJudge: true`，并复用由 Server 注入的评判模型。验收时，配置账号的活动模型或部署提供的模型，分别检查模型正常响应、模型不可用和响应格式异常这三种情况。没有注入评判模型的注册表会跳过这个条目。

## 8. 常见问题

| 现象 | 检查位置 |
| --- | --- |
| API 启动报 `Invalid builtin evaluator registration` | 核对默认导出，以及清单中 `entry`、`key`、`version` 和 `required` 的顺序 |
| API 返回了该 ID，页面只显示 ID 或缺少类型 | 核对 `presetInfo`、两份词典和当前 Web 构建版本 |
| 实验选择器禁用评估器 | 检查是否选择了基于已有 Trace 的普通实验，以及是否已保存预期答案。Watch Mode 使用单独的评估器名单 |
| Trace 查不到或选不到输出 | 等待导入后的索引完成，扩大查询的时间范围，核对所选的 Agent 和 `Answer` Span |
| 实验完成但证据未看到 | 展开对应「结果评测」卡片的证据区域，核对该用例的机器评分与 `evidence.json` |

## 清理

- 在运行启动脚本的终端按 `Ctrl+C`，停止[在本地启动 Web 和 API](#5-在本地启动-web-和-api)中启动的 API 和 Web。
- 如果按[在本地启动 Web 和 API](#5-在本地启动-web-和-api)的说明启动了仓库 Compose 中的 ClickHouse 服务，停止这个服务，它的 Compose 项目名是 `$eval_dev_compose`。
- 删除联调目录 `$eval_dev_dir`，其中的 `.env` 含有生成的凭据。
- [从目录到实验报告做端到端验收](#6-从目录到实验报告做端到端验收)导入的 Trace 和创建的实验，保存在联调目录的 SQLite 和 ClickHouse 测试库中。ClickHouse 测试库请按测试环境的管理方式删除。

## 术语

| 术语 | 含义 |
| --- | --- |
| 预置评估器 | 随平台代码发布的评估器，用 `key` 和 `version` 标识，例如 `preset-text-keyword-contains@1.0.0`。通过产品界面发布的提示词、脚本或 Skill 评估器不在本文范围内。 |
| 注册表 | `extensions/evaluation/evaluators/registry.json`，以及读取它的 `createBuiltinEvaluatorRegistry()`。注册表按 `entry` 找到实现目录，并比对 `key`、`version` 和 `required`。 |
| `entry` | 注册表中指向评估器目录的字段。加载器从该目录加载默认导出。 |
| `required` | 评估器需要的输入名称。本例是 `output` 和 `reference`。 |
| `output`、`reference` | Agent 的实际输出和预期答案。选择已有 Trace 时，实际输出来自选中的 Span，预期答案来自当次标注或固定版本的评测集。 |
| `resultMetric` | 父目录 `result-metric.ts` 中的公共封装。它把一个评分回调包装成符合 `Evaluator` 契约的实现，统一处理取消、缺失输入和结果封装。 |
| `scored`、`unscored` | 评估结果的两种状态。回调返回 `score` 时为 `scored`，量程为 0 到 100；回调返回 `reason` 时为 `unscored`，成绩为空。 |
| 证据 | 评估结果中说明评分依据的部分，即 `evidence`。本例包含 `verdict` 和 `evidence.json` 中的 `matched`。 |
| Trace、Span | Trace 是 Agent 一次运行的记录，Span 是其中的一个步骤。`Answer` Span 保存 Agent 的回答文本。 |
| 普通实验 | 选用已有 Trace 作为用例的实验，需要标注预期答案并选择评估器。 |
| Watch Mode | 平台的另一种实验模式，使用单独的评估器名单。 |
| 评判模型（judge） | 为需要模型判断的评估器打分的模型，由 Server 注入，注册时标记 `requiresJudge: true`。本例的文本规则不需要它。 |
| 词典 | `apps/web/src/i18n/zh.json` 和 `en.json`，保存界面的中英文文案。页面通过文案键读取，两份词典的键要一致。 |
