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

test('native Diagnosis runs against indexed Trace evidence and owns persisted jobs across replicas', { timeout: 150_000 }, async t => {
  const project = 'default';
  const token = randomUUID() + randomUUID();
  const composeEnv = { ...process.env, OBS_TEST_TRANSACTION_PORT: '', OBS_TEST_ANALYTICAL_PORT: '' };
  const composeProject = 'agent-insight-debug-st-' + randomBytes(4).toString('hex');
  const compose = (...args) => execFileSync('docker', ['compose', '-p', composeProject, '-f', 'deploy/compose/observation-acceptance.yaml',
    '--profile', 'postgresql', ...args], { cwd: root, env: composeEnv, encoding: 'utf8', timeout: 90_000 });
  t.after(() => compose('down', '-v', '--timeout', '3'));
  compose('up', '-d', '--wait', '--wait-timeout', '75', 'postgresql', 'clickhouse');

  const traceId = 'be'.repeat(16);
  const spanId = 'be'.repeat(8);
  const toolSpanId = 'ce'.repeat(8);
  const delegationTraceId = 'da'.repeat(16);
  const [delegationRoot, delegatingTool, childAgent, childTool, parallelParentTool, nestedTask, nestedAgent, nestedTool] =
    Array.from({ length: 8 }, (_, index) => String(index + 1).repeat(16));
  let requests = 0;
  let mode = 'normal';
  let delegationPrompt;
  let finishModelReview;
  let finishCatalogFlow;
  const provider = createHttpServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const prompt = JSON.stringify(body.messages);
    ++requests;
    if (mode === 'checkpoint' && prompt.includes('Diagnosis evidence review')) {
      await new Promise(resolve => { finishModelReview = resolve; });
    }
    if (mode === 'hold' && prompt.includes('Diagnosis evidence review')) await delay(1800);
    if (response.destroyed) return;
    let value;
    if (prompt.includes('Diagnosis evidence review')) value = JSON.stringify({
      findings: [{ spanId: mode === 'invalid' ? 'ef'.repeat(8) : toolSpanId, severity: 'medium',
        summary: 'The build read timed out', guidance: 'Check the build report service' }],
    });
    else if (prompt.includes('Compare the exact Skill')) value = JSON.stringify({
      summary: 'The build report was requested but the tool did not return its contents.',
      steps: [{ actionContent: 'Read build report', coverage: 'partial', spanId: toolSpanId,
        guidance: 'Check the recorded tool result before proceeding.' }],
      suggestions: [{ category: 'Failure handling', severity: 'medium', summary: 'Recover from a build service timeout',
        improvementSuggestion: 'Retry the request before continuing.', steps: [1] }],
    });
    else if (mode.startsWith('catalog-') && prompt.includes('Extract the expected Skill workflow')) {
      const requested = mode;
      assert.match(prompt, /Build report catalog instructions/);
      if (requested === 'catalog-slow') await new Promise(resolve => { finishCatalogFlow = resolve; });
      const steps = [
        { id: 'inspect', name: 'Inspect the build report', description: 'Determine whether the report is available.', type: 'decision' },
        { id: 'continue', name: 'Continue the build review', description: 'Handle the report.', type: 'action' },
        { id: 'notify', name: 'Notify the owner', description: 'Provide retry instructions.', type: 'output' },
      ];
      value = JSON.stringify({
        summary: requested,
        steps,
        branches: [{ condition: 'Report available', trueStepId: 'continue', falseStepId: requested === 'catalog-invalid' ? 'unknown' : 'notify' }],
        loopGroups: [{ id: 'retry', loopCondition: 'Retry the lookup', bodyStepIds: ['inspect'], expectedMinCount: 1, expectedMaxCount: 3 }],
      });
    } else if (prompt.includes('Extract the expected Skill workflow')) {
      assert.match(prompt, mode === 'delegated-child' ? /Collect detailed logs outside the parent workflow/ : /Build report catalog instructions/);
      value = JSON.stringify({ steps: [
        { id: 'fetch', name: 'Fetch the artifact status', description: 'Read the build report', type: 'action' },
        { id: 'escalate', name: 'Notify the incident owner', description: 'Send retry instructions when the report is unavailable', type: 'output' },
        { id: 'attach', name: 'Attach more logs if available', description: 'Optional', type: 'action', isOptional: true },
      ] });
    } else if (mode === 'delegation' && prompt.includes('Align recorded execution evidence')) {
      delegationPrompt = prompt;
      value = JSON.stringify({ matches: [
        { evaluationStepId: 'main-0', matchStatus: 'non_business', matchReason: 'Task input' },
        { evaluationStepId: 'delegate-2-8', matchStatus: 'matched', expectedStepId: 'fetch', matchReason: 'The parent delegated collection.' },
        { evaluationStepId: 'main-4', matchStatus: 'partial', expectedStepId: 'escalate', matchReason: 'The owner was identified only.' },
      ] });
    } else if (mode === 'delegated-child' && prompt.includes('Align recorded execution evidence')) {
      value = JSON.stringify({ matches: [
        { evaluationStepId: 'main-0', matchStatus: 'non_business', matchReason: 'Child request' },
        { evaluationStepId: 'main-1', matchStatus: 'matched', expectedStepId: 'fetch', matchReason: 'The child collected the logs.' },
        { evaluationStepId: 'delegate-3-5', matchStatus: 'matched', expectedStepId: 'escalate', matchReason: 'A further delegation was recorded.' },
      ] });
    } else if (prompt.includes('Align recorded execution evidence')) {
      assert.ok(prompt.includes(toolSpanId));
      assert.match(prompt, /build service timeout/);
      value = JSON.stringify({
        matches: [
          { evaluationStepId: 'main-0', matchStatus: 'non_business', matchReason: 'Task input' },
          { evaluationStepId: mode === 'bad-alignment' ? 'made-up-execution-step' : 'main-1',
            matchStatus: 'partial', expectedStepId: 'fetch', matchReason: 'The report was requested but timed out.' },
        ],
        skippedExpectedSteps: [{ expectedStepId: 'escalate' }, { expectedStepId: 'attach' }],
        summary: { overallScore: 1, orderViolations: 0 },
        problemSteps: [{ evaluationStepId: 'main-1', problem: 'The external service timed out.', suggestion: 'Check the service.' }],
      });
    } else if (mode === 'delegation' && prompt.includes('Classify the verified alignment deviations')) {
      value = JSON.stringify({ items: [{ candidateId: 'c1', is_skill_attributable: true,
        attribution_reason: 'The parent did not complete the notification.', improvement_suggestion: 'Describe the notification step.' }] });
    } else if (prompt.includes('Classify the verified alignment deviations')) {
      assert.match(prompt, /External service timed out/i);
      value = JSON.stringify({ items: [
        { candidateId: 'c1', is_skill_attributable: false, attribution_reason: 'External service failure.' },
        { candidateId: mode === 'bad-attribution' ? 'made-up-deviation' : 'c2', is_skill_attributable: true,
          attribution_reason: 'Recovery needs an explicit fallback.',
          improvement_suggestion: 'Add the owner notification to the timeout branch.', severity: 'medium', category: 'Recovery' },
      ] });
    } else if (prompt.includes('Review the pinned Skill')) value = JSON.stringify({ problem: 'The Skill omits failure handling', suggestion: 'Add an error example' });
    else value = prompt.includes('Build report catalog instructions') ? 'Candidate runtime output' : 'Baseline runtime output';
    if (body.stream) {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const [delta, finish_reason] of [[{ role: 'assistant', content: value }, null], [{}, 'stop']]) {
        response.write('data: ' + JSON.stringify({ id: 'trace-diagnosis-test', object: 'chat.completion.chunk', model: body.model,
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
    PROJECT_ID: project, OBS_TOKEN: token, OBS_HOST: '127.0.0.1', OBS_LOG_DIRECTORY: '', OBS_ARTIFACT_DIRECTORY: artifactDirectory,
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
  const skillContent = '---\nname: release-review\ndescription: Exercise build evidence\n---\n\n## Read build report\n\nBuild report catalog instructions. Notify the incident owner with retry instructions when the report is unavailable. Attach more logs if available.';
  const form = new FormData();
  form.append('files', new File([skillContent], 'SKILL.md'));
  form.append('paths', skill + '/SKILL.md');
  const savedSkill = await call(first, base + '/optimization/skills/upload', 201, { method: 'POST', body: form, key: 'release-skill' });
  assert.equal(savedSkill.version, 1);
  const childSkill = 'collect-release-logs';
  const childForm = new FormData();
  childForm.append('files', new File(['---\nname: collect-release-logs\ndescription: Collect detailed logs outside the parent workflow\n---\n\n## Read archived release logs'],
    'SKILL.md'));
  childForm.append('paths', childSkill + '/SKILL.md');
  assert.equal((await call(first, base + '/optimization/skills/upload', 201, { method: 'POST', body: childForm, key: 'child-release-skill' })).version, 1);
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
  const path = execution + '/trace-diagnosis';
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
  assert.equal((await queue(first, 'native-rules', true, 409)).code, 'TRACE_DIAGNOSIS_IDEMPOTENCY_CONFLICT');
  assert.equal((await call(first, path, 401, { auth: false })).code, 'AUTH_REQUIRED');
  assert.equal((await call(second, path.replace('/' + project + '/', '/foreign/'), 403)).code, 'PROJECT_FORBIDDEN');

  const imported = await call(second, diagnosis + '/runs/from-trace', 201, { method: 'POST',
    body: { executionId: traceId, generatedAt: report.report.generatedAt } });
  const run = await call(first, diagnosis + '/runs/' + imported.runId);
  assert.equal(run.evidence[0].traceId, traceId);
  assert.equal(run.analyzer.key, 'indexed-trace-diagnosis');
  assert.match(run.report.digest, /^sha256:[a-f0-9]{64}$/);
  assert.deepEqual(run.debugReport, report.report);
  assert.deepEqual(run.debugProgress, report.progress);
  assert.equal((await call(first, diagnosis + '/runs/' + imported.runId, 401, { auth: false })).code, 'AUTH_REQUIRED');
  assert.deepEqual(await call(first, diagnosis + '/runs/from-trace', 201, { method: 'POST',
    body: { executionId: traceId, generatedAt: report.report.generatedAt } }), imported);
  const compare = await call(first, execution + '/analyze-match', 200, { method: 'POST', body: { mode: 'compare' } });
  assert.equal(compare.match.steps[0].matchedSpan, toolSpanId);
  assert.equal((await call(second, execution + '/analyze-match')).hasUpdate, false);
  assert.equal((await call(second, execution + '/analyze-match', 200, { method: 'POST', body: { mode: 'dynamic' } })).interactionCount, 2);

  await call(first, base + '/platform/model-config', 200, { method: 'POST', body: {
    action: 'saveModel', config: { name: 'Diagnosis local protocol', provider: 'custom',
      model: 'trace-diagnosis-fixture', protocol: 'openai-compatible', baseUrl: providerOrigin + '/v1', testTimeoutMs: 10000 },
  } });
  const savedFlowPath = base + '/optimization/skills/' + skill + '/versions/1/parse-flow';
  assert.equal((await call(first, savedFlowPath)).parsed, false);
  mode = 'catalog-first';
  const firstFlow = await call(first, savedFlowPath, 200, { method: 'POST', body: {} });
  assert.equal(firstFlow.flow.summary, 'catalog-first');
  assert.equal(firstFlow.flow.steps[0].controlFlowType, 'loop');
  assert.match(firstFlow.mermaidCode, /S1 -->\|否\| S3/);
  assert.deepEqual(await call(second, savedFlowPath), firstFlow);

  mode = 'catalog-slow';
  const slowFlow = call(first, savedFlowPath, 200, { method: 'POST', body: {} });
  void slowFlow.catch(() => {});
  let newerFlow;
  try {
    await until(() => finishCatalogFlow);
    assert.deepEqual(await call(second, savedFlowPath), firstFlow);
    mode = 'catalog-fast';
    newerFlow = await call(second, savedFlowPath, 200, { method: 'POST', body: {} });
    assert.equal(newerFlow.flow.summary, 'catalog-fast');
  } finally {
    finishCatalogFlow?.();
  }
  assert.deepEqual(await slowFlow, newerFlow);
  assert.deepEqual(await call(first, savedFlowPath), newerFlow);
  mode = 'catalog-invalid';
  try {
    assert.equal((await call(second, savedFlowPath, 502, { method: 'POST', body: {} })).code, 'OPTIMIZATION_FLOW_MODEL_RESULT_INVALID');
    assert.deepEqual(await call(first, savedFlowPath), newerFlow);
  } finally {
    mode = 'normal';
  }
  const matched = await call(first, execution + '/analyze-match', 200, { method: 'POST', body: { mode: 'compare' } });
  assert.equal(matched.usedSkillVersion, 1);
  assert.equal(matched.match.method, 'semantic-workflow-alignment');
  assert.deepEqual(matched.match.alignment.mappings.map(row => [row.status, row.spanId, row.expectedStepId]),
    [['non_business', spanId, undefined], ['partial', toolSpanId, 'fetch']]);
  assert.deepEqual(matched.match.alignment.skippedExpectedSteps.map(step => step.expectedStepId), ['escalate']);
  assert.equal(matched.match.summary.overallScore, 0.25);
  assert.deepEqual(matched.attribution.findings.map(item => item.is_skill_attributable), [false, true]);
  assert.deepEqual((await call(second, execution + '/analyze-match')).match, matched.match);
  const delegated = (id, index, name, attributes, parent) => ({ ...span(id, name, BigInt(index) * 3_000_000n, attributes, parent), traceId: delegationTraceId });
  const archivedDelegation = await call(second, base + '/observation/traces', 202, {
    method: 'POST', body: { resourceSpans: [{ scopeSpans: [{ spans: [
      delegated(delegationRoot, 0, 'Release parent', [text('kind', 'agent'), text('skill.name', skill), text('skill.version', '1')]),
      delegated(delegatingTool, 1, 'Assign log collection', [text('gen_ai.operation.name', 'execute_tool'), text('gen_ai.tool.name', 'task'),
        text('gen_ai.tool.call.arguments', JSON.stringify({ load_skills: [{ name: childSkill, version: 1 }] }))], delegationRoot),
      delegated(childAgent, 2, 'Collector', [text('gen_ai.operation.name', 'invoke_agent'), text('agent.name', 'Collector')], delegatingTool),
      delegated(childTool, 3, 'Child-only log contents', [text('gen_ai.operation.name', 'execute_tool'), text('gen_ai.tool.name', 'read')], childAgent),
      delegated(parallelParentTool, 4, 'Resolve incident owner', [text('gen_ai.operation.name', 'execute_tool'), text('gen_ai.tool.name', 'lookup')], delegationRoot),
      delegated(nestedTask, 5, 'Ask another reviewer', [text('gen_ai.operation.name', 'execute_tool'), text('gen_ai.tool.name', 'task')], childAgent),
      delegated(nestedAgent, 6, 'Nested reviewer', [text('gen_ai.operation.name', 'invoke_agent'), text('agent.name', 'Nested reviewer'),
        text('skill.name', 'review-release-notes'), text('skill.version', '2')], nestedTask),
      delegated(nestedTool, 7, 'Nested internal read', [text('gen_ai.operation.name', 'execute_tool'), text('gen_ai.tool.name', 'read')], nestedAgent),
    ] }] }] },
  });
  await until(async () => (await call(first, base + '/observation/trace-batches/' + archivedDelegation.receiptId)).state === 'indexed');
  const delegatedMatchPath = diagnosis + '/executions/' + delegationTraceId;
  mode = 'delegation';
  const delegationReport = await call(first, delegatedMatchPath + '/analyze-match', 200, { method: 'POST', body: { mode: 'compare' } });
  assert.match(delegationPrompt, /collect-release-logs/);
  assert.match(delegationPrompt, /Resolve incident owner/);
  assert.doesNotMatch(delegationPrompt, /Child-only log contents|Nested internal read/);
  assert.deepEqual(delegationReport.match.alignment.mappings.map(item => [item.spanId, item.status]), [
    [delegationRoot, 'non_business'], [delegatingTool, 'matched'], [childAgent, 'delegated'], [childTool, 'delegated'],
    [parallelParentTool, 'partial'], [nestedTask, 'delegated'], [nestedAgent, 'delegated'], [nestedTool, 'delegated'],
  ]);
  assert.deepEqual(delegationReport.match.alignment.skillSpans.filter(item => item.trigger !== 'primary').map(item => [item.skillName, item.version]),
    [[childSkill, 1], ['review-release-notes', 2]]);
  assert.equal(delegationReport.match.summary.overallScore, 0.75);
  assert.deepEqual(delegationReport.attribution.findings.map(item => item.spanId), [parallelParentTool]);
  assert.deepEqual((await call(second, delegatedMatchPath + '/analyze-match')).match, delegationReport.match);
  mode = 'delegated-child';
  const childPath = delegatedMatchPath + ':' + childAgent + '/analyze-match';
  const childReport = await call(second, childPath, 200, { method: 'POST', body: { mode: 'compare' } });
  assert.equal(childReport.usedSkillName, childSkill);
  assert.equal(childReport.usedSkillVersion, 1);
  assert.ok(childReport.match.alignment.mappings.some(item => item.spanId === childTool && item.status === 'matched'));
  assert.ok(childReport.match.alignment.mappings.every(item => item.spanId !== parallelParentTool && item.spanId !== delegatingTool));
  mode = 'bad-alignment';
  try {
    assert.equal((await call(second, execution + '/analyze-match', 502, { method: 'POST', body: { mode: 'compare' } })).code,
      'TRACE_DIAGNOSIS_ALIGNMENT_RESULT_INVALID');
    assert.deepEqual((await call(first, execution + '/analyze-match')).match, matched.match);
  } finally {
    mode = 'normal';
  }
  mode = 'bad-attribution';
  try {
    const unclassified = await call(first, execution + '/analyze-match', 200, { method: 'POST', body: { mode: 'compare' } });
    assert.deepEqual(unclassified.match, matched.match);
    assert.equal(unclassified.attribution.state, 'unavailable');
    assert.deepEqual(unclassified.attribution.findings, []);
  } finally {
    mode = 'normal';
  }
  mode = 'checkpoint';
  await queue(second, 'model-hypothesis', true);
  await until(() => finishModelReview);
  let recordedEvents;
  try {
    const [progressA, progressB] = await Promise.all([call(first, path), call(second, path)]);
    assert.equal(progressA.row.status, 'running');
    assert.equal(progressA.report, null);
    assert.deepEqual(progressA.progress, progressB.progress);
    recordedEvents = progressA.progress.events.filter(event => event.module);
    assert.deepEqual(recordedEvents.map(event => [event.module, event.state]), [['system', 'update'], ['action', 'update']]);
    assert.match(recordedEvents[0].summary, /0 reported errors/);
    assert.match(recordedEvents[1].summary, /1 reported error/);
    assert.ok(recordedEvents.every(event => event.kind === 'evidence' && event.refs.length > 0));
    assert.ok(recordedEvents[1].refs.some(ref => ref.spanId === toolSpanId && ref.traceStepIndex > 0));
  } finally {
    mode = 'normal';
    finishModelReview();
  }
  const model = await until(async () => {
    const value = await call(first, path);
    return value.row?.status === 'done' && value;
  });
  const moduleEvents = model.progress.events.filter(event => event.module);
  assert.deepEqual(moduleEvents.slice(0, recordedEvents.length), recordedEvents);
  const reviewed = moduleEvents.at(-1);
  assert.equal(reviewed.kind, 'analysis');
  assert.equal(reviewed.module, 'action');
  assert.equal(reviewed.summary, 'The build read timed out');
  assert.ok(reviewed.refs.some(ref => ref.spanId === toolSpanId));
  assert.equal(model.progress.events.at(-1).state, 'done');
  assert.equal(model.report.stats.llmCallCount, 1);
  const archived = await call(second, diagnosis + '/runs/' + imported.runId);
  assert.deepEqual(archived.debugReport, report.report);
  assert.deepEqual(archived.debugProgress, report.progress);
  assert.equal(model.report.findings.find(item => item.id.startsWith('model-hypothesis')).evidence, 'build service timeout');
  const skillsPath = path + '/skills-analysis';
  await call(first, skillsPath, 202, { method: 'POST', key: 'skill-trace-review', body: { force: false } });
  const review = await until(async () => {
    const value = await call(second, skillsPath);
    return value.row?.status === 'done' && value.skillsAnalysis;
  });
  assert.equal(review.keyActionResults[0].coverage, 'partial');
  assert.match(review.keyActionResults[0].traceComparisonAnalysis, new RegExp(toolSpanId));
  assert.equal(review.reasonText, 'The build report was requested but the tool did not return its contents.');
  assert.equal(review.skillSuggestions[0].improvementSuggestion, 'Retry the request before continuing.');
  assert.match(review.skillSuggestions[0].evidence, new RegExp(toolSpanId));
  assert.deepEqual((await call(first, skillsPath)).skillsAnalysis, review);

  mode = 'invalid';
  await queue(first, 'invalid-model', true);
  const failure = await until(async () => {
    const value = await call(second, path);
    return value.row?.status === 'failed' && value;
  });
  assert.equal(failure.row.error.code, 'TRACE_DIAGNOSIS_MODEL_RESULT_INVALID');
  assert.ok(failure.row.error.error_id && failure.row.error.request_id);
  assert.deepEqual(failure.progress.events.filter(event => event.module).map(event => event.module), ['system', 'action']);
  assert.equal(failure.progress.events.at(-1).state, 'failed');

  mode = 'hold';
  const prior = requests;
  await queue(first, 'cancel-diagnostic', true);
  await until(() => requests > prior);
  const beforeCancel = await call(second, path);
  await call(second, path, 204, { method: 'DELETE' });
  await delay(1950);
  const cancelled = await call(first, path);
  assert.equal(cancelled.row.status, 'skipped');
  assert.equal(cancelled.report, null);
  assert.deepEqual(cancelled.progress.events.filter(event => event.module), beforeCancel.progress.events.filter(event => event.module));
  assert.equal(cancelled.progress.events.at(-1).state, 'skipped');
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
