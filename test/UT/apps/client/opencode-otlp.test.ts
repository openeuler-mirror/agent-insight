import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createOpenCodeV2Adapter, loadInferenceProxy, resolveUploaderRuntime, windowsUploaderLaunch } from '../../../../extensions/observation/agent-runtimes/opencode/collector';
import { encodeOpenCodeRun, encodeOpenCodeSession } from '../../../../extensions/observation/agent-runtimes/opencode/otlp';
import { encodeRuntimeTrace } from '../../../../extensions/observation/agent-runtimes/opencode/runtime-trace';
import { parseOtlp } from '../../../../packages/core/observation/application/trace-input';
import { traceRunStatus } from '../../../../packages/core/observation/application/observation';
import { openCodeExportSettings } from '../../../../extensions/observation/agent-runtimes/opencode/export-settings';
import { createOpenCodeExportQueue } from '../../../../extensions/observation/agent-runtimes/opencode/uploader';
import { readOpenCodeRuns } from '../../../../extensions/observation/agent-runtimes/opencode/spool';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCollectorReplay, replayCollectorTrace } from '../../../support/observation-collector';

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

test('OpenCode launches the Windows uploader through a short-lived console without interpolating paths', () => {
  const runtime = String.raw`C:\My Tools (100%)!\bun.exe`;
  const uploader = String.raw`C:\My Profile & Data\opencode-uploader.cjs`;
  const log = String.raw`C:\My Profile & Data\logs\opencode_uploader.log`;
  const launch = windowsUploaderLaunch({ cmd: runtime, argsPrefix: ['run'] }, uploader, log);
  assert.deepEqual(launch.args, ['/d', '/s', '/v:on', '/c',
    'start "" /b "!AI_OPENCODE_UPLOAD_RUNTIME!" run "!AI_OPENCODE_UPLOAD_ENTRY!" >> "!AI_OPENCODE_UPLOAD_LOG!" 2>&1']);
  assert.deepEqual(launch.env, { AI_OPENCODE_UPLOAD_RUNTIME: runtime, AI_OPENCODE_UPLOAD_ENTRY: uploader,
    AI_OPENCODE_UPLOAD_LOG: log });
});

test('OpenCode uses AGENT_INSIGHT_NODE_BIN ahead of PATH detection', () => {
  const explicit = String.raw`C:\ucode\runtime\node.exe`;
  const runtime = resolveUploaderRuntime({
    platform: 'win32', explicitPath: explicit, pathEnv: String.raw`C:\Windows\System32`, commonPaths: [],
    exists: candidate => candidate === explicit || candidate === String.raw`C:\Windows\System32\node.exe`,
  });
  assert.deepEqual(runtime, { cmd: explicit, argsPrefix: [] });
});

test('OpenCode accepts a renamed node executable from AGENT_INSIGHT_NODE_BIN', () => {
  const explicit = String.raw`C:\ucode\runtime\nodejs.exe`;
  const runtime = resolveUploaderRuntime({
    platform: 'win32', explicitPath: explicit, pathEnv: '', commonPaths: [], execPath: String.raw`C:\host\node.exe`,
    exists: () => true,
  });
  assert.deepEqual(runtime, { cmd: explicit, argsPrefix: [] });
});

test('OpenCode treats an explicitly configured bun as a bun runtime', () => {
  const runtime = resolveUploaderRuntime({
    platform: 'linux', explicitPath: '/opt/ucode/bin/bun', pathEnv: '', commonPaths: [], exists: () => true,
  });
  assert.deepEqual(runtime, { cmd: '/opt/ucode/bin/bun', argsPrefix: ['run'] });
});

test('OpenCode falls back to PATH when the AGENT_INSIGHT_NODE_BIN path is missing', () => {
  const runtime = resolveUploaderRuntime({
    platform: 'linux', explicitPath: '/missing/node', pathEnv: '/usr/local/bin', commonPaths: [],
    exists: candidate => candidate === '/usr/local/bin/node',
  });
  assert.deepEqual(runtime, { cmd: '/usr/local/bin/node', argsPrefix: [] });
});

test('OpenCode rejects an AGENT_INSIGHT_NODE_BIN that is a directory or a non-executable file', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'opencode-node-bin-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const plain = join(directory, 'node.txt');
  await writeFile(plain, 'not a runtime\n');
  const pathDirectory = join(directory, 'path');
  await mkdir(pathDirectory, { recursive: true });
  const node = join(pathDirectory, process.platform === 'win32' ? 'node.exe' : 'node');
  await writeFile(node, '', { mode: 0o700 });
  for (const candidate of [directory, plain]) {
    const runtime = resolveUploaderRuntime({ explicitPath: candidate, pathEnv: pathDirectory, commonPaths: [] });
    assert.deepEqual(runtime, { cmd: node, argsPrefix: [] }, 'explicit path ' + candidate);
  }
});

test('an executable wrapper with a missing interpreter falls back once and does not terminate the host',
  { skip: process.platform === 'win32' }, async t => {
    const home = await mkdtemp(join(tmpdir(), 'opencode-runtime-'));
    t.after(() => rm(home, { recursive: true, force: true }));
    const broken = join(home, 'node');
    await writeFile(broken, '#!/missing/agent-insight-test-interpreter\n', { mode: 0o700 });
    await writeFile(join(home, '.env'), 'AGENT_INSIGHT_NODE_BIN=' + broken + '\n');
    await writeFile(join(home, 'opencode-uploader.cjs'),
      'require("node:fs").appendFileSync(process.env.HOME+"/ran", "ok")');
    const result = spawnSync(process.execPath, ['--import', 'tsx', '-e', `
      const plugin = require('./extensions/observation/agent-runtimes/opencode/collector').default;
      plugin().then(async () => {
        for (let i = 0; i < 100 && !require("fs").existsSync(process.env.HOME+"/ran"); i++)
          await new Promise(r => setTimeout(r, 30));
        process.exit(0);
      });
    `], { encoding: 'utf8', timeout: 10000, env: { PATH: home + ':' + process.env.PATH, HOME: home, AGENT_INSIGHT_HOME: home,
      AGENT_INSIGHT_PLATFORM_URL: 'http://127.0.0.1:1', AGENT_INSIGHT_API_KEY: 'fixture' } });
    assert.equal(result.status, 0, result.stderr);
    const log = await readFile(join(home, 'logs/opencode_plugin.log'), 'utf8');
    assert.match(log, /kickUploader.spawnError/);
    assert.match(log, /uploaderRuntime.fallback/);
    assert.doesNotMatch(log, /spawned.*childPid=\(unknown\)/);
    assert.equal(await readFile(join(home, 'ran'), 'utf8'), 'ok');
  });

test('OpenCode records the exact explicitly versioned Skill returned by a successful native load', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'opencode-skill-evidence-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const body = '# Analyze\n\nUse the local fixture.';
  const writeSkill = async (frontmatter: string) => {
    const source = '---\nname: local-analysis\ndescription: Local analysis\n' + frontmatter + '\n---\n\n' + body + '\n';
    await writeFile(join(directory, 'SKILL.md'), source);
    return createHash('sha256').update(source).digest('hex');
  };
  const digest = await writeSkill('version: "7"');
  const parts: NonNullable<typeof run.interactions[1]['parts']> = [];
  const adapter = createOpenCodeV2Adapter({}, () => {}, async event => {
    if (event.type === 'message.part.updated') parts.push(event.properties.part);
  });
  let sequence = 0;
  async function load(id: string, { requested = 'local-analysis', output = body, truncated = false } = {}) {
    const native = (type: string, data: Record<string, unknown>) => adapter.event({ type, created: start + ++sequence,
      data: { sessionID: run.sessionId, assistantMessageID: 'msg_main', id, ...data } });
    await native('session.tool.input.started', { name: 'skill' });
    await native('session.tool.called', { input: { id: requested } });
    await native('session.tool.success', {
      metadata: { name: 'local-analysis', directory, truncated },
      content: [{ type: 'text', text: '<skill_content name="local-analysis">\n# Skill: local-analysis\n\n' + output +
        '\n\nBase directory for this skill: ' + directory + '\nRelative paths in this skill (e.g., scripts/, reference/) are relative to this base directory.' +
        '\nNote: file list is sampled.\n\n<skill_files>\n</skill_files>\n</skill_content>' }],
    });
    return parts.at(-1)!;
  }
  function indexed(...tools: typeof parts) {
    return parseOtlp(encodeOpenCodeRun({ ...run, endedAt: start + 100, status: 'success', interactions: [run.interactions[0], {
      ...run.interactions[1], parts: tools,
    }] }));
  }
  const match = await load('versioned');
  const first = indexed(match);
  for (const span of [first.find(span => !span.parentSpanId), first.find(span => span.attributes['gen_ai.tool.name'] === 'skill')]) {
    assert.equal(span?.attributes['skill.name'], 'local-analysis');
    assert.equal(span?.attributes['skill.version'], '7');
    assert.equal(span?.attributes['agent_insight.skill.content_sha256'], digest);
  }
  const invalid = [await load('wrong-name', { requested: 'mismatch' }), await load('wrong-body', { output: 'Another Skill' }),
    await load('partial-body', { truncated: true })];
  await writeSkill('metadata:\n  version: "7"');
  invalid.push(await load('unversioned'));
  await writeSkill('version: 7\nversion: 8');
  invalid.push(await load('duplicate'));
  for (const part of invalid) {
    const spans = indexed(part, match);
    assert.equal(spans.find(span => !span.parentSpanId)?.attributes['skill.name'], undefined);
    assert.equal(spans.find(span => span.attributes['gen_ai.tool.call.id'] === part.callID)?.attributes['skill.version'], undefined);
  }
  await writeSkill('version: 8');
  const second = await load('different-version');
  assert.equal(indexed(match, second).find(span => !span.parentSpanId)?.attributes['skill.name'], undefined);
  assert.equal(indexed(match, second).find(span => !span.parentSpanId)?.attributes['agent_insight.skill.binding_unverified'], true);
  assert.equal(indexed(match, match).find(span => !span.parentSpanId)?.attributes['skill.version'], '7');
});

test('OpenCode uses the same trace and span identities during execution and at completion', async () => {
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
  // OpenCode 1.18 reports the child in metadata.sessionId, while v2 uses sessionID.
  const [user, main, delegate] = run.interactions;
  const part = main.parts![0];
  const v1Part = { ...part, state: { ...part.state, metadata: { parentSessionId: 'ses_main', sessionId: 'ses_child' } } };
  const v1 = { ...run, interactions: [user, { ...main, parts: [v1Part] }, delegate] };
  const v1Spans = parseOtlp(encodeOpenCodeRun({ ...v1, endedAt: start + 6, status: 'success' }));
  const v1Task = v1Spans.find(span => span.name === 'task')!;
  assert.equal(v1Task.attributes['agent.insight.tool.child.session.id'], 'ses_child');
  assert.equal(v1Spans.find(span => span.name === 'invoke_agent general')?.parentSpanId, v1Task.spanId);
  assert.equal(v1Spans.find(span => span.attributes['gen_ai.message.id'] === 'msg_child')?.parentSpanId, child.spanId);
  for (const span of live) assert.deepEqual(terminal.find(candidate => candidate.spanId === span.spanId), span);
  assert.notEqual(parseOtlp(encodeOpenCodeRun({ ...run, turnId: 'msg_next' }))[0].traceId, root.traceId);

  const first = { ...run, endedAt: start + 6, status: 'failed' as const };
  const next = {
    ...run, turnId: 'msg_next', startedAt: start + 60_000,
    interactions: [{ role: 'user', messageID: 'msg_next', content: 'Another question', timeInfo: { created: start + 60_000 } }],
  };
  const resumed = parseOtlp(encodeOpenCodeSession([first, next]));
  const completed = parseOtlp(encodeOpenCodeSession([first, { ...next, endedAt: start + 60_004, status: 'success' }]));
  const prior = parseOtlp(encodeOpenCodeSession([first]));
  const resumedRoot = resumed.find(span => !span.parentSpanId)!;
  const completedRoot = completed.find(span => !span.parentSpanId)!;
  assert.equal(resumedRoot.traceId, prior[0].traceId);
  assert.equal(resumedRoot.spanId, completedRoot.spanId);
  assert.equal(traceRunStatus(resumedRoot), 'running');
  assert.equal(traceRunStatus(completedRoot), 'success');
  assert.equal(completedRoot.attributes['agent_insight.active_duration_ms'], '10');
  const indexed = await replayCollectorTrace(encodeOpenCodeSession([first, { ...next, endedAt: start + 60_004, status: 'success' }]));
  assert.equal(indexed.detail.latencyMs, 10);
  const replay = createCollectorReplay();
  const later = encodeOpenCodeSession([{ ...next, endedAt: start + 60_004, status: 'success' }]);
  for (const packet of [later, encodeOpenCodeSession([first]), later]) await replay.ingest('traces', packet);
  const sessions = await replay.read();
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].detail.latencyMs, 10);
  assert.equal(sessions[0].detail.status, 'success');
  assert.equal(sessions[0].executions[0].input, 'Check the file');
  const overlap = parseOtlp(encodeOpenCodeSession([first,
    { ...next, startedAt: start + 4, endedAt: start + 8, status: 'success' }]));
  assert.equal(overlap.find(s => !s.parentSpanId)?.attributes['agent_insight.active_duration_ms'], '8');
  assert.equal(indexed.executions.find(row => !row.isSubagent)?.latencyMs, 10);
  assert.equal(completedRoot.startTimeUnixNano, prior.find(span => !span.parentSpanId)?.startTimeUnixNano);
  assert.equal(completedRoot.endTimeUnixNano, String(BigInt(start + 60_004) * 1_000_000n));
  assert.deepEqual(completed.filter(span => span.name === 'execution.started').map(span => span.attributes.input),
    ['Check the file', 'Another question']);
  assert.equal(new Set(completed.map(span => span.spanId)).size, completed.length);
  assert.equal(completed.filter(span => !span.parentSpanId).length, 1);
  assert.ok(completed.every(span => !span.parentSpanId || completed.some(parent => parent.spanId === span.parentSpanId)));
  assert.equal(completed.find(span => span.attributes['gen_ai.message.id'] === 'msg_main')?.parentSpanId, completedRoot.spanId);
  const completions = completed.filter(span => span.name === 'execution.finished');
  assert.deepEqual(completions.map(traceRunStatus), ['failed', 'success']);
  assert.equal(completions[0].startTimeUnixNano, prior.find(span => !span.parentSpanId)?.endTimeUnixNano);
  assert.equal(completions[1].startTimeUnixNano, completedRoot.endTimeUnixNano);
  assert.equal(completions[1].attributes['agent_insight.active_duration_ms'], '4');
  assert.notEqual(parseOtlp(encodeOpenCodeSession([{ ...first, sessionId: 'ses_other' }]))[0].traceId, resumedRoot.traceId);
});

test('OpenCode retains errors reported by the native task on its tool and child Agent spans', async () => {
  const interactions = run.interactions.map(message => ({
    ...message,
    parts: message.parts?.map(part => ({
      ...part, state: { ...part.state, status: 'error', error: 'Cannot open fixture' },
    })),
  }));
  const { detail: { spans }, executions: [main, childExecution] } = await replayCollectorTrace(
    encodeOpenCodeRun({ ...run, interactions, endedAt: start + 6, status: 'success' }));
  assert.equal(main.framework, 'opencode');
  assert.equal(main.toolCallErrorCount, 1);
  assert.equal(childExecution.traceStatus, 'failed');
  const task = spans.find(span => span.attributes['gen_ai.tool.name'] === 'task');
  const child = spans.find(span => span.attributes.subagentSessionId === 'ses_child');
  assert.equal(task?.attributes['otel.status_code'], 'ERROR');
  assert.equal(child?.attributes['otel.status_code'], 'ERROR');
});

test('OpenCode runtime joins concurrent tools and a final text-only response with their model calls', () => {
  const sessionID = 'ses_grading';
  const events = ['a', 'b'].map(id => ({ type: 'tool_use', sessionID, part: {
    type: 'tool', tool: 'platform_read_skill', messageID: 'first', partID: 'part-' + id, id,
    state: { status: 'completed', input: { path: id }, output: 'file-' + id, time: { start: start + 3, end: start + 4 } },
  } }));
  const packet = encodeRuntimeTrace({ sessionId: sessionID, startedAt: start, endedAt: start + 10, events: [
    ...events, { type: 'text', sessionID: 'other', part: { type: 'text', messageID: 'ignored', text: 'unrelated' } },
    { type: 'text', sessionID, part: { type: 'text', messageID: 'last', text: 'final answer' } },
  ] }, [
    { startedAt: start + 1, endedAt: start + 2, messages: [{ role: 'user', content: 'Grade this' }] },
    { startedAt: start + 5, endedAt: start + 9, messages: [{ role: 'tool', content: 'file-a' }],
      usage: { inputTokens: 25, outputTokens: 10 } },
  ], 'judge-model', 'quality', { 'evaluation.case.id': 'case' });
  assert.ok(packet);
  const spans = parseOtlp(JSON.parse(packet.toString()));
  const calls = spans.filter(span => span.attributes['gen_ai.operation.name'] === 'chat');
  const tools = spans.filter(span => span.attributes['gen_ai.operation.name'] === 'execute_tool');
  assert.equal(calls.length, 2);
  assert.equal(tools.length, 2);
  assert.ok(tools.every(tool => tool.parentSpanId === calls[0].spanId));
  assert.equal(Number(calls[1].attributes['gen_ai.usage.input_tokens']), 25);
  assert.match(String(calls[1].attributes['gen_ai.output.messages']), /final answer/);
  assert.doesNotMatch(packet.toString(), /unrelated/);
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
    const origin = 'http://192.0.2.40:3000';
    const token = 'fixture-capture-key';
    const settings = openCodeExportSettings({ AGENT_INSIGHT_PLATFORM_URL: origin, AGENT_INSIGHT_API_KEY: token }, directory);
    assert.equal(settings?.endpoint.href, origin + '/v1/projects/default/observation/otlp/v1/traces');
    assert.equal(settings.token, token);
    assert.equal(openCodeExportSettings({ AGENT_INSIGHT_PLATFORM_URL: 'ftp://192.0.2.40', AGENT_INSIGHT_API_KEY: token }, directory), undefined);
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
  const records = [{ t: start, kind: 'plugin.start', payload: { pid: 42, sessionTrace: true } },
    message('first-turn', start + 100),
    terminal(start + 200, 'failed'),
    message('second-turn', start + 300)];

  await writeFile(file, records.map(record => JSON.stringify(record)).join('\n') + '\n');
  const live = await readOpenCodeRuns([file], start + 1000, pid => pid === 42);
  assert.equal(live.watching, true);
  assert.deepEqual([...live.sessionTraces], [sessionID]);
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

test('OpenCode spool retains Skill evidence when a later snapshot repeats the same completed tool call', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'opencode-skill-spool-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'runs.jsonl');
  const sessionID = run.sessionId;
  const event = (type: string, properties: unknown, at: number) => ({ t: start + at, kind: 'event', sessionID,
    payload: { type, event: { properties } } });
  const message = (id: string, role: string, at: number) =>
    event('message.updated', { info: { id, role, sessionID, time: { created: start + at } } }, at);
  const proof = { name: 'fixture-analysis', version: 1, contentSha256: 'a'.repeat(64) };
  const tool = (at: number, output: string, skillEvidence?: typeof proof) => event('message.part.updated', { part: {
    id: 'part_skill', type: 'tool', tool: 'skill', callID: 'call_skill', sessionID, messageID: 'assistant',
    state: { status: 'completed', input: { id: proof.name }, output, time: { start: start + 2, end: start + 3 }, skillEvidence },
  } }, at);
  const terminal = { t: start + 10, kind: 'execution.terminal', sessionID, payload: { status: 'success' } };
  for (const [replayedOutput, version] of [['Loaded', '1'], ['Different', undefined]] as const) {
    const records = [message('user', 'user', 0), message('assistant', 'assistant', 1), tool(3, 'Loaded', proof),
      tool(4, replayedOutput), terminal];
    await writeFile(file, records.map(record => JSON.stringify(record)).join('\n') + '\n');
    const { runs } = await readOpenCodeRuns([file], start + 1000, () => false);
    const root = parseOtlp(encodeOpenCodeRun(runs[0])).find(span => !span.parentSpanId);
    assert.equal(root?.attributes['skill.version'], version);
  }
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

test('OpenCode preserves gateway attempts and leaves ambiguous calls at the Trace root', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'opencode-inference-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, 'runs.jsonl');
  const sessionID = 'ses_request';
  const sessionKey = createHash('sha256').update(sessionID).digest('hex');
  const journal = join(folder, sessionKey);
  await mkdir(journal);
  const turnOne = 'turn-one';
  const turnTwo = 'turn-two';
  const mid = 'response';
  const incomplete = 'incomplete-response';
  const requestIdFor = (message: string) => 'oc_' + createHash('sha256').update(JSON.stringify([sessionID, message])).digest('hex').slice(0, 32);
  const requestId = requestIdFor(mid);
  const iso = (at: number) => new Date(start + at).toISOString();
  const message = (role: string, id: string, at: number) => ({
    t: start + at, kind: 'event', sessionID,
    payload: { type: 'message.updated', event: { properties: {
      info: { id, sessionID, role,
        time: { created: start + at, ...(id === mid && { completed: start + at + 8 }) } },
    } } },
  });
  const terminal = (at: number) => ({ t: start + at, kind: 'execution.terminal', sessionID, payload: { status: 'success' } });
  const records = [
    message('user', turnOne, 0), message('assistant', mid, 1),
    { t: start + 3, kind: 'llm.attempt', sessionID, payload: { messageID: mid, request_id: requestId,
      transport_request_id: 'v2-transport', attempt_id: 'attempt-two' } },
    message('assistant', incomplete, 7), terminal(12), message('user', turnTwo, 20), terminal(26),
  ];
  const [first, second, unassigned, unfinished] = [1, 2, 3, 4].map(index => `00000000-0000-4000-8000-00000000000${index}`);
  const common = { version: 1, agent: 'opencode', session_id: sessionID, state: 'completed' };
  const calls = [
    { ...common, call_id: first, message_id: mid, request_id: requestId, attempt_id: 'attempt-one',
      started_at: iso(1), completed_at: iso(2), status_code: 503, upstream_request_id: 'service-503' },
    { ...common, call_id: second, request_id: 'v2-transport', attempt_id: 'attempt-two',
      started_at: iso(3), completed_at: iso(4), status_code: 200, upstream_request_id: 'service-200' },
    { ...common, call_id: unassigned, request_id: 'missing-anchor', attempt_id: 'attempt-unknown',
      started_at: iso(5), completed_at: iso(6), status_code: 502, upstream_request_id: 'service-unassigned' },
    { ...common, call_id: unfinished, message_id: incomplete, request_id: requestIdFor(incomplete), attempt_id: 'attempt-incomplete',
      started_at: iso(7), completed_at: iso(8), state: 'cancelled', upstream_request_id: 'service-incomplete' },
  ];
  await Promise.all([
    writeFile(file, records.map(record => JSON.stringify(record)).join('\n') + '\n'),
    ...calls.map(call => writeFile(join(journal, call.call_id + '.json'), JSON.stringify(call))),
  ]);
  const { runs } = await readOpenCodeRuns([file], start + 1000, () => false, folder);
  const [one, two] = runs.map(item => parseOtlp(encodeOpenCodeRun(item)));
  const model = one.find(span => span.attributes['gen_ai.message.id'] === mid)!;
  const root = one.find(span => !span.parentSpanId)!;
  const attribute = (span: typeof model, key: string) => JSON.parse(String(span.attributes['agent_insight.inference.' + key] ?? '[]'));
  assert.deepEqual(attribute(model, 'call_ids'), [first, second]);
  assert.deepEqual(attribute(model, 'upstream_request_ids').map((item: any) => item.request_id), ['service-503', 'service-200']);
  assert.deepEqual(attribute(model, 'attempts').map((item: any) => [item.call_id, item.status_code, item.completed_at]),
    [[first, 503, iso(2)], [second, 200, iso(4)]]);
  assert.deepEqual(attribute(root, 'unassigned_calls').map((item: any) => [item.call_id, item.upstream_request_id]),
    [[unassigned, 'service-unassigned'], [unfinished, 'service-incomplete']]);
  assert.deepEqual(attribute(two.find(span => !span.parentSpanId)!, 'unassigned_calls'), []);
});

test('OpenCode keeps the correlation fallback when session.step.started omits model information', async () => {
  const records: any[] = [];
  const adapter = createOpenCodeV2Adapter({}, (value: any) => records.push(value), async () => {});
  const model = { providerID: 'provider', id: 'model' };
  const headers: Record<string, string> = {};
  await adapter.modelRequest({ sessionID: 'ses_model', agent: 'build', kind: 'primary', model, headers });
  await adapter.request({ sessionID: 'ses_model', kind: 'primary', agent: 'build', model,
    request: new Request('http://localhost/v1/chat/completions', { method: 'POST', headers }) });
  await adapter.event({ type: 'session.step.started', created: start,
    data: { sessionID: 'ses_model', assistantMessageID: 'msg_model', agent: 'build' } });
  assert.equal(records.some(record => record.kind === 'llm.correlation.unbound'), true);
  assert.equal(records.some(record => record.kind === 'llm.request'), false);
});

test('OpenCode loads the published gateway release through the stable locator', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'opencode-gateway-locator-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const entry = join(folder, 'test-release.mjs');
  await Promise.all([
    writeFile(entry, 'export const testReleaseId = "published";\n'),
    writeFile(join(folder, 'inference_runtime.mjs'), `export const resolveInferenceRuntime = () => ({ entryPath: ${JSON.stringify(entry)} });\n`),
  ]);
  const runtime = await loadInferenceProxy(folder);
  assert.equal(runtime.testReleaseId, 'published');
});
