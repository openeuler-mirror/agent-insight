# Develop and verify a RAS detector

[Documentation](../../../README.md) · [简体中文](../../../zh/how-to/reliability/ras-detectors.md)

Start with an [online device](device.md). This walkthrough follows the reasoning loop detector in OpenCode fault trials. A framework that accepts a configuration may use a different detector or have no runner for this trial.

## Distinguish account settings from device overrides

The [account contract](../../../../apps/server/rest-interfaces/foundation/device-management/ras-capabilities.openapi.json) exposes `/v1/platform/agent-ras/catalog` and `/v1/platform/agent-ras/config`. For Client Config, follow the [device contract](../../../../apps/server/rest-interfaces/foundation/device-management/platform-clients.openapi.json) and [page requests](../../../../apps/web/src/lib/api/modules/foundation/device-management/client-ras-config.ts). The paths below share the prefix `/v1/platform/reliability`.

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
  enabled: true, detection_start_chars: 1, window_max_chars: 100,
  loop_repeat_threshold: 5, similar_clause_sim_threshold: 0.95
} } };
const scan = createThinkingLoopDetector(config);
const half = 'abcdefghij'.repeat(5);
assert.equal(scan(half), undefined);
assert.deepEqual(scan(half), { kind: 'llm_thinking_loop', level: 'L1',
  mode: 'suffix_cycle', count: 5, threshold: 5, period: 10, start: 0, end: 100 });
const steps = Array.from({ length: 5 }, (_, i) => 'Step ' + i + ': check order').join('\n');
const sample = steps.padEnd(100, ' ');
assert.deepEqual(createThinkingLoopDetector(config)(sample), { kind: 'llm_thinking_loop',
  level: 'L2', mode: 'similar_clauses', count: 5, threshold: 5, start: 0, end: 100 });
assert.equal(createThinkingLoopDetector({ ...config, enabled: false })(sample), undefined);
JS
```

These are test values. The [detector](../../../../apps/client/src/capabilities/ras/opencode-thinking-loop.mjs) requires both switches to be booleans. When enabled, the start threshold is a positive integer, the window is at least 100 characters with an effective cap of 65,536, repetitions start at two and similarity ranges from zero to one.

The [OpenCode runner](../../../../apps/client/src/capabilities/ras/opencode-reliability.mjs) consumes `session.reasoning.delta` and `session.text.delta` and separates buffers by model attempt, assistant message, channel and part ordinal. A local scan requires both the start threshold and a full window. It repeats after each additional window. L1 (suffix_cycle) checks periods of 10 to 150 characters within the last 600 characters of the window, without requiring punctuation. L2 (similar_clauses) excludes fenced code and compares clauses with over five lexical characters using the SequenceMatcher ratio. It reports the confirmed group size at the first hit. Both layers use the configured repeat threshold. The terminal checks L1, then L2, before scheduling L3 on the same delta. Scenario numbers do not determine alert levels.

## Extend and verify

- Define input events, stream identity, thresholds, memory bounds and reset conditions. Reuse the configuration and delivery mechanisms. Check the editor, snapshot and receiver together when changing fields.
- Record detection separately from action. This detector requests an interrupt. Confirm both the response and the matching session event, then check [trial evidence](fault-trials.md) before reporting recovery.
- Extend existing tests for chunks, near duplicates, valid long text, isolated sessions, disabled detection, expiry and replay. Run the detector, receipt and event tests below.

```sh
node --import tsx --test test/UT/apps/client/opencode-thinking-loop.test.ts test/UT/apps/client/device-control.test.ts test/UT/core/foundation/device-management/ras-config-receipts.test.ts test/UT/core/observation/observation-ras-events.test.ts
```

## Interactive OpenCode terminals

Run the standard OpenCode installation command as the terminal user on Linux or macOS. The installer selects the v1 or v2 bundle using the local executable. Set DEVICE_OPENCODE_BINARY when multiple versions are installed. Use the same AGENT_INSIGHT_HOME for the device and the terminal. Collector-only and Windows collector installations do not start the local RAS channel.

The terminal plugin reads the device configuration snapshot and writes load acknowledgments and events to the existing outbox. The resident client watches the directory, scans once per second as a fallback, and sends records over its device WebSocket. Installation probes do not acknowledge a detector load. Upgrade both components together and restart OpenCode. If only collection works, check the device version, connection, policy sync and directory permissions.

A policy change invalidates the current detector. The next model call uses the new policy. Automatic intervention pauses when the device disconnects. The client retries persisted events after reconnecting. Check the loaded revision in Client Config and review alerts, interruptions and recovery events on the associated Trace.

Sync OpenCode settings for the device before opening the terminal. A pending first install needs this sync. The plugin checks the revision at the next model call and returns a loaded proof only after initializing the detector. Restart OpenCode after upgrades. For a v2 service, run `opencode service restart` after active work finishes.

The installer creates a hidden judge in `agents/ras-judge.md` under the OpenCode configuration directory. It limits the judge to two steps and denies all tools. Existing judge definitions are preserved. The installer does not select a provider, write model credentials or provision a service account.

L3 checks the active OpenCode `ras-judge` definition. It respects an existing model selection and otherwise follows the current session model. OpenCode chooses the default when no session model ID is available. L3 sends the sample to the selected model and incurs additional model calls.

`loaded` confirms that the detector initialized. Enable semantic detection and look for `judge_started` followed by `judge_normal` or an L3 anomaly after a request reaches the detection threshold. For `judge_failed` or `judge_timeout`, check the judge definition, model access and connectivity. L1, L2 and Trace collection continue if judging fails. During fault trials the plugin only collects traces. The trial runner applies its fixed snapshot.

L3 first runs at detection_start_chars and requires semantic_eval_chars additional characters between checks. It examines up to 16384 contiguous characters of one assistant part in one channel. Each plugin allows one in-flight judge with a 30 second timeout. Tool boundaries invalidate outstanding decisions. Reports include message and part identifiers, character offsets, decisions and action status. Each session allows one automatic intervention. V1 requests the native toast directly. The v2 installer adds `plugins/agent-insight-ras-toast/` so the terminal displaying the affected session can show a native toast. The server and terminal must share the local state directory (`XDG_STATE_HOME`, default `~/.local/state`). A headless session, a different active session or a missing acknowledgment results in `notify_failed`. Interruption and recovery still proceed. judge_started, anomaly, notified, interrupted and recovery_sent record distinct stages. Check subsequent messages to establish actual task recovery.

Repeat the original command to upgrade. The installer checks digests and entry compatibility. On validation failure it restores the plugin, uploader, settings and release manifest. Rerun after a crash to recover an unfinished transaction. Success removes the RAS rollback snapshot and preserves unrelated plugins and historical traces. Avoid editing managed files during installation.

Terminal events use payload.channel values `llm_output` for answers and `llm_reasoning` for reasoning. Each channel counts and evaluates independently. With a threshold of 1000, a 600-character thought and a 600-character answer trigger neither check. Tool calls, retries and step completion clear both channels.

Collection remains available while the device is offline or configuration is pending. Check the resident service and settings sync, then reopen OpenCode. The plugin briefly retries pending settings. If it cannot verify the current policy it cancels outstanding judge calls and pauses automatic intervention. When a managed plugin differs from the recorded digest, save your edits and restore the managed file before upgrading. Internal judge sessions are excluded from ordinary traces. Events share an anomaly_id and trace_anchor identifies the original message and part.
