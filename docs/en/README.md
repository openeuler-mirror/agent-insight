# Agent Insight documentation

[Documentation](../README.md) · [简体中文](../zh/README.md)

[First trace](tutorial/README.md) · [Order walkthrough](tutorial/order-workflow.md) · [How-to guides](how-to/README.md) · [Reference](reference/README.md) · [Development guides](develop-guide/README.md)

## Architecture and data flow

| Component | Responsibility | Source |
| --- | --- | --- |
| Web | Routes, sign-in, installation endpoint and API forwarding | [Pages](../../apps/web/src/app/) |
| API | Authorization, validation and service composition | [REST contracts](../../apps/server/rest-interfaces/) |
| Device | Registration, WebSocket, execution and local state | [Client](../../apps/client/) |
| Core | Observation, evaluation, diagnosis, optimization and shared services | [Modules](../../packages/core/) |
| Extensions | Collector conversion, evaluators, analyzers and built-in Skills | [Extensions](../../extensions/) |

**From input to report.** A collector converts framework events to OTLP. After indexing, summaries power list queries, filters and counts. Details load spans on demand. Transactional storage holds accounts, configuration and jobs. ClickHouse stores analytical data. File storage holds artifacts. [Back up all three](how-to/platform/backup-and-restore.md).

**From experiment to report.** Recorded traces can be scored directly. For new execution the platform persists a job and sends a command. The device acknowledges, executes and returns progress and results. Evaluators score outputs or execution evidence. Diagnosis refers to source evidence. Optimization creates a separate candidate.

## Reading identifiers

An OpenCode session can include two user messages and, where aggregation is supported, one trace.

```text
Session S1 · Trace T1
└─ build (main Agent)
   ├─ user  Look up an order
   ├─ model call M1
   ├─ delegation
   │  └─ subagent → lookup_order
   ├─ user  Check again
   └─ model call M2
```

- A **session ID** identifies a framework conversation. Frameworks differ in how they represent child sessions.
- A **trace ID** groups telemetry. A **span ID** identifies a node in that trace. Parent IDs connect calls. A searchable subagent execution can share its parent’s trace ID.
- A **request ID** identifies a request at a particular layer. Keep Agent, gateway and platform request identifiers distinct.

## Development

Start with [collectors](how-to/observability/develop-collector.md), [evaluators](how-to/evaluation/develop-evaluator.md), [analyzers](how-to/diagnosis/develop-analyzer.md) and [module boundaries](how-to/platform/refactor-module-boundaries.md). To add a new Agent platform, database adapter or RAS component, see the [development guides](develop-guide/README.md). Run `npm run check:types` and `npm test`. The five [core scenarios](../../test/ST/e2e/core-e2e.test.mjs) cover onboarding, observation, Skill generation and evaluation, diagnosis and optimization, and fault recovery. Review the [harness](../../test/support/core-e2e/harness.mjs) for prerequisites.
