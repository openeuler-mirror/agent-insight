import assert from 'node:assert/strict';
import test from 'node:test';
import { createReasoningObserver, createThinkingLoopDetector } from '../../../../apps/client/src/capabilities/ras/opencode-thinking-loop.mjs';

const settings = {
  enabled: true,
  detectors: { llm_thinking_loop: {
    enabled: true, detection_start_chars: 200, window_max_chars: 400,
    loop_repeat_threshold: 3, similar_clause_sim_threshold: .95,
  } },
};
const clauses = [
  'First, I should verify the complete order history before deciding how to classify this request.',
  'First I should verify the complete order history before deciding how to classify this request now.',
  'First, I should verify the complete order history before deciding how to classify this new request.',
];

test('detects near-duplicate completed reasoning clauses across streaming chunks', () => {
  const scan = createThinkingLoopDetector(settings);
  assert.equal(scan(clauses[0]), undefined);
  assert.equal(scan(' ' + clauses[1] + ' ' + clauses[2].slice(0, 20)), undefined);
  assert.deepEqual(scan(clauses[2].slice(20)), { kind: 'llm_thinking_loop', count: 3 });
});

test('leaves disabled detection, distinct clauses and separate reasoning streams alone', () => {
  const disabled = createThinkingLoopDetector({ ...settings, enabled: false });
  assert.equal(disabled(clauses.join(' ')), undefined);
  const scan = createThinkingLoopDetector(settings);
  assert.equal(scan('Review the order history for the original purchase details. Verify whether the ticket gives a valid customer reference. The warehouse only publishes the manifest once a shipment is confirmed. Repeat the procedure three days after the account is credited.'), undefined);
  for (const clause of clauses) assert.equal(createThinkingLoopDetector(settings)(clause), undefined);
});

function reasoning(delta: string, assistantMessageID = 'assistant-1', ordinal = 0) {
  return { type: 'session.reasoning.delta', data: { assistantMessageID, ordinal, delta } };
}

test('model boundaries discard partial evidence even when a retry reuses message and ordinal', () => {
  for (const type of ['session.step.started', 'session.step.ended', 'session.step.failed', 'session.tool.called']) {
    const observe = createReasoningObserver(settings);
    assert.equal(observe(reasoning(clauses[0] + clauses[1])), undefined);
    observe({ type, data: {} });
    assert.equal(observe(reasoning(clauses[2])), undefined, type);
    assert.deepEqual(observe(reasoning(clauses[0] + clauses[1])), { kind: 'llm_thinking_loop', count: 3 });
  }
});

test('only deltas from the same message and reasoning segment contribute to a match', () => {
  const observe = createReasoningObserver(settings);
  assert.equal(observe(reasoning(clauses[0] + clauses[1])), undefined);
  assert.equal(observe(reasoning(clauses[2], 'assistant-2')), undefined);
  assert.equal(observe(reasoning(clauses[2], 'assistant-1', 1)), undefined);
  const output = (delta: string) => ({ ...reasoning(delta), type: 'session.text.delta' });
  assert.equal(observe(output(clauses[0] + clauses[1])), undefined);
  assert.equal(observe(reasoning(clauses[2])), undefined);
  assert.deepEqual(observe(output(clauses[2])), { kind: 'llm_thinking_loop', count: 3 });
  observe({ type: 'session.tool.called', data: {} });
  assert.equal(observe(output(clauses[2])), undefined);
  assert.equal(observe(reasoning(clauses[0] + clauses[1])), undefined);
  assert.deepEqual(observe(reasoning(clauses[2])), { kind: 'llm_thinking_loop', count: 3 });
});

import { createTerminalThinking } from '../../../../apps/client/src/capabilities/ras/terminal-thinking';
import { setImmediate as tick } from 'node:timers/promises';

test('terminal L3 deduplicates snapshots, expires late verdicts and excludes tool boundaries', async () => {
  const prompts: string[] = [], phases: string[] = [];
  const observer = createTerminalThinking({ enabled: true, detectors: { llm_thinking_loop: {
    ...settings.detectors.llm_thinking_loop, semantic_eval_chars: 100, semantic_content_enabled: true,
  } } }, {
    async judge(text) { prompts.push(text); return '{"primary_fault":"semantic_deadlock"}'; },
    record(_, phase) { phases.push(phase); }, async recover() { phases.push('recover'); },
  });
  const chunk = { channel: 'llm_reasoning' as const, session: 's', message: 'a', part: '1', text: '甲'.repeat(150) };
  observer.push(chunk);
  observer.push({ ...chunk, snapshot: true });
  observer.reset('s');
  observer.push({ ...chunk, text: '乙'.repeat(150) });
  assert.equal(prompts.length, 0);
  observer.push({ ...chunk, text: '乙'.repeat(50) });
  observer.reset('s');
  await tick();
  assert.ok(!prompts[0].includes('甲'));
  assert.deepEqual(phases, ['judge_started', 'judge_expired']);
  observer.push({ ...chunk, text: '丙'.repeat(200) });
  await tick();
  assert.deepEqual(phases.slice(-2), ['anomaly', 'recover']);
  observer.close();
});

import { openCodeTerminal } from '../../../../extensions/observation/agent-runtimes/opencode/terminal';

test('OpenCode adapter ignores unbound deltas and waits for matching interruption', async () => {
  const texts: string[] = [];
  const sink = { push: (chunk: {text: string}) => texts.push(chunk.text), reset() {} };
  const v1 = openCodeTerminal({ client: { session: {} } }, false, sink);
  const properties = { sessionID: 's', messageID: 'm', partID: 'p', delta: 'thought', field: 'text' };
  const delta = { type: 'message.part.delta', properties };
  v1.event(delta);
  v1.event({ type: 'message.part.updated', properties: { part: { ...properties, type: 'step-start' } } });
  v1.event({ type: 'message.part.updated', properties: { part: { ...properties, type: 'reasoning', id: 'p' } } });
  v1.event(delta);
  v1.event({ type: 'message.part.updated', properties: { part: { ...properties, type: 'tool' } } });
  v1.event(delta);
  assert.deepEqual(texts, ['thought']);
  const v2 = openCodeTerminal({ location: {}, session: { interrupt: async () => ({ interrupted: true }) } }, true, sink);
  const stopped = v2.stop('s');
  v2.event({ type: 'session.execution.interrupted', data: { sessionID: 's' } });
  assert.equal(await stopped, true);
});

test('v1 abort notification precedes idle, only the matching idle permits steering', async () => {
  const adapter = openCodeTerminal({ client: { session: { abort: async () => ({ data: true }) } } }, false,
    { reset() {}, push() {} });
  const result = adapter.stop('ses_a');
  adapter.event({ type: 'session.error', properties: { sessionID: 'ses_a', error: { name: 'MessageAbortedError' } } });
  adapter.event({ type: 'session.idle', properties: { sessionID: 'ses_b' } });
  await tick();
  adapter.event({ type: 'session.idle', properties: { sessionID: 'ses_a' } });
  assert.equal(await result, true);
});

import { createRecovery } from '../../../../apps/client/src/capabilities/ras/terminal-thinking';

test('recovery only sends one follow-up after confirmed interruption', async () => {
  const phases: string[] = [];
  const recovery = createRecovery({ notify: async () => true, stop: async id => id === 's', steer: async () => true });
  const finding = { channel: 'llm_reasoning' as const, session: 's', message: 'm', part: '1', level: 'L3' as const, fault: 'semantic_deadlock', start: 0, end: 1200 };
  for (const session of ['s', 's', 'other']) {
    await recovery({ ...finding, session }, () => true, (_, phase) => phases.push(phase), true);
  }
  assert.deepEqual(phases, ['notified', 'interrupted', 'recovery_sent', 'notified', 'action_failed']);
});

test('one attempt keeps independent semantic counters and judge inputs even with the same part ID', async () => {
  const inputs: string[] = [], verdicts: string[] = [];
  const detector = createTerminalThinking({ enabled: true, detectors: { llm_thinking_loop: {
    ...settings.detectors.llm_thinking_loop, semantic_eval_chars: 100, semantic_content_enabled: true,
  } } }, {
    async judge(prompt) { inputs.push(JSON.parse(prompt.split('\n').at(-1)!)); return '{"primary_fault":"normal"}'; },
    record(data, phase) { if (phase === 'judge_normal') verdicts.push(data.channel); }, async recover() { assert.fail(); },
  });
  const base = { session: 's', message: 'm', part: '0' };
  const reasoning = (size: number) => detector.push({ ...base, channel: 'llm_reasoning', text: '甲'.repeat(size) });
  const answer = (size: number) => detector.push({ ...base, channel: 'llm_output', text: '乙'.repeat(size) });
  reasoning(120); answer(120);
  assert.deepEqual(inputs, []);
  reasoning(80); answer(80);
  await tick();
  assert.deepEqual(inputs, ['甲'.repeat(200), '乙'.repeat(200)]);
  assert.deepEqual(verdicts, ['llm_reasoning', 'llm_output']);
  reasoning(60); answer(60); detector.reset('s'); answer(190); reasoning(190);
  await tick();
  assert.equal(inputs.length, 2);
  detector.close();
});

test('v1 and v2 only accept actual assistant output for the active step', () => {
  const chunks: string[] = [];
  const sink = { reset() {}, push(c: { channel: string; text: string }) { chunks.push(c.channel + ':' + c.text); } };
  const v1 = openCodeTerminal({ client: { session: {} } }, false, sink);
  const part = (type: string, messageID: string, extra = {}) => v1.event({ type: 'message.part.updated',
    properties: { part: { sessionID: 's', messageID, id: 'p', type, ...extra } } });
  part('text', 'u', { text: 'user' });
  part('step-start', 'm');
  part('text', 'u', { text: 'prompt' });
  part('text', 'm', { text: 'synthetic', synthetic: true });
  part('text', 'm', { text: 'answer' });
  part('step-finish', 'm');
  part('text', 'm', { text: 'stale' });
  const v2 = openCodeTerminal({ session: {}, location: {} }, true, sink);
  const data = { sessionID: 's', assistantMessageID: 'm', ordinal: 0, delta: 'delta' };
  for (const type of ['session.step.started', 'session.reasoning.delta', 'session.text.delta',
    'session.tool.called', 'session.text.delta']) v2.event({ type, data });
  assert.deepEqual(chunks, ['llm_output:answer', 'llm_reasoning:delta', 'llm_output:delta']);
});
