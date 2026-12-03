import { requestJson } from './json-request';

export function isHttpLoopback(protocol: string | undefined, hostname: string | undefined): boolean {
  return protocol === 'http:' && (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]');
}

export async function readLoginMode(transport: typeof fetch, signal?: AbortSignal) {
  return await requestJson(transport, '/v1/auth/login-mode', signal) as
    { mode?: unknown; allowHttpLoopback?: unknown } | null | undefined;
}

export async function allowsHttpLoopbackAccount(
  transport: typeof fetch, protocol: string | undefined, hostname: string | undefined, signal?: AbortSignal,
): Promise<boolean> {
  if (!isHttpLoopback(protocol, hostname)) return false;
  const config = await readLoginMode(transport, signal);
  return config?.mode === 'standalone' && config.allowHttpLoopback === true;
}
