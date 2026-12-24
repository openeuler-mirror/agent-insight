import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import test, { type TestContext } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createDeviceLifecycleController } from '../../../../../apps/server/src/controllers/foundation/device-management/device-lifecycle';
import { createDeviceLifecycleMock } from '../../../../../packages/core/foundation/device-management/adapters/device-lifecycle-mock';
import { createClientInstallDownloadController } from '../../../../../apps/server/src/controllers/foundation/device-management/client-install-download';
import { json, type ProjectRequest } from '../../../../../apps/server/src/http/shared/project-request';
import { createClientInstallApi, installAssets, installerVariants } from '../../../../../apps/web/src/lib/api/modules/foundation/device-management/client-install';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/modules/observation/observation';
import { ApplicationError, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { createClientInstallDownloadMock } from '../../../../../packages/core/foundation/device-management/adapters/client-install-download-mock';
import { createPersonalInstallers } from '../../../../../packages/core/foundation/device-management/adapters/personal-installers';
import { createFilesystemInstallDownloads } from '../../../../../packages/core/foundation/device-management/adapters/install-artifacts';
import { createAccountCaptureKeys, createAccountDeviceInstallKeys } from '../../../../../packages/core/project-auth/adapters/credentials/account-capture-keys';

const upgradeBundle = execFileSync('node_modules/esbuild/bin/esbuild', ['apps/client/src/install/opencode-upgrade.cjs',
  '--bundle', '--platform=node', '--target=node20', '--format=cjs']);
const prefix = '/v1/platform';
const token = 'local-download-test-credential';
async function setup(t: TestContext, personal = false, bootstrap = false, now = Date.now, autoOrigin = false, release?: string) {
  const authorize: ProjectRequest = async (req, projectId, requestId) => {
    if (req.headers.authorization !== 'Bearer ' + token) {
      throw new ApplicationError({
        code: 'PROJECT_SESSION_REQUIRED', category: 'unauthenticated', safeMessage: 'Sign in to continue.', retryable: false,
      });
    }
    assert.equal(projectId, 'mock-project');
    return { projectId, workspaceId: projectId, requestId, principalId: 'fixture' };
  };
  const platformOrigin = autoOrigin ? undefined : 'https://platform.example';
  const mock = createClientInstallDownloadMock();
  const fixtures = { ...mock, async getAsset(...args: Parameters<typeof mock.getAsset>) {
    const key = args[1].key;
    if (key === 'opencode-upgrade') return { filename: key, mediaType: 'application/javascript',
      bytes: upgradeBundle };
    return mock.getAsset(...args);
  } };
  const distribution = release ? createFilesystemInstallDownloads(release, 8) : bootstrap ? {
    ...fixtures,
    async getInstaller(...args: Parameters<typeof fixtures.getInstaller>) {
      if (args[1].variant !== 'ras-client') return fixtures.getInstaller(...args);
      return {
        filename: 'device-client-install.sh', mediaType: 'application/octet-stream',
        bytes: Buffer.from('#!/bin/bash\nconst origin = "__AGENT_INSIGHT_INSTALL_ORIGIN__";\n'),
      };
    },
  } : fixtures;
  const account = async (id: string) => id === 'fixture' ? { username: 'fixture', revision: 1 } : undefined;
  const captureKeys = createAccountCaptureKeys('fixture-signing-secret', 'mock-project', account);
  const installKeys = createAccountDeviceInstallKeys('fixture-signing-secret', 'mock-project', account);
  const controller = createClientInstallDownloadController(distribution, authorize, 'mock-project', personal ? {
    keys: captureKeys,
    installKeys,
    installers: origin => createPersonalInstallers(distribution, origin),
  } : undefined, platformOrigin);
  const lifecycle = createDeviceLifecycleController(createDeviceLifecycleMock(now), authorize, 'mock-project',
    64 * 1024, undefined, captureKeys, installKeys);
  const requests: Promise<void>[] = [];
  const streamErrors: unknown[] = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://local');
    const request = controller(req, res, url, 'download-test').then(async handled => {
      handled ||= await lifecycle(req, res, url, 'download-test');
      if (!handled) json(res, 404, { code: 'ROUTE_NOT_FOUND' });
    }).catch(error => {
      if (res.headersSent || res.destroyed) {
        streamErrors.push(error);
        res.destroy();
        return;
      }
      if (error instanceof ApplicationError) json(res, httpStatusForError(error.definition.category), {
        code: error.definition.code, message: error.definition.safeMessage,
        retryable: error.definition.retryable, error_id: 'fixture-error', request_id: 'download-test',
      });
      else json(res, 500, { code: 'TEST_ERROR', message: error.message });
    });
    requests.push(request);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    // fetch can read Content-Length bytes before the server's pipeline finishes.
    try {
      await Promise.all(requests);
    } finally {
      server.closeAllConnections();
      await closed;
    }
    if (streamErrors.length) throw new AggregateError(streamErrors, 'Download stream failed');
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = 'http://127.0.0.1:' + address.port;
  const client = createClientInstallApi(async (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set('Authorization', 'Bearer ' + token);
    return fetch(origin + String(input), { ...init, headers });
  });
  return { origin, client };
}

test('streams only authenticated Linux Harbor bundles with the manifest checksum', async t => {
  const root = mkdtempSync(join(tmpdir(), 'harbor-release-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bytes = Buffer.alloc(1024, 42);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const file = 'linux-amd64.tar.gz';
  writeFileSync(join(root, file), bytes);
  writeFileSync(join(root, 'manifest.json'), JSON.stringify({
    version: 1, installers: [], assets: [{ key: 'harbor-runtime', file, path: file, sha256 }],
  }));
  const { origin } = await setup(t, false, false, Date.now, false, root);
  const url = origin + prefix + '/install-assets/harbor-runtime?file=';
  const headers = { Authorization: 'Bearer ' + token };
  assert.equal((await fetch(url + file)).status, 401);
  assert.equal((await fetch(url + 'macos-arm64.tar.gz', { headers })).status, 404);
  assert.equal((await fetch(url + 'linux-arm64.tar.gz', { headers })).status, 404);
  const response = await fetch(url + file, { headers });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-length'), String(bytes.length));
  assert.equal(response.headers.get('x-checksum-sha256'), sha256);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
});

test('the short bootstrap is public and embeds only its configured platform origin', async t => {
  const { origin } = await setup(t, false, true);
  const response = await fetch(origin + '/install', { headers: { Host: 'untrusted.example' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const script = await response.text();
  assert.match(script, /const origin = "https:\/\/platform\.example"/);
  assert.doesNotMatch(script, /untrusted.example|__AGENT_INSIGHT_INSTALL_ORIGIN__|local-download-test-credential/);
  assert.equal((await fetch(origin + '/install?origin=https://untrusted.example')).status, 400);

  const direct = await setup(t, true, true, Date.now, true);
  const port = process.env.WEB_PORT || '4311';
  for (const host of ['127.0.0.1', '192.0.2.40', '[::1]', 'localhost']) {
    const address = host + ':' + port;
    const artifact = await fetch(direct.origin + '/install', { headers: { 'x-forwarded-host': address } });
    assert.equal(artifact.status, 200);
    assert.ok((await artifact.text()).includes(JSON.stringify(new URL('http://' + address).origin)));
  }
  for (const address of ['untrusted.example', '127.0.0.1:0', '127.0.0.1:70000', '127.0.0.1,localhost', '127.0.0.1/path']) {
    assert.equal((await fetch(direct.origin + '/install', { headers: { 'x-forwarded-host': address } })).status, 403);
  }
});

test('a signed-in user prepares a personal installer and the resulting Key is scoped to collector installation', async t => {
  let now = Date.now();
  const { origin } = await setup(t, true, false, () => now);
  const path = origin + prefix + '/installers/standard?platform=macos&frameworks=opencode';
  const session = { Authorization: 'Bearer ' + token };
  assert.equal((await fetch(path, { method: 'POST', headers: { ...session, Origin: 'https://unrelated.example' } })).status, 403);
  const issued = await fetch(path, { method: 'POST', headers: { ...session, Origin: 'https://platform.example' } });
  assert.equal(issued.status, 200);
  assert.equal(issued.headers.get('cache-control'), 'no-store');
  const { apiKey, deviceInstallKey } = await issued.json();
  const headers = { Authorization: 'Bearer ' + apiKey };
  const artifact = await fetch(path, { headers });
  assert.equal(artifact.status, 200);
  const script = await artifact.text();
  assert.ok(script.includes('AGENT_INSIGHT_API_KEY:'));
  assert.ok(script.includes(apiKey));
  assert.ok(!script.includes(token));
  assert.equal((await fetch(path, { method: 'POST', headers: { ...headers, Origin: 'https://platform.example' } })).status, 401);
  assert.equal((await fetch(origin + prefix + '/installers/ras-client?platform=macos', { headers })).status, 403);

  const durableHeaders = { Authorization: 'Bearer ' + deviceInstallKey };
  const fallback = await fetch(path, { headers: durableHeaders });
  assert.equal(fallback.status, 200);
  const fallbackScript = await fallback.text();
  assert.ok(fallbackScript.includes(apiKey));
  assert.ok(!fallbackScript.includes(deviceInstallKey));
  assert.equal((await fetch(origin + prefix + '/installers/ras-client?platform=macos', { headers: durableHeaders })).status, 401);
  const tokenPath = origin + prefix + '/reliability/install-tokens';
  const enroll = (authorization: string) => fetch(tokenPath, { method: 'POST',
    headers: { Authorization: authorization, 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform: 'linux', installCollectors: true }) });
  assert.equal((await enroll(headers.Authorization)).status, 401);
  const renew = async () => {
    const response = await enroll(durableHeaders.Authorization);
    assert.equal(response.status, 201);
    return (await response.json()).installToken as string;
  };
  const register = (installToken: string, existing?: { clientId: string; deviceCredential: string }) =>
    fetch(origin + '/v1/projects/mock-project/platform/reliability/clients/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(existing && { Authorization: 'Bearer ' + existing.deviceCredential }) },
      body: JSON.stringify({ installToken, client: { hostname: 'fixture-device' }, installCollectors: true,
        ...(existing && { existingClientId: existing.clientId }) }),
    });
  const firstToken = await renew();
  const first = await register(firstToken);
  assert.equal(first.status, 201);
  const registered = await first.json();
  assert.equal(registered.captureKey, apiKey);
  assert.equal((await register(firstToken)).status, 401);
  const unused = await renew();
  now += 24 * 60 * 60_000;
  assert.equal((await register(unused)).status, 401);
  const reread = await fetch(path, { method: 'POST', headers: { ...session, Origin: 'https://platform.example' } });
  assert.equal((await reread.json()).deviceInstallKey, deviceInstallKey);
  const nextToken = await renew();
  const reinstalled = await register(nextToken, registered);
  assert.equal(reinstalled.status, 201);
  const reused = await reinstalled.json();
  assert.equal(reused.clientId, registered.clientId);
  assert.equal(reused.deviceCredential, registered.deviceCredential);
  const another = await register(await renew());
  assert.equal(another.status, 201);
  assert.notEqual((await another.json()).clientId, registered.clientId);
});

test('one Bash command installs OpenCode and configures Claude with the same Key', async t => {
  const { origin } = await setup(t, true);
  const autoPath = origin + prefix + '/installers/auto?platform=linux';
  const issued = await fetch(autoPath, { method: 'POST', headers: {
    Authorization: 'Bearer ' + token, Origin: 'https://platform.example',
  } });
  assert.equal(issued.status, 200);
  const { apiKey, frameworks } = await issued.json();
  assert.ok(frameworks.linux.includes('claude'));
  const headers = { Authorization: 'Bearer ' + apiKey };
  const installer = await fetch(origin + prefix + '/installers/standard?platform=linux&frameworks=opencode%2Cclaude', { headers });
  assert.equal(installer.status, 200);
  const folder = mkdtempSync(join(tmpdir(), 'insight-combined-install-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const insight = join(folder, 'insight');
  const config = join(folder, 'opencode');
  const plugins = join(config, 'plugins');
  const legacyPlugin = 'Witty-Skill-Insight.ts';
  const legacySource = 'const uploader = "opencode_uploader_client.js"; export default { id: "agent-insight.trace" };';
  const customSource = 'export default { id: "my-plugin" };';
  mkdirSync(insight);
  mkdirSync(plugins, { recursive: true });
  writeFileSync(join(plugins, legacyPlugin), legacySource);
  writeFileSync(join(plugins, 'custom.js'), customSource);
  writeFileSync(join(insight, 'package.json'), '{"type":"module"}');
  writeFileSync(join(insight, '.env'), 'export AGENT_INSIGHT_OPENCODE_UPLOADER=/old/uploader.js\nUNRELATED_SETTING=preserved\n');
  const claudeHome = join(folder, 'claude');
  const claudeSettings = join(claudeHome, 'settings.json');
  const claudeContextHook = { hooks: [{ type: 'command', command: 'node "/home/fixture/.agent-insight/claude_context_uploader.cjs" --enqueue' }] };
  const wrapper = join(insight, 'claude_otel_env.sh');
  const wrappedClaude = '_skill_insight_claude_load_env() { :; }\nclaude() { OTEL_EXPORTER_OTLP_LOGS_ENDPOINT=http://old.example/api/ingest/otel/v1/logs command claude "$@"; }\n';
  mkdirSync(claudeHome);
  writeFileSync(claudeSettings, JSON.stringify({ hooks: { Stop: [claudeContextHook] }, env: { USER_SETTING: 'preserved' } }));
  writeFileSync(wrapper, wrappedClaude);
  const binary = join(folder, 'opencode-test');
  writeFileSync(binary, '#!/bin/sh\necho 1.19.6\n', { mode: 0o700 });
  const script = await installer.text();
  const install = () => execFileSync('bash', [], { input: script, env: {
    ...process.env, DEVICE_OPENCODE_BINARY: binary, AGENT_INSIGHT_HOME: insight, OPENCODE_CONFIG_DIR: config, CLAUDE_CONFIG_DIR: claudeHome,
  }, stdio: ['pipe', 'pipe', 'pipe'] });
  install();
  install();
  assert.deepEqual(readdirSync(plugins).sort(), ['custom.js', 'opencode-collector.js']);
  assert.equal(readFileSync(join(plugins, 'custom.js'), 'utf8'), customSource);
  const backups = readdirSync(config).filter(name => name.startsWith('.agent-insight-legacy-'));
  assert.equal(backups.length, 1);
  assert.equal(readFileSync(join(config, backups[0], legacyPlugin), 'utf8'), legacySource);
  assert.ok(readFileSync(join(plugins, 'opencode-collector.js'), 'utf8').includes('Agent Insight Mock'));
  const installedEnv = readFileSync(join(insight, '.env'), 'utf8');
  assert.match(installedEnv, /^UNRELATED_SETTING=preserved$/m);
  assert.doesNotMatch(installedEnv, /AGENT_INSIGHT_OPENCODE_UPLOADER/);
  assert.ok(readFileSync(join(insight, 'opencode-uploader.cjs'), 'utf8').includes('Agent Insight Mock'));
  const claude = JSON.parse(readFileSync(claudeSettings, 'utf8'));
  assert.ok(claude.env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT.endsWith('/v1/projects/mock-project/observation/otlp/v1/logs'));
  assert.equal(claude.env.OTEL_EXPORTER_OTLP_LOGS_HEADERS, 'Authorization=Bearer%20' + apiKey);
  assert.equal(claude.env.USER_SETTING, 'preserved');
  assert.deepEqual(claude.hooks.Stop, [claudeContextHook]);
  const claudeBackups = readdirSync(insight).filter(name => name.startsWith('claude_otel_env.sh.legacy-'));
  assert.equal(claudeBackups.length, 1);
  assert.equal(readFileSync(join(insight, claudeBackups[0]), 'utf8'), wrappedClaude);
  execFileSync('bash', ['-c', '. "$1"; ! declare -F claude', 'bash', wrapper]);
  const mac = origin + prefix + '/installers/standard?platform=macos&frameworks=';
  assert.equal((await fetch(mac + 'actrail', { headers })).status, 404);
  writeFileSync(binary, '#!/bin/sh\necho 2.0.1\n');
  const partial = await fetch(mac + 'actrail,claude,opencode', { headers });
  assert.equal(partial.status, 200);
  const secondHome = join(folder, 'partial');
  mkdirSync(secondHome);
  writeFileSync(claudeSettings, 'not valid JSON');
  const result = spawnSync('bash', [], { input: await partial.text(), encoding: 'utf8', env: {
    ...process.env, DEVICE_OPENCODE_BINARY: binary, HOME: secondHome, AGENT_INSIGHT_HOME: secondHome, OPENCODE_CONFIG_DIR: join(secondHome, 'opencode'),
    CLAUDE_CONFIG_DIR: claudeHome,
  } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Failed collectors: actrail, claude/);
  assert.ok(!result.stderr.includes(apiKey));
  assert.equal(readFileSync(claudeSettings, 'utf8'), 'not valid JSON');
  assert.match(readFileSync(join(secondHome, 'opencode/plugins/opencode-collector.js'), 'utf8'), /Agent Insight Mock/);
  assert.equal((await fetch(autoPath, { headers })).status, 200);
});

test('the published installer switches between single-export OpenCode v1 and v2 plugins in place', async t => {
  const home = mkdtempSync(join(tmpdir(), 'insight-opencode-installer-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const release = join(home, 'release');
  execFileSync(process.execPath, ['deploy/collectors/build-opencode.mjs', release], { stdio: 'pipe' });
  const service = createPersonalInstallers(createFilesystemInstallDownloads(release), 'http://127.0.0.1:4311');
  const context = { projectId: 'default', principalId: 'fixture', requestId: 'test' };
  const selection = { variant: 'standard', platform: 'macos', frameworks: ['opencode'] } as const;
  const script = (await service.installer(context, selection, token)).bytes;
  const config = join(home, 'config');
  const plugins = join(config, 'plugins');
  const plugin = join(plugins, 'opencode-collector.js');
  symlinkSync(process.execPath, join(home, 'node'));
  const install = (version: string, input = script, env: NodeJS.ProcessEnv = {}) => {
    writeFileSync(join(home, 'opencode'), '#!/bin/sh\ntest "$1" = --version || exit 1\necho "' + version + '"\n', { mode: 0o755 });
    return spawnSync('bash', [], { input, encoding: 'utf8', env: { HOME: home, PATH: home + ':/usr/bin:/bin',
      OPENCODE_CONFIG_DIR: config, AGENT_INSIGHT_HOME: join(home, 'insight'), ...env } });
  };
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, 'opencode.jsonc'), [
    '// "ras-judge": {"model":"ignored"}',
    '{"url":"https://example.org/a/*b*/","agent":{/* "ras-judge": {} */},"other":{"ras-judge":{}},}',
  ].join('\n'));
  const legacyConfig = join(config, 'config.json');
  writeFileSync(legacyConfig, '{"agents":{"ras-judge":{"description":"inactive"}}}');
  for (const [version, expected] of [
    ['unknown', 1], ['1.18.14', 1], ['opencode v2.0.32', 2], ['opencode v1.19.0', 1], ['2.0.32', 2], ['unknown', 2],
  ] as const) {
    const result = install(version);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(readdirSync(plugins).sort(), expected === 1 ? ['opencode-collector.js'] :
      ['agent-insight-ras-toast', 'opencode-collector.js']);
    if (expected === 2) assert.deepEqual(readdirSync(join(plugins, 'agent-insight-ras-toast')).sort(), ['server.js', 'tui.js']);
    const judge = readFileSync(join(config, 'agents', 'ras-judge.md'), 'utf8');
    assert.match(judge, /mode: subagent\nhidden: true\nsteps: 2/);
    assert.doesNotMatch(judge, /model:|apiKey/);
    assert.match(judge, expected === 1 ? /permission:\n  "\*": deny/ : /permissions:[\s\S]*effect: deny/);
    const exports = await import('data:text/javascript;base64,' + readFileSync(plugin).toString('base64'));
    assert.deepEqual(Object.keys(exports), ['default']);
    if (version === 'unknown') assert.match(result.stderr, /Could not detect OpenCode version/);
    if (expected === 1) assert.equal(typeof exports.default, 'function');
    else assert.equal(typeof exports.default.setup, 'function');
  }
  for (const major of ['1', '2'] as const) {
    const forced = (await service.installer(context, { ...selection, opencodeMajor: major }, token)).bytes;
    const result = install(major === '1' ? '2.0.32' : '1.19.6', forced);
    assert.equal(result.status, 0, result.stderr);
    const expected = readFileSync(join(release, major === '1' ? 'opencode-v1-collector.js' : 'opencode-collector.js'));
    assert.deepEqual(readFileSync(plugin), expected);
    assert.equal(install('unknown').status, 0);
    assert.deepEqual(readFileSync(plugin), expected);
  }
  // An unusable first PATH entry must not hide later binaries. Unsupported versions still stop the install.
  const second = join(home, 'second');
  mkdirSync(second);
  const secondBinary = join(second, 'opencode');
  writeFileSync(secondBinary, '#!/bin/sh\necho 1.18.14\n', { mode: 0o700 });
  const extended = { PATH: home + ':' + second + ':/usr/bin:/bin' };
  assert.equal(install('2.invalid', script, extended).status, 0);
  assert.deepEqual(readFileSync(plugin), readFileSync(join(release, 'opencode-v1-collector.js')));
  assert.equal(install('3.0.0', script, { ...extended, NODE_OPTIONS: '--unhandled-rejections=warn' }).status, 1);
  assert.equal(install('2.0.32', script, { DEVICE_OPENCODE_BINARY: secondBinary }).status, 0);
  assert.deepEqual(readFileSync(plugin), readFileSync(join(release, 'opencode-v1-collector.js')));
  const global = join(home, '.config', 'opencode');
  mkdirSync(global, { recursive: true });
  writeFileSync(join(global, 'config.json'), '{"agent":{"ras-judge":{"description":"v1 global"}}}');
  assert.equal(install('1.18.14').status, 0);
  const judgeFile = join(config, 'agents', 'ras-judge.md');
  assert.ok(!existsSync(judgeFile));
  writeFileSync(join(global, 'opencode.json'), '{"agents":{"ras-judge":{"description":"inactive global"}}}');
  assert.equal(install('2.0.32').status, 0);
  assert.ok(existsSync(judgeFile));
  const managed = readFileSync(judgeFile);
  const releaseFile = join(home, 'insight', 'opencode-release.json');
  const assertManaged = () => {
    assert.ok(existsSync(judgeFile), 'a project-only judge must not displace the global judge');
    assert.deepEqual(readFileSync(judgeFile), managed);
    assert.equal(JSON.parse(readFileSync(releaseFile, 'utf8')).judgeDigest, createHash('sha256').update(managed).digest('hex'));
  };
  const project = join(home, '.opencode');
  mkdirSync(project);
  const projectFile = join(project, 'opencode.json');
  writeFileSync(projectFile, '{"agents":{"ras-judge":{"description":"project only"}}}');
  const reinstalled = install('2.0.32');
  assert.equal(reinstalled.status, 0, reinstalled.stderr);
  assertManaged();
  assert.match(reinstalled.stderr, /project.*ras-judge/i);
  // Explicit selection makes this same document a global source.
  assert.equal(install('2.0.32', script, { OPENCODE_CONFIG: projectFile }).status, 0);
  assert.ok(!existsSync(judgeFile));
  assert.equal(install('2.0.32').status, 0);
  assertManaged();
  writeFileSync(projectFile, '{}');
  mkdirSync(join(project, 'agents'));
  writeFileSync(join(project, 'agents', 'ras-judge.md'), '---\ndescription: project only\n---\n');
  const forcedV2 = (await service.installer(context, { ...selection, opencodeMajor: '2' }, token)).bytes;
  assert.equal(install('unknown', forcedV2).status, 0);
  assertManaged();
  const uncertain = install('unknown', script, { OPENCODE_CONFIG: legacyConfig });
  assert.equal(uncertain.status, 0, uncertain.stderr);
  assertManaged();
  assert.match(uncertain.stderr, /kept.*managed ras-judge/i);
  assert.equal(install('2.0.32', script, { OPENCODE_CONFIG: legacyConfig }).status, 0);
  assert.ok(!existsSync(judgeFile));
  assert.equal(install('2.0.32').status, 0);
  assert.ok(existsSync(judgeFile));
  const previous = readFileSync(plugin);
  assert.equal(install('3.0.0').status, 1);
  assert.deepEqual(readFileSync(plugin), previous);
  const manifest = join(release, 'manifest.json');
  const catalog = JSON.parse(readFileSync(manifest, 'utf8'));
  catalog.assets = catalog.assets.filter((item: { key: string }) => item.key !== 'opencode-v1');
  writeFileSync(manifest, JSON.stringify(catalog));
  const oldRelease = (await service.installer(context, selection, token)).bytes;
  assert.equal(install('1.18.14', oldRelease).status, 1);
  assert.deepEqual(readFileSync(plugin), previous);
  assert.equal(install('2.0.32', oldRelease).status, 0);
  const tui = join(plugins, 'agent-insight-ras-toast', 'tui.js');
  writeFileSync(tui, '// local edit');
  assert.notEqual(install('1.19.6').status, 0);
  assert.equal(readFileSync(tui, 'utf8'), '// local edit');
});

test('migrated installer client downloads harmless Bash and PowerShell artifacts for allowed variants', async t => {
  const { client, origin } = await setup(t);
  for (const variant of Object.keys(installerVariants) as (keyof typeof installerVariants)[]) {
    for (const platform of installerVariants[variant].platforms) {
      const frameworks = variant === 'standard' ? ['opencode', 'codex'] : [];
      const artifact = await client.downloadVariant(variant, platform, frameworks);
      assert.equal(artifact.type, 'application/octet-stream');
      const script = await artifact.text();
      assert.match(script, platform === 'windows' ? /^Write-Output /m : /^#!\/usr\/bin\/env bash/m);
      assert.match(script, /Agent Insight Mock/);
      assert.match(script, /exit 1/);
      assert.ok(!script.includes(token));
    }
  }
  const res = await fetch(origin + prefix + '/installers/standard?platform=linux&frameworks=opencode', {
    headers: { Authorization: 'Bearer ' + token },
  });
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="agent-insight-standard-setup.sh"');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
});

test('migrated asset client gets a real gzip archive and typed message fixture', async t => {
  const { client } = await setup(t);
  for (const kind of ['ras', 'client']) {
    const bundle = await client.downloadAsset('bundle', kind);
    assert.equal(bundle.type, 'application/gzip');
    const tar = gunzipSync(Buffer.from(await bundle.arrayBuffer()));
    assert.equal(tar.subarray(0, 100).toString('ascii').replace(/\0.*$/, ''), 'README.txt');
    assert.equal(tar.subarray(257, 262).toString('ascii'), 'ustar');
    assert.match(tar.subarray(512, 1024).toString(), new RegExp('Mock.*' + kind));
    assert.equal(tar.readUInt32BE(1024), 0);
  }
  const samples = JSON.parse(await (await client.downloadAsset('example-messages')).text());
  assert.equal(samples.mock, true);
  assert.equal(samples.message.type, 'evaluation.execute');
  assert.equal(samples.ack.messageId, samples.message.messageId);
  assert.equal(samples.ack.receivedDigest, samples.message.payload.digest);
  assert.equal(samples.message.payload.sizeBytes, Buffer.byteLength(JSON.stringify(samples.examplePayload)));
  const collector = await (await client.downloadAsset('opencode')).text();
  assert.match(collector, /^\/\* Agent Insight Mock/);
  for (const key of ['opencode', 'opencode-v1'] as const) {
    const bytes = (await createClientInstallDownloadMock().getAsset(
      { projectId: 'default', principalId: 'test', requestId: 'test' }, { key })).bytes;
    const entry = (await import('data:text/javascript;base64,' + bytes.toString('base64'))).default;
    assert.equal(typeof (key === 'opencode' ? entry.setup : entry), 'function');
    assert.equal(typeof entry.insightCheck, 'function');
  }
  const archive = await client.downloadAsset('codex.assets', 'codex-collector-bundle.zip');
  assert.equal(archive.type, 'application/zip');
  const zip = Buffer.from(await archive.arrayBuffer());
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50);
  assert.match(zip.toString(), /README\.txt.*Mock/s);
  const metadata = JSON.parse(await (await client.downloadAsset('pi-agent.assets', 'package.json')).text());
  assert.equal(metadata.private, true);
  assert.match(metadata.description, /Mock/);
  await assert.rejects(client.downloadAsset('qoder-desktop-vsix'), failure => {
    assert.ok(failure instanceof ApiRequestError);
    assert.equal(failure.status, 404);
    assert.equal(failure.details.code, 'INSTALL_ASSET_MOCK_UNAVAILABLE');
    return true;
  });

});

test('all visible asset selections provide safe fixtures or a coded scope error', async t => {
  const { client } = await setup(t);
  const unsupportedAssets = new Set(['qoder-desktop-vsix', 'trae']);
  const unsupportedFiles = new Set(['Content_Types.xml', 'extension.vsixmanifest']);
  const choices = Object.keys(installAssets) as (keyof typeof installAssets)[];
  for (const key of choices) {
    const asset = installAssets[key];
    const files = 'files' in asset ? [...asset.files] : [undefined];
    for (const file of files) {
      if (unsupportedAssets.has(key) || (file && unsupportedFiles.has(file))) {
        await assert.rejects(client.downloadAsset(key, file), failure =>
          failure instanceof ApiRequestError && failure.details.code === 'INSTALL_ASSET_MOCK_UNAVAILABLE');
      } else {
        const artifact = await client.downloadAsset(key, file);
        assert.ok(artifact.size > 0, key + '/' + (file ?? ''));
      }
    }
  }
});

test('require authentication and reject invalid keys, combinations, and file parameters', async t => {
  const { origin } = await setup(t);
  const unauthorized = await fetch(origin + prefix + '/install-assets/example-messages');
  assert.equal(unauthorized.status, 401);
  const headers = { Authorization: 'Bearer ' + token };
  const retiredAsset = await fetch(origin + prefix + '/install-assets/goal-plus.assets?file=goal-plus-collector.zip', { headers });
  assert.equal(retiredAsset.status, 404);
  assert.equal((await retiredAsset.json()).code, 'INSTALL_ARTIFACT_NOT_AVAILABLE');
  const invalid = [
    '/installers/%2Fbad?platform=linux',
    '/installers/unregistered?platform=linux',
    '/installers/goal-plus?platform=linux',
    '/installers/standard?platform=linux',
    '/installers/standard?platform=linux&frameworks=unknown',
    '/installers/standard?platform=windows&frameworks=dify',
    '/installers/standard?platform=macos&frameworks=opencode,opencode',
    '/installers/standard?platform=linux&platform=macos&frameworks=opencode',
    '/installers/ras-client?platform=windows',
    '/install-assets/bundle?file=../secret',
    '/install-assets/bundle?file=ras&file=client',
    '/install-assets/codex.assets?file=unregistered.cjs',
    '/install-assets/example-messages?file=secret',
  ];
  for (const path of invalid) {
    const response = await fetch(origin + prefix + path, { headers });
    assert.equal(response.status, 400, path);
    assert.equal((await response.json()).request_id, 'download-test');
  }
});

function upgradeAsset(text: string) {
  return { data: Buffer.from(text).toString('base64'), digest: createHash('sha256').update(text).digest('hex') };
}

function runUpgrade(env: NodeJS.ProcessEnv, release: Record<string, unknown>) {
  return spawnSync(process.execPath, ['-'], { encoding: 'utf8', env,
    input: upgradeBundle + '\nmodule.exports(' + JSON.stringify({ origin: 'https://platform.example', ...release }) + ');\n' });
}

test('OpenCode upgrades retire only owned judges, roll back a retirement and restore the selected policy', t => {
  const home = mkdtempSync(join(tmpdir(), 'opencode-judge-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, '.agent-insight');
  const config = join(home, '.config', 'opencode');
  const judge = join(config, 'agents', 'ras-judge.md');
  const file = join(config, 'opencode.jsonc');
  const manifest = join(root, 'opencode-release.json');
  const plugin = join(config, 'plugins', 'opencode-collector.js');
  const toast = join(config, 'plugins', 'agent-insight-ras-toast');
  const snapshot = () => [manifest, plugin, judge, join(root, 'opencode-uploader.cjs'), join(root, '.env'), file].map(f => readFileSync(f));
  const install = (major: string, fail = false, env: NodeJS.ProcessEnv = {}) => {
    const check = fail ? `if (live && !fs.existsSync(${JSON.stringify(judge)})) throw Error("failed after retirement")` : '';
    const v2 = `import fs from "node:fs"; export default {setup(){}, insightCheck({live}){${check}}}`;
    const result = runUpgrade({ HOME: home, ...env }, {
      key: 'fixture-' + major, opencodeMajor: major,
      1: upgradeAsset('export default Object.assign(function(){},{insightCheck(){}})'),
      2: upgradeAsset(v2), uploader: upgradeAsset('// uploader ' + major),
    });
    assert.equal(result.status, fail ? 1 : 0, result.stderr);
    if (fail) assert.match(result.stderr, /failed after retirement/);
    return JSON.parse(readFileSync(manifest, 'utf8')).judgeDigest;
  };
  const custom = '{"agents":{"ras-judge":{"steps":1,"description":"custom",}},}';
  const local = join(home, '.opencode');
  mkdirSync(local);
  writeFileSync(join(local, 'opencode.jsonc'), custom);
  assert.equal(install('2', false, { OPENCODE_CONFIG_DIR: local }), undefined);
  assert.ok(!existsSync(join(local, 'agents', 'ras-judge.md')));
  const managedV2 = install('2');
  assert.ok(managedV2, 'v2 must install the global judge even with an existing project definition');
  assert.ok(existsSync(judge));
  writeFileSync(file, '{"agents":{"ras-judge":null}}');
  assert.equal(install('2'), managedV2, 'a non-object entry is ignored by the host');
  writeFileSync(file, '{}');
  mkdirSync(join(config, 'agent', 'ras-judge.md'), { recursive: true });
  assert.equal(install('2'), managedV2, 'a directory cannot replace a judge file');
  const original = install('1');
  assert.ok(original);
  const alias = join(home, 'alias');
  symlinkSync(config, alias, 'dir');
  assert.equal(install('1', false, { OPENCODE_CONFIG_DIR: alias }), original);
  writeFileSync(file, '// custom judge\n' + custom);
  const before = snapshot();
  install('2', true);
  assert.deepEqual(snapshot(), before);
  assert.ok(!existsSync(toast));
  for (let i = 0; i < 2; i++) {
    assert.equal(install('2'), undefined);
    assert.ok(!existsSync(judge));
    assert.ok(existsSync(toast));
  }
  assert.equal(readFileSync(file, 'utf8'), '// custom judge\n' + custom);
  writeFileSync(file, '{}');
  assert.ok(install('2'));
  assert.match(readFileSync(judge, 'utf8'), /permissions:/);
  assert.equal(install('2', false, { OPENCODE_CONFIG_CONTENT: custom }), undefined);
  assert.ok(!existsSync(judge));
  assert.ok(install('1'));
  assert.match(readFileSync(judge, 'utf8'), /permission:/);
  const user = '---\ndescription: edited by user\n---\n';
  writeFileSync(judge, user);
  assert.equal(install('2', false, { OPENCODE_CONFIG: file, OPENCODE_CONFIG_CONTENT: custom }), undefined);
  assert.equal(readFileSync(judge, 'utf8'), user);
});

test('OpenCode upgrade reverts failed probes, recovers after interruption and retires old releases', t => {
  const home = mkdtempSync(join(tmpdir(), 'opencode-upgrade-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, '.agent-insight');
  const config = join(home, 'config');
  const binary = join(home, 'version');
  writeFileSync(binary, '#!/bin/sh\necho 1.19.6\n', { mode: 0o700 });
  const plugin = join(config, 'plugins', 'opencode-collector.js');
  const install = (entry: string, damaged = false) => {
    const candidate = upgradeAsset(entry);
    if (damaged) candidate.digest = 'invalid';
    return runUpgrade({ HOME: home, DEVICE_OPENCODE_BINARY: binary, OPENCODE_CONFIG_DIR: config, AGENT_INSIGHT_HOME: root },
      { key: 'fixture', 1: candidate, uploader: upgradeAsset('// uploader') });
  };
  const entry = (body: string) => 'export default Object.assign(function(){},{insightCheck({live}){if(live){' + body + '}}});';
  const judgeFile = join(config, 'agents', 'ras-judge.md');
  const first = entry('return 1');
  assert.notEqual(install(entry('throw Error("probe failed")')).status, 0);
  assert.deepEqual(readdirSync(join(config, 'agents')), []);
  writeFileSync(join(config, 'opencode.jsonc'), '// custom judge\n{"agent":{"ras-judge":{"model":"custom/first"}}}');
  assert.equal(install(first).status, 0);
  assert.deepEqual(readdirSync(join(config, 'agents')), []);
  const custom = '---\nmodel: custom/second\n---\n';
  writeFileSync(judgeFile, custom);
  assert.equal(install(first).status, 0);
  assert.equal(install(first).status, 0);
  assert.notEqual(install(entry('return 2'), true).status, 0);
  assert.notEqual(install(entry('throw Error("failed")')).status, 0);
  assert.equal(readFileSync(plugin, 'utf8'), first);
  if (process.platform === 'linux') {
    assert.equal(install(entry('process.kill(process.ppid,"SIGKILL")')).signal, 'SIGKILL');
    assert.ok(readdirSync(root).includes('opencode-upgrade.json'));
    assert.notEqual(install(entry('throw Error("failed")')).status, 0);
    assert.equal(readFileSync(plugin, 'utf8'), first);
  }
  for (const version of [2, 3]) {
    const next = entry('return ' + version);
    assert.equal(install(next).status, 0);
    assert.equal(readFileSync(plugin, 'utf8'), next);
    assert.deepEqual(readdirSync(root).sort(), ['.env', 'opencode-release.json', 'opencode-uploader.cjs']);
  }
  assert.equal(readFileSync(judgeFile, 'utf8'), custom);
  const modified = readFileSync(plugin, 'utf8') + '\n// agent-insight.trace\n// local customization';
  writeFileSync(plugin, modified);
  assert.notEqual(install(first).status, 0);
  assert.equal(readFileSync(plugin, 'utf8'), modified);
  writeFileSync(plugin, '// unrelated plugin');
  assert.notEqual(install(first).status, 0);
  assert.equal(readFileSync(plugin, 'utf8'), '// unrelated plugin');
});

test('bundled OpenCode entry selects the major and isolates offline RAS from collection', t => {
  const home = mkdtempSync(join(tmpdir(), 'opencode-probe-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  execFileSync(process.execPath, ['deploy/collectors/build-opencode.mjs', home]);
  const scope = 'a'.repeat(24);
  const device = join(home, 'device-client', scope);
  mkdirSync(device, { recursive: true });
  writeFileSync(join(device, 'service.json'), '{}');
  for (const major of [1, 2]) {
    const source = readFileSync(join(home, major === 1 ? 'opencode-v1-collector.js' : 'opencode-collector.js'), 'utf8');
    writeFileSync(join(home, 'probe.mjs'), source);
    const result = spawnSync(process.execPath, ['--input-type=module', '-'], {
      cwd: home, encoding: 'utf8', env: { ...process.env, HOME: home, AGENT_INSIGHT_HOME: home,
        MAJOR: String(major), AGENT_INSIGHT_OPENCODE_OTEL_ENABLE: 'false' },
      input: [
        "import plugin from './probe.mjs'; import fs from 'node:fs'; import assert from 'node:assert/strict';",
        "const start = process.env.MAJOR === '1' ? plugin : plugin.setup;",
        "assert.equal(typeof start, 'function');",
        "await plugin.insightCheck({ scope: 'a'.repeat(24), live: true });",
        "fs.writeFileSync('opencode-release.json', '{');",
        "const result = await start({location:{directory:process.cwd()}});",
        "if (process.env.MAJOR === '1') assert.deepEqual(result, {});",
      ].join('\n') });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /Collector only.*device version/);
    assert.doesNotMatch(source, /ras\.sock/);
  }
});

test('published !802 collectors upgrade only when their original content is intact', async t => {
  const revision = '77faad041f455dc2455a28b8af72f6ee02f39acb';
  if (spawnSync('git', ['cat-file', '-e', revision]).status !== 0) return t.skip('requires !802 history');
  const home = mkdtempSync(join(tmpdir(), 'opencode-legacy-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const source = 'extensions/observation/agent-runtimes/opencode';
  const common = 'packages/core/foundation/common/context/deployment-project.ts';
  for (const name of ['collector-v1', 'collector-v2', 'collector', 'export-settings', 'skill-evidence', 'deployment-project']) {
    const file = name === 'deployment-project' ? common : source + '/' + name + '.ts';
    mkdirSync(join(home, file, '..'), { recursive: true });
    writeFileSync(join(home, file), execFileSync('git', ['show', revision + ':' + file]));
  }
  const release = join(home, 'release');
  execFileSync(process.execPath, ['deploy/collectors/build-opencode.mjs', release]);
  const service = createPersonalInstallers(createFilesystemInstallDownloads(release), 'http://127.0.0.1:4311');
  const script = await service.installer({ projectId: 'default', principalId: 'fixture', requestId: 'test' },
    { variant: 'standard', platform: 'linux', frameworks: ['opencode'] }, token);
  for (const major of [1, 2]) {
    const config = join(home, 'v' + major);
    const file = join(config, 'plugins', 'opencode-collector.js');
    mkdirSync(join(config, 'plugins'), { recursive: true });
    execFileSync(join(process.cwd(), 'node_modules/esbuild/bin/esbuild'), [source + '/collector-v' + major + '.ts',
      '--bundle', '--platform=node', '--target=node20', '--format=esm', '--outfile=' + file], { cwd: home });
    const original = readFileSync(file);
    writeFileSync(join(home, 'opencode'), '#!/bin/sh\necho ' + major + '.0.0\n', { mode: 0o755 });
    const install = () => spawnSync('bash', [], { input: script.bytes, encoding: 'utf8', env: {
      HOME: home, PATH: home + ':' + process.env.PATH, OPENCODE_CONFIG_DIR: config, AGENT_INSIGHT_HOME: join(config, 'insight'),
    } });
    const modified = original + '\n// agent-insight.trace custom';
    writeFileSync(file, modified);
    assert.match(install().stderr, /Unmanaged OpenCode plugin/);
    assert.equal(readFileSync(file, 'utf8'), modified);
    writeFileSync(file, original);
    const result = install();
    assert.equal(result.status, 0, result.stderr);
    assert.notDeepEqual(readFileSync(file), original);
  }
});

test('the installation command carries the requested OpenCode major version into the collector script', async t => {
  const { origin } = await setup(t, true, false, Date.now, true);
  const path = origin + prefix + '/installers/standard?platform=linux&frameworks=opencode&opencode-major=1';
  const issued = await fetch(path, { method: 'POST', headers: { Authorization: 'Bearer ' + token, Origin: origin } });
  assert.equal(issued.status, 200);
  const { apiKey } = await issued.json();
  const artifact = await fetch(path, { headers: { Authorization: 'Bearer ' + apiKey } });
  assert.equal(artifact.status, 200);
  const script = await artifact.text();
  const step = JSON.parse(/const install = (\{.*?\});/s.exec(script)?.[1] ?? '{}') as {
    opencodeMajor?: string;
    steps?: { framework: string; artifact?: string }[];
  };
  assert.equal(step.opencodeMajor, '1');
  const collector = Buffer.from(step.steps?.find(item => item.framework === 'opencode')?.artifact ?? '', 'base64').toString('utf8');
  assert.match(collector, /"opencodeMajor":"1"/);

  // Exercise the real second request, with a conflicting version visible on the device.
  const auto = await fetch(origin + prefix + '/installers/auto?platform=linux&opencode-major=1',
    { headers: { Authorization: 'Bearer ' + apiKey } });
  assert.equal(auto.status, 200);
  const home = mkdtempSync(join(tmpdir(), 'insight-auto-install-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const binary = join(home, 'private-opencode');
  writeFileSync(binary, '#!/bin/sh\necho 2.0.32\n', { mode: 0o700 });
  const child = spawn('bash', [], { env: {
    HOME: home, PATH: process.env.PATH, AGENT_INSIGHT_HOME: home, OPENCODE_BIN: binary, AGENT_INSIGHT_INSTALL_FRAMEWORKS: 'opencode',
  }, timeout: 15000 });
  const closed = once(child, 'close');
  let error = '';
  child.stderr.on('data', chunk => { error += chunk; });
  child.stdin.end(await auto.text());
  assert.equal((await closed)[0], 0, error);
  assert.equal(JSON.parse(readFileSync(join(home, 'opencode-release.json'), 'utf8')).major, '1');

  const rejected = await fetch(origin + prefix + '/installers/standard?platform=linux&frameworks=opencode&opencode-major=3',
    { headers: { Authorization: 'Bearer ' + apiKey } });
  assert.equal(rejected.status, 400);
  assert.equal((await rejected.json()).code, 'INSTALLER_OPENCODE_MAJOR_INVALID');
});
