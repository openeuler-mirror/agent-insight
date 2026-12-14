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
