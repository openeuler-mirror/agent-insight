import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createFilesystemInstallDownloads } from '../../../../packages/core/foundation/device-management/adapters/install-artifacts';
import { parseOtlp } from '../../../../packages/core/observation/application/trace-input';
import { createCollectorReplay } from '../../../support/observation-collector';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const require = createRequire(import.meta.url);
const context = { projectId: 'default', workspaceId: 'default', principalId: 'fixture', requestId: 'fixture' };
const tracePath = '/v1/projects/default/observation/otlp/v1/traces';
const token = 'synthetic-codex-capture-key-20261202';

test('published Codex installers preserve the profile and collect using the authenticated loopback relay', async t => {
  const scratch = mkdtempSync(join(tmpdir(), 'agent-insight-codex-install-'));
  t.after(() => rmSync(scratch, { recursive:true, force:true }));
  const distribution = join(scratch, 'dist');
  const built = spawnSync(process.execPath, [join(root, 'deploy/collectors/build-codex.mjs'), distribution],
    { encoding:'utf8' });
  assert.equal(built.status, 0, built.stderr);
  const files = createFilesystemInstallDownloads(distribution);
  for (const platform of ['linux', 'macos', 'windows'] as const) {
    assert.deepEqual(await files.listFrameworks?.(platform), ['codex']);
  }
  const unix = await files.getInstaller(context, {platform:'linux',variant:'standard',frameworks:['codex']});
  const win = await files.getInstaller(context, {platform:'windows',variant:'standard',frameworks:['codex']});
  assert.equal(win.filename.endsWith('.ps1'), true);
  assert.ok(win.bytes.toString().includes('$LASTEXITCODE'));
  const bundle = await files.getAsset(context, {key:'codex.assets',file:'codex-collector-bundle.zip'});
  assert.equal(bundle.bytes.subarray(0, 4).toString('hex'), '504b0304');

  const wire: { authorization?: string; path?: string; payload: unknown }[] = [];
  const receiver = createServer(async (req,res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    wire.push({ authorization:req.headers.authorization, path:req.url, payload:JSON.parse(Buffer.concat(chunks).toString()) });
    res.writeHead(200,{'Content-Type':'application/json'}).end('{}');
  });
  await new Promise<void>(resolve => receiver.listen(0,'127.0.0.1',resolve));
  t.after(() => receiver.close());
  const address=receiver.address();
  assert.ok(address && typeof address !== 'string');
  const endpoint = 'http://[::ffff:7f00:1]:' + address.port + tracePath;
  const bin=join(scratch,'bin'), home=join(scratch,'codex-home'), insight=join(scratch,'insight');
  mkdirSync(home);
  mkdirSync(bin);
  writeFileSync(join(bin,'codex'),'#!/bin/sh\nprintf "codex-cli 0.171.0\\n"\n',{mode:0o700});
  writeFileSync(join(home,'config.toml'),'model = "my-model"\n');
  const env = { PATH:bin+':'+process.env.PATH, CODEX_HOME:home, AGENT_INSIGHT_HOME:insight,
    AGENT_INSIGHT_OTLP_TRACES_URL:endpoint, AGENT_INSIGHT_CAPTURE_TOKEN:token };
  const portProbe = createServer();
  await new Promise<void>(resolve => portProbe.listen(0, '127.0.0.1', resolve));
  const port = portProbe.address();
  assert.ok(port && typeof port !== 'string');
  await new Promise<void>((resolve, reject) => portProbe.close(error => error ? reject(error) : resolve()));
  const collector=join(insight,'collectors/codex');
  const configPath=join(collector,'config.json');
  const collectorSource = join(root, 'extensions/observation/agent-runtimes/codex');
  const { CodexTraceCore } = require(join(collectorSource, 'collector/codex-trace-core.cjs'));
  const { canonicalEventsToOtlp } = require(join(collectorSource, 'shared/trace-transport.cjs'));
  const turns = createCollectorReplay();
  for (const i of [1, 0, 1]) {
    const events: unknown[] = [];
    const collector = new CodexTraceCore({ writer: { async append(event: unknown) { events.push(event); } } });
    const hook = { session_id: 'fixture-thread', turn_id: 'turn-' + i };
    const start = 1700000000000 + i * 63000;
    await collector.processHook({ ...hook, hook_event_name: 'UserPromptSubmit', timestamp_ms: start, prompt: 'Question ' + i });
    await collector.processHook({ ...hook, hook_event_name: 'Stop', timestamp_ms: start + 3000 - i * 1000, last_assistant_message: 'Reply ' + i });
    await turns.ingest('traces', canonicalEventsToOtlp(events, { framework: 'codex' }));
  }
  const sessions = await turns.read();
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].executions[0].input, 'Question 0');
  assert.equal(sessions[0].executions[0].output, 'Reply 1');
  assert.equal(sessions[0].detail.latencyMs, 5000);
  const captured: unknown[] = [];
  const start = 1700000000000;
  const boot = () => new CodexTraceCore({ now: () => start + 7000, writer: { async append(event: unknown) { captured.push(event); } } });
  const before = boot();
  const toolHook = { session_id: 'tool-session', turn_id: 'tool-turn' };
  const record = (name: string, ms: number, fields: Record<string, string>) => ({
    timeUnixNano: String(BigInt(start + ms) * 1000000n),
    attributes: Object.entries({ 'event.name': name, 'conversation.id': toolHook.session_id, 'turn.id': toolHook.turn_id, ...fields })
      .map(([key, stringValue]) => ({ key, value: { stringValue } })),
  });
  const packet = (...logRecords: unknown[]) => ({ resourceLogs: [{ scopeLogs: [{ logRecords }] }] });
  const answer = (ms: number) => record('codex.sse_event', ms, {
    'event.kind': 'response.completed', model: 'test', output: 'yes', input_tokens: '10', output_tokens: '3',
  });
  await before.processHook({ ...toolHook, hook_event_name: 'UserPromptSubmit', timestamp_ms: start, prompt: 'check' });
  await before.processOtel(packet(answer(1000), record('codex.tool_result', 6000,
    { 'tool.name': 'bash', call_id: 'bash1', duration_ms: '5000', output: 'OK' })));
  const after = boot();
  after.restore(JSON.parse(JSON.stringify(before.snapshot())));
  await after.processOtel(packet(answer(7000)));
  await after.processHook({ ...toolHook, hook_event_name: 'Stop', timestamp_ms: start + 7000, last_assistant_message: 'yes' });
  const timed = createCollectorReplay();
  await timed.ingest('traces', canonicalEventsToOtlp(captured, { framework: 'codex' }));
  const [run] = await timed.read();
  assert.deepEqual(run.detail.spans.filter(item => /^(llm|tool)\./.test(item.name))
    .map(item => [item.name, Number(BigInt(item.endTimeUnixNano!) - BigInt(item.startTimeUnixNano)) / 1e6]),
  [['llm.test', 1000], ['tool.bash', 5000], ['llm.test', 1000]]);
  const { collectorStateDir } = require(join(collectorSource, 'shared/trace-transport.cjs'));
  const { captureScope } = require(join(collectorSource, 'collector/config-core.cjs'));
  const legacyKey = 'old-codex-key-fixture';
  const secret = 'private-legacy-relay-secret';
  const legacyState = collectorStateDir('codex', legacyKey, scratch, insight);
  const captureState = collectorStateDir('codex', captureScope(endpoint, token), scratch, insight);
  mkdirSync(collector, {recursive:true});
  mkdirSync(legacyState, {recursive:true});
  writeFileSync(join(legacyState, 'pending-batch.json'), 'legacy queued data');
  writeFileSync(configPath, JSON.stringify({apiKey:legacyKey, endpoint:'http://legacy.example/api/ingest/otel/v1/traces',
    relayPort:port.port, installSecret:secret, homeDir:scratch}));
  const legacyScript = join(collector, 'relay.cjs');
  writeFileSync(legacyScript, `
const { createServer } = require('node:http');
const { existsSync, writeFileSync } = require('node:fs');
const { hostname } = require('node:os');
const { join } = require('node:path');
const [directory, port, secret] = process.argv.slice(2);
const owner = {version:1,pid:process.pid,host:hostname(),startedAt:new Date().toISOString(),token:'fixture-lock'};
writeFileSync(join(directory,'relay-state.json'), JSON.stringify({...owner,port:Number(port)}));
writeFileSync(join(directory,'relay.lock'), JSON.stringify(owner));
createServer((req,res) => {
  if (req.url !== '/status' || req.headers['x-agent-insight-relay'] !== secret) return res.writeHead(403).end();
  const activeTurns = existsSync(join(directory,'idle')) ? [] : [{sessionId:'in-progress'}];
  res.end(JSON.stringify({connected:true,activeTurns,leases:0}));
}).listen(Number(port),'127.0.0.1',() => { console.log('ready'); });
`);
  const legacy = spawn(process.execPath, [legacyScript, legacyState, String(port.port), secret],
    {stdio:['ignore','pipe','inherit']});
  t.after(() => { legacy.kill(); });
  await once(legacy.stdout, 'data');
  const exited = once(legacy, 'exit', { signal: AbortSignal.timeout(8000) });
  void exited.catch(() => {});
  const install = () => spawnSync('bash',['-s','--','--relay-port',String(port.port)], {input:unix.bytes,env,encoding:'utf8'});
  const busy = install();
  assert.equal(busy.status,1);
  assert.match(busy.stderr,/finish active captures/);
  assert.equal(legacy.exitCode,null);
  assert.equal(JSON.parse(readFileSync(configPath,'utf8')).apiKey,legacyKey);
  writeFileSync(join(legacyState,'idle'),'');
  const installed = install();
  assert.equal(installed.status,0,installed.stderr);
  assert.ok(!(installed.stderr+installed.stdout).includes(token));
  assert.deepEqual(await exited, [null,'SIGTERM']);
  const readRelayPid = () => JSON.parse(readFileSync(join(captureState, 'relay-state.json'),'utf8')).pid;
  const pid = readRelayPid();
  t.after(() => { try { process.kill(pid, 'SIGTERM'); } catch {} });
  assert.notEqual(pid,legacy.pid);
  const reinstalled = install();
  assert.equal(reinstalled.status,0,reinstalled.stderr);
  assert.equal(readRelayPid(),pid);
  assert.equal(readFileSync(join(legacyState,'pending-batch.json'),'utf8'),'legacy queued data');
  const config=JSON.parse(readFileSync(configPath,'utf8'));
  assert.equal(config.endpoint,endpoint);
  assert.equal(config.apiKey,token);
  assert.equal(statSync(configPath).mode & 0o777,0o600);
  assert.match(readFileSync(join(home,'config.toml'),'utf8'),/model = "my-model"/);
  assert.ok(JSON.parse(readFileSync(join(home,'hooks.json'),'utf8')).hooks.UserPromptSubmit.length > 0);
  const assets = JSON.parse(readFileSync(join(collector,'install-state.json'),'utf8'));
  assert.ok(assets.vsixPath?.endsWith('.vsix'));
  assert.equal(readFileSync(assets.vsixPath).subarray(0,4).toString('hex'),'504b0304');
  assert.ok(readFileSync(assets.vsixPath).includes(Buffer.from('extension/ide-trace-core.cjs')));

  const { createRelay, loadCollectorConfig }=require(join(collector,'relay.cjs'));
  const { DurableTraceWriter } = require(join(collector,'../shared/trace-transport.cjs'));
  const stateDir = join(scratch,'relay-state');
  const writer = new DurableTraceWriter({ framework:'codex', stateDir });
  const traceId = 'e'.repeat(32), spanId = '1'.repeat(16);
  const now = Date.now();
  const rollout = { traceId, spanId, sessionId:'rollout-thread', eventId:'native-rollout-result', kind:'llm',
    name:'llm.gpt-6.2-sol', startTimeMs:now, endTimeMs:now,
    attributes:{ 'codex.execution.id':'rollout-thread:turn:turn-id', 'codex.content.source':'rollout' } };
  const lifecycle = { ...rollout, spanId:'2'.repeat(16), eventId:'native-rollout-execution', kind:'agent', name:'agent.codex',
    attributes:{ 'codex.execution.id':'rollout-thread:turn:turn-id', 'codex.lifecycle.event_type':'execution_snapshot' } };
  for (const event of [
    { ...rollout, output:'initial native result' },
    { ...rollout, startTimeMs:now+5, endTimeMs:now+5, output:'latest native result' },
    { ...rollout, traceId:'f'.repeat(32), output:'same span id in another trace' },
    { ...lifecycle, endTimeMs:now+9, output:'completed native execution',
      attributes:{ ...lifecycle.attributes, 'codex.execution.status':'completed' } },
    { ...lifecycle, endTimeMs:now+12, attributes:{ ...lifecycle.attributes, 'codex.execution.status':'in_progress' } },
  ]) await writer.append(event);
  const local = await createRelay({config:loadCollectorConfig(configPath),port:0,stateDir});
  await local.start();
  t.after(() => local.stop());
  const base = 'http://127.0.0.1:'+local.address().port;
  assert.equal((await fetch(base+'/status')).status,401);
  const headers={'content-type':'application/json','x-agent-insight-relay':config.installSecret};
  const hook= (event: Record<string, unknown>) => fetch(base+'/hook',{method:'POST',headers,body:JSON.stringify({
    session_id:'fixture-session',cwd:scratch,...event,
  })});
  await hook({hook_event_name:'UserPromptSubmit',prompt:'codex fixture prompt'});
  await hook({hook_event_name:'Stop',last_assistant_message:'codex fixture result'});
  assert.equal((await fetch(base+'/flush',{method:'POST',headers,body:'{}'})).status,200);
  assert.ok(wire.length);
  assert.ok(wire.every(batch=>batch.path===tracePath && batch.authorization==='Bearer '+token));
  const spans=wire.flatMap(batch=>parseOtlp(batch.payload));
  assert.deepEqual(spans.filter(span=>span.spanId===spanId).map(span=>[span.traceId,span.attributes['output.value']]), [
    [traceId,'latest native result'], ['f'.repeat(32),'same span id in another trace'],
  ]);
  assert.equal(spans.find(span=>span.spanId===lifecycle.spanId)?.attributes['codex.execution.status'],'completed');
  assert.ok(spans.some(span=>JSON.stringify(span).includes('codex fixture prompt')));
  assert.ok(spans.some(span=>JSON.stringify(span).includes('codex fixture result')));

  const { createAppServerProtocolObserver, deliverLifecycleEvent }=require(join(collector,'app-server-proxy.cjs'));
  const observer=createAppServerProtocolObserver({
    onEvent: (event:unknown) => deliverLifecycleEvent(event, { ...config, relayPort:local.address().port }),
  });
  await observer.observeMessage({id:1,method:'thread/start',params:{}},'client');
  await observer.observeMessage({id:1,result:{thread:{id:'fixture-thread'}}});
  await observer.observeMessage({id:2,method:'turn/start',params:{threadId:'fixture-thread',input:[{type:'text',text:'app server fixture prompt'}]}},'client');
  await observer.observeMessage({id:2,result:{turn:{id:'fixture-turn'}}});
  await observer.observeMessage({method:'turn/completed',params:{threadId:'fixture-thread',turn:{id:'fixture-turn',status:'completed'}}});
  let completed;
  for (let attempt = 0; attempt < 10 && !completed; attempt++) {
    await fetch(base+'/flush',{method:'POST',headers,body:'{}'});
    completed = wire.flatMap(batch=>parseOtlp(batch.payload)).find(span =>
      span.attributes['codex.execution.id'] === 'fixture-thread:turn:fixture-turn' &&
      span.attributes['codex.execution.status'] === 'completed');
    if (!completed) await wait(30);
  }
  assert.ok(completed);
  assert.match(JSON.stringify(completed), /app server fixture prompt/);
  const replay = createCollectorReplay();
  for (const batch of wire) await replay.ingest('traces', batch.payload);
  const traces = await replay.read();
  const completedTrace = traces.find(trace => trace.detail.traceId === completed.traceId);
  assert.ok(completedTrace);
  const [execution] = completedTrace.executions;
  assert.equal(execution.framework, 'codex');
  assert.equal(execution.input, 'app server fixture prompt');
  assert.equal(execution.traceStatus, 'success');
  assert.ok(traces.some(trace => trace.executions.some(row => row.output === 'codex fixture result')));
});

test('Codex keeps existing exporter details private and refuses incompatible nested and inline config', () => {
  const { installOtelBlock } = require(join(root,'extensions/observation/agent-runtimes/codex/collector/config-core.cjs'));
  for (const config of [
    '[otel]\nexporter = { otlp-http = { endpoint = "https://collector.example", headers = { Authorization = "private-foreign-token" } } }\n',
    '[otel.exporter.otlp-http]\nendpoint = "https://collector.example"\n',
    'otel = { exporter = "none" }\n',
  ]) {
    const result = installOtelBlock(config, { relayPort:43191, installSecret:'relay-fixture-value' });
    assert.equal(result.source, config);
    assert.equal(result.conflict, true);
    assert.ok(!result.reason.includes('private-foreign-token'));
  }
});
