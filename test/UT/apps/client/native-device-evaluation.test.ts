import { createHash } from 'node:crypto';
import { encodeTeamHistory } from '../../../../extensions/observation/agent-runtimes/jiuwen/team-history';
import assert from 'node:assert/strict';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import { once } from 'node:events';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { WebSocketServer } from 'ws';
import { createNativeXiaoOEvaluationRuntime } from '../../../../apps/client/src/capabilities/execution/native-xiaoo-evaluation';
import { createNativeJiuwenEvaluationRuntime } from '../../../../apps/client/src/capabilities/execution/native-jiuwen-evaluation';
import { jiuwenNoExecutionNodeCode } from '../../../../packages/core/foundation/device-protocol/evaluation-execution';
import { createEvaluationHandler } from '../../../../apps/client/src/handlers/evaluation-execution';

const input = { runId: 'run-1', caseId: 'case-1', prompt: 'a local test prompt',
  timeoutMs: 3000, traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) };

test('xiaoO returns the isolated collector Trace from the native CLI invocation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xiaoo-evaluation-test-'));
  const binary = join(directory, 'xiaoo');
  try {
    await writeFile(binary, `#!${process.execPath}
      const args = process.argv.slice(2);
      if (!args.includes('--prompt=a local test prompt') || !args.includes('defaultagent') ||
          !args.includes('test-provider') || !args.includes('test-model') || process.env.DEVICE_CLIENT_TOKEN) process.exit(3);
      const span = { name:'xiaoo', traceId:'1'.repeat(32), spanId:'2'.repeat(16), startTimeUnixNano:'100', endTimeUnixNano:'300',
        attributes:[{ key:'output', value:{stringValue:'native xiaoO answer'} }] };
      fetch(process.env.AGENT_INSIGHT_OTLP_TRACES_URL,{
        method:'POST', headers:{Authorization:'Bearer '+process.env.AGENT_INSIGHT_CAPTURE_TOKEN},
        body:JSON.stringify({resourceSpans:[{scopeSpans:[{spans:[span]}]}]})
      }).then(r=>{ if(!r.ok) process.exitCode=4; }).catch(()=>{process.exitCode=5;});
    `);
    await chmod(binary, 0o700);
    const result = await createNativeXiaoOEvaluationRuntime(binary).execute({ ...input, model: 'test-provider/test-model' });
    assert.equal(result.text, 'native xiaoO answer');
    assert.equal(result.trace.resourceSpans[0].scopeSpans[0].spans[0].spanId, '2'.repeat(16));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('JiuwenSwarm returns the native session reference and its final answer', async t => {
  const gateway = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(gateway, 'listening');
  const address = gateway.address();
  assert.ok(address && typeof address !== 'string');
  const before = process.env.AGENT_INSIGHT_JIUWEN_WS_URL;
  process.env.AGENT_INSIGHT_JIUWEN_WS_URL = 'ws://127.0.0.1:' + address.port + '/ws';
  t.after(() => {
    if (before === undefined) delete process.env.AGENT_INSIGHT_JIUWEN_WS_URL;
    else process.env.AGENT_INSIGHT_JIUWEN_WS_URL = before;
    for (const socket of gateway.clients) socket.terminate();
    gateway.close();
  });
  gateway.on('connection', socket => socket.on('message', raw => {
    const message = JSON.parse(raw.toString());
    const send = (value: unknown) => socket.send(JSON.stringify(value));
    if (message.method === 'session.create') {
      assert.equal(message.params.persist_session, false);
      send({ type: 'res', id: message.id, ok: true, payload: { session_id: 'ordinary-test-session' } });
    } else if (message.method === 'chat.send') {
      assert.equal(message.params.model_name, 'jiuwen-test-model');
      if (message.params.content === 'connection failure') {
        return send({ type: 'event', event: 'chat.error', payload: { session_id: 'ordinary-test-session', error: { message: 'APIConnectionError private-data' } } });
      }
      assert.equal(message.params.content, input.prompt);
      send({ type: 'event', event: 'chat.final', payload: { session_id: 'other-session', content: 'ignored' } });
      send({ type: 'event', event: 'chat.final', payload: { session_id: 'ordinary-test-session', event_type: 'runtime.accepted' } });
      send({ type: 'event', event: 'chat.final', payload: { session_id: 'ordinary-test-session', content: 'native Jiuwen answer' } });
    } else assert.fail(message.method);
  }));
  const enterpriseId = 'jiuwen-ee-' + 'a'.repeat(32);
  const dir = await mkdtemp(join(tmpdir(), 'jiuwen-identity-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'enterprise-control.cjs'),
    `exports.enterpriseWs = { resolve: async () => ({ url: 'ws://127.0.0.1:${address.port}/ws' }) };`);
  const native = await createNativeJiuwenEvaluationRuntime(join(dir, 'harbor-runner.cjs')).execute({
    ...input, model: 'jiuwen-test-model', runtime: { platform: 'openjiuwen', agent: enterpriseId } });
  assert.ok(native.nativeTrace.requestId?.startsWith(enterpriseId + '_'));
  const result = await createNativeJiuwenEvaluationRuntime().execute({ ...input, model: 'jiuwen-test-model',
    runtime: { platform: 'openjiuwen', agent: 'jiuwenswarm' } });
  await assert.rejects(createNativeJiuwenEvaluationRuntime().execute({ ...input, model: 'jiuwen-test-model', prompt: 'connection failure',
    runtime: { platform: 'openjiuwen', agent: 'jiuwenswarm' } }), error =>
    error instanceof ApplicationError && error.definition.code === 'DEVICE_MODEL_CONNECTION_FAILED' && !error.message.includes('private-data'));
  assert.deepEqual(result, { nativeTrace: { sessionId: 'ordinary-test-session', text: 'native Jiuwen answer' } });
});

test('JiuwenSwarm Enterprise reports a safe capacity error when ordinary session creation fails', async t => {
  const gateway = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(gateway, 'listening');
  const address = gateway.address();
  assert.ok(address && typeof address !== 'string');
  const directory = await mkdtemp(join(tmpdir(), 'jiuwen-evaluation-test-'));
  t.after(async () => {
    for (const socket of gateway.clients) socket.terminate();
    gateway.close();
    await rm(directory, { recursive: true, force: true });
  });
  await writeFile(join(directory, 'enterprise-control.cjs'),
    `exports.enterpriseWs = { resolve: async () => ({ url: 'ws://127.0.0.1:${address.port}/ws' }) };`);
  const runtime = createNativeJiuwenEvaluationRuntime(join(directory, 'harbor-runner.cjs'));
  const execute = createEvaluationHandler(runtime, { clientId: 'test-client' });
  let rejection: Record<string, string>;
  gateway.on('connection', socket => socket.on('message', raw => {
    const message = JSON.parse(raw.toString());
    assert.equal(message.method, 'session.create');
    socket.send(JSON.stringify({ type: 'res', id: message.id, ok: false, payload: {}, ...rejection }));
  }));
  for (const [frame, expectedCode] of [
    [{ code: 'NO_POD_AVAILABLE' }, jiuwenNoExecutionNodeCode],
    [{ code: 'SERVICE_UNAVAILABLE', error: 'upstream: MAX_PODS_REACHED (internal pool details)' }, jiuwenNoExecutionNodeCode],
    [{ code: 'SERVICE_UNAVAILABLE', error: 'scope service-fixture 外部供给池已耗尽（routing 模式），请扩容 StatefulSet 并注册新 Pod' }, jiuwenNoExecutionNodeCode],
    [{ code: 'SERVICE_UNAVAILABLE', error: 'scope service-fixture Pod 冷启动中，暂时没有可用 Pod，请稍后再试' }, jiuwenNoExecutionNodeCode],
    [{ code: 'SESSION_CREATE_FAILED', error: 'another upstream error' }, 'DEVICE_JIUWEN_FAILED'],
  ] as const) {
    rejection = frame;
    const result = await execute({ messageId: 'command-1', attempt: 1, correlationId: input.runId,
      type: 'evaluation.execute', version: '2', payload: { id: 'artifact', projectId: 'default', revision: '1', digest: 'test', sizeBytes: 0 },
      input: { ...input, runtime: { platform: 'openjiuwen', agent: 'jiuwen-ee-' + 'a'.repeat(32) } } });
    assert.equal(result.outcome, 'failed');
    assert.equal(result.error.code, expectedCode);
    if (expectedCode === jiuwenNoExecutionNodeCode) assert.equal(result.error.message, '九问企业版暂无可用执行节点。');
  }
});

test('enterprise teams isolate cases, bind only one source and wait for the leader and outer completion', async t => {
  const gateway = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(gateway, 'listening');
  const address = gateway.address();
  assert.ok(address && typeof address !== 'string');
  const dir = await mkdtemp(join(tmpdir(), 'team-evaluation-test-'));
  t.after(async () => {
    for (const socket of gateway.clients) socket.terminate();
    gateway.close();
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(join(dir, 'enterprise-control.cjs'),
    `exports.enterpriseWs = { resolve: async () => ({ url: 'ws://127.0.0.1:${address.port}/ws' }) };`);
  const sessions = new Set<string>();
  const roles = [{ id: 'collector', skills: ['collect'] }, { id: 'auditor', skills: ['audit-rows'] }];
  const abort = new AbortController();
  let stopped = '';
  let interrupted = '';
  let acknowledged = false;
  let used = 1;
  const historyReads = new Map<string, number>();
  const deferred = new Map<string, { id: string; answer: string }>();
  gateway.on('connection', socket => socket.on('message', raw => {
    const { id, method, params } = JSON.parse(raw.toString());
    const reply = (payload: object) => socket.send(JSON.stringify({ type: 'res', id, ok: true, payload }));
    if (method === 'team.quota.get') return reply({ teams: { used, limit: 5, occupying_ids: ['private'] } });
    if (method === 'skills.list') return reply({ skills: [
      { name: 'mail', skill_type: 'swarm_skill', enabled: true, version: '1', roles },
      { name: 'collect', installed: true }, { name: 'audit-rows', installed: true },
      { name: 'disabled', skill_type: 'swarm_skill', enabled: false },
    ] });
    if (method === 'agent_groups.list') return reply({ agentGroups: [{ id: 'audit', installed: true }] });
    if (method === 'session.get_metadata') return reply({
      session_id: params.session_id, is_processing: false, status: 'idle', mode: 'team.work.normal', team_name: 'outer',
      agent_group_name: 'audit', delivery_context: { source_request_id: deferred.get(params.session_id)?.id, session_id: params.session_id },
    });
    if (method === 'team.history.get') {
      const count = historyReads.get(params.session_id) ?? 0;
      historyReads.set(params.session_id, count + 1);
      if (count === 0) return reply({ session_id: params.session_id, records: [] });
      const row = { team_id: 'outer', role: 'teammate', member_name: 'collector' };
      return reply({ session_id: params.session_id, records: [
        { ...row, timestamp: 1, event_type: 'chat.tool_call', tool_call: {
          name: 'skill_tool', arguments: '{"skill_name":"collect"}', tool_call_id: 'load' } },
        { ...row, timestamp: 2, event_type: 'chat.tool_result', tool_call_id: 'load', success: true },
      ] });
    }
    if (method === 'history.get') {
      reply({ accepted: true });
      const history = (message?: object) => socket.send(JSON.stringify({ type: 'event', event: 'history.message',
        payload: { session_id: params.session_id, ...(message ? { message } : { status: 'done' }) } }));
      const leader = { role: 'leader', team_id: 'outer', timestamp: 2, event_type: 'chat.final' };
      history({ ...leader, content: deferred.get(params.session_id)?.answer });
      history({ ...leader, timestamp: 1, content: 'intermediate' });
      history({ ...leader, timestamp: 3, team_id: 'inner', content: 'nested' });
      history({ ...leader, timestamp: 4, role: 'teammate', content: 'member' });
      return history();
    }
    if (method === 'chat.interrupt') {
      assert.deepEqual(params, { session_id: stopped, mode: 'team', intent: 'cancel' });
      interrupted = params.session_id;
      setTimeout(() => {
        acknowledged = true;
        reply({ accepted: true, session_id: stopped, intent: 'cancel' });
      }, 20);
      return;
    }
    assert.equal(params.mode, 'team');
    if (method === 'session.create') {
      assert.ok(!sessions.has(params.create_token));
      sessions.add(params.create_token);
      return reply({ session_id: params.create_token });
    }
    assert.equal(method, 'chat.send');
    assert.ok(sessions.has(params.session_id));
    if (params.content === 'cancel') {
      stopped = params.session_id;
      abort.abort();
      return socket.send(JSON.stringify({ type: 'event', event: 'chat.final', payload: { session_id: stopped, content: 'late answer' } }));
    }
    const group = params.content.startsWith('audit');
    assert.deepEqual(params.skills, group ? undefined : ['mail', 'collect', 'audit-rows']);
    assert.equal(params.agent_group_name, group ? 'audit' : undefined);
    const event = (event: string, p: object) => socket.send(JSON.stringify({ type: 'event', event,
      payload: { session_id: params.session_id, request_id: id, ...p } }));
    if (params.content.endsWith('void')) {
      deferred.set(params.session_id, { id, answer: params.content });
      return event('chat.processing_status_deferred', {});
    }
    event('chat.final', { content: 'intermediate' });
    event('team.completed', {});
    event('team.completed', { parent_team_id: 'nested' });
    event('chat.final', { content: params.content });
    event('chat.final', { content: 'member', role: 'team_member' });
    event('chat.final', { content: 'foreign', request_id: 'other' });
    event('chat.processing_status', { is_processing: false });
  }));
  const runtime = createNativeJiuwenEvaluationRuntime(join(dir, 'harbor-runner.cjs'));
  const base = { ...input, runtime: { platform: 'openjiuwen' as const, agent: 'jiuwen-ee-' + 'b'.repeat(32) } };
  const results = await Promise.all(['mail', 'audit'].flatMap(name => ['normal', 'duplicate', 'void'].map(async key => {
    const caseId = name + '-' + key;
    const { nativeTrace, teamTrace } = await runtime.execute({ ...base, caseId, prompt: caseId, collaboration: { mode: 'team',
      assetRef: name === 'mail' ? { kind: 'swarm_skill', name, version: '1', roles } : { kind: 'agent_group', name } } });
    assert.equal(nativeTrace.text, caseId);
    if (key === 'void') {
      const spans = teamTrace!.resourceSpans[0].scopeSpans[0].spans;
      const planned = spans[0].attributes.find(a => a.key === 'evaluation.team.roles');
      assert.deepEqual(planned?.value, name === 'mail' ? { stringValue: JSON.stringify(['collector', 'auditor']) } : undefined);
      assert.deepEqual(spans.slice(1).map(s => s.name), ['invoke_agent collector', 'skill collect']);
      assert.equal(spans[2].parentSpanId, spans[1].spanId);
      assert.ok(spans[2].attributes.some(a => a.key === 'tool.status' && 'stringValue' in a.value && a.value.stringValue === 'completed'));
      assert.ok(spans[2].attributes.some(a => a.key === 'agent_insight.skill.binding_unverified' &&
        'boolValue' in a.value && a.value.boolValue === true));
    }
    return nativeTrace;
  })));
  assert.equal(new Set(results.map(r => r.sessionId)).size, 6);
  assert.equal(new Set(results.map(r => r.requestId)).size, 6);
  for (const name of ['disabled', 'mail']) await assert.rejects(runtime.execute({ ...base, collaboration: {
    mode: 'team', assetRef: { kind: 'swarm_skill', name, version: '2' } } }));
  used = 5;
  await assert.rejects(runtime.execute({ ...base, collaboration: {
    mode: 'team', assetRef: { kind: 'agent_group', name: 'audit' } } }),
  { definition: { code: 'DEVICE_JIUWEN_TEAM_LIMIT', category: 'unavailable', retryable: false,
    safeMessage: '九问企业版团队名额已满，请释放空闲团队后重试。' } });
  assert.equal(sessions.size, 6);
  assert.deepEqual([...historyReads.values()].sort(), [2, 3]);
  used = 1;
  const attempt = { ...base, prompt: 'cancel', collaboration: { mode: 'team' as const, assetRef: { kind: 'agent_group' as const, name: 'audit' } } };
  await assert.rejects(runtime.execute(attempt, abort.signal), { name: 'AbortError' });
  assert.ok(acknowledged);
  assert.equal(interrupted, stopped);
  const retry = await runtime.execute({ ...attempt, prompt: 'audit-retry' });
  assert.notEqual(retry.nativeTrace.sessionId, stopped);
  assert.equal(retry.nativeTrace.text, 'audit-retry');
});

test('team skill history exports only the verified file-set digest when both representations agree', () => {
  const body = '---\nname: collect\n---\nprivate body\n';
  const tree = 'collect/\n└── SKILL.md';
  const rendered = body + '\n## Directory layout\n```\n' + tree + '\n```\n';
  const raw = "success=True data={'skill_directory': '/private/collect', 'skill_content': '" +
    body.replaceAll('\n', '\\n') + "', 'directory_tree': ['" + tree.replace('\n', '\\n') + "'], 'directory_tree_truncated': False";
  const row = { team_id: 't', role: 'teammate', member_name: 'collector' };
  function capture(result: string, rendering: string, success = true) {
    const reply = encodeTeamHistory([
      { ...row, timestamp: 1, event_type: 'chat.tool_call', tool_call: {
        name: 'skill_tool', arguments: '{"skill_name":"collect"}', tool_call_id: 'load' } },
      { ...row, timestamp: 2, event_type: 'chat.tool_result', tool_call_id: 'load', truncated: true,
        success, tool_name: 'skill_tool', result, rendered_result: rendering },
    ], { team: 't', traceId: 'a'.repeat(32), rootId: 'b'.repeat(16), request: 'request', session: 'session',
      asset: 'group', source: 'agent_group', prompt: 'test', leaderTime: 3 });
    assert.doesNotMatch(JSON.stringify(reply), /private/);
    return reply!.resourceSpans[0].scopeSpans[0].spans[2].attributes.find(a => a.key === 'evaluation.team.package_digest')?.value;
  }
  assert.deepEqual(capture(raw, rendered), { stringValue: 'sha256:' +
    createHash('sha256').update(JSON.stringify([['SKILL.md', body]])).digest('hex') });
  const shortened = raw.split('directory_tree')[0] + 'directory';
  assert.deepEqual(capture(shortened, rendered), capture(raw, rendered));
  assert.equal(capture(shortened, rendered.slice(0, -6)), undefined);
  assert.equal(capture(raw.replace('└──', '├──'), rendered), undefined);
  assert.equal(capture(raw.split('directory_tree')[0], rendered), undefined);
  assert.equal(capture(raw, rendered.replace('private', 'changed')), undefined);
  assert.equal(capture(raw.replace('False', 'True'), rendered), undefined);
  assert.equal(capture(raw, rendered, false), undefined);
});
