import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import agentAssets from '../../../../../extensions/evaluation/benchmarks/harbor/client-assets.json' with { type: 'json' };

declare const __AGENT_INSIGHT_HARBOR_ASSETS__: Readonly<Record<string, string>> | undefined;

export async function verifyHarborAgentAssets(script: string, agent: string) {
  if (agent !== 'xiaoo' && agent !== 'jiuwenswarm') return;
  const { directory, source, files } = agentAssets[agent];
  const repoScript = typeof __AGENT_INSIGHT_HARBOR_ASSETS__ === 'undefined' &&
    script === fileURLToPath(new URL('../../../../../extensions/evaluation/benchmarks/harbor/job.py', import.meta.url));
  const location = repoScript ? fileURLToPath(new URL('../../../../../' + source + '/', import.meta.url)) : join(dirname(script), directory);
  const paths = files.map(file => join(location, file));
  if (agent === 'jiuwenswarm') paths.push(join(dirname(script), 'jiuwen-runtime.sh'), join(dirname(script), 'jiuwen-runtime.lock'));
  for (const path of paths) {
    if (await access(path).then(() => false, () => true)) {
      throw new Error(agent === 'xiaoo' ? 'DEVICE_HARBOR_XIAOO_ASSETS_MISSING' : 'DEVICE_HARBOR_JIUWEN_ASSETS_MISSING');
    }
  }
}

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
