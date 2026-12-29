# Configuration and contracts

[Documentation](../../README.md) · [简体中文](../../zh/reference/README.md)

[OTLP fields and multi-turn Traces](otlp-attributes.md)

[Settings and keys](platform/configuration.md) · [Deployment template](../../../.env.example) · [REST specifications](../../../apps/server/rest-interfaces/) · [Module boundaries](../how-to/platform/refactor-module-boundaries.md)

## Observation

Use the Web origin and personal capture credential from Client Installation. Standard deployments use `default`. Send HTTP POST with `Authorization: Bearer <capture key>` and `application/json` or `application/x-protobuf`. Avoid duplicating signal suffixes when an SDK appends them.

| Signal | Path | Use |
| --- | --- | --- |
| Traces | `/v1/projects/default/observation/otlp/v1/traces` | Agents, models, tools and Skills |
| Logs | `/v1/projects/default/observation/otlp/v1/logs` | Native logs, context and collaboration |
| Metrics | `/v1/projects/default/observation/otlp/v1/metrics` | Metric points |

- Preserve `traceId`, `spanId`, `parentSpanId` and timestamps. Reuse identifiers on retry. See [session aggregation](../../../packages/core/observation/application/session-turns.ts).
- JiuwenSwarm Enterprise should report the stable device catalog ID in `gen_ai.agent.id` and a readable name in `gen_ai.agent.name`. For multiple Agents per process, attach identity to each execution’s main span.
- Use `agent_insight.claude.context` for Claude Code context and `agent_insight.collaboration.session` and `agent_insight.collaboration.event` for MCTS relationships. Use the same owner and stable event IDs.
- Review the [ingestion contract](../../../apps/server/rest-interfaces/observation/observation-ingestion.openapi.json), [conversion tests](../../../test/UT/core/observation/collector-integration-mock.test.ts) and [HTTP tests](../../../test/UT/apps/server/observation/observation-otlp-http.test.ts). Indexing follows acceptance.

## Device and application contracts

After HTTP registration the device uses its credential to upgrade `/v1/projects/default/clients/{clientId}/commands` to WebSocket. Forward upgrades and preserve long-lived connections. Commands, acknowledgments, progress and results flow over that channel. Upload artifacts separately. Acceptance does not imply completion.

| Area | Specifications |
| --- | --- |
| Platform | [Sign-in](../../../apps/server/rest-interfaces/project-auth/login.openapi.json) · [Models](../../../apps/server/rest-interfaces/foundation/model-config/model-config.openapi.json) · [Installation](../../../apps/server/rest-interfaces/foundation/device-management/client-install.openapi.json) |
| Device | [Registration](../../../apps/server/rest-interfaces/foundation/device-management/device-lifecycle.openapi.json) · [WebSocket](../../../apps/server/rest-interfaces/foundation/device-protocol/device-execution.openapi.json) · [Uploads](../../../apps/server/rest-interfaces/foundation/storage/artifact-upload.openapi.json) |
| Observation | [Trace browsing and import](../../../apps/server/rest-interfaces/observation/observation.openapi.json) · [Tags](../../../apps/server/rest-interfaces/observation/trace-tags.openapi.json) |
| Evaluation | [Evaluation](../../../apps/server/rest-interfaces/evaluation/evaluation.openapi.json) · [Custom evaluators](../../../apps/server/rest-interfaces/evaluation/custom-evaluators.openapi.json) · [Experiments](../../../apps/server/rest-interfaces/evaluation/experiment-management.openapi.json) |
| Diagnosis | [Trace](../../../apps/server/rest-interfaces/diagnosis/diagnosis.openapi.json) · [Case](../../../apps/server/rest-interfaces/diagnosis/experiment-case-diagnosis.openapi.json) |
| Skills | [Skill library](../../../apps/server/rest-interfaces/optimization/skill-library.openapi.json) · [Candidates](../../../apps/server/rest-interfaces/optimization/skill-candidates.openapi.json) · [Static evaluation](../../../apps/server/rest-interfaces/evaluation/workbench-evaluation.openapi.json) |

Check security, parameters and implementation status on each operation. Contract-only entries may not be available.
