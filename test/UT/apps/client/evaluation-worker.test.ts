import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { createEvaluationWorker } from '../../../../apps/client/src/bootstrap/evaluation-worker';
import { DeviceRequestError, validateCommand } from '../../../../apps/client/src/communication/evaluation-channel';
import { openEvaluationSpool } from '../../../../apps/client/src/communication/evaluation-spool';
import { createEvaluationHandler } from '../../../../apps/client/src/handlers/evaluation-execution';
import type { DeviceEvaluationCommand } from '../../../../packages/core/foundation/device-protocol/evaluation-execution';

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

test('rejects a changed command before acknowledgement and uses exact Agent output in the Trace', async () => {
  assert.throws(() => validateCommand({ ...command, input: { ...input, prompt: 'mismatch' } }, 'project'), /DEVICE_COMMAND_DIGEST_MISMATCH/);
  assert.throws(() => validateCommand(command, 'foreign-project'), /DEVICE_COMMAND_INVALID/);
  const handler = createEvaluationHandler({
    key: 'opencode', version: '1.0.0',
    async run(_context, args) {
      assert.equal(args.prompt, input.prompt);
      return { text: ' fixture answer \n', artifacts: [] };
    },
  }, { projectId: 'project', clientId: 'device-test' });
  const result = await handler(command);
  assert.equal(result.outcome, 'processed');
  if (result.outcome !== 'processed') throw new Error('unexpected failure');
  const trace = result.trace as { resourceSpans: { scopeSpans: { spans: {
    traceId: string; spanId: string; startTimeUnixNano: string; endTimeUnixNano: string;
    attributes: { key: string; value: { stringValue: string } }[];
  }[] }[] }[] };
  const [span] = trace.resourceSpans[0].scopeSpans[0].spans;
  assert.equal(span.traceId, input.traceId);
  assert.equal(span.spanId, input.spanId);
  assert.ok(BigInt(span.endTimeUnixNano) >= BigInt(span.startTimeUnixNano));
  assert.equal(span.attributes.find(attribute => attribute.key === 'output')?.value.stringValue, ' fixture answer \n');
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
    key: 'opencode', version: '1.0.0',
    async run(_context, args) {
      selectedModel = args.model;
      return { text: 'done', artifacts: [] };
    },
  }, { projectId: 'project', clientId: 'device-test' });
  const result = await handle({ ...command, input: { ...input, model: 'local/selected' } });
  assert.equal(result.outcome, 'processed');
  assert.equal(selectedModel, 'local/selected');
});
