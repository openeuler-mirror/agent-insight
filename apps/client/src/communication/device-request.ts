export const deviceIdPattern = /^[A-Za-z0-9_-]{1,128}$/;
const responseLimit = 128 * 1024;

export class DeviceRequestError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(code);
  }
}

async function json(response: Response): Promise<unknown> {
  if (!response.body) return undefined;
  const reader = response.body.getReader();
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > responseLimit) throw new Error('DEVICE_RESPONSE_TOO_LARGE');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  return body ? JSON.parse(body) as unknown : undefined;
}

export function deviceBaseUrl(config: { url: string; projectId: string; token: string }) {
  const url = new URL(config.url);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
      url.username || url.password || url.search || url.hash || !deviceIdPattern.test(config.projectId) || !/^[!-~]{24,512}$/.test(config.token)) {
    throw new Error('DEVICE_CLIENT_CONFIGURATION_INVALID');
  }
  return url;
}

export function createDeviceRequest(config: { url: string; projectId: string; token: string }, route: string, scope: 'project' | 'platform' = 'project') {
  const url = deviceBaseUrl(config);
  const prefix = scope === 'project' ? `/v1/projects/${config.projectId}` : '/v1/platform';
  const base = url.href.replace(/\/$/, '') + prefix + route;

  return async function request(path: string, method: string, body: unknown, signal?: AbortSignal, fileHeaders?: Record<string, string>) {
    const multipart = body instanceof FormData;
    const file = body instanceof Uint8Array ? new Uint8Array(body) : undefined;
    const timeout = AbortSignal.timeout(multipart || file ? 90_000 : method === 'GET' ? 40_000 : 15_000);
    const response = await fetch(base + path, {
      method, body: file ?? (multipart ? body : body === undefined ? undefined : JSON.stringify(body)),
      headers: { Authorization: 'Bearer ' + config.token, Accept: 'application/json',
        ...(file ? fileHeaders : body === undefined || multipart ? {} : { 'Content-Type': 'application/json' }) },
      redirect: 'error', cache: 'no-store', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) {
      const failure = await json(response).catch(() => undefined) as { code?: string } | undefined;
      const code = failure?.code && /^[A-Z0-9_]{1,128}$/.test(failure.code) ? failure.code : 'DEVICE_HTTP_ERROR';
      throw new DeviceRequestError(response.status, code);
    }
    return json(response);
  };
}
