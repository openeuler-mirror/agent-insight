import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createOpenClawSessionTrace } from '../../../../extensions/observation/agent-runtimes/openclaw/openclaw-session-trace';
import { createCollectorReplay, replayCollectorTrace } from '../../../support/observation-collector';

test('projects an older OpenClaw transcript with tool results, usage and linked native children', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'openclaw-session-trace-'));
  const sessionDirectory = join(directory, 'agents', 'main', 'sessions');
  const rootKey = 'agent:main:main';
  const childKey = 'agent:main:subagent:verify';
  const at = Date.parse('2026-11-30T03:46:28.000Z');
  const message = (id: string, offset: number, role: string, fields: Record<string, unknown>, recordedOffset = offset) => ({
    id, type: 'message', timestamp: new Date(at + recordedOffset).toISOString(),
    message: { role, timestamp: at + offset, ...fields },
  });
  const text = (content: string) => [{ type: 'text', text: content }];
  const usage = { input: 12, output: 6, totalTokens: 18 };
  const nativeModel = { api: 'openai-completions', provider: 'preview', model: 'fixture', stopReason: 'stop', usage };
  try {
    await mkdir(sessionDirectory, { recursive: true });
    await mkdir(join(directory, 'subagents'));
    await writeFile(join(sessionDirectory, 'sessions.json'), JSON.stringify({
      [rootKey]: { sessionId: 'owner' },
      [childKey]: { sessionId: 'child', spawnedBy: rootKey, label: 'verifier' },
    }));
    await writeFile(join(directory, 'subagents', 'runs.json'), JSON.stringify({ runs: {
      'run-child': { requesterSessionKey: rootKey, childSessionKey: childKey },
    } }));
    await writeFile(join(sessionDirectory, 'owner.jsonl'), [
      message('root-question', 0, 'user', { content: text('Check the order') }),
      message('unrelated-call', 2, 'assistant', { model: 'fixture', usage, content: [
        { type: 'toolCall', id: 'unrelated', name: 'inspect', arguments: {} },
      ] }, 4),
      message('unrelated-result', 3, 'toolResult', { toolCallId: 'unrelated', isError: false,
        details: { childSessionKey: childKey, runId: 'run-child' }, content: text('A copied run description') }),
      message('root-call', 10, 'assistant', { ...nativeModel, stopReason: 'toolUse', content: [
        { type: 'toolCall', id: 'spawn', name: 'sessions_spawn', arguments: { task: 'verify', token: 'secret' } },
        { type: 'toolCall', id: 'read-missing', name: 'read', arguments: { path: '/missing' } },
      ] }, 18),
      message('root-dispatch', 20, 'toolResult', { toolCallId: 'spawn', isError: false, content: text('accepted'),
        details: { childSessionKey: childKey, runId: 'run-child' } }),
      message('root-tool-error', 21, 'toolResult', { toolCallId: 'read-missing', isError: true, content: text('file missing') }),
      message('root-second-read-call', 80, 'assistant', { ...nativeModel, content: [
        { type: 'toolCall', id: 'read-missing', name: 'read', arguments: { path: '/other' } },
      ] }, 79),
      message('root-second-read', 81, 'toolResult', { toolCallId: 'read-missing', isError: false, content: text('found') }),
      message('root-answer', 90, 'assistant', { ...nativeModel, content: text('B-817 VERIFIED') }, 105),
    ].map(item => JSON.stringify(item)).join('\n') + '\n');
    await writeFile(join(sessionDirectory, 'child.jsonl'), [
      message('child-question', 30, 'user', { content: text('verify') }),
      message('child-call', 40, 'assistant', { ...nativeModel, stopReason: 'toolUse', content: [
        { type: 'toolCall', id: 'inspect', name: 'read', arguments: { path: 'order.txt' } },
      ] }, 45),
      message('child-read', 50, 'toolResult', { toolCallId: 'inspect', isError: false, content: text('B-817') }),
      message('child-answer', 70, 'assistant', { ...nativeModel, model: 'acp-runtime', provider: 'openclaw',
        content: text('B-817 VERIFIED') }, 74),
    ].map(item => JSON.stringify(item)).join('\n') + '\n');

    const trace = await createOpenClawSessionTrace(directory, rootKey, true);
    const { detail: { spans }, executions: [execution, childExecution] } = await replayCollectorTrace(trace.payload);
    assert.equal(execution.framework, 'openclaw');
    assert.equal(execution.output, 'B-817 VERIFIED');
    assert.equal(execution.llmCalls, 6);
    assert.equal(execution.toolCallErrorCount, 1);
    assert.equal(childExecution.agentName, 'verifier');
    assert.equal(childExecution.llmCalls, 2);
    const roots = spans.filter(s => s.attributes['gen_ai.operation.name'] === 'invoke_agent');
    const main = roots.find(s => !s.parentSpanId);
    assert.ok(main);
    const tool = spans.find(s => s.attributes['gen_ai.tool.name'] === 'sessions_spawn');
    assert.ok(tool);
    const child = roots.find(s => s.parentSpanId === tool.spanId);
    assert.ok(child);
    const childTools = spans.filter(s => s.attributes['gen_ai.tool.name'] === 'read' && s.attributes['gen_ai.tool.call.result'] === 'B-817');
    assert.equal(childTools.length, 1);
    const childLlm = spans.find(s => s.spanId === childTools[0].parentSpanId);
    assert.equal(childLlm?.parentSpanId, child.spanId);
    assert.equal(main.attributes.output, 'B-817 VERIFIED');
    assert.equal(spans.filter(s => s.attributes['gen_ai.operation.name'] === 'chat').length, 6);
    const millis = (nanos?: string) => nanos === undefined ? null : Number(BigInt(nanos) / 1_000_000n) - at;
    const modelTimes = spans.filter(s => s.attributes['gen_ai.operation.name'] === 'chat')
      .map(s => [millis(s.startTimeUnixNano), millis(s.endTimeUnixNano)])
      .sort(([left], [right]) => left! - right!);
    assert.deepEqual(modelTimes, [[2, null], [10, 18], [40, 45], [70, null], [80, null], [90, 105]]);
    assert.equal(millis(main.endTimeUnixNano), 105);
    assert.deepEqual([millis(tool.startTimeUnixNano), millis(tool.endTimeUnixNano)], [18, 20]);
    assert.deepEqual([millis(childTools[0].startTimeUnixNano), millis(childTools[0].endTimeUnixNano)], [45, 50]);
    const reusedTool = spans.filter(s => s.attributes['gen_ai.tool.call.id'] === 'read-missing');
    assert.equal(reusedTool.length, 2);
    assert.equal(reusedTool.find(s => s.attributes['gen_ai.tool.call.result'] === 'file missing')
      ?.attributes['otel.status_code'], 'ERROR');
    assert.equal(reusedTool.find(s => s.attributes['gen_ai.tool.call.result'] === 'found')
      ?.attributes['otel.status_code'], undefined);
    assert.equal(JSON.stringify(trace.payload).includes('secret'), false);
    assert.deepEqual(await createOpenClawSessionTrace(directory, rootKey, true), trace);
    await appendFile(join(sessionDirectory, 'owner.jsonl'), [
      message('follow-up', 60105, 'user', { content: text('Confirm it') }),
      message('confirmed', 60205, 'assistant', { ...nativeModel, content: text('Confirmed') }, 60255),
    ].map(item => JSON.stringify(item)).join('\n') + '\n');
    const next = await createOpenClawSessionTrace(directory, rootKey, true);
    assert.equal(next.traceId, trace.traceId);
    const replay = createCollectorReplay();
    for (const packet of [trace, next, next]) await replay.ingest('traces', packet.payload);
    const sessions = await replay.read();
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].detail.latencyMs, 255);
    assert.equal(sessions[0].executions[0].llmCalls, 7);
    assert.equal(sessions[0].executions[0].output, 'Confirmed');
    assert.equal(JSON.stringify((await createOpenClawSessionTrace(directory, rootKey)).payload).includes('B-817'), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
