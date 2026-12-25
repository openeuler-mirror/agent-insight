import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';

const root = new URL('../../../../', import.meta.url);
const engine = process.env.TEST_TRANSACTIONAL ?? 'postgresql';
const sqlite = engine === 'sqlite';
const base = '/v1/projects/default';
const faults = '/v1/platform/fault-injection';
const experiments = base + '/evaluation/experiments';
const accountOrigin = 'https://device-transport.test';
const nativeModel = 'fixture/fixture-model';
const fault = 'thinking-dead-loop';
const fallbackMs = sqlite ? 500 : 15_000;
const leaseMs = 2500;
const deliveryLimitMs = 8_000;
const ready = { type: 'READY', capabilities: [
  { type: 'evaluation.execute', version: '5' },
  { type: 'fault.execute', version: '1', inventory: { platforms: { opencode: {
    ready: true, agents: [{ id: 'build', label: 'Build' }], models: [{ id: nativeModel, label: 'Fixture model' }],
  } } } },
] };

async function until(operation, predicate, timeoutMs = deliveryLimitMs) {
  const deadline = performance.now() + timeoutMs;
  let value;
  do {
    value = await operation();
    if (predicate(value)) return value;
    await delay(30);
  } while (performance.now() < deadline);
  assert.fail('Expected state did not arrive: ' + JSON.stringify(value)?.slice(0, 1600));
}

async function launch(env, cleanups) {
  const reservation = createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  const child = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/bootstrap/http.ts'], {
    cwd: root, env: { ...env, API_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output = (output + chunk).slice(-5000); });
  const closed = new Promise(resolve => child.once('close', resolve));
  cleanups.push(async () => {
    if (child.exitCode !== null) return;
    child.kill('SIGTERM');
    const timeout = setTimeout(() => child.kill('SIGKILL'), 4000).unref();
    try { await closed; } finally { clearTimeout(timeout); }
  });
  await until(async () => {
    if (child.exitCode !== null) assert.fail('Platform exited: ' + output);
    try { return (await fetch(origin + '/ready', { signal: AbortSignal.timeout(500) })).status; } catch { return 0; }
  }, value => value === 200).catch(error => { throw new Error('Platform did not start: ' + output, { cause: error }); });
  return origin;
}

function connect(cleanups, origin, clientId, credential) {
  const route = base + '/clients/' + clientId + '/commands';
  const socket = new WebSocket(origin.replace(/^http/, 'ws') + route, {
    headers: { Authorization: 'Bearer ' + credential }, handshakeTimeout: 4000,
  });
  const events = [];
  const status = new Promise((resolve, reject) => {
    socket.once('open', () => resolve(101));
    socket.once('unexpected-response', (_request, response) => { response.resume(); resolve(response.statusCode); socket.terminate(); });
    socket.once('error', reject);
  });
  socket.on('message', payload => events.push({ at: performance.now(), frame: JSON.parse(payload.toString()) }));
  cleanups.push(() => socket.terminate());
  function send(frame) {
    assert.equal(socket.readyState, WebSocket.OPEN, 'Expected an open device socket');
    socket.send(JSON.stringify(frame));
  }
  return { socket, events, status, send };
}

const isCommand = (event, type) => event.frame.type === 'COMMAND' && event.frame.command.type === type;

async function waitCommand(connection, type, timeoutMs) {
  return until(() => connection.events.find(event => isCommand(event, type)), Boolean, timeoutMs)
    .catch(error => { throw new Error('Device did not receive ' + type + ' over WebSocket', { cause: error }); });
}

async function receipt(connection, command, type, data) {
  const requestId = randomUUID();
  connection.send({ type, requestId, commandType: command.type, version: command.version,
    messageId: command.messageId, attempt: command.attempt, ...data });
  const { frame } = await until(() => connection.events.find(event => event.frame.requestId === requestId), Boolean);
  assert.equal(frame.type, 'RECEIPT');
  return frame;
}

async function deviceRequest(connection, operation, payload) {
  const requestId = randomUUID();
  connection.send({ type: 'REQUEST', requestId, operation, version: '1', payload });
  const { frame } = await until(() => connection.events.find(event => event.frame.requestId === requestId), Boolean);
  assert.equal(frame.type, 'RECEIPT');
  assert.equal(frame.error, undefined, JSON.stringify(frame));
  return frame.data;
}

function findConfig(connection, configRef) {
  return connection.events.find(({ frame }) => frame.type === 'EVENT' && frame.operation === 'ras.config' &&
    frame.payload.configRef === configRef)?.frame.payload;
}

function syntheticEvaluationTrace(input, clientId, reply) {
  const start = BigInt(Date.now()) * 1_000_000n;
  const attributes = Object.entries({ 'evaluation.run_id': input.runId, 'evaluation.case_id': input.caseId,
    'device.id': clientId, 'gen_ai.request.model': input.model, 'gen_ai.operation.name': 'invoke_agent', input: input.prompt, output: reply })
    .map(([key, value]) => ({ key, value: { stringValue: value } }));
  return { resourceSpans: [{ scopeSpans: [{ spans: [{ traceId: input.traceId, spanId: input.spanId,
    name: 'Synthetic transport response', startTimeUnixNano: String(start), endTimeUnixNano: String(start + 1_000_000n), attributes }] }] }] };
}

test('both device command kinds share one WebSocket across replicas and reject stale and foreign receipts', { timeout: 180_000 }, async t => {
  assert.ok(['postgresql', 'opengauss', 'mariadb', 'sqlite'].includes(engine), 'Unsupported test database: ' + engine);
  if (engine === 'opengauss') assert.ok(process.env.TEST_OPENGAUSS_ARCHIVE, 'Provide the local openGauss Lite package');
  const stack = 'device-transport-st-' + randomUUID().slice(0, 12);
  const directory = await mkdtemp(join(tmpdir(), stack + '-'));
  const artifacts = join(directory, 'artifacts');
  const distribution = join(directory, 'fault-distribution');
  const cleanups = [];
  function compose(...args) {
    return execFileSync('docker', ['compose', '-p', stack, '-f', 'deploy/compose/observation-acceptance.yaml',
      '--profile', engine, ...args], { cwd: root, env: { ...process.env, TEST_TRANSACTION_PORT: '', TEST_ANALYTICAL_PORT: '' },
      encoding: 'utf8', timeout: 75_000 });
  }
  t.after(async () => {
    try {
      for (const cleanup of cleanups.reverse()) await cleanup();
    } finally {
      try { compose('down', '-v', '--timeout', '3'); }
      finally { await rm(directory, { recursive: true, force: true }); }
    }
  });
  await mkdir(join(distribution, 'skills', fault), { recursive: true });
  await writeFile(join(distribution, 'skills', fault, 'SKILL.md'), '# Synthetic transport fixture\n');
  compose('up', '-d', '--wait', '--wait-timeout', '50', ...(sqlite ? [] : [engine]), 'clickhouse');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|TMPDIR|TMP|TEMP|LANG|LC_[A-Z_]+|SYSTEMROOT)$/.test(key)));
  const admin = 'transport-owner';
  const other = 'other-transport-owner';
  const password = randomUUID();
  if (sqlite) {
    env.SQLITE_PATH = join(directory, 'platform.sqlite3');
  } else {
    const address = compose('port', engine, engine === 'mariadb' ? '3306' : '5432').trim();
    if (engine === 'mariadb') env.MARIADB_URL = 'mariadb://obs_test:AcceptanceOnly9-@' + address + '/observation?sslmode=disable';
    if (engine === 'opengauss') env.OPENGAUSS_URL = 'postgresql://obs_test:AcceptanceOnly9-@' + address + '/observation';
    if (engine === 'postgresql') env.POSTGRESQL_URL = 'postgresql://omm@' + address + '/postgres';
  }
  Object.assign(env, {
    EVALUATION_HARBOR_PYTHON: process.env.EVALUATION_HARBOR_PYTHON,
    EVALUATION_HARBOR_VERIFIER_IMAGE: process.env.EVALUATION_HARBOR_VERIFIER_IMAGE,
    HOME: process.env.HOME, DOCKER_HOST: process.env.DOCKER_HOST, DOCKER_CONTEXT: process.env.DOCKER_CONTEXT,
    CLICKHOUSE_URL: 'http://' + compose('port', 'clickhouse', '8123').trim(), PLATFORM_ARTIFACT_DIRECTORY: artifacts,
    PLATFORM_BOOTSTRAP_TOKEN: randomUUID(), API_HOST: '127.0.0.1', WORKER_FALLBACK_MS: String(fallbackMs),
    PLATFORM_LOCAL_ACCOUNT: '1', PLATFORM_LOCAL_ACCOUNT_ADMIN: admin, PLATFORM_LOCAL_ACCOUNT_PASSWORD: password,
    PLATFORM_PUBLIC_URL: accountOrigin, PLATFORM_FAULT_LEASE_MS: String(leaseMs), PLATFORM_FAULT_DISTRIBUTION_DIRECTORY: distribution });
  execFileSync(process.execPath, ['--import', 'tsx', 'apps/server/src/bootstrap/migrate-observation.ts'], { cwd: root, env, timeout: 25_000 });
  const replicaStartedAt = performance.now();
  const [a, b] = await Promise.all([launch(env, cleanups), launch(env, cleanups)]);
  assert.notEqual(a, b);

  async function api(origin, route, { method = 'GET', body, cookie, status = 200, key } = {}) {
    const response = await fetch(origin + route, { method, signal: AbortSignal.timeout(5000),
      headers: { Origin: accountOrigin, ...(cookie && { Cookie: cookie }), ...(key && { 'Idempotency-Key': key }),
        ...(body !== undefined && { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const value = response.status === 204 ? undefined : await response.json();
    assert.equal(response.status, status, method + ' ' + route + ': ' + (value?.code ?? 'unexpected HTTP response'));
    return { value, cookies: response.headers.getSetCookie() };
  }

  function cookie(response, name) {
    const value = response.cookies.find(header => header.startsWith(name + '='));
    assert.ok(value, 'Missing ' + name);
    return value.split(';')[0];
  }

  const logIn = (origin, username, password) => api(origin, '/v1/auth/apikey', { method: 'POST', body: { username, password } });
  const ownerCookie = cookie(await logIn(a, admin, password), 'ai_account_session');
  const createdAccount = await api(b, '/v1/access/admin/accounts', { method: 'POST', cookie: ownerCookie, status: 201, body: { username: other } });
  const pending = cookie(await logIn(a, other, createdAccount.value.initialPassword), 'ai_password_setup');
  const otherCookie = cookie(await api(b, '/v1/auth/password', { method: 'POST', cookie: pending, status: 204,
    body: { newPassword: randomUUID() } }), 'ai_account_session');

  async function register(accountCookie, username) {
    const { value: installation } = await api(a, '/v1/platform/reliability/install-tokens', { method: 'POST', cookie: accountCookie,
      status: 201, body: { platform: 'linux' } });
    const { value } = await api(b, base + '/platform/reliability/clients/register', { method: 'POST', status: 201,
      body: { installToken: installation.installToken, client: { name: username }, capabilities: { platforms: [{ id: 'opencode', models: [nativeModel] }] } } });
    assert.equal(value.user, 'account:' + username);
    assert.ok(value.clientId && value.deviceCredential);
    return value;
  }

  const [device, foreign] = await Promise.all([register(ownerCookie, admin), register(otherCookie, other)]);
  const headers = { Authorization: 'Bearer ' + device.deviceCredential };
  const removedRoutes = [
    [base + '/clients/' + device.clientId + '/commands', 'GET'],
    [base + '/evaluation/benchmark/devices/' + device.clientId + '/commands', 'GET'],
    [faults + '/worker/claim', 'POST'],
    [base + '/clients/' + device.clientId + '/commands/example/ack', 'PUT'],
    [base + '/clients/' + device.clientId + '/inbox', 'POST'],
    [base + '/platform/reliability/clients/capabilities', 'PUT'],
    [base + '/platform/reliability/clients/control-auth', 'POST'],
    [base + '/platform/reliability/clients/control-presence', 'POST'],
    [faults + '/worker/heartbeat', 'POST'],
    [faults + '/worker/commands', 'GET'],
    [faults + '/runs/example/collect-result', 'POST'],
  ];
  for (const [path, method] of removedRoutes) {
    const response = await fetch(b + path, { method, headers, signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, 404, method + ' ' + path);
  }
  assert.equal(await connect(cleanups, b, device.clientId, foreign.deviceCredential).status, 403);
  const initial = connect(cleanups, b, device.clientId, device.deviceCredential);
  const outsider = connect(cleanups, b, foreign.clientId, foreign.deviceCredential);
  assert.deepEqual(await Promise.all([initial.status, outsider.status]), [101, 101]);
  initial.send(ready);
  outsider.send(ready);
  await deviceRequest(initial, 'device.heartbeat', { includePending: true });
  await deviceRequest(outsider, 'device.heartbeat', { includePending: true });
  await deviceRequest(initial, 'device.capabilities', {
    revision: randomUUID(), platforms: [{ id: 'opencode', models: [nativeModel] }],
  });
  const configPath = '/v1/platform/reliability/clients/' + device.clientId + '/config?platform=opencode';
  const { value: previous } = await api(a, configPath, { cookie: ownerCookie });
  const { value: config } = await api(a, configPath, { method: 'PUT', cookie: ownerCookie, body: {
    expectedRevision: previous.revision, sync: true, overrideDiff: { 'detectors.llm_thinking_loop.loop_repeat_threshold': 3 },
  } });
  const originalConfig = await until(() => findConfig(initial, config.configRef), Boolean);
  assert.equal(originalConfig.clientId, device.clientId);
  assert.equal(originalConfig.config.detectors.llm_thinking_loop.loop_repeat_threshold, 3);
  assert.equal(findConfig(outsider, config.configRef), undefined);
  const eventInput = { events: [{ taskId: 'ras-transport-' + randomUUID(), deliveryId: randomUUID(), type: 'anomaly_detected',
    framework: 'opencode', anomalyKind: 'thinking-dead-loop', payload: { client_id: foreign.clientId } }] };
  const savedEvent = await deviceRequest(initial, 'ras.events', eventInput);
  assert.equal(savedEvent.written, 1);

  for (const [accountCookie, expectedDevice] of [[ownerCookie, device], [otherCookie, foreign]]) {
    const health = await until(async () => {
      const { value } = await api(a, faults + '/health', { cookie: accountCookie });
      return value;
    }, value => value.needsWorker === false);
    assert.deepEqual(health.workers.map(worker => worker.workerId), [expectedDevice.clientId]);
  }

  const output = 'Synthetic ordinary command result';
  const prompt = 'Ordinary experiment transport fixture';
  const { value: dataset } = await api(a, base + '/evaluation/datasets', { method: 'POST', key: randomUUID(), cookie: ownerCookie,
    status: 201, body: { name: 'Command transport', cases: [{ id: 'sample', input: prompt, expectedOutput: output }] } });
  const { value: { agents } } = await api(a, base + '/evaluation/execution-targets?view=agents', { cookie: ownerCookie });
  const target = agents.flatMap(agent => agent.targets).find(item => item.clientId === device.clientId);
  assert.ok(target);
  assert.ok(!agents.flatMap(agent => agent.targets).some(item => item.clientId === foreign.clientId));
  const { value: experiment } = await api(a, experiments, { method: 'POST', key: randomUUID(), cookie: ownerCookie, status: 201,
    body: { name: 'Ordinary command transport', plan: { mode: 'device_execute_then_score', executionTarget: target.targetKey,
      deviceSelection: { clientId: device.clientId, agent: target.agent, platform: target.platform, model: nativeModel },
      dataset: { id: dataset.id, revision: dataset.revision, digest: dataset.digest },
      evaluators: [{ key: 'preset-text-exact-match', version: '1.0.0' }] } } });
  const evaluationQueuedAt = performance.now();
  const { value: run } = await api(a, experiments + '/' + experiment.id + '/runs', { method: 'POST', key: randomUUID(), cookie: ownerCookie, status: 202 });
  const evaluationPush = await waitCommand(initial, 'evaluation.execute');
  const evaluation = evaluationPush.frame.command;
  if (!sqlite) assert.ok(evaluationPush.at - replicaStartedAt < fallbackMs, 'Ordinary command should arrive before the first fallback scan');
  assert.equal(evaluation.version, '5');
  assert.equal(evaluation.input.executionMode, 'harbor');
  assert.equal(evaluation.attempt, 1);
  assert.equal(evaluation.input.runId, run.id);
  assert.equal(evaluation.input.prompt, prompt);
  assert.equal(evaluation.input.model, nativeModel);
  const evaluationAck = await receipt(initial, evaluation, 'ACK', { receivedDigest: evaluation.payload.digest });
  assert.equal(evaluationAck.state, 'received', JSON.stringify(evaluationAck));
  const evaluationResult = {
    result: { messageId: evaluation.messageId, attempt: evaluation.attempt, outcome: 'processed',
      sourceTrial: { answerSha256: createHash('sha256').update(output).digest('hex'),
        manifest: [{ source: '/tmp/answer.txt', destination: 'artifacts/tmp/answer.txt', status: 'ok', type: 'file' }],
        result: { id: randomUUID(), task_name: 'task', task_id: { path: 'task' }, task_checksum: 'a'.repeat(64),
          trial_name: 'source', trial_uri: 'file:///source', agent_info: { name: 'fixture', version: '1' },
          agent_execution: {}, config: { task: { path: 'task' }, trial_name: 'source',
          environment: { import_path: 'insight_native:NativeEnvironment' }, verifier: { disable: true },
          agent: { import_path: 'opencode_v2:OpenCodeMounted', model_name: nativeModel, kwargs: { native_agent: 'build' } },
        } } },
      trace: syntheticEvaluationTrace(evaluation.input, device.clientId, output) },
  };
  const evaluationReceipt = await receipt(initial, evaluation, 'RESULT', evaluationResult);
  assert.equal(evaluationReceipt.state, 'processed', JSON.stringify(evaluationReceipt));
  assert.equal((await receipt(initial, evaluation, 'RESULT', evaluationResult)).state, 'processed');
  initial.send(ready);

  const faultPrompt = 'Fault command transport fixture';
  const faultQueuedAt = performance.now();
  const { value: { task } } = await api(a, faults + '/tasks', { method: 'POST', cookie: ownerCookie, body: {
    name: 'Fault command transport', platform: 'opencode', model: nativeModel, agent: 'build', prompt: faultPrompt,
    timeout_seconds: 30, items: [{ fault, submode: '2' }],
  } });
  const faultPush = await waitCommand(initial, 'fault.execute');
  const first = faultPush.frame.command;
  if (!sqlite) assert.ok(faultPush.at - replicaStartedAt < fallbackMs, 'Fault command should arrive before the first fallback scan');
  assert.equal(first.attempt, 1);
  assert.equal(first.version, '1');
  const { value: beforeReconnect } = await api(a, faults + '/task/' + task.id, { cookie: ownerCookie });
  assert.deepEqual(beforeReconnect.task.runs.map(run => run.run_id), [first.messageId]);
  assert.equal(first.correlationId, task.id);
  assert.match(first.payload.digest, /^sha256:[a-f0-9]{64}$/);
  assert.deepEqual(first.input, { runId: first.messageId, taskKey: task.id, platform: 'opencode', model: nativeModel,
    agent: 'build', prompt: faultPrompt, fault, submode: '2', workspaceLogical: 'default', timeoutSeconds: 30 });
  assert.deepEqual(initial.events.filter(event => event.frame.type === 'COMMAND').map(event => event.frame.command.type),
    ['evaluation.execute', 'fault.execute']);

  const disconnected = once(initial.socket, 'close');
  initial.socket.terminate();
  await disconnected;
  const recovery = connect(cleanups, a, device.clientId, device.deviceCredential);
  assert.equal(await recovery.status, 101);
  const recoveredAt = performance.now();
  assert.ok(recoveredAt - faultPush.at < leaseMs, 'The same device must reconnect before its unacknowledged lease expires');
  recovery.send(ready);
  await deviceRequest(recovery, 'device.heartbeat', { includePending: true });
  const resentConfig = await until(() => findConfig(recovery, config.configRef), Boolean);
  assert.deepEqual(resentConfig, originalConfig);
  const { platform, configRef, configVersion, checksum } = resentConfig;
  const written = await deviceRequest(recovery, 'ras.config.ack', { platform, configRef, configVersion, checksum, status: 'written' });
  assert.equal(written.deliveryStatus, 'written');
  const loaded = await deviceRequest(recovery, 'ras.config.ack', { platform, configRef, configVersion, checksum, status: 'loaded' });
  assert.equal(loaded.deliveryStatus, 'ras_loaded');
  assert.equal((await api(b, configPath, { cookie: ownerCookie })).value.delivery.status, 'ras_loaded');
  const duplicateEvent = await deviceRequest(recovery, 'ras.events', eventInput);
  assert.deepEqual(duplicateEvent, { written: 0, ids: savedEvent.ids });
  const eventPath = base + '/observation/ingest/ras-events?taskId=' + eventInput.events[0].taskId;
  const { value: stored } = await api(b, eventPath, { cookie: ownerCookie });
  assert.equal(stored.events.length, 1);
  assert.equal(stored.events[0].id, savedEvent.ids[0]);
  assert.equal(JSON.parse(stored.events[0].payloadJson).client_id, device.clientId);
  assert.deepEqual((await api(a, eventPath, { cookie: otherCookie })).value.events, []);
  const recoveryPush = await waitCommand(recovery, 'fault.execute', leaseMs + fallbackMs + deliveryLimitMs);
  const replay = recoveryPush.frame.command;
  assert.deepEqual(replay, { ...first, attempt: 2 });
  assert.ok(recoveryPush.at - recoveredAt < leaseMs + fallbackMs + deliveryLimitMs);

  const oldAck = await receipt(recovery, first, 'ACK', { receivedDigest: first.payload.digest });
  assert.equal(oldAck.error?.status, 409, JSON.stringify(oldAck));
  assert.equal(oldAck.error?.code, 'FAULT_LEASE_INVALID');
  const wrongOwner = await receipt(outsider, replay, 'ACK', { receivedDigest: replay.payload.digest });
  assert.deepEqual(wrongOwner.error, { status: 404, code: 'FAULT_NOT_FOUND' });

  const fixtureResult = { sessionTaskId: 'synthetic-fault-transport-session', faultActivated: true, sessionAligned: true,
    interactions: [{ role: 'assistant', content: 'Synthetic fault command result' }], markers: [{ name: 'synthetic-result', time: Date.now() }] };
  const unacknowledged = await receipt(recovery, replay, 'RESULT', { result: fixtureResult });
  assert.deepEqual(unacknowledged.error, { status: 409, code: 'FAULT_LEASE_INVALID' });
  const sameDigest = { receivedDigest: replay.payload.digest };
  const accepted = await receipt(recovery, replay, 'ACK', sameDigest);
  const repeatedAck = await receipt(recovery, replay, 'ACK', sameDigest);
  for (const ack of [accepted, repeatedAck]) assert.equal(ack.state, 'received', JSON.stringify(ack));

  const oldResult = await receipt(recovery, first, 'RESULT', { result: fixtureResult });
  assert.deepEqual(oldResult.error, { status: 409, code: 'FAULT_LEASE_INVALID' });
  const completed = await receipt(recovery, replay, 'RESULT', { result: fixtureResult });
  assert.equal(completed.state, 'processed', JSON.stringify(completed));
  const duplicate = await receipt(recovery, replay, 'RESULT', { result: fixtureResult });
  assert.equal(duplicate.state, 'processed', JSON.stringify(duplicate));

  const { value: readBack } = await api(b, faults + '/runs/' + replay.messageId + '/trace', { cookie: ownerCookie });
  assert.equal(readBack.taskId, fixtureResult.sessionTaskId);
  assert.deepEqual(readBack.interactions, fixtureResult.interactions);
  const { value: taskReadBack } = await api(b, faults + '/task/' + task.id, { cookie: ownerCookie });
  assert.equal(taskReadBack.task.status, 'completed');
  await api(b, faults + '/task/' + task.id, { cookie: otherCookie, status: 404 });
  const report = await until(async () => (await api(b, experiments + '/' + experiment.id + '/report', { cookie: ownerCookie })).value,
    value => ['completed', 'failed'].includes(value.experiment.state));
  assert.equal(report.experiment.state, 'completed', JSON.stringify(report));
  assert.equal(report.results.length, 1);
  assert.equal(report.results[0].traceId, evaluation.input.traceId);
  assert.equal(report.results[0].score, report.results[0].maximum);
  assert.equal(outsider.events.filter(event => event.frame.type === 'COMMAND').length, 0);
  assert.equal(recovery.events.filter(event => event.frame.type === 'COMMAND').length, 1);
  await exerciseTerminalFiles(t, { directory, device: await register(ownerCookie, admin), api, origin: a, cookie: ownerCookie });
  t.diagnostic(JSON.stringify({ replicas: { creation: 'A', originalSocket: 'B', recoverySocket: 'A', reportReadBack: 'B' },
    fallbackMs, leaseMs, evaluationPushMs: Math.round(evaluationPush.at - evaluationQueuedAt), faultPushMs: Math.round(faultPush.at - faultQueuedAt),
    reconnectMs: Math.round(recoveredAt - faultPush.at), replayMs: Math.round(recoveryPush.at - recoveredAt), oldAttempt: first.attempt, newAttempt: replay.attempt,
    faultRunId: replay.messageId, staleAck: oldAck.error.code, wrongOwnerAck: wrongOwner.error.code, executionEvidence: 'synthetic' }));
});

/** Measure the file handoff separately from inference, against the real device transport. */
async function exerciseTerminalFiles(t, { directory, device, api, origin, cookie }) {
  const { register } = await import('tsx/esm/api');
  const unregister = register();
  const { startDeviceControl } = await import('../../../../apps/client/src/bootstrap/device-control.ts');
  const { createDeviceCommandWebSocket, deviceCommandSocketUrl } = await import('../../../../apps/client/src/communication/evaluation-websocket.ts');
  const { terminalSnapshot, enqueueTerminal, rasScope } = await import('../../../../apps/client/src/communication/terminal-ras.ts');
  const { openDeviceSpool, watchDeviceFiles } = await import('../../../../apps/client/src/communication/device-spool.ts');
  const { createThinkingLoopDetector } = await import('../../../../apps/client/src/capabilities/ras/opencode-thinking-loop.mjs');
  const { stat, readdir } = await import('node:fs/promises');
  const { clientId, deviceCredential: token } = device;
  const dir = join(directory, 'terminal-' + 'x'.repeat(105));
  const startId = randomUUID(), path = join(dir, 'ready-' + startId + '.json');
  await mkdir(dir, { mode: 0o700 });
  await writeFile(join(dir, 'service.json'), JSON.stringify({ stateDirectory: dir, startId }), { mode: 0o600 });
  const url = deviceCommandSocketUrl({ url: origin, clientId, token, projectId: 'default' });
  const channel = createDeviceCommandWebSocket(url, token, 'default', ready.capabilities);
  const sent = new Map(), accepted = new Map(), received = new Map(), loaded = new Map();
  let replayRecord, firstReceipt;
  const sockets = new Set(), errors = [], abort = new AbortController();
  const times = { file: [], detect: [], loaded: [], send: [], confirmed: [] };
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (data, ...args) {
    if (this.url === url.href) sockets.add(this);
    return send.call(this, data, ...args);
  };
  const request = channel.request.bind(channel);
  channel.request = async (operation, payload, signal) => {
    const id = payload.events?.[0].deliveryId;
    if (id) sent.set(id, Date.now());
    const response = await request(operation, payload, signal);
    if (id && response.ids?.length === 1) {
      accepted.set(id, Date.now());
      replayRecord = { command: { messageId: randomUUID() }, clientId, operation, payload };
      firstReceipt = response.ids[0];
    }
    if (operation === 'ras.config.ack' && payload.status === 'loaded' && response.deliveryStatus === 'ras_loaded') {
      loaded.set(payload.configRef, Date.now());
    }
    return response;
  };
  channel.subscribe(event => {
    if (event.operation === 'ras.config') received.set(event.payload.configRef, Date.now());
  });
  try {
    await startDeviceControl({ channel, clientId, stateDirectory: dir, readiness: { path, startId },
      signal: abort.signal, platforms: [{ id: 'opencode', models: [nativeModel] }], onError: error => errors.push(error.message) });
    void channel.receive().catch(() => {});
    await until(() => stat(path).catch(() => undefined), Boolean);
    const configPath = '/v1/platform/reliability/clients/' + clientId + '/config?platform=opencode';
    let { value: previous } = await api(origin, configPath, { cookie });
    const sensed = new Map();
    watchDeviceFiles(dir, name => name.startsWith('ready-'), () => {
      void terminalSnapshot(dir).then(snapshot => {
        const key = snapshot?.receipt.configRef;
        if (key && !sensed.has(key)) sensed.set(key, { snapshot, at: Date.now() });
      }).catch(() => {});
    }, abort.signal);
    for (let i = 0; i < 20; i++) {
      const threshold = 3 + i % 2;
      const { value } = await api(origin, configPath, { method: 'PUT', cookie, body: {
        expectedRevision: previous.revision, sync: true, overrideDiff: { 'detectors.llm_thinking_loop.loop_repeat_threshold': threshold },
      } });
      previous = value;
      const key = value.configRef;
      const { snapshot, at } = await until(() => sensed.get(key), Boolean);
      const written = Math.round((await stat(path)).mtimeMs);
      assert.equal(snapshot.config.detectors.llm_thinking_loop.loop_repeat_threshold, threshold);
      times.file.push(Math.max(0, written - received.get(key)));
      times.detect.push(Math.max(0, at - written));
      createThinkingLoopDetector(snapshot.config);
      const initialized = Date.now();
      await enqueueTerminal(dir, snapshot.receipt);
      times.loaded.push((await until(() => loaded.get(key), Boolean)) - initialized);
    }
    // Each independent plugin process owns its UUIDs. Only the device consumes.
    const producer = `
      import { createRequire } from 'node:module';
      const require = createRequire(import.meta.url);
      const { terminalSnapshot, enqueueTerminal } = require('./apps/client/src/communication/terminal-ras.ts');
      const { terminalEvent } = require('./apps/client/src/bootstrap/terminal-ras.ts');
      import { setTimeout as delay } from 'node:timers/promises';
      const dir = process.argv[1];
      const { receipt } = await terminalSnapshot(dir);
      for (let i = 0; i < 25; i++) {
        const event = terminalEvent({ session: 'ses_' + process.pid, message: 'm', part: 'p', channel: 'llm_output',
          level: 'L1', start: 0, end: 500, fault: 'text_repetition', count: 5, period: 12, threshold: 4,
          mode: 'suffix_cycle' }, 'anomaly', receipt.configVersion);
        await enqueueTerminal(dir, receipt, event);
        console.log(event.deliveryId, Date.now());
        await delay(40);
      }`;
    const produced = await Promise.all(Array.from({ length: 4 }, async () => {
      const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', producer, dir], { cwd: root });
      let out = '', err = '';
      child.stdout.on('data', bytes => { out += bytes; });
      child.stderr.on('data', bytes => { err += bytes; });
      const [code] = await once(child, 'close');
      assert.equal(code, 0, err);
      return out.trim().split('\n');
    }));
    await until(() => accepted.size, count => count === 100, 15000);
    for (const line of produced.flat()) {
      const [id, at] = line.split(' ');
      times.send.push(Math.max(0, sent.get(id) - Number(at)));
      times.confirmed.push(accepted.get(id) - Number(at));
    }
    assert.equal(sockets.size, 1);
    assert.deepEqual(errors, []);
    await until(() => readdir(join(dir, rasScope(clientId))), files => files.length === 0);
    const metrics = {};
    for (const [name, values] of Object.entries(times)) {
      values.sort((a, b) => a - b);
      assert.ok(values.every(Number.isFinite));
      metrics[name] = { n: values.length, mean: values.reduce((a, b) => a + b) / values.length,
        p95: values[Math.ceil(values.length * .95) - 1], max: values.at(-1) };
    }
    t.diagnostic(JSON.stringify({ terminalMs: metrics, sockets: sockets.size }));
    // A crash after the server commits but before the consumer unlinks must be idempotent.
    abort.abort();
    channel.close();
    const queue = await openDeviceSpool(dir, rasScope(clientId));
    await queue.save(replayRecord);
    const restarted = createDeviceCommandWebSocket(url, token, 'default', ready.capabilities);
    const resend = restarted.request.bind(restarted);
    const receipts = [];
    restarted.request = async (...args) => {
      const reply = await resend(...args);
      if (args[0] === 'ras.events') receipts.push(...reply.ids);
      return reply;
    };
    const retry = new AbortController();
    try {
      await startDeviceControl({ channel: restarted, clientId, stateDirectory: dir, signal: retry.signal });
      void restarted.receive().catch(() => {});
      await until(() => queue.pending(), records => !records.length);
      assert.deepEqual(receipts, [firstReceipt]);
    } finally {
      retry.abort();
      restarted.close();
    }
  } finally {
    abort.abort();
    channel.close();
    WebSocket.prototype.send = send;
    unregister();
  }
}
