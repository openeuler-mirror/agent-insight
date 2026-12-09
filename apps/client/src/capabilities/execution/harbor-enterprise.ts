import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { probeEnvironment } from './environment-probe';

export async function prepareHarborEnterprise(python: string, script: string, agent: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const args = [join(dirname(script), 'install-jiuwen-enterprise.py'), '--prepare-selected'];
  if (agent !== 'jiuwenswarm-enterprise') args.push('--agent-id', agent);
  else if (process.env.INSIGHT_HARBOR_ENTERPRISE_AGENT) args.push('--agent-id', process.env.INSIGHT_HARBOR_ENTERPRISE_AGENT);

  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(240_000)]);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(python, args, { detached: true, env: probeEnvironment(), stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    const stop = () => {
      if (!child.pid) return;
      try { process.kill(-child.pid, 'SIGKILL'); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') reject(error);
      }
    };
    lifetime.addEventListener('abort', stop, { once: true });
    if (lifetime.aborted) stop();
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-128 * 1024); });
    child.once('error', () => reject(new Error('DEVICE_HARBOR_ENTERPRISE_PREPARATION_FAILED')));
    child.once('close', code => {
      lifetime.removeEventListener('abort', stop);
      if (signal.aborted) reject(signal.reason);
      else if (!lifetime.aborted && code === 0) resolve();
      else reject(new Error(/^JIUWEN_ADMIN:/m.test(stderr)
        ? 'DEVICE_HARBOR_ENTERPRISE_ADMIN_REQUIRED' : 'DEVICE_HARBOR_ENTERPRISE_PREPARATION_FAILED'));
    });
  });
}
