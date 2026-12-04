---
title: "Run your first evaluation"
description: "Evaluate one existing Trace or run a Benchmark Case."
keywords: ["Agent Insight", "evaluation", "Trace scoring", "Benchmark"]
changefreq: "monthly"
---

There are two initial paths: score an existing Trace with one evaluator, or select a Benchmark dataset/Case, execute it through an Agent, and run its official judging workflow. UI names below include Chinese labels where useful.

## Run a Benchmark Case

An administrator imports the dataset and prepares Docker and the target Agent on the execution host. For SWE-bench Verified, see the [dataset and mirror guide (Chinese)](../../../zh/how-to/evaluation/benchmarks/deploy-swe-bench.md).

1. Create an experiment and choose a client-reported Agent and a Benchmark dataset.
2. In **Configure answers**, select an online client, a model and one Case. Select **Next** to check the environment and follow preparation progress.
3. Confirm the automatically bound dataset evaluator and start. The client runs the Agent and the Task verifier in one Harbor Trial.
4. Open the Case to inspect its result evaluator, score and evidence. Execution progress links to the Trace when available. Retrying the Case invokes the Agent and verifier again.

If the selected client becomes unavailable, wait for it to recover or choose another client and select a model again. Your Case selection is preserved.

## Prerequisites for the ordinary experiment below

Use an account with access to the Agent and an existing Trace. If the evaluator uses a model, configure and test the default evaluation model under **Settings → Model registration**.

## Step 1: Create an ordinary experiment

1. Open **Evaluation → Experiments (评估与实验 → 实验)**.
2. Choose **New experiment (新建实验)**.
3. Enter a name and select the Agent.
4. Leave the dataset unselected.
5. Choose the no-variable single-group type (**无变量 · 单组**).
6. Continue to Trace source (**下一步：Trace 来源**).

If the history lookup fails, the wizard shows a notice and keeps Agents available from online clients. If the whole list fails to load, the wizard shows a notice and retries automatically.

## Step 2: Select an existing Trace

Choose **Select Trace (选择 Trace)**. Narrow the list by search, time, or user tags, then choose one record whose input and output are easy to verify. Continue to expected output (**下一步：预期答案**).

Avoid watch mode for the first run. Watch mode continuously evaluates later Traces and is better introduced after a controlled example works.

JiuwenSwarm enterprise Agents match existing Traces through their authorized-directory names while retaining stable execution IDs. If a name mapping is missing, update and restart the Insight resident client and wait for capability refresh. Same-named Agents across instances/groups share candidate Traces within the same Insight user. See [existing Trace selection, Chinese](../../../zh/how-to/evaluation/experiments.md#选择已有-trace).

To generate a new JiuwenSwarm Trace, prepare a dataset with a task input and keep the Gateway, AgentServer, OTLP collector, and Agent Insight client online. Select `main_agent` and the dataset, choose **Generate Trace**, then select the client host, a model configured in the Gateway (or **Platform default**), and a Case. The client sends the task to a fresh JiuwenSwarm session. See the [experiment guide, Chinese](../../../zh/how-to/evaluation/experiments.md#生成新-trace) for setup and troubleshooting.

## Step 3: Provide reference output when needed

If the evaluator does not require reference output, continue. Otherwise supply the expected answer. With an existing matching dataset, use **Import matches from dataset (从数据集导入匹配)**.

## Step 4: Select an evaluator and start

Select at least one available evaluator; use just one for this initial run. Default **Evaluation runtime settings (评估运行设置)** are sufficient initially. Adjust evaluation timeout and retry count only when required; the detailed flow remains in the [experiment guide, Chinese](../../../zh/how-to/evaluation/experiments.md#第四步评估器与执行).

Choose **Start experiment (开始实验)**. After acceptance, the UI opens the experiment detail page.

## Step 5: Read experiment details

The page refreshes during execution. Check the experiment reaches completion or failure, Case/evaluator counts match expectations, aggregate scores appear where applicable, and evaluated/failed counts make sense. Open **Details (详情)** on a Case for its result.

Benchmark Case details show **Result evaluation** and **Trajectory evaluation**. The dataset evaluator shows its own verdict and score under **Result evaluation**. A binary verdict gives 100 points for a pass and 0 for a non-pass. Failed evaluations have no score.

Reliability experiment results show the experiment status, reliability metrics, and Case details. The text under **Overall reliability** describes the purpose of the evaluation. Hover over the question mark after each score to see how it is measured. The **Consistency** help defines the metric abbreviations before showing the formula. The **Robustness** help explains perturbations and defines A and B before showing the formula. Each run has a row with its baseline or perturbation label under **Perturbation method**. Open the Case to view its perturbation evidence.

## Step 6: Verify evidence

Check that input, reference output, and actual output belong to the same Case; the verdict agrees with the score; failed criteria cite identifiable evidence; and suggestions refer to concrete output or execution steps.

If a machine judgment is clearly wrong, save a human correction with a reason. Comments record collaboration and do not change scores. See [evaluator output](../../reference/evaluation/evaluator-output.md) for effective-score and re-evaluation behavior.

When Benchmark evaluation fails, inspect the Case's failure stage and error before asking the administrator to investigate service or image issues.

## Try versioned multi-turn evaluation (SQLite)

If you have a JSONL file for a full multi-turn dataset, choose **Create dataset → Import from JSONL (从 JSONL 导入)** to create and publish `v1` in one step. Then select that version in step 2. See the [JSONL example, Chinese](../../../zh/how-to/evaluation/datasets.md#从-jsonl-创建整套多轮评测集).

1. Edit each Case in an evaluation dataset. Configure turn inputs, expected text with exact/contains matching, required/forbidden tools and argument checks, and an expected Skill when needed. Save each Case draft, then publish a dataset version.
2. In the existing experiment wizard, select the dataset and its version. For **Generate Trace**, choose an online OpenCode v2 target, model and Agent version; the client must report multi-turn session-continuation capability.
3. Select Cases, inspect their read-only turn rules in step 3, and select evaluator versions in step 4, including **Per-turn business rules (逐轮业务规则)**. Evaluator card details also expose saved configurations and version comparisons.
4. All turn inputs for one Case execute sequentially in one conversation. The Agent receives inputs only, without expected answers or scoring rules. A retry starts a new conversation. Unsupported targets are blocked instead of silently executing only the first input.
5. Each multi-turn Case stays on one row. Open its trajectory evaluation for per-turn scores, evidence, suggestions and Trace anchors. Missing evidence remains unscored; the deterministic rules do not invoke a judging model.
6. **Add Case** on a completed experiment accepts only Cases from its frozen dataset version. Publish a new dataset version and create another experiment for new questions. An explicit reference-answer override is recorded for this experiment and does not change frozen turn rules.
7. Reuse the configuration to rerun the same versions, or inspect asset version records and trends under **Version analysis → Experiment assets (实验资产)**. Agent versions are user declarations, not external deployment or code verification.

OpenGauss retains the original workflow. Specialized Skill generation/A/B and FI generation remain single-turn; existing complete multi-turn Traces can still be evaluated.

## Next steps

- [Experiment HTTP API](../../reference/evaluation/experiments-api.md) and [Benchmark protocol](../../reference/evaluation/benchmark-protocol.md).
- [Experiment operations, Chinese](../../../zh/how-to/evaluation/experiments.md).
- [Evaluation datasets, Chinese](../../../zh/how-to/evaluation/datasets.md).
- [Evaluators, Chinese](../../../zh/how-to/evaluation/evaluators.md).

[中文权威版本](../../../zh/tutorial/evaluation/01-first-experiment.md)

### Diagnose a Case and review a Skill change

The Case detail shows the task, expected output, actual output, and evaluation results together on one page. Select diagnosis evidence directly on completed evaluation cards. Partially met and unmet results are selected by default, while pending, running, or failed evaluations cannot be selected. The diagnosis action bar appears after all evaluation sections and immediately before the Case comments; it summarizes the selection and links the measured execution Trace automatically.

For a Benchmark Case, open the evaluation result and download the evidence ZIP when available. Follow the execution trace to review the Agent's steps.

The diagnosis action automatically prepares input whenever the selected evaluation results change. **Start diagnosis** remains disabled while the input is being prepared. Task content, outputs, and evaluation evidence stay in the Case sections above instead of being repeated in the action area; a failed preparation can be retried from its error message. Starting again creates a new diagnosis even for identical inputs. Choose an entry in **Diagnosis history** to view a previous result. Changing the selection, adjusting a score, or rerunning an evaluator automatically prepares a fresh input. Each diagnosis retains its original inputs and links back to the Case.

Select final findings that can be addressed in an invoked Skill. Inspect the Skill version and baseline files. An unknown version requires explicit verification. A completed Trace-only report can also be frozen from its findings view. It carries no historical experiment scores. No recorded Skill invocation means there is no direct optimization target.

Create the plan, review the proposed edits in the workbench, then confirm to generate a candidate. Inspect the diff and run the candidate against the source experiment configuration before publishing. An unavailable source, changed dataset or missing baseline prevents a comparable retest.

Trace-only reports can produce a reviewable candidate, but cannot pass this source-experiment publishing gate. Human-corrected baseline scores require review instead of automatic machine-score comparison. A change to source evidence during a retest invalidates that retest.

After confirming the evaluation evidence, diagnosis opens in `/fault?runId=…`, alongside the execution trace, frozen inputs, module progress and final report. History links reopen the same run; legacy `/diagnosis-runs/:runId` links redirect here. The optimization card shows the target Skill and read-only execution version first, followed by a compact multi-select dropdown whose options contain only the key finding. Inspect the execution snapshot, then create the plan directly without a second confirmation checkbox. The Skill execution version is read-only; no default or alternative version is selected. Missing execution versions or content hashes prevent plan creation.

“No key findings” does not prove the execution is problem-free. Report read, parsing, and validation failures show a failure reason and allow a retry. Historical report repairs are reviewed separately.
