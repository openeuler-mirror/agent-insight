import { watch, type FSWatcher } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, readdir, rename, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { lockEvaluationSpool } from './evaluation-spool-lock';

const filename = /^[A-Za-z0-9_-]{1,128}\.json$/;
const defaultMaximumRecordBytes = 1024 * 1024;

async function privateDirectory(directory: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await lstat(directory);
  if (!stat.isDirectory() || (stat.mode & 0o077) || (process.getuid && stat.uid !== process.getuid())) {
    throw new Error('DEVICE_CLIENT_STATE_DIRECTORY_INVALID');
  }
}

export async function openDeviceSpool<StoredRecord extends { readonly command: { readonly messageId: string } }>(
  root: string, scope: string, maximumRecordBytes = defaultMaximumRecordBytes,
) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(scope)) throw new Error('DEVICE_CLIENT_STATE_SCOPE_INVALID');
  const base = resolve(root);
  await privateDirectory(base);
  const directory = join(base, scope);
  await privateDirectory(directory);

  function path(messageId: string) {
    const name = messageId + '.json';
    if (!filename.test(name)) throw new Error('DEVICE_COMMAND_ID_INVALID');
    return join(directory, name);
  }

  async function flushDirectory() {
    const handle = await open(directory, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  }

  async function read(messageId: string): Promise<StoredRecord | undefined> {
    const target = path(messageId);
    try {
      const stat = await lstat(target);
      if (!stat.isFile() || stat.size > maximumRecordBytes || (stat.mode & 0o077)) {
        throw new Error('DEVICE_CLIENT_SPOOL_INVALID');
      }
      const record = JSON.parse(await readFile(target, 'utf8')) as StoredRecord;
      if (record.command.messageId !== messageId) throw new Error('DEVICE_CLIENT_SPOOL_INVALID');
      return record;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }

  return {
    lock: () => lockEvaluationSpool(join(directory, '.lock')),
    read,
    workspace(messageId: string) { return path(messageId) + '.work'; },
    async pending(): Promise<StoredRecord[]> {
      const files = (await readdir(directory)).filter(name => filename.test(name)).sort();
      const records: StoredRecord[] = [];
      for (const name of files) {
        const record = await read(name.slice(0, -5));
        if (record) records.push(record);
      }
      return records;
    },
    async save(record: StoredRecord) {
      const bytes = Buffer.from(JSON.stringify(record));
      if (bytes.length > maximumRecordBytes) throw new Error('DEVICE_CLIENT_SPOOL_TOO_LARGE');
      const target = path(record.command.messageId);
      const temporary = join(directory, '.' + randomUUID() + '.tmp');
      try {
        const handle = await open(temporary, 'wx', 0o600);
        try {
          await handle.writeFile(bytes);
          await handle.sync();
        } finally {
          await handle.close();
        }
        await rename(temporary, target);
        await flushDirectory();
      } finally {
        await unlink(temporary).catch(() => undefined);
      }
    },
    async archive(messageId: string) {
      const target = path(messageId);
      await rename(target, target + '.rejected');
      await flushDirectory();
    },
    async remove(messageId: string) {
      await unlink(path(messageId));
      await flushDirectory();
    },
  };
}

/** Watch directory entries (atomic rename), coalescing bursts. Poll also covers missed notifications. */
export function watchDeviceFiles(directory: string, matches: (name: string) => boolean, scan: () => void, signal: AbortSignal) {
  let watcher: FSWatcher | undefined;
  let timer: NodeJS.Timeout | undefined;
  function listen() {
    if (signal.aborted || watcher) return;
    try {
      watcher = watch(directory, { persistent: false }, (_, name) => {
        if (signal.aborted || timer || (name && !matches(name))) return;
        timer = setTimeout(() => { timer = undefined; scan(); }, 25).unref();
      });
      watcher.once('error', () => { watcher?.close(); watcher = undefined; });
    } catch { /* A configuration directory may not exist before the first snapshot. */ }
  }
  if (signal.aborted) return;
  listen();
  const fallback = setInterval(() => { listen(); scan(); }, 1000).unref();
  signal.addEventListener('abort', () => {
    clearInterval(fallback);
    clearTimeout(timer);
    watcher?.close();
  }, { once: true });
}
