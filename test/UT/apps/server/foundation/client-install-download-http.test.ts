import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test, { type TestContext } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createClientInstallDownloadController } from '../../../../../apps/server/src/controllers/client-install-download';
import { json, type ProjectRequest } from '../../../../../apps/server/src/http/project-request';
import { createClientInstallApi, installAssets, installerVariants } from '../../../../../apps/web/src/lib/api/client-install';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/observation';
import { ApplicationError, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { createClientInstallDownloadMock } from '../../../../../packages/core/foundation/device-management/adapters/client-install-download-mock';

const prefix = '/v1/platform';
const token = 'local-download-test-credential';
async function setup(t: TestContext) {
  const authorize: ProjectRequest = async (req, projectId, requestId) => {
    if (req.headers.authorization !== 'Bearer ' + token) {
      throw new ApplicationError({
        code: 'PROJECT_SESSION_REQUIRED', category: 'unauthenticated', safeMessage: 'Sign in to continue.', retryable: false,
      });
    }
    assert.equal(projectId, 'mock-project');
    return { projectId, workspaceId: projectId, requestId, principalId: 'fixture' };
  };
  const controller = createClientInstallDownloadController(createClientInstallDownloadMock(), authorize, 'mock-project');
  const server = createServer((req, res) => {
    void controller(req, res, new URL(req.url!, 'http://local'), 'download-test').then(handled => {
      if (!handled) json(res, 404, { code: 'ROUTE_NOT_FOUND' });
    }).catch(error => {
      if (error instanceof ApplicationError) json(res, httpStatusForError(error.definition.category), {
        code: error.definition.code, message: error.definition.safeMessage,
        retryable: error.definition.retryable, error_id: 'fixture-error', request_id: 'download-test',
      });
      else json(res, 500, { code: 'TEST_ERROR', message: error.message });
    });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = 'http://127.0.0.1:' + address.port;
  const client = createClientInstallApi(async (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set('Authorization', 'Bearer ' + token);
    return fetch(origin + String(input), { ...init, headers });
  });
  return { origin, client };
}

test('migrated installer client downloads harmless Bash and PowerShell artifacts for allowed variants', async t => {
  const { client, origin } = await setup(t);
  for (const variant of Object.keys(installerVariants) as (keyof typeof installerVariants)[]) {
    for (const platform of installerVariants[variant].platforms) {
      const frameworks = variant === 'standard' ? ['opencode', 'codex'] : [];
      const artifact = await client.downloadVariant(variant, platform, frameworks);
      assert.equal(artifact.type, 'application/octet-stream');
      const script = await artifact.text();
      assert.match(script, platform === 'windows' ? /^Write-Output /m : /^#!\/usr\/bin\/env bash/m);
      assert.match(script, /Agent Insight Mock/);
      assert.match(script, /exit 1/);
      assert.ok(!script.includes(token));
    }
  }
  const res = await fetch(origin + prefix + '/installers/standard?platform=linux&frameworks=opencode', {
    headers: { Authorization: 'Bearer ' + token },
  });
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="agent-insight-standard-setup.sh"');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
});

test('migrated asset client gets a real gzip archive and typed message fixture', async t => {
  const { client } = await setup(t);
  for (const kind of ['ras', 'client']) {
    const bundle = await client.downloadAsset('bundle', kind);
    assert.equal(bundle.type, 'application/gzip');
    const tar = gunzipSync(Buffer.from(await bundle.arrayBuffer()));
    assert.equal(tar.subarray(0, 100).toString('ascii').replace(/\0.*$/, ''), 'README.txt');
    assert.equal(tar.subarray(257, 262).toString('ascii'), 'ustar');
    assert.match(tar.subarray(512, 1024).toString(), new RegExp('Mock.*' + kind));
    assert.equal(tar.readUInt32BE(1024), 0);
  }
  const samples = JSON.parse(await (await client.downloadAsset('example-messages')).text());
  assert.equal(samples.mock, true);
  assert.equal(samples.message.type, 'evaluation.execute');
  assert.equal(samples.ack.messageId, samples.message.messageId);
  assert.equal(samples.ack.receivedDigest, samples.message.payload.digest);
  assert.equal(samples.message.payload.sizeBytes, Buffer.byteLength(JSON.stringify(samples.examplePayload)));
  const collector = await (await client.downloadAsset('opencode')).text();
  assert.match(collector, /^\/\* Agent Insight Mock/);
  const archive = await client.downloadAsset('codex.assets', 'codex-collector-bundle.zip');
  assert.equal(archive.type, 'application/zip');
  const zip = Buffer.from(await archive.arrayBuffer());
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50);
  assert.match(zip.toString(), /README\.txt.*Mock/s);
  const metadata = JSON.parse(await (await client.downloadAsset('pi-agent.assets', 'package.json')).text());
  assert.equal(metadata.private, true);
  assert.match(metadata.description, /Mock/);
  await assert.rejects(client.downloadAsset('qoder-desktop-vsix'), failure => {
    assert.ok(failure instanceof ApiRequestError);
    assert.equal(failure.status, 404);
    assert.equal(failure.details.code, 'INSTALL_ASSET_MOCK_UNAVAILABLE');
    return true;
  });

});

test('all visible asset selections provide safe fixtures or a coded scope error', async t => {
  const { client } = await setup(t);
  const unsupportedAssets = new Set(['qoder-desktop-vsix', 'trae']);
  const unsupportedFiles = new Set(['Content_Types.xml', 'extension.vsixmanifest']);
  const choices = Object.keys(installAssets) as (keyof typeof installAssets)[];
  for (const key of choices) {
    const asset = installAssets[key];
    const files = 'files' in asset ? [...asset.files] : [undefined];
    for (const file of files) {
      if (unsupportedAssets.has(key) || (file && unsupportedFiles.has(file))) {
        await assert.rejects(client.downloadAsset(key, file), failure =>
          failure instanceof ApiRequestError && failure.details.code === 'INSTALL_ASSET_MOCK_UNAVAILABLE');
      } else {
        const artifact = await client.downloadAsset(key, file);
        assert.ok(artifact.size > 0, key + '/' + (file ?? ''));
      }
    }
  }
});

test('require authentication and reject invalid keys, combinations, and file parameters', async t => {
  const { origin } = await setup(t);
  const unauthorized = await fetch(origin + prefix + '/install-assets/example-messages');
  assert.equal(unauthorized.status, 401);
  const headers = { Authorization: 'Bearer ' + token };
  const invalid = [
    '/installers/%2Fbad?platform=linux',
    '/installers/unregistered?platform=linux',
    '/installers/standard?platform=linux',
    '/installers/standard?platform=linux&frameworks=unknown',
    '/installers/standard?platform=windows&frameworks=dify',
    '/installers/standard?platform=macos&frameworks=opencode,opencode',
    '/installers/standard?platform=linux&platform=macos&frameworks=opencode',
    '/installers/ras-client?platform=windows',
    '/install-assets/bundle?file=../secret',
    '/install-assets/bundle?file=ras&file=client',
    '/install-assets/codex.assets?file=unregistered.cjs',
    '/install-assets/example-messages?file=secret',
  ];
  for (const path of invalid) {
    const response = await fetch(origin + prefix + path, { headers });
    assert.equal(response.status, 400, path);
    assert.equal((await response.json()).request_id, 'download-test');
  }
});
