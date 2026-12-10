import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { loadTraeConnection, resolveTraeHome, scopedSpool } from '../../../../../extensions/observation/agent-runtimes/trae/src/connection';
import { SpoolReader } from '../../../../../extensions/observation/agent-runtimes/trae/src/uploader/spool';
import { UploadEngine } from '../../../../../extensions/observation/agent-runtimes/trae/src/uploader/upload-engine';
import { parseOtlp } from '../../../../../packages/core/observation/application/trace-input';

test('Trae distribution upgrades a queued snapshot account to OTLP without reading another account', async t => {
  const root = mkdtempSync(join(tmpdir(), 'trae-install-fixture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const isolatedUser = join(root, 'user');
  const insight = join(root, "insight's collector");
  const release = join(root, 'release');
  const hookConfig = join(root, 'hook settings');
  const cli = join(root, 'trae-cn');
  const marker = join(root, 'cli-called');
  mkdirSync(isolatedUser);
  mkdirSync(release);
  mkdirSync(hookConfig);
  writeFileSync(cli, '#!/bin/bash\nset -eu\n[ "$1" = --install-extension ]\n[ -s "$2" ]\n[ -z "${AGENT_INSIGHT_CAPTURE_TOKEN:-}${AGENT_INSIGHT_API_KEY:-}" ]\nprintf installed > "$TRAE_TEST_MARKER"\n',
    { mode: 0o700 });
  const hooksFile = join(hookConfig, 'hooks.json');
  const userHook = { hooks: [{ type: 'command', command: 'echo custom user hook' }] };
  writeFileSync(hooksFile, JSON.stringify({ version: 1, custom: 'preserved', hooks: { UserPromptSubmit: [userHook] } }));
  const metadata = join(release, 'manifest.json');
  writeFileSync(metadata, JSON.stringify({ version: 1, installers: [], assets: [{ key: 'existing', path: 'asset.txt' }] }));
  const build = () => execFileSync(process.execPath, [resolve('deploy/collectors/build-trae.mjs'), release]);
  build();
  build();
  const manifest = JSON.parse(readFileSync(metadata, 'utf8'));
  assert.deepEqual(manifest.installers.map((item: { platform: string; frameworks: string[] }) => [item.platform, item.frameworks]),
    [['linux', ['trae']], ['macos', ['trae']]]);
  assert.deepEqual(manifest.assets.map((item: { key: string }) => item.key), ['existing', 'trae']);
  const routes: string[] = [];
  const capture = createServer(async (req, res) => {
    const body = [];
    for await (const chunk of req) body.push(chunk);
    routes.push(JSON.stringify({ route: req.url, auth: req.headers.authorization, body: JSON.parse(Buffer.concat(body).toString()) }));
    res.writeHead(200).end('{}');
  });
  capture.listen(0, '127.0.0.1');
  t.after(() => capture.close());
  await once(capture, 'listening');
  const address = capture.address();
  assert.ok(address && typeof address !== 'string');
  const host = 'http://[::ffff:7f00:1]:' + address.port;
  const endpoint = '/v1/projects/fixture/observation/otlp/v1/traces';
  const environment = { PATH: process.env.PATH, HOME: isolatedUser, TMPDIR: root,
    TRAE_SUBAGENT_STATE_FILE: join(root, 'subagents.json') };
  function install(key: string) {
    const output = execFileSync('bash', [join(release, manifest.installers[0].path)], {
      env: { ...environment, AGENT_INSIGHT_HOME: insight, AGENT_INSIGHT_TRAE_CLI: cli,
        AGENT_INSIGHT_TRAE_CONFIG_DIR: hookConfig, TRAE_TEST_MARKER: marker, AGENT_INSIGHT_CAPTURE_TOKEN: key,
        AGENT_INSIGHT_OTLP_TRACES_URL: host + '/v1/projects/fixture/observation/otlp/v1/traces' },
      encoding: 'utf8',
    });
    assert.ok(!output.includes(key));
    assert.equal(readFileSync(marker, 'utf8'), 'installed');
    const native = loadTraeConnection(insight);
    assert.equal(resolveTraeHome(isolatedUser, hookConfig), insight);
    assert.ok(native);
    assert.equal(native.endpoint, host + endpoint);
    assert.equal(native.apiKey, key);
    assert.equal(statSync(join(insight, 'trae-connection.json')).mode & 0o777, 0o600);
    return native;
  }
  function collect(sessionId: string, prompt: string) {
    const hooks = JSON.parse(readFileSync(hooksFile, 'utf8'));
    assert.equal(hooks.custom, 'preserved');
    assert.deepEqual(hooks.hooks.UserPromptSubmit[0], userHook);
    assert.equal(hooks.hooks.UserPromptSubmit.length, 2);
    const command = hooks.hooks.UserPromptSubmit[1].hooks[0].command;
    execFileSync('bash', ['-c', command], { env: environment, input: JSON.stringify({ session_id: sessionId, prompt }), timeout: 5000 });
    const stop = hooks.hooks.Stop[0].hooks[0].command;
    execFileSync('bash', ['-c', stop], { env: environment, input: JSON.stringify({ session_id: sessionId, text_content: 'finished' }), timeout: 5000 });
  }

  const old = install('prior-fixture-key');
  collect('old-case', 'must stay in the old account queue');
  const previous = scopedSpool(insight, old);
  const oldFiles = readdirSync(join(previous, 'queue')).filter(item => item.endsWith('.jsonl'));
  assert.equal(oldFiles.length, 1);
  const key = 'active-fixture-key';
  const oldEndpoint = host + '/v1/projects/fixture/observation/ingest/upload';
  const oldScope = createHash('sha256').update(oldEndpoint + '\0' + key).digest('hex');
  const oldDirectory = join(insight, 'otel_data', 'trae-native', oldScope);
  writeFileSync(join(insight, 'trae-connection.json'), JSON.stringify({ endpoint: oldEndpoint, apiKey: key }));
  collect('old-pending', 'queued before the upgrade');
  assert.equal(readdirSync(join(oldDirectory, 'queue')).filter(item => item.endsWith('.jsonl')).length, 1);
  const current = install(key);
  collect('new-case', 'native Trae prompt');
  const spoolDir = scopedSpool(insight, current);
  assert.equal(spoolDir, oldDirectory);
  const engine = new UploadEngine(new SpoolReader(spoolDir), () => {}, () => ({ host, ...current, spoolDir,
    enabled: true, uploadIntervalMs: 1000, requestTimeoutMs: 1000, maxRetries: 1, retryBaseDelayMs: 1,
    llmEnabled: false, llmPollIntervalMs: 30000, logLevel: 'warn', heartbeatEnabled: false,
    heartbeatIntervalMs: 30000, modelName: '' }));
  t.after(() => engine.dispose());
  await engine.uploadAll();
  assert.deepEqual(readdirSync(join(previous, 'queue')).filter(item => item.endsWith('.jsonl')), oldFiles);
  assert.ok(!readdirSync(join(previous, 'queue')).some(item => item.endsWith('.ack')));
  await engine.uploadAll();
  assert.equal(routes.length, 2);
  const results = routes.map(route => JSON.parse(route));
  for (const result of results) {
    assert.equal(result.route, endpoint);
    assert.equal(result.auth, 'Bearer active-fixture-key');
  }
  const roots = results.map(result => parseOtlp(result.body).find(span => !span.parentSpanId)!);
  assert.deepEqual(new Set(roots.map(span => span.attributes.input)), new Set(['queued before the upgrade', 'native Trae prompt']));
  assert.ok(roots.every(span => span.attributes.output === 'finished'));
  assert.equal(new Set(roots.map(span => span.traceId)).size, 2);
  assert.equal(readdirSync(join(spoolDir, 'queue')).filter(item => item.endsWith('.ack')).length, 2);
});
