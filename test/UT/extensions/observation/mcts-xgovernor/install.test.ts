import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { decodeOtlpAttributes, decodeOtlpValue, parseOtlp } from '../../../../../packages/core/observation/application/trace-input';
import { createCollectorReplay } from '../../../../support/observation-collector';
import { createObservationRelationshipsMock } from '../../../../../packages/core/observation/adapters/observation-relationships-mock';
import { parseCollaborationBinding, parseCollaborationEvent } from '../../../../../packages/core/observation/validation/observation-relationship-input';

const runCommand = promisify(execFile);
function run(file: string, args: string[], options: { env?: NodeJS.ProcessEnv; cwd?: string } = {}) {
  return runCommand(file, args, { ...options, encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL' });
}
const project = '/v1/projects/default/observation';
const trace = project + '/otlp/v1/traces';
const logs = project + '/otlp/v1/logs';

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');
  return `http://127.0.0.1:${address.port}`;
}

function mctsRepository(home: string, upstream: string) {
  const mcts = join(home, 'Existing MCTS Repository');
  const python = join(mcts, '.venv/bin');
  mkdirSync(python, { recursive: true });
  writeFileSync(join(python, 'python'), '#!/bin/sh\nexec python3 "$@"\n', { mode: 0o700 });
  mkdirSync(join(mcts, 'testcases_union/core'), { recursive: true });
  writeFileSync(join(mcts, 'testcases_union/core/main.py'), '# --output-dir\n');
  writeFileSync(join(mcts, 'testcases_union/config.env'),
    'test -z "${AGENT_INSIGHT_CAPTURE_TOKEN:-}${AGENT_INSIGHT_API_KEY:-}"\nXGOVERNOR_BASE_URL=' + upstream);
  return mcts;
}

test('installed MCTS xGovernor wrapper captures OTLP trace and collaboration over one provisioned bearer', async t => {
  const home = mkdtempSync(join(tmpdir(), 'mcts-xgovernor-install-'));
  const insight = join(home, '.agent-insight');
  mkdirSync(insight);
  const previousConfig = join(insight, '.env');
  const previousContents = 'AGENT_INSIGHT_API_KEY=foreign-legacy-key\n';
  writeFileSync(previousConfig, previousContents);
  const legacyPackage = join(insight, 'collectors/mcts-xgovernor-proxy');
  const legacyEntry = join(legacyPackage, 'run.cjs');
  mkdirSync(legacyPackage, { recursive: true });
  writeFileSync(legacyEntry, '// Previous installed observer');
  const wrapper = join(home, '.local/bin/agent-insight-mcts-run');
  mkdirSync(join(home, '.local/bin'), { recursive: true });
  const legacyWrapper = `#!/bin/sh\n# managed-by-agent-insight-mcts-xgovernor-proxy\nexec '${process.execPath}' '${legacyEntry}' "$@"\n`;
  writeFileSync(wrapper, legacyWrapper, { mode: 0o700 });
  const legacyState = join(insight, 'otel_data/mcts-xgovernor/old-spool');
  mkdirSync(legacyState, { recursive: true });
  writeFileSync(join(legacyState, 'trace.jsonl'), 'Keep the older scope');
  const distribution = join(home, 'distribution');
  const delivered: { path?: string; authorization?: string; oldKey?: string | string[]; body: unknown }[] = [];
  const upstreamCalls: string[] = [];
  const receiver = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    delivered.push({ path: request.url, authorization: request.headers.authorization, oldKey: request.headers['x-witty-api-key'], body });
    const available = request.url === trace || request.url === logs;
    const code = request.headers.authorization !== 'Bearer mcts-fixture-key' ? 401 : available ? 200 : 404;
    response.writeHead(code, { 'content-type': 'application/json', ...(request.url === logs && code === 200
      ? { 'X-Agent-Insight-Observation-Events-Accepted': '1' } : {}) }).end('{}');
  });
  let turnNumber = 0;
  const upstream = createServer((request, response) => {
    upstreamCalls.push(request.url ?? '');
    if (request.url?.endsWith('/events')) {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end('data: {"kind":"output_delta","stream_id":"assistant","sequence":1,"delta":"MCTS fixture answer"}\n\n' +
        'data: {"kind":"turn_completed","usage":{"input_tokens":7,"output_tokens":3}}\n\n');
    } else {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(request.url?.endsWith('/turns') ? JSON.stringify({ turn_id: 'fixture-turn-' + ++turnNumber }) : '{}');
    }
  });
  t.after(async () => {
    await Promise.all([receiver, upstream].map(server => new Promise<void>(done => server.close(() => done()))));
    rmSync(home, { recursive: true, force: true });
  });
  const [receiverOrigin, upstreamOrigin] = await Promise.all([listen(receiver), listen(upstream)]);
  const origin = receiverOrigin.replace('127.0.0.1', '[::ffff:7f00:1]');
  const mcts = mctsRepository(home, upstreamOrigin);
  const env = { ...process.env, HOME: home, AGENT_INSIGHT_HOME: insight, AGENT_INSIGHT_MCTS_REPO_DIR: mcts,
    AGENT_INSIGHT_PLATFORM_URL: origin,
    AGENT_INSIGHT_OTLP_TRACES_URL: origin + trace, AGENT_INSIGHT_CAPTURE_TOKEN: 'mcts-fixture-key',
    AGENT_INSIGHT_API_KEY: 'different-old-environment-key' };
  const builder = resolve('deploy/collectors/build-mcts-xgovernor.mjs');
  await run(process.execPath, [builder, distribution]);
  await run(process.execPath, [builder, distribution]);
  const manifest = JSON.parse(readFileSync(join(distribution, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.installers.map((item: { platform: string }) => item.platform), ['linux', 'macos']);
  assert.deepEqual(manifest.assets, [{ key: 'mcts-xgovernor.assets', file: 'mcts-xgovernor-collector.zip', path: 'mcts-xgovernor-collector.zip' }]);
  const zip = await run('unzip', ['-l', join(distribution, 'mcts-xgovernor-collector.zip')]);
  assert.match(zip.stdout, /mcts-xgovernor-proxy\/install.cjs/);
  const installer = join(distribution, manifest.installers[0].path);
  await assert.rejects(run('bash', [installer], { env: { ...env, AGENT_INSIGHT_CAPTURE_TOKEN: '' } }), /credential/);
  await assert.rejects(run('bash', [installer], { env: { ...env, AGENT_INSIGHT_CAPTURE_TOKEN: 'invalid-test-key' } }), /authentication failed/);
  assert.equal(delivered.length, 1);
  assert.equal(readFileSync(wrapper, 'utf8'), legacyWrapper);
  const installed = await run('bash', [installer], { env });
  assert.match(installed.stdout, /MCTS xGovernor observer installed/);
  const configPath = join(insight, 'collectors/mcts-xgovernor-otlp/config.json');
  assert.equal(statSync(configPath).mode & 0o777, 0o600);
  assert.equal(JSON.parse(readFileSync(configPath, 'utf8')).mctsRepoDir, mcts);
  assert.equal(readFileSync(previousConfig, 'utf8'), previousContents);
  const updatedWrapper = readFileSync(wrapper, 'utf8');
  assert.notEqual(updatedWrapper, legacyWrapper);
  assert.equal(readFileSync(legacyEntry, 'utf8'), '// Previous installed observer');
  await run('bash', [installer], { env });
  assert.equal(readFileSync(wrapper, 'utf8'), updatedWrapper);

  const client = String.raw`
if (process.env.AGENT_INSIGHT_CAPTURE_TOKEN || process.env.AGENT_INSIGHT_API_KEY) throw Error('Capture token leaked into the MCTS command');
const base = process.env.XGOVERNOR_BASE_URL;
const lease = { client_id: 'fixture-client', pid: 1, hostname: 'fixture' };
const api = base + '/api/v1/sessions/';
for (const operation of ['open', 'turns', 'turns']) {
  const result = await fetch(api + operation, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ lease, runtime_id: 'fixture-runtime', text: 'MCTS fixture prompt' }) });
  if (!result.ok) throw Error('Lost upstream response');
  const { turn_id } = await result.json();
  if (turn_id) {
    const stream = await fetch(api + 'fixture-runtime/turns/' + turn_id + '/events').then(response => response.text());
    if (!stream.includes('MCTS fixture answer')) throw Error('Lost upstream SSE bytes');
  }
}
`;
  await run(wrapper, ['--strict', '--', process.execPath, '--input-type=module', '-e', client], { env: {
    ...env, AGENT_INSIGHT_MCTS_REPO_DIR: '', AGENT_INSIGHT_OTLP_TRACES_URL: 'http://127.0.0.1:1' + trace,
    AGENT_INSIGHT_CAPTURE_TOKEN: 'runtime-unpaired-key',
  } });
  assert.deepEqual(upstreamCalls, ['/api/v1/sessions/open', '/api/v1/sessions/turns', '/api/v1/sessions/fixture-runtime/turns/fixture-turn-1/events',
    '/api/v1/sessions/turns', '/api/v1/sessions/fixture-runtime/turns/fixture-turn-2/events']);
  for (const request of delivered.slice(1)) {
    assert.equal(request.authorization, 'Bearer mcts-fixture-key');
    assert.equal(request.oldKey, undefined);
    assert([trace, logs].includes(request.path ?? ''), 'Requests only use the project OTLP endpoints');
  }
  const traces = delivered.filter(item => item.path === trace).flatMap(item => parseOtlp(item.body, true));
  assert(traces.some(span => span.name === 'tool.task'));
  assert(traces.some(span => span.name === 'agent.mcts.coordinator' && span.attributes['agent.insight.trace.completed'] === true));
  const turn = traces.find(span => span.name === 'llm.xgovernor.turn');
  assert.equal(turn?.attributes['output.value'], 'MCTS fixture answer');
  assert.equal(turn?.attributes['llm.token_count.total'], '10');
  const records = delivered.filter(item => item.path === logs).map(item => {
    const { resourceLogs } = item.body as { resourceLogs: { resource: { attributes: unknown }, scopeLogs: {
      scope: { name: string }, logRecords: { eventName: string; timeUnixNano: string; body: unknown }[],
    }[] }[] };
    assert.equal(resourceLogs.length, 1);
    assert.deepEqual(decodeOtlpAttributes(resourceLogs[0].resource.attributes), {
      'service.name': 'mcts-xgovernor', 'agent_insight.framework': 'mcts-xgovernor',
    });
    const [scope] = resourceLogs[0].scopeLogs;
    assert.equal(scope.scope.name, 'agent-insight.mcts-xgovernor');
    assert.equal(scope.logRecords.length, 1);
    assert.match(scope.logRecords[0].timeUnixNano, /^\d{19}$/);
    return scope.logRecords[0];
  });
  const bindings = records.filter(item => item.eventName === 'agent_insight.collaboration.session')
    .map(item => parseCollaborationBinding(decodeOtlpValue(item.body)));
  const relationships = records.filter(item => item.eventName === 'agent_insight.collaboration.event')
    .map(item => parseCollaborationEvent(decodeOtlpValue(item.body)));
  assert.equal(bindings.length, 2);
  assert.equal(relationships.length, 1);
  assert(bindings.some(binding => binding.sessionId === relationships[0].fromSessionId));
  assert(bindings.some(binding => binding.sessionId === relationships[0].toSessionId));

  const collaborations = createObservationRelationshipsMock({ observation: { async listTraces() { return { items: [] }; } } });
  const replay = createCollectorReplay({ collaborations });
  for (const item of delivered.slice(1)) {
    await replay.ingest(item.path === logs ? 'logs' : 'traces', item.body);
  }
  const indexed = await replay.read();
  const coordinator = indexed.find(row => row.detail.spans.some(span => span.name === 'agent.mcts.coordinator'));
  assert.ok(coordinator);
  assert.equal(coordinator.executions[0].framework, 'mcts-xgovernor');
  const turns = indexed.flatMap(row => row.detail.spans).filter(span => span.name === 'llm.xgovernor.turn');
  assert.equal(turns.length, 2);
  assert.equal(turns[0].traceId, turns[1].traceId);
  assert.notEqual(turns[0].traceId, coordinator.detail.traceId);
  assert.notEqual(turns[0].spanId, turns[1].spanId);
  const [storedTurn] = turns;
  assert.equal(storedTurn?.attributes.output, 'MCTS fixture answer');
  assert.equal(storedTurn?.attributes['gen_ai.usage.input_tokens'], '7');
  assert.equal(storedTurn?.attributes['gen_ai.usage.output_tokens'], '3');
  const [handoff] = relationships;
  const graph = await collaborations.getCollaboration(replay.context, handoff.collaborationId, { offset: 0, limit: 10 });
  assert.deepEqual(graph.events.map(({ fromSessionId, toSessionId, eventId }) => ({ fromSessionId, toSessionId, eventId })),
    [{ fromSessionId: handoff.fromSessionId, toSessionId: handoff.toSessionId, eventId: handoff.eventId }]);
  assert.equal(readFileSync(join(legacyState, 'trace.jsonl'), 'utf8'), 'Keep the older scope');
});

test('Unix standard installer discovers an MCTS checkout or asks its controlling terminal', async t => {
  if (process.platform === 'win32') return t.skip('The MCTS standard installer runs on Unix.');
  const home = mkdtempSync(join(tmpdir(), 'mcts-xgovernor-tui-'));
  const server = createServer((request, response) => {
    request.resume();
    response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  });
  t.after(async () => {
    await new Promise<void>(done => server.close(() => done()));
    rmSync(home, { recursive: true, force: true });
  });
  const origin = await listen(server);
  const mcts = mctsRepository(home, origin);
  const distribution = join(home, 'distribution');
  await run(process.execPath, [resolve('deploy/collectors/build-mcts-xgovernor.mjs'), distribution]);
  const installer = join(distribution, 'mcts-xgovernor-setup.sh');
  const env = { ...process.env, HOME: home, AGENT_INSIGHT_MCTS_REPO_DIR: '',
    AGENT_INSIGHT_MCTS_UPSTREAM_URL: '', AGENT_INSIGHT_MCTS_PYTHON: '', AGENT_INSIGHT_CAPTURE_TOKEN: 'mcts-fixture-key',
    AGENT_INSIGHT_OTLP_TRACES_URL: origin + trace, AGENT_INSIGHT_PLATFORM_URL: origin };
  const advanced = String.raw`
import errno, os, pty, select, signal, sys, time
pid, terminal = pty.fork()
if pid == 0:
    os.execlp('bash', 'bash', sys.argv[1])
prompt = b'Absolute MCTS repository path:'
output = bytearray()
sent = False
deadline = time.monotonic() + 8
while time.monotonic() < deadline:
    ready, _, _ = select.select([terminal], [], [], 1)
    if not ready:
        continue
    try:
        data = os.read(terminal, 4096)
    except OSError as error:
        if error.errno != errno.EIO: raise
        break
    if not data:
        break
    output.extend(data)
    if not sent and prompt in output:
        os.write(terminal, os.fsencode(sys.argv[2]) + b'\n')
        sent = True
else:
    os.kill(pid, signal.SIGKILL)
sys.stdout.buffer.write(output)
raise SystemExit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
`;
  const interactive = join(home, 'interactive-settings');
  const outcome = await run('python3', ['-I', '-c', advanced, installer, mcts], {
    cwd: home, env: { ...env, AGENT_INSIGHT_HOME: interactive },
  });
  assert.match(outcome.stdout, /Absolute MCTS repository path:/);
  const config = 'collectors/mcts-xgovernor-otlp/config.json';
  assert.equal(JSON.parse(readFileSync(join(interactive, config), 'utf8')).mctsRepoDir, mcts);
  const repeat = await run('python3', ['-I', '-c', advanced, installer, mcts], {
    cwd: home, env: { ...env, AGENT_INSIGHT_HOME: interactive },
  });
  assert.doesNotMatch(repeat.stdout, /Absolute MCTS repository path:/);

  const discovered = join(home, 'discovered-settings');
  const fromCheckout = await run('bash', [installer], {
    cwd: join(mcts, 'testcases_union/core'), env: { ...env, AGENT_INSIGHT_HOME: discovered },
  });
  assert.doesNotMatch(fromCheckout.stderr, /Absolute MCTS repository path:/);
  assert.equal(JSON.parse(readFileSync(join(discovered, config), 'utf8')).mctsRepoDir, realpathSync(mcts));

  const unattended = join(home, 'unattended-settings');
  const headless = await run('python3', ['-I', '-c', 'import os, sys; os.setsid(); os.execlp("bash", "bash", sys.argv[1])', installer], {
    cwd: home, env: { ...env, AGENT_INSIGHT_HOME: unattended },
  });
  assert.doesNotMatch(headless.stderr, /Absolute MCTS repository path:/);
  assert.equal(JSON.parse(readFileSync(join(unattended, config), 'utf8')).upstreamUrl, 'http://127.0.0.1:8787');
});
