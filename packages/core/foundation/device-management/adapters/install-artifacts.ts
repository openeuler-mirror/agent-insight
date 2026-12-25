import { open, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import type { ClientInstallDownloadService, InstallDownload } from '../client-install-download-service';
import { deviceManagementError } from '../device-management-input';

interface Distribution {
  version: 1;
  installers: { variant: string; platform: string; frameworks: string[]; path: string }[];
  assets: { key: string; file?: string; path: string; sha256?: string }[];
}

const unavailable = () => deviceManagementError('INSTALL_ARTIFACT_NOT_AVAILABLE', 'not-found', 'The requested distribution file is unavailable.');
const missingDistribution = () => deviceManagementError('INSTALL_DISTRIBUTION_UNAVAILABLE', 'unavailable', 'No client distribution is available.');
const extensions: Record<string, string> = {
  json: 'application/json', zip: 'application/zip', gz: 'application/gzip', js: 'application/javascript',
  cjs: 'application/javascript', mjs: 'application/javascript', ts: 'application/javascript', md: 'text/markdown',
  py: 'text/x-python', yml: 'application/yaml', xml: 'application/xml', vsixmanifest: 'application/xml',
};
const frameworkSet = (values: readonly string[]) => [...values].sort().join(',');

export function createFilesystemInstallDownloads(directory?: string, maxBytes = 128 * 1024 ** 2): ClientInstallDownloadService {
  async function locate(root: string, path: string) {
    if (typeof path !== 'string' || !path || isAbsolute(path)) throw unavailable();
    const target = await realpath(resolve(root, path));
    const name = basename(path);
    const inside = relative(root, target);
    if (!inside || inside === '..' || inside.startsWith('..' + sep) || isAbsolute(inside) ||
        !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/.test(name)) throw unavailable();
    return { target, name };
  }

  async function read(root: string, path: string, sizeLimit: number): Promise<InstallDownload> {
    try {
      const { target, name } = await locate(root, path);
      const handle = await open(target, 'r');
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.size > sizeLimit) throw unavailable();
        const extension = name.slice(name.lastIndexOf('.') + 1);
        return { filename: name, mediaType: Object.hasOwn(extensions, extension) ? extensions[extension] : 'application/octet-stream',
          bytes: await handle.readFile() };
      } finally {
        await handle.close();
      }
    } catch {
      throw unavailable();
    }
  }

  async function catalog() {
    if (!directory) throw missingDistribution();
    try {
      const root = await realpath(directory);
      const manifest: Distribution = JSON.parse((await read(root, 'manifest.json', 256 * 1024)).bytes.toString('utf8'));
      if (manifest.version !== 1 || !Array.isArray(manifest.installers) || !Array.isArray(manifest.assets)) throw missingDistribution();
      return { root, manifest };
    } catch {
      throw missingDistribution();
    }
  }

  return {
    async openHarborRuntime(_context, file) {
      if (file !== 'linux-amd64.tar.gz' && file !== 'linux-arm64.tar.gz') throw unavailable();
      const { root, manifest } = await catalog();
      const entry = manifest.assets.find(item => item?.key === 'harbor-runtime' && item.file === file);
      if (!entry?.sha256 || !/^[0-9a-f]{64}$/.test(entry.sha256)) throw unavailable();
      try {
        const { target, name } = await locate(root, entry.path);
        const handle = await open(target, 'r');
        try {
          const info = await handle.stat();
          if (!info.isFile() || !info.size || info.size > 512 * 1024 ** 2) throw unavailable();
          return { filename: name, size: info.size, sha256: entry.sha256, stream: handle.createReadStream() };
        } catch (error) {
          await handle.close();
          throw error;
        }
      } catch {
        throw unavailable();
      }
    },
    async listFrameworks(platform) {
      const { root, manifest } = await catalog();
      const expected = platform === 'windows' ? '.ps1' : '.sh';
      const result = new Set<string>();
      for (const entry of manifest.installers) {
        if (!entry || entry.platform !== platform || !Array.isArray(entry.frameworks) ||
            typeof entry.path !== 'string' || !entry.path.endsWith(expected)) continue;
        const framework = entry.variant === 'standard' && entry.frameworks.length === 1 ? entry.frameworks[0]
          : entry.frameworks.length === 0 && ['codex', 'deepseek-harness', 'mcts-xgovernor', 'pi-agent'].includes(entry.variant)
            ? entry.variant : undefined;
        if (typeof framework !== 'string' || result.has(framework)) continue;
        try {
          const { target } = await locate(root, entry.path);
          const info = await stat(target);
          if (info.isFile() && info.size <= maxBytes) result.add(framework);
        } catch {
          continue;
        }
      }
      return [...result];
    },
    async getInstaller(_context, selection) {
      const { root, manifest } = await catalog();
      const wanted = frameworkSet(selection.frameworks);
      const requested = manifest.installers.find(item => item && item.variant === selection.variant && item.platform === selection.platform &&
        Array.isArray(item.frameworks) && item.frameworks.every(value => typeof value === 'string') && frameworkSet(item.frameworks) === wanted);
      if (!requested) throw unavailable();
      const expected = selection.platform === 'windows' ? '.ps1' : '.sh';
      if (typeof requested.path !== 'string' || !requested.path.endsWith(expected)) throw unavailable();
      return { ...await read(root, requested.path, maxBytes), mediaType: 'application/octet-stream' };
    },
    async getAsset(_context, selection) {
      const { root, manifest } = await catalog();
      const requested = manifest.assets.find(item => item && item.key === selection.key && item.file === selection.file);
      if (!requested) throw unavailable();
      return read(root, requested.path, maxBytes);
    },
  };
}
