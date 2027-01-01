# Fault injection method development

[Documentation](../../README.md) · [简体中文](../../zh/develop-guide/develop-fault-injection.md)

This guide introduces the Hook extension mechanism of Harbor reliability experiments and takes adding one perturbation method as its example: appending a newline to the fixed JSON result of a read-only test tool in an isolated synthetic task set. The example is deliberately small. It is used to verify stability, injection evidence and the reporting pipeline. All examples handle only demo data and tool outputs within the current Trial.

| Integration path | Current entry point | Owner |
| --- | --- | --- |
| Harbor perturbation | The reliability subtype in the experiment wizard. Each Trial pins the conditions, the catalog version and the evidence | `extensions/evaluation/benchmarks/harbor/reliability/hook/perturbations/` |
| Single device fault trial | The reliability page, where you select the fault mode, submode, device and model | The Foundation fault-injection service, the device runner and the matching release assets |

## Before you start

Before writing code, define a few things clearly: what the injection input is, how far its impact reaches, what it modifies, when a run counts as not triggered, and what evidence verifies it.

Before development, read [Develop and review modules in the frontend/backend refactor](../how-to/platform/refactor-module-boundaries.md), [Extend a Web page](../how-to/platform/extend-web.md) and the repository's [Select fault scenarios and verify recovery on the same device](../how-to/reliability/fault-trials.md). For directory and dependency conventions, see `AGENTS.md` as well.

All commands run from the repository root. Writing the method needs no extra environment, and the local catalog tests and evidence tests need only Python 3.11+; they do not need a running model. Prepare the rest when you reach the step that needs it:

- Generating the catalog, freezing trials and running the regression tests need Bash and Node.js 22.13+. Run `npm ci` first to install dependencies from the lock file.
- Running real Trials on the platform also needs a reachable ClickHouse, Python 3.11+ and pip, Docker, Harbor 0.27.0 and an Agent that can use the test tool.
- The device side checks the runtime environment. When Harbor 0.27.0 is not found, the client installs it into the device's state directory; when uv is missing, it downloads uv automatically. The download addresses can be overridden through the mirror configuration that the environment variable `DEVICE_HARBOR_MIRRORS` points to. Docker must be installed beforehand and kept running; otherwise the environment check reports `DEVICE_HARBOR_DOCKER_UNAVAILABLE`.
- Running the real bridge test needs Linux and an OpenCode v2 executable.

Use a separate development environment. If you already have a test platform, you can deploy the API, Web app and client built from the same commit directly.

## 1. Implement a Harbor Hook method

Hooks follow the `agent-hook/v1` contract, and each method is described by `Perturbation(name, hook, requires, apply, summary, ...)`. The example uses the `tool.after` Hook and requires the bridge to have the `tool.after.replace_output` capability. The existing `text_method()` only rewrites the text and keeps the rest of the payload as it is. When the input does not match, the method returns `None`; the existing runtime then keeps the original result and does not use up the trial budget.

Save the following code in `extensions/evaluation/benchmarks/harbor/reliability/hook/perturbations/tool_output/fixture_trailing_line.py`.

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

Make sure the method name is globally unique. The runtime and catalog generation share this registration. The example goes into the existing STRUCT class so that it can be selected directly in the wizard; its default conditions follow the existing configuration. Only a bridge that has been verified as applicable can run the method.

### 1.1 Pin the trial scope

In the `__init__.py` of the same directory, add `from . import fixture_trailing_line`, and append `MODULES += (fixture_trailing_line,)` after the existing tuple definition. Register it only once. The Web wizard lets the user select the class and the subtype. Currently `freezeReliabilityConfig()` copies `perturbTools=["*"]` and `maxInjections=1` from the catalog defaults, and the page has no separate tool allowlist input. If you pass tool names only in local tests, the scope of runs started from the page will differ from that of your local tests. When the server assembles a run plan, it can also use `plan.conditionTools` to set the tool scope per subtype, which takes precedence over `perturbTools` in the frozen configuration. Only the server may set this field; a plan submitted by the client that carries it is rejected outright.

> **Note: changing `condition_rules()` is specific to this example, not a general step for adding a perturbation.** The example does it to limit the injection to one particular test tool. When you add an ordinary perturbation, leave `condition_rules()` unchanged and use the default tool scope and injection count from the catalog.

In `condition_rules()` in `reliability/__init__.py`, add the following branch after the tool name and count validation and before `if CLASS_OF[condition] == "prompt":`. Keep the default values of the other methods unchanged. Then, even if the frozen request carries a wildcard, the actual rule applies only to the specified synthetic tool. Your own tests that call `HookRuntime` directly still have to pass the restricted rule explicitly.

```python
    if condition == "fixture-trailing-line":
        if tools not in (["*"], ["fixture_status"]):
            raise ValueError("fixture-trailing-line requires fixture_status")
        tools = ["fixture_status"]
        max_injections = 1
```

### 1.2 Extension mechanism

Perturbations live under `reliability/hook/perturbations/`, with one directory per class and one module per method. `base.py` defines `Perturbation`, `Decision`, the hook points and the capabilities. `__init__.py` holds the class registry `CLASSES`, from which the method registry `REGISTRY` is built.

| Directory | Class | What it does |
| --- | --- | --- |
| `api_error/` | `FAULT` | Fails a tool before it runs, or empties, corrupts or truncates its result after it runs |
| `tool_output/` | `STRUCT` | Rewrites the text that a tool returns successfully |
| `prompt/` | `PROMPT` | Rewrites the prompt. It currently has no default subtype and is not listed in the catalog |

Each method is a Python module described with `Perturbation(...)`:

| Field | Meaning |
| --- | --- |
| `name` | The method name, which is also the subtype name on the platform. It must be globally unique |
| `hook` | The hook point: `tool.before` (before the tool runs), `tool.after` (after it runs) or `prompt.before` |
| `requires` | The capability the bridge must have, for example `tool.after.replace_output` |
| `apply(payload, rule)` | What to do with one event. It returns a `Decision`. When not applicable, it returns `None` and no injection is counted |
| `summary` | One line describing what the method simulates |
| `messages` | Every piece of fixed text it can inject into what the model sees |
| `params` | Extra rule fields and how to validate them. Prefer fixing parameters in the module |
| `cli` | Whether the method is listed in the catalog. Only methods with `cli=True` appear on the platform |

Adding a method takes two steps: write the module in the class directory, then import it in that directory's `__init__.py` and add it to `MODULES`. The runtime, the CLI, catalog generation and the conformance check all read methods from `REGISTRY`. The runtime handles where injection starts (the first eligible call), the injection count, the target tools and the replacement size limit, so the method module does no counting. The `skill` tool is an exception: for its `tool.before` and `tool.after` events, the runtime only records the event and returns `continue` directly. No method sees these events, and no injection count is used. This way loading a Skill is never perturbed, and the budget is left to task tools. To show the method on the page, you also register Chinese and English copy and a display example; see step 1 of [Make the page and the executor read the same version of the code](#22-make-the-page-and-the-executor-read-the-same-version-of-the-code).

The injection mode is decided by `hook` and `requires`. Two modes are common:

- `tool.before` with `tool.before.deny`: `apply` returns `Decision("error", message=...)`. The tool does not run and the model sees an error text, for example with `tool-timeout`.
- `tool.after` with `tool.after.replace_output`: `apply` returns `Decision("replace", payload=...)`. The tool's result is replaced with new text, for example with `text-envelope`. The example in this guide uses this mode.

### 1.3 Adding a class

Classes are decided by the perturbation registry; the platform does not hard-code them. Adding a class takes three steps:

1. Create `perturbations/<directory>/`. In its `__init__.py`, declare `LABEL` (the class name), `ROBUSTNESS` (the name of its metric, for example `STRUCT`) and `MODULES` (the methods of the class).
2. Register the directory in `CLASSES` in `perturbations/__init__.py`.
3. Give it default subtypes in `DEFAULT_CONDITIONS` in `reliability/__init__.py`. `catalog()` lists only classes that have default subtypes there.

Each class corresponds to one robustness metric in the report. The metrics are generated from the classes selected in the experiment, so the metric calculation and the report page need no code changes. A subtype's score is `r = min(1, A/B)`, where `A` is the average correct rate under the perturbation and `B` is the average correct rate without it. The class score is the average of its subtypes weighted by the number of comparable tasks `n`, that is `sum(r × n) / sum(n)`. Register the copy for `evaluation.reliability.classes.<metric name>.label` and `.description` in `apps/web/src/i18n/zh.json` and `en.json`; `reliability-ui-catalog.test.ts` checks that it exists. A new method or class changes the catalog version, so the client and the platform must be updated together; see [Configure and release](#2-configure-and-release).

### 1.4 Development constraints

| Constraint | Reason |
| --- | --- |
| Use only the Python standard library under `hook/` | This code is uploaded into arbitrary task images and runs there |
| Use only the existing hook points `tool.before`, `tool.after` and `prompt.before` | A new hook point requires extending the `agent-hook/v1` contract and making the bridge emit the event. The OpenCode bridge currently emits only `tool.before` and `tool.after` |
| Text injected into what the model sees must not match Harbor's error rules, such as `too many requests`, `rate limit` and `Request timed out` | Harbor recognizes model-provider errors by text patterns. If injected text is mistaken for one, the grade of the run is invalid. List every piece of injected text in the `messages` field |
| A replacement result must not exceed 1000 lines or 32 KiB | Agents cut long tool results, so the change would not reach the model as written. A larger result is skipped and recorded as `intervention.skipped`, and the injection moves on to the next call |
| Fix parameters in the module | The same perturbation means the same thing in every experiment. When different parameters are needed, add a new perturbation |

## 2. Configure and release

- Use `extensions/evaluation/benchmarks/harbor/job.py reliability-catalog` to check that the catalog contains the method, and write down the catalog version. The catalog version is generated from the current classes, methods and defaults. Core's `harbor-reliability-catalog.ts` freezes the selected conditions, and the device environment check verifies the bridge capabilities and the catalog version.
- Publish the same Hook, platform package and client runtime package to the device that actually runs the trial. Provide a read-only `fixture_status` tool in an isolated task package; it returns only the fixed value above. Run with the framework's existing bridge, select only the new subtype under STRUCT in the wizard, and then check the rule actually expanded on the client: `targets` should be `["fixture_status"]` and `max_injections` should be 1.
- Register `evaluation.reliability.subtypes.fixture-trailing-line.label` and `.description` in the Chinese and English dictionaries `apps/web/src/i18n/zh.json` and `apps/web/src/i18n/en.json`, and extend the display examples in `apps/web/src/lib/modules/evaluation/harbor-reliability.ts` as described in step 1 of [Make the page and the executor read the same version of the code](#22-make-the-page-and-the-executor-read-the-same-version-of-the-code). Before the release, confirm that the method can be identified from the case configuration, the report and the evidence page.
- Following [Run a Harbor benchmark](../how-to/platform/harbor-benchmark.md), prepare Docker, the pinned Harbor runtime version, the test Agent and the device. The unperturbed control group and the perturbed group must use the same task, model and tools. After the trial, collect the configuration of that run, the run records and the Hook results.

### 2.1 Prove first that the platform can generate trials

The following command generates the real catalog from the repository root, freezes the subtype with the platform code and expands it into trials. By default, one task produces two normal trials and one trial that uses the new method. If you select only the class, the default subtype of that class is used.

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

### 2.2 Make the page and the executor read the same version of the code

For a source-code development run, run the following command first, then use the two actual paths in its output for the next step's configuration and for starting the platform. The test task set uses the manifest format in the repository's `deploy/config-examples/`. Prepare a reachable ClickHouse in advance; the transactional database can remain the default SQLite. If you use an already deployed environment, use the test instance that goes with it.

```bash
dev=$(mktemp -d)
bash scripts/prepare-deployment-env.sh "$dev/.env" source
release=$(mktemp -d)
node deploy/collectors/build-client-install.mjs "$release"
printf '配置文件 %s\n客户端发布目录 %s\n' "$dev/.env" "$release"
```

1. Set `evaluation.reliability.subtypes.fixture-trailing-line.label` to `测试结果尾部换行` in the Chinese dictionary and `Fixture trailing newline` in the English one. The matching `.description` states that the method only adds one newline to the fixed test JSON. Add this key to `RELIABILITY_SUBTYPE_EXAMPLES`: set `hook` to `tool.after`, set `before` to the example JSON string, and make `after` carry one more visible `\n` marker than `before`.
2. Following [Run a Harbor benchmark](../how-to/platform/harbor-benchmark.md), prepare a separate `EVALUATION_HARBOR_STORE`, `EVALUATION_BENCHMARK_SIGNING_KEY` and the test task set manifest `EVALUATION_HARBOR_IMPORTS`. Write the absolute path of the client release directory printed above into `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` in the temporary configuration. Run `AGENT_INSIGHT_ENV_FILE="$dev/.env" bash scripts/start-source.sh "$dev"`, wait for the API and Web app to be ready, then reinstall and start the resident device client. Confirm on the installation page (`/accessconfig/install`) that the device is online.
3. After signing in, check that the response of `GET /v1/projects/default/evaluation/benchmark/reliability/catalog` contains the new method and that its version matches the CLI output above. Note that if only the rule implementation has changed, the catalog digest may stay the same, so also check the client build version. Select a specific OpenCode v2 Agent that supports reliability experiments and complete the environment check. If the versions do not match, redeploy the client and check again.
4. Prepare the task, check the baseline and register the tool.

   - Prepare the task: require the test Agent to call the read-only `fixture_status` tool provided by the task and answer `ok` based on the returned value. The scorer gives a binary score based on the answer.
   - Check the baseline: first check the actual tool name and text from the baseline's `tool.after`.
   - Register the tool: if the framework does not have this tool, register it in the isolated test Agent, for example with `def fixture_status(): return '{"fixture":"order-status","status":"ok"}'` as the implementation. Mentioning the name in the task description alone does not create the tool.

   The tool must return the raw text, with no wrapping, no spaces and no trailing newline.

5. Create a new Harbor Benchmark experiment (`/experiments/new`), pin the same task, device, Agent and model, enable reliability evaluation and select only this subtype. The report should show three independent runs. The unperturbed baseline must not show any intervention, and the perturbed trial must have feedback evidence. Trials with no tool call or with mismatched text are marked as not triggered; do not use them to judge the robustness of the model.

## 3. Verify the Hook, the application and the feedback

Run the following command from the repository root. It uses only local Python and synthetic events.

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

Extend the existing rule and evidence tests in `test/UT/extensions/evaluation/harbor/harbor_reliability_test.py` to cover these cases: a wrong tool name, non-text output, no change, exceeding the feedback size limit and a catalog version mismatch. Then run them together with the server-side and client-side regression tests.

```bash
python3 -m unittest discover -s test/UT/extensions/evaluation/harbor -p harbor_reliability_test.py -k ReliabilityCatalogTest
python3 -m unittest discover -s test/UT/extensions/evaluation/harbor -p harbor_reliability_test.py -k HookFeedbackLimitTest
node --import tsx --test test/UT/core/evaluation/harbor-reliability.test.ts test/UT/apps/client/harbor-reliability.test.ts test/UT/apps/server/evaluation/harbor-reliability-http.test.ts
```

`test_skill_is_observed_without_consuming_the_tool_perturbation` in `HookFeedbackLimitTest` verifies two things about the `skill` tool: dispatching `tool.before` and `tool.after` for it both returns `continue` while the events are still recorded, and the first hit on a task tool afterwards still consumes the budget, with a count of 1.

After adding a method, run the two existing tests below as well. The first checks that every class and subtype in the catalog has Chinese and English copy, and that the before/after examples shown on the page match the actual Python output. The second starts OpenCode on this machine with the real bridge mounted and checks that what the model actually reads matches the injection decision. Before running it, set the `INSIGHT_TEST_OPENCODE_V2` environment variable to an OpenCode v2 Linux executable; otherwise the test is skipped. A new `tool.after` method is included in this test automatically.

```bash
node --import tsx --test test/UT/apps/web/evaluation/reliability-ui-catalog.test.ts
INSIGHT_TEST_OPENCODE_V2=/path/to/opencode python3 -m unittest discover -s test/UT/extensions/evaluation/harbor -p harbor_reliability_test.py -k OpenCodeMountedBridgeTest
```

Apart from `OpenCodeMountedBridgeTest`, the tests above use constructed host receipts, so they verify the Hook and the evidence decision logic. Next, run one baseline set and one perturbed set with the real framework bridge, and check the following: the first entry of the Trial's `agent/hooks.jsonl` is `bridge.ready`; the `run_id` of every event matches and the sequence numbers are consecutive starting from 1; `agent/reliability-bridge-errors.jsonl` contains no failures. Then check, one by one, that the Trial, call ID and feedback digest of `intervention.decided`, `host.applied` and `model.feedback` correspond to each other. The report should distinguish four states: decided, applied, feedback confirmed and not triggered. Whether the model noticed the change and whether the task was completed correctly are judged separately by the evaluation result.

### 3.1 Troubleshoot mismatches

| Symptom | Check first |
| --- | --- |
| The CLI shows the new method but the wizard does not | Compare the catalog version returned by the platform API, the selected Agent, the class and the extensions inside the actual API image |
| A new class is missing from the wizard | Check that `DEFAULT_CONDITIONS` gives it default subtypes; see [Adding a class](#13-adding-a-class) |
| Dispatched but `decided=0` | Compare the real tool ID and the complete fixed JSON of tool.after; look for extra newlines, format wrapping and the feedback limit |
| A decision exists but there is no confirmation | Check the bridge declaration and the call identity in `host.applied`, and check whether the actual outbound request keeps the trailing newline. When the bridge trims the text, do not add evidence by hand |
| Feedback exists but the runs are still not comparable | Check the baseline for the same task, the validity of the binary score, the Trial's completion state and `failedChecks` |

## 4. If you need a single device fault trial

Device trials are scheduled by `packages/core/foundation/fault-injection/application/fault-lifecycle.ts`. The device client's `handlers/fault-execution.ts` is responsible for pinning the workspace, limiting the run time, handling cancellation and producing receipts.

1. To add a fault mode on the product side, register the stable mode, its submodes and the applicable frameworks in `packages/core/evaluation/adapters/fault-modes/builtin-catalog.json`, and update the Chinese and English display text. The mode catalog only describes scenarios; actual execution on the device depends on the runner.
2. Prepare controlled test resources for this deployment. Installation files are archived under `PLATFORM_FAULT_DISTRIBUTION_DIRECTORY`, following the current release directory and access interface. Bind the actual runner through `FAULT_WORKER_RUNNER`, `FAULT_WORKER_INVENTORY` and the working directory and output directory conventions. Before a run, check which combinations this device supports by `faultId`, submode and framework. Currently `apps/client/cli/run-opencode-fault.mjs` accepts only `opencode / thinking-dead-loop / 2`. When implementing, refer to `readFaultRunnerSettings`, `validateFaultCommand`, `faultRunnerArgs` and `readFaultRunnerReport` in `apps/client/src/handlers/fault-execution.ts`. Before testing, prepare `FAULT_WORKER_WORKSPACE_ROOT` and `FAULT_WORKER_OUTPUT_DIRECTORY`: both directories must already exist and must not be nested inside each other. Then create the selected sub-workspace under the workspace root. For the configuration and manifest formats, see [Select fault scenarios and verify recovery on the same device](../how-to/reliability/fault-trials.md). A new combination needs a matching execution branch and scheduling rule.
3. Before the release, verify the following: a device without the matching capability cannot receive the new method; after a cancellation or a timeout, the runner exits and cleans up the test resources; a repeated delivery reuses the receipt of the original task. Check the device logs, the run report and the actual changes in the corresponding Trace, and only then decide whether the fault was triggered. Results that involve recovery follow the separate recovery acceptance.

## Clean up

- Press `Ctrl+C` to stop the platform started in [Make the page and the executor read the same version of the code](#22-make-the-page-and-the-executor-read-the-same-version-of-the-code).
- Delete the temporary directories and files: `$dev`, `$release` and `$catalog_file` from [Prove first that the platform can generate trials](#21-prove-first-that-the-platform-can-generate-trials). `$dev/.env` contains generated credentials.
- The test task set imported in this run and the platform artifacts are stored in the directory that `EVALUATION_HARBOR_STORE` points to; delete them after testing as needed.

## Glossary

| Term | Meaning |
| --- | --- |
| Hook | A mechanism through which the Agent framework calls back to an external program at points such as tool calls. The method in this guide uses the `agent-hook/v1` contract. |
| Method | One specific fault injection, such as a tool timeout or a rewritten tool output. Each method is a Python module described with `Perturbation(...)`. |
| Hook point | An event the bridge emits that a method can act on, that is, the `hook` of a `Perturbation`. There are three: `tool.before`, `tool.after` and `prompt.before`. |
| Capability | An operation the bridge supports, that is, the `requires` of a `Perturbation`. For example, `tool.before.deny` (stop the tool call and return an error text) and `tool.after.replace_output` (replace the text a tool returns). |
| Bridge | A small program installed in the Agent's runtime environment. It forwards the framework's Hook events to the runtime and applies the runtime's decisions to tool calls. |
| Runtime | The `HookRuntime` object. It receives Hook events, makes decisions by rules and records evidence. Decisions, counts and evidence are isolated per Trial. |
| Class | A top-level group of perturbations, such as `FAULT` or `STRUCT`. Each method belongs to one class. |
| Subtype | One specific method under a class, for example `line-numbers`. The page calls it a subtype; in the code it is the `name` of a `Perturbation`. |
| `REGISTRY` | The registry of all methods, built from the `MODULES` of every class. The runtime, the CLI, catalog generation and the conformance check all read it. |
| `STRUCT` | The "tool output tampering" class, which corresponds to the `perturbations/tool_output/` directory. The example in this guide belongs to this class. |
| Trial | One independent run of one task. The same task has several Trials, including an unperturbed baseline and perturbed runs. |
| Catalog and catalog version | All the classes, methods and defaults that the platform provides. The catalog version is generated from the current classes, methods and defaults. |
| Freeze | Fixing the selected class, subtype, catalog version and defaults when the experiment is created, done by `freezeReliabilityConfig()`. Later runs and reports all refer to this configuration. |
| Trial budget | The maximum number of injections per method within one Trial, that is, `max_injections`. When the input does not match, the method returns `None` and does not use up the budget. |
| `bridge.ready` | The event the bridge emits when a Trial starts. The runtime only records it. |
| `tool.before`, `tool.after` | The events the bridge emits before each tool call runs and after it returns. The runtime passes them to the methods that are in effect on the corresponding Hook. When no method matches, it returns `continue`; when one matches, it returns a decision with an `intervention_id`, such as `replace` (replace the original result with `payload`) or `error` (make the call fail and pass `message` to the model). |
| `intervention.decided`, `intervention.skipped` | Events that the runtime writes to the event stream itself. It records `intervention.decided` when a method matches and gives a decision. It records `intervention.skipped` when the replacement content exceeds the host's feedback limit and no injection happens this time; the budget is left for later calls. |
| `host.applied` | The event the bridge emits after the host has actually applied a decision, carrying `intervention_id`. After checking the call identity, the runtime records the intervention as applied. |
| `model.feedback` | The event the bridge emits each time a model request goes out. It reports the tool results contained in the request and carries `feedback_sha256`. When its digest matches that of `host.applied`, the runtime records the feedback as confirmed. |
