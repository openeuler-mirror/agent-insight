# Manage, evaluate and improve a Skill

[Documentation](../../../README.md) · [简体中文](../../../zh/how-to/optimization/skills.md)

Go to **Continuous Optimization → Skill optimization** to review improvement points directly. The page selects the first Skill with a published version and prefers its active version. Use **Skill** and **Version to optimize** at the top to switch the improvement points and history shown.

Open an optimization record to review its completed steps. The first step shows the original findings and source experiments. Use the new optimization or restart action to begin another task.

Use **Configuration → Skill Management** to upload or generate a Skill. Start [experiments](../evaluation/skill-experiments.md) from the experiment list.

## Create and inspect

1. Generate, upload or select a library asset. Upload a folder with `SKILL.md` at its root and confirm the scripts and referenced resources are present.
2. Describe positive and negative triggers, inputs, outputs and failure handling. Inspect the generated files and publish a version.
3. In the evaluation overview for a version, open **Static compliance** and select **Start scan** or **Analyze again**. Enable a [platform model](../platform/settings.md) for six-dimensional scoring. You can also open `/skill-eval?skill=order-routing&version=1&view=static` with your own Skill name and version.
4. Use [a pinned Skill experiment](../evaluation/skill-experiments.md) to evaluate runtime behavior. A static recheck examines files.

## From fault diagnosis to publication

Start [fault diagnosis](../diagnosis/diagnosis.md) from an experiment case or a trace. Under **Skill optimization suggestions** in the report, find the Skill and version used during execution and select **Open Skill optimization** in that group. The page preselects the Skill, version and matching findings from this diagnosis.

```mermaid
flowchart TD
    A["Experiment case or original trace"] --> B["Fault diagnosis · Root-cause report"]
    B -->|Available Skill suggestion| C["Confirm findings"]
    C --> D{"Configure strategy · Check each source"}
    D -->|Dataset experiment| E["Check the original settings"]
    D -->|Trace experiment| F["Choose agent, instance and model"]
    D -->|No replayable experiment| G["Generate one draft"]
    E --> H["Generate and verify drafts"]
    F --> H
    H -->|Results available| I["Review results · Compare files and cases"]
    H -->|Dispatch failed after generation| J["Download ZIP and verify manually"]
    G --> J
    I -->|Accept recommendation| K["Publish a new version"]
    J -->|Confirm verification| K
```

1. **Confirm findings**. Review the selection and add instructions if needed. Identical recommendations are grouped. Select **View diagnosis** to open each report. When a source experiment exists, you can also open its case.
2. **Configure strategy**. Check all linked experiments and set the goal and number of rounds. Dataset experiments reuse their original settings. For trace experiments, choose the agent, execution instance and model to replay the traces as a dataset. Without a runnable source you can still generate a draft for manual verification.
   - The **evaluator score threshold** defaults to 80, including when omitted from a new API request. The source experiment and each round use the same threshold on a 0–100 scale. Every evaluator must meet it. An explicit failure still fails the case at a threshold of 0. Retries use the saved policy. Older jobs saved without a threshold still require full marks.
   - The **target pass rate** controls early stopping across rounds. With a target of 95%, at least 19 of 20 cases must pass and the round must qualify for recommendation to stop at the target.
   - **Protect existing cases** is on by default. Each round is compared with the original experiment. Every passing evaluator must keep passing, and any score that originally met the threshold must hold or improve. With a threshold of 80, a drop from 95 to 90 blocks the recommendation even though the case still passes.
3. **Review results** and inspect file changes and replay results. Compare cases against the source experiment or compare all rounds for that source. A recommendation requires more passing cases and compliance with the selected protection rules. If dispatch fails, download the saved candidate for manual verification.
4. **Publish**. Check the recommended round and files before publishing. The new version awaits external verification. The active version stays in place until you decide to switch after testing in the target environment.

Return from optimization history while verification is running. v2.1 and v2.2 identify drafts based on v2. Check the task ID across different tasks. Stopping prevents further rounds. If no draft qualifies, inspect failures and reconsider the findings.

This local example required full marks. Two cases passed originally, one in the first round and all three in the second. New tasks use their configured score threshold and protection rules.

![Round one regressed and all three cases passed in round two](../../../images/skill-optimization.en.png)

## Manual verification

If no source experiment can run again, select **Generate one draft for offline verification** in **Configure strategy**. In **Review results**, inspect the file changes and select **Download candidate ZIP**. Extract the files and install them in a test environment. Downloading leaves the active version unchanged.

Rerun the same inputs and model. Check the loaded files and results in a new trace. Confirm success before publishing. The platform records manual approval separately from automatic scores.
