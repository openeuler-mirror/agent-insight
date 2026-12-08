import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createHarborBenchmark, readLegacyHarborSnapshots } from '../../extensions/evaluation/benchmarks/harbor/index.ts';
import { createHarborImports } from '../../extensions/evaluation/benchmarks/harbor/import-catalog.ts';
import { createBenchmarkRecords } from '../../packages/core/evaluation/adapters/benchmark-native-postgresql.ts';
import { createHarborImportRecords } from '../../packages/core/evaluation/adapters/harbor-import-postgresql.ts';
import { createHarborImportCatalog } from '../../packages/core/evaluation/application/harbor-import-catalog.ts';
import { createNativeBenchmark, parseBenchmarkManifest } from '../../packages/core/evaluation/application/benchmark-native.ts';
import { migrateLegacyHarborExperiment } from '../../packages/core/evaluation/application/legacy-harbor-history.ts';
import { createFilesystemArtifactStore } from '../../packages/core/foundation/storage/adapters/artifacts/filesystem/index.ts';
import { migrateSqlite } from '../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance.ts';
import { createSqliteRunner } from '../../packages/core/foundation/storage/adapters/transactional/sqlite/session.ts';
import { readSchemaPlan } from '../../packages/core/foundation/storage/schema/schema-plan.ts';
import { httpStatusForError } from '../../packages/core/foundation/common/errors/runtime.ts';
import { createArtifactUploadController } from '../../apps/server/src/controllers/artifact-upload.ts';
import { createEvaluationController } from '../../apps/server/src/controllers/evaluation.ts';
import { createExperimentController } from '../../apps/server/src/controllers/experiments.ts';
import { benchmarkArtifactAdmissions, createBenchmarkController } from '../../apps/server/src/controllers/benchmark.ts';
import { createBenchmarkDeviceHandler } from '../../apps/server/src/controllers/benchmark-device.ts';
import { createDeviceExecutionSocket } from '../../apps/server/src/controllers/device-execution-socket.ts';
import { createDeviceExecutionAuthorizer } from '../../apps/server/src/controllers/device-execution.ts';
import { createHarborJobRunner } from '../../apps/client/src/capabilities/execution/harbor-job.ts';
import { createDeviceCommandWebSocket, deviceCommandSocketUrl } from '../../apps/client/src/communication/evaluation-websocket.ts';
import { benchmarkSpoolScope, createBenchmarkCommandHandler, openBenchmarkSpool } from '../../apps/client/src/bootstrap/benchmark-worker.ts';
import { createDeviceCommandWorker, openDeviceCommandSpool } from '../../apps/client/src/bootstrap/device-command-worker.ts';

async function waitFor(action, description) {
  for (let i = 0; i < 160; i++) {
    const result = await action();
    if (result) return result;
    await delay(40);
  }
  assert.fail(description);
}

function sha256(contents) {
  return createHash('sha256').update(contents).digest('hex');
}

function exportTaskDigest(files) {
  const records = Object.keys(files).sort().map(path => `${path}\0${sha256(files[path])}\n`);
  return 'sha256:' + sha256(records.join(''));
}

test('Harbor dataset manifests reject incomplete or inconsistent exports', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'harbor-manifest-ST-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, 'export');
  const task = join(source, 'question');
  const store = join(directory, 'store');
  const configPath = join(directory, 'imports.json');
  const files = { 'task.toml': '[task]\nname = "example/question"\n', 'instruction.md': 'question' };
  await mkdir(task, { recursive: true });
  for (const [path, text] of Object.entries(files)) await writeFile(join(task, path), text);
  await writeFile(configPath, JSON.stringify([{ id: 'fixture', source, autoImport: true }]));
  const [entry] = createHarborImports({ configPath, store, parseManifest: parseBenchmarkManifest });
  const manifest = join(source, 'dataset.toml');
  await writeFile(join(source, 'metric.py'), 'example metric');
  const expectedDigest = exportTaskDigest(files);
  const badDigest = 'sha256:' + '0'.repeat(64);
  const taskRef = (name, digest = expectedDigest) => `[[tasks]]\nname = "${name}"\ndigest = "${digest}"\n`;
  for (const [refs, error] of [
    [taskRef('example/missing'), /Missing exported Harbor Task: example\/missing/],
    [taskRef('other/question'), /Exported Task name differs from Harbor dataset.toml: other\/question/],
    [taskRef('example/question', badDigest), /Harbor digest mismatch for Task example\/question/],
    [taskRef('example/question') + taskRef('other/question'), /Duplicate Task export directory/],
    [taskRef('example/question') + '[[files]]\npath = "../outside"\n', /Invalid file path/],
    [taskRef('example/question') + `[[files]]\npath = "metric.py"\ndigest = "${badDigest}"\n`, /Harbor digest mismatch for dataset file/],
  ]) {
    await writeFile(manifest, '[dataset]\nname = "example/fixture"\n' + refs);
    await assert.rejects(entry.load(new AbortController().signal), failure => error.test(failure.cause?.message));
    assert.deepEqual(await readdir(join(store, 'datasets')), [], 'validation must leave no published snapshot');
  }
});

test('published Hub tasks run in version-1 Jobs with independent official and additional scores', { timeout: 30_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'harbor-job-ST-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, 'tasks');
  for (const id of ['fixture-a', 'fixture-b']) {
    const task = join(source, id);
    await mkdir(task, { recursive: true });
    await writeFile(join(task, 'task.toml'), 'version = "1.0"\n');
    await writeFile(join(task, 'instruction.md'), id);
  }
  const largeTaskAsset = Buffer.concat([Buffer.alloc(8 * 1024 ** 2), randomBytes(768 * 1024)]);
  await writeFile(join(source, 'fixture-b', 'asset.bin'), largeTaskAsset);
  const hubSource = join(directory, 'hub-export');
  await cp(source, hubSource, { recursive: true });
  await cp(join(source, 'fixture-a'), join(hubSource, 'unlisted'), { recursive: true });
  const metric = 'raise RuntimeError("A dataset metric must not run for these per-Case scores")\n';
  await writeFile(join(hubSource, 'metric.py'), metric);
  const manifest = ['[dataset]\nname = "example/fixture"\nversion = "1.0"\n'];
  for (const id of ['fixture-b', 'fixture-a']) {
    const config = id === 'fixture-a' ? 'version = "1.0"\n[task]\nname = "example/fixture-a"\n' : 'version = "1.0"\n';
    await writeFile(join(hubSource, id, 'task.toml'), config);
    const files = { 'instruction.md': id, 'task.toml': config };
    if (id === 'fixture-b') files['asset.bin'] = largeTaskAsset;
    const digest = exportTaskDigest(files);
    manifest.push(`[[tasks]]\nname = "example/${id}"\ndigest = "${digest}"\n`);
  }
  manifest.push(`[[files]]\npath = "metric.py"\ndigest = "sha256:${sha256(metric)}"\n`);
  await writeFile(join(hubSource, 'dataset.toml'), manifest.join('\n'));
  const store = join(directory, 'store');
  const cli = join(directory, 'harbor-fixture');
  const runs = join(directory, 'runs');
  const release = join(directory, 'release');
  const downloads = join(directory, 'downloads');
  const catalogPath = join(directory, 'imports.json');
  await writeFile(catalogPath, JSON.stringify([
    { id: 'fixture', name: 'Harbor fixture', hub: 'example/fixture@v1', autoImport: true },
    { id: 'local-fixture', source: 'tasks', autoImport: true },
    { id: 'on-demand', source: 'tasks', autoImport: false },
  ]));
  await writeFile(cli, `#!/usr/bin/env python3
import hashlib, json, shutil, sys, time, tomllib
from pathlib import Path
if sys.argv[1] == '--version':
    print('0.27.0')
    exit(0)
if sys.argv[1] == 'datasets':
    assert sys.argv[2:5] == ['download', 'example/fixture@v1', '--export']
    target = Path(sys.argv[sys.argv.index('--output-dir') + 1]) / 'fixture'
    shutil.copytree(Path(${JSON.stringify(hubSource)}), target)
    with Path(${JSON.stringify(downloads)}).open('a') as log:
        log.write('fixture\\n')
    exit(0)
assert sys.argv[1] == 'run'
config = json.loads(Path(sys.argv[sys.argv.index('-c') + 1]).read_text())
with Path(${JSON.stringify(runs)}).open('a') as stream:
    stream.write(str(len(config['tasks'])) + '\\n')
ready = Path('ready')
ready.mkdir()
traces = Path('traces')
traces.mkdir()
for index, item in enumerate(config['tasks']):
    task = Path(item['path'])
    request = json.loads((task.parent / 'request.json').read_text())
    task_name = tomllib.loads((task / 'task.toml').read_text()).get('task', {}).get('name', task.name)
    assert not (task / 'metric.py').exists()
    if request['taskId'].endswith('/fixture-b'):
        with (task / 'asset.bin').open('rb') as asset:
            assert hashlib.file_digest(asset, 'sha256').hexdigest() == '${sha256(largeTaskAsset)}'
    if index == 1:
        for attempt in range(400):
            if Path(${JSON.stringify(release)}).exists():
                break
            time.sleep(.02)
        else:
            exit(4)
    agent = request['agent']
    packet = {'runId': request['runId'], 'evidence': {'test-stdout.txt': 'b2s='}, 'result': {
        'id': 'trial-local', 'task_name': task_name, 'finished_at': '2026-01-01T00:00:00Z',
        'agent_execution': {'finished_at': '2026-01-01T00:00:00Z'}, 'agent_info': {'name': agent},
        'config': {'agent': {'name': 'opencode_v2:OpenCodeV2', 'model_name': request['model']}},
        'verifier_result': {'rewards': {'reward': 0 if index else 1}}}}
    temp = ready / 'next'
    temp.write_text(json.dumps(packet))
    run = request['runId']
    trace = hashlib.sha256(run.encode()).hexdigest()[:32]
    (traces / (run + '.json')).write_text(json.dumps({'resourceSpans': [{'scopeSpans': [{'spans': [{'traceId': trace}]}]}]}))
    (traces / (run + '.id')).write_text(trace + '.json')
    temp.replace(ready / (request['runId'] + '.json'))
`, { mode: 0o700 });
  const context = { workspaceId: 'default', projectId: 'default', principalId: 'owner', requestId: 'harbor-system-test' };
  const sqlite = join(directory, 'sqlite.db');
  const migrations = readSchemaPlan(decodeURIComponent(new URL('../../packages/core/foundation/storage/schema/transactional/sqlite/upgrades/', import.meta.url).pathname));
  await migrateSqlite(sqlite, migrations);
  const database = createSqliteRunner(sqlite, migrations);
  const replica = createSqliteRunner(sqlite, migrations);
  t.after(() => Promise.all([database.close(), replica.close()]));
  const imports = { configPath: catalogPath, store, harborCli: cli, parseManifest: parseBenchmarkManifest };
  const importFailures = [];
  const catalog = createHarborImportCatalog(createHarborImportRecords(database), createHarborImports(imports), error => importFailures.push(error));
  const reopened = createHarborImportCatalog(createHarborImportRecords(replica), createHarborImports(imports), error => importFailures.push(error));
  assert.deepEqual(await catalog.list(context), []);
  while ((await Promise.all([catalog.work(context), reopened.work(context)])).some(Boolean)) {}
  const [hubDataset, localDataset] = await catalog.list(context);
  assert.deepEqual([hubDataset.id, localDataset.id], ['fixture', 'local-fixture']);
  assert.deepEqual(hubDataset.cases.map(item => item.externalCaseId), ['example/fixture-b', 'example/fixture-a']);
  assert.deepEqual(localDataset.cases.map(item => item.externalCaseId), ['fixture-a', 'fixture-b']);
  const frozenFiles = join(store, 'datasets', hubDataset.cases[0].evaluationPayload.datasetVersion, '.harbor');
  assert.equal(await readFile(join(frozenFiles, 'dataset.toml'), 'utf8'), manifest.join('\n'));
  assert.equal(await readFile(join(frozenFiles, 'metric.py'), 'utf8'), metric);
  assert.deepEqual(await reopened.list(context), await catalog.list(context));
  assert.deepEqual(importFailures, []);
  assert.equal(await readFile(downloads, 'utf8'), 'fixture\n');
  const conflictingConfig = join(directory, 'conflicting-import.json');
  await writeFile(conflictingConfig, JSON.stringify([{ id: 'fixture', source: 'tasks', autoImport: true }]));
  const conflict = createHarborImportCatalog(createHarborImportRecords(replica), createHarborImports({ ...imports, configPath: conflictingConfig }),
    error => importFailures.push(error));
  await conflict.work(context);
  assert.equal(importFailures.length, 1, 'a published ID rejects a different source');
  assert.deepEqual(await conflict.list(context), []);
  const [existing] = await catalog.list(context);
  const legacyId = 'legacy-fixture';
  const legacyConfig = join(directory, 'legacy-import.json');
  await mkdir(join(store, 'manifests'), { recursive: true });
  await writeFile(join(store, 'manifests', legacyId + '.json'), JSON.stringify({ source: { kind: 'hub', value: 'example/fixture@v1' },
    manifest: { ...existing, id: legacyId } }));
  await writeFile(legacyConfig, JSON.stringify([{ id: legacyId, hub: 'example/fixture@v1', autoImport: true }]));
  const legacy = createHarborImportCatalog(createHarborImportRecords(replica), createHarborImports({ ...imports, configPath: legacyConfig }),
    error => importFailures.push(error));
  assert.equal(await legacy.work(context), true);
  assert.deepEqual(await legacy.list(context), [{ ...existing, id: legacyId }]);
  assert.equal(await readFile(downloads, 'utf8'), 'fixture\n', 'an existing frozen snapshot does not download again');
  assert.equal((await reopened.catalog(context)).find(item => item.id === 'on-demand').state, 'available');
  await Promise.all([catalog.request(context, 'on-demand'), reopened.request(context, 'on-demand')]);
  assert.equal((await reopened.catalog(context)).find(item => item.id === 'on-demand').state, 'importing');
  assert.equal(await reopened.work(context), true);
  assert.deepEqual((await catalog.catalog(context)).find(item => item.id === 'on-demand'), {
    id: 'on-demand', name: 'on-demand', state: 'ready', datasetId: 'on-demand', caseCount: 2,
  });
  const artifacts = createFilesystemArtifactStore(join(directory, 'artifacts'));
  const cappedHarbor = createHarborBenchmark(store, artifacts, 'python3', 8 * 1024 ** 2);
  await assert.rejects(cappedHarbor.bundle(context, [{ ...hubDataset.cases[0].evaluationPayload,
    runId: 'capped-task', agent: 'opencode-v2', model: 'fixture-model' }], { concurrency: 1, timeoutSeconds: 2 }),
  error => {
    assert.equal(error.definition.code, 'HARBOR_TASK_BUNDLE_TOO_LARGE');
    assert.equal(httpStatusForError(error.definition.category), 413);
    assert.match(error.message, /^example\/fixture-b · \d+ B > 8388608 B$/);
    return true;
  });
  const clientId = 'registered-device';
  const token = 'isolated-device-credential-for-the-harbor-test';
  const traces = new Map();
  const judged = new Map();
  const customJudges = [];
  let customResolutions = 0;
  const frozen = new Map();
  let indexed = false;
  const firstRef = { key: 'trace-fixture', version: '2' };
  const secondRef = { key: 'failed-fixture', version: '1' };
  const customRef = { key: 'custom-llm', version: 'v2' };
  const refs = [firstRef, secondRef];
  const registry = {
    list: () => refs.map(ref => ({ ...ref, required: ['trajectory'] })),
    get: ref => refs.some(item => item.key === ref.key && item.version === ref.version) ? {
      ...ref, required: ['trajectory'],
      async evaluate(actor, input, reader) {
        assert.equal(actor.principalId, context.principalId);
        const traceId = input.trajectory.traceId;
        assert.equal(input.output, traceId);
        assert.equal((await reader.read(actor, input.trajectory)).items[0].attributes.finalResult, traceId);
        const key = ref.key + ':' + traceId;
        judged.set(key, (judged.get(key) ?? 0) + 1);
        if (ref.key === secondRef.key) throw new Error('Fixture evaluator failure');
        return { caseId: input.caseId, evaluator: ref, status: 'scored', score: 77, minimum: 0, maximum: 100 };
      },
    } : undefined,
  };
  const records = createBenchmarkRecords(database);
  const benchmark = createNativeBenchmark({ records, artifacts, importedManifests: catalog.list,
    harborExecutionLeaseMs: 1_000,
    signingKey: 'harbor-test-only-signing-key-32-bytes', harbor: createHarborBenchmark(store, artifacts), devices: {
      async listRegistered() { return [{ id: clientId, name: 'Harbor', hostname: null, status: 'online', platforms: [{ id: 'opencode', models: ['fixture-model'] }] }]; },
    }, additionalEvaluation: {
      evaluators: registry,
      custom: {
        async resolve(actor, id, version) {
          customResolutions++;
          assert.equal(actor.principalId, context.principalId);
          assert.equal(id, customRef.key);
          assert.equal(version, customRef.version);
          return { id, version, name: 'Custom judge', systemPrompt: 'Frozen rubric for {{ dataset_input }}', skills: [{ name: 'fixture', rubric: 'Frozen Skill rubric' }] };
        },
        async judge(_actor, prompt) {
          assert.match(prompt, /Frozen rubric for fixture-[ab]/);
          assert.match(prompt, /Frozen Skill rubric/);
          customJudges.push(prompt);
          return '{"score":61,"reason":"Fixture custom score"}';
        },
      },
      async freezeTrace(actor, traceId) {
        if (!indexed || ![...traces.values()].includes(traceId)) return;
        assert(!frozen.has(traceId), 'freeze the same trace once per Case Run');
        async function* bytes() { yield Buffer.from(traceId); }
        const artifact = await artifacts.put(actor, bytes());
        frozen.set(traceId, artifact);
        return { artifact, output: traceId };
      },
      async readTrajectory(_actor, traceId, artifact) {
        assert.deepEqual(artifact, frozen.get(traceId), 'every evaluator consumes the same immutable snapshot');
        const root = { spanId: 'root', name: 'trial', attributes: { finalResult: traceId }, startTimeUnixNano: '1' };
        return { trajectory: { traceId, artifact }, reader: { async read() { return { items: [root] }; } } };
      },
    }, reporter: error => {
      if (error.message !== 'Fixture evaluator failure') t.diagnostic(String(error));
    } });
  const api = createBenchmarkController(benchmark, async () => context, undefined, benchmark);
  const datasetApi = createEvaluationController({
    async list() { return { items: [{ id: 'ordinary-dataset' }] }; },
  }, { authorize: async () => context, maxBodyBytes: 4 * 1024 ** 2, evaluators: registry, benchmark, harborCatalog: catalog });
  const experimentApi = createExperimentController({}, async () => context, {}, benchmark);
  const upload = createArtifactUploadController(artifacts, benchmarkArtifactAdmissions(benchmark.artifactUpload), 4 * 1024 ** 2);
  let dropNextCaseReceipt = false;
  let droppedCaseReceipt = false;
  let httpCompletions = 0;
  let deviceWire;
  const caseFrames = [];
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (['datasets', 'evaluators', 'benchmark/dataset-catalog'].some(route =>
        url.pathname.startsWith('/v1/projects/default/evaluation/' + route))) {
        await datasetApi(req, res, url, context.requestId);
        return;
      }
      if (url.pathname === '/v1/projects/default/observation/otlp/v1/traces') {
        assert.equal(req.headers.authorization, 'Bearer fixture-project-capture-key');
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const trace = JSON.parse(Buffer.concat(chunks).toString()).resourceSpans[0].scopeSpans[0].spans[0].traceId;
        const key = req.headers['idempotency-key'];
        assert(key.startsWith('harbor-trace-br-'));
        assert.equal(traces.get(key) ?? trace, trace);
        traces.set(key, trace);
        res.writeHead(200).end('{}');
        return;
      }
      if (req.method === 'POST' && /\/benchmark\/runs\/[^/]+\/complete$/.test(url.pathname)) httpCompletions++;
      if (await api(req, res, url, context.requestId) || await experimentApi(req, res, url, context.requestId) ||
          await upload(req, res, url, context.requestId)) return;
      res.writeHead(404).end();
    } catch (error) {
      res.writeHead(error.definition ? httpStatusForError(error.definition.category) : 500, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ code: error.definition?.code ?? 'TEST_ERROR' }));
    }
  });
  const realHandler = createBenchmarkDeviceHandler(benchmark, request => ({ ...request, principalId: request.ownerId }));
  const commands = [];
  const socket = createDeviceExecutionSocket(server, { projectId: 'default', scanIntervalMs: 60, heartbeatIntervalMs: 120,
    authorize: createDeviceExecutionAuthorizer({ projectId: 'default', resolve: async (_project, credential) => credential === token
      ? { clientId, principalId: 'owner' } : undefined }), defaultCapability: { type: 'benchmark.execute', version: '1' },
    handlers: [{ ...realHandler,
      async claim(...args) {
        const command = await realHandler.claim(...args);
        if (command) commands.push(command);
        return command;
      },
      async complete(actor, deviceId, frame) {
        const receipt = await realHandler.complete(actor, deviceId, frame);
        if (frame.result.kind === 'harbor-case') {
          caseFrames.push(frame);
          if (dropNextCaseReceipt) {
            dropNextCaseReceipt = false;
            droppedCaseReceipt = true;
            deviceWire.destroy();
          }
        }
        return receipt;
      },
    }], onError: error => t.diagnostic(String(error)),
  });
  server.on('upgrade', (_req, connection) => { deviceWire = connection; });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const config = { clientId, token, projectId: 'default', url: 'http://127.0.0.1:' + server.address().port };
  const state = join(directory, 'client');
  const spool = await openBenchmarkSpool(state, benchmarkSpoolScope(config));
  const commandSpool = await openDeviceCommandSpool(state, 'commands');
  const run = await createHarborJobRunner({ binary: cli, cache: join(directory, 'cache'), captureKey: 'fixture-project-capture-key' }, config);
  const channel = createDeviceCommandWebSocket(deviceCommandSocketUrl(config), token, config.projectId,
    [{ type: 'benchmark.execute', version: '1', inventory: { harborJob: true } }]);
  const handler = createBenchmarkCommandHandler(spool, channel, config, undefined, run);
  const worker = createDeviceCommandWorker(commandSpool, channel, [handler]);
  const stop = new AbortController();
  t.after(async () => {
    stop.abort();
    channel.close();
    await socket.close();
    await new Promise(resolve => server.close(resolve));
  });
  const workerDone = (async () => {
    while (!stop.signal.aborted) await worker.work(stop.signal);
  })().catch(error => { if (!stop.signal.aborted) throw error; });
  workerDone.catch(() => undefined);
  const asset = await benchmark.dataset(context);
  assert.equal(asset.benchmark.supportsAdditionalEvaluators, true);
  const lists = config.url + '/v1/projects/default/evaluation/datasets';
  let cursor;
  for (const id of ['fixture', 'local-fixture', 'on-demand', 'ordinary-dataset']) {
    const page = await (await fetch(lists + '?limit=1' + (cursor ? '&cursor=' + cursor : ''))).json();
    assert.deepEqual(page.items.map(item => item.id), [id]);
    cursor = page.nextCursor;
  }
  const local = await (await fetch(lists + '/local-fixture?revision=1')).json();
  assert.equal(local.id, 'local-fixture');
  const datasetCatalogUrl = config.url + '/v1/projects/default/evaluation/benchmark/dataset-catalog';
  const { items: catalogItems } = await (await fetch(datasetCatalogUrl)).json();
  assert.equal(catalogItems.find(item => item.id === 'on-demand').state, 'ready');
  const catalogAcceptance = await fetch(datasetCatalogUrl + '/on-demand/import', { method: 'POST' });
  assert.equal(catalogAcceptance.status, 202);
  const evaluatorsUrl = config.url + '/v1/projects/default/evaluation/evaluators';
  const { items: standardEvaluators } = await (await fetch(evaluatorsUrl)).json();
  assert(standardEvaluators.every(item => !item.benchmarkDataset));
  const { items: allEvaluators } = await (await fetch(evaluatorsUrl + '?includeBenchmark=1')).json();
  assert(allEvaluators.some(item => item.benchmarkDataset?.id === 'on-demand'));
  const historicalId = 'bexp_' + 'c'.repeat(32);
  const oldTraceId = '1'.repeat(32);
  const historical = { id: historicalId, name: 'Historical Benchmark', state: 'done', runId: 'old-run',
    createdAt: '2026-01-01T00:00:00.000Z', datasetId: hubDataset.id, datasetName: hubDataset.name,
    hub: 'example/fixture@v1', platform: 'opencode', agent: 'build', model: 'fixture-model', timeoutSeconds: 2, concurrency: 1, clientId,
    cases: [{ id: 'legacy-case', input: 'fixture-b', taskId: hubDataset.cases[0].externalCaseId,
      datasetVersion: hubDataset.cases[0].evaluationPayload.datasetVersion, runId: 'old-trial', evaluationId: 'old-score',
      score: 100, verdict: 'pass', traceId: 'jiuwen-' + oldTraceId }] };
  const snapshots = await readLegacyHarborSnapshots(store, 'python3', historical.cases);
  assert.equal(snapshots[0].publicHash, hubDataset.cases[0].evaluationPayload.publicHash);
  const migrated = await migrateLegacyHarborExperiment(context, records, historical, snapshots);
  assert.equal(migrated.missingSnapshots, 0);
  assert.deepEqual(await migrateLegacyHarborExperiment(context, records, historical, snapshots), migrated);
  const historicalReportUrl = config.url + '/v1/projects/default/evaluation/benchmark/experiments/' + historicalId;
  const historicalReport = await (await fetch(historicalReportUrl)).json();
  assert.equal(historicalReport.metrics.averageScore.value, 100);
  assert.equal(historicalReport.cases[0].execution.traceId, oldTraceId);
  assert.equal(historicalReport.cases[0].caseId, historical.cases[0].id);
  await waitFor(async () => (await benchmark.targets(context, asset.id, asset.revision)).items[0].ready, 'Harbor capability was not registered');
  let retriedCase;
  let sourceExperimentId;
  for (const count of [1, 2]) {
    const selection = { clientId, platform: 'opencode', agent: 'opencode', model: 'fixture-model', timeoutSeconds: 2,
      concurrency: 2, caseIds: asset.cases.slice(0, count).map(row => row.id) };
    const prep = await benchmark.prepare(context, { ...selection, requestId: 'prep-' + count, datasetId: asset.id, mode: 'trigger' });
    assert.equal(prep.state, 'ready');
    const draft = { name: 'Harbor ' + count, plan: { ...selection, mode: 'benchmark',
      adapterKey: 'harbor', evaluatorKey: 'harbor', dataset: { id: asset.id, revision: asset.revision, digest: asset.digest },
      ...(count === 1 && { agentOptions: { runtimeKey: 'legacy-options', definitionDigest: 'sha256:' + '0'.repeat(64), values: {} } }),
      additionalEvaluators: [...refs, customRef],
      environment: { taskId: prep.taskId, contextDigest: prep.contextDigest } } };
    const experiment = await benchmark.create(context, draft, 'experiment-' + count);
    assert.equal(experiment.plan.agentOptions, undefined);
    assert.deepEqual(await benchmark.create(context, draft, 'experiment-' + count), experiment);
    if (count === 1) sourceExperimentId = experiment.id;
    dropNextCaseReceipt = count === 2;
    const job = await benchmark.start(context, experiment.id, 'begin');
    const readReport = async () => (await fetch(config.url + '/v1/projects/default/evaluation/benchmark/experiments/' + experiment.id)).json();
    const first = await waitFor(async () => {
      while (await benchmark.work('default')) {}
      const report = await readReport();
      return report.outcomes.pass === 1 && report;
    }, 'The first Trial did not score independently');
    assert.equal(first.progress.pending, count - 1);
    assert.equal(first.status, 'running', 'additional scoring keeps report polling active');
    if (count === 1) {
      assert.equal(await benchmark.workAdditional(context), true);
      assert.equal(judged.size, 0, 'wait for the trace index before invoking evaluators');
      indexed = true;
    }
    const command = commands[count - 1];
    assert.equal(command.type, 'benchmark.execute');
    assert.equal(command.version, '1');
    assert.equal(command.input.kind, 'harbor-job');
    assert.equal(command.input.jobId, job.id);
    assert.equal(command.input.runIds.length, count);
    if (count === 2) {
      const records = createBenchmarkRecords(replica);
      const locator = await records.lookup(context.projectId, 'execution', command.messageId);
      await waitFor(async () => (await records.getCase(locator)).harborJob.progress?.completedTrials === 1,
        'the platform did not record the first Trial progress');
      const replays = caseFrames.filter(frame => frame.messageId === command.messageId);
      assert.equal(replays.length, 2, 'a lost WebSocket receipt replays the Case result');
      assert.deepEqual(replays[0].result, replays[1].result);
      assert.equal(replays[0].attempt, replays[1].attempt);
      assert.notEqual(replays[0].requestId, replays[1].requestId);
      assert.equal(httpCompletions, 0, 'the upgraded client uses WebSocket for Case results');
      const { runId, completion } = replays[0].result;
      const response = await fetch(config.url + '/v1/projects/default/evaluation/benchmark/runs/' + runId + '/complete', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + command.input.callbackToken },
        body: JSON.stringify(completion),
      });
      assert.equal(response.status, 200, 'a legacy HTTP replay shares the WebSocket receipt');
      assert.equal((await response.json()).evaluationRunId, first.cases.find(row => row.execution.runId === runId).evaluation.evaluationId);
      await delay(1_100);
      assert.equal(await benchmark.workHarbor(context), false, 'WebSocket heartbeat keeps the active Job leased');
      const bundle = await fetch(config.url + '/v1/projects/default/evaluation/benchmark/artifacts/' + command.messageId +
        '/content?view=harbor-job-tasks', { headers: { Authorization: 'Bearer ' + command.input.callbackToken } });
      assert.equal(bundle.status, 200, 'the Job bundle remains readable after its first Trial is scored');
      await bundle.arrayBuffer();
      await writeFile(release, 'continue');
    }
    const report = await waitFor(async () => {
      while (await benchmark.work('default')) {}
      while (await benchmark.workAdditional(context)) {}
      const result = await readReport();
      return result.status === 'completed' && result;
    }, 'Harbor report did not complete');
    assert.equal(report.metrics.primary.key, 'reward');
    assert.equal(report.metrics.primary.value, 1 / count);
    assert.equal(report.outcomes.pass, 1);
    assert.equal(report.outcomes.fail, count - 1);
    for (const item of report.cases) assert.equal(item.execution.traceId, traces.get('harbor-trace-' + item.execution.runId));
    const overview = await (await fetch(config.url + '/v1/projects/default/evaluation/experiments/' + experiment.id + '/report')).json();
    const additional = overview.results.filter(item => item.evaluator.key !== 'harbor');
    assert.equal(additional.length, count * 3);
    assert.equal(additional.filter(item => item.status === 'scored' && item.score === 77).length, count);
    assert.equal(additional.filter(item => item.reason === 'BENCHMARK_ADDITIONAL_EVALUATION_FAILED').length, count);
    assert.equal(additional.filter(item => item.evaluator.key === customRef.key && item.score === 61).length, count);
    const scored = report.cases.find(item => item.outcome === 'pass');
    const verifier = scored.evidenceArtifacts.find(item => item.name === 'verifier.zip');
    assert(verifier);
    const evidence = await fetch(config.url + '/v1/projects/default/evaluation/benchmark/evaluations/' +
      scored.evaluation.evaluationId + '/artifacts/' + verifier.artifactId + '/content');
    assert.equal(evidence.status, 200);
    assert.equal(evidence.headers.get('content-type'), 'application/zip');
    if (count === 2) {
      const retry = report.cases.find(item => item.outcome === 'fail');
      retriedCase = { experimentId: experiment.id, caseId: retry.caseId, runId: retry.execution.runId };
    }
  }
  assert(droppedCaseReceipt);
  assert.equal(httpCompletions, 1);
  const retryPath = '/v1/projects/default/evaluation/experiments/' + retriedCase.experimentId + '/cases/' + retriedCase.caseId + '/retry';
  const retry = () => fetch(config.url + retryPath, { method: 'POST', headers: { 'Idempotency-Key': 'repeat-one-case' } });
  const retryAcceptance = await retry();
  assert.equal(retryAcceptance.status, 202);
  const accepted = await retryAcceptance.json();
  assert.deepEqual(await (await retry()).json(), accepted);
  await waitFor(async () => {
    while (await benchmark.work('default')) {}
    while (await benchmark.workAdditional(context)) {}
    const report = await benchmark.report(context, retriedCase.experimentId, {});
    const row = report.cases.find(item => item.caseId === retriedCase.caseId);
    return row.execution.runId !== retriedCase.runId && row.outcome === 'pass' && report.progress.total === 2 && report.status === 'completed';
  }, 'Rerun of one Case did not update the original experiment');
  const copyPrep = await benchmark.prepare(context, { requestId: 'copy-prepare', sourceExperimentId });
  const copy = await benchmark.copy(context, sourceExperimentId,
    { taskId: copyPrep.taskId, contextDigest: copyPrep.contextDigest }, 'copy-with-frozen-evaluators');
  await waitFor(async () => {
    while (await benchmark.work('default')) {}
    while (await benchmark.workAdditional(context)) {}
    const overview = await benchmark.overview(context, copy.id);
    return overview.job.state === 'completed' && overview.results.some(item => item.evaluator.key === customRef.key && item.score === 61);
  }, 'Copy did not reuse the frozen custom evaluator');
  assert.equal(await readFile(runs, 'utf8'), '1\n2\n1\n1\n');
  assert.equal(judged.size, 10);
  assert.equal(customJudges.length, 5);
  assert.equal(customResolutions, 2, 'retries and copies must reuse the evaluator configuration frozen at experiment creation');
  assert([...judged.values()].every(count => count === 1));
  stop.abort();
  await workerDone;
});
