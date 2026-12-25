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
