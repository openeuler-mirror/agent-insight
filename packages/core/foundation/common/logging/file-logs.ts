import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { LogDestination } from './rotation';

type FileDestination = Extract<LogDestination, { kind: 'file' }>;
const ownedLog = /^agent-insight-\d+-[a-f0-9-]{36}\.ndjson$/u;
const dayMs = 86_400_000;

export function createFileLogWriter(destination: FileDestination): (line: string) => void {
  const { directory, maxFileBytes, retentionDays, maxTotalBytes } = destination;
  if (![maxFileBytes, retentionDays, maxTotalBytes].every(Number.isSafeInteger) || maxFileBytes < 1024 || retentionDays <= 0 || maxTotalBytes < maxFileBytes) {
    throw new RangeError('Invalid file logging limits');
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 });

  let activeFile: string | undefined;
  function listRecentFiles(now: number) {
    const files = [];
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !ownedLog.test(entry.name)) continue;
      const filename = join(directory, entry.name);
      const { mtimeMs, size } = statSync(filename);
      if (mtimeMs < now - retentionDays * dayMs) unlinkSync(filename);
      else files.push({ filename, mtimeMs, size });
    }
    return files.sort((first, second) => first.mtimeMs - second.mtimeMs || first.filename.localeCompare(second.filename));
  }

  function trimToLimit(files: ReturnType<typeof listRecentFiles>, bytes: number) {
    let total = files.reduce((size, file) => size + file.size, bytes);
    for (const file of files) {
      if (total <= maxTotalBytes) break;
      if (file.filename === activeFile) continue;
      unlinkSync(file.filename);
      total -= file.size;
    }
  }

  trimToLimit(listRecentFiles(Date.now()), 0);
  return (line) => {
    const bytes = Buffer.byteLength(line);
    if (bytes > maxFileBytes) throw new RangeError('Log record exceeds file size limit');
    const now = Date.now();
    const recentFiles = listRecentFiles(now);
    const active = recentFiles.find((file) => file.filename === activeFile);
    if (!active || active.size + bytes > maxFileBytes) {
      activeFile = join(directory, `agent-insight-${now}-${randomUUID()}.ndjson`);
    }
    trimToLimit(recentFiles, bytes);
    appendFileSync(activeFile!, line, { mode: 0o600 });
  };
}
