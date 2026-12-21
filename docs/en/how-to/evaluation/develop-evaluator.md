# Develop a built-in evaluator

[Documentation](../../../README.md) · [简体中文](../../../zh/how-to/evaluation/develop-evaluator.md)

For team-specific prompts, scripts and Skill files, start with [custom evaluators](datasets-evaluators.md). This guide follows Exact Match from a bundled extension to its experimental evidence.

## Check scoring semantics

Run at the repository root with development dependencies installed. This metric only reads the output and reference, so the example can use empty context and reader objects. The evaluation service supplies the caller identity and evidence reader in production.

```sh
node --import tsx - <<'JS'
const assert = require('node:assert/strict');
const { createBuiltinEvaluatorRegistry } = require('./extensions/evaluation/evaluators/index.ts');
const registry = createBuiltinEvaluatorRegistry();
const ref = { key: 'preset-text-exact-match', version: '1.0.0' };
const metric = registry.get(ref);
assert.deepEqual(metric.required, ['output', 'reference']);
async function check() {
  for (const [reference, expected] of [['103', 100], ['104', 0], [undefined, undefined]]) {
    const input = { caseId: 'order', output: '103', reference };
    const result = await metric.evaluate({}, input, {});
    assert.equal(result.status, expected === undefined ? 'unscored' : 'scored');
    assert.equal(result.score, expected);
    assert.deepEqual(result.evaluator, ref);
    if (expected === undefined) assert.ok(result.reason);
    else assert.ok(result.evidence.summary);
  }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
JS
```

For output `103`, reference `103` scores 100 and `104` scores zero. A missing reference yields `unscored` and a reason. Counting missing data as an incorrect answer would distort results. Experiment creation may reject incomplete inputs earlier.

## Connect the metric to the picker

1. Define a stable `key`, `version` and required inputs using the [Evaluator contract](../../../../packages/core/evaluation/interfaces/evaluation-service.ts). Read trajectory evidence through the supplied reader. Keep database access and Web routes outside the extension.
2. Follow [Exact Match](../../../../extensions/evaluation/evaluators/exact-match/index.ts) and [resultMetric](../../../../extensions/evaluation/evaluators/result-metric.ts). Keep the calculation separate. Convert a ratio between zero and one once with `toScore`. Return the score and explanatory `evidence` such as candidate indices, reasoning and individual points. Return a `reason` when calculation is impossible.
3. Add a [manifest entry](../../../../extensions/evaluation/evaluators/registry.json) like the existing one below. The `entry` directory name uses lowercase letters, digits and separating hyphens. Review new directories first. Use a default export for a single evaluator or follow an existing factory for groups.

```json
{"key":"preset-text-exact-match","version":"1.0.0","required":["output","reference"],"entry":"exact-match"}
```

4. The [loader](../../../../extensions/evaluation/evaluators/index.ts) checks the identity and input order. Duplicate identities fail registration. Entries with `requiresJudge` are skipped without a judge. For model metrics cover missing models, valid answers and malformed responses. Retain reasons for failures.
5. Check [experiment input validation](../../../../packages/core/evaluation/validation/experiment-input.ts), [catalog](../../../../apps/web/src/components/modules/evaluation/EvaluatorCatalog.tsx), [picker](../../../../apps/web/src/components/modules/evaluation/ExperimentEvaluatorPicker.tsx) and [evidence presentation](../../../../apps/web/src/lib/modules/evaluation/preset-scoring-evidence.ts). Registry lookup proves the service can find the implementation. Users also need to select the metric and inspect its requirements and evidence.

## Verify

```sh
node --import tsx --test test/UT/extensions/evaluation/builtin-evaluator-catalog.test.ts test/UT/extensions/evaluation/deterministic-evaluators.test.ts test/UT/apps/server/evaluation/evaluator-skill-runner.test.ts
```

In an [ordinary experiment](experiments.md), hold the case, Trace and metric version fixed while varying the reference. Inspect the selected evaluator, points and evidence. Check labels, missing input messages, list and detail in both languages. Version changes in scoring rules and verify that historical evidence remains understandable.
