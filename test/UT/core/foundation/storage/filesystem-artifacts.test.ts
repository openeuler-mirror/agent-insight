import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createFilesystemArtifactStore } from '../../../../../packages/core/foundation/storage/adapters/artifacts/filesystem';

const context = { projectId: 'project', workspaceId: 'workspace', principalId: 'actor', requestId: 'request' };

async function* chunks(...parts: string[]) {
  for (const part of parts) yield Buffer.from(part);
}

async function collect(stream: AsyncIterable<Uint8Array>) {
  const buffers: Uint8Array[] = [];
  for await (const chunk of stream) buffers.push(chunk);
  return Buffer.concat(buffers).toString('utf8');
}

test('independent stores atomically publish one immutable artifact for the same scoped bytes', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'agent-insight-artifacts-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const first = createFilesystemArtifactStore(directory);
  const second = createFilesystemArtifactStore(directory);
  const [ref, repeated] = await Promise.all([first.put(context, chunks('trace\n', '跨度')), second.put(context, chunks('trace\n跨度'))]);

  assert.deepEqual(ref, repeated);
  assert.equal(ref.projectId, context.projectId);
  assert.equal(ref.sizeBytes, Buffer.byteLength('trace\n跨度'));
  assert.equal(ref.digest, `sha256:${createHash('sha256').update('trace\n跨度').digest('hex')}`);
  assert.ok(!JSON.stringify(ref).includes(directory));
  assert.equal(await collect(await second.read(context, ref)), 'trace\n跨度');
  const [scope] = await readdir(directory);
  assert.deepEqual(await readdir(join(directory, scope)), [ref.id]);
});

test('scope binding rejects a reference even if the same bytes exist in another workspace', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'agent-insight-artifact-scope-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createFilesystemArtifactStore(directory);
  const ref = await store.put(context, chunks('original'));
  const other = { ...context, workspaceId: '../other-workspace' };
  const otherRef = await store.put(other, chunks('original'));

  assert.notEqual(otherRef.id, ref.id);
  await assert.rejects(store.read(other, ref), /reference/i);
  await assert.rejects(store.remove({ ...context, projectId: 'other-project' }, ref), /reference/i);
  await assert.rejects(store.read(context, { ...ref, id: '../outside' }), /reference/i);
  assert.equal(await collect(await store.read(context, ref)), 'original');
  await store.remove(context, ref);
  await store.remove(context, ref);
  await assert.rejects(store.read(context, ref), /ENOENT/);
  assert.equal(await collect(await store.read(other, otherRef)), 'original');
});

test('failed writes leave no visible file and reads detect damaged bytes', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'agent-insight-artifact-integrity-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createFilesystemArtifactStore(directory);
  async function* broken() {
    yield Buffer.from('partial');
    throw new Error('upload disconnected');
  }
  await assert.rejects(store.put(context, broken()), /upload disconnected/);
  const [scope] = await readdir(directory);
  assert.deepEqual(await readdir(join(directory, scope)), []);

  const ref = await store.put(context, chunks('original'));
  await writeFile(join(directory, scope, ref.id), 'tampered');
  await assert.rejects(collect(await store.read(context, ref)), /digest/i);
});
