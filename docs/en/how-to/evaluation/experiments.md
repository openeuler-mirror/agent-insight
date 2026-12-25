# Score a trace or dispatch a task

[Documentation](../../../README.md) · [简体中文](../../../zh/how-to/evaluation/experiments.md)

The device can be offline when you score a recorded trace. To generate a new one, check **Client Config** for an online device advertising the Agent. Some Agents appear only as historical sources.

Before scoring, ask the administrator to [prepare the verifier image](../platform/deploy.md#prepare-the-verifier-image). The server sandbox scores recorded traces, including exact matches.

## First score

1. Choose **Experiments → New experiment**. Name it and select the Agent that produced the trace. For a single existing trace, leave the dataset empty and choose a single group.
2. In the answer source step, select existing traces by ID or input. Wait for indexing. For a session spanning unrelated tasks, verify the chosen output matches the input.
3. Label an independently verified expected answer and save. Enter `103` for the order example. Experiment labels leave the original published dataset unchanged. You can also match references from a dataset.
4. Select exact match, check the number of cases, references and evaluator version, then start. [Register a model](../platform/settings.md) for model-based evaluators.
5. Inspect the expected value, output, score, progress and reasons in the case details. Scoring an existing trace does not rerun the Agent. Distinguish execution failures and missing evidence from zero scores.

![Completed order evaluation](../../../images/report.en.png)

## Run on a device

[Publish a dataset](datasets-evaluators.md), select an executable Agent and choose to run it in the source step. Choose the device, model and cases. Check the working directory, timeout and concurrency. Use a test environment because tasks may invoke local tools.

Check acceptance, execution and scoring in progress details. Open the new trace to verify the Agent, inputs and tool results. Reconnect an offline device before attempting another run.

## Append cases

Use **Add Case** on a supported trace-based report. Select unscored traces, verify their outputs and labels, and match inputs against the pinned dataset version. JiuwenSwarm Enterprise uses indexed Agent identity. A generic name alone may not uniquely identify a target.
