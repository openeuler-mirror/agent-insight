import { strict as assert } from 'node:assert';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createEvaluationConfigurationPostgresql } from '../../../../packages/core/evaluation/adapters/evaluation-configuration-postgresql';
import { createPostgresConfigurationReparse } from '../../../../packages/core/evaluation/adapters/evaluation-configuration-reparse-postgresql';
import { createConfigurationReparseWorker } from '../../../../packages/core/evaluation/application/evaluation-configuration-reparse';
import { createHarborAdditionalWorker, queueHarborAdditionalEvaluation } from '../../../../packages/core/evaluation/application/harbor-additional-evaluation';
import { createNativeBenchmark, parseBenchmarkManifest } from '../../../../packages/core/evaluation/application/benchmark-native';
import type { NativeBenchmarkConfig } from '../../../../packages/core/evaluation/interfaces/internal/benchmark-native';
import { createErrorReporter } from '../../../../packages/core/foundation/common/errors/runtime';
import { migrateSqlite } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance';
import { createSqliteRunner } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session';
import { readSchemaPlan } from '../../../../packages/core/foundation/storage/schema/schema-plan';

test('Skill benchmark samples remain readable by their owner and repeated generation skips duplicates', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'skill-benchmark-'));
  const filename = join(dir, 'benchmark.sqlite');
  const plan = readSchemaPlan('packages/core/foundation/storage/schema/transactional/sqlite/upgrades');
  await migrateSqlite(filename, plan);
  const runner = createSqliteRunner(filename, plan);
  t.after(async () => {
    await runner.close();
    await rm(dir, { recursive: true, force: true });
  });
  const records = createEvaluationConfigurationPostgresql(runner);
  const owner = { projectId: 'default', workspaceId: 'default', principalId: 'owner', requestId: 'sample' };
  const skill = { id: 'orders', name: 'orders', version: 1 };
  const samples = {
    routing: [{ query: 'Find order', routingIntent: 'lookup', routingAnchors: ['order'] }],
    outcome: { query: 'Order status', standardAnswer: 'Shipped', keyActions: [], rootCauses: [] },
  };
  const { created } = await records.appendGeneratedBenchmark(owner, skill, samples);
  const repeat = await records.appendGeneratedBenchmark(owner, skill, samples);
  assert.deepEqual(repeat.skipped, { routingDuplicates: ['Find order'], outcomeAlreadyExists: true });
  assert.deepEqual((await records.list(owner)).map(row => [row.id, row.standardAnswer]), [
    [created.routing[0].id, ''], [created.outcome[0].id, 'Shipped'],
  ]);
  assert.deepEqual(await records.list({ ...owner, principalId: 'another-owner' }), []);
});

test('upgrade drains accepted configuration reparses and respects leases held by the previous server', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'configuration-upgrade-'));
  const filename = join(dir, 'upgrade.sqlite');
  const plan = readSchemaPlan('packages/core/foundation/storage/schema/transactional/sqlite/upgrades');
  await migrateSqlite(filename, plan);
  // Persist the pre-upgrade enqueue transaction, then close the old connection before starting the worker.
  const previous = new DatabaseSync(filename);
  try {
    previous.exec(`BEGIN;
      INSERT INTO evaluation_configuration_owners (project_id,workspace_id,owner_id) VALUES ('default','default','owner')`);
    const jobs = [
      { id: 'pending', leaseUntil: null },
      { id: 'expired', leaseUntil: new Date(Date.now() - 60_000).toISOString() },
      { id: 'active', leaseUntil: new Date(Date.now() + 600_000).toISOString() },
    ];
    for (const [index, { id, leaseUntil }] of jobs.entries()) {
      const config = { id, datasetType: 'routing', query: 'Find order', skill: 'orders', standardAnswer: '',
        editable: true, parseStatus: 'parsing' };
      previous.prepare(`INSERT INTO evaluation_configurations
        (project_id,workspace_id,owner_id,configuration_id,position,config_json)
        VALUES ('default','default','owner',?,?,?)`).run(id, index, JSON.stringify(config));
      previous.prepare(`INSERT INTO evaluation_configuration_parses
        (project_id,workspace_id,owner_id,operation_key,configuration_id,request_id,status,lease_token,lease_until)
        VALUES ('default','default','owner',?,?,?,?,?,?)`).run('operation-' + id, id, 'request-' + id,
        leaseUntil ? 'running' : 'pending', leaseUntil ? 'old-lease' : null, leaseUntil);
    }
    previous.exec('COMMIT');
  } finally { previous.close(); }

  const runner = createSqliteRunner(filename, plan);
  t.after(async () => {
    await runner.close();
    await rm(dir, { recursive: true, force: true });
  });
  const context = { projectId: 'default', workspaceId: 'default', principalId: 'worker', requestId: 'startup' };
  const worker = createConfigurationReparseWorker(createPostgresConfigurationReparse(runner), createErrorReporter({ log() {} }), {
    leaseMs: 20_000,
    async completeText(ctx) {
      assert.equal(ctx.principalId, 'owner');
      return ctx.requestId === 'request-pending' ? JSON.stringify({ intent: 'lookup', anchors: ['order'] }) : 'invalid';
    },
  });
  assert.equal(await worker.workOnce(context), true);
  assert.equal(await worker.workOnce(context), true);
  assert.equal(await worker.workOnce(context), false);
  const configurations = await createEvaluationConfigurationPostgresql(runner).list({ ...context, principalId: 'owner' });
  assert.deepEqual(configurations.map(c => c.parseStatus), ['completed', 'failed', 'parsing']);
  assert.equal(configurations[0].routingIntent, 'lookup');
  assert.deepEqual(configurations[0].routingAnchors, ['order']);
  assert.equal(configurations[1].error?.code, 'EVALUATION_CONFIG_ROUTING_MODEL_INVALID');
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    const jobs = db.prepare('SELECT configuration_id,status,lease_token FROM evaluation_configuration_parses ORDER BY configuration_id').all();
    assert.deepEqual(jobs.map(j => [j.configuration_id, j.status, j.lease_token]), [
      ['active', 'running', 'old-lease'], ['expired', 'failed', null], ['pending', 'completed', null],
    ]);
  } finally { db.close(); }
});

const manifest = {
  id: 'benchmark-orders', name: 'Order receipts', revision: '1', createdAt: '2026-11-29T00:00:00.000Z',
  adapterKey: 'orders', evaluatorKey: 'orders-reference', requiredArtifacts: ['answer.json'],
  cases: [{ id: 'case-1', externalCaseId: 'ORDER-01', input: 'Find the order status.',
    executionPayload: { order: '01' }, evaluationPayload: { expected: 'shipped' } }],
};

test('the native Benchmark manifest validates immutable cases and prevents duplicate or path-bearing artifact names', () => {
  assert.deepEqual(parseBenchmarkManifest(manifest), manifest);
  assert.throws(() => parseBenchmarkManifest({ ...manifest, cases: [...manifest.cases, manifest.cases[0]] }),
    /Invalid Benchmark manifest/);
  assert.throws(() => parseBenchmarkManifest({ ...manifest, requiredArtifacts: ['answer with spaces.json'] }), /Invalid Benchmark manifest/);
  assert.throws(() => parseBenchmarkManifest({ ...manifest, requiredArtifacts: ['../answer.json'] }),
    /Invalid Benchmark manifest/);
});

test('Harbor only exposes and prepares named OpenCode Agents reported by the device', async () => {
  const context = { projectId: 'default', workspaceId: 'default', principalId: 'owner', requestId: 'targets' };
  const model = 'local/test-model';
  const benchmarkAgents: { id: string; models: string[] }[] = [];
  const records: Pick<NativeBenchmarkConfig['records'], 'activeDevices' | 'createPreparation'> = {
    async activeDevices() { return new Set(['device']); },
    async createPreparation(_context, preparation) { return preparation; },
  };
  const harborManifest = { ...manifest, adapterKey: 'harbor', evaluatorKey: 'harbor', requiredArtifacts: ['harbor-trial.json'],
    cases: manifest.cases.map(row => ({ ...row, evaluationPayload: {
      taskId: 'fixture', datasetVersion: 'a'.repeat(64), publicHash: 'b'.repeat(64),
    } })) };
  const service = createNativeBenchmark({
    manifest: harborManifest, records: records as NativeBenchmarkConfig['records'],
    artifacts: {} as NativeBenchmarkConfig['artifacts'], signingKey: 'only-used-in-local-benchmark-tests',
    harbor: {
      async bundle() { throw new Error('not requested'); },
      async verify() { throw new Error('not requested'); },
    },
    devices: { async listRegistered() {
      return [{ id: 'device', name: 'OpenCode client', hostname: null, status: 'online', lastSeenAt: manifest.createdAt,
        platforms: [{ id: 'opencode', models: [model], benchmarkAgents,
          evaluationAgents: [{ id: 'build', label: 'build', models: [] }] }] }];
    } },
  });
  assert.deepEqual((await service.targets(context, manifest.id)).items[0].agents, []);
  benchmarkAgents.push({ id: 'build', models: [model] }, { id: 'plan', models: [model] });
  const [target] = (await service.targets(context, manifest.id)).items;
  assert.deepEqual(target.agents, ['build', 'plan']);
  assert.deepEqual(target.agentModels, { build: [model], plan: [model] });
  for (const agent of ['build', 'plan', 'opencode']) {
    const preparation = await service.prepare(context, { mode: 'trigger', requestId: agent, datasetId: manifest.id,
      clientId: 'device', platform: 'opencode', agent, model, caseIds: ['case-1'], concurrency: 1 });
    assert.equal(preparation.state, agent === 'opencode' ? 'needs_action' : 'ready');
    if (agent === 'opencode') assert.equal(preparation.issues[0]?.code, 'DEVICE_HARBOR_OPENCODE_AGENT_UNAVAILABLE');
  }
});

test('native callback retries one reserved artifact and records missing required files without dispatching a score', async () => {
  const { createHash } = await import('node:crypto');
  const { createNativeBenchmarkCallbacks } = await import('../../../../packages/core/evaluation/application/benchmark-native-callbacks');
  type Records = import('../../../../packages/core/evaluation/application/benchmark-native-records').NativeBenchmarkRecords;
  type NativeCase = import('../../../../packages/core/evaluation/application/benchmark-native-records').NativeBenchmarkCase;
  const runId = 'br-12345678-1234-1234-1234-123456789012';
  const context = { projectId: 'test', workspaceId: 'test', principalId: 'owner', requestId: 'request' };
  const locator = { context, id: runId, experimentId: 'experiment' };
  const row: NativeCase = {
    executionDeadline: Date.now() + 3_000, availableAt: Date.now() + 3_000, executionArtifacts: [], evaluationArtifacts: [],
    result: {
      runStatus: 'running_agent', caseId: 'case-1', externalCaseId: 'ORDER-01', execution: { runId, submissionSource: null, traceId: null },
      primaryMetric: null, outcome: null, summary: null, score: null, nativeMetrics: null,
      submissions: [], evaluation: null, evidenceArtifacts: [], failure: null,
    },
  };
  const records = {
    async lookup() { return locator; },
    async getCase() { return row; },
    async changeCase<T>(_locator: typeof locator, change: (row: NativeCase) => T) { return change(row); },
    async getExperiment() { return { manifest }; },
  } as unknown as Records;
  const bytes = Buffer.from('actual result');
  const sha256 = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  let writes = 0;
  const service = createNativeBenchmarkCallbacks({ manifest, records, signingKey: 'test-signing-key-unused-outside-local-test',
    artifacts: {
      async put(_context, content) {
        const chunks = [];
        for await (const chunk of content) chunks.push(chunk);
        assert.deepEqual(Buffer.concat(chunks), bytes);
        if (writes++ === 0) throw new Error('artifact store interrupted');
        return { projectId: 'test', id: 'stored', revision: '1', digest: sha256, sizeBytes: bytes.length };
      },
      async read() { throw new Error('not requested'); },
      async remove() { throw new Error('not requested'); },
    },
    devices: { async listRegistered() { return []; } },
  });
  const token = service.token('test', 'execution', runId);
  await assert.rejects(() => service.authenticate({ projectId: 'foreign', kind: 'execution', credential: token }),
    /valid Benchmark callback credential/);
  await assert.rejects(() => service.authenticate({ projectId: 'test', kind: 'execution', credential: token, resourceId: 'other' }),
    /scoped to another Benchmark resource/);
  const claimed = await service.authenticate({ projectId: 'test', kind: 'execution', credential: token, resourceId: runId });
  const file = { name: 'wrong-name.txt', mediaType: 'text/plain', bytes, sha256 };
  const corrupt = { ...file, bytes: Buffer.from(bytes) };
  corrupt.bytes[0] ^= 1;
  await assert.rejects(() => service.upload(claimed, corrupt), /artifact content or reference does not match/);
  assert.equal(row.executionArtifacts.length, 0);
  await assert.rejects(() => service.upload(claimed, file), /artifact store interrupted/);
  const [reservation] = row.executionArtifacts;
  assert.equal(reservation.ref, undefined);
  const saved = await service.upload(claimed, file);
  assert.equal(saved.artifactId, reservation.descriptor.artifactId);
  const submitted = { kind: 'execution', status: 'succeeded', artifacts: [{ artifactId: saved.artifactId, name: file.name, sha256 }],
    runFacts: {}, cleanup: {} } as const;
  const completion = { ...submitted, artifacts: [...submitted.artifacts] };
  assert.deepEqual(await service.completeExecution(claimed, completion), { accepted: true, status: 'submission_invalid' });
  assert.equal(row.result.failure?.code, 'BENCHMARK_REQUIRED_ARTIFACT_MISSING');
  assert.deepEqual(await service.completeExecution(claimed, completion), { accepted: true, status: 'submission_invalid' });
  await assert.rejects(() => service.upload(claimed, corrupt), /artifact content or reference does not match/);
  assert.deepEqual(await service.upload(claimed, file), saved);
  assert.equal(writes, 2);
});

test('additional scoring uses the original input for native cases and reliability slots, and never invents missing output', async () => {
  const context = { projectId: 'default', workspaceId: 'default', principalId: 'owner', requestId: 'additional' };
  const ref = { key: 'preset-result-answer', version: '1.0.0' };
  for (const adapterKey of ['orders', 'harbor']) {
    for (const traceId of ['a'.repeat(32), null]) {
      const caseId = adapterKey === 'orders' ? 'case-1' : 'slot-2';
      const row = {
        ...(adapterKey === 'harbor' && { harborAnchorId: 'anchor', datasetCaseId: 'case-1' }),
        result: { caseId, execution: { traceId }, score: 0, runStatus: 'evaluated' },
      } as Parameters<typeof queueHarborAdditionalEvaluation>[0];
      const plan = { adapterKey, additionalEvaluators: [ref] } as Parameters<typeof queueHarborAdditionalEvaluation>[1];
      queueHarborAdditionalEvaluation(row, plan, Date.now());
      const work = createHarborAdditionalWorker({
        dueAdditional: async () => ({ context, id: 'row', experimentId: 'experiment' }),
        getExperiment: async () => ({ manifest, experiment: { plan } }),
        changeCase: async (_locator, change) => change(row, Date.now()),
      } as Parameters<typeof createHarborAdditionalWorker>[0], {
        freezeTrace: async () => ({ output: 'Shipped', artifact: { id: 'artifact', projectId: 'default', sizeBytes: 1, digest: 'sha256:' + 'a'.repeat(64) } }),
        evaluators: { list: () => [], get: () => ({ ...ref, required: ['output'],
          async evaluate(_ctx, input) {
            assert.equal(input.taskInput, manifest.cases[0].input);
            assert.equal(input.output, 'Shipped');
            return { caseId: input.caseId, evaluator: ref, status: 'scored', score: 75, minimum: 0, maximum: 100 };
          },
        }) },
      });
      assert.ok(await work(context));
      assert.equal(row.additionalEvaluation?.state, 'completed');
      const [result] = row.additionalEvaluation!.results;
      assert.equal(result.caseId, caseId);
      assert.equal(result.status === 'scored' ? result.score : result.reason, traceId ? 75 : 'BENCHMARK_ADDITIONAL_TRACE_MISSING');
      assert.equal(row.result.score, 0);
    }
  }
});
