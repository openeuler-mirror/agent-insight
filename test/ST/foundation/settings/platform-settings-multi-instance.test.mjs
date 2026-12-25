import { strict as assert } from 'node:assert';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import WebSocket from 'ws';
import { mkdtemp, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../../', import.meta.url));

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

test('native platform settings and fault catalog are available without Mock', { timeout: 150_000 }, async t => {
  const databaseProject = 'settings-st-' + randomUUID().slice(0, 12);
  const composeEnv = { ...process.env, TEST_TRANSACTION_PORT: '', TEST_ANALYTICAL_PORT: '' };
  const compose = (...args) => execFileSync('docker', ['compose', '-p', databaseProject, '-f',
    'deploy/compose/observation-acceptance.yaml', '--profile', 'postgresql', ...args],
  { cwd: root, env: composeEnv, encoding: 'utf-8', timeout: 90_000 });
  t.after(() => compose('down', '-v', '--timeout', '3'));
  compose('up', '-d', '--wait', '--wait-timeout', '75', 'postgresql', 'clickhouse');
  const token = randomUUID();
  const projectId = 'default';
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.includes('_MOCK') && !/^(API_|STORAGE_|WORKER_|LOG_|CLICKHOUSE_|POSTGRESQL_|OPENGAUSS_|MARIADB_|PLATFORM_)/.test(name)));
  Object.assign(env, {
    POSTGRESQL_URL: 'postgresql://omm@' + compose('port', 'postgresql', '5432').trim() + '/postgres',
    CLICKHOUSE_URL: 'http://' + compose('port', 'clickhouse', '8123').trim(),
    CLICKHOUSE_DATABASE: 'default', PROJECT_ID: projectId, PLATFORM_BOOTSTRAP_TOKEN: token, API_HOST: '127.0.0.1',
    PLATFORM_ARTIFACT_DIRECTORY: await mkdtemp(join(tmpdir(), 'agent-insight-platform-st-')),
    AGENT_INSIGHT_USAGE_ENABLED: '1',
  });
  const modelRequests = [];
  const modelProvider = createHttpServer(async (req,res) => {
    const chunks = [];
    for await (const bytes of req) chunks.push(bytes);
    modelRequests.push({ url: req.url, auth: req.headers.authorization, custom: req.headers['x-test-provider'],
      body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'pong' } }] }));
  });
  await new Promise(resolve => modelProvider.listen(0, '127.0.0.1', resolve));
  t.after(() => { modelProvider.closeAllConnections(); return new Promise(resolve => modelProvider.close(resolve)); });
  const providerOrigin = 'http://127.0.0.1:' + modelProvider.address().port;
  env.PLATFORM_SETTINGS_ENCRYPTION_KEY = Buffer.alloc(32, 99).toString('base64');
  if (process.env.PLATFORM_TEST_PDFTOTEXT) env.PLATFORM_PDFTOTEXT_BINARY = process.env.PLATFORM_TEST_PDFTOTEXT;
  execFileSync('node', ['--import', 'tsx', 'apps/server/src/bootstrap/migrate-observation.ts'], { cwd: root, env, timeout: 30_000 });
  const [first, second] = await Promise.all([start(t, env), start(t, env)]);

  async function request(instance, route, status, options = {}) {
    const response = await fetch(instance.origin + route, {
      method: options.method,
      headers: {
        ...(options.anonymous ? {} : { Authorization: 'Bearer ' + (options.token ?? token) }),
        ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(options.key === undefined ? {} : { 'Idempotency-Key': options.key }),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: AbortSignal.timeout(8000),
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }
  const guide = '/v1/platform/guide';
  assert.equal((await request(first, guide, 200)).currentStep, 0);
  assert.ok((await request(first, guide, 401, { anonymous: true })).error_id);
  await Promise.all([
    request(first, guide, 200, { method: 'POST', body: { guideDisabled: true } }),
    request(second, guide, 200, { method: 'POST', body: { completedSteps: ['connect'] } }),
  ]);
  const saved = await request(second, guide, 200);
  assert.equal(saved.guideDisabled, true);
  assert.deepEqual(saved.completedSteps, ['connect']);
  const restarted = await start(t, env);
  assert.deepEqual(await request(restarted, guide, 200), saved);

  const faultModes = '/v1/platform/reliability/fault-modes?projectId=' + projectId;
  const catalog = await request(first, faultModes + '&platform=opencode', 200);
  assert.ok(catalog.items.length >= 10);
  assert.deepEqual((await request(second, faultModes + '&platform=unknown-runtime', 200)).items, []);
  const mode = catalog.items.find(item => item.id === 'tool-argument-error');
  assert.ok(mode?.submodes.length);
  const path = '/v1/projects/' + projectId + '/evaluation/datasets';
  const dataset = await request(first, path, 201, {
    method: 'POST', key: 'reliability-native', body: {
      datasetKind: 'reliability', name: 'Fault catalog verification',
      cases: [{ id: 'case', input: 'Run a reliability case', values: { fault_injection_type: mode.id, submode: mode.submodes[0].id } }],
    },
  });
  assert.deepEqual(await request(second, path + '/' + dataset.id + '?revision=1', 200), dataset);

  const settings='/v1/projects/' + projectId + '/platform/model-config';
  const contract = JSON.parse(await readFile(join(root, 'apps/server/rest-interfaces/foundation/model-config/model-config.openapi.json'), 'utf8'));
  const { ModelConnectionInput, ModelRegistration, ModelSummary } = contract.components.schemas;
  for (const input of [ModelConnectionInput, ModelRegistration]) {
    assert.equal(input.additionalProperties, false);
    assert.ok(!input.required.includes('maxOutputTokens'));
    const limit = input.properties.maxOutputTokens;
    assert.equal(limit.deprecated, true);
    assert.equal(limit.type, 'integer');
    assert.equal(limit.minimum, 1);
    assert.equal(limit.maximum, 32768);
  }
  assert.ok(!Object.hasOwn(ModelSummary.properties, 'maxOutputTokens'));
  assert.deepEqual((await request(first, settings, 200)).configs, []);
  const retiredSettings = '/v1/projects/' + projectId + '/evaluation/settings';
  await request(first, retiredSettings, 404);
  await request(first, retiredSettings, 404, { method: 'POST', body: {} });
  await request(first, retiredSettings + '/test', 404, { method: 'POST', body: {} });
  const draft = { provider: 'custom', model: 'example-model', protocol: 'openai-compatible',
    baseUrl: providerOrigin + '/v1', testTimeoutMs: 10_000 };
  const probe = await request(first, settings+'/test', 200, { method: 'POST', body: { config: draft } });
  assert.equal(probe.success, true);
  assert.equal(modelRequests[0].auth, undefined);
  assert.equal(modelRequests[0].url, '/v1/chat/completions');
  const legacyDraft = { ...draft, maxOutputTokens: 4096 };
  const legacyProbe = await request(first, settings + '/test', 200, { method: 'POST', body: { config: legacyDraft } });
  assert.equal(legacyProbe.success, true);
  assert.deepEqual(modelRequests.at(-1), modelRequests[0]);
  const savedSettings = await request(second, settings, 200, { method: 'POST', body: {
    action: 'saveModel', config: { ...legacyDraft, name: 'Durable connection', apiKey: 'provider-test-token',
      headers: { 'X-Test-Provider': 'provider-test-header' } },
  } });
  const modelId = savedSettings.activeConfigId;
  assert.ok(!Object.hasOwn(savedSettings.configs[0], 'maxOutputTokens'));
  const publicDoc = await request(restarted, settings, 200);
  assert.equal(publicDoc.configs[0].id, modelId);
  assert.ok(!Object.hasOwn(publicDoc.configs[0], 'maxOutputTokens'));
  assert.equal(publicDoc.configs[0].credentialConfigured, true);
  assert.ok(!JSON.stringify(publicDoc).includes('provider-test'));
  await request(restarted, settings+'/test', 200, { method: 'POST', body: { configId: modelId } });
  assert.equal(modelRequests.at(-1).auth, 'Bearer provider-test-token');
  assert.equal(modelRequests.at(-1).custom, 'provider-test-header');
  const customConfig = { ...draft, name: 'Durable connection', maxTokens: 8192 };
  await request(first, settings + '/test', 200, { method: 'POST', body: { configId: modelId, config: { ...draft, maxTokens: 8192 } } });
  await request(first, settings, 200, { method: 'POST', body: { action: 'saveModel', configId: modelId, config: customConfig } });
  const reread = await request(second, settings + '?view=registry', 200);
  assert.equal(reread.configs[0].maxTokens, 8192);
  assert.equal(reread.configs[0].apiKeyConfigured, true);
  await request(second, settings, 200, { method: 'POST', body: {
    action: 'saveModel', configId: modelId, config: { ...draft, name: customConfig.name },
  } });
  assert.ok(!Object.hasOwn((await request(first, settings + '?view=registry', 200)).configs[0], 'maxTokens'));
  const callCount = modelRequests.length;
  const invalid = await request(first, settings+'/test', 400, { method: 'POST', body: {
    configId: modelId, config: { ...draft, baseUrl: providerOrigin + '/v1?invalid=query' },
  } });
  assert.equal(invalid.code, 'MODEL_CONFIGURATION_INVALID');
  assert.equal(modelRequests.length, callCount);
  const stored = compose('exec', '-T', 'postgresql', 'psql', '-U', 'omm', '-d', 'postgres',
    '-At', '-c', "select payload_json from platform_setting_documents where setting_key='model-settings'");
  assert.ok(stored.includes('Durable connection'));
  assert.ok(!stored.includes('maxOutputTokens'));
  assert.ok(!stored.includes('provider-test'));
  const pricing='/v1/platform/modelconfig/pricing';
  await request(first, pricing, 200, { method: 'PUT', body: { custom: { 'example-model': {
    inputTokenPrice: 1, outputTokenPrice: 2,
  } } } });
  assert.equal((await request(second, pricing, 200)).custom[0].outputTokenPrice, 2);

  const clientPath='/v1/projects/' + projectId + '/platform/reliability/clients';
  const install = await request(first, '/v1/platform/reliability/install-tokens', 201, { method: 'POST', body: { platform: 'linux' } });
  const registration = { method: 'POST', anonymous: true, body: {
    installToken: install.installToken, client: { name: 'Registered device' },
  } };
  const device = await request(second, clientPath + '/register', 201, registration);
  assert.ok(device.clientId && device.deviceCredential);
  const reissued = await request(first, clientPath + '/register', 401, registration);
  assert.equal(reissued.code, 'DEVICE_INSTALL_TOKEN_INVALID');
  await request(restarted, clientPath + '/heartbeat', 200, {
    token: device.deviceCredential, method: 'POST', body: { agentVersion: '2.0' },
  });
  async function reportCapabilities(instance, platforms) {
    const socket = new WebSocket(instance.origin.replace(/^http/, 'ws') +
      '/v1/projects/' + projectId + '/clients/' + device.clientId + '/commands', {
      headers: { Authorization: 'Bearer ' + device.deviceCredential }, handshakeTimeout: 5000,
    });
    try {
      await once(socket, 'open');
      const requestId = randomUUID();
      const reply = once(socket, 'message', { signal: AbortSignal.timeout(5000) });
      socket.send(JSON.stringify({ type: 'REQUEST', requestId, operation: 'device.capabilities',
        version: '1', payload: { revision: '1', platforms } }));
      const frame = JSON.parse((await reply)[0].toString());
      assert.equal(frame.type, 'RECEIPT');
      assert.equal(frame.requestId, requestId);
      return frame;
    } finally {
      socket.terminate();
    }
  }
  const reported = await reportCapabilities(first, [{ id: 'opencode', models: ['example-model'] }]);
  assert.equal(reported.data?.acceptedRevision, '1', JSON.stringify(reported));
  const conflict = await reportCapabilities(second, [{ id: 'xiaoo' }]);
  assert.deepEqual(conflict.error, { status: 409, code: 'DEVICE_CAPABILITY_REVISION_CONFLICT' });
  const clients = await request(first, '/v1/platform/reliability/clients', 200);
  assert.equal(clients.items[0].id, device.clientId);
  assert.equal(clients.items[0].status, 'online');
  assert.deepEqual(clients.items[0].platforms[0].models, ['example-model']);
  assert.equal((await request(second, clientPath + '/heartbeat', 401, { method: 'POST', body: {} })).code, 'DEVICE_CREDENTIAL_REQUIRED');


  const schema = await request(first, '/v1/platform/reliability/config-schemas/opencode', 200);
  assert.equal(schema.defaults['detectors.repeat_tool.warning_threshold'], 5);
  const catalogView = await request(first, '/v1/platform/agent-ras/catalog', 200);
  assert.ok(catalogView.catalog.domains.some(item => item.id === 'repeat_tool'));
  const global = '/v1/platform/agent-ras/config?platform=opencode';
  await request(first, global, 200, { method: 'PUT', body: { syncEnabled: true } });
  assert.equal((await request(second, '/v1/projects/' + projectId + '/platform/ras-config', 200)).config.enabled, true);
  const config = '/v1/platform/reliability/clients/' + device.clientId + '/config?platform=opencode';
  const savedRas = await request(first, config, 200, { method: 'PUT', body: {
    expectedRevision: 0, overrideDiff: { 'detectors.repeat_tool.warning_threshold': 6 }, sync: true,
  } });
  assert.equal(savedRas.status, 'sync_pending');
  const pulse = { token: device.deviceCredential, method: 'POST', body: {} };
  const pendingRas = (await request(second, clientPath + '/heartbeat', 200, pulse)).pendingConfigs;
  assert.equal(pendingRas[0].configRef, savedRas.configRef);
  const snapshotPath = clientPath + '/config-snapshots/' + savedRas.configRef;
  await request(first, snapshotPath, 401);
  const snapshot = await request(restarted, snapshotPath, 200, { token: device.deviceCredential });
  assert.equal(snapshot.config.detectors.repeat_tool.warning_threshold, 6);
  const rasDirectory = await mkdtemp(join(tmpdir(), 'agent-insight-ras-client-st-'));
  execFileSync(process.execPath, ['--import', 'tsx', 'apps/client/cli/sync-ras.ts'], {
    cwd: root, timeout: 15_000, env: { ...process.env, DEVICE_CLIENT_URL: first.origin, DEVICE_CLIENT_PROJECT_ID: projectId,
      DEVICE_CLIENT_ID: device.clientId, DEVICE_CLIENT_TOKEN: device.deviceCredential, DEVICE_RAS_CONFIG_DIRECTORY: rasDirectory },
  });
  assert.deepEqual(JSON.parse(await readFile(join(rasDirectory, 'opencode.json'), 'utf8')), snapshot.config);
  assert.deepEqual((await request(second, clientPath + '/heartbeat', 200, pulse)).pendingConfigs, []);
  assert.equal((await request(second, config, 200)).delivery.status, 'written');
  const receipt = { platform: 'opencode', configVersion: snapshot.configVersion, checksum: snapshot.checksum };
  assert.equal((await request(restarted, clientPath + '/config-loads', 200, {
    ...pulse, body: { ...receipt, status: 'loaded' },
  })).deliveryStatus, 'ras_loaded');
  assert.equal((await request(first, clientPath + '/config-loads', 200, {
    ...pulse, body: { ...receipt, status: 'written' },
  })).deliveryStatus, 'ras_loaded');
  assert.equal((await request(second, config, 409, { method: 'PUT', body: { expectedRevision: 0, overrideDiff: {}, sync: false } })).code,
    'DEVICE_CONFIGURATION_REVISION_CONFLICT');

  const events = { method: 'POST', body: { events: [
    { eventId: 'usage-start', featureKey: 'real-workflow', eventKey: 'started' },
    { eventId: 'usage-finish', featureKey: 'real-workflow', eventKey: 'finished' },
  ] } };
  const accepted = await Promise.all([request(first, '/v1/access/usage/events', 202, events),
    request(second, '/v1/access/usage/events', 202, events)]);
  assert.equal(accepted.reduce((sum, row) => sum + row.accepted, 0), 2);
  assert.deepEqual((await request(restarted, '/v1/access/admin/usage/summary?range=all', 200)).kpis, { users: 1, uses: 2 });
  const report = await request(second, '/v1/access/admin/usage/features/real-workflow', 200);
  assert.deepEqual(report.behaviorBreakdown.map(row => row.eventKey), ['finished', 'started']);

  async function document(filename, type, bytes) {
    const body = new FormData();
    body.append('document', new Blob([bytes], { type }), filename);
    const response = await fetch(second.origin + '/v1/projects/' + projectId + '/platform/document-parsing', {
      method: 'POST', body, headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(10_000),
    });
    return { status: response.status, ...await response.json() };
  }
  assert.deepEqual(await document('sample.txt', 'text/plain', 'Native text 字符'), { status: 200, content: 'Native text 字符' });
  if (process.env.PLATFORM_TEST_PDFTOTEXT) {
    const pageContent = 'BT /F1 12 Tf 72 720 Td (Native PDF) Tj ET';
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R /MediaBox [0 0 612 792] >>',
      '<< /Length ' + Buffer.byteLength(pageContent) + ' >>\nstream\n' + pageContent + '\nendstream',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ];
    let pdf = '%PDF-1.4\n';
    const pointers = [];
    for (let index = 0; index < objects.length; index++) {
      pointers.push(pdf.length);
      pdf += (index + 1) + ' 0 obj\n' + objects[index] + '\nendobj\n';
    }
    const xref = pdf.length;
    pdf += 'xref\n0 6\n0000000000 65535 f \n' + pointers.map(value => String(value).padStart(10, '0') + ' 00000 n \n').join('');
    pdf += 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
    const parsed = await document('sample.pdf', 'application/pdf', pdf);
    assert.equal(parsed.status, 200);
    assert.equal(parsed.content.trim(), 'Native PDF');
  }
});
