import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { mergeQoderHooks } from '../../../../../extensions/observation/agent-runtimes/qoder/qoder_setup.mjs';
import { createCollectorReplay } from '../../../../support/observation-collector';

const projectPath = '/v1/projects/test-qoder/observation/otlp/v1/traces';

function runHook(command: string, args: object, env: NodeJS.ProcessEnv) {
  return new Promise<void>((done, reject) => {
    const child = spawn('bash', ['-c', command], { env, stdio: ['pipe', 'ignore', 'inherit'] });
    child.on('error', reject);
    child.on('exit', code => code === 0 ? done() : reject(new Error('Qoder Hook failed: ' + code)));
    child.stdin.end(JSON.stringify(args));
  });
}

async function waitForWatcher(spool: string, previous?: number) {
  const lock = join(spool, 'uploader.lock');
  for (let attempt = 0; attempt < 100; ++attempt) {
    try {
      const { pid } = JSON.parse(readFileSync(lock, 'utf8'));
      if (Number.isInteger(pid) && pid > 1 && pid !== previous) return pid;
    } catch (error) {
      if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await delay(50);
  }
  assert.fail('The Qoder CLI upload watcher did not publish its PID.');
}

test('Qoder CN CLI distribution installs isolated hooks and reports to the scoped endpoint', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'qoder-install-test-'));
  const home = join(folder, 'home');
  const insight = join(folder, 'insight');
  const distribution = join(folder, 'distribution');
  const manifestFile = join(distribution, 'manifest.json');
  const legacyConfig = join(insight, 'config');
  const legacy = 'AGENT_INSIGHT_HOST=https://legacy.example\nAGENT_INSIGHT_API_KEY=legacy-fixture\n';
  const legacySpool = join(insight, 'otel_data', 'qoder', 'cli', 'old-scope');
  const reusedPidSpool = join(insight, 'otel_data', 'qoder-cli', 'stale-scope');
  mkdirSync(home);
  mkdirSync(insight);
  mkdirSync(distribution);
  mkdirSync(join(legacySpool, 'pending'), { recursive: true });
  mkdirSync(reusedPidSpool, { recursive: true });
  writeFileSync(legacyConfig, legacy);
  const pending = join(legacySpool, 'pending', 'old-account.json');
  writeFileSync(pending, '{"keep":"old account"}');
  const oldUploader = join(insight, 'qoder_uploader_client.mjs');
  writeFileSync(oldUploader, 'setInterval(() => {}, 60_000);');
  const legacyWatch = spawn(process.execPath, [oldUploader, '--watch'], { stdio: 'ignore' });
  const unrelated = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60_000);'], { stdio: 'ignore' });
  t.after(() => {
    legacyWatch.kill('SIGKILL');
    unrelated.kill('SIGKILL');
  });
  await Promise.all([once(legacyWatch, 'spawn'), once(unrelated, 'spawn')]);
  writeFileSync(join(legacySpool, 'uploader.lock'), JSON.stringify({ pid: legacyWatch.pid }));
  writeFileSync(join(reusedPidSpool, 'uploader.lock'), JSON.stringify({ pid: unrelated.pid }));
  const qoderConfig = join(home, 'custom Qoder config');
  mkdirSync(qoderConfig);
  const settingsFile = join(qoderConfig, 'settings.json');
  const oldHook = { name: 'agent-insight-qoder', type: 'command', command: 'node /old/qoder_trace_collector.mjs' };
  const providers = { custom: { baseUrl: 'https://model.example.test/v1', type: 'openai' } };
  writeFileSync(settingsFile, JSON.stringify({ providers, hooks: {
    SessionStart: [{ hooks: [{ name: 'user-hook' }, oldHook] }],
    StopFailure: [{ hooks: [oldHook] }],
  } }));
  writeFileSync(manifestFile, JSON.stringify({ version: 1, installers: [], assets: [{ key: 'example', path: 'readme.txt' }] }));
  const received: { body: unknown; path?: string; auth?: string; legacy?: string | string[] }[] = [];
  const receiver = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', chunk => parts.push(chunk));
    req.on('end', () => {
      received.push({ body: JSON.parse(Buffer.concat(parts).toString('utf8')), path: req.url, auth: req.headers.authorization,
        legacy: req.headers['x-witty-api-key'] });
      res.writeHead(200).end('{}');
    });
  });
  let spool: string | undefined;
  t.after(async () => {
    if (spool) {
      const watcher = join(spool, 'uploader.lock');
      const upload = join(spool, 'upload-run.lock');
      try { process.kill(JSON.parse(readFileSync(watcher, 'utf8')).pid, 'SIGTERM'); } catch {}
      for (let attempt = 0; (existsSync(watcher) || existsSync(upload)) && attempt < 30; ++attempt) await delay(50);
    }
    await new Promise<void>(done => receiver.close(() => done()));
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  });
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  const address = receiver.address();
  assert(address && typeof address === 'object');
  const origin = `http://[::ffff:7f00:1]:${address.port}`;
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, AGENT_INSIGHT_HOME: insight, AGENT_INSIGHT_PLATFORM_URL: origin,
    AGENT_INSIGHT_API_KEY: 'qoder-fixture', AGENT_INSIGHT_CAPTURE_TOKEN: 'qoder-fixture',
    AGENT_INSIGHT_OTLP_TRACES_URL: origin + projectPath, QODERCN_CONFIG_DIR: qoderConfig };
  delete env.AGENT_INSIGHT_DATA_DIR;
  execFileSync(process.execPath, [resolve('deploy/collectors/build-qoder.mjs'), distribution], {
    env: { ...process.env, JETBRAINS_HOME: '' }, timeout: 20_000,
  });
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as {
    assets: { key: string; path: string }[];
    installers: { platform: string; variant: string; frameworks: string[]; path: string }[];
  };
  assert.deepEqual(manifest.assets, [
    { key: 'example', path: 'readme.txt' },
    { key: 'qoder-desktop-vsix', path: 'agent-insight-qoder.vsix' },
  ]);
  const desktop = join(distribution, 'agent-insight-qoder.vsix');
  const zip = execFileSync('unzip', ['-Z1', desktop], { encoding: 'utf8', timeout: 10_000 });
  for (const entry of ['[Content_Types].xml', 'extension.vsixmanifest', 'extension/extension.js',
    'extension/uninstall-watcher.mjs', 'extension/collector/qoder_setup.mjs', 'extension/collector/qoder_trace_collector.mjs',
    'extension/collector/qoder_token_usage_env.mjs', 'extension/collector/qoder_uploader_client.mjs']) {
    assert(zip.split('\n').includes(entry));
  }
  const packaged = JSON.parse(execFileSync('unzip', ['-p', desktop, 'extension/package.json'], { encoding: 'utf8', timeout: 10_000 }));
  assert.equal(packaged.name, 'agent-insight-qoder-desktop');
  assert.equal(packaged.main, './extension.js');
  assert.deepEqual(manifest.installers.map(row => [row.platform, row.variant, row.frameworks]), [
    ['linux', 'standard', ['qoder']], ['macos', 'standard', ['qoder']], ['windows', 'standard', ['qoder']],
  ]);
  const installer = join(distribution, manifest.installers[0].path);
  const unixInstaller = readFileSync(installer, 'utf8');
  assert.match(unixInstaller, /Apache License/);
  assert.equal(manifest.installers[2].path, 'qoder-cn-cli-setup.ps1');
  const windowsInstaller = readFileSync(join(distribution, manifest.installers[2].path), 'utf8');
  assert.match(windowsInstaller, /Apache License/);
  assert.match(windowsInstaller, /Get-Command node -CommandType Application/);
  assert.match(windowsInstaller, /exit \$LASTEXITCODE/);
  const sharedSetup = unixInstaller.split("<<'AGENT_INSIGHT_QODER_INSTALL'\n")[1]?.split('\nAGENT_INSIGHT_QODER_INSTALL')[0];
  assert.ok(sharedSetup);
  assert.ok(windowsInstaller.includes("@'\n" + sharedSetup + "\n'@"));
  assert.match(execFileSync('bash', [installer], { env, encoding: 'utf8' }), /Qoder CN CLI/);
  assert.equal(readFileSync(legacyConfig, 'utf8'), legacy);
  const config = readFileSync(join(insight, 'qoder-cli.config'), 'utf8');
  assert(config.includes('AGENT_INSIGHT_HOST=' + origin + projectPath));
  spool = /^AGENT_INSIGHT_QODER_SPOOL_DIR=(.+)$/m.exec(config)?.[1];
  assert(spool);
  for (let attempt = 0; !legacyWatch.signalCode && legacyWatch.exitCode === null && attempt < 10; ++attempt) await delay(50);
  assert(legacyWatch.signalCode || legacyWatch.exitCode !== null, 'The verified legacy Qoder CLI watcher should have stopped.');
  assert.equal(unrelated.exitCode, null);
  assert.equal(unrelated.signalCode, null);
  assert.equal(readFileSync(pending, 'utf8'), '{"keep":"old account"}');
  const firstWatch = await waitForWatcher(spool);
  execFileSync('bash', [installer], { env });
  await waitForWatcher(spool, firstWatch);
  const settings = JSON.parse(readFileSync(settingsFile, 'utf8'));
  assert.deepEqual(settings.providers, providers);
  assert.equal(settings.hooks.SessionStart.length, 2);
  assert.equal(settings.hooks.SessionStart[0].hooks[0].name, 'user-hook');
  assert.equal(settings.hooks.StopFailure, undefined);
  assert.doesNotMatch(JSON.stringify(settings), /\/old\/qoder_trace_collector\.mjs/);
  const invoke = (name: string, extra = {}) => runHook(settings.hooks[name].at(-1).hooks[0].command,
    { hook_event_name: name, session_id: 'qoder-native-fixture', qoder_product: 'cli', cwd: folder, ...extra },
    { HOME: home, PATH: process.env.PATH });
  await invoke('UserPromptSubmit', { prompt: 'Inspect the fixture' });
  const read = { tool_use_id: 'read-order', tool_name: 'Read', tool_input: { file_path: 'order.txt' } };
  await invoke('PreToolUse', read);
  await invoke('PostToolUseFailure', { ...read, error: 'order is unavailable' });
  await invoke('Stop', { last_assistant_message: 'Order is unavailable.' });
  for (let attempt = 0; !received.length && attempt < 50; ++attempt) await delay(100);
  assert.equal(received[0]?.path, projectPath);
  assert.equal(received[0]?.auth, 'Bearer qoder-fixture');
  assert.equal(received[0]?.legacy, undefined);
  await invoke('UserPromptSubmit', { prompt: 'Continue' });
  await invoke('Stop', { last_assistant_message: 'Second reply.' });
  for (let attempt = 0; received.length < 2 && attempt < 50; ++attempt) await delay(100);
  assert.equal(received.length, 2);
  const replay = createCollectorReplay();
  for (const i of [1, 0, 1]) await replay.ingest('traces', received[i].body);
  const traces = await replay.read();
  assert.equal(traces.length, 1);
  const { detail: { spans }, executions: [execution] } = traces[0];
  assert.equal(execution.taskId, 'qoder-native-fixture');
  assert.equal(execution.input, 'Inspect the fixture');
  assert.equal(execution.output, 'Second reply.');
  assert.equal(execution.toolCallErrorCount, 1);
  const tool = spans.find(span => span.attributes['gen_ai.tool.name'] === 'Read');
  assert.ok(tool);
  assert.equal(tool.attributes['otel.status_code'], 'ERROR');
  const root = spans.find(row => !row.parentSpanId);
  assert(root);
  assert.equal(root.attributes['agent_insight.framework'], 'qoder');
  assert.equal(root.attributes['gen_ai.conversation.id'], 'qoder-native-fixture');
  assert.equal(root.attributes['gen_ai.operation.name'], 'invoke_agent');
  assert.equal(root.attributes.input, 'Inspect the fixture');
  assert(spans.every(row => row.traceId === root.traceId));
  const turns = spans.filter(s => s.parentSpanId === root.spanId);
  assert.equal(turns.length, 2);
  assert.equal(tool.parentSpanId, turns.find(s => s.attributes.role === 'user' && s.attributes.input === 'Inspect the fixture')?.spanId);
  assert.equal(existsSync(join(home, '.qoder-cn/settings.json')), false);
});

test('Windows Qoder CN CLI hooks pass paths with spaces as native arguments', () => {
  const node = 'C:\\Program Files\\nodejs\\node.exe';
  const collector = 'C:\\Users\\Example User\\.agent-insight\\qoder_trace_collector.mjs';
  const settings = mergeQoderHooks({}, { nodePath: node, collectorPath: collector, platform: 'win32', isolatedCapture: true });
  const hook = settings.hooks.SessionStart[0].hooks[0];
  assert.equal(hook.command, node);
  assert.deepEqual(hook.args, ['--no-warnings', collector]);
  const shared = mergeQoderHooks({}, { nodePath: node, collectorPath: 'C:\\Users\\Example\\collector.mjs',
    platform: 'win32', isolatedCapture: true }).hooks.SessionStart[0].hooks[0];
  assert.equal(shared.command, 'node --no-warnings C:/Users/Example/collector.mjs');
  assert.equal(shared.args, undefined);
});

test('Qoder JetBrains compiles against the selected IDE and publishes a complete plugin ZIP',
  { skip: !process.env.JETBRAINS_HOME }, t => {
    const directory = mkdtempSync(join(tmpdir(), 'qoder-jetbrains-package-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    execFileSync(process.execPath, [resolve('deploy/collectors/build-qoder.mjs'), directory], { timeout: 30_000 });
    const manifest = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'));
    assert(manifest.assets.some((asset: { key: string; path: string }) =>
      asset.key === 'qoder-jetbrains-plugin' && asset.path === 'agent-insight-qoder-jetbrains.zip'));
    const zip = join(directory, 'agent-insight-qoder-jetbrains.zip');
    const jar = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8', timeout: 10_000 }).trim();
    assert.match(jar, /^agent-insight-qoder-jetbrains\/lib\/agent-insight-qoder-jetbrains-.+\.jar$/);
    const extracted = join(directory, 'plugin.jar');
    writeFileSync(extracted, execFileSync('unzip', ['-p', zip, jar], { timeout: 10_000 }));
    const files = execFileSync('unzip', ['-Z1', extracted], { encoding: 'utf8', timeout: 10_000 }).trim().split('\n');
    assert(files.includes('META-INF/plugin.xml'));
    assert(files.includes('org/openeuler/agentinsight/qoder/CollectorInstaller.class'));
    assert(files.includes('collector/qoder_jetbrains_uninstall.mjs'));
    assert(files.includes('collector/qoder_uploader_client.mjs'));
    const portableUploader = execFileSync('unzip', ['-p', extracted, 'collector/qoder_uploader_client.mjs'], { timeout: 10_000 });
    assert.deepEqual(portableUploader, readFileSync(resolve('extensions/observation/agent-runtimes/qoder/qoder_uploader_client.mjs')));
  });
