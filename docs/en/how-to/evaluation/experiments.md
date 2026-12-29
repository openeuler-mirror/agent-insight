# Run evaluations and compare individual cases

[Documentation](../../../README.md) · [简体中文](../../../zh/how-to/evaluation/experiments.md)

Open **Experiments → New experiment**. Choose **Evaluate on a dataset** to run an agent or **Evaluate existing traces** to score recorded answers. The original device can be offline for recorded answers.

Before scoring, ask the administrator to [prepare the verifier image](../platform/deploy.md#prepare-the-verifier-image). The server sandbox scores recorded traces, including exact matches.

```mermaid
flowchart TD
    A{"Need new Agent responses?"} -->|Yes| B["Evaluate on a dataset · choose Agent, host and model"]
    A -->|Recorded responses| C["Evaluate existing traces · select traces or enable monitoring"]
    B --> D["Choose a dataset version and cases, then check the runtime"]
    C --> E["Add reference answers to selected traces if needed"]
    D --> F["Select evaluators"]
    E --> F
    F --> G["Review and submit"]
    G --> H["Inspect scores and evidence for each case"]
```

![Experiment modes and agent selection](../../../images/experiment-types.en.png)

## Run on a dataset

1. In **Evaluation method**, select an executable agent, host and model. To pin a Skill, follow [Evaluate a Skill](skill-experiments.md). Use a test environment for work that accesses local files or tools.
2. In **Dataset**, open a dataset or benchmark card and check the cases to run. Switch versions above the case table if several are available. Each case defines its own turns. You can also use **New dataset** to [import cases](datasets-evaluators.md). **Next** checks the execution environment. If the host lacks support for multiple turns or fault injection, go back to change hosts or choose compatible cases or a different dataset.
3. In **Select evaluators**, choose a category on the left and scoring methods on the right. Benchmarks keep their official score and allow compatible additional evaluators. [Register a model](../platform/settings.md) for model-based scoring. Standard experiments also offer **New custom evaluator**.
4. In **Review and submit**, check the name, host, model, evaluators, cases and reference answers. Start the experiment. The report shows execution and scoring progress. If the device has not picked up the job, check its connection first.

After selecting evaluators for a standard dataset run or one-time trace evaluation, expand **Evaluator execution settings** below the list to adjust supported timeouts, retries or matching rules. Pinned Skills, trigger analysis, benchmarks and continuous evaluation omit this panel.

The report shows each evaluator's score per case. Open **Details** on a benchmark case to see the task, submissions and scoring evidence. For Harbor, click the execution status to inspect each stage. Reliability runs show overall reliability at the top and individual evaluator scores in the case table.

![Expected and actual answers and exact-match scores for three sample orders](../../../images/report.en.png)

## Score existing traces

1. Choose **Evaluate existing traces**. Filter by agent, host, time range or input and check the records. Wait for indexing on newly uploaded traces. Check the selected execution and answer, especially for child agents sharing a trace.
2. Use **Add reference answers** to label and save selected traces or import matching references from a dataset. For the order example, enter `103`. Review unmatched rows. These edits leave the published dataset unchanged.
3. By default, this scores the selected traces once. Choose an evaluator such as exact match. Check the trace table and start scoring. Distinguish missing evidence and failed executions from a measured zero.
4. In the experiment list, choose **Save as dataset** from the actions menu and review the inputs and labels. Running the agent on the same saved samples lets you compare against the recorded results.

Supported trace reports also allow appending cases. A linked dataset stays pinned to its original version. For Jiuwen Enterprise, verify the agent identity before adding executions with matching names.

### Keep scoring new traces

In **Select traces**, enable **Continuous evaluation**. Keep the initial selection or start with zero traces. Choose **Agent Task Completion**, **Agent Trace Quality** or both. Check **Monitoring scope** before submission.

- Monitoring covers all Agents by default. Selecting an Agent limits monitoring to that Agent. Host, time and other filters apply only to the initial selection.
- New root traces from your account qualify if they start after activation, succeed and have output. Monitoring stops at 100 traces including the initial selection. You can stop it earlier in the report and keep the results.

## Investigate a regression

Filter by **Dataset** for experiments that run an agent on a dataset or benchmark. Choose **Trace** for experiments that score recorded executions. Search by Skill name or optimization task ID to find related experiments. Expand a task to see each round.

1. Check completed experiments. The first selection determines eligibility. You can compare runs on the same dataset or the same set of recorded executions, including datasets saved from those executions. Disabled items explain missing common cases or evaluator versions.
2. Choose **Set as baseline** on the reference experiment and click **Experiment comparison**. Every other experiment is compared with this baseline. Use **Back** to change the baseline or edit the selection in the list. Your selections are preserved.
3. The average names the evaluator used. If multiple evaluators have comparable scores across all experiments, switching evaluators updates averages, regressions and improvements and moves the selected scores to the first column group. Averages use a 100-point scale and prefer human scores. Only cases with matching inputs, context, required references and scores in every experiment count.
4. Each row represents one case. Each evaluator has one column per experiment. Scroll horizontally to see the original scores for other evaluators. A dash means the experiment skipped that case or the evaluator returned no score. A score of zero appears as `0`. Filter for regressions to see cases where any experiment fell below baseline, including cases where another experiment improved. Click a case ID for answers side by side or a score for the execution trace and evidence. Export the filtered rows as CSV.
5. Rerun the original configuration or copy it to edit before submitting. Recovery requires the original experiment as baseline and at least two rounds from the same optimization task. The comparison counts each case that regressed in earlier selected rounds once, then checks it against the latest selected round by round number.

In this local example, B improved from 0 to 100 on A102 relative to baseline A. A100 and A101 stayed at 100.

![Case comparison with one improvement and two unchanged scores](../../../images/experiment-comparison.en.png)
