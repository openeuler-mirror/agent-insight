import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { createTelemetryIngestion } from '../../../../packages/core/observation/application/telemetry-ingestion';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import { createObservationTelemetryMock } from '../../../../packages/core/observation/adapters/observation-telemetry-mock';

const context = { projectId: 'project', workspaceId: 'workspace', principalId: 'collector', requestId: 'request' };
const wire = { media: 'json', compression: 'identity', maxBytes: 1024 } as const;
const bytes = (packet: unknown) => Buffer.from(JSON.stringify(packet));
const errorCode = (code: string) => (error: unknown) => error instanceof ApplicationError && error.definition.code === code;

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
});
