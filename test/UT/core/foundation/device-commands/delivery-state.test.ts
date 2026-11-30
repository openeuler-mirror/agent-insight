import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CallContext } from '../../../../../packages/core/foundation/common/context/call-context';
import type { Envelope } from '../../../../../packages/core/foundation/device-protocol';
import {
  acknowledgeDelivery, finishDelivery, normalizeCommand,
} from '../../../../../packages/core/foundation/device-commands/application/delivery-state-rules';

const context: CallContext = { projectId: 'project-A', principalId: 'principal-A', requestId: 'request-A' };
const envelope: Envelope = {
  messageId: 'command-1',
  type: 'ras.status',
  version: '1',
  correlationId: 'correlation-1',
  payload: { projectId: 'project-A', id: 'body', revision: '1', digest: 'sha256:' + '1'.repeat(64), sizeBytes: 2 },
};
const ack = { messageId: envelope.messageId, receivedDigest: envelope.payload.digest };

test('enqueue fingerprints immutable input and rejects other projects and delivery metadata', () => {
  const prepared = normalizeCommand(context, 'device-A', envelope, 'request-key');
  const payload = { digest: envelope.payload.digest, revision: '1', id: 'body', projectId: 'project-A', sizeBytes: 2 };
  assert.equal(normalizeCommand(context, 'device-A', { ...envelope, payload }, 'request-key').fingerprint, prepared.fingerprint);
  assert.notEqual(normalizeCommand(context, 'device-A', { ...envelope, version: '2' }, 'request-key').fingerprint, prepared.fingerprint);
  assert.throws(() => normalizeCommand(context, 'device-A', { ...envelope, payload: { ...payload, projectId: 'project-B' } }, 'request-key'));
  assert.throws(() => normalizeCommand(context, 'device-A', { ...envelope, attempt: 1 }, 'request-key'));
});

test('a valid receipt is bound to a delivery attempt and the immutable payload digest', () => {
  assert.throws(() => acknowledgeDelivery({ envelope, attempt: 0, state: 'queued' }, ack));
  assert.throws(() => acknowledgeDelivery({ envelope, attempt: 1, state: 'queued' }, { ...ack, receivedDigest: 'different' }));
  const received = acknowledgeDelivery({ envelope, attempt: 1, state: 'queued' }, ack);
  assert.equal(received.state, 'received');
  assert.equal(acknowledgeDelivery(received, ack), received);
});

test('results require receipt, exact terminal retries replay, and changed or foreign artifact results are rejected', () => {
  const queue = { envelope, attempt: 1, state: 'queued' } as const;
  const result = { messageId: envelope.messageId, outcome: 'processed', result: envelope.payload } as const;
  assert.throws(() => finishDelivery(queue, result));
  const received = acknowledgeDelivery(queue, ack);
  assert.throws(() => finishDelivery(received, { ...result, result: { ...result.result, projectId: 'project-B' } }));
  const processed = finishDelivery(received, result);
  assert.equal(processed.state, 'processed');
  assert.equal(finishDelivery(processed, { ...result, result: { ...result.result } }), processed);
  assert.equal(acknowledgeDelivery(processed, ack), processed);
  assert.throws(() => finishDelivery(processed, { ...result, result: { ...result.result, revision: '2' } }));
});

test('fences acknowledgment and result updates to the current delivery attempt', () => {
  const queued = { envelope, attempt: 2, state: 'queued' } as const;
  const result = { messageId: envelope.messageId, outcome: 'processed', result: envelope.payload } as const;
  const stale = (error: unknown) => (error as { definition?: { code: string } }).definition?.code === 'DEVICE_COMMAND_ATTEMPT_STALE';
  assert.throws(() => acknowledgeDelivery(queued, { ...ack, attempt: 1 }), stale);
  assert.throws(() => acknowledgeDelivery(queued, { ...ack, attempt: 0 }),
    (error: unknown) => (error as { definition?: { code: string } }).definition?.code === 'INVALID_DEVICE_COMMAND_ATTEMPT');
  const received = acknowledgeDelivery(queued, { ...ack, attempt: 2 });
  assert.throws(() => finishDelivery(received, { ...result, attempt: 1 }), stale);
  const processed = finishDelivery(received, { ...result, attempt: 2 });
  assert.equal(finishDelivery(processed, { ...result, attempt: 2 }), processed);
  assert.throws(() => finishDelivery(processed, { ...result, attempt: 1 }), stale);
});
