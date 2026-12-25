import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, watch, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

type Toast = { title: string; message: string; variant: 'warning'; duration: number };
type Terminal = { ui: { router: { current(): { sessionID?: string } }; toast: { show(body: Toast): void } } };

/** Both OpenCode processes share the local config user, including with a detached server. */
function directory() {
  const dir = join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'agent-insight', 'opencode-toasts');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) throw Error('Invalid toast directory');
  return dir;
}

/** Publish only the warning, never model output. A missing UI must not block recovery. */
export async function requestToast(sessionID: string, message: string, dir = directory()) {
  const file = join(dir, randomUUID() + '.toast');
  const pending = file + '.tmp';
  const ack = file + '.ack';
  writeFileSync(pending, JSON.stringify({ sessionID, message }), { flag: 'wx', mode: 0o600 });
  try {
    renameSync(pending, file);
    for (let attempt = 0; attempt < 12; attempt++) {
      await delay(20);
      if (existsSync(ack)) return true;
    }
    return false;
  } finally {
    for (const path of [pending, file, ack]) {
      try { unlinkSync(path); } catch { /* Already acknowledged or never published. */ }
    }
  }
}

/** V2 exposes toast.show only in the TUI process. Acknowledge after the active session accepts the toast. */
export function watchToasts(context: Terminal, dir = directory()) {
  const watcher = watch(dir, { persistent: false }, (_, name) => {
    if (!name || !/^[0-9a-f-]{36}\.toast$/.test(name)) return;
    const file = join(dir, name);
    try {
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.size > 1024 || Date.now() - stat.mtimeMs > 250) return;
      const { sessionID, message } = JSON.parse(readFileSync(file, 'utf8'));
      if (!sessionID || sessionID !== context.ui.router.current().sessionID || typeof message !== 'string') return;
      context.ui.toast.show({ title: 'Agent Insight RAS', message, variant: 'warning', duration: 10000 });
      renameSync(file, file + '.ack');
    } catch { /* Expired requests and rejected notifications must not acknowledge delivery. */ }
  });
  watcher.on('error', () => watcher.close());
  return () => watcher.close();
}
