import type { Logger } from '../../../../../../packages/core/foundation/common/logging/logger';

const maxBytes = 512;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const codePattern = /^WEB_[A-Z0-9_]{1,96}$/;

export function createClientErrorIngest(logger: Logger, now = Date.now) {
  let minute = -1;
  let logged = 0;
  return async (request: Request) => {
    const origin = request.headers.get('origin');
    const url = new URL(request.url);
    const answer = () => new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
    if (request.headers.get('sec-fetch-site') !== 'same-origin' ||
        origin !== url.protocol + '//' + (request.headers.get('host') || url.host) ||
        !/^application\/json(?:;|$)/i.test(request.headers.get('content-type') ?? '') ||
        Number(request.headers.get('content-length')) > maxBytes) return answer();
    const bucket = Math.floor(now() / 60_000);
    if (minute !== bucket) { minute = bucket; logged = 0; }
    if (logged >= 120) return answer();
    const reader = request.body?.getReader();
    if (!reader) return answer();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) { await reader.cancel(); return answer(); }
        chunks.push(value);
      }
      const value: unknown = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
      if (!value || typeof value !== 'object') return answer();
      const { code, errorId } = value as { code?: unknown; errorId?: unknown };
      if (typeof code !== 'string' || !codePattern.test(code) || typeof errorId !== 'string' ||
          !uuid.test(errorId) || logged >= 120) return answer();
      logged++;
      logger.log('warn', 'Browser request failed', { module: 'web.client', code, errorId, requestId: errorId });
    } catch {
      return answer();
    }
    return answer();
  };
}
