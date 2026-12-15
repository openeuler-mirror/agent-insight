import { deploymentProjectId } from '../../../packages/core/foundation/common/context/deployment-project';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { createDeviceRequest, DeviceRequestError, deviceIdPattern } from '../src/communication/device-request';

interface ConfigReference {
  platform: 'opencode' | 'openjiuwen' | 'xiaoo';
  configRef: string;
  configVersion: string;
  checksum: string;
}

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error('DEVICE_CLIENT_CONFIGURATION_MISSING_' + name);
  return value;
}

function reference(input: unknown): input is ConfigReference {
  const row = input as Partial<ConfigReference> | null;
  return !!row && (row.platform === 'opencode' || row.platform === 'openjiuwen' || row.platform === 'xiaoo') &&
    typeof row.configRef === 'string' && deviceIdPattern.test(row.configRef) &&
    typeof row.configVersion === 'string' && /^[A-Za-z0-9@._-]{1,256}$/.test(row.configVersion) &&
    typeof row.checksum === 'string' && /^sha256:[0-9a-f]{64}$/.test(row.checksum);
}

async function replaceFile(path: string, payload: string) {
  const current = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (current === payload) return;
  const temporary = path + '.' + randomUUID() + '.tmp';
  const output = await open(temporary, 'wx', 0o600);
  try {
    try {
      await output.writeFile(payload);
      await output.sync();
    } finally {
      await output.close();
    }
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}

async function main() {
  if (process.argv.length !== 2) throw new Error('DEVICE_CLIENT_INVALID_ARGUMENTS');
  const request = createDeviceRequest({
    url: required('DEVICE_CLIENT_URL'),
    token: required('DEVICE_CLIENT_TOKEN'),
    projectId: deploymentProjectId(process.env.DEVICE_CLIENT_PROJECT_ID),
  }, '/platform/reliability/clients');
  const clientId = required('DEVICE_CLIENT_ID');
  const directory = required('DEVICE_RAS_CONFIG_DIRECTORY');
  if (!deviceIdPattern.test(clientId)) throw new Error('DEVICE_CLIENT_CONFIGURATION_INVALID');
  const heartbeat = await request('/heartbeat', 'POST', {}) as { ok?: boolean; pendingConfigs?: unknown } | undefined;
  const pending = heartbeat?.pendingConfigs;
  if (!Array.isArray(pending) || pending.length > 3 || !pending.every(reference) ||
    new Set(pending.map(item => item.platform)).size !== pending.length) {
    throw new Error('DEVICE_CONFIGURATION_HEARTBEAT_INVALID');
  }
  if (pending.length === 0) return;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  for (const item of pending) {
    const snapshot = await request('/config-snapshots/' + item.configRef, 'GET', undefined) as
      (ConfigReference & { scope?: string; clientId?: string; expiresAt?: string; config?: unknown }) | undefined;
    if (!reference(snapshot) || snapshot.scope !== 'client' || snapshot.clientId !== clientId ||
      snapshot.platform !== item.platform || snapshot.configVersion !== item.configVersion ||
      snapshot.configRef !== item.configRef || snapshot.checksum !== item.checksum ||
      typeof snapshot.expiresAt !== 'string' || !(Date.parse(snapshot.expiresAt) > Date.now()) ||
      !snapshot.config || typeof snapshot.config !== 'object' || Array.isArray(snapshot.config)) {
      throw new Error('DEVICE_CONFIGURATION_SNAPSHOT_INVALID');
    }
    const payload = JSON.stringify(snapshot.config);
    if ('sha256:' + createHash('sha256').update(payload).digest('hex') !== item.checksum) {
      throw new Error('DEVICE_CONFIGURATION_CHECKSUM_MISMATCH');
    }
    await replaceFile(join(directory, item.platform + '.json'), payload);
    if (item.platform === 'opencode') {
      await replaceFile(join(directory, 'opencode.receipt.json'), JSON.stringify({ ...item, clientId }));
    }
    await request('/config-loads', 'POST', {
      platform: item.platform, configVersion: item.configVersion, checksum: item.checksum, status: 'written',
    });
  }
}

void main().catch(error => {
  const code = error instanceof DeviceRequestError ? error.code
    : error instanceof Error && /^DEVICE_[A-Z0-9_]+$/.test(error.message) ? error.message : 'DEVICE_CONFIGURATION_WRITE_FAILED';
  process.stderr.write(code + '\n');
  process.exitCode = 1;
});
