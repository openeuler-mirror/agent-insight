import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClientInstallApi } from '../../../../../apps/web/src/lib/api/client-install';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/observation';

test('downloads the selected installer without credentials in its URL', async () => {
  const api = createClientInstallApi(async (input, init) => {
    assert.equal(input, '/v1/platform/installers/standard?platform=windows&frameworks=opencode%2Ccodex');
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(init?.redirect, 'error');
    return new Response('script', { headers: { 'content-type': 'application/octet-stream' } });
  });
  assert.equal(await (await api.download('windows', ['opencode', 'codex'])).text(), 'script');
});

test('refuses an unexpected successful HTML document and keeps server errors', async () => {
  const html = createClientInstallApi(async () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } }));
  await assert.rejects(html.download('linux', ['opencode']), /WEB_INSTALLER_FORMAT/);
  const details = { code: 'FORBIDDEN', message: '无权限', error_id: 'err-id', request_id: 'req-id', retryable: false };
  const failure = createClientInstallApi(async () => Response.json(details, { status: 403 }));
  await assert.rejects(failure.download('linux', ['opencode']), error => {
    assert.ok(error instanceof ApiRequestError);
    assert.deepEqual(error.details, details);
    return true;
  });
});

test('downloads dedicated installers and allowlisted assets without accepting a file path', async () => {
  const calls: string[] = [];
  const api = createClientInstallApi(async input => {
    calls.push(String(input));
    return new Response('artifact', { headers: { 'content-type': 'application/zip' } });
  });
  const scripts = createClientInstallApi(async input => {
    calls.push(String(input));
    return new Response('script', { headers: { 'content-type': 'application/octet-stream' } });
  });
  await scripts.downloadVariant('ras-client', 'linux', []);
  await api.downloadAsset('codex.assets', 'codex-collector-bundle.zip');
  await assert.rejects(api.downloadAsset('codex.assets', '../local.env'), /WEB_UNKNOWN_INSTALL_ASSET/);
  assert.deepEqual(calls, [
    '/v1/platform/installers/ras-client?platform=linux',
    '/v1/platform/install-assets/codex.assets?file=codex-collector-bundle.zip',
  ]);
});

test('creates a device enrollment token with an HTTPS session without putting it in a URL or selecting response commands', async () => {
  const api = createClientInstallApi(async (input, init) => {
    assert.equal(input, '/v1/platform/reliability/install-tokens');
    assert.equal(init?.method, 'POST');
    assert.equal(init?.credentials, 'same-origin');
    assert.deepEqual(JSON.parse(String(init?.body)), { platform: 'macos' });
    return Response.json({ installToken: 'sample-enrollment-only', expiresAt: '2026-11-28T10:25:00Z', commands: {} }, { status: 201 });
  }, 'https:');
  assert.deepEqual(await api.enrollmentToken('macos'), { installToken: 'sample-enrollment-only', expiresAt: '2026-11-28T10:25:00Z' });
});
