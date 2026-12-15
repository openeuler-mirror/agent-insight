import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createDeviceCommandWorker, openDeviceCommandSpool } from '../../../../apps/client/src/bootstrap/device-command-worker';
import { DeviceRequestError } from '../../../../apps/client/src/communication/device-request';
import type { DeviceSocketCommand } from '../../../../packages/core/foundation/device-protocol/schemas/socket';

const fault: DeviceSocketCommand = { messageId: 'fault-1', type: 'fault.execute', version: '1', correlationId: 'sample', attempt: 1,
  input: { fault: 'loop' }, payload: { projectId: 'default', id: 'asset', revision: '1', sizeBytes: 16, digest: 'stable' } };

test('persists fault output before RESULT and replays it after the lease changes without repeating execution', async t => {
  const home = await mkdtemp(join(tmpdir(), 'insight-device-command-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const spool = await openDeviceCommandSpool(home, 'test');
  let delivered = fault;
  let executions = 0;
  let lostResult = true;
  const result = { sessionTaskId: 'ses_fixture' };
  const channel = {
    async receive() { return delivered; },
    cancelSignal() { return new AbortController().signal; },
    async ack(command: DeviceSocketCommand) {
      const record = await spool.read(command.messageId);
      assert.ok(record);
      assert.equal(record.command.attempt, command.attempt);
      if (command.attempt !== delivered.attempt) throw new DeviceRequestError(409, 'FAULT_LEASE_INVALID');
      return 'received' as const;
    },
    async upload(command: DeviceSocketCommand, value: unknown) {
      assert.deepEqual((await spool.read(command.messageId))?.result, result);
      assert.deepEqual(value, result);
      if (lostResult) { lostResult = false; throw new Error('lost result'); }
      assert.equal(command.attempt, 2);
      return 'processed' as const;
    },
  };
  const handler = { capability: { type: fault.type, version: fault.version },
    async execute() { executions++; return result; }, interrupted: () => ({ error: 'interrupted' }), cancelled: () => ({ stopped: true }) };
  await assert.rejects(createDeviceCommandWorker(spool, channel, [handler]).work(), /lost result/);
  delivered = { ...fault, attempt: 2 };
  assert.equal(await createDeviceCommandWorker(await openDeviceCommandSpool(home, 'test'), channel, [handler]).work(), true);
  assert.equal(executions, 1);
  assert.deepEqual(await spool.pending(), []);
});

test('cancels an active fault trial and publishes stopped after local execution ends', async t => {
  const home = await mkdtemp(join(tmpdir(), 'insight-device-command-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const spool = await openDeviceCommandSpool(home, 'test');
  const stop = new AbortController();
  let ended = false;
  const worker = createDeviceCommandWorker(spool, {
    async receive() { return fault; },
    cancelSignal() { return stop.signal; },
    async ack() { return 'received'; },
    async upload(command, value) {
      assert.equal(ended, true);
      assert.deepEqual((await spool.read(command.messageId))?.result, { stopped: true });
      assert.deepEqual(value, { stopped: true });
      return 'processed';
    },
  }, [{ capability: { type: fault.type, version: '1' },
    async execute(_command, signal) {
      stop.abort();
      assert.equal(signal?.aborted, true);
      ended = true;
      signal?.throwIfAborted();
    }, interrupted: () => ({ error: 'interrupted' }), cancelled: () => ({ stopped: true }),
  }]);
  assert.equal(await worker.work(), true);
});

test('a cancellation replay overrides a saved result before the server accepts it', async t => {
  const home = await mkdtemp(join(tmpdir(), 'insight-device-command-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const spool = await openDeviceCommandSpool(home, 'test');
  await spool.save({ command: fault, started: true, result: { sessionTaskId: 'ses_saved' } });
  const stop = new AbortController();
  const worker = createDeviceCommandWorker(spool, {
    async receive() { throw new Error('must not request additional work'); },
    cancelSignal() { return stop.signal; },
    async ack() { stop.abort(); return 'received'; },
    async upload(command, value) {
      assert.deepEqual((await spool.read(command.messageId))?.result, { stopped: true });
      assert.deepEqual(value, { stopped: true });
      return 'processed';
    },
  }, [{ capability: { type: fault.type, version: '1' },
    async execute() { throw new Error('must not repeat execution'); }, interrupted: () => ({ error: 'interrupted' }), cancelled: () => ({ stopped: true }),
  }]);
  assert.equal(await worker.work(), true);
});
