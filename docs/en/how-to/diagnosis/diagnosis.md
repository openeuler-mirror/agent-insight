# Diagnose a trace or a scored case

[Documentation](../../../README.md) · [简体中文](../../../zh/how-to/diagnosis/diagnosis.md)

[Diagnosis analyzers and evidence checks](develop-analyzer.md)

| Question | Start here |
| --- | --- |
| Where did the run fail? | Open a trace and select **Diagnose** |
| Why was a score reduced? | Open the experiment case, inspect scoring evidence and use its diagnosis action when available |
| Where is my report? | Filter **Fault diagnosis** by Agent, result, time and platform. Return to the source experiment for case reports |

The list shows the latest diagnosis per trace. A trace ID, case and diagnosis run ID identify different records. Share the report URL and source version.

1. **Trace portrait** shows inputs, calls, retries and returned evidence. Reasoning fragments, standalone tools and summaries do not count as additional model calls.
2. **Anomaly analysis** links signals to steps. Check loaded Skill files and version before interpreting step checks or alignment. Expand the delegated branch for subagent actions.
3. **Root cause** may be skipped if no signals were detected, as below. Evaluate the business answer separately.

![Order diagnosis and skipped root cause stage](../../../images/diagnosis.en.png)

If a Skill recommendation appears, confirm its target and open Skill Copilot. Otherwise send the affected input, expected and actual answers and key tool evidence in an [optimization request](../optimization/skills.md). Before rerunning, verify model availability, output limits and trace completeness. Existing reports retain their original evidence.
