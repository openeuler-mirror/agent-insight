import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeOpenCodeRun } from '../../../../extensions/observation/agent-runtimes/opencode/otlp';
import { parseOtlp } from '../../../../packages/core/observation/application/trace-input';
import { traceRunStatus } from '../../../../packages/core/observation/application/observation';
import { createOpenCodeExportQueue } from '../../../../extensions/observation/agent-runtimes/opencode/uploader';
import { readOpenCodeRuns } from '../../../../extensions/observation/agent-runtimes/opencode/spool';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const start = 1_800_000_000_000;
const run = {
  sessionId: 'ses_main', turnId: 'msg_prompt', startedAt: start,
  interactions: [
    { role: 'user', messageID: 'msg_prompt', content: 'Check the file', timeInfo: { created: start } },
    {
      role: 'assistant', messageID: 'msg_main', agent: 'build', modelID: 'test-model',
      timeInfo: { created: start + 1, completed: start + 5 }, content: 'Checking',
      usage: { input: 5, output: 2 }, parts: [
        { type: 'tool', tool: 'task', callID: 'call_1', state: { status: 'completed', error: null,
          metadata: { sessionID: 'ses_child' }, time: { start: start + 2, end: start + 5 } } },
      ],
    },
    {
      role: 'subagent', messageID: 'msg_child', subagent_name: 'general', subagent_session_id: 'ses_child',
      timeInfo: { created: start + 3, completed: start + 4 }, content: 'Verified',
    },
  ],
};

test('OpenCode uses the same trace and span identities during execution and at completion', () => {
  const live = parseOtlp(encodeOpenCodeRun(run));
  const terminal = parseOtlp(encodeOpenCodeRun({ ...run, endedAt: start + 6, status: 'success' }));
  assert.equal(terminal[0].traceId, live[0].traceId);
  const kickoff = live.find(span => span.name === 'execution.started')!;
  assert.equal(traceRunStatus(kickoff), 'running');
  const root = terminal.find(span => !span.parentSpanId)!;
  assert.equal(traceRunStatus(root), 'success');
  assert.equal(kickoff.parentSpanId, root.spanId);
  const task = terminal.find(span => span.attributes['gen_ai.tool.name'] === 'task')!;
  const child = terminal.find(span => span.attributes['gen_ai.operation.name'] === 'invoke_agent' && span.parentSpanId)!;
  assert.equal(child.parentSpanId, task.spanId);
  assert.equal(task.attributes['tool.status'], 'completed');
  assert.equal(child.attributes['otel.status_code'], undefined);
  for (const span of live) assert.deepEqual(terminal.find(candidate => candidate.spanId === span.spanId), span);
  assert.notEqual(parseOtlp(encodeOpenCodeRun({ ...run, turnId: 'msg_next' }))[0].traceId, root.traceId);
});

test('OpenCode retains errors reported by the native task on its tool and child Agent spans', () => {
  const interactions = run.interactions.map(message => ({
    ...message,
    parts: message.parts?.map(part => ({
      ...part, state: { ...part.state, status: 'error', error: 'Cannot open fixture' },
    })),
  }));
  const spans = parseOtlp(encodeOpenCodeRun({ ...run, interactions, endedAt: start + 6, status: 'success' }));
  const task = spans.find(span => span.attributes['gen_ai.tool.name'] === 'task');
  const child = spans.find(span => span.attributes.subagentSessionId === 'ses_child');
  assert.equal(task?.attributes['otel.status_code'], 'ERROR');
  assert.equal(child?.attributes['otel.status_code'], 'ERROR');
});

test('OpenCode keeps recorded reasoning and finish separate from the visible model answer', () => {
  const [user, model, child] = run.interactions;
  const details = {
    ...model,
    finish: 'stop',
    parts: [
      { id: 'prt_reason', type: 'reasoning', text: 'Recorded analysis', time: { start: start + 1, end: start + 3 } },
      { id: 'prt_text', type: 'text', text: 'Checking' },
      ...(model.parts ?? []).map(part => ({ ...part, id: 'prt_tool' })),
    ],
  };
  const spans = parseOtlp(encodeOpenCodeRun({ ...run, interactions: [user, details, child] }));
  const call = spans.find(span => span.attributes['gen_ai.request.model'] === 'test-model');
  assert.equal(call?.attributes.output, 'Checking');
  assert.equal(call?.attributes.reasoning, 'Recorded analysis');
  assert.equal(call?.attributes['agent_insight.reasoning_duration_ms'], '2');
  assert.equal(call?.attributes['gen_ai.response.finish_reason'], 'stop');
  assert.equal(call?.attributes['gen_ai.message.id'], 'msg_main');
  assert.deepEqual(JSON.parse(String(call?.attributes['agent_insight.message.part_ids'])), ['prt_reason', 'prt_text']);
  const tool = spans.find(span => span.attributes['gen_ai.tool.call.id'] === 'call_1');
  assert.equal(tool?.attributes['gen_ai.message.id'], 'msg_main');
  assert.equal(tool?.attributes['agent_insight.message.part_id'], 'prt_tool');
});

test('an interrupted run without a model response still has a terminal root', () => {
  const spans = parseOtlp(encodeOpenCodeRun({ ...run, interactions: run.interactions.slice(0, 1),
    endedAt: start + 100, status: 'interrupted' }));
  assert.equal(traceRunStatus(spans.find(span => !span.parentSpanId)), 'interrupted');
});

test('OpenCode retries a durable batch after restart with the same body and idempotency key', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'opencode-export-test-'));
  try {
    const sent: { key: string; body: string }[] = [];
    const batch = encodeOpenCodeRun(run);
    const queue = createOpenCodeExportQueue(directory);
    await queue.enqueue(batch);
    assert.equal(await queue.drain(async (body, key) => { sent.push({ body, key }); return false; }), 0);
    assert.equal((await readdir(directory)).length, 1);
    const restarted = createOpenCodeExportQueue(directory);
    assert.equal(await restarted.drain(async (body, key) => { sent.push({ body, key }); return true; }), 1);
    assert.deepEqual(sent[0], sent[1]);
    await restarted.enqueue(batch);
    assert.equal(await restarted.drain(async () => { throw new Error('accepted batch sent again'); }), 0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('older OpenCode revisions leave the queue before newer revisions after restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'opencode-export-order-test-'));
  try {
    const queue = createOpenCodeExportQueue(directory);
    const expected = Array.from({ length: 12 }, (_, index) => JSON.stringify({ index }));
    for (const body of expected) await queue.enqueue(JSON.parse(body));
    const sent: string[] = [];
    await createOpenCodeExportQueue(directory).drain(async body => { sent.push(body); return true; });
    assert.deepEqual(sent, expected);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('interruption retains child work linked by the native parent session', () => {
  const incomplete = { ...run, parentSessions: { ses_child: 'ses_main' }, endedAt: start + 7,
    status: 'interrupted' as const, interactions: run.interactions.map(message => ({
      ...message, parts: undefined,
    })) };
  const spans = parseOtlp(encodeOpenCodeRun(incomplete));
  const root = spans.find(span => !span.parentSpanId)!;
  const child = spans.find(span => span.attributes.subagentSessionId === 'ses_child')!;
  assert.equal(child.parentSpanId, root.spanId);
  assert.equal(traceRunStatus(child), 'interrupted');
  assert.ok(spans.some(span => span.parentSpanId === child.spanId && span.attributes['gen_ai.operation.name'] === 'chat'));
});

test('a permanently rejected batch remains on disk and later batches still drain', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'opencode-export-rejected-test-'));
  try {
    const queue = createOpenCodeExportQueue(directory);
    await queue.enqueue({ batch: 1 });
    await queue.enqueue({ batch: 2 });
    const sent: number[] = [];
    const deliver = async (body: string) => {
      const { batch } = JSON.parse(body);
      sent.push(batch);
      return batch === 1 ? 'rejected' as const : true;
    };
    assert.equal(await queue.drain(deliver), 1);
    assert.deepEqual(sent, [1, 2]);
    assert.ok((await readdir(directory)).some(file => file.endsWith('.rejected')));
    await queue.enqueue({ batch: 1 });
    assert.equal(await queue.drain(deliver), 0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});


test('OpenCode spool keeps turn results distinct and infers interruption only after its process exits', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'opencode-spool-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, 'runs.jsonl');
  const sessionID = 'ses_multi';
  const message = (id: string, at: number) => ({
    t: at, kind: 'event', sessionID,
    payload: { type: 'message.updated', event: { properties: {
      info: { id, sessionID, role: 'user', time: { created: at } },
    } } },
  });
  const terminal = (at: number, status: string) => ({
    t: at, kind: 'execution.terminal', sessionID, payload: { status },
  });
  const records = [{ t: start, kind: 'plugin.start', payload: { pid: 42 } },
    message('first-turn', start + 100),
    terminal(start + 200, 'failed'),
    message('second-turn', start + 300)];

  await writeFile(file, records.map(record => JSON.stringify(record)).join('\n') + '\n');
  const live = await readOpenCodeRuns([file], start + 1000, pid => pid === 42);
  assert.equal(live.watching, true);
  assert.deepEqual(live.runs.map(run => [run.sessionId, run.turnId, run.status, run.endedAt]), [
    [sessionID, 'first-turn', 'failed', start + 200],
    [sessionID, 'second-turn', undefined, undefined],
  ]);
  assert.deepEqual(live.runs.map(run => run.interactions.map(message => message.messageID)), [['first-turn'], ['second-turn']]);

  const crashed = await readOpenCodeRuns([file], start + 1000, () => false);
  assert.equal(crashed.watching, false);
  assert.deepEqual(crashed.runs.map(run => run.status), ['failed', 'interrupted']);
  const root = (index: number) => parseOtlp(encodeOpenCodeRun(crashed.runs[index])).find(span => !span.parentSpanId);
  assert.notEqual(root(0)?.traceId, root(1)?.traceId);
  assert.equal(traceRunStatus(root(1)), 'interrupted');

  await writeFile(file, [...records, terminal(start + 400, 'success')].map(record => JSON.stringify(record)).join('\n') + '\n');
  const finished = await readOpenCodeRuns([file], start + 1000, () => false);
  assert.deepEqual(finished.runs.map(run => run.status), ['failed', 'success']);
});

test('OpenCode exports system prompts to the owning agent without changing model input or usage', () => {
  const parent = {
    role: 'system', content: 'Parent prompt', system_prompt_sha256: 'parent-hash',
    system_prompt_length: 13, system_prompt_modelID: 'parent-model', system_prompt_providerID: 'fixture',
    timeInfo: { created: start },
  };
  const child = {
    role: 'system', content: 'Child prompt', subagent_session_id: 'ses_child', subagent_name: 'general',
    timeInfo: { created: start + 2 },
  };
  const [user, model, childModel] = run.interactions;
  const interactions = [user, parent, model, child, childModel];
  const live = parseOtlp(encodeOpenCodeRun({ ...run, interactions }));
  const spans = parseOtlp(encodeOpenCodeRun({ ...run, interactions, endedAt: start + 6, status: 'success' }));
  const root = spans.find(span => !span.parentSpanId)!;
  const delegate = spans.find(span => span.attributes.subagentSessionId === 'ses_child')!;
  const prompts = spans.filter(span => span.attributes.role === 'system');
  assert.deepEqual(prompts.map(span => [span.parentSpanId, span.attributes.content, span.startTimeUnixNano]), [
    [root.spanId, 'Parent prompt', String(BigInt(start) * 1_000_000n)],
    [delegate.spanId, 'Child prompt', String(BigInt(start + 2) * 1_000_000n)],
  ]);
  const [mainPrompt] = prompts;
  assert.equal(mainPrompt.attributes.system_prompt_sha256, 'parent-hash');
  assert.equal(mainPrompt.attributes.system_prompt_length, '13');
  assert.equal(mainPrompt.attributes.system_prompt_modelID, 'parent-model');
  assert.equal(mainPrompt.attributes.system_prompt_providerID, 'fixture');
  assert.deepEqual(live.filter(span => span.attributes.role === 'system'), prompts);
  const models = spans.filter(span => span.attributes['gen_ai.operation.name'] === 'chat');
  assert.equal(models.length, 2);
  assert.equal(models.find(span => span.parentSpanId === root.spanId)?.attributes.input, 'Check the file');
  assert.equal(models.find(span => span.parentSpanId === root.spanId)?.attributes['gen_ai.usage.input_tokens'], '5');
  assert.equal(models.find(span => span.parentSpanId === delegate.spanId)?.attributes.input, undefined);
});

test('OpenCode spool retains prompt order and only deduplicates within the same turn', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'opencode-system-prompt-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, 'runs.jsonl');
  const sessionID = 'ses_multi';
  const message = (id: string, at: number) => ({
    t: at, kind: 'event', sessionID,
    payload: { type: 'message.updated', event: { properties: {
      info: { id, sessionID, role: 'user', time: { created: at } },
    } } },
  });
  const prompt = (sha256: string, system: string, at: number) => ({
    t: new Date(at).toISOString(), kind: 'system.prompt', sessionID, modelID: 'test-model',
    payload: { sha256, system: [system], length: system.length },
  });
  await writeFile(file, [
    message('turn-one', start),
    prompt('repeat', 'Repeated prompt', start + 1),
    prompt('repeat', 'Repeated prompt', start + 2),
    prompt('first-only', 'Only in turn one', start + 3),
    message('turn-two', start + 10),
    prompt('repeat', 'Repeated prompt', start + 11),
    prompt('second-only', 'Only in turn two', start + 12),
  ].map(record => JSON.stringify(record)).join('\n') + '\n');

  const { runs } = await readOpenCodeRuns([file], start + 1000, () => true);
  const prompts = runs.map(item => parseOtlp(encodeOpenCodeRun(item))
    .filter(span => span.attributes.role === 'system')
    .map(span => [span.attributes.content, Number(BigInt(span.startTimeUnixNano) / 1_000_000n)]));
  assert.deepEqual(prompts, [
    [['Repeated prompt', start + 1], ['Only in turn one', start + 3]],
    [['Repeated prompt', start + 11], ['Only in turn two', start + 12]],
  ]);
});
