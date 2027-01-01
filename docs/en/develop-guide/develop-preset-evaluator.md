# Preset evaluator development

[Documentation](../../README.md) · [简体中文](../../zh/develop-guide/develop-preset-evaluator.md)

Follow this guide to implement a "keyword contains" preset evaluator: register it with the platform, add its Chinese and English names and descriptions, and then verify that it gives scores of 100 and 0 with the same Trace. The scoring rule depends only on the Agent's text output and the expected answer, so development and acceptance can both use an imported Trace; you do not need to run an Agent or configure a judge model. From [Define the scoring rule and the file ownership](#1-define-the-scoring-rule-and-the-file-ownership) to [Verify the code, the registration and the score](#4-verify-the-code-the-registration-and-the-score), you need only Node.js. [Start the Web app and API locally](#5-start-the-web-app-and-api-locally) and [Run an end-to-end check from the catalog to the report](#6-run-an-end-to-end-check-from-the-catalog-to-the-report) need a reachable ClickHouse and a complete source build environment with Python 3.11 and pip.

This guide covers preset evaluators that ship with the platform code. For the workflow of publishing prompts, scripts or Skills through the product interface, see [Datasets and custom evaluators](../how-to/evaluation/datasets-evaluators.md) in the repository.

## 1. Define the scoring rule and the file ownership

The example evaluator's identifier is `preset-text-keyword-contains@1.0.0`. The case's expected answer is the keyword to match. The evaluator removes leading and trailing whitespace from the keyword and then performs a case-sensitive substring match with JavaScript's `String.includes()`. A match scores 100, and a miss scores 0. If an input is missing, blank or of the wrong type, the evaluator returns `unscored`, and the score is empty. This rule suits checking that the output contains a fixed marker.

Paths are relative to the repository root. Before you start, read `AGENTS.md`, [Develop and review modules in the frontend/backend refactor](../how-to/platform/refactor-module-boundaries.md) and [Extend a Web page](../how-to/platform/extend-web.md).

| Responsibility | File |
| --- | --- |
| Core evaluator contract | `packages/core/evaluation/interfaces/evaluation-service.ts` |
| New evaluator implementation | `extensions/evaluation/evaluators/keyword-contains/index.ts` |
| Server registration | `extensions/evaluation/evaluators/registry.json` |
| Type, scenario and display metadata | `apps/web/src/components/modules/evaluation/PresetEvaluatorPresentation.tsx` |
| Chinese and English names and descriptions | `apps/web/src/i18n/zh.json`, `apps/web/src/i18n/en.json` |
| Existing regression tests | `test/UT/extensions/evaluation/builtin-evaluator-catalog.test.ts`, `test/UT/extensions/evaluation/deterministic-evaluators.test.ts` |

First, review the proposed `extensions/evaluation/evaluators/keyword-contains/` directory according to the repository's conventions. This directory owns one independent scoring rule and follows the loader's convention of finding the entry point by directory. The existing `exact-match/` implements exact matching, and `result-metric.ts` in the parent directory is the wrapper shared by several metrics; both can serve as references.

## 2. Write the scoring code

After the directory plan passes review, save the code below as `extensions/evaluation/evaluators/keyword-contains/index.ts`.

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

- `resultMetric` generates the `evaluate(context, input, reader)` method that the existing `Evaluator` contract requires. It fixes `version: '1.0.0'` and `required: ['output', 'reference']`, and handles cancellation, missing input and result wrapping in one place. When the callback you pass in returns `score`, the result is `scored`, with a range of 0 to 100; when it returns `reason`, the result is `unscored`.
- The example records whether the keyword was hit as structured evidence. The existing experiment details render `verdict`, and after you expand the card you can also see `evidence.json`. If a rule has several scoring points, refer to the `evidence.points` structure in `extensions/evaluation/evaluators/exact-match/index.ts`.
- The experiment service passes `output` and `reference` to the evaluator. When an existing Trace is selected, the actual output comes from the selected Span, and the expected answer comes from the annotation of that run or from a pinned dataset version. If you want to implement a trajectory-style evaluator, refer to `extensions/evaluation/evaluators/conversation-rules/index.ts`, which reads the Trace through the evidence reader passed in.

## 3. Register the evaluator and its page metadata

### 3.1 Register the server implementation

In the array in `extensions/evaluation/evaluators/registry.json`, append the object below at the end. Note that you need to add a comma to the end of the previous entry.

```json
{
  "key": "preset-text-keyword-contains",
  "version": "1.0.0",
  "required": ["output", "reference"],
  "entry": "keyword-contains"
}
```

`entry` points to the directory of the evaluator and may consist only of lowercase letters, digits and hyphens used as separators. The loader `extensions/evaluation/evaluators/index.ts` loads the default export from that directory and compares the `key`, `version` and `required` of the registration entry and of the implementation in order. If a registration entry does not match the implementation, or the same `key` and `version` is registered twice, assembling the registry in the API fails.

The API assembles the registry in `apps/server/src/bootstrap/http.ts`. The Web app reads each evaluator's version and required inputs from `GET /v1/projects/{projectId}/evaluation/evaluators`, and normal experiments find the matching execution implementation by the same `key` and `version`. Enabling this example requires only the registration entry above; the interfaces and storage are the existing ones.

### 3.2 Register the page type and the bilingual names

Add the following properties to the `presetInfo` object in `apps/web/src/components/modules/evaluation/PresetEvaluatorPresentation.tsx`. The scenario and the goal reuse existing dictionary entries.

```ts
'preset-text-keyword-contains': {
  type: 'code',
  target: 'result',
  objectives: ['accuracy'],
  scenarios: ['keywordVerification'],
},
```

Add the properties below, with the same names, to the root objects of the two JSON dictionaries, and add commas as needed for the position where you insert them.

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

`presetLabels()` looks up the name and description by these two text keys; the evaluator catalog page and the evaluator picker of normal experiments share these names. This example uses a fixed matching rule. To offer a user-adjustable `matching` parameter in the future, update the form in `ExperimentEvaluatorPicker.tsx` and the parameter allowlist in `packages/core/evaluation/validation/experiment-input.ts` together, and read `input.matching` in the evaluator.

## 4. Verify the code, the registration and the score

In the repository root, install the dependencies from the lock file, then run the smoke script below. The script calls the evaluator through the registry that the platform actually uses, and verifies the evaluator and case attached to the result, the score range, the evidence, and the behavior when an input is missing.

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

Add assertions for the three cases of a hit, a miss and a missing input to the existing `deterministic-evaluators.test.ts`, reusing the `evaluate()` helper already in that file. Both test files hard-code the registration order, so append this evaluator's ID to the expected ID array in each of them:

1. `builtin-evaluator-catalog.test.ts` uses the full catalog with judges; append the ID after `preset-similarity-answer-match`. No test name in this file needs to change.
2. `deterministic-evaluators.test.ts` uses the registry without judges and filters by the `preset-text-` prefix; append the ID after `preset-text-entity-f1`. The test name on line 17 of that file contains the word three (meaning three preset evaluators); after appending, adjust that test name accordingly.

The test case below can be added directly to the second file, `deterministic-evaluators.test.ts`.

```ts
test('keyword preset distinguishes misses from missing references', async () => {
  const key = 'preset-text-keyword-contains';
  const hit = await evaluate(key, '状态码 STATUS_OK', ' STATUS_OK ');
  assert.equal(hit.score, 100);
  assert.equal((await evaluate(key, '状态码 STATUS_OK', 'status_ok')).score, 0);
  assert.equal((await evaluate(key, '状态码 STATUS_OK')).status, 'unscored');
});
```

Then run the type check and the regression tests.

```bash
npm run check:types
node --import tsx --test \
  test/UT/extensions/evaluation/builtin-evaluator-catalog.test.ts \
  test/UT/extensions/evaluation/deterministic-evaluators.test.ts \
  test/UT/apps/web/evaluation/experiment-evaluator-selection.test.ts \
  test/UT/apps/web/evaluation/scoring-evidence.test.ts
```

### 4.1 Check that a normal experiment passes in the reference answer

The script below uses the platform's real function for executing normal experiment cases. Its inputs and outputs are fixed, and no database is needed. The overall verification has three stages: the registry can load the evaluator, a normal experiment can score with it, and the Web report can read the result back. This script verifies the first two stages separately.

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

If a preset rule needs custom parameters, also write unit tests for valid and for invalid configurations. `resultMetric()` currently returns `unscored` directly when it sees `input.config`, so before you add configuration controls to the page, switch to an implementation that supports configuration. After the Web dictionary and component changes are done, run `npm --prefix apps/web ci` and `npm --prefix apps/web run build`; you can also use the full startup script in the next section to build the frontend.

## 5. Start the Web app and API locally

The steps below use **Node.js 22.13 or later, Bash, SQLite and a reachable ClickHouse** as the example. You can use a development environment that already has ClickHouse installed, or prepare an instance following [Deploy Agent Insight](../how-to/platform/deploy.md). A full source startup also builds the client installer, so prepare Python 3.11, pip and the build dependencies as described in the deployment guide. If you already have a development environment, you can just restart the API and then use the updated Web source or rebuild the Web app.

In the repository root, generate a separate configuration for this development run. Run all the later commands in the same terminal.

```bash
eval_dev_dir="$(mktemp -d)"
bash scripts/prepare-deployment-env.sh "$eval_dev_dir/.env" source
printf '本次联调配置文件 %s\n' "$eval_dev_dir/.env"
```

Edit the existing settings in that file. The platform's local account, initial password and bootstrap credentials are generated by the preparation script; just keep the generated values.

| Setting | Value for the development run | When using the repository's Compose ClickHouse |
| --- | --- | --- |
| `API_HOST`, `API_PORT` | `127.0.0.1`, `4310` | Same as left |
| `WEB_HOST`, `WEB_PORT` | `127.0.0.1`, `4311` | Same as left |
| `CLICKHOUSE_URL` | The actual HTTP address, for example `http://127.0.0.1:8123` | `http://127.0.0.1:18123` |
| `CLICKHOUSE_PORT` | The actual port | `18123` |
| `CLICKHOUSE_DATABASE`, `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD` | The test database name and the credentials of a test account that can initialize an empty database | `default`, `agent_insight` and a random password |
| External transactional database settings | Leave empty to use the SQLite in the development directory | Same as left |

If your machine already has Docker Compose v2 but no ClickHouse, you can start only the ClickHouse service from the repository's Compose file and fill in the configuration according to the last column of the table above. You can generate the random password in it with `openssl rand -hex 24`. Then run the command below.

```bash
eval_dev_compose="insight-evaluator-$(date +%s)"
AGENT_INSIGHT_ENV_FILE="$eval_dev_dir/.env" docker compose \
  --project-name "$eval_dev_compose" --env-file "$eval_dev_dir/.env" \
  -f deploy/compose/platform.yaml --profile bundled-clickhouse up -d --wait clickhouse
```

If a port is already in use, adjust the configuration, and use the actual port in the URLs that follow as well. The startup script installs the dependencies, builds the Web app, initializes the databases, starts the API and Web app, and then keeps running in the foreground.

```bash
AGENT_INSIGHT_ENV_FILE="$eval_dev_dir/.env" bash scripts/start-source.sh "$eval_dev_dir"
```

In another terminal, run `curl -fsS http://127.0.0.1:4310/ready`. After the command succeeds, open the Web address `http://127.0.0.1:4311` in a browser. Sign in with `PLATFORM_LOCAL_ACCOUNT_ADMIN` and `PLATFORM_LOCAL_ACCOUNT_PASSWORD` from the generated configuration, and follow the on-screen prompts to set the password for the first time. If startup fails, check `logs/server.log` and `logs/web.log` in the development directory.

## 6. Run an end-to-end check from the catalog to the report

1. After signing in, open `http://127.0.0.1:4311/v1/projects/default/evaluation/evaluators` in the same browser tab, so that the login session is reused. The `items` in the response should contain `preset-text-keyword-contains`; its version is `1.0.0` and its required inputs are `["output","reference"]`. The `default` in this address is the Web app's default internal project ID.
2. Open "Evaluation & Experiments → Evaluators → Built-in evaluators" (`/metrics`) and search by `关键词包含` or by the evaluator ID. Check its type, version, scenario and input requirements. Then switch the interface to English and check the name `Keyword Contains` and the description.
3. Save the content below as `preset-keyword-contains.trace.json`. Change its `timestamp` to the current UTC time; you can get this time by running `date -u +%Y-%m-%dT%H:%M:%SZ` in a terminal. On the Trace Analysis page (`/trace`), click "Import Trace", upload this file, and then open the Trace that was imported. Confirm that the Agent is `build`, the input is `查询演示订单状态`, and the output of the `Answer` Span is `状态码 STATUS_OK`.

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

4. Open "Evaluation & Experiments → Experiments → New experiment" (`/experiments/new`) to enter the experiment creation wizard. Create a normal single-group experiment: select the Agent of the Trace you just imported, and leave the dataset empty. Under "Answer source", choose "Select traces", select this record by the imported Trace ID, and check the final output and the selected Span. Annotate `STATUS_OK` under "Expected answers", then save.
5. Under "Evaluators and execution", select `关键词包含` `1.0.0`, then start the experiment. Open the Case details in the report and expand the "Result evaluation" card. Confirm that the machine score is 100, that `matched` in the evidence is `true`, and that the evaluator version attached to the result is the one you just selected.
6. Create a second experiment with the same configuration. Reuse the same Trace and the same output Span, but change the expected answer to `STATUS_ERROR`. Start the experiment and check the results: the machine score should be 0 and `matched` should be `false`. For a third run, create the experiment without annotating an expected answer, and check that the wizard shows the missing-reference-answer prompt. The branch of the server-side scoring function for a missing reference answer has already been verified by the script in [Verify the code, the registration and the score](#4-verify-the-code-the-registration-and-the-score).

### 6.1 Keep the acceptance evidence

Refresh the report and reopen both experiments. Record the following: each experiment's ID, the shared Trace ID and output Span ID, the evaluator version, the expected answer, the machine score and the evidence. The two experiments have different expected answers, and their results should each be kept on their own without affecting each other. If both runs score 0, first check the actual output of the selected Span and the letter case it uses. If the result is unscored (`unscored`), look at the reason first; do not treat a missing input as a miss. Remove session and authentication information from screenshots and network request records.

## 7. Release and version maintenance

One delivery must include the Server's extension implementation and registry, as well as the Web app's metadata and bilingual dictionaries. When using images, build and publish the matching API image and Web image from the same source. The `key` and `version` that old experiments reference must remain resolvable; if the scoring semantics change, register a new version and keep the old implementation. The current single-metric catalog provides only one default export; to keep two versions at the same time, you can use different entry directories. The results of the old version, the results of re-evaluation and the page metadata of the new version should all be part of the acceptance. In addition, on the current catalog page, some detail metadata is shown only when the evaluator version is `1.0.0`.

To extend the example into a model-based evaluator, refer to the factory in `extensions/evaluation/evaluators/result-judges/index.ts` and the evaluators in that directory: set `requiresJudge: true` in the manifest and reuse the judge model injected by the Server. For acceptance, configure the account's active model or a model provided by the deployment, and check three cases separately: the model responds normally, the model is unavailable, and the response is malformed. A registry without judge injection skips this entry.

## 8. FAQ

| Symptom | Where to check |
| --- | --- |
| The API reports `Invalid builtin evaluator registration` at startup | Check the default export, and the order of `entry`, `key`, `version` and `required` in the manifest |
| The API returns the ID, but the page shows only the ID or lacks the type | Check `presetInfo`, both dictionaries and the current Web build version |
| The experiment picker disables the evaluator | Check whether a normal experiment based on existing Traces is selected and whether the expected answers have been saved. Watch Mode uses a separate evaluator list |
| The Trace cannot be found, or its output cannot be selected | Wait for indexing after the import to finish, widen the time range of the query, and check the selected Agent and the `Answer` Span |
| The experiment completes but no evidence is visible | Expand the evidence area of the corresponding "Result evaluation" card, and check the case's machine score and `evidence.json` |

## Clean up

- In the terminal running the startup script, press `Ctrl+C` to stop the API and Web app started in [Start the Web app and API locally](#5-start-the-web-app-and-api-locally).
- If you started the ClickHouse service from the repository's Compose file as described in [Start the Web app and API locally](#5-start-the-web-app-and-api-locally), stop that service. Its Compose project name is `$eval_dev_compose`.
- Delete the development directory `$eval_dev_dir`. Its `.env` contains generated credentials.
- The Trace imported in [Run an end-to-end check from the catalog to the report](#6-run-an-end-to-end-check-from-the-catalog-to-the-report) and the experiments created there are stored in the development directory's SQLite and the ClickHouse test database. Delete the ClickHouse test database following the management practice of your test environment.

## Glossary

| Term | Meaning |
| --- | --- |
| Preset evaluator | An evaluator that ships with the platform code, identified by `key` and `version`, for example `preset-text-keyword-contains@1.0.0`. Prompt, script or Skill evaluators published through the product interface are out of scope for this guide. |
| Registry | `extensions/evaluation/evaluators/registry.json` and `createBuiltinEvaluatorRegistry()`, which reads it. The registry finds the implementation directory by `entry` and compares `key`, `version` and `required`. |
| `entry` | The registry field that points to the evaluator directory. The loader loads the default export from that directory. |
| `required` | The names of the inputs the evaluator needs. In this example they are `output` and `reference`. |
| `output`, `reference` | The Agent's actual output and the expected answer. When an existing Trace is selected, the actual output comes from the selected Span, and the expected answer comes from the annotation of that run or from a pinned dataset version. |
| `resultMetric` | The shared wrapper in the parent directory's `result-metric.ts`. It wraps a scoring callback into an implementation that satisfies the `Evaluator` contract, and handles cancellation, missing input and result wrapping in one place. |
| `scored`, `unscored` | The two states of an evaluation result. The state is `scored` when the callback returns `score`, with a range of 0 to 100. It is `unscored` when the callback returns `reason`, and the score is empty. |
| Evidence | The part of an evaluation result that explains the basis of the score, that is, `evidence`. In this example it contains `verdict` and the `matched` value in `evidence.json`. |
| Trace, Span | A Trace is the record of one Agent run, and a Span is one step in it. The `Answer` Span holds the Agent's reply text. |
| Normal experiment | An experiment that uses existing Traces as its cases. It requires annotating expected answers and selecting evaluators. |
| Watch Mode | The platform's other experiment mode, which uses a separate evaluator list. |
| Judge model (judge) | The model that scores evaluators which need model judgment. The Server injects it, and the registration is marked with `requiresJudge: true`. The text rule in this example does not need it. |
| Dictionary | `apps/web/src/i18n/zh.json` and `en.json`, which hold the interface text in Chinese and English. Pages read the text through its keys, and the keys of the two dictionaries must match. |
