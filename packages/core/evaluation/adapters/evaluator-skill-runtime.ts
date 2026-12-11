import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { promisify } from 'node:util';
import type { ArtifactStore } from '../../foundation/storage/interfaces/artifacts/store';
import type { RunEvaluatorSkillTool } from '../interfaces/internal/trajectory-custom-evaluators';
import { trajectoryError } from '../validation/trajectory-evaluation-input';

const execute = promisify(execFile);
const maxOutput = 16 * 1024;
const interpreters: Record<string, [image: string, command: string]> = {
  '.py': ['python:3.11-slim', 'python3'], '.sh': ['python:3.11-slim', '/bin/sh'],
  '.js': ['node:22-alpine', 'node'], '.mjs': ['node:22-alpine', 'node'], '.cjs': ['node:22-alpine', 'node'],
};
const safePath = (path: string) => path.length <= 512 && !/[\\:\u0000-\u001f\u007f]/u.test(path) &&
  path.split('/').every(part => part && part !== '.' && part !== '..');
const invalid = () => trajectoryError('TRAJECTORY_SKILL_TOOL_INPUT_INVALID', 'invalid-content', '评估器 Skill 文件或脚本无效。');

export function createEvaluatorSkillTool(artifacts: ArtifactStore): RunEvaluatorSkillTool {
  return async (context, bundle, operation, path, input) => {
    context.signal?.throwIfAborted();
    const parts: Buffer[] = [];
    for await (const chunk of await artifacts.read(context, bundle)) {
      context.signal?.throwIfAborted();
      parts.push(Buffer.from(chunk));
    }
    const files = JSON.parse(Buffer.concat(parts).toString('utf8')) as { path: string; bytes: string }[];
    if (!Array.isArray(files) || files.some(file => !safePath(file.path))) throw invalid();
    if (operation === 'read' && path === '.') return files.map(file => file.path).join('\n').slice(0, maxOutput);
    const entry = files.find(file => file.path === path);
    if (!safePath(path) || !entry) throw invalid();
    if (operation === 'read') {
      const bytes = Buffer.from(entry.bytes, 'base64');
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes).slice(0, maxOutput);
      } catch {
        return 'Binary file available to bundled scripts.';
      }
    }
    const interpreter = interpreters[extname(path)];
    if (!interpreter || !path.startsWith('scripts/')) throw invalid();
    const [image, binary] = interpreter;
    const directory = await mkdtemp(join(tmpdir(), 'insight-evaluator-'));
    const workspace = join(directory, 'skill');
    const name = 'insight-evaluator-' + randomUUID();
    try {
      await mkdir(workspace, { mode: 0o755 });
      await chmod(workspace, 0o755);
      for (const file of files) {
        const target = join(workspace, file.path);
        await mkdir(dirname(target), { recursive: true, mode: 0o755 });
        await writeFile(target, Buffer.from(file.bytes, 'base64'), { mode: 0o644, flag: 'wx' });
        await chmod(target, 0o644);
        for (let parent = dirname(target); parent !== workspace; parent = dirname(parent)) await chmod(parent, 0o755);
      }
      const result = execute('docker', ['run', '--rm', '--name', name, '--pull=never', '-i',
        '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
        '--user=65534:65534', '--memory=256m', '--cpus=1', '--pids-limit=48',
        '--tmpfs=/tmp:rw,noexec,nosuid,size=16m', '--mount', `type=bind,source=${workspace},target=/skill,readonly`,
        '--workdir=/skill', '--entrypoint', binary, image, `/skill/${path}`],
      { signal: context.signal, timeout: 15_000, maxBuffer: maxOutput });
      result.child.stdin?.on('error', () => undefined);
      result.child.stdin?.end(input);
      return (await result).stdout;
    } catch {
      context.signal?.throwIfAborted();
      throw trajectoryError('TRAJECTORY_SKILL_SCRIPT_FAILED', 'upstream-failure', '评估器 Skill 脚本执行失败，请检查脚本和隔离运行环境。');
    } finally {
      await execute('docker', ['rm', '-f', name], { timeout: 3_000, maxBuffer: maxOutput }).catch(() => undefined);
      await rm(directory, { recursive: true, force: true });
    }
  };
}
