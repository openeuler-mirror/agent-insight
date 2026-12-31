import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { createDeviceCommandWorker, openDeviceCommandSpool } from '../../../../apps/client/src/bootstrap/device-command-worker';
import { DeviceRequestError } from '../../../../apps/client/src/communication/device-request';
import { validateDeviceSocketCommand } from '../../../../apps/client/src/communication/evaluation-websocket';
import { createEvaluationCommandHandler, createEvaluationHandler } from '../../../../apps/client/src/handlers/evaluation-execution';
import { evaluationCapabilities, type DeviceEvaluationCommand, type DeviceEvaluationResult } from '../../../../packages/core/foundation/device-protocol/evaluation-execution';

const input = {
  executionMode: 'harbor' as const, runId: 'run-1', caseId: 'case-1', traceId: '1'.repeat(32), spanId: '2'.repeat(16),
  prompt: 'Return the answer with spaces preserved.', timeoutMs: 1000,
};
const sourceTrial = { result: {}, manifest: [], answerSha256: '1'.repeat(64) };
const digest = 'sha256:' + createHash('sha256').update(JSON.stringify(input)).digest('hex');
const command: DeviceEvaluationCommand = {
  type: 'evaluation.execute', version: '5', messageId: 'message-1', correlationId: input.runId,
  attempt: 1, payload: { projectId: 'project', id: 'payload-id', revision: 'revision', digest, sizeBytes: Buffer.byteLength(JSON.stringify(input)) },
  input,
};

function createWorker(
  spool: Awaited<ReturnType<typeof openDeviceCommandSpool>>,
  callbacks: {
    receive(): Promise<DeviceEvaluationCommand>;
    ack(command: DeviceEvaluationCommand): Promise<'received' | 'processed' | void>;
    upload(result: DeviceEvaluationResult): Promise<void>;
  },
  execute: (command: DeviceEvaluationCommand) => Promise<DeviceEvaluationResult>,
) {
  const handler = createEvaluationCommandHandler({ async execute() { assert.fail('unexpected execution'); } }, { clientId: 'device-test' }, { multiTurn: false, skillSnapshot: false });
  return createDeviceCommandWorker(spool, {
    receive: callbacks.receive,
    cancelSignal: () => new AbortController().signal,
    async ack(command) { return await callbacks.ack(command as DeviceEvaluationCommand) ?? 'received'; },
    async upload(_command, result) { await callbacks.upload(result as DeviceEvaluationResult); return 'processed'; },
  }, [{ ...handler, execute: command => execute(command as DeviceEvaluationCommand) }]);
}

test('persists the command before acknowledgement and resumes upload without running again', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'insight-device-worker-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let deliveries = 0;
  let executions = 0;
  const spool = await openDeviceCommandSpool(dir, 'fixture');
  const channel = {
    async receive() { assert.equal(deliveries++, 0); return command; },
    async ack(received: DeviceEvaluationCommand) {
      const record = (await spool.pending())[0];
      assert.equal(received.messageId, record.command.messageId);
      assert.equal(record.command.payload.digest, digest);
    },
    async upload(result: DeviceEvaluationResult) {
      const record = (await spool.pending())[0];
      assert.deepEqual(result, record.result);
      if (executions === 1 && deliveries === 1) {
        deliveries++;
        throw new Error('response lost');
      }
    },
  };
  async function workerResult(received: DeviceEvaluationCommand) {
    executions++;
    return {
      messageId: received.messageId, attempt: received.attempt, outcome: 'processed' as const,
      trace: { resourceSpans: [] },
    };
  }
  const worker = createWorker(spool, channel, workerResult);
  await assert.rejects(worker.work());
  assert.equal(executions, 1);
  assert.ok((await spool.pending())[0].result);

  const restored = await openDeviceCommandSpool(dir, 'fixture');
  assert.equal(await createWorker(restored, channel, workerResult).work(), true);
  assert.equal(executions, 1);
  assert.deepEqual(await restored.pending(), []);
  const legacy = { ...command, version: '3' };
  const saved = { messageId: command.messageId, attempt: command.attempt, outcome: 'processed' as const, trace: {} };
  await restored.save({ command: legacy, started: true, result: saved });
  const recovered: DeviceEvaluationResult[] = [];
  const drain = createWorker(restored, {
    async receive() { assert.fail('must finish draining first'); },
    async ack(delivery) { assert.equal(delivery.version, '5'); },
    async upload(result) { recovered.push(result); },
  }, async () => assert.fail('old commands must never launch an agent'));
  await drain.work();
  assert.deepEqual(recovered, [saved]);
  await restored.save({ command: legacy, started: true });
  await drain.work();
  assert.equal(recovered[1].outcome, 'failed');
  assert.deepEqual(await restored.pending(), []);
  await assert.rejects(readFile(dir + '/fixture/message-1.json'), { code: 'ENOENT' });
});

test('executes two opted-in ordinary commands concurrently on the same client', { timeout: 4000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'insight-parallel-device-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const commands = ['first', 'second'].map(id => {
    const payload = { ...input, caseId: id, parallelCases: true as const };
    const bytes = Buffer.from(JSON.stringify(payload));
    return { ...command, messageId: id, input: payload, payload: { ...command.payload,
      digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'), sizeBytes: bytes.length } };
  });
  const bothStarted = Promise.withResolvers<void>();
  const active = new Set<string>();
  const uploaded: string[] = [];
  const errors: unknown[] = [];
  const worker = createWorker(await openDeviceCommandSpool(dir, 'fixture'), {
    async receive() { return commands.shift()!; },
    async ack() { return 'received'; },
    async upload(result) { uploaded.push(result.messageId); },
  }, async ({ messageId, attempt }) => {
    active.add(messageId);
    if (active.size === 2) bothStarted.resolve();
    await bothStarted.promise;
    active.delete(messageId);
    return { messageId, attempt, outcome: 'processed', trace: { resourceSpans: [] } };
  });
  const signal = new AbortController().signal;
  const report = (error: unknown) => { errors.push(error); return false; };
  await worker.work(signal, 'standard', signal, report);
  await worker.work(signal, 'standard', signal, report);
  await worker.waitForIdle();
  assert.deepEqual(errors, []);
  assert.deepEqual(uploaded.sort(), ['first', 'second']);
});

test('replays a stored result under a renewed attempt using identical Trace bytes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'insight-device-worker-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const spool = await openDeviceCommandSpool(dir, 'fixture');
  const trace = { resourceSpans: [{ scopeSpans: [] }] };
  await spool.save({ command, result: { messageId: command.messageId, attempt: 1, outcome: 'processed', trace } });
  let polls = 0;
  const current = { ...command, attempt: 2 };
  const worker = createWorker(spool, {
    async receive() { polls++; return current; },
    async ack(delivery) {
      if (delivery.attempt === 1) throw new DeviceRequestError(409, 'DEVICE_COMMAND_ATTEMPT_STALE');
      assert.equal(delivery.attempt, 2);
    },
    async upload(result) {
      assert.deepEqual(result, { messageId: command.messageId, attempt: 2, outcome: 'processed', trace });
    },
  }, async () => { throw new Error('must not execute the same command again'); });
  assert.equal(await worker.work(), true);
  assert.equal(polls, 1);
  assert.deepEqual(await spool.pending(), []);
});

function nativeTrace(stages = 3) {
  const root = 'b'.repeat(16);
  const child = 'c'.repeat(16);
  const time = { startTimeUnixNano: '1000000', endTimeUnixNano: '2000000' };
  const unit = { traceId: 'a'.repeat(32), ...time, attributes: [] };
  return { resourceSpans: [{
    resource: { attributes: [] },
    scopeSpans: [{ scope: { name: 'agent-insight.opencode' }, spans: [
      { ...unit, spanId: root, name: 'invoke_agent build' },
      { ...unit, spanId: child, parentSpanId: root, name: 'invoke_agent explore' },
      { ...unit, spanId: 'd'.repeat(16), parentSpanId: child, name: 'read' },
    ].slice(0, stages) }],
  }] };
}

test('rejects a changed command and correlates a native parent/child Trace without altering output', async () => {
  assert.throws(() => validateDeviceSocketCommand({ ...command, input: { ...input, prompt: 'mismatch' } }, 'project'), /DEVICE_COMMAND_DIGEST_MISMATCH/);
  assert.throws(() => validateDeviceSocketCommand(command, 'foreign-project'), /DEVICE_COMMAND_INVALID/);
  const restricted = createEvaluationCommandHandler({ async execute() { assert.fail('unsupported input reached the agent'); } },
    { clientId: 'device-test' }, { skillSnapshot: false, multiTurn: false });
  const team = createEvaluationCommandHandler({ async execute() { assert.fail('invalid team command reached the agent'); } },
    { clientId: 'device-test' }, '6');
  const cluster = { ...command, version: '6', input: { ...input, executionMode: undefined,
    runtime: { platform: 'openjiuwen', agent: 'jiuwen-ee-' + 'a'.repeat(32) },
    collaboration: { mode: 'team', assetRef: { kind: 'agent_group', name: 'audit' } } } };
  for (const invalid of [command, { ...cluster, version: '5' }, { ...command, version: '6' },
    { ...cluster, input: { ...cluster.input, executionMode: 'harbor' } },
    { ...cluster, input: { ...cluster.input, skillExecution: { skill: null } } }]) {
    const result = await team.execute(invalid) as DeviceEvaluationResult;
    assert.equal(result.outcome, 'failed');
    assert.equal(result.error.code, 'DEVICE_COMMAND_INVALID');
  }
  const named = { ...input, runtime: { platform: 'opencode', agent: 'build' } };
  for (const [platform, agent, flag] of [['opencode', 'build', 'skillSnapshot'], ['xiaoo', 'xiaoo', 'xiaooSkillSnapshot'], ['openjiuwen', 'jiuwenswarm', 'jiuwenSkillSnapshot']]) {
    const device = { ...command, input: { ...input, runtime: { platform, agent }, skillExecution: { skill: null } } };
    for (const supported of [false, true]) {
      const handler = createEvaluationCommandHandler({ async execute() {
        assert.equal(supported, true);
        return { sourceTrial, text: 'answer', trace: nativeTrace() };
      } }, { clientId: 'device-test' }, { skillSnapshot: true, multiTurn: false, [flag]: supported });
      assert.equal(evaluationCapabilities(handler.capability.inventory).parallelSkillCases, true);
      const result = await handler.execute(device) as DeviceEvaluationResult;
      const parallel = await handler.execute({ ...device, input: { ...device.input, parallelCases: true } }) as DeviceEvaluationResult;
      assert.equal(parallel.outcome, result.outcome);
      assert.equal(result.outcome, supported ? 'processed' : 'failed');
      if (result.outcome === 'failed') assert.equal(result.error.code, 'DEVICE_COMMAND_INVALID');
    }
  }
  for (const rejected of [
    ...['1', '2', '3', '4'].map(version => ({ ...command, version })),
    cluster,
    { ...command, input: { ...input, collaboration: cluster.input.collaboration } },
    { ...command, input: { ...named, executionMode: 'legacy' } },
    { ...command, input: { ...named, skillExecution: { skill: null } } },
    { ...command, input: { ...named, conversation: { version: 1, turns: [
      { id: 'first', input: input.prompt }, { id: 'second', input: 'Continue' },
    ] } } },
  ]) {
    const result = await restricted.execute(rejected) as DeviceEvaluationResult;
    assert.equal(result.outcome, 'failed');
    assert.equal(result.error.code, 'DEVICE_COMMAND_INVALID');
  }
  const handler = createEvaluationHandler({
    async execute(args) {
      assert.equal(args.prompt, input.prompt);
      return { sourceTrial, text: ' fixture answer \n', trace: nativeTrace() };
    },
  }, { clientId: 'device-test' });
  const result = await handler(command);
  assert.equal(result.outcome, 'processed');
  if (result.outcome !== 'processed') throw new Error('unexpected failure');
  const trace = result.trace as { resourceSpans: { scopeSpans: { spans: {
    traceId: string; spanId: string; parentSpanId?: string; name: string; startTimeUnixNano: string;
    attributes: { key: string; value: { stringValue: string } }[];
  }[] }[] }[] };
  const [root, child, tool] = trace.resourceSpans[0].scopeSpans[0].spans;
  assert.ok([root, child, tool].every(span => span.traceId === input.traceId));
  assert.equal(root.spanId, input.spanId);
  assert.equal(root.startTimeUnixNano, '1000000');
  assert.equal(child.parentSpanId, root.spanId);
  assert.equal(tool.parentSpanId, child.spanId);
  assert.equal(tool.name, 'read');
  assert.deepEqual(Object.fromEntries(root.attributes.map(attribute => [attribute.key, attribute.value.stringValue])), {
    output: ' fixture answer \n', 'evaluation.run_id': input.runId, 'evaluation.case_id': input.caseId, 'device.id': 'device-test',
  });
});

test('the local spool lock rejects a second worker and can be acquired again after release', {
  skip: process.platform !== 'darwin' && process.platform !== 'linux',
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'insight-device-worker-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const spool = await openDeviceCommandSpool(dir, 'fixture');
  const lock = await spool.lock();
  try {
    await assert.rejects(spool.lock(), /DEVICE_CLIENT_ALREADY_RUNNING/);
  } finally {
    await lock.release();
  }
  const second = await spool.lock();
  await second.release();
});

test('runs the model pinned in an advanced device command', async () => {
  let selectedModel: string | undefined;
  const handle = createEvaluationHandler({
    async execute(args) {
      assert.equal(args.timeoutMs, 3_600_000);
      selectedModel = args.model;
      return { sourceTrial, text: 'done', trace: nativeTrace(1) };
    },
  }, { clientId: 'device-test' });
  const result = await handle({ ...command, input: { ...input, timeoutMs: 3_600_000, model: 'local/selected' } });
  assert.equal(result.outcome, 'processed');
  assert.equal(selectedModel, 'local/selected');
});

test('durably stores a device evaluation result larger than one MiB', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'insight-device-worker-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const spool = await openDeviceCommandSpool(dir, 'fixture');
  const result = { messageId: command.messageId, attempt: 1, outcome: 'processed' as const, trace: { content: 'x'.repeat(1_100_000) } };
  await spool.save({ command, result });
  assert.deepEqual((await spool.pending())[0].result, result);
});

test('a command interrupted after starting is reported without executing its tools again', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'insight-device-worker-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const spool = await openDeviceCommandSpool(dir, 'fixture');
  let deliveries = 0;
  const channel = {
    async receive() { assert.equal(deliveries++, 0); return command; },
    async ack() {},
    async upload(result: DeviceEvaluationResult) {
      assert.equal(result.outcome, 'failed');
      if (result.outcome === 'failed') assert.equal(result.error.code, 'DEVICE_EVALUATION_INTERRUPTED');
    },
  };
  await assert.rejects(createWorker(spool, channel, async () => { throw new Error('process stopped'); }).work(), /process stopped/);
  const restored = await openDeviceCommandSpool(dir, 'fixture');
  assert.equal(await createWorker(restored, channel, async () => { throw new Error('unexpected repeat'); }).work(), true);
  assert.deepEqual(await restored.pending(), []);
});

test('a permanently rejected Trace becomes a terminal device failure', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'insight-device-worker-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const spool = await openDeviceCommandSpool(dir, 'fixture');
  const results: string[] = [];
  const worker = createWorker(spool, {
    async receive() { return command; },
    async ack() {},
    async upload(result) {
      results.push(result.outcome);
      if (result.outcome === 'processed') throw new DeviceRequestError(400, 'DEVICE_TRACE_INVALID');
      assert.equal(result.error.code, 'DEVICE_TRACE_INVALID');
      assert.deepEqual((await spool.pending())[0].result, result);
    },
  }, async () => ({ messageId: command.messageId, attempt: 1, outcome: 'processed', trace: nativeTrace() }));
  assert.equal(await worker.work(), true);
  assert.deepEqual(results, ['processed', 'failed']);
  assert.deepEqual(await spool.pending(), []);
});

test('reports a Trace whose Span count exceeds the inbox limit before uploading', async () => {
  const trace = nativeTrace(1);
  const spans = trace.resourceSpans[0].scopeSpans[0].spans;
  const root = spans[0];
  for (let i = 1; i <= 1024; i++) {
    spans.push({ ...root, spanId: i.toString(16).padStart(16, '0'), parentSpanId: root.spanId });
  }
  const handle = createEvaluationHandler({ async execute() { return { sourceTrial, text: 'done', trace }; } }, { clientId: 'device-test' });
  const result = await handle(command);
  assert.equal(result.outcome, 'failed');
  if (result.outcome === 'failed') assert.equal(result.error.code, 'DEVICE_EVALUATION_TRACE_TOO_LARGE');
});

test('does not execute a completed command again after its local record has been removed', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'insight-device-worker-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const spool = await openDeviceCommandSpool(dir, 'fixture');
  let executions = 0;
  let completed = false;
  const worker = createWorker(spool, {
    async receive() { return command; },
    async ack(): Promise<'processed' | 'received'> { return completed ? 'processed' : 'received'; },
    async upload() { completed = true; },
  }, async () => {
    executions++;
    return { messageId: command.messageId, attempt: command.attempt, outcome: 'processed', trace: nativeTrace() };
  });
  assert.equal(await worker.work(), true);
  assert.deepEqual(await spool.pending(), []);
  assert.equal(await worker.work(), true);
  assert.equal(executions, 1);
  assert.deepEqual(await spool.pending(), []);
});
