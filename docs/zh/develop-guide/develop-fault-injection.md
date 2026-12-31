# 故障注入方法开发

[文档中心](../../README.md) · [English](../../en/develop-guide/develop-fault-injection.md)

本文介绍 Harbor 可靠性实验的 Hook 扩展机制，并以新增一个扰动方法为例：在隔离的合成题集中，为只读测试工具的固定 JSON 结果附加一个换行。示例刻意做得很小，用于验证稳定性、注入证据和报告链路。所有示例只处理演示数据和本次 Trial 内的工具输出。

| 接入方式 | 当前入口 | 归属 |
| --- | --- | --- |
| Harbor 扰动 | 实验向导的可靠性小类，每个 Trial 固定条件、目录版本和证据 | `extensions/evaluation/benchmarks/harbor/reliability/hook/perturbations/` |
| 设备单次故障试验 | 可靠性页面选择故障模式、子模式、设备和模型 | Foundation fault-injection 服务、设备运行器和对应发布资源 |

## 开始前

动手之前，先定义清楚这几件事：注入的输入是什么、影响范围到哪里、会做什么修改、什么情况算未触发、用什么证据来验证。

开发前阅读[模块接口与依赖规则](../how-to/platform/refactor-module-boundaries.md)、[Web 开发指南](../how-to/platform/extend-web.md)和仓库的[选择故障场景并验证同设备恢复](../how-to/reliability/fault-trials.md)。目录和依赖约定另见 `AGENTS.md`。

所有命令都在仓库根目录下运行。编写方法不需要额外的环境，本地的目录测试和证据测试也只需要 Python 3.11+，不需要运行模型。其余环境在用到时再准备：

- 生成目录、冻结试次和运行回归测试时，需要 Bash 和 Node.js 22.13+。先执行 `npm ci`，按锁文件安装依赖。
- 在平台上真实运行 Trial 时，还需要可连接的 ClickHouse、Python 3.11+ 和 pip、Docker、Harbor 0.27.0，以及一个能使用测试工具的 Agent。
- 设备端会检查运行环境。找不到 Harbor 0.27.0 时，客户端把它安装到设备的状态目录；缺少 uv 时会自动下载。下载地址可以用环境变量 `DEVICE_HARBOR_MIRRORS` 指向的镜像配置覆盖。Docker 需要预先安装并保持运行，否则环境检查会报 `DEVICE_HARBOR_DOCKER_UNAVAILABLE`。
- 运行真实桥接测试时，需要 Linux 环境和 OpenCode v2 的可执行文件。

请使用独立的开发环境。如果已有测试平台，可以直接部署用同一提交构建的 API、Web 和客户端。

## 1. 实现一个 Harbor Hook 方法

Hook 遵循 `agent-hook/v1` 契约，每个方法由 `Perturbation(name, hook, requires, apply, summary, ...)` 描述。示例使用 `tool.after` 这个 Hook，并要求桥接器具备 `tool.after.replace_output` 能力。已有的 `text_method()` 只改写文本，其余载荷原样保留。输入不匹配时，方法返回 `None`，现有的运行时会保留原结果，也不消耗试验预算。

在 `extensions/evaluation/benchmarks/harbor/reliability/hook/perturbations/tool_output/fixture_trailing_line.py` 中保存以下代码。

```python
from ..base import Perturbation
from .common import text_method

FIXTURE = '{"fixture":"order-status","status":"ok"}'

def transform(text):
    if text != FIXTURE:
        return None
    return text + "\n"

PERTURBATION = Perturbation(
    "fixture-trailing-line",
    "tool.after",
    "tool.after.replace_output",
    text_method(transform),
    "为固定测试 JSON 增加尾部换行",
    cli=True,
)
```

确认方法名称全局唯一。运行时和目录生成共用这个注册项。示例归入已有的 STRUCT 大类，这样可以在向导里直接选中它；默认条件沿用现有配置。只有已验证、且适用的桥接器才能执行这个方法。

### 1.1 固定试验范围

在同目录的 `__init__.py` 中加入 `from . import fixture_trailing_line`，并在已有的元组定义之后追加 `MODULES += (fixture_trailing_line,)`。只注册一次。Web 向导让用户选择大类和小类。当前 `freezeReliabilityConfig()` 会从目录默认值复制 `perturbTools=["*"]` 和 `maxInjections=1`，页面上没有单独的工具白名单输入框。如果只在本地测试里传入工具名，页面发起的运行范围就会和本地测试不一样。服务端组装运行计划时，还可以用 `plan.conditionTools` 按小类指定工具范围，它优先于冻结配置里的 `perturbTools`。这个字段只允许服务端设置，客户端提交的计划如果带有它，会被直接拒绝。

> **注意：修改 `condition_rules()` 是本示例的特殊处理，不是新增扰动的通用步骤**，示例这样做的目的是把注入限定到一个特定的测试工具。新增普通扰动时不需要修改它，沿用目录默认的工具范围和注入次数即可。

在 `reliability/__init__.py` 的 `condition_rules()` 中，在工具名和次数校验之后、`if CLASS_OF[condition] == "prompt":` 之前，加入下面的分支。其他方法的默认值保持不变。这样即使冻结的请求里带着通配符，实际的规则也只作用于指定的合成工具。自己编写的、直接调用 `HookRuntime` 的测试，仍然要显式传入受限后的规则。

```python
    if condition == "fixture-trailing-line":
        if tools not in (["*"], ["fixture_status"]):
            raise ValueError("fixture-trailing-line requires fixture_status")
        tools = ["fixture_status"]
        max_injections = 1
```

### 1.2 扩展机制

扰动放在 `reliability/hook/perturbations/` 下，一个大类一个目录，一个方法一个模块。`base.py` 定义 `Perturbation`、`Decision`、作用点和能力；`__init__.py` 保存大类注册表 `CLASSES`，并由它汇总出方法注册表 `REGISTRY`。

| 目录 | 大类 | 做什么 |
| --- | --- | --- |
| `api_error/` | `FAULT` | 工具执行前报错，或把执行后的结果置空、改坏或截断 |
| `tool_output/` | `STRUCT` | 改写工具成功返回的文本 |
| `prompt/` | `PROMPT` | 改写提示词。目前没有默认小类，不在目录中 |

每个方法是一个 Python 模块，用 `Perturbation(...)` 描述：

| 字段 | 含义 |
| --- | --- |
| `name` | 方法名，也是平台上的小类名，必须全局唯一 |
| `hook` | 作用点：`tool.before`（工具执行前）、`tool.after`（执行后）或 `prompt.before` |
| `requires` | 需要桥接器具备的能力，例如 `tool.after.replace_output` |
| `apply(payload, rule)` | 对一个事件的处理，返回 `Decision`。不适用时返回 `None`，不计入注入次数 |
| `summary` | 一句话说明模拟什么 |
| `messages` | 会注入给模型的全部固定文字 |
| `params` | 额外的规则字段及其校验方式。参数优先写死在模块里 |
| `cli` | 是否进入目录。只有 `cli=True` 的方法会出现在平台上 |

新增方法分两步：在大类目录下写模块，然后在该目录的 `__init__.py` 里导入它，并加入 `MODULES`。运行时、CLI、目录生成和一致性检查都从 `REGISTRY` 读取方法。从第一个符合条件的调用开始注入、注入次数、目标工具和替换大小上限都由运行时统一处理，方法模块不需要计数。`skill` 工具是例外：运行时对它的 `tool.before` 和 `tool.after` 事件只做记录，直接返回 `continue`，不交给任何方法，也不消耗注入次数。这样，加载 Skill 不会被扰动，预算留给任务工具。要让方法出现在页面上，还要登记中英文文案和展示示例，做法见[让页面与执行端读取同一版代码](#22-让页面与执行端读取同一版代码)的第 1 步。

注入方式由 `hook` 和 `requires` 决定，常用两种：

- `tool.before` 搭配 `tool.before.deny`：`apply` 返回 `Decision("error", message=...)`，工具不执行，模型看到一段错误文字，例如 `tool-timeout`。
- `tool.after` 搭配 `tool.after.replace_output`：`apply` 返回 `Decision("replace", payload=...)`，用新的文本替换工具的返回结果，例如 `text-envelope`。本文的示例属于这一种。

### 1.3 新增大类

大类由扰动注册表决定，平台不写死。新增一个大类分三步：

1. 新建 `perturbations/<目录名>/`，在它的 `__init__.py` 里声明 `LABEL`（大类名称）、`ROBUSTNESS`（对应的指标名，例如 `STRUCT`）和 `MODULES`（该大类的方法）。
2. 在 `perturbations/__init__.py` 的 `CLASSES` 中登记这个目录。
3. 在 `reliability/__init__.py` 的 `DEFAULT_CONDITIONS` 中为它指定默认小类。`catalog()` 只列出在这里有默认小类的大类。

每个大类对应报告里的一项鲁棒性指标，按实验中选中的大类自动生成，指标计算和结果页的代码不需要修改。小类得分是 `r = min(1, A/B)`，`A` 是扰动下的平均答对率，`B` 是不加扰动时的平均答对率；大类得分是各小类按可比较题数 `n` 加权的平均，即 `合计(r × n) ÷ 合计(n)`。在 `apps/web/src/i18n/zh.json` 和 `en.json` 中登记 `evaluation.reliability.classes.<指标名>.label` 和 `.description` 的文案，`reliability-ui-catalog.test.ts` 会检查它们是否存在。新增方法或大类都会改变目录版本，客户端和平台需要一起更新，见[配置和发布](#2-配置和发布)。

### 1.4 开发约束

| 约束 | 原因 |
| --- | --- |
| `hook/` 下只使用 Python 标准库 | 这部分代码会被上传到任意题目镜像中运行 |
| 作用点只使用现有的 `tool.before`、`tool.after` 和 `prompt.before` | 新的作用点要扩展 `agent-hook/v1` 契约，并让桥接器发出对应事件。OpenCode 桥接器目前只发出 `tool.before` 和 `tool.after` |
| 注入给模型的文字不能命中 Harbor 的错误规则，例如 `too many requests`、`rate limit`、`Request timed out` | Harbor 按文字模式识别模型供应商的错误，注入的文字如果被误认，这次运行的评分无效。`messages` 字段要列出全部会注入的文字 |
| 替换后的结果不超过 1000 行或 32 KiB | Agent 会截断过长的工具结果，改动无法原样到达模型。超过时本次注入被跳过，记为 `intervention.skipped`，并顺延到下一个调用 |
| 参数写死在模块里 | 同一种扰动在所有实验中含义一致。需要不同的参数时，新增一种扰动 |

## 2. 配置和发布

- 用 `extensions/evaluation/benchmarks/harbor/job.py reliability-catalog` 检查目录里是否包含这个方法，并记下目录版本。目录版本由当前的大类、方法和默认值生成。Core 的 `harbor-reliability-catalog.ts` 负责冻结选定的条件；设备的环境检查会核对桥接器能力和目录版本。
- 把同一份 Hook、平台包和客户端运行包发布到实际执行试验的设备上。在一个隔离的题包中提供只读的 `fixture_status` 工具，它只返回上面那个固定值。用框架现有的桥接器运行，在向导中只勾选 STRUCT 下的新小类，然后核对客户端展开后的实际规则：`targets` 应为 `["fixture_status"]`，`max_injections` 应为 1。
- 在中英文词典 `apps/web/src/i18n/zh.json` 和 `en.json` 中登记 `evaluation.reliability.subtypes.fixture-trailing-line.label` 和 `.description`，并按[让页面与执行端读取同一版代码](#22-让页面与执行端读取同一版代码)第 1 步的做法，扩展 `apps/web/src/lib/modules/evaluation/harbor-reliability.ts` 中的展示示例。发布前确认从用例配置、报告和证据页都能识别出这个方法。
- 参照[部署 Harbor Benchmark](../how-to/platform/harbor-benchmark.md)，准备好 Docker、锁定版本的 Harbor 运行环境、测试 Agent 和设备。无扰动的对照组和扰动组要使用相同的题目、模型和工具。试验结束后，收集这一次的配置、运行记录和 Hook 结果。

### 2.1 先证明平台能生成试次

下面的命令在仓库根目录生成真实的目录，用平台代码冻结小类并展开出各个试次。默认情况下，一道题会生成两个正常试次和一个使用新方法的试次。如果只勾选大类，使用的是该大类的默认小类。

```bash
set -eu
catalog_file=$(mktemp)
python3 extensions/evaluation/benchmarks/harbor/job.py reliability-catalog > "$catalog_file"
node --import tsx --input-type=commonjs - "$catalog_file" <<'JS'
const assert = require('node:assert/strict');
const { validateReliabilityCatalog } = require('./packages/core/evaluation/validation/harbor-reliability-catalog.ts');
const { freezeReliabilityConfig } = require('./packages/core/evaluation/application/harbor-reliability-catalog.ts');
const { reliabilitySlots } = require('./packages/core/evaluation/application/harbor-reliability-slots.ts');
const catalog = validateReliabilityCatalog(JSON.parse(require('node:fs').readFileSync(process.argv[2],'utf8')));
const name='fixture-trailing-line';
const config=freezeReliabilityConfig(catalog,['STRUCT'],[name]);
assert.equal(config.catalogVersion,catalog.version);
assert.deepEqual(config.conditions,{[name]:'STRUCT'});
assert.deepEqual(reliabilitySlots(config,Object.keys(config.conditions)),[
  {condition:'normal',repeat:1},{condition:'normal',repeat:2},{condition:name,repeat:1}]);
assert.throws(()=>freezeReliabilityConfig(catalog,['FAULT'],[name]));
console.log(config);
JS
```

### 2.2 让页面与执行端读取同一版代码

源码联调时，先执行下面的命令，再把输出中的两个实际路径分别用于下一步的配置和平台启动。测试题集使用仓库 `deploy/config-examples/` 中的清单格式。请提前准备好可连接的 ClickHouse；事务库可以沿用默认的 SQLite。如果使用已部署的环境，则使用与之配套的测试实例。

```bash
dev=$(mktemp -d)
bash scripts/prepare-deployment-env.sh "$dev/.env" source
release=$(mktemp -d)
node deploy/collectors/build-client-install.mjs "$release"
printf '配置文件 %s\n客户端发布目录 %s\n' "$dev/.env" "$release"
```

1. 把 `evaluation.reliability.subtypes.fixture-trailing-line.label` 设为「测试结果尾部换行」和「Fixture trailing newline」。对应的 `.description` 说明它只对固定的测试 JSON 加一个换行。在 `RELIABILITY_SUBTYPE_EXAMPLES` 中增加这个键：`hook` 设为 `tool.after`，`before` 设为示例 JSON 字符串，`after` 比 `before` 多一个可见的 `\n` 标记。
2. 按[部署 Harbor Benchmark](../how-to/platform/harbor-benchmark.md)准备好独立的 `EVALUATION_HARBOR_STORE`、`EVALUATION_BENCHMARK_SIGNING_KEY` 和测试题集清单 `EVALUATION_HARBOR_IMPORTS`。把上面输出的客户端发布目录的绝对路径写入临时配置的 `PLATFORM_INSTALL_ARTIFACT_DIRECTORY`。执行 `AGENT_INSIGHT_ENV_FILE="$dev/.env" bash scripts/start-source.sh "$dev"`，等 API 和 Web 就绪后，重新安装并启动常驻的设备客户端。在安装页（`/accessconfig/install`）确认设备在线。
3. 登录后检查 `GET /v1/projects/default/evaluation/benchmark/reliability/catalog` 的返回里有新增的方法，并且版本与上面 CLI 输出的一致。注意：如果只有规则的实现变了，目录摘要可能不变，所以还要核对客户端的构建版本。选择一个支持可靠性实验的具体 OpenCode v2 Agent，完成环境检查。版本不符时，重新下发客户端并再次检查。
4. 准备题目、核对基线并注册工具。

   - 准备题目：要求测试 Agent 调用题目提供的只读 `fixture_status`，根据返回值回答 `ok`，评分器按答案给二元分。
   - 核对基线：先从基线的 `tool.after` 核对实际工具名和文本。
   - 注册工具：若框架没有这个工具，需在隔离测试 Agent 中注册它，例如用 `def fixture_status(): return '{"fixture":"order-status","status":"ok"}'` 作为实现。仅在题面提到该名称不会创建工具。

   工具必须返回原始文本，不带包装、空格和末尾的换行。

5. 新建一个 Harbor Benchmark 实验（`/experiments/new`），锁定同一道题、设备、Agent 和模型，启用可靠性评测，并且只勾选这个小类。报告里应出现三次独立运行。无扰动的基线不能出现任何干预，扰动的试次必须有反馈证据。没有调用工具或文本不符的试次会被标为未触发，不能用它来判断模型的鲁棒性。

## 3. 验证 Hook、应用和反馈

在仓库根目录运行以下命令。它只用本地 Python 和合成事件。

```bash
PYTHONPATH=extensions/evaluation/benchmarks/harbor PYTHONDONTWRITEBYTECODE=1 python3 - <<'PY'
import tempfile
from pathlib import Path
from reliability import catalog, condition_rules
from reliability.evidence import hook_summary
from reliability.hook.runtime import HookRuntime, sha

name = "fixture-trailing-line"
original = '{"fixture":"order-status","status":"ok"}'
assert any(item["name"] == name for item in catalog()["conditions"])
rules = condition_rules(name)
assert rules[0]["targets"] == ["fixture_status"] and rules[0]["max_injections"] == 1
events = []
runtime = HookRuntime("fixture-trial", rules, sink=events.append)
runtime.dispatch({"hook":"bridge.ready", "payload":{"pid":42}})

def result(tool, call_id, text):
    runtime.dispatch({"hook":"tool.before", "tool":tool, "call_id":call_id, "payload":{}})
    return runtime.dispatch({"hook": "tool.after", "tool": tool, "call_id": call_id, "payload": {"text": text}})

assert result("other", "ignored", original)["action"] == "continue"
assert result("fixture_status", "skipped", "other input")["action"] == "continue"
decision = result("fixture_status", "call-1", original)
assert decision["action"] == "replace"
assert decision["payload"]["text"] == original + "\n"
assert result("fixture_status", "call-2", original)["action"] == "continue"
assert runtime.summary()["applied"] == 0
digest = sha(decision["payload"]["text"])
runtime.dispatch({"hook":"host.applied", "tool":"fixture_status", "call_id":"call-1",
                  "payload":{"intervention_id":decision["intervention_id"], "feedback_sha256":digest}})
runtime.dispatch({"hook":"model.feedback", "tool":"fixture_status", "call_id":"call-1",
                  "payload":{"feedback_sha256":digest}})
assert runtime.summary()["model_feedback_confirmed"] == 1
with tempfile.TemporaryDirectory() as folder:
    agent = Path(folder)
    report = hook_summary(agent, rules, events, "fixture-trial")
    assert report["strict"], report["failedChecks"]
    assert [report[k] for k in ("decided","applied","modelFeedbackConfirmed")] == [1,1,1]
    assert not hook_summary(agent, rules, events[:-1], "fixture-trial")["strict"]
    normal = HookRuntime("baseline", condition_rules("normal"))
    assert normal.dispatch({"hook":"tool.after","tool":"fixture_status",
        "call_id":"control","payload":{"text":original}})["action"] == "continue"
    print(report)
PY
```

扩展 `test/UT/extensions/evaluation/harbor/harbor_reliability_test.py` 中已有的规则测试和证据测试，覆盖这几种情况：工具名错误、非文本输出、内容没有变化、超过反馈大小限制、目录版本不匹配。再配合服务端和客户端的回归测试一起运行。

```bash
python3 -m unittest discover -s test/UT/extensions/evaluation/harbor -p harbor_reliability_test.py -k ReliabilityCatalogTest
python3 -m unittest discover -s test/UT/extensions/evaluation/harbor -p harbor_reliability_test.py -k HookFeedbackLimitTest
node --import tsx --test test/UT/core/evaluation/harbor-reliability.test.ts test/UT/apps/client/harbor-reliability.test.ts test/UT/apps/server/evaluation/harbor-reliability-http.test.ts
```

`HookFeedbackLimitTest` 中的 `test_skill_is_observed_without_consuming_the_tool_perturbation` 验证了 `skill` 工具的两点行为：对它派发 `tool.before` 和 `tool.after` 都返回 `continue`，事件照常记录；之后对任务工具的第一次命中仍然消耗预算，计数为 1。

新增方法后，再运行下面两项现成的测试。第一项检查目录里的每个大类和小类都有中英文文案，并且页面展示的修改前后示例与 Python 的实际输出一致。第二项启动本机的 OpenCode 并挂载真实的桥接器，核对模型实际读到的内容与注入决定是否一致。运行前把环境变量 `INSIGHT_TEST_OPENCODE_V2` 指向 OpenCode v2 的 Linux 可执行文件，否则这项测试会被跳过。新增的 `tool.after` 方法会自动纳入这项测试。

```bash
node --import tsx --test test/UT/apps/web/evaluation/reliability-ui-catalog.test.ts
INSIGHT_TEST_OPENCODE_V2=/path/to/opencode python3 -m unittest discover -s test/UT/extensions/evaluation/harbor -p harbor_reliability_test.py -k OpenCodeMountedBridgeTest
```

上面除 `OpenCodeMountedBridgeTest` 以外的测试使用的是构造出来的宿主回执，验证的是 Hook 和证据判定逻辑。接下来用实际的框架桥接器跑一组基线和一组扰动，并核对以下内容：Trial 的 `agent/hooks.jsonl` 第一条是 `bridge.ready`；各事件的 `run_id` 一致，序号从 1 开始连续；`agent/reliability-bridge-errors.jsonl` 中没有失败记录。再逐个核对 `intervention.decided`、`host.applied` 和 `model.feedback` 这三类事件的 Trial、调用 ID 和反馈摘要是否对应。报告应能区分已决定、已执行、反馈已确认和未触发四种状态。模型是否察觉了变化、任务是否正确完成，由评估结果单独判定。

### 3.1 排查不一致

| 现象 | 首先检查 |
| --- | --- |
| CLI 有新方法但向导没有 | 比对平台 API 返回的目录版本、所选 Agent、大类和实际 API 镜像内的扩展 |
| 新增大类后向导里没有这个大类 | 检查 `DEFAULT_CONDITIONS` 是否为它指定了默认小类，见[新增大类](#13-新增大类) |
| 已派发但 `decided=0` | 对照 tool.after 的真实工具 ID 和完整的固定 JSON，排查多余换行、格式包装及 feedback limit |
| 决策存在但无确认 | 检查桥接器声明、`host.applied` 的调用身份，核对实际出站请求是否保留尾部换行。桥接器裁剪文本时不能手工补证据 |
| 有反馈仍不可比较 | 检查同题基线、二元评分有效性、Trial 完成状态与 `failedChecks` |

## 4. 如需接到设备的单次故障试验

设备试验由 `packages/core/foundation/fault-injection/application/fault-lifecycle.ts` 调度；设备客户端的 `handlers/fault-execution.ts` 负责固定工作区、限制运行时长、处理取消和回执。

1. 需要新增产品侧的故障模式时，在 `packages/core/evaluation/adapters/fault-modes/builtin-catalog.json` 中登记稳定的模式、子模式和适用的框架，并更新中英文展示文案。模式目录只是对场景的描述，设备上的实际执行依赖于运行器。
2. 为本次部署准备受控的测试资源。安装文件按 `PLATFORM_FAULT_DISTRIBUTION_DIRECTORY` 归档，沿用当前的发布目录和访问接口。通过 `FAULT_WORKER_RUNNER`、`FAULT_WORKER_INVENTORY` 以及工作目录、输出目录的约定，把实际运行器绑定进来。运行前，按 `faultId`、子模式和框架校验本设备支持哪些组合。当前 `apps/client/cli/run-opencode-fault.mjs` 只接受 `opencode / thinking-dead-loop / 2` 这一种。实现时对照 `apps/client/src/handlers/fault-execution.ts` 里的 `readFaultRunnerSettings`、`validateFaultCommand`、`faultRunnerArgs` 和 `readFaultRunnerReport`。测试前，准备好 `FAULT_WORKER_WORKSPACE_ROOT` 和 `FAULT_WORKER_OUTPUT_DIRECTORY`：两个目录都要事先存在，且不能互相嵌套；然后在工作区根目录下创建选中的子工作区。配置和清单格式见[选择故障场景并验证同设备恢复](../how-to/reliability/fault-trials.md)。新增组合要补上对应的执行分支和调度规则。
3. 发布前验证以下几点：没有相应能力的设备收不到新方法；取消或超时后，运行器会退出并清理测试资源；重复投递时，沿用原任务的回执。检查设备日志、运行报告以及对应 Trace 的实际变化，然后再判断故障是否触发。涉及恢复的结果，沿用独立的恢复验收。

## 清理

- 按 `Ctrl+C` 停止[让页面与执行端读取同一版代码](#22-让页面与执行端读取同一版代码)中启动的平台。
- 删除临时目录和文件：`$dev`、`$release` 和[先证明平台能生成试次](#21-先证明平台能生成试次)中的 `$catalog_file`。`$dev/.env` 含有生成的凭据。
- 本次导入的测试题集和平台产物保存在 `EVALUATION_HARBOR_STORE` 指向的目录，测试结束后按需删除。

## 术语

| 术语 | 含义 |
| --- | --- |
| Hook | Agent 框架在工具调用等节点回调外部程序的机制。本文的方法使用 `agent-hook/v1` 契约。 |
| 方法 | 一种具体的故障注入，例如工具超时、改写工具输出。每个方法是一个 Python 模块，用 `Perturbation(...)` 描述。 |
| 作用点 | 桥接器发出、方法可以介入的事件，即 `Perturbation` 的 `hook`。现有 `tool.before`、`tool.after` 和 `prompt.before` 三种。 |
| 能力 | 桥接器支持的操作，即 `Perturbation` 的 `requires`。例如 `tool.before.deny`（阻止工具执行并返回错误文字）和 `tool.after.replace_output`（替换工具返回的文本）。 |
| 桥接器 | 安装在 Agent 运行环境里的小程序。它把框架的 Hook 事件转给运行时，再把运行时的决定应用到工具调用上。 |
| 运行时 | `HookRuntime` 对象。它接收 Hook 事件、按规则做决定并记录证据，决定、计数和证据按 Trial 隔离。 |
| 大类 | 扰动的一级分类，例如 `FAULT`、`STRUCT`。每个方法归属一个大类。 |
| 小类 | 大类下的一个具体方法，例如 `line-numbers`。页面上叫小类，代码里是 `Perturbation` 的 `name`。 |
| `REGISTRY` | 全部方法的注册表，由各大类的 `MODULES` 汇总而成。运行时、CLI、目录生成和一致性检查都读取它。 |
| `STRUCT` | 「工具输出篡改」大类，对应 `perturbations/tool_output/` 目录。本文的示例归入这一类。 |
| Trial | 一道题的一次独立运行。同一道题会有多个 Trial，包括无扰动的基线和扰动运行。 |
| 目录与目录版本 | 平台提供的全部大类、方法和默认值。目录版本由当前大类、方法和默认值生成。 |
| 冻结 | 实验创建时固定选定的大类、小类、目录版本和默认值，由 `freezeReliabilityConfig()` 完成。之后的运行和报告都引用这份配置。 |
| 试验预算 | 一个 Trial 内每个方法最多注入的次数，即 `max_injections`。输入不匹配时方法返回 `None`，不消耗预算。 |
| `bridge.ready` | 桥接器在 Trial 启动时发出的事件。运行时只记录它。 |
| `tool.before`、`tool.after` | 桥接器在每次工具调用执行前、返回结果后发出的事件。运行时把它交给在对应 Hook 上生效的方法。没有方法命中时返回 `continue`；命中时返回带 `intervention_id` 的决定，例如 `replace`（用 `payload` 替换原结果）或 `error`（让调用失败，把 `message` 交给模型）。 |
| `intervention.decided`、`intervention.skipped` | 运行时自己写入事件流的事件。方法命中并给出决定时记 `intervention.decided`；替换内容超过宿主的反馈上限、本次不注入时记 `intervention.skipped`，预算留给后面的调用。 |
| `host.applied` | 桥接器在宿主实际应用决定之后发出的事件，带 `intervention_id`。运行时核对调用身份后，把这次干预记为已应用。 |
| `model.feedback` | 桥接器在每次模型请求发出时发出的事件，报告请求中包含的工具结果，带 `feedback_sha256`。它与 `host.applied` 的摘要一致时，运行时记为反馈已确认。 |
