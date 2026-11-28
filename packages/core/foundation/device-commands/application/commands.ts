import type { CallContext } from '../../common/context/call-context';
import type { Ack, Envelope, HandlerResult } from '../../device-protocol';
import type { Delivery, DeviceCommandDeliveryService, DeviceCommandService } from '../device-command-service';
import { commandError, normalizeCommand, validateIdentifier } from './delivery-state-rules';
import type { NewCommand, StoredDelivery } from './delivery-state-rules';

export interface DeviceCommandRecords {
  enqueue(context: CallContext, clientId: string, input: NewCommand): Promise<string>;
  read(context: CallContext, clientId: string, messageId: string): Promise<StoredDelivery | undefined>;
  claim(context: CallContext, clientId: string, leaseMs: number): Promise<StoredDelivery | undefined>;
  acknowledge(context: CallContext, clientId: string, messageId: string, ack: Ack): Promise<StoredDelivery>;
  complete(context: CallContext, clientId: string, messageId: string, result: HandlerResult): Promise<StoredDelivery>;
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
  if ('result' in record && record.result.outcome === 'failed') {
    return { messageId, state: 'failed', error: record.result.error };
  }
  if (record.state === 'failed') throw new Error('Missing command error');
  return { messageId, state: record.state };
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
    async claimNext(context, clientId) {
      await check(context, clientId, 'deliver');
      const claimed = await records.claim(context, clientId, leaseMs);
      return claimed ? { ...claimed.envelope, attempt: claimed.attempt } : null;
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
