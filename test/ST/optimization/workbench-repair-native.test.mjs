import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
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

test('native workbench repairs a blocked Skill with a configured model and retests the immutable candidate', { timeout: 150_000 }, async t => {
  const db = 'workbench-repair-' + randomUUID().slice(0, 12);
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
  const edit = (oldText, newText, path = 'SKILL.md') => ({ path, operation: 'replace', oldText, newText });
  const fixedDraft = { summary: 'Add missing description', edits: [
    edit('name: order-helper', 'name: order-helper\ndescription: Summarize known order status and say when records are unavailable.'),
    edit('Use this Skill to report status.', 'Use this Skill to report status. If a record is missing, report that status is unavailable.'),
  ] };
  let modelDraft = fixedDraft;
  let truncateNext = false;
  const requests = [];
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
    let content = modelDraft;
    if (dimensions) {
      staticRequests.push(body);
      const isFixed = JSON.parse(prompt.split('\n').at(-1)).skill === fixed;
      content = { detailed_evaluation: dimensions.map(dimension => ({
        dimension, score: dimension === 'purpose' && !isFixed ? 2 : 5, justification: 'Review the order status trigger.',
        issues: dimension === 'purpose' && !isFixed ? [{ path: 'SKILL.md', severity: 'high',
          summary: 'Missing concrete triggering criteria', evidence: 'The description does not specify the required order input.',
          suggestedFix: 'Specify what the reader needs to identify an order.' }] : [],
      })) };
    } else {
      requests.push({ url: req.url, authorization: req.headers.authorization, body });
      const { findings } = JSON.parse(prompt.split('\n').at(-1));
      content = { ...modelDraft, edits: modelDraft.edits.map(change => ({ ...change, issueIds: findings.map(item => item.id) })) };
      if (prompt.includes('Previous output truncated') && modelDraft === fixedDraft) {
        content.edits = [content.edits[findings[0].source === 'model' ? 1 : 0]];
      }
      if (truncateNext) {
        truncateNext = false;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: 'discard me' } }],
          usage: { completion_tokens: 4096, completion_tokens_details: { reasoning_tokens: 4000 } } }));
        return;
      }
    }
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
    PLATFORM_ARTIFACT_DIRECTORY: await mkdtemp(join(tmpdir(), 'native-workbench-st-')),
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
  const asset = await api(a, catalog + '/upload', 201, { method: 'POST', payload: form, key: 'workbench-repair-baseline' });
  assert.equal(asset.version, 1);
  const sessionPath = base + '/optimization/skill-workbench/sessions';
  const { session } = await api(a, sessionPath, 201, { method: 'POST', payload: { title: 'Native repair acceptance' } });
  const workspace = sessionPath + '/' + session.id;
  const linked = await api(b, workspace + '/context', 200, { method: 'PUT', payload: { skillName: name, version: 1 } });
  assert.deepEqual(linked.session.files, inputFiles);
  const generation = { method: 'POST', payload: {} };
  const opened = await Promise.all([api(a, workspace + '/generation', 200, generation), api(b, workspace + '/generation', 200, generation)]);
  assert.equal(opened[0].generatorSessionId, opened[1].generatorSessionId);

  const settings = await api(a, base + '/platform/model-config', 200, { method: 'POST', payload: { action: 'saveModel', config: {
    provider: 'custom', name: 'Fixture repair model', protocol: 'openai-compatible', model: 'repair-fixture',
    apiKey: 'fixture-repair-key', baseUrl: providerOrigin + '/v1', testTimeoutMs: 10_000,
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

  const repair = { method: 'POST', key: 'repair-frozen-base', payload: {
    action: 'repair-static-quality', staticEvaluationId: storedGate.evaluation.id,
  } };
  const [accepted, duplicate] = await Promise.all([api(a, workspace + '/optimization', 202, repair), api(b, workspace + '/optimization', 202, repair)]);
  assert.equal(accepted.optSessionId, duplicate.optSessionId);
  assert.ok(accepted.task.id);
  assert.equal(accepted.task.targetRef, storedGate.evaluation.id);
  const allCandidates = base + '/optimization/skill-workbench/skills/' + name + '/optimizations';
  const list = allCandidates + '?' + new URLSearchParams({ version: '1', sessionId: session.id });
  let candidate;
  for (let attempt = 0; attempt < 80; attempt++) {
    candidate = (await api(b, list)).records[0];
    if (candidate?.status === 'pending_retest' || candidate?.status === 'optimization_failed') break;
    await delay(100);
  }
  assert.equal(candidate?.status, 'pending_retest',
    JSON.stringify(candidate) + ' · Model requests ' + requests.length + '\n' + a.log() + '\n' + b.log());
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/v1/chat/completions');
  assert.equal(requests[0].authorization, 'Bearer fixture-repair-key');
  assert.equal(requests[0].body.model, 'repair-fixture');
  assert.ok(usesProviderLimit(requests[0].body));
  assert.match(JSON.stringify(requests[0].body.messages), /description/);
  assert.match(JSON.stringify(requests[0].body.messages), /Use this Skill to report status/);
  assert.ok(candidate.diff.some(file => file.path === 'SKILL.md' && file.after === fixed));
  const draftZip = await api(a, allCandidates + '?version=1&downloadCandidate=' + candidate.id);
  assert.ok(draftZip.includes(Buffer.from(fixed)));
  await api(b, allCandidates + '?version=2&downloadCandidate=' + candidate.id, 404);
  assert.equal((await api(b, workspace)).session.optSessionId, accepted.optSessionId);
  assert.equal((await api(b, workspace + '/optimization')).optimization.id, accepted.optSessionId);
  const repaired = (await api(b, base + '/optimization/skill-opt/sessions/' + accepted.optSessionId)).session;
  assert.equal(repaired.iterations.at(-1).files['references/orders.md'], inputFiles['references/orders.md']);
  assert.ok(!repaired.iterations.at(-1).resolvedIssueIds.includes(modelFinding.id));
  const candidatePath = allCandidates + '/' + candidate.id;
  const retested = await api(b, candidatePath + '/retest', 200, { method: 'POST', payload: {} });
  assert.equal(retested.passed, true);
  assert.ok(retested.sourceScore < retested.candidateScore);
  assert.equal(retested.candidateScore, 100);
  assert.equal(staticRequests.length, 18);
  assert.ok(staticRequests.every(body => !Object.hasOwn(body, 'max_tokens')));
  assert.equal((await api(a, list)).records[0].status, 'retest_passed');
  const publish = { method: 'POST', payload: { confirmed: true, verificationMode: 'external', activate: false } };
  const [saved, same] = await Promise.all([api(a, candidatePath + '/publish', 200, publish), api(b, candidatePath + '/publish', 200, publish)]);
  assert.deepEqual(saved, same);
  assert.equal(saved.version.version ?? saved.version, 2);
  const catalogState = await api(a, catalog + '/by-name?name=' + name);
  assert.equal(catalogState.activeVersion, 1);
  assert.deepEqual(catalogState.versions.map(item => item.version), [2,1]);
  assert.equal(catalogState.versions[0].externalVerification.status, 'pending');
  assert.equal((await api(b, catalog + '/' + name + '/versions/2')).content, fixed);
  assert.equal((await api(a, catalog + '/' + name + '/activate', 409,
    { method: 'POST', payload: { version: 2 } })).code, 'OPTIMIZATION_VERIFICATION_REQUIRED');
  assert.equal((await api(b, list.replace(`${base}/`, '/v1/projects/foreign/'), 403)).code, 'PROJECT_FORBIDDEN');
  assert.equal((await api(a, list, 401, { anonymous: true })).code, 'AUTH_REQUIRED');

  modelDraft = { summary: 'Clarify how to report status',
    edits: [edit('Use this Skill to report status.', 'Report only the recorded status, without guessing.')] };
  const reevaluated = await api(b, staticPath, 200, { method: 'POST', key: 'evaluate-new-repair-source',
    payload: { formalAsset: true, force: true } });
  assert.notEqual(reevaluated.overview.evaluation.id, storedGate.evaluation.id);
  const another = await api(a, workspace + '/optimization', 202, { method: 'POST', key: 'repair-still-missing-description', payload: {
    action: 'repair-static-quality', staticEvaluationId: reevaluated.overview.evaluation.id,
  } });
  let incomplete;
  for (let attempt = 0; attempt < 80; attempt++) {
    incomplete = (await api(b, list)).records.find(item => item.id === another.optSessionId);
    if (incomplete?.status === 'pending_retest' || incomplete?.status === 'optimization_failed') break;
    await delay(100);
  }
  assert.equal(incomplete?.status, 'pending_retest', JSON.stringify(incomplete));
  const incompletePath = allCandidates + '/' + incomplete.id;
  const failed = await api(a, incompletePath + '/retest', 200, { method: 'POST', payload: {} });
  assert.equal(failed.passed, false);
  assert.equal(failed.rulesRegressed, false);
  assert.ok(failed.blockingIssues.some(item => item.summary.includes('Missing concrete triggering criteria')));
  assert.deepEqual((await api(b, list)).records.find(item => item.id === incomplete.id).retest, failed);
  assert.equal(failed.sourceScore, failed.candidateScore);
  assert.equal((await api(b, list)).records.find(item => item.id === incomplete.id).status, 'retest_failed');
  assert.equal((await api(a, incompletePath + '/publish', 409, publish)).code, 'WORKBENCH_QUALITY_CONFLICT');
  assert.equal(requests.length, 2);
  assert.deepEqual((await api(b, catalog + '/by-name?name=' + name)).versions.map(item => item.version), [2, 1]);

  modelDraft = { summary: 'Attempt to edit a file outside the reported findings',
    edits: [edit('Use verified order records', 'Unrelated edit.', 'references/orders.md')] };
  const invalidSource = await api(a, staticPath, 200, { method: 'POST', key: 'evaluate-invalid-patch-source',
    payload: { formalAsset: true, force: true } });
  const invalidRepair = await api(b, workspace + '/optimization', 202, { method: 'POST', key: 'repair-invalid-patch', payload: {
    action: 'repair-static-quality', staticEvaluationId: invalidSource.overview.evaluation.id,
  } });
  let invalidCandidate;
  for (let attempt = 0; attempt < 80; attempt++) {
    invalidCandidate = (await api(a, list)).records.find(item => item.id === invalidRepair.optSessionId);
    if (invalidCandidate?.status === 'optimization_failed') break;
    await delay(100);
  }
  assert.equal(invalidCandidate?.status, 'optimization_failed');
  assert.equal(invalidCandidate.error.code, 'WORKBENCH_REPAIR_INVALID_MODEL_DRAFT');
  assert.ok(invalidCandidate.error.error_id);
  assert.ok(invalidCandidate.error.request_id);
  assert.ok((await api(a, workspace)).session.tasks.some(task =>
    task.targetRef === invalidSource.overview.evaluation.id && task.errorId === invalidCandidate.error.error_id));

  const failedRequest = { method: 'POST', key: 'repair-invalid-patch', payload: {
    action: 'repair-static-quality', staticEvaluationId: invalidSource.overview.evaluation.id,
  } };
  const replay = await api(b, workspace + '/optimization', 202, failedRequest);
  assert.equal(replay.reused, true);
  assert.equal(replay.task.errorId, invalidCandidate.error.error_id);
  modelDraft = fixedDraft;
  truncateNext = true;
  const retries = await Promise.all([a, b].map(instance =>
    api(instance, workspace + '/optimization', 202, { ...failedRequest, key: 'retry-invalid-patch' })));
  assert.equal(retries.filter(result => !result.reused).length, 1);
  assert.ok(retries.every(result => result.optSessionId === invalidRepair.optSessionId && !result.task.errorId));
  let retried;
  for (let attempt = 0; attempt < 80; attempt++) {
    retried = (await api(a, list)).records.find(item => item.id === invalidRepair.optSessionId);
    if (retried?.status !== 'optimizing') break;
    await delay(100);
  }
  assert.equal(retried.status, 'pending_retest');
  assert.equal(retried.error, undefined);
  assert.equal(requests.length, 6);
  const progress = (await api(a, workspace)).session.tasks.find(item => item.resultId === retried.id).repairProgress;
  assert.equal(progress.attempt, 3);
  assert.equal(progress.batches, 2);
  assert.equal(progress.calls[0].outputTokens, 4096);
  assert.equal(progress.calls[0].reasoningTokens, 4000);
  assert.equal(progress.calls[0].result, 'truncated');
  assert.equal(progress.calls[1].outputTokens, undefined);
  const contract = JSON.parse(await readFile(join(root, 'apps/server/rest-interfaces/optimization/skill-workbench.openapi.json'), 'utf8'));
  const callSchema = contract.components.schemas.WorkbenchTask.properties.repairProgress.properties.calls.items;
  assert.ok(!callSchema.required.includes('maxOutputTokens'));
  assert.ok(progress.calls.every(item => !Object.hasOwn(item, 'maxOutputTokens')));
  assert.deepEqual((await api(a, workspace)).session.files, inputFiles);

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

  const opt = await api(a, base + '/optimization/skill-opt/sessions', 201,
    { method: 'POST', payload: { skillName: name, baseVersion: 1 } });
  await chat('skill-opt', { threadId: opt.session.id, skillName: name, baseVersion: 1, userFeedback: 'Restore the description' });
  assert.equal(requests.at(-1).body.model, 'repair-fixture');
  assert.ok(requests.every(request => usesProviderLimit(request.body)));
  assert.equal(requests.length, 7);
  const usage = (a.log() + '\n' + b.log()).split('\n')
    .filter(line => line.startsWith('{"time":') && line.includes('Model invocation')).map(line => JSON.parse(line));
  assert.ok(usage.some(item => item.module === 'skill-optimization' && !Object.hasOwn(item.details, 'maxOutputTokens') &&
    item.details.finishReason === 'stop' && item.details.model === 'repair-fixture'));
  assert.doesNotMatch(JSON.stringify(usage), /fixture-repair-key|Restore the description|Use this Skill to report status/);
});
