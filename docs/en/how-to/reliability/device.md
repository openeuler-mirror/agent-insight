# Device reliability and fault trials

[Documentation](../../../README.md) · [简体中文](../../../zh/how-to/reliability/device.md)

[RAS configuration and detectors](ras-detectors.md) · [Fault scenarios, recovery and scoring](fault-trials.md)

## Inspect RAS

1. [Install on the Agent host](../platform/client-install.md). In **Configuration → Client Config**, locate the device under the same account. Check status, framework, Agent, model and recent reports.
2. If the device is online with no frameworks, check the OS user, executable paths, Agent service and model. Wait for a capability update before choosing framework settings.
3. Enable detection or recovery only for supported frameworks. Confirm the device loaded the configuration. Correlate events, actions and recovery with the same session. Successful telemetry alone does not establish device readiness.

## Verify a fault trial

Use an isolated test device and workspace. Configure the runner, inventory and output directory per [device setup](../platform/refactor-module-boundaries.md#enable-fault-trials-on-a-device-client). A collector alone cannot run a fault trial.

- Record a clean baseline with the same input. Choose an advertised scenario and model. Record the device ID, task and session.
- Distinguish acceptance, execution, cancellation and result delivery. Verify that the detector interrupted the first task, then run a new clean task on the same device. Match the device ID and check for distinct tasks, sessions and Traces.
- Compare receipts, traces and RAS events. If session evidence is absent, keep the receipt and investigate before claiming recovery.

[Harbor reliability jobs](../platform/harbor-benchmark.md) also require a dataset, execution environment and scoring configuration.
