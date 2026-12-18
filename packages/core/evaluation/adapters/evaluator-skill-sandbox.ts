import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { promisify } from 'node:util';
import { maxSkillOutputBytes, type EvaluatorSkillRun } from '../interfaces/evaluator-skill-runner';
import { skillInterpreters } from '../validation/evaluator-skill-input';

const execute = promisify(execFile);
const limits = ['--network=none', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--memory=256m',
  '--cpus=1', '--pids-limit=48', '--log-driver=none'];
const docker = (args: string[], signal?: AbortSignal, timeout = 5_000) =>
  execute('docker', args, { signal, timeout, killSignal: 'SIGKILL', maxBuffer: maxSkillOutputBytes });

export async function requireRootlessSkillDocker() {
  const { stdout } = await docker(['info', '--format', '{{json .}}']);
  const info = JSON.parse(stdout);
  if (!info.SecurityOptions?.some((option: string) => option.split(',').includes('name=rootless')) ||
      info.CgroupVersion !== '2' || info.CgroupDriver !== 'systemd' ||
      !info.MemoryLimit || !info.CPUCfsQuota || !info.PidsLimit) {
    throw new Error('Skill runner requires dedicated rootless Docker with systemd and cgroup v2 CPU, memory and PID limits.');
  }
  for (const image of new Set(Object.values(skillInterpreters).map(([image]) => image))) {
    await docker(['image', 'inspect', '--format', '{{.Id}}', image]);
  }
}

export async function runEvaluatorSkillInDocker({ files, path, input }: EvaluatorSkillRun, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const [image, binary] = skillInterpreters[extname(path)];
  const name = 'insight-evaluator-' + randomUUID();
  const staging = name + '-staging';
  const directory = await mkdtemp(join(tmpdir(), 'insight-evaluator-'));
  try {
    await chmod(directory, 0o755);
    for (const file of files) {
      signal?.throwIfAborted();
      const target = join(directory, file.path);
      await mkdir(dirname(target), { recursive: true, mode: 0o755 });
      await writeFile(target, Buffer.from(file.bytes, 'base64'), { mode: 0o644, flag: 'wx' });
      await chmod(target, 0o644);
      for (let parent = dirname(target); parent !== directory; parent = dirname(parent)) await chmod(parent, 0o755);
    }
    // The stopped staging container exposes the volume for Docker's archive upload.
    // The sandbox mounts that same daemon-managed volume read-only.
    await docker(['volume', 'create', name], signal);
    await docker(['create', '--name', staging, '--pull=never', ...limits, '--entrypoint', '/bin/false',
      '--mount', `type=volume,source=${name},target=/skill,volume-nocopy`, image], signal);
    await docker(['cp', directory + '/.', staging + ':/skill/'], signal, 15_000);
    const execution = docker(['run', '--rm', '--name', name, '--pull=never', '-i', ...limits,
      '--read-only', '--user=65534:65534', '--tmpfs=/tmp:rw,noexec,nosuid,size=16m',
      '--mount', `type=volume,source=${name},target=/skill,readonly,volume-nocopy`,
      '--workdir=/skill', '--entrypoint', binary, image, `/skill/${path}`], signal, 15_000);
    execution.child.stdin?.on('error', () => undefined);
    execution.child.stdin?.end(input);
    return (await execution).stdout;
  } finally {
    await docker(['rm', '-f', name, staging], undefined, 3_000).catch(() => undefined);
    await docker(['volume', 'rm', name], undefined, 3_000).catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  }
}
