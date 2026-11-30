import { hasStorageUniqueConflict } from '../../storage/transaction-failure';
import type { CallContext } from '../../common/context/call-context';
import type { Envelope, HandlerResult } from '../../device-protocol';
import { registerTransactions } from '../../storage/operation-host';
import { defineStatement as statement } from '../../storage/statements';
import type { TransactionRunner, WriteSession } from '../../storage/storage-interfaces/transaction-session';
import { requireDelivery } from '../application/commands';
import type { DeviceCommandRecords } from '../application/commands';
import { acknowledgeDelivery, finishDelivery, staleAttempt } from '../application/delivery-state-rules';
import { commandError } from '../device-command-errors';
import type { NewCommand, StoredDelivery } from '../application/delivery-state-rules';

interface Scope { projectId: string; clientId: string }
interface Identity extends Scope { messageId: string }
interface Row {
  message_id: string;
  request_key: string;
  fingerprint: string;
  envelope: string;
  state: StoredDelivery['state'];
  attempt: number;
  result: string | null;
}

const fields = 'message_id, request_key, fingerprint, envelope, state, attempt, result';
const inScope = 'project_id = $1 AND client_id = $2';
const inIdentity = inScope + ' AND message_id = $3';

const insertCommand = statement<'write', Scope & NewCommand, Row>(
  'write', 'device-commands.enqueue',
  `INSERT INTO device_command_deliveries (project_id, client_id, message_id, request_key, fingerprint, envelope)
   VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${fields}`,
  input => [input.projectId, input.clientId, input.envelope.messageId, input.key, input.fingerprint, JSON.stringify(input.envelope)],
);

const readKey = statement<'read', Scope & { key: string }, Row>(
  'read', 'device-commands.read-idempotency-key',
  `SELECT ${fields} FROM device_command_deliveries WHERE ${inScope} AND request_key = $3`,
  input => [input.projectId, input.clientId, input.key],
);

const readMessage = statement<'read', Identity, Row>(
  'read', 'device-commands.read-message',
  `SELECT ${fields} FROM device_command_deliveries WHERE ${inIdentity}`,
  input => [input.projectId, input.clientId, input.messageId],
);

const lockMessage = statement<'lock', Identity, Row>(
  'lock', 'device-commands.lock-message',
  `SELECT ${fields} FROM device_command_deliveries WHERE ${inIdentity}`,
  input => [input.projectId, input.clientId, input.messageId],
);

const eligible = `${inScope} AND state = 'queued' AND (lease_until IS NULL OR lease_until <= clock_timestamp())`;
const claimMessage = statement<'write', Scope & { leaseMs: number }, Row>(
  'write', 'device-commands.claim-message', `UPDATE device_command_deliveries
    SET attempt = attempt + 1, lease_until = clock_timestamp() + ($3::integer * interval '1 millisecond')
    WHERE ${eligible} AND message_id = (
      SELECT message_id FROM device_command_deliveries WHERE ${eligible} ORDER BY queued_at, message_id LIMIT 1
    ) RETURNING ${fields}`,
  input => [input.projectId, input.clientId, input.leaseMs],
);

const saveTransition = statement<'write', Identity & StoredDelivery & { requireActiveLease: boolean }, never>(
  'write', 'device-commands.save-transition',
  `UPDATE device_command_deliveries SET state = $4, result = $5, lease_until = NULL
   WHERE ${inIdentity} AND (NOT $6::boolean OR lease_until > clock_timestamp())`,
  input => [
    input.projectId, input.clientId, input.messageId, input.state,
    'result' in input ? JSON.stringify(input.result) : null, input.requireActiveLease,
  ],
);

function fromRow(row: Row | undefined): StoredDelivery | undefined {
  if (!row) return undefined;
  const envelope = JSON.parse(row.envelope) as Envelope;
  const { attempt, state } = row;
  if (state === 'processed' || state === 'failed') {
    if (row.result === null) throw new Error('Missing stored command result');
    const result = JSON.parse(row.result) as HandlerResult;
    if (result.outcome !== state) throw new Error('Stored command result state mismatch');
    return { envelope, attempt, state, result };
  }
  return { envelope, attempt, state };
}

function scoped(context: CallContext, clientId: string): Scope {
  return { projectId: context.projectId, clientId };
}

/** 装配时仅交给 DeviceCommandService，服务负责核验调用者与设备身份。 */
export function createDeviceCommandRecords(runner: TransactionRunner<CallContext>): DeviceCommandRecords {
  const operations = registerTransactions(runner, 'project', 'foundation.device-commands');
  const runTransition = operations.transaction('transition', async (
    session, _context, identity: Identity, apply: (previous: StoredDelivery) => StoredDelivery,
    requireActiveLease: boolean,
  ) => {
    const previous = requireDelivery(fromRow((await session.lockRows(lockMessage, identity, 'exclusive'))[0]));
    const next = apply(previous);
    if (next !== previous) {
      const updated = await session.execute(saveTransition, { ...identity, ...next, requireActiveLease });
      if (updated.affectedRows !== 1) throw staleAttempt();
    }
    return next;
  });
  const runEnqueue = operations.transaction('enqueue', async (session, _context, scopedInput: Scope & NewCommand) => {
    const inserted = (await session.execute(insertCommand, scopedInput)).rows[0];
    if (!inserted) throw new Error('Missing inserted device command');
    return inserted.message_id;
  });
  const runEnqueueReadIdempotencyKey = operations.snapshot('enqueue-read-idempotency-key', async (
    session, _context, scopedInput: Scope & NewCommand,
  ) => (await session.query(readKey, scopedInput))[0]);
  const runRead = operations.snapshot('read', async (
    session, context, clientId: string, messageId: string,
  ) => fromRow((await session.query(readMessage, { ...scoped(context, clientId), messageId }))[0]));
  const runClaim = operations.transaction('claim', async (
    session, context, clientId: string, leaseMs: number,
  ) => fromRow((await session.execute(claimMessage, { ...scoped(context, clientId), leaseMs })).rows[0]));

  async function transition(
    context: CallContext,
    clientId: string,
    messageId: string,
    apply: (previous: StoredDelivery) => StoredDelivery,
    requireActiveLease = false,
  ): Promise<StoredDelivery> {
    const identity = { ...scoped(context, clientId), messageId };
    return runTransition(context, identity, apply, requireActiveLease);
  }

  return {
    async enqueue(context, clientId, input) {
      const scopedInput = { ...scoped(context, clientId), ...input };
      try {
        return await runEnqueue(context, scopedInput);
      } catch (error) {
        if (!hasStorageUniqueConflict(error)) throw error;
        const existing = await runEnqueueReadIdempotencyKey(context, scopedInput);
        if (existing?.fingerprint === input.fingerprint) return existing.message_id;
        throw commandError('DEVICE_COMMAND_ENQUEUE_CONFLICT', 'conflict', '幂等键或命令标识已被不同的请求使用。');
      }
    },
    read(context, clientId, messageId) {
      return runRead(context, clientId, messageId);
    },
    claim(context, clientId, leaseMs) {
      return runClaim(context, clientId, leaseMs);
    },
    acknowledge(context, clientId, messageId, ack) {
      return transition(context, clientId, messageId, previous => acknowledgeDelivery(previous, ack), ack.attempt !== undefined);
    },
    complete(context, clientId, messageId, result) {
      return transition(context, clientId, messageId, previous => finishDelivery(previous, result));
    },
  };
}
