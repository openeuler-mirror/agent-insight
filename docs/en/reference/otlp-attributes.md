# OTLP fields and multi-turn Traces

[Documentation](../../README.md) · [简体中文](../../zh/reference/otlp-attributes.md)

[Endpoints and authorization](README.md) · [Collector development](../how-to/observability/develop-collector.md) · [Cross-session collaboration](../how-to/observability/collaboration.md)

## Map source events to Spans

The [platform parser](../../../packages/core/observation/application/trace-input.ts) consumes OTLP JSON. Names starting with `agent_insight.` are platform conventions. Preserve the framework's original execution relationships.

| Location | Field | Mapping |
| --- | --- | --- |
| Resource | `service.name`, `agent_insight.framework` | Source and framework. Put individual Agent identities on their own Spans in a shared process |
| Span | `traceId`, `spanId`, `parentSpanId` | 32, 16 and 16 hex digits respectively. Omit the parent at the root. Reuse IDs on retry and allocate a new Span ID per new call |
| Span | `name`, `startTimeUnixNano`, `endTimeUnixNano` | Actual name and nanosecond integer strings. Convert milliseconds and use execution timestamps |
| attributes | `gen_ai.agent.id`, `gen_ai.agent.name` | Stable identity and display name. Use the device directory ID for enterprise Jiuwen and keep child identities separate |
| attributes | `gen_ai.conversation.id`, `agent_insight.session_turn` | Conversation and request boundary. Use `boolValue: true` only on applicable top-level requests |
| attributes | `input`, `output` | Actual request and response. Redact sensitive content and omit credentials |
| Span | `status.code` | Report errors with `2` or `STATUS_CODE_ERROR` and retain the failing call's state |

Separate requests can share a Trace ID while retaining distinct Span IDs. A gateway request ID supports [inference correlation](../how-to/observability/inference-gateway.md). Keep the parent Span ID for the call tree and use collaboration events for delegation between independent Traces.

## Framework-specific reporting

- The trace list and experiment picker show the user's text for JiuwenSwarm main tasks. If `openjiuwen.span.input` starts with `你收到一条消息：` or `You receive a new message:`, the platform extracts the string `content` from only the outer JSON message of type `user input`. Pasted message examples remain intact. During upgrades, the standard `npm run observation:migrate` step rebuilds historical summaries from the original spans without collecting traces again.
- When a Jiuwen root span lacks a name, Insight uses `gen_ai.agent.name` from the main Agent (`main_agent`) or the top-level Team Leader (`team_leader`). A single subject and an unambiguous name are required. Members and subagents cannot supply the name. Existing root names and enterprise catalog IDs take precedence.
- JiuwenSwarm `llm.call` accepts `gen_ai.usage.prompt_tokens` and `gen_ai.usage.completion_tokens`. A leader's `team.completed` message is matched to its request through the parent chain. Missing parents and nested team completions leave the enclosing request unchanged. An explicit root status takes precedence.
- Claude Code title generation, prompt suggestions and background summaries remain in raw logs and do not count toward user model calls or tokens. When standard timing is missing, `event.timestamp` accepts ISO or Unix timestamps. Use decimal strings for nanoseconds.
- When a Codex request start is missing, the collector estimates the interval from the latest of the turn start, the previous model completion and the most recent tool completion. This estimate may include client processing time.
- The Trace token ranking prefers a positive reported total. If it is absent or zero, the ranking uses the sum of input, output and separate reasoning counts. An explicit zero is distinct from missing usage.

## Reproduce a two-request conversation

Run at the repository root without a database. The first request takes three seconds and the second takes two after a 60-second gap. Arrival order is reversed. The elapsed interval spans 65 seconds and active time is five seconds.

```sh
node --import tsx - <<'JS'
const assert = require('node:assert/strict');
const { parseOtlp } = require('./packages/core/observation/application/trace-input.ts');
const traceId = 'a'.repeat(32);
const str = (key, stringValue) => ({ key, value: { stringValue } });
function request(id, start, end, input, output) {
  return { name: 'Orders', traceId, spanId: id.repeat(16),
    startTimeUnixNano: String(BigInt(start) * 1000000000n),
    endTimeUnixNano: String(BigInt(end) * 1000000000n),
    attributes: [str('gen_ai.conversation.id', 'orders-1'), str('gen_ai.agent.name', 'Orders'),
      { key: 'agent_insight.session_turn', value: { boolValue: true } },
      str('input', input), str('output', output)] };
}
const first = request('1', 1, 4, 'Order status?', 'Ready');
const last = request('2', 64, 66, 'Order total?', '103');
const parse = spans => parseOtlp({ resourceSpans: [{ scopeSpans: [{ spans }] }] });
const all = parse([last, first]);
const root = all.find(s => !s.parentSpanId);
assert.equal(all.length, 3);
assert.equal(root.attributes.input, 'Order status?');
assert.equal(root.attributes.output, '103');
assert.equal(root.attributes['agent_insight.active_duration_ms'], '5000');
assert.equal(root.attributes['agent_insight.turn_count'], 2);
for (const row of [first, last]) {
  assert.equal(parse([row]).find(s => !s.parentSpanId).spanId, root.spanId);
  assert.equal(all.find(s => s.spanId === row.spanId).parentSpanId, root.spanId);
}
JS
```

[Session projection](../../../packages/core/observation/application/session-turns.ts) requires a marked parentless request with a conversation ID. The platform derives a stable session root from the Trace ID and keeps the request's own Span ID beneath it. Avoid additional synthetic roots or marking every user message.

- The root uses the first input, last output and last request status. For unrelated tasks in one conversation, check that the reference targets the last output.
- Active time is the union of request intervals. Overlaps count once. Adding parent and child durations double-counts nested activity. Keep model usage on the actual calls.
- This example checks parsing and identity. Test persistence across batches, restarts, reordering, duplicates, list pages and details using the [acceptance checklist](../how-to/observability/develop-collector.md).

## Logs and Metrics

Claude Code supplements use `agent_insight.claude.context`. Collaboration uses `agent_insight.collaboration.session` and `agent_insight.collaboration.event`. Native events require source-specific handling. Arbitrary logs do not produce a complete call tree. Send metric points to Metrics and preserve Trace and Span IDs in correlated exemplars. See [wire tests](../../../test/UT/core/observation/otlp-wire.test.ts) for JSON and protobuf coverage.
