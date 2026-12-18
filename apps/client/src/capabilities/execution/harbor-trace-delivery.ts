import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { maximumHarborTrialBytes } from '../../../../../packages/core/foundation/device-protocol/benchmark-execution';
import { openDeviceSpool } from '../../communication/device-spool';
import { createDeviceRequest, DeviceRequestError } from '../../communication/device-request';

export type HarborTraceFile = { path: string; traceId: string; extension: 'json' | 'pb' };
type TraceReceipt = 'accepted' | 'upload_failed';
interface QueuedTrace {
  command: { messageId: string; callbackToken: string };
  traceId: string;
  extension: HarborTraceFile['extension'];
  expiresAt: number;
  nextAttemptAt?: number;
  receipt?: TraceReceipt;
}

const retentionMs = 7 * 24 * 60 * 60_000;
const retryMs = 5_000;

function retryable(error: unknown) {
  return error instanceof DeviceRequestError ? error.status >= 500 || error.status === 408 || error.status === 429
    : error instanceof TypeError || error instanceof DOMException && error.name === 'TimeoutError';
}

async function readTrace(path: string) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const file = await handle.stat();
    if (!file.isFile() || !file.size || file.size > maximumHarborTrialBytes) throw new Error('DEVICE_HARBOR_TRACE_INVALID');
    const bytes = new Uint8Array(await handle.readFile());
    if (bytes.byteLength !== file.size) throw new Error('DEVICE_HARBOR_TRACE_INVALID');
    return bytes;
  } finally { await handle.close(); }
}

export async function uploadHarborTrace(project: string, captureKey: string, runId: string, source: HarborTraceFile, signal: AbortSignal) {
  const bytes = await readTrace(source.path);
  const response = await fetch(project + '/observation/otlp/v1/traces', {
    method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    headers: { Authorization: 'Bearer ' + captureKey, 'Content-Type': source.extension === 'pb' ? 'application/x-protobuf' : 'application/json',
      'Idempotency-Key': 'harbor-trace-' + runId },
    body: bytes,
  });
  await response.body?.cancel();
  if (response.status >= 500 || response.status === 408 || response.status === 429) {
    throw new DeviceRequestError(response.status, 'DEVICE_HARBOR_TRACE_UPLOAD_FAILED');
  }
  return response.ok && response.headers.get('X-Agent-Insight-Trace-Id') === source.traceId;
}

export async function openHarborTraceDelivery(cache: string, config: { url: string; projectId: string; clientId: string; token: string },
  project: string, captureKey: string) {
  const scope = createHash('sha256').update(JSON.stringify([project, config.clientId])).digest('hex');
  const spool = await openDeviceSpool<QueuedTrace>(join(cache, 'harbor-traces'), scope);
  const payload = (runId: string) => join(spool.workspace(runId), 'trace');

  async function queue(runId: string, callbackToken: string, source: HarborTraceFile) {
    if (await spool.read(runId)) return;
    const bytes = await readTrace(source.path);
    const workspace = spool.workspace(runId);
    await mkdir(workspace, { recursive: true, mode: 0o700 });
    const directory = await lstat(workspace);
    if (!directory.isDirectory() || (directory.mode & 0o077)) throw new Error('DEVICE_HARBOR_TRACE_QUEUE_INVALID');
    try {
      const target = await open(payload(runId), constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
      try {
        await target.writeFile(bytes);
        await target.sync();
      } finally { await target.close(); }
      const state = await open(workspace, 'r');
      try { await state.sync(); } finally { await state.close(); }
      await spool.save({ command: { messageId: runId, callbackToken }, traceId: source.traceId, extension: source.extension,
        expiresAt: Date.now() + retentionMs });
    } catch (error) {
      await rm(workspace, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  async function deliver(entry: QueuedTrace, signal: AbortSignal) {
    const { messageId, callbackToken } = entry.command;
    if (!entry.receipt) {
      let uploaded = false;
      if (entry.expiresAt > Date.now()) {
        try {
          uploaded = await uploadHarborTrace(project, captureKey, messageId, { ...entry, path: payload(messageId) }, signal);
        } catch (error) {
          signal.throwIfAborted();
          if (retryable(error)) throw error;
        }
      }
      entry = { ...entry, receipt: uploaded ? 'accepted' : 'upload_failed' };
      await spool.save(entry);
    }
    await rm(spool.workspace(messageId), { recursive: true, force: true });
    const progress = createDeviceRequest({ ...config, token: callbackToken }, '/evaluation/benchmark/runs');
    try {
      await progress(`/${messageId}/progress`, 'POST', { kind: 'execution', stage: 'uploading', occurredAt: new Date().toISOString(),
        progress: { harborTraceStatus: entry.receipt, ...(entry.receipt === 'accepted' && { traceId: entry.traceId }) } }, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof DeviceRequestError) || ![400, 401, 403, 404, 409, 422].includes(error.status)) throw error;
    }
    await spool.remove(messageId);
  }

  async function work(signal: AbortSignal, onError?: (error: unknown) => void) {
    while (!signal.aborted) {
      try {
        for (const record of await spool.pending()) {
          signal.throwIfAborted();
          if ((record.nextAttemptAt ?? 0) > Date.now()) continue;
          try { await deliver(record, signal); }
          catch (error) {
            signal.throwIfAborted();
            onError?.(error);
            const current = await spool.read(record.command.messageId);
            if (current) await spool.save({ ...current, nextAttemptAt: Date.now() + retryMs });
          }
        }
      } catch (error) { if (!signal.aborted) onError?.(error); }
      await delay(1000, undefined, { signal }).catch(() => undefined);
    }
  }

  return { queue, work };
}
