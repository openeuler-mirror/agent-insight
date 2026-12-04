# Managing Evaluators

An evaluator defines how to score the actual output or execution trajectory of an agent. The platform provides preset LLM evaluators and also supports creating business evaluators with prompts. Both can be selected in experiments.

## Prerequisites

- You have logged in to Agent Insight and can open **Evaluation > Evaluators**.
- If you are going to run an evaluation, you have configured and tested the default evaluation model in **Configuration > Model Registry**.
- If you are creating a custom evaluator, you have defined the evaluation object, scoring criteria, and judgment basis.

## Preset Evaluators

Open **Evaluation > Evaluators**, switch to **Preset Evaluators**, and select a template according to whether you focus on results or trajectories and whether the template depends on reference data.

The following six preset evaluators are currently available:

| Evaluator | Focus | Requires Reference Answers for All Samples |
| --- | --- | --- |
| Agent Task Completion | Whether the user goal is completed and whether the answer is usable. | Yes |
| Agent Trajectory Quality | Planning, tool calls, and process quality. | No |
| Result Accuracy | Whether claims in the actual output match the reference answer. | Yes |
| Answer Quality | Relevance, completeness, and coherence. | No |
| Faithfulness | Whether answer claims are supported by evidence in the execution trajectory. | No |
| Instruction Following | Whether the task and system instruction constraints are met. | No |

The numeric score range of the six templates is 0 to 100. For the first evaluation, you can select only one or two of the most relevant evaluators so that you can check the scoring rationale item by item.

**Result Accuracy** checks the claims in the actual output that the reference answer can determine. When there are no verifiable claims, or when the reference answer does not cover these claims, the evaluation may complete without a numeric score, and such results are not included in the average score. It is not used to determine whether all key points in the reference answer have been answered.

## Creating a Custom Evaluator

1. On the evaluator page, switch to **Custom Evaluators**.
2. Click **+ New Custom Evaluator**.
3. Enter a name. The name must be 2 to 50 characters long, start with an English letter, and contain only English letters, digits, underscores, or hyphens, for example, `linux_answer_check`.
4. Select the **Result-Focused** or **Trajectory-Focused** category, and optionally enter a description.
5. In **Evaluation Prompt**, describe the check objective, scoring criteria, and evidence requirements.
6. Add scoring points and descriptions as needed.
7. Check the output convention and click **Create**.

The prompt supports only the following four variables:

| Variable | Content |
| --- | --- |
| `{{input}}` | Task input. |
| `{{output}}` | Actual output. |
| `{{reference_output}}` | Reference answer. |
| `{{trajectory}}` | Tool call sequence and failure summary organized by the platform. |

For example, to check whether a Linux command answer is concise and actionable:

```text
Please check the following Linux command answer.
Task input: {{input}}
Actual output: {{output}}

Check whether the answer directly addresses the user's question, whether it provides an executable command, and whether it explains the necessary parameters.
Score from 0 to 100 and provide a scoring rationale.
End the scoring rationale with "Therefore, giving [score] is a reasonable score." and replace the score in it.
```

If the prompt uses `{{reference_output}}`, the evaluator is marked as dependent on reference data. When you create an experiment, reference answers must be completed for all selected samples before you can select it. Custom evaluators can be used in the evaluator step of experiment creation. The current creation entry provides LLM evaluators.

## Verifying the Result

- After the evaluator is created, the **Custom Evaluators** list opens, where you can search for and view the new evaluator.
- Click the evaluator card and check the category, prompt, and scoring points. To make adjustments, enter the edit page from the details.
- The evaluator can be found in the **Evaluators** step of **Evaluation > Experiments > New Experiment**. When `{{reference_output}}` is used, complete reference answers for all selected samples first.
- Select a completed trace for a trial evaluation, check whether the score and reasons follow the prompt, and then expand the evaluation scope.

## FAQs

### Why Is the Name Reported as Invalid

Use a name that is 2 to 50 characters long and starts with an English letter, for example, `linux_answer_check`. Do not use Chinese characters, spaces, or other special characters in the name.

### Why Is a Variable Reported as Unsupported

Use only the four variables listed in this chapter. Business requirements can be written directly in the prompt text. Do not add undefined `{{variable}}` entries.

### Why Is an Evaluator Unavailable in an Experiment

Evaluators that depend on reference data require all selected samples to have reference answers. Return to the **Expected Answers** step to complete them. New traces in listening mode do not have individual reference answers, so evaluators that depend on reference data cannot be selected.
