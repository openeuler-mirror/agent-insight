import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { gatewayUpstreams } from '../../../support/llm-gateway-upstreams';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import { createPersonalInstallers } from '../../../../packages/core/foundation/device-management/adapters/personal-installers';
import type { ClientInstallDownloadService } from '../../../../packages/core/foundation/device-management/client-install-download-service';

const run = promisify(execFile);
const context = { projectId: 'default', principalId: 'test-user', requestId: 'llm-gateway-test' };
const useWindows = process.platform === 'win32';
const platform = useWindows ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';

test('collector installs prepare a shared gateway and reinstallation preserves the explicit configuration and active process', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'agent-insight-llm-gateway-'));
  const insight = join(directory, 'insight');
  const configDirectory = join(directory, 'agent config');
  const config = join(configDirectory, 'opencode.json');
  const qoderDirectory = join(directory, 'qoder config');
  const qoderConfig = join(qoderDirectory, 'settings.json');
  const runtimeFile = join(insight, 'inference-proxy', 'runtime.json');
  const seen: { requestId?: string; url?: string }[] = [];
  const upstream = createServer((req, res) => {
    seen.push({ requestId: req.headers['x-request-id'] as string | undefined, url: req.url });
    req.resume();
    res.writeHead(seen.length === 1 ? 503 : 200, {
      'content-type': 'text/event-stream', 'x-request-id': 'service-' + seen.length,
    });
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>((resolve, reject) => upstream.listen(0, '127.0.0.1', resolve).once('error', reject));
  const address = upstream.address();
  assert(address && typeof address !== 'string');
  t.after(async () => {
    try {
      const state = JSON.parse(await readFile(runtimeFile, 'utf8'));
      await fetch(state.origin + '/_agent_insight/stop', {
        method: 'POST', headers: { 'x-agent-insight-control': state.token }, signal: AbortSignal.timeout(2000),
      });
    } catch {}
    upstream.closeAllConnections();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  });

  const original = {
    provider: {
      ds: { npm: '@ai-sdk/deepseek', options: { baseURL: 'http://127.0.0.1:' + address.port + '/v1', apiKey: 'fixture-only' } },
      unknown: { npm: '@ai-sdk/unknown', options: { baseURL: 'http://127.0.0.1:' + address.port + '/v1', apiKey: 'fixture-only' } },
    },
    providers: { test: { package: '@opencode/ai/providers/openai-compatible',
      settings: { baseURL: 'http://127.0.0.1:' + address.port + '/v1', apiKey: 'fixture-only' },
    } },
  };
  const qoderOriginal = { providers: { test: { type: 'openai-compatible', baseUrl: original.providers.test.settings.baseURL } } };
  await mkdir(configDirectory);
  await mkdir(qoderDirectory);
  await writeFile(config, JSON.stringify(original));
  await writeFile(qoderConfig, JSON.stringify(qoderOriginal));
  const staging = join(directory, 'release');
  await mkdir(staging);
  await run(process.execPath, ['deploy/collectors/build-llm-gateway.mjs', staging]);
  const bundle = await readFile(join(staging, 'llm-gateway-bundle.json'));
  let bundleArtifact = bundle;
  const dist = {
    async getAsset(_context, { key }) {
      if (key === 'llm-gateway-bundle') return { bytes: bundleArtifact };
      throw new ApplicationError({ code: 'INSTALL_ARTIFACT_NOT_AVAILABLE', category: 'not-found',
        safeMessage: 'Fixture has no corresponding asset.', retryable: false });
    },
    async listFrameworks() { return ['qoder']; },
    async getInstaller() { return { bytes: Buffer.from(useWindows ? "Write-Output 'collector installed'" : "printf 'collector installed\\n'") }; },
  } as ClientInstallDownloadService;
  const install = createPersonalInstallers(dist, 'http://127.0.0.1:43953');
  const env = { ...process.env, AGENT_INSIGHT_HOME: insight, XDG_CONFIG_HOME: join(directory, 'xdg-config'),
    OPENCODE_CONFIG_DIR: configDirectory, OPENCODE_CONFIG: '', OPENCODE_DISABLE_PROJECT_CONFIG: 'true', AGENT_INSIGHT_API_KEY: 'fixture-only' };
  const script = join(directory, useWindows ? 'install.ps1' : 'install.sh');
  const runInstall = async () => {
    const artifact = await install.installer(context, { platform, variant: 'standard', frameworks: ['qoder'] }, 'fixture-only');
    await writeFile(script, artifact.bytes);
    return useWindows
      ? run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], { cwd: directory, env })
      : run('bash', [script], { cwd: directory, env });
  };

  bundleArtifact = Buffer.from('{}');
  assert.match((await runInstall()).stderr, /LLM gateway.*unavailable/i);
  assert.deepEqual(JSON.parse(await readFile(config, 'utf8')), original);
  bundleArtifact = bundle;
  await runInstall();
  assert.deepEqual(JSON.parse(await readFile(config, 'utf8')), original);
  await assert.rejects(readFile(runtimeFile), { code: 'ENOENT' });
  const entry = join(insight, useWindows ? 'model-proxy.ps1' : 'model-proxy.sh');
  const enable = (...args: string[]) => useWindows
    ? run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', entry, ...args], { cwd: directory, env })
    : run('sh', [entry, ...args], { cwd: directory, env });
  const enabled = await enable('opencode');
  assert.match(enabled.stderr, /unsupported_provider/);
  assert.match(enabled.stderr, /provider\.unknown\.options\.baseURL/);
  const current = JSON.parse(await readFile(config, 'utf8'));
  const proxy = current.providers.test.settings.baseURL;
  assert.notEqual(proxy, original.providers.test.settings.baseURL);
  assert.notEqual(current.provider.ds.options.baseURL, original.provider.ds.options.baseURL);
  assert.equal(current.provider.unknown.options.baseURL, original.provider.unknown.options.baseURL);
  const runtime = await readFile(runtimeFile, 'utf8');
  for (const [i, status] of [503, 200].entries()) {
    const response = await fetch(proxy + '/chat/completions', { method: 'POST', headers: {
      'x-agent-insight-request-id': 'fixture-message', 'x-request-id': 'incoming',
    }, body: '{}' });
    assert.equal(response.status, status);
    assert.equal(response.headers.get('x-request-id'), seen[i].requestId);
    assert.equal(response.headers.get('x-agent-insight-upstream-request-id'), 'service-' + (i + 1));
    assert.equal(seen[i].url, '/v1/chat/completions');
    await response.text();
  }
  assert.notEqual(seen[0].requestId, seen[1].requestId);
  assert.match(seen[0].requestId!, /^[0-9a-f-]{36}$/);
  assert.doesNotMatch(seen[0].requestId!, /incoming/);

  await runInstall();
  assert.deepEqual(JSON.parse(await readFile(config, 'utf8')), current);
  assert.equal(await readFile(runtimeFile, 'utf8'), runtime);
  await enable('opencode');
  const state = JSON.parse(await readFile(join(insight, 'inference-proxy', 'config-state.json'), 'utf8'));
  const latest = state.files[await realpath(config)] as { backups: { latest: string } };
  await writeFile(config, await readFile(latest.backups.latest));
  assert.deepEqual(JSON.parse(await readFile(config, 'utf8')), original);

  const qoderKey = 'fixture-qoder-credential';
  const qoderSession = 'qoder-test-session';
  await writeFile(join(insight, 'qoder-cli.config'), 'AGENT_INSIGHT_API_KEY=' + qoderKey + '\n');
  await enable('qoder', '--config-dir', qoderDirectory, '--setting-sources', 'user');
  const qoderProxy = JSON.parse(await readFile(qoderConfig, 'utf8')).providers.test.baseUrl;
  assert.notEqual(qoderProxy, qoderOriginal.providers.test.baseUrl);
  const response = await fetch(qoderProxy + '/chat/completions', { method: 'POST',
    headers: { 'session-id': qoderSession }, body: '{}' });
  assert.equal(response.status, 200);
  await response.text();
  const digest = (value: string) => createHash('sha256').update(value).digest('hex');
  const callId = response.headers.get('x-request-id');
  assert(callId);
  const record = join(insight, 'inference-gateway', digest(qoderKey).slice(0, 16), 'qoder', digest(qoderSession), callId + '.json');
  const journal = JSON.parse(await readFile(record, 'utf8'));
  assert.equal(journal.call_id, callId);
  assert.equal(journal.upstream_request_id, 'service-3');
  assert.equal(journal.session_id, qoderSession);
  assert.deepEqual(JSON.parse(await readFile(config, 'utf8')), original);
});

test('the installation enables the gateway for the OpenCode global configuration when requested', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'agent-insight-llm-gateway-enable-'));
  const insight = join(directory, 'insight');
  const configDirectory = join(directory, 'opencode config');
  const config = join(configDirectory, 'opencode.json');
  const runtimeFile = join(insight, 'inference-proxy', 'runtime.json');
  t.after(async () => {
    try {
      const state = JSON.parse(await readFile(runtimeFile, 'utf8'));
      await fetch(state.origin + '/_agent_insight/stop', {
        method: 'POST', headers: { 'x-agent-insight-control': state.token }, signal: AbortSignal.timeout(2000),
      });
    } catch {}
    await rm(directory, { recursive: true, force: true });
  });

  const original = { providers: { test: { package: '@opencode/ai/providers/openai-compatible',
    settings: { baseURL: 'http://127.0.0.1:9/v1', apiKey: 'fixture-only' },
  } } };
  await mkdir(configDirectory);
  await writeFile(config, JSON.stringify(original));
  const staging = join(directory, 'release');
  await mkdir(staging);
  await run(process.execPath, ['deploy/collectors/build-llm-gateway.mjs', staging]);
  const bundle = await readFile(join(staging, 'llm-gateway-bundle.json'));
  const dist = {
    async getAsset(_context, { key }) {
      if (key === 'llm-gateway-bundle') return { bytes: bundle };
      if (key === 'opencode-upgrade') return { bytes: Buffer.from('module.exports = () => {};\n') };
      if (key === 'opencode' || key === 'opencode-v1' || key === 'opencode-uploader') return { bytes: Buffer.from('fixture-only') };
      throw new ApplicationError({ code: 'INSTALL_ARTIFACT_NOT_AVAILABLE', category: 'not-found',
        safeMessage: 'Fixture has no corresponding asset.', retryable: false });
    },
    async listFrameworks() { return ['opencode']; },
    async getInstaller() { return { bytes: Buffer.from('') }; },
  } as ClientInstallDownloadService;
  const install = createPersonalInstallers(dist, 'http://127.0.0.1:43953');
  const defaults = join(directory, 'xdg-config', 'opencode');
  await mkdir(defaults, { recursive: true });
  await writeFile(join(defaults, 'opencode.json'), '{invalid');
  const project = join(directory, 'opencode.json');
  const legacy = join(configDirectory, 'config.json');
  const nested = join(configDirectory, 'opencode config', 'opencode.json');
  await mkdir(join(configDirectory, 'opencode config'));
  for (const file of [project, legacy, nested]) await writeFile(file, JSON.stringify(original));
  const env = { ...process.env, AGENT_INSIGHT_HOME: './insight', XDG_CONFIG_HOME: 'xdg-config',
    OPENCODE_CONFIG_DIR: 'opencode config', OPENCODE_CONFIG: '', OPENCODE_CONFIG_CONTENT: '', OPENCODE_DISABLE_PROJECT_CONFIG: '', AGENT_INSIGHT_API_KEY: 'fixture-only' };
  await mkdir(insight);
  await writeFile(join(insight, 'opencode-release.json'), JSON.stringify({ major: '2' }));
  const script = join(directory, useWindows ? 'install.ps1' : 'install.sh');
  const artifact = await install.installer(context, { platform, variant: 'standard', frameworks: ['opencode'], modelProxy: 'enable' },
    'fixture-only');
  await writeFile(script, artifact.bytes);
  const execute = () => useWindows
    ? run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], { cwd: directory, env })
    : run('bash', [script], { cwd: directory, env });
  const result = await execute();
  assert.match(result.stdout, /Model gateway enabled: 1 model endpoint/, result.stderr);
  assert.doesNotMatch(result.stdout, /Enable explicitly/);
  const rewritten = JSON.parse(await readFile(config, 'utf8')).providers.test.settings.baseURL as string;
  assert.match(rewritten, /^http:\/\/127\.0\.0\.1:\d+\/managed\/opencode\//);
  assert.notEqual(rewritten, original.providers.test.settings.baseURL);
  assert.equal(JSON.parse(await readFile(runtimeFile, 'utf8')).policy, 'explicit-v1');
  const second = join(configDirectory, 'opencode.jsonc');
  const other = { providers: { other: { ...original.providers.test, settings: { baseURL: 'http://127.0.0.1:8/v1' } } } };
  await writeFile(second, JSON.stringify(other));
  const both = await execute();
  assert.match(both.stdout, /Model gateway enabled: 2 model endpoint/, both.stderr);
  for (const [file, contents] of [[config, original], [second, other]] as const) {
    const source = await realpath(file);
    const hash = createHash('sha256').update(source).digest('hex');
    const latest = join(await realpath(insight), 'inference-proxy', 'backups', hash, 'latest.jsonc');
    assert.ok(both.stdout.includes(`${source} -> ${latest}`));
    assert.deepEqual(JSON.parse(await readFile(latest, 'utf8')), contents);
  }
  assert.doesNotMatch(both.stdout, /fixture-only|\/managed\/opencode\//);
  await writeFile(second, '{}');
  const record = join(insight, 'inference-proxy', 'installation.json');
  const saved = JSON.parse(await readFile(record, 'utf8'));
  saved.files.push({ agent: 'opencode', file: project });
  await writeFile(record, JSON.stringify(saved));
  await writeFile(config, '{}');
  await writeFile(join(defaults, 'opencode.json'), JSON.stringify(original));
  env.OPENCODE_DISABLE_PROJECT_CONFIG = 'true';
  const retry = await execute();
  assert.match(retry.stderr, /no global OpenCode model endpoints/);
  assert.ok(retry.stderr.includes(join(insight, useWindows ? 'model-proxy.ps1' : 'model-proxy.sh')));
  assert.match(retry.stderr, /'opencode'/);
  for (const file of [project, legacy, nested, join(defaults, 'opencode.json')]) {
    assert.equal(await readFile(file, 'utf8'), JSON.stringify(original));
  }

  const routingDirectory = join(directory, 'routing config');
  await mkdir(routingDirectory);
  const routingConfig = join(routingDirectory, 'opencode.json');
  const configure = (address: string, explicit = '', content = '') => {
    Object.assign(env, { OPENCODE_CONFIG_DIR: routingDirectory, OPENCODE_CONFIG: explicit, OPENCODE_CONFIG_CONTENT: content, TEST_MODEL: address });
    return execute();
  };

  await t.test('configure-global preserves the environment reference when OpenCode switches upstreams', async t => {
    const { a, b, seen, request } = await gatewayUpstreams(t);
    const dynamic = JSON.stringify(original).replace(original.providers.test.settings.baseURL, '{env:TEST_MODEL}');
    await writeFile(routingConfig, dynamic);
    const skipped = await configure(a);
    assert.match(skipped.stderr, /Skipped environment-dependent model addresses to preserve runtime switching\./);
    const installed = await readFile(routingConfig, 'utf8');
    assert.equal(installed, dynamic);
    const runtimeEnv = { TEST_MODEL: b };
    const endpoint = JSON.parse(installed).providers.test.settings.baseURL as string;
    await request(endpoint.replace('{env:TEST_MODEL}', runtimeEnv.TEST_MODEL), 'fixture-dynamic', 'fixture-B');
    assert.deepEqual(seen, [{ upstream: 'B', credentialMatches: true, marker: 'fixture-dynamic', url: '/v1/chat/completions', requestId: undefined }]);
  });

  await t.test('configure-global restores previously managed dynamic addresses despite inline config', async t => {
    const { a, b, seen, request } = await gatewayUpstreams(t);
    const { syncConfigFiles } = await import('../../../../apps/client/src/capabilities/llm-gateway/inference_config.mjs');
    const { origin } = JSON.parse(await readFile(runtimeFile, 'utf8'));
    const dynamic = JSON.stringify(original).replace(original.providers.test.settings.baseURL, '{env:TEST_MODEL}');
    await writeFile(routingConfig, dynamic);
    syncConfigFiles({ insightDir: insight, origin, files: [{ agent: 'opencode', file: routingConfig }], env: { TEST_MODEL: a } });
    assert.match(await readFile(routingConfig, 'utf8'), /\/managed\/opencode\//);
    const reinstall = await configure(b, '', '{}');
    assert.match(reinstall.stderr, /no global OpenCode model endpoints/);
    const installed = await readFile(routingConfig, 'utf8');
    assert.equal(installed, dynamic);
    await request(JSON.parse(installed).providers.test.settings.baseURL.replace('{env:TEST_MODEL}', b), 'fixture-reinstall', 'fixture-B');
    assert.deepEqual(seen, [{ upstream: 'B', credentialMatches: true, marker: 'fixture-reinstall', url: '/v1/chat/completions', requestId: undefined }]);
    const edited = dynamic.replace('{env:TEST_MODEL}', b);
    await writeFile(routingConfig, edited);
    await configure(b, '', '{}');
    assert.equal(await readFile(routingConfig, 'utf8'), edited);
  });

  for (const alias of ['path', 'symlink']) {
    await t.test(`configure-global honors the last explicit ${alias} to the first global file`, async t => {
      const { a, b, seen, request } = await gatewayUpstreams(t);
      const override = join(routingDirectory, 'opencode.jsonc');
      const source = JSON.stringify({ providers: { test: { settings: { baseURL: b } } } });
      await writeFile(routingConfig, JSON.stringify(original).replace(original.providers.test.settings.baseURL, a));
      await writeFile(override, source);
      let explicit = routingConfig;
      if (alias === 'symlink') {
        const link = join(directory, 'linked-config');
        await symlink(routingDirectory, link, useWindows ? 'junction' : 'dir');
        explicit = join(link, 'opencode.json');
      }
      const configured = await configure(a, explicit);
      assert.match(configured.stdout, /Model gateway enabled: 1 model endpoint/, configured.stderr);
      assert.equal(await readFile(override, 'utf8'), source);
      const endpoint = JSON.parse(await readFile(explicit, 'utf8')).providers.test.settings.baseURL;
      const requestId = await request(endpoint, 'fixture-explicit', 'fixture-A');
      assert.match(requestId!, /^[0-9a-f-]{36}$/);
      assert.deepEqual(seen, [{ upstream: 'A', credentialMatches: true, marker: 'fixture-explicit', url: '/v1/chat/completions', requestId }]);
    });
  }

  await t.test('configure-global inherits the package but rewrites only the overriding OpenCode endpoint', async t => {
    const { a, b, seen, request } = await gatewayUpstreams(t);
    const base = JSON.stringify(original).replace(original.providers.test.settings.baseURL, a);
    const override = join(routingDirectory, 'opencode.jsonc');
    const source = JSON.stringify({ providers: { test: { settings: { baseURL: b } } } });
    await writeFile(routingConfig, base);
    await writeFile(override, source);
    const configured = await configure(a);
    assert.match(configured.stdout, /Model gateway enabled: 1 model endpoint/, configured.stderr);
    assert.equal(await readFile(routingConfig, 'utf8'), base);
    const installed = await readFile(override, 'utf8');
    const endpoint = JSON.parse(installed).providers.test.settings.baseURL as string;
    const { origin } = JSON.parse(await readFile(runtimeFile, 'utf8'));
    assert.equal(new URL(endpoint).origin, origin);
    assert.match(new URL(endpoint).pathname, /^\/managed\/opencode\//);
    assert.equal(installed, source.replace(b, endpoint));
    const requestId = await request(endpoint, 'fixture-override', 'fixture-B');
    assert.match(requestId!, /^[0-9a-f-]{36}$/);
    assert.deepEqual(seen, [{ upstream: 'B', credentialMatches: true, marker: 'fixture-override', url: '/v1/chat/completions', requestId }]);
  });
});
