import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { replayCollectorTrace } from '../../../../support/observation-collector';

const repository = fileURLToPath(new URL('../../../../../', import.meta.url));
const projectPath = '/v1/projects/default/observation/otlp/v1/traces';

async function until(check: () => boolean) {
  const deadline = Date.now() + 8000;
  while (!check()) {
    if (Date.now() > deadline) assert.fail('The installed WorkBuddy collector did not reach the expected state');
    await delay(20);
  }
}

function write(file: string, content: string) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

test('Windows WorkBuddy retires its old task and persists a scoped OTLP retry across reinstalls', async t => {
  const home = mkdtempSync(join(tmpdir(), 'agent-insight-workbuddy-'));
  const insight = join(home, '.agent-insight');
  const distribution = join(home, 'distribution');
  const legacy = join(insight, 'otel_data/workbuddy/config.json');
  const legacySpool = join(insight, 'otel_data/workbuddy/old/spool.jsonl');
  write(legacy, '{"endpoint":"https://legacy.example","apiKey":"legacy-test"}');
  write(legacySpool, 'old transfer');
  const unrelated = { key: 'existing', path: 'existing.txt' };
  write(join(distribution, 'manifest.json'), JSON.stringify({ version: 1, installers: [], assets: [unrelated] }));
  write(join(home, '.workbuddy/sessions/312.json'), JSON.stringify({ sessionId: 'session-fixture', mode: 'agent', version: '5.5.3' }));
  const watcherPath = join(home, '.workbuddy/traces/312/trace_existing.json');
  write(watcherPath, '{');
  const uploads: { path?: string; authorization?: string; oldHeader?: string | string[]; body: string }[] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      uploads.push({ path: request.url, authorization: request.headers.authorization, oldHeader: request.headers['x-witty-api-key'], body });
      response.writeHead(uploads.length === 1 ? 503 : 200).end();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');
  const origin = `http://[::ffff:7f00:1]:${address.port}`;
  const children: ChildProcess[] = [];
  t.after(async () => {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child, 'exit');
    }
    await new Promise<void>(done => server.close(() => done()));
    rmSync(home, { recursive: true, force: true });
  });

  const builder = resolve(repository, 'deploy/collectors/build-workbuddy.mjs');
  execFileSync(process.execPath, [builder, distribution]);
  execFileSync(process.execPath, [builder, distribution]);
  const manifest = JSON.parse(readFileSync(join(distribution, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.installers, [{ variant: 'standard', platform: 'windows', frameworks: ['workbuddy'], path: 'workbuddy-setup.ps1' }]);
  assert(manifest.assets.some((asset: { key: string }) => asset.key === unrelated.key));
  assert.equal(manifest.assets.filter((asset: { key: string }) => asset.key === 'workbuddy-collector').length, 6);
  const powershell = readFileSync(join(distribution, 'workbuddy-setup.ps1'), 'utf8');
  assert.match(powershell, /WorkBuddy\.exe/);
  assert.match(powershell, /ELECTRON_RUN_AS_NODE/);
  assert(!powershell.includes('capture-first'));
  const staging = join(distribution, 'workbuddy-collector');
  const { installWorkBuddy } = await import(pathToFileURL(join(staging, 'workbuddy_setup.mjs')).href);
  const commands: [string, string[]][] = [];
  const definitions: string[] = [];
  function run(command: string, args: string[]) {
    commands.push([command, args]);
    if (command === 'whoami.exe') return { status: 0, stdout: '"FIXTURE\\local","S-1-5-21-1234-1001"' };
    if (args.includes('/xml')) definitions.push(readFileSync(args[args.indexOf('/xml') + 1], 'utf16le'));
    return { status: 0 };
  }
  const env = { ...process.env, SystemRoot: 'C:\\Windows', AGENT_INSIGHT_HOME: insight,
    AGENT_INSIGHT_PLATFORM_URL: origin, AGENT_INSIGHT_OTLP_TRACES_URL: origin + projectPath,
    AGENT_INSIGHT_CAPTURE_TOKEN: 'capture-first', AGENT_INSIGHT_API_KEY: 'unknown-legacy-test' };
  await assert.rejects(installWorkBuddy({ home, platform: 'win32', run, env: { ...env, AGENT_INSIGHT_CAPTURE_TOKEN: '' } }), /credential/);
  await assert.rejects(installWorkBuddy({ home, platform: 'win32', run,
    env: { ...env, AGENT_INSIGHT_OTLP_TRACES_URL: 'https://unrelated.example' + projectPath } }), /endpoint/);
  assert.equal(commands.length, 0);
  const installed = await installWorkBuddy({ home, platform: 'win32', run, env });
  await installWorkBuddy({ home, platform: 'win32', run, env });
  assert(commands.some(([command, args]) => command === 'icacls.exe' && args.includes('/inheritance:r') && args.includes('*S-1-5-21-1234-1001:(OI)(CI)F')));
  assert.deepEqual(commands.filter(([command]) => command === 'schtasks.exe').map(([_, args]) => args[0]),
    ['/end', '/create', '/change', '/run', '/end', '/create', '/change', '/run']);
  assert(commands.filter(([command]) => command === 'schtasks.exe').every(([_, args]) => args[2] !== 'AgentInsight-WorkBuddyCollector'));
  const lifecycle = commands.filter(([command, args]) => command === 'powershell.exe' || command === 'schtasks.exe' && ['/change', '/run'].includes(args[0]));
  assert.deepEqual(lifecycle.map(([command, args]) => command === 'powershell.exe' ? command : args[0]),
    ['powershell.exe', '/change', '/run', 'powershell.exe', '/change', '/run']);
  for (const [, args] of lifecycle.filter(([command]) => command === 'powershell.exe')) {
    const script = args.at(-1)!;
    assert.match(script, /'AgentInsight-WorkBuddyCollector'/);
    assert(script.includes(join(insight, 'packages/workbuddy/collector-launcher.vbs')));
    assert(script.includes(join(insight, 'packages/workbuddy/collector.mjs')));
    assert.match(script, /Disable-ScheduledTask/);
    assert.match(script, /Stop-ScheduledTask/);
    assert.match(script, /S-1-5-21-1234-1001/);
  }
  assert.match(definitions[0], /<LogonTrigger>/);
  assert.match(definitions[0], /<Enabled>false<\/Enabled>/);
  assert.match(definitions[0], /<RestartOnFailure>/);
  assert.match(definitions[0], /<LogonType>InteractiveToken<\/LogonType>/);
  const failedRetirement: string[] = [];
  await assert.rejects(installWorkBuddy({ home, platform: 'win32', env, run(command: string, args: string[]) {
    if (command === 'powershell.exe') return { status: 1 };
    if (command === 'schtasks.exe') failedRetirement.push(args[0]);
    return run(command, args);
  } }), /retire the legacy WorkBuddy collector/);
  assert.deepEqual(failedRetirement, ['/end', '/create']);
  assert.deepEqual(JSON.parse(readFileSync(installed.configPath, 'utf8')), { endpoint: origin + projectPath, apiKey: 'capture-first' });
  assert(!JSON.stringify(commands).includes('capture-first'));
  assert(!readFileSync(installed.launcherPath, 'utf8').includes('capture-first'));
  function start() {
    const child = spawn(process.execPath, [installed.collectorPath, installed.configPath], {
      env: { ...env, HOME: home, USERPROFILE: home, AGENT_INSIGHT_CAPTURE_TOKEN: 'ignored-after-install',
        AGENT_INSIGHT_OTLP_TRACES_URL: 'http://127.0.0.1:1' + projectPath },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    let error = '';
    child.stdout.on('data', chunk => { output += String(chunk); });
    child.stderr.on('data', chunk => { error += String(chunk); });
    children.push(child);
    return { child, ready: () => {
      assert.equal(child.exitCode, null, `WorkBuddy child exited: ${output} ${error}`);
      return output.includes('采集器已启动');
    } };
  }
  const first = start();
  await until(first.ready);
  await delay(300);
  assert.equal(uploads.length, 0);
  const now = new Date().toISOString();
  function trace(id: string) {
    return JSON.stringify({ trace: { traceId: id, startedAt: now, endedAt: now, name: 'Agent workflow', status: 'ok' }, spans: [
      { traceId: id, spanId: 'agent-1', type: 'agent', name: 'cli', startedAt: now, endedAt: now, status: 'ok' },
      { traceId: id, spanId: 'model-1', parentId: 'agent-1', type: 'generation', name: 'generation', startedAt: now, endedAt: now, status: 'ok',
        toolInput: JSON.stringify([{ role: 'user', content: 'WorkBuddy retry fixture' }]),
        toolOutput: JSON.stringify([{ model: 'fixture-model', choices: [{ message: { content: 'Trace reported' }, finish_reason: 'stop' }] }]) },
    ] });
  }
  const nativeTraceId = 'trace_' + '1'.repeat(32);
  write(watcherPath, trace(nativeTraceId));
  await until(() => uploads.length >= 1);
  const stopped = once(first.child, 'exit');
  first.child.kill('SIGKILL');
  await stopped;
  rmSync(watcherPath);
  const second = start();
  await until(second.ready);
  await until(() => uploads.length >= 2);
  assert.equal(uploads[1].body, uploads[0].body);
  const newTrace = join(dirname(watcherPath), 'trace_new.json');
  const hexTraceId = '2'.repeat(32);
  write(newTrace, trace(hexTraceId));
  await until(() => uploads.length >= 3);
  const finished = once(second.child, 'exit');
  second.child.kill();
  await finished;
  assert.equal(uploads[2].path, projectPath);
  assert(uploads.every(upload => upload.authorization === 'Bearer capture-first' && upload.oldHeader === undefined));
  const payload = JSON.parse(uploads[2].body);
  assert(payload.resourceSpans[0].resource.attributes.some((attribute: { key: string; value: { stringValue?: string } }) =>
    attribute.key === 'session.id' && attribute.value.stringValue === 'session-fixture'));
  assert(uploads[2].body.includes('fixture-model'));
  const { detail, executions: [execution] } = await replayCollectorTrace(Buffer.from(uploads[2].body));
  assert.equal(execution.framework, 'workbuddy');
  assert.equal(execution.model, 'fixture-model');
  assert.equal(detail.traceId, hexTraceId);
  assert.equal(execution.input, 'WorkBuddy retry fixture');
  assert.equal(execution.llmCalls, 1);
  const model = detail.spans.find(span => span.attributes['gen_ai.operation.name'] === 'chat');
  assert.ok(model);
  assert.equal(model.attributes.output, 'Trace reported');
  const agent = detail.spans.find(span => span.spanId === model.parentSpanId);
  assert.ok(agent);
  assert.equal(agent.parentSpanId, detail.rootSpanId);
  const { detail: recovered } = await replayCollectorTrace(Buffer.from(uploads[1].body));
  assert.match(recovered.traceId, /^[a-f0-9]{32}$/);
  assert.notEqual(recovered.traceId, detail.traceId);
  assert.equal(recovered.spans.find(span => span.spanId === recovered.rootSpanId)?.attributes['workbuddy.trace_id'], nativeTraceId);
  assert.equal(recovered.spans.length, detail.spans.length);
  assert.equal(readFileSync(legacy, 'utf8'), '{"endpoint":"https://legacy.example","apiKey":"legacy-test"}');
  assert.equal(readFileSync(legacySpool, 'utf8'), 'old transfer');
});
