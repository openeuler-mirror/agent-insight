import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import { createPlatformOperationsController } from '../../../../../apps/server/src/controllers/foundation/agent-runtime/platform-operations';
import { createAgentBackgroundTaskReader, emptyAgentTaskJournal } from '../../../../../packages/core/foundation/agent-runtime/adapters/background-tasks';
import { createSkillOptimizationController } from '../../../../../apps/server/src/controllers/optimization/skill-optimization';
import { composeDiagnosisCopilot } from '../../../../../apps/server/src/bootstrap/diagnosis-copilot';
import { composeOptimizationCandidates } from '../../../../../apps/server/src/bootstrap/optimization-candidates';
import { caseDiagnosisContext } from '../../../../../packages/core/diagnosis/interfaces/case-diagnosis-context';
import type { DiagnosisRun } from '../../../../../packages/core/diagnosis/interfaces/diagnosis-service';
import { createWorkbenchRecords } from '../../../../../packages/core/evaluation/adapters/workbench-native-postgresql';
import { createSourceReplay } from '../../../../../packages/core/evaluation/application/optimization-source';
import type { ClaimedEvaluationTask } from '../../../../../packages/core/evaluation/interfaces/internal/evaluation-task-records';
import { json, type ProjectRequest } from '../../../../../apps/server/src/http/shared/project-request';
import { ApplicationError, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { createSkillGeneratorMock } from '../../../../../packages/core/optimization/adapters/skill-generator-mock';
import { missing } from '../../../../../packages/core/optimization/validation/skill-workspace-input';
import { createSkillOptimizationMock } from '../../../../../packages/core/optimization/adapters/skill-optimization-mock';
import { createEvaluationTaskRecords } from '../../../../../packages/core/evaluation/adapters/evaluation-task-postgresql';
import { createSqliteRunner } from '../../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session';
import { migrateSqlite } from '../../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance';
import { readSchemaPlan } from '../../../../../packages/core/foundation/storage/schema/schema-plan';
import { createCandidateRecords } from '../../../../../packages/core/optimization/adapters/candidate-records';
import { createSkillCatalogRecords } from '../../../../../packages/core/optimization/adapters/skill-catalog-records';
import { createSkillOptimizationSessionRecords } from '../../../../../packages/core/optimization/adapters/skill-optimization-session-records';
import { diagnosisOptimizationKind } from '../../../../../packages/core/optimization/application/diagnosis-copilot';
import { createSkillCandidates } from '../../../../../packages/core/optimization/application/skill-candidates';
import { createSourceVerification } from '../../../../../packages/core/optimization/application/source-verification';
import type { CandidateProofQueue, VerificationOptions } from '../../../../../packages/core/optimization/interfaces/internal/skill-candidates';
import type { CandidateRetest, SkillOptimizationWorkspace, TraceVerificationTarget } from '../../../../../packages/core/optimization/interfaces/skill-optimization-service';

test('team candidates cannot reuse a single-agent score or override the source to publish', async () => {
  const context = { projectId: 'project', workspaceId: 'project', requestId: 'test', principalId: 'owner' };
  const entry = { id: 'candidate', sourceExperimentId: 'cluster', name: 'collect', baseVersion: 1,
    base: { digest: 'sha256:' + 'a'.repeat(64) }, original: { 'SKILL.md': 'original' }, files: { 'SKILL.md': 'updated' },
    status: 'retest_passed', retest: { passed: true } };
  const { candidates, retestFromSource } = composeOptimizationCandidates({
    workbench: { traceReviews: {} }, comparison: { compare: assert.fail }, records: { async get() { return entry; } },
    async readExperimentPlan(scope: typeof context, id: string) {
      assert.equal(scope.principalId, context.principalId);
      assert.equal(id, 'cluster');
      return { mode: 'device_execute_then_score', collaboration: { mode: 'team', assetRef: { kind: 'swarm_skill', name: 'audit' } } };
    },
  } as unknown as Parameters<typeof composeOptimizationCandidates>[0]);
  const blocked = (e: unknown) => e instanceof ApplicationError && e.definition.code === 'OPTIMIZATION_TEAM_RETEST_REQUIRED';
  await assert.rejects(retestFromSource(context, entry as Parameters<typeof retestFromSource>[1]), blocked);
  await assert.rejects(candidates.retestCandidate(context, entry.name, entry.id), blocked);
  await assert.rejects(candidates.retestWithPlan(context, entry.id, {} as never, 'key'), blocked);
  await assert.rejects(candidates.publishCandidate(context, entry.name, entry.id), blocked);
});

test('the skill library supports upload, versioning, file reads, Flow and archive download', async t => {
  const call = await harness(t);
  const initial = await call('/skills?search=optimization');
  assert.equal(initial.items[0].name, 'optimization-mock-example');
  const folder = new FormData();
  folder.append('paths', 'orders/SKILL.md');
  folder.append('files', new File(['# Orders\n\n1. Check order status.'], 'SKILL.md'));
  folder.append('paths', 'orders/examples/demo.md');
  folder.append('files', new File(['Example file.'], 'demo.md'));
  const registered = await call('/skills/upload', 'POST', folder, 201);
  assert.equal(registered.name, 'orders');
  assert.equal(registered.version, 1);
  assert.equal((await call('/skills/orders/versions/1/files/examples%2Fdemo.md')).content, 'Example file.');
  assert.equal((await call('/skills/orders/versions/1/parse-flow')).parsed, false);
  assert.ok((await call('/skills/orders/versions/1/parse-flow', 'POST', {})).flow.steps.length);
  const download = await call('/skills/orders/versions/1/download');
  assert.equal(download.readUInt32LE(0), 0x04034b50);
  const second = await call('/skills/orders/versions', 'POST', { content: '# Revised\n\n1. Check order ID.' }, 201);
  assert.equal(second.version, 2);
  await call('/skills/orders/activate', 'POST', { version: 2 });
  assert.equal((await call('/skills/by-name?name=orders')).activeVersion, 2);
  await call('/skills/orders/versions/2', 'DELETE', undefined, 409);
  assert.equal((await call('/skills/by-name?name=orders', 'GET', undefined, 404, 'other')).code, 'OPTIMIZATION_RESOURCE_NOT_FOUND');
});

test('retired session and draft operations cannot be used to bypass the candidate workflow', async t => {
  const call = await harness(t);
  const session = '/skill-opt/sessions/mock-optimization-session-retired';
  const candidates = '/skill-workbench/skills/optimization-mock-example/optimizations';
  for (const [method, path] of [
    ['GET', '/skill-sessions?kind=opt'], ['GET', '/skill-sessions?kind=workbench'], ['POST', '/skill-opt/sessions'],
    ['GET', session], ['POST', '/skill-opt/chat'], ['GET', '/skill-opt/plan?sessionId=mock-optimization-session-retired'],
    ['POST', session + '/iterations'], ['POST', session + '/iterations/1/apply'],
    ['GET', '/skill-library/optimization-mock-example/optimization-points?version=1'], ['POST', candidates],
  ]) {
    assert.equal((await call(path, method, undefined, 404)).code, 'ROUTE_NOT_FOUND');
  }
  await call(candidates + '?version=1&sessionId=retired', 'GET', undefined, 400);
  await call(candidates + '?version=1&downloadDraft=1', 'GET', undefined, 400);
  assert.deepEqual(await call('/skill-sessions?kind=generator'), { kind: 'generator', sessions: [] });
});

async function harness(t: TestContext, { service }: { service?: Partial<SkillOptimizationWorkspace> } = {}) {
  const catalog = createSkillOptimizationMock({ async readDiagnosis(context, id) {
    if (id !== 'diag-owned' || context.principalId !== 'owner') throw missing();
    return { state: 'completed', findings: [{ explanation: 'Ask for the order ID when it is unavailable.',
      skill: { name: 'optimization-mock-example', version: 1, digest: (await catalog.getVersion(context, 'optimization-mock-example', 1, false)).skill.digest } }] };
  } });
  const generator = createSkillGeneratorMock(catalog, {
    interactionFixtures: true,
    async readSettings(context) {
      return { configs: [{ id: 'model-owner', name: 'Owner model' }], webSearchAvailable: context.principalId === 'owner' };
    },
  });
  const authorize: ProjectRequest = async (req, projectId, requestId) => ({
    projectId, requestId, workspaceId: projectId, principalId: req.headers['x-test-user'] === 'other' ? 'other' : 'owner',
  });
  const controller = createSkillOptimizationController({ ...catalog, ...service }, authorize, 512 * 1024, generator);
  const platformOperations = createPlatformOperationsController({
    background: createAgentBackgroundTaskReader({ read: async () => emptyAgentTaskJournal() }),
    replyToGenerator: generator.reply,
  }, authorize, 512 * 1024);
  const server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://local');
    void platformOperations(req, res, url, 'test')
      .then(handled => handled || controller(req, res, url, 'test')).then(handled => {
      if (!handled) json(res, 404, { code: 'ROUTE_NOT_FOUND' });
    }).catch(error => {
      const status = error instanceof ApplicationError ? httpStatusForError(error.definition.category) : 500;
      json(res, status, { code: error instanceof ApplicationError ? error.definition.code : error.code, message: error.message });
    });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = 'http://127.0.0.1:' + address.port + '/v1/projects/example/';
  return async (path: string, method = 'GET', body?: unknown, expected = 200, principal = 'owner', { platform = false, raw = false, key = 'test-' + path.replace(/[^a-z0-9-]/gi, '-') } = {}) => {
    const form = body instanceof FormData;
    const res = await fetch(platform ? 'http://127.0.0.1:' + address.port + '/v1/platform' + path : origin + 'optimization' + path, {
      method, body: form ? body : body === undefined ? undefined : JSON.stringify(body),
      headers: { 'x-test-user': principal, 'Idempotency-Key': key, ...(body !== undefined && !form && { 'content-type': 'application/json' }) },
    });
    assert.equal(res.status, expected, method + ' ' + path + ' ' + (res.status === expected ? '' : await res.text()));
    if (raw) return res;
    const content = res.headers.get('content-type');
    if (content?.startsWith('application/json')) return res.json();
    if (content?.startsWith('application/zip')) return Buffer.from(await res.arrayBuffer());
    return res.text();
  };
}

test('experiment candidates support manual verification, immutable publication and retrying interrupted dispatches', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'optimization-candidates-'));
  const database = join(directory, 'platform.sqlite3');
  const plan = readSchemaPlan(resolve(__dirname, '../../../../../packages/core/foundation/storage/schema/transactional/sqlite/upgrades'));
  await migrateSqlite(database, plan);
  const runner = createSqliteRunner(database, plan);
  t.after(async () => { await runner.close(); await rm(directory, { recursive: true, force: true }); });
  const context = { projectId: 'example', workspaceId: 'example', principalId: 'owner', requestId: 'test' };
  const catalog = createSkillCatalogRecords(runner, context.projectId);
  const records = createCandidateRecords(runner, catalog.publishOptimizationDraft);
  const tasks = createEvaluationTaskRecords(runner);
  const kind = 'optimization-source-verification';
  const name = 'orders';
  await catalog.storeSkill(context, name, { 'SKILL.md': '# Orders\n1. Read order.' }, true);
  const { skill } = await catalog.getVersion(context, name, 1, false);
  const readProof: CandidateProofQueue['read'] = async (ctx, id, proof) => {
    const task = await tasks.read(ctx, kind, proof);
    return task?.scopeKey === id ? { ...task, result: task.result as CandidateRetest | undefined } : undefined;
  };
  let drafts = 0;
  let failedDispatch = false;
  let improved = 0;
  const attempts: (string | undefined)[] = [];
  let promptFindings: readonly string[] = [];
  const generate: VerificationOptions['generate'] = async (_, input) => {
    promptFindings = input.findings;
    const summary = 'Draft ' + ++drafts;
    return { summary, files: { 'SKILL.md': '# Orders\n1. ' + summary }, restoredPaths: [] };
  };
  const inspect = () => ({ highIssueCount: 0 });
  const historicalFinding = { id: 'finding', caseIds: ['A102'], title: 'Unknown', change: 'Handle missing status',
    category: 'business', reviewedAt: '2026-10-08T09:00:00.000Z' };
  const runtime: VerificationOptions['runtime'] = {
    team() { throw new Error('New candidates may not dispatch team replays'); },
    async source(_, id, asset) {
      assert.deepEqual(asset, { name, version: 1 });
      return { id, name: id, skill: name, version: 1, digest: 'digest', findings: [historicalFinding] };
    },
    async diagnosisSource(_, id, asset) {
      assert.deepEqual(asset, { name, version: 1 });
      if (id === 'trace') throw missing();
      return { id, name: id, skill: name, version: 1, digest: 'digest', traceSource: id === 'experiment' ? 'generate' : 'existing',
        failedCases: new Map([['A102', 'trace-1']]) };
    },
    async start(_, { round }, __, ___, attempt) {
      attempts.push(attempt);
      if (failedDispatch && round === 2) throw new Error('Cannot dispatch');
      return 'execution-' + round;
    },
    async result(_, experimentId, sourceExperimentId) {
      return { score: { experimentId, sourceExperimentId, initial: 1, total: 3, passed: 1 + improved, improved, regressed: 0,
        protectedDrops: 0 }, failed: [] };
    },
    async cancel() {},
  };
  const verification = createSourceVerification({ records, catalog, generate, inspect, runtime, readProof, assertSafe() {},
    async loadDiagnosisPoints() { throw new Error('Unexpected diagnosis query'); },
    async diagnosisPoint(ctx, asset, diagnosisId, findingIndex) {
      assert.equal(ctx.principalId, 'owner');
      assert.deepEqual(asset, { name, version: 1, digest: skill.digest });
      if (diagnosisId.startsWith('run-') && findingIndex === 0) {
        const experimentId = diagnosisId.slice(4);
        return { ...historicalFinding, category: 'diagnosis', experimentId, diagnosisId, findingIndex,
          id: 'finding-' + diagnosisId, digest: 'diagnosis-digest', traceIds: ['trace-1'] };
      }
      if (diagnosisId === 'team' && findingIndex === 1) {
        return { ...historicalFinding, id: 'team-finding', diagnosisId, findingIndex, digest: 'team-digest', category: 'diagnosis',
          experimentId: 'trace', traceIds: ['trace-1'], team: { member: 'auditor', spanId: 'load', traceId: 'trace-1' } };
      }
      if (diagnosisId !== 'diagnosis' || findingIndex > 2) throw missing();
      return { id: 'diagnosis-' + findingIndex, diagnosisId, findingIndex, traceIds: ['trace-1'], caseIds: [],
        digest: 'diagnosis-digest', category: 'diagnosis', title: 'Timeout ' + findingIndex, change: 'Retry the request',
        ...(findingIndex && { experimentId: findingIndex === 1 ? 'experiment' : 'reference' }) };
    },
    enqueue: (db, ctx, id, key, fingerprint) => tasks.enqueueIn(db, ctx, {
      id: 'proof-' + key, key, fingerprint, kind, scopeKey: id, serialKey: id, input: {}, view: {},
    }),
  });
  const unused = async (): Promise<never> => { throw new Error('Unexpected non-experiment action'); };
  const candidates = createSkillCandidates({ records, catalog, generate, inspect, diagnose: unused, assertSingleAgentSource: unused,
    retest: unused, queue: { read: readProof, latest: unused, submit: unused } });
  const call = await harness(t, { service: { ...catalog, ...candidates, ...verification } });
  const history = '/skill-workbench/skills/orders/optimizations';
  const get = async (id: string) => (await call(history + '?version=1')).records.find((r: { id: string }) => r.id === id);
  const confirm = { confirmed: true };
  const publish = { confirmed: true, verificationMode: 'external', activate: false };
  const diagnosisRef = (id: string) => ({ diagnosisId: 'run-' + id, findingIndex: 0 });
  const create = async (key: string, sources: string[], verificationMode?: string, expected = 201) => {
    const sourcePoints = sources.map(diagnosisRef);
    return (await call('/candidates', 'POST', { skill, sourcePoints, verificationMode }, expected, 'owner', { key })).id;
  };
  const run = async (id: string, key: string, expected = 202) => call('/candidates/' + id + '/retests', 'POST', {
    plan: { mode: 'source_experiments', maxRounds: 2, sources: ['experiment'], goal: 100, patience: 0, early: false, protect: true },
  }, expected, 'owner', { key });
  await t.test('diagnosis points use visible completed findings for this exact Skill and recheck them before generation', async t => {
    const baseline = { name, version: 1, digest: skill.digest };
    const evidence = [{ traceId: 'trace-1', artifact: { id: 'snapshot', revision: '1', digest: 'proof' } }];
    const finding = { code: 'order', explanation: 'Order not found\nA102 does not exist.\nAsk for the order ID.',
      correctionGuidance: 'Ask for the order ID.', skill: baseline, evidence };
    const diagnosis: DiagnosisRun = {
      id: 'diagnosis-orders', createdAt: '2026-10-08T09:00:00.000Z', state: 'completed', evidence,
      contexts: [caseDiagnosisContext({ experimentId: 'source', experimentName: 'Order checks', caseId: 'A102',
        inputHash: 'hash', input: 'Order?', actualOutput: 'Unknown', referenceOutput: null, interactionCount: 1,
        results: [], traceId: 'trace-2' })],
      findings: [{ ...finding, evidence: [] }, finding, { ...finding, skill: { ...baseline, version: 2 } },
        { ...finding, skill: { ...baseline, digest: 'stale' } }, { ...finding, skill: { ...baseline, name: 'another' } }],
    };
    let current = diagnosis;
    let reads = 0;
    let generations = 0;
    const composed = composeOptimizationCandidates({
      records, catalog, tasks, plans: createSkillOptimizationSessionRecords(runner), workbench: createWorkbenchRecords(runner), instructions: '', diagnose: unused,
      comparison: { plan: unused, compare: unused }, datasets: { create: unused }, skillTargets: unused,
      experiments: { report: unused }, readExperimentPlan: unused, readTrace: unused,
      diagnosisRuns: {
        async listRuns(ctx, query) {
          assert.equal(ctx.principalId, 'owner');
          assert.equal(query.limit, 50);
          if (!query.cursor) return { items: [{ ...diagnosis, state: 'running' }], nextCursor: 'next' };
          assert.equal(query.cursor, 'next');
          // A team score alone cannot identify which Skill execution to optimize.
          const team = { ...diagnosis, id: 'team-run', contexts: [caseDiagnosisContext({
            experimentId: 'team-source', caseId: 'A102', inputHash: 'hash', input: 'Order?', actualOutput: 'Unknown',
            referenceOutput: null, interactionCount: 1,
            results: [{ id: 'item', evaluator: 'preset-team-checks', version: '1.0.0', score: 0 }],
          })] };
          return { items: [diagnosis, team, { id: 'standalone', state: 'completed', findings: [finding] }] };
        },
        async getRun(ctx, id) {
          reads++;
          if (ctx.principalId !== 'owner' || id !== diagnosis.id) throw missing();
          return current;
        },
      },
      async complete(_, prompt) {
        generations++;
        assert.match(prompt, /Ask for the order ID/);
        return { text: JSON.stringify({ summary: 'Ask for an ID', files: {
          'SKILL.md': '---\nname: orders\ndescription: Check an order\n---\n# Orders\n1. Ask for the order ID.',
        } }) };
      },
    });
    const request = await harness(t, { service: { ...catalog, ...composed.candidates } });
    const query = history + '?version=1&diagnosisPoints=true';
    for (const extra of ['&downloadCandidate=x', '&diagnosisId=x', '&diagnosisPoints=true', '&version=2', '&cursor=', '&cursor=a&cursor=b']) {
      await request(query + extra, 'GET', undefined, 400);
    }
    await request(history + '?version=1&cursor=next', 'GET', undefined, 400);
    await request(history + '?version=1&diagnosisPoints=false', 'GET', undefined, 400);
    await request(query, 'GET', undefined, 404, 'other');
    assert.deepEqual(await request(query), { points: [], nextCursor: 'next' });
    const page = await request(query + '&cursor=next');
    assert.equal(page.points.length, 2);
    assert.equal(page.nextCursor, undefined);
    const [point, standalone] = page.points;
    assert.equal(standalone.diagnosisId, 'standalone');
    assert.deepEqual(standalone.traceIds, ['trace-1']);
    assert.deepEqual(standalone.caseIds, []);
    assert.equal(standalone.experimentId, undefined);
    const ref = { diagnosisId: diagnosis.id, findingIndex: 1 };
    assert.ok(point.id && point.digest);
    assert.deepEqual(point, { ...ref, id: point.id, digest: point.digest, title: 'Order not found', change: 'Ask for the order ID.',
      category: 'diagnosis', reviewedAt: diagnosis.createdAt, traceIds: ['trace-1', 'trace-2'], caseIds: ['A102'],
      experimentId: 'source', experimentName: 'Order checks' });
    assert.equal(reads, 0);
    const proposal = { skill, sourcePoints: [ref] };
    current = { ...diagnosis, findings: [finding, { ...finding, skill: { ...baseline, digest: 'changed' } }] };
    await request('/candidates', 'POST', proposal, 409, 'owner', { key: 'stale-evidence' });
    assert.equal(generations, 0);
    current = diagnosis;
    const { id } = await request('/candidates', 'POST', proposal, 201, 'owner', { key: 'visible-evidence' });
    assert.equal(reads, 2);
    assert.equal(generations, 1);
    assert.deepEqual((await get(id)).workflow.points, [point]);

    // A pinned team load supplies evidence for one Skill, without requiring the team runtime.
    const row = { agent: 'auditor', name, leader: false, traceId: 'trace-1', executionSpanId: 'exec',
      spanId: 'load', baseline, checks: [] };
    const teamProtocol = (teamSkills: typeof row[]) => ({
      input: { executionId: 'trace-2' }, binding: { descriptor: { ref: { key: 'team-evidence' } } }, stages: [], result: { report: { payload: { teamSkills } } },
    }) as unknown as DiagnosisRun['protocol'];
    current = { ...diagnosis, protocol: teamProtocol([row, { ...row, executionSpanId: 'other' }]) };
    await request('/candidates', 'POST', proposal, 409, 'owner', { key: 'ambiguous-team' });
    current = { ...diagnosis, protocol: teamProtocol([row]) };
    await request('/candidates', 'POST', { ...proposal, verificationMode: 'platform' }, 409, 'owner', { key: 'no-team-replay' });
    assert.equal(generations, 1);
    const manual = await request('/candidates', 'POST', { ...proposal, verificationMode: 'manual' }, 201, 'owner', { key: 'team-single' });
    const candidate = await get(manual.id);
    assert.equal(candidate.workflow.points.length, 1);
    assert.equal(candidate.workflow.points[0].team.executionSpanId, 'exec');
    assert.equal(candidate.workflow.points[0].traceSource, undefined);
    assert.equal(candidate.requiresTeamRetest, undefined);
    assert.equal(candidate.hasRetestableSource, false);
    assert.equal(candidate.canConfirmManually, true);
    assert.equal(candidate.status, 'pending_retest');
    await run(manual.id, 'manual-no-dispatch', 409);
    await call(history + '/' + manual.id + '/publish', 'POST', publish, 409);
    assert.equal(generations, 2);
  });
  await t.test('existing traces can produce a draft without an executable target', async () => {
    await create('bad-mode', ['trace'], 'unrecognized', 400);
    await create('unavailable', ['trace'], 'platform', 409);
    const id = await create('manual', ['trace']);
    assert.equal((await get(id)).verificationMode, 'manual');
    const action = history + '/' + id;
    await call(action + '/publish', 'POST', publish, 409);
    await call(action + '/confirm-manual', 'POST', { confirmed: false }, 400);
    await call(action + '/confirm-manual', 'POST', { ...confirm, verificationMode: 'platform' }, 400);
    await call(action + '/confirm-manual', 'POST', confirm, 404, 'other');
    const { record } = await call(action + '/confirm-manual', 'POST', confirm);
    assert.equal(record.status, 'manual_verified');
    assert.ok(record.manuallyVerifiedAt);
    assert.equal(record.retest, undefined);
    assert.deepEqual((await call(action + '/confirm-manual', 'POST', confirm)).record, record);
    const result = await call(action + '/publish', 'POST', publish);
    assert.equal(result.version.version, 2);
    assert.equal(result.version.optimizationVerification, 'manual');
    const published = await call('/skills/by-name?name=orders');
    assert.equal(published.versions[0].optimizationVerification, 'manual');
    assert.equal(published.versions[1].optimizationVerification, undefined);
    assert.deepEqual(result.version.externalVerification, { status: 'passed', verifiedBy: 'owner', verifiedAt: record.manuallyVerifiedAt });
    assert.deepEqual(await call(action + '/publish', 'POST', publish), result);
    assert.equal((await get(id)).status, 'published');
    assert.equal((await get(id)).verificationMode, 'manual');
    assert.equal((await call('/skills/orders/versions/2')).activeVersion, 1);
    const manual = await create('choose-manual', ['experiment'], 'manual');
    await run(manual, 'blocked', 409);
    await call(history + '/' + manual + '/abandon', 'POST', {});
    await call(history + '/' + manual + '/confirm-manual', 'POST', confirm, 409);
    assert.equal(attempts.length, 0);
  });

  async function interrupt(key: string) {
    failedDispatch = true;
    const id = await create(key, ['experiment']);
    const job = await run(id, key);
    const task = (await tasks.claim(context, [kind], 60000))!;
    assert.equal(task.id, job.id);
    assert.equal((await get(id)).canConfirmManually, false);
    await call(history + '/' + id + '/confirm-manual', 'POST', confirm, 409);
    await assert.rejects(verification.run(context, id, task.id), /Cannot dispatch/);
    await tasks.finish(context, task, { error: { code: 'DISPATCH_FAILED', retryable: true,
      message: 'Cannot dispatch', error_id: 'failure', request_id: 'test' } });
    const failed = await get(id);
    assert.equal(failed.canRetryVerification, true);
    assert.equal(failed.workflow.settings.scoreThreshold, 80);
    assert.equal(failed.canConfirmManually, true);
    assert.equal(failed.candidateVersionLabel, 'v1.2');
    assert.equal(failed.summary, 'Draft ' + drafts);
    return id;
  }
  await t.test('failed second-round dispatch downloads and publishes that exact draft', async () => {
    const id = await interrupt('interrupted');
    const archive = await call(history + '?version=1&downloadCandidate=' + id);
    const contents = '# Orders\n1. Draft ' + drafts;
    assert.ok(archive.includes(contents));
    const action = history + '/' + id;
    await call(action + '/confirm-manual', 'POST', confirm);
    await run(id, 'after-confirmation', 409);
    const { version } = await call(action + '/publish', 'POST', publish);
    assert.equal((await call('/skills/orders/versions/' + version.version)).content, contents);
    assert.equal((await get(id)).retest, undefined);
  });
  await t.test('retry resumes the interrupted round and cannot override a scored failure', async () => {
    const id = await interrupt('retryable');
    // Older workflows could verify a subset of the experiments supporting an identical finding.
    await records.update(context, id, row => {
      const { points } = row.workflow!;
      points.push({ ...historicalFinding, digest: 'digest', experimentId: 'unselected-legacy-source' });
    });
    const before = drafts;
    failedDispatch = false;
    const job = await run(id, 'retry');
    assert.deepEqual(await run(id, 'retry'), job);
    const task = (await tasks.claim(context, [kind], 60000))!;
    const result = await verification.run(context, id, task.id);
    assert.equal(attempts.at(-1), job.id);
    assert.equal(drafts, before);
    assert.equal(result.passed, false);
    await tasks.finish(context, task, { result });
    const done = await get(id);
    assert.equal(done.canConfirmManually, false);
    assert.equal(done.canRetryVerification, false);
    await call(history + '/' + id + '/confirm-manual', 'POST', confirm, 409);
    await call(history + '/' + id + '/publish', 'POST', publish, 409);
    await run(id, 'override', 409);
  });
  await t.test('previously saved experiment findings remain readable, retestable and publishable with activation checks', async () => {
    improved = 2;
    const id = 'skill-candidate-' + 'a'.repeat(48);
    const point = { ...historicalFinding, experimentId: 'experiment', experimentName: 'experiment', digest: 'digest' };
    await records.put(context, {
      id, name, fingerprint: 'legacy', base: skill, baseVersion: 1, original: { 'SKILL.md': '# Orders\n1. Read order.' },
      files: { 'SKILL.md': '# Orders\n1. Handle missing status.' }, summary: 'Legacy draft', candidateVersionLabel: 'v1.1',
      verificationMode: 'platform', hasRetestableSource: true, status: 'pending_retest', workflow: { points: [point], rounds: [] },
    });
    assert.deepEqual((await get(id)).workflow.points, [point]);
    await run(id, 'platform');
    const task = (await tasks.claim(context, [kind], 60000))!;
    const result = await verification.run(context, id, task.id);
    assert.equal(result.passed, true);
    await tasks.finish(context, task, { result });
    const legacy = await get(id);
    assert.equal(legacy.status, 'retest_passed');
    // The finding predates thresholds, but no retest had been submitted for this draft.
    assert.equal(legacy.workflow.settings.scoreThreshold, 80);
    await call(history + '/' + id + '/confirm-manual', 'POST', confirm, 409);
    const { version } = await call(history + '/' + id + '/publish', 'POST', publish);
    assert.equal(version.optimizationVerification, 'platform');
    assert.deepEqual(version.externalVerification, { status: 'pending' });
    await call('/skills/orders/activate', 'POST', { version: version.version }, 409);
    const published = await call('/skills/by-name?name=orders');
    assert.equal(published.versions[0].optimizationVerification, 'platform');
    assert.equal(published.activeVersion, 1);
  });
  await t.test('platform verification pins all source experiments and replays only traces on their confirmed targets', async t => {
    const original = { ...runtime };
    const validated: TraceVerificationTarget[] = [];
    const starts: Parameters<typeof runtime.start>[] = [];
    const asset = { name, version: 1 };
    const scoreThreshold = 85;
    let changed = false;
    let fail = true;
    runtime.diagnosisSource = async (ctx, id, skill) => ({
      ...await original.diagnosisSource!(ctx, id, skill),
      digest: changed && id === 'trace-b' ? 'changed' : 'digest-' + id,
    });
    runtime.validateTarget = async (_, target, version, digest) => {
      assert.deepEqual(version, asset);
      assert.equal(digest, 'digest-' + target.sourceExperimentId);
      if (target.executionTarget === 'unknown') throw missing();
      validated.push(target);
    };
    runtime.start = async (...args) => {
      starts.push(args);
      const { round, sourceExperimentId } = args[1];
      if (round === 2 && fail && sourceExperimentId === 'trace-b') throw new Error('Cannot dispatch');
      return sourceExperimentId + '-' + round;
    };
    runtime.result = async (...args) => {
      assert.equal(args[5], scoreThreshold);
      assert.equal(args[6], true);
      const result = await original.result(...args);
      const protectedCaseIds = args[1] === 'trace-a-1' ? ['A101'] : [];
      return { ...result, score: { ...result.score, protectedDrops: protectedCaseIds.length, protectedCaseIds } };
    };
    t.after(() => { delete runtime.validateTarget; Object.assign(runtime, original); });
    improved = 0;
    const sources = ['trace-a', 'experiment', 'trace-b'];
    const a = { sourceExperimentId: 'trace-a', agent: 'opencode', executionTarget: 'host-a', model: 'foo', agentTimeoutSeconds: 30 };
    const b = { sourceExperimentId: 'trace-b', agent: 'build', executionTarget: 'host-b', agentTimeoutSeconds: 300 };
    const traceTargets = [b, a];
    assert.equal((await get(await create('default-trace', ['trace-a']))).verificationMode, 'platform');
    const id = await create('mixed-replay', sources, 'platform');
    const verify = (key: string, expected: number, changes: Record<string, unknown> = {}) =>
      call('/candidates/' + id + '/retests', 'POST', { plan: {
        mode: 'source_experiments', maxRounds: 2, sources, goal: 100, scoreThreshold, patience: 0, early: false, protect: true, traceTargets, ...changes,
      } }, expected, 'owner', { key });
    for (const changes of [
      ...[-1, 101, 80.5, '80', null, true].map(scoreThreshold => ({ scoreThreshold })),
      { sources: ['trace-a', 'trace-b'] }, { sources: ['trace-a', 'experiment', 'trace-a'] },
      { traceTargets: undefined }, { traceTargets: [a] }, { traceTargets: [a, b, { ...a, agent: 'other' }] },
      { traceTargets: [a, b, { ...b, sourceExperimentId: 'experiment' }] },
      { traceTargets: [a, { ...b, sourceExperimentId: 'unknown' }] },
      ...[{ agent: '' }, { executionTarget: ' ' }, { model: 10 }, { extra: true },
        { agentTimeoutSeconds: 29 }, { agentTimeoutSeconds: 301 }, { agentTimeoutSeconds: 90.5 }]
        .map(fields => ({ traceTargets: [a, { ...b, ...fields }] })),
    ]) await verify('invalid-config', 400, changes);
    for (const limit of [0, 100]) {
      await verify('unavailable-' + limit, 404, { scoreThreshold: limit, traceTargets: [a, { ...b, executionTarget: 'unknown' }] });
    }
    changed = true;
    await verify('changed', 409);
    assert.equal((await get(id)).workflow.settings, undefined);
    assert.equal(starts.length, 0);
    changed = false;
    validated.length = 0;
    const job = await verify('mixed-submit', 202);
    assert.deepEqual(await verify('mixed-submit', 202), job);
    assert.deepEqual(validated, [a, b]);
    assert.deepEqual((await get(id)).workflow.settings.traceTargets, traceTargets);
    const task = (await tasks.claim(context, [kind], 60000))!;
    assert.equal(task.id, job.id);
    await assert.rejects(verification.run(context, id, task.id), /Cannot dispatch/);
    await tasks.finish(context, task, { error: { code: 'DISPATCH_FAILED', retryable: true,
      message: 'Cannot dispatch', error_id: 'failure', request_id: 'test' } });
    const interrupted = await get(id);
    assert.ok(interrupted.canConfirmManually && interrupted.canRetryVerification);
    assert.equal(interrupted.workflow.settings.scoreThreshold, scoreThreshold);
    assert.equal(interrupted.workflow.rounds.length, 1);
    assert.equal(interrupted.workflow.rounds[0].protectedDrops, 1);
    assert.deepEqual(interrupted.workflow.rounds[0].experiments[0].protectedCaseIds, ['A101']);
    await verify('mutate-threshold', 409, { scoreThreshold: 86 });
    await verify('remove-threshold', 409, { scoreThreshold: undefined });
    await verify('mutate-target', 409, { traceTargets: [b, { ...a, model: 'changed' }] });
    changed = true;
    await verify('changed-retry', 409);
    changed = false;
    fail = false;
    improved = 2;
    const retry = await verify('mixed-retry', 202);
    assert.deepEqual(await verify('mixed-retry', 202), retry);
    const resumed = (await tasks.claim(context, [kind], 60000))!;
    assert.equal(resumed.id, retry.id);
    const result = await verification.run(context, id, resumed.id);
    await tasks.finish(context, resumed, { result });
    assert.equal(result.passed, true);
    const { workflow } = await get(id);
    assert.equal(workflow.settings.scoreThreshold, scoreThreshold);
    assert.equal(workflow.rounds.length, 2);
    assert.equal(workflow.rounds[1].protectedDrops, 0);
    assert.equal(workflow.rounds[1].experiments[0].protectedDrops, 0);
    assert.equal(starts.length, 9);
    for (const [i, args] of starts.entries()) {
      const [, operation, digest, files, attempt, replay] = args;
      const sourceId = sources[i % sources.length];
      assert.equal(operation.sourceExperimentId, sourceId);
      assert.equal(operation.round, i < 3 ? 1 : 2);
      assert.equal(digest, 'digest-' + sourceId);
      assert.equal(attempt, i < 6 ? undefined : retry.id);
      if (i >= 6) assert.deepEqual(files, starts[i - 3][3]);
      const target = traceTargets.find(item => item.sourceExperimentId === sourceId);
      assert.deepEqual(replay, target ? { asset, target } : undefined);
    }
  });
  await t.test('diagnosis-only recommendations generate a saved draft for manual verification without replay', async t => {
    t.mock.method(runtime, 'source', unused);
    const ref = { diagnosisId: 'diagnosis', findingIndex: 0 };
    const submit = (sourcePoints: unknown[], expected: number, verificationMode?: string) =>
      call('/candidates', 'POST', { skill, sourcePoints, verificationMode }, expected, 'owner', { key: 'only-diagnosis' });
    const before = drafts;
    for (const invalid of [
      [ref, ref], [{ ...ref, experimentId: 'experiment', id: 'finding' }], [{ ...ref, change: 'injected' }],
      [{ ...ref, findingIndex: -1 }], [{ ...ref, findingIndex: '0' }], [{ ...ref, findingIndex: 0.25 }],
      [{ diagnosisId: 'diagnosis', id: 'finding' }], [{ experimentId: 'experiment', findingIndex: 0 }],
      [{ experimentId: 'experiment', id: 'finding' }], [ref, { experimentId: 'experiment', id: 'finding' }],
    ]) await submit(invalid, 400);
    await submit([{ ...ref, findingIndex: 3 }], 404);
    await submit([{ ...ref, findingIndex: 1 }], 409, 'platform');
    assert.equal(drafts, before);
    const { id } = await submit([ref], 201);
    assert.deepEqual(await submit([ref], 201), { id });
    await submit([{ ...ref, findingIndex: 1 }], 409);
    assert.equal(drafts, before + 1);
    assert.deepEqual(promptFindings, ['Timeout 0 · Retry the request']);
    const record = await get(id);
    assert.equal(record.verificationMode, 'manual');
    assert.equal(record.hasRetestableSource, false);
    assert.deepEqual(record.workflow.points, [{ ...ref, id: 'diagnosis-0', traceIds: ['trace-1'], caseIds: [],
      digest: 'diagnosis-digest', category: 'diagnosis', title: 'Timeout 0', change: 'Retry the request' }]);
    await run(id, 'no-replay', 409);
    const response = await call(history + '/' + id + '/confirm-manual', 'POST', confirm);
    assert.equal(response.record.status, 'manual_verified');
    assert.deepEqual(response.record.workflow.points, record.workflow.points);
  });
  await t.test('diagnosis findings with different evidence replay only verified experiment links', async t => {
    improved = 2;
    failedDispatch = false;
    const start = t.mock.method(runtime, 'start');
    const sourcePoints = [{ diagnosisId: 'team', findingIndex: 1 }, { diagnosisId: 'diagnosis', findingIndex: 1 },
      { diagnosisId: 'diagnosis', findingIndex: 2 }, diagnosisRef('experiment')];
    const { id } = await call('/candidates', 'POST', { skill, sourcePoints }, 201, 'owner', { key: 'combined' });
    const record = await get(id);
    assert.equal(record.verificationMode, 'platform');
    assert.equal(record.workflow.points[0].team.member, 'auditor');
    assert.equal(record.workflow.points[0].traceSource, undefined);
    assert.equal(record.workflow.points[1].experimentId, 'experiment');
    assert.equal(record.workflow.points[2].experimentId, 'reference');
    assert.equal(record.workflow.points[3].reviewedAt, '2026-10-08T09:00:00.000Z');
    assert.deepEqual(promptFindings, ['Unknown · Handle missing status', 'Timeout 1 · Retry the request', 'Timeout 2 · Retry the request']);
    await call('/candidates/' + id + '/retests', 'POST', { plan: { mode: 'source_experiments', maxRounds: 2,
      sources: ['experiment', 'reference'], goal: 100, patience: 0, early: false, protect: true } }, 400);
    const job = await run(id, 'mixed-sources');
    const task = (await tasks.claim(context, [kind], 60000))!;
    assert.equal(task.id, job.id);
    const result = await verification.run(context, id, task.id);
    await tasks.finish(context, task, { result });
    assert.equal(start.mock.callCount(), 1);
    const [, dispatch, digest] = start.mock.calls[0].arguments;
    assert.equal(dispatch.sourceExperimentId, 'experiment');
    assert.equal(digest, 'digest');
    const done = await get(id);
    assert.equal(done.status, 'retest_passed');
    assert.deepEqual(done.workflow.points, record.workflow.points);
  });
  await t.test('source retests honor explicit failures at full score and preserve previously accepted policies', async t => {
    const workbench = createWorkbenchRecords(runner);
    const replay = createSourceReplay(workbench);
    const dataset = { id: 'orders', revision: '1', digest: 'sha256:' + 'a'.repeat(64) };
    const evaluator = { key: 'exact', version: '1' };
    const result = (caseId: string, score: number, verdict: 'pass' | 'fail') => ({
      caseId, evaluator, status: 'scored' as const, score, minimum: 0, maximum: 100, evidence: { verdict },
    });
    const caseIds = ['A102', 'A101'];
    const templates = caseIds.map(id => ({ id, input: id, expectedOutput: id }));
    const source = await workbench.createExperiment(context, {
      id: 'wb-native-exp-base', name: 'Check', asset: { name, version: 1 }, runId: 'baseline', createdAt: new Date().toISOString(),
      draft: { preset: 'use-case', name: 'Check', traceSource: 'generate', dataset, caseIds, executionTarget: 'host:build' },
      runtime: { key: 'host:build', version: '3', timeoutMs: 30000, files: { 'SKILL.md': '# Orders\n1. Read order.' } },
      dataset, templates, evaluators: [evaluator],
      cases: templates.map(item => ({ ...item, templateId: item.id, state: 'completed', runtimeTraceId: 'trace-1',
        results: [item.id === 'A102' ? result(item.id, 40, 'fail') : result(item.id, 100, 'pass')] })),
    }, { key: 'baseline', digest: dataset.digest });
    const original = { ...runtime };
    t.after(() => { Object.assign(runtime, original); });
    runtime.diagnosisSource = replay.diagnosisSource;
    runtime.result = replay.result;
    runtime.start = async (...args) => {
      const experimentId = await replay.start(...args);
      await workbench.changeExperiment(context, experimentId, undefined, experiment => ({
        experiment: { ...experiment, cases: experiment.cases.map(item => ({
          ...item, state: 'completed', results: [result(item.id, 100, 'fail')],
        })) }, result: undefined,
      }));
      return experimentId;
    };
    const settings = { maxRounds: 1, goal: 100, patience: 0, sources: [source.id], protect: true, early: false };
    const submit = (id: string, key: string, scoreThreshold?: number, expected = 202) => call('/candidates/' + id + '/retests',
      'POST', { plan: { mode: 'source_experiments', ...settings, scoreThreshold } }, expected, 'owner', { key });
    async function claim(jobId: string) {
      const task = (await tasks.claim(context, [kind], 60000))!;
      assert.equal(task.id, jobId);
      return task;
    }
    async function finish(id: string, task: ClaimedEvaluationTask) {
      const result = await verification.run(context, id, task.id);
      await tasks.finish(context, task, { result });
      return get(id);
    }
    for (const threshold of [undefined, 80, 0]) {
      const key = 'threshold-' + (threshold ?? 'default');
      await t.test(key, async () => {
        const id = await create(key, [source.id], 'platform');
        const job = await submit(id, key, threshold);
        const task = await claim(job.id);
        if (threshold === 0) await submit(id, key, undefined, 409);
        else assert.deepEqual(await submit(id, key, threshold === undefined ? 80 : undefined), job);
        const done = await finish(id, task);
        await call(history + '/' + id + '/publish', 'POST', publish, 409);
        assert.equal(done.workflow.settings.scoreThreshold, threshold ?? 80);
        const [round] = done.workflow.rounds;
        assert.deepEqual([round.initial, round.passed, round.regressed, round.protectedDrops], [1, 0, 1, 1]);
        assert.deepEqual(round.experiments[0].protectedCaseIds, ['A101']);
        assert.equal(done.status, 'retest_failed');
      });
    }
    await t.test('an interrupted legacy retest keeps its saved full-mark rule', async () => {
      const id = await create('legacy-replay', [source.id], 'platform');
      await records.updateWithSession(context, id, async (row, db) => {
        const task = await tasks.enqueueIn(db, context, {
          id: 'legacy-proof', key: 'legacy', fingerprint: 'legacy', kind, scopeKey: id, serialKey: id, input: {}, view: {},
        });
        row.retestProofId = task.id;
        row.workflow!.settings = settings;
        row.iterationDraft = { files: row.files, summary: row.summary, index: 1 };
      });
      const task = await claim('legacy-proof');
      await tasks.finish(context, task, { error: { code: 'DISPATCH_FAILED', retryable: true,
        message: 'Cannot dispatch', error_id: 'failure', request_id: 'test' } });
      await submit(id, 'change-legacy', 80, 409);
      const retry = await submit(id, 'resume-legacy');
      const done = await finish(id, await claim(retry.id));
      assert.equal(done.workflow.settings.scoreThreshold, undefined);
      const [round] = done.workflow.rounds;
      assert.deepEqual([round.initial, round.passed, round.regressed, round.protectedDrops], [1, 2, 0, undefined]);
      assert.equal(done.status, 'retest_passed');
    });
  });
  await t.test('legacy team plans are read-only and owner-scoped, new selections use single-Skill verification', async () => {
    const sessions = createSkillOptimizationSessionRecords(runner);
    const id = 'skill-opt-session-legacy-team';
    const selection = { findings: [1], constraints: 'Keep ids' };
    const input = { diagnosisId: 'team', skill, selection };
    await sessions.insert(context, {
      id, title: name, skillName: name, baseVersion: 1, base: skill, updatedAt: new Date().toISOString(), revision: 0,
      messages: [], iterations: [], applied: {}, draftSequence: 0,
      diagnosisSource: { id: 'team', workbenchId: id, constraints: selection.constraints },
      plan: { id: 'plan', status: 'draft', items: [{ id: 'item', rank: 1, title: 'Collect receipts',
        route: 'core', status: 'pending', targetFile: 'SKILL.md', sourceFinding: { index: 1, code: 'team' } }] },
    });
    const service = createSkillCandidates({ records, catalog, generate, inspect, plans: sessions,
      async diagnose(_, diagnosisId) {
        return { ...(diagnosisId === 'team' && { teamDiagnosis: true as const }), findings: ['Collect receipts'],
          recordedFindings: [{ index: 1, skill: { name, version: 1, digest: skill.digest }, explanation: 'Collect receipts' }] };
      },
      proposeFromExperiments: verification.proposeFromExperiments,
      assertSingleAgentSource: unused, retest: unused, queue: { read: readProof, latest: unused, submit: unused } });
    const request = await harness(t, { service: { ...catalog, ...service } });
    const before = drafts;
    await request('/team-plans', 'POST', input, 404);
    await request('/candidates', 'POST', { ...input, selection: { findings: [0] } }, 409, 'owner', { key: 'invalid-team-selection' });
    assert.deepEqual(await request('/team-plans?diagnosisId=team', 'GET', undefined, 200, 'other'), { plans: [] });
    const { plans } = await request('/team-plans?diagnosisId=team');
    assert.equal(plans.length, 1);
    assert.equal(plans[0].id, id);
    assert.deepEqual(plans[0].selection, selection);
    assert.deepEqual(plans[0].skill, skill);
    assert.equal(drafts, before);
    const options = { key: 'team-' + id };
    const proposal = await request('/candidates', 'POST', input, 201, 'owner', options);
    assert.deepEqual(await request('/candidates', 'POST', input, 201, 'owner', options), proposal);
    assert.equal(drafts, before + 1);
    const candidate = await get(proposal.id);
    assert.equal(candidate.requiresTeamRetest, undefined);
    assert.equal(candidate.hasRetestableSource, false);
    assert.equal(candidate.verificationMode, 'manual');
    assert.equal(candidate.canConfirmManually, true);
    // A previously saved pending team candidate must never become manually publishable.
    await records.update(context, proposal.id, entry => {
      entry.requiresTeamRetest = true;
      entry.verificationMode = 'platform';
    });
    assert.equal((await get(proposal.id)).canConfirmManually, false);
    await call(history + '/' + proposal.id + '/confirm-manual', 'POST', confirm, 409);
    await run(proposal.id, 'legacy-no-dispatch', 409);
  });

  await t.test('queued diagnosis jobs still produce a readable candidate after the session routes retire', async () => {
    const sessions = createSkillOptimizationSessionRecords(runner);
    const id = 'skill-opt-session-legacy';
    const runId = 'skill-opt-run-queued';
    const item = { id: 'item', rank: 1, title: 'Ask for the order ID', route: 'core', status: 'pending', targetFile: 'SKILL.md' } as const;
    const diagnosisId = 'prior-diagnosis';
    await sessions.insert(context, {
      id, title: name, skillName: name, baseVersion: 1, base: skill, updatedAt: new Date().toISOString(), revision: 0,
      messages: [], iterations: [], applied: {}, draftSequence: 0, diagnosisRunId: runId,
      diagnosisSource: { id: diagnosisId, workbenchId: 'legacy' }, plan: { id: 'plan', status: 'draft', items: [item] },
    });
    await tasks.enqueue(context, { id: runId, kind: diagnosisOptimizationKind, scopeKey: id, key: runId, fingerprint: 'plan',
      input: { sessionId: id, planId: 'plan', items: [item] }, view: [] });
    const revisedSkill = [
      '---', 'name: orders', 'description: Check a delivery when the user asks for their order status.', '---',
      '# Orders', '1. Ask for the order ID.', '2. Check the provided shipping status.', '3. Report the status.',
    ].join('\n');
    const { workerRecords, handlers } = composeDiagnosisCopilot({
      runner, sessions, tasks, candidates: records, instructions: '', resolveVersion: catalog.resolveVersion, retest: unused,
      reportRetestError() { throw new Error('Unexpected retest'); },
      runtime: { async runWorkspace() { return { text: item.title, files: { 'SKILL.md': revisedSkill } }; } },
    });
    const task = (await workerRecords.claim(context, [diagnosisOptimizationKind], 60000))!;
    const result = await handlers[diagnosisOptimizationKind](context, task);
    assert.equal(await workerRecords.finish(context, task, { result }), true);
    assert.equal((await sessions.read(context, id)).iterations[0].summary, item.title);
    const query = history + '?version=1&diagnosisId=' + diagnosisId;
    assert.deepEqual((await call(query)).records.map((row: { id: string }) => row.id), [result.candidate.id]);
    assert.equal((await get(result.candidate.id)).status, 'pending_retest');
  });
});

test('candidate lifecycle computes the diff, checks retest before publication and does not activate automatically', async t => {
  const call = await harness(t);
  const name = 'optimization-mock-example';
  const path = '/skill-workbench/skills/' + name + '/optimizations';
  const { skill } = await call('/skills/' + name + '/versions/1');
  const { id } = await call('/candidates', 'POST', { diagnosisId: 'diag-owned', skill, selection: { findings: [0] } }, 201);
  const { records: [record] } = await call(path + '?version=1&diagnosisId=diag-owned');
  assert.equal(record.id, id);
  assert.deepEqual((await call(path + '?version=1&diagnosisId=other')).records, []);
  assert.ok((await call(path + '?version=1&downloadCandidate=' + id)).length > 0);
  assert.equal(record.diff.length, 1);
  const candidate = path + '/' + record.id;
  const confirmation = { confirmed: true, verificationMode: 'external', activate: false };
  await call(candidate + '/publish', 'POST', confirmation, 409);
  assert.equal((await call(candidate + '/retest', 'POST', {})).passed, true);
  assert.equal((await call(candidate + '/publish', 'POST', confirmation)).version.version, 2);
  assert.equal((await call('/skills/by-name?name=' + name)).activeVersion, 1);
  await call(candidate + '/abandon', 'POST', {}, 409);
});

test('generator chat persists a workspace that can be edited, attached and published', async t => {
  const call = await harness(t);
  const base = '/skill-generator';
  const { session } = await call(base + '/sessions', 'POST', { title: 'Calendar review' }, 201);
  const attachment = new FormData();
  attachment.set('threadId', session.id);
  attachment.append('files', new File(['Reference context'], 'reference.txt', { type: 'text/plain' }));
  assert.equal((await call(base + '/attachments', 'POST', attachment)).items[0].name, 'reference.txt');
  const chat = await call(base + '/chat', 'POST', { threadId: session.id, message: 'Write instructions for reviewing a calendar.' });
  assert.match(chat, /"mode":"done"/);
  const query = '?threadId=' + session.id + '&path=' + encodeURIComponent('/workspace/SKILL.md');
  const file = await call(base + '/files/content' + query);
  assert.match(file.content, /reviewing a calendar/);
  await call(base + '/files/content', 'PUT', { threadId: session.id, path: file.path, content: file.content + '\nReview notes.', previousModifiedAt: file.modified_at });
  await call(base + '/files/content', 'PUT', { threadId: session.id, path: file.path, content: 'overwrite', previousModifiedAt: file.modified_at }, 409);
  const published = await call('/skills/publish', 'POST', { sessionId: session.id });
  assert.ok(published.isNewSkill);
  assert.match((await call('/skills/' + published.skill.name + '/versions/1')).content, /Review notes/);
  assert.equal((await call(base + '/sessions/' + session.id, 'GET', undefined, 404, 'other')).code, 'OPTIMIZATION_RESOURCE_NOT_FOUND');
});

test('generator settings use project model choices, scenario and available web search', async t => {
  const call = await harness(t);
  const base = '/skill-generator';
  const { session } = await call(base + '/sessions', 'POST', { title: 'Operations example' }, 201);
  const message = { threadId: session.id, message: 'Generate an operations guide' };
  const settings = { modelConfigId: 'model-owner', scenario: 'ops', webSearchEnabled: true };
  await call(base + '/chat', 'POST', { ...message, modelConfigId: 'unknown-model' }, 400);
  await call(base + '/chat', 'POST', { ...message, scenario: 'unknown-scenario' }, 400);
  await call(base + '/chat', 'POST', { ...message, webSearchEnabled: 'true' }, 400);
  await call(base + '/chat', 'POST', { ...message, ...settings });
  assert.deepEqual((await call(base + '/sessions/' + session.id)).session.settings, settings);
  await call(base + '/chat', 'POST', { ...message, ...settings });
  await call(base + '/chat', 'POST', { ...message, ...settings, scenario: 'general' }, 409);
  const other = await call(base + '/sessions', 'POST', { title: 'Basic example' }, 201, 'other');
  await call(base + '/chat', 'POST', { threadId: other.session.id, message: 'No search credential', webSearchEnabled: true }, 409, 'other');
});

test('generator mock streams questions and permission prompts through the existing reply route', async t => {
  const call = await harness(t);
  const base = '/skill-generator';
  const { session } = await call(base + '/sessions', 'POST', { title: 'Interactive example' }, 201);
  for (const kind of ['question', 'permission'] as const) {
    const body = { threadId: session.id, message: '[mock:' + kind + '] Draft a guide.' };
    const stream = await call(base + '/chat', 'POST', body, 200, 'owner', { raw: true, key: kind }) as Response;
    const reader = stream.body!.getReader();
    let collected = '';
    try {
      while (!collected.includes('"mode":"' + kind + '"')) {
        const { value, done } = await reader.read();
        assert.equal(done, false, collected);
        collected += new TextDecoder().decode(value);
      }
      const event = collected.split('\n\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6))).find(item => item.mode === kind);
      assert.ok(event.payload.requestId);
      const input = { projectId: 'example', scope: { kind: 'generator', sessionId: session.id }, kind,
        requestId: event.payload.requestId, reply: kind === 'question' ? [['Concise']] : 'reject' };
      const options = { platform: true, key: 'reply-' + kind };
      await call('/agent/respond', 'POST', input, 404, 'other', options);
      assert.equal((await call('/agent/respond', 'POST', input, 200, 'owner', options)).success, true);
      assert.equal((await call('/agent/respond', 'POST', input, 200, 'owner', options)).success, true);
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        collected += new TextDecoder().decode(value);
      }
      assert.match(collected, /"mode":"done"/);
      assert.ok(collected.includes('"mode":"' + kind + '_answered"'));
    } finally {
      await reader.cancel();
    }
  }
});

test('enterprise Skill sync imports a named mock version on first sync and reuses it on another sync', async t => {
  const call = await harness(t);
  assert.equal((await call('/skills/sync-enterprise')).enabled, true);
  const imported = await call('/skills/sync-enterprise', 'POST');
  assert.equal(imported.successCount, 1);
  const { skillName, version } = imported.results[0];
  const second = await call('/skills/sync-enterprise', 'POST');
  assert.deepEqual(second, imported);
  assert.equal((await call('/skills/by-name?name=' + skillName)).activeVersion, version);
  assert.deepEqual((await call('/skills/sync-enterprise')).lastResult, imported);
});

test('diagnosis-based candidate ties the exact catalog version to a retest and reuses idempotent requests', async t => {
  const call = await harness(t);
  const name = 'optimization-mock-example';
  const { skill } = await call('/skills/' + name + '/versions/1');
  await call('/candidates', 'POST', { diagnosisId: 'other', skill }, 404);
  const { id } = await call('/candidates', 'POST', { diagnosisId: 'diag-owned', skill }, 201);
  assert.equal((await call('/candidates', 'POST', { diagnosisId: 'diag-owned', skill }, 201)).id, id);
  const asset = { id: 'mock-ret-test-dataset', revision: '1', digest: 'sha256:' + 'a'.repeat(64) };
  const retest = { plan: { mode: 'execute_then_score', dataset: asset, executionTarget: 'local-mock', evaluators: [{ key: 'fixture', version: '1' }] } };
  const path = '/candidates/' + id + '/retests';
  const run = await call(path, 'POST', retest, 202);
  assert.equal((await call(path, 'POST', retest, 202)).id, run.id);
  assert.equal((await call('/skill-workbench/skills/' + name + '/optimizations?version=1')).records[0].status, 'retest_passed');
  await call(path, 'POST', retest, 404, 'other');
});
