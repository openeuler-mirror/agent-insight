# 开发一个内置评估器

[文档中心](../../../README.md) · [English](../../../en/how-to/evaluation/develop-evaluator.md)

只想给团队配置提示词、脚本或 Skill 文件时，先看[自定义评估器](datasets-evaluators.md)。下面以完全匹配为例，说明随平台代码发布的评估器怎样注册、打分和展示证据。

## 先验证评分语义

在已安装开发依赖的仓库根目录运行。此指标只比较输出和参考答案，所以样例使用空的上下文和读取器。实际执行由评测服务传入调用身份和证据读取器。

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

同一个输出 `103`，预期为 `103` 时得满分，为 `104` 时得零分。缺参考答案时返回 `unscored` 和原因，不能把缺失的输入计为答错。若实验在创建阶段就校验必填项，页面会更早拦截。

## 从实现到实验选择器

1. 根据 [Evaluator 契约](../../../../packages/core/evaluation/interfaces/evaluation-service.ts)定义稳定的 `key`、`version`、`required`。声明评分所需的输入。轨迹类通过调用方提供的证据读取器取数，避免从扩展直接查库或调用 Web 路由。
2. 对照 [完全匹配入口](../../../../extensions/evaluation/evaluators/exact-match/index.ts)与 [resultMetric](../../../../extensions/evaluation/evaluators/result-metric.ts)。计算函数只负责指标。若原始结果是 0 到 1 的比例，用 `toScore` 换算一次。返回分值和可解释的 `evidence`，例如命中的候选下标、判断依据和逐项得分。无法计算则返回 `reason`。
3. 在[内置清单](../../../../extensions/evaluation/evaluators/registry.json)登记下例这样的条目。`entry` 为扩展目录名，只可用小写字母、数字和分隔用的连字符。新目录先评审。单指标默认导出实现，分组实现沿用已有工厂。

```json
{"key":"preset-text-exact-match","version":"1.0.0","required":["output","reference"],"entry":"exact-match"}
```

4. [加载器](../../../../extensions/evaluation/evaluators/index.ts)逐项核对身份和输入顺序。同一身份不能重复。标记 `requiresJudge` 的条目在未注入 judge 时会被跳过。为模型指标准备无模型、有效响应和无效响应三种测试，证据中保留失败原因。
5. 逐处核对[实验输入校验](../../../../packages/core/evaluation/validation/experiment-input.ts)、[评估器列表](../../../../apps/web/src/components/modules/evaluation/EvaluatorCatalog.tsx)、[选择器](../../../../apps/web/src/components/modules/evaluation/ExperimentEvaluatorPicker.tsx)与[证据呈现](../../../../apps/web/src/lib/modules/evaluation/preset-scoring-evidence.ts)。注册成功只说明服务能找到实现。用户还需要能选择它、理解输入要求并查看评分依据。

## 验收

```sh
node --import tsx --test test/UT/extensions/evaluation/builtin-evaluator-catalog.test.ts test/UT/extensions/evaluation/deterministic-evaluators.test.ts test/UT/apps/server/evaluation/evaluator-skill-runner.test.ts
```

在[普通实验](experiments.md)中固定同一个 Case、Trace 和评估器版本，只改参考答案。核对实验配置中的评估器、逐项得分和证据。检查中文和英文名称、缺输入提示、列表与详情。评分规则变更时明确新版本，验证保留版本的旧结果仍可解释。
