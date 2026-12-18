import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { createCollectorReplay } from '../../../support/observation-collector';

test('the packaged Pi Agent extension preserves native settings and exports stable task spans with the personal key', async t => {
  const root = mkdtempSync(join(tmpdir(), 'pi-agent-install-'));
  const home = join(root, 'temporary home');
  const insight = join(root, 'custom insight');
  const profile = join(home, '.pi', 'agent');
  const bin = join(home, 'bin');
  const output = join(root, 'distribution');
  mkdirSync(profile, { recursive: true });
  mkdirSync(bin);
  const oldPackage = join(home, '.agent-insight', 'collectors', 'pi-agent');
  const unrelatedPackage = join(home, 'my-plugins', 'collectors', 'pi-agent');
  const oldConfig = '{"endpoint":"https://prior.example/api/ingest/otel/v1/traces","apiKey":"prior-key"}';
  for (const packagePath of [oldPackage, unrelatedPackage]) mkdirSync(packagePath, { recursive: true });
  writeFileSync(join(oldPackage, 'package.json'), readFileSync(resolve('extensions/observation/agent-runtimes/pi-agent/package.json')));
  writeFileSync(join(oldPackage, 'config.json'), oldConfig);
  writeFileSync(join(unrelatedPackage, 'package.json'), '{"name":"another-pi-agent-extension"}');
  const previousRegistration = { source: oldPackage };
  const original = { defaultModel: 'keep-model', packages: ['another-package', previousRegistration, unrelatedPackage] };
  const settings = join(profile, 'settings.json');
  writeFileSync(settings, JSON.stringify(original));
  writeFileSync(join(bin, 'pi'), '#!/usr/bin/env node\n' + [
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    "if (process.argv[2] === '--version') { console.log('0.82.1'); process.exit(0); }",
    "const settings = path.join(process.env.PI_CODING_AGENT_DIR, 'settings.json');",
    "const body = JSON.parse(fs.readFileSync(settings));",
    "if (process.argv[2] !== 'install') process.exit(1);",
    "body.packages.push(process.argv[3]);",
    "fs.writeFileSync(settings, JSON.stringify(body));",
  ].join('\n') + '\n', { mode: 0o700 });
  const received: Array<{ path?: string, auth?: string, legacy?: string | string[], body: string }> = [];
  const receiver = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', chunk => parts.push(chunk));
    req.on('end', () => {
      received.push({ path: req.url, auth: req.headers.authorization, legacy: req.headers['x-witty-api-key'],
        body: Buffer.concat(parts).toString('utf8') });
      res.writeHead(received.length === 1 ? 503 : 200).end('{}');
    });
  });
  t.after(() => {
    receiver.close();
    rmSync(root, { recursive: true, force: true });
  });
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  const address = receiver.address();
  assert(address && typeof address === 'object');
  const endpoint = '/v1/projects/default/observation/otlp/v1/traces';
  const origin = 'http://127.0.0.1:' + address.port;
  const token = 'pi-native-fixture-token';
  const env = { ...process.env, HOME: home, PATH: bin + ':' + process.env.PATH, AGENT_INSIGHT_HOME: insight,
    PI_CODING_AGENT_DIR: profile, AGENT_INSIGHT_PLATFORM_URL: origin,
    AGENT_INSIGHT_OTLP_TRACES_URL: origin + endpoint, AGENT_INSIGHT_CAPTURE_TOKEN: token };
  execFileSync(process.execPath, [resolve('deploy/collectors/build-pi-agent.mjs'), output]);
  const manifest = JSON.parse(readFileSync(join(output, 'manifest.json'), 'utf8'));
  assert(manifest.installers.some((item: { platform: string; frameworks: string[] }) =>
    item.platform === 'macos' && item.frameworks.includes('pi-agent')));
  const shell = join(output, 'pi-agent-setup.sh');
  const lockOwner = spawn(process.execPath, ['-e', [
    'const { acquireProcessLock } = require(process.argv[1]);',
    'acquireProcessLock(process.argv[2]).then(lock => {',
    '  if (!lock) process.exit(1);',
    '  console.log("locked");',
    '  setInterval(() => {}, 1000);',
    '});',
  ].join('\n'), resolve('extensions/observation/agent-runtimes/pi-agent/shared/trace-transport.cjs'),
  join(profile, '.agent-insight-pi-install.lock')], { stdio: ['ignore', 'pipe', 'inherit'] });
  const unlock = once(lockOwner, 'exit');
  try {
    await once(lockOwner.stdout, 'data');
    assert.throws(() => execFileSync('bash', [shell], { env, stdio: 'pipe' }), /another Pi Agent setup is running/i);
    assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')), original);
  } finally {
    lockOwner.kill();
    await unlock;
  }
  execFileSync('bash', [shell], { env });
  execFileSync('bash', [shell], { env });
  const installed = join(insight, 'collectors', 'pi-agent');
  assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')), { ...original, packages: ['another-package', unrelatedPackage, installed] });
  assert.equal(readFileSync(join(oldPackage, 'config.json'), 'utf8'), oldConfig);
  assert.equal(statSync(join(installed, 'config.json')).mode & 0o777, 0o600);
  assert.doesNotMatch(readFileSync(join(installed, 'config.json'), 'utf8'), /goal.plus/i);

  const exercise = [
    'const { createCollector } = require(process.argv[1]);',
    'const collector = createCollector();',
    'const ctx = { model: { id: "fixture-pi-model", provider: "fixture" }, sessionManager: { getSessionId: () => "pi-session" } };',
    'collector.startSession("pi-session", ctx);',
    'collector.recordInput("fixture input", "user");',
    'collector.beginAgent({ prompt: "fixture input" }, ctx);',
    'collector.beginTool({ toolName: "read", toolCallId: "read-order", args: { path: "order.txt" } });',
    'collector.endTool({ toolName: "read", toolCallId: "read-order", isError: true, result: { content: [{ type: "text", text: "Missing file" }] } });',
    'collector.recordMessage({ role: "assistant", content: [{ type: "text", text: "fixture output" }], usage: { input: 7, output: 3 }, timestamp: Date.now() });',
    'collector.settleAgent().then(async () => {',
    'collector.recordInput("next input", "user");',
    'collector.beginAgent({ prompt: "next input", id: "second" }, ctx);',
    'collector.recordMessage({ role: "assistant", content: [{ type: "text", text: "next output" }], usage: { input: 2, output: 1 }, timestamp: Date.now() });',
    'await collector.settleAgent(); await collector.shutdown(); }).catch(error => { console.error(error); process.exitCode = 1; });',
  ].join('\n');
  const child = spawn(process.execPath, ['-e', exercise, join(installed, 'lib', 'pi-trace-core.cjs')],
    { env: { ...process.env, HOME: home, PATH: env.PATH, AGENT_INSIGHT_OTLP_ENDPOINT: 'http://unrelated.invalid/' },
      stdio: ['ignore', 'ignore', 'inherit'] });
  const [status] = await once(child, 'exit');
  assert.equal(status, 0);
  assert(received.length >= 2);
  for (const request of received) {
    assert.equal(request.path, endpoint);
    assert.equal(request.auth, 'Bearer ' + token);
    assert.equal(request.legacy, undefined);
  }
  assert.equal(received[0].body, received[1].body);
  const replay = createCollectorReplay();
  for (const { body } of received.slice(1)) await replay.ingest('traces', Buffer.from(body));
  const traces = await replay.read();
  assert.equal(traces.length, 1);
  const { detail, executions: [execution] } = traces[0];
  assert.equal(execution.framework, 'pi-agent');
  assert.equal(execution.taskId, 'pi-session');
  assert.equal(execution.input, 'fixture input');
  assert.equal(execution.output, 'next output');
  assert.equal(execution.model, 'fixture-pi-model');
  assert.equal(execution.tokens, 13);
  assert.equal(execution.toolCallErrorCount, 1);
  const read = detail.spans.find(span => span.attributes['gen_ai.tool.name'] === 'read');
  assert.ok(read);
  const turns = detail.spans.filter(s => s.parentSpanId === detail.rootSpanId);
  assert.equal(turns.length, 2);
  assert.equal(read.parentSpanId, turns.find(s => s.attributes.role === 'user' && s.attributes.input === 'fixture input')?.spanId);
  assert.equal(execution.llmCalls, 2);
});
