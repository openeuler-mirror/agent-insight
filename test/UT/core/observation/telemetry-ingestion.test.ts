import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { createTelemetryIngestion } from '../../../../packages/core/observation/application/telemetry-ingestion';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import { createObservationTelemetryMock } from '../../../../packages/core/observation/adapters/observation-telemetry-mock';
import {
  createStoredObservationFramework, frameworkDigest,
} from '../../../../packages/core/observation/application/stored-framework-intake';
import type { FrameworkSessionState } from '../../../../packages/core/observation/interfaces/internal/framework-intake';
import type { FrameworkContextItem } from '../../../../packages/core/observation/interfaces/observation-framework-service';
import type { NormalizedTraceIntake, ObservationSpan } from '../../../../packages/core/observation/interfaces/trace-service';
import { createCollectorReplay } from '../../../support/observation-collector';
import { logTraceLatencyMs } from '../../../../packages/core/observation/application/log-trace-timing';
import { presentDeepSeekLogTrace } from '../../../../packages/core/observation/application/deepseek-log-trace';
import { serializeTraceBundle } from '../../../../packages/core/observation/application/trace-bundle';
import { parseTraceImport } from '../../../../packages/core/observation/application/trace-input';

const context = { projectId: 'project', workspaceId: 'workspace', principalId: 'collector', requestId: 'request' };
const wire = { media: 'json', compression: 'identity', maxBytes: 1024 } as const;
const bytes = (packet: unknown) => Buffer.from(JSON.stringify(packet));
const errorCode = (code: string) => (error: unknown) => error instanceof ApplicationError && error.definition.code === code;

test('native log Trace duration sums completed work by turn across out-of-order batches', async () => {
  const replay = createCollectorReplay();
  const start = 1_700_000_000_000_000_000n;
  const attributes = (fields: Record<string, string>) => Object.entries(fields).map(([key, stringValue]) => ({ key, value: { stringValue } }));
  const event = (session: string, name: string, ms: number, body?: object, fields?: Record<string, string>) => ({
    timeUnixNano: String(start + BigInt(ms) * 1_000_000n), attributes: attributes({ 'session.id': session, 'event.name': name, ...fields }),
    ...(body && { body: { stringValue: JSON.stringify(body) } }),
  });
  const source = (name: string, logRecords: unknown[]) => ({ resource: { attributes: attributes({ 'service.name': name }) },
    scopeLogs: [{ logRecords }] });
  const userMessage = { source: { kind: 'user' }, content: 'test question' };
  for (const [begin, end] of [[63_000, 65_000], [0, 3_000]]) {
    await replay.ingest('logs', { resourceLogs: [
      source('CodeAgentOC', [event('turns', 'user_prompt', begin), event('turns', 'api_request', begin + 100),
        event('turns', 'api_response', end), event('turns', 'session_metadata', end + 2_000)]),
      source('claude-code', [event('turns', 'claude_code.user_prompt', begin), event('turns', 'claude_code.api_request', end - 100),
        event('turns', 'claude_code.assistant_response', end), event('turns', 'claude_code.session_metadata', end + 2_000)]),
      source('deepseek-harness', [event('turns', 'user/message', begin, userMessage), event('turns', 'assistant/message', end - 100),
        event('turns', 'turn/end', end), event('turns', 'user/message', end + 2_000, { source: { kind: 'compact-checkpoint' } })]),
    ] });
  }
  await replay.ingest('logs', { resourceLogs: [
    source('CodeAgentOC', [event('turns', 'api_request', 48_000, undefined,
      { query_source: 'extract_memories', 'execution.agent_run_id': 'memory' }),
    event('turns', 'api_response', 50_000, undefined, { 'execution.agent_run_id': 'memory' })]),
    source('claude-code', [event('turns', 'claude_code.assistant_response', 50_000, undefined, { query_source: 'away_summary' })]),
    source('deepseek-harness', [event('turns', 'tool/result', 50_000)]),
    source('CodeAgentOC', [event('request-only', 'api_request', 0), event('request-only', 'api_response', 5_000)]),
    source('deepseek-harness', [event('still-open', 'user/message', 0, userMessage)]),
  ] });
  const harness = (name: string, at: number, seq: number, body?: object) =>
    event('harness-steps', name, at, body, { 'event.seq': String(seq) });
  const readCall = { turn: 1, step: 1, callId: 'read-1' };
  for (const logs of [
    [harness('assistant/message', 932, 17, { turn: 1, step: 1 }),
      harness('tool/result', 961, 19, { ...readCall, message: { source: { callId: 'read-1' } } }),
      harness('assistant/message', 1835, 23, { turn: 1, step: 2 }), harness('turn/end', 1848, 25, { turn: 1 }),
      harness('step/end', 63730, 33), harness('turn/end', 63737, 34)],
    [harness('turn/start', 0, 6, { turn: 1 }), harness('step/start', 48, 8, { turn: 1, step: 1 }),
      harness('user/message', 57, 10, userMessage), harness('tool/call', 940, 18, { ...readCall, name: 'read' }),
      harness('step/start', 983, 21, { turn: 1, step: 2 }), harness('turn/start', 61902, 27),
      harness('step/start', 61929, 29), harness('user/message', 61945, 30, userMessage),
      harness('assistant/message', 63723, 32)],
  ]) await replay.ingest('logs', { resourceLogs: [source('deepseek-harness', logs)] });

  const indexed = await replay.read();
  const known = indexed.filter(item => item.executions[0].taskId === 'turns');
  assert.equal(known.length, 3);
  for (const { detail, executions: [execution] } of known) {
    assert.equal(execution.latencyMs, 5_000, execution.framework);
    assert.equal(detail.latencyMs, 5_000);
    assert.ok(detail.spans.filter(span => ['session_metadata', 'user_prompt', 'turn/end'].includes(span.name))
      .every(span => span.startTimeUnixNano === span.endTimeUnixNano));
  }
  assert.equal(indexed.find(item => item.executions[0].taskId === 'request-only')?.detail.latencyMs, 5_000);
  assert.equal(indexed.find(item => item.executions[0].taskId === 'still-open')?.detail.latencyMs, null);
  const steps = indexed.find(item => item.executions[0].taskId === 'harness-steps')!;
  const { detail } = steps;
  const root = detail.spans.find(span => span.spanId === detail.rootSpanId)!;
  assert.equal(root.name, 'DeepSeek Harness');
  assert.equal(detail.latencyMs, 3583);
  const duration = (span: ObservationSpan) => Number(BigInt(span.endTimeUnixNano!) - BigInt(span.startTimeUnixNano)) / 1_000_000;
  const models = detail.spans.filter(span => span.name === 'assistant/message')
    .sort((a, b) => a.startTimeUnixNano.localeCompare(b.startTimeUnixNano));
  assert.deepEqual(models.map(duration), [884, 852, 1794]);
  assert.ok(models.every(span => span.parentSpanId === root.spanId));
  const tool = detail.spans.find(span => span.name === 'tool/call')!;
  assert.equal(tool.parentSpanId, root.spanId);
  assert.equal(duration(tool), 21);
  const result = detail.spans.find(span => span.name === 'tool/result')!;
  assert.equal(result.parentSpanId, tool.spanId);
  const page = await replay.readSpanPage(detail.traceId, 1, models[1].spanId);
  assert.equal(page.rootSpanId, root.spanId);
  assert.equal(duration(page.spans.find(span => span.spanId === models[1].spanId)!), 852);
  const unfinished = detail.spans.filter(span => span.spanId === root.spanId || span.spanId === models[0].spanId ||
    (span.name === 'user/message' && span.startTimeUnixNano < models[1].startTimeUnixNano));
  const imported = parseTraceImport(JSON.parse(Buffer.from(serializeTraceBundle(detail.traceId, unfinished)).toString()), 'harness-export');
  const importedRoot = imported.spans.find(span => span.name === 'DeepSeek Harness')!;
  const importedModel = imported.spans.find(span => span.name === 'assistant/message')!;
  const importedPage = presentDeepSeekLogTrace([importedModel], imported.spans)!;
  assert.equal(importedPage.rootSpanId, importedRoot.spanId);
  assert.equal(importedPage.added, 0);
  assert.equal(logTraceLatencyMs(imported.spans, importedRoot), 875);
});

test('OTLP facade forwards traces in their original encoding and treats empty telemetry as a successful no-op', async () => {
  const body = bytes({ resourceSpans: [] });
  const app = createTelemetryIngestion({
    async acceptOtlpExport(...args) {
      assert.deepEqual(args, [context, body, 'retry-key', wire, { observedIp: '8.8.8.8' }]);
      return undefined;
    },
  }, createObservationTelemetryMock());
  assert.equal(await app.ingestOtlp(context, { signal: 'traces', content: body, key: 'retry-key', wire, observedIp: '8.8.8.8' }), undefined);
  assert.equal((await app.ingestOtlp(context, { signal: 'logs', content: bytes({}), wire }))?.status, 'accepted');
  assert.equal((await app.ingestOtlp(context, { signal: 'metrics', content: bytes({ resourceMetrics: [{ resource: null, scopeMetrics: null }] }), wire }))?.status, 'accepted');
  await assert.rejects(app.ingestOtlp(context, { signal: 'metrics', content: bytes({ resourceMetrics: 'invalid' }), wire }),
    errorCode('OBSERVATION_TELEMETRY_INVALID'));
  await assert.rejects(app.ingestOtlp(context, {
    signal: 'logs', content: gzipSync(bytes({ ignored: 'x'.repeat(1200) })), wire: { ...wire, compression: 'gzip' },
  }), errorCode('OBSERVATION_TELEMETRY_TOO_LARGE'));
});

test('the archive receives OTLP resource and scope without copying them into every record', async () => {
  const archive = createObservationTelemetryMock();
  const resource = { attributes: [{ key: 'service.name', value: { stringValue: 'agent' } }] };
  const scope = { name: 'agent-tracer', version: '1.2' };
  const envelope = { resourceLogs: [{ resource, schemaUrl: 'resource-v1',
    scopeLogs: [{ scope, schemaUrl: 'scope-v1', logRecords: [{ body: { stringValue: 'message' } }, {}] }] }] };
  const app = createTelemetryIngestion({ async acceptOtlpExport() { return undefined; } }, {
    ...archive,
    recordLogs(ctx, records, input) {
      assert.deepEqual(input, envelope);
      assert.equal(records.length, 2);
      assert.equal(records[0].framework, 'agent');
      assert.equal(Object.hasOwn(records[0], 'resource'), false);
      return archive.recordLogs(ctx, records, input);
    },
  });
  assert.equal((await app.ingestOtlp(context, { signal: 'logs', content: bytes(envelope), wire }))?.status, 'accepted');
});

test('recognized framework logs produce replay-safe Trace spans within the authenticated project', async () => {
  const attributes = (values: Record<string, string>) => Object.entries(values).map(([key, stringValue]) => ({ key, value: { stringValue } }));
  const event = (name: string, at: string, fields: Record<string, string> = {}, source?: unknown) => ({
    timeUnixNano: at, attributes: attributes({ 'session.id': 'same-session', 'event.name': name, ...fields }),
    body: { stringValue: source ? JSON.stringify(source) : name },
  });
  const resource = (name: string, logRecords: unknown[]) => ({
    resource: { attributes: attributes({ 'service.name': name }) }, scopeLogs: [{ logRecords }],
  });
  const aliases = createCollectorReplay();
  const timestampOnly = (name: string, timestamp: string, fields: Record<string, string>) =>
    ({ attributes: event(name, '', { 'event.timestamp': timestamp, ...fields }).attributes });
  await aliases.ingest('logs', { resourceLogs: [resource('claude-code', [
    timestampOnly('claude_code.user_prompt', '1700000000000000000', { prompt: 'Order' }),
    timestampOnly('claude_code.api_request', '1700000000200000000', { model: 'claude', duration_ms: '100',
      'gen_ai.usage.input_tokens': 'n/a', 'gen_ai.usage.prompt_tokens': '42',
      'gen_ai.usage.output_tokens': 'NaN', 'gen_ai.usage.completion_tokens': '7' }),
    timestampOnly('claude_code.api_request', '18446744073709551616', { model: 'outside-range', input_tokens: '100' }),
    ...['generate_session_title', 'prompt_suggestion', 'prompt_suggestion_generate', 'away_summary', 'agent_summary']
      .map(query_source => event('claude_code.api_request', '1700000000400000000',
        { query_source, model: 'internal', input_tokens: '100', output_tokens: '50' })),
  ])] });
  const [converted] = await aliases.read();
  assert.equal(converted.executions[0].modelCalls?.length, 1);
  assert.equal(converted.executions[0].tokens, 49);
  assert.equal(converted.detail.latencyMs, 200);
  const claudeModel = event('claude_code.api_request', '1700000000000000010', { model: 'claude-test', input_tokens: '9', output_tokens: '2' });
  const input = { resourceLogs: [
    resource('claude-code', [event('claude_code.user_prompt', '1700000000000000000', { prompt: 'Check the order' }),
      claudeModel, claudeModel, event('claude_code.tool_result', '1700000000000000020', { tool_name: 'lookup_order', success: 'false' }),
      event('claude_code.assistant_response', '1700000000000000030', { response: 'Dispatched' })]),
    resource('CodeAgentOC', [event('api_request', '1700000000000000040'), event('api_response', '1700000000000000050',
      { model: 'codeagent-test', input_token_count: '8', output_token_count: '3', response_text: 'Done' })]),
    resource('deepseek-harness', [event('assistant/message', '1700000000000000060', { 'event.type': 'assistant/message' }, {
      message: { source: { model: 'deepseek-test' }, content: [{ type: 'reasoning', text: 'internal' }, { type: 'text', text: 'Finished' }] },
      usage: { inputTokens: 7, outputTokens: 1 },
    })]),
    resource('unrelated-service', [event('api_request', '1700000000000000070', { model: 'unrelated' })]),
  ] };
  const published: { context: typeof context; spans: readonly import('../../../../packages/core/observation/interfaces/trace-service').ObservationSpan[]; namespace?: string }[] = [];
  const app = createTelemetryIngestion({ async acceptOtlpExport() { return undefined; } }, createObservationTelemetryMock(), {
    async acceptSpans(who, spans, namespace) {
      published.push({ context: who, spans, namespace });
      return { receiptId: 'receipt', state: 'accepted', sha256: 'fixture' };
    },
  });
  const body = bytes(input);
  const send = (who: typeof context) => app.ingestOtlp(who, { signal: 'logs', content: body, wire, captureUsername: 'signed-reporter' });
  const summary = await send(context);
  assert.equal(summary && 'received' in summary ? summary.received : undefined, 9);
  await send(context);
  await send({ ...context, principalId: 'another' });
  assert.deepEqual(published[0], published[1]);
  const { spans, namespace } = published[0];
  assert.equal(namespace, 'framework-logs');
  assert.equal(spans.length, 7);
  assert(spans.every(span => span.attributes.traceUser === 'signed-reporter'));
  assert.equal(new Set(spans.map(span => span.traceId)).size, 3);
  assert(spans.every(span => !published[2].spans.some(other => other.traceId === span.traceId)));
  const under = (framework: string) => spans.filter(span => span.attributes['agent_insight.framework'] === framework);
  assert.equal(under('claudecode')[0].attributes.input, 'Check the order');
  assert.equal(under('claudecode')[2].attributes['otel.status_code'], 'ERROR');
  assert.equal(under('claudecode')[3].attributes['agent_insight.framework.output'], 'Dispatched');
  assert.equal(under('codeagent').filter(span => span.attributes['gen_ai.operation.name'] === 'chat').length, 1);
  assert.equal(under('deepseek-harness')[0].attributes['gen_ai.usage.input_tokens'], 7);
  assert.equal(under('deepseek-harness')[0].attributes['agent_insight.framework.output'], 'Finished');
  const replay = createCollectorReplay();
  await replay.ingest('logs', body, wire);
  const traces = await replay.read();
  assert.equal(traces.length, 3);
  const executions = new Map(traces.map(({ executions: [main] }) => [main.framework, main]));
  for (const [framework, tokens, output] of [
    ['claudecode', 11, 'Dispatched'], ['codeagent', 11, 'Done'], ['deepseek-harness', 8, 'Finished'],
  ] as const) {
    const execution = executions.get(framework);
    assert.ok(execution, framework);
    assert.equal(execution.llmCalls, 1);
    assert.equal(execution.tokens, tokens);
    assert.equal(execution.output, output);
  }
  assert.equal(executions.get('claudecode')?.toolCallErrorCount, 1);
});

function claudeContextFixture(options: {
  readonly contextLimit?: number;
  readonly beforePublishContext?: (spans: readonly ObservationSpan[]) => Promise<void>;
  readonly beforeSaveState?: (state: FrameworkSessionState) => void;
} = {}) {
  const states = new Map<string, FrameworkSessionState>();
  const stored = new Map<string, Map<string, FrameworkContextItem>>();
  const indexed = new Map<string, ObservationSpan>();
  const contextPublications: Array<readonly ObservationSpan[]> = [];
  const keyOf = (who: typeof context, key: string) => [who.projectId, who.workspaceId, who.principalId, key].join(':');
  const observation: NormalizedTraceIntake = {
    async acceptSpans(_who, spans) {
      const supplements = spans.filter(span => span.attributes['agent_insight.framework.context_kind']);
      if (supplements.length) {
        contextPublications.push(supplements);
        await options.beforePublishContext?.(supplements);
      }
      for (const span of spans) indexed.set(span.traceId + ':' + span.spanId, span);
      return { receiptId: 'receipt', state: 'accepted', sha256: 'fixture' };
    },
  };
  const framework = createStoredObservationFramework({
    async register(who, id, transition) {
      const key = keyOf(who, id);
      const state = transition(states.get(key));
      options.beforeSaveState?.(state);
      states.set(key, state);
      return state;
    },
    async read(who, id) { return states.get(keyOf(who, id)); },
    async recordSupplements(who, id, items) {
      const key = keyOf(who, id);
      const known = stored.get(key) ?? new Map();
      const prior = known.size;
      const seen = new Set(known.keys());
      let truncated = 0;
      for (const item of items) {
        const digest = frameworkDigest(item);
        if (seen.has(digest)) continue;
        seen.add(digest);
        if (known.size >= (options.contextLimit ?? Infinity)) truncated++;
        else known.set(digest, item);
      }
      stored.set(key, known);
      return { state: states.get(key), stored: known.size - prior, truncated };
    },
    async supplements(who, id) { return [...(stored.get(keyOf(who, id))?.values() ?? [])]; },
  }, observation, () => 1000);
  const attributes = (values: Record<string, string>) => Object.entries(values).map(([key, stringValue]) => ({ key, value: { stringValue } }));
  const native = (id: string) => ({
    timeUnixNano: '1700000000000000000', attributes: attributes({ 'session.id': id, 'event.name': 'claude_code.user_prompt', prompt: 'Read the order' }),
  });
  const supplement = (id: string, text: string | readonly string[], attrSession = id) => ({
    eventName: 'agent_insight.claude.context', attributes: attributes({ 'session.id': attrSession }), body: { kvlistValue: { values: [
      { key: 'sessionId', value: { stringValue: id } },
      { key: 'items', value: { arrayValue: { values: (typeof text === 'string' ? [text] : text)
        .map(item => ({ kvlistValue: { values: attributes({ kind: 'system_prompt', text: item }) } })) } } },
    ] } },
  });
  const app = createTelemetryIngestion({ async acceptOtlpExport() { return undefined; } },
    createObservationTelemetryMock(), observation, { framework });
  const send = (record: unknown, who = context, service = 'claude-code') => app.ingestOtlp(who, {
    signal: 'logs', content: bytes({ resourceLogs: [{
      resource: { attributes: attributes({ 'service.name': service }) }, scopeLogs: [{ logRecords: [record] }],
    }] }), wire: { ...wire, maxBytes: 16_384 },
  });
  return { framework, states, stored, indexed, contextPublications, native, supplement, send };
}

test('Claude OTLP context attaches once to existing native Logs and snapshots in either arrival order', async () => {
  const { framework, stored, indexed, native, supplement, send } = claudeContextFixture();
  const before = supplement('before', 'A single prompt');
  assert.equal((await send(before) as { observationEventsAccepted?: boolean }).observationEventsAccepted, true);
  assert.equal(indexed.size, 0);
  await send(native('before'));
  await send(before);
  await send(native('after'));
  await send(supplement('after', 'A late prompt'));
  await framework.uploadInteractions(context, { taskId: 'legacy', framework: 'claude-code', completed: true, interactions: [] });
  await send(supplement('legacy', 'A snapshot prompt'));
  await send(supplement('after', 'A private prompt'), { ...context, principalId: 'another' });

  for (const [id, text] of [['before', 'A single prompt'], ['after', 'A late prompt'], ['legacy', 'A snapshot prompt']]) {
    const root = [...indexed.values()].find(span => span.attributes['task.id'] === id && !span.parentSpanId);
    assert.ok(root);
    const contextSpans = [...indexed.values()].filter(span => span.traceId === root.traceId && span.name === 'system_prompt');
    assert.equal(contextSpans.length, 1);
    assert.equal(contextSpans[0].parentSpanId, root.spanId);
    assert.deepEqual(contextSpans[0].attributes.context, { kind: 'system_prompt', text });
  }
  assert.equal(stored.size, 4);
  assert.equal([...indexed.values()].some(span => JSON.stringify(span.attributes.context)?.includes('A private prompt')), false);
  await assert.rejects(send(supplement('before', 'x', 'another-session')), errorCode('OBSERVATION_TELEMETRY_INVALID'));
  await assert.rejects(send(supplement('before', 'x'), context, 'unknown-service'), errorCode('OBSERVATION_TELEMETRY_INVALID'));
});

test('Claude OTLP rejects truncated context while accepted context remains replay-safe and legacy counts remain available', async () => {
  const { framework, stored, send, supplement } = claudeContextFixture({ contextLimit: 1 });
  await assert.rejects(send(supplement('quota', ['accepted', 'overflow'])),
    error => errorCode('OBSERVATION_CLAUDE_CONTEXT_LIMIT')(error) &&
      error instanceof ApplicationError && error.definition.category === 'payload-too-large');
  const retry = await send(supplement('quota', 'accepted'));
  assert.equal(retry && 'observationEventsAccepted' in retry && retry.observationEventsAccepted, true);
  assert.equal([...stored.values()][0].size, 1);
  assert.deepEqual(await framework.supplementClaudeContext(context, 'quota',
    [{ kind: 'system_prompt', value: { kind: 'system_prompt', text: 'overflow' } }]),
  { status: 'accepted', received: 1, stored: 0, truncated: 1, sessionId: 'quota' });
});

test('the first Claude native Logs binding retries a failed replay and subsequent native Logs do not republish history', async () => {
  const { states, indexed, contextPublications, native, send, supplement } = claudeContextFixture({
    async beforePublishContext() {
      if (contextPublications.length === 1) throw new Error('Trace persistence temporarily unavailable');
    },
  });
  await send(supplement('retry', 'saved before the binding'));
  await assert.rejects(send(native('retry')), /Trace persistence temporarily unavailable/);
  assert.equal([...indexed.values()].filter(span => span.name === 'system_prompt').length, 0);
  assert.equal(states.size, 1);
  assert.equal([...states.values()][0].logAnchor?.initialReplayComplete, undefined);
  await send(native('retry'));
  assert.equal([...states.values()][0].logAnchor?.initialReplayComplete, true);
  assert.equal([...indexed.values()].filter(span => span.name === 'system_prompt').length, 1);
  assert.equal(contextPublications.length, 2);
  await send(native('retry'));
  assert.equal(contextPublications.length, 2);
});

test('Claude context can replay idempotently after publishing succeeds but the completion marker fails', async () => {
  let markerAttempts = 0;
  const { states, indexed, contextPublications, native, send, supplement } = claudeContextFixture({
    beforeSaveState(state) {
      if (state.logAnchor?.initialReplayComplete && ++markerAttempts === 1) throw new Error('State write interrupted');
    },
  });
  await send(supplement('interrupted', 'persisted before the binding'));
  await assert.rejects(send(native('interrupted')), /State write interrupted/);
  assert.equal([...states.values()][0].logAnchor?.initialReplayComplete, undefined);
  assert.equal([...indexed.values()].filter(span => span.name === 'system_prompt').length, 1);

  await send(native('interrupted'));
  await send(native('interrupted'));
  assert.equal(markerAttempts, 2);
  assert.equal(contextPublications.length, 2);
  assert.deepEqual(contextPublications[0], contextPublications[1]);
  assert.equal([...indexed.values()].filter(span => span.name === 'system_prompt').length, 1);
});

test('Claude context arriving during initial native replay is published and later Logs skip the completed replay', async () => {
  let startInitialReplay!: () => void;
  let finishInitialReplay!: () => void;
  const started = new Promise<void>(resolve => { startInitialReplay = resolve; });
  const finish = new Promise<void>(resolve => { finishInitialReplay = resolve; });
  const { indexed, contextPublications, native, send, supplement } = claudeContextFixture({
    async beforePublishContext() {
      if (contextPublications.length === 1) {
        startInitialReplay();
        await finish;
      }
    },
  });
  await send(supplement('concurrent', 'before binding'));
  const binding = send(native('concurrent'));
  await started;
  try {
    await send(supplement('concurrent', 'during replay'));
  } finally {
    finishInitialReplay();
  }
  await binding;
  const contextSpans = [...indexed.values()].filter(span => span.name === 'system_prompt');
  assert.equal(contextSpans.length, 2);
  assert(contextSpans.some(span => JSON.stringify(span.attributes.context).includes('during replay')));
  const published = contextPublications.length;
  await send(native('concurrent'));
  assert.equal(contextPublications.length, published);
});
