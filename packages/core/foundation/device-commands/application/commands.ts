import type { CallContext } from '../../common/context/call-context';
import type {
  Delivery, DeviceCommandAck, DeviceCommandKind, DeviceCommandDeliveryService, DeviceCommandResult, DeviceCommandService,
} from '../device-command-service';
import { commandError } from '../device-command-errors';
import { normalizeCommand, validateIdentifier } from './delivery-state-rules';
import type { NewCommand, StoredDelivery } from './delivery-state-rules';

export interface DeviceCommandRecords {
  enqueue(context: CallContext, clientId: string, input: NewCommand): Promise<string>;
  read(context: CallContext, clientId: string, messageId: string): Promise<StoredDelivery | undefined>;
  claim(context: CallContext, clientId: string, leaseMs: number, kind?: DeviceCommandKind): Promise<StoredDelivery | undefined>;
  acknowledge(context: CallContext, clientId: string, messageId: string, ack: DeviceCommandAck): Promise<StoredDelivery>;
  complete(context: CallContext, clientId: string, messageId: string, result: DeviceCommandResult): Promise<StoredDelivery>;
}

export type AuthorizeDeviceCommand = (
  context: CallContext, clientId: string, operation: 'enqueue' | 'read' | 'deliver',
) => Promise<void>;

export function requireDelivery(record: StoredDelivery | undefined): StoredDelivery {
  if (!record) throw commandError('DEVICE_COMMAND_NOT_FOUND', 'not-found', '命令不存在。');
  return record;
}

function receipt(record: StoredDelivery): Delivery {
  const messageId = record.envelope.messageId;
  if ('result' in record) {
    if (record.result.outcome === 'failed') return { messageId, state: 'failed', error: record.result.error };
    return { messageId, state: 'processed', ...(record.result.result && { result: record.result.result }) };
  }
  return { messageId, state: record.state, ...(record.resultSaved && { resultSaved: true }) };
}

export function createDeviceCommands(
  records: DeviceCommandRecords,
  authorize: AuthorizeDeviceCommand,
  leaseMs: number,
): DeviceCommandService & DeviceCommandDeliveryService {
  if (!Number.isInteger(leaseMs) || leaseMs < 100 || leaseMs > 300_000) throw new RangeError('Invalid command delivery lease');

  async function check(context: CallContext, clientId: string, operation: Parameters<AuthorizeDeviceCommand>[2], messageId?: string) {
    validateIdentifier(context.projectId);
    validateIdentifier(clientId);
    if (messageId !== undefined) validateIdentifier(messageId);
    await authorize(context, clientId, operation);
  }

  return {
    async enqueue(context, clientId, input, key) {
      await check(context, clientId, 'enqueue');
      return { id: await records.enqueue(context, clientId, normalizeCommand(context, clientId, input, key)) };
    },
    async getReceipt(context, clientId, messageId) {
      await check(context, clientId, 'read', messageId);
      return receipt(requireDelivery(await records.read(context, clientId, messageId)));
    },
    async claimNext(context, clientId, kind) {
      await check(context, clientId, 'deliver');
      const claimed = await records.claim(context, clientId, leaseMs, kind);
      return claimed ? { ...claimed.envelope, attempt: claimed.attempt } : null;
    },
    async getCommand(context, clientId, messageId) {
      await check(context, clientId, 'deliver', messageId);
      const record = requireDelivery(await records.read(context, clientId, messageId));
      return { ...record.envelope, attempt: record.attempt };
    },
    async acknowledge(context, clientId, messageId, input) {
      await check(context, clientId, 'deliver', messageId);
      return receipt(await records.acknowledge(context, clientId, messageId, input));
    },
    async complete(context, clientId, messageId, input) {
      await check(context, clientId, 'deliver', messageId);
      return receipt(await records.complete(context, clientId, messageId, input));
    },
  };
}
