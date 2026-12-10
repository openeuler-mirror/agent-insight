import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { createFilesystemInstallDownloads } from '../../../../packages/core/foundation/device-management/adapters/install-artifacts';
import { projectFrameworkLogSpans } from '../../../../packages/core/observation/adapters/framework-otlp-logs';
import { parseObservedLogs } from '../../../../packages/core/observation/validation/observation-telemetry-input';
import { createCollectorReplay } from '../../../support/observation-collector';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const source = new URL('../../../../extensions/observation/agent-runtimes/deepseek-harness/index.js', import.meta.url);
const context = { projectId: 'default', workspaceId: 'default', principalId: 'fixture', requestId: 'fixture' };
const origin = 'http://192.0.2.40:3000';
const traces = '/v1/projects/default/observation/otlp/v1/traces';
const token = 'synthetic-harness-credential-20261202';

test('Harness release registers supported platforms and configures paired OTLP Logs for both profiles', async t => {
  const scratch = mkdtempSync(join(tmpdir(), 'agent-insight-dsh-installer-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const distribution = join(scratch, 'distribution');
  const built = spawnSync(process.execPath, [join(root, 'deploy/collectors/build-deepseek-harness.mjs'), distribution],
    { encoding: 'utf8' });
  assert.equal(built.status, 0, built.stderr);
  const files = createFilesystemInstallDownloads(distribution);
  assert.deepEqual(await files.listFrameworks?.('linux'), ['deepseek-harness']);
  assert.deepEqual(await files.listFrameworks?.('macos'), ['deepseek-harness']);
  assert.deepEqual(await files.listFrameworks?.('windows'), []);
  const artifact = await files.getInstaller(context, { variant: 'standard', platform: 'linux', frameworks: ['deepseek-harness'] });
  const fixture = join(scratch, 'bin', 'dsh');
  mkdirSync(dirname(fixture), { recursive: true });
  writeFileSync(join(dirname(fixture), 'pnpm'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  writeFileSync(fixture, String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === '--version') console.log(process.env.FIXTURE_VERSION);
else if (args[0] === 'plugin' && args[3] === 'add') {
  if (!fs.existsSync(args[4] + '/index.js')) process.exit(2);
  fs.appendFileSync(process.env.FIXTURE_CALLS, args[2] + '\n');
} else if (args[2] === '--dump-config') {
  console.log('- id: agent-insight-deepseek-harness-observability');
} else process.exit(2);
`, { mode: 0o700 });
  const home = join(scratch, 'harness'), calls = join(scratch, 'calls');
  const profile = join(home, '.env');
  mkdirSync(home);
  writeFileSync(profile, 'USER_SETTING=kept\nAGENT_INSIGHT_DSH_LIVE=0\nAGENT_INSIGHT_BASE_URL=https://legacy.example\nAGENT_INSIGHT_API_KEY=old-private-value\n');
  const oldReplay = join(home, '.agent-insight', 'deepseek-harness', 'a'.repeat(64), 'replay-compat.mjs');
  const oldBin = join(home, '.local', 'bin');
  const oldLauncher = join(oldBin, 'dsh-agent-insight');
  mkdirSync(oldBin, { recursive: true });
  const legacy = `#!/bin/sh\nexec '/legacy/node' --import '${oldReplay}' '/legacy/dsh' "$@"\n`;
  writeFileSync(oldLauncher, legacy, { mode: 0o700 });
  const run = (version: string, bytes = artifact.bytes) => spawnSync('bash', [], { input: bytes, encoding: 'utf8',
    env: { HOME: home, PATH: dirname(fixture) + ':' + process.env.PATH, DSH_HOME: home, AGENT_INSIGHT_HOME: join(scratch, 'insight'),
      AGENT_INSIGHT_OTLP_TRACES_URL: origin + traces, AGENT_INSIGHT_CAPTURE_TOKEN: token, FIXTURE_VERSION: version, FIXTURE_CALLS: calls } });

  const original = readFileSync(profile, 'utf8');
  assert.notEqual(run('unknown').status, 0);
  assert.equal(readFileSync(profile, 'utf8'), original);
  const tampered = Buffer.from(artifact.bytes.toString().replace(/"data":"[^"]+"/, '"data":"aW52YWxpZA=="'));
  const invalidBundle = run('0.1.0-rc.8', tampered);
  assert.notEqual(invalidBundle.status, 0);
  assert.match(invalidBundle.stderr, /integrity verification/);
  assert.equal(readFileSync(profile, 'utf8'), original);
  assert.equal(readFileSync(oldLauncher, 'utf8'), legacy);
  const result = run('0.1.0-rc.8');
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!(result.stdout + result.stderr).includes(token));
  assert.equal(readFileSync(calls, 'utf8'), 'headless\nweb\n');
  const settings = parseEnv(readFileSync(profile, 'utf8'));
  assert.equal(settings.USER_SETTING, 'kept');
  assert.equal(settings.AGENT_INSIGHT_API_KEY, undefined);
  assert.deepEqual(JSON.parse(settings.AGENT_INSIGHT_DSH_CAPTURE!), {
    endpoint: origin + traces.replace(/traces$/, 'logs'), token, live: false,
  });
  assert.equal(statSync(profile).mode & 0o777, 0o600);
  const newLauncher = join(scratch, 'insight', 'deepseek-harness', 'bin', 'dsh-agent-insight');
  const expectedRedirect = `#!/bin/sh\n# Managed by the Agent Insight DeepSeek Harness installer\nexec '${newLauncher}' "$@"\n`;
  assert.equal(readFileSync(oldLauncher, 'utf8'), expectedRedirect);
  const backup = join(scratch, 'insight', 'deepseek-harness', '.legacy-launcher-' + createHash('sha256').update(legacy).digest('hex'));
  assert.equal(readFileSync(backup, 'utf8'), legacy);
  assert.equal(spawnSync(oldLauncher, ['--version'], {
    encoding: 'utf8', env: { ...process.env, FIXTURE_VERSION: '0.1.0-rc.8' },
  }).stdout.trim(), '0.1.0-rc.8');
  assert.equal(run('0.1.0-rc.8').status, 0);
  assert.equal(readFileSync(oldLauncher, 'utf8'), expectedRedirect);
  const userLauncher = '#!/bin/sh\necho user-wrapper\n';
  writeFileSync(oldLauncher, userLauncher);
  assert.equal(run('0.1.0-rc.8').status, 0);
  assert.equal(readFileSync(oldLauncher, 'utf8'), userLauncher);
  const exported = await files.getAsset(context, {key:'deepseek-harness.assets',file:'cordis.patch.yml'});
  assert.match(exported.bytes.toString(), /Authorization/);
  assert.doesNotMatch(exported.bytes.toString(), /x-witty-api-key|\/api\/ingest\//);
});

test('Harness runtime keeps native metadata and redaction without sending raw TTL-dependent attachments', async t => {
  const key = 'AGENT_INSIGHT_DSH_CAPTURE';
  const original = process.env[key];
  const scratch = mkdtempSync(join(tmpdir(), 'agent-insight-dsh-logs-'));
  t.after(() => {
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
    rmSync(scratch, { recursive: true, force: true });
  });
  const handler: { event?: Function; stop?: Function } = {};
  const received: { path: string; authorization?: string; body: string }[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push({ path: req.url!, authorization: req.headers.authorization, body: Buffer.concat(chunks).toString() });
    res.writeHead(200, {'Content-Type':'application/json'}).end('{}');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const logs = traces.replace(/traces$/, 'logs');
  process.env[key] = JSON.stringify({ endpoint:'http://[::ffff:7f00:1]:' + address.port + logs, token, live:true });
  const { apply } = await import(source.href);
  apply({
    on(name: string, callback: Function) { if (name === 'session/event') handler.event = callback; },
    effect(callback: Function) { handler.stop = callback(); },
    logger: { warn: () => {} },
  }, { live: true, telemetryDirectory: scratch, contextSource: async () => ({ status: 'unavailable' }) });
  assert.ok(handler.event && handler.stop);
  const session = { id:'fixture', header:{ parentSession:'parent-session' }, inheritedEventCount:0 };
  const time = Date.now();
  handler.event(session, { type:'assistant/message', seq:1,time,data:{ message:{ source:{model:'fixture-model'}, content:[{type:'text',text:'normal body Bearer fake-secret'}] },usage:{inputTokens:10,outputTokens:2} } });
  handler.event(session, { type:'compaction/summary', seq:2,time,data:{ summary:'short-lived-summary', rawOutput:'short-lived-raw',compactionId:'retained-id' } });
  await handler.stop();
  assert.ok(received.length >= 2);
  assert.ok(received.every(r => r.path === logs && r.authorization === 'Bearer ' + token));
  const wire = received.map(r => r.body).join('\n');
  assert.doesNotMatch(wire, /fake-secret|short-lived-summary|short-lived-raw|old-private/);
  assert.match(wire, /retained-id/);
  const projected = projectFrameworkLogSpans(context, received.flatMap(r => parseObservedLogs(JSON.parse(r.body))));
  assert.ok(projected.some(span => span.name === 'assistant/message' && span.attributes.output === 'normal body Bearer [REDACTED]' &&
    span.attributes['gen_ai.request.model'] === 'fixture-model' && span.attributes['session.parent_id'] === 'parent-session'));
  const replay = createCollectorReplay();
  for (const { body } of received) await replay.ingest('logs', Buffer.from(body));
  const indexed = await replay.read();
  assert.equal(indexed.length, 1);
  const [execution] = indexed[0].executions;
  assert.equal(execution.framework, 'deepseek-harness');
  assert.equal(execution.output, 'normal body Bearer [REDACTED]');
  assert.equal(execution.model, 'fixture-model');
  assert.equal(execution.tokens, 12);
  assert.equal(execution.llmCalls, 1);
});
