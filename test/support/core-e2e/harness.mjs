import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { accessSync, constants, createReadStream, createWriteStream, existsSync } from 'node:fs';
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gradingCases, gradingErrors } from './ci-failure-summary.mjs';

const run = promisify(execFile);
const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
const safeEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(PATH|TMPDIR|TMP|TEMP|LANG|LC_[A-Z_]+|SYSTEMROOT)$/.test(key)));
// Keep grading configuration on the API side, separate from the native agent's environment.
const gradingEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(DOCKER_HOST|EVALUATION_HARBOR_(PYTHON|VERIFIER_IMAGE|VERIFIER_PULL_POLICY))$/.test(key)));
if (!gradingEnv.EVALUATION_HARBOR_PYTHON && existsSync('/opt/harbor/bin/python')) {
  gradingEnv.EVALUATION_HARBOR_PYTHON = '/opt/harbor/bin/python';
}
const toolTimeout = 120_000;
const fixtureModel = 'fixture-model';

function openCodeBinary() {
  if (process.env.CORE_E2E_OPENCODE_BINARY) {
    const path = resolve(process.env.CORE_E2E_OPENCODE_BINARY);
    accessSync(path, constants.X_OK);
    return path;
  }
  for (const directory of (safeEnv.PATH ?? '').split(delimiter).filter(Boolean)) {
    const path = resolve(directory, 'opencode');
    try { accessSync(path, constants.X_OK); return path; } catch {}
  }
  throw new Error('Install OpenCode or set CORE_E2E_OPENCODE_BINARY to its executable path.');
}

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function freePort() {
  const server = createServer();
  const port = await listen(server);
  await new Promise(resolve => server.close(resolve));
  return port;
}

export async function poll(operation, expected, { timeoutMs = 25_000, intervalMs = 200 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let state;
  do {
    state = await operation();
    if (expected(state)) return state;
    await delay(intervalMs);
  } while (Date.now() < deadline);
  assert.fail('Expected state did not arrive: ' + JSON.stringify(state).slice(0, 2400));
}

function serverProcess(args, cwd, env, log, executable = process.execPath) {
  const output = createWriteStream(log, { mode: 0o600 });
  const child = spawn(executable, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.pipe(output, { end: false });
  child.stderr.pipe(output, { end: false });
  const finished = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => { output.end(); resolve(code); });
  });
  finished.catch(() => {});
  return {
    log,
    child,
    async close() {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        const timer = setTimeout(() => child.kill('SIGKILL'), 4_000).unref();
        try { await finished; } finally { clearTimeout(timer); }
      } else await finished;
    },
  };
}

async function healthy(url, service) {
  try {
    await poll(async () => {
      if (service.child.exitCode !== null || service.child.signalCode !== null) return 'failed';
      try { return (await fetch(url, { signal: AbortSignal.timeout(750) })).status === 200 ? 'ready' : 'waiting'; }
      catch { return 'waiting'; }
    }, state => state !== 'waiting', { timeoutMs: 25_000 }).then(state => assert.equal(state, 'ready'));
  } catch (error) {
    throw new Error('Service did not start. Log: ' + service.log, { cause: error });
  }
}

async function startClickHouse(root, log, executable) {
  const port = await freePort();
  await mkdir(root);
  const config = join(root, 'config.xml');
  await writeFile(config, `<clickhouse>
  <listen_host>127.0.0.1</listen_host>
  <http_port>${port}</http_port>
  <path>data/</path>
  <logger><level>warning</level><console>true</console></logger>
  <background_schedule_pool_size>8</background_schedule_pool_size>
  <background_buffer_flush_schedule_pool_size>1</background_buffer_flush_schedule_pool_size>
  <background_message_broker_schedule_pool_size>1</background_message_broker_schedule_pool_size>
  <background_distributed_schedule_pool_size>1</background_distributed_schedule_pool_size>
  <mark_cache_size>134217728</mark_cache_size>
  <profiles><default><max_threads>4</max_threads></default></profiles>
  <users><default><password/><networks><ip>127.0.0.1</ip></networks><profile>default</profile></default></users>
</clickhouse>`, { mode: 0o600 });
  const service = serverProcess(['server', '--config-file', config], root, safeEnv, log, executable);
  const origin = 'http://127.0.0.1:' + port;
  try {
    await healthy(origin + '/ping', service);
    return { origin, close: () => service.close() };
  } catch (error) {
    await service.close();
    throw error;
  }
}

async function writeJson(path, value) {
  await writeFile(path, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
}

export async function modelFixture() {
  let handler = () => ({ content: 'Core E2E connection test' });
  let requests = 0;
  const errors = [];
  const server = createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    try {
      if (req.method === 'GET' && pathname === '/v1/models') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ object: 'list', data: [{ id: fixtureModel, object: 'model' }] }));
        return;
      }
      if (req.method !== 'POST' || pathname !== '/v1/chat/completions') {
        res.writeHead(404).end();
        return;
      }
      let raw = '';
      for await (const chunk of req) {
        raw += chunk.toString();
        if (raw.length > 5_000_000) throw new Error('Fixture model request exceeds 5 MB');
      }
      const input = JSON.parse(raw);
      requests++;
      const reply = await handler(input);
      if (input.stream && reply?.deltas) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        for await (const delta of reply.deltas) {
          if (res.destroyed) return;
          res.write('data: ' + JSON.stringify({ id: 'core-e2e-model', object: 'chat.completion.chunk',
            model: input.model, choices: [{ index: 0, delta, finish_reason: null }] }) + '\n\n');
        }
        if (!res.destroyed && reply.finishReason) {
          res.write('data: ' + JSON.stringify({ id: 'core-e2e-model', object: 'chat.completion.chunk',
            model: input.model, choices: [{ index: 0, delta: {}, finish_reason: reply.finishReason }] }) + '\n\n');
        }
        if (!res.destroyed) res.end('data: [DONE]\n\n');
        return;
      }
      const message = typeof reply === 'string' ? { role: 'assistant', content: reply } : { role: 'assistant', ...reply };
      const finish = message.tool_calls?.length ? 'tool_calls' : 'stop';
      if (input.stream && !reply?.choices) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        for (const [delta, finish_reason] of [
          [{ ...message, ...(message.tool_calls && { tool_calls: message.tool_calls.map((call, index) => ({ index, ...call })) }) }, null],
          [{}, finish],
        ]) {
          res.write('data: ' + JSON.stringify({ id: 'core-e2e-model', object: 'chat.completion.chunk',
            model: input.model, choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
        }
        res.end('data: [DONE]\n\n');
      } else {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(reply?.choices ? reply : { id: 'core-e2e-model', object: 'chat.completion', model: input.model,
          choices: [{ index: 0, message, finish_reason: finish }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
      if (!res.headersSent) res.writeHead(422, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: errors.at(-1) } }));
    }
  });
  const port = await listen(server);
  return {
    origin: 'http://127.0.0.1:' + port,
    setHandler(next) { handler = next; },
    evidence() { return { requests, errors }; },
    close() { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); },
  };
}

export function nativeConfig(modelOrigin) {
  const baseURL = modelOrigin + '/v1';
  const models = { [fixtureModel]: { name: fixtureModel, limit: { context: 96_000, output: 8_192 } } };
  return {
    providers: { fixture: { package: '@opencode/ai/providers/openai-compatible', settings: { baseURL, apiKey: 'fixture-only' }, models } },
    permissions: ['read', 'glob', 'grep', 'bash', 'skill', 'edit', 'write', 'task', 'subagent'].map(action =>
      ({ action, resource: '*', effect: 'allow' })),
  };
}

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

// Next writes /install and /v1 rewrites at build time. Every isolated job
// must start its own backend on the port used by this exact production build.
export async function serveMonaco(page) {
  // Serve the installed Monaco build so the test exercises the real editor even without CDN access.
  const assets = 'https://cdn.jsdelivr.net/npm/monaco-editor@*/min/vs/**';
  const vs = new URL('../../../apps/web/node_modules/monaco-editor/min/vs/', import.meta.url);
  await page.route(assets, route => {
    const path = new URL(route.request().url()).pathname.split('/min/vs/')[1];
    const file = new URL(path, vs);
    assert.ok(file.href.startsWith(vs.href));
    return route.fulfill({ path: fileURLToPath(file), headers: { 'access-control-allow-origin': '*' } });
  });
  return () => page.unroute(assets);
}

export function summaryOmissionActions(events, { requirementQuote, answerQuote, summary, step }) {
  const requirement = events.find(event => JSON.stringify(event.output ?? '').includes(requirementQuote));
  const final = events.findLast(event => JSON.stringify(event.output ?? '').includes(answerQuote) && !JSON.stringify(event.output ?? '').includes('E2E-SUMMARY'));
  assert.ok(requirement && final, 'Fixture must demonstrate a real omitted Skill output requirement');
  const point = (event, note) => ({event_id: event.event_id, step_index: event.step_index, note});
  const candidate = {candidate_id: final.step_index + ':plan.req_omission', step_index: final.step_index,
    fm_id: 'plan.req_omission', level: '高', note: 'Loaded Skill requires a structured summary; final answer omits it'};
  const finding = {fm_type: 'plan.req_omission', name: '遗漏 Skill 要求的结构化摘要', level: '高', confidence: '高', lifecycle: 'active', silent: true,
    summary: ['Skill 要求' + summary + '结构化摘要，回答仅有文字统计。', '完成脚本后没有核对输出格式。'],
    development: {manifestation: point(final, '最终回答缺少 E2E-SUMMARY'),
      direct_cause: point(final, '输出只保留文字统计'), root_cause: point(requirement, '已加载输出格式要求，后续未执行'),
      additional_points: [{kind: 'requirement', ...point(requirement, '明确要求' + summary + '摘要')}]},
    evidence: [{event_id: requirement.event_id, quote: requirementQuote, explanation: '固定 Skill 的明确要求'},
      {event_id: final.event_id, quote: answerQuote, explanation: '实际回答只给文字统计'}],
    fix: {actions: [{dimension: 'skill', action: '追加独立 Step ' + step + '，明确从脚本 JSON 提取' + summary + '并检查 E2E-SUMMARY'}],
      verification: '保留原始证据，回答追加同源' + summary + '摘要'}};
  return [
    ['platform_write', {path: 'candidates.json', content: JSON.stringify([candidate])}],
    ['platform_publish', {phase: 'scan'}],
    ['platform_write', {path: 'candidates.json', content: JSON.stringify([{...candidate, confirmed: true, disposition: {status: 'reported'}}])}],
    ['platform_write', {path: 'output.json', content: JSON.stringify([{step_index: final.step_index, event_id: final.event_id, fm_list: [finding]}])}],
    ['platform_publish', {phase: 'review'}], ['platform_publish', {phase: 'verify'}],
  ];
}

export function candidateReply(prompt, original, constraints, files, summary) {
  assert.match(prompt, /Propose a revised Agent Skill that addresses these recorded findings/);
  const input = JSON.parse(prompt.trim().split('\n').at(-1));
  assert.deepEqual(input.original, original);
  assert.equal(input.findings.length, 1);
  assert.equal(input.constraints, constraints);
  return { content: JSON.stringify({ summary, files }) };
}

export async function loadDiagnosisCandidate(ctx, { name, version, diagnosisId, sourcePoints, id, baseFiles, expectedFiles }) {
  const route = '/v1/projects/default/optimization/skill-workbench/skills/' + encodeURIComponent(name) + '/optimizations';
  // Workflow candidates retain their diagnoses on individual findings, while direct proposals have one diagnosis.
  const recordsPath = route + '?' + new URLSearchParams({ version: String(version), ...(!sourcePoints && { diagnosisId }) });
  const { records } = await ctx.request(recordsPath);
  assert.equal(records.length, 1);
  const [record] = records;
  assert.equal(record.id, id);
  if (sourcePoints) {
    assert.deepEqual(record.workflow.points.map(({ diagnosisId, findingIndex }) => ({ diagnosisId, findingIndex })), sourcePoints);
  } else {
    assert.ok(diagnosisId);
    assert.equal(record.sourceDiagnosisId, diagnosisId);
  }
  assert.equal(record.status, 'pending_retest');
  assert.deepEqual(record.diff, [{ path: 'SKILL.md', before: baseFiles['SKILL.md'], after: expectedFiles['SKILL.md'] }]);
  assert.equal(record.verification.blockingFindings, 0);
  assert.deepEqual(record.verification.missingReferences, []);

  const zip = await ctx.apiResponse(route + '?' + new URLSearchParams({ version: String(version), downloadCandidate: id }));
  assert.equal(zip.status, 200);
  assert.match(zip.headers.get('content-type'), /application\/zip/);
  // Read the archive in memory. The native run must consume the actual candidate package.
  const files = JSON.parse(execFileSync('python3', ['-I', '-c', [
    'import io, json, sys, zipfile',
    'with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as archive:',
    '    print(json.dumps({name: archive.read(name).decode("utf8") for name in archive.namelist()}))',
  ].join('\n')], { input: Buffer.from(await zip.arrayBuffer()), encoding: 'utf8' }));
  assert.deepEqual(files, expectedFiles);
  return { record, recordsPath, files };
}

export async function compileWeb(directory, context) {
  const workspace = await mkdtemp(join(tmpdir(), 'agent-insight-web-build-'));
  try {
    const port = await freePort();
    const web = await prepareWeb(workspace, 'http://127.0.0.1:' + port, join(workspace, 'build.log'));
    await mkdir(directory, { recursive: true });
    const archive = join(directory, 'compiled.tar.gz');
    await run('tar', ['-czf', archive, '--exclude=.next/cache', '-C', web, '.next']);
    const buildId = (await readFile(join(web, '.next/BUILD_ID'), 'utf8')).trim();
    assert.match(buildId, /^[a-zA-Z0-9_-]{1,128}$/);
    const build = { ...context, port, buildId, digest: await sha256(archive) };
    await writeJson(join(directory, 'context.json'), build);
    return build;
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

export async function verifyWeb(directory, context) {
  const build = JSON.parse(await readFile(join(directory, 'context.json'), 'utf8'));
  for (const key of ['revision', 'runId', 'attempt']) assert.equal(build[key], context[key], 'Wrong build ' + key);
  assert.ok(Number.isInteger(build.port) && build.port >= 1024 && build.port <= 65535);
  const archive = join(directory, 'compiled.tar.gz');
  assert.equal(await sha256(archive), build.digest, 'Corrupt Web archive');
  return { ...build, archive };
}

async function prepareWeb(workspace, apiUrl, log, prebuilt) {
  const trackedPaths = (...flags) => execFileSync('git',
    ['ls-files', '-z', ...flags, '--', 'apps/web', 'packages', 'package.json', 'package-lock.json'],
    { cwd: projectRoot, encoding: 'utf8' }).split('\0').filter(Boolean);
  const deletedPaths = new Set(trackedPaths('--deleted'));
  const source = join(workspace, 'web-source');
  for (const path of trackedPaths()) {
    if (deletedPaths.has(path)) continue;
    const target = join(source, path);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(join(projectRoot, path), target);
  }
  const web = join(source, 'apps/web');
  if (prebuilt) {
    await symlink(join(projectRoot, 'apps/web/node_modules'), join(web, 'node_modules'), 'junction');
    await run('tar', ['-xzf', prebuilt.archive, '-C', web]);
    assert.equal((await readFile(join(web, '.next/BUILD_ID'), 'utf8')).trim(), prebuilt.buildId);
    return web;
  }
  await cp(join(projectRoot, 'apps/web/node_modules'), join(web, 'node_modules'),
    { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
  const process = serverProcess(['node_modules/next/dist/bin/next', 'build'], web,
    { ...safeEnv, AGENT_INSIGHT_API_URL: apiUrl, NEXT_TELEMETRY_DISABLED: '1' }, log);
  const [code] = await once(process.child, 'exit');
  await process.close();
  if (code !== 0) {
    const logTail = (await readFile(log, 'utf8')).trimEnd().split('\n').slice(-30).join('\n');
    assert.fail('Web production build failed. Log: ' + log + '\n' + logTail);
  }
  return web;
}

async function prepareGrading(env, bundlePath) {
  try {
    const { stdout } = await run(process.execPath, ['--import', 'tsx', 'test/support/core-e2e/grading-preflight.mjs',
      ...(bundlePath ? [bundlePath] : [])],
      { cwd: projectRoot, env, timeout: 210_000 });
    assert.match(stdout.trim(), /^sha256:[a-f0-9]{64}$/);
    return stdout.trim();
  } catch (error) {
    const code = error.stdout?.trim();
    throw new Error(gradingErrors.has(code) ? code : 'VERIFIER_PREFLIGHT_FAILED');
  }
}

// Use the bootstrap identity so the probe does not appear in the browser user's experiments.
async function verifyGrading(apiUrl, token) {
  let failure = 'VERIFIER_FIXTURE_FAILED';
  async function request(path, status = 200, body, retry = true) {
    const response = await fetch(apiUrl + '/v1/projects/default' + path, {
      method: status === 200 ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(45_000),
      headers: { Authorization: 'Bearer ' + token, ...(body && { 'Content-Type': 'application/json' }),
        ...(status !== 200 && { 'Idempotency-Key': randomUUID() }) },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    if (response.status === 503 && data.code === 'TRACE_IMPORT_PENDING' && retry) return request(path, status, body, false);
    if (response.status !== status) throw new Error(gradingErrors.has(data.code) ? data.code : failure);
    return data;
  }
  try {
    const imported = await request('/observation/traces/imports', 201, {
      format: 'agent-insight.trace-bundle', version: 1, rootExecutionId: 'grading-probe',
      executions: [{ execution: { id: 'grading-probe', query: 'probe', timestamp: new Date().toISOString() },
        session: { interactions: [{ role: 'assistant', name: 'Answer', content: 'ok' }] } }],
    });
    const trace = await request('/observation/traces/' + imported.rootExecutionId);
    const { spanId } = trace.spans.find(span => span.name === 'Answer');
    const { id, revision, digest } = await request('/evaluation/datasets', 201, {
      name: 'CI probe', cases: [{ id: 'probe', input: 'probe', expectedOutput: 'ok' }],
    });
    const experiment = await request('/evaluation/experiments', 201, { name: 'CI probe', plan: {
      mode: 'score_only', dataset: { id, revision, digest },
      evaluators: [{ key: 'preset-text-exact-match', version: '1.0.0' }],
      evidence: [{ caseId: 'probe', traceId: trace.traceId, revision: trace.revision, spanId }],
    } });
    failure = 'VERIFIER_TRIAL_FAILED';
    const path = '/evaluation/experiments/' + experiment.id;
    const job = await request(path + '/runs', 202);
    const report = await poll(() => request(path + '/report'),
      row => ['completed', 'failed', 'cancelled'].includes(row.job?.state), { timeoutMs: 45_000 });
    assert.equal(report.job.state, 'completed');
    failure = 'VERIFIER_RESULT_INVALID';
    assert.equal(report.job.id, job.id);
    assert.equal(report.results[0].score, 100);
    const [saved] = (await request(path)).results;
    assert.ok(saved.id && saved.evidence?.gradingTrialId);
    assert.equal(saved.score, 100);
    return { score: saved.score, trialId: saved.evidence.gradingTrialId };
  } catch (error) {
    throw new Error(gradingErrors.has(error.message) ? error.message : failure);
  }
}

export async function createCoreSuite(t) {
  const artifactPath = resolve(process.env.CORE_E2E_ARTIFACTS ?? join(tmpdir(), 'agent-insight-core-e2e'));
  await mkdir(artifactPath, { recursive: true, mode: 0o700 });
  const artifacts = await mkdtemp(join(artifactPath, 'run-'));
  const workspace = await mkdtemp(join(tmpdir(), 'agent-insight-e2e-runtime-'));
  t.diagnostic('Evidence: ' + artifacts);
  const git = (...args) => execFileSync('git', args, { cwd: projectRoot, encoding: 'utf8' }).trim();
  await writeJson(join(artifacts, 'run.json'), {
    revision: git('rev-parse', 'HEAD'), dirtyWorkingTree: Boolean(git('status', '--porcelain')),
    modelMode: 'local-protocol-fixture',
  });
  let webService;
  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      try { await webService?.close(); }
      finally { await rm(workspace, { recursive: true, force: true }); }
    }
  });
  const prebuilt = process.env.CORE_E2E_WEB_BUILD && await verifyWeb(process.env.CORE_E2E_WEB_BUILD, {
    revision: git('rev-parse', 'HEAD'), runId: process.env.ATOMGIT_RUN_ID, attempt: Number(process.env.ATOMGIT_RUN_ATTEMPT || 1),
  });
  const backendPort = prebuilt?.port ?? await freePort();
  const webPort = await freePort();
  const apiUrl = 'http://127.0.0.1:' + backendPort;
  const origin = 'http://127.0.0.1:' + webPort;
  const binary = openCodeBinary();
  const nativeVersion = execFileSync(binary, ['--version'], { cwd: workspace,
    env: { ...safeEnv, HOME: workspace, OPENCODE_DISABLE_AUTOUPDATE: 'true' }, encoding: 'utf8', timeout: 10_000 }).trim();
  assert.match(nativeVersion, /\bv?2\./, 'The core E2E suite requires OpenCode v2');
  const release = join(workspace, 'installers');
  await mkdir(release);
  await run(process.execPath, ['deploy/collectors/build-opencode.mjs', release], { cwd: projectRoot, timeout: 35_000 });
  const web = await prepareWeb(workspace, apiUrl, join(artifacts, 'web-build.log'), prebuilt);
  webService = serverProcess(['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(webPort)],
    web, { ...safeEnv, AGENT_INSIGHT_API_URL: apiUrl, NEXT_TELEMETRY_DISABLED: '1' }, join(artifacts, 'web.log'));
  await healthy(origin + '/login', webService);
  const { chromium } = await import('playwright');
  const executablePath = process.env.CORE_E2E_CHROME_PATH;
  const channel = process.env.CORE_E2E_CHROME_CHANNEL ?? 'chrome';
  browser = await chromium.launch(executablePath ? { executablePath } : { channel });
  const clickhouseBinary = process.env.E2E_CLICKHOUSE_BINARY;
  if (clickhouseBinary) accessSync(clickhouseBinary, constants.X_OK);
  return async (id, scenario) => {
    const root = join(workspace, id);
    const logs = join(artifacts, id);
    const workingDirectory = join(root, 'workspace');
    const home = join(root, 'home');
    const configDir = join(home, '.config', 'opencode');
    const configPath = join(configDir, 'opencode.json');
    await Promise.all([workingDirectory, configDir, logs].map(directory => mkdir(directory, { recursive: true, mode: 0o700 })));
    const stack = 'core-e2e-' + randomUUID().slice(0, 12);
    const compose = (...args) => run('docker', ['compose', '-p', stack,
      '-f', 'deploy/compose/observation-acceptance.yaml', ...args],
    { cwd: projectRoot, timeout: 75_000, env: { ...process.env, TEST_ANALYTICAL_PORT: '' } });
    const stages = [];
    const token = randomUUID() + randomUUID();
    const username = 'e2e-owner';
    const password = 'e2e-' + randomUUID();
    const faultDistribution = id === '005' ? join(root, 'fault-release') : undefined;
    let clickhouse;
    let backend;
    let browserContext;
    let model;
    let result = 'FAIL';
    let errorMessage;
    const evidence = (name, data) => {
      assert.match(name, /^[a-zA-Z0-9_.-]+$/);
      return writeJson(join(logs, name.endsWith('.json') ? name : name + '.json'), data);
    };
    try {
      model = await modelFixture();
      await writeJson(configPath, nativeConfig(model.origin));
      let analyticalUrl;
      if (clickhouseBinary) {
        clickhouse = await startClickHouse(join(root, 'clickhouse'), join(logs, 'clickhouse.log'), resolve(clickhouseBinary));
        analyticalUrl = clickhouse.origin;
      } else {
        await compose('up', '-d', '--wait', '--wait-timeout', '55', 'clickhouse');
        const { stdout: analytical } = await compose('port', 'clickhouse', '8123');
        analyticalUrl = 'http://' + analytical.trim();
      }
      const runtimeEnv = { ...safeEnv, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, '.config'),
        XDG_DATA_HOME: join(home, '.local', 'share'), XDG_STATE_HOME: join(home, '.local', 'state'), XDG_CACHE_HOME: join(home, '.cache'),
        OPENCODE_CONFIG_DIR: configDir, OPENCODE_DISABLE_MODELS_FETCH: 'true', OPENCODE_DISABLE_AUTOUPDATE: 'true',
        OPENCODE_DISABLE_DEFAULT_PLUGINS: 'true', OPENCODE_DISABLE_CLAUDE_CODE: 'true',
        AGENT_INSIGHT_HOME: join(home, '.agent-insight') };
      if (faultDistribution) {
        await cp(new URL('./005/release/', import.meta.url), faultDistribution, { recursive: true });
      }
      const env = {
        ...runtimeEnv, API_PORT: String(backendPort), API_HOST: '127.0.0.1', PLATFORM_BOOTSTRAP_TOKEN: token,
        PLATFORM_ARTIFACT_DIRECTORY: join(root, 'artifacts'), WORKER_FALLBACK_MS: '250',
        CLICKHOUSE_URL: analyticalUrl, SQLITE_PATH: join(root, 'platform.sqlite3'),
        PLATFORM_LOCAL_ACCOUNT: '1', PLATFORM_LOCAL_ACCOUNT_ADMIN: username, PLATFORM_LOCAL_ACCOUNT_PASSWORD: password,
        PLATFORM_PUBLIC_URL: origin,
        PLATFORM_INSTALL_ARTIFACT_DIRECTORY: release,
        PLATFORM_SETTINGS_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
        EVALUATION_OPENCODE_BINARY: binary, EVALUATION_OPENCODE_CONFIG: configPath, EVALUATION_OPENCODE_MODEL: 'fixture/' + fixtureModel,
        ...(id === '004' && { EVALUATION_BENCHMARK_MOCK: '1' }),
        ...(faultDistribution && { PLATFORM_FAULT_DISTRIBUTION_DIRECTORY: faultDistribution }),
      };
      const migration = serverProcess(['--import', 'tsx', 'apps/server/src/bootstrap/migrate-observation.ts'], projectRoot, env,
        join(logs, 'migration.log'));
      const [migrationCode] = await once(migration.child, 'exit');
      await migration.close();
      assert.equal(migrationCode, 0, 'Migration failed. Log: ' + migration.log);
      const apiEnv = { ...env, ...gradingEnv };
      const bundlePath = gradingCases.has(id) && process.env.CORE_E2E_GRADING === 'process' && join(root, 'verifier.mjs');
      const gradingId = gradingCases.has(id) && await prepareGrading(apiEnv, bundlePath);
      const entry = bundlePath ? ['--experimental-test-module-mocks', 'test/support/core-e2e/process-api.mjs', bundlePath]
        : ['apps/server/src/bootstrap/http.ts'];
      backend = serverProcess(['--import', 'tsx', ...entry], projectRoot,
        apiEnv, join(logs, 'api.log'));
      await healthy(apiUrl + '/ready', backend);
      if (gradingId) {
        const { score, trialId } = await verifyGrading(apiUrl, token);
        t.diagnostic(id + (bundlePath ? ' process verifier ' : ' Docker verifier ') + gradingId + ' persisted score ' + score);
        await evidence('grading', bundlePath
          ? { mode: 'process', bundleDigest: gradingId, score, trialId }
          : { mode: 'docker', imageId: gradingId, score, trialId });
      }
      browserContext = await browser.newContext({ locale: 'zh-CN' });
      const page = await browserContext.newPage();
      page.setDefaultTimeout(15_000);
      const apiResponse = async (path, options = {}) => {
        assert.ok(path.startsWith('/') && !path.startsWith('//'), 'Requests must stay on the isolated E2E platform');
        const { method = 'GET', body, headers = {}, status = 200 } = options;
        const multipart = body instanceof FormData;
        const cookie = (await browserContext.cookies(origin)).map(({ name, value }) => name + '=' + value).join('; ');
        const response = await fetch(origin + path, { method, redirect: 'manual', signal: AbortSignal.timeout(20_000),
          headers: { Origin: origin, ...(cookie && { Cookie: cookie }),
            ...(body !== undefined && !multipart && { 'Content-Type': 'application/json' }), ...headers },
          body: body === undefined || multipart ? body : JSON.stringify(body) });
        if (status !== null) assert.equal(response.status, status,
          path + ' returned HTTP ' + response.status + ' ' + (response.ok ? '' : (await response.clone().text()).slice(0, 900)));
        return response;
      };
      const request = async (path, options) => {
        const response = await apiResponse(path, options);
        return response.status === 204 ? undefined : response.headers.get('content-type')?.includes('json') ? response.json() : response.text();
      };
      const login = async () => {
        await page.goto(origin + '/login');
        await page.locator('input[autocomplete=username]').fill(username);
        await page.locator('input[type=password]').fill(password);
        const form = page.locator('form').filter({ has: page.locator('input[type=password]') });
        await form.getByRole('button', { name: /登录|Sign In/i }).click();
        await page.waitForURL(url => url.pathname !== '/login');
        const stored = await browserContext.cookies(origin);
        assert.ok(stored.some(item => item.name === 'ai_account_session'));
      };
      const installOpenCode = async () => {
        const platform = process.platform === 'darwin' ? 'macos' : 'linux';
        const path = '/v1/platform/installers/standard?platform=' + platform + '&frameworks=opencode';
        const { apiKey, username: owner, frameworks } = await request(path, { method: 'POST' });
        assert.equal(owner, username);
        assert.ok(frameworks[platform].includes('opencode'));
        const script = await request(path, { headers: { Authorization: 'Bearer ' + apiKey } });
        const installer = join(root, 'install-opencode.sh');
        await writeFile(installer, script, { mode: 0o600 });
        // 安装脚本靠 PATH 或 DEVICE_OPENCODE_BINARY 判断 OpenCode 主版本。测试用绝对路径
        // 运行 2.x 且 PATH 里没有 opencode，不传这个路径就会探测失败装成 1.x 插件。
        await run('bash', [installer], { env: { ...runtimeEnv, DEVICE_OPENCODE_BINARY: binary }, cwd: workingDirectory, timeout: 20_000 });
        const local = await readFile(join(runtimeEnv.AGENT_INSIGHT_HOME, '.env'), 'utf8');
        assert.ok(local.includes('AGENT_INSIGHT_API_KEY=' + apiKey) && local.includes('AGENT_INSIGHT_PLATFORM_URL=' + origin));
        await stat(join(configDir, 'plugins', 'opencode-collector.js'));
        return { env: runtimeEnv, configDir, configPath, apiKey };
      };
      const runOpenCode = async (args, { cwd = workingDirectory, env = runtimeEnv, timeoutMs = toolTimeout } = {}) => {
        try {
          const command = args[0] === 'run' && !args.includes('--standalone')
            ? ['run', '--standalone', ...args.slice(1)] : args;
          const pending = run(binary, command, { cwd, env, timeout: timeoutMs, maxBuffer: 12 * 1024 ** 2 });
          pending.child.stdin.end();
          const { stdout, stderr } = await pending;
          return { stdout, stderr, code: 0 };
        } catch (error) {
          if (typeof error.code !== 'number') throw error;
          return { stdout: error.stdout, stderr: error.stderr, code: error.code };
        }
      };
      const stage = async (name, perform) => {
        const entry = { name, status: 'RUNNING' };
        stages.push(entry);
        const begin = Date.now();
        try {
          const details = await perform();
          Object.assign(entry, { status: 'PASS', details });
          return details;
        } catch (error) {
          Object.assign(entry, { status: error.code === 'CORE_E2E_BLOCKED' ? 'BLOCKED' : 'FAIL', error: error.message });
          throw error;
        } finally {
          entry.elapsedMs = Date.now() - begin;
          await evidence('stages', stages);
        }
      };
      await scenario({
        root, projectRoot, page, browserContext, origin, username, password, workspace: workingDirectory,
        modelOrigin: model.origin, modelName: fixtureModel, modelId: 'fixture/' + fixtureModel,
        authorization: 'Bearer ' + token, request, apiResponse, stage, poll, evidence,
        login, installOpenCode, runOpenCode, opencodeBinary: binary, runtimeEnv, setModelHandler: model.setHandler, apiUrl,
      });
      assert.deepEqual(model.evidence().errors, [], 'Unexpected model fixture calls');
      result = 'PASS';
    } catch (error) {
      result = error.code === 'CORE_E2E_BLOCKED' ? 'BLOCKED' : 'FAIL';
      errorMessage = error.message;
      throw error;
    } finally {
      await writeJson(join(logs, 'result.json'), { id, result, error: errorMessage, stages, model: model?.evidence(), nativeVersion });
      const results = await Promise.allSettled([browserContext?.close(), backend?.close(), model?.close()]);
      if (clickhouseBinary) await clickhouse?.close();
      else await compose('down', '--volumes', '--timeout', '4');
      for (const cleanup of results) if (cleanup.status === 'rejected') throw cleanup.reason;
    }
  };
}
