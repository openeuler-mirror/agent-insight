import { strict as assert } from 'node:assert';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { createDeviceCommandWebSocket, deviceCommandSocketUrl } from '../../../../apps/client/src/communication/evaluation-websocket.ts';

const root = new URL('../../../../', import.meta.url);
const sqlite = process.env.OBS_TEST_TRANSACTIONAL === 'sqlite';

async function launch(env, cleanups) {
  const socket = createServer();
  await new Promise((resolve, reject) => {
    socket.on('error', reject);
    socket.listen(0, '127.0.0.1', resolve);
  });
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  const child = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/bootstrap/http.ts'], {
    cwd: root, env: { ...env, OBS_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', bytes => { output = (output + bytes).slice(-5000); });
  }
  const closed = new Promise(resolve => child.once('close', resolve));
  cleanups.push(async () => {
    if (child.exitCode !== null) return;
    child.kill('SIGTERM');
    const cutoff = new AbortController();
    try {
      if (await Promise.race([closed.then(() => false), delay(3000, true, { signal: cutoff.signal })])) {
        child.kill('SIGKILL');
        await closed;
      }
    } finally {
      cutoff.abort();
    }
  });
  const origin = 'http://127.0.0.1:' + port;
  for (let attempt = 0; attempt < 60 && child.exitCode === null; attempt++) {
    try {
      if ((await fetch(origin + '/health', { signal: AbortSignal.timeout(500) })).ok) return origin;
    } catch {
      // Startup can still be binding the socket.
    }
    await delay(100);
  }
  throw new Error('The platform did not become healthy\n' + output);
}

test('registered reliability workers receive, acknowledge, report and rerun over WebSocket', { timeout: 180_000 }, async t => {
  const stack = 'fault-native-st-' + randomUUID().slice(0, 12);
  const compose = (...args) => execFileSync('docker', ['compose', '-p', stack, '-f',
    'deploy/compose/observation-acceptance.yaml', '--profile', 'postgresql', ...args], {
    cwd: root, env: { ...process.env, OBS_TEST_TRANSACTION_PORT: '', OBS_TEST_ANALYTICAL_PORT: '' }, encoding: 'utf-8', timeout: 70_000,
  });
  const directory = await mkdtemp(join(tmpdir(), 'agent-insight-fault-native-'));
  const cleanups = [() => rm(directory, { recursive: true, force: true })];
  t.after(async () => {
    try {
      for (const cleanup of cleanups.reverse()) await cleanup();
    } finally {
      compose('down', '-v', '--timeout', '3');
    }
  });
  compose('up', '-d', '--wait', '--wait-timeout', '60', ...(sqlite ? [] : ['postgresql']), 'clickhouse');
  const token = randomUUID();
  const projectId = 'default';
  const fault = 'step-omission';
  const distribution = join(directory, 'release');
  const workspaces = join(directory, 'workspaces');
  const output = join(directory, 'output');
  await Promise.all([
    mkdir(join(distribution, 'skills', fault), { recursive: true }),
    mkdir(join(workspaces, 'default'), { recursive: true }),
    mkdir(output),
  ]);
  await Promise.all([
    writeFile(join(distribution, 'setup.sh'), '#!/bin/sh\nprintf "%s\\n" "Run the managed reliability worker"\n'),
    writeFile(join(distribution, 'skills', fault, 'SKILL.md'), '# Step omission\n'),
  ]);
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(PATH|TMPDIR|TMP|TEMP|LANG|LC_[A-Z_]+|SYSTEMROOT)$/.test(name))),
    PROJECT_ID: projectId, OBS_TOKEN: token, OBS_HOST: '127.0.0.1', OBS_LOG_DIRECTORY: '',
    ...(sqlite ? { SQLITE_PATH: join(directory, 'platform.sqlite3') } :
      { POSTGRESQL_URL: 'postgresql://omm@' + compose('port', 'postgresql', '5432').trim() + '/postgres' }),
    OBS_CLICKHOUSE_URL: 'http://' + compose('port', 'clickhouse', '8123').trim(),
    OBS_CLICKHOUSE_DATABASE: 'default', OBS_CLICKHOUSE_USER: '', OBS_CLICKHOUSE_PASSWORD: '',
    OBS_ARTIFACT_DIRECTORY: directory, PLATFORM_FAULT_LEASE_MS: '3000', OBS_WORK_FALLBACK_MS: '500',
    PLATFORM_FAULT_DISTRIBUTION_DIRECTORY: distribution,
  };
  execFileSync(process.execPath, ['--import', 'tsx', 'apps/server/src/bootstrap/migrate-observation.ts'], { cwd: root, env, timeout: 30_000 });
  const [a, b] = await Promise.all([launch(env, cleanups), launch(env, cleanups)]);
  const prefix = '/v1/platform/fault-injection';
  async function request(origin, path, { method = 'GET', data, credential = token, code = 200 } = {}) {
    const result = await fetch(origin + path, { method, signal: AbortSignal.timeout(5000),
      headers: { ...(credential && { Authorization: 'Bearer ' + credential }), ...(data !== undefined && { 'Content-Type': 'application/json' }) },
      body: data === undefined ? undefined : JSON.stringify(data) });
    assert.equal(result.status, code, method + ' ' + path + ' ' + await result.clone().text());
    return path === prefix + '/setup' ? result.text() : result.json();
  }
  const call = (origin, path, options) => request(origin, prefix + path, options);
  const installation = await request(a, '/v1/platform/reliability/install-tokens', {
    method: 'POST', data: { platform: 'linux' }, code: 201,
  });
  const device = await request(b, '/v1/projects/' + projectId + '/platform/reliability/clients/register', {
    method: 'POST', credential: null, code: 201, data: {
      installToken: installation.installToken, client: { name: 'Reliability worker ST' },
    },
  });
  assert.ok(device.clientId && device.deviceCredential);
  assert.match(await call(a, '/setup'), /managed reliability worker/);
  assert.match((await call(b, '/faults/' + fault + '/skill')).content, /Step omission/);
  assert.ok((await call(b, '/faults?platform=opencode')).faults.some(item => item.id === fault));
  assert.equal((await call(a, '/health')).needsWorker, true);

  const draft = { name: 'Controlled reliability trial', platform: 'opencode', agent: 'fixture-agent', model: 'fixture-model',
    prompt: 'Check the local sample.', items: [{ fault }] };
  for (let index = 0; index < 16; index++) {
    await call(a, '/tasks', { method: 'POST', data: { ...draft, name: 'Other worker trial ' + index, agent: 'other-agent' } });
  }
  const { task, needsWorker } = await call(a, '/tasks', { method: 'POST', data: draft });
  assert.equal(needsWorker, true);
  const inventory = { platforms: { opencode: { ready: true, agents: [{ id: draft.agent, label: 'Local agent' }], models: [{ id: draft.model }] } } };
  function open(origin) {
    const config = { url: origin, projectId, clientId: device.clientId, token: device.deviceCredential };
    const connection = createDeviceCommandWebSocket(deviceCommandSocketUrl(config), config.token, projectId,
      [{ type: 'fault.execute', version: '1', inventory: { ...inventory, catalogScenarios: true } }]);
    cleanups.push(() => connection.close());
    return connection;
  }
  await call(a, '/worker/claim', { method: 'POST', data: {}, credential: device.deviceCredential, code: 404 });
  const original = open(a);
  const initial = await original.receive(AbortSignal.timeout(8000));
  assert.equal(initial.input.prompt, draft.prompt);
  assert.equal(initial.correlationId, task.id);
  original.close();
  const connection = open(b);
  const resumed = await connection.receive(AbortSignal.timeout(16_000));
  assert.equal(resumed.messageId, initial.messageId);
  assert.equal(resumed.attempt, initial.attempt + 1);
  assert.equal((await call(b, '/health')).needsWorker, false);
  assert.equal((await call(b, '/platforms/opencode/agents')).default, draft.agent);
  assert.equal((await call(b, '/platforms/opencode/models')).default, draft.model);
  await assert.rejects(connection.ack(initial, AbortSignal.timeout(5000)), { code: 'FAULT_LEASE_INVALID' });
  assert.equal(await connection.ack(resumed, AbortSignal.timeout(5000)), 'received');
  const incoming = { sessionTaskId: 'collector-session-1', faultActivated: true, sessionAligned: true,
    interactions: [{ role: 'assistant', content: 'Actual worker result' }], markers: [{ name: 'checked', time: 123 }],
    rasEvents: [{ deliveryId: 'worker-detection', type: 'anomaly', ts: 123, anomalyKind: 'loop', summary: 'Worker observation' },
      { deliveryId: 'worker-action', type: 'action_result', ts: 124, actionTypes: 'abort_stream', payload: { ok: true } }] };
  async function rasSummary() {
    const result = await fetch(b + '/v1/projects/' + projectId + '/observation/ingest/ras-events?summary=1&taskId=' + incoming.sessionTaskId, {
      headers: { Authorization: 'Bearer ' + token },
    });
    assert.equal(result.status, 200);
    return (await result.json()).byTask[incoming.sessionTaskId];
  }
  const reportEvidence = data => connection.upload(resumed, data, AbortSignal.timeout(5000));
  await assert.rejects(connection.upload(initial, incoming, AbortSignal.timeout(5000)), { code: 'FAULT_LEASE_INVALID' });
  await assert.rejects(reportEvidence({ ...incoming, sessionAligned: false }), { code: 'FAULT_RAS_EVIDENCE_INVALID' });
  assert.equal((await rasSummary()).count, 0);
  assert.equal(await reportEvidence(incoming), 'processed');
  assert.equal(await reportEvidence(incoming), 'processed');
  connection.close();
  const summary = await rasSummary();
  assert.equal(summary.count, 2);
  assert.equal(summary.hasFault, true);
  assert.equal(summary.abortedStream, true);
  const saved = await call(b, '/runs/' + resumed.messageId + '/trace');
  assert.equal(saved.taskId, 'collector-session-1');
  assert.equal(saved.status, 'completed');
  assert.deepEqual(saved.interactions, incoming.interactions);
  assert.deepEqual(saved.markers, incoming.markers);
  assert.ok(saved.pipelineMarkers.some(item => item.stage === 'running'));
  assert.equal((await call(a, '/tasks?status=completed')).tasks[0].id, task.id);

  async function observe(path, data) {
    const response = await fetch(a + '/v1/projects/' + projectId + '/observation' + path, {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(data), signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 200, await response.clone().text());
  }
  const timestamp = Date.now();
  const traceId = randomUUID().replaceAll('-', '');
  const spanId = traceId.slice(0, 16);
  const attributes = value => Object.entries(value).map(([key, content]) => ({ key, value: { stringValue: content } }));
  const time = ms => String(BigInt(ms) * 1_000_000n);
  const rootSpan = { traceId, spanId, name: 'Inspect a recorded interaction',
    startTimeUnixNano: time(timestamp), endTimeUnixNano: time(timestamp + 1),
    attributes: attributes({ 'task.id': incoming.sessionTaskId, 'gen_ai.operation.name': 'invoke_agent',
      input: 'Inspect a recorded interaction', output: 'Recorded collector output' }) };
  const responseSpan = { traceId, spanId: traceId.slice(16), parentSpanId: spanId, name: 'chat recorded fixture',
    startTimeUnixNano: time(timestamp), endTimeUnixNano: time(timestamp + 1),
    attributes: attributes({ 'gen_ai.operation.name': 'chat', role: 'assistant', content: 'Recorded collector output' }) };
  await observe('/otlp/v1/traces', { resourceSpans: [{ resource: { attributes: attributes({ 'service.name': 'opencode' }) },
    scopeSpans: [{ spans: [rootSpan, responseSpan] }] }] });
  await observe('/ingest/ras-events', { taskId: incoming.sessionTaskId, deliveryId: 'fault-test-notice', type: 'anomaly',
    framework: 'opencode', ts: timestamp, anomalyKind: 'loop', summary: 'A real collector observation', severity: 'warning' });
  let observed;
  for (let attempt = 0; attempt < 40; attempt++) {
    observed = await call(b, '/runs/' + resumed.messageId + '/trace');
    if (observed.interactions.some(item => item.content === 'Recorded collector output')) break;
    await delay(100);
  }
  assert.ok(observed.interactions.some(item => item.content === 'Recorded collector output'));
  assert.ok(observed.rasMarkers.some(marker => marker.label === 'A real collector observation'));

  await mkdir(join(directory, 'bin'));
  const runner = join(directory, 'bin', 'test-runner');
  const outside = join(directory, 'other-trial.json');
  await writeFile(outside, JSON.stringify({ interactions: [{ role: 'assistant', content: 'Other trial only.' }] }));
  await writeFile(runner, '#!' + process.execPath + '\n' + [
    "const { mkdirSync, symlinkSync, writeFileSync } = require('node:fs');",
    "const args=Object.fromEntries(process.argv.slice(3).map(x=>x.split(/=(.*)/s).slice(0,2)));",
    "const out=args['--output-dir']+'/'+args['--run-id'];",
    "if(process.env.DEVICE_CLIENT_TOKEN) process.exit(9);",
    "if(args['--prompt']==='Wait for stop.') setInterval(()=>{}, 1000);",
    "mkdirSync(out,{recursive:true});",
    "if(args['--prompt']==='Verify report scope.') symlinkSync(" + JSON.stringify(outside) + ",out+'/collect-result.json');",
    "else if(args['--prompt']==='Check the local sample.') writeFileSync(out+'/collect-result.json',JSON.stringify({sessionTaskId:'cli-session',interactions:[{role:'assistant',content:'Process ran the case.'}]}));",
  ].join('\n'), { mode: 0o700 });
  const inventoryPath = join(directory, 'inventory.json');
  await writeFile(inventoryPath, JSON.stringify(inventory.platforms));
  const { task: repeated } = await call(a, '/task/' + task.id + '/rerun', { method: 'POST', data: {} });
  assert.notEqual(repeated.id, task.id);
  const worker = spawn(process.execPath, ['--import', 'tsx', 'apps/client/cli/execute-evaluations.ts'], {
    cwd: root, stdio: ['ignore', 'ignore', 'pipe'], env: { ...env,
      DEVICE_CLIENT_URL: b, DEVICE_CLIENT_PROJECT_ID: projectId, DEVICE_CLIENT_ID: device.clientId,
      DEVICE_CLIENT_TOKEN: device.deviceCredential, DEVICE_CLIENT_STATE_DIRECTORY: join(directory, 'state'),
      FAULT_WORKER_INVENTORY: inventoryPath, FAULT_WORKER_WORKSPACE_ROOT: workspaces,
      FAULT_WORKER_OUTPUT_DIRECTORY: output, FAULT_WORKER_RUNNER: runner },
  });
  let log = '';
  worker.stderr.on('data', data => { log += data; });
  const workerExit = new Promise(resolve => worker.once('close', resolve));
  cleanups.push(async () => {
    if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGTERM');
    const cutoff = setTimeout(() => worker.kill('SIGKILL'), 4000).unref();
    try { await workerExit; } finally { clearTimeout(cutoff); }
  });
  async function pollTask(taskId, expected) {
    for (let attempt = 0; attempt < 120; attempt++) {
      const { task: value } = await call(a, '/task/' + taskId);
      if (value.status === expected) return value;
      if (worker.exitCode !== null) assert.fail('Device exited: ' + log);
      await delay(100);
    }
    assert.fail('Task did not reach ' + expected + ': ' + log);
  }
  const fetched = await pollTask(repeated.id, 'completed');
  const reported = await call(a, '/runs/' + fetched.runs[0].run_id + '/trace');
  assert.equal(reported.interactions[0].content, 'Process ran the case.');

  const { task: linked } = await call(a, '/tasks', { method: 'POST', data: { ...draft, prompt: 'Verify report scope.' } });
  const linkedResult = await pollTask(linked.id, 'failed');
  assert.deepEqual((await call(b, '/runs/' + linkedResult.runs[0].run_id + '/trace')).interactions, []);

  const { task: pending } = await call(a, '/tasks', { method: 'POST', data: { ...draft, prompt: 'Wait for stop.' } });
  await pollTask(pending.id, 'running');
  assert.equal((await call(b, '/tasks/stop', { method: 'POST', data: { taskIds: [pending.id] } })).count, 1);
  await pollTask(pending.id, 'stopped');
  assert.equal((await call(a, '/tasks/delete', { method: 'POST', data: { taskIds: [pending.id] } })).deleted, 1);
  await call(b, '/task/' + pending.id, { code: 404 });
});
