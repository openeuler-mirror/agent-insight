import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

export const execute = promisify(execFile);

export function probeEnvironment(source = process.env) {
  const env = { ...source };
  delete env.DEVICE_CLIENT_TOKEN;
  delete env.DEVICE_HARBOR_CAPTURE_KEY;
  return env;
}

export function deviceSearchPath() {
  const home = homedir();
  return [...new Set([...(process.env.PATH ?? '').split(delimiter), join(home, '.local', 'bin'), join(home, '.cargo', 'bin')].filter(isAbsolute))].join(delimiter);
}

export async function findExecutable(name: string) {
  const files = isAbsolute(name) ? [name] : deviceSearchPath().split(delimiter).map(path => join(path, name));
  for (const file of files) {
    try {
      if (!(await stat(file)).isFile()) continue;
      await access(file, constants.X_OK);
      return file;
    } catch { continue; }
  }
}

export async function probeCommand(file: string, args: string[], options: {
  signal?: AbortSignal; timeout?: number; env?: NodeJS.ProcessEnv; cwd?: string; maxBuffer?: number;
} = {}) {
  try {
    const output = await execute(file, args, { timeout: 3000, maxBuffer: 128 * 1024, ...options, env: probeEnvironment(options.env) });
    return output.stdout.trim();
  } catch {
    options.signal?.throwIfAborted();
    return undefined;
  }
}

export async function findPython(minor: number, override?: string) {
  const names = override ? [override] : [...new Set([`python3.${minor}`, 'python3', 'python', 'python3.12', 'python3.13', 'python3.14'])];
  const matches = await Promise.all(names.map(async name => {
    const file = await findExecutable(name);
    if (file && await probeCommand(file, ['-I', '-c', `import sys; print(int(sys.version_info >= (3, ${minor})))`]) === '1') return file;
  }));
  return matches.find(Boolean);
}
