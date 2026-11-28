import { strict as assert } from 'node:assert';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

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
    cwd: root, env: { ...env, OBS_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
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
  const engine = process.env.OBS_TEST_TRANSACTIONAL ?? 'postgresql';
  assert.ok(['postgresql', 'opengauss'].includes(engine));
  if (engine === 'opengauss') assert.ok(process.env.OBS_TEST_OPENGAUSS_ARCHIVE, 'Provide the local openGauss Lite package');
  const project = 'datasets-st-' + randomUUID().slice(0, 12);
  const composeEnv = { ...process.env, OBS_TEST_TRANSACTION_PORT: '', OBS_TEST_ANALYTICAL_PORT: '' };
  function compose(...args) {
    return execFileSync('docker', ['compose', '-p', project, '-f', 'deploy/compose/observation-acceptance.yaml',
      ...engine === 'postgresql' ? ['--profile', 'postgresql'] : [], ...args],
      { cwd: root, env: composeEnv, encoding: 'utf-8', timeout: 90_000 });
  }
  t.after(() => compose('down', '-v', '--timeout', '3'));
  compose('up', '-d', '--wait', '--wait-timeout', '75', engine, 'clickhouse');
  const database = compose('port', engine, '5432').trim();
  const analytical = compose('port', 'clickhouse', '8123').trim();
  const token = randomUUID();
  const env = {
    ...process.env,
    OBS_DATABASE_URL: engine === 'postgresql' ? 'postgresql://omm@' + database + '/postgres' : 'postgresql://obs_test:AcceptanceOnly9-@' + database + '/observation',
    OBS_CLICKHOUSE_URL: 'http://' + analytical, OBS_CLICKHOUSE_DATABASE: 'default', OBS_CLICKHOUSE_USER: '', OBS_CLICKHOUSE_PASSWORD: '',
    OBS_PROJECT_ID: 'datasets', OBS_TOKEN: token, OBS_HOST: '127.0.0.1', OBS_LOG_DIRECTORY: '',
    OBS_ARTIFACT_DIRECTORY: await mkdtemp(join(tmpdir(), 'agent-insight-datasets-st-')),
  };
  execFileSync('node', ['--import', 'tsx', 'apps/server/src/bootstrap/migrate-observation.ts'], { cwd: root, env, timeout: 30_000 });
  const [first, second] = await Promise.all([start(t, env), start(t, env)]);
  const { origin: a } = first;
  const { origin: b } = second;
  const path = '/v1/projects/datasets/evaluation/datasets';
  async function request(origin, route, { method, key, revision, body, authorized = true } = {}) {
    const headers = {};
    if (authorized) headers.Authorization = 'Bearer ' + token;
    if (key) headers['Idempotency-Key'] = key;
    if (revision) headers['If-Match'] = '"' + revision + '"';
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(origin + route, { method, headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(8000) });
    return [response.status, await response.json()];
  }

  const [catalogStatus, catalog] = await request(a, '/v1/projects/datasets/evaluation/evaluators');
  assert.equal(catalogStatus, 200);
  assert.deepEqual(catalog.items.map(item => item.key), [
    'preset-text-rouge', 'preset-text-exact-match', 'preset-text-entity-f1',
  ]);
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

  const [listStatus, list] = await request(b, path);
  assert.equal(listStatus, 200);
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].revision, '2');
  assert.equal(list.items[0].caseCount, 1);
  assert.equal(list.items[0].cases, undefined);
  assert.equal((await request(a, route.replace('/datasets/evaluation', '/foreign/evaluation')))[0], 403);
  assert.equal((await request(a, route, { authorized: false }))[0], 401);
});
