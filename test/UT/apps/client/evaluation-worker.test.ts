import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { createEvaluationWorker } from '../../../../apps/client/src/bootstrap/evaluation-worker';
import { openDeviceCommandSpool } from '../../../../apps/client/src/bootstrap/device-command-worker';
import { DeviceRequestError, validateCommand } from '../../../../apps/client/src/communication/evaluation-channel';
import { openEvaluationSpool } from '../../../../apps/client/src/communication/evaluation-spool';
import { createEvaluationHandler } from '../../../../apps/client/src/handlers/evaluation-execution';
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

test('persists the command before acknowledgement and resumes upload without running again', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'insight-device-worker-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let deliveries = 0;
  let executions = 0;
  const spool = await openEvaluationSpool(dir, 'fixture');
  const channel = {
    async poll() { return deliveries++ === 0 ? [command] : []; },
    async ack(received: DeviceEvaluationCommand) {
      const record = (await spool.pending())[0];
      assert.equal(received.messageId, record.command.messageId);
      assert.equal(record.command.payload.digest, digest);
    },
    async upload(result: Awaited<ReturnType<typeof workerResult>>) {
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
  const worker = createEvaluationWorker(spool, channel, workerResult);
  await assert.rejects(worker.work());
  assert.equal(executions, 1);
  assert.ok((await spool.pending())[0].result);

  const restored = await openEvaluationSpool(dir, 'fixture');
  assert.equal(await createEvaluationWorker(restored, channel, workerResult).work(), true);
  assert.equal(executions, 1);
  assert.deepEqual(await restored.pending(), []);
  await assert.rejects(readFile(dir + '/fixture/message-1.json'), { code: 'ENOENT' });
});

test('replays a stored result under a renewed attempt using identical Trace bytes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'insight-device-worker-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const spool = await openEvaluationSpool(dir, 'fixture');
  const trace = { resourceSpans: [{ scopeSpans: [] }] };
  await spool.save({ command, result: { messageId: command.messageId, attempt: 1, outcome: 'processed', trace } });
  let polls = 0;
  const current = { ...command, attempt: 2 };
  const worker = createEvaluationWorker(spool, {
    async poll() { polls++; return [current]; },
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
  assert.throws(() => validateCommand({ ...command, input: { ...input, prompt: 'mismatch' } }, 'project'), /DEVICE_COMMAND_DIGEST_MISMATCH/);
  assert.throws(() => validateCommand(command, 'foreign-project'), /DEVICE_COMMAND_INVALID/);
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
  const spool = await openEvaluationSpool(dir, 'fixture');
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
      selectedModel = args.model;
      return { text: 'done', trace: nativeTrace(1) };
    },
  }, { clientId: 'device-test' });
  const result = await handle({ ...command, input: { ...input, model: 'local/selected' } });
  assert.equal(result.outcome, 'processed');
  assert.equal(selectedModel, 'local/selected');
});

test('durably stores a device evaluation result larger than one MiB', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'insight-device-worker-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const spool = await openEvaluationSpool(dir, 'fixture');
  const result = { messageId: command.messageId, attempt: 1, outcome: 'processed' as const, trace: { content: 'x'.repeat(1_100_000) } };
  await spool.save({ command, result });
  assert.deepEqual((await spool.pending())[0].result, result);
});

test('a command interrupted after starting is reported without executing its tools again', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'insight-device-worker-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const spool = await openEvaluationSpool(dir, 'fixture');
  let deliveries = 0;
  const channel = {
    async poll() { return deliveries++ === 0 ? [command] : []; },
    async ack() {},
    async upload(result: DeviceEvaluationResult) {
      assert.equal(result.outcome, 'failed');
      if (result.outcome === 'failed') assert.equal(result.error.code, 'DEVICE_EVALUATION_INTERRUPTED');
    },
  };
  await assert.rejects(createEvaluationWorker(spool, channel, async () => { throw new Error('process stopped'); }).work(), /process stopped/);
  const restored = await openEvaluationSpool(dir, 'fixture');
  assert.equal(await createEvaluationWorker(restored, channel, async () => { throw new Error('unexpected repeat'); }).work(), true);
  assert.deepEqual(await restored.pending(), []);
});

test('a permanently rejected Trace becomes a terminal device failure', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'insight-device-worker-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const spool = await openEvaluationSpool(dir, 'fixture');
  const results: string[] = [];
  const worker = createEvaluationWorker(spool, {
    async poll() { return [command]; },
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
  const spool = await openEvaluationSpool(dir, 'fixture');
  let executions = 0;
  let completed = false;
  const worker = createEvaluationWorker(spool, {
    async poll() { return [command]; },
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

test('the one-shot evaluation compatibility path leaves resident fault records for the shared channel', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'insight-device-worker-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const shared = await openDeviceCommandSpool(dir, 'fixture');
  await shared.save({ command: { ...command, messageId: 'fault-remaining', type: 'fault.execute' },
    started: true, result: { sessionTaskId: 'ses_old' } });
  const spool = await openEvaluationSpool(dir, 'fixture');
  const worker = createEvaluationWorker(spool, { async poll() { return []; },
    async ack() { assert.fail('must not ACK a fault record on the evaluation REST endpoint'); },
    async upload() { assert.fail('must not upload a fault result on the evaluation REST endpoint'); },
  }, async () => { throw new Error('must not execute a fault on the evaluation REST endpoint'); });
  assert.equal(await worker.work(), false);
  assert.ok(await shared.read('fault-remaining'));
});
