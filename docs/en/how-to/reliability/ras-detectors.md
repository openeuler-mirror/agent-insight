# Develop and verify a RAS detector

[Documentation](../../../README.md) · [简体中文](../../../zh/how-to/reliability/ras-detectors.md)

Start with an [online device](device.md). This walkthrough follows the reasoning loop detector in OpenCode fault trials. A framework that accepts a configuration may use a different detector or have no runner for this trial.

## Distinguish account settings from device overrides

The [account contract](../../../../apps/server/rest-interfaces/ras-capabilities.openapi.json) exposes `/v1/platform/agent-ras/catalog` and `/v1/platform/agent-ras/config`. For Client Config, follow the [device contract](../../../../apps/server/rest-interfaces/platform-clients.openapi.json) and [page requests](../../../../apps/web/src/lib/api/client-ras-config.ts). The paths below share the prefix `/v1/platform/reliability`.

| Operation | Method and relative path | Check |
| --- | --- | --- |
| Field schema | `GET /config-schemas/{platform}` | Device configuration accepts `opencode`, `openjiuwen` and `xiaoo`. Validate field types, ranges and choices |
| Read | `GET /clients/{clientId}/config?platform=opencode` | Inspect `effectiveConfig`, `fieldSources` for built-in values or device overrides, `revision` and `delivery` |
| Save overrides | `PUT` to the same address | Send `expectedRevision`, `overrideDiff` and `sync`. After concurrent edits, read and compare before saving |
| Resync | `POST /clients/{clientId}/config/sync?platform=opencode` | Optionally send `configRef`. Match the returned receipt to the intended version |
| Restore defaults | `DELETE` on the config address with `expectedRevision` in the query | Clear device overrides and read the field sources and delivery state again |

## Diagnose by state

- `saved` confirms storage. For `sync_pending`, `sync_notified` or `pulling` check connectivity, platform address and advertised framework.
- After `written` check the runner. The platform records `ras_loaded` for a confirmed `loaded` receipt. For `notify_failed`, `load_failed` or `version_mismatch` keep the error code, device ID and version. Inspect notification, runner or configuration snapshot respectively.
- [Device control](../../../../apps/client/src/bootstrap/device-control.ts) sends `ras.events` batches of 1 to 32 records with a serialized event array of at most 128 KiB. Expect as many IDs as events. Check replay from the durable queue after disconnects. For `DEVICE_RAS_OUTBOX_UNAVAILABLE` inspect persistence, permissions and free space in the device state directory. Preserve pending records.

## Follow a configuration to the runner

1. Select a device and framework in Client Config. Record the device ID, framework and version. The resident client receives `ras.config` over its existing WebSocket.
2. The [receiver](../../../../apps/client/src/capabilities/ras/ras-config.ts) checks `scope=client`, the local `clientId`, expiry and `schemaVersion=ras-config@1`. The version takes the form `ras-config@1-<revision>-<configRef>`. The SHA-256 checksum covers `JSON.stringify(config)`, including key order.
3. The device writes `<platform>.json` and `<platform>.receipt.json` under `ras-config/` in the state directory unless `DEVICE_RAS_CONFIG_DIRECTORY` overrides it. Compare versions and checksums. Avoid editing these files or copying another device's receipt.
4. `written` confirms persistence. An OpenCode trial pins its configuration for that run. A `loaded` receipt requires a matching `configLoad` report with the same client, platform, reference, version and checksum. If it stops at written, check that the right runner started and returned its receipt.

## Exercise the streaming detector

Run from the repository root without a model or device. Two sentences produce no match. The third completes the group. Disabling the detector suppresses the match.

```sh
node --input-type=module - <<'JS'
import assert from 'node:assert/strict';
import { createThinkingLoopDetector } from './apps/client/src/capabilities/ras/opencode-thinking-loop.mjs';
const config = { enabled: true, detectors: { llm_thinking_loop: {
  enabled: true, detection_start_chars: 200, window_max_chars: 400,
  loop_repeat_threshold: 3, similar_clause_sim_threshold: 0.95
} } };
const scan = createThinkingLoopDetector(config);
const sentence = 'Please verify all order items before confirming the full delivery address. ';
assert.equal(scan(sentence.repeat(2)), undefined);
assert.deepEqual(scan(sentence), { kind: 'llm_thinking_loop', count: 3 });
const disabled = createThinkingLoopDetector({ ...config, enabled: false });
assert.equal(disabled(sentence.repeat(3)), undefined);
JS
```

These are test values. The [detector](../../../../apps/client/src/capabilities/ras/opencode-thinking-loop.mjs) requires both switches to be booleans. When enabled, the start threshold is a positive integer, the window is at least 100 characters with an effective cap of 65,536, repetitions start at two and similarity ranges from zero to one.

The [OpenCode runner](../../../../apps/client/src/capabilities/ras/opencode-reliability.mjs) consumes `session.reasoning.delta` and separates buffers by assistant message and reasoning segment ordinal. Complete clauses need at least 12 normalized characters and six distinct characters after punctuation removal. The detector compares recent informative clauses by edit distance. Short phrases, incomplete clauses, ordinary output and similar text across separate streams do not establish a loop.

## Extend and verify

- Define input events, stream identity, thresholds, memory bounds and reset conditions. Reuse the configuration and delivery mechanisms. Check the editor, snapshot and receiver together when changing fields.
- Record detection separately from action. This detector requests an interrupt. Confirm both the response and the matching session event, then check [trial evidence](fault-trials.md) before reporting recovery.
- Extend existing tests for chunks, near duplicates, valid long text, isolated sessions, disabled detection, expiry and replay. Run the detector, receipt and event tests below.

```sh
node --import tsx --test test/UT/apps/client/opencode-thinking-loop.test.ts test/UT/apps/client/device-control.test.ts test/UT/core/foundation/device-management/ras-config-receipts.test.ts test/UT/core/observation/observation-ras-events.test.ts
```
