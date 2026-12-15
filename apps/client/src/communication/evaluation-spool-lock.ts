import { spawn } from 'node:child_process';

const lockProbe = "process.stdout.write('ready\\n'); process.stdin.resume();";

export async function lockEvaluationSpool(path: string) {
  const darwin = process.platform === 'darwin';
  if (!darwin && process.platform !== 'linux') throw new Error('DEVICE_CLIENT_SPOOL_LOCK_UNAVAILABLE');
  const binary = darwin ? '/usr/bin/lockf' : '/usr/bin/flock';
  const args = darwin ? ['-k', '-s', '-t', '0', path] : ['-n', path];
  const child = spawn(binary, [...args, process.execPath, '-e', lockProbe], {
    env: { PATH: '/usr/bin:/bin' },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const finished = new AbortController();
  const exited = new Promise<void>(resolve => child.once('close', () => {
    finished.abort();
    resolve();
  }));
  // The lock helper stays alive only while the device process owns the pipe.
  child.stdin.on('error', () => undefined);
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('DEVICE_CLIENT_SPOOL_LOCK_UNAVAILABLE')), 5000);
      child.once('error', () => {
        clearTimeout(timeout);
        reject(new Error('DEVICE_CLIENT_SPOOL_LOCK_UNAVAILABLE'));
      });
      child.once('close', () => {
        clearTimeout(timeout);
        reject(new Error('DEVICE_CLIENT_ALREADY_RUNNING'));
      });
      child.stdout.once('data', data => {
        clearTimeout(timeout);
        if (data.toString() === 'ready\n') resolve();
        else reject(new Error('DEVICE_CLIENT_SPOOL_LOCK_UNAVAILABLE'));
      });
    });
  } catch (error) {
    child.stdin.end();
    await exited;
    throw error;
  }
  return {
    signal: finished.signal,
    async release() {
      child.stdin.end();
      await exited;
    },
  };
}
