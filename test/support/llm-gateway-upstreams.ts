import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { TestContext } from 'node:test';

export async function gatewayUpstreams(t: TestContext) {
  const seen: { upstream: string; marker: string; credentialMatches: boolean; url?: string; requestId?: string }[] = [];
  const listen = async (upstream: string) => {
    const server = createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      seen.push({ upstream, marker: JSON.parse(body).model, url: req.url, requestId: req.headers['x-request-id'] as string | undefined,
        credentialMatches: req.headers.authorization === 'Bearer fixture-' + upstream });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
    await new Promise<void>((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
    t.after(async () => {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    });
    const address = server.address();
    assert(address && typeof address !== 'string');
    return 'http://127.0.0.1:' + address.port + '/v1';
  };
  const request = async (baseURL: string, marker: string, credential: string) => {
    const response = await fetch(baseURL + '/chat/completions', { method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + credential },
      body: JSON.stringify({ model: marker }), signal: AbortSignal.timeout(5000) });
    await response.text();
    assert.equal(response.status, 200);
    return response.headers.get('x-request-id');
  };
  return { a: await listen('A'), b: await listen('B'), seen, request };
}
