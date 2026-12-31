import { strict as assert } from 'node:assert';
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import { mkdtemp, readFile } from 'node:fs/promises';
import pg from 'pg';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import protobuf from 'protobufjs';
import { require as loadTs } from 'tsx/cjs/api';
import otlpSchema from '../../../packages/core/observation/adapters/otlp-schema.json' with { type: 'json' };

const clickHouseImage = process.env.TEST_CLICKHOUSE_IMAGE ?? 'clickhouse/clickhouse-server:26.8';
const summarySettings = /:24\.8(?:[.@-]|$)/.test(clickHouseImage) ? ' SETTINGS enable_analyzer=0' : '';
const otlp = protobuf.Root.fromJSON(otlpSchema);
const { encodeTraeTrace } = loadTs('../../../extensions/observation/agent-runtimes/trae/src/uploader/otlp.ts', import.meta.url);
const { SpoolReader } = loadTs('../../../extensions/observation/agent-runtimes/trae/src/uploader/spool.ts', import.meta.url);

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
  for (let attempt = 0; attempt < 150; attempt++) {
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

test('ClickHouse filters Jiuwen skill_tool calls by their owning Agent', { timeout: 60_000 }, async () => {
  const { executionFactsSql } = loadTs('../../../packages/core/observation/adapters/clickhouse-browser-facts.ts', import.meta.url);
  const { parseOtlp } = loadTs('../../../packages/core/observation/application/trace-input.ts', import.meta.url);
  const { createCollectorReplay } = loadTs('../../support/observation-collector.ts', import.meta.url);
  const traceId = 'a'.repeat(32);
  const teamId = 'b'.repeat(32);
  const partialId = 'c'.repeat(32);
  const subagentId = 'd'.repeat(32);
  const pendingId = 'e'.repeat(32);
  const loneId = 'f'.repeat(32);
  const countsId = '7'.repeat(32);
  const span = (id, parent, name, fields) => ({
    traceId, spanId: id.repeat(16), parentSpanId: parent?.repeat(16), name,
    startTimeUnixNano: '179444160000000000' + id, endTimeUnixNano: '1794441600150000000',
    attributes: Object.entries({ 'service.name': 'jiuwenswarm-agent', ...fields }).map(([key, stringValue]) => ({ key, value: { stringValue } })),
  });
  const loader = (id, parent, skill, subject) => span(id, parent, 'execute_tool skill_tool', {
    ...subject,
    'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'skill_tool',
    'gen_ai.tool.call.arguments': JSON.stringify({ skill_name: skill }), 'gen_ai.tool.call.result': '{"success":true}',
  });
  const replay = createCollectorReplay();
  const leader = { 'openjiuwen.execution.subject.id': 'leader', 'openjiuwen.execution.subject.kind': 'team_leader' };
  const member = { 'openjiuwen.execution.subject.id': 'm', 'openjiuwen.execution.subject.kind': 'team_member' };
  const runtime = { 'gen_ai.agent.id': 'member-runtime' };
  const shared = { 'gen_ai.agent.id': 'shared-runtime' };
  const team = [
    span('1', undefined, 'Leader', { 'gen_ai.operation.name': 'invoke_agent', ...leader }),
    span('2', '1', 'Member', { 'gen_ai.operation.name': 'invoke_agent', ...member, ...runtime, 'gen_ai.agent.name': 'reporter' }),
    loader('3', '1', 'xlsx', { ...member, ...shared }),
    loader('4', '2', 'annual report', { ...leader, ...shared }),
    loader('5', '1', 'unresolved', { ...member, 'openjiuwen.execution.subject.id': 'other' }),
    loader('6', '1', 'runtime alias', runtime),
    span('7', '1', 'step', { kind: 'chain', ...member }),
    span('8', '7', 'nested step', { kind: 'chain' }),
    loader('9', '8', 'inherited', shared),
    { ...span('a', '1', 'iteration', { ...leader, 'gen_ai.agent.name': 'Release Leader' }), startTimeUnixNano: '1794441600000000010' },
  ].map(item => ({ ...item, traceId: teamId }));
  // The member was declared by a step but has no indexed execution row of its own.
  const partial = [
    span('1', undefined, 'Leader', { 'gen_ai.operation.name': 'invoke_agent', ...leader }),
    span('2', '1', 'step', { kind: 'chain', ...member, ...runtime }),
    loader('3', '2', 'inherited'), loader('4', '1', 'runtime alias', runtime),
    loader('5', '1', 'annual report'),
  ].map(item => ({ ...item, traceId: partialId }));
  const subagent = [
    span('1', undefined, 'main', { 'gen_ai.operation.name': 'invoke_agent', ...leader,
      'openjiuwen.execution.subject.kind': 'main_agent' }),
    span('2', '1', 'subagent', { 'gen_ai.operation.name': 'invoke_agent', ...member, ...runtime,
      'openjiuwen.execution.subject.kind': 'subagent' }),
    loader('3', '1', 'xlsx', runtime),
    span('4', '1', 'iteration', { 'openjiuwen.execution.subject.kind': 'main_agent',
      'openjiuwen.execution.subject.id': 'leader', 'gen_ai.agent.name': 'Order Agent' }),
  ].map(item => ({ ...item, traceId: subagentId }));
  const packet = { resourceSpans: [{ scopeSpans: [{ spans: [
    span('1', undefined, 'main', { 'gen_ai.operation.name': 'invoke_agent' }), loader('2', '1', 'xlsx'),
    span('3', '1', 'member', { 'gen_ai.operation.name': 'invoke_agent' }), span('4', '3', 'step', { kind: 'chain' }),
    loader('5', '4', 'annual report'), loader('6', '4', 'annual report'),
    span('7', '4', 'download', { 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'download' }),
    ...team, ...partial, ...subagent,
    ...[
      span('1', undefined, 'main', { 'gen_ai.operation.name': 'invoke_agent', toolCallErrorCount: '2' }),
      span('2', '1', 'member', { 'gen_ai.operation.name': 'invoke_agent', toolCallCount: '2', toolCallErrorCount: '2' }),
      { ...loader('3', '2', 'xlsx'), status: { code: 2 } },
      { ...span('4', '2', 'lookup', { 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'lookup' }), status: { code: 2 } },
    ].map(item => ({ ...item, traceId: countsId })),
    ...[
      span('1', undefined, 'main', { 'gen_ai.operation.name': 'invoke_agent' }),
      loader('2', '9', 'missing parent'), span('3', '9', 'step', { kind: 'chain' }),
      loader('4', '3', 'missing ancestor'), loader('5', '1', 'connected'),
      span('6', '9', 'read_file', { 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'read_file' }),
    ].map(item => ({ ...item, traceId: pendingId })),
    { ...loader('2', '9', 'waiting for root'), traceId: loneId },
  ] }] }] };
  await replay.ingest('traces', packet);
  const executions = (await replay.read()).flatMap(result => result.executions);
  // Storage receives the original parents, before the detail view reconstructs the team.
  const rows = parseOtlp(packet).map(item =>
    `('${item.traceId}','${item.spanId}',base64Decode('${Buffer.from(JSON.stringify(item)).toString('base64')}'))`);
  const sql = `
    CREATE TABLE observation_spans (project_id String DEFAULT 'fixture', trace_id String DEFAULT '${traceId}',
      receipt_id String DEFAULT 'batch', sequence_id UInt64 DEFAULT 1, span_id String, span_json String) ENGINE=Memory;
    CREATE TABLE published (trace_id String, receipt_id String) ENGINE=Memory;
    CREATE TABLE deletions (trace_id String, span_id String) ENGINE=Memory;
    CREATE TABLE overlays (execution_id String, query_text Nullable(String), label Nullable(String), final_result Nullable(String),
      state Nullable(String), score Nullable(Float64)) ENGINE=Memory;
    CREATE TABLE ras_faults (task_id String) ENGINE=Memory;
    CREATE TABLE langfuse_summary_attributes (trace_key String, span_key String, attributes_json String) ENGINE=Memory;
    INSERT INTO published VALUES ${[traceId, teamId, partialId, subagentId, pendingId, loneId, countsId].map(id => "('" + id + "', 'batch')").join(',')};
    INSERT INTO observation_spans (trace_id, span_id, span_json) VALUES ${rows.join(',')};
    ${executionFactsSql(true)}
    SELECT execution_key, agent_name, agents, skills, has(skills,'xlsx') AS workbook, has(skills,'annual report') AS annual,
      toUInt32(tool_count) AS tools_count, toUInt32(tool_error_count) AS errors FROM facts ORDER BY execution_key${summarySettings} FORMAT JSONEachRow;`;
  const output = execFileSync('docker', ['run', '--rm', '--network', 'none', '-i', '--entrypoint', 'clickhouse',
    clickHouseImage, 'local', '--max_threads=1', '--param_project=fixture',
    '--multiquery'], { input: sql, encoding: 'utf8', timeout: 55_000 });
  const facts = output.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(facts.filter(row => row.execution_key.startsWith(countsId))
    .map(row => [row.tools_count, row.errors]), [[1, 1], [2, 2]]);
  const names = key => facts.find(row => row.execution_key === key);
  assert.deepEqual(names(teamId).agents.sort(), ['Release Leader', 'reporter']);
  assert.equal(names(teamId).agent_name, 'Release Leader');
  assert.equal(names(teamId + ':' + '2'.repeat(16)).agent_name, 'reporter');
  assert.equal(names(subagentId).agent_name, 'Order Agent');
  assert.equal(names(partialId).agent_name, 'jiuwenswarm-agent');
  assert.deepEqual(facts.filter(row => !row.execution_key.startsWith(countsId)).map(({ errors, agent_name, agents, ...row }) => row), [
    { execution_key: traceId, skills: ['xlsx'], workbook: 1, annual: 0, tools_count: 1 },
    { execution_key: traceId + ':' + '3'.repeat(16), skills: ['annual report'], workbook: 0, annual: 1, tools_count: 1 },
    { execution_key: teamId, skills: ['annual report'], workbook: 0, annual: 1, tools_count: 0 },
    { execution_key: teamId + ':' + '2'.repeat(16), skills: ['xlsx', 'runtime alias', 'inherited'], workbook: 1, annual: 0, tools_count: 0 },
    { execution_key: partialId, skills: ['annual report'], workbook: 0, annual: 1, tools_count: 0 },
    { execution_key: subagentId, skills: [], workbook: 0, annual: 0, tools_count: 0 },
    { execution_key: subagentId + ':' + '2'.repeat(16), skills: ['xlsx'], workbook: 1, annual: 0, tools_count: 0 },
    { execution_key: pendingId, skills: ['connected'], workbook: 0, annual: 0, tools_count: 1 },
    { execution_key: loneId, skills: [], workbook: 0, annual: 0, tools_count: 0 },
  ]);
  for (const fact of facts) {
    const execution = executions.find(row => row.executionId === fact.execution_key);
    assert.deepEqual(fact.skills, execution.skills);
    assert.equal(fact.tools_count, execution.toolCallCount);
    assert.equal(fact.errors, execution.toolCallErrorCount);
  }
});

test('ClickHouse rejects ambiguous or pending Jiuwen Skill owners', { timeout: 60_000 }, async t => {
  const { executionFactsSql } = loadTs('../../../packages/core/observation/adapters/clickhouse-browser-facts.ts', import.meta.url);
  const { parseOtlp } = loadTs('../../../packages/core/observation/application/trace-input.ts', import.meta.url);
  const { createCollectorReplay } = loadTs('../../support/observation-collector.ts', import.meta.url);
  const { findDebugEvidence } = loadTs('../../../packages/core/diagnosis/application/trace-diagnosis-evidence.ts', import.meta.url);
  const { executionProjection } = loadTs('../../../packages/core/observation/application/indexed-observation.ts', import.meta.url);
  const member = { 'openjiuwen.execution.subject.kind': 'team_member', 'openjiuwen.execution.subject.id': 'm' };
  const span = (id, parent, name, attributes) => ({
    spanId: id.repeat(16), parentSpanId: parent?.repeat(16), name,
    startTimeUnixNano: '179444160000000000' + id, endTimeUnixNano: '1794441600150000000',
    attributes: Object.entries(attributes).map(([key, stringValue]) => ({ key, value: { stringValue } })),
  });
  const leader = withId => span('1', undefined, 'Leader', { 'gen_ai.operation.name': 'invoke_agent',
    'openjiuwen.execution.subject.kind': 'team_leader', ...(withId && { 'openjiuwen.execution.subject.id': 'leader' }) });
  const agent = id => span(id, '1', 'Member ' + id, { 'gen_ai.operation.name': 'invoke_agent', ...member });
  const load = (parent, subject) => span('4', parent, 'execute_tool skill_tool', {
    'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'skill_tool', ...subject,
    'skill.name': 'xlsx', 'skill.version': 'v2',
    'gen_ai.tool.call.arguments': '{"skill_name":"xlsx"}', 'gen_ai.tool.call.result': '{"success":true}',
  });
  const cases = [
    ['duplicate member ID', [leader(true), agent('2'), agent('3'), load('1', member)], [[], [], []]],
    ['missing member execution', [leader(false), load('1', member)], [[]]],
    ['unresolved ancestor', [leader(false), span('2', '1', 'step', { kind: 'chain', ...member }), load('2')], [[]]],
    ['unknown subject above loader', [leader(true), agent('2'),
      span('3', '1', 'step', { kind: 'chain', 'openjiuwen.execution.subject.id': 'unknown' }), load('3')], [[], []]],
    ['member arrived before leader ID', [leader(false), agent('2'), load('1', member)], [[], ['xlsx']]],
    ['unique member', [leader(true), agent('2'), load('1', member)], [[], ['xlsx']]],
  ].map(([name, spans, skills], i) => ({ name, spans, skills, traceId: String(i + 1).repeat(32) }));
  const packet = { resourceSpans: [{ resource: { attributes: [
    { key: 'service.name', value: { stringValue: 'jiuwenswarm-agent' } },
  ] }, scopeSpans: [{ spans: cases.flatMap(({ spans, traceId }) => spans.map(item => ({ ...item, traceId }))) }] }] };
  const replay = createCollectorReplay();
  await replay.ingest('traces', packet);
  const results = await replay.read();
  const executions = results.flatMap(result => result.executions);
  const rows = parseOtlp(packet).map(item =>
    `('${item.traceId}','${item.spanId}',base64Decode('${Buffer.from(JSON.stringify(item)).toString('base64')}'))`);
  const sql = `
    CREATE TABLE observation_spans (project_id String DEFAULT 'fixture', trace_id String, receipt_id String DEFAULT 'batch',
      sequence_id UInt64 DEFAULT 1, span_id String, span_json String) ENGINE=Memory;
    CREATE TABLE published (trace_id String, receipt_id String) ENGINE=Memory;
    CREATE TABLE deletions (trace_id String, span_id String) ENGINE=Memory;
    CREATE TABLE overlays (execution_id String, query_text Nullable(String), label Nullable(String), final_result Nullable(String),
      state Nullable(String), score Nullable(Float64)) ENGINE=Memory;
    CREATE TABLE ras_faults (task_id String) ENGINE=Memory;
    CREATE TABLE langfuse_summary_attributes (trace_key String, span_key String, attributes_json String) ENGINE=Memory;
    INSERT INTO published VALUES ${cases.map(({ traceId }) => "('" + traceId + "', 'batch')").join(',')};
    INSERT INTO observation_spans (trace_id, span_id, span_json) VALUES ${rows.join(',')};
    ${executionFactsSql(true)}
    SELECT execution_key, skills FROM facts ORDER BY execution_key${summarySettings} FORMAT JSONEachRow;`;
  const output = execFileSync('docker', ['run', '--rm', '--network', 'none', '-i', '--entrypoint', 'clickhouse',
    clickHouseImage, 'local', '--max_threads=1', '--param_project=fixture',
    '--multiquery'], { input: sql, encoding: 'utf8', timeout: 55_000 });
  const facts = output.trim().split('\n').map(line => JSON.parse(line));
  for (const { name, skills, traceId } of cases) {
    const expected = skills.map((list, i) => [i ? traceId + ':' + String(i + 1).repeat(16) : traceId, list]);
    await t.test(name + ' in ClickHouse', () => {
      assert.deepEqual(facts.filter(row => row.execution_key.startsWith(traceId)).map(row => [row.execution_key, row.skills]), expected);
    });
    await t.test(name + ' in Skill verification', () => {
      const { detail } = results.find(row => row.detail.traceId === traceId);
      for (const [executionId, names] of expected) {
        const evidence = findDebugEvidence(detail, executionId, [], executionProjection);
        assert.deepEqual(evidence.skill, names.length ? { name: 'xlsx', version: 2 } : undefined);
      }
    });
    await t.test(name + ' in detail', () => {
      assert.deepEqual(executions.filter(row => row.executionId.startsWith(traceId)).map(row => [row.executionId, row.skills]).sort(), expected);
    });
  }
});

test('ClickHouse keeps business-only FastAPI batches when rebuilding Jiuwen summaries', () => {
  const { jiuwenHttpSpanSql } = loadTs('../../../packages/core/observation/adapters/jiuwen-otlp.ts', import.meta.url);
  // Historical rows must exercise the SQL filter even if today's OTLP parser would discard them.
  const cases = [
    ...['tool', 'llm', 'skill', 'task', 'execute_tool', 'execute_skill', 'invoke_agent', 'execute_agent'].map(kind => [{ kind }, true]),
    [{ role: 'user', content: 'question' }, true], [{ role: 'assistant', output: 'answer' }, true],
    [{ role: 'human', input: 'query' }, true], [{ role: 'system', content: 'policy' }, true],
    [{ kind: 'tool', 'http.method': 'POST' }, true], [{ role: 'user', content: ' \t' }, false],
    [{ kind: 'server', input: 'query', output: 'ok' }, false], [{ role: 'admin', content: 'projects' }, false],
    [{ role: 'assistant' }, false], [{ role: 'user', content: '\u3000' }, false], [{ role: 'user', content: 1 }, false], [{}, false],
  ];
  const rows = cases.map(([fields]) => JSON.stringify({ attributes: JSON.stringify({
    'agent_insight.source': 'otlp', 'service.name': 'jiuwenswarm', ...fields,
  }) }));
  const query = `SELECT NOT ${jiuwenHttpSpanSql('attributes', "'FastAPI.endpoint'")} FROM table FORMAT TSV`;
  const output = execFileSync('docker', ['run', '--rm', '--network', 'none', '-i', '--entrypoint', 'clickhouse',
    clickHouseImage, 'local', '--max_threads=1', '--structure', 'attributes String', '--input-format', 'JSONEachRow',
    '--query', query], { input: rows.join('\n') + '\n', encoding: 'utf8', timeout: 55_000 });
  assert.deepEqual(output.trim().split('\n').map(Number), cases.map(([, keep]) => Number(keep)));
});

test('real observation search, shared tags and measured fleet data work on PostgreSQL and ClickHouse', { timeout: 160_000 }, async t => {
  const project = 'default';
  const stack = 'observation-indexed-' + randomUUID().slice(0, 12);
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
  const composeEnv = { ...process.env, TEST_TRANSACTION_PORT: '', TEST_ANALYTICAL_PORT: '' };
  const compose = (...args) => execFileSync('docker', ['compose', '-p', stack, '-f', 'deploy/compose/observation-acceptance.yaml',
    '--profile', 'postgresql', ...args], { cwd: root, env: composeEnv, encoding: 'utf8', timeout: 90_000 });
  t.after(() => compose('down', '-v', '--timeout', '3'));
  compose('up', '-d', '--wait', '--wait-timeout', '75', 'postgresql', 'clickhouse');

  const selectEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.includes('_MOCK')));
  const env = { ...selectEnv,
    POSTGRESQL_URL: 'postgresql://omm@' + compose('port', 'postgresql', '5432').trim() + '/postgres',
    CLICKHOUSE_URL: 'http://' + compose('port', 'clickhouse', '8123').trim(),
    CLICKHOUSE_DATABASE: 'default', CLICKHOUSE_USER: '', CLICKHOUSE_PASSWORD: '',
    PROJECT_ID: project, PLATFORM_BOOTSTRAP_TOKEN: token, API_HOST: '127.0.0.1', PLATFORM_LOG_DIRECTORY: '',
    AGENT_INSIGHT_TRUSTED_PROXY_HEADER: '', AGENT_INSIGHT_TRUSTED_PROXY_ADDRESSES: '',
    OBSERVATION_LANGFUSE_PUBLIC_KEY: project + '-collector',
    OBSERVATION_LANGFUSE_SECRET_KEY: randomUUID() + randomUUID(),
    OBSERVATION_OPENCODE_SKILL_DIRECTORY: await mkdtemp(join(tmpdir(), 'agent-insight-opencode-sync-st-')),
    PLATFORM_SETTINGS_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    PLATFORM_ARTIFACT_DIRECTORY: await mkdtemp(join(tmpdir(), 'agent-insight-observation-indexed-st-')),
  };
  execFileSync('node', ['--import', 'tsx', 'apps/server/src/bootstrap/migrate-observation.ts'], { cwd: root, env, timeout: 30_000 });
  const [first, second] = await Promise.all([start(t, { ...env, AGENT_INSIGHT_USAGE_ENABLED: '0',
    AGENT_INSIGHT_TRUSTED_PROXY_HEADER: 'x-forwarded-for', AGENT_INSIGHT_TRUSTED_PROXY_ADDRESSES: '127.0.0.1' }),
    start(t, { ...env, AGENT_INSIGHT_USAGE_ENABLED: '1' })]);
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
  const usage = (target, path, init) => fetch(target.origin + '/v1/access/' + path, {
    ...init, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
  });
  assert.deepEqual(await (await usage(first, 'admin/usage/access')).json(), { enabled: false, isAdmin: true });
  assert.deepEqual(await (await usage(second, 'admin/usage/access')).json(), { enabled: true, isAdmin: true });
  assert.equal((await usage(first, 'admin/usage/summary')).status, 404);
  assert.equal((await usage(second, 'admin/usage/summary')).status, 200);
  const event = { eventId: 'disabled-usage-event', featureKey: 'trace', eventKey: 'search' };
  assert.deepEqual(await (await usage(first, 'usage/events', { method: 'POST', body: JSON.stringify({ events: [event] }) })).json(),
    { accepted: 0, dropped: 0 });
  assert.deepEqual((await read(first, '/observation-data')).items, []);
  assert.deepEqual(await read(first, '/tags'), { items: [] });
  const traceId = 'a9'.repeat(16);
  const projectBase = '/v1/projects/' + project;
  const agentVersionRoute = projectBase + '/evaluation/agent-versions';
  const identity = { platform: 'opencode', agentName: 'Test Agent & Tools' };
  const versionQuery = '?' + new URLSearchParams(identity);
  const versionHeaders = { Authorization: 'Bearer ' + token };
  async function versionRequest(target, status, key, note) {
    const response = await fetch(target.origin + agentVersionRoute + (key ? '' : versionQuery), key ? {
      method: 'POST', headers: { ...versionHeaders, 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify({ ...identity, note }),
    } : { headers: versionHeaders });
    const value = await response.json();
    assert.equal(response.status, status, JSON.stringify(value));
    return value;
  }
  assert.equal((await fetch(second.origin + agentVersionRoute + versionQuery)).status, 401);
  assert.deepEqual((await versionRequest(first, 200)).versions.map(version => version.revision), ['1']);
  const [firstVersion, retryVersion] = await Promise.all([
    versionRequest(first, 201, 'agent-version-st-1', 'Prompts changed'),
    versionRequest(second, 201, 'agent-version-st-1', 'Prompts changed'),
  ]);
  assert.deepEqual(firstVersion, retryVersion);
  assert.equal(firstVersion.revision, '2');
  const collision = await versionRequest(second, 409, 'agent-version-st-1', 'Other change');
  assert.equal(collision.code, 'AGENT_EVALUATION_VERSION_KEY_CONFLICT');
  assert.equal(typeof collision.error_id, 'string');
  const declarations = await Promise.all([
    versionRequest(first, 201, 'agent-version-st-2', 'Tool added'),
    versionRequest(second, 201, 'agent-version-st-3', 'Prompt edited'),
  ]);
  assert.deepEqual(declarations.map(version => version.revision).sort(), ['3', '4']);
  const history = await versionRequest(second, 200);
  assert.deepEqual(history.versions.map(version => version.revision), ['4', '3', '2', '1']);
  assert.equal(history.versions[2].note, 'Prompts changed');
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
    span(rootSpanId, 'Inspect release evidence', undefined, 900_000_000, [
      attr('gen_ai.conversation.id', 'release-42'), attr('skill.name', 'release-review'),
      { key: 'skills', value: { arrayValue: { values: [{ stringValue: 'release-review' }, { stringValue: 'release-review' }] } } },
    ]),
    span('b2'.repeat(8), 'Summarize', rootSpanId, 200_000_000, [attr('gen_ai.operation.name', 'chat'),
      attr('gen_ai.response.model', 'recorded-model'), attr('gen_ai.usage.input_tokens', 12), attr('gen_ai.usage.output_tokens', 8)]),
    span('b3'.repeat(8), 'Read build report', rootSpanId, 110_000_000, [attr('gen_ai.operation.name', 'execute_tool'), attr('gen_ai.tool.name', 'read-build-report'), attr('gen_ai.tool.call.id', 'release-read')]),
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
  const { filterOptions } = await read(second, '/observation-data?summary=statistics&includeFilterOptions=true&scope=all');
  assert.ok(filterOptions.frameworks.includes('opencode'), JSON.stringify(filterOptions));
  assert.ok(filterOptions.agents.length > 0);
  assert.ok(Array.isArray(filterOptions.users));
  assert.deepEqual(await read(second, '/observation-data?facet=values&column=skill&query=release%20evidence&limit=1'),
    { values: [{ value: 'release-review', count: 1 }] });
  assert.deepEqual(await read(first, '/observation-data?facet=values&column=subagentType&query=release%20evidence'), { values: [] });
  const filteredStats = await read(second, '/observation-data?summary=statistics&scope=main&limit=1&query=release%20evidence');
  assert.deepEqual(filteredStats, { total: 1, failedCount: 0, avgLatencyMs: 900, toolErrorRate: 0 });
  assert.deepEqual(await read(first, '/observation-data?summary=statistics&query=absent-record'),
    { total: 0, failedCount: 0, avgLatencyMs: 0, toolErrorRate: 0 });
  assert.equal((await read(first, '/observation-data?summary=statistics&scope=subagent')).total, 0);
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
  const rasTime = Date.now();
  const traceAnchor = { call_id: 'release-read', channel: 'tool_call' };
  const example = { taskId: 'release-42', deliveryId: 'tool-error', type: 'anomaly', anomalyKind: 'tool-timeout',
    severity: 'high', summary: 'Build report request timed out', ts: new Date(rasTime).toISOString(),
    payload: { trace_anchor: traceAnchor, actions: [{ type: 'retry', message: 'Read the report again' }] } };
  const [writeA, writeB] = await Promise.all([json(first, ras, 'POST', example), json(second, ras, 'POST', example)]);
  assert.equal(writeA[0], 200, JSON.stringify(writeA[1]));
  assert.equal(writeB[0], 200, JSON.stringify(writeB[1]));
  assert.deepEqual([writeA[1].written, writeB[1].written].sort(), [0, 1]);
  assert.deepEqual(writeA[1].ids, writeB[1].ids);
  assert.equal((await json(first, ras, 'POST', { ...example, summary: 'Conflicting delivery' }))[0], 409);
  assert.equal((await json(second, ras, 'POST', { events: [
    { taskId: 'release-42', deliveryId: 'restart', type: 'actions', actionTypes: 'retry' },
    { taskId: 'release-42', deliveryId: 'restart-result', type: 'action_result', ts: new Date(rasTime + 1).toISOString(),
      payload: { trace_anchor: traceAnchor, action: 'retry', ok: true } },
  ] }))[0], 200);
  const summary = (await read(first, ras + '?summary=1&taskId=release-42')).byTask['release-42'];
  assert.equal(summary.count, 3);
  assert.equal(summary.recoveryOutcome, 'success');
  assert.equal((await read(second, ras + '?summary=1')).traces[0].executionId, traceId);
  const fault = await read(second, '/executions/' + traceId + '/reliability');
  assert.equal(fault.anomalyCount, 1);
  assert.equal(fault.faults[0].faultType, 'tool-timeout');
  assert.equal(fault.summary.recovered, true);
  assert.deepEqual(fault.markers, [{
    id: writeA[1].ids[0], kind: 'tool-timeout', severity: 'high', summary: example.summary,
    occurredAt: example.ts, anchor: { callId: 'release-read', channel: 'tool_call' },
    actions: [{ type: 'retry', message: 'Read the report again' }],
    results: [{ action: 'retry', occurredAt: new Date(rasTime + 1).toISOString(), ok: true }],
  }]);
  const fleetRas = await read(first, '/fleet/reliability?window=1d');
  assert.equal(fleetRas.kpi.recoveredTraces, 1);
  assert.deepEqual(fleetRas.modes, [{ kind: 'tool-timeout', total: 1, recovered: 1, unrecovered: 0 }]);
  const deleted = await json(first, ras, 'DELETE', { taskId: 'release-42' });
  assert.deepEqual(deleted[1].deleted, { ras: 3, executions: 0, sessions: 0 });
  assert.equal((await read(second, '/traces/' + traceId)).traceId, traceId);

  const langfuse = first.origin + base + '/langfuse/api/public/otel/v1/traces';
  const gzip = gzipSync(JSON.stringify(payload));
  const uploadLangfuse = (secret, secure = true, body = gzip) => fetch(langfuse, { method: 'POST', body, headers: {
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
  const store = new pg.Client({ connectionString: env.POSTGRESQL_URL });
  await store.connect();
  try {
    const saved = (await store.query('SELECT signal_kind,record_count,artifact_ref FROM observation_telemetry_batches WHERE project_id=$1 ORDER BY signal_kind', [project])).rows;
    assert.deepEqual(saved.map(row => [row.signal_kind, row.record_count]), [['logs', 1], ['metrics', 1]]);
    const scope = createHash('sha256').update(JSON.stringify([project, project])).digest('hex');
    const ref = JSON.parse(saved[0].artifact_ref);
    assert.match(ref.id, /^[0-9a-f]{64}$/);
    const storedLog = JSON.parse(await readFile(join(env.PLATFORM_ARTIFACT_DIRECTORY, scope, ref.id), 'utf8'));
    assert.equal(storedLog.resourceLogs[0].scopeLogs[0].logRecords[0].body.stringValue, 'Readback sample');
    const metricRef = JSON.parse(saved[1].artifact_ref);
    const storedMetric = JSON.parse(await readFile(join(env.PLATFORM_ARTIFACT_DIRECTORY, scope, metricRef.id), 'utf8'));
    assert.equal(storedMetric.resourceMetrics[0].scopeMetrics[0].metrics[0].gauge.dataPoints[0].asInt, '2');
  } finally {
    await store.end();
  }

  const frameworkBase = '/ingest/upload';
  const frameworkStart = Date.now() - 3_000;
  const taskId = 'opencode-recorded-task';
  const openCodeTrace = 'b3'.repeat(16);
  const rootId = 'c3'.repeat(8);
  const openCodeSpan = (id, name, offset, endOffset, attributes, parentSpanId) => ({
    traceId: openCodeTrace, spanId: id, parentSpanId, name,
    startTimeUnixNano: String(BigInt(frameworkStart + offset) * 1000000n),
    endTimeUnixNano: String(BigInt(frameworkStart + endOffset) * 1000000n),
    attributes: [attr('task.id', taskId), ...attributes.map(([key, value]) => attr(key, value))],
  });
  const exportOpenCode = spans => ({ resourceSpans: [{ resource: { attributes: [attr('service.name', 'opencode')] },
    scopeSpans: [{ spans }] }] });
  const live = openCodeSpan('c4'.repeat(8), 'execution.started', 0, 0,
    [['executionStatus', 'in_progress'], ['input', 'Read the build evidence']], rootId);
  const tool = openCodeSpan('c5'.repeat(8), 'read', 50, 500,
    [['gen_ai.operation.name', 'execute_tool'], ['gen_ai.tool.name', 'read'], ['gen_ai.tool.call.id', 'evidence-tool'], ['gen_ai.tool.call.result', 'ok']], rootId);
  const otlpPath = '/otlp/v1/traces';
  assert.equal((await json(first, otlpPath, 'POST', exportOpenCode([tool])))[0], 200);
  const readFramework = async verify => {
    for (let attempt = 0; attempt < 50; attempt++) {
      const [status, value] = await json(second, '/traces/' + openCodeTrace);
      if (status === 200 && verify(value)) return value;
      await delay(100);
    }
    throw new Error('Uploaded OpenCode Trace did not become readable.');
  };
  const earlyChild = await readFramework(detail => detail.spans.some(item => item.spanId === tool.spanId));
  assert.equal(earlyChild.status, 'running');
  assert.equal((await read(first, '/observation-data?taskId=' + taskId)).items[0].traceStatus, 'running');
  assert.equal((await json(first, otlpPath, 'POST', exportOpenCode([live])))[0], 200);
  const partial = await readFramework(detail => detail.spans.some(item => item.spanId === live.spanId));
  assert.equal(partial.status, 'running');
  const [retiredStatus, retired] = await json(first, frameworkBase, 'POST', { task_id: taskId, framework: 'opencode', interactions: [] });
  assert.equal(retiredStatus, 400);
  assert.equal(retired.code, 'OBSERVATION_OPENCODE_USE_OTLP');
  assert.equal((await json(first, '/ingest/opencode/session-complete', 'POST', { task_id: taskId }))[0], 404);

  const ended = openCodeSpan(rootId, 'Read the build evidence', 0, 1000,
    [['gen_ai.operation.name', 'invoke_agent'], ['agent.name', 'framework-agent'], ['output', 'Evidence reviewed'], ['traceStatus', 'success']]);
  assert.equal((await json(second, otlpPath, 'POST', exportOpenCode([ended, tool])))[0], 200);
  const frameworkDetail = await readFramework(detail => detail.status === 'success');
  assert.deepEqual(new Set(frameworkDetail.spans.map(item => item.spanId)), new Set([rootId, live.spanId, tool.spanId]));
  const frameworkRows = await read(first, '/observation-data?taskId=' + taskId);
  assert.equal(frameworkRows.items[0].output, 'Evidence reviewed');
  assert.equal(frameworkRows.items[0].latencyMs, 1_000);
  const frameworkSession = await read(first, '/session?executionId=' + openCodeTrace);
  assert.equal(frameworkSession.traceNodes.find(item => item.kind === 'execute_tool')?.attributes['gen_ai.tool.name'], 'read');

  const contextBody = { sessionId: 'observed-claude-task', items: [{ kind: 'system_prompt', text: 'Recorded context evidence' }] };
  const otlpValue = value => typeof value === 'string' ? { stringValue: value } :
    Array.isArray(value) ? { arrayValue: { values: value.map(otlpValue) } } : {
      kvlistValue: { values: Object.entries(value).map(([key, item]) => ({ key, value: otlpValue(item) })) },
    };
  for (const method of ['POST', 'OPTIONS']) {
    assert.equal((await json(first, '/ingest/claude/context', method, contextBody))[0], 404);
  }
  const contextLogs = { resourceLogs: [{
    resource: { attributes: [{ key: 'service.name', value: otlpValue('claude-code') }] },
    scopeLogs: [{ logRecords: [{ eventName: 'agent_insight.claude.context', body: otlpValue(contextBody),
      attributes: [{ key: 'session.id', value: otlpValue(contextBody.sessionId) }] }] }],
  }] };
  for (const instance of [first, second]) {
    const [status, reply] = await json(instance, '/otlp/v1/logs', 'POST', contextLogs);
    assert.equal(status, 200, JSON.stringify(reply));
  }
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
  const prompts = contextTrace.spans.filter(item => item.attributes['agent_insight.framework.context_kind'] === 'system_prompt');
  assert.deepEqual(prompts.map(item => item.attributes.context.text), ['Recorded context evidence']);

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
  const taskBinding = { collaborationId: report.collaborationId, sessionId: 'reviewer', traceSessionId: taskId };
  assert.equal((await json(first, bindRoute, 'POST', taskBinding))[0], 201);
  assert.equal((await json(second, '/collaborations/relink', 'POST', { collaborationId: report.collaborationId }))[1].status, 'pending');
  assert.equal((await json(second, bindRoute, 'POST', directBinding))[0], 201);
  const graph = await read(first, graphRoute);
  assert.equal(graph.resolutionComplete, true);
  assert.deepEqual(graph.nodes.map(node => [node.sessionId,node.traceId]), [['reviewer',openCodeTrace],['observer',traceId]]);
  const step = frameworkDetail.spans.find(item => item.attributes['gen_ai.tool.call.id'] === 'evidence-tool');
  assert.deepEqual(graph.events[0].fromAnchor, { status: 'confirmed', spanId: step.spanId });
  assert.equal((await read(second, '/collaborations')).items[0].eventCount, 1);
  assert.equal((await json(first, '/collaborations/relink', 'POST', { collaborationId: report.collaborationId }))[1].status, 'resolved');
  assert.equal((await json(first, graphRoute, 'GET', undefined, 'foreign'))[0], 403);

  let exportTarget = first;
  const intake = createHttpServer((req, res) => {
    if (req.method !== 'POST' || !/^\/v1\/projects\/default\/observation\/otlp\/v1\/(traces|logs|metrics)$/.test(req.url)) {
      res.writeHead(404, { 'Content-Type': 'application/json' }).end('{}');
      return;
    }
    const forwarded = httpRequest(new URL(req.url, exportTarget.origin), { method: req.method, headers: req.headers }, reply => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    });
    forwarded.on('error', () => res.writeHead(502).end());
    req.pipe(forwarded);
  });
  await new Promise(resolve => intake.listen(0, '127.0.0.1', resolve));
  t.after(() => { intake.closeAllConnections(); return new Promise(resolve => intake.close(resolve)); });
  const intakeUrl = 'http://127.0.0.1:' + intake.address().port;
  const applicationLog = async (name, body) => {
    return fetch(intakeUrl + base + '/otlp/v1/logs', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ resourceLogs: [{
        resource: { attributes: [{ key: 'service.name', value: otlpValue('mcts-xgovernor') }] },
        scopeLogs: [{ logRecords: [{ eventName: 'agent_insight.collaboration.' + name, body: otlpValue(body) }] }],
      }] }),
    });
  };
  assert.equal((await json({ origin: intakeUrl }, eventRoute, 'POST', report))[0], 404);
  const otlpGraphId = 'reported-by-otlp';
  const otlpEvent = { ...report, collaborationId: otlpGraphId, observedAt: '2026-01-01T12:00:00.000Z' };
  for (const [name, body] of [
    ['event', otlpEvent], ['session', { ...taskBinding, collaborationId: otlpGraphId }],
    ['session', { ...directBinding, collaborationId: otlpGraphId }],
  ]) {
    const reply = await applicationLog(name, body);
    assert.equal(reply.status, 200, await reply.text());
    assert.equal(reply.headers.get('X-Agent-Insight-Observation-Events-Accepted'), '1');
    exportTarget = second;
  }
  const replay = await applicationLog('event', otlpEvent);
  assert.equal(replay.status, 200);
  assert.equal(replay.headers.get('X-Agent-Insight-Observation-Events-Accepted'), '1');
  assert.equal((await json(first, eventRoute, 'POST', otlpEvent))[1].result, 'duplicate');
  const conflict = await applicationLog('event', { ...otlpEvent, description: 'Conflicting report' });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.headers.get('X-Agent-Insight-Observation-Events-Accepted'), null);
  const otlpGraph = await read(first, '/collaborations/' + otlpGraphId);
  assert.equal(otlpGraph.resolutionComplete, true);
  assert.equal(otlpGraph.total, 1);
  assert.deepEqual(otlpGraph.nodes.map(node => [node.sessionId,node.traceId]), [['reviewer',openCodeTrace],['observer',traceId]]);
  assert.deepEqual(otlpGraph.events[0].fromAnchor, { status: 'confirmed', spanId: step.spanId });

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
      nativeSessionId: taskId, role: 'candidate-worker',
    }),
    snapshot('run', runId, { goalId, runId }, { state: 'failed', metricName: 'pass_rate', bestScore: 0 }),
    snapshot('goal', goalId, { goalId, goalRevision: 2 }, {
      status: 'complete', phase: 'delivery', boundedGoal: 'Review the release', workItems: [{ workItemId: 'review', title: 'Review release', objective: 'password=unsafe' }],
      activeSession: { sessionId: 'release-42', host: 'opencode' }, searchTasks: [{ runId }], finalChecks: [],
    }),
    snapshot('goal', goalId, { goalId, goalRevision: 1 }, { status: 'active', boundedGoal: 'Stale goal' },
      new Date(Date.parse(time) - 1000).toISOString()),
  ];
  const historical = new pg.Client({ connectionString: env.POSTGRESQL_URL });
  await historical.connect();
  try {
    const scope = [project, project, 'observation-api', goalSource.sourceId];
    await historical.query(`INSERT INTO observation_goal_plus_sources
      (project_id,workspace_id,principal_id,source_id,workspace_fingerprint,collector_version,last_seen_at,scan_completed_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$7)`, [...scope, goalSource.workspaceFingerprint, goalSource.collectorVersion, time]);
    for (const snapshot of snapshots) {
      await historical.query(`INSERT INTO observation_goal_plus_snapshots
        (project_id,workspace_id,principal_id,source_id,snapshot_id,kind,entity_key,revision,observed_at,body_json)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [...scope, snapshot.snapshotId, snapshot.kind, snapshot.objectKey, snapshot.parentKeys.goalRevision ?? 1,
        snapshot.observedAt, JSON.stringify({ ...snapshot, contentMode: 'bounded' })]);
    }
  } finally {
    await historical.end();
  }
  const goalCollab = (await read(second, '/collaborations')).items.find(item => item.sourceType === 'goal-plus-semantic');
  assert.ok(goalCollab);
  const goalGraph = await read(second, '/collaborations/' + goalCollab.collaborationId);
  assert.equal(goalGraph.resolutionComplete, true);
  assert.equal(goalGraph.events[0].fromAnchor.status, 'not_provided');
  assert.deepEqual(goalGraph.nodes.map(node => node.traceId), [traceId, openCodeTrace]);
  for (const path of ['/sources', '/goals', '/goals/' + goalId, '/runs/' + runId + '/trace']) {
    assert.equal((await json(second, goalBase + path))[0], 404);
  }
  for (const path of ['/snapshots', '/relink']) {
    assert.equal((await json(second, goalBase + path, 'POST', {}))[0], 404);
  }
  assert.equal((await json(second, goalBase + '/snapshots', 'OPTIONS'))[0], 404);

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

  const configPath = projectBase + '/platform/model-config';
  const configuredModel = await fetch(first.origin + configPath, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'saveModel', config: { provider: 'custom', name: 'Streaming model', model: 'fixture-model',
      protocol: 'openai-compatible', baseUrl: providerOrigin + '/v1', apiKey: 'fixture-provider-token', testTimeoutMs: 10000 } }),
  });
  assert.equal(configuredModel.status, 200, await configuredModel.clone().text());
  for (const path of ['chat/completions', 'messages']) {
    const response = await fetch(second.origin + base + '/model-proxy/' + path, {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'fixture-model', stream: true, messages: [{ role: 'user', content: 'measure model' }] }),
    });
    assert.equal(response.status, 404, await response.text());
  }

  const { createPostgresWireRunner } = loadTs('../../../packages/core/foundation/storage/adapters/transactional/postgresql/session.ts', import.meta.url);
  const { createEvaluationConfigurationPostgresql } = loadTs('../../../packages/core/evaluation/adapters/evaluation-configuration-postgresql.ts', import.meta.url);
  const runner = createPostgresWireRunner(env.POSTGRESQL_URL);
  try {
    const benchmarks = createEvaluationConfigurationPostgresql(runner);
    const owner = { projectId: project, workspaceId: project, principalId: 'observation-api', requestId: randomUUID() };
    const generated = await benchmarks.appendGeneratedBenchmark(owner, { id: 'release-review', name: 'release-review', version: 1 }, {
      routing: [], outcome: { query: 'Annotated release evidence', standardAnswer: 'The expected output.', keyActions: [], rootCauses: [] },
    });
    assert.equal(generated.created.outcome.length, 1);
    assert.deepEqual(await benchmarks.list({ ...owner, principalId: 'another-owner' }), []);
  } finally {
    await runner.close();
  }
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
  const pgMetrics = new pg.Client({ connectionString: env.POSTGRESQL_URL });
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
  const numbered = await read(second, filtered + '&page=2');
  assert.deepEqual(numbered.items, nextPage.items);
  const deepPage = await read(second, '/observation-data?query=bulk%20observation&sort=tokens&dir=desc&limit=20&page=100');
  assert.deepEqual(deepPage.items.map(item => item.tokens), Array.from({ length: 20 }, (_, index) => 22 - index));
  const dashboard = await read(second, '/dashboard/stats?platform=capacity-platform');
  assert.equal(dashboard.health.todayCalls, 2005);
  assert.equal(dashboard.agents.find(agent => agent.name === 'capacity-agent').calls, 2005);
  assert.ok(dashboard.availablePlatforms.includes('capacity-platform'));
  const capacityAgents = await read(first, '/agents?platform=capacity-platform');
  assert.equal(capacityAgents.items.find(agent => agent.name === 'capacity-agent').todayCalls, 2005);

  const nativeTraceId = 'fa'.repeat(16);
  const nativeRoot = { ...span(rootSpanId, 'Standard OTLP trace', undefined, 3_000_000, []), traceId: nativeTraceId };
  const nativeChild = { ...span(childSpanId, 'Standard OTLP child', rootSpanId, 1_000_000, []), traceId: nativeTraceId };
  const tracePacket = item => ({ resourceSpans: [{ scopeSpans: [{ spans: [item] }] }] });
  const native = '/otlp/v1/';
  const nativeHeaders = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Idempotency-Key': 'native-json-trace' };
  const nativeBody = JSON.stringify(tracePacket(nativeRoot));
  async function assertNativeJson(target, signal, body, headers = nativeHeaders) {
    const response = await fetch(target.origin + base + native + signal, { method: 'POST', headers, body });
    assert.equal(response.status, 200, await response.clone().text());
    assert.match(response.headers.get('Content-Type'), /^application\/json/);
    assert.deepEqual(await response.json(), {});
    return response.headers;
  }
  await assertNativeJson(first, 'traces', nativeBody, { ...nativeHeaders, 'X-Forwarded-For': '1.1.1.1, 8.8.8.8' });
  await assertNativeJson(second, 'traces', nativeBody);
  await assertNativeJson(first, 'traces', '{}', { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' });

  async function assertNativeProtobuf(target, signal, fullType, input) {
    const type = otlp.lookupType(fullType);
    const binary = type.encode(type.fromObject(input)).finish();
    const response = await fetch(target.origin + base + native + signal, { method: 'POST', body: gzipSync(binary),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/x-protobuf', 'Content-Encoding': 'gzip' } });
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(response.headers.get('Content-Type'), 'application/x-protobuf');
    assert.equal((await response.arrayBuffer()).byteLength, 0);
  }
  await assertNativeProtobuf(second, 'traces', 'opentelemetry.proto.collector.trace.v1.ExportTraceServiceRequest',
    tracePacket({ ...nativeChild, traceId: Buffer.from(nativeTraceId, 'hex'), spanId: Buffer.from(childSpanId, 'hex'),
      parentSpanId: Buffer.from(rootSpanId, 'hex') }));
  for (let attempt = 0; attempt < 50; attempt++) {
    const [status, detail] = await json(first, '/traces/' + nativeTraceId);
    if (status === 200 && detail.spans.length === 2) {
      assert.equal(detail.spans.find(item => item.spanId === childSpanId).parentSpanId, rootSpanId);
      break;
    }
    if (attempt === 49) assert.fail('Both native OTLP batches must be readable across instances.');
    await delay(100);
  }

  const nativeRow = await read(second, '/observation-data?traceId=' + nativeTraceId);
  assert.equal(nativeRow.items[0].observedIp, '8.8.8.8');

  const [probeTraceId, mixedProbeId, mixedAgentId] = Array.from({ length: 3 }, () => randomUUID().replaceAll('-', ''));
  const nativeOptions = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  const probe = traceId => ({ ...span(rootSpanId, 'GET /api/v1/health', undefined, 1_000_000, [
    attr('http.request.method', 'GET'), attr('url.path', '/api/v1/health'),
  ]), traceId, status: { code: 2 } });
  const jiuwenPacket = spans => ({ resourceSpans: [{
    resource: { attributes: [attr('service.name', 'jiuwenswarm')] },
    scopeSpans: [{ spans }],
  }] });
  const teamTrace = randomUUID().replaceAll('-', '');
  const outer = { ...span(rootSpanId, 'external', undefined, 0, []), traceId: teamTrace };
  delete outer.endTimeUnixNano;
  const requestWrapper = { ...span('cc'.repeat(8), 'wrapper', rootSpanId, 1_000_000, []), traceId: teamTrace };
  const completed = { ...span('ca'.repeat(8), 'team.demo', requestWrapper.spanId, 1_000_000, [
    attr('openjiuwen.agent.mode', 'team'), attr('agentteam.team.leader', 'lead'),
    attr('openjiuwen.span.output', "type='message' payload={'event_type':'team.completed'} source_member='lead' role=<TeamRole.LEADER: 'leader'>"),
  ]), traceId: teamTrace };
  const legacyCall = { ...span('cb'.repeat(8), 'llm.call', completed.spanId, 500_000, [
    attr('gen_ai.request.model', 'jiuwen-fixture'), attr('gen_ai.usage.prompt_tokens', '7'), attr('gen_ai.usage.completion_tokens', '3'),
  ]), traceId: teamTrace };
  await assertNativeJson(first, 'traces', JSON.stringify(jiuwenPacket([outer, requestWrapper, completed, legacyCall])), nativeOptions);
  for (let i = 0; i < 100; i++) {
    if ((await read(second, '/observation-data?traceId=' + teamTrace)).items.length) break;
    await delay(100);
  }
  const [teamRow] = (await read(second, '/observation-data?traceId=' + teamTrace)).items;
  assert.equal(teamRow.traceStatus, 'success');
  assert.equal(teamRow.tokens, 10);
  assert.equal((await read(first, '/traces/' + teamTrace + '?spanLimit=1')).status, 'success');
  const conversation = randomUUID().replaceAll('-', '');
  const sendTurn = async (index, running = false) => {
    const start = startTime + (index ? 63_000_000_000n : 0n);
    const spanId = index ? 'af'.repeat(8) : 'ae'.repeat(8);
    const turn = { ...span(spanId, 'invoke_agent', undefined, 0, [
      attr('gen_ai.operation.name', 'invoke_agent'), attr('gen_ai.conversation.id', conversation),
      { key: 'agent_insight.session_turn', value: { boolValue: true } },
      attr('input', 'prompt ' + index), attr('output', running ? '' : 'answer ' + index),
      attr('traceStatus', running ? 'running' : 'success'),
    ]), traceId: conversation, startTimeUnixNano: String(start),
    endTimeUnixNano: String(start + (running ? 0n : index ? 2_000_000_000n : 3_000_000_000n)) };
    const call = { ...turn, parentSpanId: spanId, spanId: index ? 'bf'.repeat(8) : 'be'.repeat(8),
      name: 'chat', attributes: [attr('gen_ai.operation.name', 'chat'), attr('gen_ai.request.model', 'turn-fixture'),
        attr('gen_ai.usage.input_tokens', 12), attr('gen_ai.usage.output_tokens', 5)] };
    await assertNativeJson(index ? first : second, 'traces', JSON.stringify(jiuwenPacket(running ? [turn] : [turn, call])),
      { ...nativeOptions, 'Idempotency-Key': randomUUID() });
  };
  await sendTurn(1);
  await sendTurn(0);
  await sendTurn(1);
  await sendTurn(1, true);
  const conversationPath = '/traces/' + conversation;
  const turnRows = (operator, value) => read(first, '/observation-data?' + new URLSearchParams({
    traceId: conversation, filters: JSON.stringify([{ column: 'latency', operator, value }]),
  }));
  for (let attempt = 0; attempt < 70; attempt++) {
    if ((await turnRows('>=', 5000)).items.length) break;
    await delay(100);
  }
  const aggregated = await read(second, conversationPath);
  assert.equal(aggregated.spans.length, 5);
  assert.equal(aggregated.latencyMs, 5000);
  assert.equal(aggregated.status, 'success');
  const pageTurns = new Set();
  let turnPage;
  do {
    turnPage = await read(first, conversationPath + '?spanLimit=1' +
      (turnPage ? '&spanCursor=' + encodeURIComponent(turnPage.nextSpanCursor) : ''));
    assert.equal(turnPage.latencyMs, 5000);
    for (const item of turnPage.spans) {
      if (item.attributes['agent_insight.session_turn']) {
        assert.equal(item.name, 'invoke_agent');
        assert.equal(item.attributes.role, 'user');
        pageTurns.add(item.attributes.input);
      }
      if (item.spanId === aggregated.rootSpanId) {
        assert.equal(item.attributes.input, 'prompt 0');
        assert.equal(item.attributes.output, 'answer 1');
      }
    }
  } while (turnPage.nextSpanCursor);
  assert.deepEqual([...pageTurns].sort(), ['prompt 0', 'prompt 1']);
  const sessionRows = (await turnRows('<=', 5000)).items;
  assert.equal(sessionRows.length, 1);
  assert.deepEqual([sessionRows[0].input, sessionRows[0].output, sessionRows[0].latencyMs, sessionRows[0].tokens],
    ['prompt 0', 'answer 1', 5000, 34]);
  assert.equal((await turnRows('>', 5000)).items.length, 0);
  const transportId = randomUUID().replaceAll('-', '');
  const forced = [{ key: 'openjiuwen.span.forced_close', value: { boolValue: true } },
    attr('openjiuwen.span.forced_close.reason', 'flush_child_spans')];
  const transport = [
    { ...span(rootSpanId, 'POST /api/v1/chat/completions', undefined, 1_000_000, [attr('http.method', 'POST'), ...forced]), traceId: transportId },
    { ...span(childSpanId, 'POST /api/v1/chat/completions http receive', rootSpanId, 0, forced), traceId: transportId },
  ];
  const browseId = randomUUID().replaceAll('-', '');
  const fastApiChildren = id => [
    { ...span(childSpanId, 'fastapi.dependencies', rootSpanId, 400_000, []), traceId: id },
    { ...span('cd'.repeat(8), 'fastapi.endpoint', rootSpanId, 900_000, []), traceId: id },
    { ...span('ce'.repeat(8), 'fastapi.test_internal', rootSpanId, 800_000, []), traceId: id },
  ];
  const projects = { ...span(rootSpanId, 'GET /api/v1/projects', undefined, 1_000_000, []), traceId: browseId };
  const probeResponse = await assertNativeJson(first, 'traces',
    JSON.stringify(jiuwenPacket([probe(probeTraceId), ...transport, projects, ...fastApiChildren(browseId)])), nativeOptions);
  assert.equal(probeResponse.get('X-Agent-Insight-Trace-Id'), null);
  const mixedAgent = { ...span(rootSpanId, 'jiuwen probe regression Agent', undefined, 3_000_000, [
    attr('gen_ai.operation.name', 'invoke_agent'), attr('gen_ai.agent.name', 'regression-agent'),
  ]), traceId: mixedAgentId };
  const mixedModel = { ...span(childSpanId, 'chat fixture', rootSpanId, 2_000_000, [
    attr('gen_ai.operation.name', 'chat'), attr('gen_ai.request.model', 'fixture'),
  ]), traceId: mixedAgentId };
  const mixedResponse = await assertNativeJson(first, 'traces',
    JSON.stringify(jiuwenPacket([probe(mixedProbeId), mixedAgent, mixedModel,
      { ...mixedModel, spanId: 'c7'.repeat(8) }])), nativeOptions);
  assert.equal(mixedResponse.get('X-Agent-Insight-Trace-Id'), mixedAgentId);
  for (let attempt = 0; attempt < 50; attempt++) {
    const [status, detail] = await json(second, '/traces/' + mixedAgentId);
    if (status === 200 && detail.spans.length === 3) {
      assert.equal(detail.spans.find(span => span.spanId === childSpanId)?.parentSpanId, rootSpanId);
      const rows = await read(second, '/observation-data?traceId=' + mixedAgentId + '&model=fixture');
      assert.equal(rows.items.length, 1);
      assert.equal(rows.items[0].model, 'fixture');
      break;
    }
    if (attempt === 49) assert.fail('The Agent Trace from the mixed export must be indexed.');
    await delay(100);
  }
  for (const id of [probeTraceId, mixedProbeId, transportId, browseId]) {
    assert.equal((await json(second, '/traces/' + id))[0], 404);
    assert.deepEqual((await read(second, '/observation-data?traceId=' + id)).items, []);
  }
  assert.deepEqual(await read(second, '/observation-data?summary=statistics&scope=main&traceId=' + browseId),
    { total: 0, failedCount: 0, avgLatencyMs: 0, toolErrorRate: 0 });
  for (const marker of [attr('kind', 'agent'), attr('executionId', 'order-run')]) {
    const id = randomUUID().replaceAll('-', '');
    const endpoint = { ...span(rootSpanId, 'fastapi.endpoint', undefined, 1_000_000, [
      marker, attr('agent.name', 'order'), attr('input', 'check'), attr('output', 'ok'),
    ]), traceId: id };
    const response = await assertNativeJson(first, 'traces', JSON.stringify(jiuwenPacket([endpoint])), nativeOptions);
    assert.equal(response.get('X-Agent-Insight-Trace-Id'), id);
    const path = '/observation-data?traceId=' + id;
    for (let attempt = 0; attempt < 50 && !(await read(second, path)).items.length; attempt++) await delay(100);
    assert.deepEqual((await read(second, path)).items.map(row => row.traceId), [id]);
    const detail = await read(second, '/traces/' + id);
    assert.equal(detail.spans[0].attributes[marker.key], marker.value.stringValue);
  }

  const splitId = randomUUID().replaceAll('-', '');
  const splitTool = { ...span(childSpanId, 'fastapi.endpoint', rootSpanId, 500_000,
    [attr('kind', 'tool'), attr('input', 'check'), attr('output', 'failed')]), traceId: splitId, status: { code: 2 } };
  const splitModel = { ...span('cd'.repeat(8), 'fastapi.endpoint', rootSpanId, 600_000,
    [attr('kind', 'llm'), attr('model', 'fixture')]), traceId: splitId };
  for (const step of [{ ...mixedAgent, traceId: splitId }, splitTool, splitModel, splitTool]) {
    const response = await assertNativeJson(first, 'traces', JSON.stringify(jiuwenPacket([step])), nativeOptions);
    assert.equal(response.get('X-Agent-Insight-Trace-Id'), splitId);
  }
  const splitPath = '/observation-data?traceId=' + splitId;
  for (let i = 0; i < 60; i++) {
    if ((await read(second, splitPath)).items[0]?.spanCount === 3) break;
    await delay(100);
  }
  const splitDetail = await read(second, '/traces/' + splitId);
  assert.deepEqual(splitDetail.spans.filter(s => s.parentSpanId === rootSpanId).map(s => s.attributes.kind).sort(), ['llm', 'tool']);

  const difyTraceId = 'df'.repeat(16);
  const difySpans = [
    { ...span(rootSpanId, 'core.app.apps.workflow.app_runner.WorkflowAppRunner.run', undefined, 30_000_000, []), traceId: difyTraceId },
    { ...span(childSpanId, 'Dify model node', rootSpanId, 10_000_000, [
      attr('node.type', 'llm'), attr('gen_ai.request.model', 'dify-sample'), attr('gen_ai.usage.input_tokens', 11),
      attr('gen_ai.usage.output_tokens', 4), attr('output.value', '{"text":"Dispatched"}'),
    ]), traceId: difyTraceId },
    { ...span('d0'.repeat(8), 'Dify tool node', rootSpanId, 100_000, [attr('node.type', 'tool')]),
      traceId: difyTraceId, status: { code: 2 } },
  ];
  await assertNativeJson(second, 'traces', JSON.stringify({ resourceSpans: [{
    resource: { attributes: [attr('service.name', 'langgenius/dify'), attr('client.address', '1.1.1.1')] }, scopeSpans: [{ spans: difySpans }],
  }] }), { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'X-Forwarded-For': '1.1.1.1' });
  let difyRow;
  for (let attempt = 0; attempt < 50; attempt++) {
    const result = await read(second, '/observation-data?framework=dify');
    difyRow = result.items.find(item => item.traceId === difyTraceId);
    if (difyRow) break;
    await delay(100);
  }
  assert.ok(difyRow, 'native Dify must appear under the Dify filter');
  assert.equal(difyRow.framework, 'dify');
  assert.equal(difyRow.observedIp, undefined);
  assert.equal(difyRow.tokens, 15);
  assert.equal(difyRow.llmCalls, 1);
  assert.equal(difyRow.toolCallCount, 1);
  assert.equal(difyRow.toolCallErrorCount, 1);
  const difyDetail = await read(second, '/traces/' + difyTraceId);
  const difyModel = difyDetail.spans.find(item => item.spanId === childSpanId);
  assert.equal(difyModel.parentSpanId, rootSpanId);
  assert.equal(difyModel.attributes.output, '{"text":"Dispatched"}');

  const collectorSampleId = 'fb'.repeat(16);
  const legacyCollectorSpans = [
    { ...span(rootSpanId, 'Order query', undefined, 20_000_000, [
      attr('agent.insight.kind', 'agent'), attr('input.value', 'Check order'), attr('output.value', 'Shipped'),
    ]), traceId: collectorSampleId },
    { ...span(childSpanId, 'Model call', rootSpanId, 10_000_000, [
      attr('agent.insight.kind', 'llm'), attr('llm.model_name', 'sample-model'), attr('llm.token_count.prompt', 12),
      attr('llm.token_count.completion', 4),
    ]), traceId: collectorSampleId },
    { ...span('d1'.repeat(8), 'Tool call', rootSpanId, 5_000_000, [
      attr('agent.insight.kind', 'tool'), attr('tool.name', 'lookup_order'), attr('tool.status', 'error'),
    ]), traceId: collectorSampleId },
  ];
  await assertNativeJson(second, 'traces', JSON.stringify({ resourceSpans: [{
    resource: { attributes: [attr('agent.insight.framework', 'codex'), attr('session.id', 'collector-sample-session')] },
    scopeSpans: [{ spans: legacyCollectorSpans }],
  }] }), { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' });
  let collectorRow;
  for (let attempt = 0; attempt < 50; attempt++) {
    const result = await read(first, '/observation-data?framework=codex&taskId=collector-sample-session');
    collectorRow = result.items.find(item => item.traceId === collectorSampleId);
    if (collectorRow) break;
    await delay(100);
  }
  assert.ok(collectorRow, 'A collector Trace can be found by framework and session');
  assert.equal(collectorRow.input, 'Check order');
  const searchedOutput = await read(first, '/observation-data?query=shipped&fields=light');
  assert.ok(searchedOutput.items.some(row => row.traceId === collectorSampleId));
  assert.equal(collectorRow.output, 'Shipped');
  assert.equal(collectorRow.model, 'sample-model');
  assert.equal(collectorRow.tokens, 16);
  assert.equal(collectorRow.toolCallErrorCount, 1);

  async function findExecution(framework, taskId, matches = () => true) {
    const query = new URLSearchParams({ framework, taskId });
    for (let attempt = 0; attempt < 50; attempt++) {
      const { items } = await read(second, '/observation-data?' + query);
      const execution = items.find(matches);
      if (execution) return execution;
      await delay(100);
    }
    assert.fail('Missing indexed execution for ' + framework + ' ' + taskId);
  }

  const traceFrameworks = ['hermes', 'xiaoo', 'jiuwen', 'llamaindex', 'qoder', 'actrail', 'pi-agent',
    'qwencode', 'codex', 'qwenpaw', 'mcts-xgovernor', 'workbuddy'];
  const byFramework = traceFrameworks.map((framework, index) => {
    const id = 'f1' + index.toString(16).padStart(30, '0');
    return { resource: { attributes: [attr('agent.insight.framework', framework), attr('session.id', 'st-' + framework)] },
      scopeSpans: [{ spans: [{ ...span(rootSpanId, framework + ' execution', undefined, 6_000_000,
        [attr('agent.insight.kind', 'agent'), attr('input.value', 'fixture input'), attr('output.value', 'fixture output')]), traceId: id }] }] };
  });
  const openClawId = 'af'.repeat(16);
  const openClawSession = 'st-openclaw';
  byFramework.push({ resource: { attributes: [attr('service.name', 'openclaw')] }, scopeSpans: [{ spans: [
    { ...span(rootSpanId, 'openclaw.run', undefined, 50_000_000, [attr('openclaw.sessionId', openClawSession)]), traceId: openClawId },
    { ...span(childSpanId, 'openclaw.model.call', rootSpanId, 10_000_000, [
      attr('gen_ai.request.model', 'native-openclaw-model'), attr('gen_ai.usage.input_tokens', 7), attr('gen_ai.usage.output_tokens', 3),
    ]), traceId: openClawId },
    { ...span('d2'.repeat(8), 'openclaw.model.usage', rootSpanId, 10_000_000, [
      attr('openclaw.model', 'native-openclaw-model'), attr('openclaw.tokens.input', 7), attr('openclaw.tokens.output', 3),
    ]), traceId: openClawId },
  ] }] });
  const postOptions = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  await assertNativeJson(first, 'traces', JSON.stringify({ resourceSpans: byFramework }), postOptions);
  for (const framework of traceFrameworks) {
    const matched = await findExecution(framework, 'st-' + framework);
    assert.equal(matched.output, 'fixture output');
  }
  const openClaw = await findExecution('openclaw', openClawSession);
  assert.equal(openClaw.model, 'native-openclaw-model');
  assert.equal(openClaw.tokens, 10);
  assert.equal(openClaw.llmCalls, 1);

  const traceTask = 'Require a benchmark regression fixture\nInclude a "quoted" name.';
  const jiuwenMessage = (source, content = traceTask) => (source === 'web' ? 'You receive a new message:\n' : '你收到一条消息：\n') +
    JSON.stringify({ source, type: 'user input', content });
  const pasted = jiuwenMessage('process_cli', 'Keep this example verbatim');
  const nested = jiuwenMessage('web', pasted);
  const personalSubject = [
    attr('openjiuwen.execution.subject.id', 'main'), attr('openjiuwen.execution.subject.kind', 'main_agent'),
    attr('openjiuwen.execution.subject.session_id', 'process_cli_fixture'), attr('openjiuwen.execution.subject.display_name', 'main_agent'),
  ];
  const harborRoot = (agent, task) => span(rootSpanId, 'opencode', undefined, 20_000_000, [
    attr('agent.name', agent), attr('atif.schema_version', 'ATIF-v1.7'),
    ...(agent === 'opencode' ? [] : [attr('framework', 'opencode')]),
    ...(task ? [attr('input.value', task)] : []),
  ]);
  const harborChat = (id, at, key, messages, kind = 'LLM') => ({
    ...span(id, 'model', rootSpanId, 10_000_000, [attr('openinference.span.kind', kind), attr(key, JSON.stringify(messages)),
      attr('llm.token_count.prompt', 12), attr('llm.token_count.completion', 5)]),
    startTimeUnixNano: String(startTime + BigInt(at)),
  });
  const taskTraces = [
    ...['opencode', 'build', 'plan'].map(agent => ({ service: 'harbor', agent, rootInput: traceTask,
      spans: [harborRoot(agent, traceTask), harborChat(childSpanId, 1, 'input.value', [{ role: 'user', content: 'A different model message' }])] })),
    { service: 'harbor', agent: 'build', spans: [
      harborRoot('build'),
      harborChat('83'.repeat(8), 3, 'input.value', [{ role: 'user', content: 'A later model message' }]),
      harborChat(childSpanId, 1, 'input.value', [{ role: 'system', content: 'A system prompt' }]),
      harborChat('82'.repeat(8), 2, 'input.value', { messages: [{ role: 'system', content: 'Another system prompt' },
        { type: 'human', content: traceTask }] }),
    ] },
    { service: 'harbor', agent: 'plan', spans: [
      harborRoot('plan'), harborChat(childSpanId, 1, 'input.value', [{ role: 'user', content: traceTask }], 'llm'),
    ] },
    { service: 'harbor', agent: 'plan', expectedInput: 'OTel Session', spans: [
      harborRoot('plan'), harborChat(childSpanId, 1, 'input.value', [{ role: 'system', content: 'Only system instructions' }]),
    ] },
    { service: 'harbor', agent: 'build', reportedUser: '84'.repeat(8), rootInput: traceTask, modelCount: 1, spans: [
      harborRoot('build', traceTask),
      harborChat(childSpanId, 1, 'input.value', [{ role: 'user', content: traceTask }]),
      { ...span('84'.repeat(8), 'chat received', rootSpanId, 10_000_000, [attr('role', 'user'), attr('content', traceTask)]),
        startTimeUnixNano: String(startTime + 3n) },
    ] },
    { service: 'harbor', agent: 'xiaoo', modelCount: 1, spans: [
      span(rootSpanId, 'agent xiaoo', undefined, 20_000_000, [
        attr('agent.insight.framework', 'xiaoo'), attr('witty.agent.name', 'xiaoo'), attr('gen_ai.span.kind', 'agent'),
      ]),
      span(childSpanId, 'initial chat', rootSpanId, 10_000_000, [
        attr('agent.insight.framework', 'xiaoo'), attr('witty.agent.name', 'xiaoo'), attr('gen_ai.span.kind', 'llm'),
        attr('gen_ai.prompt', traceTask), attr('gen_ai.usage.input_tokens', 12), attr('gen_ai.usage.output_tokens', 5),
      ]),
    ] },
    { service: 'xiaoo', spans: [
      span(rootSpanId, 'agent xiaoo', undefined, 20_000_000, [attr('gen_ai.operation.name', 'invoke_agent')]),
      {
        ...span('11'.repeat(8), 'later chat', rootSpanId, 20_000_000, [
          attr('gen_ai.operation.name', 'chat'), attr('gen_ai.prompt', 'A later message'),
        ]),
        startTimeUnixNano: String(startTime + 11_000_000n),
      },
      {
        ...span(childSpanId, 'initial chat', rootSpanId, 10_000_000, [
          attr('gen_ai.operation.name', 'chat'), attr('input.value', traceTask),
        ]),
        startTimeUnixNano: String(startTime + 1_000_000n),
      },
      span('12'.repeat(8), 'tool call', rootSpanId, 10_000_000, [
        attr('gen_ai.operation.name', 'execute_tool'), attr('input.value', 'A tool argument'),
      ]),
    ] },
    ...[false, true].map(legacyTurn => ({ service: 'jiuwenswarm', rawInput: nested, expectedInput: pasted, spans: [
      span(rootSpanId, 'agent pasted message', undefined, 20_000_000, [
        attr('gen_ai.operation.name', 'invoke_agent'), attr('openjiuwen.execution.subject.kind', 'main_agent'),
        attr('openjiuwen.span.input', nested),
        // Legacy turns copied the entire wrapper into input before session aggregation.
        ...(legacyTurn ? [attr('input', nested), attr('gen_ai.conversation.id', randomUUID()),
          { key: 'agent_insight.session_turn', value: { boolValue: true } }] : []),
      ]),
    ] })),
    ...['process_cli', 'web'].map(source => ({ service: 'jiuwenswarm', personal: source === 'process_cli', spans: [
      span(rootSpanId, 'agent ' + source, undefined, 20_000_000, [
        attr('gen_ai.operation.name', 'invoke_agent'), attr('openjiuwen.span.input', jiuwenMessage(source)),
        ...(source === 'process_cli' ? [...personalSubject, attr('openjiuwen.trajectory.record.kind', 'turn')] : []),
      ]),
      ...(source === 'process_cli' ? [
        span('85'.repeat(8), 'agent.order-agent.invoke', rootSpanId, 19_000_000, [
          ...personalSubject, attr('gen_ai.agent.name', 'order-agent'), attr('gen_ai.operation.name', 'invoke_agent'),
          attr('openjiuwen.trajectory.record.kind', 'agent'),
        ]),
        span('86'.repeat(8), 'agent.main_agent.task_iteration.1', '85'.repeat(8), 18_000_000, [
          ...personalSubject, attr('gen_ai.agent.name', 'main_agent'), attr('gen_ai.operation.name', 'invoke_agent'),
          attr('openjiuwen.trajectory.record.kind', 'agent'),
        ]),
        span('87'.repeat(8), 'model', '86'.repeat(8), 16_000_000, [
          ...personalSubject, attr('openjiuwen.trajectory.record.kind', 'inference'),
        ]),
        span('88'.repeat(8), 'agent.main_agent.invoke', rootSpanId, 14_000_000, [
          attr('openjiuwen.execution.subject.id', 'real-child'), attr('openjiuwen.execution.subject.kind', 'subagent'),
          attr('openjiuwen.execution.subject.session_id', 'process_cli_fixture'), attr('gen_ai.agent.name', 'main_agent'),
          attr('openjiuwen.trajectory.record.kind', 'agent'), attr('gen_ai.operation.name', 'invoke_agent'),
        ]),
        ...[
          ['89', 'agent.verifier.react_iteration.1', 'step', 'invoke_agent', rootSpanId, 3_000_000, []],
          ['8a', 'chat verifier', 'inference', 'chat', '89'.repeat(8), 4_000_000, []],
          ['8b', 'execute_tool bash', 'tool', 'execute_tool', '89'.repeat(8), 5_000_000, [attr('gen_ai.tool.name', 'bash')]],
        ].map(([id, name, kind, operation, parent, offset, extra]) => ({
          ...span(id.repeat(8), name, parent, 14_000_000, [
            attr('openjiuwen.execution.subject.id', 'real-child'), attr('openjiuwen.execution.subject.kind', 'subagent'),
            attr('openjiuwen.execution.subject.parent_id', 'main'), attr('openjiuwen.trajectory.record.kind', kind),
            attr('gen_ai.operation.name', operation), ...extra,
          ]),
          startTimeUnixNano: String(startTime + BigInt(offset)),
        })),
      ] : []),
    ], rawInput: jiuwenMessage(source) })),
  ].map(item => ({ ...item, traceId: randomUUID().replaceAll('-', '') }));
  await assertNativeJson(first, 'traces', JSON.stringify({ resourceSpans: taskTraces.map(item => ({
    resource: { attributes: [attr('service.name', item.service)] },
    scopeSpans: [{ spans: item.spans.map(span => ({ ...span, traceId: item.traceId })) }],
  })) }), postOptions);
  for (const item of taskTraces) {
    const path = '/observation-data?' + new URLSearchParams({ traceId: item.traceId, scope: 'main', fields: 'light' });
    for (let attempt = 0; attempt < 50; attempt++) {
      const { items: [execution] } = await read(second, path);
      if (execution) {
        assert.equal(execution.input, item.expectedInput ?? traceTask, item.agent ?? item.service);
        if (item.agent) assert.equal(execution.agentName, item.agent);
        break;
      }
      if (attempt === 49) assert.fail('Missing task input for ' + item.service);
      await delay(100);
    }
    if (item.rawInput || item.rootInput) {
      const detail = await read(second, '/traces/' + item.traceId);
      const attributes = detail.spans.find(span => span.spanId === rootSpanId).attributes;
      assert.equal(attributes[item.rootInput ? 'input.value' : 'openjiuwen.span.input'], item.rootInput ?? item.rawInput);
      if (item.personal) {
        assert.equal(attributes['agent.name'], 'main_agent');
        const wrappers = detail.spans.filter(span => ['85', '86'].some(id => span.spanId === id.repeat(8)));
        assert.equal(wrappers.length, 2);
        assert.ok(wrappers.every(span => span.attributes.kind === 'chain' && !span.attributes['gen_ai.operation.name']));
        const focused = await read(second, '/traces/' + item.traceId + '?spanLimit=1&spanId=' + '8b'.repeat(8));
        assert.equal(focused.rootSpanId, rootSpanId);
        const parents = new Map(focused.spans.map(span => [span.spanId, span.parentSpanId]));
        assert.equal(parents.get('8b'.repeat(8)), '89'.repeat(8));
        assert.equal(parents.get('89'.repeat(8)), '88'.repeat(8));
        const storedSteps = '/observation-data?' + new URLSearchParams({ traceId: item.traceId, scope: 'subagent', fields: 'light' });
        assert.deepEqual((await read(second, storedSteps)).items.map(row => row.spanId), ['88'.repeat(8)]);
        // A pre-upgrade summary can still contain the former main-agent wrapper.
        compose('exec', '-T', 'clickhouse', 'clickhouse-client', '--query', `INSERT INTO observation_trace_summaries
          SELECT * REPLACE(concat(trace_key, ':', '${'85'.repeat(8)}') AS execution_key,
            toNullable('${'85'.repeat(8)}') AS span_key, 'agent.order-agent.invoke' AS span_name, toUInt8(1) AS is_subagent,
            toNullable('order-agent') AS agent_name) FROM (SELECT * FROM observation_trace_summaries FINAL
            WHERE project_id='default' AND trace_key='${item.traceId}' AND span_key='${'88'.repeat(8)}')`);
        const legacyRows = compose('exec', '-T', 'clickhouse', 'clickhouse-client', '--query', `SELECT count() FROM observation_trace_summaries FINAL
          WHERE project_id='default' AND trace_key='${item.traceId}' AND span_key='${'85'.repeat(8)}'`);
        assert(Number(legacyRows) > 0);
        assert.equal((await read(second, storedSteps)).items.length, 2);
      }
    }
  }
  const taskSearch = '/observation-data?' + new URLSearchParams({ query: 'benchmark regression fixture', scope: 'main', fields: 'light' });
  const expectedTaskTraces = taskTraces.filter(item => !item.expectedInput).map(item => item.traceId).sort();
  assert.deepEqual((await read(second, taskSearch)).items.map(item => item.traceId).sort(), expectedTaskTraces);

  const webTrace = taskTraces.find(item => item.rawInput === jiuwenMessage('web'));
  const webSummary = `FROM observation_trace_summaries FINAL
    WHERE project_id='default' AND trace_key='${webTrace.traceId}' AND NOT is_subagent`;
  const storedInput = compose('exec', '-T', 'clickhouse', 'clickhouse-client', '--query', `SELECT hex(input_text) ${webSummary}`);
  assert.equal(Buffer.from(storedInput.trim(), 'hex').toString(), traceTask);

  const experimentTask = '/observation-data?scope=main&fields=light&view=experiment&traceId=';
  const nestedTraces = taskTraces.filter(item => item.rawInput === nested);
  for (const item of nestedTraces) assert.equal((await read(second, experimentTask + item.traceId)).items[0].input, pasted);

  // Simulate a pre-upgrade HTTP-only trace with a published summary and an indexed receipt.
  const oldHttp = randomUUID().replaceAll('-', '');
  const legacy = { ...transport[0], traceId: oldHttp, name: 'legacy transport', attributes: forced };
  await assertNativeJson(first, 'traces', JSON.stringify(jiuwenPacket([legacy, ...fastApiChildren(oldHttp)])), nativeOptions);
  const legacyPath = '/observation-data?traceId=' + oldHttp;
  for (let attempt = 0; attempt < 60; attempt++) {
    if ((await read(second, legacyPath)).items.length) break;
    await delay(100);
  }
  assert.equal((await read(second, legacyPath)).items.length, 1);
  compose('exec', '-T', 'clickhouse', 'clickhouse-client', '--query', `ALTER TABLE observation_spans
    UPDATE span_json=replaceAll(span_json,'legacy transport','POST /api/v1/chat/completions')
    WHERE trace_id='${oldHttp}' SETTINGS mutations_sync=1`);

  // Check the same records through another API instance, both before and after rebuilding the summaries.
  const question = 'current question';
  const answer = 'final for end user';
  const priorMessages = [{ role: 'user', content: 'old question' }, { role: 'assistant', content: 'old answer' }];
  const messages = [{ role: 'user', content: [{ type: 'text', text: question }] }];
  const emptyAssistant = { role: 'assistant', content: '', tool_calls: [{ id: 'lookup' }] };
  const langfuseCases = [
    { input: { request: { history: priorMessages } }, model: true, modelAnswer: true, continued: true },
    { input: question, output: { messages: [...messages, emptyAssistant] }, model: true, modelAnswer: true },
    { input: question, output: { messages: [...messages, { role: 'assistant', content: answer }, emptyAssistant] }, model: true },
    { model: true, fallback: true, retry: true },
    { model: true, fallback: true, operation: 'execute_agent' },
    { input: question, output: answer, model: true, reportedUser: 'root' },
    { input: question, output: answer, model: true, reportedUser: 'child' },
    { input: { messages: priorMessages }, metadata: 'langfuse.observation.metadata.input', output: answer, model: true },
    { input: { messages: [...priorMessages, ...messages] }, metadata: 'langfuse.observation.metadata.input',
      metadataValue: 'stale question', output: answer, model: true },
    ...['langfuse.observation.metadata.input', 'langfuse.trace.metadata.input'].map(modelMetadata =>
      ({ modelMetadata, model: true, modelAnswer: true })),
    { input: question, model: true, modelAnswer: true, roleless: true },
    { input: question, output: answer, model: true, child: true },
    { input: question, output: answer, model: true, breakdown: { input_cache_read: 10, output: 2 } },
    { input: question, output: answer, model: true, breakdown: { input: 10, output_reasoning: 2 } },
    { input: question, output: answer, model: true },
    { input: { request: { history: priorMessages, messages } }, output: { final_output: answer }, model: true },
    { input: { messages: [...priorMessages, ...messages] }, output: answer, model: true },
    { input: undefined, model: true, fallback: true },
    { input: undefined, model: true, fallback: true, bridge: 'plain' },
    { input: undefined, model: true, fallback: true, bridge: 'chain' },
    { input: undefined, model: true, fallback: true, bridge: 'plain', earlier: true },
    { input: undefined, model: true, bridge: 'plain', delegated: true },
    ...['langfuse.observation.metadata.input', 'langfuse.trace.metadata.input'].map(metadata =>
      ({ input: { request: { history: priorMessages } }, metadata, output: answer, model: true })),
    { input: { query: question }, output: { messages: [...priorMessages, ...messages] }, model: true, modelAnswer: true },
    { input: { query: question }, output: { messages: [...priorMessages, ...messages, { role: 'assistant', content: answer }] }, model: true },
    { input: undefined, model: false },
    { input: { messages: [{ role: 'system', content: 'internal instructions' }] }, model: false },
  ].map(item => ({ ...item, id: randomUUID().replaceAll('-', '') }));
  const langfuseSpans = langfuseCases.flatMap(item => {
    const { id, input, output, model, metadata, bridge, earlier, delegated, operation, breakdown } = item;
    const spans = [span(rootSpanId, 'main', undefined, 5000, [attr('langfuse.observation.type', 'agent'),
      ...(operation ? [attr('gen_ai.operation.name', operation)] : []),
      ...(metadata ? [attr(metadata, item.metadataValue ?? question)] : []),
      ...(input ? [attr('langfuse.observation.input', JSON.stringify(input))] : []),
      ...(output ? [attr('langfuse.observation.output', JSON.stringify(output))] : [])])];
    if (item.retry) spans.push(span('b2'.repeat(8), 'failed', rootSpanId, 1000, [
      attr('langfuse.observation.type', 'generation'), attr('langfuse.observation.level', 'ERROR')]));
    if (item.reportedUser) {
      // The only reported user is outside the first page and may belong to another Agent.
      const childUser = item.reportedUser === 'child';
      if (childUser) spans.push(span('b4'.repeat(8), 'child', rootSpanId, 3500, [attr('langfuse.observation.type', 'agent')]));
      for (let i = 0; i < 98; i++) spans.push(span('c' + String(i).padStart(15, '0'), 'step', rootSpanId, 1000, []));
      spans.push(span('d1'.repeat(8), 'user', childUser ? 'b4'.repeat(8) : rootSpanId, 1000,
        [attr('role', 'user'), attr('content', childUser ? 'child private subtask' : question)]));
    }
    if (item.child) spans.push(span('b4'.repeat(8), 'child', rootSpanId, 3500,
      [attr('langfuse.observation.type', 'agent'), attr('langfuse.trace.metadata.input', question)]));
    if (earlier) spans.push(span('b2'.repeat(8), 'first', rootSpanId, 1000, [
      attr('langfuse.observation.type', 'generation'),
      attr('langfuse.observation.input', JSON.stringify({ messages: [{ role: 'user', content: 'internal model prompt' }] })),
      attr('langfuse.observation.output', JSON.stringify('first intermediate'))]));
    if (bridge) spans.push(span('b3'.repeat(8), 'bridge', rootSpanId, 4000,
      [bridge === 'chain' ? attr('langfuse.observation.type', 'chain') : attr('bridge.name', 'invoke')]));
    if (delegated) spans.push(span('b4'.repeat(8), 'child', spans.at(-1).spanId, 3500, [attr('gen_ai.operation.name', 'invoke_agent')]));
    const parent = bridge || item.child ? spans.at(-1).spanId : rootSpanId;
    const modelMessages = item.continued ? [...priorMessages, ...messages] : [{ role: 'user', content: 'internal model prompt' }];
    spans.push(span('b5'.repeat(8), 'nested', parent, 3000, model ? [attr('langfuse.observation.type', 'generation'),
      ...(item.modelMetadata ? [attr(item.modelMetadata, question)] : []),
      attr('langfuse.observation.input', JSON.stringify(item.modelMetadata ? 'internal model prompt' : { messages: modelMessages })),
      attr('langfuse.observation.output', JSON.stringify(item.roleless ? { type: 'message', content: 'model final' }
        : { role: 'assistant', content: 'model final' })),
      ...(breakdown ? [] : [attr('gen_ai.usage.input_tokens', 10)]),
      attr('langfuse.observation.usage_details', JSON.stringify(breakdown ?? { output: 2 }))]
      : [attr('langfuse.observation.type', 'tool')]));
    return spans.map(item => ({ ...item, traceId: id }));
  });
  const upload = await uploadLangfuse(env.OBSERVATION_LANGFUSE_SECRET_KEY, true, gzipSync(JSON.stringify({
    resourceSpans: [{ resource: { attributes: [attr('service.name', 'langfuse')] }, scopeSpans: [{ spans: langfuseSpans }] }],
  })));
  assert.equal(upload.status, 200, await upload.text());
  async function verifyLangfuse() {
    for (const { id, input, model, fallback, modelAnswer, delegated, bridge, reportedUser, child, breakdown } of langfuseCases) {
      const expectedQuery = fallback ? 'internal model prompt' : model && !delegated ? question : undefined;
      const expectedAnswer = fallback || modelAnswer ? 'model final' : model && !delegated ? answer : undefined;
      const [item] = (await read(second, '/observation-data?scope=main&traceId=' + id)).items;
      assert.ok(item);
      if (delegated) {
        assert.equal(item.input, 'main');
        assert.ok(!item.output);
      } else if (model) assert.deepEqual([item.input, item.output, item.tokens], [expectedQuery, expectedAnswer, 12]);
      for (const suffix of ['', '?spanLimit=100', '?spanLimit=1']) {
        const detail = await read(second, '/traces/' + id + suffix);
        const root = detail.spans.find(row => row.spanId === rootSpanId);
        assert.equal(root.attributes['langfuse.observation.input'], JSON.stringify(input));
        assert.equal(root.attributes.query, expectedQuery);
        assert.equal(root.attributes.finalResult, expectedAnswer);
        if (expectedQuery && reportedUser !== 'root') assert.equal(detail.displayUserSpan?.attributes.content, expectedQuery);
        else assert.equal(detail.displayUserSpan, undefined);
        if (reportedUser && suffix === '?spanLimit=100') {
          const next = await read(second, '/traces/' + id + suffix + '&spanCursor=' + encodeURIComponent(detail.nextSpanCursor));
          assert.equal(next.displayUserSpan, undefined);
          const users = next.spans.filter(row => row.attributes.role === 'user');
          assert.deepEqual(users.map(row => [row.parentSpanId, row.attributes.content]),
            [reportedUser === 'child' ? ['b4'.repeat(8), 'child private subtask'] : [rootSpanId, question]]);
        }
        if (child && !suffix) {
          assert.equal(detail.spans.find(row => row.name === 'child').attributes.query, undefined);
          const [sub] = (await read(second, '/observation-data?scope=subagent&traceId=' + id)).items;
          assert.ok(sub && sub.input !== question);
        }
        if (bridge === 'plain' && !suffix) assert.equal(detail.spans.find(row => row.name === 'bridge').attributes['bridge.name'], 'invoke');
        if (model && !suffix) {
          const usage = detail.spans.find(row => row.name === 'nested').attributes;
          assert.deepEqual(['input', 'output', 'total'].map(key => usage['gen_ai.usage.' + key + '_tokens']), [breakdown ? 10 : '10', 2, 12]);
        }
      }
    }
  }
  for (let attempt = 0; attempt < 100; attempt++) {
    if ((await read(second, '/observation-data?scope=main&traceId=' + langfuseCases[0].id)).items.length) break;
    await delay(100);
  }
  await verifyLangfuse();
  const langfuseIds = langfuseCases.map(({ id }) => `'${id}'`).join(',');
  // Simulate archived OTLP records from before Langfuse fields were normalized on ingestion.
  compose('exec', '-T', 'clickhouse', 'clickhouse-client', '--query', `ALTER TABLE observation_spans
    UPDATE span_json=if(span_id='${rootSpanId}',
      jsonMergePatch(span_json, '{"attributes":{"query":null,"finalResult":null}}'),
      jsonMergePatch(span_json, '{"attributes":{"gen_ai.usage.total_tokens":null,"gen_ai.usage.output_tokens":null}}'))
    WHERE trace_id IN (${langfuseIds}) AND (JSONHas(span_json,'attributes','query')
      OR JSONHas(span_json,'attributes','gen_ai.usage.total_tokens'))
    SETTINGS mutations_sync=1`);
  compose('exec', '-T', 'clickhouse', 'clickhouse-client', '--query', `INSERT INTO observation_trace_summaries
    SELECT * REPLACE('old question' AS input_text, toNullable(toFloat64(2)) AS tokens)
    FROM observation_trace_summaries FINAL WHERE trace_key IN (${langfuseIds})`);
  assert.equal((await read(second, '/observation-data?traceId=' + langfuseCases[0].id)).items[0].input, 'old question');

  // Reproduce summaries written before task input extraction while retaining the original spans.
  compose('exec', '-T', 'clickhouse', 'clickhouse-client', '--query', `INSERT INTO observation_trace_summaries
    SELECT * REPLACE(span_name AS input_text, toNullable(toFloat64(0)) AS tokens) FROM observation_trace_summaries FINAL
    WHERE project_id='default' AND trace_key IN (${expectedTaskTraces.map(id => `'${id}'`).join(',')}) AND NOT is_subagent`);
  assert.deepEqual((await read(second, taskSearch)).items, []);
  await promisify(execFile)('node', ['--import', 'tsx', 'apps/server/src/bootstrap/migrate-observation.ts'], { cwd: root, env, timeout: 40_000 });
  await verifyLangfuse();
  assert.deepEqual((await read(second, taskSearch)).items.map(item => item.traceId).sort(), expectedTaskTraces);
  assert.equal((await read(second, experimentTask + webTrace.traceId)).items[0].input, traceTask);
  for (const item of nestedTraces) assert.equal((await read(second, experimentTask + item.traceId)).items[0].input, pasted);
  assert.deepEqual((await read(second, legacyPath)).items, []);
  const [rebuilt] = (await read(second, splitPath)).items;
  assert.deepEqual([rebuilt.toolCallCount, rebuilt.toolCallErrorCount, rebuilt.llmCalls], [1, 1, 1]);
  const personalTrace = taskTraces.find(item => item.personal);
  const storedSteps = '/observation-data?' + new URLSearchParams({ traceId: personalTrace.traceId, scope: 'subagent', fields: 'light' });
  assert.deepEqual((await read(second, storedSteps)).items.map(row => row.spanId), ['88'.repeat(8)]);
  const child = (await read(second, storedSteps)).items[0];
  const childTags = '/executions/' + encodeURIComponent(child.executionId) + '/tags';
  const rootTags = '/executions/' + personalTrace.traceId + '/tags';
  const rootRow = (await read(second, '/observation-data?scope=main&traceId=' + personalTrace.traceId)).items[0];
  const childQuery = storedSteps + '&view=experiment&agentNames=' + encodeURIComponent(rootRow.agentName);
  assert.equal((await read(first, childQuery)).items[0].executionId, child.executionId);
  assert.equal((await read(first, childQuery + '&summary=statistics')).total, 1);
  assert.equal((await read(first, storedSteps + '&view=experiment&agentNames=unrelated-agent')).items.length, 0);
  assert.equal((await json(first, childTags, 'PUT', { tagIds: [tag.id] }))[0], 200);
  assert.deepEqual((await read(second, rootTags)).tags, []);
  assert.deepEqual((await read(second, childTags)).tags.map(row => row.name), ['v1']);
  assert.deepEqual((await read(second, storedSteps + '&tagIds=' + tag.id)).items.map(row => row.executionId), [child.executionId]);
  assert.equal((await read(first, '/version-analysis/compare?scope=subagent')).summary.traceCount, 1);
  assert.equal((await read(first, '/version-analysis/compare')).summary.traceCount, 1);
  assert.equal((await json(second, '/executions/' + personalTrace.traceId + ':' + '85'.repeat(8) + '/tags', 'POST', { tagIds: [tag.id] }))[0], 404);
  assert.equal((await json(second, childTags + '?tagId=' + tag.id, 'DELETE'))[0], 200);
  assert.deepEqual((await read(first, childTags)).tags, []);
  const legacyRows = compose('exec', '-T', 'clickhouse', 'clickhouse-client', '--query', `SELECT count() FROM observation_trace_summaries FINAL
    WHERE project_id='default' AND trace_key='${personalTrace.traceId}' AND span_key='${'85'.repeat(8)}'`);
  assert.equal(Number(legacyRows), 0);
  for (const { traceId, spans, reportedUser, expectedInput, modelCount } of taskTraces.filter(item => item.service === 'harbor')) {
    const page = await read(second, '/traces/' + traceId + '?spanLimit=1');
    assert.equal(page.summaryTokens, (modelCount ?? spans.length - 1) * 17);
    assert(page.nextSpanCursor, 'page size stays small after the summary rebuild');
    const detail = await read(second, '/traces/' + traceId);
    const complete = await read(second, '/traces/' + traceId + '?spanLimit=100');
    const session = await read(second, '/session?executionId=' + traceId);
    const exported = await read(second, '/traces/' + traceId + '/export');
    const ids = detail.spans.map(span => span.spanId).sort();
    assert.equal(ids.length, spans.length);
    assert.equal(detail.spanCount, ids.length);
    assert.equal(complete.spanCount, ids.length);
    assert.equal(complete.nextSpanCursor, undefined);
    assert.deepEqual(complete.spans.map(span => span.spanId).sort(), ids);
    assert.deepEqual(session.traceNodes.map(node => node.id).sort(), ids);
    assert.deepEqual(exported.spans.map(span => span.spanId).sort(), ids);
    assert.deepEqual(detail.spans.filter(span => span.attributes.role === 'user').map(span => span.spanId), reportedUser ? [reportedUser] : []);
    assert.deepEqual(page.displayUserSpan, detail.displayUserSpan);
    assert.deepEqual(complete.displayUserSpan, detail.displayUserSpan);
    if (reportedUser || expectedInput) {
      assert.equal(detail.displayUserSpan, undefined);
    } else {
      const user = detail.displayUserSpan;
      assert.equal(user.attributes.content, traceTask);
      assert.equal(user.parentSpanId, rootSpanId);
      assert(!ids.includes(user.spanId));
      const focused = await read(second, '/traces/' + traceId + '?spanLimit=1&spanId=' + user.spanId);
      assert.deepEqual(focused.displayUserSpan, user);
    }
  }

  const session = 'session-events-collector';
  const logAt = (event, offset, fields, logBody) => ({
    timeUnixNano: String(startTime + BigInt(offset)), attributes: [
      attr('event.name', event), attr('session.id', session), ...Object.entries(fields).map(([key, value]) => attr(key, value)),
    ],
    body: { stringValue: logBody ?? event },
  });
  const logGroup = (framework, logRecords) => ({
    resource: { attributes: [attr('service.name', framework)] }, scopeLogs: [{ logRecords }],
  });
  const call = logAt('claude_code.api_request', 2, { model: 'claude-fixture', input_tokens: 7, output_tokens: 3 });
  const terminalLogs = [
    logGroup('claude-code', [call, logAt('claude_code.assistant_response', 3, { response: 'Claude checked the order' })]),
    logGroup('CodeAgentOC', [logAt('api_response', 2, { model: 'codeagent-fixture', input_token_count: 8,
      output_token_count: 4, response_text: 'CodeAgent checked the order' })]),
    logGroup('deepseek-harness', [logAt('assistant/message', 2, { 'event.type': 'assistant/message' },
      JSON.stringify({ message: { source: { model: 'deepseek-fixture' }, content: [{ type: 'text', text: 'Harness checked the order' }] },
        usage: { inputTokens: 9, outputTokens: 4 } }))]),
  ];
  await assertNativeJson(second, 'logs', JSON.stringify({ resourceLogs: terminalLogs }), postOptions);
  await assertNativeJson(first, 'logs', JSON.stringify({ resourceLogs: [
    logGroup('claude-code', [logAt('claude_code.user_prompt', 0, { prompt: 'Check the order' }), call]),
  ] }), postOptions);
  for (const [framework, tokens, output] of [
    ['claudecode', 10, 'Claude checked the order'], ['codeagent', 12, 'CodeAgent checked the order'],
    ['deepseek-harness', 13, 'Harness checked the order'],
  ]) {
    const row = await findExecution(framework, session, item => item.output !== undefined);
    assert.equal(row.llmCalls, 1);
    assert.equal(row.tokens, tokens);
    assert.equal(row.output, output);
  }
  for (let attempt = 0; attempt < 50; attempt++) {
    const row = await findExecution('claudecode', session);
    if (row.spanCount === 3) {
      assert.equal(row.input, 'Check the order');
      const detail = await read(second, '/traces/' + row.traceId);
      assert.equal(detail.spans.find(span => span.spanId === detail.rootSpanId)?.attributes.input, 'Check the order');
      break;
    }
    if (attempt === 49) assert.fail('late prompt must join the same session without duplicating the model event');
    await delay(100);
  }

  const [traeStatus, trae] = await json(first, '/ingest/upload', 'POST', { task_id: 'trae-snapshot', framework: 'trae',
    timestamp: Date.now(), query: 'Check order from Trae', final_result: 'Trae checked the order', interactions: [] });
  assert.equal(traeStatus, 200, JSON.stringify(trae));
  assert.equal((await findExecution('trae', 'trae-snapshot')).traceId, trae.upload_id);

  const traeSession = 'trae-native-otlp';
  const childSession = 'trae-native-child';
  const traeClock = Date.now() - 20_000;
  const traeEvent = (sessionID, kind, offset, payload, extra = {}) => ({
    sessionID, kind, t: new Date(traeClock + offset).toISOString(), payload, ...extra,
  });
  const recorded = [
    traeEvent(traeSession, 'agent.session.start', 0, {}, { agent_id: 'fixture-builder' }),
    traeEvent(traeSession, 'agent.prompt', 1_000, { query: 'Inspect the order fixture' }),
    traeEvent(traeSession, 'tool.call.start', 2_000, { toolName: 'Read', toolInput: { path: 'order.txt' } }, { trace_id: 'read-order' }),
    traeEvent(traeSession, 'tool.call.end', 3_000, { toolName: 'Read', toolResponse: 'ORDER-7' }, { trace_id: 'read-order' }),
    traeEvent(traeSession, 'agent.response', 4_000, { finalResult: 'Found the order' }),
    traeEvent(traeSession, 'agent.prompt', 5_000, { query: 'Ask another agent to verify it' }),
    traeEvent(childSession, 'agent.subagent.start', 6_000, { parent_session_id: traeSession }, { agent_id: 'fixture-verifier' }),
    traeEvent(childSession, 'agent.prompt', 7_000, { query: 'Verify ORDER-7' }),
    traeEvent(childSession, 'agent.response', 8_000, { finalResult: 'Order verified' }),
    traeEvent(childSession, 'agent.subagent.end', 9_000, { parent_session_id: traeSession }),
    traeEvent(traeSession, 'agent.response', 10_000, { finalResult: 'ORDER-7 was verified by a second agent' }),
    traeEvent(traeSession, 'agent.session.stop', 11_000, {}),
  ];
  const traeReader = new SpoolReader();
  const packet = encodeTraeTrace('trae-st-fixture', traeSession, traeReader.buildSessionState(recorded));
  const expectedTraeSpans = packet.resourceSpans.flatMap(resource => resource.scopeSpans.flatMap(scope => scope.spans));
  const traeBody = JSON.stringify(packet);
  const traeHeaders = { ...nativeHeaders, 'Idempotency-Key': createHash('sha256').update(traeBody).digest('hex') };
  await assertNativeJson(first, 'traces', traeBody, traeHeaders);
  await assertNativeJson(second, 'traces', traeBody, traeHeaders);
  const traeExecution = await findExecution('trae', traeSession);
  const traeDetail = await read(second, '/traces/' + traeExecution.traceId);
  assert.equal(traeDetail.spans.length, expectedTraeSpans.length);
  assert.equal(traeExecution.output, 'Found the order ORDER-7 was verified by a second agent');
  const rootAgent = traeDetail.spans.find(item => item.spanId === traeDetail.rootSpanId);
  const childAgent = traeDetail.spans.find(item => item.attributes['task.id'] === childSession &&
    item.attributes['gen_ai.operation.name'] === 'invoke_agent');
  assert.equal(rootAgent.attributes.input, 'Inspect the order fixture Ask another agent to verify it');
  assert.equal(childAgent.parentSpanId, rootAgent.spanId);
  const traeTool = traeDetail.spans.find(item => item.attributes['gen_ai.tool.name'] === 'Read');
  assert.equal(traeTool.attributes['gen_ai.tool.call.result'], 'ORDER-7');

  const packetLog = content => ({ resourceLogs: [{ resource: { attributes: [attr('service.name', 'standard-otel')] },
    scopeLogs: [{ scope: { name: 'standard-instrumentation', version: '1.2' },
      logRecords: [{ timeUnixNano: startNano, body: { stringValue: content } }] }] }] });
  const packetMetric = count => ({ resourceMetrics: [{ resource: { attributes: [attr('service.name', 'standard-otel')] },
    scopeMetrics: [{ scope: { name: 'standard-instrumentation' },
      metrics: [{ name: 'otel_std_requests', gauge: { dataPoints: [{ asInt: count }] } }] }] }] });
  await assertNativeJson(first, 'logs', JSON.stringify(packetLog('native-json')));
  await assertNativeJson(first, 'metrics', JSON.stringify(packetMetric('4')));
  await assertNativeProtobuf(second, 'logs', 'opentelemetry.proto.collector.logs.v1.ExportLogsServiceRequest', packetLog('native-protobuf'));
  await assertNativeProtobuf(second, 'metrics', 'opentelemetry.proto.collector.metrics.v1.ExportMetricsServiceRequest', packetMetric('5'));

  const malformed = await fetch(first.origin + base + native + 'logs', { method: 'POST', headers: nativeHeaders, body: '{"resourceLogs":"broken"}' });
  assert.equal(malformed.status, 400);
  assert.equal(malformed.headers.get('X-Error-Code'), 'OBSERVATION_TELEMETRY_INVALID');
  assert.ok(malformed.headers.get('X-Error-Id'));
  assert.equal(typeof (await malformed.json()).message, 'string');
  const rejected = await fetch(second.origin + base.replace(project, 'foreign') + native + 'metrics', {
    method: 'POST', headers: nativeHeaders, body: JSON.stringify(packetMetric('6')),
  });
  assert.equal(rejected.status, 403);
  assert.ok(rejected.headers.get('X-Error-Id'));

  const archiveDb = new pg.Client({ connectionString: env.POSTGRESQL_URL });
  await archiveDb.connect();
  try {
    const { rows: batches } = await archiveDb.query(
      'SELECT receipt_id FROM observation_batches WHERE project_id=$1 AND receipt_key=$2', [project, 'native-json-trace']);
    assert.equal(batches.length, 1);
    const archived = await fetch(second.origin + base + '/trace-batches/' + batches[0].receipt_id + '/raw',
      { headers: { Authorization: 'Bearer ' + token } });
    assert.equal(archived.status, 200);
    assert.equal(await archived.text(), nativeBody);
    const { rows: entries } = await archiveDb.query(
      'SELECT signal_kind,record_count,artifact_ref FROM observation_telemetry_batches WHERE project_id=$1', [project]);
    const folder = createHash('sha256').update(JSON.stringify([project, project])).digest('hex');
    const logBodies = [];
    const metricCounts = [];
    for (const entry of entries) {
      const archive = JSON.parse(await readFile(join(env.PLATFORM_ARTIFACT_DIRECTORY, folder, JSON.parse(entry.artifact_ref).id), 'utf8'));
      const scope = archive.resourceLogs ? archive.resourceLogs[0].scopeLogs[0] : archive.resourceMetrics[0].scopeMetrics[0];
      if (scope.scope?.name !== 'standard-instrumentation') continue;
      assert.equal(entry.record_count, 1);
      if (entry.signal_kind === 'logs') logBodies.push(scope.logRecords[0].body.stringValue);
      else metricCounts.push(scope.metrics[0].gauge.dataPoints[0].asInt);
    }
    assert.deepEqual(logBodies.sort(), ['native-json', 'native-protobuf']);
    assert.deepEqual(metricCounts.sort(), ['4', '5']);
  } finally { await archiveDb.end(); }

  const timedSession = 'turn-duration-with-60s-user-wait';
  const observedLogs = [
    { service: 'CodeAgentOC', framework: 'codeagent', prompt: 'user_prompt', outcome: 'api_response',
      duringWait: [['api_request', 49_000, { query_source: 'extract_memories', 'execution.agent_run_id': 'fixture-memory' }],
        ['api_response', 50_000, { 'execution.agent_run_id': 'fixture-memory' }]] },
    { service: 'claude-code', framework: 'claudecode', prompt: 'claude_code.user_prompt', outcome: 'claude_code.assistant_response',
      duringWait: [['claude_code.assistant_response', 50_000, { query_source: 'away_summary' }]] },
    { service: 'deepseek-harness', framework: 'deepseek-harness', prompt: 'user/message', outcome: 'turn/end',
      promptBody: { source: { kind: 'user' }, content: 'Report a timed round' }, duringWait: [['tool/result', 50_000]] },
  ];
  const timedLog = (name, offset, body, fields = {}) => ({
    timeUnixNano: String(BigInt(startNano) + BigInt(offset) * 1_000_000n),
    attributes: [attr('session.id', timedSession), attr('event.name', name), ...Object.entries(fields).map(([key, value]) => attr(key, value))],
    ...(body && { body: { stringValue: JSON.stringify(body) } }),
  });
  for (const [i, [begin, end]] of [[63_000, 65_000], [0, 3_000]].entries()) {
    const resourceLogs = observedLogs.map(({ service, framework, prompt, outcome, promptBody, duringWait }) => {
      const scope = framework === 'codeagent' ? { inference_id: 'request-' + i, 'execution.agent_run_id': timedSession } :
        framework === 'claudecode' ? { 'prompt.id': 'prompt-' + i } : {};
      return {
        resource: { attributes: [attr('service.name', service)] },
        scopeLogs: [{ logRecords: [timedLog(prompt, begin, promptBody, scope), timedLog(outcome, end, undefined, scope),
        ...(framework === 'codeagent' ? [
          timedLog('api_request', begin + 100, undefined, scope),
          ...(i ? [
            timedLog('tool_request', begin + 20, undefined, { ...scope, tool_call_id: 'read-1', function_name: 'read' }),
            timedLog('tool_response', begin + 41, undefined, { ...scope, tool_call_id: 'read-1', function_name: 'read' }),
          ] : []),
        ] : []),
        ...(framework === 'claudecode' ? [
          timedLog('claude_code.api_request', end - 100, undefined, { ...scope, duration_ms: '800', model: 'fixture-model' }),
          ...(i ? [
            timedLog('claude_code.tool_result', begin + 60, undefined,
              { ...scope, duration_ms: '21', tool_use_id: 'read-1', tool_name: 'Read' }),
          ] : []),
        ] : []),
        ...(framework === 'deepseek-harness' ? [
          timedLog('step/start', begin + 20, { turn: 2 - i, step: 1 }),
          timedLog('assistant/message', end - 100, { turn: 2 - i, step: 1 }),
          ...(i ? [
            timedLog('tool/call', end - 70, { turn: 1, step: 1, callId: 'read-1', name: 'read' }),
            timedLog('tool/result', end - 49, { turn: 1, step: 1, callId: 'read-1' }),
          ] : []),
        ] : []),
        ...(i ? duringWait.map(([name, offset, fields]) => timedLog(name, offset, undefined, fields)) : [])] }],
      };
    });
    assert.equal((await json(i ? second : first, '/otlp/v1/logs', 'POST', { resourceLogs }))[0], 200);
  }
  const filteredLogs = clauses => '/observation-data?' + new URLSearchParams({ taskId: timedSession, filters: JSON.stringify(clauses) });
  const latency = (operator, value) => ({ column: 'latency', operator, value });
  let timingRows;
  for (let attempt = 0; attempt < 50; attempt++) {
    timingRows = (await read(second, filteredLogs([latency('>=', 4500), latency('<=', 5500)]))).items;
    if (timingRows.length === 3) break;
    await delay(100);
  }
  assert.deepEqual(timingRows.map(row => row.framework).sort(), observedLogs.map(row => row.framework).sort());
  for (const row of timingRows) {
    assert.equal(row.latencyMs, 5_000);
    const tracePath = '/traces/' + row.traceId;
    const detail = await read(first, tracePath);
    const page = await read(second, tracePath + '?spanLimit=1');
    assert.deepEqual([detail.latencyMs, page.latencyMs], [5_000, 5_000]);
    const timestamps = detail.spans.flatMap(span => [span.startTimeUnixNano, span.endTimeUnixNano].filter(Boolean).map(BigInt))
      .sort((a, b) => a < b ? -1 : Number(a > b));
    assert.equal(timestamps.at(-1) - timestamps[0], 65_000_000_000n);
    assert.ok(page.nextSpanCursor);
    assert.equal((await read(first, tracePath + '?spanLimit=1&spanCursor=' + encodeURIComponent(page.nextSpanCursor))).latencyMs, 5_000);
    const elapsedMs = span => span.endTimeUnixNano && Number(BigInt(span.endTimeUnixNano) - BigInt(span.startTimeUnixNano)) / 1_000_000;
    if (row.framework !== 'deepseek-harness') {
      const root = detail.spans.find(span => span.spanId === detail.rootSpanId);
      assert.equal(root.attributes['gen_ai.operation.name'], 'invoke_agent');
      assert.equal(root.spanId, page.rootSpanId);
      const pairs = [['chat', row.framework === 'claudecode' ? 800 : 1900], ['execute_tool', 21]];
      for (const [operation, duration] of pairs) {
        const span = detail.spans.find(item => item.attributes['gen_ai.operation.name'] === operation && elapsedMs(item) === duration);
        assert.ok(span, operation + ' projects the measured duration for ' + row.framework);
        assert.equal(span.parentSpanId, root.spanId);
        const focused = await read(second, tracePath + '?spanLimit=1&spanId=' + span.spanId);
        assert.equal(focused.rootSpanId, root.spanId);
        const node = focused.spans.find(item => item.spanId === span.spanId);
        assert.equal(elapsedMs(node), duration);
        assert.equal(node.parentSpanId, span.parentSpanId);
      }
    }
    if (row.framework === 'deepseek-harness') {
      const root = detail.spans.find(span => span.spanId === detail.rootSpanId);
      assert.equal(root.name, 'DeepSeek Harness');
      assert.equal(root.spanId, page.rootSpanId);
      const latestModel = detail.spans.filter(span => span.name === 'assistant/message')
        .sort((a, b) => a.startTimeUnixNano.localeCompare(b.startTimeUnixNano)).at(-1);
      const tool = detail.spans.find(span => span.name === 'tool/call');
      assert.ok([latestModel, tool].every(span => span.parentSpanId === root.spanId));
      assert.equal(detail.spans.find(span => span.attributes['gen_ai.tool.call.id'] === 'read-1' &&
        span.name === 'tool/result').parentSpanId, tool.spanId);
      assert.equal(elapsedMs(latestModel), 1880);
      assert.equal(elapsedMs(tool), 21);
      for (const sample of [latestModel, tool]) {
        const focused = await read(second, tracePath + '?spanLimit=1&spanId=' + sample.spanId);
        assert.equal(focused.rootSpanId, root.spanId);
        assert.deepEqual(focused.spans.find(span => span.spanId === sample.spanId), sample);
      }
      const exported = await read(first, tracePath + '/export');
      const initialModel = exported.spans.find(span => span.name === 'assistant/message' && span.spanId !== latestModel.spanId);
      const initialPrompt = exported.spans.filter(span => span.attributes.role === 'user')
        .sort((a, b) => a.startTimeUnixNano.localeCompare(b.startTimeUnixNano))[0];
      const [status, imported] = await json(first, '/traces/imports', 'POST', { ...exported, spans: [root, initialPrompt, initialModel] });
      assert.equal(status, 201, JSON.stringify(imported));
      const importedPath = '/traces/' + imported.rootExecutionId + '?spanLimit=1';
      const importedPage = await read(second, importedPath);
      const importedNext = await read(second, importedPath + '&spanCursor=' + encodeURIComponent(importedPage.nextSpanCursor));
      assert.equal(importedNext.rootSpanId, importedPage.rootSpanId);
      assert.equal(importedNext.spanCount, 3);
      assert.equal(importedPage.latencyMs, 2900);
      assert.equal(importedNext.latencyMs, 2900);
    }
  }
  assert.equal((await read(first, filteredLogs([latency('>=', 60_000)]))).items.length, 0);

  const owner = 'migration-reader';
  const migrate = (...items) => spawnSync(process.execPath, ['--import', 'tsx', 'tools/data-migration/import-records.ts'], {
    cwd: root, env: { ...env, WITTY_DIRECT: '1' }, encoding: 'utf8',
    input: [...items, { kind: 'end' }].map(item => JSON.stringify(item)).join('\n') + '\n',
  });
  const interactions = Array.from({ length: 101 }, (_, i) => ({
    role: 'assistant', timestamp: 1700000001000 + i, content: 'Order status ' + i,
  }));
  const imported = migrate({ kind: 'accounts', source: 'snapshot', online: true, users: [{ username: owner }] },
    { kind: 'execution', owner, bundle: { format: 'agent-insight.trace-bundle', version: 1, rootExecutionId: 'order',
      executions: [{ execution: { id: 'order', timestamp: '2023-11-14T22:13:20Z' }, session: { interactions } }] } });
  assert.equal(imported.status, 2, imported.stderr + imported.stdout);
  const record = imported.stdout.trim().split('\n').map(line => JSON.parse(line)).find(row => row.root === 'order');
  assert.equal(record.spans, 102);
  const verify = () => migrate({ kind: 'verify-header', source: 'snapshot', detailed: true }, { kind: 'verify', owner, record });
  const checked = verify();
  assert.equal(checked.status, 0, checked.stderr + checked.stdout);
  compose('exec', '-T', 'clickhouse', 'clickhouse-client', '--query', `ALTER TABLE observation_spans
    UPDATE span_json=replaceAll(span_json,'Order status 100','Wrong status')
    WHERE trace_id='${record.traceId}' AND position(span_json,'Order status 100')>0 SETTINGS mutations_sync=1`);
  const changed = verify();
  assert.equal(changed.status, 1);
  assert.match(changed.stdout, /TRACE_CONTENT_MISMATCH/);
  assert.match(changed.stdout, /"verifyFailed":1/);
});
