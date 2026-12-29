import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createBenchmarkRecords } from '../../../../packages/core/evaluation/adapters/benchmark-native-postgresql';
import { createExperimentListIndex } from '../../../../packages/core/evaluation/adapters/experiment-list-postgresql';
import { createNativeBenchmark } from '../../../../packages/core/evaluation/application/benchmark-native';
import { createExperimentCatalog } from '../../../../packages/core/evaluation/application/experiment-catalog';
import type { BenchmarkExecutionCompletion } from '../../../../packages/core/evaluation/interfaces/benchmark-service';
import { createFilesystemArtifactStore } from '../../../../packages/core/foundation/storage/adapters/artifacts/filesystem';
import { migrateSqlite } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance';
import { createSqliteRunner } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session';

test('Benchmark socket fences owner, device, attempt and upload receipts across replicas', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'benchmark-device-'));
  const filename = join(dir, 'isolated.sqlite3');
  const schema = await readFile(new URL('../../../../packages/core/foundation/storage/schema/transactional/sqlite/upgrades/001-platform.sql',
    import.meta.url), 'utf8');
  const capability = await readFile(new URL('../../../../packages/core/foundation/storage/schema/transactional/sqlite/upgrades/003-harbor-job-capability.sql',
    import.meta.url), 'utf8');
  const harborRecovery = await readFile(new URL('../../../../packages/core/foundation/storage/schema/transactional/sqlite/upgrades/004-harbor-multi-instance.sql',
    import.meta.url), 'utf8');
  const harborPreparation = await readFile(new URL('../../../../packages/core/foundation/storage/schema/transactional/sqlite/upgrades/005-harbor-preparation-capability.sql',
    import.meta.url), 'utf8');
  const plan = [{ version: '001-platform.sql', checksum: 'benchmark-device', sql: schema },
    { version: '003-harbor-job-capability.sql', checksum: 'benchmark-harbor-capability', sql: capability },
    { version: '004-harbor-multi-instance.sql', checksum: 'benchmark-harbor-multi-instance', sql: harborRecovery },
    { version: '005-harbor-preparation-capability.sql', checksum: 'benchmark-harbor-preparation', sql: harborPreparation }];
  await migrateSqlite(filename, plan);
  const notified: string[] = [];
  const first = createSqliteRunner(filename, plan, queue => notified.push(queue));
  const second = createSqliteRunner(filename, plan, queue => notified.push(queue));
  t.after(async () => {
    await Promise.all([first.close(), second.close()]);
    await rm(dir, { recursive: true, force: true });
  });
  const owner = { projectId: 'default', workspaceId: 'default', principalId: 'first', requestId: 'test' };
  const foreign = { ...owner, principalId: 'second' };
  const artifacts = createFilesystemArtifactStore(join(dir, 'artifacts'));
  const manifest = { id: 'benchmark-orders', name: 'Order status', revision: '1', createdAt: '2026-11-29T00:00:00.000Z',
    adapterKey: 'orders', evaluatorKey: 'orders-reference', requiredArtifacts: ['answer.json'], cases: [
      { id: 'case-1', externalCaseId: 'ORDER-01', input: 'Read the order', executionPayload: { order: '01' },
        evaluationPayload: { expected: 'shipped' } },
    ] };
  let now = Date.now();
  const options = {
    manifest, artifacts, signingKey: 'only-used-in-the-isolated-test-with-two-replicas',
    deviceLeaseMs: 1500, now: () => now, dispatchEvaluation: async () => {},
    devices: { async listRegistered() {
      return [{ id: 'device-1', name: 'Runtime', hostname: null, status: 'online', platforms: [{ id: 'orders', models: ['fixture-model'] }] }];
    } },
  } as Parameters<typeof createNativeBenchmark>[0];
  const a = createNativeBenchmark({ ...options, records: createBenchmarkRecords(first) });
  const b = createNativeBenchmark({ ...options, records: createBenchmarkRecords(second) });
  assert(a.deviceSocket && b.deviceSocket);
  const device = a.deviceSocket;
  const peer = b.deviceSocket;
  await device.register(owner, 'device-1');
  const asset = await a.dataset(owner);
  const selection = { clientId: 'device-1', platform: 'orders', agent: 'orders', model: 'fixture-model', timeoutSeconds: 1,
    concurrency: 1, caseIds: ['case-1'] };
  const preparation = await a.prepare(owner, { ...selection, mode: 'trigger', requestId: 'prepare', datasetId: asset.id });
  assert(preparation.state === 'ready');
  const experiment = await a.create(owner, { name: 'Test case', plan: { ...selection, mode: 'benchmark',
    adapterKey: manifest.adapterKey, evaluatorKey: manifest.evaluatorKey, dataset: { id: asset.id, revision: asset.revision, digest: asset.digest },
    environment: { taskId: preparation.taskId, contextDigest: preparation.contextDigest } } }, 'create');
  for (const index of [undefined, createExperimentListIndex(first, true)]) {
    const catalog = createExperimentCatalog({ list: async () => [] }, a, index);
    const page = { limit: 1, offset: 0 };
    const datasets = await catalog.listExperiments(owner, { ...page, kind: 'dataset' });
    assert.deepEqual(datasets.items.map(item => item.id), [experiment.id]);
    assert.equal(datasets.items[0].plan.mode, 'benchmark');
    assert.equal((await catalog.listExperiments(owner, { ...page, kind: 'trace' })).total, 0);
    assert.equal((await catalog.listExperiments(owner, { ...page, kind: 'benchmark' })).total, 1);
  }
  assert.deepEqual((await b.listExperiments(owner)).map(item => item.id), [experiment.id]);
  const skill = { name: 'triage', version: 2 };
  assert.deepEqual(await b.listExperiments(owner, undefined, skill), []);
  const records = createBenchmarkRecords(first);
  const pinned = await records.getExperiment(owner, experiment.id);
  pinned.experiment.id = 'benchmark-native-pinned';
  pinned.experiment.plan.agentSkill = { ...skill, compare: true };
  await records.create(owner, pinned, 'create-skill', 'digest', []);
  assert.deepEqual((await b.listExperiments(owner, undefined, skill)).map(item => item.id), [pinned.experiment.id]);
  assert.deepEqual(await b.listExperiments(owner, undefined, { ...skill, version: 3 }), []);
  assert.deepEqual(await b.listExperiments(owner, undefined, { ...skill, name: 'another' }), []);
  await a.start(owner, experiment.id, 'start');
  assert.equal(notified.at(-1), 'device-execution');
  assert.deepEqual(await peer.readyClients(owner, ['stranger', 'device-1']), ['device-1']);
  assert.equal(await peer.claim(foreign, 'device-1'), null);
  const claims = (await Promise.all([device.claim(owner, 'device-1'), peer.claim(owner, 'device-1')])).filter(command => command !== null);
  assert.equal(claims.length, 1);
  const sent = claims[0]!;
  assert.equal(sent.type, 'benchmark.execute');
  assert('runId' in sent.input);
  assert.equal(sent.input.runId, sent.messageId);
  assert.equal(sent.payload.digest, 'sha256:' + createHash('sha256').update(JSON.stringify(sent.input)).digest('hex'));
  assert.equal(await peer.claim(owner, 'device-1'), null);
  assert.deepEqual(await peer.readyClients(owner, ['device-1']), []);
  const token = await a.callbacks!.authenticate({ projectId: owner.projectId, kind: 'execution', credential: sent.input.callbackToken });
  const bytes = Buffer.from('{"status":"shipped"}');
  const file = { name: 'answer.json', mediaType: 'application/json', bytes,
    sha256: 'sha256:' + createHash('sha256').update(bytes).digest('hex') };
  await assert.rejects(a.callbacks!.upload(token, file));
  now += 1600;
  const retried = await peer.claim(owner, 'device-1');
  assert(retried);
  assert.equal(retried.messageId, sent.messageId);
  assert.equal(retried.attempt, sent.attempt + 1);
  assert.deepEqual(retried.payload, sent.payload);
  assert.deepEqual(retried.input, sent.input);
  const ack = { attempt: retried.attempt, receivedDigest: retried.payload.digest };
  await assert.rejects(peer.acknowledge(owner, 'device-1', retried.messageId, { ...ack, attempt: sent.attempt }));
  await assert.rejects(peer.acknowledge(foreign, 'device-1', retried.messageId, ack));
  await assert.rejects(peer.acknowledge(owner, 'stranger', retried.messageId, ack));
  assert.deepEqual(await device.acknowledge(owner, 'device-1', sent.messageId, ack), { state: 'received' });
  const progress = { kind: 'execution' as const, stage: 'uploading' as const, occurredAt: new Date(now).toISOString() };
  await assert.rejects(a.callbacks!.progress(token, progress));
  assert.deepEqual(await peer.progress(owner, 'device-1', sent.messageId, { attempt: retried.attempt, progress }), { state: 'received' });
  const saved = await a.callbacks!.upload(token, file);
  assert.deepEqual(await b.callbacks!.upload(token, file), saved);
  const result: BenchmarkExecutionCompletion = { kind: 'execution', status: 'succeeded',
    artifacts: [{ artifactId: saved.artifactId, name: file.name, sha256: file.sha256 }], runFacts: {}, cleanup: {} };
  await assert.rejects(a.callbacks!.completeExecution(token, result));
  await assert.rejects(peer.complete(owner, 'device-1', sent.messageId, { attempt: retried.attempt,
    result: { ...result, artifacts: [{ ...result.artifacts[0], artifactId: 'foreign-upload' }] } }));
  assert.deepEqual(await peer.complete(owner, 'device-1', sent.messageId, { attempt: retried.attempt, result }), { state: 'processed' });
  assert.deepEqual(await device.complete(owner, 'device-1', sent.messageId, { attempt: retried.attempt, result }), { state: 'processed' });
  assert.deepEqual(await peer.acknowledge(owner, 'device-1', sent.messageId, ack), { state: 'processed' });
  const submitted = (await b.report(owner, experiment.id, {})).cases[0];
  assert.equal(submitted.runStatus, 'submitted');
  assert.equal(submitted.instruction, manifest.cases[0].input);
  assert.equal('executionPayload' in submitted || 'evaluationPayload' in submitted, false);
  assert.doesNotMatch(JSON.stringify(submitted), /shipped/);
  assert.deepEqual((await a.artifact(owner, saved.artifactId)).bytes, bytes);
  assert(notified.includes('benchmark'));

  const copied = await b.copy(owner, experiment.id, { taskId: preparation.taskId, contextDigest: preparation.contextDigest }, 'copy');
  assert.equal(notified.at(-1), 'device-execution');
  const acknowledged = await device.claim(owner, 'device-1');
  assert(acknowledged);
  const lostResultAck = { attempt: acknowledged.attempt, receivedDigest: acknowledged.payload.digest };
  assert.deepEqual(await peer.acknowledge(owner, 'device-1', acknowledged.messageId, lostResultAck), { state: 'received' });
  now += 62_000;
  assert.equal(await peer.claim(owner, 'device-1'), null);
  assert.deepEqual(await device.acknowledge(owner, 'device-1', acknowledged.messageId, lostResultAck), { state: 'failed' });
  assert.equal((await a.report(owner, copied.id, {})).cases[0].failure?.code, 'BENCHMARK_DEVICE_TIMEOUT');
  assert.equal(await peer.claim(owner, 'device-1'), null);
});
