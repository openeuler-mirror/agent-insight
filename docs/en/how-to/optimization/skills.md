# Manage, evaluate and improve a Skill

[Documentation](../../../README.md) · [简体中文](../../../zh/how-to/optimization/skills.md)

Use **Configuration → Skill Management** for assets and versions. In **Skill**, Copilot and draft history are on the left. Files, evaluation, experiments and optimization history are on the right. Browsing a version does not bind it to the conversation. Check the working version before editing.

## Create and inspect

1. Generate, upload or select a library asset. Upload a folder with `SKILL.md` at its root and confirm the scripts and referenced resources are present.
2. Describe positive and negative triggers, inputs, outputs and failure handling. Inspect the generated files and publish a version.
3. Start **Skill evaluation**. Enable a [platform model](../platform/settings.md) for the full six-dimensional review. If only partial checks run, inspect the message. Expand the evidence to check source text, severity and proposed changes.
4. Use [case analysis or A/B testing](../evaluation/skill-experiments.md) to evaluate runtime behavior. A static recheck examines files.

## Deliver a change

- Start from a diagnosis recommendation or a version. Include the failing case, constraints and acceptance criteria. Session history contains conversations. Optimization records show saved candidates for the selected version.
- Download the desired iteration from draft history, or use the available candidate ZIP in an optimization report. Inspect differences, restored resources and warnings.
- Install in a test environment, repeat the input with the same model, and check that the new trace used the updated files. [Evaluate the result](../evaluation/experiments.md). Diagnosis and experiment candidates currently use manual behavioral verification.
- Downloading leaves publication and activation unchanged. Manual scores do not change release requirements. Follow the available recheck, publish and activation controls. Retain the previous version for rollback.

![Draft download in Copilot](../../../images/skill-optimization.en.png)
