import assert from 'node:assert/strict';
import test from 'node:test';
import { createReasoningObserver, createThinkingLoopDetector } from '../../../../apps/client/src/capabilities/ras/opencode-thinking-loop.mjs';

const settings = {
  enabled: true,
  detectors: { llm_thinking_loop: {
    enabled: true, detection_start_chars: 200, window_max_chars: 292,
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
  assert.deepEqual(scan(clauses[2].slice(20)), { kind: 'llm_thinking_loop', level: 'L2', mode: 'similar_clauses', count: 3, threshold: 3, end: 294, start: 2 });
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
    assert.deepEqual(observe(reasoning(clauses[0] + clauses[1])), { kind: 'llm_thinking_loop', level: 'L2', mode: 'similar_clauses', count: 3, threshold: 3, end: 292, start: 0 });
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
  assert.deepEqual(observe(output(clauses[2])), { kind: 'llm_thinking_loop', level: 'L2', mode: 'similar_clauses', count: 3, threshold: 3, end: 292, start: 0 });
  observe({ type: 'session.tool.called', data: {} });
  assert.equal(observe(output(clauses[2])), undefined);
  assert.equal(observe(reasoning(clauses[0] + clauses[1])), undefined);
  assert.deepEqual(observe(reasoning(clauses[2])), { kind: 'llm_thinking_loop', level: 'L2', mode: 'similar_clauses', count: 3, threshold: 3, end: 292, start: 0 });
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

test('a newer OpenCode call revokes pending steering even after the interruption event', async () => {
  for (const native of [true, false]) {
    for (const order of ['before', 'after', 'during-refresh', 'other-session', 'no-restart']) {
      const phases: string[] = [];
      const prompts: string[] = [];
      let finish!: () => void;
      const interrupt = () => new Promise(resolve => {
        finish = () => resolve(native ? { interrupted: true } : { data: true });
      });
      const adapter = openCodeTerminal(native ? { location: {}, session: {
        interrupt, prompt: async ({ sessionID }: any) => { prompts.push(sessionID); return { id: 'sent' }; },
      } } : { client: { session: {
        abort: interrupt, promptAsync: async ({ path }: any) => { prompts.push(path.id); return { response: { ok: true } }; },
      } } }, native, { reset() {}, push() {} });
      const start = (sessionID: string, message: string) => native
        ? { type: 'session.step.started', data: { sessionID, assistantMessageID: message } }
        : { type: 'message.part.updated', properties: { part: { sessionID, messageID: message, type: 'step-start' } } };
      adapter.event(start('s', 'm1'));
      const done = createRecovery(adapter)({ session: 's', message: 'm1', part: 'p', channel: 'llm_output',
        start: 0, end: 120, level: 'L1', fault: 'text_repetition' }, () => true, (_, phase) => phases.push(phase), false);
      if (order === 'before') adapter.event(start('s', 'm2'));
      adapter.event(native ? { type: 'session.execution.interrupted', data: { sessionID: 's' } }
        : { type: 'session.idle', properties: { sessionID: 's' } });
      if (order === 'after') adapter.event(start('s', 'm2'));
      if (order === 'other-session') adapter.event(start('other', 'm2'));
      let resume!: () => void;
      const refreshing = order === 'during-refresh'
        ? adapter.event(start('s', 'm2'), () => new Promise<void>(resolve => { resume = resolve; })) : undefined;
      finish();
      await done;
      resume?.();
      await refreshing;
      const allowed = order === 'other-session' || order === 'no-restart';
      assert.deepEqual(prompts, allowed ? ['s'] : [], String(native) + '/' + order);
      assert.equal(phases.includes('recovery_sent'), allowed);
      if (allowed) assert.deepEqual(phases, ['interrupted', 'recovery_sent']);
    }
  }
});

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
  const sink = { reset() {}, push(c: { channel: string; text: string; part: string }) { chunks.push(c.channel + ':' + c.text + ':' + c.part); } };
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
  assert.deepEqual(chunks, ['llm_output:answer:p', 'llm_reasoning:delta:m:reasoning:0', 'llm_output:delta:m:text:0']);
});

const localConfig = { enabled: true, detectors: { llm_thinking_loop: {
  enabled: true, detection_start_chars: 1000, window_max_chars: 500, loop_repeat_threshold: 5,
  similar_clause_sim_threshold: .95, semantic_content_enabled: true, semantic_eval_chars: 500,
} } };

test('L1 finds a short primitive period without delimiters and counts Unicode code points', () => {
  const scan = createThinkingLoopDetector(localConfig);
  assert.equal(scan('😀'.repeat(500) + '让我协助'.repeat(124)), undefined);
  assert.deepEqual(scan('让我协助'), { kind: 'llm_thinking_loop', level: 'L1', mode: 'suffix_cycle',
    period: 12, count: 5, threshold: 5, start: 500, end: 1000 });
  for (const text of ['甲乙'.repeat(500), '   '.repeat(350)]) {
    assert.equal(createThinkingLoopDetector(localConfig)(text), undefined);
  }
});

test('L2 keeps identifiers, strips bare counts and code fences, and separates unrelated clusters', () => {
  const check = (text: string) => createThinkingLoopDetector(localConfig)('甲'.repeat(999) + '\n' + text);
  const steps = Array.from({ length: 5 }, (_, i) => '第' + i + '步：检查配置是否正确').join('。');
  assert.equal(check(steps)?.mode, 'similar_clauses');
  assert.equal(check('\x60\x60\x60js\n' + steps + '\n\x60\x60\x60'), undefined);
  assert.equal(check(Array.from({ length: 5 }, (_, i) => 'xxx_' + i + '.pdf (约1000字)').join('\n')), undefined);
  assert.equal(check('检查配置是否正确。'.repeat(3) + '下载客户订单明细。'.repeat(2)), undefined);
});

test('local matches preempt judging and never combine channels or model attempts', async () => {
  const events: string[] = [];
  const detector = createTerminalThinking(localConfig, {
    async judge() { assert.fail('no judge for a synchronous hit'); },
    record(data, phase) { events.push([phase, data.level, data.channel].join('/')); },
    async recover() {},
  });
  for (const channel of ['llm_reasoning', 'llm_output'] as const) {
    const chunk = { session: channel, channel, message: 'a', part: 'p', text: '让我协助'.repeat(125) };
    detector.push(chunk);
    detector.push({ ...chunk, message: 'b' });
    detector.push({ ...chunk, message: 'b', channel: channel === 'llm_output' ? 'llm_reasoning' : 'llm_output' });
    detector.push({ ...chunk, message: 'b' });
  }
  await tick();
  assert.deepEqual(events, ['anomaly/L1/llm_reasoning', 'anomaly/L1/llm_output']);
  detector.close();
});

test('later L2 cancels the outstanding L3 verdict for the same attempt', async () => {
  const levels: string[] = [];
  const detector = createTerminalThinking(localConfig, {
    async judge() { await tick(); return '{"primary_fault":"text_degradation"}'; },
    record(data, phase) { levels.push(phase + '/' + data.level); },
    async recover() {},
  });
  const base = { channel: 'llm_output' as const, session: 's', message: 'a', part: 'p' };
  detector.push({ ...base, text: '甲'.repeat(1000) });
  const repeated = Array.from({ length: 5 }, (_, i) => '第' + i + '步：检查配置是否正确').join('。');
  detector.push({ ...base, text: ('\n' + repeated).padStart(500, '乙') });
  await tick();
  assert.deepEqual(levels, ['judge_started/L3', 'anomaly/L2', 'judge_expired/L3']);
  detector.close();
});

test('loss of policy authorization while waiting for idle prevents stale steering', async () => {
  const phases: string[] = [];
  let valid = true;
  const recover = createRecovery({ notify: async () => true, stop: async () => { valid = false; return true; },
    steer: async () => assert.fail('no steering after config revocation') });
  await recover({ session: 's', message: 'm', part: 'p', channel: 'llm_output', start: 0, end: 500,
    level: 'L1', fault: 'text_repetition' }, () => true, (_, phase) => phases.push(phase), false, () => valid);
  assert.deepEqual(phases, ['interrupted', 'recovery_failed']);
});

import { internalJudges } from '../../../../extensions/observation/agent-runtimes/opencode/terminal';

test('judge isolation covers early creation, nested v1 parts and v2 context without trusting a static title', async () => {
  for (const native of [false, true]) {
    const judges = internalJudges();
    const id = await judges.create(async title => {
      const created = native ? { data: { sessionID: 'internal', title } } : { properties: { info: { id: 'internal', title } } };
      assert.ok(judges.excludes({ type: 'session.created', ...created }));
      return { id: 'internal' };
    });
    assert.ok(judges.excludes({ properties: { part: { sessionID: id } } }));
    assert.ok(judges.excludes({ properties: { info: { sessionID: id } } }));
    assert.ok(judges.excludes({ sessionID: id }));
    assert.ok(judges.excludes({ data: { sessionID: id } }));
    assert.equal(judges.excludes({ type: 'session.created', data: { sessionID: 'main', title: 'insight-ras-judge' } }), false);
  }
});

test('legacy local gate requires both start and a full window, with no punctuation for L1', () => {
  const scan = createThinkingLoopDetector({ enabled: true, detectors: { llm_thinking_loop: {
    ...localConfig.detectors.llm_thinking_loop, detection_start_chars: 1, window_max_chars: 100,
  } } });
  const part = 'abcdefghij'.repeat(5);
  assert.equal(scan(part), undefined);
  assert.equal(scan(part)?.mode, 'suffix_cycle');
  assert.equal(scan(part), undefined);
  assert.equal(scan(part)?.level, 'L1');
});

test('L2 retains evidence outside the last 128 clauses and beyond 512 characters', () => {
  const check = (text: string) => createThinkingLoopDetector({ enabled: true, detectors: { llm_thinking_loop: {
    ...localConfig.detectors.llm_thinking_loop, detection_start_chars: 100, window_max_chars: text.length,
  } } })(text);
  const list = Array.from({ length: 200 }, (_, i) => '订单a' + String(i).padStart(4, '0') + '。').join('');
  assert.equal(check('检查部署配置完成情况。'.repeat(5) + list)?.level, 'L2');
  const long = Array.from('甲乙丙丁戊', c => '相同的段落开头'.repeat(85) + c.repeat(150)).join('。');
  assert.equal(check(long + '。这是一个独立的结尾'), undefined);
});

test('OpenCode resolves the judge model from its own definition or the active session', async () => {
  for (const native of [false, true]) {
    const calls: any[] = [];
    const api = {
      create: async (request: any) => {
        if (native) calls.push(request);
        return native ? { id: 'judge' } : { data: { id: 'judge' } };
      },
      prompt: async (request: any) => {
        if (!native) calls.push(request.body);
        return { data: { parts: [] } };
      },
      wait: async () => {}, context: async () => [],
    };
    let definition: Record<string, unknown> | undefined;
    const list = async () => ({ data: definition ? [definition] : [] });
    const context = { session: api, agent: { list }, client: { session: api, app: { agents: list } }, location: {} };
    const adapter = openCodeTerminal(context, native, { reset() {}, push() {} });
    const signal = new AbortController().signal;
    await assert.rejects(adapter.judge('sample', signal, 'first'), /RAS_JUDGE_UNAVAILABLE/);
    for (const pinned of [false, true]) {
      definition = { [native ? 'id' : 'name']: 'ras-judge', ...(pinned && { model: { providerID: 'old', id: 'old' } }) };
      for (const id of ['first', 'second']) {
        adapter.event(native ? { type: 'session.step.started', data: { sessionID: id, assistantMessageID: id,
          model: { providerID: 'fixture', id } } } : { type: 'message.updated', properties: {
          info: { role: 'assistant', sessionID: id, providerID: 'fixture', modelID: id } } });
      }
      for (const id of ['first', 'second', 'missing']) {
        await adapter.judge('sample', signal, id);
        const request = calls.pop();
        assert.equal(request.agent, 'ras-judge');
        if (pinned || id === 'missing') assert.ok(!('model' in request));
        else assert.deepEqual(request.model, { providerID: 'fixture', [native ? 'id' : 'modelID']: id });
      }
      adapter.invalidate();
      await adapter.judge('sample', signal, 'first');
      assert.ok(!('model' in calls.pop()));
    }
  }
});
