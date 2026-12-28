import assert from 'node:assert/strict';
import { getEventListeners, once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { artifactConfig } from '../../../../../apps/server/src/bootstrap/config';
import { createS3ArtifactStore } from '../../../../../packages/core/foundation/storage/adapters/artifacts/s3';
import { s3Configuration } from '../../../../../packages/core/foundation/storage/adapters/artifacts/s3/config';

const env = { STORAGE_ARTIFACT_ADAPTER: 's3', OBS_URL: 'localhost:9000', OBS_BUCKET: 'test-bucket',
  OBS_ACCESS_KEY: 'example-access', OBS_SECRET_KEY: 'example-secret' };
const context = { projectId: 'project', workspaceId: 'workspace', principalId: 'actor', requestId: 'request' };

async function* content() {
  yield Buffer.from('test');
}

async function serve(t: TestContext, handler: RequestListener) {
  const server = createServer(handler).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const config = { ...s3Configuration({ ...env, OBS_URL: '127.0.0.1:' + address.port }), partSize: 5 * 1024 * 1024 };
  const adapter = createS3ArtifactStore(config);
  t.after(async () => {
    await adapter.close?.();
    server.close();
    server.closeAllConnections();
  });
  return adapter.store;
}

test('filesystem remains the default and selecting S3 requires a complete, valid configuration', () => {
  assert.deepEqual(artifactConfig({ PLATFORM_ARTIFACT_DIRECTORY: '/local', OBS_URL: 'unused' }), { artifactDirectory: '/local' });
  assert.throws(() => artifactConfig({}), /PLATFORM_ARTIFACT_DIRECTORY/);
  assert.throws(() => artifactConfig({ ...env, STORAGE_ARTIFACT_ADAPTER: 'other' }), /STORAGE_ARTIFACT_ADAPTER/);
  for (const key of ['OBS_BUCKET', 'OBS_URL', 'OBS_ACCESS_KEY', 'OBS_SECRET_KEY']) {
    assert.throws(() => artifactConfig({ ...env, [key]: ' ', PLATFORM_ARTIFACT_DIRECTORY: '/local' }), new RegExp(key));
  }
  for (const url of ['https://user:secret@host', 'https://host/x', 'host?a=1', 'host#key', 'ftp://host', 'host:0']) {
    assert.throws(() => s3Configuration({ ...env, OBS_URL: url }), { message: 'Invalid OBS_URL' });
  }
  for (const bucket of ['a', 'a..b', 'UpperCase', 'a/b', '127.0.0.1']) {
    assert.throws(() => s3Configuration({ ...env, OBS_BUCKET: bucket }), /Invalid OBS_BUCKET/);
  }
});

test('OBS signing uses a single bucket and explicit endpoint schemes take priority over OBS_SECURE', () => {
  const config = s3Configuration(env);
  assert.deepEqual(config, { bucket: env.OBS_BUCKET, accessKey: env.OBS_ACCESS_KEY, secretKey: env.OBS_SECRET_KEY,
    endPoint: 'localhost', port: 9000, pathStyle: true, useSSL: false, verify: true, region: 'default' });
  assert.equal(s3Configuration({ ...env, OBS_SECURE: 'YES' }).useSSL, true);
  assert.equal(s3Configuration({ ...env, OBS_URL: 'http://localhost', OBS_SECURE: '1' }).useSSL, false);
  assert.equal(s3Configuration({ ...env, OBS_TLS_VERIFY: 'unknown' }).verify, true);
  for (const value of ['off', 'No', '0', 'false']) {
    assert.equal(s3Configuration({ ...env, OBS_TLS_VERIFY: value }).verify, false);
  }
  const endpoint = 'obs.cn-north-4.myhuaweicloud.com';
  for (const host of [endpoint, env.OBS_BUCKET + '.' + endpoint]) {
    const obs = s3Configuration({ ...env, OBS_URL: 'https://' + host + '/', OBS_SECURE: 'false', OBS_REGION: 'cn-north-4' });
    assert.equal(obs.endPoint, endpoint);
    assert.equal(obs.pathStyle, false);
    assert.equal(obs.useSSL, true);
    assert.equal(obs.region, 'cn-north-4');
  }
  for (const prefix of ['old-bucket', 'team.old', 'obs.old']) {
    assert.throws(() => s3Configuration({ ...env, OBS_URL: `https://${prefix}.${endpoint}:443/` }),
      /OBS_URL.*OBS_BUCKET/);
  }
  const dotted = s3Configuration({ ...env, OBS_BUCKET: 'team.logs', OBS_URL: 'team.logs.' + endpoint });
  assert.equal(dotted.endPoint, endpoint);
  assert.equal(dotted.pathStyle, false);
  const minio = s3Configuration({ ...env, OBS_URL: 'https://gateway.obs.example.com:9000' });
  assert.equal(minio.endPoint, 'gateway.obs.example.com');
  assert.equal(minio.pathStyle, true);
});

test('100 concurrent writes share the first bucket check and later writes reuse it', async t => {
  let checks = 0;
  let uploads = 0;
  const store = await serve(t, (req, res) => {
    if (req.method === 'HEAD') {
      checks++;
      return res.writeHead(200).end();
    }
    req.resume();
    uploads++;
    res.writeHead(200, { etag: '"ok"' }).end();
  });
  await Promise.all(Array.from({ length: 100 }, () => store.put(context, content())));
  assert.equal(checks, 1);
  assert.equal(uploads, 100);
  await store.put(context, content());
  assert.equal(checks, 1);
  assert.equal(uploads, 101);
});

test('cancelling the first writer leaves the shared bucket check running for a peer', { timeout: 5000 }, async t => {
  const first = new AbortController();
  const peer = new AbortController();
  const methods: string[] = [];
  let finishCheck: (() => void) | undefined;
  const store = await serve(t, (req, res) => {
    methods.push(req.method!);
    if (req.method === 'HEAD') {
      finishCheck = () => res.writeHead(200).end();
      return;
    }
    req.resume();
    res.writeHead(200, { etag: '"ok"' }).end();
  });
  const cancelled = assert.rejects(store.put({ ...context, signal: first.signal }, content()), { name: 'AbortError' });
  while (!finishCheck) await delay(5, undefined, { signal: t.signal });
  const upload = store.put({ ...context, signal: peer.signal }, content());
  while (!getEventListeners(peer.signal, 'abort').length) await delay(5, undefined, { signal: t.signal });
  first.abort();
  await cancelled;
  finishCheck();
  await upload;
  assert.deepEqual(methods, ['HEAD', 'PUT']);
  assert.equal(getEventListeners(peer.signal, 'abort').length, 0);
});

test('a deleted bucket is checked and recreated on the next write without replaying a failed upload', async t => {
  const methods: string[] = [];
  let missing = false;
  const store = await serve(t, (req, res) => {
    req.resume();
    if (req.method === 'HEAD') {
      methods.push('check');
      return res.writeHead(missing ? 404 : 200).end();
    }
    if (req.url === '/test-bucket' || req.url === '/test-bucket/') {
      methods.push('create');
      missing = false;
      return res.writeHead(200).end();
    }
    methods.push('upload');
    if (missing) return res.writeHead(404, { 'content-type': 'application/xml' })
      .end('<Error><Code>NoSuchBucket</Code></Error>');
    res.writeHead(200, { etag: '"ok"' }).end();
  });
  await store.put(context, content());
  missing = true;
  await assert.rejects(store.put(context, content()), { message: 'S3 artifact upload failed (NoSuchBucket)' });
  await store.put(context, content());
  await store.put(context, content());
  assert.deepEqual(methods, ['check', 'upload', 'upload', 'check', 'create', 'upload', 'upload']);
});

test('permission failures never trigger bucket creation or expose provider messages', async t => {
  const methods: string[] = [];
  const store = await serve(t, (req, res) => {
    methods.push(req.method!);
    res.writeHead(403).end();
  });
  await assert.rejects(store.put(context, content()), /bucket check failed/);
  await assert.rejects(store.put(context, content()), /bucket check failed/);
  assert.deepEqual(methods, ['HEAD', 'HEAD']);
});

test('failed uploads are not retried or published and errors omit response bodies', async t => {
  const paths: string[] = [];
  const store = await serve(t, (req, res) => {
    if (req.method === 'HEAD') return res.writeHead(200).end();
    paths.push(req.url!);
    res.writeHead(403, { 'content-type': 'application/xml' })
      .end('<Error><Code>AccessDenied</Code><Message>' + env.OBS_SECRET_KEY + '</Message></Error>');
  });
  await assert.rejects(store.put(context, content()), { message: 'S3 artifact upload failed (AccessDenied)' });
  assert.equal(paths.length, 1);
  assert.match(paths[0], /^\/test-bucket\/[a-f0-9]{64}\/[a-f0-9]{64}$/);
});

test('the provider must acknowledge uploaded bytes and transient failures do not retry', async t => {
  let attempts = 0;
  let checks = 0;
  const store = await serve(t, (req, res) => {
    if (req.method === 'HEAD') {
      checks++;
      return res.writeHead(200).end();
    }
    attempts++;
    res.writeHead(attempts === 1 ? 200 : 503).end('unexpected response');
  });
  await assert.rejects(store.put(context, content()), { message: 'S3 artifact upload failed (MissingETag)' });
  await assert.rejects(store.put(context, content()), { message: 'S3 artifact upload failed (HTTP 503)' });
  assert.equal(attempts, 2);
  assert.equal(checks, 1);
});

test('multipart failure or cancellation aborts only the current upload and preserves the original error', async t => {
  const controller = new AbortController();
  const requests: string[] = [];
  let attempt = 0;
  const store = await serve(t, (req, res) => {
    const query = new URL(req.url!, 'http://localhost').searchParams;
    if (req.method === 'HEAD') return res.writeHead(200).end();
    if (req.method === 'POST' && query.has('uploads')) {
      const id = 'own-' + ++attempt;
      return res.writeHead(200, { 'content-type': 'application/xml' }).end(
        '<InitiateMultipartUploadResult><UploadId>' + id + '</UploadId></InitiateMultipartUploadResult>');
    }
    requests.push(req.method + ' ' + query.get('uploadId'));
    if (req.method === 'PUT') {
      req.resume();
      if (attempt === 2) return controller.abort();
      return req.on('end', () => res.writeHead(503).end());
    }
    res.writeHead(403).end();
  });
  async function* large() { yield Buffer.alloc(6 * 1024 * 1024); }
  await assert.rejects(store.put(context, large()), /upload failed \(HTTP 503\)/);
  await assert.rejects(store.put({ ...context, signal: controller.signal }, large()), { name: 'AbortError' });
  assert.deepEqual(requests, ['PUT own-1', 'DELETE own-1', 'PUT own-2', 'DELETE own-2']);
});

test('cancellation and incomplete input stop publication, including in-flight requests', { timeout: 5000 }, async t => {
  const controller = new AbortController();
  let hits = 0;
  const store = await serve(t, (req, res) => {
    hits++;
    if (hits === 1) return controller.abort();
    req.resume();
    res.writeHead(200, { etag: '"ok"' }).end();
  });
  async function* partial() {
    yield Buffer.from('partial');
    throw new Error('disconnected');
  }
  await assert.rejects(store.put(context, partial()), /disconnected/);
  assert.equal(hits, 0);
  const cancelled = { ...context, signal: controller.signal };
  await assert.rejects(store.put(cancelled, content()), { name: 'AbortError' });
  await assert.rejects(store.put(cancelled, content()), { name: 'AbortError' });
  assert.equal(hits, 1);
  await store.put(context, content());
  assert.equal(hits, 3);
});
