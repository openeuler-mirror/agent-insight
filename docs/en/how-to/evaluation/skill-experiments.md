# Choose a Skill experiment

[Documentation](../../../README.md) · [简体中文](../../../zh/how-to/evaluation/skill-experiments.md)

Select an asset and version in **Skill → Skill experiments**. History is scoped to the selected version.

| Question | Mode | Inspect |
| --- | --- | --- |
| Should it be invoked? | Trigger analysis | Missed triggers and false positives |
| Did the task succeed? | Case analysis | Existing or generated trace, reference and score |
| Did a change help? | A/B test | Outputs and evidence for each version |

## Trigger analysis

1. Select a trigger dataset or use AI generation. Include a positive case such as “Track order ZX-812” and a negative one such as “Explain the solstice”.
2. Select a model and cases in the trace source step. Check concurrency and timeout. This mode judges invocation decisions. Use case analysis for real tool execution.
3. Verify the expected trigger labels for both cases.
4. Check the trigger evaluator and case count, start the experiment, then return to the same version to see the result.

![Experiment choices and history](../../../images/experiment-types.en.png)

## Case analysis and A/B testing

For recorded traces verify the input, Agent, loaded Skill and output. For a new trace select an online device, Agent, model and cases. Open the resulting trace to check the loaded Skill, version evidence and tool calls.

For A/B, compare two different versions or use a group without a Skill as the control. Hold the cases, device, model and evaluators fixed. One case runs once per side. Compare progress and scores separately. Investigate any failed execution before interpreting the difference.

For [Harbor Benchmark A/B tests](../platform/harbor-benchmark.md#run-a-benchmark-with-a-skill), open the current Skill’s experiment history. The device runs official scoring in the task environment. Additional evaluators require a [server verifier image](../platform/deploy.md#prepare-the-verifier-image). The paired mean difference (B − A) includes only pairs with both scores.
