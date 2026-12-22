# Select fault scenarios and verify recovery on the same device

[Documentation](../../../README.md) · [简体中文](../../../zh/how-to/reliability/fault-trials.md)

## Identify the right catalog

| Question | Source | What it establishes |
| --- | --- | --- |
| Which modes does evaluation recognize? | [Built-in catalog](../../../../packages/core/evaluation/adapters/fault-modes/builtin-catalog.json) | Names, platforms, submodes and descriptions |
| Which resources are deployed? | `GET /v1/platform/fault-injection/faults` in the [fault API](../../../../apps/server/rest-interfaces/foundation/fault-injection/fault-injection.openapi.json) | Scenarios offered by this platform |
| Which device can run the task? | [Dispatch](../../../../packages/core/foundation/fault-injection/application/fault-lifecycle.ts) and runner | Availability, readiness, Agent, model and scenario match |
| How do faults affect a dataset? | [Harbor reliability jobs](../platform/harbor-benchmark.md) | Tasks, fault combinations, baseline and trial results |

List evaluation modes at the repository root. Keep identifiers verbatim, including punctuation and letters. For example, `thinking-dead-loop` has three submodes and `ras-early-stop` uses `A`.

```sh
node - <<'JS'
const modes = require('./packages/core/evaluation/adapters/fault-modes/builtin-catalog.json');
for (const m of modes) console.log(m.id, m.name, m.supportedPlatforms.join(','), m.submodes.map(x => x.id).join(','));
JS
```

There are 18 catalog modes. The bundled [OpenCode runner](../../../../apps/client/cli/run-opencode-fault.mjs) accepts only `opencode`, `thinking-dead-loop` and submode `2`. An xiaoO entry in the catalog still requires a runner for that combination.

## Prepare an isolated device

1. Set `PLATFORM_FAULT_DISTRIBUTION_DIRECTORY` on the server following [device setup](../platform/refactor-module-boundaries.md#enable-fault-trials-on-a-device-client). Check `setup.sh` and `skills/thinking-dead-loop/SKILL.md`. The [005 distribution](../../../../test/support/core-e2e/005/release/) is a test fixture.
2. Configure OpenCode, its model and collector for the test account. Set `OPEN_CODE_FAULT_BINARY` to the absolute executable path. Check [detector configuration](ras-detectors.md).
3. Set the variables below in the resident client's environment. Restart that client and verify its advertised capabilities. Tasks and receipts use the shared WebSocket.

| Variable | Requirement |
| --- | --- |
| `FAULT_WORKER_INVENTORY` | Readable JSON up to 128 KiB. Replace the sample IDs with actual IDs, including an exact model match |
| `FAULT_WORKER_WORKSPACE_ROOT` | Existing absolute workspace root with the chosen child directory, such as `default/` |
| `FAULT_WORKER_OUTPUT_DIRECTORY` | Existing absolute output directory, separate from the workspace with no nesting |
| `FAULT_WORKER_RUNNER` | Absolute executable path to the runner, here `apps/client/cli/run-opencode-fault.mjs` |
| `FAULT_WORKER_FORWARD_ENV` | Comma-separated extra environment names such as `OPEN_CODE_FAULT_BINARY,OPENCODE_CONFIG`. Forward only required names |

```json
{
  "opencode": {
    "ready": true,
    "agents": [{"id": "build", "label": "Build"}],
    "models": [{"id": "provider/model"}]
  }
}
```

## Check the evidence

Run [scenario 005](../../../../test/ST/e2e/core-e2e-005.mjs) with the repository test dependencies, Docker, Chrome and OpenCode. It uses controlled model responses and a real OpenCode process. Locate the output under `Evidence`.

```sh
CORE_E2E_ARTIFACTS="$(mktemp -d)" CORE_E2E_CASES=005 node --test test/ST/e2e/core-e2e.test.mjs
```

Under `005/` in the evidence directory inspect `fault-report.json`, `interrupt-proof.json`, `recovery-report.json` and `reliability-evaluation.json`. Check each stage in `result.json` to establish success independently of the score.

1. **Detection**. Record the first task, device, session and Trace. Check the reasoning anchor on the `anomaly` event. Repeated ordinary text alone does not establish a reasoning loop.
2. **Interruption**. Check the interrupt response and `session.execution.interrupted` before reading `action_result`. A timeout, cancellation or process exit alone does not establish successful intervention.
3. **Recovery**. Run a clean task on the same client. Check a fresh task, session, Trace, final answer and empty `rasMarkers`. This proves the device can serve another request.
4. **Scoring**. Evaluate the original interrupted Trace with its version and root Span. Check the `scored` result of `preset-ras-reliability-detection-recovery`, its dimensions and `faultEventIds` against the first task. Keep the second answer separate.

When extending scenarios, cover the catalog, released resources, device advertisement, [runner arguments and reports](../../../../apps/client/src/handlers/fault-execution.ts), events and scores. Advertise `catalogScenarios` only for capable runners. Check rejection of unsupported combinations, duplicate delivery, cleanup on stop and traceable results.
