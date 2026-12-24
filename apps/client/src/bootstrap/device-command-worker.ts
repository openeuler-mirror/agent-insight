import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { deviceBenchmarkKind } from '../../../../packages/core/foundation/device-protocol/benchmark-execution';
import { deviceEvaluationKind, harborDeviceEvaluationVersion, maximumDeviceEvaluationResultBytes } from '../../../../packages/core/foundation/device-protocol/evaluation-execution';
import type { DeviceCommandLane, DeviceSocketCapability, DeviceSocketCommand, DeviceSocketState } from '../../../../packages/core/foundation/device-protocol/schemas/socket';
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
  receive(signal?: AbortSignal, lane?: DeviceCommandLane): Promise<DeviceSocketCommand>;
  release?(command: DeviceSocketCommand): void;
  cancelSignal(command: DeviceSocketCommand): AbortSignal;
  maintain?(command: DeviceSocketCommand, signal: AbortSignal): Promise<void>;
  ack(command: DeviceSocketCommand, signal?: AbortSignal): Promise<DeviceSocketState>;
  progress?(command: DeviceSocketCommand, progress: unknown, signal?: AbortSignal): Promise<DeviceSocketState>;
  upload(command: DeviceSocketCommand, result: unknown, signal?: AbortSignal): Promise<DeviceSocketState>;
}

export function openDeviceCommandSpool(root: string, scope: string) {
  return openDeviceSpool<StoredCommand>(root, scope, maximumDeviceEvaluationResultBytes + 256 * 1024);
}

function commandLane(command: DeviceSocketCommand): DeviceCommandLane {
  const input = command.input;
  if (command.type === deviceBenchmarkKind && input && typeof input === 'object' && 'kind' in input &&
    (input.kind === 'harbor-job' || input.kind === 'harbor-prepare')) return 'harbor';
  return 'standard';
}

const key = ({ type, version }: Pick<DeviceSocketCommand, 'type' | 'version'>) => type + ':' + version;

export function createDeviceCommandWorker(
  spool: Awaited<ReturnType<typeof openDeviceCommandSpool>>, channel: DeviceCommandChannel, handlers: readonly DeviceCommandHandler[],
) {
  const running = new Map<string, Promise<void>>();
  const ordinary = new Set<Promise<void>>();
  // The socket accepts at most two full-size result frames at a time.
  let uploadSlots = 2;
  const waitingUploads: Array<() => void> = [];

  async function uploadAnswer(upload: () => Promise<void>) {
    if (uploadSlots) uploadSlots--;
    else await new Promise<void>(resolve => waitingUploads.push(resolve));
    try { await upload(); }
    finally {
      const next = waitingUploads.shift();
      if (next) next();
      else uploadSlots++;
    }
  }

  let harborRecovered = false;
  const registered = new Map(handlers.map(handler => [key(handler.capability), handler]));

  async function process(record: StoredCommand, handler: DeviceCommandHandler, signal?: AbortSignal, waitForParallel = false, saved?: () => void) {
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
          const lease = new AbortController();
          const completed = new AbortController();
          const runSignal = AbortSignal.any([lease.signal, cancel, ...(signal ? [signal] : [])]);
          const monitor = channel.maintain?.(command, completed.signal).catch(error => lease.abort(error));
          try {
            if (waitForParallel) await Promise.all(ordinary);
            if (!runSignal.aborted) {
              await spool.save({ command, started: true });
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
      // A saved result can be replayed without invoking the agent again. The
      // progress hint is optional, the RESULT receipt still governs spool removal.
      if (saved) {
        saved();
        await channel.progress?.(command, 'answer_saved', signal).catch(() => undefined);
        signal?.throwIfAborted();
      }
      const upload = async () => {
        signal?.throwIfAborted();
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
      };
      if (saved) await uploadAnswer(upload);
      else await upload();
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

  async function receive(signal?: AbortSignal, lane?: DeviceCommandLane) {
    const command = await channel.receive(signal, lane);
    if (lane && commandLane(command) !== lane) {
      channel.release?.(command);
      throw new Error('DEVICE_COMMAND_UNSUPPORTED');
    }
    return command;
  }

  async function store(command: DeviceSocketCommand, handler: DeviceCommandHandler) {
    const previous = await spool.read(command.messageId);
    if (previous && (previous.command.payload.digest !== command.payload.digest || key(previous.command) !== key(command))) {
      throw new Error('DEVICE_COMMAND_DIGEST_MISMATCH');
    }
    if (previous && previous.command.attempt > command.attempt) return;
    const result = previous?.result !== undefined && handler.rebind ? handler.rebind(command, previous.result) : previous?.result;
    const record = { command, started: previous?.started, result };
    await spool.save(record);
    return record;
  }

  function handlerFor(command: DeviceSocketCommand) {
    const handler = registered.get(key(command));
    if (!handler) {
      channel.release?.(command);
      throw new Error('DEVICE_COMMAND_UNSUPPORTED');
    }
    return handler;
  }

  function startBackground(command: DeviceSocketCommand, delivered: boolean, signal: AbortSignal, onError: (error: unknown) => boolean,
    waitForParallel = false, saved?: () => void) {
    const handler = handlerFor(command);
    // A redelivery can replace a stale attempt only after its local workspace is released.
    const current = running.get(command.messageId);
    const work = (current ?? Promise.resolve()).then(async () => {
      let backoff = 1000;
      while (!signal.aborted) {
        try {
          const record = delivered ? await store(command, handler) : await spool.read(command.messageId);
          delivered = false;
          if (record) await process(record, handler, signal, waitForParallel, saved);
          return;
        } catch (error) {
          if (signal.aborted || !onError(error)) return;
          await delay(backoff, undefined, { signal }).catch(() => undefined);
          backoff = Math.min(backoff * 2, 30_000);
        }
      }
    }).finally(() => {
      channel.release?.(command);
      if (running.get(command.messageId) === work) running.delete(command.messageId);
    });
    running.set(command.messageId, work);
    return work;
  }

  return {
    async work(signal?: AbortSignal, lane?: DeviceCommandLane, receiving = signal, report?: (error: unknown) => boolean) {
      receiving?.throwIfAborted();
      const startOrdinary = async (command: DeviceSocketCommand, delivered: boolean) => {
        const input = command.input;
        if (!report || !signal || command.type !== deviceEvaluationKind || !input || typeof input !== 'object') return false;
        const parallel = 'parallelCases' in input && input.parallelCases === true;
        const detach = command.version === harborDeviceEvaluationVersion &&
          'reportAnswerSaved' in input && input.reportAnswerSaved === true;
        if (!parallel && !detach) return false;
        const answering = new Promise<void>(resolve => {
          const work = startBackground(command, delivered, signal, report, !parallel, detach ? resolve : undefined);
          void work.then(resolve, resolve);
        });
        if (parallel) {
          ordinary.add(answering);
          const settled = () => ordinary.delete(answering);
          void answering.then(settled, settled);
        } else await answering;
        return true;
      };
      for (const record of await spool.pending(undefined, id => !running.has(id))) {
        receiving?.throwIfAborted();
        if (running.has(record.command.messageId)) continue;
        if (lane && commandLane(record.command) !== lane) continue;
        // Drain persisted pre-v5 receipts via the current transport. Never replay an old agent invocation.
        if (record.command.type === deviceEvaluationKind && /^[1-4]$/.test(record.command.version)) {
          const command = { ...record.command, version: harborDeviceEvaluationVersion };
          const receiver = registered.get(key(command));
          if (receiver) {
            try {
              if (await process({ ...record, command, started: true }, receiver, signal)) return true;
            } finally { channel.release?.(command); }
            continue;
          }
        }
        const handler = registered.get(key(record.command));
        if (handler) {
          if (await startOrdinary(record.command, false)) continue;
          try {
            if (await process(record, handler, signal, true)) return true;
          } finally { channel.release?.(record.command); }
        }
      }
      const command = await receive(receiving, lane);
      if (await startOrdinary(command, true)) return true;
      await running.get(command.messageId);
      const handler = handlerFor(command);
      try {
        const record = await store(command, handler);
        return record ? await process(record, handler, signal, true) : false;
      } finally { channel.release?.(command); }
    },
    async workHarbor(signal: AbortSignal, onError: (error: unknown) => boolean, receiving = signal) {
      receiving.throwIfAborted();
      if (!harborRecovered) {
        for (const { command } of await spool.pending()) {
          if (commandLane(command) === 'harbor' && registered.has(key(command))) startBackground(command, false, signal, onError);
        }
        harborRecovered = true;
      }
      startBackground(await receive(receiving, 'harbor'), true, signal, onError);
      return true;
    },
    async waitForIdle() {
      await Promise.all(running.values());
    },
  };
}

export async function pollDeviceCommands(
  channel: Pick<import('../communication/evaluation-websocket').DeviceCommandSocket, 'commandConnection' | 'supportsCommandLanes'>,
  worker: ReturnType<typeof createDeviceCommandWorker>, signal: AbortSignal, report: (error: unknown) => boolean,
) {
  let serial = Promise.resolve();
  let reconnectDelay = 500;
  async function poll(work: () => Promise<boolean>, receiving: AbortSignal) {
    let backoff = 1_000;
    while (!receiving.aborted) {
      try {
        await work();
        backoff = 1_000;
      } catch (error) {
        if (receiving.aborted || !report(error)) return;
        await delay(backoff, undefined, { signal: receiving }).catch(() => undefined);
        backoff = Math.min(backoff * 2, 30_000);
      }
    }
  }
  while (!signal.aborted) {
    try {
      const lifetime = await channel.commandConnection(signal);
      const receiving = AbortSignal.any([signal, lifetime]);
      const lanes = await channel.supportsCommandLanes(receiving);
      receiving.throwIfAborted();
      reconnectDelay = 500;
      // A previous serial loop may still be executing an acknowledged command.
      serial = serial.then(() => poll(() => worker.work(signal, lanes ? 'standard' : undefined, receiving, report), receiving));
      const harbor = lanes ? poll(() => worker.workHarbor(signal, report, receiving), receiving) : undefined;
      if (!receiving.aborted) await once(receiving, 'abort');
      await harbor;
    } catch (error) {
      if (signal.aborted || !report(error)) break;
      await delay(reconnectDelay, undefined, { signal }).catch(() => undefined);
      reconnectDelay = Math.min(reconnectDelay * 2, 30_000);
    }
  }
  await serial;
}
