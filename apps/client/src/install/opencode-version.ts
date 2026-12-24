import { spawnSync } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { isInstalledService, readPrivateJson, safeText } from './device-client-files';

export async function previousService(directory: string) {
  const value = await readPrivateJson(join(directory, 'service.json')).catch(() => undefined);
  return isInstalledService(value) && value.stateDirectory === directory ? value : undefined;
}

export function versionMajor(version: string = '') {
  return /^(?:opencode\s+)?v?(\d+)\.\d+(?:\.\d+)?(?:[-+][\w.+-]+)?(?:\s.*)?$/i.exec(version)?.[1];
}

// Both the standalone collector and device registration must skip broken wrappers on PATH.
export function findOpenCode(previous?: string, probe = true) {
  const directories = (process.env.PATH ?? '/usr/bin:/bin').split(delimiter).filter(isAbsolute);
  const candidates = new Set<string>();
  function add(name?: string) {
    if (!safeText(name)) return;
    if (isAbsolute(name) || name.includes('/')) candidates.add(resolve(name));
    else for (const directory of directories) candidates.add(join(directory, name));
  }
  if (probe) add(process.env.OPENCODE_BIN);
  add(process.env.DEVICE_OPENCODE_BINARY);
  // Without a version probe we cannot tell a PATH placeholder from a working host.
  if (!probe) add(previous);
  add(process.platform === 'win32' ? 'opencode.exe' : 'opencode');
  add(previous);
  for (const binary of candidates) {
    try {
      if (!statSync(binary).isFile()) continue;
      accessSync(binary, constants.X_OK);
    } catch { continue; }
    if (!probe) return { binary };
    const result = spawnSync(binary, ['--version'], {
      encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL', windowsHide: true, maxBuffer: 64 * 1024,
    });
    if (result.error || result.status !== 0) continue;
    const version = result.stdout.trim();
    const major = versionMajor(version);
    if (major) return { binary, version, major };
  }
}
