import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseWorkBuddyLocalTrace } from '../../../../extensions/observation/agent-runtimes/workbuddy/local-trace';
import { createCollectorReplay, replayCollectorTrace } from '../../../support/observation-collector';

const traceId = 'trace_b77ab1ebb82c4081873a7820b01ae15a';
const startedAt = '2026-12-01T02:07:15.518Z';
const endedAt = '2026-12-01T02:07:18.968Z';
const row = (spanId: string, type: string, values = {}) => ({
  type: 'span_end', span: { traceId, spanId, name: spanId, type, startedAt, endedAt, status: 'ok', ...values },
});
const trace = { traceId, startedAt, endedAt, status: 'ok' };
const ending = { type: 'trace_end', trace, summary: { category: 'main' } };
const data = [
  { type: 'trace_start', trace: { ...trace, endedAt: null, status: 'running' } },
  { type: 'span_start', span: row('root', 'agent').span },
  row('agent-tools', 'custom', { name: 'mcp_tools' }),
  row('llm1', 'generation', {
    parentId: 'root', toolInput: '[{"role":"system","content":"truncated...', toolOutput: JSON.stringify([
      { model: 'test-model', usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 } },
    ]),
  }),
  row('read', 'function', {
    parentId: 'root', name: 'Read', toolName: 'Read', toolInput: '{"file_path":"fixture.txt","api_key":"never-upload"}',
    toolOutput: '{"content":"WB_READ_OK"}',
  }),
  row('llm2', 'generation', {
    parentId: 'root', toolOutput: JSON.stringify([{ model: 'test-model', choices: [{ message: { content: 'WB_READ_OK' } }],
      usage: { prompt_tokens: 15, completion_tokens: 4, total_tokens: 19 } }]),
  }),
  row('root', 'agent', { name: 'cli', agentName: 'cli' }),
  ending,
];
const jsonl = (events: unknown[]) => events.map(value => JSON.stringify(value)).join('\n');

test('exports the selected completed WorkBuddy JSONL task with actual tool evidence and safe token counts', async () => {
  const { payload } = parseWorkBuddyLocalTrace(jsonl(data), { sessionId: 'session-test', includeContent: true });
  const { detail: { spans }, executions: [execution] } = await replayCollectorTrace(payload);
  assert.equal(execution.framework, 'workbuddy');
  assert.equal(execution.taskId, 'session-test');
  const resumed = createCollectorReplay();
  const next = parseWorkBuddyLocalTrace(jsonl(data).replaceAll(traceId, 'trace_' + 'e'.repeat(32)),
    { sessionId: 'session-test', includeContent: true });
  for (const item of [payload, next.payload, payload]) await resumed.ingest('traces', item);
  const tasks = await resumed.read();
  assert.equal(tasks.length, 2);
  assert.ok(tasks.every(({ executions: [row] }) => row.taskId === 'session-test' && row.llmCalls === 2));
  assert.equal(execution.output, 'WB_READ_OK');
  assert.equal(execution.tokens, 36);
  assert.equal(execution.llmCalls, 2);
  assert.equal(execution.toolCallCount, 1);
  assert.equal(execution.latencyMs, 3450);
  const main = spans.find(span => !span.parentSpanId)!;
  const read = spans.find(span => span.name === 'Read')!;
  assert.equal(spans.length, 4);
  assert.equal(main.attributes['agent_insight.framework'], 'workbuddy');
  assert.equal(main.attributes['gen_ai.conversation.id'], 'session-test');
  assert.equal(main.attributes.output, 'WB_READ_OK');
  assert.equal(read.parentSpanId, main.spanId);
  assert.equal(read.attributes.output, 'WB_READ_OK');
  assert.equal(JSON.stringify(payload).includes('never-upload'), false);
  assert.equal(JSON.stringify(payload).includes('truncated...'), false);
  assert.deepEqual(spans.filter(span => span.attributes['gen_ai.operation.name'] === 'chat')
    .map(span => Number(span.attributes['gen_ai.usage.total_tokens'])), [17, 19]);

  const metadataOnly = parseWorkBuddyLocalTrace(jsonl(data));
  assert.equal(metadataOnly.traceId, spans[0].traceId);
  assert.equal(JSON.stringify(metadataOnly.payload).includes('WB_READ_OK'), false);
  assert.equal(JSON.stringify(metadataOnly.payload).includes('fixture.txt'), false);
});

test('rejects unfinished and internal title-only WorkBuddy traces', () => {
  assert.throws(() => parseWorkBuddyLocalTrace(jsonl(data.slice(0, -1))), /WORKBUDDY_TRACE_INCOMPLETE/);
  assert.throws(() => parseWorkBuddyLocalTrace(jsonl([
    row('title', 'agent', { agentName: 'terminalTitleGenerator' }), ending,
  ])), /WORKBUDDY_TRACE_NOT_USER_TASK/);
});
