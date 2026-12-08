import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

declare const __AGENT_INSIGHT_HARBOR_ASSETS__: Readonly<Record<string, string>> | undefined;

export async function harborJobScript(stateDirectory: string) {
  if (typeof __AGENT_INSIGHT_HARBOR_ASSETS__ === 'undefined') {
    return fileURLToPath(new URL('../../../../../extensions/evaluation/benchmarks/harbor/job.py', import.meta.url));
  }
  const files = Object.entries(__AGENT_INSIGHT_HARBOR_ASSETS__);
  const hash = createHash('sha256').update(JSON.stringify(files)).digest('hex');
  const parent = resolve(stateDirectory, 'harbor-assets');
  const destination = join(parent, hash);
  const script = join(destination, 'job.py');
  if (await access(script).then(() => true, () => false)) return script;
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(join(parent, 'pending-'));
  try {
    for (const [name, content] of files) {
      const path = join(staging, name);
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeFile(path, content, { flag: 'wx', mode: 0o600 });
    }
    try {
      await rename(staging, destination);
    } catch (error) {
      if (!['ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await access(script);
    }
    return script;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
