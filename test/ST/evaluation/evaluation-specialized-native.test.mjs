import { strict as assert } from 'node:assert';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from 'pg';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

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
  for (let attempt = 0; attempt < 100; attempt++) {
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

test('native evaluation jobs, Skill workflows and experiment management across PostgreSQL and ClickHouse', { timeout: 360_000 }, async t => {
  const project = 'default';
  const token = randomUUID() + randomUUID();
  const stack = 'eval-specialized-st-' + randomUUID().slice(0, 12);
  const compose = (...args) => execFileSync('docker', ['compose', '-p', stack, '-f', 'deploy/compose/observation-acceptance.yaml',
    '--profile', 'postgresql', ...args], { cwd: root, env: { ...process.env, TEST_TRANSACTION_PORT: '', TEST_ANALYTICAL_PORT: '' },
    encoding: 'utf8', timeout: 90_000 });
  const dir = await mkdtemp(join(tmpdir(), 'agent-insight-specialized-st-'));
  let generationCalls = 0;
  let detectionCalls = 0;
  let missTracking = false;
  const diagnosisCalls = [];
  const description = 'Ship and track packages.';
  const staticCalls = [];
  let incompleteStaticReview = false;
  const model = createHttpServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const prompt = body.messages.at(-1).content;
      // Let the platform's OpenCode process run the normal artifact diagnosis tools against this local provider.
      if (body.stream && body.tools?.some(tool => tool.function.name.endsWith('submit_report'))) {
        const artifactId = 'trigger-description.txt';
        const [tool, args] = [
          ['read_context', {}],
          ['read_artifact', { artifactId }],
          ['submit_report', { summary: 'Tracking requests get missed', findings: [{
            title: 'Tracking requests get missed', analysis: 'Tracking numbers are not mentioned explicitly.',
            references: [{ artifactId, quote: description }], suggestions: ['Specify tracking numbers in the description.'],
          }], limitations: ['Only the recorded routing decision and Skill description are available.'] }],
        ][diagnosisCalls.length];
        const name = body.tools.find(entry => entry.function.name.endsWith(tool)).function.name;
        if (tool === 'submit_report') assert.ok(JSON.stringify(body.messages.at(-1)).includes(description));
        diagnosisCalls.push(tool);
        const id = 'diagnosis-' + diagnosisCalls.length;
        const delta = { role: 'assistant', tool_calls: [{ index: 0, id, type: 'function',
          function: { name, arguments: JSON.stringify(args) } }] };
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        for (const choice of [{ index: 0, delta, finish_reason: null }, { index: 0, delta: {}, finish_reason: 'tool_calls' }]) {
          res.write('data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', model: body.model, choices: [choice] }) + '\n\n');
        }
        return res.end('data: [DONE]\n\n');
      }
      assert.ok(!Object.hasOwn(body, 'max_tokens') && !Object.hasOwn(body, 'max_completion_tokens'));
      let reply;
      if (body.tools?.length) {
        detectionCalls++;
        const matches = prompt.startsWith('Ship') || (prompt.startsWith('Track') &&
          (!missTracking || body.tools[0].function.description.includes('tracking numbers')));
        reply = { finish_reason: matches ? 'tool_calls' : 'stop', message: matches
          ? { tool_calls: [{ type: 'function', function: { name: 'invoke_skill', arguments: '{}' } }] }
          : { content: 'No matching Skill.' } };
      } else {
        if (prompt.startsWith('Evaluate the static quality of this Skill.')) {
          const dimensions = /Dimensions: ([a-z, ]+)/.exec(prompt)?.[1].split(', ');
          assert.ok(dimensions?.length);
          staticCalls.push(dimensions);
          reply = { detailed_evaluation: incompleteStaticReview ? [] : dimensions.map(dimension => ({
            dimension, score: 5, justification: 'The Skill defines a focused workflow.', issues: [],
          })) };
        } else if (prompt.startsWith('Propose a revised Agent Skill')) {
          const final = prompt.includes('Last verification failures');
          const description = final ? 'Ship parcels and look up tracking numbers.' : 'Send parcels and confirm delivery.';
          reply = { summary: 'Clarify tracking', files: {
            'SKILL.md': ['---', 'name: parcel-routing', 'description: ' + description, '---', '# Parcel routing', 'Use the shipping receipt.'].join('\n'),
          } };
        } else if (prompt.startsWith('Design between')) {
          generationCalls++;
          reply = { items: [
            { query: 'Ship parcel A', shouldTrigger: true, rationale: 'Uses shipping.' },
            { query: 'Track parcel B', shouldTrigger: true, rationale: 'Tracks shipping.' },
            { query: 'Convert units', shouldTrigger: false, rationale: 'An unrelated task.' },
            { query: 'Play music', shouldTrigger: false, rationale: 'An unrelated task.' },
          ] };
        } else if (prompt.startsWith('Create evaluation cases')) {
          reply = { routing: [{ query: 'Track parcel R', routingIntent: 'Track a shipment', routingAnchors: ['track parcel'] }],
            outcome: { query: 'Check order one.', standardAnswer: 'Delivered',
              keyActions: [{ content: 'Find the shipping status', weight: 1 }],
              rootCauses: [{ content: 'The package has an existing receipt', weight: 1 }] } };
        } else if (prompt.startsWith('Evaluate the Agent output')) reply = { score: 76 };
        else throw new Error('Unexpected model request');
        reply = { finish_reason: 'stop', message: { content: JSON.stringify(reply) } };
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [reply] }));
    } catch {
      res.writeHead(500).end();
    }
  });
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + model.address().port;
  t.after(() => { model.closeAllConnections(); return new Promise(resolve => model.close(resolve)); });
  t.after(async () => { compose('down', '-v', '--timeout', '3'); await rm(dir, { force: true, recursive: true }); });
  compose('up', '-d', '--wait', '--wait-timeout', '70', 'postgresql', 'clickhouse');
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.includes('_MOCK'))),
    POSTGRESQL_URL: 'postgresql://omm@' + compose('port', 'postgresql', '5432').trim() + '/postgres',
    CLICKHOUSE_URL: 'http://' + compose('port', 'clickhouse', '8123').trim(),
    CLICKHOUSE_DATABASE: 'default', CLICKHOUSE_USER: '', CLICKHOUSE_PASSWORD: '',
    PROJECT_ID: project, PLATFORM_BOOTSTRAP_TOKEN: token, API_HOST: '127.0.0.1', PLATFORM_LOG_DIRECTORY: '', PLATFORM_ARTIFACT_DIRECTORY: dir,
    PLATFORM_SETTINGS_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  };
  execFileSync('node', ['--import', 'tsx', 'apps/server/src/bootstrap/migrate-observation.ts'], { cwd: root, env, timeout: 30_000 });
  const [first, second] = await Promise.all([start(t, env), start(t, env)]);
  const rootPath = '/v1/projects/' + project;
  async function request(instance, url, status = 200, { method = 'GET', body, key } = {}) {
    const isMultipart = body instanceof FormData;
    const response = await fetch(instance.origin + rootPath + url, {
      method, signal: AbortSignal.timeout(45_000),
      headers: { Authorization: 'Bearer ' + token, ...(key && { 'Idempotency-Key': key }),
        ...(body !== undefined && !isMultipart && { 'Content-Type': 'application/json' }) },
      ...(body !== undefined && { body: isMultipart ? body : JSON.stringify(body) }),
    });
    const value = response.status === 204 ? undefined : await response.json();
    assert.equal(response.status, status, url + '\n' + JSON.stringify(value) + '\n' + instance.log());
    return value;
  }
  const post = (body, key = randomUUID()) => ({ method: 'POST', body, key });
  async function until(work, done) {
    let value;
    // Native OpenCode and Harbor grading both run in worker processes.
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      value = await work();
      if (done(value)) return value;
      await delay(250);
    }
    assert.fail('Timed out: ' + JSON.stringify(value) + first.log() + second.log());
  }

  const evalPath = '/evaluation';
  const skillName = 'parcel-routing';
  const skillForm = new FormData();
  skillForm.append('paths', skillName + '/SKILL.md');
  skillForm.append('files', new Blob(['---\nname: parcel-routing\ndescription: ' + description + '\n---\n# Parcel routing\nFind the shipping receipt.']), 'SKILL.md');
  await request(first, '/optimization/skills/upload', 201, post(skillForm));

  const skill = evalPath + '/skills/' + skillName;
  const staticPath = skill + '/versions/1';
  await request(first, staticPath + '/evaluate', 200, post());
  const ruleOnly = await request(second, staticPath + '/evaluation-summary');
  assert.deepEqual(ruleOnly.latest.l2Scores, { maximum: 100, scores: { structure: 100, security: 100 } });
  assert.equal(staticCalls.length, 0);

  const configured = await request(first, '/platform/model-config', 200, post({ action: 'saveModel', config: {
    provider: 'custom', name: 'Local model fixture', protocol: 'openai-compatible', model: 'model-fixture',
    apiKey: 'fixture-only', baseUrl: origin + '/v1', testTimeoutMs: 10_000,
  } }));
  assert.ok(configured.activeConfigId);
  const reviewRequest = post(undefined, 'full-static-review');
  const staticEval = await request(first, staticPath + '/evaluate', 200, reviewRequest);
  const summary = await request(second, staticPath + '/evaluation-summary');
  assert.equal(summary.latest.evaluationId, staticEval.evaluationId);
  assert.deepEqual(summary.latest.l2Scores.scores, {
    purpose: 5, structure: 5, instruction: 5, consistency: 5, robustness: 5, security: 5,
  });
  assert.equal(summary.latest.l2Scores.maximum, 5);
  assert.equal(staticCalls.length, 9);
  incompleteStaticReview = true;
  const failed = await request(first, staticPath + '/evaluate', 200, post());
  const failedSummary = await request(second, staticPath + '/evaluation-summary');
  assert.equal(failedSummary.latest.evaluationId, failed.evaluationId);
  assert.equal(failedSummary.latest.status, 'failed');
  assert.deepEqual(failedSummary.latest.l2Scores.scores, {});
  const workbenchStatic = evalPath + '/skill-workbench/skills/' + skillName + '/versions/1/evaluations';
  assert.equal((await request(second, workbenchStatic)).evaluation.errorCode, 'WORKBENCH_STATIC_MODEL_INCOMPLETE');
  const callsAfterFailure = staticCalls.length;
  assert.deepEqual(await request(second, staticPath + '/evaluate', 200, reviewRequest), staticEval);
  assert.equal(staticCalls.length, callsAfterFailure);
  incompleteStaticReview = false;
  const recovered = await request(first, staticPath + '/evaluate', 200, post());
  assert.equal((await request(second, staticPath + '/evaluation-summary')).latest.evaluationId, recovered.evaluationId);
  const trigger = evalPath + '/skill-eval/trigger/' + skillName;
  const initial = { description: 'One example', items: [{ query: 'Ship parcel A', shouldTrigger: true }] };
  const save = post(initial, 'save-trigger-set');
  const authored = await request(first, trigger, 200, save);
  assert.deepEqual(await request(second, trigger, 200, save), authored);
  assert.equal((await request(second, trigger + '?versionId=' + authored.set.id)).set.items.length, 1);
  const uploaded = await request(second, trigger + '/upload', 201, post({ items: [{ query: 'Convert units', shouldTrigger: false }], note: 'Upload' }));
  assert.equal(uploaded.set.versionSource, 'user-upload');
  const command = post({ modelConfigId: configured.activeConfigId }, 'draft-trigger-set');
  const drafted = await request(second, trigger + '/draft', 202, command);
  assert.equal(drafted.set.items.length, 4);
  assert.deepEqual(await request(first, trigger + '/draft', 202, command), drafted);
  assert.equal(generationCalls, 1);
  const workbenchDataset = await request(first, evalPath + '/skill-workbench/skills/' + skillName + '/trigger-datasets', 201,
    post({ modelConfigId: configured.activeConfigId, datasetName: 'Logistics routing — trigger check' }));
  assert.equal(workbenchDataset.dataset.name, 'Logistics routing — trigger check');
  const persisted = await request(second, evalPath + '/datasets/' + workbenchDataset.dataset.id);
  assert.equal(persisted.name, workbenchDataset.dataset.name);
  assert.equal(persisted.cases.length, 4);
  assert.equal(persisted.cases[0].values.should_trigger, true);

  const startTrigger = post({ skillVersion: 1, triggerSetId: drafted.set.id, runsPerQuery: 2, triggerThreshold: 0.5,
    modelConfigId: configured.activeConfigId }, 'run-trigger');
  const triggered = await request(first, trigger + '/run', 202, startTrigger);
  const terminalTrigger = await until(() => request(second, trigger + '/runs?skillVersion=1'), status =>
    status.runs.find(run => run.id === triggered.run.id)?.status !== 'running');
  assert.equal(terminalTrigger.runs[0].status, 'done', JSON.stringify(terminalTrigger));
  assert.equal(terminalTrigger.runs[0].passRate, 1);
  assert.equal(detectionCalls, 8);
  const wb = evalPath + '/skill-workbench/skills/' + skillName + '/experiments';
  const catalog = await request(second, wb + '?version=1');
  assert.ok(catalog.datasets.some(row => row.id === workbenchDataset.dataset.id && row.eligiblePresets.includes('trigger')));
  const target = catalog.executionTargets.find(row => row.supportsTriggerRouting);
  assert.ok(target?.models.includes(configured.activeConfigId));
  const generatedAsset = workbenchDataset.dataset;
  const wbRun = await request(first, wb, 201, post({ preset: 'trigger', traceSource: 'generate', version: 1,
    executionTarget: target.key, model: configured.activeConfigId, executionConcurrency: 4,
    dataset: { id: generatedAsset.id, revision: generatedAsset.revision, digest: generatedAsset.digest },
    caseIds: persisted.cases.map(row => row.id) }));
  const wbPath = evalPath + '/experiments/' + wbRun.experiment.id;
  await request(second, wbPath + '/runs', 202, post());
  const wbResult = await until(() => request(first, wbPath + '/report'), row => row.job?.state === 'completed' || row.job?.state === 'failed');
  assert.equal(wbResult.job.state, 'completed', JSON.stringify(wbResult));
  assert.deepEqual(wbResult.results.map(row => row.score), [100, 100, 100, 100]);

  assert.equal(wbResult.experiment.skill.failedCases, 0);
  missTracking = true;
  const source = await request(first, wb, 201, post({ name: 'Tracking feedback', preset: 'trigger',
    traceSource: 'generate', version: 1, executionTarget: target.key, model: configured.activeConfigId, executionConcurrency: 4,
    dataset: { id: generatedAsset.id, revision: generatedAsset.revision, digest: generatedAsset.digest },
    caseIds: persisted.cases.map(row => row.id) }));
  const sourceId = source.experiment.id;
  const sourcePath = evalPath + '/experiments/' + sourceId;
  await request(second, sourcePath + '/runs', 202, post());
  const baseline = await until(() => request(first, sourcePath + '/report'), row => row.job?.state === 'completed');
  assert.equal(baseline.experiment.skill.failedCases, 1);
  const failedScores = baseline.results.filter(result => result.status === 'scored' && result.score < result.maximum);
  assert.equal(failedScores.length, 1);
  const { caseId } = failedScores[0];
  const diagnosisPath = '/diagnosis/experiments/' + sourceId + '/cases/' + encodeURIComponent(caseId) + '/diagnoses';
  const { candidates, runs } = await request(second, diagnosisPath);
  assert.deepEqual(runs, []);
  assert.equal(candidates.length, 1);
  const resultIds = [candidates[0].id];
  const preview = await request(first, diagnosisPath, 200, post({ resultIds, preview: true }));
  assert.equal(preview.snapshot.input, 'Track parcel B');
  assert.equal(preview.capability.available, true);
  assert.equal(preview.snapshot.trigger.description, description);
  assert.equal(preview.snapshot.actualOutput, 'skip');
  assert.equal(preview.snapshot.referenceOutput, 'trigger');
  assert.equal(preview.snapshot.traceId, undefined);
  const run = await request(second, diagnosisPath, 202, post({ resultIds, expectedInputHash: preview.inputHash, background: true }));
  const diagnosed = await until(async () => (await request(first, diagnosisPath)).runs.find(row => row.id === run.id),
    row => ['completed', 'failed'].includes(row?.state));
  assert.equal(diagnosed.state, 'completed', JSON.stringify({ diagnosed, diagnosisCalls }));
  assert.deepEqual(diagnosisCalls, ['read_context', 'read_artifact', 'submit_report']);
  const history = '/optimization/skill-workbench/skills/' + skillName + '/optimizations';
  const { points } = await request(second, history + '?version=1&diagnosisPoints=true');
  assert.equal(points.length, 1);
  assert.equal(points[0].diagnosisId, run.id);
  assert.equal(points[0].experimentId, sourceId);
  assert.equal(points[0].traceSource, 'generate');
  assert.deepEqual(points[0].caseIds, [caseId]);
  assert.deepEqual(points[0].traceIds, []);
  const original = await request(first, '/optimization/skills/' + skillName + '/versions/1');
  const propose = post({ skill: original.skill, sourcePoints: [{ diagnosisId: run.id, findingIndex: points[0].findingIndex }] });
  const proposals = '/optimization/candidates';
  const candidate = await request(second, proposals, 201, propose);
  assert.deepEqual(await request(first, proposals, 201, propose), candidate);
  const publish = history + '/' + candidate.id + '/publish';
  const confirm = post({ confirmed: true, verificationMode: 'external', activate: false });
  await request(first, publish, 409, confirm);
  const retests = proposals + '/' + candidate.id + '/retests';
  // A zero score meets this threshold, but an explicit trigger failure must still block the case.
  const settings = { mode: 'source_experiments', scoreThreshold: 0, maxRounds: 4, goal: 100, early: true, patience: 2, protect: true };
  await request(first, retests, 400, post({ plan: { ...settings, sources: [wbRun.experiment.id] } }));
  const recheck = post({ plan: { ...settings, sources: [sourceId] } });
  const proof = await request(first, retests, 202, recheck);
  assert.deepEqual(await request(second, retests, 202, recheck), proof);
  const readTask = async () => (await request(second, history + '?version=1')).records.find(row => row.id === candidate.id);
  const result = await until(readTask, row => ['retest_passed', 'retest_failed', 'abandoned'].includes(row?.status));
  assert.equal(result.status, 'retest_passed', JSON.stringify(result.workflow));
  assert.equal(result.workflow.settings.scoreThreshold, 0);
  assert.deepEqual(result.workflow.rounds.map(row => [row.initial, row.passed, row.protectedDrops]), [[3, 3, 0], [3, 4, 0]]);
  assert.deepEqual(result.workflow.rounds[0].experiments[0].failedCaseIds, [caseId]);
  assert.equal(result.workflow.bestRound, 2);
  assert.equal(result.workflow.rounds.length, 2);
  const rounds = await request(first, evalPath + '/experiments?taskId=' + candidate.id);
  assert.equal(rounds.total, 2);
  assert.deepEqual(rounds.items.map(item => item.optimization.round).sort(), [1, 2]);
  const grouped = await request(second, evalPath + '/experiments?group=task&kind=skill');
  assert.equal(grouped.items.filter(item => item.optimization?.taskId === candidate.id).length, 1);
  const published = await request(second, publish, 200, confirm);
  assert.equal(published.version.version, 2);
  assert.deepEqual(await request(first, publish, 200, confirm), published);
  const external = await request(first, '/optimization/skills/' + skillName + '/versions/2');
  assert.equal(external.activeVersion, 1);
  assert.match(external.content, /tracking numbers/);
  missTracking = false;

  assert.equal((await request(second, trigger + '/run/' + triggered.run.id + '/cancel', 200, post())).run.status, 'done');
  await request(first, trigger, 200, { method: 'DELETE' });
  assert.equal((await request(second, trigger)).set, null);
  assert.equal((await request(first, trigger + '/runs')).runs[0].id, triggered.run.id);

  const generateBenchmark = post({ version: 1, includeRouting: true, includeOutcome: true, routingCount: 1 });
  const generated = await request(first, skill + '/benchmark-generate', 200, generateBenchmark);
  assert.equal(generated.created.outcome.length, 1);
  assert.equal(generated.created.routing.length, 1);
  const duplicate = await request(second, skill + '/benchmark-generate', 200, generateBenchmark);
  assert.deepEqual(duplicate.inventory, generated.inventory);
  assert.equal(duplicate.skipped.outcomeAlreadyExists, true);
  assert.deepEqual(duplicate.skipped.routingDuplicates, ['Track parcel R']);

  const traceId = 'a7'.repeat(16);
  const span = 'a8'.repeat(8);
  const time = BigInt(Date.now() - 5) * 1_000_000n;
  const attributes = Object.entries({ input: 'Check order one.', output: 'Delivered', 'agent.name': 'parcel-agent',
    'skill.name': skillName, 'skill.version': '1' }).map(([key, value]) => ({ key, value: { stringValue: value } }));
  const otlp = { resourceSpans: [{ scopeSpans: [{ spans: [{ traceId, spanId: span, name: 'Parcel', startTimeUnixNano: String(time),
    endTimeUnixNano: String(time + 1_000_000n), attributes }] }] }] };
  const receipt = await request(first, '/observation/traces', 202, post(otlp));
  await until(() => request(second, '/observation/trace-batches/' + receipt.receiptId), status => status.state === 'indexed');
  const trace = await request(second, '/observation/traces/' + traceId);
  const snapshots = '/observation/traces/' + traceId + '/snapshots';
  const snapshot = await request(first, snapshots, 201, post({ revision: trace.revision }));
  const datasets = evalPath + '/datasets';
  const dataset = await request(first, datasets, 201, post({ name: 'Parcel checks', cases: [
    { id: 'primary', input: 'Check order one.', expectedOutput: 'Delivered' },
    { id: 'additional', input: 'Check order two.', expectedOutput: 'Pending' },
  ] }));
  const datasetRef = { id: dataset.id, revision: dataset.revision, digest: dataset.digest };
  const evaluators = [{ key: 'preset-text-exact-match', version: '1.0.0' }];
  const jobs = evalPath + '/jobs';
  const direct = post({ mode: 'score_only', dataset: datasetRef, evaluators,
    evidence: [{ caseId: 'primary', evidence: { artifact: { id: snapshot.artifact.id, revision: snapshot.artifact.revision, digest: snapshot.artifact.digest } } }] }, 'independent-native-score');
  const [a, b] = await Promise.all([request(first, jobs, 202, direct), request(second, jobs, 202, direct)]);
  assert.deepEqual(a, b);
  const jobPath = jobs + '/' + a.id;
  const scored = await until(() => request(second, jobPath), state => !['queued', 'running'].includes(state.state));
  assert.equal(scored.state, 'succeeded');
  assert.equal(scored.traceId, traceId);
  assert.equal((await request(first, jobPath + '/results')).items[0].score, 100);
  assert.equal((await request(second, jobPath + '/cancellation', 200, { method: 'PUT' })).state, 'already_terminal');
  const rejudge = await request(second, jobs, 202, post({ mode: 'trace_rejudge', trace: { traceId, revision: trace.revision } }));
  const rejudged = await until(() => request(first, jobs + '/' + rejudge.id), state => !['queued', 'running'].includes(state.state));
  assert.equal(rejudged.state, 'succeeded', JSON.stringify(rejudged));
  assert.equal((await request(second, jobs + '/' + rejudge.id + '/results')).items[0].score, 76);
  assert.equal((await request(first, jobs + '?state=all&traceId=' + traceId)).items.length, 2);

  const grayscale = '/diagnosis/grayscale-tasks';
  const task = await request(first, grayscale, 201, post({ taskName: 'Recorded parcel result', skillName, versionA: null, versionB: 1,
    evaluators, autoEval: true, source: { kind: 'trace', traces: [{ traceId, revision: trace.revision }] } }, 'recorded-grayscale'));
  assert.ok((await request(second, '/diagnosis/debug-tasks?kind=grayscale')).items.some(row => row.id === task.id));
  const taskPath = grayscale + '/' + task.id;
  assert.equal((await request(second, taskPath)).caseStatesJson[traceId].b.output, 'Delivered');
  await request(first, taskPath, 200, { method: 'PATCH', body: { taskName: 'Reviewed parcel result' } });
  const evaluation = post({ action: 'evaluate', caseIds: [traceId] }, 'grayscale-evaluate');
  const [evalA, evalB] = await Promise.all([request(first, taskPath, 202, evaluation), request(second, taskPath, 202, evaluation)]);
  assert.deepEqual(evalA, evalB);
  const finalized = await until(() => request(second, taskPath), row => row.activeRun === null);
  assert.equal(finalized.taskName, 'Reviewed parcel result');
  assert.equal(finalized.caseStatesJson[traceId].b.score, 100, JSON.stringify(finalized));

  const experiments = evalPath + '/experiments';
  const draft = post({ name: 'Selected parcel checks', plan: { dataset: datasetRef, evaluators, mode: 'score_only',
    evidence: [{ caseId: 'primary', traceId, revision: trace.revision, spanId: span }] } });
  const experiment = await request(first, experiments, 201, draft);
  const exp = experiments + '/' + experiment.id;
  const secondTraceId = 'b7'.repeat(16);
  const secondSpan = 'b8'.repeat(8);
  const secondTracePayload = structuredClone(otlp);
  Object.assign(secondTracePayload.resourceSpans[0].scopeSpans[0].spans[0],
    { traceId: secondTraceId, spanId: secondSpan, startTimeUnixNano: String(BigInt(Date.now() + 10) * 1_000_000n),
      endTimeUnixNano: String(BigInt(Date.now() + 100) * 1_000_000n) });
  secondTracePayload.resourceSpans[0].scopeSpans[0].spans[0].attributes[0].value.stringValue = 'Check order two.';
  secondTracePayload.resourceSpans[0].scopeSpans[0].spans[0].attributes[1].value.stringValue = 'Pending';
  const secondReceipt = await request(first, '/observation/traces', 202, post(secondTracePayload));
  await until(() => request(second, '/observation/trace-batches/' + secondReceipt.receiptId), status => status.state === 'indexed');
  const secondTrace = await request(second, '/observation/traces/' + secondTraceId);
  const append = post({ cases: [{ caseId: 'additional', traceId: secondTraceId, revision: secondTrace.revision, spanId: secondSpan }] },
    'append-selected-case');
  assert.equal((await request(second, exp + '/cases', 201, append)).added, 1);
  assert.equal((await request(first, exp + '/cases', 201, append)).added, 1);
  assert.equal((await request(first, exp + '/rescan', 200, post())).added, 0);
  await request(first, exp + '/runs', 202, post());
  const ran = await until(() => request(second, exp + '/report'), row => !['queued', 'running'].includes(row.job?.state));
  assert.equal(ran.results.length, 2);
  const removed = await request(second, exp + '/cases/additional', 200, { method: 'DELETE' });
  assert.deepEqual(removed, { deleted: true, experimentDeleted: false });
  assert.equal((await request(first, exp)).cases.length, 1);
  assert.equal((await request(first, exp + '/report')).results.length, 1);
  assert.deepEqual(await request(first, exp, 200, { method: 'DELETE' }), { deleted: true, cancellationPending: false });
  await request(second, exp, 404);

  const waiting = await request(first, experiments, 201, post(draft.body));
  const pg = new Client({ connectionString: env.POSTGRESQL_URL });
  await pg.connect();
  try {
    await pg.query(`UPDATE evaluation_experiments SET state='running', queued_at=clock_timestamp(), job_id=$3,
      lease_token=$4,lease_until=clock_timestamp()+interval '5 second' WHERE project_id=$1 AND experiment_id=$2`,
      [project, waiting.id, randomUUID(), randomUUID()]);
    assert.deepEqual(await request(second, experiments + '/' + waiting.id, 200, { method: 'DELETE' }),
      { deleted: true, cancellationPending: true });
    assert.ok((await request(first, experiments + '/cancellations')).items.some(item => item.experimentId === waiting.id));
    await request(first, experiments + '/' + waiting.id + '/report', 404);
  } finally {
    await pg.end();
  }
});
