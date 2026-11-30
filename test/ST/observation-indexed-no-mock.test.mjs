import { strict as assert } from 'node:assert';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import { mkdtemp, readFile } from 'node:fs/promises';
import pg from 'pg';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import protobuf from 'protobufjs';
import otlpSchema from '../../packages/core/observation/application/otlp-schema.json' with { type: 'json' };

const otlp = protobuf.Root.fromJSON(otlpSchema);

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

test('real observation search, shared tags and measured fleet data work on PostgreSQL and ClickHouse', { timeout: 160_000 }, async t => {
  const project = 'observation-real-' + randomUUID().slice(0, 12);
  const token = randomUUID() + randomUUID();
  let correctionEvidence;
  const provider = createHttpServer((req, res) => {
    if (req.url === '/v1/chat/completions' && req.headers.authorization === 'Bearer fixture-provider-token') {
      if (!req.headers.accept?.includes('text/event-stream')) {
        const chunks = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => {
          const request = JSON.parse(Buffer.concat(chunks).toString());
          const text = request.messages.at(-1).content;
          if (typeof text === 'string' && text.startsWith('Evaluate the Agent output')) {
            correctionEvidence = JSON.parse(text.split('\n').at(-1));
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ choices: [{ message: { content: '{"score":0}' }, finish_reason: 'stop' }] }));
          } else {
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            res.end('data: {"choices":[{"delta":{"content":"real fixture model"}}],"usage":{"prompt_tokens":2,"completion_tokens":3}}\n\ndata: [DONE]\n\n');
          }
        });
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('data: {"choices":[{"delta":{"content":"real fixture model"}}],"usage":{"prompt_tokens":2,"completion_tokens":3}}\n\ndata: [DONE]\n\n');
    } else res.writeHead(401).end();
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  const providerOrigin = 'http://127.0.0.1:' + provider.address().port;
  t.after(() => { provider.closeAllConnections(); return new Promise(resolve => provider.close(resolve)); });
  const composeEnv = { ...process.env, OBS_TEST_TRANSACTION_PORT: '', OBS_TEST_ANALYTICAL_PORT: '' };
  const compose = (...args) => execFileSync('docker', ['compose', '-p', project, '-f', 'deploy/compose/observation-acceptance.yaml',
    '--profile', 'postgresql', ...args], { cwd: root, env: composeEnv, encoding: 'utf8', timeout: 90_000 });
  t.after(() => compose('down', '-v', '--timeout', '3'));
  compose('up', '-d', '--wait', '--wait-timeout', '75', 'postgresql', 'clickhouse');

  const selectEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.includes('_MOCK')));
  const env = { ...selectEnv,
    OBS_DATABASE_URL: 'postgresql://omm@' + compose('port', 'postgresql', '5432').trim() + '/postgres',
    OBS_CLICKHOUSE_URL: 'http://' + compose('port', 'clickhouse', '8123').trim(),
    OBS_CLICKHOUSE_DATABASE: 'default', OBS_CLICKHOUSE_USER: '', OBS_CLICKHOUSE_PASSWORD: '',
    OBS_PROJECT_ID: project, OBS_TOKEN: token, OBS_HOST: '127.0.0.1', OBS_LOG_DIRECTORY: '',
    OBSERVATION_LANGFUSE_PUBLIC_KEY: project + '-collector',
    OBSERVATION_LANGFUSE_SECRET_KEY: randomUUID() + randomUUID(),
    OBSERVATION_OPENCODE_SKILL_DIRECTORY: await mkdtemp(join(tmpdir(), 'agent-insight-opencode-sync-st-')),
    PLATFORM_MODEL_ALLOWED_ORIGINS: providerOrigin, PLATFORM_SETTINGS_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    OBS_ARTIFACT_DIRECTORY: await mkdtemp(join(tmpdir(), 'agent-insight-observation-indexed-st-')),
  };
  execFileSync('node', ['--import', 'tsx', 'apps/server/src/bootstrap/migrate-observation.ts'], { cwd: root, env, timeout: 30_000 });
  const [first, second] = await Promise.all([start(t, env), start(t, env)]);
  const base = '/v1/projects/' + project + '/observation';
  async function json(target, route, method = 'GET', body, alternateProject = project) {
    const headers = { Authorization: 'Bearer ' + token };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(target.origin + base.replace(project, alternateProject) + route, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(8000),
    });
    return [response.status, response.status === 204 ? null : await response.json()];
  }
  const read = async (target, route) => {
    const [status, result] = await json(target, route);
    assert.equal(status, 200, JSON.stringify(result));
    return result;
  };
  assert.deepEqual((await read(first, '/observation-data')).items, []);
  assert.deepEqual(await read(first, '/tags'), { items: [] });
  const traceId = 'a9'.repeat(16);
  const projectBase = '/v1/projects/' + project;
  const retiredRoutes = [
    ['GET', '/observation/task-insight'],
    ['GET', '/observation/infra/sources/overview'],
    ['GET', '/observation/infra/history'],
    ['GET', '/observation/infra/sources'],
    ['POST', '/observation/infra/sources'],
    ['PATCH', '/observation/infra/sources'],
    ['DELETE', '/observation/infra/sources'],
    ['GET', '/observation/infra/sources/sessions'],
    ['GET', '/observation/infra/sources/derive'],
    ['GET', '/observation/infra/export'],
    ['POST', '/observation/infra/poll'],
    ['GET', '/observation/infra/sources/test'],
    ['POST', '/observation/infra/sources/test'],
    ['GET', '/observation/executions/' + traceId + '/infra'],
    ['POST', '/observation/executions/' + traceId + '/infra'],
    ['GET', '/diagnosis/infra/diagnose'],
  ];
  for (const [index, [method, route]] of retiredRoutes.entries()) {
    const target = index % 2 === 0 ? first : second;
    const response = await fetch(target.origin + projectBase + route, { method, headers: { Authorization: 'Bearer ' + token } });
    assert.equal(response.status, 404, method + ' ' + route);
    const error = await response.json();
    assert.equal(error.code, 'ROUTE_NOT_FOUND');
    assert.equal(typeof error.error_id, 'string');
  }
  const startTime = BigInt(Date.now() - 2000) * 1_000_000n;
  const attr = (key, data) => ({ key, value: typeof data === 'number' ? { intValue: String(data) } : { stringValue: data } });
  const startNano = String(startTime);
  const span = (spanId, name, parentSpanId, endOffset, attributes) => ({ traceId, spanId, name, parentSpanId,
    startTimeUnixNano: startNano, endTimeUnixNano: String(startTime + BigInt(endOffset)), attributes });
  const rootSpanId = 'b1'.repeat(8);
  const payload = { resourceSpans: [{ resource: { attributes: [
    attr('service.name', 'release-observer'), attr('agent_insight.framework', 'opencode'),
  ] }, scopeSpans: [{ spans: [
    span(rootSpanId, 'Inspect release evidence', undefined, 900_000_000, [attr('gen_ai.conversation.id', 'release-42')]),
    span('b2'.repeat(8), 'Summarize', rootSpanId, 200_000_000, [attr('gen_ai.operation.name', 'chat'),
      attr('gen_ai.response.model', 'recorded-model'), attr('gen_ai.usage.input_tokens', 12), attr('gen_ai.usage.output_tokens', 8)]),
    span('b3'.repeat(8), 'Read build report', rootSpanId, 110_000_000, [attr('gen_ai.operation.name', 'execute_tool'), attr('gen_ai.tool.name', 'read-build-report')]),
  ] }] }] };
  const [accepted, receipt] = await json(first, '/traces', 'POST', payload);
  assert.equal(accepted, 202, JSON.stringify(receipt));
  let index;
  for (let attempt = 0; attempt < 40; attempt++) {
    index = await read(second, '/trace-batches/' + receipt.receiptId);
    if (index.state === 'indexed') break;
    await delay(100);
  }
  assert.equal(index?.state, 'indexed');
  const executions = await read(second, '/observation-data?query=' + encodeURIComponent('release evidence'));
  assert.deepEqual(executions.items.map(row => row.traceId), [traceId]);
  assert.equal(executions.items[0].agentName, 'release-observer');
  assert.equal(executions.items[0].tokens, 20);
  assert.equal(executions.items[0].framework, 'opencode');
  assert.equal(executions.items[0].toolCallCount, 1);
  assert.equal((await read(second, '/task-stats?taskId=release-42')).tokens, 20);

  const draft = { name: 'v1', description: null, kind: 'version', color: '#123456' };
  const [created, tag] = await json(first, '/tags', 'POST', draft);
  assert.equal(created, 201, JSON.stringify(tag));
  assert.equal((await json(second, '/tags', 'POST', draft))[0], 409);
  const [createdNext, next] = await json(second, '/tags', 'POST', { ...draft, name: 'v2' });
  assert.equal(createdNext, 201);
  const binding = '/executions/' + traceId + '/tags';
  const concurrent = await Promise.all([json(first, binding, 'POST', { tagIds: [tag.id] }), json(second, binding, 'POST', { tagIds: [next.id] })]);
  for (const [status, result] of concurrent) assert.equal(status, 200, JSON.stringify(result));
  const bound = await read(second, binding);
  assert.deepEqual(bound.tags.map(item => item.name), ['v1', 'v2']);
  assert.deepEqual((await read(first, '/tags')).items.map(item => item.usageCount), [1, 1]);
  assert.equal((await read(first, '/observation-data?tagIds=' + tag.id)).items[0].traceId, traceId);
  const comparison = await read(second, '/version-analysis/compare');
  assert.equal(comparison.summary.traceCount, 1);
  assert.equal(comparison.summary.versionTagCount, 2);
  assert.equal((await json(first, '/tags/' + next.id, 'DELETE'))[0], 204);
  assert.deepEqual((await read(second, binding)).tags.map(item => item.name), ['v1']);
  assert.equal((await json(first, '/tags', 'GET', undefined, 'foreign'))[0], 403);

  const fleet = await read(second, '/fleet/breakdowns?window=1d');
  assert.deepEqual(fleet.model.callRank, [{ model: 'recorded-model', calls: 1 }]);
  assert.deepEqual(fleet.tool.rank.map(item => [item.tool,item.calls,item.avgMs]), [['read-build-report',1,110]]);
  assert.equal((await read(first, '/fleet/trends?window=1d')).kpi.current.totalTokens, 20);
  assert.equal((await read(second, '/session?executionId=' + traceId)).traceNodes.length, 3);

  const ras = '/ingest/ras-events';
  const example = { taskId: 'release-42', deliveryId: 'tool-error', type: 'anomaly', anomalyKind: 'tool-timeout',
    severity: 'high', summary: 'Build report request timed out', ts: new Date().toISOString() };
  const [writeA, writeB] = await Promise.all([json(first, ras, 'POST', example), json(second, ras, 'POST', example)]);
  assert.equal(writeA[0], 200, JSON.stringify(writeA[1]));
  assert.equal(writeB[0], 200, JSON.stringify(writeB[1]));
  assert.deepEqual([writeA[1].written, writeB[1].written].sort(), [0, 1]);
  assert.deepEqual(writeA[1].ids, writeB[1].ids);
  assert.equal((await json(first, ras, 'POST', { ...example, summary: 'Conflicting delivery' }))[0], 409);
  assert.equal((await json(second, ras, 'POST', { events: [
    { taskId: 'release-42', deliveryId: 'restart', type: 'actions', actionTypes: 'retry' },
    { taskId: 'release-42', deliveryId: 'restart-result', type: 'action_result', payload: { ok: true } },
  ] }))[0], 200);
  const summary = (await read(first, ras + '?summary=1&taskId=release-42')).byTask['release-42'];
  assert.equal(summary.count, 3);
  assert.equal(summary.recoveryOutcome, 'success');
  assert.equal((await read(second, ras + '?summary=1')).traces[0].executionId, traceId);
  const fault = await read(second, '/executions/' + traceId + '/reliability');
  assert.equal(fault.anomalyCount, 1);
  assert.equal(fault.faults[0].faultType, 'tool-timeout');
  assert.equal(fault.summary.recovered, true);
  const fleetRas = await read(first, '/fleet/reliability?window=1d');
  assert.equal(fleetRas.kpi.recoveredTraces, 1);
  assert.deepEqual(fleetRas.modes, [{ kind: 'tool-timeout', total: 1, recovered: 1, unrecovered: 0 }]);
  const deleted = await json(first, ras, 'DELETE', { taskId: 'release-42' });
  assert.deepEqual(deleted[1].deleted, { ras: 3, executions: 0, sessions: 0 });
  assert.equal((await read(second, '/traces/' + traceId)).traceId, traceId);

  const langfuse = first.origin + base + '/langfuse/api/public/otel/v1/traces';
  const gzip = gzipSync(JSON.stringify(payload));
  const uploadLangfuse = (secret, secure = true) => fetch(langfuse, { method: 'POST', body: gzip, headers: {
    'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'X-Langfuse-Public-Key': env.OBSERVATION_LANGFUSE_PUBLIC_KEY,
    'X-Langfuse-Secret-Key': secret, ...(secure ? { 'X-Forwarded-Proto': 'https' } : {}),
  } });
  assert.equal((await uploadLangfuse(env.OBSERVATION_LANGFUSE_SECRET_KEY, false)).status, 403);
  assert.equal((await uploadLangfuse('invalid')).status, 401);
  const collectorUpload = await uploadLangfuse(env.OBSERVATION_LANGFUSE_SECRET_KEY);
  assert.equal(collectorUpload.status, 200, String(collectorUpload.status));
  assert.deepEqual(await collectorUpload.json(), { status: 'accepted', received: 3, sessions: [traceId] });

  const logs = { resourceLogs: [{ resource: { attributes: [attr('service.name', 'release-observer')] },
    scopeLogs: [{ logRecords: [{ attributes: [attr('session.id', 'release-42')], body: { stringValue: 'Readback sample' } }] }] }] };
  const telemetryEntry = { resourceMetrics: [{ resource: { attributes: [attr('service.instance.id', 'release-release')] },
    scopeMetrics: [{ metrics: [{ name: 'requests_running', gauge: { dataPoints: [{ asInt: '2' }] } }] }] }] };
  const logAck = await json(first, '/logs', 'POST', logs);
  assert.equal(logAck[0], 200, JSON.stringify(logAck[1]));
  assert.deepEqual(logAck[1].sessions, ['release-42']);
  assert.deepEqual(await json(second, '/logs', 'POST', logs), logAck);
  const [metricStatus, metrics] = await json(second, '/metrics', 'POST', telemetryEntry);
  assert.equal(metricStatus, 200, JSON.stringify(metrics));
  assert.deepEqual(metrics, {
    status: 'accepted', endpoint: 'release-release', ignored: false, metrics: { gauges: 1, counters: 0, histograms: 0 },
  });
  const store = new pg.Client({ connectionString: env.OBS_DATABASE_URL });
  await store.connect();
  try {
    const saved = (await store.query('SELECT signal_kind,record_count,artifact_ref FROM observation_telemetry_batches WHERE project_id=$1 ORDER BY signal_kind', [project])).rows;
    assert.deepEqual(saved.map(row => [row.signal_kind, row.record_count]), [['logs', 1], ['metrics', 1]]);
    const scope = createHash('sha256').update(JSON.stringify([project, project])).digest('hex');
    const ref = JSON.parse(saved[0].artifact_ref);
    assert.match(ref.id, /^[0-9a-f]{64}$/);
    const storedLog = JSON.parse(await readFile(join(env.OBS_ARTIFACT_DIRECTORY, scope, ref.id), 'utf8'));
    assert.equal(storedLog[0].payload.body.stringValue, 'Readback sample');
    const metricRef = JSON.parse(saved[1].artifact_ref);
    const storedMetric = JSON.parse(await readFile(join(env.OBS_ARTIFACT_DIRECTORY, scope, metricRef.id), 'utf8'));
    assert.equal(storedMetric[0].payload.gauge.dataPoints[0].asInt, '2');
  } finally {
    await store.end();
  }

  const frameworkBase = '/ingest/upload';
  const frameworkStart = Date.now() - 3_000;
  const upload = { task_id: 'opencode-recorded-task', framework: 'opencode', timestamp: frameworkStart,
    agentName: 'framework-agent', query: 'Read the build evidence', interactions: [
      { role: 'user', timestamp: frameworkStart, content: 'Read the build evidence' },
    ] };
  const [firstUploadStatus, firstUpload] = await json(first, frameworkBase, 'POST', upload);
  assert.equal(firstUploadStatus, 200, JSON.stringify(firstUpload));
  assert.equal(firstUpload.in_progress, true);
  const frameworkTrace = '/traces/' + firstUpload.upload_id;
  let frameworkDetail;
  const readFramework = async verify => {
    for (let attempt = 0; attempt < 50; attempt++) {
      const [status, value] = await json(second, frameworkTrace);
      if (status === 200 && verify(value)) return value;
      await delay(100);
    }
    throw new Error('Uploaded framework Trace did not become readable.');
  };
  frameworkDetail = await readFramework(detail => detail.status === 'running');
  assert.equal(frameworkDetail.spans.filter(item => item.attributes.role === 'user').length, 1);
  const additional = { ...upload, final_result: 'Evidence reviewed', interactions: [
    ...upload.interactions,
    { role: 'assistant', timestamp: frameworkStart + 500, content: 'Inspected the artifacts',
      tool_calls: [{ id: 'evidence-tool', function: { name: 'read' }, output: 'ok' }] },
  ] };
  const [nextUploadStatus, nextUpload] = await json(second, frameworkBase, 'POST', additional);
  assert.equal(nextUploadStatus, 200, JSON.stringify(nextUpload));
  assert.equal(nextUpload.upload_id, firstUpload.upload_id);
  assert.equal(nextUpload.in_progress, true);
  assert.equal((await json(second, '/ingest/opencode/session-complete', 'POST', {
    task_id: upload.task_id, completed_at: new Date(frameworkStart + 1_000).toISOString(),
  }))[0], 200);
  frameworkDetail = await readFramework(detail => detail.status === 'success' && detail.spans.some(item => item.attributes['agent_insight.framework.output']));
  assert.equal(frameworkDetail.spans.filter(item => item.attributes.role === 'user').length, 1);
  assert.equal((await json(first, frameworkBase, 'POST', upload))[1].in_progress, false);
  assert.equal((await read(second, frameworkTrace)).status, 'success');
  const frameworkRows = await read(first, '/observation-data?taskId=' + upload.task_id);
  assert.equal(frameworkRows.items[0].output, 'Evidence reviewed');
  assert.equal(frameworkRows.items[0].latencyMs, 1_000);
  const frameworkSession = await read(first, '/session?executionId=' + firstUpload.upload_id);
  assert.equal(frameworkSession.interactions.find(item => item.tool_calls)?.tool_calls[0].function.name, 'read');

  const contextBody = { sessionId: 'observed-claude-task', items: [{ kind: 'system_prompt', text: 'Recorded context evidence' }] };
  const contextResponse = await json(first, '/ingest/claude/context', 'POST', contextBody);
  assert.equal(contextResponse[0], 200, JSON.stringify(contextResponse[1]));
  assert.equal(contextResponse[1].stored, 1);
  assert.equal((await json(second, '/ingest/claude/context', 'POST', contextBody))[1].stored, 0);
  const [claudeStatus, claude] = await json(second, frameworkBase, 'POST', {
    task_id: contextBody.sessionId, framework: 'claude-code', timestamp: frameworkStart, interactions: [{ role: 'user', content: 'Confirm the context' }],
  });
  assert.equal(claudeStatus, 200, JSON.stringify(claude));
  let contextTrace;
  for (let attempt = 0; attempt < 50; attempt++) {
    const [status, value] = await json(first, '/traces/' + claude.upload_id);
    if (status === 200 && value.spans.some(item => item.attributes['agent_insight.framework.context_kind'] === 'system_prompt')) {
      contextTrace = value;
      break;
    }
    await delay(100);
  }
  assert(contextTrace, 'Claude context uploaded before the Trace was durably associated');
  assert.equal(contextTrace.spans.find(item => item.attributes.context).attributes.context.text, 'Recorded context evidence');

  const report = { collaborationId: 'recorded-review', eventId: 'request-evidence', fromSessionId: 'reviewer',
    toSessionId: 'observer', description: 'Ask the observer for build evidence', fromLocator: { recordType: 'tool', recordId: 'evidence-tool' } };
  const eventRoute = '/ingest/collaborations/events';
  const bindRoute = '/ingest/collaborations/sessions';
  const [createdEvent, reported] = await json(first, eventRoute, 'POST', report);
  assert.equal(createdEvent, 201, JSON.stringify(reported));
  const [deduped, repeated] = await json(second, eventRoute, 'POST', report);
  assert.equal(deduped, 200, JSON.stringify(repeated));
  assert.equal(repeated.result, 'duplicate');
  assert.equal(repeated.receivedAt, reported.receivedAt);
  assert.equal((await json(second, eventRoute, 'POST', { ...report, description: 'Different content' }))[0], 409);
  const graphRoute = '/collaborations/' + report.collaborationId;
  assert.equal((await read(second, graphRoute)).events[0].fromAnchor.status, 'waiting_trace');
  const directBinding = { collaborationId: report.collaborationId, sessionId: 'observer', traceSessionId: traceId };
  const taskBinding = { collaborationId: report.collaborationId, sessionId: 'reviewer', traceSessionId: upload.task_id };
  assert.equal((await json(first, bindRoute, 'POST', taskBinding))[0], 201);
  assert.equal((await json(second, '/collaborations/relink', 'POST', { collaborationId: report.collaborationId }))[1].status, 'pending');
  assert.equal((await json(second, bindRoute, 'POST', directBinding))[0], 201);
  const graph = await read(first, graphRoute);
  assert.equal(graph.resolutionComplete, true);
  assert.deepEqual(graph.nodes.map(node => [node.sessionId,node.traceId]), [['reviewer',firstUpload.upload_id],['observer',traceId]]);
  const step = frameworkDetail.spans.find(item => item.attributes.interaction?.tool_calls);
  assert.deepEqual(graph.events[0].fromAnchor, { status: 'confirmed', spanId: step.spanId });
  assert.equal((await read(second, '/collaborations')).items[0].eventCount, 1);
  assert.equal((await json(first, '/collaborations/relink', 'POST', { collaborationId: report.collaborationId }))[1].status, 'resolved');
  assert.equal((await json(first, graphRoute, 'GET', undefined, 'foreign'))[0], 403);

  const goalBase = '/goal-plus';
  const goalSource = {
    sourceId: 'recorded-goal-source', workspaceFingerprint: 'sha256:' + '1'.repeat(64),
    collectorVersion: '1.0.0', label: 'Release workflow',
  };
  const goalId = 'release-goal';
  const runId = 'release-run';
  const candidateId = 'release-candidate';
  const agentSessionId = 'review-worker';
  const time = new Date().toISOString();
  const snapshot = (kind, objectKey, parentKeys, payload, observedAt = time) => {
    const contentHash = 'sha256:' + createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    return {
      format: 'agent-insight.goal-plus-snapshot', version: 1,
      snapshotId: 'gpsnap_' + createHash('sha256').update([goalSource.sourceId, kind, objectKey, contentHash].join('\u001f')).digest('hex'),
      sourceId: goalSource.sourceId, kind, objectKey, parentKeys, payload, observedAt, contentHash,
      redaction: { contentMode: 'bounded', truncatedFields: [], removedFields: [] },
    };
  };
  const snapshots = [
    snapshot('candidate', candidateId, { runId, candidateId }, {
      status: 'settled', scoreReport: { aggregateScore: 0 }, iterations: [{ iteration: 1, disposition: 'accepted', score: 0, summary: 'Review evidence' }],
    }),
    snapshot('agent_session', agentSessionId, { runId, candidateId, agentSessionId }, {
      nativeSessionId: upload.task_id, role: 'candidate-worker',
    }),
    snapshot('run', runId, { goalId, runId }, { state: 'failed', metricName: 'pass_rate', bestScore: 0 }),
    snapshot('goal', goalId, { goalId, goalRevision: 2 }, {
      status: 'complete', phase: 'delivery', boundedGoal: 'Review the release', workItems: [{ workItemId: 'review', title: 'Review release', objective: 'password=unsafe' }],
      activeSession: { sessionId: 'release-42', host: 'opencode' }, searchTasks: [{ runId }], finalChecks: [],
    }),
    snapshot('goal', goalId, { goalId, goalRevision: 1 }, { status: 'active', boundedGoal: 'Stale goal' },
      new Date(Date.parse(time) - 1000).toISOString()),
  ];
  const batch = (records, source = goalSource) => ({ format: 'agent-insight.goal-plus-batch', version: 1, source, snapshots: records });
  const submission = (target, records, source) => json(target, goalBase + '/snapshots', 'POST', batch(records, source));
  const [goalIngest, goalReceipt] = await submission(first, snapshots, { ...goalSource, scanCompletedAt: time });
  assert.equal(goalIngest, 200, JSON.stringify(goalReceipt));
  assert.equal(goalReceipt.accepted, snapshots.length);
  assert.equal((await submission(second, snapshots))[1].duplicate, snapshots.length);
  assert.equal((await submission(second, [], { ...goalSource, workspaceFingerprint: 'sha256:' + '2'.repeat(64) }))[0], 409);
  assert.equal((await submission(first, [{ ...snapshots[0], snapshotId: 'gpsnap_' + '0'.repeat(64) }]))[0], 422);
  const sourceQuery = '?sourceId=' + goalSource.sourceId;
  const detailRoute = goalBase + '/goals/' + goalId + sourceQuery;
  assert.equal((await read(second, goalBase + '/sources')).sources[0].label, goalSource.label);
  assert.equal((await read(second, goalBase + '/goals' + sourceQuery)).goals[0].runs[0].candidateCount, 1);
  const { goal } = await read(second, detailRoute);
  assert.equal(goal.currentRevision, 2);
  assert.equal(goal.workItems[0].objective, 'password=[REDACTED]');
  assert.equal(goal.runs[0].candidates[0].iterations[0].score, 0);
  assert.equal(goal.completeness.status, 'complete');
  assert.deepEqual(goal.links.map(link => link.execution.traceId), [traceId]);
  const { trace: runTrace } = await read(second, goalBase + '/runs/' + runId + '/trace' + sourceQuery);
  assert.deepEqual(runTrace.executions.map(link => link.execution.traceId), [firstUpload.upload_id]);
  const [goalRelinkStatus, goalRelink] = await json(second, goalBase + '/relink', 'POST', { sourceId: goalSource.sourceId });
  assert.equal(goalRelinkStatus, 200, JSON.stringify(goalRelink));
  assert.deepEqual(goalRelink.correlation, { linked: 2, ambiguous: 0, unresolved: 0 });
  assert.equal(goalRelink.collaborationProjection.projectedEvents, 1);
  const goalCollab = (await read(second, '/collaborations')).items.find(item => item.sourceType === 'goal-plus-semantic');
  assert.ok(goalCollab);
  const goalGraph = await read(second, '/collaborations/' + goalCollab.collaborationId);
  assert.equal(goalGraph.resolutionComplete, true);
  assert.equal(goalGraph.events[0].fromAnchor.status, 'not_provided');
  assert.deepEqual(goalGraph.nodes.map(node => node.traceId), [traceId, firstUpload.upload_id]);
  assert.equal((await json(second, detailRoute, 'GET', undefined, 'foreign'))[0], 403);
  assert.equal((await fetch(second.origin + base + goalBase + '/snapshots', { method: 'OPTIONS' })).status, 204);

  const annotate = (target, patch) => json(target, '/data', 'PATCH', { executionId: traceId, ...patch });
  const annotations = await Promise.all([
    annotate(first, { query: 'Annotated release evidence' }),
    annotate(second, { label: 'review-complete' }),
  ]);
  for (const [status, result] of annotations) assert.equal(status, 200, JSON.stringify(result));
  const feedback = await json(second, '/data', 'PATCH', { taskId: 'release-42', userFeedback: { useful: true } });
  assert.equal(feedback[0], 200, JSON.stringify(feedback[1]));
  const annotated = (await read(first, '/observation-data?query=Annotated')).items[0];
  assert.equal(annotated.traceId, traceId);
  assert.equal(annotated.input, 'Annotated release evidence');
  assert.equal(annotated.label, 'review-complete');
  assert.deepEqual(annotated.userFeedback, { useful: true });
  const light = (await read(second, '/observation-data?fields=light&traceId=' + traceId)).items[0];
  assert.equal(light.input, annotated.input);
  assert.equal(light.label, annotated.label);
  assert.equal(light.userFeedback, undefined);
  assert.equal((await read(second, '/traces/' + traceId)).name, 'Inspect release evidence');
  const corrected = await annotate(first, { finalResult: 'Corrected field report' });
  assert.equal(corrected[0], 200, JSON.stringify(corrected[1]));
  const jobId = corrected[1].record.rejudgeJobId;
  assert.match(jobId, /^evaluation-job-native-/);
  assert.equal(corrected[1].record.output, 'Corrected field report');
  assert.equal((await annotate(second, { finalResult: 'Corrected field report' }))[1].record.rejudgeJobId, jobId);
  const correctedRead = (await read(second, '/observation-data?traceId=' + traceId)).items[0];
  assert.equal(correctedRead.output, 'Corrected field report');
  assert.equal(correctedRead.rejudgeJobId, jobId);
  const scoredRoute = base.replace(/\/observation$/, '/evaluation') + '/jobs/' + jobId;
  async function waitJob(route) {
    for (let attempt = 0; attempt < 50; attempt++) {
      const response = await fetch(second.origin + route, { headers: { Authorization: 'Bearer ' + token } });
      assert.equal(response.status, 200);
      const status = await response.json();
      if (status.state === 'failed' || status.state === 'succeeded') return status;
      await delay(100);
    }
    assert.fail('The correction job did not finish.');
  }
  const status = await waitJob(scoredRoute);
  assert.equal(status?.state, 'failed');
  assert.equal(status.error.code, 'EVALUATION_OUTCOME_CONFIG_REQUIRED');
  assert.equal((await json(first, '/data', 'PATCH', { executionId: traceId, label: 'foreign' }, 'foreign'))[0], 403);

  const configPath = projectBase + '/evaluation/settings';
  const configuredModel = await fetch(first.origin + configPath, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'saveModel', config: { provider: 'custom', name: 'Streaming model', model: 'fixture-model',
      protocol: 'openai-compatible', baseUrl: providerOrigin + '/v1', apiKey: 'fixture-provider-token', testTimeoutMs: 10000 } }),
  });
  assert.equal(configuredModel.status, 200, await configuredModel.clone().text());
  const forwarded = await fetch(second.origin + base + '/model-proxy/chat/completions', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'fixture-model', stream: true, messages: [{ role: 'user', content: 'measure model' }] }),
  });
  assert.equal(forwarded.status, 200, await forwarded.clone().text());
  assert.match(await forwarded.text(), /real fixture model/);

  const outcomeResponse = await fetch(first.origin + projectBase + '/evaluation/config', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
      'Idempotency-Key': 'correction-outcome-config' },
    body: JSON.stringify({ configs: [{ datasetType: 'outcome', query: 'Annotated release evidence',
      standardAnswer: 'The expected output.' }] }),
  });
  assert.equal(outcomeResponse.status, 200, await outcomeResponse.clone().text());
  const graded = await annotate(first, { finalResult: 'Corrected output to be graded' });
  assert.equal(graded[0], 200, JSON.stringify(graded[1]));
  const gradedId = graded[1].record.rejudgeJobId;
  assert.notEqual(gradedId, jobId);
  const gradedRoute = projectBase + '/evaluation/jobs/' + gradedId;
  const grading = await waitJob(gradedRoute);
  assert.equal(grading.state, 'succeeded', JSON.stringify(grading));
  assert.equal(correctionEvidence?.output, 'Corrected output to be graded');
  const gradeResults = await fetch(second.origin + gradedRoute + '/results', { headers: { Authorization: 'Bearer ' + token } });
  assert.equal((await gradeResults.json()).items[0].score, 0);
  const observationGrade = (await read(second, '/observation-data?traceId=' + traceId)).items[0];
  assert.equal(observationGrade.rejudgeJobId, gradedId);
  assert.equal(observationGrade.rejudgeState, 'succeeded');
  assert.equal(observationGrade.answerScore, 0);
  assert.equal(observationGrade.isAnswerCorrect, false);
  assert.equal(observationGrade.status, 'failed');
  assert.notEqual((await read(second, '/traces/' + traceId)).spans[0].attributes.output, correctionEvidence.output);

  const collectorTraceId = randomUUID().replaceAll('-', '');
  const collectorMessage = otlp.lookupType('opentelemetry.proto.collector.trace.v1.ExportTraceServiceRequest');
  const collectorBytes = collectorMessage.encode(collectorMessage.fromObject({ resourceSpans: [{ scopeSpans: [{
    spans: [{ traceId: Buffer.from(collectorTraceId, 'hex'), spanId: Buffer.from('b7'.repeat(8), 'hex'),
      name: 'Langfuse Protobuf', startTimeUnixNano: String(BigInt(Date.now()) * 1_000_000n) }],
  }] }] })).finish();
  const collector = await fetch(langfuse, { method: 'POST', body: collectorBytes, headers: {
    'Content-Type': 'application/protobuf', 'X-Langfuse-Public-Key': env.OBSERVATION_LANGFUSE_PUBLIC_KEY,
    'X-Langfuse-Secret-Key': env.OBSERVATION_LANGFUSE_SECRET_KEY, 'X-Forwarded-Proto': 'https',
  } });
  assert.equal(collector.status, 200, await collector.clone().text());
  assert.deepEqual((await collector.json()).sessions, [collectorTraceId]);
  const metricMessage = otlp.lookupType('opentelemetry.proto.collector.metrics.v1.ExportMetricsServiceRequest');
  const binaryMetric = metricMessage.encode(metricMessage.fromObject(telemetryEntry)).finish();
  const metricUpload = await fetch(second.origin + base + '/metrics', { method: 'POST', body: binaryMetric,
    headers: { 'Content-Type': 'application/x-protobuf', Authorization: 'Bearer ' + token } });
  assert.equal(metricUpload.status, 200, await metricUpload.clone().text());
  assert.equal((await metricUpload.json()).metrics.gauges, 1);

  const uploadDir = new FormData();
  const contents = '# Runnable Skill\n\nRead the local instructions.';
  uploadDir.append('files', new File([contents], 'SKILL.md'));
  uploadDir.append('paths', 'runnable-skill/SKILL.md');
  uploadDir.append('files', new File(['Instructions for this version'], 'instructions.md'));
  uploadDir.append('paths', 'runnable-skill/references/instructions.md');
  const createdSkill = await fetch(first.origin + projectBase + '/optimization/skills/upload', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Idempotency-Key': 'sync-skill-fixture' }, body: uploadDir,
  });
  assert.equal(createdSkill.status, 201, await createdSkill.clone().text());
  const syncPath = '/ingest/sync/opencode';
  const syncReq = { skillId: 'runnable-skill', version: '1' };
  const [syncStatus, synced] = await json(second, syncPath, 'POST', syncReq);
  assert.equal(syncStatus, 200, JSON.stringify(synced));
  assert.deepEqual(await json(first, syncPath, 'POST', syncReq), [200, synced]);
  assert.deepEqual(synced, { success: true, ...syncReq });
  const syncOwner = createHash('sha256').update(JSON.stringify([project, project, 'observation-api'])).digest('hex');
  const synchronized = join(env.OBSERVATION_OPENCODE_SKILL_DIRECTORY, syncOwner, syncReq.skillId);
  assert.equal(await readFile(join(synchronized, 'SKILL.md'), 'utf8'), contents);
  assert.equal(await readFile(join(synchronized, 'references/instructions.md'), 'utf8'), 'Instructions for this version');

  const removalId = 'e1'.repeat(16);
  const preservedId = 'e2'.repeat(16);
  const childSpanId = 'b6'.repeat(8);
  const original = { resourceSpans: [{ scopeSpans: [{ spans: [
    { ...span(rootSpanId, 'Remove one trace', undefined, 3000000, [attr('agent.name', 'delete-fixture')]), traceId: removalId },
    { ...span(childSpanId, 'Remove child first', rootSpanId, 1500000, [attr('kind', 'agent')]), traceId: removalId },
    { ...span('b7'.repeat(8), 'Child evidence', childSpanId, 1200000, [attr('kind', 'tool')]), traceId: removalId },
    { ...span(rootSpanId, 'Preserve mixed receipt sibling', undefined, 3000000, [attr('agent.name', 'keep-fixture')]), traceId: preservedId },
  ] }] }] };
  const [removalStatus, mixed] = await json(first, '/traces', 'POST', original);
  assert.equal(removalStatus, 202, JSON.stringify(mixed));
  for (let attempt = 0; attempt < 40; attempt++) {
    if ((await read(second, '/trace-batches/' + mixed.receiptId)).state === 'indexed') break;
    await delay(100);
  }
  const raw = await fetch(first.origin + base + '/trace-batches/' + mixed.receiptId + '/raw',
    { headers: { Authorization: 'Bearer ' + token } });
  assert.equal(raw.status, 200, await raw.clone().text());
  const removal = await json(second, '/data', 'DELETE', { executionId: removalId + ':' + childSpanId });
  assert.deepEqual(removal, [200, { success: true, count: 1 }]);
  assert.equal((await read(first, '/traces/' + removalId)).spans.length, 1);
  assert.equal((await read(first, '/traces/' + preservedId)).spans.length, 1);
  const deniedResult = await fetch(second.origin + base + '/trace-batches/' + mixed.receiptId + '/raw',
    { headers: { Authorization: 'Bearer ' + token } });
  assert.equal(deniedResult.status, 404, await deniedResult.clone().text());
  const agents = (await read(first, '/agents')).items;
  const deletable = agents.find(agent => agent.name === 'delete-fixture');
  assert.ok(deletable);
  assert.deepEqual(await json(second, '/agents/' + deletable.id, 'DELETE'), [200, { deletedTraces: 1 }]);
  assert.equal((await json(first, '/traces/' + removalId))[0], 404);
  assert.equal((await json(first, '/traces/' + preservedId))[0], 200);
  const blocked = await json(first, '/traces', 'POST', original);
  assert.equal(blocked[0], 409, JSON.stringify(blocked[1]));
  assert.equal(blocked[1].code, 'OBSERVATION_TRACE_DELETED');
  const pgMetrics = new pg.Client({ connectionString: env.OBS_DATABASE_URL });
  await pgMetrics.connect();
  try {
    for (let attempt = 0; attempt < 40; attempt++) {
      const { rows } = await pgMetrics.query('SELECT count(*)::int AS waiting FROM observation_trace_deletions WHERE project_id=$1 AND purged_at IS NULL', [project]);
      if (rows[0].waiting === 0) break;
      if (attempt === 39) assert.fail('ClickHouse deletion worker did not finish\n' + first.log() + '\n' + second.log());
      await delay(150);
    }
  } finally { await pgMetrics.end(); }

  const more = Array.from({ length: 2_005 }, (_, cursor) => ({
    traceId: 'cc' + cursor.toString(16).padStart(30, '0'), spanId: 'fa'.repeat(8),
    name: cursor >= 2_002 ? 'timeline-capacity-marker' : 'bulk observation',
    startTimeUnixNano: String(startTime + BigInt(cursor + 1) * 1_000_000n),
    endTimeUnixNano: String(startTime + BigInt(cursor + 11) * 1_000_000n),
    attributes: [attr('agent.name', 'capacity-agent'), attr('agent_insight.framework', 'capacity-platform'), attr('tokens', cursor + 1)],
  }));
  const [bulkStatus, bulk] = await json(first, '/traces', 'POST', { resourceSpans: [{ scopeSpans: [{ spans: more }] }] });
  assert.equal(bulkStatus, 202, JSON.stringify(bulk));
  let bulkReady = false;
  for (let attempt = 0; attempt < 80; attempt++) {
    const index = await read(second, '/trace-batches/' + bulk.receiptId);
    if (index.state === 'indexed') { bulkReady = true; break; }
    assert.notEqual(index.state, 'failed');
    await delay(100);
  }
  assert.ok(bulkReady, 'bulk Trace receipt must be indexed');
  const filtered = '/observation-data?query=timeline-capacity-marker&sort=tokens&dir=desc&limit=2';
  const firstPage = await read(first, filtered);
  assert.deepEqual(firstPage.items.map(item => item.tokens), [2005, 2004]);
  assert.ok(firstPage.nextCursor);
  const nextPage = await read(second, filtered + '&cursor=' + encodeURIComponent(firstPage.nextCursor));
  assert.deepEqual(nextPage.items.map(item => item.tokens), [2003]);
  assert.equal(nextPage.nextCursor, undefined);
  const dashboard = await read(second, '/dashboard/stats?platform=capacity-platform');
  assert.equal(dashboard.health.todayCalls, 2005);
  assert.equal(dashboard.agents.find(agent => agent.name === 'capacity-agent').calls, 2005);
  assert.ok(dashboard.availablePlatforms.includes('capacity-platform'));
  const capacityAgents = await read(first, '/agents?platform=capacity-platform');
  assert.equal(capacityAgents.items.find(agent => agent.name === 'capacity-agent').todayCalls, 2005);
});
