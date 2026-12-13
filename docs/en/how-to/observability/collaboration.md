# Inspect cross-session collaboration with MCTS

[Documentation](../../../README.md) · [简体中文](../../../zh/how-to/observability/collaboration.md)

Use `parentSpanId` for calls inside one Trace. When a writer and reviewer run in separate sessions, retain each Trace and connect them through collaboration records.

## Install and launch

1. On the Linux or macOS host running MCTS, select MCTS (xGovernor) in Client Installation. Run the command as the MCTS user and supply the absolute repository path. Export `AGENT_INSIGHT_MCTS_REPO_DIR` before noninteractive installation. Under WSL, both install and run inside WSL.
2. The [installer](../../../../extensions/observation/agent-runtimes/mcts-xgovernor/install.cjs) writes `~/.local/bin/agent-insight-mcts-run` and defaults to `~/.agent-insight/collectors/mcts-xgovernor-otlp/config.json`. Check the actual paths and user. Keep credentials out of support tickets.
3. In the original working directory, prefix your working MCTS command with `~/.local/bin/agent-insight-mcts-run --strict -- ` and preserve its arguments. The separator divides collector options from the application command. Strict mode exposes capture startup errors in the [launcher](../../../../extensions/observation/agent-runtimes/mcts-xgovernor/run.cjs). Some startup failures allow the application to continue by default. Verify collection separately.
4. Run a delegated task. Open collaborations from the Trace list (`/observe/collaborations`), find the sessions and check edge direction and description. Trace details can also look up relationships by Trace ID.

## Connect another distributed runner

Send two types of [OTLP Logs](../../reference/README.md) under the same account. Here `writer` and `reviewer` identify collaboration sessions while `session-1` and `session-2` are captured execution sessions. Use `body.kvlistValue.values` for fields and `eventName` for the record type. The example supplies decoded parser input. The outer `framework/payload` wrapper is internal and cannot be posted as the HTTP body.

```sh
node --import tsx - <<'JS'
const assert = require('node:assert/strict');
const { parseCollaborationLogs } = require('./packages/core/observation/application/collaboration-otlp.ts');
function record(type, fields) {
  const values = Object.entries(fields).map(([key, stringValue]) => ({key, value: {stringValue}}));
  return { framework: 'mcts-xgovernor', payload: {
    eventName: 'agent_insight.collaboration.' + type, body: { kvlistValue: {values} }
  }};
}
const collaborationId = 'orders-1';
const events = parseCollaborationLogs([
  record('session', { collaborationId, sessionId: 'writer', traceSessionId: 'session-1' }),
  record('session', { collaborationId, sessionId: 'reviewer', traceSessionId: 'session-2' }),
  record('event', { collaborationId, eventId: 'review-1', fromSessionId: 'writer',
    toSessionId: 'reviewer', description: 'Check the order total' })
]);
assert.deepEqual(events.map(e => e.kind), ['session','session','event']);
JS
```

- `collaborationId` groups the workflow. `sessionId` identifies an edge endpoint and `traceSessionId` locates the execution session. Check both identifiers and account ownership for missing endpoints.
- Reuse `eventId` when retrying one delegation. Use distinct IDs for different delegations. `fromSessionId` and `toSessionId` establish direction.
- A recognized record missing required fields fails validation before application. Check the bindings, event and both Traces. On reconnection check backlog delivery and duplicate edges.

```sh
node --import tsx --test test/UT/core/observation/collaboration-otlp.test.ts test/UT/core/observation/collector-integration-mock.test.ts
```
