import { requestJson } from './json-request';

export async function readLoginMode(transport: typeof fetch, signal?: AbortSignal) {
  return await requestJson(transport, '/v1/auth/login-mode', signal) as { mode?: unknown } | null | undefined;
}
