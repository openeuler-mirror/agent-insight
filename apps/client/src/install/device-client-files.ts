import { randomUUID } from 'node:crypto';
import { lstat, open, readFile, rename, unlink } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { deviceIdPattern } from '../communication/device-request';

export const deviceInstallOrigin = (value: string) => {
  let url: URL;
  try { url = new URL(value); } catch { return; }
  return (url.protocol === 'https:' || url.protocol === 'http:') &&
    value === url.origin ? url.origin : undefined;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const tokenPattern = /^[A-Za-z0-9._~-]{24,512}$/;
const digest = /^[a-f0-9]{64}$/;
export const safeText = (value: unknown): value is string => typeof value === 'string' &&
  value.length > 0 && !/[\x00-\x1f\x7f]/.test(value);
const absolutePath = (value: unknown): value is string => safeText(value) && isAbsolute(value);
const optionalPath = (value: unknown) => value === undefined || absolutePath(value);
const optionalText = (value: unknown) => value === undefined || safeText(value);

export type InstalledIdentity = {
  version: 1;
  origin: string;
  clientId: string;
  deviceCredential: string;
  captureKey: string;
  enrollmentFingerprint: string;
};

export type InstalledService = {
  version: 1;
  agentVersion: string;
  workingDirectory: string;
  stateDirectory: string;
  readyFile: string;
  startId: string;
  path: string;
  opencodeBinary?: string;
  opencodeConfig?: string;
  opencodeModel?: string;
  benchmarkRuntime?: string;
  insightHome?: string;
  xdgConfigHome?: string;
  xiaooConfig?: string;
  jiuwenEnterpriseConfig?: string;
  jiuwenWsUrl?: string;
  jiuwenTraceRouting?: boolean;
};

export function isInstalledIdentity(value: unknown): value is InstalledIdentity {
  if (!value || typeof value !== 'object') return false;
  const { version, origin, clientId, deviceCredential, captureKey, enrollmentFingerprint } = value as Partial<InstalledIdentity>;
  return version === 1 && typeof origin === 'string' && !!deviceInstallOrigin(origin) &&
    typeof clientId === 'string' && deviceIdPattern.test(clientId) &&
    typeof deviceCredential === 'string' && tokenPattern.test(deviceCredential) &&
    typeof captureKey === 'string' && tokenPattern.test(captureKey) &&
    typeof enrollmentFingerprint === 'string' && digest.test(enrollmentFingerprint);
}

export function isInstalledService(value: unknown): value is InstalledService {
  if (!value || typeof value !== 'object') return false;
  const service = value as Partial<InstalledService>;
  return service.version === 1 && safeText(service.agentVersion) && absolutePath(service.workingDirectory) &&
    absolutePath(service.stateDirectory) && absolutePath(service.readyFile) &&
    typeof service.startId === 'string' && uuid.test(service.startId) && typeof service.path === 'string' &&
    (service.path === '' || safeText(service.path)) &&
    optionalPath(service.opencodeBinary) && optionalPath(service.opencodeConfig) && optionalText(service.opencodeModel) &&
    optionalPath(service.benchmarkRuntime) &&
    optionalPath(service.insightHome) && optionalPath(service.xdgConfigHome) && optionalPath(service.xiaooConfig) &&
    optionalPath(service.jiuwenEnterpriseConfig) && optionalText(service.jiuwenWsUrl) &&
    (service.jiuwenTraceRouting === undefined || typeof service.jiuwenTraceRouting === 'boolean');
}

export async function readPrivateJson(path: string): Promise<unknown> {
  const file = await lstat(path);
  if (!file.isFile() || file.nlink !== 1 || (file.mode & 0o077) || file.size > 128 * 1024 ||
    (process.getuid && file.uid !== process.getuid())) throw new Error('DEVICE_CLIENT_PRIVATE_FILE_REQUIRED');
  return JSON.parse(await readFile(path, 'utf8')) as unknown;
}

export async function writeAtomicFile(path: string, content: string | Uint8Array, mode = 0o600) {
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    const file = await open(temporary, 'wx', mode);
    try {
      await file.writeFile(content);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}
