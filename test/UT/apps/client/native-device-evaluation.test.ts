import { encodeTeamHistory } from '../../../../extensions/observation/agent-runtimes/jiuwen/team-history';
import assert from 'node:assert/strict';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import { createHash, createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { chmod, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { WebSocketServer } from 'ws';
import { nativeHarborPython } from '../../../../apps/client/src/capabilities/execution/harbor-runtime';
import { createNativeXiaoOEvaluationRuntime } from '../../../../apps/client/src/capabilities/execution/native-xiaoo-evaluation';
import { teamCatalog } from '../../../../apps/client/src/capabilities/execution/jiuwen-team-catalog';
import { detectDevicePlatforms } from '../../../../apps/client/src/capabilities/execution/device-platforms';
import { createNativeJiuwenEvaluationRuntime } from '../../../../apps/client/src/capabilities/execution/native-jiuwen-evaluation';
import { jiuwenNoExecutionNodeCode } from '../../../../packages/core/foundation/device-protocol/evaluation-execution';
import { createEvaluationHandler } from '../../../../apps/client/src/handlers/evaluation-execution';

const harbor = async (signal: AbortSignal) => ({
  python: await nativeHarborPython(tmpdir(), signal),
  script: join(process.cwd(), 'extensions/evaluation/benchmarks/harbor/native_trial.py'),
});

const fixture = (archives: string) => async () => ({
  python: 'python3', archives, script: join(process.cwd(), 'test/support/native-trial-fixture.py'),
});

const input = { executionMode: 'harbor' as const, runId: 'run-1', caseId: 'case-1', prompt: 'a local test prompt',
  timeoutMs: 3000, traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) };

const skill = { name: 'order-status', version: 7, files: {
  'SKILL.md': '---\nname: order-status\ndescription: Test orders\n---\nGet status.',
  'scripts/check.sh': 'echo ok',
} };
const unverified = (error: unknown) => error instanceof ApplicationError && error.definition.code === 'DEVICE_SKILL_NOT_VERIFIED';

test('xiaoO returns the isolated collector Trace from the native CLI invocation', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'xiaoo-evaluation-test-'));
  const binary = join(directory, 'xiaoo');
  const original = process.env.XIAOO_CONFIG;
  t.after(() => {
    if (original === undefined) delete process.env.XIAOO_CONFIG;
    else process.env.XIAOO_CONFIG = original;
  });
  process.env.XIAOO_CONFIG = join(directory, 'config.toml');
  await writeFile(process.env.XIAOO_CONFIG, '[skills]\ndirs=["/unrelated"]\n');
  try {
    await writeFile(binary, `#!${process.execPath}
      const args = process.argv.slice(2);
      if (args.includes('--version')) { console.log('1.0.0'); process.exit(0); }
      const prompt = args.find(a => a.startsWith('--prompt='));
      const load = prompt.includes('First call the skill');
      const control = prompt.includes('Control group');
      const fs = require('node:fs');
      if ((load || control) && fs.existsSync(process.env.XIAOO_CONFIG) &&
          fs.readFileSync(process.env.XIAOO_CONFIG,'utf8').includes('/unrelated')) process.exit(6);
      if (load && fs.readFileSync('.xiaoo/skills/order-status/scripts/check.sh','utf8') !== 'echo ok') process.exit(7);
      if (control && fs.existsSync('.xiaoo/skills/order-status')) process.exit(8);
      if (!load && !control && !args.includes('--prompt=a local test prompt') || !args.includes('defaultagent') ||
          (args.includes('--model') && (!args.includes('test-provider') || !args.includes('test-model'))) || process.env.DEVICE_CLIENT_TOKEN) process.exit(3);
      const span = { name:'xiaoo', traceId:'1'.repeat(32), spanId:'2'.repeat(16), startTimeUnixNano:'100', endTimeUnixNano:'300',
        attributes:[{ key:'output', value:{stringValue:'native xiaoO answer'} }] };
      const spans = [span];
      if (load || prompt.endsWith('unexpected')) spans.push({ name: 'skill', spanId: '3'.repeat(16), parentSpanId: span.spanId,
        attributes: Object.entries({ 'gen_ai.tool.name':'skill', 'tool.status':'success',
          'input': JSON.stringify({skill:'order-status'}), 'output': prompt.endsWith('wrong') ? 'old' :
            'Get status.\\n<indicator>skill loaded from .xiaoo/skills/order-status</indicator>' })
          .map(([key,stringValue])=>({key,value:{stringValue}})) });
      fetch(process.env.AGENT_INSIGHT_OTLP_TRACES_URL,{
        method:'POST', headers:{Authorization:'Bearer '+process.env.AGENT_INSIGHT_CAPTURE_TOKEN},
        body:JSON.stringify({resourceSpans:[{scopeSpans:[{spans}]}]})
      }).then(r=>{ if(!r.ok) process.exitCode=4; }).catch(()=>{process.exitCode=5;});
    `);
    await chmod(binary, 0o700);
    const result = await createNativeXiaoOEvaluationRuntime(binary, fixture(directory)).execute({ ...input, runtime: { platform: 'xiaoo', agent: 'xiaoo' }, model: 'test-provider/test-model' });
    assert.equal(result.text, 'native xiaoO answer');
    const command = { ...input, runtime: { platform: 'xiaoo', agent: 'xiaoo' } as const };
    const run = createNativeXiaoOEvaluationRuntime(binary, fixture(directory));
    const loaded = await run.execute({ ...command, skillExecution: { skill } });
    assert.equal(loaded.trace.resourceSpans[0].scopeSpans[0].spans[1].name, 'skill');
    await run.execute({ ...command, skillExecution: { skill: null } });
    await assert.rejects(run.execute({ ...command, prompt: 'wrong', skillExecution: { skill } }), unverified);
    await assert.rejects(run.execute({ ...command, prompt: 'unexpected', skillExecution: { skill: null } }), unverified);
    const installed = await harbor(AbortSignal.timeout(5000)).catch(() => undefined);
    if (installed) {
      const runtime = createNativeXiaoOEvaluationRuntime(binary, async () => ({ ...installed, archives: directory }));
      const trial = await runtime.execute({ ...input, timeoutMs: 15000, model: 'test-provider/test-model', runtime: { platform: 'xiaoo', agent: 'xiaoo' } });
      assert.equal(trial.text, result.text);
      assert.ok('sourceTrial' in trial);
      const defaultModel = await runtime.execute({ ...input, timeoutMs: 15000, runtime: { platform: 'xiaoo', agent: 'xiaoo' } });
      assert.equal(defaultModel.text, result.text);
      const pinned = await runtime.execute({ ...command, timeoutMs: 15000, skillExecution: { skill } });
      assert.equal(pinned.trace.resourceSpans[0].scopeSpans[0].spans[1].name, 'skill');
      await runtime.execute({ ...command, timeoutMs: 15000, skillExecution: { skill: null } });
      assert.ok('sourceTrial' in defaultModel);
    }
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
  const order: string[] = [];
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
    order.push(message.method);
    if (message.method === 'session.create') {
      assert.equal(message.params.persist_session, false);
      send({ type: 'res', id: message.id, ok: true, payload: { session_id: 'ordinary-test-session' } });
    } else if (message.method === 'file.upload_chunk') {
      const { upload_id, target_rel_path, data } = message.params;
      assert.match(target_rel_path, /^agent\/sessions\/ordinary-test-session\/uploads\/[a-z0-9_-]+\/order-status\//);
      const content = Buffer.from(data, 'base64');
      assert.equal(content.toString(), target_rel_path.endsWith('SKILL.md') ? skill.files['SKILL.md'] : skill.files['scripts/check.sh']);
      send({ type: 'res', id: message.id, ok: true, payload: { upload_id, path: '/remote/' + target_rel_path, size: content.length, final: true } });
    } else if (message.method === 'chat.send') {
      assert.equal(message.params.model_name, 'jiuwen-test-model');
      if (message.params.content === 'connection failure') {
        return send({ type: 'event', event: 'chat.error', payload: { session_id: 'ordinary-test-session', error: { message: 'APIConnectionError private-data' } } });
      }
      const prompt = message.params.content as string;
      if (prompt.startsWith('Use only the session Skill')) {
        const file_path = JSON.parse(prompt.match(/file_path ("[^"]+")/)![1]);
        assert.equal(file_path.startsWith('/remote/'), message.id.startsWith('jiuwen-ee-'));
        const common = { session_id: 'ordinary-test-session', request_id: message.id };
        send({ type: 'event', event: 'chat.tool_call', payload: { ...common,
          tool_call: { name: 'read_file', tool_call_id: 'read', arguments: JSON.stringify({ file_path }) } } });
        const content = prompt.endsWith('wrong') ? 'old' : skill.files['SKILL.md'].split('\n').map((line, i) => String(i+1).padStart(6) + '\t' + line).join('\n');
        send({ type: 'event', event: 'chat.tool_result', payload: { ...common,
          ...(prompt.endsWith('skipped') && { request_id: 'other' }),
          tool_name: 'read_file', tool_call_id: 'read', success: true, ...(file_path.startsWith('/remote/')
            ? { rendered_result: content } : { raw_output: { success: true, data: { content, file_path } } }) } });
      } else if (prompt.startsWith('Control group')) {
        if (prompt.endsWith('unexpected')) send({ type: 'event', event: 'chat.tool_call', payload: {
          session_id: 'ordinary-test-session', tool_call: { name: 'skill_tool' } } });
      } else assert.equal(message.params.content, input.prompt);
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
  const native = await createNativeJiuwenEvaluationRuntime(join(dir, 'harbor-runner.cjs'), fixture(dir)).execute({
    ...input, model: 'jiuwen-test-model', runtime: { platform: 'openjiuwen', agent: enterpriseId } });
  assert.ok(native.nativeTrace.requestId?.startsWith(enterpriseId + '_'));
  const command = { ...input, model: 'jiuwen-test-model', runtime: { platform: 'openjiuwen', agent: 'jiuwenswarm' } as const };
  const expected = { name: skill.name, version: skill.version, contentSha256: createHash('sha256').update(skill.files['SKILL.md']).digest('hex') };
  const run = createNativeJiuwenEvaluationRuntime(join(dir, 'harbor-runner.cjs'), fixture(dir));
  for (const agent of ['jiuwenswarm', enterpriseId]) {
    const target = { ...command, runtime: { ...command.runtime, agent } };
    assert.deepEqual((await run.execute({ ...target, skillExecution: { skill } })).nativeTrace.skillEvidence, expected);
    assert.equal((await run.execute({ ...target, skillExecution: { skill: null } })).nativeTrace.skillEvidence, null);
  }
  for (const prompt of ['wrong', 'skipped']) await assert.rejects(run.execute({ ...command, prompt, skillExecution: { skill } }), unverified);
  await assert.rejects(run.execute({ ...command, prompt: 'unexpected', skillExecution: { skill: null } }), unverified);
  const result = await createNativeJiuwenEvaluationRuntime(undefined, fixture(dir)).execute({ ...input, model: 'jiuwen-test-model',
    runtime: { platform: 'openjiuwen', agent: 'jiuwenswarm' } });
  await assert.rejects(createNativeJiuwenEvaluationRuntime(undefined, fixture(dir)).execute({ ...input, model: 'jiuwen-test-model', prompt: 'connection failure',
    runtime: { platform: 'openjiuwen', agent: 'jiuwenswarm' } }), error =>
    error instanceof ApplicationError && error.definition.code === 'DEVICE_MODEL_CONNECTION_FAILED' && !error.message.includes('private-data'));
  const installed = await harbor(AbortSignal.timeout(5000)).catch(() => undefined);
  if (installed) {
    const runtime = createNativeJiuwenEvaluationRuntime(join(dir, 'harbor-runner.cjs'), async () => ({ ...installed, archives: dir }));
    for (const agent of ['jiuwenswarm', enterpriseId]) {
      const trial = await runtime.execute({ ...input, timeoutMs: 15000, model: 'jiuwen-test-model', runtime: { platform: 'openjiuwen', agent } });
      assert.equal(trial.nativeTrace.text, result.nativeTrace.text);
      const pinned = await runtime.execute({ ...command, timeoutMs: 15000, runtime: { ...command.runtime, agent }, skillExecution: { skill } });
      assert.deepEqual(pinned.nativeTrace.skillEvidence, expected);
      assert.ok('sourceTrial' in trial);
    }
  }
  assert.ok(result.sourceTrial);
  assert.deepEqual(result.nativeTrace, { sessionId: 'ordinary-test-session', text: 'native Jiuwen answer' });

  // Use the real Python relay client against a local receiver. The device key stays in Node.
  const cfg = { url: 'http://127.0.0.1:3002', projectId: 'default' };
  const key = createHmac('sha256', 'device-key').update('jiuwen-trace-v1\n' + cfg.url + '/v1/projects/default').digest('hex');
  const route = createHash('sha256').update(key).digest('hex');
  let rejectRoute = false;
  const relay = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    assert.equal(req.url, '/trace');
    assert.equal(req.headers.authorization, 'Bearer ' + 'c'.repeat(32));
    assert.deepEqual(JSON.parse(raw), { session: 'ordinary-test-session', traceRoute: route,
      traceProof: createHmac('sha256', key).update('ordinary-test-session').digest('hex') });
    order.push('registered');
    res.end(JSON.stringify(rejectRoute ? {} : { traceRoute: route }));
  });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  t.after(() => { relay.close(); });
  const addr = relay.address();
  assert.ok(addr && typeof addr !== 'string');
  const file = join(dir, 'harbor-enterprise.json');
  await writeFile(file, JSON.stringify({ clientToken: 'c'.repeat(32), url: 'http://127.0.0.1:' + addr.port }), { mode: 0o600 });
  await symlink(join(process.cwd(), 'extensions/evaluation/benchmarks/harbor/enterprise_rail'), join(dir, 'enterprise_rail'));
  for (const [name, value] of Object.entries({ AGENT_INSIGHT_HARBOR_ENTERPRISE_CONFIG: file,
    AGENT_INSIGHT_JIUWEN_TRACE_ROUTING: '1', DEVICE_HARBOR_CAPTURE_KEY: 'device-key' })) {
    const saved = process.env[name];
    process.env[name] = value;
    t.after(() => { if (saved === undefined) delete process.env[name]; else process.env[name] = saved; });
  }
  const routed = createNativeJiuwenEvaluationRuntime(join(dir, 'harbor-runner.cjs'), fixture(dir), cfg);
  const enterprise = { ...command, runtime: { ...command.runtime, agent: enterpriseId } };
  for (const item of [enterprise, { ...enterprise, skillExecution: { skill } }, { ...enterprise, skillExecution: { skill: null } }]) {
    order.length = 0;
    await routed.execute(item);
    assert.deepEqual(order.slice(0, 2), ['session.create', 'registered']);
    assert.equal(order.at(-1), 'chat.send');
  }
  rejectRoute = true;
  order.length = 0;
  await assert.rejects(routed.execute(enterprise));
  assert.deepEqual(order, ['session.create', 'registered']);
  order.length = 0;
  await routed.execute(command);
  assert.deepEqual(order, ['session.create', 'chat.send']);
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
  const runtime = createNativeJiuwenEvaluationRuntime(join(directory, 'harbor-runner.cjs'), fixture(directory));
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
      type: 'evaluation.execute', version: '5', payload: { id: 'artifact', projectId: 'default', revision: '1', digest: 'test', sizeBytes: 0 },
      input: { ...input, runtime: { platform: 'openjiuwen', agent: 'jiuwen-ee-' + 'a'.repeat(32) } } });
    assert.equal(result.outcome, 'failed');
    assert.equal(result.error.code, expectedCode);
    if (expectedCode === jiuwenNoExecutionNodeCode) assert.equal(result.error.message, '九问企业版暂无可用执行节点。');
  }
});

test('enterprise directory retains independent successful replies and only caches a missing kind for five minutes', async t => {
  const gateway = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(gateway, 'listening');
  t.after(() => { for (const client of gateway.clients) client.terminate(); gateway.close(); });
  const address = gateway.address();
  assert.ok(address && typeof address !== 'string');
  const destination = { url: 'ws://127.0.0.1:' + address.port + '/ws' };
  const requests: string[] = [];
  let state = 'ready';
  gateway.on('connection', socket => socket.on('message', raw => {
    const { method, id } = JSON.parse(raw.toString());
    requests.push(method);
    const reply = (payload: unknown) => socket.send(JSON.stringify({ type: 'res', id, ok: true, payload }));
    if (method === 'team.quota.get') return reply({ teams: { used: 1, limit: 5 } });
    if (method === 'skills.list' && state.startsWith('many')) {
      const skills = Array.from({ length: 64 }, (_, i) => ({ name: 'skill-' + i, skill_type: 'swarm_skill' }));
      const send = () => reply({ skills });
      return state === 'many-late' ? setTimeout(send, 20) : send();
    }
    if (method === 'skills.list') return reply({ skills: [{ name: 'dispatch', skill_type: 'swarm_skill' }] });
    if (state === 'timeout') return;
    if (state === 'forbidden') return socket.send(JSON.stringify({ type: 'res', id, ok: false, error: { code: 'FORBIDDEN' } }));
    if (state === 'error') return socket.send(JSON.stringify({ type: 'res', id, ok: false }));
    reply({ agentGroups: state === 'empty' ? [] : [{ id: 'quality', installed: true }] });
  }));
  const probe = (previous?: Awaited<ReturnType<typeof teamCatalog>>) =>
    teamCatalog(destination, AbortSignal.timeout(400), { previous });
  const full = await probe();
  assert.equal(full.teamAssets.length, 2);
  const initial = full.teamSync.agent_group;
  assert.ok(initial.state === 'ready');
  state = 'timeout';
  const partial = await probe();
  assert.deepEqual(partial.teamAssets.map(a => a.name), ['dispatch']);
  assert.equal(partial.teamSync.agent_group.state, 'failed');
  assert.equal(partial.teamQuota?.used, 1);
  const cached = await probe(full);
  assert.deepEqual(cached.teamAssets, full.teamAssets);
  assert.deepEqual(cached.teamSync.agent_group, { state: 'cached', observedAt: initial.observedAt });
  state = 'error';
  const retry = await probe(cached);
  assert.deepEqual(retry.teamSync.agent_group, cached.teamSync.agent_group);
  retry.teamSync.agent_group = { state: 'cached', observedAt: Date.now() - 300_000 };
  assert.deepEqual((await probe(retry)).teamAssets, partial.teamAssets);
  state = 'empty';
  const empty = await probe(full);
  assert.equal(empty.teamSync.agent_group.state, 'ready');
  assert.deepEqual(empty.teamAssets, partial.teamAssets);
  state = 'forbidden';
  const denied = await probe(full);
  assert.deepEqual(denied.teamAssets, []);
  assert.equal(denied.teamQuota, undefined);
  state = 'error';
  assert.deepEqual((await probe(denied)).teamAssets, partial.teamAssets);
  requests.length = 0;
  const checked = await teamCatalog(destination, AbortSignal.timeout(1000), { required: 'swarm_skill' });
  assert.deepEqual(checked.teamAssets, partial.teamAssets);
  assert.deepEqual(requests, ['skills.list', 'team.quota.get']);

  state = 'many';
  const limited = await probe();
  assert.equal(limited.teamAssets.length, 64);
  assert.equal(limited.teamAssets.at(-1)?.name, 'quality');
  const status = limited.teamSync.swarm_skill;
  assert.ok(status.state === 'ready');
  assert.equal(status.total, 64);
  state = 'many-late';
  assert.deepEqual((await probe()).teamAssets, limited.teamAssets);
  assert.equal((await teamCatalog(destination, AbortSignal.timeout(1000), { required: 'swarm_skill' })).teamAssets.length, 64);
  state = 'error';

  // The next discovery is a different authorized bot. Its failed group query must not import this bot's cached group.
  const dir = await mkdtemp(join(tmpdir(), 'team-discovery-test-'));
  const old = { ...process.env };
  t.after(async () => {
    for (const key of ['AGENT_INSIGHT_JIUWEN_ENTERPRISE_CONFIG', 'AGENT_INSIGHT_JIUWEN_WS_URL']) {
      if (old[key] === undefined) delete process.env[key]; else process.env[key] = old[key];
    }
    await rm(dir, { recursive: true, force: true });
  });
  const controller = join(dir, 'enterprise-control.cjs');
  const bot = 'jiuwen-ee-' + 'a'.repeat(32);
  await writeFile(controller, `exports.enterpriseWs = {
    refresh: async () => ({agentCatalog: [{id:'${bot}',models:['model'],label:'bot',ready:true}]}),
    resolve: async () => (${JSON.stringify(destination)})
  };`);
  process.env.AGENT_INSIGHT_JIUWEN_ENTERPRISE_CONFIG = controller;
  process.env.AGENT_INSIGHT_JIUWEN_WS_URL = 'disabled';
  const discover = async (id: string) => {
    const platforms = await detectDevicePlatforms(undefined, undefined, join(dir, 'job.py'),
      [{ id: 'openjiuwen', evaluationAgents: [{ ...full, id, models: ['model'], label: 'bot' }] }]);
    return platforms.find(p => p.id === 'openjiuwen')?.evaluationAgents?.[0];
  };
  assert.equal((await discover(bot))?.teamSync?.agent_group.state, 'cached');
  const other = await discover('jiuwen-ee-' + 'b'.repeat(32));
  assert.equal(other?.teamSync?.agent_group.state, 'failed');
  assert.deepEqual(other?.teamAssets, partial.teamAssets);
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
  const uploads = new Map<string, string>();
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
    if (method === 'file.upload_chunk') {
      assert.equal(Buffer.from(params.data, 'base64').toString(), 'Private revision');
      const path = '/test/' + params.target_rel_path;
      assert.ok(path.includes('/sessions/' + params.session_id + '/uploads/'));
      uploads.set(params.session_id, path);
      return reply({ path, upload_id: id, final: true, size: 16 });
    }
    if (method === 'team.history.get') {
      const answer = deferred.get(params.session_id)?.answer;
      if (answer === 'audit-disconnect-void') return socket.close();
      if (answer === 'audit-large-void') return reply({ session_id: params.session_id, records: ['x'.repeat(1_100_000)] });
      if (answer === 'audit-unavailable-void') return socket.send(JSON.stringify({ type: 'res', id, ok: false }));
      if (answer === 'audit-loop-void' || (answer === 'audit-pages-void' && !params.cursor)) {
        return reply({ session_id: params.session_id, has_more: true, next_cursor: 'second', records: [] });
      }
      if (answer === 'audit-pages-void') assert.equal(params.cursor, 'second');
      const count = historyReads.get(params.session_id) ?? 0;
      historyReads.set(params.session_id, count + 1);
      if (count === 0) return reply({ session_id: params.session_id, records: [] });
      const row = { team_id: 'outer', role: 'teammate', member_name: 'collector' };
      const file_path = uploads.get(params.session_id);
      if (file_path) return reply({ session_id: params.session_id, records: [
        { ...row, timestamp: 1, event_type: 'chat.tool_call', tool_call: {
          name: 'read_file', arguments: { file_path }, tool_call_id: 'read' } },
        { ...row, timestamp: 1.5, event_type: 'chat.tool_result', tool_call_id: 'read', tool_name: 'read_file',
          success: true, rendered_result: 'Private revision' },
        { ...row, timestamp: 1.7, member_name: 'auditor' },
      ] });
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
    if (uploads.has(params.session_id)) assert.ok(params.content.includes(uploads.get(params.session_id)));
    const group = params.content.includes('audit-');
    assert.deepEqual(params.skills, group ? undefined : ['mail', 'collect', 'audit-rows']);
    assert.equal(params.agent_group_name, group ? 'audit' : undefined);
    const event = (event: string, p: object) => socket.send(JSON.stringify({ type: 'event', event,
      payload: { session_id: params.session_id, request_id: id, ...p } }));
    if (params.content.endsWith('void') || uploads.has(params.session_id)) {
      deferred.set(params.session_id, { id, answer: uploads.has(params.session_id) ? 'trial output' : params.content });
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
  const runtime = createNativeJiuwenEvaluationRuntime(join(dir, 'harbor-runner.cjs'), async () => assert.fail('Team execution must not start Harbor'));
  const base = { ...input, executionMode: undefined, runtime: { platform: 'openjiuwen' as const, agent: 'jiuwen-ee-' + 'b'.repeat(32) } };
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
  for (const assetRef of [{ kind: 'agent_group', name: 'audit' }, { kind: 'swarm_skill', name: 'mail', version: '1', roles }] as const) {
    const { teamTrace } = await runtime.execute({ ...base, prompt: assetRef.name + '-void', collaboration: {
      mode: 'team', assetRef, trial: { member: 'collector', skill: {
        name: 'collect', version: 1, files: { 'SKILL.md': 'Private revision' } } } } });
    const root = teamTrace!.resourceSpans[0].scopeSpans[0].spans[0];
    assert.deepEqual(root.attributes.find(a => a.key === 'evaluation.team.trial.member')?.value, { stringValue: 'collector' });
    assert.ok(root.attributes.find(a => a.key === 'evaluation.team.trial.digest'));
  }
  assert.equal(uploads.size, 2);
  const attempt = { ...base, prompt: 'cancel', collaboration: { mode: 'team' as const, assetRef: { kind: 'agent_group' as const, name: 'audit' } } };
  await assert.rejects(runtime.execute(attempt, abort.signal), { name: 'AbortError' });
  assert.ok(acknowledged);
  assert.equal(interrupted, stopped);
  const retry = await runtime.execute({ ...attempt, prompt: 'audit-retry' });
  assert.notEqual(retry.nativeTrace.sessionId, stopped);
  assert.equal(retry.nativeTrace.text, 'audit-retry');
  for (const prompt of ['audit-disconnect-void', 'audit-large-void', 'audit-unavailable-void', 'audit-loop-void']) {
    const { nativeTrace, teamTrace } = await runtime.execute({ ...attempt, prompt });
    assert.equal(nativeTrace.text, prompt);
    assert.equal(nativeTrace.teamEvidence, 'unavailable');
    assert.equal(teamTrace, undefined);
  }
  const paged = await runtime.execute({ ...attempt, prompt: 'audit-pages-void' });
  assert.ok(paged.teamTrace);
  const long = 'audit-' + '中'.repeat(18_000);
  for (const prompt of [long.slice(0, 15999), long.slice(0, 16000), long.slice(0, 16001), long, long + '-void']) {
    const result = await runtime.execute({ ...attempt, prompt });
    assert.equal(result.nativeTrace.text, prompt);
    assert.equal(!!result.teamTrace, prompt.endsWith('void'));
  }
  const execute = createEvaluationHandler({ execute: async () => ({
    nativeTrace: { ...retry.nativeTrace, text: '中'.repeat(180_000) },
  }) }, { clientId: 'test-client' });
  const oversized = await execute({ messageId: 'command-1', attempt: 1, correlationId: input.runId,
    type: 'evaluation.execute', version: '6', payload: { id: 'artifact', projectId: 'default', revision: '1', digest: 'test', sizeBytes: 0 },
    input: attempt });
  assert.equal(oversized.outcome, 'failed');
  assert.equal(oversized.error.code, 'DEVICE_JIUWEN_OUTPUT_TOO_LARGE');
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
