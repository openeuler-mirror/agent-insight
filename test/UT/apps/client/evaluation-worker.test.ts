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
import type { DeviceEvaluationCommand, DeviceEvaluationResult } from '../../../../packages/core/foundation/device-protocol/evaluation-execution';

const input = {
  runId: 'run-1', caseId: 'case-1', traceId: '1'.repeat(32), spanId: '2'.repeat(16),
  prompt: 'Return the answer with spaces preserved.', timeoutMs: 1000,
};
const digest = 'sha256:' + createHash('sha256').update(JSON.stringify(input)).digest('hex');
const command: DeviceEvaluationCommand = {
  type: 'evaluation.execute', version: '1', messageId: 'message-1', correlationId: input.runId,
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
  const handler = createEvaluationCommandHandler({ async execute() { assert.fail('unexpected execution'); } }, { clientId: 'device-test' });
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
  const handler = createEvaluationHandler({
    async execute(args) {
      assert.equal(args.prompt, input.prompt);
      return { text: ' fixture answer \n', trace: nativeTrace() };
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
      return { text: 'done', trace: nativeTrace(1) };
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
  const handle = createEvaluationHandler({ async execute() { return { text: 'done', trace }; } }, { clientId: 'device-test' });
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
