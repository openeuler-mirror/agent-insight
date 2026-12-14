import { createHash } from 'node:crypto';
import { watch as watchDirectory } from 'node:fs';
import { mkdir, open, readFile, stat, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { openCodeExportSettings, openCodeUploadWakeFile } from './export-settings';
import { encodeOpenCodeRun, encodeOpenCodeSession, type OpenCodeRun } from './otlp';
import { isOpenCodeProcessAlive, openCodeSpoolFiles, readOpenCodeRuns } from './spool';
import { createOpenCodeExportQueue, traceDelivery } from './uploader';

async function lock(directory: string) {
  const path = join(directory, 'uploader.lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const file = await open(path, 'wx', 0o600);
      try { await file.writeFile(String(process.pid)); } finally { await file.close(); }
      return async () => {
        if (Number(await readFile(path, 'utf8')) === process.pid) await unlink(path);
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        const pid = Number(await readFile(path, 'utf8'));
        if (pid > 0 ? isOpenCodeProcessAlive(pid) : Date.now() - (await stat(path)).mtimeMs < 5000) return;
        if (Number(await readFile(path, 'utf8')) === pid) await unlink(path);
      } catch (checkError) {
        if ((checkError as NodeJS.ErrnoException).code !== 'ENOENT') throw checkError;
      }
    }
  }
}

async function main() {
  const home = process.env.AGENT_INSIGHT_HOME || join(homedir(), '.agent-insight');
  const settings = openCodeExportSettings(process.env, home);
  if (!settings) throw new Error('OPENCODE_OTLP_CONFIGURATION_REQUIRED');
  await mkdir(settings.directory, { recursive: true, mode: 0o700 });
  const release = await lock(settings.directory);
  if (!release) return;
  const queue = createOpenCodeExportQueue(join(settings.directory, 'queue'));
  const send = traceDelivery(settings.endpoint, settings.token);
  const account = createHash('sha256').update(process.env.AGENT_INSIGHT_API_KEY || settings.token).digest('hex').slice(0, 16);
  const gatewayDirectory = join(home, 'inference-gateway', account, 'opencode');
  const interval = Number(process.env.AGENT_INSIGHT_OPENCODE_POLL_MS) || 2000;
  const watch = process.env.AGENT_INSIGHT_OPENCODE_EXPORT_WATCH === '1';
  let stopping = false;
  let notified = false;
  let wake: (() => void) | undefined;
  const stop = () => { stopping = true; wake?.(); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  let fingerprint = '';
  let processes = new Set<number>();
  let watching = false;
  let settleAt = Infinity;
  let lastActivity = Date.now();
  let retryAt = 0;
  let delay = 1000;
  let watcher: ReturnType<typeof watchDirectory> | undefined;
  if (watch) {
    try {
      watcher = watchDirectory(settings.directory, { persistent: false }, (_event, filename) => {
        if (filename && filename !== openCodeUploadWakeFile) return;
        notified = true;
        wake?.();
      });
      watcher.on('error', () => watcher?.close());
    } catch {
      // Periodic scans also cover file systems without watch support.
    }
  }
  try {
    do {
      notified = false;
      try {
        const files = openCodeSpoolFiles(settings.spool).sort();
        const timestamps = await Promise.all(files.map(async file => { const info = await stat(file); return [file, info.size, info.mtimeMs]; }));
        const gatewayRevision = await readFile(join(gatewayDirectory, 'updated'), 'utf8').catch(error => {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        });
        const current = JSON.stringify([timestamps, gatewayRevision, [...processes].map(pid => [pid, isOpenCodeProcessAlive(pid)])]);
        if (current !== fingerprint || Date.now() >= settleAt) {
          if (current !== fingerprint) lastActivity = Date.now();
          const state = await readOpenCodeRuns(files, Date.now(), isOpenCodeProcessAlive, gatewayDirectory);
          processes = state.processes;
          watching = state.watching;
          settleAt = state.settleAt;
          const bySession = new Map<string, OpenCodeRun[]>();
          const payloads = [];
          for (const run of state.runs) {
            if (!state.sessionTraces.has(run.sessionId)) {
              payloads.push(encodeOpenCodeRun(run));
              continue;
            }
            const turns = bySession.get(run.sessionId) ?? [];
            turns.push(run);
            bySession.set(run.sessionId, turns);
          }
          for (const turns of bySession.values()) payloads.push(encodeOpenCodeSession(turns));
          for (const payload of payloads) {
            for (const resource of payload.resourceSpans) for (const scope of resource.scopeSpans) {
              for (let i = 0; i < scope.spans.length; i += 128) {
                await queue.enqueue({ resourceSpans: [{ ...resource,
                  scopeSpans: [{ ...scope, spans: scope.spans.slice(i, i + 128) }] }] });
              }
            }
          }
          fingerprint = current;
        }
        if (Date.now() >= retryAt) await queue.drain(async (body, key) => {
          const accepted = await send(body, key);
          if (accepted !== false) { delay = 1000; retryAt = 0; }
          else { retryAt = Date.now() + delay; delay = Math.min(delay * 2, 30_000); }
          return accepted;
        });
      } catch (error) {
        console.error('OPENCODE_OTLP_SPOOL_ERROR', (error as NodeJS.ErrnoException).code ?? (error as Error).name);
        fingerprint = '';
      }
      if (!watch || stopping || !watching && !retryAt && Date.now() - lastActivity >= 60_000) break;
      if (!notified) await new Promise<void>(resolve => {
        const waitMs = Math.max(0, Math.min(Math.max(250, interval), settleAt - Date.now()));
        const timer = setTimeout(() => wake?.(), waitMs);
        wake = () => {
          clearTimeout(timer);
          wake = undefined;
          resolve();
        };
      });
    } while (!stopping);
  } finally {
    watcher?.close();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    await release();
  }
}

main().catch(error => {
  console.error('OPENCODE_OTLP_UPLOADER_ERROR', error.message);
  process.exitCode = 1;
});
