import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';

const failure = reason => new Error('OPENCODE_FAULT_' + reason);
const maximumEventSize = 1024 * 1024;

export function startOpenCode(binary, workspace, signal) {
  const password = randomBytes(32).toString('hex');
  const env = { ...process.env, AGENT_INSIGHT_OPENCODE_FAULT_TRIAL: '1', OPENCODE_SERVER_USERNAME: 'opencode', OPENCODE_SERVER_PASSWORD: password };
  for (const key of Object.keys(env)) {
    if (/^(?:FAULT_WORKER_|DEVICE_CLIENT_|OPEN_CODE_FAULT_)/.test(key)) delete env[key];
  }
  const child = spawn(binary, ['serve', '--hostname', '127.0.0.1', '--port', '0'], {
    cwd: workspace, env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
  });
  const ended = new Promise(resolve => child.once('close', resolve));
  const stdout = createInterface({ input: child.stdout });
  const ready = new Promise((resolve, reject) => {
    stdout.on('line', line => {
      const found = /^server listening on http:\/\/127\.0\.0\.1:(\d+)$/.exec(line);
      if (found) resolve('http://127.0.0.1:' + Number(found[1]));
    });
    child.once('error', () => reject(failure('START_FAILED')));
    child.once('close', () => reject(failure('SERVER_EXITED')));
  });
  const abort = () => child.kill('SIGKILL');
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  const authorization = 'Basic ' + Buffer.from('opencode:' + password).toString('base64');
  return {
    async request(path, body, method = body === undefined ? 'GET' : 'POST') {
      const origin = await ready;
      const response = await fetch(origin + '/api' + path, { method, body: body === undefined ? undefined : JSON.stringify(body),
        headers: { Authorization: authorization, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
        signal, redirect: 'error' });
      if (!response.ok) throw failure('HTTP_' + response.status);
      return response;
    },
    async close() {
      signal.removeEventListener('abort', abort);
      if (child.exitCode !== null || child.signalCode !== null) return;
      // Allow installed collectors to finish their terminal-event writes before the worker exits.
      child.kill('SIGTERM');
      const timer = setTimeout(abort, 2_000);
      try { await ended; } finally { clearTimeout(timer); }
    },
  };
}

export async function* nativeEvents(stream) {
  if (!stream.body || !stream.headers.get('content-type')?.startsWith('text/event-stream')) throw failure('EVENT_STREAM_INVALID');
  const reader = stream.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = /\r?\n\r?\n/.exec(buffer);
      while (boundary) {
        const packet = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        if (packet.length > maximumEventSize) throw failure('EVENT_TOO_LARGE');
        const data = packet.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n');
        if (data) {
          const wire = JSON.parse(data);
          const event = typeof wire === 'string' ? JSON.parse(wire) : wire;
          if (event?.type && event?.data?.sessionID) yield event;
        }
        boundary = /\r?\n\r?\n/.exec(buffer);
      }
      if (buffer.length > maximumEventSize) throw failure('EVENT_TOO_LARGE');
    }
    throw failure('EVENT_STREAM_ENDED');
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
