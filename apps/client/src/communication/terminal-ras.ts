import { createConnection, createServer, type Socket } from 'node:net';
import { chmod, lstat, unlink } from 'node:fs/promises';
import { join } from 'node:path';

const limit = 128 * 1024;
const invalid = () => Error('TERMINAL_RAS_UNAVAILABLE');

/** One bounded JSON frame per connection. Never forward arbitrary device messages. */
function receive(socket: Socket): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => socket.destroy(invalid()), 4000);
    let buffer = Buffer.alloc(0);
    socket.once('error', reject);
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

export async function terminalRequest(path: string, request: object) {
  const socket = createConnection(path);
  try {
    const response = receive(socket);
    socket.write(JSON.stringify(request) + '\n');
    const value = await response;
    if (value?.ok !== true) throw invalid();
    return value.result;
  } finally { socket.destroy(); }
}

/** Called under the installed device's exclusive worker lock. */
export async function serveTerminalRas(directory: string, signal: AbortSignal, handle: (value: any) => Promise<unknown>) {
  const parent = await lstat(directory);
  const path = join(directory, 'ras.sock');
  if (!parent.isDirectory() || parent.mode & 0o077 || parent.uid !== process.getuid?.() ||
      Buffer.byteLength(path) >= 104) throw invalid();
  try {
    if (!(await lstat(path)).isSocket()) throw invalid();
    await unlink(path);
  } catch (error: any) { if (error.code !== 'ENOENT') throw error; }
  const server = createServer(socket => {
    void receive(socket).then(handle).then(result => {
      const frame = JSON.stringify({ ok: true, result }) + '\n';
      if (Buffer.byteLength(frame) > limit) throw invalid();
      socket.end(frame);
    }).catch(() => socket.end('{"ok":false}\n'));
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
