# Datasets and custom evaluators

[Documentation](../../../README.md) · [简体中文](../../../zh/how-to/evaluation/datasets-evaluators.md)

[Built-in evaluator development](develop-evaluator.md)

## Pin reproducible cases

In **Datasets**, open **New dataset** and choose Q&A, Trace, reliability, Skill triggering, or file import. The same dialog is available from the experiment wizard. You can [generate or prepare trigger cases](skill-experiments.md). Reliability and benchmark tasks require compatible runtimes.

For CSV, JSON or JSONL imports, check **Field mapping** against the first row in the preview. Use each source column only once. Evaluators in later experiments reuse these saved fields.

| Example columns | Fields | What to check |
| --- | --- | --- |
| `case_id` | Case ID | IDs must be unique. You can also generate them automatically. |
| `query`, `context` | User input, Context | Keep the question separate from supporting material. |
| `output`, `ground_truth` | Actual output, Expected output | The first holds the recorded answer and the second holds the reference. |
| `turns` | Conversation turns | Provide an array with `input` and optional `expectedOutput` per turn. Encode it as a JSON string in a CSV cell. |

![Import preview with ground_truth mapped to the expected value 103 and output to the actual value 111](../../../images/dataset-import.en.png)

For Skill trigger imports, map `should_trigger` to **Should trigger**. After creating a reliability dataset, open its details to configure fault modes and parameters for each case.

Use these two Q&A cases to check an order discount.

| Input | Reference | Check |
| --- | --- | --- |
| Price 37, quantity 3, order discount 8. Integer only. | 103 | Subtract once |
| Price 37, quantity 3, order discount 0. Integer only. | 111 | Preserve the full amount |

For multiple turns, add expected answers, tools and Skill requirements per turn. To change published cases, save a draft, publish a new version and select it in the experiment. To reuse earlier runs, add a trace from its details or choose **Save as dataset** in the actions menu for a [trace experiment](experiments.md). Check the inputs and labels.

When importing dataset references, the platform matches expected answers and tool catalogs independently. Include `available_tools` when supplying `available_skills`. If you know there are no tools, set `available_tools` to `[]`. The page reports how many invalid catalogs it skipped and still imports matching answers.

The built-in ROUGE evaluator takes up to 12,000 UTF-16 code units and then up to 4,000 tokens from each of the model output and the reference. If either limit is exceeded, the score explanation flags the truncation. The score then reflects only the overlap between those prefixes.

## Create a judge

Open **Evaluators** and create a custom evaluator. Use 2–64 letters, numbers, underscores or hyphens starting with a letter. Choose result or trajectory carefully. The category is fixed after creation.

For a trajectory evaluator named `order-check`, try this prompt.

> Compare {{input}}, {{reference_output}}, {{output}} and {{trajectory}}. Award 60 for a correct answer and 40 for evidence that the specified script ran with the right arguments. Cite the answer and tool output separately. Report missing evidence explicitly.

Add scoring points if needed. Attach a judging Skill from the library or import a folder with `SKILL.md` at its root. This Skill helps the evaluator judge the trace. The business Skill belongs to the Agent under test. Custom evaluators run attached scripts with [OpenCode in the grading sandbox](../platform/deploy.md#run-custom-evaluator-skill-scripts). No separate script runner is required. Verify the tool evidence independently of the model’s claim.

Publish the evaluator. Calibrate it with a passing and a failing sample, then confirm the name, version and reasoning in the [experiment](experiments.md).
