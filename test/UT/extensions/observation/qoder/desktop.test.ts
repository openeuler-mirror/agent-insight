import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { installQoderCollector } from '../../../../../extensions/observation/agent-runtimes/qoder/qoder_setup.mjs';
import { resolveQoderLocalTokenDatabase } from '../../../../../extensions/observation/agent-runtimes/qoder/qoder_trace_collector.mjs';
import { resolveTraceEndpoint, uploadPending } from '../../../../../extensions/observation/agent-runtimes/qoder/qoder_uploader_client.mjs';

test('Qoder Desktop global and CN use the corresponding hook and token directories', t => {
  const root = mkdtempSync(join(tmpdir(), 'qoder-desktop-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [distribution, dotdir, app] of [['global', '.qoder', 'Qoder'], ['cn', '.qoder-cn', 'QoderCN']]) {
    const homeDir = join(root, distribution);
    const insightDir = join(homeDir, 'insight');
    const result = installQoderCollector({ homeDir, insightDir, product: 'desktop', distribution,
      host: 'http://127.0.0.1:4319', apiKey: 'dummy-key', startUploader: false, configureTokenUsageEnvironment: false });
    assert.equal(result.settingsPath, join(homeDir, dotdir, 'settings.json'));
    const settings = JSON.parse(readFileSync(result.settingsPath, 'utf8'));
    assert.ok(settings.hooks.Stop[0].hooks[0].command.includes('qoder_trace_collector.mjs'));
    const db = resolveQoderLocalTokenDatabase('desktop', { homeDir, platform: 'darwin', qoderHome: join(homeDir, dotdir) });
    assert.equal(db, join(homeDir, 'Library', 'Application Support', app, 'SharedClientCache', 'cache', 'db', 'local.db'));
  }
});

test('Qoder preserves a scoped Trace URL and migrates the legacy URL and platform host', () => {
  const endpoint = 'https://example.invalid/v1/projects/qoder-test/observation/otlp/v1/traces';
  assert.equal(resolveTraceEndpoint(endpoint), endpoint);
  const host = 'http://127.0.0.1:4319';
  const migrated = host + '/v1/projects/default/observation/otlp/v1/traces';
  assert.equal(resolveTraceEndpoint(host + '/'), migrated);
  assert.equal(resolveTraceEndpoint(host + '/api/ingest/otel/v1/traces/'), migrated);
});

test('Qoder sends the existing pending file with Bearer when its installed configuration uses the legacy route', async t => {
  const insightDir = mkdtempSync(join(tmpdir(), 'qoder-legacy-upload-'));
  t.after(() => rmSync(insightDir, { recursive: true, force: true }));
  const spoolDir = join(insightDir, 'spool');
  mkdirSync(join(spoolDir, 'pending'), { recursive: true });
  const pending = { resourceSpans: [{ scopeSpans: [] }] };
  writeFileSync(join(spoolDir, 'pending', 'stored.json'), JSON.stringify(pending));
  const route = '/v1/projects/default/observation/otlp/v1/traces';
  const legacy = '/api/ingest/otel/v1/traces';
  const sent: unknown[] = [];
  const receiver = createServer((request, response) => {
    if (request.url !== route || request.headers.authorization !== 'Bearer qoder-legacy-key' ||
      request.headers['x-witty-api-key']) {
      response.writeHead(410).end();
      return;
    }
    const body: Buffer[] = [];
    request.on('data', chunk => body.push(chunk));
    request.on('end', () => {
      sent.push(JSON.parse(Buffer.concat(body).toString('utf8')));
      response.writeHead(200).end();
    });
  });
  receiver.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>(done => receiver.close(() => done())));
  await once(receiver, 'listening');
  const address = receiver.address();
  assert(address && typeof address === 'object');
  const origin = 'http://127.0.0.1:' + address.port;
  assert.equal((await fetch(origin + legacy, { method: 'POST' })).status, 410);
  const configuration = [
    'AGENT_INSIGHT_HOST=' + origin + legacy,
    'AGENT_INSIGHT_API_KEY=qoder-legacy-key',
    'AGENT_INSIGHT_QODER_SPOOL_DIR=' + spoolDir,
  ].join('\n');
  const configFile = join(insightDir, 'qoder-cli.config');
  writeFileSync(configFile, configuration);
  const response = await uploadPending({
    insightDir,
    env: { AGENT_INSIGHT_QODER_PRODUCT: 'cli' },
  });
  assert.equal(response.uploaded, 1);
  assert.deepEqual(sent, [pending]);
  assert.equal(readFileSync(configFile, 'utf8'), configuration);
});
