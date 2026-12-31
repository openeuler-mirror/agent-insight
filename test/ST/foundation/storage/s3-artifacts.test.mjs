import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from 'minio';

const require = createRequire(import.meta.url);
require('tsx/cjs');
const { artifactConfig } = require('../../../../apps/server/src/bootstrap/config.ts');
const { createFilesystemArtifactStore } = require('../../../../packages/core/foundation/storage/adapters/artifacts/filesystem');
const { createPlatformStorage } = require('../../../../packages/core/foundation/storage/runtime/platform-runtime.ts');
const { migrateSqlite } = require('../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance.ts');
const { readSchemaPlan } = require('../../../../packages/core/foundation/storage/schema/schema-plan.ts');
const { createS3ArtifactStore } = require('../../../../packages/core/foundation/storage/adapters/artifacts/s3');
const { artifactKey } = require('../../../../packages/core/foundation/storage/adapters/artifacts/content.ts');

const context = { projectId: 'test', workspaceId: 'team', principalId: 'actor', requestId: 'test' };
const options = { skip: !process.env.MINIO_BINARY, timeout: 45_000 };

async function startMinio(t, secure) {
  const dir = await mkdtemp(join(tmpdir(), 'insight-minio-'));
  const certs = join(dir, 'certs');
  let child;
  t.after(async () => {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close');
      child.kill();
      await closed;
    }
    await rm(dir, { recursive: true, force: true });
  });
  await mkdir(certs);
  if (secure) execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=localhost', '-keyout', join(certs, 'private.key'), '-out', join(certs, 'public.crt')], { stdio: 'ignore' });
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = '127.0.0.1:' + server.address().port;
  server.close();
  await once(server, 'close');
  const env = { STORAGE_ARTIFACT_ADAPTER: 's3', OBS_URL: (secure ? 'https://' : 'http://') + address,
    OBS_BUCKET: 'insight-test', OBS_ACCESS_KEY: randomUUID().slice(0, 16), OBS_SECRET_KEY: randomUUID() };
  child = spawn(process.env.MINIO_BINARY, ['server', '--address', address, '--certs-dir', certs, join(dir, 'data')],
    { stdio: 'ignore', env: { HOME: dir, PATH: process.env.PATH, MINIO_BROWSER: 'off', MINIO_UPDATE: 'off',
      MINIO_ROOT_USER: env.OBS_ACCESS_KEY, MINIO_ROOT_PASSWORD: env.OBS_SECRET_KEY } });
  await once(child, 'spawn');
  const config = artifactConfig(env).artifactS3;

  for (let i = 0; i < 100; i++) {
    assert.equal(child.exitCode, null, 'MinIO exited during startup');
    const socket = connect(config.port, config.endPoint);
    try {
      await once(socket, 'connect');
      break;
    } catch (error) {
      if (i === 99) throw error;
      await delay(100);
    } finally { socket.destroy(); }
  }
  return { dir, config };
}

async function* chunks(...parts) {
  for (const part of parts) yield Buffer.from(part);
}

test('two instances share a bucket and preserve filesystem identities, isolation and integrity', options, async t => {
  const { config, dir } = await startMinio(t, false);
  const filename = join(dir, 'platform.sqlite3');
  await migrateSqlite(filename, readSchemaPlan('packages/core/foundation/storage/schema/transactional/sqlite/upgrades'));
  const first = createS3ArtifactStore(config);
  const second = createPlatformStorage({ adapters: { artifacts: 's3' }, artifactS3: config,
    transactional: { adapter: 'sqlite', filename },
    clickhouseUrl: 'http://127.0.0.1:8123', clickhouseDatabase: 'unused' });
  t.after(() => Promise.all([first.close(), second.close()]));
  const local = createFilesystemArtifactStore(join(dir, 'files'));
  const [ref, other, original] = await Promise.all([
    first.store.put(context, chunks('trace', '跨度')), second.artifacts.put(context, chunks('trace跨度')),
    local.put(context, chunks('trace跨度')),
  ]);
  assert.deepEqual(ref, original);
  assert.deepEqual(other, original);
  assert.equal((await buffer(await second.artifacts.read(context, ref))).toString(), 'trace跨度');
  const different = { ...context, workspaceId: 'other' };
  await assert.rejects(first.store.read(different, ref), /reference/);
  await assert.rejects(second.artifacts.remove(different, ref), /reference/);
  const client = new Client(config);
  await client.putObject(config.bucket, artifactKey(context, ref), Buffer.alloc(ref.sizeBytes));
  await assert.rejects(buffer(await first.store.read(context, ref)), /digest/);
  await first.store.remove(context, ref);
  await second.artifacts.remove(context, ref);
  await assert.rejects(first.store.read(context, ref), /read failed/);
  await client.removeBucket(config.bucket);
  await assert.rejects(first.store.put(context, chunks('missing bucket')), /upload failed \(NoSuchBucket\)/);
  const empty = await first.store.put(context, chunks());
  assert.equal((await buffer(await second.artifacts.read(context, empty))).length, 0);
  async function* large() {
    for (let i = 0; i < 65; i++) yield Buffer.alloc(1024 * 1024, i);
  }
  const expected = await local.put(context, large());
  const key = artifactKey(context, expected);
  const peerUpload = await client.initiateNewMultipartUpload(config.bucket, key, {});
  const multipart = await first.store.put(context, large());
  assert.deepEqual(multipart, expected);
  assert.equal(await client.findUploadId(config.bucket, key), peerUpload, 'the other writer must keep its upload');
  await client.abortMultipartUpload(config.bucket, key, peerUpload);
  const hash = createHash('sha256');
  for await (const chunk of await second.artifacts.read(context, multipart)) hash.update(chunk);
  assert.equal(multipart.sizeBytes, 65 * 1024 * 1024);
  assert.equal(multipart.revision, hash.digest('hex'));
});

test('self-signed MinIO is rejected by default and TLS policy stays local to the adapter', options, async t => {
  const { config } = await startMinio(t, true);
  const strict = createS3ArtifactStore(config);
  const relaxed = createS3ArtifactStore({ ...config, verify: false });
  t.after(() => Promise.all([strict.close(), relaxed.close()]));
  await assert.rejects(strict.store.put(context, chunks('tls')), /SELF_SIGNED/);
  const ref = await relaxed.store.put(context, chunks('tls'));
  assert.equal((await buffer(await relaxed.store.read(context, ref))).toString(), 'tls');
  await assert.rejects(strict.store.read(context, ref), /SELF_SIGNED/);
});
