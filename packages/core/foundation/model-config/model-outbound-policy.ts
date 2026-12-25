import { lookup } from 'node:dns/promises';
import { isIP, SocketAddress } from 'node:net';
import { modelConfigError } from './model-configuration-input';

export type ModelHostResolver = (hostname: string) => Promise<readonly string[]>;

export interface ModelTarget {
  readonly url: URL;
  readonly addresses: readonly string[];
}

type AddressClass = 'public' | 'private' | 'blocked';

function normalizeAddress(value: string): string | undefined {
  if (!value || value.includes('%')) return undefined;
  const version = isIP(value);
  if (version === 4) return value;
  if (version !== 6) return undefined;
  return new SocketAddress({ address: value, family: 'ipv6' }).address.replace(/^::ffff:(?=\d+\.)/, '');
}

function ipv4Class(value: string): AddressClass {
  const [a, b, c] = value.split('.').map(Number);
  if (![a, b, c].every(Number.isInteger)) return 'blocked';
  if (a === 0 || a >= 224 ||
      (a === 169 && b === 254) ||
      (a === 192 && b === 0 && (c === 0 || c === 2)) ||
      (a === 192 && b === 88 && c === 99) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) ||
      (a === 203 && b === 0 && c === 113)) return 'blocked';
  if (a === 10 || (a === 100 && b >= 64 && b <= 127) || a === 127 ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return 'private';
  return 'public';
}

function ipv6Class(value: string): AddressClass {
  if (value === '::') return 'blocked';
  if (value === '::1') return 'private';
  const head = Number.parseInt(value.split(':', 1)[0], 16);
  if (!Number.isFinite(head)) return 'blocked';
  if (head < 0x2000 || head > 0x3fff) {
    if ((head & 0xfe00) === 0xfc00) return 'private';
    return 'blocked';
  }
  if (value.startsWith('2001:db8:') || value.startsWith('3fff:')) return 'blocked';
  return 'public';
}

function addressClass(value: string): AddressClass {
  const normalized = normalizeAddress(value);
  if (!normalized) return 'blocked';
  return isIP(normalized) === 4 ? ipv4Class(normalized) : ipv6Class(normalized);
}

async function resolveHostname(hostname: string): Promise<readonly string[]> {
  const rows = await lookup(hostname, { all: true, verbatim: true });
  return rows.map(row => row.address);
}

function forbiddenTarget() {
  return modelConfigError('MODEL_CONFIGURATION_TARGET_FORBIDDEN', 'forbidden',
    'The model service must use a publicly reachable address.');
}

function unresolvableTarget() {
  return modelConfigError('MODEL_CONFIGURATION_TARGET_UNRESOLVABLE', 'upstream-failure',
    'The model service address could not be resolved.', true);
}

/**
 * Applies the outbound policy shared by connection tests and model execution.
 * Link-local/metadata, multicast and reserved ranges are always rejected.
 * Loopback and private network ranges additionally require an explicit caller
 * permission; DNS answers are checked so a public hostname cannot resolve to a
 * private address.
 */
export async function authorizeModelTarget(url: URL, options: {
  allowPrivate: boolean;
  resolveHost?: ModelHostResolver;
}): Promise<ModelTarget> {
  const hostname = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
  let addresses: readonly string[];
  if (isIP(hostname)) {
    addresses = [hostname];
  } else {
    try {
      addresses = await (options.resolveHost ?? resolveHostname)(hostname);
    } catch {
      throw unresolvableTarget();
    }
    if (!addresses.length) throw unresolvableTarget();
  }
  const classes = addresses.map(addressClass);
  if (classes.includes('blocked') || (!options.allowPrivate && classes.includes('private'))) {
    throw forbiddenTarget();
  }
  return { url, addresses };
}

/** Compatibility wrapper for callers that only need a pass/fail check. */
export async function assertModelTargetAllowed(url: URL, options: {
  allowPrivate: boolean;
  resolveHost?: ModelHostResolver;
}): Promise<void> {
  await authorizeModelTarget(url, options);
}
