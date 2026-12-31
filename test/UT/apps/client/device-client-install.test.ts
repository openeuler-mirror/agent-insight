import { strict as assert } from 'node:assert';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { on, once } from 'node:events';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { createPersonalInstallers } from '../../../../packages/core/foundation/device-management/adapters/personal-installers';
import { createFilesystemInstallDownloads } from '../../../../packages/core/foundation/device-management/adapters/install-artifacts';
import { detectDevicePlatforms, resolveHarborJiuwenModel, resolveHarborOpenCodeModel, resolveMountedHarborOpenCode, resolveOpenCodeAgent } from '../../../../apps/client/src/capabilities/execution/device-platforms';
import { createHarborPreparation } from '../../../../apps/client/src/capabilities/execution/harbor-preparation';
import { detectHarborRuntime } from '../../../../apps/client/src/capabilities/execution/harbor-runtime';
import { deviceInstallOrigin } from '../../../../apps/client/src/install/device-client-files';

const build = resolve('deploy/collectors/build-device-client.mjs');
const sandboxPreload = resolve('test/support/coding-demo-sandbox-preload.cjs');
const enrollment = 'device-install.collectors.' + 'a'.repeat(43);
const freshEnrollment = 'device-install.collectors.' + 'd'.repeat(43);
const wrongAccount = 'device-install.collectors.' + 'e'.repeat(43);
const deviceCredential = 'device.' + 'b'.repeat(43);
const captureKey = 'capture-' + 'c'.repeat(56);
const durableInstallKey = 'aii1_fixture.' + 'g'.repeat(43);
const marker = '"__AGENT_INSIGHT_INSTALL_ORIGIN__"';

function command(executable: string, args: string[], options: Parameters<typeof spawn>[2], input?: string | Buffer) {
  const child = spawn(executable, args, { ...options, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout!.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
  child.stderr!.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
  child.stdin!.on('error', () => undefined);
  child.stdin!.end(input);
  return once(child, 'close').then(([code]) => ({ code, stdout, stderr }));
}

async function buildInto(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'agent-insight-device-install-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'release');
  const result = await command(process.execPath, [build, directory], {});
  assert.equal(result.code, 0, result.stderr);
  const manifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'));
  const script = await readFile(join(directory, 'device-client-install.sh'), 'utf8');
  assert.equal(script.split(marker).length, 2);
  assert.deepEqual(manifest.installers.filter((item: { variant?: string }) => item.variant === 'ras-client'), [
    { platform: 'linux', variant: 'ras-client', frameworks: [], path: 'device-client-install.sh' },
    { platform: 'macos', variant: 'ras-client', frameworks: [], path: 'device-client-install.sh' },
  ]);
  assert.deepEqual(manifest.assets.find((item: { key?: string }) => item.key === 'device-client'), { key: 'device-client', path: 'device-client.cjs' });
  assert.deepEqual(manifest.assets.find((item: { key?: string }) => item.key === 'jiuwen-enterprise-admin'),
    { key: 'jiuwen-enterprise-admin', path: 'jiuwen-enterprise-admin.tar.gz' });
  return { root, script, directory };
}

const unsupported = process.platform !== 'linux' && process.platform !== 'darwin';

test('reads the active OpenCode provider key from both credential export formats', { skip: unsupported }, async t => {
  for (const name of ['HARBOR_MODEL_API_KEY_NAME', 'INSIGHT_HARBOR_MODEL_CONFIG', 'DEVICE_OPENCODE_WORKING_DIRECTORY']) {
    const original = process.env[name];
    delete process.env[name];
    if (original !== undefined) t.after(() => { process.env[name] = original; });
  }
  const root = await mkdtemp(join(tmpdir(), 'agent-insight-opencode-model-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const binary = join(root, 'mock-opencode');
  await writeFile(binary, `#!${process.execPath}
    const fs = require('node:fs');
    const raw = process.argv.slice(2);
    const cold = fs.existsSync(__filename + '.cold-catalog');
    if (cold && raw[0] === 'models') {
      fs.writeFileSync(__filename + '.settled', '');
      process.exit();
    }
    const [command, action, integration] = raw.filter(arg => arg !== '--standalone');
    if (cold && command === 'api' && ['model.list', 'agent.list'].includes(action) &&
        (raw.includes('--standalone') || !fs.existsSync(__filename + '.settled'))) {
      console.log(JSON.stringify({ data: [] }));
      process.exit();
    }
    if (fs.existsSync(__filename + '.subcommand-flags') && command === 'api' && raw[0] !== 'api') process.exit(1);
    const agents = [
      { id: 'build', mode: 'primary', system: 'Build changes' },
      { id: 'plan', mode: 'primary', system: 'Plan changes' },
      { id: 'disabled', mode: 'primary', disabled: true }, { id: 'hidden', mode: 'primary', hidden: true },
      { id: 'subagent', mode: 'subagent' },
    ];
    const providers = ['current', 'legacy', 'unconfigured', 'missing-key', 'broken-export'];
    if (process.argv[2] === '--version') console.log('2.2.0');
    else if (command === 'api' && action === 'config.get') {
      const info = { commands: { review: { agent: 'hidden', template: 'Review' } } };
      if (fs.existsSync(__filename + '.empty-model-catalog')) info.providers = {
        configured: { package: '@opencode/ai/providers/test',
          settings: { baseURL: 'https://models.example.test/v1' },
          models: { 'test-model': {}, disabled: { enabled: false } } },
        deepseek: { package: '@opencode/ai/providers/deepseek',
          settings: { baseURL: 'https://deepseek.example.test/v1' }, models: { 'test-model': {} } },
      };
      console.log(JSON.stringify([{ type: 'document', info }]));
    } else if (command === 'api' && action === 'model.list') {
      const selected = fs.existsSync(__filename + '.empty-model-catalog') ? [] : providers;
      console.log(JSON.stringify({ data: selected.map(providerID => ({
        enabled: true, providerID, id: 'test-model', package: '@opencode/ai/providers/test',
      })) }));
    } else if (command === 'api' && action === 'agent.list') {
      if (fs.existsSync(__filename + '.agent-list-unavailable')) process.exit(1);
      if (fs.existsSync(__filename + '.no-agents')) {
        console.log(JSON.stringify({ data: [] }));
        process.exit();
      }
      console.log(JSON.stringify({ data: agents }));
    } else if (command === 'debug' && action === 'agents' && raw.includes('--standalone')) {
      if (!fs.existsSync(__filename + '.debug-agents')) process.exit(1);
      console.log(JSON.stringify(agents));
    } else if (command === 'api' && action === 'provider.list') {
      if (require('node:fs').existsSync(__filename + '.offline')) process.exit(1);
      const selected = fs.existsSync(__filename + '.empty-model-catalog') ? [] : providers;
      console.log(JSON.stringify({ data: selected.map(id => ({ id, integrationID: id })) }));
    } else if (command === 'auth' && action === 'export') {
      if (integration === 'broken-export') process.exit(1);
      const data = [
        { active: true, integrationID: 'unrelated', value: { type: 'key', key: 'unrelated-fixture-key' } },
        { active: false, integrationID: integration, value: { type: 'key', key: 'inactive-fixture-key' } },
        ...(integration === 'unconfigured' ? [] : [{
          active: true, integrationID: integration, value: {
            type: 'key', ...(integration !== 'missing-key' && { key: 'active-fixture-key' }),
          },
        }]),
      ];
      console.log(JSON.stringify(integration === 'legacy' ? { data } : data));
    } else process.exitCode = 1;
  `, { mode: 0o700 });
  // Each resolution is a separate device request. Earlier CLI probes must not consume its timeout.
  const requestSignal = () => AbortSignal.timeout(10_000);
  const platforms = await detectDevicePlatforms(binary, 'current/test-model');
  assert.deepEqual(platforms.find(row => row.id === 'opencode')?.evaluationAgents?.map(agent => agent.id), ['build', 'plan']);
  assert.deepEqual(JSON.parse(await resolveOpenCodeAgent(binary, 'plan', requestSignal())), { system: 'Plan changes', mode: 'primary' });
  await writeFile(binary + '.subcommand-flags', '');
  const currentCli = await detectDevicePlatforms(binary, undefined);
  assert.ok(currentCli.find(row => row.id === 'opencode')?.models?.includes('current/test-model'));
  assert.deepEqual(currentCli.find(row => row.id === 'opencode')?.evaluationAgents?.map(agent => agent.id), ['build', 'plan']);
  await writeFile(binary + '.cold-catalog', '');
  const settledCli = await detectDevicePlatforms(binary, undefined);
  const settledOpenCode = settledCli.find(row => row.id === 'opencode');
  assert.ok(settledOpenCode?.models?.includes('current/test-model'));
  assert.deepEqual(settledOpenCode?.evaluationAgents?.map(agent => agent.id), ['build', 'plan']);
  await rm(binary + '.cold-catalog');
  await assert.rejects(resolveOpenCodeAgent(binary, 'hidden', requestSignal()), /DEVICE_OPENCODE_AGENT_UNAVAILABLE/);
  const mounted = await resolveMountedHarborOpenCode(binary, 'build', 'current/test-model', requestSignal());
  assert.equal(mounted.adapter.definitions.hidden.mode, 'primary');
  assert.deepEqual(Object.keys(mounted.adapter.definitions).sort(), ['build', 'hidden', 'plan']);
  await assert.rejects(resolveMountedHarborOpenCode(binary, 'hidden', 'current/test-model', requestSignal()), /DEVICE_OPENCODE_AGENT_UNAVAILABLE/);
  await writeFile(binary + '.no-agents', '');
  const defaultOnly = (await detectDevicePlatforms(binary, undefined)).find(row => row.id === 'opencode');
  assert.ok(defaultOnly?.models?.includes('current/test-model'));
  assert.equal(defaultOnly?.evaluationAgents, undefined);
  assert.deepEqual(JSON.parse(await resolveOpenCodeAgent(binary, 'build', requestSignal())), { mode: 'primary' });
  await assert.rejects(resolveOpenCodeAgent(binary, 'plan', requestSignal()), /DEVICE_OPENCODE_AGENT_UNAVAILABLE/);
  const debugAgents = binary + '.debug-agents';
  await writeFile(debugAgents, '');
  const debugOnly = (await detectDevicePlatforms(binary, 'current/test-model')).find(row => row.id === 'opencode');
  assert.deepEqual(debugOnly?.evaluationAgents?.map(agent => agent.id), ['build', 'plan']);
  assert.deepEqual(debugOnly?.benchmarkAgents, ['build', 'plan'].map(id => ({ id, models: ['current/test-model'] })));
  assert.deepEqual(JSON.parse(await resolveOpenCodeAgent(binary, 'plan', requestSignal())), { system: 'Plan changes', mode: 'primary' });
  const emptyModelCatalog = binary + '.empty-model-catalog';
  await writeFile(emptyModelCatalog, '');
  const configuredFallback = (await detectDevicePlatforms(binary, undefined)).find(row => row.id === 'opencode');
  const fallbackModels = ['configured/test-model', 'deepseek/test-model'];
  assert.deepEqual(configuredFallback?.models, fallbackModels);
  assert.deepEqual(configuredFallback?.benchmarkAgents, ['build', 'plan'].map(id => ({ id, models: fallbackModels })));
  const configuredPlan = await resolveMountedHarborOpenCode(binary, 'plan', 'configured/test-model', requestSignal());
  assert.equal(configuredPlan.adapter.agent, 'plan');
  assert.equal(configuredPlan.connection.baseURL, 'https://models.example.test/v1');
  assert.equal(configuredPlan.connection.apiKey, undefined);
  const deepseekBuild = await resolveMountedHarborOpenCode(binary, 'build', 'deepseek/test-model', requestSignal());
  assert.equal(deepseekBuild.connection.apiKey, 'active-fixture-key');
  assert.equal(deepseekBuild.connection.baseURL, 'https://deepseek.example.test/v1');
  assert.equal((await resolveHarborOpenCodeModel(binary, 'deepseek/test-model', requestSignal()))?.apiKey, 'active-fixture-key');
  const unavailableModel = (await detectDevicePlatforms(binary, 'missing/test-model')).find(row => row.id === 'opencode');
  assert.deepEqual(unavailableModel?.benchmarkAgents, []);
  await rm(emptyModelCatalog);
  await rm(debugAgents);
  await writeFile(binary + '.agent-list-unavailable', '');
  const configuredDefault = (await detectDevicePlatforms(binary, 'current/test-model')).find(row => row.id === 'opencode');
  assert.deepEqual(configuredDefault?.models, ['current/test-model']);
  assert.equal(configuredDefault?.evaluationAgents, undefined);
  for (const provider of ['current', 'legacy']) {
    const model = provider + '/test-model';
    const settings = await resolveHarborOpenCodeModel(binary, model, requestSignal());
    assert.equal(settings?.apiKey, 'active-fixture-key');
    assert.equal(JSON.parse(settings!.config).model, model);
  }
  const keyless = await resolveHarborOpenCodeModel(binary, 'unconfigured/test-model', requestSignal());
  assert(keyless);
  assert.equal(keyless.apiKey, undefined);
  assert.equal(JSON.parse(keyless.config).model, 'unconfigured/test-model');
  for (const provider of ['broken-export', 'missing-key']) {
    await assert.rejects(resolveHarborOpenCodeModel(binary, provider + '/test-model', requestSignal()), /DEVICE_HARBOR_OPENCODE_MODEL_UNAVAILABLE/);
  }
  await writeFile(binary + '.offline', '');
  await assert.rejects(resolveHarborOpenCodeModel(binary, 'unconfigured/test-model', requestSignal()), /MODEL_UNAVAILABLE/);
});

test('reuses a compatible Harbor environment when the first candidate lacks ATIF', { skip: unsupported }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'harbor-atif-runtime-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const current = join(root, 'managed'), legacy = join(root, 'legacy'), bin = join(root, 'bin');
  const originalPath = process.env.PATH;
  t.after(() => { if (originalPath === undefined) delete process.env.PATH; else process.env.PATH = originalPath; });
  process.env.PATH = bin;
  for (const directory of [bin, join(current, 'bin'), join(legacy, 'bin')]) await mkdir(directory, { recursive: true });
  const executable = (path: string, body: string) => writeFile(path, '#!' + process.execPath + '\n' + body, { mode: 0o700 });
  await executable(join(bin, 'docker'), "console.log('27.0')");
  for (const directory of [current, legacy]) {
    await executable(join(directory, 'bin', 'harbor'), "console.log('0.27.0')");
    await executable(join(directory, 'bin', 'python'), directory === legacy ? "console.log('0.27.0')" :
      "if (process.argv.at(-1).includes('harbor_atif2otel')) process.exit(1); console.log('0.27.0')");
  }
  const prepare = await detectHarborRuntime(current, legacy);
  assert(prepare);
  const runtime = await prepare(AbortSignal.timeout(5000));
  assert.equal(runtime.binary, await realpath(join(legacy, 'bin', 'harbor')));
});

test('the release contains a single portable installer and a standalone device worker', { skip: unsupported }, async t => {
  assert.equal(deviceInstallOrigin('http://192.0.2.42:4311'), 'http://192.0.2.42:4311');
  assert.equal(deviceInstallOrigin('https://device.example'), 'https://device.example');
  for (const invalid of ['ftp://device.example', 'http://user@device.example', 'http://device.example/path']) {
    assert.equal(deviceInstallOrigin(invalid), undefined);
  }
  const { root, directory, script } = await buildInto(t);
  const bundled = await readFile(join(directory, 'device-client.cjs'), 'utf8');
  assert.match(bundled, /benchmark-mirrors\.json/);
  assert.match(bundled, /https:\/\/raw\.gitcode\.com\/\{owner\}\/\{repo\}\/raw\/\{commit\}\/\{path\}/);
  assert.match(bundled, /swebench-verified-x86-64-[ab]/);
  assert.match(bundled, /install-jiuwen-enterprise\.py/);
  const adminArchive = await command('tar', ['-tzf', join(directory, 'jiuwen-enterprise-admin.tar.gz')], {});
  assert.equal(adminArchive.code, 0, adminArchive.stderr);
  assert.deepEqual(adminArchive.stdout.trim().split('\n').sort(), [
    'enterprise-control.cjs', 'enterprise_rail/__init__.py', 'enterprise_rail/bridge.py',
    'enterprise_rail/client_config.py', 'enterprise_rail/rail.py', 'enterprise_rail/sandbox_search.py',
    'install-jiuwen-enterprise-rail.cjs', 'install-jiuwen-enterprise.py', 'ws-client.cjs',
  ]);
  const syntax = await command('bash', ['-n'], {}, script);
  assert.equal(syntax.code, 0, syntax.stderr);
  const worker = await command(process.execPath, [join(directory, 'device-client.cjs')], { cwd: root, env: { PATH: process.env.PATH } });
  assert.notEqual(worker.code, 0);
  assert.match(worker.stderr, /DEVICE_CLIENT_CONFIGURATION_MISSING/);
  assert.doesNotMatch(worker.stderr, /MODULE_NOT_FOUND/);
});

test('one curl body installs collectors only with a key and preserves device identity when enrollment is retried', { skip: unsupported }, async t => {
  const { root, script } = await buildInto(t);
  const home = join(root, 'home with spaces');
  const insight = join(home, '.agent-insight');
  const shims = join(root, 'bin');
  const collectorMarker = join(root, 'collector.txt');
  await mkdir(insight, { recursive: true });
  await mkdir(shims);
  await writeFile(join(insight, '.env'), 'KEEP_EXISTING=1\n');
  let identityAvailable = false;
  let installTokenCount = 0;
  let tokenServiceAvailable = true;
  let workerScript = '// fixture worker';
  let collectorScript: Buffer | undefined;
  const requests: Array<{ url: string; auth?: string; body: string }> = [];
  const platform = createServer(async (req, res) => {
    let body = '';
    for await (const piece of req) body += piece;
    const url = req.url!;
    requests.push({ url, auth: req.headers.authorization, body });
    if (url === '/v1/platform/reliability/install-tokens') {
      if (!tokenServiceAvailable || req.headers.authorization !== 'Bearer ' + durableInstallKey) {
        res.writeHead(503, { 'Content-Type': 'application/json' }).end('{}');
        return;
      }
      const installToken = 'device-install.collectors.' + (++installTokenCount).toString().padStart(43, '0');
      res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({ installToken }));
    } else if (url.endsWith('/register')) {
      const { installToken } = JSON.parse(body);
      if (installToken === wrongAccount) {
        res.writeHead(403, { 'Content-Type': 'application/json', 'X-Error-Code': 'DEVICE_ENROLLMENT_OWNER_MISMATCH' }).end('{}');
        return;
      }
      res.writeHead(installToken === enrollment ? 201 : 200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ clientId: 'device-fixture', deviceCredential, captureKey }));
    } else if (url.startsWith('/v1/platform/installers/')) {
      const base = join(insight, 'device-client');
      if (requests.some(item => item.url.endsWith('/register'))) {
        const [scope] = await readdir(base).catch(() => []);
        identityAvailable = !!scope && (await stat(join(base, scope, 'identity.json'))).mode % 0o1000 === 0o600;
      }
      if (collectorScript) return res.writeHead(200).end(collectorScript);
      res.writeHead(200).end(
        'printf "%s|%s|%s" "${AGENT_INSIGHT_DIFY_ENDPOINT:-}" "${AGENT_INSIGHT_MCTS_REPO_DIR:-}" "${DEVICE_OPENCODE_BINARY:-}" >> "$TEST_COLLECTOR_MARKER"\n' +
        'exit "${TEST_COLLECTOR_EXIT_STATUS:-0}"',
      );
    } else if (url === '/v1/platform/install-assets/device-client') {
      res.writeHead(200).end(workerScript);
    } else res.writeHead(404).end();
  }).listen(0, '127.0.0.1');
  t.after(() => { platform.closeAllConnections(); platform.close(); });
  await once(platform, 'listening');
  const origin = 'http://127.0.0.1:' + (platform.address() as AddressInfo).port;
  const serviceShim = `#!${process.execPath}
const fs=require('node:fs'),path=require('node:path');
const root=path.join(process.env.AGENT_INSIGHT_HOME,'device-client');
const launchctl=path.basename(process.argv[1])==='launchctl';
const action=process.argv[2];
const pending=process.env.TEST_COLLECTOR_MARKER+'.launchctl-state';
if (!launchctl && process.argv[3]==='show-environment' && process.env.TEST_SYSTEMD_UNAVAILABLE==='1') process.exit(1);
if (!launchctl && process.env.TEST_SYSTEMD_LOG) {
  fs.appendFileSync(process.env.TEST_SYSTEMD_LOG,JSON.stringify({
    args:process.argv.slice(2), runtime:process.env.XDG_RUNTIME_DIR, bus:process.env.DBUS_SESSION_BUS_ADDRESS,
  })+'\\n');
  process.exit(0);
}
if (launchctl) {
  fs.appendFileSync(process.env.TEST_COLLECTOR_MARKER+'.launchctl-log',action+'\\n');
  if (action==='print') {
    if (!fs.existsSync(pending)) process.exit(113);
    const callsUntilAbsent=JSON.parse(fs.readFileSync(pending,'utf8'));
    if (callsUntilAbsent===0) {
      fs.unlinkSync(pending);
      process.exit(113);
    }
    if (callsUntilAbsent!==null) fs.writeFileSync(pending, String(callsUntilAbsent-1));
    process.exit(0);
  }
  if (action==='bootout') {
    fs.writeFileSync(pending,'2');
    process.exit(0);
  }
  if (action==='bootstrap' && fs.existsSync(pending)) process.exit(5);
}
if (['restart','bootstrap'].includes(action) || process.argv[3]==='restart') {
  if (process.env.TEST_MANAGER_FAIL==='1') process.exit(1);
  if (launchctl) fs.writeFileSync(pending,'null');
  for(const name of fs.readdirSync(root)) {
    const settings=JSON.parse(fs.readFileSync(path.join(root,name,'service.json'),'utf8'));
    const ready = process.env.TEST_READY_MODE;
    if(settings.readyFile && settings.startId) fs.writeFileSync(settings.readyFile, JSON.stringify({
      clientId:ready==='wrong-device'?'another-device':'device-fixture',
      startId:ready==='stale'?'3e2e25f2-fda4-4972-bd34-69a1609d84f9':settings.startId,
      ...(ready==='ras-unavailable'?{rasOutboxAvailable:false}:{})
    }),{mode:0o600});
  }
}
process.exitCode=process.argv[2]==='print'?1:0;
`;
  for (const tool of ['systemctl', 'launchctl']) await writeFile(join(shims, tool), serviceShim, { mode: 0o700 });
  // Keep Node available even when the host installed it alongside OpenCode.
  await symlink(process.execPath, join(shims, 'node'));
  const opencodeShims = join(root, 'opencode-bin');
  await mkdir(opencodeShims);
  await writeFile(join(opencodeShims, 'opencode'), '#!/bin/sh\necho 2.0.32\n', { mode: 0o700 });
  const env = { HOME: home, AGENT_INSIGHT_HOME: insight, XDG_CONFIG_HOME: join(root, 'xdg'),
    PATH: shims + ':' + opencodeShims + ':' + process.env.PATH, TEST_COLLECTOR_MARKER: collectorMarker };
  const body = script.replace(marker, () => JSON.stringify(origin));
  const start = (args: string[], override: NodeJS.ProcessEnv = {}) => command('bash', ['-s', '--', ...args], {
    cwd: root, env: { ...env, ...override },
  }, body);
  const platformName = process.platform === 'darwin' ? 'macos' : 'linux';

  const missing = await start([]);
  assert.notEqual(missing.code, 0);
  assert.match(missing.stderr, /--token|--key/);
  assert.equal(requests.length, 0);
  const unknown = await start(['--key', captureKey, '--agents', 'opencode,unknown-framework']);
  assert.notEqual(unknown.code, 0);
  assert.match(unknown.stderr, /supported framework names/);
  assert.equal(requests.length, 0);
  const key = await start(['--key', captureKey, '--agents', 'opencode,dify,pi-agent,mcts-xgovernor',
    '--dify-endpoint', 'http://local.invalid', '--mcts-repo', '/test/repo']);
  assert.equal(key.code, 0, key.stderr);
  assert.deepEqual(requests.map(request => request.url), ['/v1/platform/installers/standard?platform=' + platformName + '&frameworks=opencode%2Cdify%2Cpi-agent%2Cmcts-xgovernor']);
  assert.equal(await readFile(collectorMarker, 'utf8'), 'http://local.invalid|/test/repo|');
  assert.equal(requests[0].auth, 'Bearer ' + captureKey);
  assert.equal(await readFile(join(insight, '.env'), 'utf8'), 'KEEP_EXISTING=1\n');

  const majorStart = requests.length;
  const major = await start(['--key', captureKey, '--agents', 'opencode', '--opencode-major', '1']);
  assert.equal(major.code, 0, major.stderr);
  assert.deepEqual(requests.slice(majorStart).map(request => request.url),
    ['/v1/platform/installers/standard?platform=' + platformName + '&frameworks=opencode&opencode-major=1']);
  const invalidMajor = await start(['--key', captureKey, '--agents', 'opencode', '--opencode-major', '3']);
  assert.notEqual(invalidMajor.code, 0);
  assert.match(invalidMajor.stderr, /Usage: bash -s --/);

  const proxyStart = requests.length;
  const proxy = await start(['--key', captureKey, '--agents', 'opencode', '--model-proxy', 'enable']);
  assert.equal(proxy.code, 0, proxy.stderr);
  assert.deepEqual(requests.slice(proxyStart).map(request => request.url),
    ['/v1/platform/installers/standard?platform=' + platformName + '&frameworks=opencode&model-proxy=enable']);
  const proxyWithoutOpenCode = requests.length;
  await start(['--key', captureKey, '--agents', 'claude', '--model-proxy', 'enable']);
  assert.doesNotMatch(requests[proxyWithoutOpenCode].url, /model-proxy/);
  const invalidProxy = await start(['--key', captureKey, '--agents', 'opencode', '--model-proxy', '1']);
  assert.notEqual(invalidProxy.code, 0);
  assert.match(invalidProxy.stderr, /Usage: bash -s --/);

  const args = ['--token', enrollment, '--work-dir', root, '--opencode-model', 'fixture/test'];
  const xiaooConfig = join(root, 'xiaoo config.toml');
  const benchmarkRuntime = join(root, 'existing Harbor');
  await mkdir(join(benchmarkRuntime, 'bin'), { recursive: true });
  for (const name of ['python', 'harbor']) {
    await writeFile(join(benchmarkRuntime, 'bin', name), '#!' + process.execPath + '\nconsole.log("0.27.0")\n', { mode: 0o700 });
  }
  const jiuwenEnterpriseConfig = join(root, 'enterprise config.json');
  const jiuwenWsUrl = 'ws://127.0.0.1:19900/ws';
  const first = await start(args, { XIAOO_CONFIG: xiaooConfig, AGENT_INSIGHT_BENCHMARK_RUNTIME: benchmarkRuntime, AGENT_INSIGHT_JIUWEN_ENTERPRISE_CONFIG: jiuwenEnterpriseConfig,
    AGENT_INSIGHT_JIUWEN_WS_URL: jiuwenWsUrl, AGENT_INSIGHT_JIUWEN_TRACE_ROUTING: '1' });
  assert.equal(first.code, 0, first.stderr);
  assert.match(first.stdout, /Checking Harbor and harbor-atif2otel.*\nReusing existing Harbor at .*\nHarbor ready/);
  assert.doesNotMatch(first.stdout, /uv tool install/);
  assert.equal(identityAvailable, true);
  const [register] = requests.filter(item => item.url.endsWith('/register'));
  assert.equal(register.auth, undefined);
  assert.equal(JSON.parse(register.body).installToken, enrollment);
  assert.equal(JSON.parse(register.body).installCollectors, true);
  assert.ok(JSON.parse(register.body).client.hostname);
  assert.ok(JSON.parse(register.body).client.agentVersion);
  const stateRoot = join(insight, 'device-client');
  const [scope] = await readdir(stateRoot);
  const identity = join(stateRoot, scope, 'identity.json');
  assert.equal((await stat(identity)).mode & 0o777, 0o600);
  const storedIdentity = await readFile(identity, 'utf8');
  assert(!storedIdentity.includes(enrollment));
  assert(storedIdentity.includes(deviceCredential));
  const service = join(stateRoot, scope, 'service.json');
  const settings = JSON.parse(await readFile(service, 'utf8'));
  assert.equal(settings.workingDirectory, await realpath(root));
  assert.equal(settings.opencodeBinary, join(opencodeShims, 'opencode'));
  assert.equal(settings.opencodeModel, 'fixture/test');
  assert.equal(settings.insightHome, insight);
  assert.equal(settings.xdgConfigHome, env.XDG_CONFIG_HOME);
  assert.equal(settings.xiaooConfig, xiaooConfig);
  assert.equal(settings.benchmarkRuntime, await realpath(benchmarkRuntime));
  assert.equal(settings.jiuwenEnterpriseConfig, jiuwenEnterpriseConfig);
  assert.equal(settings.jiuwenWsUrl, jiuwenWsUrl);
  assert.equal(settings.jiuwenTraceRouting, true);

  const launchctlLog = collectorMarker + '.launchctl-log';
  const beforeReinstall = platformName === 'macos' ? await readFile(launchctlLog, 'utf8') : '';
  const second = await start(args);
  assert.equal(second.code, 0, second.stderr);
  if (platformName === 'macos') {
    const reinstall = (await readFile(launchctlLog, 'utf8')).slice(beforeReinstall.length).trim().split('\n');
    assert.deepEqual(reinstall, ['print', 'bootout', 'print', 'print', 'print', 'enable', 'bootstrap']);
  }
  assert.equal(requests.filter(item => item.url.endsWith('/register')).length, 1);
  assert.equal(await readFile(identity, 'utf8'), storedIdentity);
  const restarted = JSON.parse(await readFile(service, 'utf8'));
  assert.notEqual(restarted.startId, settings.startId);
  assert.notEqual(restarted.readyFile, settings.readyFile);
  assert.equal(restarted.xiaooConfig, xiaooConfig);
  assert.equal(restarted.benchmarkRuntime, await realpath(benchmarkRuntime));
  assert.equal(restarted.jiuwenEnterpriseConfig, jiuwenEnterpriseConfig);
  assert.equal(restarted.jiuwenWsUrl, jiuwenWsUrl);
  assert.equal(restarted.jiuwenTraceRouting, true);
  // Only service.json knows the binary on the second installation.
  const cleanPath = [shims, ...process.env.PATH!.split(delimiter).filter(dir => dir && !existsSync(join(dir, 'opencode')))].join(delimiter);
  const withoutOpenCodeOnPath = await start(args, { PATH: cleanPath });
  assert.equal(withoutOpenCodeOnPath.code, 0, withoutOpenCodeOnPath.stderr);
  assert.equal(JSON.parse(await readFile(service, 'utf8')).opencodeBinary, join(opencodeShims, 'opencode'));
  const next = await start(['--token', freshEnrollment, '--select']);
  assert.equal(next.code, 0, next.stderr);
  const registrations = requests.filter(item => item.url.endsWith('/register'));
  assert.equal(registrations.length, 2);
  assert.equal(JSON.parse(registrations[1].body).existingClientId, 'device-fixture');
  assert.equal(registrations[1].auth, 'Bearer ' + deviceCredential);
  assert.ok(requests.some(item => item.url === '/v1/platform/installers/auto?platform=' + platformName));
  const enrolledWithFreshToken = await readFile(identity, 'utf8');
  assert.notEqual(storedIdentity, enrolledWithFreshToken);
  assert(!enrolledWithFreshToken.includes(freshEnrollment));
  const wrong = await start(['--token', wrongAccount]);
  assert.notEqual(wrong.code, 0);
  assert.match(wrong.stderr, /HTTP 403 DEVICE_ENROLLMENT_OWNER_MISMATCH/);
  assert.equal(await readFile(identity, 'utf8'), enrolledWithFreshToken);

  for (const badReady of ['stale', 'wrong-device']) {
    const failed = await start(['--token', freshEnrollment], { AGENT_INSIGHT_DEVICE_READY_TIMEOUT_MS: '250', TEST_READY_MODE: badReady });
    assert.equal(failed.code, platformName === 'linux' ? 0 : 1);
    assert.match(failed.stderr, /did not confirm its WebSocket connection/);
    assert.doesNotMatch(failed.stdout, /Device connected/);
  }
  const managerFailed = await start(['--token', freshEnrollment], { TEST_MANAGER_FAIL: '1' });
  assert.equal(managerFailed.code, platformName === 'linux' ? 0 : 1);
  assert.match(managerFailed.stdout, /Collectors configured/);
  assert.match(managerFailed.stderr, platformName === 'macos'
    ? /Could not start the device with launchd/
    : /Could not start the device with systemd --user/);
  assert.doesNotMatch(managerFailed.stdout, /Device connected/);
  assert.equal(requests.filter(item => item.url.endsWith('/register')).length, 3);
  assert.equal(requests.filter(item => item.url === '/v1/platform/install-assets/device-client').every(item => item.auth === 'Bearer ' + captureKey), true);

  const collectorFailed = await start(['--token', freshEnrollment], { TEST_COLLECTOR_EXIT_STATUS: '9' });
  assert.notEqual(collectorFailed.code, 0);
  assert.match(collectorFailed.stderr, /Collector installation failed/);
  assert.match(collectorFailed.stdout, /Device connected to Agent Insight: device-fixture/);
  assert.equal(await readFile(identity, 'utf8'), enrolledWithFreshToken);

  const rasUnavailable = await start(['--token', freshEnrollment], { TEST_READY_MODE: 'ras-unavailable' });
  assert.notEqual(rasUnavailable.code, 0);
  assert.match(rasUnavailable.stderr, /RAS event outbox could not be initialized/);
  assert.match(rasUnavailable.stdout, /Device connected to Agent Insight: device-fixture/);

  const beforeRejectedEnrollment = requests.length;
  const rejectedEnrollment = await start(['--key', captureKey, '--token', wrongAccount]);
  assert.notEqual(rejectedEnrollment.code, 0);
  assert.match(rejectedEnrollment.stderr, /DEVICE_ENROLLMENT_OWNER_MISMATCH/);
  assert.match(rejectedEnrollment.stdout, /Collectors configured/);
  assert.deepEqual(requests.slice(beforeRejectedEnrollment).map(request => request.url), [
    '/v1/projects/default/platform/reliability/clients/register',
    '/v1/platform/installers/standard?platform=' + platformName + '&frameworks=opencode',
  ]);
  assert.equal(requests.at(-1)?.auth, 'Bearer ' + captureKey);
  assert.equal(await readFile(identity, 'utf8'), enrolledWithFreshToken);

  const savedCommand = ['--install-key', durableInstallKey];
  const stable = await start(savedCommand);
  assert.equal(stable.code, 0, stable.stderr);
  const stableAgain = await start(savedCommand);
  assert.equal(stableAgain.code, 0, stableAgain.stderr);
  assert.equal(installTokenCount, 2);
  assert.match(stableAgain.stdout, /Device connected to Agent Insight: device-fixture/);
  const stableRegisters = requests.filter(request => request.url.endsWith('/register')).slice(-2);
  assert.notEqual(JSON.parse(stableRegisters[0].body).installToken, JSON.parse(stableRegisters[1].body).installToken);
  assert(stableRegisters.every(request => JSON.parse(request.body).existingClientId === 'device-fixture'));
  assert(!((await readFile(identity, 'utf8')).includes(durableInstallKey)));
  tokenServiceAvailable = false;
  // Run the published collector as well as the bootstrap. A previous manifest must not mask a missed probe.
  const release = join(root, 'collectors');
  const built = await command(process.execPath, ['deploy/collectors/build-opencode.mjs', release], {});
  assert.equal(built.code, 0, built.stderr);
  const distribution = createPersonalInstallers(createFilesystemInstallDownloads(release), origin);
  collectorScript = (await distribution.installer({ projectId: 'default', principalId: 'test', requestId: 'test' },
    { variant: 'standard', platform: platformName, frameworks: ['opencode'] }, captureKey)).bytes;
  const broken = join(root, 'broken');
  await mkdir(broken);
  await writeFile(join(broken, 'opencode'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  const invalid = { PATH: broken + delimiter + cleanPath, OPENCODE_BIN: join(root, 'gone'), DEVICE_OPENCODE_BINARY: join(root, 'missing') };
  for (const installArgs of [savedCommand, ['--key', captureKey], ['--token', freshEnrollment]]) {
    const result = await start(installArgs, invalid);
    assert.equal(result.code, installArgs === savedCommand ? 1 : 0, result.stderr);
    assert.match(result.stdout, /Collectors configured/);
    if (installArgs === savedCommand) assert.equal(requests.at(-1)?.auth, 'Bearer ' + durableInstallKey);
    assert.doesNotMatch(result.stderr, /Could not detect OpenCode/);
    assert.equal(JSON.parse(await readFile(join(insight, 'opencode-release.json'), 'utf8')).major, '2');
    assert.equal(JSON.parse(await readFile(service, 'utf8')).opencodeBinary, settings.opencodeBinary);
  }
  collectorScript = undefined;

  if (platformName === 'linux') {
    tokenServiceAvailable = true;
    workerScript = `
      const fs = require('node:fs');
      const path = require('node:path');
      const settings = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
      fs.writeFileSync(path.join(settings.stateDirectory, 'fixture-process-' + settings.startId), String(process.pid));
      fs.writeFileSync(settings.readyFile, JSON.stringify({clientId:'device-fixture', startId:settings.startId}), {mode:0o600});
      setInterval(() => {}, 1000);
    `;
    const fallbackRun = { TEST_SYSTEMD_UNAVAILABLE: '1', AGENT_INSIGHT_DEVICE_READY_TIMEOUT_MS: '2000' };
    async function backgroundPid() {
      const current = JSON.parse(await readFile(service, 'utf8'));
      const pid = Number(await readFile(join(stateRoot, scope, 'fixture-process-' + current.startId), 'utf8'));
      t.after(() => {
        try { process.kill(pid, 'SIGTERM'); } catch {}
      });
      return pid;
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const background = await start(savedCommand, fallbackRun);
      assert.equal(background.code, 0, background.stderr);
      assert.match(background.stdout, /systemd.*background process/);
      assert.match(background.stdout, /Device connected to Agent Insight: device-fixture/);
      await backgroundPid();
      const markers = (await readdir(join(stateRoot, scope))).filter(file => file.startsWith('fixture-process-'));
      const previous = await Promise.all(markers.map(async file => Number(await readFile(join(stateRoot, scope, file), 'utf8'))));
      const commands = await Promise.all(previous.map(pid =>
        readFile('/proc/' + pid + '/cmdline', 'utf8').catch(() => '')));
      assert.equal(commands.filter(command => command.includes('device-client.cjs')).length, 1);
    }
    const supervised = await start(savedCommand);
    assert.equal(supervised.code, 0, supervised.stderr);
    assert.match(supervised.stdout, /Device connected to Agent Insight: device-fixture/);
    const oldMarkers = (await readdir(join(stateRoot, scope))).filter(file => file.startsWith('fixture-process-'));
    for (const file of oldMarkers) {
      const pid = Number(await readFile(join(stateRoot, scope, file), 'utf8'));
      assert.doesNotMatch(await readFile('/proc/' + pid + '/cmdline', 'utf8').catch(() => ''), /device-client.cjs/);
    }
  }

  const systemdLog = join(root, 'systemd.log');
  const unit = 'agent-insight-device-' + scope + '.service';
  const fixture = `
    const fs = require('node:fs/promises');
    const lstat = fs.lstat;
    const uid = process.getuid();
    fs.lstat = async (path, ...options) => path === '/run/user/' + uid + '/systemd/private'
      ? { uid, isSocket: () => true }
      : lstat(path, ...options);
    const { startManagedDeviceService } = require(process.argv[1]);
    startManagedDeviceService('linux', process.argv[2], ['/usr/bin/node', '/tmp/worker.cjs', '/tmp/service.json'], '/tmp');
  `;
  const linux = await command(process.execPath, ['--import', 'tsx', '-e', fixture,
    resolve('apps/client/src/install/managed-device-service.ts'), scope], {
    env: { ...env, TEST_SYSTEMD_LOG: systemdLog },
  });
  assert.equal(linux.code, 0, linux.stderr);
  const runtime = '/run/user/' + process.getuid!();
  assert.deepEqual((await readFile(systemdLog, 'utf8')).trim().split('\n').map(line => JSON.parse(line)), [
    { args: ['--user', 'show-environment'], runtime },
    { args: ['--user', 'daemon-reload'], runtime },
    { args: ['--user', 'enable', join(env.XDG_CONFIG_HOME, 'systemd', 'user', unit)], runtime },
    { args: ['--user', 'restart', unit], runtime },
  ]);
});

for (const sandbox of ['available', 'unavailable'] as const) {
  test('the standalone worker outside the repository detects platforms and Harbor before confirming readiness with sandbox ' + sandbox,
    { skip: unsupported }, t => checkStandaloneReadiness(t, sandbox));
}

async function checkStandaloneReadiness(t: TestContext, sandbox: 'available' | 'unavailable') {
  const { root, directory } = await buildInto(t);
  const platform = createServer();
  const sockets = new WebSocketServer({ server: platform });
  t.after(() => {
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    platform.close();
  });
  platform.listen(0, '127.0.0.1');
  await once(platform, 'listening');

  const origin = 'http://127.0.0.1:' + (platform.address() as AddressInfo).port;
  const gateway = origin.replace('http:', 'ws:') + '/ws';
  const settings = join(root, 'service.json');
  const startId = randomUUID();
  const readyFile = join(root, 'ready-' + startId + '.json');
  const binaries = join(root, 'bin');
  const probeLog = join(root, 'preflight-probes.log');
  const jiuwenRuntimeUnavailable = join(root, 'jiuwen-runtime-unavailable');
  const insightHome = join(root, 'session-insight');
  const xdgConfigHome = join(root, 'session-config');
  const xiaooConfig = join(root, 'xiaoo config.toml');
  const jiuwenEnterpriseConfig = join(root, 'enterprise config.json');
  const agentSettings = { insightHome, xdgConfigHome, xiaooConfig, jiuwenEnterpriseConfig, jiuwenWsUrl: gateway };
  await mkdir(binaries);
  await mkdir(join(insightHome, 'xiaoo-trace-collector'), { recursive: true });
  const fixture = (code: string) => `#!${process.execPath}\n${code}\n`;
  if (sandbox === 'available') {
    for (const name of ['harbor', 'python']) {
      await writeFile(join(binaries, name), fixture("console.log('0.27.0')"), { mode: 0o700 });
    }
  }
  await Promise.all([
    writeFile(join(binaries, 'docker'), fixture("if (process.argv[2] === 'info') console.log('27.5.1');"), { mode: 0o700 }),
    writeFile(join(binaries, 'uv'), fixture("if (process.argv[2] === '--version') console.log('uv 0.9.0'); else process.exitCode = 1;"), { mode: 0o700 }),
    writeFile(join(binaries, 'opencode'), fixture(String.raw`
      const command = process.argv.slice(2).join(' ');
      require('node:fs').appendFileSync(${JSON.stringify(probeLog)}, 'opencode ' + command + '\n');
      if (command === '--version') { console.log('2.2.0'); process.exit(0); }
      if (command === 'api --standalone config.get') {
        console.log(JSON.stringify([{ type: 'document', info: {} }])); process.exit(0);
      }
      if (command === 'api --standalone agent.list') {
        console.log(JSON.stringify([{ id: 'build', mode: 'primary' }, { id: 'plan', mode: 'primary' },
          { id: 'hidden', mode: 'primary', hidden: true }]));
        process.exit(0);
      }
      if (command !== 'api --standalone model.list') process.exit(1);
      const provider = '@opencode/ai/providers/local';
      console.log(JSON.stringify({ data: [
        { enabled: true, providerID: 'local', id: 'opencode', package: provider, settings: { apiKey: 'fixture-key' } },
        { enabled: false, providerID: 'local', id: 'disabled', package: provider },
      ] }));
    `), { mode: 0o700 }),
    writeFile(join(insightHome, 'xiaoo-trace-collector', 'plugin.json'), '{}'),
    writeFile(xiaooConfig, '# xiaoo-trace-collector'),
    writeFile(join(binaries, 'xiaoo'), fixture(String.raw`
      require('node:fs').appendFileSync(${JSON.stringify(probeLog)}, 'xiaoo ' + process.argv.slice(3).join(' ') + '\n');
      const expected = ${JSON.stringify({
        AGENT_INSIGHT_HOME: insightHome, XDG_CONFIG_HOME: xdgConfigHome, XIAOO_CONFIG: xiaooConfig,
        AGENT_INSIGHT_JIUWEN_ENTERPRISE_CONFIG: jiuwenEnterpriseConfig, AGENT_INSIGHT_JIUWEN_WS_URL: gateway,
      })};
      if (!Object.entries(expected).every(([name, value]) => process.env[name] === value)) process.exit(2);
      if (process.argv.slice(2).join(' ') === '--cli run --help') console.log('--format --agent --prompt');
      else if (process.argv.slice(2).join(' ') === '--cli --version') console.log('0.1.0');
    `), { mode: 0o700 }),
    writeFile(join(binaries, 'python3.11'), fixture(String.raw`
      if (process.argv[2] === '-I') console.log('1');
      else if (process.argv[3] === 'xiaoo-model' && require('node:fs').statSync(process.argv[2]).isFile()) {
        require('node:fs').appendFileSync(${JSON.stringify(probeLog)}, 'xiaoo-model\n');
        console.log('{"model":"local/xiaoo"}');
      }
      else if (process.argv[3] === 'check-agent' && process.argv[4] === 'jiuwenswarm' &&
               !require('node:fs').existsSync(${JSON.stringify(jiuwenRuntimeUnavailable)})) console.log('{"ready":true}');
      else process.exitCode = 1;
    `), { mode: 0o700 }),
  ]);
  await writeFile(settings, JSON.stringify({ version: 1, agentVersion: 'fixture', workingDirectory: root, stateDirectory: root,
    path: binaries, startId, readyFile, ...agentSettings }), { mode: 0o600 });
  await writeFile(join(root, 'identity.json'), JSON.stringify({ version: 1, origin, clientId: 'device-bundle',
    deviceCredential, captureKey, enrollmentFingerprint: 'a'.repeat(64) }), { mode: 0o600 });

  const modelRequests: string[] = [];
  sockets.on('connection', (socket, request) => {
    const url = new URL(request.url!, origin);
    if (url.pathname !== '/ws') return;
    socket.once('message', raw => {
      assert.deepEqual(JSON.parse(raw.toString()), { type: 'req', id: 'catalog', method: 'models.list', params: {} });
      const agent = url.searchParams.get('bot_id') ?? 'personal';
      if (agent === 'selected-bot') {
        const cookies = request.headers.cookie?.split('; ');
        assert.ok(cookies?.includes('cluster_id=worker') && cookies.includes('jiuwenclaw_id=worker'));
      }
      modelRequests.push(agent);
      const names = agent === 'personal' ? [' local-jiuwen ', 'ambiguous', ' ambiguous '] : ['enterprise-model'];
      const models = names.map(model_name => ({ model_name, model_provider: 'OpenAI',
        api_base: 'https://models.example/v1', api_key: 'fixture-model-key' }));
      socket.send(JSON.stringify({ id: 'catalog', ok: true, payload: { models } }));
    });
  });
  const worker = spawn(process.execPath, ['--require', sandboxPreload, join(directory, 'device-client.cjs'), settings], {
    cwd: root, env: { HOME: root, PATH: process.env.PATH, TEST_CODING_DEMO_SANDBOX: sandbox }, stdio: 'ignore',
  });
  const finished = once(worker, 'close');
  t.after(async () => { worker.kill('SIGTERM'); await finished; });
  const signal = AbortSignal.timeout(8_000);
  await once(sockets, 'connection', { signal });
  const [socket, request] = await once(sockets, 'connection', { signal });
  assert.equal(request.url, '/v1/projects/default/clients/device-bundle/commands');
  assert.equal(request.headers.authorization, 'Bearer ' + deviceCredential);
  const frames = on(socket, 'message', { signal });
  const next = async () => JSON.parse((await frames.next()).value![0].toString());
  let ready = false;
  let negotiated = false;
  let inventory;
  while (!ready || !inventory) {
    const frame = await next();
    if (frame.type === 'READY') {
      assert.equal(negotiated, true, 'fall back to the legacy READY after the old server rejects the new operation');
      assert.deepEqual(frame.capabilities, [
        ...(sandbox === 'available' ? [{ type: 'coding-demo.run', version: '1' }] : []),
        ...(sandbox === 'available' ? [
          { type: 'evaluation.execute', version: '5', inventory: { multiTurn: true, skillSnapshot: true, xiaooSkillSnapshot: true, jiuwenSkillSnapshot: true, parallelSkillCases: true } },
          { type: 'benchmark.execute', version: '1', inventory: { harborJob: true, harborPreparation: true, harborAgentSkill: true, harborSkillGroups: true } },
        ] : []),
      ]);
      ready = true;
    } else if (frame.operation === 'device.commands.ready') {
      assert.deepEqual(frame.payload, {});
      negotiated = true;
      socket.send(JSON.stringify({ type: 'RECEIPT', requestId: frame.requestId,
        error: { status: 400, code: 'DEVICE_OPERATION_UNSUPPORTED' } }));
    } else if (frame.operation === 'device.heartbeat') {
      await assert.rejects(readFile(readyFile), { code: 'ENOENT' });
      socket.send(JSON.stringify({ type: 'RECEIPT', requestId: frame.requestId,
        data: { nextHeartbeatSeconds: 30, refreshCapabilities: false, pendingConfigs: [] } }));
    } else {
      assert.equal(frame.operation, 'device.capabilities');
      inventory = frame;
    }
  }
  assert.deepEqual(inventory.payload.platforms, [{ id: 'opencode', models: ['local/opencode'],
    benchmarkAgents: ['build', 'plan'].map(id => ({ id, models: ['local/opencode'] })),
    evaluationAgents: [{ id: 'build', label: 'build', models: [] }, { id: 'plan', label: 'plan', models: [] }] },
    { id: 'xiaoo', version: '0.1.0', models: ['local/xiaoo'],
      evaluationAgents: [{ id: 'xiaoo', label: 'xiaoo', models: ['local/xiaoo'] }] },
    { id: 'openjiuwen', models: ['local-jiuwen'], benchmarkAgents: [{ id: 'jiuwenswarm', models: ['local-jiuwen'] }],
      evaluationAgents: [{ id: 'jiuwenswarm', label: 'jiuwenswarm', models: ['local-jiuwen'] }] }]);
  socket.send(JSON.stringify({ type: 'RECEIPT', requestId: inventory.requestId, data: { acceptedRevision: inventory.payload.revision } }));
  while (await stat(readyFile).then(() => false, () => true)) await delay(20, undefined, { signal });
  await frames.return?.();
  const [assets] = await readdir(join(root, 'harbor-assets'));
  assert.equal((await stat(join(root, 'harbor-assets', assets, 'job.py'))).isFile(), true);
  const harbor = join(root, 'harbor-assets', assets);
  for (const path of ['native_trial.py', 'insight_native.py', 'device_operations.py', 'opencode_v2.py', 'benchmark_skill.py',
    'jiuwen_extension/extension.py', 'jiuwen_extension/extension.yaml',
    'install-jiuwen-enterprise.py', 'install-jiuwen-enterprise-rail.cjs',
    'xiaoo-trace-collector/hooks.json', 'xiaoo-trace-collector/hooker_main.py', 'xiaoo-trace-collector/otel_trace.py',
    'xiaoo-trace-collector/otel_spans.py', 'xiaoo-trace-collector/otlp_http.py', 'xiaoo-trace-collector/session_ids.py']) {
    assert.ok((await readFile(join(harbor, path))).length > 0, path);
  }
  const trialCheck = await command('python3', ['-B', '-c', String.raw`
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from benchmark import stage_dataset_trial, validate_dataset_trial
import harness_cache
from job_trace import stage_trace
from job import check_agent

def attr(key, text):
    return {"key": key, "value": {"stringValue": text}}

with TemporaryDirectory() as work:
    base = Path(work)
    venv = base / "installation" / "venv"
    binaries = venv / "bin"
    binaries.mkdir(parents=True)
    (venv / "pyvenv.cfg").touch()
    python = binaries / "python"
    python.symlink_to(sys.executable)
    executable = binaries / "jiuwenswarm-process"
    executable.touch(mode=0o700)
    proc = base / "proc" / "123"
    proc.mkdir(parents=True)
    (proc / "exe").symlink_to(sys.executable)
    (proc / "cwd").symlink_to(base)
    (proc / "cmdline").write_bytes(os.fsencode(python) + b"\0" + os.fsencode(binaries / "jiuwenswarm-gateway") + b"\0")
    (proc / "environ").write_bytes(b"JIUWENSWARM_DATA_DIR=service-data\0")
    data = base / "service-data"
    (data / "agent/workspace").mkdir(parents=True)
    (data / "agent/workspace/AGENT.md").write_text("service profile")

    def run(args, **kwargs):
        if args[0] == "systemctl":
            return SimpleNamespace(stdout="123\n")
        if args[0] == "ss":
            assert args[-1] == "sport = :19100"
            return SimpleNamespace(stdout='LISTEN 0 10 127.0.0.1:19100 0.0.0.0:* users:(("gateway",pid=123,fd=7))')
        assert args == [str(python), "-I", "-B", "-c", harness_cache.JIUWEN_PROBE]
        return SimpleNamespace(stdout=json.dumps(["0.2.8", str(venv), "3.11"]))

    with patch.object(harness_cache, "Path", side_effect=lambda value: base / "proc" if value == "/proc" else Path(value)), \
         patch("platform.system", return_value="Linux"), patch("subprocess.run", side_effect=run), \
         patch.dict(os.environ, {"PATH": "", "AGENT_INSIGHT_JIUWEN_WS_URL": "ws://127.0.0.1:19100/ws"}, clear=True):
        assert check_agent("jiuwenswarm", "fixture") == {"ready": True}
        installation = harness_cache.jiuwen_installation()
        assert installation.prefix == venv and installation.probe_command[0] == str(python)
        profile = base / "profile"
        harness_cache.stage_jiuwen_profile(profile, installation)
        assert (profile / "agent/workspace/AGENT.md").read_text() == "service profile"

with TemporaryDirectory() as work:
    trial = Path(work)
    agent = trial / "agent"
    agent.mkdir()
    for reason, code in [
        ("Command failed (exit 1): fixture-private\nstderr: JIUWEN_PROCESS_FAILURE TOOL_EXECUTION_FAILED", "JIUWEN_PROCESS_FAILED"),
        ("Command failed (exit 1): fixture-private\nstderr: xiaoO Hook pre_tool 需要可运行的 node", "AGENT_HOOK_UNAVAILABLE"),
        ("JIUWEN_PROCESS_FAILURE GATEWAY_COMPLETION_TIMEOUT", "GATEWAY_COMPLETION_TIMEOUT"),
        ("JIUWEN_PROCESS_FAILURE GATEWAY_COMPLETION_MISSING", "GATEWAY_COMPLETION_MISSING"),
        ("Enterprise session has no available node", "ENTERPRISE_NODE_UNAVAILABLE"),
    ]:
        (trial / "result.json").write_text(json.dumps({"exception_info": {"exception_type": "RuntimeError", "exception_message": reason}}))
        stage_dataset_trial({"runId": "run"}, trial, trial / "ready")
        packet = json.loads((trial / "ready/run.json").read_text())
        assert packet["errorCode"] == code and "fixture-private" not in packet["error"]

    # The standalone adapter's sandbox and journal can run without installing the agent SDK.
    with patch.dict("sys.modules", {"harbor.agents.base": SimpleNamespace(BaseAgent=object),
                                    "harbor.agents.capabilities": SimpleNamespace(AgentCapabilities=SimpleNamespace),
                                    "harbor.agents.options": SimpleNamespace(AgentOptions=object),
                                    "pydantic": SimpleNamespace(Field=lambda *, default_factory: default_factory())}):
        from jiuwen_enterprise_agent import Journal, sandbox_tool
    async def run_tools():
        env = SimpleNamespace(exec=AsyncMock(side_effect=[
            RuntimeError("Command timed out after 45 seconds"),
            SimpleNamespace(stdout="ok", stderr="", return_code=0),
            RuntimeError("Sandbox disconnected"),
        ]))
        journal = Journal(trial / "journal.sqlite")
        op = {"call": "first", "tool": "bash", "args": {"command": "pytest tests", "timeout": 2500}}
        async def execute(request):
            return await sandbox_tool(env, request)
        reply = await journal.run(op, execute)
        assert reply["success"] is False and "45 seconds" in reply["error"]
        assert await journal.run(op, execute) == reply
        env.exec.assert_awaited_once_with("pytest tests", cwd=None, timeout_sec=45)
        assert (await journal.run({**op, "call": "second"}, execute))["success"]
        try:
            await journal.run({**op, "call": "third"}, execute)
        except RuntimeError as exc:
            assert str(exc) == "Sandbox disconnected"
        else:
            raise AssertionError("Unexpected sandbox errors must propagate")
        journal.db.close()
    asyncio.run(run_tools())

    from enterprise_rail.bridge import PREFLIGHT_CALL, Relay
    with patch.dict("sys.modules", {
        "openjiuwen.core.foundation.llm": SimpleNamespace(ToolMessage=object),
        "openjiuwen.core.foundation.tool.base": SimpleNamespace(Tool=object),
        "openjiuwen.core.foundation.tool.schema": SimpleNamespace(ToolOutput=object),
        "openjiuwen.core.runner": SimpleNamespace(Runner=object),
        "openjiuwen.harness.prompts": SimpleNamespace(PromptSection=object),
        "openjiuwen.harness.rails.base": SimpleNamespace(DeepAgentRail=object),
    }):
        from enterprise_rail.rail import InsightHarborWorkspaceRail

    async def check_directory_prompt():
        state, client_key, rail_key = trial / "relay", "c" * 32, "r" * 32
        relay = Relay(state, client_key, rail_key)
        rail = InsightHarborWorkspaceRail()
        with patch("enterprise_rail.rail.settings", return_value={"url": "fixture", "state": str(state), "railToken": rail_key}):
            rail.init(None)
        host_section = SimpleNamespace(name="directory_boundaries", content={"en": "/host/chat-23/work"}, priority=87)
        sections = {host_section.name: host_section, "identity": object()}
        identity = sections["identity"]
        builder = SimpleNamespace(get_section=sections.get, remove_section=sections.pop,
                                  add_section=lambda section: sections.update({section.name: section}))
        ctx = SimpleNamespace(agent=SimpleNamespace(system_prompt_builder=builder), extra={},
                              inputs=SimpleNamespace(tools=[SimpleNamespace(name="bash"), SimpleNamespace(name="host_tool")]),
                              request_force_finish=lambda _: (_ for _ in ()).throw(AssertionError("unexpected failure")))

        async def finish_probe(binding):
            _, polled = await asyncio.to_thread(relay.dispatch, "poll", client_key, binding)
            assert polled["operation"]["call"] == PREFLIGHT_CALL
            status, _ = relay.dispatch("complete", client_key, {**binding, "call": PREFLIGHT_CALL,
                                                               "result": {"success": True}})
            assert status == 200

        with patch("enterprise_rail.rail.post", side_effect=lambda _, token, action, body, timeout: relay.dispatch(action, token, body)[1]):
            for count, cwd in enumerate(("/testbed", "/workspace/with spaces")):
                session = f"session-{count}"
                ctx.session = SimpleNamespace(get_session_id=lambda: session)
                status, receipt = relay.dispatch("bind", client_key, {"session": session, "trial": session,
                                                 "probe": "/tmp/insight-harbor-" + "0" * 32, "cwd": cwd})
                assert status == 200
                binding = {"session": session, "lease": receipt["lease"]}
                pending = asyncio.create_task(finish_probe(binding))
                await rail.before_model_call(ctx)
                await pending
                prompt = sections[host_section.name]
                assert all(cwd in text and "chat-23" not in text for text in prompt.content.values())
                assert prompt.priority == host_section.priority and sections["identity"] is identity
                assert [tool.name for tool in ctx.inputs.tools] == ["bash"]
                if count:
                    await rail.on_model_exception(ctx)
                else:
                    await rail.after_model_call(ctx)
                assert sections[host_section.name] is host_section
            ctx.session = SimpleNamespace(get_session_id=lambda: "ordinary-session")
            await rail.before_model_call(ctx)
            assert sections[host_section.name] is host_section
    asyncio.run(check_directory_prompt())

    case = {"runId": "run", "taskId": "fixture", "agent": "demo", "model": "model"}
    times = ["2026-12-09T23:53:%02d+08:00" % i for i in range(6)]
    problem = {"exception_type": "RuntimeError", "exception_message": "Command timed out after 45 seconds",
               "policy": {"should_grade": True, "has_valid_reward": True}, "occurred_at": times[2]}
    result = {"id": "trial", "task_name": "fixture", "finished_at": times[5],
              "config": {"agent": {"name": "demo", "model_name": "model"}}, "exception_info": problem,
              "agent_execution": {"started_at": times[0], "finished_at": times[1]},
              "verifier": {"started_at": times[3], "finished_at": times[4]}, "verifier_result": {"rewards": {"reward": 0}}}
    (trial / "verifier").mkdir()
    reward_file = trial / "verifier/reward.txt"
    reward_file.write_text("0")
    def stage_result():
        (trial / "result.json").write_text(json.dumps(result))
        stage_dataset_trial(case, trial, trial / "ready")
        return trial / "ready/run.json"
    with TemporaryDirectory() as workspace:
        outcome = validate_dataset_trial(stage_result(), case, Path(workspace))
        assert outcome["agentIssue"] == "tool_timeout" and outcome["rewards"] == {"reward": 0}
    reward_file.write_text("1")
    with TemporaryDirectory() as workspace:
        try:
            validate_dataset_trial(stage_result(), case, Path(workspace))
        except ValueError:
            pass
        else:
            raise AssertionError("Mismatched scoring evidence must not produce a grade")
    for change in [{"occurred_at": times[4]}, {"policy": {"should_grade": True, "has_valid_reward": False}}]:
        result["exception_info"] = {**problem, **change}
        assert "errorCode" in json.loads(stage_result().read_text())

    root = {"traceId": "a" * 32, "spanId": "b" * 16, "attributes": [
        attr("http.request.header.cookie", "fixture-private"), attr("session.id", "fixture-session"),
        attr("gen_ai.span.kind", "tool"), attr("tool.output", '{"private":"fixture-private"')]}
    child = {"traceId": "a" * 32, "spanId": "c" * 16, "parentSpanId": root["spanId"]}
    resource = {"resource": {"attributes": [attr("service.name", "unrelated")]}, "scopeSpans": [{"spans": [root, child]}]}
    payload = {"resourceSpans": [resource]}
    def stage(name, filename):
        (agent / filename).write_text(json.dumps(payload))
        stage_trace({"agent": name, "runId": name}, trial, trial / "traces")
    stage("xiaoo", "xiaoo-trace.otlp.json")
    text = (trial / "traces/xiaoo.json").read_text()
    assert "fixture-private" not in text and "fixture-session" not in text and "harbor:xiaoo" in text
    first, second = json.loads(text)["resourceSpans"][0]["scopeSpans"][0]["spans"]
    assert first["spanId"] == second["parentSpanId"] != root["spanId"]
    stage("jiuwenswarm", "jiuwen-trace.otlp.json")
    assert (trial / "traces/jiuwenswarm.status").read_text() == "conversion_failed"
    resource["resource"]["attributes"] = [attr("service.name", "jiuwenswarm")]
    root["attributes"] = [attr("http.request.header.cookie", "fixture-private")]
    stage("jiuwenswarm", "jiuwen-trace.otlp.json")
    assert "fixture-private" not in (trial / "traces/jiuwenswarm.json").read_text()
    resource["scopeSpans"][0]["spans"] = [child]
    payload["resourceSpans"].insert(0, {"resource": {"attributes": [attr("service.name", "jiuwenswarm-gateway")]},
                                       "scopeSpans": [{"spans": [root]}]})
    stage("jiuwenswarm", "jiuwen-trace.otlp.json")
    saved = json.loads((trial / "traces/jiuwenswarm.json").read_text())["resourceSpans"]
    assert len(saved) == 2
    worker = {"resource": {"attributes": [attr("service.name", "other-worker")]}, "scopeSpans": [{"spans": [
        {**child, "spanId": "d" * 16, "parentSpanId": child["spanId"]},
        {**child, "spanId": "e" * 16, "parentSpanId": "f" * 16},
    ]}]}
    payload["resourceSpans"].append(worker)
    stage("jiuwenswarm", "jiuwen-trace.otlp.json")
    saved = json.loads((trial / "traces/jiuwenswarm.json").read_text())["resourceSpans"]
    assert len(saved) == 3 and saved[2]["scopeSpans"][0]["spans"] == [worker["scopeSpans"][0]["spans"][0]]
    assert saved[0]["scopeSpans"][0]["spans"][0]["spanId"] == saved[1]["scopeSpans"][0]["spans"][0]["parentSpanId"]

`], { cwd: harbor });
  assert.equal(trialCheck.code, 0, trialCheck.stderr);
  const hooks = JSON.parse(await readFile(join(harbor, 'xiaoo-trace-collector/hooks.json'), 'utf8'));
  assert.ok(Array.isArray(hooks) && hooks.length > 0);
  await assert.rejects(stat(join(root, 'benchmark-runtime')), { code: 'ENOENT' });
  const marker = JSON.parse(await readFile(readyFile, 'utf8'));
  assert.deepEqual(marker, { clientId: 'device-bundle', startId, ras: { pid: marker.ras.pid, expires: marker.ras.expires } });
  assert.ok(marker.ras.pid > 0 && marker.ras.expires > Date.now());
  assert.equal((await stat(readyFile)).mode & 0o777, 0o600);
  worker.kill('SIGTERM');
  await finished;
  for (const name of ['PATH', 'AGENT_INSIGHT_HOME', 'XDG_CONFIG_HOME', 'XIAOO_CONFIG',
    'AGENT_INSIGHT_JIUWEN_WS_URL', 'AGENT_INSIGHT_JIUWEN_ENTERPRISE_CONFIG',
    'HARBOR_MODEL_API_KEY_NAME', 'INSIGHT_HARBOR_MODEL_CONFIG', 'INSIGHT_HARBOR_ENTERPRISE_AGENT']) {
    const previous = process.env[name];
    delete process.env[name];
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
  process.env.AGENT_INSIGHT_HOME = insightHome;
  process.env.AGENT_INSIGHT_JIUWEN_WS_URL = gateway;
  const connection = await resolveHarborJiuwenModel('local-jiuwen', signal);
  assert.equal(connection?.apiKey, 'fixture-model-key');
  assert.equal(connection?.baseURL, 'https://models.example/v1');
  assert.deepEqual(JSON.parse(connection!.config), {
    agent: 'jiuwenswarm', model: 'local-jiuwen', apiFormat: 'openai_chat_completions',
  });
  await assert.rejects(resolveHarborJiuwenModel('missing', signal), /DEVICE_HARBOR_JIUWEN_MODEL_UNAVAILABLE/);
  process.env.HARBOR_MODEL_API_KEY_NAME = 'FIXTURE_MODEL_KEY';
  assert.equal(await resolveHarborJiuwenModel('local-jiuwen', signal, { verifyCatalog: true }), undefined);
  await assert.rejects(resolveHarborJiuwenModel('ambiguous', signal, { verifyCatalog: true }), /DEVICE_HARBOR_AGENT_OR_MODEL_UNAVAILABLE/);
  delete process.env.HARBOR_MODEL_API_KEY_NAME;
  process.env.PATH = binaries;
  await writeFile(jiuwenRuntimeUnavailable, '');
  const platformsWithoutJiuwenRuntime = await detectDevicePlatforms(undefined, undefined, join(harbor, 'job.py'));
  assert.deepEqual(platformsWithoutJiuwenRuntime.find(platform => platform.id === 'openjiuwen'),
    { id: 'openjiuwen', models: ['local-jiuwen'], benchmarkAgents: [],
      evaluationAgents: [{ id: 'jiuwenswarm', label: 'jiuwenswarm', models: ['local-jiuwen'] }] });
  await rm(jiuwenRuntimeUnavailable);

  const enterprise = { user_id: 'user', jiuwenclaw_id: 'worker', group_id: 'group', bot_id: 'selected-bot' };
  const { jiuwenclaw_id, ...identity } = enterprise;
  const cluster = { ...identity, cluster_id: jiuwenclaw_id, cluster_name: 'Current' };
  let contexts: object[] = [enterprise];
  const enterpriseAgent = 'jiuwen-ee-' + createHash('sha256').update(JSON.stringify([origin, enterprise.user_id,
    enterprise.jiuwenclaw_id, enterprise.group_id, enterprise.bot_id])).digest('hex').slice(0, 32);
  platform.on('request', (request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.url === '/idp/v1/auth/token') response.end(JSON.stringify({ access_token: 'fixture-access', refresh_token: 'fixture-refresh' }));
    else if (request.url === '/api/v1/user-console/agent-contexts') {
      response.end(JSON.stringify({ data: { contexts } }));
    } else response.writeHead(404).end();
  });
  await writeFile(jiuwenEnterpriseConfig, JSON.stringify({ baseUrl: origin, username: 'fixture', password: 'fixture' }), { mode: 0o600 });
  const { createEnterpriseWs } = await import(join(harbor, 'enterprise-control.cjs'));
  const discovery = createEnterpriseWs({ configFile: jiuwenEnterpriseConfig });
  assert.equal((await discovery.refresh()).agentCatalog[0].id, enterpriseAgent);
  contexts = [cluster];
  assert.equal((await discovery.refresh()).agentCatalog[0].id, enterpriseAgent);
  contexts = [{ ...cluster, cluster_id: ' ' }];
  await assert.rejects(discovery.refresh(), { code: 'JIUWEN_RESPONSE_INVALID' });
  contexts = [{ ...cluster, jiuwenclaw_id: 'different' }];
  await assert.rejects(discovery.refresh(), { code: 'JIUWEN_RESPONSE_INVALID' });
  contexts = [{ ...enterprise, bot_id: 'unselected-bot' }, cluster];
  const mixed = await discovery.refresh();
  assert.equal(mixed.agentCatalog.length, 2);
  assert.ok(mixed.agentCatalog.some((row: { id: string }) => row.id === enterpriseAgent));
  process.env.AGENT_INSIGHT_JIUWEN_ENTERPRISE_CONFIG = jiuwenEnterpriseConfig;
  process.env.XDG_CONFIG_HOME = xdgConfigHome;
  process.env.XIAOO_CONFIG = xiaooConfig;
  process.env.INSIGHT_HARBOR_ENTERPRISE_AGENT = enterpriseAgent;
  process.env.PATH = binaries;
  const runtimeProbe = join(binaries, 'preflight-runtime');
  await writeFile(runtimeProbe, fixture(String.raw`
    const args = process.argv.slice(2);
    if (args[2] === 'jiuwenswarm' && require('node:fs').existsSync(${JSON.stringify(jiuwenRuntimeUnavailable)})) process.exit(1);
    const name = args[0].endsWith('install-jiuwen-enterprise.py') ? 'prepare-enterprise ' + args.at(-1)
      : args[0] === 'agent' ? 'schema ' + args[2] : 'check ' + args[2];
    require('node:fs').appendFileSync(${JSON.stringify(probeLog)}, name + '\n');
    console.log('{}');
  `), { mode: 0o700 });
  let runtimePreparations = 0;
  const check = createHarborPreparation({ script: join(harbor, 'job.py'), openCode: join(binaries, 'opencode'),
    prepare: async (_signal, validate) => {
      await validate?.();
      runtimePreparations++;
      return { python: runtimeProbe, binary: runtimeProbe };
    } });
  const checks = [
    { platform: 'opencode', agent: 'build', model: 'local/opencode', catalog: [], probes: [
      'opencode --version', 'opencode api --standalone config.get', 'opencode api --standalone agent.list',
      'opencode api --standalone model.list', 'check opencode', 'schema opencode_v2:OpenCodeMounted'] },
    { platform: 'xiaoo', agent: 'xiaoo', model: 'local/xiaoo', catalog: [], probes: [
      'xiaoo --version', 'xiaoo-model', 'check xiaoo', 'schema xiaoo_agent:XiaoO'] },
    { platform: 'openjiuwen', agent: 'jiuwenswarm', model: 'local-jiuwen', catalog: ['personal'], probes: [
      'check jiuwenswarm', 'schema jiuwen_agent:JiuwenSwarm'] },
    { platform: 'openjiuwen', agent: enterpriseAgent, model: 'enterprise-model', catalog: ['selected-bot'], probes: [
      'prepare-enterprise ' + enterpriseAgent, 'check jiuwenswarm-enterprise', 'schema jiuwen_enterprise_agent:JiuwenEnterprise'] },
  ];
  for (const { platform, agent, model, catalog, probes } of checks) {
    modelRequests.length = 0;
    await writeFile(probeLog, '');
    assert.deepEqual(await check({ kind: 'harbor-prepare', platform, agent, model }, AbortSignal.timeout(5000)), { kind: 'harbor-prepare' }, agent);
    assert.deepEqual(modelRequests, catalog, agent);
    assert.deepEqual((await readFile(probeLog, 'utf8')).trim().split('\n').sort(), probes.sort(), agent);
  }
  assert.equal(runtimePreparations, checks.length);
  assert.deepEqual(await check({ kind: 'harbor-prepare', platform: 'opencode', agent: 'opencode', model: 'local/opencode' },
    AbortSignal.timeout(5000)), { kind: 'harbor-prepare', issue: 'DEVICE_HARBOR_OPENCODE_AGENT_UNAVAILABLE' });
  assert.deepEqual(await check({ kind: 'harbor-prepare', platform: 'openjiuwen', agent: 'jiuwenswarm-enterprise', model: 'missing' },
    AbortSignal.timeout(5000)), { kind: 'harbor-prepare', issue: 'DEVICE_HARBOR_AGENT_OR_MODEL_UNAVAILABLE' });
  assert.equal(runtimePreparations, checks.length);
  await writeFile(jiuwenRuntimeUnavailable, '');
  assert.deepEqual(await check({ kind: 'harbor-prepare', platform: 'openjiuwen', agent: 'jiuwenswarm', model: 'local-jiuwen' },
    AbortSignal.timeout(5000)), { kind: 'harbor-prepare', issue: 'DEVICE_HARBOR_JIUWEN_RUNTIME_UNAVAILABLE' });
}
