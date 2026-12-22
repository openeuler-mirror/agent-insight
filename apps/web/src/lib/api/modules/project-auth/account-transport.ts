import { requestJson } from '../../shared/json-request';

export async function readLoginMode(transport: typeof fetch, signal?: AbortSignal) {
  return await requestJson(transport, '/v1/auth/login-mode', signal) as { mode?: unknown } | null | undefined;
}
