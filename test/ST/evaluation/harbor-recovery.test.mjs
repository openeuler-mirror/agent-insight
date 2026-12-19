import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createBenchmarkRecords } from '../../../packages/core/evaluation/adapters/benchmark-native-postgresql.ts';
import { createManagedExperimentRecords } from '../../../packages/core/evaluation/adapters/managed-experiment-postgresql.ts';
import { createHarborImportRecords } from '../../../packages/core/evaluation/adapters/harbor-import-postgresql.ts';
import { createNativeBenchmark } from '../../../packages/core/evaluation/application/benchmark-native.ts';
import { createFilesystemArtifactStore } from '../../../packages/core/foundation/storage/adapters/artifacts/filesystem/index.ts';
import { openGaussMigrationSql } from '../../../packages/core/foundation/storage/adapters/transactional/opengauss/migration-sql.ts';
import { openGaussStatement } from '../../../packages/core/foundation/storage/adapters/transactional/opengauss/statements.ts';
import { migrateMaria } from '../../../packages/core/foundation/storage/adapters/transactional/mariadb/database.ts';
import { createMariaRunner } from '../../../packages/core/foundation/storage/adapters/transactional/mariadb/session.ts';
import { migratePostgres } from '../../../packages/core/foundation/storage/adapters/transactional/postgresql/maintenance.ts';
import { createPostgresWireRunner } from '../../../packages/core/foundation/storage/adapters/transactional/postgresql/session.ts';
import { migrateSqlite } from '../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance.ts';
import { createSqliteRunner } from '../../../packages/core/foundation/storage/adapters/transactional/sqlite/session.ts';
import { readSchemaPlan } from '../../../packages/core/foundation/storage/schema/schema-plan.ts';

const context = { projectId: 'default', workspaceId: 'default', principalId: 'harbor-owner', requestId: 'harbor-recovery' };
const clientId = 'harbor-device';
const leaseMs = 1_000;
const ref = { key: 'fixture-supplement', version: '1' };
const enterpriseAgent = 'jiuwen-ee-' + 'a'.repeat(32);
const enterpriseReference = { sessionId: 'web_harbor-trial', requestId: '98765432-1234-4123-8123-123456789012' };
const enterpriseTraceId = 'e'.repeat(32);
const manifest = {
  id: 'harbor-recovery', name: 'Harbor recovery', revision: '1', createdAt: '2026-01-01T00:00:00Z',
  adapterKey: 'harbor', evaluatorKey: 'harbor', requiredArtifacts: ['harbor-trial.json'],
  cases: ['first', 'second'].map(id => ({
    id, externalCaseId: id, input: id, executionPayload: null,
    evaluationPayload: { taskId: id, datasetVersion: 'a'.repeat(64), publicHash: 'b'.repeat(64) },
  })),
};

function schema(provider) {
  return readSchemaPlan(fileURLToPath(new URL('../../../packages/core/foundation/storage/schema/transactional/' + provider + '/upgrades/', import.meta.url)));
}

function database(options) {
  if (options.mariadb) return createMariaRunner(options.mariadb, schema('opengauss')).store.runner;
  if (options.postgres) return createPostgresWireRunner(options.postgres, schema('opengauss'), options.openGauss ? openGaussStatement : undefined);
  return createSqliteRunner(options.sqlite, schema('sqlite'));
}

async function runReplica(options) {
  const connection = database(options);
  const records = createBenchmarkRecords(connection);
  const managed = createManagedExperimentRecords(connection);
  const imports = createHarborImportRecords(connection);
  const artifacts = createFilesystemArtifactStore(join(options.directory, 'shared-artifacts'));
  const blocked = new Set();
  let failVerification = false;
  async function store(actor, content) {
    async function* bytes() { yield Buffer.from(content); }
    return artifacts.put(actor, bytes());
  }
  async function checkpoint(stage, actor) {
    process.send({ stage });
    if (blocked.has(stage)) await delay(60_000, undefined, { signal: actor.signal });
  }
  const service = createNativeBenchmark({
    records, manifest, artifacts, signingKey: 'harbor-recovery-integration-test-signing-key', harborPreflight: true,
    harborExecutionLeaseMs: leaseMs, harborWorkerLeaseMs: leaseMs,
    devices: { async listRegistered() {
      return [{ id: clientId, name: 'Device', hostname: null, status: 'online', platforms: [
        { id: 'opencode', models: ['model'], benchmarkAgents: [{ id: 'build', models: ['model'] }] },
        { id: 'openjiuwen', models: ['enterprise-model', 'personal-model'],
          evaluationAgents: [{ id: enterpriseAgent, label: 'Fixture enterprise agent', models: ['enterprise-model'] }], benchmarkAgents: [
          { id: 'jiuwenswarm', models: ['personal-model'] }, { id: enterpriseAgent, models: ['enterprise-model'] },
        ] },
      ] }];
    } },
    harbor: {
      async bundle(actor, trials, settings) {
        const taskMaxExtractedBytes = settings.taskMaxExtractedBytes ?? options.taskMaxExtractedBytes;
        return { artifact: await store(actor, JSON.stringify(trials)), timeoutSeconds: 30, taskMaxExtractedBytes };
      },
      async verify(actor, trial) {
        await checkpoint('verify', actor);
        return failVerification ? { failure: { code: 'FIXTURE_VERIFICATION_FAILED', message: 'Fixture verifier failed.' } } : { rewards: { reward: trial.agent === 'jiuwenswarm-enterprise' ? 0.5 : 1 } };
      },
    },
    additionalEvaluation: {
      async resolveEnterpriseTrace(_actor, reference) {
        assert.deepEqual(reference, enterpriseReference);
        return enterpriseTraceId;
      },
      async freezeTrace(actor, id) { await checkpoint('freeze', actor); return { artifact: await store(actor, id), output: 'saved' }; },
      async readTrajectory(_actor, traceId, artifact) {
        return { trajectory: { traceId, artifact }, reader: { async read() { return { items: [] }; } } };
      },
      evaluators: {
        list: () => [{ ...ref, required: ['trajectory'] }],
        get: () => ({ ...ref, required: ['trajectory'], async evaluate(actor, input) {
          await checkpoint('supplement', actor);
          return { caseId: input.caseId, evaluator: ref, status: 'scored', score: 67, minimum: 0, maximum: 100 };
        } }),
      },
    },
  });

  async function prepareTrial(command, runId) {
    const callback = await service.callbacks.authenticate({ projectId: context.projectId, kind: 'execution',
      resourceId: runId, credential: command.input.callbackToken });
    const bytes = Buffer.from(runId);
    const sha256 = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
    const file = { name: 'harbor-trial.json', mediaType: 'application/json', sizeBytes: bytes.length, sha256 };
    const target = await service.artifactUpload.prepareUpload(callback, file);
    const receipt = target.previous ?? await (await target.reserve()).associate(await store(target.context, runId));
    const completion = { kind: 'execution', status: 'succeeded', artifacts: [{ artifactId: receipt.artifactId, name: file.name, sha256 }],
      runFacts: { traceId: createHash('sha256').update(bytes).digest('hex').slice(0, 32) }, cleanup: {} };
    return { callback, completion };
  }

  const calls = {
    block: stage => { blocked.add(stage); },
    failVerification: () => { failVerification = true; },
    register: (preparation = true) => service.deviceSocket.register(context, clientId, true, preparation),
    async prepareCheck(requestId) {
      const dataset = await service.dataset(context);
      return service.prepare(context, { clientId, platform: 'opencode', agent: 'build', model: 'model',
        timeoutSeconds: 4, concurrency: 2, caseIds: [dataset.cases[0].id], requestId, datasetId: dataset.id, mode: 'trigger' });
    },
    claimCheck: () => service.deviceSocket.claim(context, clientId, true, true),
    confirmCheck: command => service.completeHarborPreparation(context, clientId, command.messageId, command.attempt, { kind: 'harbor-prepare' }),
    preparation: id => service.preparation(context, id),
    async create(key = 'create', count = 2, enterprise = false) {
      const dataset = await service.dataset(context);
      const selection = { clientId, platform: 'opencode', agent: 'build', model: 'model',
        timeoutSeconds: 4, concurrency: 2, caseIds: dataset.cases.slice(0, count).map(row => row.id),
        ...(enterprise && { platform: 'openjiuwen', agent: enterpriseAgent, model: 'enterprise-model' }) };
      const prep = await service.prepare(context, { ...selection, requestId: 'prepare-' + key, datasetId: dataset.id, mode: 'trigger' });
      assert.equal(prep.state, 'checking');
      assert.deepEqual(await service.deviceSocket.readyClients(context, [clientId], true, true), [clientId]);
      const check = await service.deviceSocket.claim(context, clientId, true, true);
      assert.equal(check.input.kind, 'harbor-prepare');
      await service.deviceSocket.acknowledge(context, clientId, check.messageId, { attempt: check.attempt, receivedDigest: check.payload.digest });
      await service.completeHarborPreparation(context, clientId, check.messageId, check.attempt, { kind: 'harbor-prepare' });
      assert.equal((await service.preparation(context, prep.taskId)).state, 'ready');
      return service.create(context, { name: 'Harbor recovery', plan: { ...selection, mode: 'benchmark', adapterKey: 'harbor',
        evaluatorKey: 'harbor', dataset: { id: dataset.id, revision: dataset.revision, digest: dataset.digest },
        additionalEvaluators: enterprise ? [] : [ref], environment: { taskId: prep.taskId, contextDigest: prep.contextDigest } } }, key);
    },
    start: id => service.start(context, id, 'start'),
    cancel: id => service.cancel(context, id),
    remove: id => service.remove(context, id),
    pendingStops: (cursor, principalId = context.principalId) => managed.listPending({ ...context, principalId }, { limit: 1, cursor }),
    claim: lane => service.deviceSocket.claim(context, clientId, true, false, lane),
    ack: command => service.deviceSocket.acknowledge(context, clientId, command.messageId,
      { attempt: command.attempt, receivedDigest: command.payload.digest }),
    renew: command => service.renewHarborJob(context, clientId, command.messageId, command.attempt),
    finish: (command, status = 'succeeded') => service.completeHarborJob(context, clientId, command.messageId, command.attempt,
      { kind: 'harbor-job', status }),
    interrupt: command => service.completeHarborJob(context, clientId, command.messageId, command.attempt, { kind: 'harbor-job', status: 'interrupted' }),
    async submit(command, runId) {
      const { callback, completion } = await prepareTrial(command, runId);
      return service.callbacks.completeExecution(callback, completion);
    },
    async prepareCase(command, runId, enterprise = false) {
      const { completion } = await prepareTrial(command, runId);
      if (enterprise) completion.runFacts = { jiuwenSessionId: enterpriseReference.sessionId, jiuwenRequestId: enterpriseReference.requestId };
      return { kind: 'harbor-case', runId, completion };
    },
    completeCase: (command, result) => service.completeHarborCase(context, clientId, command.messageId, command.attempt, result),
    progress: (command, completedTrials) => service.progressHarborJob(context, clientId, command.messageId, command.attempt,
      { kind: 'harbor-job', completedTrials }),
    async expireAdditionalTrace(runId) {
      const location = await records.lookup(context.projectId, 'execution', runId);
      await records.changeCase(location, (row, now) => { row.additionalEvaluation.traceDeadline = now - 1; });
    },
    report: id => service.report(context, id, {}),
    overview: id => service.overview(context, id),
    recover: () => service.workHarbor(context),
    async jobTaskLimit(runId) {
      const location = await records.lookup(context.projectId, 'execution', runId);
      return (await records.getCase(location)).harborJob.taskMaxExtractedBytes;
    },
    verify: () => service.work(context.projectId),
    retryVerification: (id, resultId) => service.retryHarborResult(context, id, resultId, 'retry-verification'),
    async verificationClaim(runId) {
      const location = await records.lookup(context.projectId, 'execution', runId);
      const row = await records.getCase(location);
      return { resourceId: row.result.evaluation?.evaluationId, dispatchTicket: row.dispatchTicket };
    },
    commitVerification: ({ resourceId, dispatchTicket }) => service.callbacks.completeEvaluation({ projectId: context.projectId,
      resourceId, kind: 'evaluation', dispatchTicket }, { status: 'completed', rawResult: { score: 5, verdict: 'warn', rewards: { reward: 0.05 } },
      evidenceArtifactIds: [], runtimeFacts: {}, cleanup: {} }),
    supplement: () => service.workAdditional(context),
    registerImport: sources => imports.register(context, sources),
    claimImport: (claim, duration) => imports.claim(context, claim, duration),
    publishImport: claim => imports.publish(context, claim, manifest),
    imports: id => imports.published(context, [id]),
  };
  process.on('message', async ({ id, action, args }) => {
    try { process.send({ id, result: await calls[action](...args) }); }
    catch (error) { process.send({ id, error: { message: error.message, code: error.definition?.code } }); }
  });
  process.once('disconnect', () => void connection.close());
  process.send({ stage: 'ready' });
}

async function startReplica(t, options) {
  const child = fork(fileURLToPath(import.meta.url), ['replica'], {
    execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    env: { ...process.env, HARBOR_RECOVERY_TEST_CONFIG: JSON.stringify(options) },
  });
  const exited = once(child, 'exit');
  t.after(async () => { child.kill('SIGKILL'); await exited; });
  const requests = new Map();
  const observed = new Set();
  child.on('message', message => {
    if (message.stage) observed.add(message.stage);
    const pending = requests.get(message.id);
    if (!pending) return;
    requests.delete(message.id);
    if (message.error) pending.reject(Object.assign(new Error(message.error.message), { code: message.error.code }));
    else pending.resolve(message.result);
  });
  child.on('exit', () => {
    for (const request of requests.values()) request.reject(new Error('Test replica stopped'));
    requests.clear();
  });
  await eventually(() => observed.has('ready'), 'replica startup');
  return {
    observed,
    call(action, ...args) {
      const id = randomUUID();
      return new Promise((resolve, reject) => {
        requests.set(id, { resolve, reject });
        child.send({ id, action, args });
      });
    },
    async kill() { child.kill('SIGKILL'); await exited; },
  };
}

async function eventually(check, description) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const result = await check();
    if (result) return result;
    await delay(50);
  }
  assert.fail(description);
}

if (process.argv[2] === 'replica') {
  await runReplica(JSON.parse(process.env.HARBOR_RECOVERY_TEST_CONFIG));
} else {
  test('Harbor preserves completed Trials and fences expired imports and scoring across platform processes', { timeout: 30_000 }, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'harbor-recovery-'));
    const openGauss = process.env.HARBOR_TEST_OPENGAUSS_URL;
    const options = { directory, mariadb: process.env.HARBOR_TEST_MARIADB_URL, sqlite: join(directory, 'platform.sqlite'), postgres: openGauss ?? process.env.HARBOR_TEST_POSTGRESQL_URL,
      openGauss: Boolean(openGauss) };
    if (options.mariadb) await migrateMaria(options.mariadb, schema('opengauss'), schema('mariadb'));
    else if (options.postgres) await migratePostgres(options.postgres, schema('opengauss'), async () => {}, openGauss ? openGaussMigrationSql : undefined);
    else await migrateSqlite(options.sqlite, schema('sqlite'));
    const initialTaskLimit = 64 * 1024 ** 2;
    let a = await startReplica(t, { ...options, taskMaxExtractedBytes: initialTaskLimit });
    const b = await startReplica(t, { ...options, taskMaxExtractedBytes: 16 * 1024 ** 2 });
    t.after(() => rm(directory, { recursive: true, force: true }));
    const source = { id: 'hub-recovery', digest: 'a'.repeat(64) };
    await a.call('registerImport', [source]);
    const oldImport = { ...source, ticket: randomUUID() };
    assert.equal(await a.call('claimImport', oldImport, 150), true);
    const nextImport = { ...source, ticket: randomUUID() };
    assert.equal(await b.call('claimImport', nextImport, leaseMs), false);
    await eventually(() => b.call('claimImport', nextImport, leaseMs), 'Hub import recovery');
    assert.equal(await a.call('publishImport', oldImport), false);
    assert.equal(await b.call('publishImport', nextImport), true);
    assert.deepEqual((await a.call('imports', source.id)).map(row => row.manifest.id), [manifest.id]);

    await a.call('register', false);
    assert.equal((await a.call('prepareCheck', 'old-client')).state, 'needs_action');
    await a.call('register');
    const check = await a.call('prepareCheck', 'reconnect-check');
    const firstCheck = await a.call('claimCheck');
    await a.call('ack', firstCheck);
    await a.call('renew', firstCheck);
    assert.equal(await b.call('claimCheck'), null, 'a live device keeps its preparation lease');
    const resumedCheck = await eventually(() => b.call('claimCheck'), 'device preparation recovery');
    assert.equal(resumedCheck.messageId, check.taskId);
    assert.equal(resumedCheck.attempt, firstCheck.attempt + 1);
    await b.call('ack', resumedCheck);
    await assert.rejects(a.call('confirmCheck', firstCheck), /stale/i);
    await b.call('confirmCheck', resumedCheck);
    assert.equal((await a.call('preparation', check.taskId)).state, 'ready');

    const parallelExperiments = [];
    for (const key of ['parallel-first', 'parallel-second']) parallelExperiments.push(await a.call('create', key, 1));
    const parallelJobs = await Promise.all(parallelExperiments.map(exp => a.call('start', exp.id)));
    const firstParallel = await a.call('claim', 'harbor');
    assert.equal((await b.call('ack', firstParallel)).state, 'received');
    assert.equal(await b.call('claim'), null, 'legacy dispatch still requires the device to finish its job');
    const claims = await Promise.all([a.call('claim', 'harbor'), b.call('claim', 'harbor')]);
    const offered = claims.filter(Boolean);
    assert.equal(offered.length, 1, 'replicas must claim the second job once');
    assert.deepEqual(new Set([firstParallel, ...offered].map(command => command.input.jobId)), new Set(parallelJobs.map(job => job.id)));
    assert.equal((await a.call('ack', offered[0])).state, 'received');
    for (const command of [firstParallel, ...offered]) {
      assert.equal(await b.call('finish', command, 'failed'), 'failed');
    }

    const experiment = await a.call('create');
    const firstJob = await a.call('start', experiment.id);
    assert.deepEqual(await b.call('start', experiment.id), firstJob);
    const command = await a.call('claim');
    const [completed, unfinished] = command.input.runIds;
    await a.call('ack', command);
    await b.call('submit', command, completed);
    const pendingCase = await b.call('prepareCase', command, unfinished);
    const completeCase = await b.call('prepareCase', command, completed);
    await assert.rejects(b.call('completeCase', command, { ...pendingCase, completion: {
      ...pendingCase.completion, artifacts: completeCase.completion.artifacts,
    } }), { code: 'BENCHMARK_ARTIFACT_MISMATCH' });
    await assert.rejects(b.call('completeCase', { ...command, messageId: unfinished }, pendingCase), { code: 'BENCHMARK_DEVICE_ATTEMPT_STALE' });
    await assert.rejects(b.call('completeCase', { ...command, attempt: command.attempt + 1 }, pendingCase), { code: 'BENCHMARK_DEVICE_ATTEMPT_STALE' });
    await assert.rejects(b.call('progress', command, 2), { code: 'HARBOR_JOB_PROGRESS_INVALID' });
    await a.kill();
    assert.equal((await b.call('ack', command)).state, 'received', 'same device reconnects to B before expiry');
    await delay(600);
    await b.call('renew', command);
    await delay(600);
    assert.equal(await b.call('recover'), false, 'the renewed execution cannot be taken over');
    await delay(leaseMs);
    await assert.rejects(b.call('completeCase', command, pendingCase), { code: 'BENCHMARK_DEVICE_ATTEMPT_STALE' });
    await assert.rejects(b.call('progress', command, 1), { code: 'BENCHMARK_DEVICE_ATTEMPT_STALE' });
    await assert.rejects(b.call('submit', command, unfinished), { code: 'BENCHMARK_DEVICE_ATTEMPT_STALE' });
    await eventually(() => b.call('recover'), 'expired execution recovery');
    await assert.rejects(b.call('completeCase', command, pendingCase), { code: 'HARBOR_CASE_STALE' });
    await assert.rejects(b.call('submit', command, unfinished), { code: 'HARBOR_CASE_STALE' });
    const retry = await b.call('claim');
    assert.equal(retry.version, '1');
    assert.equal(retry.input.jobId, firstJob.id);
    assert.equal(await b.call('jobTaskLimit', retry.messageId), initialTaskLimit, 'recovery reuses the original Job limit');
    assert.equal(retry.input.runIds.length, 1);
    assert.notEqual(retry.input.runIds[0], unfinished);
    await b.call('ack', retry);
    const retryCase = await b.call('prepareCase', retry, retry.input.runIds[0]);
    await b.call('completeCase', retry, retryCase);
    assert.equal(await b.call('finish', retry), 'processed');

    a = await startReplica(t, options);
    await a.call('block', 'verify');
    const oldVerification = a.call('verify');
    await eventually(() => a.observed.has('verify'), 'verification claimed by A');
    const oldClaim = await a.call('verificationClaim', completed);
    await delay(leaseMs + 100);
    // The other Trial can be verified while A renews the first verification.
    assert.equal(await b.call('verify'), true);
    assert.equal(await b.call('verify'), false);
    const verifyStopped = assert.rejects(oldVerification, /Test replica stopped/);
    await a.kill();
    await verifyStopped;
    await delay(leaseMs + 50);
    await assert.rejects(b.call('commitVerification', oldClaim), { code: 'BENCHMARK_CALLBACK_CONFLICT' });
    await eventually(() => b.call('verify'), 'expired verification recovery');
    const report = await b.call('report', experiment.id);
    assert.equal(report.metrics.primary.value, 1);
    assert.deepEqual(new Set(report.cases.map(row => row.execution.runId)), new Set([completed, retry.input.runIds[0]]));

    await b.call('block', 'supplement');
    const oldSupplement = b.call('supplement');
    await eventually(() => b.observed.has('supplement'), 'supplement claimed by B');
    const c = await startReplica(t, options);
    await delay(leaseMs + 100);
    assert.equal(await c.call('supplement'), true);
    assert.equal(await c.call('supplement'), false, 'renewed supplemental scoring cannot be taken over early');
    const supplementStopped = assert.rejects(oldSupplement, /Test replica stopped/);
    await b.kill();
    await supplementStopped;
    await eventually(() => c.call('supplement'), 'expired supplemental scoring recovery');
    const overview = await c.call('overview', experiment.id);
    assert.equal(overview.job.state, 'completed');
    assert.equal(overview.results.filter(row => row.evaluator.key === ref.key && row.score === 67).length, 2);

    const d = await startReplica(t, options);
    const enterprise = await c.call('create', 'enterprise-trace', 1, true);
    assert.equal(enterprise.plan.agentLabel, 'Fixture enterprise agent');
    await c.call('start', enterprise.id);
    const enterpriseRun = await c.call('claim');
    await c.call('ack', enterpriseRun);
    await d.call('completeCase', enterpriseRun, await c.call('prepareCase', enterpriseRun, enterpriseRun.input.runIds[0], true));
    assert.equal(await d.call('finish', enterpriseRun), 'processed');
    assert.equal(await d.call('verify'), true);
    const waitingForTrace = await c.call('report', enterprise.id);
    assert.equal(waitingForTrace.status, 'completed');
    assert.equal(waitingForTrace.cases[0].score, 50);
    assert.equal(waitingForTrace.cases[0].outcome, 'unknown');
    assert.equal(waitingForTrace.traceLinksPending, true);
    assert.equal(waitingForTrace.cases[0].execution.traceId, null);
    assert.equal(waitingForTrace.cases[0].traceStatus, 'awaiting_jiuwen');
    assert.equal(await d.call('supplement'), true);
    const linked = await c.call('report', enterprise.id);
    assert.equal(linked.traceLinksPending, undefined);
    assert.equal(linked.cases[0].execution.traceId, enterpriseTraceId);
    assert.equal(linked.cases[0].traceStatus, undefined);

    const failedEnterprise = await c.call('create', 'enterprise-failed-trace', 1, true);
    await c.call('start', failedEnterprise.id);
    const failedRun = await c.call('claim');
    await c.call('ack', failedRun);
    const failedCase = await c.call('prepareCase', failedRun, failedRun.input.runIds[0], true);
    failedCase.completion.status = 'failed';
    failedCase.completion.error = { code: 'FIXTURE_AGENT_FAILED', message: 'Fixture execution failed.' };
    await d.call('completeCase', failedRun, failedCase);
    await d.call('finish', failedRun, 'failed');
    assert.equal((await c.call('report', failedEnterprise.id)).cases[0].traceStatus, 'awaiting_jiuwen');
    assert.equal(await d.call('supplement'), true);
    const linkedFailure = await c.call('report', failedEnterprise.id);
    assert.equal(linkedFailure.cases[0].execution.traceId, enterpriseTraceId);
    assert.equal(linkedFailure.cases[0].runStatus, 'execution_failed');
    assert.equal(linkedFailure.cases[0].score, null);
    assert.equal(linkedFailure.traceLinksPending, undefined);

    const expiredEnterprise = await c.call('create', 'enterprise-expired-trace', 1, true);
    await c.call('start', expiredEnterprise.id);
    const expiredRun = await c.call('claim');
    await c.call('ack', expiredRun);
    const expiredCase = await c.call('prepareCase', expiredRun, expiredRun.input.runIds[0], true);
    expiredCase.completion.status = 'failed';
    await d.call('completeCase', expiredRun, expiredCase);
    await d.call('finish', expiredRun, 'failed');
    await c.call('expireAdditionalTrace', expiredCase.runId);
    assert.equal(await d.call('supplement'), true);
    const expiredReport = await c.call('report', expiredEnterprise.id);
    assert.equal(expiredReport.cases[0].traceStatus, 'missing_trace');
    assert.equal(expiredReport.traceLinksPending, undefined);

    const cancelled = await c.call('create', 'cancelled-experiment');
    await c.call('start', cancelled.id);
    const running = await c.call('claim');
    await c.call('ack', running);
    assert.equal((await d.call('cancel', cancelled.id)).cancellationPending, true);
    assert.deepEqual(await d.call('remove', cancelled.id), { deleted: true, cancellationPending: true });
    const [stop] = (await c.call('pendingStops')).items;
    assert.equal(stop.experimentId, cancelled.id);
    assert.equal(stop.experimentDeleted, true);
    assert.deepEqual((await c.call('pendingStops', stop.id)).items, []);
    assert.deepEqual((await c.call('pendingStops', null, 'other-owner')).items, []);
    await assert.rejects(c.call('overview', cancelled.id), { code: 'BENCHMARK_NOT_FOUND' });
    assert.equal((await c.call('ack', running)).state, 'received', 'reconnect reattaches an acknowledged job pending cancellation');
    await assert.rejects(c.call('submit', running, running.input.runIds[0]), { code: 'HARBOR_CASE_STALE' });
    assert.equal(await c.call('finish', running), 'failed');
    assert.deepEqual((await d.call('pendingStops')).items, []);
    assert.equal((await c.call('ack', running)).state, 'failed', 'confirmed cancellation stays terminal');
    assert.equal(await c.call('recover'), false);
    assert.equal(await c.call('claim'), null);

    const replay = await c.call('create', 'retry-verification', 1);
    await c.call('start', replay.id);
    const gradingCommand = await c.call('claim');
    await c.call('ack', gradingCommand);
    const [runId] = gradingCommand.input.runIds;
    const originalReceipt = await c.call('submit', gradingCommand, runId);
    await c.call('finish', gradingCommand);
    await c.call('failVerification');
    assert.equal(await c.call('verify'), true);
    assert.equal(await c.call('supplement'), true);
    const retryVerification = await c.call('retryVerification', replay.id, originalReceipt.evaluationRunId);
    assert.notEqual(retryVerification.id, originalReceipt.evaluationRunId);
    assert.deepEqual(await c.call('submit', gradingCommand, runId), originalReceipt, 'replaying a Case returns the initial evaluation receipt');
    const resumed = await c.call('create', 'interrupted-on-device');
    await c.call('start', resumed.id);
    const interrupted = await c.call('claim');
    await c.call('ack', interrupted);
    await c.call('submit', interrupted, interrupted.input.runIds[0]);
    assert.equal(await c.call('interrupt', interrupted), 'failed');
    assert.equal(await c.call('recover'), true);
    const recovery = await d.call('claim');
    assert.equal(recovery.input.jobId, interrupted.input.jobId);
    assert.equal(recovery.input.runIds.length, 1);
    assert.ok(!interrupted.input.runIds.includes(recovery.input.runIds[0]));
  });
}
