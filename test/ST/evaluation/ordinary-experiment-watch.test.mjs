import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer as httpServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

const root = new URL('../../../', import.meta.url);
const accountOrigin = 'https://ordinary-watch.example';
const evaluator = { key: 'preset-agent-task-completion', version: '1.0.0' };

async function waitFor(label, read, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await read();
    if (result) return result;
    await delay(125);
  }
  throw new Error('Timed out waiting for ' + label);
}

async function startApi(env, cleanups) {
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  const app = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/bootstrap/http.ts'], {
    cwd: root, env: { ...env, API_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = once(app, 'close');
  let stdout = '';
  for (const stream of [app.stdout, app.stderr]) stream.on('data', text => { stdout = (stdout + text).slice(-8000); });
  cleanups.push(async () => {
    if (app.exitCode !== null) return;
    app.kill('SIGTERM');
    const timer = setTimeout(() => app.kill('SIGKILL'), 3000);
    try { await closed; } finally { clearTimeout(timer); }
  });
  const origin = 'http://127.0.0.1:' + port;
  await waitFor('API health', async () => {
    if (app.exitCode !== null) throw new Error(stdout);
    try { return (await fetch(origin + '/health', { signal: AbortSignal.timeout(500) })).ok; } catch {}
  });
  return { origin, log: () => stdout };
}

async function startJudge(cleanups, heldInput, retryInput) {
  const requests = [];
  const closedRequests = new Set();
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const server = httpServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      assert.equal(req.url, '/v1/chat/completions');
      assert.equal(input.model, 'ordinary-watch-judge');
      assert.ok(!Object.hasOwn(input, 'max_tokens'));
      assert.ok(!Object.hasOwn(input, 'max_completion_tokens'));
      const prompt = input.messages.at(-1).content;
      const evidence = { caseInput: prompt.match(/## 用户输入\n([^\n]*)/u)?.[1], output: prompt.match(/## 实际输出\n([^\n]*)/u)?.[1] };
      requests.push(evidence);
      res.once('close', () => closedRequests.add(evidence.caseInput));
      if (evidence.caseInput === heldInput) await held;
      const failed = evidence.caseInput === retryInput && requests.filter(item => item.caseInput === retryInput).length === 1;
      const content = failed ? { invalid: true } : { reason: 'Checked the archived output.', key_point_findings: [{ content: 'Order status', score: 0.86 }] };
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: {
        content: JSON.stringify(content),
      } }] }));
    } catch {
      res.writeHead(400).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(() => {
    release();
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  return { origin: 'http://127.0.0.1:' + server.address().port, requests, closedRequests, release };
}

function openCodeTrace(input, { timestamp = Date.now(), agent = 'build', status = 'success' } = {}) {
  const traceId = randomBytes(16).toString('hex');
  const rootId = randomBytes(8).toString('hex');
  const nanos = time => String(BigInt(time) * 1_000_000n);
  const taskId = 'ses_' + traceId;
  const rootSpan = {
    traceId, spanId: rootId, name: 'invoke_agent ' + agent,
    startTimeUnixNano: nanos(timestamp), endTimeUnixNano: nanos(timestamp + 50),
    attributes: Object.entries({
      input, output: 'Order shipped', traceStatus: status,
      'task.id': taskId, 'agent.framework': 'opencode', 'agent.name': agent, 'gen_ai.operation.name': 'invoke_agent',
    }).map(([key, value]) => ({ key, value: { stringValue: value } })),
    ...(status === 'failed' && { status: { code: 2, message: 'Fixture failure' } }),
  };
  return { traceId, rootId, taskId, rootSpan, packet: span => ({ resourceSpans: [{
    resource: { attributes: [{ key: 'service.name', value: { stringValue: 'opencode' } }] },
    scopeSpans: [{ spans: [span ?? rootSpan] }],
  }] }) };
}

test('ordinary watch scores each new matching OpenCode Trace once across replicas and fences a held judgement on stop',
  { timeout: 130_000 }, async t => {
    const project = 'default';
    const engine = process.env.TEST_TRANSACTIONAL || 'postgresql';
    const sqlite = engine === 'sqlite';
    const gauss = engine === 'opengauss';
    assert.ok(sqlite || gauss || engine === 'mariadb' || engine === 'postgresql');
    if (gauss) assert.ok(process.env.TEST_OPENGAUSS_ARCHIVE, 'Provide the local openGauss Lite package');
    const stack = 'ordinary-watch-st-' + randomUUID().slice(0, 12);
    const compose = (...args) => execFileSync('docker', ['compose', '-p', stack, '-f',
      'deploy/compose/observation-acceptance.yaml', ...['postgresql', 'mariadb'].includes(engine) ? ['--profile', engine] : [], ...args], {
      cwd: root, env: { ...process.env, TEST_TRANSACTION_PORT: '', TEST_ANALYTICAL_PORT: '' }, encoding: 'utf8', timeout: 75_000,
    }).trim();
    const cleanups = [];
    t.after(async () => {
      try { for (const cleanup of cleanups.reverse()) await cleanup(); }
      finally { compose('down', '-v', '--timeout', '3'); }
    });
    compose('up', '-d', '--wait', '--wait-timeout', '60', ...sqlite ? [] : [engine], 'clickhouse');
    const directory = await mkdtemp(join(tmpdir(), 'agent-insight-ordinary-watch-'));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const heldInput = 'Hold the second eligible watch judgement.';
    const retryInput = 'Retry a failed judgement from the frozen evidence.';
    const judge = await startJudge(cleanups, heldInput, retryInput);
    const token = randomUUID() + randomUUID();
    const administrator = 'watch-other-owner';
    const password = randomUUID() + 'Pw1';
    const env = {
      PATH: process.env.PATH, LANG: 'en_US.UTF-8', HOME: process.env.HOME, DOCKER_HOST: process.env.DOCKER_HOST,
      EVALUATION_HARBOR_PYTHON: process.env.EVALUATION_HARBOR_PYTHON,
      EVALUATION_HARBOR_VERIFIER_IMAGE: process.env.EVALUATION_HARBOR_VERIFIER_IMAGE,
      ...(sqlite ? { SQLITE_PATH: join(directory, 'platform.sqlite3') }
        : engine === 'mariadb' ? { MARIADB_URL: 'mariadb://obs_test:AcceptanceOnly9-@' + compose('port', engine, '3306') + '/observation?sslmode=disable' }
        : gauss ? { OPENGAUSS_URL: 'postgresql://obs_test:AcceptanceOnly9-@' + compose('port', engine, '5432') + '/observation' }
          : { POSTGRESQL_URL: 'postgresql://omm@' + compose('port', engine, '5432') + '/postgres' }),
      CLICKHOUSE_URL: 'http://' + compose('port', 'clickhouse', '8123'), CLICKHOUSE_DATABASE: 'default',
      PLATFORM_ARTIFACT_DIRECTORY: directory, PROJECT_ID: project, PLATFORM_BOOTSTRAP_TOKEN: token,
      API_HOST: '127.0.0.1', WORKER_LEASE_MS: '2000', PLATFORM_LOG_DIRECTORY: '',
      PLATFORM_LOCAL_ACCOUNT: '1', PLATFORM_PUBLIC_URL: accountOrigin,
      PLATFORM_LOCAL_ACCOUNT_ADMIN: administrator, PLATFORM_LOCAL_ACCOUNT_PASSWORD: password,
    };
    execFileSync(process.execPath, ['--import', 'tsx', 'apps/server/src/bootstrap/migrate-observation.ts'], {
      cwd: root, env, timeout: 30_000,
    });
    const [a, b] = await Promise.all([startApi(env, cleanups), startApi(env, cleanups)]);
    const base = '/v1/projects/' + project;
    const experiments = base + '/evaluation/experiments';
    const observation = base + '/observation';
    async function request(api, path, { method, key, body, bearer = token, origin, expected = 200 } = {}) {
      const response = await fetch(api.origin + path, { method, headers: {
        ...(bearer && { Authorization: 'Bearer ' + bearer }), ...(key && { 'Idempotency-Key': key }),
        ...(origin && { Origin: origin }), ...(body !== undefined && { 'Content-Type': 'application/json' }),
      }, ...(body !== undefined && { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10000) });
      const text = await response.text();
      const result = text ? JSON.parse(text) : undefined;
      assert.equal(response.status, expected, [method ?? 'GET', path, JSON.stringify(result), a.log(), b.log()].join('\n'));
      return { result, cookies: response.headers.getSetCookie() };
    }
    const read = async (api, path) => (await request(api, path)).result;
    const login = await request(a, '/v1/auth/apikey', {
      method: 'POST', origin: accountOrigin, bearer: null, body: { username: administrator, password },
    });
    const cookie = login.cookies.find(value => value.startsWith('ai_account_session='));
    assert.ok(cookie);
    const otherBearer = decodeURIComponent(cookie.split(';', 1)[0].split('=')[1]);
    const identity = (await request(b, base + '/access/identity', { bearer: otherBearer })).result;
    assert.equal(identity.principalId, 'account:' + administrator);
    const configured = (await request(b, base + '/platform/model-config', { method: 'POST', body: {
      action: 'saveModel', config: { name: 'Ordinary watch judge', provider: 'custom', model: 'ordinary-watch-judge',
        protocol: 'openai-compatible', baseUrl: judge.origin + '/v1', testTimeoutMs: 10000, maxOutputTokens: 4096 },
    } })).result;
    assert.ok(configured.activeConfigId);
    assert.ok(!Object.hasOwn(configured.configs[0], 'maxOutputTokens'));
    const archived = openCodeTrace('Earlier archived build', { timestamp: Date.now() - 60_000 });
    const traces = observation + '/traces/';
    const exportPath = observation + '/otlp/v1/traces';
    const upload = (api, trace, key, bearer, span) => request(api, exportPath, { method: 'POST', key,
      body: trace.packet(span), bearer });
    const revise = (trace, key, output) => upload(b, trace, key, token, { ...trace.rootSpan,
      attributes: trace.rootSpan.attributes.map(attribute => attribute.key === 'output'
        ? { key: 'output', value: { stringValue: output } } : attribute) });
    const indexed = (trace, status, bearer = token, previousRevision) => waitFor(status + ' Trace ' + trace.taskId, async () => {
      const response = await fetch(b.origin + traces + trace.traceId, { headers: { Authorization: 'Bearer ' + bearer },
        signal: AbortSignal.timeout(5000) });
      if (response.status === 404) return undefined;
      const detail = await response.json();
      if (response.status === 409 && detail.code === 'TRACE_INDEXING') return undefined;
      assert.equal(response.status, 200, JSON.stringify(detail));
      return detail.status === status && detail.revision !== previousRevision && detail;
    });
    await upload(a, archived, 'archive');
    await indexed(archived, 'success');

    const created = (await request(a, experiments, { method: 'POST', key: 'watch-draft', expected: 201, body: {
      name: 'Zero-Trace OpenCode Watch', plan: { mode: 'score_only', watch: { agentName: 'build' },
        evaluators: [evaluator], evidence: [] },
    } })).result;
    const path = experiments + '/' + created.id;
    const listPath = experiments + '?offset=0&limit=20';
    async function listedExperiment(api, options) {
      const { result } = await request(api, listPath, options);
      return result.items.find(item => item.id === created.id);
    }
    assert.equal((await listedExperiment(b)).listSummary.watchMode, false);
    const start = { method: 'POST', key: 'watch-start', expected: 202 };
    const [first, repeated] = await Promise.all([request(a, path + '/runs', start), request(b, path + '/runs', start)]);
    assert.deepEqual(first.result, repeated.result);
    const empty = await read(b, path);
    assert.equal(empty.watchMode, true);
    assert.deepEqual(empty.cases, []);
    assert.deepEqual(empty.results, []);
    const listedEmpty = await listedExperiment(a);
    assert.equal(listedEmpty.listSummary.watchMode, true);
    assert.equal(listedEmpty.listSummary.caseCount, 0);
    assert.equal(await listedExperiment(b, { bearer: otherBearer }), undefined);

    const matches = openCodeTrace('Observe the final order status');
    const other = openCodeTrace('A different identity should be ignored');
    const wrongAgent = openCodeTrace('A different Agent should be ignored', { agent: 'review' });
    const failed = openCodeTrace('A failed Trace should be ignored', { status: 'failed' });
    const lateOld = openCodeTrace('An archived Trace indexed after start should be ignored', { timestamp: Date.now() - 60_000 });
    await Promise.all([upload(a, other, 'other', otherBearer), upload(b, wrongAgent, 'wrong-agent'),
      upload(a, failed, 'failed'), upload(b, lateOld, 'late-archive')]);
    await Promise.all([indexed(other, 'success', otherBearer), indexed(wrongAgent, 'success'),
      indexed(failed, 'failed'), indexed(lateOld, 'success')]);

    await Promise.all([upload(a, matches, 'matching-evidence'), upload(b, matches, 'matching-evidence')]);
    const evidence = await indexed(matches, 'success');
    const watched = await waitFor('one persisted evaluation', async () => {
      const detail = await read(b, path);
      return detail.results.length > 0 && detail;
    });
    assert.equal(watched.watchMode, true);
    assert.deepEqual(watched.cases.map(item => item.traceId), [matches.traceId]);
    assert.equal(watched.cases[0].traceRevision, evidence.revision);
    assert.equal(watched.results.length, 1);
    assert.equal(watched.results[0].score, 86);
    assert.equal(watched.results[0].maximum, 100);
    const listedScored = await listedExperiment(a);
    assert.equal(listedScored.state, 'completed');
    assert.equal(listedScored.listSummary.watchMode, true);
    assert.equal(listedScored.listSummary.overallScore, 86);
    assert.deepEqual(judge.requests.map(item => item.caseInput), ['Observe the final order status']);

    const changedOutput = 'A later Trace revision changes the output';
    await revise(matches, 'matching-updated', changedOutput);
    const updated = await indexed(matches, 'success', token, evidence.revision);
    assert.equal(updated.spans.find(span => span.spanId === matches.rootId).attributes.output, changedOutput);

    const retryable = openCodeTrace(retryInput);
    await upload(a, retryable, 'retryable');
    const retryEvidence = await indexed(retryable, 'success');
    const unscored = await waitFor('failed Watch case is ready to retry', async () => {
      const detail = await read(b, path);
      return detail.results.find(result => result.traceId === retryable.traceId && result.status === 'unscored');
    });
    await revise(retryable, 'retryable-updated', changedOutput);
    await indexed(retryable, 'success', token, retryEvidence.revision);
    const retry = path + '/results/' + unscored.id + '/retry';
    await request(b, retry, { method: 'POST', expected: 202, key: 'retry-watch-case' });
    const rerun = await waitFor('retry evaluates original Watch snapshot', async () => {
      const detail = await read(a, path);
      return detail.results.some(result => result.id === unscored.id && result.score === 86) && detail;
    });
    const retried = rerun.cases.find(item => item.traceId === retryable.traceId);
    assert.equal(retried.traceRevision, retryEvidence.revision);
    assert.equal(retried.actualOutput, 'Order shipped');
    const retryRequests = judge.requests.filter(item => item.caseInput === retryInput);
    assert.deepEqual(retryRequests.map(item => item.output), ['Order shipped', 'Order shipped']);

    const hold = openCodeTrace(heldInput);
    await upload(a, hold, 'held-match');
    await indexed(hold, 'success');
    await waitFor('judge to start the held Trace', () => judge.requests.some(item => item.caseInput === heldInput));
    const stopped = (await request(b, path, { method: 'PATCH', body: { watchMode: false } })).result;
    assert.equal(stopped.watchMode, false);
    judge.release();
    await waitFor('held judgement connection to close', () => judge.closedRequests.has(heldInput));

    const afterStop = openCodeTrace('Next completed Trace after stop');
    await upload(b, afterStop, 'after-stop');
    await indexed(afterStop, 'success');
    await delay(3000);
    const final = await read(a, path);
    assert.equal(final.watchMode, false);
    const listedStopped = await listedExperiment(a);
    assert.equal(listedStopped.listSummary.watchMode, false);
    assert.deepEqual(listedStopped.plan.watch, { agentName: 'build' });
    assert.deepEqual(final.cases.map(item => item.traceId), [matches.traceId, retryable.traceId]);
    assert.equal(final.results.length, 2);
    assert.equal(final.cases[0].traceRevision, evidence.revision);
    assert.equal(final.cases[0].actualOutput, 'Order shipped');
    assert.equal(final.results[0].score, 86);
    assert.deepEqual(judge.requests.map(item => item.caseInput), ['Observe the final order status', retryInput, retryInput, heldInput]);

    await t.test('all agents watch scores pinned history first, then new owner traces from multiple agents', async () => {
      const parent = openCodeTrace('Earlier review', { agent: 'review' });
      const child = openCodeTrace('Verify shipping', { agent: 'verification' });
      const packet = parent.packet();
      packet.resourceSpans[0].scopeSpans[0].spans.push({
        ...child.rootSpan, traceId: parent.traceId, parentSpanId: parent.rootId,
      });
      await request(a, exportPath, { method: 'POST', key: 'historical-child', body: packet });
      const rootDetail = await indexed(archived, 'success');
      const childDetail = await indexed(parent, 'success');
      const originalInput = 'Check shipping from a linked dataset';
      const { id, revision, digest } = (await request(b, base + '/evaluation/datasets', {
        method: 'POST', key: 'linked-dataset', expected: 201, body: {
          name: 'Watch history', cases: [{ id: 'linked', input: originalInput, expectedOutput: 'Shipped' }],
        },
      })).result;
      const history = [
        { caseId: 'old-build', traceId: archived.traceId, revision: rootDetail.revision, spanId: archived.rootId,
          inputSource: { dataset: { id, revision, digest }, caseId: 'linked' }, referenceOutput: 'Shipped' },
        { caseId: 'old-review-child', traceId: parent.traceId, revision: childDetail.revision, spanId: child.rootId,
          executionSpanId: child.rootId, referenceOutput: 'Expected shipping status' },
      ];
      const all = (await request(a, experiments, { method: 'POST', key: 'all-draft', expected: 201, body: {
        name: 'Watch all agents', plan: { mode: 'score_only', watch: { allAgents: true }, evidence: history, evaluators: [evaluator] },
      } })).result;
      const allPath = experiments + '/' + all.id;
      await request(b, allPath + '/runs', { ...start, key: 'all-start' });
      const initial = await waitFor('initial scores', async () => {
        const detail = await read(a, allPath);
        return detail.results.length === history.length && detail;
      });
      assert.equal(initial.watchMode, true);
      assert.deepEqual(initial.cases.map(item => item.traceId), history.map(item => item.traceId));
      assert.equal(initial.cases[0].input, originalInput);
      assert.ok(judge.requests.some(item => item.caseInput === originalInput));
      assert.equal(initial.cases[1].executionSpanId, child.rootId);
      assert.deepEqual(initial.cases.map(item => item.expectedOutput), history.map(item => item.referenceOutput));
      assert.deepEqual(initial.results.map(row => row.score), [86, 86]);
      const incoming = [openCodeTrace('New build'), openCodeTrace('New review', { agent: 'review' })];
      const foreign = openCodeTrace('Another owner');
      await upload(b, foreign, 'foreign-owner', otherBearer);
      await indexed(foreign, 'success', otherBearer);
      for (const [i, trace] of incoming.entries()) {
        await upload(a, trace, 'incoming-' + i);
        await indexed(trace, 'success');
      }
      const expanded = await waitFor('scores from new agents', async () => {
        const detail = await read(b, allPath);
        return incoming.every(trace => detail.results.some(result => result.traceId === trace.traceId)) && detail;
      });
      assert.deepEqual(expanded.cases.map(item => item.traceId).sort(), [...history, ...incoming].map(item => item.traceId).sort());
      assert.equal(expanded.results.length, 4);
      const listed = (await read(a, listPath)).items.find(item => item.id === all.id);
      assert.deepEqual(listed.plan.watch, { allAgents: true });
      assert.equal(listed.listSummary.watchMode, true);
      assert.equal((await request(b, listPath, { bearer: otherBearer })).result.items.some(item => item.id === all.id), false);
      await request(b, allPath, { method: 'PATCH', body: { watchMode: false } });
    });
  });
