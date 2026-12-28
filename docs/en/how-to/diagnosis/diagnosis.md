# Diagnose a trace or a scored case

[Documentation](../../../README.md) · [简体中文](../../../zh/how-to/diagnosis/diagnosis.md)

[Diagnosis analyzers and evidence checks](develop-analyzer.md)

| Question | Start here |
| --- | --- |
| Where did the run fail? | Open a trace and select **Diagnose** |
| Did the Agent follow the Skill instructions? | In Trace details, open **Execution evidence** → **Fault diagnosis** → **Skills step review** |
| Why was a score reduced? | Open the experiment case, inspect scoring evidence and use its diagnosis action when available |
| Where is my report? | Filter **Fault diagnosis** by Agent, result, time and platform. Return to the source experiment for case reports |

The list shows the latest diagnosis per trace. A trace ID, case and diagnosis run ID identify different records. Share the report URL and source version.

1. **Trace portrait** shows inputs, calls, retries and returned evidence. Reasoning fragments, standalone tools and summaries do not count as additional model calls.
2. **Anomaly analysis** links signals to steps. Check the Skill files and version the Agent loaded. Expand the delegated branch for subagent actions.
3. **Root-cause report** shows the failure, trigger and causes. In the example below the agent read “pending” as “shipped” for order A102. If no anomaly was detected this step can be skipped. Check the business result separately.

![Root-cause report for order A102 with Open Skill optimization beside the suggestion](../../../images/diagnosis.en.png)

## Follow up on a finding

Select a finding in the root-cause report. Suggestions for the same Skill and version share one **Open Skill optimization** action. Select it to open [Confirm findings](../optimization/skills.md) with the Skill, executed version and matching points from this diagnosis selected.

If suggestions appear without a link, check the message below the group. Retry if the version failed to load. If the recorded files differ from the same version in the Skill library, the report keeps the suggestions visible and hides the link.

Review the selection before configuring the strategy. Use **Skill optimization** to generate a candidate, inspect changes, verify results and review past tasks.

Before rerunning diagnosis, verify model availability, output limits and trace completeness. Existing reports retain their original evidence.
