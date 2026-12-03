import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { installQoderCollector } from '../../../../../extensions/observation/agent-runtimes/qoder/qoder_setup.mjs';
import { resolveQoderLocalTokenDatabase } from '../../../../../extensions/observation/agent-runtimes/qoder/qoder_trace_collector.mjs';
import { resolveTraceEndpoint } from '../../../../../extensions/observation/agent-runtimes/qoder/qoder_uploader_client.mjs';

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

test('Qoder accepts the project OTLP URL and retains the legacy host form', () => {
  const endpoint = 'https://example.invalid/v1/projects/qoder-test/observation/otlp/v1/traces';
  assert.equal(resolveTraceEndpoint(endpoint), endpoint);
  assert.equal(resolveTraceEndpoint('http://127.0.0.1:4319'), 'http://127.0.0.1:4319/api/ingest/otel/v1/traces');
});
