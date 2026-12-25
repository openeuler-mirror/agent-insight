import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ApplicationError } from '../../common/errors/runtime';
import type { WorkspaceInput } from '../interfaces/agent-runtime';
import type { RuntimeWorkspace } from '../interfaces/internal/runtime-provider';

const maximumWorkspaceBytes = 512 * 1024;

function workspacePaths(input: WorkspaceInput) {
  const paths = [...new Set([...Object.keys(input.files), ...input.writable])];
  if (!paths.length || paths.some(path => !/^[A-Za-z0-9_. /-]+$/.test(path) ||
    path.split('/').some(part => part === '.' || part === '..' || !part || part.startsWith('.'))) ||
    paths.some(path => paths.some(other => other.startsWith(path + '/'))) ||
    Object.values(input.files).reduce((size, file) => size + Buffer.byteLength(file), 0) > maximumWorkspaceBytes) {
    throw new ApplicationError({ code: 'AGENT_RUNTIME_INPUT_INVALID', category: 'invalid-input',
      safeMessage: 'Invalid workspace files.', retryable: false });
  }
  return paths;
}

async function collectFiles(cwd: string, paths: readonly string[]) {
  const files: Record<string, string> = Object.create(null);
  let bytes = 0;
  for (const path of paths) {
    const target = join(cwd, path);
    const info = await lstat(target).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return undefined;
    });
    if (!info) continue;
    bytes += info.size;
    if (!info.isFile() || bytes > maximumWorkspaceBytes || await realpath(target) !== target) {
      throw new ApplicationError({ code: 'AGENT_RUNTIME_FAILED', category: 'upstream-failure',
        safeMessage: 'Invalid workspace output.', retryable: false });
    }
    files[path] = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(target));
  }
  return files;
}

export async function withWorkspace<T>(input: WorkspaceInput | undefined,
  execute: (root: string, cwd: string, workspace?: RuntimeWorkspace) => Promise<T>) {
  const paths = input ? workspacePaths(input) : [];
  const temp = await mkdtemp(join(tmpdir(), 'insight-runtime-'));
  try {
    const root = await realpath(temp);
    const cwd = join(root, 'work');
    await mkdir(cwd, { mode: 0o700 });
    if (input) {
      for (const [path, content] of Object.entries(input.files)) {
        const target = join(cwd, path);
        await mkdir(dirname(target), { recursive: true, mode: 0o700 });
        await writeFile(target, content, { mode: 0o600 });
      }
    }
    const result = await execute(root, cwd, input && { purpose: input.purpose, paths, writable: input.writable, onTool: input.onTool });
    return { result, files: await collectFiles(cwd, paths) };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
