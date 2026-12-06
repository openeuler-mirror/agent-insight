import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { RasDeviceSnapshot, RasPlatform } from '../../../../../packages/core/foundation/device-management/device-management-service';
import { deviceIdPattern } from '../../communication/device-request';

type Reference = Pick<RasDeviceSnapshot, 'platform' | 'configRef' | 'configVersion' | 'checksum'>;
export type LocalRasReceipt = Reference & { clientId: string };
const maxBytes = 128 * 1024;
const fail = (code: string) => new Error('DEVICE_CONFIGURATION_' + code);
const checksum = (value: string | Uint8Array) => 'sha256:' + createHash('sha256').update(value).digest('hex');

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function configReference(value: unknown): value is Reference & Record<string, unknown> {
  return record(value) && ['opencode', 'openjiuwen', 'xiaoo'].includes(value.platform as string) &&
    typeof value.configRef === 'string' && deviceIdPattern.test(value.configRef) &&
    typeof value.configVersion === 'string' && /^[A-Za-z0-9@._-]{1,256}$/.test(value.configVersion) &&
    typeof value.checksum === 'string' && /^sha256:[0-9a-f]{64}$/.test(value.checksum);
}

export function verifyRasSnapshot(value: unknown, clientId: string, at = Date.now()): { receipt: LocalRasReceipt; text: string } {
  if (!record(value) || !configReference(value) || value.scope !== 'client' || value.clientId !== clientId ||
    typeof value.expiresAt !== 'string' || !(Date.parse(value.expiresAt) > at) || !record(value.config)) throw fail('SNAPSHOT_INVALID');
  const version = /^ras-config@1-(0|[1-9][0-9]*)-(.+)$/.exec(value.configVersion);
  if (value.schemaVersion !== 'ras-config@1' || !version || !Number.isSafeInteger(Number(version[1])) || version[2] !== value.configRef) {
    throw fail('SNAPSHOT_VERSION_MISMATCH');
  }
  const text = JSON.stringify(value.config);
  if (Buffer.byteLength(text) > maxBytes) throw fail('SNAPSHOT_INVALID');
  if (checksum(text) !== value.checksum) throw fail('CHECKSUM_MISMATCH');
  const { platform, configRef, configVersion } = value;
  return { receipt: { platform, configRef, configVersion, checksum: value.checksum, clientId }, text };
}

async function boundedRead(path: string) {
  const flags = constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const file = await open(path, flags);
  try {
    const value = await file.stat();
    if (!value.isFile() || value.size > maxBytes) throw fail('LOCAL_INVALID');
    const buffer = Buffer.alloc(value.size + 1);
    const { bytesRead } = await file.read(buffer);
    if (value.size !== bytesRead) throw fail('LOCAL_INVALID');
    return buffer.subarray(0, bytesRead);
  } finally { await file.close(); }
}

async function existing(path: string) {
  try { return await boundedRead(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

async function replace(path: string, text: string) {
  if ((await existing(path))?.equals(Buffer.from(text))) return;
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    const file = await open(temporary, 'wx', 0o600);
    try { await file.writeFile(text); await file.sync(); }
    finally { await file.close(); }
    await rename(temporary, path);
  } finally { await unlink(temporary).catch(() => undefined); }
}

function revision(version: string) {
  return Number(/^ras-config@\d+-(\d+)-/.exec(version)?.[1] ?? -1);
}

export async function writeRasConfig(directory: string, loaded: { receipt: LocalRasReceipt; text: string }) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (!(await lstat(directory)).isDirectory()) throw fail('LOCAL_INVALID');
  const { receipt, text } = loaded;
  const path = join(directory, receipt.platform + '.receipt.json');
  const current = await existing(path);
  if (current) {
    const prior: unknown = JSON.parse(current.toString('utf8'));
    if (!record(prior) || !configReference(prior) || prior.clientId !== receipt.clientId) throw fail('LOCAL_IDENTITY_MISMATCH');
    if (revision(prior.configVersion) > revision(receipt.configVersion)) throw fail('LOCAL_REVISION_STALE');
  }
  await replace(join(directory, receipt.platform + '.json'), text);
  await replace(path, JSON.stringify(receipt));
  return receipt;
}

export async function readRasConfig(directory: string, platform: RasPlatform, clientId: string) {
  const receiptBytes = await boundedRead(join(directory, platform + '.receipt.json'));
  const receipt: unknown = JSON.parse(receiptBytes.toString('utf8'));
  if (!record(receipt) || !configReference(receipt) || receipt.clientId !== clientId || receipt.platform !== platform) throw fail('LOCAL_IDENTITY_MISMATCH');
  const bytes = await boundedRead(join(directory, platform + '.json'));
  if (checksum(bytes) !== receipt.checksum) throw fail('CHECKSUM_MISMATCH');
  const config: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (!record(config)) throw fail('LOCAL_INVALID');
  return { receipt: receipt as LocalRasReceipt, config, text: bytes.toString('utf8') };
}
