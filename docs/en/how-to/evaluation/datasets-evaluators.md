# Datasets and custom evaluators

[Documentation](../../../README.md) · [简体中文](../../../zh/how-to/evaluation/datasets-evaluators.md)

[Built-in evaluator development](develop-evaluator.md)

## Pin reproducible cases

Use the type filters in **Datasets**, then create a dataset. Choose ideal output for final answers and trajectory for actions. Reliability and Benchmark cases require their corresponding runtimes.

| Input | Reference | Check |
| --- | --- | --- |
| Price 37, quantity 3, order discount 8. Integer only. | 103 | Subtract once |
| Price 37, quantity 3, order discount 0. Integer only. | 111 | Preserve the full amount |

Enter input and reference separately. For multiple turns, add expected answers, tools and Skill requirements per turn. Save a draft, publish a version and pin it in the experiment. Publish another version to change rules. You can also start from a trace and review the imported fields before publishing.

When importing dataset references, the platform matches expected answers and tool catalogs independently. Include `available_tools` when supplying `available_skills`. If you know there are no tools, set `available_tools` to `[]`. The page reports how many invalid catalogs it skipped and still imports matching answers.

The built-in ROUGE evaluator takes up to 12,000 UTF-16 code units and then up to 4,000 tokens from each of the model output and the reference. If either limit is exceeded, the score explanation flags the truncation. The score then reflects only the overlap between those prefixes.

## Create a judge

Open **Evaluators** and create a custom evaluator. Use 2–64 letters, numbers, underscores or hyphens starting with a letter. Choose result or trajectory carefully. The category is fixed after creation.

For a trajectory evaluator named `order-check`, try this prompt.

> Compare {{input}}, {{reference_output}}, {{output}} and {{trajectory}}. Award 60 for a correct answer and 40 for evidence that the specified script ran with the right arguments. Cite the answer and tool output separately. Report missing evidence explicitly.

Add scoring points if needed. Attach a judging Skill from the library or import a folder with `SKILL.md` at its root. This Skill helps the evaluator judge the trace. The business Skill belongs to the Agent under test. Custom evaluators run attached scripts with [OpenCode in the grading sandbox](../platform/deploy.md#run-custom-evaluator-skill-scripts). No separate script runner is required. Verify the tool evidence independently of the model’s claim.

Publish the evaluator. Calibrate it with a passing and a failing sample, then confirm the name, version and reasoning in the [experiment](experiments.md).
