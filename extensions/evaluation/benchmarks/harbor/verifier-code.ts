import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const limits = ['--pull=never', '--network=none', '--read-only', '--cap-drop=ALL',
  '--security-opt=no-new-privileges', '--user=1000:1000', '--memory=512m', '--cpus=1', '--pids-limit=96', '--log-driver=none'];

export async function verifierBundle() {
  try {
    return await readFile(join(root, 'verifier.mjs'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  // Direct source deployment has no image build stage. Bundle once per API process.
  const { build } = await import('esbuild');
  const result = await build({
    absWorkingDir: root, entryPoints: ['extensions/evaluation/evaluators/harbor-verifier.ts'],
    bundle: true, platform: 'node', format: 'esm', target: 'node22', write: false,
    banner: { js: "import {createRequire as makeRequire} from 'node:module'; const require=makeRequire(import.meta.url);" },
  });
  return result.outputFiles[0].contents;
}

async function loadCode() {
  const [bundle, guard] = await Promise.all([verifierBundle(), readFile(join(root, 'extensions/evaluation/evaluators/skill_guard.py'))]);
  if (!bundle.length || !guard.length) throw new Error('Missing verifier code');
  return { bundle, guard };
}

let code: ReturnType<typeof loadCode> | undefined;

// The API and Docker daemon may have different filesystems. Upload only these
// two trusted files to a stopped container's anonymous volume, never a host bind.
export async function withVerifierCode<T>(image: string, signal: AbortSignal | undefined, run: (stage: string) => Promise<T>) {
  if (!image || image.startsWith('-')) throw new Error('Invalid verifier image');
  signal?.throwIfAborted();
  const { bundle, guard } = await (code ??= loadCode().catch(error => { code = undefined; throw error; }));
  const stage = 'insight-grade-code-' + randomUUID();
  const directory = await mkdtemp(join(tmpdir(), 'insight-verifier-'));
  const docker = (args: string[]) => execute('docker', args, { timeout: 15_000, killSignal: 'SIGKILL' });
  try {
    for (const [name, data] of [['verifier.mjs', bundle], ['skill_guard.py', guard]] as const) {
      const path = join(directory, name);
      await writeFile(path, data, { flag: 'wx' });
      await chmod(path, 0o444); // Independent of the API process umask and UID.
    }
    signal?.throwIfAborted();
    // Wait for create to settle even on abort, so cleanup cannot race volume creation.
    await docker(['create', '--name', stage, ...limits, '--mount=type=volume,target=/app,volume-nocopy',
      '--entrypoint=/bin/false', image]);
    signal?.throwIfAborted();
    await docker(['cp', directory + '/.', stage + ':/app/']);
    signal?.throwIfAborted();
    return await run(stage);
  } finally {
    await docker(['rm', '-fv', stage]).catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  }
}

export async function checkVerifier(image: string) {
  const { stdout } = await withVerifierCode(image, undefined, stage => execute('docker', [
    'run', '--rm', ...limits, '--volumes-from=' + stage + ':ro', '--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=96m,mode=0700,uid=1000,gid=1000',
    '--entrypoint=/bin/sh', image, '-ec', `cd /tmp
      HOME=/tmp OPENCODE_DISABLE_AUTOUPDATE=true OPENCODE_DISABLE_MODELS_FETCH=true /usr/local/bin/opencode --version >/dev/null
      python3 -IB -c 'import ctypes, os, sys
assert sys.version_info[:2] == (3, 12)
assert os.statvfs("/app").f_flag & os.ST_RDONLY
assert set(os.listdir("/app")) == {"verifier.mjs", "skill_guard.py"}
ctypes.CDLL("libseccomp.so.2")'
      mkdir bundle work
      echo "print(42)" > bundle/probe.py
      python3 -IB /app/skill_guard.py python3 probe.py
      echo '{"items":[{"ref":{"key":"preset-text-exact-match","version":"1.0.0"},"input":{"caseId":"probe","output":"ok","reference":"ok"}}]}' | node /app/verifier.mjs`,
  ], { timeout: 30_000 }));
  const [probe, response] = stdout.trim().split('\n');
  const row = JSON.parse(response).results[0];
  if (probe !== '42' || row.status !== 'scored' || row.score !== 100) throw new Error('Invalid verifier self-test result');
}
