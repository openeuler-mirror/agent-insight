import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { test } from 'node:test';
import { replayCollectorTrace } from '../../../../support/observation-collector';

const projectPath = '/v1/projects/qwen-install/observation/otlp/v1/traces';

test('Qwen Code native installer updates scoped OTLP and retires only its legacy hooks', async t => {
  const root = mkdtempSync(join(tmpdir(), 'qwencode-install-'));
  const qwen = join(root, '.qwen');
  const insight = join(root, 'insight');
  const distribution = join(root, 'distribution');
  mkdirSync(qwen);
  mkdirSync(distribution);
  const legacySpool = join(insight, 'otel_data/qwencode/key-old/spool');
  mkdirSync(legacySpool, { recursive: true });
  const oldTrace = join(legacySpool, 'old.json');
  writeFileSync(oldTrace, '{"legacy":"keep"}');
  const manifestPath = join(distribution, 'manifest.json');
  const unrelated = { key: 'unrelated', path: 'unrelated.py' };
  writeFileSync(manifestPath, JSON.stringify({ version: 1, assets: [unrelated], installers: [] }));
  const settingsPath = join(qwen, 'settings.json');
  const user = { name: 'user-hook', type: 'command', command: 'echo user' };
  const legacyHook = { name: 'agent-insight-qwencode-stop', command: 'node legacy/qwencode-collector/index.mjs' };
  writeFileSync(settingsPath, JSON.stringify({ model: { name: 'user-choice' }, hooks: {
    Stop: [{ matcher: '*', hooks: [user, legacyHook] }], SessionStart: [{ hooks: [legacyHook] }],
    PostToolUse: [{ matcher: 'Read', hooks: [user] }],
  } }));
  const envPath = join(qwen, '.env');
  writeFileSync(envPath, '# Own settings\nQWEN_MODEL="user-model"\nDASHSCOPE_API_KEY=vendor-fixture\n' +
    'OTEL_SERVICE_NAME=qwencode\nQWEN_TELEMETRY_OTLP_TRACES_ENDPOINT=https://old.example/api/ingest/otel/v1/traces\n' +
    'OTEL_EXPORTER_OTLP_HEADERS=x-witty-api-key=old-key,x-region=fixture\n' +
    'QWEN_TELEMETRY_OTLP_METRICS_ENDPOINT=https://metrics.example/v1/metrics\n' +
    'OTEL_EXPORTER_OTLP_METRICS_HEADERS=x-metrics=fixture\n');
  const receiver = createServer();
  t.after(async () => {
    await new Promise<void>(done => receiver.close(() => done()));
    rmSync(root, { recursive: true, force: true });
  });
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  const address = receiver.address();
  assert(address && typeof address === 'object');
  const origin = `http://[::ffff:7f00:1]:${address.port}`;
  const env = { ...process.env, HOME: root, AGENT_INSIGHT_HOME: insight, AGENT_INSIGHT_PLATFORM_URL: origin,
    AGENT_INSIGHT_OTLP_TRACES_URL: origin + projectPath, AGENT_INSIGHT_CAPTURE_TOKEN: 'qwen-fixture',
    AGENT_INSIGHT_API_KEY: 'old-environment-key' };
  execFileSync(process.execPath, [resolve('deploy/collectors/build-qwencode.mjs'), distribution]);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    assets: { key: string; file?: string; path: string }[];
    installers: { platform: string; variant: string; frameworks: string[]; path: string }[];
  };
  assert(manifest.assets.some(asset => asset.key === 'qwencode-collector' && asset.file === 'install.mjs'));
  assert(manifest.assets.some(asset => asset.key === unrelated.key));
  assert.deepEqual(manifest.installers.map(entry => [entry.platform, entry.variant, entry.frameworks]), [
    ['linux', 'standard', ['qwencode']], ['macos', 'standard', ['qwencode']],
  ]);
  const script = join(distribution, manifest.installers[0].path);
  assert.match(execFileSync('bash', [script], { env, encoding: 'utf8' }), /native OTLP/);
  const saved = readFileSync(envPath, 'utf8');
  execFileSync('bash', [script], { env });
  assert.equal(readFileSync(envPath, 'utf8'), saved);
  assert.equal(statSync(envPath).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(settingsPath, 'utf8')), { model: { name: 'user-choice' }, hooks: {
    Stop: [{ matcher: '*', hooks: [user] }], PostToolUse: [{ matcher: 'Read', hooks: [user] }],
  } });
  assert.equal(readFileSync(oldTrace, 'utf8'), '{"legacy":"keep"}');
  assert(!existsSync(join(insight, 'qwencode-collector')));

  const config = parseEnv(saved);
  assert.equal(config.QWEN_MODEL, 'user-model');
  assert.equal(config.DASHSCOPE_API_KEY, 'vendor-fixture');
  assert.equal(config.QWEN_TELEMETRY_OTLP_TRACES_ENDPOINT, origin + projectPath);
  assert.equal(config.QWEN_TELEMETRY_OTLP_LOGS_ENDPOINT, origin + projectPath.replace(/traces$/, 'logs'));
  assert.equal(config.QWEN_TELEMETRY_OTLP_METRICS_ENDPOINT, 'https://metrics.example/v1/metrics');
  assert.equal(config.OTEL_EXPORTER_OTLP_HEADERS, 'x-region=fixture');
  assert.equal(config.OTEL_EXPORTER_OTLP_METRICS_HEADERS, 'x-metrics=fixture');
  assert.equal(config.OTEL_EXPORTER_OTLP_LOGS_HEADERS, config.OTEL_EXPORTER_OTLP_TRACES_HEADERS);
  const [header, encoded] = config.OTEL_EXPORTER_OTLP_TRACES_HEADERS.split('=');
  let receipt: { url?: string; credential?: string; body: string } | undefined;
  receiver.on('request', async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    receipt = { url: req.url, credential: req.headers.authorization, body };
    res.writeHead(200).end('{}');
  });
  const response = await fetch(config.QWEN_TELEMETRY_OTLP_TRACES_ENDPOINT, {
    method: 'POST', headers: { [header]: decodeURIComponent(encoded), 'content-type': 'application/json' },
    body: JSON.stringify({ resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'qwencode' } }] },
      scopeSpans: [{ spans: [{ traceId: '1'.repeat(32), spanId: '2'.repeat(16), name: 'qwen-code.interaction', startTimeUnixNano: '1', endTimeUnixNano: '2' }] }] }] }),
  });
  assert(response.ok);
  assert.equal(receipt?.url, projectPath);
  assert.equal(receipt?.credential, 'Bearer qwen-fixture');
  const { detail, executions: [execution] } = await replayCollectorTrace(Buffer.from(receipt.body));
  assert.equal(execution.framework, 'qwencode');
  assert.equal(detail.spans[0].name, 'qwen-code.interaction');
  assert.equal(detail.spans[0].endTimeUnixNano, '2');
  const badEndpoint = spawnSync('bash', [script], { env: { ...env, AGENT_INSIGHT_OTLP_TRACES_URL: 'https://other.example' + projectPath } });
  assert.notEqual(badEndpoint.status, 0);
  assert.equal(readFileSync(envPath, 'utf8'), saved);
});
