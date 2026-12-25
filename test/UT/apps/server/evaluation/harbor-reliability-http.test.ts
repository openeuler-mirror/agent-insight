import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createBenchmarkController } from '../../../../../apps/server/src/controllers/evaluation/benchmark';
import { createExperimentController } from '../../../../../apps/server/src/controllers/evaluation/experiments';
import { createProjectAccess, json } from '../../../../../apps/server/src/http/shared/project-request';
import { createNativeBenchmark } from '../../../../../packages/core/evaluation/application/benchmark-native';
import { createExperimentCatalog } from '../../../../../packages/core/evaluation/application/experiment-catalog';
import type {
  BenchmarkEnvironment, BenchmarkExperiment, BenchmarkManifest, BenchmarkReport,
} from '../../../../../packages/core/evaluation/interfaces/benchmark-service';
import type { HarborBenchmark, ReliabilityCatalog } from '../../../../../packages/core/evaluation/interfaces/harbor-benchmark';
import type {
  NativeBenchmarkCase, NativeBenchmarkExperiment, NativeBenchmarkRecords, NativePreparationRecord,
} from '../../../../../packages/core/evaluation/interfaces/internal/benchmark-native-records';
import type { ExperimentService } from '../../../../../packages/core/evaluation/interfaces/experiment-service';
import { createErrorReporter, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import type { ArtifactStore } from '../../../../../packages/core/foundation/storage';
import { createBootstrapAccess } from '../../../../../packages/core/project-auth/adapters/credentials/bootstrap-token';

const catalog: ReliabilityCatalog = {
  version: 'sha256:' + 'c'.repeat(64),
  classes: [{ key: 'FAULT', label: 'API 运行异常', defaults: ['tool-timeout'] }],
  conditions: [{ name: 'tool-timeout', class: 'FAULT', hook: 'tool.before', summary: 'Timeout' }],
  defaults: { baselineRepeats: 2, perturbedRepeats: 1, perturbTools: ['*'], maxInjections: 1 },
};

const manifest: BenchmarkManifest = {
  id: 'harbor-http-rel',
  name: 'Harbor HTTP Reliability',
  revision: '1',
  createdAt: '2026-12-01T00:00:00.000Z',
  adapterKey: 'harbor',
  evaluatorKey: 'harbor',
  requiredArtifacts: ['harbor-trial.json'],
  cases: [{
    id: 'harbor-1', externalCaseId: 'task-1', input: 'Solve task 1.',
    executionPayload: null,
    evaluationPayload: { taskId: 'task-1', datasetVersion: '1'.repeat(64), publicHash: '2'.repeat(64) },
  }],
};

test('Benchmark HTTP serves reliability catalog, filters report by condition/class, rejects 409 case delete, and keeps timeoutSeconds <= 3600', async t => {
  const project = 'rel-http';
  const token = 'rel-http-local-test-token-12345';
  const authorize = createProjectAccess(createBootstrapAccess({ projectId: project, token, principalId: 'user-1' }));

  const experimentsMap = new Map<string, NativeBenchmarkExperiment>();
  const creations = new Map<string, { hash: string; row: NativeBenchmarkExperiment }>();
  const casesMap = new Map<string, NativeBenchmarkCase[]>();
  const preps = new Map<string, NativePreparationRecord>();
  const store = new Map<string, Buffer>();
  const artifacts: ArtifactStore = {
    async put(ctx, content) {
      const chunks: Buffer[] = [];
      for await (const chunk of content) chunks.push(Buffer.from(chunk));
      const bytes = Buffer.concat(chunks);
      const id = 'art-' + store.size;
      store.set(id, bytes);
      return { projectId: ctx.projectId, id, revision: '1', digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'), sizeBytes: bytes.length };
    },
    async read(_ctx, ref) {
      const bytes = store.get(ref.id)!;
      return (async function* () { yield bytes; })();
    },
    async remove() {},
  };

  const records: NativeBenchmarkRecords = {
    async create(_ctx, row, key, hash, rows) {
      creations.set(key, { hash, row: structuredClone(row) });
      experimentsMap.set(row.experiment.id, structuredClone(row));
      casesMap.set(row.experiment.id, structuredClone(rows));
      return structuredClone(row);
    },
    async created(_ctx, key) { return creations.get(key)?.row; },
    async getExperiment(_ctx, id) { return structuredClone(experimentsMap.get(id)!); },
    async list() { return [...experimentsMap.values()].map(item => structuredClone(item)); },
    async baseline() { return []; },
    async listCases(_ctx, id) { return structuredClone(casesMap.get(id) ?? []); },
    async changeExperiment(_ctx, id, change) {
      const row = experimentsMap.get(id)!;
      const rows = casesMap.get(id)!;
      const { value, added } = change(row, rows, Date.now());
      if (added?.length) rows.push(...added);
      return structuredClone(value);
    },
    async createPreparation(_ctx, preparation, requestHash, harbor) {
      preps.set(preparation.taskId, { preparation: structuredClone(preparation), requestHash, harbor: structuredClone(harbor) });
      return structuredClone(preparation);
    },
    async getPreparation(_ctx, id) { return structuredClone(preps.get(id)!.preparation); },
    async lookup() { return undefined; },
    async recordPoll() {},
    async refreshDevices() {},
    async activeDevices() { return new Set(['dev-1']); },
    async readySocketClients() { return ['dev-1']; },
    async claimExecution() { return undefined; },
    async due() { return undefined; },
    async dueHarbor() { return undefined; },
    async getCase() { throw new Error('unused'); },
    async changeCase() { throw new Error('unused'); },
  };

  const harbor: HarborBenchmark = {
    async reliabilityCatalog() { return catalog; },
    async taskBudgets() { return { requiredTimeoutSeconds: 300 }; },
    async bundle(ctx) {
      return { artifact: await artifacts.put(ctx, (async function* () { yield Buffer.from('zip'); })()), timeoutSeconds: 600 };
    },
    async verify() { return { rewards: { reward: 1 } }; },
  };

  const native = createNativeBenchmark({
    records, artifacts, manifest, signingKey: '0123456789abcdef0123456789abcdef',
    harbor, harborPreflight: false,
    devices: {
      async listRegistered() {
        return [{
          id: 'dev-1', name: 'Dev', hostname: 'h', status: 'online', registeredAt: '', lastSeenAt: '',
          platforms: [{ id: 'opencode', models: ['openai/gpt-5'], evaluationAgents: [{ id: 'build', label: 'build' }] }],
        }];
      },
    },
  });

  const uncalled = () => { throw new Error('unused'); };
  const experiments: ExperimentService = {
    create: uncalled, list: async () => [], start: uncalled, report: uncalled, cancel: uncalled, rename: uncalled, listExecutionTargets: () => [],
  };
  const benchmarkController = createBenchmarkController(native, authorize, 4 * 1024 ** 2, native);
  const experimentController = createExperimentController(experiments, authorize, createExperimentCatalog(experiments, native), native);
  const reporter = createErrorReporter({ log() {} });
  const server = createServer((req, res) => {
    const requestId = 'req-http';
    const url = new URL(req.url ?? '/', 'http://local');
    void (async () => {
      if (await benchmarkController(req, res, url, requestId)) return;
      if (await experimentController(req, res, url, requestId)) return;
      res.writeHead(404).end();
    })().catch(error => {
      const { category, response } = reporter.capture(error, { requestId, module: 'evaluation', instanceId: 'test' });
      json(res, httpStatusForError(category), response);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const prefix = `http://127.0.0.1:${addr.port}/v1/projects/${project}/evaluation`;
  const headers = { Authorization: 'Bearer ' + token };

  const catRes = await fetch(`${prefix}/benchmark/reliability/catalog`, { headers });
  assert.equal(catRes.status, 200);
  assert.deepEqual(await catRes.json(), catalog);

  const sel = {
    clientId: 'dev-1', platform: 'opencode', agent: 'build', model: 'openai/gpt-5',
    timeoutSeconds: 600, concurrency: 1, caseIds: ['harbor-1'], reliability: { classes: ['FAULT'] },
  };
  const prepRes = await fetch(`${prefix}/experiments/environment-preparations`, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId: 'prep-http-1', datasetId: manifest.id, mode: 'trigger', ...sel }),
  });
  assert.equal(prepRes.status, 202);
  const prep = await prepRes.json() as BenchmarkEnvironment;
  assert.equal(prep.state, 'ready');

  // timeoutSeconds > 3600 rejected
  const overRes = await fetch(`${prefix}/experiments`, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': 'k-over' },
    body: JSON.stringify({
      name: 'Too long',
      plan: {
        ...sel, timeoutSeconds: 3601, mode: 'benchmark', adapterKey: 'harbor', evaluatorKey: 'harbor',
        dataset: { id: manifest.id, revision: manifest.revision, digest: (await native.dataset({ projectId: project, workspaceId: project, principalId: 'user-1', requestId: 'r' })).digest },
        environment: { taskId: prep.taskId, contextDigest: prep.contextDigest },
      },
    }),
  });
  assert.equal(overRes.status, 400);
  assert.equal((await overRes.json() as { code: string }).code, 'BENCHMARK_INVALID_INPUT');

  const dataset = await native.dataset({ projectId: project, workspaceId: project, principalId: 'user-1', requestId: 'r' });
  const createRes = await fetch(`${prefix}/experiments`, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': 'k-ok' },
    body: JSON.stringify({
      name: 'Rel HTTP',
      plan: {
        ...sel, mode: 'benchmark', adapterKey: 'harbor', evaluatorKey: 'harbor',
        dataset: { id: dataset.id, revision: dataset.revision, digest: dataset.digest },
        environment: { taskId: prep.taskId, contextDigest: prep.contextDigest },
      },
    }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json() as BenchmarkExperiment;
  await fetch(`${prefix}/experiments/${created.id}/runs`, {
    method: 'POST', headers: { ...headers, 'Idempotency-Key': 'start-http' },
  });

  const reportRes = await fetch(`${prefix}/benchmark/experiments/${created.id}?condition=tool-timeout&class=FAULT`, { headers });
  assert.equal(reportRes.status, 200);
  const filtered = await reportRes.json() as BenchmarkReport;
  assert.equal(filtered.progress.total, 3);
  assert.equal(filtered.pagination.total, 1);
  assert.equal(filtered.cases[0].reliability?.condition, 'tool-timeout');

  const badFilter = await fetch(`${prefix}/benchmark/experiments/${created.id}?condition=unknown-cond`, { headers });
  assert.equal(badFilter.status, 400);
  assert.equal((await badFilter.json() as { code: string }).code, 'CASE_CONDITION_FILTER_INVALID');

  const delRes = await fetch(`${prefix}/experiments/${created.id}/cases/${encodeURIComponent(filtered.cases[0].caseId)}`, {
    method: 'DELETE', headers,
  });
  assert.equal(delRes.status, 409);
  assert.equal((await delRes.json() as { code: string }).code, 'HARBOR_RELIABILITY_CASE_DELETE_UNSUPPORTED');
});
