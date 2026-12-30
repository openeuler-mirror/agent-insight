import { encodeTeamHistory } from '../../../extensions/observation/agent-runtimes/jiuwen/team-history.ts';
import { createEvaluationCommandHandler } from '../../../apps/client/src/handlers/evaluation-execution.ts';
import { evaluatorResponse, skillCall } from '../../support/evaluator-model.mjs';
import { strict as assert } from 'node:assert';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { createServer as createHttpServer, request as requestHttp } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import WebSocket, { WebSocketServer } from 'ws';
import { createFilesystemArtifactStore } from '../../../packages/core/foundation/storage/adapters/artifacts/filesystem/index.ts';
import { readCaseDiagnosisContext } from '../../../packages/core/diagnosis/interfaces/case-diagnosis-context.ts';
import { deviceCommandReadyOperation } from '../../../packages/core/foundation/device-protocol/schemas/socket.ts';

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
  async function stop() {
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
  }
  t.after(stop);
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (process.exitCode !== null || process.signalCode !== null) break;
    try {
      if ((await fetch(origin + '/health', { signal: AbortSignal.timeout(1000) })).ok) return { origin, log: () => output, stop };
    } catch {
      // The process can still be binding its socket.
    }
    await delay(100);
  }
  throw new Error('The platform did not become healthy\n' + output);
}

function openDeviceSocket(t, origin, route, credential) {
  const socket = new WebSocket(origin.replace(/^http/, 'ws') + route, {
    headers: { Authorization: 'Bearer ' + credential }, handshakeTimeout: 5000,
  });
  socket.on('error', () => {});
  t.after(() => socket.terminate());
  const status = new Promise((resolve, reject) => {
    socket.once('open', () => resolve(101));
    socket.once('unexpected-response', (_request, response) => {
      response.resume();
      resolve(response.statusCode);
      socket.terminate();
    });
    socket.once('error', reject);
  });
  return { socket, status };
}

async function pushedCommand(socket, timeout, capabilities = [{ type: 'evaluation.execute', version: '5' }]) {
  const received = once(socket, 'message', { signal: AbortSignal.timeout(timeout) });
  socket.send(JSON.stringify({ type: 'READY', capabilities }));
  const [data] = await received;
  const frame = JSON.parse(data.toString());
  assert.equal(frame.type, 'COMMAND');
  return frame.command;
}

async function deviceWebSocketProxy(t, origin, commandsPath) {
  const socketServer = new WebSocketServer({ noServer: true });
  const counts = { upgrades: 0, polls: 0, ready: 0, acks: 0, results: 0, httpAcks: 0, httpResults: 0 };
  let lastCommand;
  let connectedDevice;
  const proxy = createHttpServer((req, res) => {
    if (req.method === 'GET' && req.url === commandsPath) {
      counts.polls++;
      res.writeHead(405, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 'POLL_DISABLED_IN_TEST' }));
      return;
    }
    const devicePath = commandsPath.slice(0, -'/commands'.length);
    if (req.method === 'PUT' && req.url.startsWith(commandsPath + '/') && req.url.endsWith('/ack')) counts.httpAcks++;
    if (req.method === 'POST' && req.url === devicePath + '/inbox') counts.httpResults++;
    const remote = requestHttp(new URL(req.url, origin), { method: req.method, headers: req.headers }, response => {
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
    });
    remote.on('error', () => res.destroy());
    req.pipe(remote);
  });
  proxy.on('upgrade', (req, socket, head) => {
    const upstream = new WebSocket(new URL(req.url, origin.replace(/^http/, 'ws')), {
      headers: { Authorization: req.headers.authorization },
    });
    upstream.on('error', () => socket.destroy());
    upstream.on('close', () => socket.destroy());
    socket.on('error', () => upstream.terminate());
    socket.on('close', () => upstream.terminate());
    upstream.once('open', () => socketServer.handleUpgrade(req, socket, head, device => {
      counts.upgrades++;
      connectedDevice = device;
      device.on('error', () => upstream.terminate());
      device.on('message', (data, binary) => {
        if (!binary) {
          const { type, operation, payload } = JSON.parse(data.toString());
          if (type === 'READY' || (type === 'REQUEST' && operation === deviceCommandReadyOperation && payload?.lane === 'standard')) counts.ready++;
          if (type === 'ACK') counts.acks++;
          if (type === 'RESULT') counts.results++;
        }
        if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary });
      });
      upstream.on('message', (data, binary) => {
        if (!binary && JSON.parse(data.toString()).type === 'COMMAND') lastCommand = data;
        if (device.readyState === WebSocket.OPEN) device.send(data, { binary });
      });
    }));
  });
  const sockets = new Set();
  proxy.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    socketServer.close();
    return new Promise(resolve => proxy.close(resolve));
  });
  return { origin: 'http://127.0.0.1:' + proxy.address().port, counts,
    replayCommand() {
      assert.ok(lastCommand);
      assert.equal(connectedDevice?.readyState, WebSocket.OPEN);
      connectedDevice.send(lastCommand, { binary: false });
    },
  };
}

async function waitForDeviceReady(proxy, minimum, timeout = 8000) {
  const abort = AbortSignal.timeout(timeout);
  while (proxy.counts.ready < minimum) await delay(50, undefined, { signal: abort });
}

const parcelTurns = [
  { id: 'remember', input: 'Remember parcel K17.', expectedOutput: 'Parcel K17 recorded.', expectation: { outputMatch: 'exact' } },
  { id: 'recall', input: 'Which parcel did I give you?', expectedOutput: 'K17', expectation: { outputMatch: 'exact' } },
];
const isolatedSkillPrompt = 'Check whether the fixture-only skill is available.';
const nativeDevicePrompt = 'Delegate a read of local-device-evidence.txt to the explore subagent and summarize its evidence.';
const nativeDeviceAnswer = 'Device evidence confirmed';
const nativeChildPrompt = 'Inspect native device evidence in the configured workspace.';
const nativeEvidence = 'The local device reports order A-1024 shipped.';

function nativeDeviceReply(input, evidencePath, stages) {
  const user = input.messages.find(message => message.role === 'user');
  const text = typeof user?.content === 'string' ? user.content : JSON.stringify(user?.content ?? '');
  const child = text.includes(nativeChildPrompt);
  if (!child && !text.includes(nativeDevicePrompt)) return;
  const tools = (input.tools ?? []).map(tool => tool.function).filter(Boolean);
  const replies = input.messages.filter(message => message.role === 'tool');
  const tool = tools.find(item => child ? item.name === 'read' : ['task', 'subagent'].includes(item.name));
  if (!tool && replies.length === 0) return { role: 'assistant', content: nativeDeviceAnswer };
  if (replies.length > 0) {
    assert.ok(JSON.stringify(replies).includes(nativeEvidence), 'Missing the device file contents in model tool evidence');
    stages.push(child ? 'child-answer' : 'parent-answer');
    return { role: 'assistant', content: child ? nativeEvidence : nativeDeviceAnswer };
  }
  const parameters = child
    ? { filePath: evidencePath, file_path: evidencePath, path: evidencePath, offset: 1, limit: 10 }
    : { description: 'Read local device evidence', prompt: nativeChildPrompt + ' Read ' + evidencePath,
      subagent_type: 'explore', subagentType: 'explore', agent: 'explore', subagent: 'explore', name: 'explore',
      agentName: 'explore', agent_name: 'explore', task_id: '', command: '' };
  const args = Object.fromEntries(Object.entries(parameters).filter(([name]) => Object.hasOwn(tool.parameters?.properties ?? {}, name)));
  for (const name of tool.parameters?.required ?? []) assert.ok(Object.hasOwn(args, name), 'Missing fixture tool argument ' + name);
  stages.push(child ? 'child-read' : 'parent-task');
  return { role: 'assistant', content: null, tool_calls: [
    { index: 0, id: 'native_device_' + stages.length, type: 'function', function: { name: tool.name, arguments: JSON.stringify(args) } },
  ] };
}

function workbenchSkillReply(input) {
  if (!input.messages.some(message => message.role === 'system' &&
    String(message.content).includes('must load the "watch-order-skill" Skill'))) return;
  const loaded = input.messages.find(message => message.role === 'tool');
  if (loaded) {
    assert.match(JSON.stringify(loaded.content), /Use the (current|revised) order record/);
    return { role: 'assistant', content: 'Shipped' };
  }
  assert.ok(input.tools.some(tool => tool.function.name === 'skill'));
  return { role: 'assistant', content: null, tool_calls: [{ index: 0, id: 'load_order_skill', type: 'function',
    function: { name: 'skill', arguments: JSON.stringify({ id: 'watch-order-skill' }) } }] };
}

async function startModelFixture(t, directory) {
  const requests = [];
  const nativeStages = [];
  const nativeWorkspace = join(directory, 'device-workspace');
  await mkdir(nativeWorkspace);
  const evidencePath = join(nativeWorkspace, 'local-device-evidence.txt');
  await writeFile(evidencePath, nativeEvidence, { mode: 0o600 });
  let releaseHold;
  const holdClosed = new Promise(resolve => { releaseHold = resolve; });
  let heldResume = false;
  const server = createHttpServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const input = JSON.parse(Buffer.concat(chunks).toString());
      if (req.url !== '/v1/chat/completions' || !['test', 'selected'].includes(input.model)) {
        res.writeHead(404).end();
        return;
      }
      requests.push(input);
      if (input.messages.some(message => message.role === 'user' && message.content === 'Fail the first case.')) {
        res.writeHead(400).end();
        return;
      }
      if (input.messages.some(message => message.role === 'user' && message.content === 'Hold this evaluation open.')) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.on('close', releaseHold);
        res.write(': waiting for cancellation\n\n');
        return;
      }
      if (!heldResume && input.messages.some(message => message.role === 'user' && message.content === 'Complete the resumed case.')) {
        heldResume = true;
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(': waiting for lease takeover\n\n');
        return;
      }
      const lastUser = input.messages.filter(message => message.role === 'user').at(-1);
      const parcel = parcelTurns.find(turn => turn.input === lastUser?.content);
      if (parcel?.id === 'recall') {
        assert.ok(input.messages.some(message => message.role === 'assistant' && message.content === parcelTurns[0].expectedOutput));
      }
      const tryIsolatedSkill = lastUser?.content === isolatedSkillPrompt && !input.messages.some(message => message.role === 'tool');
      const message = tryIsolatedSkill ? { role: 'assistant', content: null, tool_calls: [{
        index: 0, id: 'isolated_skill', type: 'function', function: { name: 'skill', arguments: JSON.stringify({ id: 'fixture-only' }) },
      }] } : parcel ? { role: 'assistant', content: parcel.expectedOutput } : workbenchSkillReply(input) ?? nativeDeviceReply(input, evidencePath, nativeStages) ?? { role: 'assistant', content: 'Shipped' };
      const finish = message.tool_calls ? 'tool_calls' : 'stop';
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const [delta, finish_reason] of [[message, null], [{}, finish]]) {
        res.write('data: ' + JSON.stringify({
          id: 'experiment-fixture-' + requests.length, object: 'chat.completion.chunk', model: input.model,
          choices: [{ index: 0, delta, finish_reason }],
        }) + '\n\n');
      }
      res.end('data: [DONE]\n\n');
    } catch (error) {
      if (!res.headersSent) res.writeHead(400);
      res.end(JSON.stringify({ error: { message: error.message } }));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(() => resolve()));
  });
  const configPath = join(directory, 'runtime-fixture.json');
  const providers = {
    fixture: {
      package: '@opencode/ai/providers/openai-compatible',
      settings: { baseURL: 'http://127.0.0.1:' + server.address().port + '/v1', apiKey: 'fixture-only' },
      models: {
        test: { name: 'Test', limit: { context: 8192, output: 512 } },
        selected: { name: 'Selected', limit: { context: 8192, output: 512 } },
      },
    },
  };
  await writeFile(configPath, JSON.stringify({ providers }), { mode: 0o600 });
  const nativeHome = join(directory, 'device-home');
  const nativeConfig = join(nativeHome, '.config', 'opencode');
  const nativeConfigPath = join(nativeConfig, 'opencode.json');
  const pluginDirectory = join(nativeConfig, 'plugins');
  await mkdir(pluginDirectory, { recursive: true, mode: 0o700 });
  const assets = join(directory, 'device-collector');
  await mkdir(assets);
  execFileSync(process.execPath, ['deploy/collectors/build-opencode.mjs', assets], { cwd: root, encoding: 'utf-8', timeout: 20_000 });
  await copyFile(join(assets, 'opencode-collector.js'), join(pluginDirectory, 'opencode-collector.js'));
  await writeFile(nativeConfigPath, JSON.stringify({ providers, permissions: [
    { action: 'read', resource: '*', effect: 'allow' },
    { action: 'task', resource: '*', effect: 'allow' },
    { action: 'subagent', resource: '*', effect: 'allow' },
  ] }), { mode: 0o600 });
  return { configPath, requests, holdClosed, nativeConfigPath, nativeHome, nativeWorkspace, nativeStages, baseUrl: providers.fixture.settings.baseURL };
}

function deviceOpenCodeEnv(binary, runtime) {
  return {
    HOME: runtime.nativeHome, USERPROFILE: runtime.nativeHome,
    XDG_CONFIG_HOME: join(runtime.nativeHome, '.config'), XDG_DATA_HOME: join(runtime.nativeHome, '.local', 'share'),
    XDG_STATE_HOME: join(runtime.nativeHome, '.local', 'state'), XDG_CACHE_HOME: join(runtime.nativeHome, '.cache'),
    OPENCODE_CONFIG_DIR: join(runtime.nativeHome, '.config', 'opencode'), OPENCODE_TEST_HOME: runtime.nativeHome,
    OPENCODE_DISABLE_DEFAULT_PLUGINS: 'true', OPENCODE_DISABLE_CLAUDE_CODE: 'true',
    OPENCODE_DISABLE_MODELS_FETCH: 'true', OPENCODE_DISABLE_AUTOUPDATE: 'true',
    DEVICE_OPENCODE_WORKING_DIRECTORY: runtime.nativeWorkspace,
    DEVICE_OPENCODE_BINARY: binary, DEVICE_OPENCODE_CONFIG: runtime.nativeConfigPath,
    DEVICE_OPENCODE_MODEL: 'fixture/test', DEVICE_OPENCODE_AGENT: 'build',
  };
}

test('experiment execution and scores are reproducible across two platform instances', { timeout: 360_000 }, async t => {
  const engine = process.env.TEST_TRANSACTIONAL ?? 'postgresql';
  assert.ok(['postgresql', 'opengauss'].includes(engine));
  if (engine === 'opengauss') assert.ok(process.env.TEST_OPENGAUSS_ARCHIVE, 'Provide the local openGauss Lite package');
  const project = 'experiments-st-' + randomUUID().slice(0, 12);
  const composeEnv = { ...process.env, TEST_TRANSACTION_PORT: '', TEST_ANALYTICAL_PORT: '' };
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
    [engine === 'opengauss' ? 'OPENGAUSS_URL' : 'POSTGRESQL_URL']: engine === 'postgresql' ? 'postgresql://omm@' + database + '/postgres' : 'postgresql://obs_test:AcceptanceOnly9-@' + database + '/observation',
    CLICKHOUSE_URL: 'http://' + analytical, CLICKHOUSE_DATABASE: 'default', CLICKHOUSE_USER: '', CLICKHOUSE_PASSWORD: '',
    PROJECT_ID: 'default', PLATFORM_BOOTSTRAP_TOKEN: token, API_HOST: '127.0.0.1', PLATFORM_LOG_DIRECTORY: '', WORKER_LEASE_MS: '6000',
    DIAGNOSIS_ANALYZER_REGISTRY: join(root, 'test/support/ordinary-experiment-diagnosis.json'),
    DIAGNOSIS_DEFAULT_ANALYZER_KEY: 'case-evidence',
    EVALUATION_CUSTOM_EVALUATOR_MOCK: '0', EVALUATION_EXPERIMENT_FEEDBACK_MOCK: '0', EVALUATION_CONFIGURATION_MOCK: '0',
    EVALUATION_BATCH_MOCK: '0', EVALUATION_WORKBENCH_MOCK: '0', OPTIMIZATION_WORKSPACE_MOCK: '0',
    PLATFORM_ARTIFACT_DIRECTORY: await mkdtemp(join(tmpdir(), 'agent-insight-experiments-st-')),
  };
  const trajectoryPrompts = [];
  const customTrajectoryMessages = [];
  let rejectNextPairedTrajectory = false;
  let heldTrajectoryRequest;
  let partialTrajectoryAttempts = 0;
  let ordinaryRubricAttempts = 0;
  let ordinaryOutageCalls;
  let ordinaryRubricScore = 92;
  let failRecordedSkill = false;
  let heldTrajectoryRetry;
  const trajectoryProvider = createHttpServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (req.url !== '/v1/chat/completions' || body.model !== 'trajectory-fixture') {
      res.writeHead(404).end();
      return;
    }
    const prompt = body.messages.at(-1).content;
    trajectoryPrompts.push(prompt);
    if (body.messages.find(message => message.role === 'system')?.content?.startsWith('Review the answer against the reference.')) {
      if (ordinaryOutageCalls !== undefined) {
        ordinaryOutageCalls++;
        return res.writeHead(503).end();
      }
      let rubric;
      if (failRecordedSkill) {
        failRecordedSkill = false;
        return res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(evaluatorResponse({ score: 92 }));
      }
      if (body.messages.at(-1).role !== 'tool') {
        if (++ordinaryRubricAttempts === 1) return res.writeHead(503).end();
        rubric = skillCall('read', 'support-orders', 'reference.txt');
      } else {
        assert.match(prompt, /Pinned order reference/);
        rubric = { verdict: 'pass', summary: 'Read the frozen attachment', score: ordinaryRubricScore, reason: 'Read the frozen attachment',
          points: [{ label: 'Shipment', score: ordinaryRubricScore, reason: 'Answer is accurate' }] };
      }
      return res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(evaluatorResponse(rubric));
    }
    const isQuality = prompt.includes('# Key Action Trace Analysis Input');
    const isCompletion = prompt.includes('# Agent 任务完成度评测输入');
    const isExtraction = prompt.includes('extract ONLY the expected key points');
    const rubric = body.messages.some(message => message.role === 'system' && message.content.includes('Published rubric fixture v2'));
    if (rubric) customTrajectoryMessages.push(body.messages);
    const payload = isQuality ? JSON.parse(prompt.match(/```json\n([\s\S]*?)\n```/u)[1]) : {};
    const caseInput = isQuality ? payload.task.input : prompt.match(/## 用户输入\n([^\n]+)/u)?.[1];
    if (caseInput === 'Hold trajectory judgement') {
      heldTrajectoryRequest = res;
      return;
    }
    if (isQuality && caseInput === 'Recover partial outcome' && ++partialTrajectoryAttempts === 2) {
      heldTrajectoryRetry = res;
      return;
    }
    const rejectPaired = rejectNextPairedTrajectory && (payload.reference_trajectory || isCompletion);
    if (rejectPaired && isCompletion) rejectNextPairedTrajectory = false;
    const value = rubric ? { score: 0.8, reason: 'Recorded custom rubric result' }
      : isExtraction ? { root_causes: [{ content: 'Order status' }] }
      : rejectPaired || caseInput === 'Malformed fixture' || (isQuality && caseInput === 'Recover partial outcome') ? { invalid: true }
      : isCompletion ? { reason: 'Recorded fixture result', key_point_findings: [{ content: 'Order status', score: 0 }] }
      : { dimension_scores: { tool_choice: 0.6, redundancy: 0.5 }, reason_text: 'Reviewed the recorded steps' };
    if (body.stream) return res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(evaluatorResponse(value));
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }] }));
  });
  await new Promise(resolve => trajectoryProvider.listen(0, '127.0.0.1', resolve));
  t.after(() => { trajectoryProvider.closeAllConnections(); return new Promise(resolve => trajectoryProvider.close(resolve)); });
  const trajectoryProviderOrigin = 'http://127.0.0.1:' + trajectoryProvider.address().port;
  env.EVALUATION_TRAJECTORY_MOCK = '0';
  env.EVALUATION_EXPERIMENT_TRAJECTORY_MOCK = '0';

  const runtimeBinary = process.env.EXPERIMENT_TEST_OPENCODE_BINARY;
  const runtime = runtimeBinary ? await startModelFixture(t, env.PLATFORM_ARTIFACT_DIRECTORY) : undefined;
  const deviceToken = randomUUID();
  const deviceId = 'acceptance-device';
  if (runtime) {
    env.EVALUATION_OPENCODE_BINARY = runtimeBinary;
    env.EVALUATION_OPENCODE_CONFIG = runtime.configPath;
    env.EVALUATION_OPENCODE_MODEL = 'fixture/test';
    env.EVALUATION_DEVICE_ID = deviceId;
    env.EVALUATION_DEVICE_TOKEN = deviceToken;
  } else {
    for (const property of ['BINARY', 'CONFIG', 'MODEL']) delete env['EVALUATION_OPENCODE_' + property];
    delete env.EVALUATION_DEVICE_ID;
    delete env.EVALUATION_DEVICE_TOKEN;
  }
  execFileSync(process.execPath, ['--import', 'tsx', 'apps/server/src/bootstrap/migrate-observation.ts'], { cwd: root, env, timeout: 30_000 });
  const [first, second] = await Promise.all([start(t, env), start(t, env)]);
  const { origin: a } = first;
  const { origin: b } = second;
  const base = '/v1/projects/default';
  const path = base + '/evaluation/experiments';
  async function request(origin, route, { method, key, revision, body, authorized = true, timeout = 8000 } = {}) {
    const headers = {};
    if (authorized) headers.Authorization = 'Bearer ' + token;
    if (key) headers['Idempotency-Key'] = key;
    if (revision) headers['If-Match'] = '"' + revision + '"';
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(origin + route, { method, headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(timeout) });
    return [response.status, response.status === 204 ? undefined : await response.json()];
  }

  async function ok(origin, route, status, options) {
    const [actual, result] = await request(origin, route, options);
    assert.equal(actual, status, [JSON.stringify(result), first.log(), second.log()].join('\n'));
    return result;
  }
  async function indexed(origin, id, timeout = 45_000) {
    const deadline = Date.now() + timeout;
    do {
      const receipt = await ok(origin, base + '/observation/trace-batches/' + id, 200);
      if (receipt.state === 'indexed') return;
      assert.notEqual(receipt.state, 'failed', JSON.stringify(receipt));
      await delay(100);
    } while (Date.now() < deadline);
    assert.fail('Trace was not indexed before the deadline');
  }

  async function importIndexedTrace(body) {
    const route = base + '/observation/traces/imports';
    const options = { method: 'POST', body };
    const [status, result] = await request(a, route, options);
    // Reuse the exact same bundle, including its timestamp, to check the existing receipt.
    if (status === 503 && result.code === 'TRACE_IMPORT_PENDING') return ok(a, route, 201, options);
    assert.equal(status, 201, JSON.stringify(result));
    return result;
  }
  const datasetPath = base + '/evaluation/datasets';
  const dataset = await ok(a, datasetPath, 201, { method: 'POST', key: 'dataset', body: {
    name: 'Orders', cases: [{ id: 'order', input: 'Where is order A-1024?', expectedOutput: 'Shipped' }],
  } });
  const assets = { dataset: { id: dataset.id, revision: dataset.revision, digest: dataset.digest },
    evaluators: [{ key: 'preset-text-exact-match', version: '1.0.0' }] };

  await t.test('publishes custom evaluators and reads their Skill snapshots across instances', async () => {
    const evaluators = base + '/evaluation/user-evaluators';
    const imports = evaluators + '/skill-imports';
    const skillText = '---\nname: support-orders\n---\n# Verify the order state\n';
    const form = new FormData();
    form.append('paths', 'support-orders/SKILL.md');
    form.append('files', new Blob([skillText]), 'SKILL.md');
    form.append('paths', 'support-orders/asset.bin');
    form.append('files', new Blob([new Uint8Array([0, 255])]), 'asset.bin');
    form.append('paths', 'support-orders/reference.txt');
    form.append('files', new Blob(['Pinned order reference']), 'reference.txt');
    const response = await fetch(a + imports, { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: form });
    assert.equal(response.status, 201);
    const imported = await response.json();
    assert.equal(imported.name, 'support-orders');
    assert.equal((await ok(b, imports + '/' + imported.importToken + '/files?path=SKILL.md', 200)).file.content, skillText);
    const largeForm = new FormData();
    largeForm.append('paths', 'support-orders/SKILL.md');
    largeForm.append('files', new Blob([skillText]), 'SKILL.md');
    largeForm.append('paths', 'support-orders/reference.dat');
    largeForm.append('files', new Blob([Buffer.alloc(5 * 1024 * 1024, 65)]), 'reference.dat');
    const largeUpload = await fetch(b + imports, { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: largeForm });
    assert.equal(largeUpload.status, 201);
    const largeSkill = await largeUpload.json();
    const preview = await ok(a, imports + '/' + largeSkill.importToken + '/files?path=reference.dat', 200);
    assert.equal(preview.file.truncated, true);
    assert.equal(preview.file.content.length, 512 * 1024);
    const evaluator = {
      id: 'browser-order-evaluator', name: 'OrderResponse', description: '', category: 'res', status: 'draft',
      evaluatorType: 'LLM', pointsDef: [{ label: 'Shipment' }], llmConfig: { systemPrompt: 'Review the answer against the reference.', skills: [
        { kind: 'local', name: imported.name, importToken: imported.importToken },
      ] },
    };
    assert.equal((await ok(a, evaluators, 200)).revision, '0');
    assert.equal((await ok(a, evaluators, 200, { method: 'PUT', revision: '0', body: { evaluators: [evaluator] } })).revision, '1');
    assert.equal((await ok(b, evaluators, 409, { method: 'PUT', revision: '0', body: { evaluators: [] } })).code,
      'CUSTOM_EVALUATOR_REVISION_CONFLICT');
    const endpoint = evaluators + '/' + evaluator.id;
    const ordinaryCatalogue = base + '/evaluation/evaluators?includeCustom=1';
    assert.equal((await ok(b, endpoint + '/versions', 200)).publishedVersion, 1);
    assert.deepEqual((await ok(b, ordinaryCatalogue, 200)).items.find(item => item.key === evaluator.id),
      { key: evaluator.id, version: 'v1', source: 'custom', name: evaluator.name, description: '', required: ['output'] });
    const published = await ok(b, endpoint + '/publications', 201, {
      method: 'POST', revision: '1', body: { evaluator, baseVersion: 1, note: 'Published from second node' },
    });
    assert.equal(published.selected.evaluator.llmConfig.skills[0].kind, 'snapshot');
    assert.deepEqual(published.selected.evaluator.llmConfig.skills[0].source, { kind: 'local', folder: 'support-orders' });
    assert.equal((await ok(a, endpoint + '/versions?version=v1', 200)).selected.evaluator.status, 'ready');
    assert.equal((await ok(a, endpoint + '/skills/support-orders/files?version=v2&path=asset.bin', 200)).file.isText, false);
    assert.equal((await ok(a, endpoint + '/skills/support-orders/files?version=v2&path=SKILL.md', 200)).file.content, skillText);
    assert.deepEqual((await ok(a, ordinaryCatalogue, 200)).items.find(item => item.key === evaluator.id),
      { key: evaluator.id, version: 'v2', source: 'custom', name: evaluator.name, description: '', required: ['output'] });
  });

  await t.test('persists authored evaluation configuration and reports unavailable model analysis honestly', async () => {
    const config = base + '/evaluation/config';
    const criteria = [{ content: 'Compare the actual shipment status with the reference.', weight: 1 }];
    await ok(a, config, 200, { method: 'POST', key: 'import-eval-config', body: { configs: [{
      datasetType: 'outcome', standardAnswer: 'Shipped.', keyActions: criteria,
    }] } });
    const [manual] = (await ok(b, config, 200)).items;
    assert.equal(manual.parseStatus, 'completed');
    assert.equal(manual.extractedKeyActions[0].content, criteria[0].content);
    const draft = { datasetType: 'routing', query: 'Which Skill handles order lookup?', skill: 'support-orders' };
    const creation = { method: 'POST', key: 'create-eval-config', body: draft };
    const saved = await ok(a, config + '/create', 202, creation);
    assert.equal(saved.parseStatus, 'completed');
    assert.deepEqual(await ok(b, config + '/create', 202, creation), saved);
    assert.equal((await ok(b, config + '/create', 409, {
      ...creation, body: { ...draft, query: 'Different query' },
    })).code, 'EVALUATION_CONFIG_OPERATION_CONFLICT');
    const automatic = await ok(a, config + '/create', 202, {
      method: 'POST', key: 'create-with-doc', body: { datasetType: 'outcome', skill: 'support-orders', documentContent: 'Check the answer against our workflow.' },
    });
    assert.equal(automatic.parseStatus, 'failed');
    assert.equal(automatic.error.code, 'EVALUATION_CONFIG_MODEL_REQUIRED');
    assert.ok(automatic.error.error_id);
    assert.deepEqual(await ok(b, base + '/evaluation/configs/' + automatic.id + '/status', 200), automatic);
    await ok(a, config + '/reparse', 202, { method: 'POST', key: 'reparse-test', body: { id: automatic.id } });
    const reparseErrorCode = runtime ? 'EVALUATION_CONFIG_OUTCOME_MODEL_INVALID' : 'EVALUATION_CONFIG_MODEL_REQUIRED';
    const statusPath = base + '/evaluation/configs/' + automatic.id + '/status';
    let reparseStatus;
    for (let i = 0; i < 40; i++) {
      reparseStatus = await ok(b, statusPath, 200);
      if (reparseStatus.parseStatus === 'failed') break;
      await delay(100);
    }
    assert.equal(reparseStatus?.parseStatus, 'failed');
    assert.equal(reparseStatus.error.code, reparseErrorCode);
    const backfill = await ok(a, config + '/backfill-routing', runtime ? 200 : 503, { method: 'POST', key: 'backfill-test', body: {} });
    if (runtime) {
      assert.equal(backfill.failed, 1);
      assert.equal(backfill.results[0].error.code, 'EVALUATION_CONFIG_ROUTING_MODEL_INVALID');
    } else {
      assert.equal(backfill.code, 'EVALUATION_CONFIG_MODEL_REQUIRED');
    }
  });

  await t.test('scores recorded Traces using persisted references and real evaluator results across instances', async () => {
    const batchPath = base + '/diagnosis/batch-tasks';
    const newBatch = { method: 'POST', key: 'native-recorded-batch', body: { taskName: 'Recorded order replies',
      config: { sourceMode: 'trace', evaluators: assets.evaluators },
    } };
    const created = await ok(a, batchPath, 201, newBatch);
    assert.deepEqual(await ok(b, batchPath, 201, newBatch), created);
    assert.equal((await ok(b, batchPath, 409, { ...newBatch, body: { ...newBatch.body, taskName: 'Another batch' } })).code,
      'EVALUATION_BATCH_CONFLICT');
    const sources = [];
    for (const label of ['equal', 'different', 'no-reference']) {
      const executionId = 'recorded-batch-' + label;
      const imported = await importIndexedTrace({
        format: 'agent-insight.trace-bundle', version: 1, rootExecutionId: executionId,
        executions: [{ execution: { id: executionId, query: 'Where is the order?', timestamp: '2026-11-27T00:00:01Z' },
          session: { interactions: [{ role: 'assistant', name: 'Answer', content: 'Shipped' }] } }],
      });
      const trace = await ok(b, base + '/observation/traces/' + imported.rootExecutionId, 200);
      sources.push({ traceId: trace.traceId, revision: trace.revision, ...(label !== 'no-reference' && { reference: label === 'equal' ? 'Shipped' : 'Canceled' }) });
    }
    const task = batchPath + '/' + created.id;
    assert.equal((await request(a, task, { authorized: false }))[0], 401);
    assert.equal((await ok(b, task.replace('/projects/default/', '/projects/foreign/'), 403)).code, 'PROJECT_FORBIDDEN');
    const submit = { method: 'POST', key: 'score-recorded-batch', body: { action: 'evaluate', traces: sources } };
    const [accepted, replay] = await Promise.all([ok(a, task, 202, submit), ok(b, task, 202, submit)]);
    assert.deepEqual(accepted, replay);
    async function readCompleted(origin) {
      for (let attempt = 0; attempt < 100; attempt++) {
        const result = await ok(origin, task, 200);
        if (!result.activeRun && result.rows.length) return result;
        await delay(100);
      }
      assert.fail('recorded batch did not complete');
    }
    const completed = await readCompleted(b);
    const outcomes = new Map(completed.rows.map(row => [row.id, row]));
    assert.equal(outcomes.get(sources[0].traceId).score, 100);
    assert.equal(outcomes.get(sources[1].traceId).status, 'pass');
    assert.equal(outcomes.get(sources[1].traceId).score, 0);
    const rejected = outcomes.get(sources[2].traceId);
    assert.equal(rejected.status, 'fail');
    assert.equal(rejected.error.code, 'EVALUATION_BATCH_REFERENCE_REQUIRED');
    assert.ok(rejected.error.errorId);
    assert.equal(rejected.score, undefined);
    assert.equal(completed.rows.some(row => Object.hasOwn(row, 'reference')), false);
    await ok(a, task, 202, { method: 'POST', key: 'rescore-recorded-batch', body: { action: 'evaluate',
      traces: [{ ...sources[2], reference: 'Shipped' }],
    } });
    const fixed = await readCompleted(a);
    assert.equal(fixed.rows.find(row => row.id === sources[2].traceId).score, 100);
    await ok(b, task, 202, { method: 'POST', key: 'retry-recorded-batch', body: { action: 'retry-evaluate', caseIds: [sources[1].traceId] } });
    assert.equal((await readCompleted(a)).rows.find(row => row.id === sources[1].traceId).score, 0);
    const renamed = await ok(b, task, 200, { method: 'PATCH', body: { taskName: 'Reviewed orders' } });
    assert.equal(renamed.taskName, 'Reviewed orders');
    const all = await ok(a, base + '/diagnosis/debug-tasks?kind=batch', 200);
    assert.equal(all.items.find(row => row.id === created.id).taskName, renamed.taskName);

    const store = new pg.Client({ connectionString: (env.POSTGRESQL_URL || env.OPENGAUSS_URL) });
    await store.connect();
    try {
      const { rows: [scope] } = await store.query('SELECT project_id, workspace_id, owner_id FROM evaluation_recorded_batches WHERE batch_id=$1',
        [created.id]);
      async function simulateLease(leaseUntil) {
        const runId = randomUUID();
        const token = randomUUID();
        await store.query(`INSERT INTO evaluation_recorded_batch_runs
          (project_id, workspace_id, owner_id, batch_id, run_id, sources_json, state, queued_at, lease_token, lease_until)
          VALUES ($1,$2,$3,$4,$5,$6,'running',clock_timestamp(),$7,$8)`,
        [scope.project_id, scope.workspace_id, scope.owner_id, created.id, runId,
          JSON.stringify([{ ...sources[0], reference: 'Canceled' }]), token, leaseUntil.toISOString()]);
        return runId;
      }
      const lostRun = await simulateLease(new Date(Date.now() - 5_000));
      const recovered = await readCompleted(b);
      assert.equal(recovered.rows.find(row => row.id === sources[0].traceId).score, 0, 'expired run must be reclaimed and re-scored');
      assert.equal((await store.query('SELECT state FROM evaluation_recorded_batch_runs WHERE run_id=$1', [lostRun])).rows[0].state, 'completed');
      const active = await simulateLease(new Date(Date.now() + 60_000));
      const abort = { method: 'POST', key: 'abort-recorded-batch', body: { action: 'abort' } };
      assert.deepEqual(await ok(a, task, 202, abort), { id: active, state: 'cancelled' });
      assert.deepEqual(await ok(b, task, 202, abort), { id: active, state: 'cancelled' });
      const { rows: [cancelled] } = await store.query('SELECT state, lease_token FROM evaluation_recorded_batch_runs WHERE run_id=$1', [active]);
      assert.deepEqual(cancelled, { state: 'cancelled', lease_token: null });
      assert.deepEqual((await ok(b, task, 200)).rows, recovered.rows);
    } finally {
      await store.end();
    }
  });

  await t.test('runs pinned batch dataset cases and scores saved Agent output across instances', async t => {
    const source = await ok(a, datasetPath, 201, { method: 'POST', key: 'native-batch-dataset', body: {
      name: 'Batch order states', cases: [
        { id: 'manual', input: 'What is the batch manual order status?', expectedOutput: 'Shipped' },
        { id: 'automatic', input: 'What is the automatic batch order status?', expectedOutput: 'Cancelled' },
      ],
    } });
    const route = base + '/diagnosis/batch-tasks';
    const config = { sourceMode: 'dataset', executionTarget: 'opencode', autoEval: false, evaluators: assets.evaluators,
      dataset: { id: source.id, revision: source.revision, digest: source.digest } };
    const create = { method: 'POST', key: 'native-manual-batch', body: { taskName: 'Manual scoring', config } };
    const provider = runtime ?? await startModelFixture(t, env.PLATFORM_ARTIFACT_DIRECTORY);
    if (!runtime) {
      const settings = base + '/platform/model-config';
      const saved = await ok(a, settings, 200, { method: 'POST', body: {
        action: 'saveModel', config: { name: 'Batch model', provider: 'custom', model: 'test',
          protocol: 'openai-compatible', baseUrl: provider.baseUrl, testTimeoutMs: 10000 },
      } });
      t.after(() => ok(b, settings, 200, { method: 'POST', body: { action: 'deleteModel', configId: saved.activeConfigId } }));
    }
    async function completed(origin, endpoint, caseId, status) {
      for (let attempt = 0; attempt < 150; attempt++) {
        const result = await ok(origin, endpoint, 200);
        const row = result.rows.find(row => row.id === caseId);
        if (!result.activeRun && row.status === status) return row;
        if (!result.activeRun && row.status === 'fail') assert.fail(JSON.stringify(row.error));
        await delay(100);
      }
      assert.fail('Dataset batch did not reach ' + status);
    }
    const manual = route + '/' + (await ok(a, route, 201, create)).id;
    const automatic = route + '/' + (await ok(b, route, 201, { method: 'POST', key: 'native-auto-batch',
      body: { taskName: 'Automatic scoring', config: { ...config, autoEval: true } } })).id;
    assert.deepEqual((await ok(b, manual, 200)).rows.map(row => row.status), ['pending', 'pending']);
    await ok(b, datasetPath + '/' + source.id, 204, { method: 'DELETE' });
    assert.equal(route + '/' + (await ok(b, route, 201, create)).id, manual);
    const start = { method: 'POST', key: 'native-manual-start', body: { action: 'start', caseIds: ['manual'] } };
    assert.deepEqual(...await Promise.all([ok(a, manual, 202, start), ok(b, manual, 202, start)]));
    assert.equal((await completed(b, manual, 'manual', 'executed')).canEvaluate, true);
    const calls = provider.requests.length;
    await ok(b, manual, 202, { method: 'POST', key: 'native-manual-score', body: { action: 'retry-evaluate', caseIds: ['manual'] } });
    const scored = await completed(a, manual, 'manual', 'pass');
    assert.equal(scored.score, 100);
    assert.equal(provider.requests.length, calls, 'retry-evaluate uses the prior output instead of running the Agent');
    assert.equal(Object.hasOwn(scored, 'execution'), false);
    await ok(a, automatic, 202, { method: 'POST', key: 'native-auto-start', body: { action: 'start', caseIds: ['automatic'] } });
    assert.equal((await completed(b, automatic, 'automatic', 'pass')).score, 0);
    assert.equal(provider.requests.length, calls + 1);
  });

  await t.test('evaluates real indexed trajectories, pinned reference and retry across two instances', async t => {
    async function checkEvaluatorTrace(traceId, expectedAgent) {
      assert.match(traceId, /^[a-f0-9]{32}$/);
      for (let attempt = 0; attempt < 60; attempt++) {
        const [status, trace] = await request(b, base + '/observation/traces/' + traceId);
        if (status === 200) {
          const root = trace.spans.find(span => !span.parentSpanId);
          assert.equal(root.attributes['agent.name'], expectedAgent);
          return;
        }
        assert.ok(status === 404 || (status === 409 && trace.code === 'TRACE_INDEXING'), JSON.stringify(trace));
        await delay(120);
      }
      assert.fail('Evaluator Trace was not indexed');
    }
    const settings = base + '/platform/model-config';
    const configured = await ok(b, settings, 200, { method: 'POST', body: {
      action: 'saveModel', config: { name: 'Trajectory test provider', provider: 'custom',
        model: 'trajectory-fixture', protocol: 'openai-compatible', baseUrl: trajectoryProviderOrigin + '/v1', testTimeoutMs: 10000 },
    } });
    assert.ok(configured.activeConfigId);
    t.after(() => ok(b, settings, 200, { method: 'POST', body: { action: 'deleteModel', configId: configured.activeConfigId } }));
    async function importTrace(query, suffix) {
      const id = 'trajectory-fixture-' + suffix;
      const accepted = await importIndexedTrace({
        format: 'agent-insight.trace-bundle', version: 1, rootExecutionId: id,
        executions: [{ execution: { id, query, agentName: 'order-agent', timestamp: new Date().toISOString() },
          session: { interactions: [{ role: 'assistant', name: 'Answer', content: 'Shipped' }] } }],
      });
      return ok(b, base + '/observation/traces/' + accepted.rootExecutionId, 200);
    }
    const selected = await importTrace('Where is order A-1024?', 'valid');
    const malformed = await importTrace('Malformed fixture', 'malformed');
    const evaluator = { key: 'browser-order-evaluator', version: 'v2' };
    const evaluatorSettings = [{ ...evaluator, timeoutSeconds: 30, maxRetries: 1 }];
    const answer = selected.spans.find(span => span.name === 'Answer');
    const ordinary = await ok(a, path, 201, { method: 'POST', key: 'ordinary-custom-evaluator', body: {
      name: 'Ordinary custom evaluator', plan: { mode: 'score_only', evaluators: [evaluator], evaluatorSettings,
        evidence: [{ caseId: 'custom-order', traceId: selected.traceId, revision: selected.revision, spanId: answer.spanId }] },
    } });
    assert.deepEqual(ordinary.plan.evaluatorSettings, evaluatorSettings);
    assert.equal(Object.hasOwn(ordinary.plan, 'customEvaluatorSnapshots'), false);
    const ordinaryPath = path + '/' + ordinary.id;
    await ok(b, ordinaryPath + '/runs', 202, { method: 'POST', key: 'ordinary-custom-start' });
    let ordinaryReport;
    for (let attempt = 0; attempt < 60; attempt++) {
      ordinaryReport = await ok(a, ordinaryPath + '/report', 200);
      if (ordinaryReport.results?.length) break;
      await delay(120);
    }
    assert.equal(ordinaryReport.results[0].score, 92);
    assert.equal(ordinaryReport.results[0].evidence.attempts, 2);
    assert.deepEqual(ordinaryReport.results[0].evidence.points,
      [{ label: 'Shipment', score: 92, maximum: 100, justification: 'Answer is accurate' }]);
    await checkEvaluatorTrace(ordinaryReport.results[0].evaluationTraceId, 'OrderResponse');
    const original = (await ok(a, ordinaryPath + '?caseId=custom-order', 200)).results[0];
    const resultPath = ordinaryPath + '/results/' + original.id;
    const adjustment = await ok(b, resultPath, 200, { method: 'PATCH', body: { humanScore: 87, humanReason: 'Reviewed before retry.' } });
    assert.equal(adjustment.humanScore, 87);
    ordinaryOutageCalls = 0;
    try {
      const accepted = await ok(a, resultPath + '/retry', 202, { method: 'POST', key: 'ordinary-custom-outage' });
      const failed = await waitForRetry(ordinary.id, 'custom-order', accepted);
      assert.equal(ordinaryOutageCalls, 2);
      assert.equal(failed.cases[0].state, 'failed');
      assert.equal(failed.cases[0].retry.state, 'failed');
      assert.equal(failed.cases[0].retry.error.code, 'MODEL_UPSTREAM_HTTP_ERROR');
      assert.equal(failed.cases[0].progress.evaluators[0].state, 'failed');
      assert.equal(failed.results[0].score, 92);
      assert.equal(failed.results[0].humanScore, 87);
      assert.equal(failed.results[0].humanReason, adjustment.humanReason);
      assert.equal(failed.results[0].evaluationTraceId, original.evaluationTraceId);
      const report = await ok(a, ordinaryPath + '/report', 200);
      assert.equal(report.job.caseRetries['custom-order'].state, 'failed');
      assert.equal(report.results[0].score, 92);
      assert.equal(report.results[0].humanScore, 87);
      assert.equal(report.results[0].evaluationTraceId, original.evaluationTraceId);
    } finally { ordinaryOutageCalls = undefined; }
    ordinaryRubricScore = 96;
    try {
      const accepted = await ok(b, ordinaryPath + '/cases/custom-order/retry', 202, { method: 'POST', key: 'ordinary-custom-recovered' });
      const recovered = await waitForRetry(ordinary.id, 'custom-order', accepted);
      assert.equal(recovered.cases[0].state, 'completed');
      assert.equal(recovered.cases[0].retry.state, 'completed');
      assert.equal(recovered.results[0].score, 96);
      assert.equal(recovered.results[0].humanScore, null);
      assert.equal(recovered.results[0].humanReason, null);
      assert.notEqual(recovered.results[0].evaluationTraceId, original.evaluationTraceId);
      const report = await ok(a, ordinaryPath + '/report', 200);
      assert.equal(report.job.caseRetries['custom-order'].state, 'completed');
      assert.equal(report.results[0].score, 96);
      assert.equal(report.results[0].humanScore, undefined);
      assert.equal(report.results[0].evaluationTraceId, recovered.results[0].evaluationTraceId);
      await checkEvaluatorTrace(recovered.results[0].evaluationTraceId, 'OrderResponse');
    } finally { ordinaryRubricScore = 92; }
    const mixedReview = await ok(a, path, 201, { method: 'POST', key: 'review-mixed-evaluators', body: {
      name: 'Two evaluators', plan: { ...assets, mode: 'score_only', evaluators: [evaluator, ...assets.evaluators], evaluatorSettings,
        evidence: [{ caseId: 'order', traceId: selected.traceId, revision: selected.revision, spanId: answer.spanId }] },
    } });
    const mixedRoute = path + '/' + mixedReview.id;
    ordinaryOutageCalls = 0;
    try {
      await ok(b, mixedRoute + '/runs', 202, { method: 'POST', key: 'review-mixed-start' });
      let details;
      for (let n = 0; n < 100; n++) {
        details = await ok(a, mixedRoute + '?caseId=order', 200);
        if (details.cases[0].state === 'failed' && details.results.length === 2 && !details.results.some(r => r.provisional)) break;
        await delay(100);
      }
      const exact = details.results.find(r => r.evaluator.key === assets.evaluators[0].key);
      assert.equal(exact.score, 100);
      const receipt = await ok(b, mixedRoute + '/results/' + exact.id + '/retry', 202, { method: 'POST', key: 'review-sibling' });
      const afterSibling = await waitForRetry(mixedReview.id, 'order', receipt);
      assert.equal(afterSibling.cases[0].retry.state, 'completed');
      assert.equal(afterSibling.cases[0].state, 'failed');
      const report = await ok(a, mixedRoute + '/report', 200);
      assert.equal(report.experiment.state, 'failed');
      assert.equal(report.job.state, 'failed');
      assert.equal(report.job.completedCases, 0);
      assert.equal(report.results.find(r => r.evaluator.key === evaluator.key).failureCode, 'MODEL_UPSTREAM_HTTP_ERROR');
    } finally { ordinaryOutageCalls = undefined; }
    const retryMixed = await ok(b, mixedRoute + '/cases/order/retry', 202, { method: 'POST', key: 'review-mixed-recover' });
    const afterMixed = await waitForRetry(mixedReview.id, 'order', retryMixed);
    assert.deepEqual(afterMixed.cases[0].retry.evaluators, [evaluator]);
    assert.equal(afterMixed.cases[0].state, 'completed');
    assert.equal((await ok(a, mixedRoute + '/report', 200)).job.state, 'completed');
    const trajectoryPath = base + '/evaluation/trajectory';
    const evaluators = ['preset-agent-trace-quality', 'preset-agent-task-completion'];
    const submit = { method: 'POST', key: 'standalone-trajectory-native', body: {
      taskTitle: 'Standalone recorded judgement', evaluators, input: { mode: 'traces', taskIds: [selected.traceId, malformed.traceId] },
    } };
    const [accepted, replay] = await Promise.all([ok(a, trajectoryPath + '/run', 202, submit), ok(b, trajectoryPath + '/run', 202, submit)]);
    assert.deepEqual(accepted, replay);
    assert.equal((await request(b, trajectoryPath + '/runs', { authorized: false }))[0], 401);
    assert.equal((await request(b, trajectoryPath.replace('/projects/default/', '/projects/denied/') + '/runs'))[0], 403);
    async function terminal(origin, path, count) {
      // Allow cold starts of both the verifier container and OpenCode.
      for (let attempt = 0; attempt < 250; attempt++) {
        const { results } = await ok(origin, path, 200);
        if (results.length === count && results.every(row => row.status === 'done' || row.status === 'failed' || row.status === 'cancelled')) return results;
        await delay(120);
      }
      assert.fail('Trajectory results did not complete');
    }
    const standalone = await terminal(b, trajectoryPath + '/results?runId=' + accepted.evaluatorRunId, 2);
    const actual = standalone.find(row => row.traceId === selected.traceId);
    assert.equal(actual.trajectoryScore, 0.5, JSON.stringify(actual));
    assert.equal(actual.resultEvaluationScore, 0);
    assert.equal(actual.traceAgentName, 'order-agent');
    assert.equal(actual.traceOutput, 'Shipped');
    assert.equal(actual.status, 'done');
    const invalid = standalone.find(row => row.traceId === malformed.traceId);
    assert.equal(invalid.status, 'failed');
    assert.equal(invalid.diagnostic.errorCode, 'TRAJECTORY_INVALID_JUDGE_RESULT');
    assert.ok(invalid.diagnostic.errorId);
    assert.equal(invalid.trajectoryScore, undefined);
    assert.equal((await ok(a, trajectoryPath + '/results/' + actual.id, 200)).trajectoryScore, actual.trajectoryScore);

    const reference = await ok(b, datasetPath, 201, { method: 'POST', key: 'trajectory-dataset', body: {
      name: 'Pinned dataset', datasetKind: 'trajectory',
      cases: [{ id: 'order-reference', input: 'Where is order A-1024?', expectedOutput: 'Shipped',
        trajectory: 'Read fulfillment record', evaluationFocus: 'Check the stated delivery status' }],
    } });
    rejectNextPairedTrajectory = true;
    const created = await ok(a, path + '/eval-traces', 202, { method: 'POST', key: 'native-trajectory-experiment', body: {
      taskTitle: 'Recorded dataset experiment', evaluators, input: { mode: 'pairs',
        dataset: { id: reference.id, revision: reference.revision, digest: reference.digest },
        pairs: [{ caseId: 'order-reference', taskId: selected.traceId }] },
    } });
    const experiment = path + '/' + created.experimentId;
    const resultsPath = path + '/eval-results?runId=' + created.experimentId;
    const [failed] = await terminal(b, resultsPath, 1);
    assert.equal(failed.status, 'failed');
    const failedCasePath = experiment + '?caseId=' + encodeURIComponent(failed.caseId);
    const failedCase = (await ok(a, failedCasePath, 200)).cases[0];
    assert.equal(failedCase.state, 'failed');
    assert.ok(failed.diagnostic.errorId);
    assert.deepEqual(failedCase.failure, {
      code: failed.diagnostic.errorCode, message: failed.diagnostic.userMessage, errorId: failed.diagnostic.errorId,
    });
    assert.deepEqual((await ok(b, failedCasePath, 200)).cases[0], failedCase);
    const retry = { method: 'POST', key: 'native-trajectory-case-retry' };
    const retryPath = experiment + '/cases/' + failed.caseId + '/retry';
    assert.deepEqual(await ok(b, retryPath, 202, retry), await ok(a, retryPath, 202, retry));
    const [evaluated] = await terminal(a, resultsPath, 1);
    assert.equal(evaluated.trajectoryScore, 0.5);
    assert.equal(evaluated.resultEvaluationScore, 0);
    assert.equal(evaluated.executionId, selected.traceId);
    const byExecution = path + '/eval-results?' + new URLSearchParams({ executionId: selected.traceId, limit: '1' });
    assert.deepEqual((await ok(b, byExecution, 200)).results, [evaluated]);
    const notEvaluated = path + '/eval-results?' + new URLSearchParams({ executionId: malformed.traceId, limit: '1' });
    assert.deepEqual((await ok(b, notEvaluated, 200)).results, []);
    const trajectoryPage = await ok(b, experiment + '?page=99&limit=1&focusCaseId=' + evaluated.caseId, 200);
    assert.equal(trajectoryPage.caseTotal, 1);
    assert.equal(trajectoryPage.casePage, 1);
    assert.equal(trajectoryPage.cases[0].id, evaluated.caseId);
    assert.ok(trajectoryPage.results.every(row => row.caseId === evaluated.caseId));
    assert.equal((await ok(a, failedCasePath, 200)).cases[0].failure, undefined);
    assert.ok(trajectoryPrompts.some(prompt => prompt.includes('Read fulfillment record') && prompt.includes('Check the stated delivery status')));
    const report = await ok(b, experiment + '/report', 200);
    assert.equal(report.experiment.plan.evidence[0].revision, selected.revision);
    assert.equal(report.results.find(row => row.evaluator.key === evaluators[1]).score, 0);
    const snap = await ok(a, datasetPath + '/' + report.experiment.plan.dataset.id + '?revision=' + report.experiment.plan.dataset.revision, 200);
    assert.equal(snap.cases[0].expectedOutput, 'Shipped');
    const blocked = await ok(b, retryPath, 409, { ...retry, key: retry.key + '-again' });
    assert.equal(blocked.code, 'TRAJECTORY_RETRY_NOT_ALLOWED');

    const store = new pg.Client({ connectionString: (env.POSTGRESQL_URL || env.OPENGAUSS_URL) });
    await store.connect();
    try {
      const stored = await store.query('SELECT result_json FROM evaluation_trajectory_jobs WHERE result_id = $1', [evaluated.id]);
      const historical = JSON.parse(stored.rows[0].result_json);
      delete historical.executionId;
      await store.query('UPDATE evaluation_trajectory_jobs SET execution_id = NULL, result_json = $2 WHERE result_id = $1',
        [evaluated.id, JSON.stringify(historical)]);
    } finally {
      await store.end();
    }
    const [historical] = (await ok(b, byExecution, 200)).results;
    assert.equal(historical?.id, evaluated.id);
    assert.equal(historical.executionId, undefined);
    await ok(b, path + '/eval-traces', 202, { method: 'POST', key: 'append-historical-trajectory', body: {
      experimentId: created.experimentId, taskTitle: 'Recorded dataset experiment', evaluators, input: { mode: 'pairs',
        dataset: { id: reference.id, revision: reference.revision, digest: reference.digest },
        pairs: [{ caseId: 'order-reference', taskId: selected.traceId }] },
    } });
    assert.deepEqual((await ok(a, resultsPath, 200)).results, [historical]);

    const partialTrace = await importTrace('Recover partial outcome', 'partial');
    const partialBatch = await ok(a, path + '/eval-traces', 202, { method: 'POST', key: 'partial-trajectory', body: {
      taskTitle: 'Partial trajectory results', evaluators, input: { mode: 'traces', taskIds: [partialTrace.traceId] },
    } });
    const partialExperiment = path + '/' + partialBatch.experimentId;
    const partialResults = path + '/eval-results?runId=' + partialBatch.experimentId;
    const [partial] = await terminal(b, partialResults, 1);
    assert.equal(partial.status, 'done');
    assert.equal(partial.resultEvaluationScore, 0);
    assert.equal(partial.trajectoryScore, undefined);
    assert.equal(partial.diagnostic.errorCode, 'TRAJECTORY_INVALID_JUDGE_RESULT');
    const partialReport = await ok(b, partialExperiment + '/report', 200);
    assert.equal(partialReport.results.find(row => row.evaluator.key === evaluators[1]).score, 0);
    assert.equal(partialReport.results.find(row => row.evaluator.key === evaluators[0]).status, 'unscored');

    const partialRetryRoute = partialExperiment + '/cases/' + partial.caseId + '/retry';
    const partialRetry = { method: 'POST', key: 'same-partial-retry' };
    const [retryReceipt, retryReplay] = await Promise.all([
      ok(a, partialRetryRoute, 202, partialRetry), ok(b, partialRetryRoute, 202, partialRetry),
    ]);
    assert.deepEqual(retryReceipt, retryReplay);
    assert.equal(retryReceipt.id, partial.id);
    for (let attempt = 0; !heldTrajectoryRetry && attempt < 60; attempt++) await delay(100);
    assert.ok(heldTrajectoryRetry);
    const [retrying] = (await ok(b, partialResults, 200)).results;
    assert.equal(retrying.status, 'running');
    assert.equal(retrying.resultEvaluationScore, undefined);
    assert.equal(retrying.diagnostic, undefined);
    assert.equal((await ok(b, partialRetryRoute, 409, { ...partialRetry, key: 'another-partial-retry' })).code,
      'TRAJECTORY_RETRY_NOT_ALLOWED');
    heldTrajectoryRetry.setHeader('Content-Type', 'application/json');
    heldTrajectoryRetry.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
      dimension_scores: { tool_choice: .6, redundancy: .5 },
      reasonText: 'Both builtins returned a valid score', deviationSteps: [], rootCauseStep: null,
    }) } }] }));
    const [recovered] = await terminal(b, partialResults, 1);
    assert.equal(recovered.caseId, partial.caseId);
    assert.equal(recovered.traceId, partialTrace.traceId);
    assert.equal(recovered.resultEvaluationScore, 0);
    assert.equal(recovered.trajectoryScore, .5);
    assert.equal(recovered.diagnostic, undefined);
    assert.equal(partialTrajectoryAttempts, 2);
    assert.equal((await ok(a, partialRetryRoute, 409, { ...partialRetry, key: 'already-recovered' })).code, 'TRAJECTORY_RETRY_NOT_ALLOWED');

    const catalogueUrl = base + '/evaluation/user-evaluators';
    const catalogue = await ok(a, catalogueUrl, 200);
    const rubric = {
      id: 'trajectory-rubric-fixture', name: 'TrajectoryRubric', category: 'traj', status: 'draft', description: '',
      evaluatorType: 'LLM', llmConfig: { systemPrompt: 'Published rubric fixture v2 {{ input }}', model: configured.activeConfigId },
    };
    const drafted = await ok(a, catalogueUrl, 200, {
      method: 'PUT', revision: catalogue.revision, body: { evaluators: [...catalogue.evaluators, rubric] },
    });
    const published = await ok(b, catalogueUrl + '/' + rubric.id + '/publications', 201, {
      method: 'POST', revision: drafted.revision, body: { evaluator: rubric, baseVersion: 1 },
    });
    assert.equal(published.selected.id, 'v2');
    const customDraft = { taskTitle: 'Published trajectory rubric', evaluators: [rubric.id], input: { mode: 'traces', taskIds: [selected.traceId] } };
    const independentCustom = await ok(a, trajectoryPath + '/run', 202, {
      method: 'POST', key: 'custom-trajectory-standalone', body: customDraft,
    });
    const experimentCustom = await ok(b, path + '/eval-traces', 202, {
      method: 'POST', key: 'custom-trajectory-experiment', body: customDraft,
    });
    const [customStandaloneRow] = await terminal(b, trajectoryPath + '/results?runId=' + independentCustom.evaluatorRunId, 1);
    assert.equal(customStandaloneRow.customEvaluationScore, 0.8);
    const [recordedJudge] = customStandaloneRow.customEvaluations;
    assert.equal(recordedJudge.score, 0.8);
    assert.equal(recordedJudge.reason, 'Recorded custom rubric result');
    await checkEvaluatorTrace(recordedJudge.evaluationTraceId, rubric.name);
    assert.equal(recordedJudge.model, 'trajectory-fixture');
    assert.ok(recordedJudge.durationMs >= 0);
    await terminal(a, path + '/eval-results?runId=' + experimentCustom.experimentId, 1);
    const customReport = await ok(a, path + '/' + experimentCustom.experimentId + '/report', 200);
    assert.deepEqual(customReport.experiment.plan.evaluators, [{ key: rubric.id, version: 'v2' }]);
    assert.equal(customReport.results[0].score, customStandaloneRow.customEvaluationScore);

    const referenceMarker = 'Reference visible only to an explicitly configured evaluator';
    const pairedDataset = await ok(a, datasetPath, 201, { method: 'POST', key: 'custom-pair-dataset', body: {
      name: 'Paired custom trajectory checks', datasetKind: 'trajectory',
      cases: [{ id: 'order', input: 'Where is order A-1024?', expectedOutput: referenceMarker },
        { id: 'another-order', input: 'Where is order B-309?', expectedOutput: referenceMarker }],
    } });
    const pairedDraft = { ...customDraft, input: { mode: 'pairs',
      dataset: { id: pairedDataset.id, revision: pairedDataset.revision, digest: pairedDataset.digest },
      pairs: [{ caseId: 'order', taskId: selected.traceId }, { caseId: 'another-order', taskId: malformed.traceId }] } };
    const beforePairs = customTrajectoryMessages.length;
    for (const [route, resultsRoute, idKey] of [
      [trajectoryPath + '/run', trajectoryPath + '/results', 'evaluatorRunId'],
      [path + '/eval-traces', path + '/eval-results', 'experimentId'],
    ]) {
      const run = await ok(a, route, 202, { method: 'POST', key: 'custom-pair-' + idKey, body: pairedDraft });
      const rows = await terminal(b, resultsRoute + '?runId=' + run[idKey], 2);
      assert.equal(rows.find(row => row.traceId === selected.traceId).customEvaluationScore, 0.8);
      const mismatch = rows.find(row => row.traceId === malformed.traceId);
      assert.equal(mismatch.customEvaluationScore, null);
      assert.equal(mismatch.customEvaluations[0].errorCode, 'EXPERIMENT_CUSTOM_DATASET_INPUT_MISMATCH');
    }
    const pairedMessages = customTrajectoryMessages.slice(beforePairs);
    assert.equal(pairedMessages.length, 2);
    assert.ok(pairedMessages.every(messages => !JSON.stringify(messages).includes(referenceMarker)));

    const overlap = await importTrace('Replayed request: Where is order B-309? Thanks.', 'overlap');
    const scoped = await ok(a, trajectoryPath + '/run', 202, { method: 'POST', key: 'longest-reference-scope', body: {
      ...customDraft, input: { mode: 'traces', taskIds: [overlap.traceId], referenceDatasets: [pairedDraft.input.dataset] },
    } });
    const [matched] = await terminal(b, trajectoryPath + '/results?runId=' + scoped.evaluatorRunId, 1);
    assert.equal(matched.caseId, 'another-order');
    assert.equal(matched.customEvaluationScore, 0.8);

    failRecordedSkill = true;
    const mixed = await ok(a, path + '/eval-traces', 202, { method: 'POST', key: 'mixed-custom-trajectory', body: {
      ...customDraft, evaluators: [rubric.id, evaluator.key],
    } });
    const mixedPath = path + '/' + mixed.experimentId;
    const mixedResults = path + '/eval-results?runId=' + mixed.experimentId;
    const [mixedFailed] = await terminal(b, mixedResults, 1);
    assert.equal(mixedFailed.status, 'failed');
    assert.deepEqual(mixedFailed.customEvaluations.map(item => item.score), [0.8, null]);
    assert.equal(mixedFailed.customEvaluations[1].executionFailed, true);
    const beforeRetry = customTrajectoryMessages.length;
    await ok(b, mixedPath + '/cases/' + mixedFailed.caseId + '/retry', 202, { method: 'POST', key: 'retry-custom-skill' });
    const [mixedRecovered] = await terminal(a, mixedResults, 1);
    assert.equal(mixedRecovered.status, 'done');
    assert.equal(customTrajectoryMessages.length, beforeRetry);
    assert.deepEqual(mixedRecovered.customEvaluations[0], mixedFailed.customEvaluations[0]);
    assert.equal(mixedRecovered.customEvaluations[1].score, 0.92);
    const recoveredReport = await ok(a, mixedPath + '/report', 200);
    assert.equal(recoveredReport.results[1].evidence.summary, 'Read the frozen attachment');
    assert.match(recoveredReport.results[1].evaluationTraceId, /^[a-f0-9]{32}$/);

    const heldTrace = await importTrace('Hold trajectory judgement', 'held');
    const held = await ok(a, path + '/eval-traces', 202, { method: 'POST', key: 'native-trajectory-hold', body: {
      taskTitle: 'Cancelled across instances', evaluators, input: { mode: 'traces', taskIds: [heldTrace.traceId] },
    } });
    for (let attempt = 0; !heldTrajectoryRequest && attempt < 60; attempt++) await delay(100);
    assert.ok(heldTrajectoryRequest);
    const stop = await ok(b, base + '/evaluation/terminate-all', 200, { method: 'POST' });
    assert.equal(stop.cancelledEvalRows, 1);
    assert.equal(stop.abortedEvalRuns, 1);
    if (!heldTrajectoryRequest.destroyed) {
      heldTrajectoryRequest.setHeader('Content-Type', 'application/json');
      heldTrajectoryRequest.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
        dimension_scores: { tool_choice: 1, redundancy: 1 },
        reasonText: 'Late model response', deviationSteps: [], rootCauseStep: null,
      }) } }] }));
    }
    const [cancelled] = await terminal(a, path + '/eval-results?runId=' + held.experimentId, 1);
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.resultEvaluationScore, undefined);

    const empty = await ok(a, trajectoryPath + '/run', 201, { method: 'POST', key: 'native-watch-scope', body: {
      taskTitle: 'Owner-only watch', evaluators, input: { mode: 'empty', watchedAgent: 'order-agent' },
    } });
    const watcher = await ok(b, trajectoryPath + '/run', 200, { method: 'PATCH', body: {
      evaluatorRunId: empty.evaluatorRunId, autoWatch: true,
    } });
    assert.equal(watcher.watchedAgent, 'order-agent');
    await delay(30);
    const observed = await importTrace('Watch newly indexed evidence', 'watched');
    const [watched] = await terminal(b, trajectoryPath + '/results?runId=' + empty.evaluatorRunId, 1);
    assert.equal(watched.traceId, observed.traceId);
    assert.equal(watched.status, 'done');
    assert.equal(watched.trajectoryScore, 0.5, JSON.stringify(watched));
    assert.equal((await ok(a, trajectoryPath + '/run', 200, { method: 'PATCH', body: {
      evaluatorRunId: empty.evaluatorRunId, autoWatch: false,
    } })).autoWatch, false);
  });

  async function waitForTarget(clientId, agent) {
    for (let retry = 0; retry < 100; retry++) {
      const { agents } = await ok(a, base + '/evaluation/execution-targets?view=agents', 200);
      const selected = agents.flatMap(entry => entry.targets).find(item => item.clientId === clientId && item.agent === agent);
      if (selected) return selected;
      await delay(150);
    }
    assert.fail('Device did not advertise evaluation.execute v5 for ' + agent);
  }

  async function receipt(socket, type, delivery, fields) {
    const requestId = randomUUID();
    const reply = once(socket, 'message', { signal: AbortSignal.timeout(8000) });
    socket.send(JSON.stringify({ type, requestId, commandType: delivery.type, version: delivery.version,
      messageId: delivery.messageId, attempt: delivery.attempt, ...fields }));
    const frame = JSON.parse((await reply)[0].toString());
    assert.equal(frame.type, 'RECEIPT');
    assert.equal(frame.requestId, requestId);
    return frame;
  }

  async function complete(id, attempts = 160) {
    const reportPath = path + '/' + id + '/report';
    for (let i = 0; i < attempts; i++) {
      const report = await ok(b, reportPath, 200);
      if (report.job?.state === 'completed') {
        assert.deepEqual(await ok(a, reportPath, 200), report);
        return report;
      }
      assert.notEqual(report.job?.state, 'failed', [JSON.stringify(report.job), first.log(), second.log()].join('\n'));
      await delay(100);
    }
    throw new Error('The experiment did not complete');
  }

  async function waitForRetry(id, caseId, accepted) {
    const route = path + '/' + id + '?caseId=' + encodeURIComponent(caseId);
    let result;
    for (let attempt = 0; attempt < 100; attempt++) {
      result = await ok(b, route, 200);
      const retry = result.cases[0].retry;
      if (retry?.id === accepted.id && ['completed', 'failed'].includes(retry.state)) return result;
      await delay(100);
    }
    assert.fail('Retry did not settle: ' + JSON.stringify(result) + first.log() + second.log());
  }

  await t.test('records selected Trace Agents and restores unambiguous Agents for existing experiments', async () => {
    async function traceSelection(agentName, caseId) {
      const executionId = 'trace-agent-' + agentName;
      const imported = await importIndexedTrace({
        format: 'agent-insight.trace-bundle', version: 1, rootExecutionId: executionId,
        executions: [{ execution: { id: executionId, agentName, framework: 'opencode', query: 'Order A-1024', timestamp: '2026-11-27T00:00:01Z' },
          session: { interactions: [{ role: 'assistant', name: 'Answer', content: 'Shipped' }] } }],
      });
      const trace = await ok(b, base + '/observation/traces/' + imported.rootExecutionId, 200);
      const span = trace.spans.find(item => item.name === 'Answer');
      assert.ok(span);
      return { caseId, traceId: trace.traceId, revision: trace.revision, spanId: span.spanId, referenceOutput: 'Shipped' };
    }

    const build = await traceSelection('build', 'order');
    const planTrace = await traceSelection('plan', 'another-order');
    const sourceAgent = { agentName: 'build', agentHarness: 'opencode' };
    const plan = { mode: 'score_only', evaluators: assets.evaluators, evidence: [build] };
    async function save(id, changes) {
      return ok(a, path, 201, { method: 'POST', key: id, body: { name: id, plan: { ...plan, ...changes } } });
    }
    const selected = await save('trace-agent-selected', { sourceAgent });
    const legacy = await save('trace-agent-legacy', {});
    const mixed = await save('trace-agent-mixed', { evidence: [build, planTrace] });
    assert.deepEqual(selected.plan.sourceAgent, sourceAgent);
    assert.equal(legacy.plan.sourceAgent, undefined);

    const list = await ok(b, path, 200);
    const listed = id => list.items.find(item => item.id === id)?.plan.sourceAgent;
    assert.deepEqual(listed(selected.id), sourceAgent);
    assert.deepEqual(listed(legacy.id), sourceAgent);
    assert.equal(listed(mixed.id), undefined);
    assert.deepEqual((await ok(b, path + '/' + legacy.id + '/report', 200)).experiment.plan.sourceAgent, sourceAgent);
  });

  await t.test('pins three separate Agent subtrees from one Trace and rejects sibling outputs', async () => {
    const traceId = randomUUID().replaceAll('-', '');
    const begin = BigInt(Date.now()) * 1_000_000n;
    const root = 'a0'.repeat(8);
    const agents = ['intent', 'recall', 'answer'];
    function span(spanId, parentSpanId, name, attrs, offset) {
      const start = begin + BigInt(offset) * 1_000_000n;
      return { traceId, spanId, parentSpanId, name, startTimeUnixNano: String(start),
        endTimeUnixNano: String(start + (parentSpanId ? 2_000_000n : 20_000_000n)),
        attributes: Object.entries(attrs).map(([key, stringValue]) => ({ key, value: { stringValue } })) };
    }
    const spans = [span(root, undefined, 'root', { kind: 'agent', input: 'parent', output: 'full answer' }, 0)];
    const targets = agents.map((name, i) => {
      const id = ('b' + i).repeat(8);
      spans.push(span(id, root, name, { 'gen_ai.operation.name': 'invoke_agent', 'gen_ai.agent.name': name }, i * 4 + 1),
        span(('c' + i).repeat(8), id, 'model', { kind: 'llm', input: name + ' input', output: name + ' result' }, i * 4 + 2));
      return { caseId: traceId + ':' + id, traceId, executionSpanId: id, spanId: id, referenceOutput: name + ' result' };
    });
    const { receiptId } = await ok(a, base + '/observation/traces', 202, { method: 'POST', body: {
      resourceSpans: [{ scopeSpans: [{ spans }] }],
    } });
    for (let i = 0; i < 100; i++) {
      if ((await ok(b, base + '/observation/trace-batches/' + receiptId, 200)).state === 'indexed') break;
      await delay(100);
    }
    const url = base + '/observation/traces/' + traceId;
    const full = await ok(b, url, 200);
    assert.equal(full.spans.length, 7);
    const evidence = targets.map(target => ({ ...target, revision: full.revision }));
    for (const [i, target] of evidence.entries()) {
      const detail = await ok(a, url + '?executionSpanId=' + target.executionSpanId, 200);
      assert.equal(detail.rootSpanId, target.executionSpanId);
      assert.equal(detail.spans[0].parentSpanId, undefined);
      assert.deepEqual(detail.spans.map(item => item.spanId), [target.spanId, ('c' + i).repeat(8)]);
    }
    await ok(a, url + '?executionSpanId=' + 'c0'.repeat(8), 404);
    const create = (key, rows) => ({ method: 'POST', key, body: { name: 'Order subagents',
      plan: { mode: 'score_only', evidence: rows, evaluators: assets.evaluators } } });
    const denied = await ok(b, path, 400, create('reject-sibling', [{ ...evidence[0], spanId: 'c1'.repeat(8) }]));
    assert.equal(denied.code, 'EXPERIMENT_TRACE_OUTPUT_MISSING');
    const experiment = await ok(a, path, 201, create('order-subagents', evidence));
    const endpoint = path + '/' + experiment.id;
    await ok(b, endpoint + '/runs', 202, { method: 'POST', key: 'start-subagents' });
    const report = await complete(experiment.id);
    assert.deepEqual(report.results.map(item => item.score), [100, 100, 100]);
    const rows = (await ok(b, endpoint, 200)).cases;
    assert.deepEqual(rows.map(row => row.executionSpanId), targets.map(target => target.spanId));
    assert.deepEqual(rows.map(row => row.input), agents.map(name => name + ' input'));
    assert.deepEqual(rows.map(row => row.actualOutput), targets.map(target => target.referenceOutput));
    const store = new pg.Client({ connectionString: (env.POSTGRESQL_URL || env.OPENGAUSS_URL) });
    await store.connect();
    try {
      const record = (await store.query('SELECT plan_json FROM evaluation_experiments WHERE experiment_id=$1', [experiment.id])).rows[0];
      const archive = createFilesystemArtifactStore(env.PLATFORM_ARTIFACT_DIRECTORY);
      const ctx = { projectId: 'default', workspaceId: 'default', principalId: 'observation-api', requestId: 'subtree-test' };
      for (const [i, item] of JSON.parse(record.plan_json).cases.entries()) {
        const parts = [];
        for await (const chunk of await archive.read(ctx, item.artifact)) parts.push(chunk);
        const frozen = JSON.parse(Buffer.concat(parts).toString());
        assert.deepEqual(frozen.spans.map(row => row.spanId), [targets[i].spanId, ('c' + i).repeat(8)]);
      }
    } finally {
      await store.end();
    }
    const child = targets[0];
    const draft = await ok(a, datasetPath + '/trace-drafts', 200, { method: 'POST', body: { traceId, spanId: child.spanId } });
    assert.equal(draft.values.input, 'intent input');
    assert.equal(draft.values.output, 'intent result');
    assert.equal(draft.values.trace.length, 2);
    const diagnosis = base + '/diagnosis/experiments/' + experiment.id + '/cases/' + encodeURIComponent(child.caseId) + '/diagnoses';
    const choices = await ok(a, diagnosis, 200);
    const preview = await ok(b, diagnosis, 200, { method: 'POST', body: { resultIds: [choices.candidates[0].id], preview: true } });
    assert.equal(preview.snapshot.executionSpanId, child.spanId);
    assert.equal(preview.snapshot.actualOutput, child.referenceOutput);
    const partial = await ok(a, path, 201, create('order-partial', evidence.slice(0, 1)));
    const partialPath = path + '/' + partial.id;
    const append = { method: 'POST', key: 'order-append', body: { cases: evidence.slice(1) } };
    const added = await ok(a, partialPath + '/cases', 201, append);
    assert.deepEqual(await ok(b, partialPath + '/cases', 201, append), added);
    assert.deepEqual((await ok(b, partialPath, 200)).cases.map(item => item.executionSpanId), targets.map(target => target.spanId));
    const lateSpan = span('dd'.repeat(8), child.spanId, 'later', { kind: 'llm', output: 'later response' }, 17);
    const later = await ok(b, base + '/observation/traces', 202, { method: 'POST', body: {
      resourceSpans: [{ scopeSpans: [{ spans: [lateSpan] }] }],
    } });
    for (let i = 0; i < 100; i++) {
      if ((await ok(a, base + '/observation/trace-batches/' + later.receiptId, 200)).state === 'indexed') break;
      await delay(100);
    }
    const updated = await ok(b, url, 200);
    assert.notEqual(updated.revision, full.revision);
    assert.equal(updated.spans.length, 8);
    const historical = await ok(a, diagnosis, 200, { method: 'POST', body: { resultIds: [choices.candidates[0].id], preview: true } });
    assert.equal(historical.inputHash, preview.inputHash);
    assert.equal(historical.snapshot.traceRevision, full.revision);
    assert.equal(historical.snapshot.actualOutput, child.referenceOutput);
    assert.equal(historical.capability.available, true);
    const unchanged = { ...targets[1], revision: updated.revision };
    const rerun = await ok(a, path, 201, create('order-unchanged', [unchanged]));
    await ok(b, path + '/' + rerun.id + '/runs', 202, { method: 'POST', key: 'start-unchanged' });
    assert.equal((await complete(rerun.id)).results[0].score, 100);
    const other = base + '/diagnosis/experiments/' + rerun.id + '/cases/' + encodeURIComponent(unchanged.caseId) + '/diagnoses';
    const candidates = await ok(b, other, 200);
    const again = await ok(a, other, 200, { method: 'POST', body: { resultIds: [candidates.candidates[0].id], preview: true } });
    assert.equal(again.snapshot.traceRevision, updated.revision);
    assert.equal(again.snapshot.actualOutput, unchanged.referenceOutput);
  });

  await t.test('scores the selected Trace output against the pinned dataset revision', async () => {
    const imported = await importIndexedTrace({
      format: 'agent-insight.trace-bundle', version: 1, rootExecutionId: 'experiment-root',
      executions: [{ execution: { id: 'experiment-root', query: 'Order A-1024', timestamp: '2026-11-27T00:00:01Z' },
        session: { interactions: [{ role: 'assistant', name: 'Answer', content: 'Shipped' }] } }],
    });
    const trace = await ok(b, base + '/observation/traces/' + imported.rootExecutionId, 200);
    const span = trace.spans.find(item => item.name === 'Answer');
    assert.ok(span);
    const draftPath = datasetPath + '/trace-drafts';
    const draftPreview = await ok(a, draftPath, 200, { method: 'POST', body: { traceId: trace.traceId } });
    assert.equal(draftPreview.source.revision, trace.revision);
    const backflowPath = datasetPath + '/backflow';
    const backflow = { method: 'POST', key: 'trace-backflow-from-history', body: {
      target: { mode: 'new', name: 'From an indexed Trace', fields: [{ key: 'response_text', label: 'Response', type: 'text' }] },
      cases: [{ source: draftPreview.source, values: {} }, { source: draftPreview.source, values: {} }],
      fieldMappings: [{ key: 'response_text', source: 'output' }],
    } };
    const [fromA, fromB] = await Promise.all([ok(a, backflowPath, 200, backflow), ok(b, backflowPath, 200, backflow)]);
    assert.deepEqual(fromA, fromB);
    assert.equal(fromA.inserted, 1);
    assert.equal(fromA.skippedDuplicates, 1);
    assert.equal((await ok(b, datasetPath + '/' + fromA.datasetId, 200)).cases[0].values.response_text, 'Shipped');
    assert.equal((await ok(b, backflowPath, 409, { ...backflow, body: { ...backflow.body,
      target: { ...backflow.body.target, name: 'Different dataset' },
    } })).code, 'EVALUATION_REQUEST_CONFLICT');
    const draft = { name: 'Score from Trace', plan: { ...assets, mode: 'score_only',
      evaluators: [...assets.evaluators, { key: 'preset-text-rouge', version: '1.0.0' }], evidence: [{
      caseId: 'order', traceId: trace.traceId, revision: trace.revision, spanId: span.spanId,
    }] } };
    const start = { method: 'POST', key: 'experiment-trace', body: draft };
    const [saved, replay] = await Promise.all([ok(a, path, 201, start), ok(b, path, 201, start)]);
    assert.equal(saved.state, 'draft');
    assert.deepEqual(replay, saved);
    assert.equal(saved.plan.cases, undefined);
    const collision = await ok(b, path, 409, { ...start, body: { ...draft, name: 'Changed' } });
    assert.equal(collision.code, 'EXPERIMENT_OPERATION_CONFLICT');
    await ok(b, datasetPath + '/' + dataset.id, 200, { method: 'PATCH', key: 'dataset-replace', revision: '1', body: {
      name: 'Orders', cases: [{ id: 'order', input: 'Where is order A-1024?', expectedOutput: 'Delivered' }],
    } });
    const runPath = path + '/' + saved.id + '/runs';
    const run = { method: 'POST', key: 'start-trace' };
    const [issued, duplicate] = await Promise.all([ok(a, runPath, 202, run), ok(b, runPath, 202, run)]);
    assert.deepEqual(issued, duplicate);
    const report = await complete(saved.id);
    assert.equal(report.job.id, issued.id);
    assert.equal(report.job.completedCases, 1);
    assert.equal(report.results[0].score, 100);
    assert.equal(report.results[0].evaluator.version, '1.0.0');
    assert.equal(report.experiment.plan.dataset.revision, '1');
    const refused = await ok(b, path.replace('/default/evaluation/', '/foreign/evaluation/') + '/' + saved.id + '/report', 403);
    assert.equal(refused.code, 'PROJECT_FORBIDDEN');
    const list = await ok(b, path, 200);
    const listRow = list.items.find(item => item.id === saved.id);
    assert.equal(listRow?.state, 'completed');
    assert.deepEqual(listRow.listSummary, { caseCount: 1, overallScore: 100, partial: false, watchMode: false, belowMaxCaseCount: 0 });
    const store = new pg.Client({ connectionString: (env.POSTGRESQL_URL || env.OPENGAUSS_URL) });
    await store.connect();
    const seedIds = Array.from({ length: 101 }, () => randomUUID());
    try {
      const foreignExperiment = randomUUID();
      await store.query(`INSERT INTO evaluation_experiments (
        project_id, workspace_id, owner_id, experiment_id, name, plan_json, view_plan_json,
        create_key, request_digest, created_at, total_cases, completed_cases, state, job_id, queued_at, results_json
      ) SELECT project_id, workspace_id, 'other-experiment-owner', $2, 'Private history', plan_json, view_plan_json,
        $2, request_digest, created_at - interval '1 second', total_cases, completed_cases, state, $3, queued_at, results_json
        FROM evaluation_experiments WHERE experiment_id=$1`, [saved.id, foreignExperiment, randomUUID()]);
      await store.query(`INSERT INTO evaluation_experiments (
        project_id, workspace_id, owner_id, experiment_id, name, plan_json, view_plan_json,
        create_key, request_digest, created_at, total_cases
      ) SELECT project_id, workspace_id, owner_id, ids.id, name, plan_json, view_plan_json, ids.id,
        request_digest, created_at + interval '1 hour', total_cases FROM evaluation_experiments
        CROSS JOIN unnest($2::varchar[]) AS ids(id) WHERE experiment_id=$1`, [saved.id, seedIds]);
      const firstPage = await ok(b, path + '?limit=100&offset=0', 200);
      assert.equal(firstPage.items.length, 100);
      assert.ok(firstPage.total > 100);
      const laterPage = await ok(a, path + '?limit=3&offset=100', 200);
      assert.equal(laterPage.total, firstPage.total);
      assert.ok(laterPage.items.some(item => item.id === saved.id));
      assert.ok(laterPage.items.every(item => !firstPage.items.some(first => first.id === item.id)));
      assert.deepEqual(await ok(a, path + '?limit=20&offset=' + laterPage.total, 200), { items: [], total: laterPage.total });
    } finally {
      await store.query('DELETE FROM evaluation_experiments WHERE experiment_id=ANY($1::varchar[])', [seedIds]);
      await store.end();
    }
    const overrideDraft = { ...draft, name: 'Experiment-specific reference', plan: { ...draft.plan,
      evidence: [{ ...draft.plan.evidence[0], referenceOutput: 'Experiment-only answer' }],
    } };
    const override = await ok(a, path, 201, { method: 'POST', key: 'create-reference-override', body: overrideDraft });
    assert.equal(override.plan.evidence[0].referenceOutput, 'Experiment-only answer');
    await ok(b, path + '/' + override.id + '/runs', 202, { method: 'POST', key: 'start-reference-override' });
    assert.equal((await complete(override.id)).results[0].score, 0);
    assert.equal((await ok(a, path + '/' + override.id, 200)).cases[0].expectedOutput, 'Experiment-only answer');
    assert.equal((await ok(a, datasetPath + '/' + dataset.id + '?revision=1', 200)).cases[0].expectedOutput, 'Shipped');

    const manyCases = Array.from({ length: 22 }, (_, index) => ({
      ...draft.plan.evidence[0], caseId: 'page-case-' + (index + 1), referenceOutput: 'Shipped',
    }));
    const pagedExperiment = await ok(a, path, 201, { method: 'POST', key: 'numbered-experiment-cases', body: {
      name: 'Numbered experiment cases', plan: { mode: 'score_only', evidence: manyCases, evaluators: assets.evaluators },
    } });
    const pagedPath = path + '/' + pagedExperiment.id;
    const page2 = await ok(b, pagedPath + '?page=2&limit=10', 200);
    assert.equal(page2.caseTotal, 22);
    assert.equal(page2.casePage, 2);
    assert.deepEqual(page2.cases.map(row => row.id), manyCases.slice(10, 20).map(row => row.caseId));
    const focused = await ok(a, pagedPath + '?page=1&limit=10&focusCaseId=page-case-21', 200);
    assert.equal(focused.casePage, 3);
    assert.deepEqual(focused.cases.map(row => row.id), ['page-case-21', 'page-case-22']);
    assert.deepEqual((await ok(b, pagedPath + '?cursor=page-case-20&limit=10', 200)).cases, focused.cases);
    assert.deepEqual(await ok(a, pagedPath + '?page=99&limit=10', 200), focused);
    await ok(a, pagedPath + '?page=0&limit=10', 400);
    await ok(a, pagedPath + '?page=2&cursor=page-case-20&limit=10', 400);
    await ok(a, pagedPath + '/cases/page-case-22', 200, { method: 'DELETE' });
    await ok(b, pagedPath + '/cases/page-case-21', 200, { method: 'DELETE' });
    const shrunken = await ok(a, pagedPath + '?page=3&limit=10&focusCaseId=page-case-21', 200);
    assert.equal(shrunken.casePage, 2);
    assert.equal(shrunken.caseTotal, 20);

    const catalog = await ok(b, datasetPath, 201, { method: 'POST', key: 'dataset-catalog-source', body: {
      name: 'Tool and Skill catalog', fields: [
        { key: 'available_tools', label: 'Tools', type: 'json' },
        { key: 'available_skills', label: 'Skills', type: 'json' },
      ],
      cases: [{ id: 'catalog-case', input: 'Where is order A-1024?', expectedOutput: 'Shipped', values: {
        available_tools: [{ name: 'lookup', inputSchema: { type: 'object' } }],
        available_skills: [{ name: 'orders' }],
      } }],
    } });
    const catalogSource = { dataset: { id: catalog.id, revision: catalog.revision, digest: catalog.digest }, caseId: 'catalog-case' };
    function catalogDraft(contextSource) {
      return { ...draft, name: 'Experiment-specific catalog', plan: { ...draft.plan,
        evidence: [{ ...draft.plan.evidence[0], referenceOutput: 'Shipped', contextSource }],
      } };
    }
    const changedCatalog = catalogDraft({ ...catalogSource, dataset: { ...catalogSource.dataset, digest: 'sha256:' + '0'.repeat(64) } });
    assert.equal((await ok(a, path, 409, { method: 'POST', key: 'context-source-changed', body: changedCatalog })).code,
      'EXPERIMENT_CONTEXT_SOURCE_CHANGED');
    const importedCatalog = await ok(a, path, 201, { method: 'POST', key: 'create-context-source', body: catalogDraft(catalogSource) });
    assert.deepEqual(importedCatalog.plan.evidence[0].contextSource, catalogSource);
    await ok(b, datasetPath + '/' + catalog.id, 200, { method: 'PATCH', key: 'replace-context-source', revision: '1', body: {
      name: 'Changed Tool and Skill catalog', fields: catalog.fields,
      cases: [{ ...catalog.cases[0], values: { available_tools: [{ name: 'changed' }] } }],
    } });
    const frozenStore = new pg.Client({ connectionString: (env.POSTGRESQL_URL || env.OPENGAUSS_URL) });
    await frozenStore.connect();
    try {
      const frozen = (await frozenStore.query('SELECT plan_json FROM evaluation_experiments WHERE experiment_id=$1', [importedCatalog.id])).rows[0];
      assert.deepEqual(JSON.parse(frozen.plan_json).cases[0].caseContext, {
        availableTools: [{ name: 'lookup', inputSchema: { type: 'object' } }],
        availableSkills: [{ name: 'orders' }],
      });
    } finally {
      await frozenStore.end();
    }
    await ok(b, path + '/' + importedCatalog.id + '/runs', 202, { method: 'POST', key: 'start-context-source' });
    assert.equal((await complete(importedCatalog.id)).results[0].score, 100);

    const feedbackPath = path + '/' + saved.id;
    const renamed = await ok(b, feedbackPath, 200, { method: 'PATCH', body: { name: 'Order evidence, reviewed' } });
    assert.equal(renamed.name, 'Order evidence, reviewed');
    const renamedReport = await ok(a, feedbackPath + '/report', 200);
    assert.equal(renamedReport.experiment.name, renamed.name);
    assert.deepEqual(renamedReport.results, report.results);
    const commentsPath = feedbackPath + '/comments';
    const managed = await ok(a, feedbackPath, 200);
    const [managedScore] = managed.results;
    assert.equal(managed.cases[0].progress.phase, 'result');
    assert.equal(managed.cases[0].progress.evaluators[0].state, 'scored');
    assert.equal(managed.cases[0].traceId, trace.traceId);
    const scorePath = feedbackPath + '/results/' + encodeURIComponent(managedScore.id);
    const diagnosisPath = base + '/diagnosis/experiments/' + saved.id + '/cases/order/diagnoses';
    const cases = await ok(a, diagnosisPath, 200);
    assert.equal(cases.candidates[0].id, managedScore.id);
    assert.equal(cases.candidates[0].score, 100);
    assert.deepEqual(cases.runs, []);
    const choices = { resultIds: [managedScore.id] };
    const preview = await ok(b, diagnosisPath, 200, { method: 'POST', body: { ...choices, preview: true } });
    assert.equal(preview.snapshot.actualOutput, 'Shipped');
    assert.equal(preview.snapshot.referenceOutput, 'Shipped');
    assert.equal(preview.snapshot.traceId, trace.traceId);
    const diagnose = { method: 'POST', key: 'diagnose-order', body: { ...choices, expectedInputHash: preview.inputHash } };
    assert.equal((await ok(a, diagnosisPath, 409, { ...diagnose, body: { ...diagnose.body, expectedInputHash: '0'.repeat(64) } })).code,
      'CASE_DIAGNOSIS_INPUT_CHANGED');
    const accepted = await ok(a, diagnosisPath, 202, diagnose);
    assert.equal((await ok(b, diagnosisPath, 202, diagnose)).id, accepted.id);
    assert.equal((await ok(b, diagnosisPath, 200)).runs[0].id, accepted.id);
    const diagnosisRunPath = base + '/diagnosis/runs/' + accepted.id;
    const deadline = Date.now() + 15_000;
    let caseReport = await ok(b, diagnosisRunPath, 200);
    while (['queued', 'running'].includes(caseReport.state) && Date.now() < deadline) {
      await delay(100);
      caseReport = await ok(b, diagnosisRunPath, 200);
    }
    assert.equal(caseReport.state, 'completed', JSON.stringify(caseReport));
    const frozenCase = readCaseDiagnosisContext(caseReport);
    assert.deepEqual(frozenCase, { experimentId: saved.id, caseId: 'order', inputHash: preview.inputHash, ...preview.snapshot });
    assert.deepEqual(caseReport.protocol.stages.map(step => [step.id, step.state]), [['inspect', 'completed']]);
    const findings = caseReport.protocol.result.findings;
    assert.ok(findings.some(finding => finding.code === 'TRACE_SPAN_COUNTS' && Number(finding.explanation) > 0));
    assert.ok(findings.some(finding => finding.code === 'CASE_DIAGNOSIS_RECORDED_SCORE' && finding.explanation === '100'));
    assert.equal((await ok(b, diagnosisPath.replace('/projects/default/', '/projects/foreign/'), 403)).code, 'PROJECT_FORBIDDEN');

    const comment = await ok(a, commentsPath, 201, { method: 'POST', body: {
      caseId: 'order', body: 'Verified against the archived response.',
    } });
    assert.equal(comment.canDelete, true);
    assert.deepEqual((await ok(b, commentsPath + '?caseId=order', 200)).items, [comment]);
    assert.deepEqual((await ok(b, commentsPath, 200)).items, []);
    assert.equal((await ok(a, scorePath, 200, { method: 'PATCH', body: {
      humanScore: 87, humanReason: 'Reviewed the order result.',
    } })).humanScore, 87);
    const [retained] = (await ok(b, feedbackPath, 200)).results;
    assert.equal(retained.score, 100);
    assert.equal(retained.humanScore, 87);
    assert.deepEqual(readCaseDiagnosisContext(await ok(a, diagnosisRunPath, 200)), frozenCase);
    assert.equal((await ok(b, path, 200)).items.find(item => item.id === saved.id).listSummary.overallScore, 93.5);
    assert.equal((await ok(b, feedbackPath + '/report', 200)).results.find(item => item.evaluator.key === managedScore.evaluator.key).humanScore, 87);
    const copy = { method: 'POST', key: 'copy-original-experiment' };
    const copies = feedbackPath + '/copies';
    const [cloned, repeated] = await Promise.all([ok(a, copies, 202, copy), ok(b, copies, 202, copy)]);
    assert.deepEqual(cloned, repeated);
    assert.notEqual(cloned.id, saved.id);
    assert.notEqual(cloned.runId, issued.id);
    const copiedReport = await complete(cloned.id);
    assert.deepEqual(copiedReport.experiment.plan, report.experiment.plan);
    assert.match(copiedReport.experiment.name, /^Agent 评测 \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/u);
    assert.notEqual(copiedReport.experiment.name, renamed.name);
    assert.equal(copiedReport.job.id, cloned.runId);
    assert.equal(copiedReport.results[0].score, 100);
    assert.equal(copiedReport.baselineTrend, undefined);
    const trendPath = path + '/' + cloned.id + '/report?includeBaseline=true';
    const trend = (await ok(b, trendPath, 200)).baselineTrend;
    assert.deepEqual(trend.map(({ experimentId, value, scoredCases, totalCases, isCurrent }) =>
      ({ experimentId, value, scoredCases, totalCases, isCurrent })), [
      { experimentId: saved.id, value: 93.5, scoredCases: 1, totalCases: 1, isCurrent: false },
      { experimentId: cloned.id, value: 100, scoredCases: 1, totalCases: 1, isCurrent: true },
    ]);
    assert.deepEqual((await ok(a, trendPath, 200)).baselineTrend, trend);
    assert.equal((await ok(b, path + '/' + cloned.id, 200)).results[0].humanScore, null);
    assert.deepEqual((await ok(b, path + '/' + cloned.id + '/comments?caseId=order', 200)).items, []);
    assert.deepEqual(await ok(b, copies, 202, copy), cloned);
    assert.equal((await ok(b, path + '/' + cloned.id + '/copies', 409, copy)).code, 'EXPERIMENT_OPERATION_CONFLICT');
    assert.equal((await ok(b, path + '/' + randomUUID() + '/copies', 404, { ...copy, key: 'copy-missing' })).code, 'EXPERIMENT_NOT_FOUND');
    assert.equal((await ok(b, copies.replace('/default/evaluation/', '/foreign/evaluation/'), 403, copy)).code, 'PROJECT_FORBIDDEN');
    await ok(b, copies, 401, { ...copy, authorized: false });
    assert.equal((await ok(b, copies, 400, { ...copy, key: 'copy-wrong-input', body: { environment: {} } })).code, 'EXPERIMENT_COPY_BODY_UNSUPPORTED');
    const sibling = managed.results.find(row => row.id !== managedScore.id);
    assert.ok(sibling);
    const siblingPath = feedbackPath + '/results/' + sibling.id;
    await ok(b, siblingPath, 200, { method: 'PATCH', body: { humanScore: 36, humanReason: 'Independent review.' } });
    const retryRoute = scorePath + '/retry';
    const retryWrite = { method: 'POST', key: 'rescore-order' };
    const [retryA, retryB] = await Promise.all([ok(a, retryRoute, 202, retryWrite), ok(b, retryRoute, 202, retryWrite)]);
    assert.deepEqual(retryA, retryB);
    const rerun = await waitForRetry(saved.id, 'order', retryA);
    assert.equal(rerun.cases[0].retry.state, 'completed', JSON.stringify(rerun));
    assert.equal(rerun.results.find(row => row.id === managedScore.id).score, 100);
    assert.equal(rerun.results.find(row => row.id === managedScore.id).humanScore, null);
    assert.equal(rerun.results.find(row => row.id === sibling.id).humanScore, 36);
    assert.deepEqual(await ok(b, retryRoute, 202, retryWrite), retryA);
    assert.equal((await ok(a, siblingPath + '/retry', 409, retryWrite)).code, 'EXPERIMENT_OPERATION_CONFLICT');
    assert.equal((await ok(a, feedbackPath + '/cases/order/retry', 409, { method: 'POST', key: 'already-scored' })).code,
      'EXPERIMENT_RETRY_NO_FAILED_RESULTS');
    assert.equal((await ok(b, retryRoute.replace('/projects/default/', '/projects/foreign/'), 403, retryWrite)).code, 'PROJECT_FORBIDDEN');
    await ok(b, scorePath, 200, { method: 'PATCH', body: { humanScore: null } });
    assert.equal((await ok(a, feedbackPath, 200)).results[0].humanScore, null);
    await ok(b, commentsPath + '/' + comment.id, 204, { method: 'DELETE' });
    assert.deepEqual((await ok(a, commentsPath + '?caseId=order', 200)).items, []);
  });

  await t.test('runs a real OpenCode process and scores its model response', { skip: !runtime }, async () => {
    const previousCalls = runtime.requests.length;
    const targets = await ok(a, base + '/evaluation/execution-targets', 200);
    assert.ok(targets.items.some(item => item.key === 'opencode'));
    const saved = await ok(b, path, 201, { method: 'POST', key: 'experiment-execute', body: {
      name: 'Execute and score', plan: { ...assets, mode: 'execute_then_score', executionTarget: 'opencode' },
    } });
    await ok(a, path + '/' + saved.id + '/runs', 202, { method: 'POST', key: 'start-execute' });
    const report = await complete(saved.id);
    assert.equal(report.results[0].score, 100);
    assert.equal(report.results[0].actualOutput, 'Shipped');
    const caseDetails = await ok(b, path + '/' + saved.id + '?caseId=order', 200);
    assert.equal(caseDetails.cases[0].actualOutput, 'Shipped');
    assert.equal(caseDetails.cases[0].expectedOutput, 'Shipped');
    const generatedBaseline = await ok(a, path + '/' + saved.id + '/report?includeBaseline=true', 200);
    assert.deepEqual(generatedBaseline.baselineTrend.map(point => [point.experimentId, point.value]), [[saved.id, 100]]);
    assert.equal(runtime.requests.length, previousCalls + 1, JSON.stringify(runtime.requests.slice(previousCalls).map(call =>
      call.messages.map(message => ({ role: message.role, content: JSON.stringify(message.content).slice(0, 180) })))));
    const call = runtime.requests[previousCalls];
    assert.match(JSON.stringify(call.messages), /Where is order A-1024\?/);
    // OpenCode 2.2 exposes its skill loader even with an empty isolated catalog.
    const toolNames = (call.tools ?? []).map(tool => tool.function.name);
    assert.deepEqual(toolNames.filter(name => name !== 'skill'), []);
    const managed = await ok(a, path + '/' + saved.id, 200);
    const retryWrite = { method: 'POST', key: 'rerun-executed-case' };
    const resultRetryPath = path + '/' + saved.id + '/results/' + managed.results[0].id + '/retry';
    const resultRetry = await ok(a, resultRetryPath, 202, { method: 'POST', key: 'rerun-runtime-result' });
    const rescored = await waitForRetry(saved.id, 'order', resultRetry);
    assert.equal(rescored.cases[0].actualOutput, 'Shipped');
    assert.equal(rescored.results[0].score, 100);
    assert.equal(runtime.requests.length, previousCalls + 1, 'single-result re-evaluation reuses the saved output');
    const rerunPath = path + '/' + saved.id + '/cases/order/retry';
    const [firstRetry, secondRetry] = await Promise.all([ok(a, rerunPath, 202, retryWrite), ok(b, rerunPath, 202, retryWrite)]);
    assert.deepEqual(firstRetry, secondRetry);
    const rerun = await waitForRetry(saved.id, 'order', firstRetry);
    assert.equal(rerun.cases[0].retry.state, 'completed', JSON.stringify(rerun));
    assert.equal(rerun.cases[0].actualOutput, 'Shipped');
    assert.equal(rerun.results[0].score, 100);
    assert.equal(rerun.results[0].id, managed.results[0].id);
    assert.equal(runtime.requests.length, previousCalls + 2);

    if (toolNames.includes('skill')) {
      const isolated = await ok(a, datasetPath, 201, { method: 'POST', key: 'isolated-skill-dataset', body: {
        name: 'Isolated skill check', cases: [{ id: 'probe', input: isolatedSkillPrompt, expectedOutput: 'Shipped' }],
      } });
      const probe = await ok(a, path, 201, { method: 'POST', key: 'isolated-skill-experiment', body: {
        name: 'Reject a tool-assisted response', plan: { ...assets, mode: 'execute_then_score', executionTarget: 'opencode',
          dataset: { id: isolated.id, revision: isolated.revision, digest: isolated.digest } },
      } });
      await ok(a, path + '/' + probe.id + '/runs', 202, { method: 'POST', key: 'start-isolated-skill' });
      let checked;
      for (let i = 0; i < 100; i++) {
        checked = await ok(b, path + '/' + probe.id + '/report', 200);
        if (['completed', 'failed'].includes(checked.job?.state)) break;
        await delay(100);
      }
      assert.equal(checked.job.state, 'failed', JSON.stringify(checked.job));
      assert.equal(checked.job.errorCode, 'AGENT_RUNTIME_FAILED');
      assert.deepEqual(checked.results, []);
    }
  });

  await t.test('executes only selected cases from a pinned dataset version', { skip: !runtime }, async () => {
    const callsBefore = runtime.requests.length;
    const cases = await ok(a, datasetPath, 201, { method: 'POST', key: 'selection-dataset', body: {
      name: 'Selectable cases', cases: [
        { id: 'excluded', input: 'Do not run this request.', expectedOutput: 'Shipped' },
        { id: 'selected', input: 'Run the selected order request.', expectedOutput: 'Shipped' },
      ],
    } });
    const plan = { ...assets, mode: 'execute_then_score', executionTarget: 'opencode',
      dataset: { id: cases.id, revision: cases.revision, digest: cases.digest }, caseIds: ['selected'] };
    const name = 'Run selected cases';
    await ok(a, path, 400, { method: 'POST', key: 'unknown-execution-case', body: {
      name, plan: { ...plan, caseIds: ['not-in-version'] },
    } });
    const saved = await ok(b, path, 201, { method: 'POST', key: 'selection-experiment', body: { name, plan } });
    assert.deepEqual(saved.plan.caseIds, ['selected']);
    await ok(a, path + '/' + saved.id + '/runs', 202, { method: 'POST', key: 'start-selection' });
    const report = await complete(saved.id);
    assert.equal(report.job.completedCases, 1);
    assert.deepEqual(report.results.map(row => [row.caseId, row.score]), [['selected', 100]]);
    const caseInputs = new Set(cases.cases.map(row => row.input));
    const dispatchedInputs = runtime.requests.slice(callsBefore).flatMap(call =>
      call.messages.filter(message => message.role === 'user' && caseInputs.has(message.content)).map(message => message.content));
    assert.deepEqual(dispatchedInputs, ['Run the selected order request.']);
  });

  await t.test('resumes a local OpenCode experiment after its last completed case', { skip: !runtime }, async () => {
    const callsBefore = runtime.requests.length;
    const firstPrompt = 'Complete the checkpointed case.';
    const nextPrompt = 'Complete the resumed case.';
    const hasPrompt = (call, prompt) => call.messages.some(message => message.role === 'user' && message.content === prompt);
    const cases = await ok(a, datasetPath, 201, { method: 'POST', key: 'checkpoint-dataset', body: {
      name: 'Checkpoint cases', cases: [
        { id: 'first', input: firstPrompt, expectedOutput: 'Shipped' },
        { id: 'second', input: nextPrompt, expectedOutput: 'Shipped' },
      ],
    } });
    const saved = await ok(a, path, 201, { method: 'POST', key: 'checkpoint-experiment', body: {
      name: 'Resume remaining cases', plan: { ...assets, mode: 'execute_then_score', executionTarget: 'opencode',
        dataset: { id: cases.id, revision: cases.revision, digest: cases.digest } },
    } });
    const experimentPath = path + '/' + saved.id;
    const run = await ok(a, experimentPath + '/runs', 202, { method: 'POST', key: 'start-checkpoint' });
    for (let attempt = 0; attempt < 120 && !runtime.requests.slice(callsBefore).some(call => hasPrompt(call, nextPrompt)); attempt++) {
      await delay(100);
    }
    assert.ok(runtime.requests.slice(callsBefore).some(call => hasPrompt(call, nextPrompt)));
    // Starting the next answer no longer implies the first grade has committed.
    let running = await ok(b, experimentPath + '/report', 200);
    for (let retry = 0; retry < 100 && !running.job.completedCases; retry++) {
      await delay(100);
      running = await ok(b, experimentPath + '/report', 200);
    }
    assert.equal(running.job.state, 'running');
    assert.equal(running.job.completedCases, 1);
    assert.deepEqual(running.results.map(row => [row.caseId, row.score]), [['first', 100]]);
    assert.equal(running.job.caseProgress.first.phase, 'result');
    assert.equal(running.job.caseProgress.second.phase, 'agent');

    const store = new pg.Client({ connectionString: (env.POSTGRESQL_URL || env.OPENGAUSS_URL) });
    await store.connect();
    let expiredLease;
    try {
      const { rows } = await store.query(
        "UPDATE evaluation_experiments SET lease_until=clock_timestamp()-interval '1 second' WHERE job_id=$1 AND state='running' RETURNING lease_token", [run.id]);
      assert.equal(rows.length, 1);
      expiredLease = rows[0].lease_token;
    } finally { await store.end(); }
    const { createPlatformStorage } = await import('../../../packages/core/foundation/storage/runtime/platform-runtime.ts');
    const { createExperimentRecords } = await import('../../../packages/core/evaluation/adapters/experiment-records.ts');
    const storage = createPlatformStorage({
      databaseUrl: (env.POSTGRESQL_URL || env.OPENGAUSS_URL), clickhouseUrl: env.CLICKHOUSE_URL,
      clickhouseDatabase: env.CLICKHOUSE_DATABASE, artifactDirectory: env.PLATFORM_ARTIFACT_DIRECTORY,
    });
    try {
      const records = createExperimentRecords(storage.transactional.runner, 'default');
      const worker = { projectId: 'default', workspaceId: 'default', principalId: 'evaluation-worker', requestId: 'stale-checkpoint' };
      assert.equal(await records.checkpointCase(worker, run.id, expiredLease, 'unowned-case', [], new Map()), false);
    } finally { await storage.close(); }
    const final = await complete(saved.id);
    assert.equal(final.job.completedCases, 2);
    assert.deepEqual(final.results.map(row => [row.caseId, row.score]), [['first', 100], ['second', 100]]);
    const calls = runtime.requests.slice(callsBefore);
    assert.equal(calls.filter(call => hasPrompt(call, firstPrompt)).length, 1);
    assert.equal(calls.filter(call => hasPrompt(call, nextPrompt)).length, 2);
  });

  await t.test('reports a failed experiment before any case completes', { skip: !runtime }, async () => {
    const cases = await ok(a, datasetPath, 201, { method: 'POST', key: 'failed-case-dataset', body: {
      name: 'OpenCode error', cases: [{ id: 'fails', input: 'Fail the first case.', expectedOutput: 'Shipped' }],
    } });
    const saved = await ok(a, path, 201, { method: 'POST', key: 'failed-case-experiment', body: {
      name: 'Fail before the first checkpoint', plan: { ...assets, mode: 'execute_then_score', executionTarget: 'opencode',
        dataset: { id: cases.id, revision: cases.revision, digest: cases.digest } },
    } });
    const experimentPath = path + '/' + saved.id;
    await ok(a, experimentPath + '/runs', 202, { method: 'POST', key: 'start-failed-case' });
    let report;
    for (let attempt = 0; attempt < 80; attempt++) {
      report = await ok(b, experimentPath + '/report', 200);
      if (report.job.state === 'failed') break;
      await delay(100);
    }
    assert.equal(report.job.state, 'failed');
    assert.equal(report.job.errorCode, 'AGENT_RUNTIME_FAILED');
    assert.equal(report.job.completedCases, 0);
    assert.deepEqual(report.results, []);
  });

  await t.test('cancelling on another instance interrupts execution and prevents result publication', { skip: !runtime }, async () => {
    const previousCalls = runtime.requests.length;
    const input = 'Hold this evaluation open.';
    const pending = await ok(a, datasetPath, 201, { method: 'POST', key: 'pending-dataset', body: {
      name: 'Pending second case', cases: [
        { id: 'finished', input: 'Score this case before cancellation.', expectedOutput: 'Shipped' },
        { id: 'hold', input, expectedOutput: 'Shipped' },
      ],
    } });
    const saved = await ok(b, path, 201, { method: 'POST', key: 'cancel-experiment', body: {
      name: 'Cancel during runtime', plan: { ...assets, mode: 'execute_then_score', executionTarget: 'opencode',
        dataset: { id: pending.id, revision: pending.revision, digest: pending.digest } },
    } });
    const experimentPath = path + '/' + saved.id;
    await ok(a, experimentPath + '/runs', 202, { method: 'POST', key: 'start-cancel' });
    for (let i = 0; i < 120 && !runtime.requests.slice(previousCalls).some(call => call.messages.some(message =>
      message.role === 'user' && message.content === input)); i++) await delay(100);
    assert.ok(runtime.requests.slice(previousCalls).some(call => call.messages.some(message => message.role === 'user' && message.content === input)));
    const cancelled = await ok(b, experimentPath + '/cancellation', 200, { method: 'PUT' });
    assert.equal(cancelled.job.state, 'cancelled');
    const cutoff = new AbortController();
    try {
      assert.equal(await Promise.race([runtime.holdClosed.then(() => true), delay(8000, false, { signal: cutoff.signal })]), true);
    } finally {
      cutoff.abort();
    }
    const report = await ok(a, experimentPath + '/report', 200);
    assert.equal(report.job.state, 'cancelled');
    assert.equal(report.job.completedCases, 1);
    assert.deepEqual(report.results.map(row => [row.caseId, row.score]), [['finished', 100]]);
  });

  await t.test('independent jobs run a configured Agent and cancel active work across instances', { skip: !runtime }, async () => {
    const jobs = base + '/evaluation/jobs';
    const before = runtime.requests.length;
    const started = await ok(a, jobs, 202, { method: 'POST', key: 'independent-execute-job', body: {
      ...assets, mode: 'execute_then_score', executionTarget: 'opencode',
    } });
    let job;
    for (let n = 0; n < 120; n++) {
      job = await ok(b, jobs + '/' + started.id, 200);
      if (!['queued', 'running'].includes(job.state)) break;
      await delay(100);
    }
    assert.equal(job?.state, 'succeeded', JSON.stringify(job));
    assert.equal((await ok(a, jobs + '/' + started.id + '/results', 200)).items[0].score, 100);
    assert.equal(runtime.requests.length, before + 1);
    const waiting = await ok(a, datasetPath, 201, { method: 'POST', key: 'hold-independent-dataset', body: {
      name: 'Hold independent evaluation', cases: [{ id: 'hold', input: 'Hold this evaluation open.', expectedOutput: 'Shipped' }],
    } });
    const pending = await ok(b, jobs, 202, { method: 'POST', key: 'independent-cancel-job', body: {
      ...assets, dataset: { id: waiting.id, revision: waiting.revision, digest: waiting.digest },
      mode: 'execute_then_score', executionTarget: 'opencode',
    } });
    for (let n = 0; n < 120 && runtime.requests.length < before + 2; n++) await delay(100);
    assert.equal(runtime.requests.length, before + 2);
    assert.equal((await ok(a, jobs + '/' + pending.id + '/cancellation', 200, { method: 'PUT' })).state, 'cancelled');
    assert.equal((await ok(b, jobs + '/' + pending.id, 200)).state, 'cancelled');
    assert.deepEqual((await ok(a, jobs + '/' + pending.id + '/results', 200)).items, []);
  });

  await t.test('Grayscale executes and scores both pinned Skill versions through OpenCode', { skip: !runtime }, async () => {
    const name = 'parcel-grayscale';
    const versions = ['First pinned version.', 'Second pinned version.'];
    for (const [index, text] of versions.entries()) {
      const upload = new FormData();
      upload.append('paths', name + '/SKILL.md');
      upload.append('files', new Blob(['---\nname: parcel-grayscale\ndescription: Parcel tracking\n---\n# Shipped\n' + text]), 'SKILL.md');
      const response = await fetch(a + base + '/optimization/skills/upload', { method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Idempotency-Key': 'grayscale-skill-' + index },
        body: upload });
      assert.equal(response.status, 201);
      assert.equal((await response.json()).version, index + 1);
    }
    const before = runtime.requests.length;
    const gray = base + '/diagnosis/grayscale-tasks';
    const definition = await ok(a, gray, 201, { method: 'POST', key: 'grayscale-runtime-task', body: {
      taskName: 'Pinned Skill comparison', skillName: name, versionA: 1, versionB: 2, autoEval: true,
      evaluators: assets.evaluators, source: { kind: 'dataset', dataset: assets.dataset, executionTarget: 'opencode' },
    } });
    const detail = gray + '/' + definition.id;
    const command = { method: 'POST', key: 'grayscale-runtime-case', body: { action: 'start', caseIds: ['order'] } };
    const [firstRun, replay] = await Promise.all([ok(a, detail, 202, command), ok(b, detail, 202, command)]);
    assert.deepEqual(firstRun, replay);
    let result;
    for (let attempt = 0; attempt < 120; attempt++) {
      result = await ok(b, detail, 200);
      if (!result.activeRun) break;
      await delay(100);
    }
    const { a: control, b: treatment } = result.caseStatesJson.order;
    assert.equal(control.score, 100, JSON.stringify(result));
    assert.equal(treatment.score, 100, JSON.stringify(result));
    assert.equal(runtime.requests.length, before + 2);
    for (const [index, text] of versions.entries()) {
      const messages = runtime.requests[before + index].messages;
      assert.ok(JSON.stringify(messages).includes(text));
      assert.ok(!JSON.stringify(messages).includes(versions[1 - index]));
    }
    const rescore = await ok(b, detail, 202, { method: 'POST', key: 'grayscale-pinned-rescore',
      body: { action: 'retry-run', caseId: 'order', side: 'b', runIndex: treatment.runIndex } });
    assert.notEqual(rescore.id, firstRun.id);
    for (let attempt = 0; attempt < 120; attempt++) {
      result = await ok(a, detail, 200);
      if (!result.activeRun) break;
      await delay(100);
    }
    assert.deepEqual(result.caseStatesJson.order.a, control);
    assert.equal(result.caseStatesJson.order.b.score, 100);
    assert.equal(runtime.requests.length, before + 2, 'rescoring uses the saved output');
  });

  await t.test('pushes a durable command across instances and retries delivery after disconnection', { skip: !runtime }, async t => {
    const devicePath = base + '/clients/' + deviceId;
    const commandsPath = devicePath + '/commands';
    assert.equal((await request(a, commandsPath))[0], 404, 'the task path requires a WebSocket upgrade');
    assert.equal(await openDeviceSocket(t, a, commandsPath, token).status, 401);
    assert.equal(await openDeviceSocket(t, b, commandsPath.replace(deviceId, 'another-device'), deviceToken).status, 403);
    const firstConnection = openDeviceSocket(t, b, commandsPath, deviceToken);
    assert.equal(await firstConnection.status, 101);

    const seed = randomUUID().replaceAll('-', '');
    const input = { executionMode: 'harbor', runId: 'ws-run', caseId: 'ws-case', prompt: 'A complete device task', timeoutMs: 1000,
      traceId: seed, spanId: seed.slice(0, 16), model: 'fixture/selected' };
    const artifactStore = createFilesystemArtifactStore(env.PLATFORM_ARTIFACT_DIRECTORY);
    const context = { projectId: 'default', workspaceId: 'default', principalId: 'observation-api', requestId: 'ws-system-test' };
    const payload = await artifactStore.put(context, [Buffer.from(JSON.stringify(input))]);
    const command = { messageId: 'ws-delivery-' + seed, correlationId: input.runId, type: 'evaluation.execute', version: '5', payload };
    const enqueue = { method: 'POST', key: command.messageId, body: command };
    const delivered = pushedCommand(firstConnection.socket, 6000);
    void delivered.catch(() => {});
    await delay(100);
    assert.deepEqual(await ok(a, commandsPath, 202, enqueue), { id: command.messageId });
    assert.deepEqual(await ok(b, commandsPath, 202, enqueue), { id: command.messageId });
    const receiptPath = devicePath + '/messages/' + command.messageId;
    assert.deepEqual(await ok(a, receiptPath, 200), { messageId: command.messageId, state: 'queued' });

    const first = await delivered;
    assert.deepEqual(first, { ...command, attempt: 1, input });
    const disconnected = once(firstConnection.socket, 'close');
    firstConnection.socket.terminate();
    await disconnected;

    const recovered = openDeviceSocket(t, a, commandsPath, deviceToken);
    assert.equal(await recovered.status, 101);
    const replay = await pushedCommand(recovered.socket, 44_000);
    assert.deepEqual(replay, { ...first, attempt: 2 });

    const peer = openDeviceSocket(t, b, commandsPath, deviceToken);
    assert.equal(await peer.status, 101);
    const ack = (socket, delivery) => receipt(socket, 'ACK', delivery, { receivedDigest: payload.digest });
    const stale = await ack(peer.socket, first);
    assert.deepEqual(stale.error, { status: 409, code: 'DEVICE_COMMAND_ATTEMPT_STALE' });
    const received = await Promise.all([ack(recovered.socket, replay), ack(peer.socket, replay)]);
    assert.deepEqual(received.map(frame => frame.state), ['received', 'received']);
    assert.deepEqual(await ok(b, receiptPath, 200), { messageId: command.messageId, state: 'received' });

    const failure = { code: 'FIXTURE_TERMINAL_RESULT', message: 'A terminal fixture result.', error_id: randomUUID(),
      request_id: randomUUID(), retryable: false };
    const outcome = { messageId: command.messageId, attempt: replay.attempt, outcome: 'failed', error: failure };
    const result = { messageId: command.messageId, state: 'failed', error: failure };
    for (const socket of [peer.socket, recovered.socket]) {
      assert.equal((await receipt(socket, 'RESULT', replay, { result: outcome })).state, 'failed');
    }
    assert.equal((await ack(peer.socket, replay)).state, 'failed');
    await assert.rejects(pushedCommand(recovered.socket, 1250), { name: 'AbortError' });
    assert.deepEqual(await ok(a, receiptPath, 200), result);
  });

  await t.test('dispatches to a separate device, archives its Trace and scores the indexed output', { skip: !runtime }, async t => {
    const devicePath = base + '/clients/' + deviceId + '/commands';
    assert.equal((await request(a, devicePath))[0], 404, 'the task path requires a WebSocket upgrade');
    assert.equal(await openDeviceSocket(t, b, devicePath.replace(deviceId, 'other-device'), deviceToken).status, 403);
    const denied = await fetch(a + datasetPath, { headers: { authorization: 'Bearer ' + deviceToken } });
    assert.equal(denied.status, 401, 'device token cannot read project datasets');

    const client = spawn(process.execPath, ['--import', 'tsx', 'apps/client/cli/execute-evaluations.ts'], {
      cwd: root,
      env: {
        ...process.env, DEVICE_CLIENT_URL: b, DEVICE_CLIENT_PROJECT_ID: 'default',
        DEVICE_CLIENT_ID: deviceId, DEVICE_CLIENT_TOKEN: deviceToken,
        DEVICE_CLIENT_STATE_DIRECTORY: await mkdtemp(join(tmpdir(), 'agent-insight-device-st-')),
        ...deviceOpenCodeEnv(runtimeBinary, runtime),
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let deviceLog = '';
    client.stderr.on('data', chunk => { deviceLog = (deviceLog + chunk).slice(-2048); });
    const closed = new Promise(resolve => client.once('close', resolve));
    t.after(async () => { client.kill('SIGTERM'); await closed; });
    const requestsBefore = runtime.requests.length;
    const saved = await ok(b, path, 201, { method: 'POST', key: 'device-experiment', body: {
      name: 'Device execution', plan: { ...assets, mode: 'execute_then_score', executionTarget: 'device' },
    } });
    const run = await ok(a, path + '/' + saved.id + '/runs', 202, { method: 'POST', key: 'device-start' });
    let report;
    try {
      report = await complete(saved.id);
    } catch (error) {
      throw new Error('Device experiment failed; device log: ' + deviceLog, { cause: error });
    }
    const [result] = report.results;
    assert.equal(result.score, 100);
    assert.match(result.traceId, /^[0-9a-f]{32}$/);
    assert.ok(result.evidence.sourceTrialId);
    assert.equal(runtime.requests.length, requestsBefore + 1);
    const trace = await ok(a, base + '/observation/traces/' + result.traceId, 200);
    const span = trace.spans.find(span => span.spanId === trace.rootSpanId);
    assert.equal(span.attributes.output, 'Shipped');
    assert.ok(BigInt(span.endTimeUnixNano) > BigInt(span.startTimeUnixNano));

    const store = new pg.Client({ connectionString: (env.POSTGRESQL_URL || env.OPENGAUSS_URL) });
    await store.connect();
    try {
      const { rows: [command] } = await store.query(`SELECT state, attempt FROM device_command_deliveries
        WHERE project_id=$1 AND client_id=$2 AND message_id LIKE $3`, ['default', deviceId, result.traceId + '%']);
      assert.deepEqual(command, { state: 'processed', attempt: 1 });
      const { rows: [receipt] } = await store.query(`SELECT b.receipt_id, b.state, b.principal_id FROM observation_batches b
        JOIN observation_trace_batches t ON b.receipt_id=t.receipt_id WHERE t.project_id=$1 AND t.trace_id=$2`, ['default', result.traceId]);
      assert.equal(receipt.state, 'indexed');
      assert.equal(receipt.principal_id, 'observation-api', 'Trace belongs to the experiment owner');
      const raw = await fetch(b + base + '/observation/trace-batches/' + receipt.receipt_id + '/raw', {
        headers: { authorization: 'Bearer ' + token },
      });
      assert.equal(raw.status, 200);
      const packet = await raw.json();
      assert.equal(packet.resourceSpans[0].scopeSpans[0].spans[0].traceId, result.traceId);
      assert.equal(report.job.id, run.id);
    } finally {
      await store.end();
    }
  });

  await t.test('isolates repeated team executions and verifies dispatch sessions and handoff senders across instances', async () => {
    const subject = 'openjiuwen.execution.subject.id';
    const spans = [], cases = [], evidence = [];
    const lead = '11'.repeat(8), worker = '22'.repeat(8), receiptId = '33'.repeat(8);
    const start = BigInt(Date.now() - 60000) * 1000000n;
    function add(traceId, spanId, parentSpanId, name, offset, duration, fields) {
      spans.push({ traceId, spanId, parentSpanId, name, startTimeUnixNano: String(start + BigInt(offset) * 1000000n),
        endTimeUnixNano: String(start + BigInt(offset + duration) * 1000000n),
        attributes: Object.entries(fields).map(([key, stringValue]) => ({ key, value: { stringValue } })) });
    }
    for (const id of ['same', 'linked', 'scoped', 'local-dispatch-ok', 'local-dispatch-conflict', 'local-dispatch-fallback']) {
      const root = randomUUID().replaceAll('-', ''), session = randomUUID();
      const scope = { 'device.id': 'test', 'evaluation.run_id': randomUUID(), 'evaluation.case_id': id,
        'gen_ai.conversation.id': session, 'task.id': session, 'agentteam.team.id': randomUUID(), 'openjiuwen.request.id': randomUUID() };
      add(root, lead, undefined, 'leader', 0, 500, { ...scope, 'gen_ai.operation.name': 'invoke_agent',
        'openjiuwen.execution.subject.kind': 'team_leader', [subject]: 'leader', input: id, output: 'ok' });
      for (const i of [0, 1]) {
        // Both child traces reuse the execution and call Span IDs, but return opposite results.
        const child = id === 'same' || id.startsWith('local-') ? root : randomUUID().replaceAll('-', '');
        const execution = child === root && i ? '44'.repeat(8) : worker;
        const call = child === root && i ? '55'.repeat(8) : receiptId;
        add(child, execution, child === root ? lead : undefined, 'collector', 10 + i * 200, 150, { ...scope,
          'gen_ai.operation.name': 'invoke_agent', 'openjiuwen.execution.subject.kind': 'team_member',
          [subject]: 'worker', 'openjiuwen.execution.subject.display_name': 'collector',
          'openjiuwen.execution.subject.parent_id': 'leader', 'agentteam.task.id': 't' + i });
        add(child, call, execution, 'receipt', 20 + i * 200, 10, { [subject]: 'worker',
          'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'receipt', 'tool.status': i ? 'completed' : 'failed' });
      }
      if (id.startsWith('local-')) {
        add(root, '66'.repeat(8), lead, 'dispatch', 5, 3, {
          [subject]: 'leader', 'agentteam.task.id': 't1', 'agentteam.task.action': 'dispatch',
          'agentteam.task.assignee': 'worker', 'tool.status': 'completed',
          ...(id === 'local-dispatch-fallback' ? { 'task.id': 'other' } :
            { 'gen_ai.conversation.id': session, 'agentteam.session.id': id === 'local-dispatch-ok' ? session : 'other' }),
        });
      }
      const check = { member: 'collector', label: 'receipt', tool: 'receipt', ...(id === 'scoped' && { taskId: 't0' }) };
      cases.push({ id, input: id, expectedOutput: 'ok', trajectory: JSON.stringify({ teamChecks: [check] }) });
      evidence.push({ caseId: id, traceId: root, spanId: lead });
    }
    const handoffs = new Map();
    function handoff(id, accepted, { dispatch, display, from = 'auditor', memberFields, messageFields }) {
      const root = randomUUID().replaceAll('-', ''), session = randomUUID();
      const child = dispatch ? randomUUID().replaceAll('-', '') : root;
      const member = 'team-member:' + session + ':teamA:auditor';
      const scope = { 'device.id': 'test', 'evaluation.run_id': randomUUID(), 'evaluation.case_id': id,
        'gen_ai.conversation.id': session, 'task.id': session, 'agentteam.team.id': 'teamA' };
      const output = '{"validIds":["42"]}';
      add(root, lead, undefined, 'leader', 0, 500, { ...scope, 'openjiuwen.request.id': randomUUID(),
        'gen_ai.operation.name': 'invoke_agent', 'openjiuwen.execution.subject.kind': 'team_leader',
        [subject]: 'leader', input: id, output });
      if (dispatch) add(root, '44'.repeat(8), lead, 'dispatch', 5, 3, {
        [subject]: 'leader', 'agentteam.task.id': 't', 'agentteam.task.action': 'dispatch',
        'agentteam.task.assignee': member, 'tool.status': 'completed', 'gen_ai.tool.call.result': '{"success":true}',
        ...dispatch(session),
      });
      add(child, worker, dispatch ? undefined : lead, 'auditor', 10, 150, { ...scope,
        'gen_ai.operation.name': 'invoke_agent', 'openjiuwen.execution.subject.kind': 'team_member',
        [subject]: member, 'gen_ai.agent.name': 'auditor', 'openjiuwen.execution.subject.parent_id': 'leader',
        'agentteam.task.id': 't', ...(display && { 'openjiuwen.execution.subject.display_name': display }), ...memberFields });
      add(child, receiptId, worker, 'send_message', 20, 10, { [subject]: member, 'gen_ai.operation.name': 'execute_tool',
        ...messageFields?.(session),
        'gen_ai.tool.name': 'send_message', 'tool.status': 'completed', 'agentteam.message.recipient': 'team-leader',
        'gen_ai.tool.call.arguments': JSON.stringify({ to: 'team-leader', content: output }),
        'gen_ai.tool.call.result': JSON.stringify({ success: true, data: { type: 'message', from: from === 'id' ? member : from, to: 'team-leader' } }) });
      const teamChecks = [
        { member, label: 'handoff', tool: 'send_message', validIds: { expected: ['42'] } },
        { member: 'leader', label: 'merge', tool: 'delivery', validIds: { mergeFrom: [1], exclude: [] } },
      ];
      cases.push({ id, input: id, expectedOutput: output, trajectory: JSON.stringify({ teamChecks }) });
      evidence.push({ caseId: id, traceId: root, spanId: lead });
      handoffs.set(id, { member, linked: !memberFields && (!dispatch || !!messageFields || accepted), accepted,
        incomplete: !accepted && !!(dispatch || memberFields || messageFields) });
    }
    handoff('session-ok', true, { dispatch: s => ({ 'gen_ai.conversation.id': s }) });
    handoff('session-wrong', false, { dispatch: () => ({ 'gen_ai.conversation.id': 'other' }) });
    handoff('session-conflict', false, { dispatch: s => ({ 'gen_ai.conversation.id': s, 'agentteam.session.id': 'other' }) });
    handoff('session-fallback', false, { dispatch: () => ({ 'task.id': 'other' }) });
    handoff('member-conflict', false, { memberFields: { 'agentteam.session.id': 'other' } });
    handoff('message-fallback', false, { messageFields: () => ({ 'task.id': 'other' }) });
    handoff('remote-message-conflict', false, { dispatch: s => ({ 'agentteam.session.id': s }),
      messageFields: s => ({ 'gen_ai.conversation.id': s, 'agentteam.session.id': 'other' }) });
    handoff('remote-message-ok', true, { dispatch: s => ({ 'task.id': s }),
      messageFields: s => ({ 'agentteam.session.id': s, 'task.id': 'legacy' }) });
    const display = 'Quality Reviewer';
    handoff('sender-simple', true, {});
    handoff('sender-runtime', true, { display });
    handoff('sender-subject', true, { display, from: 'id' });
    handoff('sender-display', true, { display, from: display });
    handoff('sender-other', false, { display, from: 'other-member' });
    const batch = await ok(a, base + '/observation/traces', 202, { method: 'POST',
      body: { resourceSpans: [{ scopeSpans: [{ spans }] }] } });
    await indexed(b, batch.receiptId);
    for (const row of evidence) {
      const team = await ok(b, base + '/observation/team-runs/' + row.traceId, 200);
      const expected = handoffs.get(row.caseId);
      assert.equal(team.incomplete, expected?.incomplete ?? ['local-dispatch-conflict', 'local-dispatch-fallback'].includes(row.caseId), row.caseId);
      assert.equal(team.executions.filter(e => e.subject === (expected?.member ?? 'worker')).length,
        expected ? Number(expected.linked) : 2, row.caseId);
      row.revision = team.traceRevision;
    }
    const { id, revision, digest } = await ok(b, datasetPath, 201, { method: 'POST', key: 'execution-set',
      body: { name: 'Repeated member', datasetKind: 'trajectory', cases } });
    const saved = await ok(a, path, 201, { method: 'POST', key: 'execution-score', body: {
      name: 'Execution scope', plan: { mode: 'score_only', evaluators: [{ key: 'preset-team-checks', version: '1.0.0' }],
        dataset: { id, revision, digest }, evidence } } });
    await ok(b, path + '/' + saved.id + '/runs', 202, { method: 'POST', timeout: 45_000, key: 'execution-start' });
    const { results } = await complete(saved.id, 900);
    assert.deepEqual(results.map(r => r.caseId).sort(), cases.map(c => c.id).sort());
    for (const result of results) {
      const point = result.evidence.points[0], proof = point.evidence.json;
      const expected = handoffs.get(result.caseId);
      if (expected) {
        assert.deepEqual(result.evidence.points.map(p => p.score), expected.accepted ? [100, 100] : [null, null], result.caseId);
        if (expected.incomplete) assert.equal(proof.resolution, 'incomplete_evidence', result.caseId);
        else if (!expected.accepted) assert.equal(proof.handoffIssue, 'conflicting_receipt');
        continue;
      }
      assert.equal(proof.matchedExecutions, 2);
      if (result.caseId === 'local-dispatch-ok') {
        assert.equal(result.score, 100);
        assert.equal(proof.executionSpanId, '44'.repeat(8));
        assert.equal(proof.resolution, 'dispatch');
      } else if (result.caseId === 'scoped') {
        assert.equal(result.score, 0);
        assert.equal(proof.executionSpanId, worker);
        assert.equal(proof.taskId, 't0');
      } else {
        assert.equal(result.status, 'unscored');
        assert.equal(point.status, 'unknown');
        assert.equal(point.score, null);
        assert.equal(proof.resolution, result.caseId.startsWith('local-') ? 'incomplete_evidence' : 'ambiguous_execution');
        assert.equal(proof.spanId, undefined);
      }
    }
  });

  await t.test('runs separate team cases through v6 command delivery, scoring and frozen diagnosis', async t => {
    const agent = 'jiuwen-ee-' + 'c'.repeat(32);
    const roles = [{ id: 'collector', skills: ['collect'] }, { id: 'auditor', skills: ['audit'] }];
    const teamQuota = { used: 2, limit: 5, observedAt: Date.now() };
    const teamAssets = ['swarm_skill', 'agent_group'].map(kind => ({ kind, name: 'test-' + kind, roles }));
    const installation = await ok(a, '/v1/platform/reliability/install-tokens', 201, { method: 'POST', body: { platform: 'linux' } });
    const { clientId, deviceCredential } = await ok(b, base + '/platform/reliability/clients/register', 201, {
      method: 'POST', authorized: false, body: { installToken: installation.installToken, client: { name: 'Team device' },
        capabilities: { platforms: [{ id: 'openjiuwen', models: ['fixture'], evaluationAgents: [
          { id: agent, label: 'Invoices', models: ['fixture'], teamAssets, teamQuota }] }] } },
    });
    const connection = openDeviceSocket(t, b, base + '/clients/' + clientId + '/commands', deviceCredential);
    assert.equal(await connection.status, 101);
    const { socket } = connection;
    const peer = openDeviceSocket(t, a, base + '/clients/' + clientId + '/commands', deviceCredential);
    assert.equal(await peer.status, 101);
    const capabilities = [{ type: 'evaluation.execute', version: '5' }, { type: 'evaluation.execute', version: '6' }];
    const ready = once(socket, 'message', { signal: AbortSignal.timeout(8000) });
    socket.send(JSON.stringify({ type: 'REQUEST', requestId: randomUUID(), operation: deviceCommandReadyOperation,
      version: '1', payload: { capabilities } }));
    await ready;
    const { agents } = await ok(a, base + '/evaluation/execution-targets?view=agents', 200);
    const target = agents.flatMap(row => row.targets).find(target => target.clientId === clientId);
    assert.deepEqual(target?.teamAssets, teamAssets);
    assert.deepEqual(target?.teamQuota, teamQuota);
    const deviceSelection = { clientId, platform: 'openjiuwen', agent, model: 'fixture' };
    const trajectory = JSON.stringify({ teamChecks: roles.map(role => ({
      member: role.id, label: role.id, skill: role.skills[0],
    })) });
    const cases = ['M374', 'M375', 'M376'].map(id => ({ id, input: 'Check ' + id,
      expectedOutput: JSON.stringify({ validIds: [id] }), trajectory }));
    const { id, revision, digest } = await ok(a, datasetPath, 201, { method: 'POST', key: 'team-set',
      body: { name: 'Invoices', datasetKind: 'trajectory', cases } });
    const evaluators = ['preset-team-valid-ids', 'preset-team-checks'].map(key => ({ key, version: '1.0.0' }));
    const traces = new Set();
    const attrs = values => Object.entries(values).map(([key, stringValue]) => ({ key, value: { stringValue } }));
    // History groups by member name. Provide the matching native executions and tool-call IDs
    // so this positive test proves identity rather than relying on an incomplete snapshot.
    const nativeTraces = new Map();
    async function publishNative(session, team, records) {
      const traceId = randomUUID().replaceAll('-', '');
      const clock = { startTimeUnixNano: '1720000000000000000', endTimeUnixNano: '1720000002000000000' };
      const root = '1'.repeat(16);
      const spans = ['team-leader', ...roles.map(role => role.id)].flatMap((name, i) => {
        const spanId = String(i + 1).repeat(16);
        const info = { 'gen_ai.agent.name': name, 'gen_ai.conversation.id': session, 'task.id': session,
          'openjiuwen.execution.subject.kind': i ? 'team_member' : 'team_leader',
          'openjiuwen.execution.subject.id': 'team-member:' + session + ':' + team + ':' + name };
        const row = (id, op, parentSpanId, data = {}) => ({ traceId, spanId: id, parentSpanId, ...clock,
          name: op + ' ' + name, attributes: attrs({ ...info, 'gen_ai.operation.name': op, ...data }) });
        return [row(spanId, 'invoke_agent', i ? root : undefined), row('a' + spanId.slice(1), 'chat', spanId),
          ...(i ? [row('b' + spanId.slice(1), 'execute_tool', spanId, { 'gen_ai.tool.name': 'skill_tool',
            'gen_ai.tool.call.id': records[(i - 1) * 2].tool_call.tool_call_id })] : [])];
      });
      await ok(a, base + '/observation/traces', 202, { method: 'POST', body: { resourceSpans: [{ scopeSpans: [{ spans }] }] } });
      return traceId;
    }
    for (const assetRef of teamAssets) {
      const collaboration = { mode: 'team', assetRef };
      const saved = await ok(a, path, 201, { method: 'POST', key: 'team-' + assetRef.kind, body: { name: 'Group ' + assetRef.kind,
        plan: { dataset: { id, revision, digest }, evaluators, mode: 'device_execute_then_score',
          executionTarget: 'registered-device', deviceSelection, collaboration, concurrency: 1 } } });
      await ok(a, path + '/' + saved.id + '/runs', 202, { method: 'POST', timeout: 45_000, key: 'team-start-' + assetRef.kind });
      for (const row of cases) {
        const command = await pushedCommand(socket, 45000, capabilities);
        assert.equal(command.version, '6');
        assert.deepEqual(command.input.collaboration, collaboration);
        assert.equal(command.input.caseId, row.id);
        assert.equal((await receipt(socket, 'ACK', command, { receivedDigest: command.payload.digest })).state, 'received');
        const handler = createEvaluationCommandHandler({ async execute(input) {
          const session = randomUUID(), request = randomUUID(), team = randomUUID();
          const records = roles.flatMap(({ id: member_name, skills }, i) => {
            const fields = { member_name, role: 'teammate', team_id: team };
            const tool_call_id = randomUUID();
            return [
              { ...fields, event_type: 'chat.tool_call', timestamp: 1720000000 + i,
                tool_call: { name: 'skill_tool', tool_call_id, arguments: JSON.stringify({ skill_name: skills[0] }) } },
              { ...fields, event_type: 'chat.tool_result', timestamp: 1720000000.5 + i, success: true, tool_call_id },
            ];
          });
          nativeTraces.set(input.traceId, await publishNative(session, team, records));
          const teamTrace = encodeTeamHistory(records, { session, request, team, prompt: input.prompt,
            asset: assetRef.name, source: assetRef.kind, rootId: input.spanId, traceId: input.traceId, leaderTime: 1720000003 });
          return { nativeTrace: { sessionId: session, requestId: request, text: row.id === 'M376' ? 'invalid' : row.expectedOutput }, teamTrace };
        } }, { clientId }, '6');
        const result = await handler.execute(command);
        assert.equal(result.outcome, 'processed', JSON.stringify(result.error));
        const submit = (channel, value = result) => receipt(channel, 'RESULT', command, { result: value });
        if (row.id === 'M375') {
          const replies = await Promise.all([submit(socket), submit(peer.socket)]);
          assert.deepEqual(replies.map(frame => frame.state), ['processed', 'processed'], JSON.stringify(replies));
        } else {
          assert.equal((await submit(socket)).state, 'processed');
        }
        if (row.id === 'M374') {
          // Simulate a lost receipt and a reconnect to another API after the archive time changed.
          await delay(30);
          assert.equal((await submit(peer.socket)).state, 'processed');
          const changed = structuredClone(result);
          changed.trace.resourceSpans[0].scopeSpans[0].spans[1].name = 'changed member';
          assert.deepEqual((await submit(peer.socket, changed)).error, { status: 409, code: 'DEVICE_COMMAND_RESULT_CONFLICT' });
          assert.equal((await submit(peer.socket)).state, 'processed');
        }
      }
      const report = await complete(saved.id, 900);
      assert.equal(report.results.length, 6);
      for (const row of report.results) {
        assert.ok(row.traceId);
        traces.add(row.traceId);
        assert.equal(row.score, row.caseId === 'M376' && row.evaluator.key === evaluators[0].key ? 0 : 100, JSON.stringify(row));
      }
      const route = base + '/diagnosis/experiments/' + saved.id + '/cases/M376/diagnoses';
      const choices = await ok(a, route, 200);
      const resultIds = choices.candidates.map(row => row.id);
      const preview = await ok(b, route, 200, { method: 'POST', body: { resultIds, preview: true } });
      assert.deepEqual(preview.snapshot.results.map(row => row.score).sort(), [0, 100]);
      const accepted = await ok(a, route, 202, { method: 'POST', key: 'team-review-' + assetRef.kind,
        body: { resultIds, expectedInputHash: preview.inputHash } });
      const endpoint = base + '/diagnosis/runs/' + accepted.id;
      let run = await ok(b, endpoint, 200);
      for (let i = 0; i < 100 && ['queued', 'running'].includes(run.state); i++) {
        await delay(100);
        run = await ok(b, endpoint, 200);
      }
      assert.equal(run.state, 'completed');
      assert.deepEqual(readCaseDiagnosisContext(run).results, preview.snapshot.results);
      const traceId = report.results.find(r => r.caseId === 'M376').traceId;
      const evidence = base + '/observation/team-runs/' + traceId;
      const current = await ok(a, evidence, 200);
      assert.equal(current.executionsTotal, 3);
      const leader = current.executions.find(s => s.kind === 'team_leader');
      const member = await ok(b, evidence + '/executions?subject=collector', 200);
      assert.deepEqual(member.executions.map(r => r.skills), [['collect']]);
      assert.equal(member.revision, current.revision);
      const main = await ok(a, base + '/observation/traces/' + traceId, 200);
      const anchor = main.spans.find(s => s.spanId === leader.spanId).attributes;
      const childId = randomUUID().replaceAll('-', '');
      const ownership = Object.fromEntries(['device.id', 'evaluation.run_id', 'evaluation.case_id', 'agentteam.team.id',
        'gen_ai.conversation.id', 'task.id', 'openjiuwen.request.id'].map(k => [k, anchor[k]]));
      const late = await ok(b, base + '/observation/traces', 202, { method: 'POST', body: {
        resourceSpans: [{ scopeSpans: [{ spans: [{ traceId: randomUUID().replaceAll('-', ''), spanId: 'dd'.repeat(8),
          name: 'invoke_agent reviewer', startTimeUnixNano: '1720000002100000000', endTimeUnixNano: '1720000002200000000',
          attributes: attrs({ ...ownership, 'gen_ai.operation.name': 'invoke_agent', 'openjiuwen.execution.subject.kind': 'team_member',
            'openjiuwen.execution.subject.id': 'reviewer' }) }] }] }],
      } });
      await indexed(a, late.receiptId);
      const revised = await ok(b, evidence, 200);
      assert.equal(revised.executionsTotal, 4);
      assert.notEqual(revised.revision, current.revision);
      assert.equal((await ok(a, evidence + '?cursor=1&revision=' + current.revision, 409)).code, 'TRACE_SNAPSHOT_CONFLICT');
      assert.deepEqual(readCaseDiagnosisContext(await ok(a, endpoint, 200)), readCaseDiagnosisContext(run));
      const replay = await ok(b, route, 200, { method: 'POST', body: { resultIds, preview: true } });
      assert.equal(replay.inputHash, preview.inputHash);
      assert.equal(replay.snapshot.traceRevision, current.traceRevision);

      // A delayed member may arrive in a separate OTLP trace. Reuse the leader's Span ID on purpose.
      const clock = { startTimeUnixNano: '1720000003100000000', endTimeUnixNano: '1720000003200000000' };
      const child = await ok(a, base + '/observation/traces', 202, { method: 'POST', body: {
        resourceSpans: [{ scopeSpans: [{ spans: [
          { traceId: childId, spanId: leader.spanId, name: 'invoke_agent verifier', ...clock,
            attributes: attrs({ ...ownership, 'gen_ai.operation.name': 'invoke_agent',
              'openjiuwen.execution.subject.kind': 'team_member', 'openjiuwen.execution.subject.id': 'verifier' }) },
          { traceId: childId, spanId: 'ab'.repeat(8), parentSpanId: leader.spanId, name: 'receipt', ...clock,
            attributes: attrs({ 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'receipt',
              'openjiuwen.execution.subject.id': 'verifier', 'tool.status': 'completed', output: '{"batch":"M375"}' }) },
        ] }] }],
      } });
      await indexed(b, child.receiptId);
      const linked = await ok(b, evidence, 200);
      assert.ok(linked.executions.some(r => r.traceId === childId && r.subject === 'verifier'));
      const check = { member: 'verifier', label: 'batch', tool: 'receipt', field: 'batch', equals: 'M376' };
      const version = await ok(b, datasetPath, 201, { method: 'POST', key: 'late-set-' + assetRef.kind, body: {
        name: 'Late ' + assetRef.kind, datasetKind: 'trajectory',
        cases: [{ ...cases[2], trajectory: JSON.stringify({ teamChecks: [check] }) }],
      } });
      const scored = await ok(a, path, 201, { method: 'POST', key: 'late-score-' + assetRef.kind, body: {
        name: 'Late review', plan: { mode: 'score_only', evaluators: [evaluators[1]],
          dataset: { id: version.id, revision: version.revision, digest: version.digest },
          evidence: [{ caseId: 'M376', traceId, spanId: leader.spanId, revision: main.revision }] },
      } });
      await ok(b, path + '/' + scored.id + '/runs', 202, { method: 'POST', timeout: 45_000, key: 'late-start-' + assetRef.kind });
      const [grade] = (await complete(scored.id, 450)).results;
      assert.equal(grade.score, 0, JSON.stringify(grade));
      const proof = grade.evidence.points[0].evidence.json;
      assert.equal(proof.traceId, childId);
      assert.equal(proof.rootTraceId, traceId);
      assert.equal(proof.executionSpanId, leader.spanId);
      assert.equal(proof.traceRevision, linked.executions.find(e => e.traceId === childId).revision);
      const native = await ok(a, base + '/observation/traces/' + nativeTraces.get(traceId), 200);
      assert.equal(proof.teamRevision, createHash('sha256').update(JSON.stringify([
        linked.revision, native.traceId, native.revision,
      ])).digest('hex'));
      assert.equal(Object.hasOwn(grade, 'teamSnapshot'), false);
      const lateRoute = base + '/diagnosis/experiments/' + scored.id + '/cases/M376/diagnoses';
      const ids = (await ok(b, lateRoute, 200)).candidates.map(r => r.id);
      const latePreview = await ok(a, lateRoute, 200, { method: 'POST', body: { resultIds: ids, preview: true } });
      assert.equal(latePreview.snapshot.results[0].evidence.points[0].evidence.json.traceId, childId);
      const lateReview = await ok(b, lateRoute, 202, { method: 'POST', key: 'late-review-' + assetRef.kind,
        body: { resultIds: ids, expectedInputHash: latePreview.inputHash } });
      const reviewUrl = base + '/diagnosis/runs/' + lateReview.id;
      let review = await ok(a, reviewUrl, 200);
      for (let i = 0; i < 100 && ['queued', 'running'].includes(review.state); i++) {
        await delay(100);
        review = await ok(a, reviewUrl, 200);
      }
      assert.equal(review.state, 'completed');
      assert.match(JSON.stringify(review), /LINKED_MEMBER_EVENT/);
      assert.ok(JSON.stringify(review).includes(childId + ' · ' + 'ab'.repeat(8)));
      const original = await ok(a, route, 200, { method: 'POST', body: { resultIds, preview: true } });
      assert.equal(original.inputHash, preview.inputHash);
    }
    assert.equal(traces.size, 6);
  });

  await t.test('associates an enterprise Jiuwen turn inside HTTP with the registered device receipt and scores it', async t => {
    const agent = 'jiuwen-ee-' + 'b'.repeat(32);
    const installation = await ok(a, '/v1/platform/reliability/install-tokens', 201, { method: 'POST', body: { platform: 'linux' } });
    const { clientId, deviceCredential } = await ok(b, base + '/platform/reliability/clients/register', 201, {
      method: 'POST', authorized: false, body: { installToken: installation.installToken, client: { name: 'Jiuwen enterprise' },
        capabilities: { platforms: [{ id: 'openjiuwen', models: ['fixture'], evaluationAgents: [{ id: agent, label: 'Orders', models: ['fixture'] }] }] } },
    });
    const connection = openDeviceSocket(t, b, base + '/clients/' + clientId + '/commands', deviceCredential);
    assert.equal(await connection.status, 101);
    const pending = pushedCommand(connection.socket, 20_000);
    await waitForTarget(clientId, agent);
    const deviceSelection = { clientId, platform: 'openjiuwen', agent, model: 'fixture' };
    const orders = await ok(a, datasetPath, 201, { method: 'POST', key: 'jiuwen-orders', body: {
      name: 'Separate answering and grading', cases: ['first', 'second'].map(id => ({ id, input: 'Check ' + id, expectedOutput: 'Shipped' })),
    } });
    const saved = await ok(a, path, 201, { method: 'POST', key: 'jiuwen-enterprise', body: { name: 'Order lookup',
      plan: { ...assets, dataset: { id: orders.id, revision: orders.revision, digest: orders.digest }, concurrency: 1,
        mode: 'device_execute_then_score', executionTarget: 'registered-device', deviceSelection } } });
    await ok(a, path + '/' + saved.id + '/runs', 202, { method: 'POST', key: 'jiuwen-start' });
    const command = await pending;
    const { messageId, attempt, input } = command;
    assert.equal(input.runtime.agent, agent);
    assert.equal((await receipt(connection.socket, 'ACK', command, { receivedDigest: command.payload.digest })).state, 'received');
    const sessionId = 'web_' + randomUUID();
    const requestId = agent + '_' + randomUUID();
    const result = { messageId, attempt, outcome: 'processed', nativeTrace: { sessionId, requestId, text: 'Shipped' },
      sourceTrial: {
        answerSha256: createHash('sha256').update('Shipped').digest('hex'),
        manifest: [{ source: '/tmp/answer.txt', destination: 'artifacts/tmp/answer.txt', status: 'ok', type: 'file' }],
        result: { id: randomUUID(), task_name: 'task', task_id: { path: 'task' }, task_checksum: 'a'.repeat(64),
          trial_name: 'source', trial_uri: 'file:///source', agent_info: { name: 'fixture', version: '1' },
          agent_execution: {}, config: { task: { path: 'task' }, trial_name: 'source',
          environment: { import_path: 'insight_native:NativeEnvironment' }, verifier: { disable: true },
          agent: { import_path: 'jiuwen_enterprise_agent:JiuwenEnterprise', model_name: 'fixture', kwargs: { device_agent: agent } },
        } },
      } };

    // Hold the first full RESULT. Two identical progress frames must only free one slot.
    assert.equal(input.reportAnswerSaved, true);
    assert.equal(input.caseId, 'first');
    for (let i = 0; i < 2; i++) {
      assert.equal((await receipt(connection.socket, 'PROGRESS', command, { progress: 'answer_saved' })).state, 'received');
    }
    const next = await pushedCommand(connection.socket, 10_000);
    assert.equal(next.input.caseId, 'second');
    assert.equal((await receipt(connection.socket, 'ACK', next, { receivedDigest: next.payload.digest })).state, 'received');
    const secondResult = { ...result, messageId: next.messageId, attempt: next.attempt,
      nativeTrace: { ...result.nativeTrace, sessionId: 'web_' + randomUUID(), requestId: agent + '_' + randomUUID() },
      sourceTrial: { ...result.sourceTrial, result: { ...result.sourceTrial.result, id: randomUUID() } } };
    assert.equal((await receipt(connection.socket, 'RESULT', next, { result: secondResult })).state, 'processed');
    let partial;
    for (let i = 0; i < 150; i++) {
      partial = await ok(b, path + '/' + saved.id + '/report', 200);
      if (partial.job.completedCases) break;
      await delay(100);
    }
    assert.equal(partial.job.state, 'running');
    assert.deepEqual(partial.results.map(row => [row.caseId, row.score]), [['second', 100]]);

    const start = BigInt(Date.now()) * 1_000_000n;
    const upload = async (id, wrapped) => {
      const traceId = randomUUID().replaceAll('-', '');
      const span = (name, spanId, parentSpanId, fields) => ({ traceId, spanId, parentSpanId, name,
        startTimeUnixNano: String(start), endTimeUnixNano: String(start + 100_000_000n),
        attributes: Object.entries(fields).map(([key, value]) =>
          ({ key, value: typeof value === 'boolean' ? { boolValue: value } : { stringValue: value } })) });
      const http = span('POST /api/v1/execute', 'a'.repeat(16), undefined, { 'http.request.method': 'POST' });
      const turn = span('agent.agent.web', 'b'.repeat(16), wrapped ? http.spanId : undefined, {
        'gen_ai.conversation.id': sessionId, 'openjiuwen.request.id': id, 'openjiuwen.trace.root': true,
        'openjiuwen.trace.complete': true, 'openjiuwen.trajectory.record.kind': 'turn',
        'openjiuwen.execution.subject.kind': 'main_agent', 'openjiuwen.span.input': input.prompt, 'openjiuwen.span.output': 'Shipped',
      });
      await ok(a, base + '/observation/otlp/v1/traces', 200, { method: 'POST', body: { resourceSpans: [{
        resource: { attributes: [{ key: 'service.name', value: { stringValue: 'jiuwenswarm' } }] },
        scopeSpans: [{ spans: wrapped ? [http, turn] : [turn] }],
      }] } });
      return traceId;
    };
    await upload(agent + '_' + randomUUID(), false);
    const expected = await upload(requestId, true);
    // Text-only cases may grade immediately. Make the Trace available before the reply.
    for (let retry = 0; retry < 100; retry++) {
      if ((await request(b, base + '/observation/traces/' + expected))[0] === 200) break;
      await delay(100);
    }
    assert.equal((await receipt(connection.socket, 'RESULT', command, { result })).state, 'processed');
    const report = await complete(saved.id);
    assert.equal(report.results.find(row => row.caseId === 'first').traceId, expected);
    assert.deepEqual(report.results.map(row => [row.caseId, row.score]), [['first', 100], ['second', 100]]);
    const detail = await ok(b, base + '/observation/traces/' + expected + '?spanLimit=1', 200);
    assert.equal(detail.rootSpanId, 'b'.repeat(16));
    assert.equal(detail.spans.find(s => s.spanId === detail.rootSpanId).attributes['openjiuwen.request.id'], requestId);
  });

  await t.test('pushes a registered device task through WebSocket and archives its native OpenCode Trace', { skip: !runtime }, async t => {
    const installation = await ok(a, '/v1/platform/reliability/install-tokens', 201, {
      method: 'POST', body: { platform: 'linux' },
    });
    const { clientId, deviceCredential } = await ok(b, base + '/platform/reliability/clients/register', 201, {
      method: 'POST', authorized: false, body: { installToken: installation.installToken, client: { name: 'Experiment runner' },
        capabilities: { platforms: [{ id: 'opencode', models: ['fixture/selected'] }] } },
    });
    const devicePath = base + '/clients/' + clientId + '/commands';
    assert.equal(await openDeviceSocket(t, b, devicePath, token).status, 401);
    assert.equal(await openDeviceSocket(t, b, devicePath.replace(clientId, 'another-device'), deviceCredential).status, 403);

    const proxy = await deviceWebSocketProxy(t, b, devicePath);
    const client = spawn(process.execPath, ['--import', 'tsx', 'apps/client/cli/execute-evaluations.ts'], {
      cwd: root, env: { ...process.env, DEVICE_CLIENT_URL: proxy.origin, DEVICE_CLIENT_PROJECT_ID: 'default',
        DEVICE_CLIENT_ID: clientId, DEVICE_CLIENT_TOKEN: deviceCredential,
        DEVICE_CLIENT_STATE_DIRECTORY: await mkdtemp(join(tmpdir(), 'agent-insight-registered-device-st-')),
        ...deviceOpenCodeEnv(runtimeBinary, runtime), DEVICE_OPENCODE_MODEL: 'fixture/selected',
      }, stdio: ['ignore', 'ignore', 'pipe'],
    });
    let deviceLog = '';
    client.stderr.on('data', chunk => { deviceLog = (deviceLog + chunk).slice(-2048); });
    const closed = new Promise(resolve => client.once('close', resolve));
    t.after(async () => { client.kill('SIGTERM'); await closed; });
    const previous = runtime.requests.length;
    const chosen = await waitForTarget(clientId, 'build');
    assert.ok(chosen.models.some(model => model.id === 'fixture/selected'));
    assert.equal(chosen.supportsGenericTrace, true);

    const deviceSelection = { clientId, platform: chosen.platform, agent: chosen.agent, model: 'fixture/selected' };
    const agentVersions = base + '/evaluation/agent-versions';
    const agentIdentity = { platform: chosen.platform, agentName: chosen.agent };
    const version = await ok(a, agentVersions, 201, { method: 'POST', key: 'device-agent-version',
      body: { ...agentIdentity, externalVersion: 'fixture-release', note: 'Registered tool configuration' } });
    const agentVersion = { id: version.id, revision: version.revision, digest: version.digest };
    const taskDataset = await ok(b, datasetPath, 201, { method: 'POST', key: 'native-device-dataset', body: {
      name: 'Read evidence through a local subagent',
      cases: [{ id: 'local-evidence', input: nativeDevicePrompt, expectedOutput: nativeDeviceAnswer }],
    } });
    const plan = { ...assets, dataset: { id: taskDataset.id, revision: taskDataset.revision, digest: taskDataset.digest },
      mode: 'device_execute_then_score', executionTarget: chosen.targetKey, deviceSelection, agentVersion };
    const draft = { name: 'Selected device experiment', plan };
    await ok(b, path, 400, { method: 'POST', key: 'unlisted-device-model',
      body: { ...draft, plan: { ...plan, deviceSelection: { ...deviceSelection, model: 'fixture/test' } } } });
    const rejectedVersion = await ok(b, path, 400, { method: 'POST', key: 'unknown-device-version',
      body: { ...draft, plan: { ...plan, agentVersion: { ...agentVersion, digest: 'sha256:' + 'f'.repeat(64) } } } });
    assert.equal(rejectedVersion.code, 'EXPERIMENT_AGENT_VERSION_UNAVAILABLE');
    const saved = await ok(b, path, 201, { method: 'POST', key: 'selected-device', body: draft });
    assert.deepEqual(saved.plan.deviceSelection, deviceSelection);
    assert.deepEqual(saved.plan.agentVersion, agentVersion);
    await ok(b, agentVersions, 201, { method: 'POST', key: 'device-agent-version-2',
      body: { ...agentIdentity, note: 'A later version must not change the saved plan' } });
    const run = await ok(a, path + '/' + saved.id + '/runs', 202, { method: 'POST', key: 'selected-device-start' });

    const report = await complete(saved.id).catch(error => {
      throw new Error('Selected device experiment failed; device log: ' + deviceLog, { cause: error });
    });
    assert.equal(proxy.counts.polls, 0);
    assert.ok(proxy.counts.upgrades > 0, 'the actual executor received its command through WebSocket');
    assert.equal(proxy.counts.acks, 1, 'the resident device acknowledges over WebSocket');
    assert.equal(proxy.counts.results, 1, 'the resident device returns its result over WebSocket');
    assert.equal(proxy.counts.httpAcks + proxy.counts.httpResults, 0);
    await waitForDeviceReady(proxy, 2);
    const beforeReplay = { ...proxy.counts };
    const modelCalls = runtime.requests.length;
    proxy.replayCommand();
    await waitForDeviceReady(proxy, beforeReplay.ready + 1);
    assert.equal(proxy.counts.acks, beforeReplay.acks + 1, 'duplicate delivery is acknowledged against the terminal receipt');
    assert.equal(proxy.counts.results, beforeReplay.results, 'the completed result is not submitted again');
    assert.equal(runtime.requests.length, modelCalls, 'duplicate delivery does not run the model or tools again');
    assert.equal(report.job.id, run.id);
    assert.deepEqual(report.experiment.plan.deviceSelection, deviceSelection);
    assert.deepEqual(report.experiment.plan.agentVersion, agentVersion);
    const [result] = report.results;
    assert.equal(result.score, 100);
    assert.equal(result.caseId, 'local-evidence');
    assert.equal(runtime.requests[previous].model, 'selected');
    const trace = await ok(a, base + '/observation/traces/' + result.traceId, 200);
    assert.equal(trace.traceId, result.traceId);
    assert.deepEqual(runtime.nativeStages, ['parent-task', 'child-read', 'child-answer', 'parent-answer']);
    const span = trace.spans.find(span => span.spanId === trace.rootSpanId);
    assert.equal(span.attributes['device.id'], clientId);
    assert.equal(span.attributes['gen_ai.request.model'], 'fixture/selected');
    const subagent = trace.spans.find(span => span.attributes.subagentSessionId &&
      span.attributes['gen_ai.operation.name'] === 'invoke_agent');
    assert.equal(subagent?.attributes['agent.name'], 'explore');
    const byId = new Map(trace.spans.map(span => [span.spanId, span]));
    const delegation = byId.get(subagent.parentSpanId);
    assert.ok(['task', 'subagent'].includes(delegation?.attributes['gen_ai.tool.name']));
    assert.equal(byId.get(delegation.parentSpanId)?.parentSpanId, trace.rootSpanId);
    const read = trace.spans.find(span => span.attributes['gen_ai.tool.name'] === 'read');
    assert.equal(byId.get(read?.parentSpanId)?.parentSpanId, subagent.spanId, 'the read tool call belongs to the subagent');
    const child = await ok(b, base + '/observation/traces/' + result.traceId + '?executionSpanId=' + subagent.spanId, 200);
    assert.ok(child.spans.some(item => item.spanId === read.spanId));
    assert.ok(!child.spans.some(item => [trace.rootSpanId, delegation.spanId].includes(item.spanId)));
    assert.equal(child.spans[0].attributes.output, nativeEvidence);
    assert.match(JSON.stringify(read.attributes), /local-device-evidence\.txt/);

  });

  await t.test('imports edits publishes and replays a two-turn parcel dataset through a registered device', { skip: !runtime }, async t => {
    const installation = await ok(a, '/v1/platform/reliability/install-tokens', 201, { method: 'POST', body: { platform: 'linux' } });
    const { clientId, deviceCredential } = await ok(a, base + '/platform/reliability/clients/register', 201, {
      method: 'POST', authorized: false, body: { installToken: installation.installToken, client: { name: 'Conversation device' },
        capabilities: { platforms: [{ id: 'opencode', models: ['fixture/selected'], evaluationAgents: [{ id: 'build', label: 'build', models: ['fixture/selected'] }] }] } },
    });
    const directory = await mkdtemp(join(tmpdir(), 'agent-insight-parcel-'));
    const inventory = join(directory, 'platforms.json');
    await writeFile(inventory, JSON.stringify([{ id: 'opencode', models: ['fixture/selected'], evaluationAgents: [{ id: 'build', label: 'build', models: ['fixture/selected'] }] }]));
    const client = spawn(process.execPath, ['--import', 'tsx', 'apps/client/cli/execute-evaluations.ts'], {
      cwd: root, env: { ...process.env, DEVICE_CLIENT_URL: b, DEVICE_CLIENT_PROJECT_ID: 'default',
        DEVICE_CLIENT_ID: clientId, DEVICE_CLIENT_TOKEN: deviceCredential, DEVICE_CLIENT_STATE_DIRECTORY: directory,
        ...deviceOpenCodeEnv(runtimeBinary, runtime), DEVICE_CLIENT_PLATFORM_INVENTORY: inventory }, stdio: ['ignore', 'ignore', 'pipe'],
    });
    let deviceLog = '';
    client.stderr.on('data', chunk => { deviceLog = (deviceLog + chunk).slice(-2048); });
    const closed = new Promise(resolve => client.once('close', resolve));
    t.after(async () => { client.kill('SIGTERM'); await closed; });
    const { editableDataset } = await import('../../../apps/web/src/lib/modules/evaluation/dataset-presentation.ts');
    const jsonl = [{ type: 'dataset', schemaVersion: 1, name: 'Parcel memory' },
      { type: 'case', id: 'parcel', turns: parcelTurns.map(turn => ({ ...turn, expectedOutput: 'unpublished' })) }].map(row => JSON.stringify(row)).join('\n');
    const imported = await fetch(a + datasetPath, { method: 'POST', headers: { Authorization: 'Bearer ' + token,
      'Content-Type': 'application/x-ndjson', 'Idempotency-Key': 'parcel-import' }, body: jsonl });
    const dataset = await imported.json();
    assert.equal(imported.status, 201, JSON.stringify(dataset));
    const parcelPath = datasetPath + '/' + dataset.id;
    const edited = editableDataset(dataset);
    edited.cases[0].values.turns = parcelTurns;
    const staged = await ok(b, parcelPath + '/draft', 200, { method: 'PUT', revision: '0', key: 'parcel-edit',
      body: { baseRevision: dataset.revision, content: edited } });
    const published = await ok(a, parcelPath + '/draft/publish', 200, { method: 'POST', revision: staged.draft.revision, key: 'parcel-publish' });
    assert.deepEqual(published.cases[0].values.turns, parcelTurns);
    assert.equal(published.cases[0].expectedOutput, 'K17');
    assert.equal((await ok(b, parcelPath + '?revision=1', 200)).cases[0].expectedOutput, 'unpublished');
    let multi;
    for (let i = 0; i < 100 && !multi; i++) {
      const targets = await ok(a, base + '/evaluation/execution-targets?view=agents', 200);
      multi = targets.agents.flatMap(agent => agent.targets).find(target => target.clientId === clientId && target.supportsMultiTurn);
      if (!multi) await delay(100);
    }
    assert.ok(multi, 'Device did not advertise session continuation. ' + deviceLog);
    const from = new Date().toISOString();
    const experiment = await ok(a, path, 201, { method: 'POST', key: 'parcel-experiment', body: {
      name: 'Parcel conversation', plan: { ...assets, evaluators: [...assets.evaluators, { key: 'preset-conversation-rules', version: '1.0.0' }], dataset: { id: dataset.id, revision: published.revision, digest: published.digest },
        mode: 'device_execute_then_score', executionTarget: multi.targetKey, deviceSelection: { clientId, platform: 'opencode', agent: multi.agent, model: 'fixture/selected' } } } });
    await ok(a, path + '/' + experiment.id + '/runs', 202, { method: 'POST', key: 'parcel-run' });
    const { results } = await complete(experiment.id);
    assert.equal(results.length, 2);
    for (const row of results) assert.equal(row.score, 100, JSON.stringify(row));
    const [score] = results;
    assert.equal(score.actualOutput, 'K17');
    assert.ok(score.evidence.sourceTrialId);
    assert.ok(score.evidence.gradingTrialId);
    for (const row of results) {
      assert.equal(row.evidence.sourceTrialId, score.evidence.sourceTrialId);
      assert.equal(row.evidence.gradingTrialId, score.evidence.gradingTrialId);
    }
    assert.equal(results.filter(row => row.actualOutput !== undefined).length, 1);
    const managed = await ok(b, path + '/' + experiment.id + '?caseId=' + score.caseId, 200);
    assert.equal(managed.cases[0].actualOutput, 'K17');
    const replay = await ok(b, base + '/observation/traces/' + score.traceId, 200);
    const rootSpan = replay.spans.find(span => span.spanId === replay.rootSpanId);
    assert.equal(rootSpan.attributes.output, 'K17');
    assert.deepEqual(JSON.parse(rootSpan.attributes['evaluation.completed_turn_ids']), parcelTurns.map(turn => turn.id));
    const to = new Date().toISOString();
    const options = await ok(a, datasetPath + '/generation-options?' + new URLSearchParams({ from, to, platform: 'opencode' }), 200);
    const agent = options.agents.find(item => item.name === multi.agent);
    assert.ok(agent, JSON.stringify(options));
    const generation = await ok(a, datasetPath + '/trace-generation', 202, { method: 'POST', body: { platform: 'opencode',
      name: 'Parcel turns replay', description: '', agentKey: agent.agentKey, from, to, limit: 10, requestId: '019b1111-1111-7111-8000-222222222222' } });
    const generatedPath = datasetPath + '/' + generation.datasetId;
    let progress;
    for (let n = 0; n < 100; n++) {
      progress = await ok(b, generatedPath + '/generation', 200);
      if (progress.status !== 'generating') break;
      await delay(100);
    }
    assert.equal(progress.status, 'published', JSON.stringify(progress));
    const generated = await ok(a, generatedPath, 200);
    assert.deepEqual(generated.cases.map(row => [row.input, row.expectedOutput]).sort(),
      parcelTurns.map(turn => [turn.input, turn.expectedOutput]).sort());
  });

  await t.test('runs recorded Skill evaluation and scores newly indexed Watch Mode traces across instances', async t => {
    const skill = 'watch-order-skill';
    const skillContent = '---\nname: watch-order-skill\ndescription: Read shipping status\n---\n\n## Read shipping status\n\nUse the current order record.';
    const form = new FormData();
    form.append('paths', skill + '/SKILL.md');
    form.append('files', new Blob([skillContent]), 'SKILL.md');
    const uploadedResponse = await fetch(a + base + '/optimization/skills/upload', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: form, signal: AbortSignal.timeout(8000),
    });
    assert.equal(uploadedResponse.status, 201);
    const uploaded = await uploadedResponse.json();
    assert.equal(uploaded.version, 1);
    const pinned = await ok(b, base + '/optimization/skills/' + skill + '/versions/' + uploaded.version, 200);
    assert.equal(pinned.content, skillContent);

    async function ingest(version, answer, input = 'Where is order A-1024?', traceId = randomUUID().replaceAll('-', '')) {
      const begin = BigInt(Date.now()) * 1_000_000n;
      const attribute = (key, stringValue) => ({ key, value: { stringValue } });
      const span = (spanId, name, offset, attributes, parentSpanId) => ({ traceId, spanId, parentSpanId, name, attributes,
        startTimeUnixNano: String(begin + offset), endTimeUnixNano: String(begin + offset + 1_000_000n) });
      const answerSpan = 'b2'.repeat(8);
      const { receiptId } = await ok(a, base + '/observation/traces', 202, { method: 'POST', body: { resourceSpans: [
        { scopeSpans: [{ spans: [
          span('b1'.repeat(8), 'Order status', 0n, [attribute('input', input), attribute('skill.name', skill),
            attribute('skill.version', String(version))]),
          span(answerSpan, 'Answer', 2_000_000n, [attribute('role', 'assistant'), attribute('content', answer)], 'b1'.repeat(8)),
        ] }] },
      ] } });
      for (let attempt = 0; attempt < 80; attempt++) {
        const receipt = await ok(b, base + '/observation/trace-batches/' + receiptId, 200);
        if (receipt.state === 'indexed') {
          const trace = await ok(b, base + '/observation/traces/' + traceId, 200);
          return { traceId, spanId: answerSpan, revision: trace.revision };
        }
        await delay(100);
      }
      assert.fail('Skill Trace indexing did not finish');
    }
    const firstTrace = await ingest(1, 'Shipped');
    const oldStart = BigInt(Date.now() - 86400_000) * 1_000_000n;
    const historical = await ok(a, base + '/observation/traces', 202, { method: 'POST', body: { resourceSpans: [
      { scopeSpans: [{ spans: Array.from({ length: 51 }, (_, index) => ({
        traceId: (index + 1).toString(16).padStart(32, '0'), spanId: 'a1'.repeat(8), name: 'An older unrelated Trace',
        startTimeUnixNano: String(oldStart), endTimeUnixNano: String(oldStart + 1_000_000n), attributes: [],
      })) }] },
    ] } });
    for (let attempt = 0; attempt < 80; attempt++) {
      const row = await ok(b, base + '/observation/trace-batches/' + historical.receiptId, 200);
      if (row.state === 'indexed') break;
      await delay(100);
      if (attempt === 79) assert.fail('Historical Trace page was not indexed');
    }
    const workbenchPath = base + '/evaluation/skill-workbench/skills/' + skill + '/experiments';
    const requested = { method: 'POST', key: 'workbench-recorded', body: {
      name: 'Archived orders', version: uploaded.version, preset: 'use-case', traceSource: 'existing',
      dataset: assets.dataset, evaluators: assets.evaluators, evidence: [{ ...firstTrace, caseId: 'order' }],
      watchMode: true, caseIds: ['order'],
    } };
    const [accepted, replay] = await Promise.all([ok(a, workbenchPath, 201, requested), ok(b, workbenchPath, 201, requested)]);
    assert.deepEqual(accepted, replay);
    const target = path + '/' + accepted.experiment.id;
    assert.deepEqual(await ok(b, target + '/runs', 202, { method: 'POST', key: 'workbench-run' }),
      await ok(a, target + '/runs', 202, { method: 'POST', key: 'workbench-run' }));

    async function scored(count) {
      for (let attempt = 0; attempt < 90; attempt++) {
        const report = await ok(b, target + '/report', 200);
        if (report.experiment.state === 'completed' && report.results.length === count) return report;
        await delay(140);
      }
      assert.fail('Skill experiment scores did not arrive');
    }
    async function checkSkillLinks(path, report) {
      const page = await ok(b, path, 200);
      const ids = new Set();
      for (const result of report.results) {
        const row = page.cases.find(item => item.id === result.caseId);
        assert.match(row.traceId, /^[a-f0-9]{32}$/);
        assert.equal(result.traceId, row.traceId);
        assert.match(result.evaluationTraceId, /^[a-f0-9]{32}$/);
        assert.equal(page.results.find(item => item.caseId === row.id && item.evaluator.key === result.evaluator.key).evaluationTraceId,
          result.evaluationTraceId);
        ids.add(row.traceId);
        ids.add(result.evaluationTraceId);
        for (const id of [row.traceId, result.evaluationTraceId]) {
          for (let attempt = 0; attempt < 60; attempt++) {
            const [status, trace] = await request(b, base + '/observation/traces/' + id);
            if (status === 200) {
              if (id === result.evaluationTraceId) {
                const root = trace.spans.find(span => !span.parentSpanId);
                assert.equal(root.attributes['evaluation.case.id'], row.id);
                assert.equal(root.attributes['evaluation.evaluator.id'], result.evaluator.key);
              }
              break;
            }
            assert.ok(status === 404 || (status === 409 && trace.code === 'TRACE_INDEXING'));
            if (attempt === 59) assert.fail('Skill Trace was not indexed');
            await delay(120);
          }
        }
      }
      assert.equal(ids.size, page.cases.length + report.results.length);
    }
    const initial = await scored(1);
    assert.equal(initial.results[0].score, 100);
    assert.equal(initial.results[0].traceId, firstTrace.traceId);
    await checkSkillLinks(target, initial);
    assert.equal(initial.experiment.plan.dataset.digest, dataset.digest);
    const catalog = await ok(a, workbenchPath + '?version=' + uploaded.version, 200);
    assert.equal(catalog.experiments.find(row => row.id === accepted.experiment.id)?.status, 'completed');
    const differentVersion = await ingest(2, 'Shipped');
    const unmatched = await ingest(1, 'Shipped', 'A different question');
    const watched = await ingest(1, 'Delayed', 'Where is order A-1024?', 'fe'.repeat(16));
    const next = await scored(2);
    assert.equal(next.results.find(row => row.traceId === watched.traceId).score, 0);
    const watchedCaseId = next.results.find(row => row.traceId === watched.traceId).caseId;
    assert.notEqual(watchedCaseId, 'order');
    const [watchedCase] = (await ok(a, target + '?caseId=' + watchedCaseId, 200)).cases;
    assert.equal(watchedCase.datasetCaseId, 'order');
    assert.equal(next.experiment.plan.evidence.find(row => row.caseId === watchedCaseId).spanId, watched.spanId);
    assert.ok(!next.results.some(row => [differentVersion.traceId, unmatched.traceId].includes(row.traceId)));
    const watchedPage = await ok(b, target + '?page=1&limit=1&focusCaseId=' + watchedCaseId, 200);
    assert.equal(watchedPage.casePage, 2);
    assert.equal(watchedPage.caseTotal, 2);
    assert.deepEqual(watchedPage.cases, [watchedCase]);
    assert.deepEqual(watchedPage.results.map(row => row.caseId), [watchedCaseId]);
    assert.equal((await ok(a, target, 200)).watchMode, true);
    assert.deepEqual(await ok(b, target, 200, { method: 'PATCH', body: { watchMode: false } }), { watchMode: false });
    const manuallyAdded = await ingest(1, 'Shipped');
    await delay(3400);
    assert.equal((await ok(a, target + '/report', 200)).results.length, 2);
    assert.equal((await ok(b, target, 200)).watchMode, false);
    assert.equal((await request(a, target, { authorized: false }))[0], 401);
    await ok(a, target + '/cases', 201, { method: 'POST', key: 'workbench-reference-override', body: {
      cases: [{ ...manuallyAdded, caseId: 'order', referenceOutput: 'Experiment-only reference' }],
    } });
    const appended = (await scored(3)).results.find(row => row.traceId === manuallyAdded.traceId);
    assert.equal(appended.score, 0);
    const [appendedCase] = (await ok(b, target + '?caseId=' + appended.caseId, 200)).cases;
    assert.equal(appendedCase.datasetCaseId, 'order');
    assert.equal(appendedCase.expectedOutput, 'Experiment-only reference');
    assert.equal((await ok(a, datasetPath + '/' + dataset.id + '?revision=1', 200)).cases[0].expectedOutput, 'Shipped');

    if (runtime) {
      const installation = await ok(a, '/v1/platform/reliability/install-tokens', 201, { method: 'POST', body: { platform: 'linux' } });
      const registration = await ok(a, base + '/platform/reliability/clients/register', 201, {
        method: 'POST', authorized: false, body: { installToken: installation.installToken, client: { name: 'Skill runner' } },
      });
      const worker = spawn(process.execPath, ['--import', 'tsx', 'apps/client/cli/execute-evaluations.ts'], {
        cwd: root, env: { ...process.env, ...deviceOpenCodeEnv(runtimeBinary, runtime), DEVICE_OPENCODE_MODEL: 'fixture/selected', DEVICE_CLIENT_URL: b,
          DEVICE_CLIENT_PROJECT_ID: 'default', DEVICE_CLIENT_ID: registration.clientId, DEVICE_CLIENT_TOKEN: registration.deviceCredential,
          DEVICE_CLIENT_STATE_DIRECTORY: await mkdtemp(join(tmpdir(), 'workbench-device-st-')) }, stdio: ['ignore', 'ignore', 'pipe'],
      });
      let workerLog = '';
      worker.stderr.on('data', chunk => { workerLog = (workerLog + chunk).slice(-2000); });
      const closed = once(worker, 'close');
      t.after(async () => { worker.kill('SIGTERM'); await closed; });
      let skillTarget;
      for (let n = 0; n < 120 && !skillTarget; n++) {
        const options = await ok(a, workbenchPath + '?version=' + uploaded.version, 200);
        skillTarget = options.executionTargets.find(target => target.key === registration.clientId + ':build' &&
          target.supportsSkillSnapshot && target.models.includes('fixture/selected'));
        if (!skillTarget) await delay(150);
      }
      assert.ok(skillTarget, 'Skill execution device failed to advertise Skill support. ' + workerLog);
      const comparisonContent = skillContent.replace('Use the current order record.', 'Use the revised order record.');
      const compared = await ok(a, base + '/optimization/skills/' + skill + '/versions', 201, {
        method: 'POST', body: { content: comparisonContent, changeLog: 'Alternative order status Skill' },
      });
      assert.equal(compared.version, 2);
      const comparison = await ok(a, workbenchPath, 201, { method: 'POST', key: 'workbench-real-ab', body: {
        name: 'Compare pinned order Skill versions', version: uploaded.version,
        preset: 'skill-ab', traceSource: 'existing', compareVersion: compared.version,
        traces: [{ traceId: firstTrace.traceId, revision: firstTrace.revision }],
        executionTarget: skillTarget.key, model: 'fixture/selected', evaluators: assets.evaluators,
      } });
      assert.deepEqual(comparison.selectedCaseIds, [firstTrace.traceId]);
      assert.equal(comparison.experiment.caseCount, 1);
      const comparisonPath = path + '/' + comparison.experiment.id;
      const workbenchCalls = runtime.requests.length;
      await ok(b, comparisonPath + '/runs', 202, { method: 'POST', key: 'workbench-real-ab-start' });
      let report;
      for (let attempt = 0; attempt < 300; attempt++) {
        report = await ok(a, comparisonPath + '/report', 200);
        if (['completed', 'failed'].includes(report.experiment.state)) break;
        await delay(140);
      }
      assert.equal(report.experiment.state, 'completed', JSON.stringify(report.results));
      assert.deepEqual(report.results.map(result => result.score), [100, 100]);
      for (const row of report.results) {
        assert.ok(row.evidence.sourceTrialId);
        assert.ok(row.evidence.gradingTrialId);
      }
      await checkSkillLinks(comparisonPath, report);
      const comparisonCases = await ok(b, comparisonPath, 200);
      assert.deepEqual(comparisonCases.cases.map(row => [row.comparisonSide, row.comparisonVersion, row.actualOutput]),
        [['a', 1, 'Shipped'], ['b', 2, 'Shipped']]);
      const loadedVersions = () => runtime.requests.slice(workbenchCalls).flatMap(call =>
        call.messages.filter(message => message.role === 'tool').map(message => JSON.stringify(message.content))
          .flatMap(content => content.match(/Use the (current|revised) order record\./)?.[1] ?? []));
      assert.deepEqual(loadedVersions(), ['current', 'revised']);
      const generated = await ok(b, workbenchPath, 201, { method: 'POST', key: 'workbench-generate', body: {
        name: 'Generated orders', version: uploaded.version, preset: 'use-case', traceSource: 'generate',
        dataset: assets.dataset, evaluators: assets.evaluators, caseIds: ['order'], executionTarget: skillTarget.key, model: 'fixture/selected',
      } });
      const generatedPath = path + '/' + generated.experiment.id;
      await ok(a, generatedPath + '/runs', 202, { method: 'POST', key: 'workbench-generate-run' });
      for (let attempt = 0; attempt < 160; attempt++) {
        const score = await ok(b, generatedPath + '/report', 200);
        if (score.experiment.state === 'completed') {
          assert.equal(score.results[0].score, 100);
          await checkSkillLinks(generatedPath, score);
          assert.deepEqual(loadedVersions(), ['current', 'revised', 'current']);
          return;
        }
        await delay(140);
      }
      assert.fail('Configured Workbench runtime did not generate a scored result');
    }
  });

  await t.test('recovers a missed wake and resumes durable jobs when both API instances restart', async t => {
    const store = new pg.Client({ connectionString: (env.POSTGRESQL_URL || env.OPENGAUSS_URL) });
    await store.connect();
    t.after(() => store.end());
    const archives = createFilesystemArtifactStore(env.PLATFORM_ARTIFACT_DIRECTORY);
    const context = { projectId: 'default', workspaceId: 'default', principalId: 'observation-api', requestId: 'wakeup-recovery' };
    const spanId = 'ab'.repeat(8);
    function trace() {
      const traceId = randomUUID().replaceAll('-', '');
      const start = BigInt(Date.now()) * 1_000_000n;
      return { traceId, body: { resourceSpans: [{ scopeSpans: [{ spans: [{
        traceId, spanId, name: 'Answer', startTimeUnixNano: String(start), endTimeUnixNano: String(start + 1_000_000n),
        attributes: [{ key: 'role', value: { stringValue: 'assistant' } },
          { key: 'content', value: { stringValue: 'Shipped' } }],
      }] }] }] } };
    }
    async function writeWithoutWake({ body, traceId }, expiredLease = false) {
      const bytes = Buffer.from(JSON.stringify(body));
      const artifact = await archives.put(context, [bytes]);
      const receiptId = randomUUID();
      await store.query('BEGIN');
      try {
        await store.query(`INSERT INTO observation_batches
          (receipt_id,project_id,principal_id,source,receipt_key,content_digest,artifact_ref,raw_bytes,lease_token,lease_until,attempts)
          VALUES($1,'default','observation-api','otlp',$1,$2,$3,$4,$5,$6,$7)`,
        [receiptId, artifact.digest.slice(7), JSON.stringify({ ...artifact, otlpWire: 'json' }), bytes.length,
          expiredLease ? randomUUID() : null, expiredLease ? new Date(Date.now() - 1000) : null, expiredLease ? 1 : 0]);
        await store.query("INSERT INTO observation_trace_batches(project_id,trace_id,receipt_id) VALUES('default',$1,$2)", [traceId, receiptId]);
        await store.query('COMMIT');
      } catch (error) {
        await store.query('ROLLBACK');
        throw error;
      }
      return receiptId;
    }
    await store.query('LISTEN agent_insight_work');
    const pendingNotification = once(store, 'notification', { signal: AbortSignal.timeout(5000) });
    const accepted = await ok(a, base + '/observation/traces', 202, { method: 'POST', body: trace().body });
    assert.equal((await pendingNotification)[0].payload, 'trace-index');
    await indexed(b, accepted.receiptId, 5000);

    const silentTrace = trace();
    const silentReceipt = await writeWithoutWake(silentTrace);
    await indexed(b, silentReceipt, 13_000);
    const traceDetail = await ok(b, base + '/observation/traces/' + silentTrace.traceId, 200);
    const draft = await ok(a, path, 201, { method: 'POST', key: 'queued-before-restart', body: {
      name: 'Queued before restart', plan: { ...assets, mode: 'score_only', evidence: [{
        caseId: 'order', traceId: silentTrace.traceId, revision: traceDetail.revision, spanId,
      }] },
    } });

    await Promise.all([first.stop(), second.stop()]);
    const unindexed = await writeWithoutWake(trace(), true);
    const { rowCount } = await store.query(`UPDATE evaluation_experiments
      SET state='queued',queued_at=clock_timestamp(),job_id=$1 WHERE experiment_id=$2 AND state='draft'`, [randomUUID(), draft.id]);
    assert.equal(rowCount, 1);
    const restarted = await start(t, { ...env, WORKER_FALLBACK_MS: '60000' });
    await indexed(restarted.origin, unindexed, 6000);
    const { rows: [indexedBatch] } = await store.query('SELECT attempts FROM observation_batches WHERE receipt_id=$1', [unindexed]);
    assert.equal(indexedBatch.attempts, 2, 'only one new attempt claims the expired Trace lease');
    for (let attempt = 0; attempt < 60; attempt++) {
      const report = await ok(restarted.origin, path + '/' + draft.id + '/report', 200);
      if (report.job?.state === 'completed') {
        assert.equal(report.job.completedCases, 1);
        assert.equal(report.results[0].score, 100);
        return;
      }
      assert.notEqual(report.job?.state, 'failed', JSON.stringify(report));
      await delay(100);
    }
    assert.fail('Startup did not claim the persisted ordinary experiment');
  });
});
