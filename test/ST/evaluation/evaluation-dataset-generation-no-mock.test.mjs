import { strict as assert } from 'node:assert';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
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
    cwd: root, env: { ...env, OBS_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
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

test('Trace datasets, Skill score imports and quality reporting use real storage across two platform instances',
  { timeout: 150_000 }, async t => {
    const project = 'default';
    const token = randomUUID() + randomUUID();
    const composeEnv = { ...process.env, OBS_TEST_TRANSACTION_PORT: '', OBS_TEST_ANALYTICAL_PORT: '' };
    const stack = 'eval-dataset-st-' + randomUUID().slice(0, 12);
    const compose = (...args) => execFileSync('docker', ['compose', '-p', stack, '-f', 'deploy/compose/observation-acceptance.yaml',
      '--profile', 'postgresql', ...args], { cwd: root, env: composeEnv, encoding: 'utf8', timeout: 90_000 });
    const dir = await mkdtemp(join(tmpdir(), 'agent-insight-trace-dataset-st-'));
    let database;
    t.after(async () => {
      await database?.end();
      compose('down', '-v', '--timeout', '3');
      await rm(dir, { force: true, recursive: true });
    });
    compose('up', '-d', '--wait', '--wait-timeout', '70', 'postgresql', 'clickhouse');
    const env = {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.includes('_MOCK'))),
      OBS_DATABASE_URL: 'postgresql://omm@' + compose('port', 'postgresql', '5432').trim() + '/postgres',
      OBS_CLICKHOUSE_URL: 'http://' + compose('port', 'clickhouse', '8123').trim(),
      OBS_CLICKHOUSE_DATABASE: 'default', OBS_CLICKHOUSE_USER: '', OBS_CLICKHOUSE_PASSWORD: '',
      PROJECT_ID: project, OBS_TOKEN: token, OBS_HOST: '127.0.0.1', OBS_LOG_DIRECTORY: '',
      OBS_ARTIFACT_DIRECTORY: dir,
    };
    execFileSync('node', ['--import', 'tsx', 'apps/server/src/bootstrap/migrate-observation.ts'], { cwd: root, env, timeout: 30_000 });
    database = new Client({ connectionString: env.OBS_DATABASE_URL });
    await database.connect();
    await database.query(`
      CREATE FUNCTION hold_framework_completion() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.receipt_key LIKE 'framework:%' AND EXISTS (
          SELECT 1 FROM observation_batches WHERE receipt_key LIKE 'framework:%'
        ) THEN
          NEW.retry_after := 'infinity';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER hold_framework_completion BEFORE INSERT ON observation_batches
        FOR EACH ROW EXECUTE FUNCTION hold_framework_completion();
    `);
    const [first, second] = await Promise.all([start(t, env), start(t, env)]);
    const paths = '/v1/projects/' + project;
    const datasets = '/evaluation/datasets';
    function response(instance, path, expected, options = {}) {
      const { method = 'GET', body, key, revision } = options;
      const isMultipart = body instanceof FormData;
      return fetch(instance.origin + paths + path, {
        method, signal: AbortSignal.timeout(8000),
        headers: { Authorization: 'Bearer ' + token, ...(key && { 'Idempotency-Key': key }),
          ...(body !== undefined && !isMultipart && { 'Content-Type': 'application/json' }),
          ...(revision && { 'If-Match': '"' + revision + '"' }) },
        ...(body !== undefined && { body: isMultipart ? body : JSON.stringify(body) }),
      }).then(async res => {
        const value = res.status === 204 ? undefined : await res.json();
        assert.equal(res.status, expected, JSON.stringify(value) + '\n' + instance.log());
        return value;
      });
    }
    async function waitFor(read, done) {
      let value;
      for (let attempt = 0; attempt < 60; attempt++) {
        value = await read();
        if (done(value)) return value;
        await delay(100);
      }
      throw new Error('Timed out waiting for ' + JSON.stringify(value) + '\n' + first.log() + '\n' + second.log());
    }

    const imports = '/evaluation/result-imports';
    const key = randomUUID();
    const original = { scores: { 'release-report': '0' } };
    assert.deepEqual(await response(first, imports, 200, { method: 'POST', key, body: original }), { count: 1 });
    assert.deepEqual(await response(second, imports, 200, { method: 'POST', key: randomUUID(), body: { scores: { 'different-skill': 0.75 } } }), { count: 2 });
    assert.deepEqual(await response(second, imports, 200, { method: 'POST', key, body: original }), { count: 1 });
    const conflict = await response(second, imports, 409, { method: 'POST', key, body: { scores: { 'release-report': 1 } } });
    assert.equal(conflict.code, 'EVALUATION_REQUEST_CONFLICT');
    assert.ok(conflict.error_id);

    const utc = new Date(Date.now() - 2000).toISOString();
    const trace = await response(second, '/observation/ingest/upload', 200, { method: 'POST', body: {
      framework: 'trae', agentName: 'release-observer', task_id: 'release-2026', skill: 'release-report',
      query: 'What version is ready?', final_result: 'Build v4 is ready.', timestamp: utc, opencode_cli_completed: true,
      interactions: [{ role: 'user', content: 'What version is ready?', timestamp: utc }],
    } });
    const query = new URLSearchParams({ from: new Date(Date.now() - 86_400_000).toISOString(), to: new Date().toISOString() });
    const optionsPath = datasets + '/generation-options?' + query;
    const tracePath = '/observation/traces/' + trace.upload_id;
    await waitFor(() => response(first, '/observation/traces', 200),
      page => page.items.some(item => item.traceId === trace.upload_id && item.status === 'running'));
    const pendingTrace = await response(first, tracePath, 200);
    assert.equal(pendingTrace.indexing, true);
    assert.ok(pendingTrace.spans.some(span => span.name === 'session.output'));
    for (const instance of [first, second]) {
      assert.deepEqual(await response(instance, optionsPath, 200), { platforms: [], agents: [] });
    }
    const released = await database.query(`UPDATE observation_batches SET retry_after=clock_timestamp()
      WHERE receipt_key LIKE 'framework:%' AND retry_after='infinity'`);
    assert.equal(released.rowCount, 1, 'only the completion receipt was held');
    await database.query("SELECT pg_notify('agent_insight_work', 'trace-index')");
    await waitFor(() => response(second, tracePath, 200), value => value.status === 'success' && !value.indexing);
    const options = await response(first, optionsPath, 200);
    assert.equal(options.agents[0].traceCount, 1);
    assert.deepEqual(options.platforms.map(platform => platform.id), ['trae']);
    assert.equal(options.agents[0].name, 'release-observer');
    const executions = await response(first, '/observation/observation-data?query=What%20version%20is%20ready', 200);
    assert.equal(executions.items[0].traceId, trace.upload_id);
    assert.equal(executions.items[0].skillScore, 0);

    const quality = '/evaluation/quality';
    const qualityAgents = await response(second, quality + '/agents', 200);
    assert.deepEqual(qualityAgents.agents, [{ name: 'release-observer', traceCount: 1, platform: 'trae' }]);
    assert.deepEqual(qualityAgents.skills, ['release-report']);
    const executionList = await response(first, quality + '/executions?' + new URLSearchParams({
      ...Object.fromEntries(query), agent: 'release-observer', skill: 'release-report',
    }), 200);
    assert.equal(executionList.total, 1);
    assert.equal(executionList.records[0].traceId, trace.upload_id);
    assert.equal(executionList.records[0].cost, null);
    assert.equal(executionList.records[0].llm_call_count, 0);

    const pg = new Client({ connectionString: env.OBS_DATABASE_URL });
    await pg.connect();
    try {
      await pg.query(`INSERT INTO evaluation_trajectory_runs(project_id,workspace_id,owner_id,run_kind,run_id,metadata_json)
        VALUES($1,$1,'observation-api','standalone','quality-test-run','{}')`, [project]);
      await pg.query(`INSERT INTO evaluation_trajectory_jobs
        (project_id,workspace_id,owner_id,run_kind,run_id,result_id,trace_id,status,result_json,input_json)
        VALUES($1,$1,'observation-api','standalone','quality-test-run','quality-test-result',$2,'done',$3,'{}')`,
        [project, trace.upload_id, JSON.stringify({ resultEvaluationScore: 0, trajectoryScore: 0.4,
          dimensionScores: { redundancy: 0.3, toolChoice: 0.4, completeness: 0.5 } })]);
    } finally {
      await pg.end();
    }
    const report = await response(second, quality + '/report?window=1d&agent=release-observer', 200);
    assert.equal(report.meta.n, 1);
    const populatedBucket = report.trend.buckets.find(bucket => bucket.n_traces === 1);
    assert.equal(populatedBucket.ratios.toolCorrect, null);
    assert.ok(report.trend.buckets.filter(bucket => bucket.n_traces === 0).every(bucket => !bucket.percentiles.latency));
    assert.equal(report.problemCounts.eval, 2);
    assert.ok(report.problems.some(item => item.key === 'LOW_RESULT_EVALUATION'));
    assert.ok(report.dimensions.process.n > 0);

    const name = 'release-report';
    const form = new FormData();
    form.append('paths', name + '/SKILL.md');
    form.append('files', new File(['---\nname: release-report\ndescription: Generate release evidence.\n---\n# Release report\nReview deployment records.'], 'SKILL.md'));
    const asset = await response(first, '/optimization/skills/upload', 201, { method: 'POST', key: randomUUID(), body: form });
    assert.equal(asset.version, 1);
    const checked = await response(second, '/evaluation/skill-workbench/skills/' + name + '/versions/1/evaluations', 200,
      { method: 'POST', key: randomUUID(), body: { formalAsset: true } });
    const evaluation = await response(first, '/evaluation/evaluations/' + checked.overview.evaluation.id, 200);
    assert.deepEqual(evaluation, { evaluation: { skillName: name, version: 1 } });

    const entropy = randomUUID();
    const requestId = '019b1111-1111-7111-8' + entropy.slice(0, 3) + '-' + entropy.slice(-12);
    const cfg = { name: 'Release replays', description: 'Evidence captured by platform', platform: 'trae',
      agentKey: options.agents[0].agentKey, limit: 2, from: query.get('from'), to: query.get('to'), requestId };
    const kickoff = await response(first, datasets + '/trace-generation', 202, { method: 'POST', body: cfg });
    assert.deepEqual(await response(second, datasets + '/trace-generation', 202, { method: 'POST', body: cfg }), kickoff);
    await response(second, datasets + '/trace-generation', 409, { method: 'POST', body: { ...cfg, name: 'changed' } });
    const entry = datasets + '/' + kickoff.datasetId;
    const progress = await waitFor(() => response(second, entry + '/generation', 200), value => value.status !== 'generating');
    assert.equal(progress.status, 'published', JSON.stringify(progress));
    assert.equal(progress.jobId, kickoff.jobId);
    assert.equal(progress.generatedCount, 1);
    assert.equal(progress.summary.sourceTraces, 1);
    const saved = await response(first, entry, 200);
    assert.ok(!saved.readOnly);
    assert.equal(saved.generationSource, 'trace');
    assert.equal(saved.cases[0].input, 'What version is ready?');
    assert.equal(saved.cases[0].expectedOutput, 'Build v4 is ready.');
    const editMetadata = { method: 'PATCH', key: randomUUID(), revision: saved.revision,
      body: { name: 'Renamed replay set', description: 'Only the description changed' } };
    const unauthorizedMeta = await fetch(first.origin + paths + entry + '?view=metadata', {
      method: 'PATCH', body: JSON.stringify(editMetadata.body),
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': editMetadata.key, 'If-Match': '"1"' },
    });
    assert.equal(unauthorizedMeta.status, 401);
    const renamed = await response(second, entry + '?view=metadata', 200, editMetadata);
    assert.equal(renamed.revision, '2');
    assert.equal(renamed.name, editMetadata.body.name);
    assert.equal(renamed.description, editMetadata.body.description);
    assert.deepEqual(renamed.cases, saved.cases);
    assert.deepEqual(renamed.fields, saved.fields);
    assert.ok(!renamed.readOnly);
    assert.deepEqual(await response(first, entry, 200), renamed);
    assert.deepEqual(await response(first, entry + '?revision=1', 200), saved);
    assert.deepEqual(await response(first, entry + '?view=metadata', 200, editMetadata), renamed);
    assert.equal((await response(first, entry + '?view=metadata', 409, {
      ...editMetadata, key: randomUUID(), body: { name: 'Stale edit' },
    })).code, 'DATASET_REVISION_CONFLICT');
    assert.equal((await response(first, entry + '?view=metadata', 422, {
      ...editMetadata, key: randomUUID(), revision: '2', body: { name: 'Not a metadata edit', cases: [] },
    })).code, 'DATASET_METADATA_INVALID');
    assert.equal((await response(first, entry, 409, {
      ...editMetadata, key: randomUUID(), revision: '2', body: { name: 'Ordinary replacement', cases: [] },
    })).code, 'DATASET_GENERATION_READ_ONLY');
    assert.deepEqual((await response(first, entry + '/generation', 200)).generationConfig, cfg);

    const { name: datasetName, description, fields, datasetKind, targetAgent, targetSkill, tags } = renamed;
    const content = { name: datasetName, description, fields, datasetKind, targetAgent, targetSkill, tags, cases: renamed.cases.map(row => ({
      ...row, expectedOutput: 'Verified v4',
    })) };
    const { draft } = await response(first, entry + '/draft', 200, { method: 'PUT', revision: '0', key: randomUUID(),
      body: { baseRevision: '2', content } });
    const edited = await response(second, entry + '/draft/publish', 200, { method: 'POST', revision: draft.revision, key: randomUUID() });
    assert.equal(edited.cases[0].expectedOutput, 'Verified v4');
    assert.equal(edited.generationSource, 'trace');
    assert.deepEqual(await response(first, entry + '?revision=2', 200), renamed);
    await response(first, entry, 409, { method: 'DELETE', revision: '2' });

    const list = await response(second, datasets, 200);
    assert.ok(list.items.some(item => item.id === kickoff.datasetId));
    await response(second, entry + '/generation/cancel', 409, { method: 'POST' });
    await response(first, entry + '/generation', 204, { method: 'DELETE' });
    assert.equal((await response(second, entry + '/generation', 200)).summary, null);
    const deletion = await response(second, entry, 202, { method: 'DELETE' });
    assert.equal(deletion.status, 'deleted');
    assert.deepEqual(await response(first, datasets + '/deletions/' + deletion.deletionId, 200), deletion);
    await response(second, entry, 404);
    assert.equal(executionList.records[0].securityHit, false);
    const traceId = 'e3'.repeat(16);
    const rootSpanId = 'e4'.repeat(8);
    const qualityStart = Date.now() - 10_000;
    const startedAt = new Date(qualityStart).toISOString();
    const str = (key, stringValue) => ({ key, value: { stringValue } });
    const span = (spanId, name, offset, duration, attributes, parentSpanId) => ({
      traceId, spanId, parentSpanId, name, attributes,
      ...(parentSpanId && { status: { code: 2 } }),
      startTimeUnixNano: String(BigInt(qualityStart + offset) * 1_000_000n),
      endTimeUnixNano: String(BigInt(qualityStart + offset + duration) * 1_000_000n),
    });
    const packet = { resourceSpans: [{ resource: { attributes: [str('service.name', 'opencode')] }, scopeSpans: [{ spans: [
      span(rootSpanId, 'quality-observer', 0, 3000, [
        str('gen_ai.operation.name', 'invoke_agent'), str('gen_ai.agent.name', 'quality-observer'), str('agent.name', 'quality-observer'),
        str('input', 'Inspect permission evidence'), str('executionStatus', 'completed'),
      ]),
      span('e5'.repeat(8), 'permission check', 1000, 1000, [
        str('gen_ai.operation.name', 'execute_tool'), str('gen_ai.tool.name', 'check-permission'),
        str('exception.type', 'Unauthorized'), str('exception.message', 'Access request was rejected'),
      ], rootSpanId),
      span('e6'.repeat(8), 'permission check retry', 2000, 200, [
        str('gen_ai.operation.name', 'execute_tool'), str('gen_ai.tool.name', 'check-permission'), str('exception.type', 'Unauthorized'),
      ], rootSpanId),
      span('e7'.repeat(8), 'read audit', 2300, 200, [
        str('gen_ai.operation.name', 'execute_tool'), str('gen_ai.tool.name', 'read-audit'), str('exception.type', 'Unauthorized'),
      ], rootSpanId),
    ] }] }] };
    await response(first, '/observation/otlp/v1/traces', 200, { method: 'POST', body: packet });
    const executionQuery = {
      agent: 'quality-observer', from: startedAt, to: new Date(qualityStart + 1).toISOString(),
    };
    const path = params => quality + '/executions?' + new URLSearchParams(params);
    const evidence = await waitFor(() => response(second, path(executionQuery), 200), result => result.total === 1);
    assert.equal(evidence.records[0].traceId, traceId);
    assert.equal(evidence.records[0].securityHit, true);
    assert.ok(!Object.hasOwn(evidence.records[0], 'failures'));
    const secondTraceId = 'f3'.repeat(16);
    const secondSpans = packet.resourceSpans[0].scopeSpans[0].spans.slice(0, 2).map(item => ({
      ...item, traceId: secondTraceId,
      startTimeUnixNano: String(BigInt(item.startTimeUnixNano) - 2_000_000n),
      endTimeUnixNano: String(BigInt(item.endTimeUnixNano) - 2_000_000n),
    }));
    await response(first, '/observation/otlp/v1/traces', 200, { method: 'POST', body: {
      resourceSpans: [{ resource: packet.resourceSpans[0].resource, scopeSpans: [{ spans: secondSpans }] }],
    } });
    const reportPath = quality + '/report?window=1d&agent=quality-observer';
    const overview = await waitFor(() => response(second, reportPath, 200), value => value.meta.n === 2);
    assert.equal(overview.problemCounts.errorEvents, 4);
    const sourceBucket = overview.trend.buckets.find(bucket => bucket.n_traces === 2);
    assert.equal(sourceBucket.ratios.toolCorrect, 0);
    assert.deepEqual(sourceBucket.percentiles.latency, { p50: 3000, p90: 3000, p95: 3000 });
    assert.equal(overview.problemCounts.error, 2);
    assert.equal(overview.problems[0].exampleExecutionId, evidence.records[0].id);
    assert.deepEqual(overview.problems.map(row => ({
      object: row.object, node: row.node, frequency: row.frequency, relatedTraceCount: row.relatedTraceCount,
      severity: row.severity, impact: row.impact, cumulativePct: row.cumulativePct,
    })), [
      { object: 'check-permission', node: 'tool', frequency: 3, relatedTraceCount: 2, severity: 'medium', impact: 6, cumulativePct: 75 },
      { object: 'read-audit', node: 'tool', frequency: 1, relatedTraceCount: 1, severity: 'low', impact: 1, cumulativePct: 100 },
    ]);
    assert.deepEqual(overview.errorNodeDistribution, [{ node: 'tool', count: 4, pct: 100 }]);
    assert.equal(overview.composite.capped, true);
    assert.equal(overview.composite.status, '异常');
    assert.equal(typeof overview.composite.p0, 'number');
    assert.equal(overview.composite.p2, null);
    assert.deepEqual(await response(first, reportPath, 200)
      .then(result => [result.problemCounts.errorEvents, result.problems[0].exampleExecutionId]), [4, evidence.records[0].id]);
    const diagnosticPath = '/diagnosis/executions/' + encodeURIComponent(overview.problems[0].exampleExecutionId) + '/trace-diagnosis';
    const submitted = await response(first, diagnosticPath, 202,
      { method: 'POST', key: 'diagnose-top-quality-cluster', body: { force: false } });
    const completed = await waitFor(() => response(second, diagnosticPath, 200), value => value.row?.status === 'done');
    assert.equal(completed.row.id, submitted.row.id);
    assert.equal(completed.report.executionId, evidence.records[0].id);
    assert.deepEqual(completed.report.issues.map(issue => issue.spanId).sort(),
      ['e5'.repeat(8), 'e6'.repeat(8), 'e7'.repeat(8)]);
    assert.deepEqual(await response(first, path(executionQuery), 200), evidence);
    assert.deepEqual(await response(first, path({
      ...executionQuery, from: new Date(qualityStart - 1).toISOString(), to: startedAt,
    }), 200), { records: [], total: 0 });

  });
