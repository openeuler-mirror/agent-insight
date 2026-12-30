import { request as httpRequest, type RequestOptions } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';
import type { ModelTarget } from '../model-outbound-policy';

/**
 * A fetch-compatible transport that can only connect to addresses already
 * authorized by the model outbound policy. The third argument is deliberately
 * explicit: a plain fetch implementation cannot pin DNS and must not be used
 * for model traffic.
 */
export type ModelTransport = (url: URL, init: RequestInit, target?: ModelTarget) => Promise<Response>;

function bufferedBody(body: BodyInit | null | undefined): string | Uint8Array | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string') return body;
  if (body instanceof URLSearchParams) return body.toString();
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  throw new Error('The model transport only supports buffered request bodies.');
}

/**
 * Connect to the IP selected by the outbound policy instead of resolving the
 * URL hostname again. Keeping the original URL as the request target preserves
 * the Host header and TLS SNI/certificate hostname validation. Redirects are
 * never followed.
 */
export function createPinnedModelTransport(): ModelTransport {
  return async (url, init, target) => {
    if (!target) throw new Error('The model transport requires an authorized target.');
    if (target.url.href !== url.href) throw new Error('The model transport target does not match the request URL.');
    const addresses = target.addresses.map(address => ({ address, family: isIP(address) }))
      .filter((item): item is { address: string; family: 4 | 6 } => item.family === 4 || item.family === 6);
    if (!addresses.length) throw new Error('The model target has no authorized address.');

    const chunk = bufferedBody(init.body);
    const headers = new Headers(init.headers);
    if (chunk !== undefined && !headers.has('content-length')) headers.set('content-length', String(Buffer.byteLength(chunk)));
    if (!headers.has('accept-encoding')) headers.set('accept-encoding', 'identity');
    const headerRecord: Record<string, string> = {};
    headers.forEach((value, key) => { headerRecord[key] = value; });
    const hostname = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
    const options = {
      method: init.method ?? 'GET',
      headers: headerRecord,
      agent: false,
      signal: init.signal ?? undefined,
      lookup: (_hostname: string, lookupOptions: { all?: boolean },
        callback: (error: NodeJS.ErrnoException | null, address: string | { address: string; family: number }[], family?: number) => void) => {
        if (lookupOptions.all) callback(null, addresses);
        else callback(null, addresses[0].address, addresses[0].family);
      },
    } as unknown as RequestOptions;
    if (url.protocol === 'https:') (options as RequestOptions & { servername?: string }).servername = hostname;

    return await new Promise<Response>((resolve, reject) => {
      let settled = false;
      const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
      const client = request(url, options, response => {
        const status = response.statusCode ?? 502;
        if (status >= 300 && status < 400) {
          response.resume();
          client.destroy();
          settled = true;
          reject(new Error('The model transport refused a redirect.'));
          return;
        }
        const responseHeaders = new Headers();
        for (const [name, value] of Object.entries(response.headers)) {
          if (Array.isArray(value)) for (const item of value) responseHeaders.append(name, item);
          else if (value !== undefined) responseHeaders.append(name, String(value));
        }
        const noBody = status === 204 || status === 205 || status === 304;
        if (noBody) response.resume();
        const body = noBody ? null : Readable.toWeb(response) as unknown as ReadableStream<Uint8Array>;
        settled = true;
        resolve(new Response(body, { status, statusText: response.statusMessage ?? '', headers: responseHeaders }));
      });
      client.on('error', error => {
        if (settled) return;
        settled = true;
        reject(error);
      });
      if (chunk === undefined) client.end();
      else client.end(chunk);
    });
  };
}
