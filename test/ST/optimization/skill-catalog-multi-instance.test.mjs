import { strict as assert } from 'node:assert';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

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
  const readyDeadline = Date.now() + 30_000;
  while (Date.now() < readyDeadline) {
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

test('Skill assets, release verification and Trace diagnosis survive platform instance changes', { timeout: 160_000 }, async t => {
  const engine = process.env.TEST_TRANSACTIONAL ?? 'postgresql';
  assert.ok(['postgresql', 'opengauss'].includes(engine));
  if (engine === 'opengauss') assert.ok(process.env.TEST_OPENGAUSS_ARCHIVE, 'Provide the local openGauss Lite package');
  const project = 'skills-st-' + randomUUID().slice(0, 12);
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
    PROJECT_ID: 'default', PLATFORM_BOOTSTRAP_TOKEN: token, API_HOST: '127.0.0.1', PLATFORM_LOG_DIRECTORY: '',
    OPTIMIZATION_WORKSPACE_MOCK: '0',
    EVALUATION_WORKBENCH_MOCK: '0',
    DIAGNOSIS_WORKSPACE_MOCK: '0',
    PLATFORM_AGENT_RUNTIME_MOCK: '0',
    PLATFORM_ARTIFACT_DIRECTORY: await mkdtemp(join(tmpdir(), 'agent-insight-skills-st-')),
  };
  const providerRequests = [];
  let providerOrigin;
  let enterpriseArchive;
  let heldComparison;
  let heldOptimization;
  {
    const provider = createHttpServer(async (request, response) => {
      if (request.method === 'GET' && request.url?.startsWith('/enterprise/')) {
        if (request.url === '/enterprise/package.zip') {
          assert.equal(request.headers.authorization, undefined);
          response.end(enterpriseArchive);
          return;
        }
        assert.equal(request.headers.authorization, 'Bearer enterprise-fixture');
        const data = request.url === '/enterprise/list' ? [{ id: 4, name: 'enterprise-workflow', version: '1.0.0' }]
          : { downloadUrl: 'http://127.0.0.1:' + provider.address().port + '/enterprise/package.zip' };
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ code: 200, data }));
        return;
      }
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      providerRequests.push({ url: request.url, body, authorization: request.headers.authorization });
      if (!body.stream) {
        const cancel = JSON.stringify(body.messages).includes('Cancel this operation');
        if (cancel) await delay(1500);
        if (response.destroyed) return;
        response.writeHead(200, { 'Content-Type': 'application/json' });
        const prompt = JSON.stringify(body.messages);
        const optimized = prompt.includes('Edit an Agent Skill.') ? '```json\n' + JSON.stringify({
          summary: 'Clarify records', edits: [{ path: 'SKILL.md', operation: 'insert_after',
            oldText: 'name: order-status', newText: '\n# Read references/order-source.md.' }],
        }) + '\n```' : prompt.includes('Propose a revised Agent Skill') ? JSON.stringify({
          summary: 'Record validation', files: { 'SKILL.md':
            '---\nname: order-status\ndescription: Validate the order before completion\n---\n\nCheck the source.' +
            (prompt.includes('Keep the order status format.') ? '\nCandidate sends shipped results' : '') },
        }) : prompt.includes('Analyze the recorded Agent execution') ? 'The recorded span reported ERROR.' : '# Saved model result';
        response.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: optimized } }] }));
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const fixturePrompt = JSON.stringify(body.messages);
      if (body.tools?.some(tool => tool.function.name === 'platform_read')) {
        const calls = body.messages.flatMap(message => message.tool_calls ?? []);
        const actions = [['platform_read', { path: 'trajectory.json', limit: 24000 }]];
        if (calls.length) {
          const read = body.messages.find(message => message.role === 'tool');
          const trajectory = JSON.parse(JSON.parse(read.content).content);
          const write = (path, value) => ['platform_write', { path, content: JSON.stringify(value) }];
          const publish = phase => ['platform_publish', { phase }];
          const event = trajectory.events.find(item => JSON.stringify(item).includes('Order status not checked'));
          if (!event) actions.push(write('candidates.json', []), publish('scan'), publish('verify'));
          else {
            const { step_index, event_id } = event;
            const candidate = { candidate_id: step_index + ':plan.req_omission', step_index, fm_id: 'plan.req_omission',
              level: '高', note: 'Missing order check' };
            const point = { step_index, event_id, note: 'Order status not checked' };
            const goal = trajectory.events[0];
            const requirement = { step_index: goal.step_index, event_id: goal.event_id, note: 'Check order status' };
            const finding = { fm_type: candidate.fm_id, name: 'recorded Skill execution spans failed', level: '高',
              confidence: '高', lifecycle: 'active', silent: true, summary: ['Order status not checked', 'No verification step'],
              development: { manifestation: point, direct_cause: point, root_cause: requirement,
                additional_points: [{ kind: 'requirement', ...requirement }] },
              evidence: [{ event_id: goal.event_id, quote: 'Check order status', explanation: 'Order verification requested' },
                { event_id, quote: 'Order status not checked', explanation: 'Missing order check' }],
              fix: { actions: [{ dimension: 'skill', action: 'Verify the order reference before returning a status.' }],
                verification: 'Only return the verified order status.' } };
            actions.push(write('candidates.json', [candidate]), publish('scan'),
              write('candidates.json', [{ ...candidate, confirmed: true, disposition: { status: 'reported' } }]),
              write('output.json', [{ step_index, event_id, fm_list: [finding] }]), publish('review'), publish('verify'));
          }
        }
        const next = actions[calls.length];
        if (next) {
          const [name, args] = next;
          const tool_calls = [{ index: 0, id: 'diag-' + calls.length, type: 'function', function: { name, arguments: JSON.stringify(args) } }];
          for (const [delta, finish_reason] of [[{ role: 'assistant', tool_calls }, null], [{}, 'tool_calls']]) {
            response.write('data: ' + JSON.stringify({ id: 'diagnosis-fixture', object: 'chat.completion.chunk', model: body.model,
              choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
          }
          response.end('data: [DONE]\n\n');
          return;
        }
      }
      const comparing = fixturePrompt.includes('Use the following fixed Skill snapshot to answer this case.');
      if (comparing && heldComparison) {
        const release = heldComparison;
        heldComparison = undefined;
        await release;
      }
      const optimizing = fixturePrompt.includes('confirmed diagnosis optimization');
      const replyToTool = optimizing && body.messages.some(message => message.role === 'tool' && message.tool_call_id === 'call_skill_edit');
      if (replyToTool && heldOptimization) await heldOptimization;
      if (optimizing && !replyToTool) {
        const tool = body.tools?.find(item => item.function.name === 'write');
        const properties = tool?.function.parameters.properties ?? {};
        const args = { [Object.hasOwn(properties, 'filePath') ? 'filePath' : 'path']: 'SKILL.md',
          content: '---\nname: order-status\ndescription: Check source records before completion\n---\n\n1. Validate the order reference.\n2. Return the source status.\n' };
        assert.ok(tool, JSON.stringify(body.tools?.map(item => item.function.name)));
        for (const [delta, finish_reason] of [[{ role: 'assistant', tool_calls: [{ index: 0, id: 'call_skill_edit',
          type: 'function', function: { name: 'write', arguments: JSON.stringify(args) } }] }, null], [{}, 'tool_calls']]) {
          response.write('data: ' + JSON.stringify({ id: 'copilot-tool-fixture', object: 'chat.completion.chunk', model: body.model,
            choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
        }
        response.end('data: [DONE]\n\n');
        return;
      }
      const generated = optimizing ? 'Validated the order reference before returning its status.' : comparing
        ? (fixturePrompt.includes('Candidate sends shipped results') ? 'Shipped' : 'Delayed')
        : fixturePrompt.includes('Write an operator guide based on the attachment.')
        ? JSON.stringify({ files: {
          'SKILL.md': '---\nname: provider-workspace\ndescription: Provider-generated fixture\n---\n\n# Provider result\n\n1. Read the reference.\n',
          'references/operator-guide.txt': { attachment: 'reference.txt' },
        } })
        : 'Local provider result';
      for (const [delta, finish_reason] of [[{ role: 'assistant', content: generated }, null], [{}, 'stop']]) {
        response.write('data: ' + JSON.stringify({
          id: 'skill-console-fixture', object: 'chat.completion.chunk', model: body.model,
          choices: [{ index: 0, delta, finish_reason }],
        }) + '\n\n');
      }
      response.end('data: [DONE]\n\n');
    });
    await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
    t.after(() => { provider.closeAllConnections(); return new Promise(resolve => provider.close(resolve)); });
    providerOrigin = 'http://127.0.0.1:' + provider.address().port;
  }
  if (process.env.EXPERIMENT_TEST_OPENCODE_BINARY) {
    const configPath = join(env.PLATFORM_ARTIFACT_DIRECTORY, 'console-provider.json');
    await writeFile(configPath, JSON.stringify({ providers: { local: {
      package: '@opencode/ai/providers/openai-compatible',
      settings: { baseURL: providerOrigin + '/v1', apiKey: 'fixture-only' },
      models: { test: { name: 'Fixture', limit: { context: 96000, output: 8192 } } },
    } } }), { mode: 0o600 });
    env.PLATFORM_SETTINGS_ENCRYPTION_KEY = randomBytes(32).toString('base64');
    env.ORG_SKILL_LIST_URL = providerOrigin + '/enterprise/list';
    env.ORG_SKILL_DOWNLOAD_URL = providerOrigin + '/enterprise/download/{id}';
    env.ORG_SKILL_TOKEN = 'enterprise-fixture';
    env.PLATFORM_MODEL_CONFIG_MOCK = '0';
    env.EVALUATION_OPENCODE_BINARY = process.env.EXPERIMENT_TEST_OPENCODE_BINARY;
    env.EVALUATION_OPENCODE_CONFIG = configPath;
    env.EVALUATION_OPENCODE_MODEL = 'local/test';
  }
  execFileSync('node', ['--import', 'tsx', 'apps/server/src/bootstrap/migrate-observation.ts'], { cwd: root, env, timeout: 30_000 });
  const [first, second] = await Promise.all([start(t, env), start(t, env)]);
  const { origin: a } = first;
  const { origin: b } = second;
  const base = '/v1/projects/default/optimization/skills';
  const name = 'order-status';
  const content = '---\nname: order-status\ndescription: Read order statuses\n---\n\n# Order status\n\n1. Ask for the order ID.\n2. Return the recorded status.';
  const auxiliary = 'Reproduce status evidence from this file.';
  function directory() {
    const form = new FormData();
    for (const [file, text] of [['SKILL.md', content], ['references/evidence.md', auxiliary]]) {
      form.append('files', new File([text], file.split('/').at(-1)));
      form.append('paths', name + '/' + file);
    }
    return form;
  }
  async function call(origin, route = '', { method = 'GET', payload, key, expected = 200, auth = true } = {}) {
    const headers = {};
    if (auth) headers.Authorization = 'Bearer ' + token;
    if (key) headers['Idempotency-Key'] = key;
    if (payload && !(payload instanceof FormData)) headers['Content-Type'] = 'application/json';
    const response = await fetch(origin + base + route, {
      method, headers, body: payload instanceof FormData ? payload : payload && JSON.stringify(payload), signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, expected, method + ' ' + route + ' ' + await response.clone().text());
    if (response.status === 204) return undefined;
    if (response.headers.get('content-type')?.startsWith('application/zip')) return Buffer.from(await response.arrayBuffer());
    return response.json();
  }
  assert.deepEqual((await call(a)).items, []);
  const uploaded = await Promise.all([a,b].map(origin => call(origin, '/upload', { method: 'POST', payload: directory(), key: 'directory', expected: 201 })));
  assert.equal(uploaded[0].version, 1);
  assert.deepEqual(uploaded[0], uploaded[1]);
  const detail = await call(b, '/' + name + '/versions/1?includeFiles=true');
  assert.equal(detail.fileContents['SKILL.md'], content);
  async function optimize(origin, path, method = 'GET', payload, expected = 200, key) {
    const response = await fetch(origin + '/v1/projects/default/optimization' + path, {
      method, headers: { Authorization: 'Bearer ' + token, ...(payload && { 'Content-Type': 'application/json' }),
        ...(key && { 'Idempotency-Key': key }) },
      body: payload && JSON.stringify(payload), signal: AbortSignal.timeout(10_000),
    });
    assert.equal(response.status, expected, method + ' ' + path + ' ' + await response.clone().text());
    if (response.headers.get('content-type')?.startsWith('application/zip')) return Buffer.from(await response.arrayBuffer());
    if (response.status === 204) return undefined;
    if (response.headers.get('content-type')?.startsWith('text/event-stream')) return response.text();
    return response.json();
  }
  const { session: optimization } = await optimize(a, '/skill-opt/sessions', 'POST', { skillName: name, baseVersion: 1 }, 201);
  const optimizationPath = '/skill-opt/sessions/' + optimization.id;
  assert.equal((await optimize(b, optimizationPath)).session.id, optimization.id);
  assert.equal((await optimize(b, '/skill-sessions?kind=opt&skillName=' + name + '&baseVersion=1')).sessions[0].id, optimization.id);
  await optimize(b, optimizationPath, 'PATCH', { title: 'Review order instructions' });
  assert.equal((await optimize(a, optimizationPath)).session.title, 'Review order instructions');
  assert.deepEqual(await optimize(a, '/skill-opt/plan?sessionId=' + optimization.id), { plan: null });
  const { plan } = await optimize(b, '/skill-opt/plan', 'POST', { sessionId: optimization.id, skillName: name, baseVersion: 1 });
  assert.deepEqual(await optimize(a, '/skill-opt/plan?sessionId=' + optimization.id), { plan });
  async function manifest(origin, credential = token, expected = 200) {
    const response = await fetch(origin + '/v1/projects/default/observation/ingest/sync/manifest', {
      headers: { Authorization: 'Bearer ' + credential }, signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, expected, await response.clone().text());
    return response.json();
  }
  const listed = (await manifest(b)).skills;
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, name);
  assert.equal(listed[0].version, '1');
  assert.equal(listed[0].downloadUrl, '/v1/projects/default/optimization/skills/' + name + '/versions/1/download');
  assert.equal((await manifest(a, 'invalid-skill-credential', 401)).code, 'AUTH_REQUIRED');

  const archive = await call(b, '/' + name + '/versions/1/download');
  assert.equal(archive.readUInt32LE(0), 0x04034b50);
  assert.ok(archive.includes(Buffer.from(auxiliary)));
  if (process.env.EXPERIMENT_TEST_OPENCODE_BINARY) {
    enterpriseArchive = archive;
    const received = await call(a, '/sync-enterprise', { method: 'POST', payload: {} });
    assert.deepEqual(received.results, [{ skillName: 'enterprise-workflow', version: 1, success: true }]);
    assert.deepEqual((await call(b, '/sync-enterprise')).lastResult, received);
    assert.deepEqual(await call(b, '/sync-enterprise', { method: 'POST', payload: {} }), received);
    assert.equal((await call(b, '/enterprise-workflow/versions/1?includeFiles=true')).fileContents['references/evidence.md'], auxiliary);
    await call(a, '?name=enterprise-workflow', { method: 'DELETE', expected: 204 });
  }
  assert.equal((await call(b, '?search=Read%20order')).items.length, 1);
  const updates = await Promise.all([a,b].map((origin, index) =>
    call(origin, '/' + name + '/versions', { method: 'POST', payload: { content: '# Edited ' + index }, key: 'version-' + index, expected: 201 })));
  assert.deepEqual(updates.map(item=>item.version).sort(), [2,3]);
  const latest = await call(a, '/by-name?name=' + name);
  assert.equal(latest.activeVersion, 1);
  assert.deepEqual(latest.versions.map(item=>item.version), [3,2,1]);
  assert.equal((await call(a, '/' + name + '/versions/2/files/references%2Fevidence.md')).content, auxiliary);
  assert.equal((await call(a, '/' + name + '/versions/1/parse-flow')).parsed, false);
  const flow = await call(a, '/' + name + '/versions/1/parse-flow', { method: 'POST', payload: {} });
  assert.deepEqual(flow.flow.steps.map(step => step.description), ['Ask for the order ID.', 'Return the recorded status.']);
  assert.deepEqual(await call(b, '/' + name + '/versions/1/parse-flow'), flow);
  await call(a, '/' + name + '/activate', { method: 'POST', payload: { version: 2 } });
  assert.equal((await manifest(b)).skills[0].version, '2');
  await call(b, '/' + name + '/versions/2', { method: 'DELETE', expected: 409 });
  await call(b, '/by-name?name=' + name, { expected: 401, auth: false });
  const pending = JSON.parse(execFileSync('node', ['--import', 'tsx', '--input-type=module', '-e', `
    import postgresql from './packages/core/foundation/storage/adapters/transactional/postgresql/session.ts';
    import catalog from './packages/core/optimization/adapters/skill-catalog-records.ts';
    const db = postgresql.createPostgresWireRunner((process.env.POSTGRESQL_URL || process.env.OPENGAUSS_URL));
    try {
      const second = postgresql.createPostgresWireRunner((process.env.POSTGRESQL_URL || process.env.OPENGAUSS_URL));
      try {
        const context = { projectId: 'default', principalId: 'observation-api', requestId: 'skill-st-candidate' };
        const versions = await Promise.all([db, second].map(connection => catalog.createSkillCatalogRecords(connection, 'default')
          .publishFilesForExternalVerification(context, 'order-status', { 'SKILL.md': '# Candidate' }, 'candidate-publication-4')));
        if (versions[0].version !== versions[1].version) throw new Error('Candidate publication duplicated a version');
        const changed = await catalog.createSkillCatalogRecords(db, 'default').publishFilesForExternalVerification(
          context, 'order-status', { 'SKILL.md': '# Changed candidate' }, 'candidate-publication-4',
        ).then(() => false, error => error.definition?.code === 'OPTIMIZATION_STATE_CONFLICT');
        if (!changed) throw new Error('Changed publication replay accepted');
        console.log(JSON.stringify(versions[0]));
      } finally { await second.close(); }
    } finally { await db.close(); }
  `], { cwd: root, env, encoding: 'utf8', timeout: 10_000 }));
  assert.equal(pending.version, 4);
  assert.equal(pending.externalVerification.status, 'pending');
  const activate = '/' + name + '/activate';
  const verification = '/' + name + '/versions/4/verification';
  const blocked = () => call(b, activate, { method: 'POST', payload: { version: 4 }, expected: 409 });
  assert.equal((await blocked()).code, 'OPTIMIZATION_VERIFICATION_REQUIRED');
  await call(a, verification, { method: 'POST', payload: { result: 'failed', note: 'Initial test failed' } });
  assert.equal((await blocked()).code, 'OPTIMIZATION_VERIFICATION_REQUIRED');
  const verified = await call(a, verification, { method: 'POST', payload: { result: 'passed', note: 'Rechecked independently' } });
  assert.equal(verified.externalVerification.verifiedBy, 'observation-api');
  await call(b, activate, { method: 'POST', payload: { version: 4 } });
  const restarted = await start(t, env);
  const recovered = await call(restarted.origin, '/by-name?name=' + name);
  assert.equal(recovered.activeVersion, 4);
  assert.equal(recovered.versions[0].externalVerification.note, 'Rechecked independently');
  assert.equal((await call(restarted.origin, '?source=uploaded')).items[0].name, name);
  for (const [method, path] of [
    ['GET', '/v1/projects/default/platform/agent-runtimes'],
    ['PUT', '/v1/projects/default/platform/agent-runtimes'],
    ['POST', '/v1/platform/agent/run'],
    ['POST', '/v1/platform/agent/stream'],
  ]) {
    const removed = await fetch(a + path, { method, headers: { Authorization: 'Bearer ' + token } });
    assert.equal(removed.status, 404, method + ' ' + path);
  }
  const background = await fetch(a + '/v1/platform/background-tasks?projectId=default&skill=' + name,
    { headers: { Authorization: 'Bearer ' + token } });
  assert.equal(background.status, 200);
  assert.deepEqual((await background.json()).tasks, []);

  async function generatorRequest(origin, subpath, { method = 'GET', payload, key, expected = 200 } = {}) {
    const headers = { Authorization: 'Bearer ' + token };
    if (key) headers['Idempotency-Key'] = key;
    if (payload && !(payload instanceof FormData)) headers['Content-Type'] = 'application/json';
    const response = await fetch(origin + '/v1/projects/default/optimization' + subpath, { method, headers,
      body: payload instanceof FormData ? payload : payload && JSON.stringify(payload), signal: AbortSignal.timeout(20_000),
    });
    assert.equal(response.status, expected, subpath + ' ' + await response.clone().text());
    if (expected === 204) return undefined;
    if (response.headers.get('content-type')?.startsWith('text/event-stream')) return response.text();
    if (response.headers.get('content-type')?.startsWith('application/zip')) return Buffer.from(await response.arrayBuffer());
    return response.json();
  }
  const generation = '/skill-generator';
  const createDraft = { method: 'POST', payload: { title: 'Real library draft' }, key: 'new-skill-draft', expected: 201 };
  const opens = await Promise.all([a, b].map(origin => generatorRequest(origin, generation + '/sessions', createDraft)));
  assert.deepEqual(opens[0], opens[1]);
  const { session } = opens[0];
  const attachment = new FormData();
  attachment.set('threadId', session.id);
  attachment.append('files', new File(['Operator guide fixture'], 'reference.txt', { type: 'text/plain' }));
  await generatorRequest(b, generation + '/attachments', { method: 'POST', payload: attachment });
  const draft = { threadId: session.id, message: 'Write an operator guide based on the attachment.', scenario: 'ops' };
  if (process.env.EXPERIMENT_TEST_OPENCODE_BINARY) {
    const started = { method: 'POST', payload: draft, key: 'generate-skill' };
    const result = await generatorRequest(a, generation + '/chat', started);
    assert.match(result, /"mode":"done"/);
    assert.equal(await generatorRequest(b, generation + '/chat', started), result);
    assert.match(JSON.stringify(providerRequests.at(-1).body.messages), /Operator guide fixture/);
    const sessionRead = await generatorRequest(restarted.origin, generation + '/sessions/' + session.id);
    assert.equal(sessionRead.session.settings.scenario, 'ops');
    const generatedFiles = new Map(sessionRead.session.files.map(file => [file.path, file.content]));
    assert.match(generatedFiles.get('/workspace/SKILL.md'), /Provider-generated fixture/);
    assert.match(generatedFiles.get('/workspace/references/operator-guide.txt'), /Operator guide fixture/);
    const fileQuery = '?threadId=' + session.id + '&path=%2Fworkspace%2FSKILL.md';
    const file = await generatorRequest(a, generation + '/files/content' + fileQuery);
    const edit = { threadId: session.id, path: '/workspace/SKILL.md', content: file.content + '\nBrowser edits stay durable.\n',
      previousModifiedAt: file.modified_at };
    await generatorRequest(b, generation + '/files/content', { method: 'PUT', payload: edit });
    await generatorRequest(a, generation + '/files/content', { method: 'PUT', payload: edit, expected: 409 });
    const publish = { method: 'POST', payload: { sessionId: session.id } };
    const publications = await Promise.all([a,b].map(origin => generatorRequest(origin, '/skills/publish', publish)));
    assert.deepEqual(publications[0], publications[1]);
    assert.equal(publications[0].version.version, 1);
    const artifact = await call(restarted.origin, '/' + publications[0].skill.name + '/versions/1');
    assert.match(artifact.content, /Browser edits stay durable/);
    const archive = await generatorRequest(b, generation + '/download/' + session.id);
    assert.ok(archive.includes(Buffer.from('Browser edits stay durable')));
    await call(a, '?name=' + publications[0].skill.name, { method: 'DELETE', expected: 204 });
    const settingsReply = await fetch(a + '/v1/projects/default/platform/model-config', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ action: 'saveModel', config: { provider: 'custom', name: 'Saved Skill model', model: 'saved-model',
        protocol: 'openai-compatible', baseUrl: providerOrigin + '/v1', apiKey: 'fixture-direct-key', testTimeoutMs: 10000 } }),
    });
    assert.equal(settingsReply.status, 200, await settingsReply.clone().text());
    const modelConfigId = (await settingsReply.json()).configs[0].id;
    const activation = await fetch(a + '/v1/projects/default/platform/model-config', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ action: 'activateModel', configId: modelConfigId }),
    });
    assert.equal(activation.status, 200, await activation.clone().text());
    const answer = await optimize(a, '/skill-opt/chat', 'POST',
      { threadId: optimization.id, skillName: name, baseVersion: 1, userFeedback: 'Clarify records' });
    assert.match(answer, /Clarify records/);
    const optimizationDraft = answer.split('\n').filter(line => line.startsWith('data: '))
      .map(line => JSON.parse(line.slice(6))).find(event => event.mode === 'done').payload.draft;
    assert.equal(optimizationDraft.files['references/evidence.md'], auxiliary);
    assert.deepEqual(optimizationDraft.verification.restoredPaths, ['references/evidence.md']);
    assert.deepEqual(optimizationDraft.verification.missingReferences, ['references/order-source.md']);
    const { messages } = (await optimize(b, optimizationPath)).session;
    assert.equal(messages.length, 2);
    assert.deepEqual(messages[1].verification, optimizationDraft.verification);
    const selected = await generatorRequest(b, generation + '/chat', { method: 'POST', key: 'generate-with-personal-model',
      payload: { ...draft, modelConfigId } });
    assert.match(selected, /"mode":"done"/);
    assert.equal(providerRequests.at(-1).body.model, 'saved-model');
    assert.equal(providerRequests.at(-1).authorization, 'Bearer fixture-direct-key');
    const beforeCancel = await generatorRequest(a, generation + '/files/content' + fileQuery);
    assert.match(beforeCancel.content, /Saved model result/);
    const pending = generatorRequest(a, generation + '/chat', { method: 'POST', key: 'cancel-real-generation',
      payload: { ...draft, modelConfigId, message: 'Cancel this operation' } });
    for (let retries = 0; retries < 30 && !JSON.stringify(providerRequests.at(-1).body.messages).includes('Cancel this operation'); retries++) await delay(100);
    assert.match(JSON.stringify(providerRequests.at(-1).body.messages), /Cancel this operation/);
    const stopped = await generatorRequest(b, generation + '/chat/stop', { method: 'POST', payload: { threadId: session.id } });
    assert.equal(stopped.cancelled, true);
    assert.match(await pending, /"mode":"cancelled"/);
    const afterCancel = await generatorRequest(b, generation + '/files/content' + fileQuery);
    assert.deepEqual(afterCancel, beforeCancel);
  } else {
    const unavailable = await generatorRequest(a, generation + '/chat', { method: 'POST', payload: draft, key: 'generate-skill' });
    assert.match(unavailable, /OPTIMIZATION_GENERATION_PROVIDER_REQUIRED/);
  }
  await generatorRequest(a, generation + '/sessions/' + session.id, { method: 'DELETE', expected: 204 });
  await generatorRequest(b, generation + '/sessions/' + session.id, { expected: 404 });

  const apiProject = '/v1/projects/default';
  async function api(origin, path, expected, payload, key) {
    const response = await fetch(origin + apiProject + path, {
      method: payload === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer ' + token, ...(payload && { 'Content-Type': 'application/json' }), ...(key && { 'Idempotency-Key': key }) },
      body: payload === undefined ? undefined : JSON.stringify(payload), signal: AbortSignal.timeout(8000),
    });
    assert.equal(response.status, expected, path + ' ' + await response.clone().text());
    return response.json();
  }
  const traceId = '8' + '1'.repeat(31);
  const rootSpan = '1'.repeat(16);
  const childSpan = '2'.repeat(16);
  const startTimeUnixNano = String(BigInt(Date.now()) * 1_000_000n);
  const bundle = {
    format: 'agent-insight.trace-bundle', version: 2, traceId,
    spans: [
      { traceId, spanId: rootSpan, name: 'Recorded failure', startTimeUnixNano,
        endTimeUnixNano: String(BigInt(startTimeUnixNano) + 500_000n), attributes: { kind: 'agent', requestMessages: [{ role: 'user', content: 'Check status' }], 'otel.status_code': 'ERROR', 'skill.name': name, 'skill.version': 'v4', 'agent.name': 'recorded-agent' } },
      { traceId, spanId: childSpan, parentSpanId: rootSpan, name: 'Open child', startTimeUnixNano, attributes: { kind: 'agent' } },
      { traceId, spanId: '3'.repeat(16), parentSpanId: rootSpan, name: 'Model', startTimeUnixNano,
        endTimeUnixNano: String(BigInt(startTimeUnixNano) + 200_000n), attributes: { kind: 'llm', output: 'Lookup failed' } },
    ],
  };
  const imported = await api(a, '/observation/traces/imports', 201, bundle);
  const trace = await api(b, '/observation/traces/' + (imported.rootExecutionId), 200);
  const sessionPath = '/diagnosis/sessions';
  const { session: diagnosisSession } = await api(a, sessionPath, 201, { executionId: trace.traceId });
  assert.equal((await api(b, sessionPath + '?executionId=' + trace.traceId, 200)).session.id, diagnosisSession.id);
  const question = { executionId: trace.traceId, sessionId: diagnosisSession.id, message: 'Why did this run fail?', spanIds: [rootSpan] };
  async function diagnose(origin, payload, code, key = 'ask-about-root') {
    const response = await fetch(origin + apiProject + '/diagnosis/streams', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(10000),
    });
    assert.equal(response.status, code, await response.clone().text());
    return code === 200 ? response.text() : response.json();
  }
  if (process.env.EXPERIMENT_TEST_OPENCODE_BINARY) {
    const result = await diagnose(a, question, 200);
    assert.match(result, /recorded span reported ERROR/);
    assert.equal(await diagnose(b, question, 200), result);
    assert.equal((await diagnose(b, { ...question, message: 'Changed request' }, 409)).code, 'DIAGNOSIS_IDEMPOTENCY_CONFLICT');
    const conversation = await api(restarted.origin, sessionPath + '?executionId=' + trace.traceId, 200);
    assert.deepEqual(conversation.messages.map(message => message.role), ['user', 'assistant']);
    assert.deepEqual(conversation.messages[0].spanIds, [rootSpan]);
  } else {
    assert.equal((await diagnose(b, question, 503)).code, 'DIAGNOSIS_MODEL_REQUIRED');
  }
  assert.equal((await diagnose(b, { ...question, spanIds: ['f'.repeat(16)] }, 404, 'unknown-span')).code, 'DIAGNOSIS_SPAN_NOT_FOUND');
  const { session: newConversation } = await api(a, sessionPath, 201, { executionId: trace.traceId, action: 'new' }, 'start-fresh-conversation');
  assert.notEqual(newConversation.id, diagnosisSession.id);
  assert.equal((await api(b, sessionPath, 201, { executionId: trace.traceId, action: 'new' }, 'start-fresh-conversation')).session.id, newConversation.id);
  const listConversations = sessionPath + '?executionId=' + trace.traceId + '&includeHistory=true';
  const latestConversation = await api(restarted.origin, listConversations, 200);
  assert.equal(latestConversation.session.id, newConversation.id);
  assert.deepEqual(latestConversation.sessions.map(item => item.id), [newConversation.id, diagnosisSession.id]);
  assert.deepEqual(latestConversation.messages, []);
  assert.equal((await api(b, listConversations + '&sessionId=' + diagnosisSession.id, 200)).session.id, diagnosisSession.id);
  if (process.env.EXPERIMENT_TEST_OPENCODE_BINARY) {
    await diagnose(b, { ...question, sessionId: newConversation.id, message: 'Inspect this new conversation' }, 200, 'ask-about-root');
    assert.equal((await api(restarted.origin, listConversations, 200)).messages[0].content, 'Inspect this new conversation');
    assert.equal((await api(a, listConversations + '&sessionId=' + diagnosisSession.id, 200)).messages[0].content, question.message);
  }
  const childExecution = trace.traceId + ':' + childSpan;
  const { session: childConversation } = await api(a, sessionPath, 201, { executionId: childExecution });
  assert.notEqual(childConversation.id, diagnosisSession.id);
  assert.equal((await diagnose(b, { ...question, executionId: childExecution, sessionId: childConversation.id }, 404, 'parent-span')).code,
    'DIAGNOSIS_SPAN_NOT_FOUND');
  const usage = await call(restarted.origin, '/' + name + '/versions');
  const recorded = usage.versions.find(item => item.version === 4);
  assert.deepEqual(recorded.usage, { calls7d: 1, agents: 1, successRate: 0, p95Latency: 0.5 });
  assert.equal(recorded.trend.at(-1), 1);
  assert.equal(recorded.executions[0].traceId, trace.traceId);
  assert.equal(recorded.executions[0].status, 'failure');
  const unused = usage.versions.find(item => item.version === 2);
  assert.deepEqual(unused.usage, { calls7d: 0, agents: 0, successRate: null, p95Latency: null });
  const history = await call(b, '/logs?skill=' + name + '&version=4&limit=1');
  assert.equal(history.total, 1);
  assert.equal(history.items[0].traceId, trace.traceId);
  assert.equal(history.items[0].runStatus, 'failed');
  assert.equal(history.items[0].outcomeStatus, 'missing');
  assert.ok(!('score' in history.items[0]));
  assert.equal((await call(a, '/logs?skill=' + name + '&version=2')).total, 0);
  const { session: review } = await optimize(a, '/skill-opt/sessions', 'POST', { skillName: name, baseVersion: 2 }, 201);
  const staticEndpoint = '/evaluation/skill-workbench/skills/' + name + '/versions/2/evaluations';
  const assessment = await api(a, staticEndpoint, 200, { formalAsset: true }, 'candidate-static');
  const candidatePath = '/skill-workbench/skills/' + name + '/optimizations';
  const corrected = { 'SKILL.md': content };
  const candidateInput = { sessionId: review.id, summary: 'Restore the required metadata', baseVersion: 2, candidateFiles: corrected,
    sourceKind: 'evaluation', staticEvaluationId: assessment.overview.evaluation.id };
  const { record: candidate } = await optimize(a, candidatePath, 'POST', candidateInput, 201);
  assert.equal((await optimize(b, candidatePath + '?version=2&sessionId=' + review.id)).records[0].id, candidate.id);
  const download = '?version=2&downloadCandidate=' + candidate.id;
  const draftZip = await optimize(b, candidatePath + download);
  assert.equal(draftZip.readUInt32LE(0), 0x04034b50);
  assert.ok(draftZip.includes(Buffer.from(content)));
  await optimize(b, candidatePath + download.replace('version=2', 'version=1'), 'GET', undefined, 404);
  await optimize(b, candidatePath + download + '&sessionId=' + review.id, 'GET', undefined, 400);
  const retest = await optimize(b, candidatePath + '/' + candidate.id + '/retest', 'POST');
  assert.equal(retest.passed, true);
  const confirm = { confirmed: true, verificationMode: 'external', activate: false };
  const [releasedA, releasedB] = await Promise.all([a, b].map(origin =>
    optimize(origin, candidatePath + '/' + candidate.id + '/publish', 'POST', confirm)));
  assert.deepEqual(releasedA, releasedB);
  assert.equal(releasedA.version.externalVerification.status, 'pending');
  const [publishedStatic] = (await optimize(b, candidatePath + '?version=2&sessionId=' + review.id)).records;
  assert.equal(publishedStatic.status, 'published');
  await optimize(b, candidatePath + download, 'GET', undefined, 404);
  assert.deepEqual(publishedStatic.retest, retest);
  assert.equal(publishedStatic.sourceDiagnosisId, undefined);
  const { record: alternative } = await optimize(a, candidatePath, 'POST', { ...candidateInput, summary: 'Alternate candidate' }, 201);
  assert.equal((await optimize(b, candidatePath + '/' + alternative.id + '/abandon', 'POST')).record.status, 'abandoned');

  await optimize(a, candidatePath + '?version=2&downloadCandidate=' + alternative.id, 'GET', undefined, 404);
  const { session: wb } = await optimize(a, '/skill-workbench/sessions', 'POST', { title: 'Candidate sync' }, 201);
  const wbPath = '/skill-workbench/sessions/' + wb.id;
  await optimize(b, wbPath + '/context', 'PUT', { skillName: name, version: 2 });
  const { optSessionId } = await optimize(a, wbPath + '/optimization', 'POST', {});
  await optimize(a, '/skill-opt/sessions/' + optSessionId + '/iterations', 'POST', { summary: 'Sync corrected files', files: corrected }, 201);
  const synced = await optimize(b, wbPath + '/optimization', 'POST', { action: 'sync', sourceKind: 'user' });
  assert.equal(synced.kind, 'pending_retest');
  assert.equal((await optimize(a, candidatePath + '?version=2&sessionId=' + optSessionId)).records[0].id, synced.record.id);

  const baseVersion = await call(a, '/' + name + '/versions/2?includeFiles=true');
  const candidateDigest = 'sha256:' + createHash('sha256').update(JSON.stringify(Object.entries(corrected).sort())).digest('hex');
  const comparisonTraceId = '9' + '1'.repeat(31);
  const compared = await api(a, '/observation/traces/imports', 201, { ...bundle, traceId: comparisonTraceId, spans: [
    { ...bundle.spans[0], traceId: comparisonTraceId, attributes: { 'skill.digest': baseVersion.skill.digest,
      'evaluation.case.id': 'order', input: 'Where is this order?', output: 'Delayed' } },
    { ...bundle.spans[1], traceId: comparisonTraceId, attributes: { 'skill.digest': candidateDigest,
      'evaluation.case.id': 'order', input: 'Where is this order?', output: 'Shipped' } },
  ] });
  const comparison = await api(b, '/observation/traces/' + compared.rootExecutionId, 200);
  const evidence = await api(b, '/observation/traces/' + comparison.traceId + '/snapshots', 201, { revision: comparison.revision }, 'candidate-proof-snapshot');
  const dataset = await api(b, '/evaluation/datasets', 201, { name: 'Candidate cases',
    cases: [{ id: 'order', input: 'Where is this order?', expectedOutput: 'Shipped' }] }, 'candidate-proof-set');
  const proofPlan = { plan: { mode: 'score_only', dataset: { id: dataset.id, revision: dataset.revision, digest: dataset.digest },
    evidence: [{ caseId: 'order', evidence: { artifact: evidence.artifact } }],
    evaluators: [{ key: 'preset-text-exact-match', version: '1.0.0' }] } };
  const proofPath = '/candidates/' + synced.record.id + '/retests';
  const proof = await optimize(a, proofPath, 'POST', proofPlan, 202, 'candidate-retest-score-only');
  assert.deepEqual(await optimize(b, proofPath, 'POST', proofPlan, 202, 'candidate-retest-score-only'), proof);
  for (let n = 0; n < 30; n++) {
    const read = (await optimize(b, candidatePath + '?version=2&sessionId=' + optSessionId)).records[0];
    if (read.status !== 'pending_retest' && read.status !== 'retesting') {
      assert.equal(read.status, 'retest_passed', JSON.stringify(read.error));
      break;
    }
    if (n === 29) assert.fail('Candidate comparison did not complete');
    await delay(100);
  }
  const newerProof = await optimize(a, proofPath, 'POST', proofPlan, 202, 'candidate-retest-newer');
  assert.notEqual(newerProof.id, proof.id);
  for (let n = 0; n < 30; n++) {
    const read = (await optimize(b, candidatePath + '?version=2&sessionId=' + optSessionId)).records[0];
    if (read.status !== 'pending_retest' && read.status !== 'retesting') {
      assert.equal(read.status, 'retest_passed', JSON.stringify(read.error));
      break;
    }
    if (n === 29) assert.fail('Newer candidate comparison did not complete');
    await delay(100);
  }
  assert.deepEqual(await optimize(b, proofPath, 'POST', proofPlan, 202, 'candidate-retest-score-only'), proof);
  assert.equal((await optimize(a, candidatePath + '?version=2&sessionId=' + optSessionId)).records[0].status, 'retest_passed');
  const unrelated = await api(b, '/evaluation/datasets', 201, { name: 'Unrelated candidate case',
    cases: [{ id: 'order', input: 'What are the shipping charges?', expectedOutput: 'Shipped' }] }, 'candidate-proof-unrelated-set');
  assert.equal((await optimize(a, proofPath, 'POST', { plan: { ...proofPlan.plan,
    dataset: { id: unrelated.id, revision: unrelated.revision, digest: unrelated.digest } } }, 409,
  'candidate-retest-unrelated')).code, 'OPTIMIZATION_CANDIDATE_EVIDENCE_REQUIRED');
  const runtimeRetest = { plan: { mode: 'execute_then_score', dataset: proofPlan.plan.dataset,
    evaluators: proofPlan.plan.evaluators, executionTarget: 'opencode' } };
  async function waitForCandidateRetest(origin, path, id) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const read = (await optimize(origin, path)).records.find(item => item.id === id);
      assert.ok(read, 'Candidate report must remain readable during retest');
      if (read.status !== 'pending_retest' && read.status !== 'retesting') return read;
      await delay(100);
    }
    assert.fail('Candidate runtime comparison did not complete');
  }
  if (process.env.EXPERIMENT_TEST_OPENCODE_BINARY) {
    const { record: executable } = await optimize(a, candidatePath, 'POST', { ...candidateInput,
      summary: 'Runtime comparison', candidateFiles: { 'SKILL.md': content + '\nCandidate sends shipped results' } }, 201);
    await optimize(b, '/candidates/' + executable.id + '/retests', 'POST', runtimeRetest, 202, 'candidate-retest-run');
    const report = await waitForCandidateRetest(a, candidatePath + '?version=2&sessionId=' + review.id, executable.id);
    assert.equal(report.status, 'retest_passed', JSON.stringify(report.error));
    const runtimeProofs = providerRequests.filter(request => JSON.stringify(request.body.messages).includes('Use the following fixed Skill snapshot'));
    assert.equal(runtimeProofs.length, 2);
    assert.match(JSON.stringify(runtimeProofs[1].body.messages), /Candidate sends shipped results/);
  }
  await optimize(a, candidatePath + '/' + synced.record.id + '/publish', 'POST', confirm);
  const [publishedProof] = (await optimize(b, candidatePath + '?version=2&sessionId=' + optSessionId)).records;
  assert.equal(publishedProof.status, 'published');
  assert.deepEqual(publishedProof.retest, { experimentId: null, sourceScore: 0, candidateScore: 100, passed: true });
  const stored = new pg.Client({ connectionString: (env.POSTGRESQL_URL || env.OPENGAUSS_URL) });
  await stored.connect();
  try {
    const old = await stored.query('SELECT payload_json FROM optimization_candidates WHERE candidate_id = $1', [publishedProof.id]);
    const historical = JSON.parse(old.rows[0].payload_json);
    assert.equal(historical.retestProofId, newerProof.id);
    assert.deepEqual(historical.retest, publishedProof.retest);
    delete historical.retest;
    await stored.query('UPDATE optimization_candidates SET payload_json = $2 WHERE candidate_id = $1',
      [publishedProof.id, JSON.stringify(historical)]);
  } finally {
    await stored.end();
  }
  const [historicalProof] = (await optimize(a, candidatePath + '?version=2&sessionId=' + optSessionId)).records;
  assert.equal(historicalProof.status, 'published');
  assert.deepEqual(historicalProof.retest, publishedProof.retest);
  const { plan: reviewPlan } = await optimize(b, '/skill-opt/plan', 'POST', { sessionId: review.id, skillName: name, baseVersion: 2 });
  assert.ok(reviewPlan.items.length > 0);
  const { item } = await optimize(a, '/skill-opt/plan/items/' + reviewPlan.items[0].id, 'PATCH', { route: 'reference' });
  assert.equal(item.targetFile, 'references/optimization.md');
  const pointPath = '/skill-library/' + name + '/optimization-points';
  const { issues } = await optimize(a, pointPath + '?version=2');
  assert.ok(issues.length > 0);
  assert.deepEqual(await optimize(b, pointPath + '/resolve', 'PATCH', { threadId: review.id, ids: [issues[0].id] }), { resolvedCount: 1 });
  assert.ok((await optimize(a, pointPath + '?version=2&includeResolved=true')).issues.find(issue => issue.id === issues[0].id).resolvedAt);
  assert.equal((await optimize(a, pointPath + '?version=2')).issues.some(issue => issue.id === issues[0].id), false);
  const { iteration } = await optimize(b, optimizationPath + '/iterations', 'POST',
    { summary: 'Add durable evidence', files: { ...detail.fileContents, 'SKILL.md': content + '\nRead references/evidence.md before reporting.' } }, 201);
  const unadopted = await optimize(b, candidatePath + '?version=1&sessionId=' + optimization.id + '&downloadDraft=' + iteration.draftNumber);
  assert.ok(unadopted.includes(Buffer.from('Read references/evidence.md before reporting.')));
  assert.ok(unadopted.includes(Buffer.from(auxiliary)));
  await optimize(a, candidatePath + '?version=2&sessionId=' + optimization.id + '&downloadDraft=' + iteration.draftNumber, 'GET', undefined, 404);
  const applyPath = optimizationPath + '/iterations/' + iteration.draftNumber + '/apply';
  const applied = await Promise.all([a, b].map(origin => optimize(origin, applyPath, 'POST')));
  assert.deepEqual(applied[0], applied[1]);
  assert.equal(applied[0].skill.activeVersion, applied[0].version.version);
  assert.equal((await call(b, '/by-name?name=' + name)).activeVersion, applied[0].version.version);
  assert.deepEqual((await optimize(b, optimizationPath)).session.iterations, []);
  assert.match((await call(b, '/' + name + '/versions/' + applied[0].version.version)).content, /before reporting/);
  await optimize(a, optimizationPath, 'DELETE', undefined, 204);
  const missing = await optimize(b, optimizationPath, 'GET', undefined, 404);
  assert.equal(missing.code, 'OPTIMIZATION_RESOURCE_NOT_FOUND');
  await call(b, '/' + name + '/versions/1', { method: 'DELETE', expected: 204 });
  await call(b, '/' + name + '/versions/1', { expected: 404 });
  const snapshot = await api(a, '/observation/traces/' + trace.traceId + '/snapshots', 201,
    { revision: trace.revision }, 'diagnosis-evidence');
  const { id, revision, digest } = snapshot.artifact;
  const diagnosisInput = { evidence: [{ traceId: trace.traceId, artifact: { id, revision, digest } }] };
  if (!process.env.EXPERIMENT_TEST_OPENCODE_BINARY) {
    assert.equal((await api(a, '/diagnosis/runs', 503, diagnosisInput, 'no-registered-model')).code, 'DIAGNOSIS_MODEL_REQUIRED');
    await api(a, '/platform/model-config', 200, { action: 'saveModel', config: { provider: 'custom',
      name: 'Registered diagnosis', model: 'diagnosis-test', protocol: 'openai-compatible', baseUrl: providerOrigin + '/v1', testTimeoutMs: 10000 } });
  }
  async function completedDiagnosis(origin, id) {
    for (let attempt = 0; attempt < 200; attempt++) {
      const row = await api(origin, '/diagnosis/runs/' + id, 200);
      if (row.state === 'completed') return row;
      assert.notEqual(row.state, 'failed', JSON.stringify(row.failure));
      await delay(150);
    }
    assert.fail('Diagnosis failed to finish');
  }
  const runs = await Promise.all([a, b].map(origin => api(origin, '/diagnosis/runs', 202, diagnosisInput, 'trace-analysis')));
  assert.equal(runs[0].id, runs[1].id);
  const run = await completedDiagnosis(restarted.origin, runs[0].id);
  assert.equal(run.state, 'completed');
  assert.deepEqual(run.findings, []);
  assert.ok(run.protocol.artifacts.validation);
  assert.ok(providerRequests.some(item => item.body.tools?.some(tool => tool.function.name === 'platform_read')));
  assert.match(run.report.digest, /^sha256:[0-9a-f]{64}$/);
  assert.equal((await api(b, '/diagnosis/runs', 409, { evidence: [{ ...diagnosisInput.evidence[0], artifact: {
    id, revision, digest: 'sha256:' + '1'.repeat(64),
  }}] }, 'trace-analysis')).code, 'DIAGNOSIS_IDEMPOTENCY_CONFLICT');
  assert.equal((await api(a, '/diagnosis/runs', 404, { evidence: [{ ...diagnosisInput.evidence[0], artifact: {
    id, revision, digest: 'sha256:' + '1'.repeat(64),
  }}] }, 'forged-evidence')).code, 'TRACE_SNAPSHOT_NOT_FOUND');
  {
    const proposed = { diagnosisId: run.id, skill: baseVersion.skill };
    assert.equal((await optimize(a, '/candidates', 'POST', proposed, 409, 'diagnosis-proposal')).code,
      'OPTIMIZATION_CANDIDATE_STATE_CONFLICT');

    const failedSkillTrace = '91' + '2'.repeat(30);
    const importedSkillTrace = await api(a, '/observation/traces/imports', 201, { ...bundle, traceId: failedSkillTrace, spans: [
      { ...bundle.spans[0], traceId: failedSkillTrace, attributes: { kind: 'agent',
        requestMessages: [{ role: 'user', content: 'Check order status' }], 'otel.status_code': 'ERROR',
        'skill.name': name, 'skill.version': 2 } },
      { ...bundle.spans[1], traceId: failedSkillTrace, attributes: { kind: 'llm', output: 'Order status not checked' } },
    ] });
    const skillTrace = await api(b, '/observation/traces/' + importedSkillTrace.rootExecutionId, 200);
    const pinned = await api(b, '/observation/traces/' + skillTrace.traceId + '/snapshots', 201, { revision: skillTrace.revision }, 'failed-skill-input');
    const pinnedAsset = { id: pinned.artifact.id, revision: pinned.artifact.revision, digest: pinned.artifact.digest };
    const submission = await api(a, '/diagnosis/runs', 202, { evidence: [{ traceId: skillTrace.traceId, artifact: pinnedAsset }] }, 'review-failed-skill');
    const skillDiagnosis = await completedDiagnosis(b, submission.id);
    const findingIndex = skillDiagnosis.findings.findIndex(finding => finding.code.endsWith(':plan.req_omission'));
    assert.ok(findingIndex >= 0);
    assert.deepEqual(skillDiagnosis.findings[findingIndex].skill, { name, version: 2, digest: baseVersion.skill.digest });
    const direct = { diagnosisId: skillDiagnosis.id, skill: baseVersion.skill,
      selection: { findings: [findingIndex], constraints: 'Keep the order status format.' } };
    const wrongAsset = await call(a, '/' + name + '/versions/' + applied[0].version.version);
    await optimize(a, '/candidates', 'POST', { ...direct, skill: wrongAsset.skill }, 409, 'wrong-diagnosis-base');
    await optimize(b, '/candidates', 'POST', { ...direct, selection: { findings: [skillDiagnosis.findings.length] } }, 409, 'unsupported-diagnosis-finding');
    const workbenchPath = '/skill-workbench/sessions';
    const requestsBeforeImport = providerRequests.length;
    const imported = await Promise.all([a, b].map(origin => optimize(origin, workbenchPath, 'POST', direct, 201)));
    const { session: reviewSession } = imported[0];
    assert.deepEqual(imported[1], imported[0]);
    assert.equal(reviewSession.activeView, 'optimization');
    assert.equal(reviewSession.workVersion, 2);
    assert.match(reviewSession.optSessionId, /^skill-opt-session-/);
    const { plan: importedPlan } = await optimize(b, '/skill-opt/plan?sessionId=' + reviewSession.optSessionId);
    assert.equal(importedPlan.status, 'draft');
    assert.equal(importedPlan.items.length, 1);
    assert.equal(importedPlan.items[0].sourceFinding.index, findingIndex);
    const { session: beforeConfirm } = await optimize(a, '/skill-opt/sessions/' + reviewSession.optSessionId);
    assert.equal(beforeConfirm.diagnosisSource.id, skillDiagnosis.id);
    assert.equal(beforeConfirm.diagnosisRun, undefined);
    assert.deepEqual(beforeConfirm.iterations, []);
    assert.equal(providerRequests.length, requestsBeforeImport);
    assert.deepEqual((await optimize(b, '/skill-sessions?kind=workbench&diagnosisId=' + skillDiagnosis.id))
      .sessions.map(session => session.id), [reviewSession.id]);
    await optimize(a, workbenchPath, 'POST', { ...direct, skill: wrongAsset.skill }, 409);
    await optimize(a, '/skill-opt/chat', 'POST', { threadId: reviewSession.optSessionId, skillName: name,
      baseVersion: 2, userFeedback: 'Skip review' }, 409);
    const runAction = workbenchPath + '/' + reviewSession.id + '/optimization';
    const readRun = async origin => (await optimize(origin, '/skill-opt/sessions/' + reviewSession.optSessionId)).session;
    const executePlan = { action: 'execute-diagnosis-plan', planId: importedPlan.id };
    await optimize(a, runAction, 'POST', { ...executePlan, planId: 'different-plan' }, 404);
    let releaseOptimization;
    heldOptimization = new Promise(resolve => { releaseOptimization = resolve; });
    t.after(releaseOptimization);
    try {
      const receipts = await Promise.all([a, b].map(origin => optimize(origin, runAction, 'POST', executePlan, 202)));
      assert.equal(receipts[0].run.id, receipts[1].run.id);
      for (let attempt = 0; attempt < 120; attempt++) {
        const ongoing = (await readRun(b)).diagnosisRun;
        if (ongoing.events.some(event => event.kind === 'tool' && event.status === 'completed')) break;
        assert.equal(ongoing.error, undefined, JSON.stringify(ongoing));
        assert.ok(attempt < 119, JSON.stringify(ongoing));
        await delay(100);
      }
      const inProgress = await readRun(a);
      assert.equal(inProgress.diagnosisRun.state, 'running');
      assert.deepEqual(inProgress.diagnosisRun, (await readRun(b)).diagnosisRun);
      assert.deepEqual(inProgress.iterations, []);
      assert.equal(inProgress.diagnosisRun.events[0].path, 'SKILL.md');
    } finally { releaseOptimization(); }
    let completed;
    for (let attempt = 0; attempt < 120; attempt++) {
      completed = await readRun(b);
      if (completed.diagnosisRun.state === 'succeeded') break;
      assert.equal(completed.diagnosisRun.error, undefined, JSON.stringify(completed.diagnosisRun));
      assert.ok(attempt < 119, JSON.stringify(completed.diagnosisRun));
      await delay(100);
    }
    assert.deepEqual(completed.diagnosisRun.events.map(event => event.kind), ['tool', 'files', 'verification', 'behavior']);
    assert.deepEqual(completed.diagnosisRun.events.map(event => event.sequence), [1, 2, 3, 4]);
    assert.deepEqual(completed.diagnosisRun.events.at(-1), { kind: 'behavior', sequence: 4, status: 'skipped', reason: 'no-source' });
    const completedCandidate = (await optimize(b, candidatePath + '?version=2')).records
      .find(record => record.id === completed.diagnosisRun.candidateId);
    assert.ok(completedCandidate);
    assert.equal(new Date(completedCandidate.createdAt).toISOString(), completedCandidate.createdAt);
    assert.match(completed.iterations[0].files['SKILL.md'], /Validate the order reference/);
    assert.equal((await readRun(a)).iterations.length, 1);
    assert.equal((await optimize(a, runAction, 'POST', executePlan, 202)).run.id, completed.diagnosisRun.id);
    const sync = { action: 'sync', sourceKind: 'user' };
    const savedDraft = await optimize(a, runAction, 'POST', sync, 200);
    assert.equal(savedDraft.record.id, completedCandidate.id);
    assert.equal(savedDraft.record.createdAt, completedCandidate.createdAt);
    assert.equal(savedDraft.record.sourceDiagnosisId, skillDiagnosis.id);
    assert.equal(savedDraft.record.status, 'pending_retest');
    assert.equal((await optimize(b, runAction, 'POST', sync, 200)).record.id, savedDraft.record.id);

    const { session: separate } = await optimize(a, workbenchPath, 'POST',
      { ...direct, selection: { ...direct.selection, constraints: 'Keep output stable.' } }, 201);
    const { plan: separatePlan } = await optimize(b, '/skill-opt/plan?sessionId=' + separate.optSessionId);
    const separateAction = workbenchPath + '/' + separate.id + '/optimization';
    const separateDetail = '/skill-opt/sessions/' + separate.optSessionId;
    const separateConfirm = { action: 'execute-diagnosis-plan', planId: separatePlan.id };
    let separateCandidateId;
    let releaseCancelled;
    heldOptimization = new Promise(resolve => { releaseCancelled = resolve; });
    t.after(releaseCancelled);
    try {
      const started = await optimize(a, separateAction, 'POST', separateConfirm, 202);
      for (let attempt = 0; attempt < 120; attempt++) {
        const ongoing = (await optimize(b, separateDetail)).session.diagnosisRun;
        if (ongoing.events.some(event => event.kind === 'tool')) break;
        assert.ok(attempt < 119 && !ongoing.error, JSON.stringify(ongoing));
        await delay(100);
      }
      const stopped = await optimize(b, separateAction, 'POST', { action: 'cancel-diagnosis-run', runId: started.run.id });
      assert.equal(stopped.run.state, 'cancelled');
      releaseCancelled();
      assert.deepEqual((await optimize(a, separateDetail)).session.iterations, []);
      heldOptimization = undefined;
      const retry = await optimize(a, separateAction, 'POST', separateConfirm, 202);
      assert.notEqual(retry.run.id, started.run.id);
      for (let attempt = 0; attempt < 120; attempt++) {
        const reread = (await optimize(b, separateDetail)).session;
        if (reread.diagnosisRun.state === 'succeeded') {
          assert.equal(reread.iterations.length, 1);
          assert.equal(reread.diagnosisRun.id, retry.run.id);
          separateCandidateId = reread.diagnosisRun.candidateId;
          assert.ok(separateCandidateId);
          break;
        }
        assert.ok(attempt < 119 && !reread.diagnosisRun.error, JSON.stringify(reread.diagnosisRun));
        await delay(100);
      }
    } finally { releaseCancelled(); heldOptimization = undefined; }
    const selectedCandidate = await optimize(a, '/candidates', 'POST', direct, 201, 'selected-diagnosis-proposal');
    assert.deepEqual(await optimize(b, '/candidates', 'POST', direct, 201, 'selected-diagnosis-proposal'), selectedCandidate);
    const selectedReport = (await optimize(b, candidatePath + '?version=2')).records.find(item => item.id === selectedCandidate.id);
    assert.equal(selectedReport?.sourceDiagnosisId, skillDiagnosis.id);
    const diagnosisRecords = candidatePath + '?version=2&diagnosisId=' + encodeURIComponent(skillDiagnosis.id);
    assert.deepEqual((await optimize(a, diagnosisRecords)).records.map(item => item.id).sort(), [selectedReport.id, savedDraft.record.id, separateCandidateId].sort());
    assert.deepEqual((await optimize(b, candidatePath + '?version=2&diagnosisId=missing-run')).records, []);
    assert.ok(!selectedReport.diff.some(file => file.path === 'references/evidence.md'));
    assert.deepEqual(selectedReport.verification.restoredPaths, ['references/evidence.md']);
    assert.deepEqual(selectedReport.verification.missingReferences, []);
    assert.ok((await optimize(a, candidatePath + '?version=' + applied[0].version.version)).records
      .every(item => item.id !== selectedCandidate.id));
    const prompt = JSON.stringify(providerRequests.at(-1).body.messages);
    assert.match(prompt, /Keep the order status format/);
    assert.match(prompt, /recorded Skill execution spans failed/);
    assert.doesNotMatch(prompt, /Snapshot contains/);

    const requestsBeforeRetest = providerRequests.length;
    const retestPath = '/candidates/' + selectedCandidate.id + '/retests';
    const retestKey = 'selected-diagnosis-opencode-retest';
    let releaseComparison;
    heldComparison = new Promise(resolve => { releaseComparison = resolve; });
    try {
      const accepted = await optimize(a, retestPath, 'POST', runtimeRetest, 202, retestKey);
      assert.deepEqual(await optimize(b, retestPath, 'POST', runtimeRetest, 202, retestKey), accepted);
      const visible = await Promise.all([a, b].map(async origin => {
        const { records } = await optimize(origin, candidatePath + '?version=2');
        return records.find(item => item.id === selectedCandidate.id);
      }));
      assert.deepEqual(visible.map(item => item?.status), ['retesting', 'retesting']);
      assert.ok(visible.every(item => item.retest === undefined));
    } finally {
      releaseComparison();
    }
    const retested = await waitForCandidateRetest(b, candidatePath + '?version=2', selectedCandidate.id);
    assert.equal(retested.status, 'retest_passed', JSON.stringify(retested.error));
    assert.equal(retested.sourceDiagnosisId, skillDiagnosis.id);
    assert.equal(retested.retest.sourceScore, 0);
    assert.equal(retested.retest.candidateScore, 100);
    assert.equal(retested.retest.passed, true);
    const executedPrompts = providerRequests.slice(requestsBeforeRetest)
      .map(request => JSON.stringify(request.body.messages))
      .filter(input => input.includes('Use the following fixed Skill snapshot'));
    assert.equal(executedPrompts.length, 2);
    assert.doesNotMatch(executedPrompts[0], /Candidate sends shipped results/);
    assert.match(executedPrompts[1], /Candidate sends shipped results/);
    assert.ok(executedPrompts.every(input => input.includes('Where is this order?')));
  }
  await call(a, '?name=' + name, { method: 'DELETE', expected: 204 });
  assert.deepEqual((await call(b)).items, []);
});
