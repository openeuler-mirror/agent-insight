import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createFilesystemInstallDownloads } from '../../../../packages/core/foundation/device-management/adapters/install-artifacts';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const endpoint = 'https://preview.example/v1/projects/default/observation/otlp/v1/traces';
const key = 'synthetic-key-for-openclaw-installer-test';

async function setup(t: TestContext, config: Record<string, unknown>, cliOptions: Record<string, string> = {}) {
  const scratch = mkdtempSync(join(tmpdir(), 'agent-insight-openclaw-install-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const distribution = join(scratch, 'distribution');
  const build = spawnSync(process.execPath, [join(root, 'deploy/collectors/build-openclaw.mjs'), distribution],
    { encoding: 'utf8' });
  assert.equal(build.status, 0, build.stderr);
  const files = createFilesystemInstallDownloads(distribution);
  assert.deepEqual(await files.listFrameworks?.('linux'), ['openclaw']);
  assert.deepEqual(await files.listFrameworks?.('macos'), ['openclaw']);
  assert.deepEqual(await files.listFrameworks?.('windows'), []);
  const { filename } = await files.getInstaller({ projectId: 'default', workspaceId: 'default', principalId: 'fixture', requestId: 'fixture' },
    { variant: 'standard', frameworks: ['openclaw'], platform: 'linux' });

  const cli = join(scratch, 'bin/openclaw');
  mkdirSync(dirname(cli), { recursive: true });
  writeFileSync(cli, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2).join(' ');
const file = process.env.OPENCLAW_CONFIG_PATH;
if (args === 'config file') console.log(file);
else if (args === 'plugins info diagnostics-otel --json' || args === 'plugins info diagnostics-otel --json --runtime') {
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  const enabled = config.plugins?.entries?.['diagnostics-otel']?.enabled === true;
  const loaded = enabled && !process.env.FIXTURE_BROKEN_PLUGIN;
  const plugin = {id:'diagnostics-otel',status:loaded?'loaded':'disabled',services:loaded?['diagnostics-otel']:[]};
  console.log(JSON.stringify(args.endsWith('--runtime')?{plugin}:plugin));
} else if (args === 'config validate --json') {
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (process.env.FIXTURE_LEGACY_SCHEMA && config.diagnostics.otel.tracesEndpoint) {
    console.log(JSON.stringify({valid:false,issues:[{path:'diagnostics.otel',message:'Unrecognized keys: "tracesEndpoint", "metricsEndpoint", "logsEndpoint"'}]}));
    process.exitCode = 1;
  }
} else process.exitCode = 2;
`, { mode: 0o700 });
  const profile = join(scratch, 'openclaw.json');
  const insight = join(scratch, '.agent-insight');
  mkdirSync(insight);
  writeFileSync(profile, JSON.stringify(config));
  const env = { PATH: dirname(cli) + ':' + process.env.PATH, OPENCLAW_CONFIG_PATH: profile,
    AGENT_INSIGHT_HOME: insight, AGENT_INSIGHT_OTLP_TRACES_URL: endpoint, AGENT_INSIGHT_CAPTURE_TOKEN: key, ...cliOptions };
  return { profile, insight, run: () => spawnSync('bash', [join(distribution, filename)], { env, encoding: 'utf8' }) };
}

test('published OpenClaw installer upgrades owned legacy telemetry and preserves other settings', async t => {
  const { profile, insight, run } = await setup(t, {
    gateway: { mode: 'local' },
    diagnostics: { flags: ['model.*'], otel: { sampleRate: 0.25 } },
    plugins: { allow: ['calendar'], entries: { calendar: { enabled: true } } },
  });
  const wrapper = join(insight, 'openclaw_otel_env.sh');
  const watcher = join(insight, 'openclaw_watcher_client.ts');
  const start = join(insight, 'start_openclaw_watcher.sh');
  const stop = join(insight, 'stop_openclaw_watcher.sh');
  const queue = join(insight, 'openclaw-queue.json');
  const legacyWrapper = '_skill_insight_openclaw_load_env() { :; }\nopenclaw() { OTEL_EXPORTER_OTLP_LOGS_ENDPOINT=https://old.example/api/ingest/otel/v1/logs command openclaw "$@"; }\n';
  const legacyWatcher = 'class OpenClawLogWatcher {}\n// /api/ingest/upload\nconsole.log("ready"); setInterval(() => {}, 1000);\n';
  writeFileSync(wrapper, legacyWrapper);
  writeFileSync(watcher, legacyWatcher);
  writeFileSync(start, '#!/bin/bash\nnohup npx -y tsx "$AGENT_INSIGHT_HOME/openclaw_watcher_client.ts" &\n');
  writeFileSync(stop, '#!/bin/bash\npkill -f "openclaw_watcher_client.ts"\n');
  writeFileSync(queue, 'pending');
  const child = spawn(process.execPath, [watcher], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => { child.kill(); });
  await once(child.stdout, 'data');
  const exit = once(child, 'exit', { signal: AbortSignal.timeout(5000) });
  void exit.catch(() => {});
  for (let i = 0; i < 2; i++) {
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.ok(!(result.stdout + result.stderr).includes(key));
  }
  assert.notEqual(readFileSync(wrapper, 'utf8'), legacyWrapper);
  assert.notEqual(readFileSync(watcher, 'utf8'), legacyWatcher);
  assert.doesNotMatch(readFileSync(start, 'utf8'), /openclaw_watcher_client\.ts/);
  assert.doesNotMatch(readFileSync(stop, 'utf8'), /pkill/);
  assert.equal(readFileSync(queue, 'utf8'), 'pending');
  assert.deepEqual(await exit, [null, 'SIGTERM']);
  const backups = readdirSync(insight).filter(name => name.includes('.legacy-'));
  assert.equal(backups.length, 4);
  for (const [name, content] of [['openclaw_otel_env.sh', legacyWrapper], ['openclaw_watcher_client.ts', legacyWatcher]]) {
    const saved = backups.find(backup => backup.startsWith(name + '.legacy-'));
    assert.ok(saved);
    assert.equal(readFileSync(join(insight, saved), 'utf8'), content);
  }
  const config = JSON.parse(readFileSync(profile, 'utf8'));
  assert.deepEqual(config.gateway, { mode: 'local' });
  assert.deepEqual(config.plugins.allow, ['calendar', 'diagnostics-otel']);
  assert.deepEqual(config.plugins.entries, { calendar: { enabled: true }, 'diagnostics-otel': { enabled: true } });
  assert.deepEqual(config.diagnostics.flags, ['model.*']);
  assert.equal(config.diagnostics.enabled, true);
  assert.equal(config.diagnostics.otel.enabled, true);
  assert.equal(config.diagnostics.otel.endpoint, endpoint.slice(0, -'/v1/traces'.length));
  assert.equal(config.diagnostics.otel.tracesEndpoint, endpoint);
  assert.equal(config.diagnostics.otel.protocol, 'http/protobuf');
  assert.equal(config.diagnostics.otel.headers.Authorization, 'Bearer ' + key);
  assert.equal(config.diagnostics.otel.traces, true);
  assert.equal(config.diagnostics.otel.sampleRate, 0.25);
  assert.equal(statSync(profile).mode & 0o777, 0o600);
});

test('OpenClaw installer migrates a same-origin legacy Agent Insight exporter', async t => {
  const current = 'http://127.0.0.1:43940/v1/projects/default/observation/otlp/v1/traces';
  const legacy = new URL('/api/ingest/otel', current).href;
  const { profile, run } = await setup(t, {
    diagnostics: { enabled: true, otel: {
      endpoint: legacy,
      tracesEndpoint: legacy + '/v1/traces',
      logsEndpoint: legacy + '/v1/logs',
      logs: true,
      protocol: 'http/json',
      headers: { 'X-Witty-API-Key': 'old-key-fixture', 'X-Tenant': 'existing-setting' },
    } },
  }, { AGENT_INSIGHT_OTLP_TRACES_URL: current });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!result.stdout.includes('old-key-fixture'));
  const { otel } = JSON.parse(readFileSync(profile, 'utf8')).diagnostics;
  assert.equal(otel.endpoint, current.slice(0, -'/v1/traces'.length));
  assert.equal(otel.tracesEndpoint, current);
  assert.equal(otel.logsEndpoint, current.replace(/traces$/, 'logs'));
  assert.equal(otel.logs, true);
  assert.deepEqual(otel.headers, { Authorization: 'Bearer ' + key, 'X-Tenant': 'existing-setting' });
});

test('OpenClaw installer preserves a legacy exporter at another origin or an unrelated signal endpoint', async t => {
  for (const existing of [
    { endpoint: 'https://other.example/api/ingest/otel' },
    { tracesEndpoint: 'https://preview.example/other/receiver/v1/traces' },
  ]) {
    const { profile, run } = await setup(t, {
      diagnostics: { enabled: true, otel: { ...existing, enabled: true, headers: { 'x-witty-api-key': 'old-key-fixture' } } },
    });
    const original = readFileSync(profile, 'utf8');
    const result = run();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /existing OTLP destination/i);
    assert.ok(!result.stderr.includes(key));
    assert.equal(readFileSync(profile, 'utf8'), original);
  }
});

test('OpenClaw installer configures a remote HTTP destination for personal capture', async t => {
  const remote = endpoint.replace('https://preview.example', 'http://192.0.2.40:3000');
  const { profile, run } = await setup(t, { gateway: { mode: 'local' } }, { AGENT_INSIGHT_OTLP_TRACES_URL: remote });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const { otel } = JSON.parse(readFileSync(profile, 'utf8')).diagnostics;
  assert.equal(otel.tracesEndpoint, remote);
  assert.equal(otel.headers.Authorization, 'Bearer ' + key);
});

test('OpenClaw installer validates the legacy schema and refuses a broken diagnostics plugin', async t => {
  const legacy = await setup(t, { gateway: { mode: 'local' } }, { FIXTURE_LEGACY_SCHEMA: '1' });
  assert.equal(legacy.run().status, 0);
  const saved = JSON.parse(readFileSync(legacy.profile, 'utf8'));
  assert.equal(saved.diagnostics.otel.endpoint, endpoint.slice(0, -'/v1/traces'.length));
  assert.equal(saved.diagnostics.otel.tracesEndpoint, undefined);

  const broken = await setup(t, { gateway: { mode: 'local' } }, { FIXTURE_BROKEN_PLUGIN: '1' });
  const original = readFileSync(broken.profile, 'utf8');
  const result = broken.run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /could not load diagnostics-otel/i);
  assert.equal(readFileSync(broken.profile, 'utf8'), original);
});
