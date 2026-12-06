import { strict as assert } from 'node:assert';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

const root = new URL('../../', import.meta.url);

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

test('managed reliability workers claim, renew, report and rerun against a durable platform', { timeout: 100_000 }, async t => {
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
  compose('up', '-d', '--wait', '--wait-timeout', '60', 'postgresql', 'clickhouse');
  const token = randomUUID();
  const workerToken = randomUUID();
  const workerId = 'reliability-worker-st';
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
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.includes('_MOCK'))),
    PROJECT_ID: projectId, OBS_TOKEN: token, OBS_HOST: '127.0.0.1', OBS_LOG_DIRECTORY: '',
    OBS_DATABASE_URL: 'postgresql://omm@' + compose('port', 'postgresql', '5432').trim() + '/postgres',
    OBS_CLICKHOUSE_URL: 'http://' + compose('port', 'clickhouse', '8123').trim(),
    OBS_CLICKHOUSE_DATABASE: 'default', OBS_CLICKHOUSE_USER: '', OBS_CLICKHOUSE_PASSWORD: '',
    OBS_ARTIFACT_DIRECTORY: directory, PLATFORM_FAULT_LEASE_MS: '3000',
    PLATFORM_FAULT_WORKER_ID: workerId, PLATFORM_FAULT_WORKER_TOKEN: workerToken,
    PLATFORM_FAULT_DISTRIBUTION_DIRECTORY: distribution,
  };
  execFileSync(process.execPath, ['--import', 'tsx', 'apps/server/src/bootstrap/migrate-observation.ts'], { cwd: root, env, timeout: 30_000 });
  const [a, b] = await Promise.all([launch(env, cleanups), launch(env, cleanups)]);
  const prefix = '/v1/platform/fault-injection';
  async function call(origin, path, { method = 'GET', data, worker = false, code = 200 } = {}) {
    const result = await fetch(origin + prefix + path, { method, signal: AbortSignal.timeout(5000),
      headers: { Authorization: 'Bearer ' + (worker ? workerToken : token), ...(data !== undefined && { 'Content-Type': 'application/json' }) },
      body: data === undefined ? undefined : JSON.stringify(data) });
    assert.equal(result.status, code, method + ' ' + path + ' ' + await result.clone().text());
    return path === '/setup' ? result.text() : result.json();
  }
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
  const pulse = (origin, active = []) => call(origin, '/worker/heartbeat', { method: 'POST', data: { workerId, inventory, active }, worker: true });
  await pulse(a);
  assert.equal((await call(b, '/health')).needsWorker, false);
  assert.equal((await call(b, '/platforms/opencode/agents')).default, draft.agent);
  assert.equal((await call(b, '/platforms/opencode/models')).default, draft.model);
  const claim = origin => call(origin, '/worker/claim', { method: 'POST', data: { workerId }, worker: true });
  assert.equal((await call(a, '/worker/claim', { method: 'POST', data: {}, code: 401 })).code, 'FAULT_WORKER_UNAUTHORIZED');
  const initial = (await Promise.all([claim(a), claim(b)])).flatMap(item => item.runs);
  assert.equal(initial.length, 1);
  assert.equal(initial[0].prompt, draft.prompt);
  assert.equal(initial[0].taskKey, task.id);
  await delay(3150);
  const [resumed] = (await claim(b)).runs;
  assert.equal(resumed.runId, initial[0].runId);
  assert.notEqual(resumed.leaseToken, initial[0].leaseToken);
  const resultPath = '/runs/' + resumed.runId + '/collect-result';
  const oldWrite = await call(a, resultPath, { method: 'POST', data: { leaseToken: initial[0].leaseToken }, worker: true, code: 409 });
  assert.equal(oldWrite.code, 'FAULT_LEASE_INVALID');
  assert.deepEqual((await pulse(a, [{ runId: initial[0].runId, leaseToken: initial[0].leaseToken }])).renewed, []);
  assert.deepEqual((await pulse(a, [{ runId: resumed.runId, leaseToken: resumed.leaseToken }])).renewed, [resumed.runId]);
  const incoming = { leaseToken: resumed.leaseToken, sessionTaskId: 'collector-session-1', faultActivated: true, sessionAligned: true,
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
  const reportEvidence = (data, code) => call(a, resultPath, { method: 'POST', data, worker: true, code });
  assert.equal((await reportEvidence({ ...incoming, leaseToken: initial[0].leaseToken }, 409)).code, 'FAULT_LEASE_INVALID');
  assert.equal((await reportEvidence({ ...incoming, sessionAligned: false }, 400)).code, 'FAULT_RAS_EVIDENCE_INVALID');
  assert.equal((await rasSummary()).count, 0);
  const complete = origin => call(origin, resultPath, { method: 'POST', data: incoming, worker: true });
  assert.deepEqual(await complete(a), await complete(b));
  const summary = await rasSummary();
  assert.equal(summary.count, 2);
  assert.equal(summary.hasFault, true);
  assert.equal(summary.abortedStream, true);
  const saved = await call(b, '/runs/' + resumed.runId + '/trace');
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
    observed = await call(b, '/runs/' + resumed.runId + '/trace');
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
    "if(process.env.FAULT_WORKER_TOKEN) process.exit(9);",
    "mkdirSync(out,{recursive:true});",
    "if(args['--prompt']==='Verify report scope.') symlinkSync(" + JSON.stringify(outside) + ",out+'/collect-result.json');",
    "else if(args['--prompt']==='Check the local sample.') writeFileSync(out+'/collect-result.json',JSON.stringify({sessionTaskId:'cli-session',interactions:[{role:'assistant',content:'Process ran the case.'}]}));",
  ].join('\n'), { mode: 0o700 });
  const inventoryPath = join(directory, 'inventory.json');
  await writeFile(inventoryPath, JSON.stringify(inventory.platforms));
  const { task: repeated } = await call(a, '/task/' + task.id + '/rerun', { method: 'POST', data: {} });
  assert.notEqual(repeated.id, task.id);
  async function runClient() {
    const worker = spawn(process.execPath, ['--import', 'tsx', 'apps/client/cli/execute-reliability.ts', '--once'], {
      cwd: root, stdio: 'pipe', env: { ...env, FAULT_WORKER_PLATFORM_URL: b, FAULT_WORKER_TOKEN: workerToken,
        FAULT_WORKER_PROJECT_ID: projectId, FAULT_WORKER_ID: workerId, FAULT_WORKER_INVENTORY: inventoryPath,
        FAULT_WORKER_WORKSPACE_ROOT: workspaces, FAULT_WORKER_OUTPUT_DIRECTORY: output, FAULT_WORKER_RUNNER: runner },
    });
    let log = '';
    worker.stderr.on('data', data => { log += data; });
    assert.equal(await new Promise(resolve => worker.once('close', resolve)), 0, log);
  }
  await runClient();
  const { task: fetched } = await call(a, '/task/' + repeated.id);
  assert.equal(fetched.status, 'completed');
  const reported = await call(a, '/runs/' + fetched.runs[0].run_id + '/trace');
  assert.equal(reported.interactions[0].content, 'Process ran the case.');

  const { task: linked } = await call(a, '/tasks', { method: 'POST', data: { ...draft, prompt: 'Verify report scope.' } });
  await runClient();
  const { task: linkedResult } = await call(a, '/task/' + linked.id);
  assert.equal(linkedResult.status, 'failed');
  assert.deepEqual((await call(b, '/runs/' + linkedResult.runs[0].run_id + '/trace')).interactions, []);

  const { task: pending } = await call(a, '/tasks', { method: 'POST', data: draft });
  const [active] = (await claim(a)).runs;
  assert.equal(active.taskKey, pending.id);
  assert.equal((await call(b, '/tasks/stop', { method: 'POST', data: { taskIds: [pending.id] } })).count, 1);
  const { commands } = await call(a, '/worker/commands', { worker: true });
  assert.deepEqual(commands, [{ type: 'stop', runId: active.runId }]);
  await call(b, '/runs/' + active.runId + '/collect-result', { method: 'POST', data: { leaseToken: active.leaseToken, stopped: true }, worker: true });
  assert.equal((await call(a, '/tasks/delete', { method: 'POST', data: { taskIds: [pending.id] } })).deleted, 1);
  await call(b, '/task/' + pending.id, { code: 404 });
});
