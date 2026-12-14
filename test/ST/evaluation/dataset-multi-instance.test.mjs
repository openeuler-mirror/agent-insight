import { strict as assert } from 'node:assert';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

async function start(t, env) {
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  const process = spawn('node', ['--import', 'tsx', 'apps/server/src/bootstrap/http.ts'], {
    cwd: root, env: { ...env, API_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  process.stdout.on('data', data => { output = (output + data).slice(-5000); });
  process.stderr.on('data', data => { output = (output + data).slice(-5000); });
  const closed = new Promise(resolve => process.once('close', resolve));
  t.after(async () => {
    if (process.exitCode !== null) return;
    process.kill('SIGTERM');
    const cutoff = new AbortController();
    try {
      if (await Promise.race([closed.then(() => false), delay(3000, true, { signal: cutoff.signal })])) {
        process.kill('SIGKILL');
        await closed;
      }
    } finally {
      cutoff.abort();
    }
  });
  for (let attempt = 0; attempt < 40; attempt++) {
    if (process.exitCode !== null) break;
    try {
      if ((await fetch(origin + '/health', { signal: AbortSignal.timeout(1000) })).ok) return { origin, log: () => output };
    } catch {
      // The process can still be binding its socket.
    }
    await delay(100);
  }
  throw new Error('The platform did not become healthy\n' + output);
}

test('dataset versions, retries and scope stay consistent across two platform instances', { timeout: 160_000 }, async t => {
  const engine = process.env.TEST_TRANSACTIONAL ?? 'postgresql';
  assert.ok(['postgresql', 'opengauss', 'mariadb', 'sqlite'].includes(engine));
  if (engine === 'opengauss') assert.ok(process.env.TEST_OPENGAUSS_ARCHIVE, 'Provide the local openGauss Lite package');
  const project = 'datasets-st-' + randomUUID().slice(0, 12);
  const composeEnv = { ...process.env, TEST_TRANSACTION_PORT: '', TEST_ANALYTICAL_PORT: '' };
  function compose(...args) {
    return execFileSync('docker', ['compose', '-p', project, '-f', 'deploy/compose/observation-acceptance.yaml',
      ...['postgresql', 'mariadb'].includes(engine) ? ['--profile', engine] : [], ...args],
      { cwd: root, env: composeEnv, encoding: 'utf-8', timeout: 90_000 });
  }
  t.after(() => compose('down', '-v', '--timeout', '3'));
  const temporary = await mkdtemp(join(tmpdir(), 'agent-insight-datasets-st-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const sqlService = engine === 'sqlite' ? [] : [engine];
  compose('up', '-d', '--wait', '--wait-timeout', '75', ...sqlService, 'clickhouse');
  const database = engine === 'sqlite' ? undefined : compose('port', engine, engine === 'mariadb' ? '3306' : '5432').trim();
  const analytical = compose('port', 'clickhouse', '8123').trim();
  const token = randomUUID();
  const maxDatasetBytes = 5 * 1024 ** 2;
  const env = {
    ...process.env,
    POSTGRESQL_URL: engine === 'postgresql' ? 'postgresql://omm@' + database + '/postgres' : '',
    MARIADB_URL: engine === 'mariadb' ? 'mariadb://obs_test:AcceptanceOnly9-@' + database + '/observation?sslmode=disable' : '',
    OPENGAUSS_URL: engine === 'opengauss' ? 'postgresql://obs_test:AcceptanceOnly9-@' + database + '/observation' : '',
    STORAGE_TRANSACTIONAL_ADAPTER: '',
    SQLITE_PATH: join(temporary, 'platform.sqlite3'),
    CLICKHOUSE_URL: 'http://' + analytical, CLICKHOUSE_DATABASE: 'default', CLICKHOUSE_USER: '', CLICKHOUSE_PASSWORD: '',
    PROJECT_ID: 'default', PLATFORM_BOOTSTRAP_TOKEN: token, API_HOST: '127.0.0.1', PLATFORM_LOG_DIRECTORY: '',
    EVALUATION_BENCHMARK_MOCK: '1',
    EVALUATION_MAX_DATASET_BYTES: String(maxDatasetBytes),
    PLATFORM_ARTIFACT_DIRECTORY: join(temporary, 'artifacts'),
  };
  execFileSync('node', ['--import', 'tsx', 'apps/server/src/bootstrap/migrate-observation.ts'], { cwd: root, env, timeout: 30_000, stdio: 'inherit' });
  const [first, second] = await Promise.all([start(t, env), start(t, env)]);
  const { origin: a } = first;
  const { origin: b } = second;
  const path = '/v1/projects/default/evaluation/datasets';
  async function request(origin, route, { method, key, revision, body, ndjson, authorized = true } = {}) {
    const headers = {};
    if (authorized) headers.Authorization = 'Bearer ' + token;
    if (key) headers['Idempotency-Key'] = key;
    if (revision) headers['If-Match'] = '"' + revision + '"';
    if (body) headers['Content-Type'] = 'application/json';
    if (ndjson) headers['Content-Type'] = 'application/x-ndjson';
    const response = await fetch(origin + route, { method, headers, body: ndjson ?? (body && JSON.stringify(body)), signal: AbortSignal.timeout(8000) });
    const result = response.status === 204 ? undefined : await response.json();
    assert.ok(response.status < 500, [method ?? 'GET', route, JSON.stringify(result), first.log(), second.log()].join('\n'));
    return [response.status, result];
  }

  const [catalogStatus, catalog] = await request(a, '/v1/projects/default/evaluation/evaluators');
  assert.equal(catalogStatus, 200);
  const builtins = JSON.parse(await readFile(join(root, 'extensions/evaluation/evaluators/registry.json'), 'utf8'));
  assert.deepEqual(catalog.items, builtins.map(({ key, version, required }) => ({ key, version, required })));
  const doc = { name: 'Tool cases', cases: [{ id: 'query', input: 'Order status?', expectedOutput: 'Shipped' }] };
  const firstPair = await Promise.all([request(a, path, { method: 'POST', key: 'create', body: doc }),
    request(b, path, { method: 'POST', key: 'create', body: doc })]);
  const [createdStatus, created] = firstPair[0];
  assert.equal(createdStatus, 201, [JSON.stringify(created), first.log(), second.log()].join('\n'));
  assert.deepEqual(firstPair[1], firstPair[0]);
  const route = path + '/' + created.id;
  const [readStatus, read] = await request(b, route);
  assert.equal(readStatus, 200);
  assert.deepEqual(read, created);
  assert.equal(read.cases[0].expectedOutput, 'Shipped');

  const [reusedStatus, reused] = await request(b, path, { method: 'POST', key: 'create', body: { ...doc, name: 'Different' } });
  assert.equal(reusedStatus, 409);
  assert.equal(reused.code, 'DATASET_OPERATION_CONFLICT');
  assert.ok(reused.request_id && reused.error_id);

  const updated = { ...doc, name: 'Updated' };
  const updateOne = { method: 'PATCH', key: 'update-a', revision: '1', body: updated };
  const updateTwo = { method: 'PATCH', key: 'update-b', revision: '1', body: { ...doc, name: 'Other edit' } };
  const changes = await Promise.all([request(a, route, updateOne), request(b, route, updateTwo)]);
  assert.deepEqual(changes.map(([status]) => status).sort(), [200, 409]);
  const success = changes.findIndex(([status]) => status === 200);
  assert.equal(changes[1 - success][1].code, 'DATASET_REVISION_CONFLICT');
  assert.deepEqual(await request(b, route, success ? updateTwo : updateOne), changes[success]);
  assert.equal(changes[success][1].revision, '2');
  assert.deepEqual(await request(a, route + '?revision=1'), [200, created]);
  const oldDatasetId = randomUUID();
  const oldVersionId = randomUUID();
  const legacyRoute = path + '/' + oldDatasetId + '?revision=' + oldVersionId;
  assert.equal((await request(b, legacyRoute))[0], 404);
  const aliasFile = join(temporary, 'history.json');
  await writeFile(aliasFile, JSON.stringify([{ legacyDatasetId: oldDatasetId, legacyVersionId: oldVersionId,
    principalId: 'observation-api', datasetId: created.id, revision: '1', digest: created.digest }]));
  const mappingArgs = ['--import', 'tsx', 'tools/map-dataset-versions.ts', aliasFile];
  const mappingOptions = { cwd: root, env: { ...env, OBS_ARTIFACT_DIRECTORY: undefined }, encoding: 'utf8' };
  assert.match(execFileSync('node', mappingArgs, mappingOptions), /Verified 1 dataset version mappings/);
  assert.equal((await request(b, legacyRoute))[0], 404);
  assert.match(execFileSync('node', [...mappingArgs, '--apply'], mappingOptions), /Applied 1 dataset version mappings/);
  assert.deepEqual(await request(b, legacyRoute), [200, created]);

  const [listStatus, list] = await request(b, path);
  assert.equal(listStatus, 200);
  const ordinary = list.items.filter(item => item.datasetKind !== 'benchmark');
  assert.equal(ordinary.length, 1);
  assert.equal(ordinary[0].revision, '2');
  assert.equal(ordinary[0].caseCount, 1);
  assert.equal(ordinary[0].cases, undefined);
  assert.equal((await request(a, route.replace('/projects/default/', '/projects/foreign/')))[0], 403);
  assert.equal((await request(a, route, { authorized: false }))[0], 401);
  const draftPath = route + '/draft';
  assert.deepEqual(await request(a, draftPath), [200, { draft: null }]);
  const draftTrajectory = 't'.repeat(4 * 1024 ** 2);
  const draftDocument = { ...updated, cases: [...doc.cases, { id: 'work', input: 'Draft case', trajectory: draftTrajectory }] };
  const savedDraft = await request(a, draftPath, { method: 'PUT', revision: '0', key: 'test-draft-1',
    body: { baseRevision: '2', content: draftDocument } });
  assert.equal(savedDraft[0], 200);
  assert.deepEqual(await request(b, draftPath), savedDraft);
  assert.equal(savedDraft[1].draft.content.cases.length, 2);
  assert.equal((await request(b, route))[1].cases.length, 1);
  assert.equal((await request(b, draftPath, { method: 'PUT', revision: '0', key: 'stale-draft',
    body: { baseRevision: '2', content: updated } }))[0], 409);
  const publishedDraft = await request(b, draftPath + '/publish', { method: 'POST', revision: savedDraft[1].draft.revision, key: 'publish-draft' });
  assert.equal(publishedDraft[0], 200);
  assert.equal(publishedDraft[1].revision, '3');
  assert.equal(publishedDraft[1].cases[1].input, 'Draft case');
  assert.equal(publishedDraft[1].cases[1].trajectory, draftTrajectory);
  const [itemsStatus, itemsView] = await request(a, route + '?view=items');
  assert.equal(itemsStatus, 200);
  assert.deepEqual(itemsView.revisions, ['3', '2', '1']);
  assert.equal(itemsView.cases[1].trajectory, draftTrajectory.slice(0, 600) + '…');
  assert.equal((await request(a, route, { method: 'DELETE', revision: '2' }))[0], 409);
  assert.deepEqual(await request(a, draftPath), [200, { draft: null }]);
  assert.deepEqual(await request(a, draftPath + '/publish', { method: 'POST', revision: savedDraft[1].draft.revision, key: 'publish-draft' }), publishedDraft);
  assert.equal((await request(a, draftPath.replace('/projects/default/', '/projects/foreign/')))[0], 403);
  const toDiscard = { method: 'PUT', revision: '0', key: 'draft-discard-check', body: { baseRevision: '3', content: draftDocument } };
  const staged = await request(a, draftPath, toDiscard);
  assert.equal(staged[0], 200);
  assert.deepEqual(await request(b, draftPath, toDiscard), staged);
  assert.equal((await request(b, draftPath, { method: 'DELETE', revision: 'old-revision' }))[0], 409);
  assert.deepEqual(await request(b, draftPath, { method: 'DELETE', revision: staged[1].draft.revision }), [204, undefined]);
  assert.deepEqual(await request(a, draftPath), [200, { draft: null }]);

  assert.equal((await request(a, route, { method: 'DELETE', authorized: false }))[0], 401);
  assert.equal((await request(a, route.replace('/projects/default/', '/projects/foreign/'), { method: 'DELETE' }))[0], 403);
  assert.deepEqual(await request(a, route, { method: 'DELETE' }), [204, undefined]);
  assert.deepEqual(await request(b, route, { method: 'DELETE' }), [204, undefined]);
  assert.equal((await request(b, route))[0], 404);
  assert.deepEqual((await request(b, path))[1].items.filter(item => item.datasetKind !== 'benchmark'), []);
  assert.deepEqual(await request(b, route + '?revision=1'), [200, created]);
  assert.deepEqual(await request(b, path, { method: 'POST', key: 'create', body: doc }), firstPair[0]);
  assert.equal((await request(b, route, { method: 'PATCH', key: 'after-delete', revision: '2', body: updated }))[0], 404);

  const [importTraceStatus, importedTrace] = await request(a, '/v1/projects/default/observation/traces/imports', {
    method: 'POST', body: { format: 'agent-insight.trace-bundle', version: 1, rootExecutionId: 'backflow-root',
      executions: [{ execution: { id: 'backflow-root', query: 'Order status?', timestamp: '2026-11-27T00:00:01Z' },
        session: { interactions: [{ role: 'assistant', name: 'Answer', content: 'Shipped' }] } }],
    },
  });
  assert.equal(importTraceStatus, 201);
  const [previewStatus, preview] = await request(a, path + '/trace-drafts', {
    method: 'POST', body: { traceId: importedTrace.rootExecutionId },
  });
  assert.equal(previewStatus, 200);
  const trajectory = Array.from({ length: 21 }, (_, step) => ({ step, output: 'x'.repeat(110_000) }));
  const fields = [{ key: 'trajectory', label: 'Trace', type: 'json' }];
  const backflow = {
    target: { mode: 'new', name: 'Large Trace', fields },
    fieldMappings: [{ key: 'trajectory', source: 'trace' }],
    cases: [{ source: preview.source, values: { trajectory } }],
  };
  const [backflowStatus, backflowResult] = await request(a, path + '/backflow', { method: 'POST', key: 'large-backflow', body: backflow });
  assert.equal(backflowStatus, 200);
  const largeRoute = path + '/' + backflowResult.datasetId;
  const [largeDatasetStatus, largeDataset] = await request(b, largeRoute);
  assert.equal(largeDatasetStatus, 200);
  assert.ok(Buffer.byteLength(JSON.stringify(largeDataset)) > 4 * 1024 ** 2);
  const [largeEditStatus, largeEdit] = await request(b, largeRoute, {
    method: 'PATCH', key: 'edit-large', revision: backflowResult.revision,
    body: { name: 'Updated large Trace', fields, cases: largeDataset.cases },
  });
  assert.equal(largeEditStatus, 200);
  assert.equal(largeEdit.cases[0].trajectory, JSON.stringify(trajectory));
  const [oversizeStatus, oversizeError] = await request(a, largeRoute, {
    method: 'PATCH', key: 'edit-too-large', revision: '2',
    body: { ...updated, cases: [{ input: ' oversized ', trajectory: 'x'.repeat(maxDatasetBytes) }] },
  });
  assert.equal(oversizeStatus, 413);
  assert.equal(oversizeError.code, 'DATASET_PAYLOAD_TOO_LARGE');

  const ndjson = [
    { type: 'dataset', schemaVersion: 1, name: 'Conversation dataset' },
    { type: 'case', id: 'conversation', turns: [{ input: 'First' }, { input: 'Second', expectedOutput: 'Done' }] },
  ].map(value => JSON.stringify(value)).join('\n');
  const [importStatus, imported] = await request(b, path, { method: 'POST', key: 'jsonl-import', ndjson });
  assert.equal(importStatus, 201);
  assert.equal(imported.cases[0].input, 'First');
  assert.deepEqual(imported.cases[0].values.turns.map(turn => turn.input), ['First', 'Second']);
  assert.equal((await request(a, path, { method: 'POST', key: 'broken-import', ndjson: ndjson.split('\n')[0] + '\n{}' }))[0], 422);

  const [faultStatus, faultCatalog] = await request(a, '/v1/platform/reliability/fault-modes?projectId=default');
  assert.equal(faultStatus, 200);
  const [faultMode] = faultCatalog.items;
  assert.equal(faultMode.id, 'benchmark-mock-delay');
  const reliabilityDraft = delayMs => ({
    datasetKind: 'reliability', name: 'Reliability sample',
    cases: [{ id: 'delayed', input: 'Retrieve order status', values: { fault_injection_type: faultMode.id, delayMs } }],
  });
  const [invalidStatus, invalid] = await request(a, path, { method: 'POST', key: 'fi-invalid', body: reliabilityDraft(1001) });
  assert.equal(invalidStatus, 422);
  assert.equal(invalid.code, 'DATASET_FAULT_PARAMETER_INVALID');
  assert.ok(invalid.request_id && invalid.error_id);
  const reliabilityRequest = { method: 'POST', key: 'create-fi', body: reliabilityDraft(50) };
  const [reliabilityStatus, saved] = await request(a, path, reliabilityRequest);
  assert.equal(reliabilityStatus, 201, JSON.stringify(saved));
  assert.equal(saved.datasetKind, 'reliability');
  assert.deepEqual(await request(b, path, reliabilityRequest), [201, saved]);
  const reliabilityRoute = path + '/' + saved.id;
  assert.deepEqual(await request(b, reliabilityRoute), [200, saved]);
  const [replaceStatus, replaced] = await request(b, reliabilityRoute, {
    method: 'PATCH', key: 'edit-fi', revision: '1', body: reliabilityDraft(75),
  });
  assert.equal(replaceStatus, 200);
  assert.equal(replaced.revision, '2');
  assert.equal(replaced.cases[0].values.delayMs, 75);
  assert.deepEqual(await request(a, reliabilityRoute + '?revision=1'), [200, saved]);
  assert.equal((await request(a, path))[1].items.find(item => item.id === saved.id).datasetKind, 'reliability');
  execFileSync('node', ['--import', 'tsx', 'apps/server/src/bootstrap/migrate-observation.ts'], { cwd: root, env, timeout: 30_000 });
  assert.deepEqual(await request(a, reliabilityRoute), [200, replaced]);
  assert.deepEqual(await request(b, route + '?revision=1'), [200, created]);
});
