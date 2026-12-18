import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

type Deliver = (body: string, key: string) => Promise<boolean | 'rejected'>;
const isMissing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';

async function atomicWrite(directory: string, target: string, text: string, order: number) {
  const temporary = join(directory, '.' + randomUUID() + '.tmp');
  const fd = await open(temporary, 'wx', 0o600);
  try {
    await fd.writeFile(text);
    await fd.utimes(order / 1000, order / 1000);
    await fd.sync();
    await fd.close();
    await rename(temporary, target);
    if (process.platform !== 'win32') {
      const parent = await open(directory, 'r');
      try { await parent.sync(); } finally { await parent.close(); }
    }
  } finally {
    await fd.close();
    await unlink(temporary).catch(error => { if (!isMissing(error)) throw error; });
  }
}

export function createOpenCodeExportQueue(directory: string) {
  async function entries() {
    const files = await readdir(directory).catch(error => { if (isMissing(error)) return []; throw error; });
    return Promise.all(files.filter(name => /^[a-f0-9]{64}\.json$/.test(name)).map(async file => {
      const target = join(directory, file);
      const info = await stat(target);
      return { file, target, order: info.mtimeMs, bytes: info.size };
    }));
  }

  let lastOrder: number | undefined;
  return {
    async enqueue(batch: unknown) {
      const body = JSON.stringify(batch);
      const key = createHash('sha256').update(body).digest('hex');
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const file = join(directory, key + '.json');
      try {
        await stat(file);
      } catch (error) {
        if (!isMissing(error)) throw error;
        try { await stat(file + '.rejected'); return; }
        catch (rejectedError) { if (!isMissing(rejectedError)) throw rejectedError; }
        lastOrder ??= (await entries()).reduce((latest, entry) => Math.max(latest, Math.ceil(entry.order)), 0);
        lastOrder = Math.max(Date.now(), lastOrder + 1);
        await atomicWrite(directory, file, body, lastOrder);
      }
    },
    async drain(deliver: Deliver) {
      const pending = (await entries()).filter(entry => entry.bytes > 0).sort((a, b) => a.order - b.order);
      let sent = 0;
      for (const { file, target, order } of pending) {
        const body = await readFile(target, 'utf8');
        const outcome = await deliver(body, file.slice(0, -5));
        if (outcome === 'rejected') {
          await rename(target, target + '.rejected');
        } else if (outcome) {
          await atomicWrite(directory, target, '', order);
          sent++;
        } else break;
      }
      return sent;
    },
  };
}

export function traceDelivery(endpoint: URL, token: string): Deliver {
  return async (body, key) => {
    const compressed = Buffer.byteLength(body) >= 1024;
    try {
      const response = await fetch(endpoint, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Idempotency-Key': key,
          ...(compressed ? { 'Content-Encoding': 'gzip' } : {}) },
        body: compressed ? new Uint8Array(gzipSync(body)) : body,
      });
      if (response.status !== 200) {
        console.error('OpenCode OTLP rejected', response.status, response.headers.get('x-error-code'), response.headers.get('x-error-id'));
        await response.body?.cancel();
        return [400, 404, 409, 413, 422].includes(response.status) ? 'rejected' : false;
      }
      const ack = await response.json() as { partialSuccess?: { rejectedSpans?: number | string } };
      if (!ack || typeof ack !== 'object' || Array.isArray(ack) || Object.keys(ack).some(key => key !== 'partialSuccess')) return false;
      const partial = ack.partialSuccess;
      return partial === undefined || partial !== null && typeof partial === 'object' && !Array.isArray(partial) &&
        Number(partial.rejectedSpans ?? 0) === 0;
    } catch (error) {
      console.error('OpenCode OTLP not acknowledged', error instanceof Error ? error.name : 'Error');
      return false;
    }
  };
}
