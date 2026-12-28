import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));

async function freePort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function start(t, env) {
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  const child = spawn('node', ['--import', 'tsx', 'apps/server/src/bootstrap/http.ts'], {
    cwd: root, env: { ...env, API_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', bytes => { output = (output + bytes).slice(-6000); });
  child.stderr.on('data', bytes => { output = (output + bytes).slice(-6000); });
  const closed = new Promise(resolve => child.once('close', resolve));
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGTERM');
    const cutoff = new AbortController();
    try {
      if (await Promise.race([closed.then(() => false), delay(3500, true, { signal: cutoff.signal })])) {
        child.kill('SIGKILL');
        await closed;
      }
    } finally { cutoff.abort(); }
  });
  for (let i = 0; i < 65 && child.exitCode === null; i++) {
    if (await fetch(origin + '/health', { signal: AbortSignal.timeout(1000) }).then(res => res.ok).catch(() => false)) {
      return { origin, log: () => output };
    }
    await delay(100);
  }
  assert.fail('Platform did not become healthy\n' + output);
}

test('Skill static evaluation and generator sessions work independently across instances', { timeout: 160_000 }, async t => {
  const db = 'skill-static-' + randomUUID().slice(0, 12);
  const composeEnv = { ...process.env, TEST_TRANSACTION_PORT: '', TEST_ANALYTICAL_PORT: '' };
  const compose = (...args) => execFileSync('docker', ['compose', '-p', db, '-f',
    'deploy/compose/observation-acceptance.yaml', '--profile', 'postgresql', ...args],
  { cwd: root, env: composeEnv, encoding: 'utf8', timeout: 90_000 });
  t.after(() => compose('down', '-v', '--timeout', '3'));
  compose('up', '-d', '--wait', '--wait-timeout', '75', 'postgresql', 'clickhouse');

  const name = 'order-helper';
  const inputFiles = {
    'SKILL.md': '---\nname: order-helper\n---\n# Order Helper\nUse this Skill to report status.\n',
    'references/orders.md': 'Use verified order records; report when status is unavailable.',
  };
  const fixed = '---\nname: order-helper\ndescription: Summarize known order status and say when records are unavailable.\n---\n# Order Helper\nUse this Skill to report status. If a record is missing, report that status is unavailable.\n';
  const staticRequests = [];
  const generationRequests = [];
  const usesProviderLimit = body => !Object.hasOwn(body, 'max_tokens') && !Object.hasOwn(body, 'max_completion_tokens');
  const provider = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const prompt = body.messages.at(-1).content;
    if (body.model === 'selected-generator') {
      generationRequests.push(body);
      const truncated = generationRequests.length !== 2;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ finish_reason: truncated ? 'length' : 'stop',
        message: { content: truncated ? 'incomplete draft' : JSON.stringify({ files: { 'SKILL.md': fixed } }) } }] }));
      return;
    }
    const dimensions = /^Dimensions: ([a-z, ]+)$/m.exec(prompt)?.[1].split(', ');
    assert.ok(dimensions);
    staticRequests.push(body);

    const isFixed = JSON.parse(prompt.split('\n').at(-1)).skill === fixed;
    const content = { detailed_evaluation: dimensions.map(dimension => ({
        dimension, score: dimension === 'purpose' && !isFixed ? 2 : 5, justification: 'Review the order status trigger.',
        issues: dimension === 'purpose' && !isFixed ? [{ path: 'SKILL.md', severity: 'high',
          summary: 'Missing concrete triggering criteria', evidence: 'The description does not specify the required order input.',
          suggestedFix: 'Specify what the reader needs to identify an order.' }] : [],
      })) };
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(content) } }] }));
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  t.after(() => { provider.closeAllConnections(); return new Promise(resolve => provider.close(resolve)); });
  const providerOrigin = 'http://127.0.0.1:' + provider.address().port;
  const project = 'default';
  const token = randomBytes(32).toString('base64url');
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !name.includes('_MOCK') && !/^(?:API_|WORKER_|STORAGE_|LOG_|PLATFORM_|EVALUATION_|DIAGNOSIS_|OPTIMIZATION_|BENCHMARK_|DEVICE_)/.test(name)));
  Object.assign(env, {
    POSTGRESQL_URL: 'postgresql://omm@' + compose('port', 'postgresql', '5432').trim() + '/postgres',
    CLICKHOUSE_URL: 'http://' + compose('port', 'clickhouse', '8123').trim(),
    CLICKHOUSE_DATABASE: 'default', LOG_LEVEL: 'info', PROJECT_ID: project, PLATFORM_BOOTSTRAP_TOKEN: token, API_HOST: '127.0.0.1',
    PLATFORM_ARTIFACT_DIRECTORY: await mkdtemp(join(tmpdir(), 'native-skill-st-')),
    PLATFORM_SETTINGS_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  });
  execFileSync('node', ['--import', 'tsx', 'apps/server/src/bootstrap/migrate-observation.ts'], { cwd: root, env, timeout: 40_000 });
  const [a, b] = await Promise.all([start(t, env), start(t, env)]);
  const base = '/v1/projects/' + project;
  async function api(instance, path, expected = 200, { method = 'GET', payload, key, anonymous = false } = {}) {
    const form = payload instanceof FormData;
    const response = await fetch(instance.origin + path, { method, headers: {
      ...(anonymous ? {} : { Authorization: 'Bearer ' + token }),
      ...(payload !== undefined && !form && { 'Content-Type': 'application/json' }),
      ...(key && { 'Idempotency-Key': key }),
    }, body: payload === undefined || form ? payload : JSON.stringify(payload), signal: AbortSignal.timeout(10_000) });
    if (response.headers.get('content-type')?.startsWith('application/zip')) {
      assert.equal(response.status, expected);
      return Buffer.from(await response.arrayBuffer());
    }
    const data = await response.json();
    assert.ok([expected].flat().includes(response.status),
      path + ' returned ' + response.status + '\n' + JSON.stringify(data) + '\n' + instance.log());
    return data;
  }
  const catalog = base + '/optimization/skills';
  const form = new FormData();
  for (const [path, text] of Object.entries(inputFiles)) {
    form.append('paths', name + '/' + path);
    form.append('files', new File([text], path.split('/').at(-1)));
  }
  const asset = await api(a, catalog + '/upload', 201, { method: 'POST', payload: form, key: 'skill-static-baseline' });
  assert.equal(asset.version, 1);
  const settings = await api(a, base + '/platform/model-config', 200, { method: 'POST', payload: { action: 'saveModel', config: {
    provider: 'custom', name: 'Fixture static model', protocol: 'openai-compatible', model: 'static-fixture',
    apiKey: 'fixture-static-key', baseUrl: providerOrigin + '/v1', testTimeoutMs: 10_000,
  } } });
  assert.ok(settings.activeConfigId);
  const staticPath = base + '/evaluation/skill-workbench/skills/' + name + '/versions/1/evaluations';
  const staticWrite = { method: 'POST', key: 'evaluate-frozen-base', payload: { formalAsset: true } };
  const initial = await api(a, staticPath, 200, staticWrite);
  assert.equal(initial.overview.gate.state, 'blocked');
  const storedGate = await api(b, staticPath);
  assert.equal(storedGate.evaluation.id, initial.overview.evaluation.id);
  assert.equal(storedGate.evaluation.scores.maximum, 5);
  assert.equal(storedGate.evaluation.scores.scores.structure, 2);
  const modelFinding = storedGate.evaluation.issues.find(issue => issue.source === 'model');
  assert.equal(modelFinding?.dimension, 'purpose');
  assert.ok(storedGate.evaluation.issues.some(issue => issue.id.includes('frontmatter-missing-description')));
  assert.ok(staticRequests.length > 0 && staticRequests.every(usesProviderLimit));

  const alternate = await api(b, base + '/platform/model-config', 200, { method: 'POST', payload: { action: 'saveModel', config: {
    provider: 'custom', name: 'Other generator', protocol: 'openai-compatible', model: 'selected-generator',
    baseUrl: providerOrigin + '/v1', testTimeoutMs: 10_000,
  } } });
  const modelConfigId = alternate.configs.find(config => config.model === 'selected-generator').id;
  assert.notEqual(modelConfigId, alternate.activeConfigId);
  const chat = async (route, payload, expected = /"mode":"done"/) => {
    const response = await fetch(a.origin + base + '/optimization/' + route + '/chat', { method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(10_000) });
    const data = await response.text();
    assert.equal(response.status, 200, data);
    assert.match(data, expected);
  };
  const generated = await api(a, base + '/optimization/skill-generator/sessions', 201,
    { method: 'POST', key: 'generator-limit', payload: { title: 'Generator budget' } });
  const message = '帮我生成一个磁盘诊断skill';
  await chat('skill-generator', { threadId: generated.session.id, modelConfigId, message });
  assert.equal(generationRequests.length, 2);
  assert.ok(generationRequests.every(usesProviderLimit));
  for (const request of generationRequests) {
    assert.equal(JSON.parse(request.messages.at(-1).content.split('\n').at(-1)).request, message);
  }
  const savedDraft = await api(b, base + '/optimization/skill-generator/sessions/' + generated.session.id);
  assert.deepEqual(savedDraft.session.messages.map(row => row.content), [message, fixed]);
  assert.equal(savedDraft.session.files[0].content, fixed);
  await chat('skill-generator', { threadId: generated.session.id, modelConfigId, message: 'Add a glossary.' },
    /MODEL_COMPLETION_TRUNCATED/);
  assert.equal(generationRequests.length, 4);
  assert.ok(generationRequests.slice(2).every(usesProviderLimit));
  const afterFailure = await api(b, base + '/optimization/skill-generator/sessions/' + generated.session.id);
  assert.deepEqual(afterFailure.session.files, savedDraft.session.files);
  assert.equal(afterFailure.session.messages.filter(row => row.role === 'agent').length, 1);

});
