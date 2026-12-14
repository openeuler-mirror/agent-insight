import { createConnection, createServer, type Socket } from 'node:net';
import { chmod, lstat, unlink } from 'node:fs/promises';
import { join } from 'node:path';

import type { LocalRasReceipt } from '../capabilities/ras/ras-config';
import type { Finding, TerminalPhase } from '../capabilities/ras/terminal-thinking';

export type TerminalSnapshot = { receipt: LocalRasReceipt; config: unknown };
export type TerminalConfig = TerminalSnapshot | { pending: true };
export type TerminalRequest = { op: 'config' } | { op: 'loaded'; receipt: LocalRasReceipt }
  | { op: 'event'; receipt: LocalRasReceipt; finding: Finding; phase: TerminalPhase; occurredAt?: string };
type Result = TerminalConfig | void | string;
type Frame = { ok: true; result?: Result } | { ok: false; error: 'TERMINAL_RAS_UNAVAILABLE' };

const limit = 128 * 1024;
const invalid = () => Error('TERMINAL_RAS_UNAVAILABLE');

/** One bounded JSON frame per connection. Never forward arbitrary device messages. */
function receive(socket: Socket): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => socket.destroy(invalid()), 4000);
    let buffer = Buffer.alloc(0);
    socket.on('error', reject);
    socket.once('close', () => { clearTimeout(timer); reject(invalid()); });
    socket.on('data', chunk => {
      if (buffer.length + chunk.length > limit) return socket.destroy(invalid());
      buffer = Buffer.concat([buffer, chunk]);
      if (!buffer.includes(10)) return;
      socket.pause();
      try { resolve(JSON.parse(buffer.toString())); } catch { reject(invalid()); }
    });
  });
}

export function terminalRequest(path: string, request: { op: 'config' }): Promise<TerminalConfig>;
export function terminalRequest(path: string, request: Extract<TerminalRequest, { op: 'loaded' }>): Promise<void>;
export function terminalRequest(path: string, request: Extract<TerminalRequest, { op: 'event' }>): Promise<string>;
export async function terminalRequest(path: string, request: TerminalRequest): Promise<Result> {
  const socket = createConnection(path);
  try {
    const response = receive(socket);
    socket.write(JSON.stringify(request) + '\n');
    const value = await response as Frame;
    if (value?.ok !== true) throw invalid();
    const result = value.result;
    if (request.op === 'config' && (!result || typeof result !== 'object' ||
        !('pending' in result ? result.pending === true : result.receipt?.configVersion && result.config))) throw invalid();
    if (request.op === 'event' && typeof result !== 'string') throw invalid();
    if (request.op === 'loaded' && result !== undefined) throw invalid();
    return result;
  } finally { socket.destroy(); }
}

/** Called under the installed device's exclusive worker lock. */
export async function serveTerminalRas(directory: string, signal: AbortSignal, handle: (value: TerminalRequest) => Promise<Result>) {
  const parent = await lstat(directory);
  const path = join(directory, 'ras.sock');
  if (!parent.isDirectory() || parent.mode & 0o077 || parent.uid !== process.getuid?.() ||
      Buffer.byteLength(path) >= 104) throw invalid();
  try {
    if (!(await lstat(path)).isSocket()) throw invalid();
    await unlink(path);
  } catch (error: any) { if (error.code !== 'ENOENT') throw error; }
  const server = createServer(socket => {
    const reply = (value: Frame) => {
      if (socket.destroyed || !socket.writable || socket.writableEnded) return;
      const frame = JSON.stringify(value) + '\n';
      if (Buffer.byteLength(frame) > limit) throw invalid();
      socket.end(frame);
    };
    void receive(socket).then(raw => {
      if (!raw || typeof raw !== 'object' || !('op' in raw) ||
          typeof raw.op !== 'string' || !['config', 'loaded', 'event'].includes(raw.op) ||
          (raw.op !== 'config' && !('receipt' in raw)) ||
          (raw.op === 'event' && (!('finding' in raw) || !('phase' in raw)))) throw invalid();
      return handle(raw as TerminalRequest);
    }).then(result => reply({ ok: true, result }))
      .catch(() => reply({ ok: false, error: 'TERMINAL_RAS_UNAVAILABLE' }));
  });
  server.maxConnections = 16;
  await new Promise<void>((resolve, reject) => {
    server.on('error', reject);
    server.listen(path, resolve);
  });
  try { await chmod(path, 0o600); } catch (error) { server.close(); throw error; }
  if (signal.aborted) server.close();
  else signal.addEventListener('abort', () => server.close(), { once: true });
}
