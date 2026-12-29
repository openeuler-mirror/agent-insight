# Evaluate Skill routing and execution

[Documentation](../../../README.md) · [简体中文](../../../zh/how-to/evaluation/skill-experiments.md)

Start in **Experiments → New experiment**. Choose **Evaluate on a dataset** for the first two scenarios. If you already have recorded executions, you can score the traces directly.

| Question | Cases | Evidence |
| --- | --- | --- |
| Should the Skill be called? | Skill trigger dataset | Expected trigger and the model's routing decision |
| Does the Skill follow the required process? | Questions with references | Actual answers, files loaded and tool calls |
| Did a recorded task succeed? | Choose **Evaluate existing traces** and select recorded executions | Answers from the original run without executing it again |

## Check triggering

1. In **Datasets**, choose **New dataset → Skill trigger dataset**. Select a Skill and version. Choose **Generate from Skill**, **Manual entry** or **Import file**. The generated name includes the Skill name, version and time. You can edit the dataset name in all three modes.
2. In the experiment, open the dataset card, check the preselected Skill and version, and choose a model. Select at least one **Should trigger** and one **Should not trigger** case. For an order Skill, “Has ZX-812 shipped?” should trigger it and “Explain the summer solstice” should not.
3. **Skill trigger correctness** is required. Inspect missed and unexpected calls. Trigger analysis checks the model's routing decisions without running the Agent on a host. To verify script and tool execution, run the Skill on a device.

![Name the trigger dataset and select a Skill and version](../../../images/trigger-cases.en.png)

## Run a pinned version

1. Select an agent, an online client that supports Skill snapshots and a model.
2. Choose the **Agent version** to record or select **Do not record a version**. The device runs its installed agent regardless of this selection.
3. Open the **No Skill specified** dropdown. Search by name or description, select a Skill, then choose the version to load. Changing the Skill configuration preserves the Agent version selection.
4. Select single-turn questions with reference answers. Pinned execution requires concurrency 1. With the agent's current configuration, you can also select multi-turn cases supported by the device.
5. Select evaluators, check the Agent and Skill versions, and start the run. The report shows the recorded versions.

On devices that support Skill snapshots, new experiments default to 300 seconds per case. Switching Skill settings keeps any timeout you entered or copied. A pinned Skill requires a timeout of 30–300 seconds. If your value is outside this range, adjust it before continuing. The agent's current configuration allows up to 3600 seconds.

Open a case in the report to check which files loaded and what the tools returned. Select the scores to investigate and choose **Start diagnosis**. You can also start [fault diagnosis](../diagnosis/diagnosis.md) directly from the original trace.

```mermaid
flowchart TD
    A["Case details · select scores and start diagnosis"] --> C["Fault diagnosis · Root-cause report"]
    B["Original trace · start diagnosis"] --> C
    C --> D{"Any Skill optimization suggestions?"}
    D -->|Yes| E["Find the Skill and the version that ran"]
    E --> F["Open Skill optimization · confirm findings"]
    D -->|No| G["Review the root cause and other suggested fixes"]
```

If **Skill optimization suggestions** lists several groups, select **Open Skill optimization** beside the relevant version. [Confirm findings](../optimization/skills.md) opens with the Skill, version and matching findings from this diagnosis already selected.

## Compare versions

To test without Skills, select the Skill, then choose **Disable this Skill** in the version list. This run uses an isolated OpenCode workspace with no Skills loaded. The host settings stay intact. Failures from this run are excluded from Skill diagnosis.

Copy the first experiment and change only the pinned version or whether to pin it. Keep cases, host, model and evaluators fixed. Select the two experiments, set a baseline and [compare cases](experiments.md). Use rerun to repeat the original configuration.

Verification runs are grouped by optimization task. Expand the task to see source experiments and rounds. Two tasks can both have a v2.1 draft. Use the task ID to distinguish them. Rerunning a draft separately retains its origin without adding a new optimization round.

In [existing grouped Harbor experiments](../platform/harbor-benchmark.md#run-a-benchmark-with-a-skill), review the official score computed on the device in the task environment. Additional evaluators require the server to [prepare the verifier image](../platform/deploy.md#prepare-the-verifier-image).
