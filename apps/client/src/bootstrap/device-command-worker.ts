import { maximumDeviceEvaluationResultBytes } from '../../../../packages/core/foundation/device-protocol/evaluation-execution';
import type { DeviceSocketCapability, DeviceSocketCommand, DeviceSocketState } from '../../../../packages/core/foundation/device-protocol/schemas/socket';
import { DeviceRequestError } from '../communication/device-request';
import { openDeviceSpool } from '../communication/device-spool';

export interface DeviceCommandHandler {
  readonly capability: DeviceSocketCapability;
  execute(command: DeviceSocketCommand, signal?: AbortSignal): Promise<unknown>;
  resume?(command: DeviceSocketCommand, signal?: AbortSignal): Promise<unknown>;
  interrupted?(command: DeviceSocketCommand): unknown;
  cancelled(command: DeviceSocketCommand): unknown | Promise<unknown>;
  settled?(command: DeviceSocketCommand): Promise<void>;
  fenced?(command: DeviceSocketCommand, error: DeviceRequestError): Promise<boolean>;
  rebind?(command: DeviceSocketCommand, result: unknown): unknown;
  rejected?(command: DeviceSocketCommand, result: unknown, error: DeviceRequestError): unknown;
}

interface StoredCommand {
  readonly command: DeviceSocketCommand;
  readonly started?: boolean;
  readonly result?: unknown;
}

interface DeviceCommandChannel {
  receive(signal?: AbortSignal): Promise<DeviceSocketCommand>;
  cancelSignal(command: DeviceSocketCommand): AbortSignal;
  maintain?(command: DeviceSocketCommand, signal: AbortSignal): Promise<void>;
  ack(command: DeviceSocketCommand, signal?: AbortSignal): Promise<DeviceSocketState>;
  upload(command: DeviceSocketCommand, result: unknown, signal?: AbortSignal): Promise<DeviceSocketState>;
}

export function openDeviceCommandSpool(root: string, scope: string) {
  return openDeviceSpool<StoredCommand>(root, scope, maximumDeviceEvaluationResultBytes + 256 * 1024);
}

const key = ({ type, version }: Pick<DeviceSocketCommand, 'type' | 'version'>) => type + ':' + version;

export function createDeviceCommandWorker(
  spool: Awaited<ReturnType<typeof openDeviceCommandSpool>>, channel: DeviceCommandChannel, handlers: readonly DeviceCommandHandler[],
) {
  const registered = new Map(handlers.map(handler => [key(handler.capability), handler]));

  async function process(record: StoredCommand, handler: DeviceCommandHandler, signal?: AbortSignal) {
    const { command } = record;
    signal?.throwIfAborted();
    const cancel = channel.cancelSignal(command);
    try {
      const acknowledgement = await channel.ack(command, signal);
      if (acknowledgement !== 'received') {
        await handler.settled?.(command);
        await spool.remove(command.messageId);
        return true;
      }
      let result = record.result;
      if (cancel.aborted || result === undefined) {
        if (cancel.aborted) result = await handler.cancelled(command);
        else if (record.started && !handler.resume) result = handler.interrupted?.(command);
        else {
          await spool.save({ command, started: true });
          const lease = new AbortController();
          const completed = new AbortController();
          const runSignal = AbortSignal.any([lease.signal, cancel, ...(signal ? [signal] : [])]);
          const monitor = channel.maintain?.(command, completed.signal).catch(error => lease.abort(error));
          try {
            if (!runSignal.aborted) {
              try { result = await (record.started ? handler.resume! : handler.execute)(command, runSignal); }
              catch (error) { if (!runSignal.aborted) throw error; }
            }
          } finally {
            completed.abort();
            await monitor;
          }
          signal?.throwIfAborted();
          if (cancel.aborted) result = await handler.cancelled(command);
          else lease.signal.throwIfAborted();
        }
        if (result === undefined) throw new Error('DEVICE_COMMAND_RESULT_MISSING');
        await spool.save({ command, started: true, result });
      }
      let receipt: DeviceSocketState;
      try {
        receipt = await channel.upload(command, result, signal);
      } catch (error) {
        const fallback = error instanceof DeviceRequestError && [400, 413, 422].includes(error.status) &&
          handler.rejected?.(command, result, error);
        if (!fallback) throw error;
        await spool.save({ command, started: true, result: fallback });
        receipt = await channel.upload(command, fallback, signal);
      }
      if (receipt === 'received') throw new Error('DEVICE_COMMAND_RESULT_NOT_ACCEPTED');
      await handler.settled?.(command);
      await spool.remove(command.messageId);
      return true;
    } catch (error) {
      if (error instanceof DeviceRequestError && ['DEVICE_COMMAND_ATTEMPT_STALE', 'FAULT_LEASE_INVALID', 'BENCHMARK_DEVICE_ATTEMPT_STALE'].includes(error.code)) return false;
      if (error instanceof DeviceRequestError && await handler.fenced?.(command, error)) {
        await spool.archive(command.messageId);
        return true;
      }
      if (error instanceof DeviceRequestError && error.code === 'DEVICE_COMMAND_RESULT_CONFLICT') await spool.remove(command.messageId);
      throw error;
    }
  }

  return {
    async work(signal?: AbortSignal) {
      for (const record of await spool.pending()) {
        const handler = registered.get(key(record.command));
        if (handler && await process(record, handler, signal)) return true;
      }
      const command = await channel.receive(signal);
      const handler = registered.get(key(command));
      if (!handler) throw new Error('DEVICE_COMMAND_UNSUPPORTED');
      const previous = await spool.read(command.messageId);
      if (previous && (previous.command.payload.digest !== command.payload.digest || key(previous.command) !== key(command))) {
        throw new Error('DEVICE_COMMAND_DIGEST_MISMATCH');
      }
      if (previous && previous.command.attempt > command.attempt) return false;
      const result = previous?.result !== undefined && handler.rebind ? handler.rebind(command, previous.result) : previous?.result;
      const record = { command, started: previous?.started, result };
      await spool.save(record);
      return process(record, handler, signal);
    },
  };
}
