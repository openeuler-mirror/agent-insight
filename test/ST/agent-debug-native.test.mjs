import { strict as assert } from 'node:assert';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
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
    if (process.exitCode !== null || process.signalCode !== null) return;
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

test('native Agent Debug runs against indexed Trace evidence and owns persisted jobs across replicas', { timeout: 150_000 }, async t => {
  const project = 'agent-debug-native-' + randomUUID().slice(0, 10);
  const token = randomUUID() + randomUUID();
  const composeEnv = { ...process.env, OBS_TEST_TRANSACTION_PORT: '', OBS_TEST_ANALYTICAL_PORT: '' };
  const compose = (...args) => execFileSync('docker', ['compose', '-p', project, '-f', 'deploy/compose/observation-acceptance.yaml',
    '--profile', 'postgresql', ...args], { cwd: root, env: composeEnv, encoding: 'utf8', timeout: 90_000 });
  t.after(() => compose('down', '-v', '--timeout', '3'));
  compose('up', '-d', '--wait', '--wait-timeout', '75', 'postgresql', 'clickhouse');

  const traceId = 'be'.repeat(16);
  const spanId = 'be'.repeat(8);
  const toolSpanId = 'ce'.repeat(8);
  let requests = 0;
  let mode = 'normal';
  const provider = createHttpServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const prompt = JSON.stringify(body.messages);
    ++requests;
    if (mode === 'hold' && prompt.includes('Agent Debug evidence review')) await delay(1800);
    if (response.destroyed) return;
    let value;
    if (prompt.includes('Agent Debug evidence review')) value = JSON.stringify({
      findings: [{ spanId: mode === 'invalid' ? 'ef'.repeat(8) : toolSpanId, severity: 'medium',
        summary: 'The build read timed out', guidance: 'Check the build report service' }],
    });
    else if (prompt.includes('Compare the exact Skill')) value = JSON.stringify([{ actionContent: 'Read build report',
      coverage: 'covered', spanId: toolSpanId, guidance: 'Check the recorded tool result before proceeding.' }]);
    else if (prompt.includes('Review the pinned Skill')) value = JSON.stringify({ problem: 'The Skill omits failure handling', suggestion: 'Add an error example' });
    else value = prompt.includes('Build report catalog instructions') ? 'Candidate runtime output' : 'Baseline runtime output';
    if (body.stream) {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const [delta, finish_reason] of [[{ role: 'assistant', content: value }, null], [{}, 'stop']]) {
        response.write('data: ' + JSON.stringify({ id: 'agent-debug-test', object: 'chat.completion.chunk', model: body.model,
          choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
      }
      response.end('data: [DONE]\n\n');
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: value } }] }));
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  t.after(() => { provider.closeAllConnections(); return new Promise(resolve => provider.close(resolve)); });
  const providerOrigin = 'http://127.0.0.1:' + provider.address().port;
  const artifactDirectory = await mkdtemp(join(tmpdir(), 'agent-insight-native-debug-st-'));
  const selectEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.includes('_MOCK') && !key.startsWith('EVALUATION_OPENCODE_')));
  const env = { ...selectEnv,
    OBS_DATABASE_URL: 'postgresql://omm@' + compose('port', 'postgresql', '5432').trim() + '/postgres',
    OBS_CLICKHOUSE_URL: 'http://' + compose('port', 'clickhouse', '8123').trim(),
    OBS_CLICKHOUSE_DATABASE: 'default', OBS_CLICKHOUSE_USER: '', OBS_CLICKHOUSE_PASSWORD: '',
    OBS_PROJECT_ID: project, OBS_TOKEN: token, OBS_HOST: '127.0.0.1', OBS_LOG_DIRECTORY: '', OBS_ARTIFACT_DIRECTORY: artifactDirectory,
    PLATFORM_SETTINGS_ENCRYPTION_KEY: randomBytes(32).toString('base64'), PLATFORM_MODEL_ALLOWED_ORIGINS: providerOrigin,
  };
  const runtimeBinary = process.env.EXPERIMENT_TEST_OPENCODE_BINARY;
  if (runtimeBinary) {
    const path = join(artifactDirectory, 'opencode.config.json');
    await writeFile(path, JSON.stringify({ providers: { local: {
      package: '@opencode/ai/providers/openai-compatible', settings: { baseURL: providerOrigin + '/v1', apiKey: 'fixture-only' },
      models: { test: { name: 'Fixture', limit: { context: 24000, output: 512 } } },
    } } }), { mode: 0o600 });
    Object.assign(env, { EVALUATION_OPENCODE_BINARY: runtimeBinary, EVALUATION_OPENCODE_CONFIG: path, EVALUATION_OPENCODE_MODEL: 'local/test' });
  }
  execFileSync('node', ['--import', 'tsx', 'apps/server/src/bootstrap/migrate-observation.ts'], { cwd: root, env, timeout: 30_000 });
  const [first, second] = await Promise.all([start(t, env), start(t, env)]);
  const base = '/v1/projects/' + project;
  async function call(target, route, expected = 200, { method = 'GET', body, key, auth = true } = {}) {
    const headers = { ...(auth && { Authorization: 'Bearer ' + token }), ...(key && { 'Idempotency-Key': key }),
      ...(body && !(body instanceof FormData) && { 'Content-Type': 'application/json' }) };
    const response = await fetch(target.origin + route, { method, headers,
      body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10_000) });
    assert.equal(response.status, expected, method + ' ' + route + ' ' + await response.clone().text());
    return response.status === 204 ? undefined : response.json();
  }
  async function until(step) {
    for (let i = 0; i < 70; i++) {
      const result = await step();
      if (result) return result;
      await delay(110);
    }
    throw new Error('The native diagnostic task did not complete\n' + first.log() + '\n' + second.log());
  }

  const skill = 'release-review';
  const skillContent = '---\nname: release-review\ndescription: Exercise build evidence\n---\n\n## Read build report\n\nBuild report catalog instructions.';
  const form = new FormData();
  form.append('files', new File([skillContent], 'SKILL.md'));
  form.append('paths', skill + '/SKILL.md');
  const savedSkill = await call(first, base + '/optimization/skills/upload', 201, { method: 'POST', body: form, key: 'release-skill' });
  assert.equal(savedSkill.version, 1);
  const text = (key, value) => ({ key, value: { stringValue: value } });
  const nanos = BigInt(Date.now() - 5000) * 1_000_000n;
  const span = (id, name, offset, attributes, parentSpanId) => ({ traceId, spanId: id, parentSpanId, name,
    startTimeUnixNano: String(nanos + offset), endTimeUnixNano: String(nanos + offset + 2_000_000n), attributes });
  const receipt = await call(first, base + '/observation/traces', 202, { method: 'POST', body: { resourceSpans: [{ scopeSpans: [{ spans: [
    span(spanId, 'Inspect release', 0n, [text('kind', 'agent'), text('query', 'Inspect release evidence'),
      text('skill.name', skill), text('skill.version', '1'), text('gen_ai.conversation.id', 'release-check')]),
    { ...span(toolSpanId, 'Read build report', 3_000_000n, [text('kind', 'tool'), text('output', 'build service timeout')], spanId), status: { code: 2 } },
  ] }] }] } });
  await until(async () => (await call(second, base + '/observation/trace-batches/' + receipt.receiptId)).state === 'indexed');
  await call(second, base + '/observation/ingest/ras-events', 200, { method: 'POST', body: {
    taskId: 'release-check', deliveryId: 'report-down', type: 'anomaly', anomalyKind: 'report-timeout',
    severity: 'critical', summary: 'Build result was unavailable', ts: new Date().toISOString(),
  } });

  const diagnosis = base + '/diagnosis';
  const execution = diagnosis + '/executions/' + traceId;
  const path = execution + '/agent-debug';
  const queue = (target, key, force = false, status = 202) => call(target, path, status, { method: 'POST', key, body: { force } });
  const job = await queue(first, 'native-rules');
  const report = await until(async () => {
    const value = await call(second, path);
    return value.row?.status === 'done' && value;
  });
  assert.equal(report.row.id, job.row.id);
  assert.equal(report.report.issues[0].spanId, toolSpanId);
  assert.equal(report.report.stepRecords[1].environmentResponse, 'build service timeout');
  assert.equal(report.report.detectorFindings[0].evidence, 'Build result was unavailable');
  assert.equal((await queue(second, 'native-rules', false, 200)).row.id, job.row.id);
  assert.equal((await queue(first, 'native-rules', true, 409)).code, 'AGENT_DEBUG_IDEMPOTENCY_CONFLICT');
  assert.equal((await call(first, path, 401, { auth: false })).code, 'AUTH_REQUIRED');
  assert.equal((await call(second, path.replace('/' + project + '/', '/foreign/'), 403)).code, 'PROJECT_FORBIDDEN');

  const imported = await call(second, diagnosis + '/runs/from-trace', 201, { method: 'POST',
    body: { executionId: traceId, generatedAt: report.report.generatedAt } });
  const run = await call(first, diagnosis + '/runs/' + imported.runId);
  assert.equal(run.evidence[0].traceId, traceId);
  assert.equal(run.analyzer.key, 'indexed-agent-debug');
  assert.match(run.report.digest, /^sha256:[a-f0-9]{64}$/);
  assert.deepEqual(await call(first, diagnosis + '/runs/from-trace', 201, { method: 'POST',
    body: { executionId: traceId, generatedAt: report.report.generatedAt } }), imported);
  const compare = await call(first, execution + '/analyze-match', 200, { method: 'POST', body: { mode: 'compare' } });
  assert.equal(compare.match.steps[0].matchedSpan, toolSpanId);
  assert.equal((await call(second, execution + '/analyze-match')).hasUpdate, false);
  assert.equal((await call(second, execution + '/analyze-match', 200, { method: 'POST', body: { mode: 'dynamic' } })).interactionCount, 2);

  await call(first, base + '/evaluation/settings', 200, { method: 'POST', body: {
    action: 'saveModel', config: { name: 'Agent Debug local protocol', provider: 'custom',
      model: 'agent-debug-fixture', protocol: 'openai-compatible', baseUrl: providerOrigin + '/v1', testTimeoutMs: 10000 },
  } });
  await queue(second, 'model-hypothesis', true);
  const model = await until(async () => {
    const value = await call(first, path);
    return value.row?.status === 'done' && value;
  });
  assert.equal(model.report.stats.llmCallCount, 1);
  assert.equal(model.report.findings.find(item => item.id.startsWith('model-hypothesis')).evidence, 'build service timeout');
  const skillsPath = path + '/skills-analysis';
  await call(first, skillsPath, 202, { method: 'POST', key: 'skill-trace-review', body: { force: false } });
  const review = await until(async () => {
    const value = await call(second, skillsPath);
    return value.row?.status === 'done' && value.skillsAnalysis;
  });
  assert.equal(review.keyActionResults[0].coverage, 'covered');
  assert.match(review.keyActionResults[0].traceComparisonAnalysis, new RegExp(toolSpanId));

  mode = 'invalid';
  await queue(first, 'invalid-model', true);
  const failure = await until(async () => {
    const value = await call(second, path);
    return value.row?.status === 'failed' && value.row.error;
  });
  assert.equal(failure.code, 'AGENT_DEBUG_MODEL_RESULT_INVALID');
  assert.ok(failure.error_id && failure.request_id);

  mode = 'hold';
  const prior = requests;
  await queue(first, 'cancel-diagnostic', true);
  await until(() => requests > prior);
  await call(second, path, 204, { method: 'DELETE' });
  await delay(1950);
  assert.equal((await call(first, path)).row.status, 'skipped');
  assert.equal((await call(second, path)).report, null);
  assert.equal((await call(second, diagnosis + '/runs/' + imported.runId)).report.digest, run.report.digest);
  mode = 'normal';

  if (!runtimeBinary) {
    assert.equal((await call(first, diagnosis + '/execute', 503, { method: 'POST', key: 'debug-no-runtime', body: {
      query: 'Inspect release', mode: 'batch',
    } })).code, 'DEBUG_WORKBENCH_RUNTIME_REQUIRED');
  } else {
    const execute = async (target, key, input) => {
      const queued = await call(target, diagnosis + '/execute', 202, { method: 'POST', key, body: input });
      const result = await until(async () => {
        const row = await call(target === first ? second : first, diagnosis + '/execute/' + queued.jobId);
        if (row.status === 'failed') throw new Error(JSON.stringify(row.error));
        return row.status === 'completed' && row;
      });
      return { queued, result };
    };
    const query = 'Inspect release';
    const a = await execute(first, 'real-baseline', { query, mode: 'grayscale', tagSkill: skill });
    const b = await execute(second, 'real-candidate', { query, mode: 'grayscale', skillName: skill, skillVersion: 1 });
    assert.equal(a.result.output, 'Baseline runtime output');
    assert.equal(b.result.output, 'Candidate runtime output');
    const history = await call(second, diagnosis + '/history', 201, { method: 'POST', key: 'save-runtime-comparison', body: {
      query, skillName: skill, versionA: null, versionB: 1,
      results: [{ jobId: a.queued.jobId, side: 'a', output: 'Forged data' }, { jobId: b.queued.jobId, side: 'b' }],
    } });
    assert.equal(history.results[0].output, a.result.output);
    assert.equal((await call(first, diagnosis + '/history?skillName=' + skill)).items[0].id, history.id);
    await call(first, diagnosis + '/history/' + history.id, 204, { method: 'DELETE' });
    assert.deepEqual((await call(second, diagnosis + '/history?skillName=' + skill)).items, []);
  }
  const skillDiagnostic = await call(second, diagnosis + '/skill-library/' + skill + '/analysis-diagnosis', 200,
    { method: 'POST', key: 'skill-diagnosis', body: { version: 1 } });
  assert.equal(skillDiagnostic.diagnosis.mode, 'llm');
  assert.equal(skillDiagnostic.diagnosis.problem, 'The Skill omits failure handling');
});
