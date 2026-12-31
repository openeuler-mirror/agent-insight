import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, symlink, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { prepareHarborEnterprise } from '../../../../apps/client/src/capabilities/execution/harbor-enterprise';
import { createBenchmarkRunner } from '../../../../apps/client/src/handlers/benchmark-execution';
import { installHarbor } from '../../../../apps/client/src/install/harbor';
import { detectHarborRuntime, findNativePython } from '../../../../apps/client/src/capabilities/execution/harbor-runtime';

const deviceTask = { runId: 'stopped-run', caseId: 'case-2', externalCaseId: 'external-2',
  adapterKey: 'fixture', agent: 'local', model: 'local/fixture', timeoutSeconds: 30, input: 'original task', payload: null };

test('will not collect an artifact symlink outside the executed workspace', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ai-benchmark-device-artifacts-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runner = join(root, 'runner');
  const output = join(root, 'workspace');
  const outside = join(root, 'outside.txt');
  await mkdir(output, { mode: 0o700 });
  await writeFile(outside, 'not benchmark output');
  await writeFile(runner, `#!${process.execPath}
const fs = require('node:fs');
fs.readFileSync(0, 'utf8');
fs.symlinkSync(${JSON.stringify(outside)}, 'answer.txt');
process.stdout.write(JSON.stringify({ artifacts: [{name: 'answer.txt', mediaType: 'text/plain'}] }));
`, { mode: 0o700 });
  const result = await (await createBenchmarkRunner(runner))(deviceTask, output);
  assert.equal(result.status, 'failed');
  if (result.status === 'failed') assert.equal(result.error.code, 'DEVICE_BENCHMARK_ARTIFACT_INVALID');
  assert.deepEqual(result.artifacts, []);
});

test('installs Harbor only during enrollment and gates only Benchmark on Docker', {
  skip: process.platform !== 'linux' && process.platform !== 'darwin',
}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'ai-harbor-runtime-'));
  const saved = new Map(['DEVICE_HARBOR_PYTHON', 'AGENT_INSIGHT_BENCHMARK_RUNTIME', 'DEVICE_HARBOR_MIRRORS']
    .map(key => [key, process.env[key]] as const));
  for (const key of saved.keys()) delete process.env[key];
  const savedHome = process.env.HOME;
  const savedPath = process.env.PATH;
  process.env.HOME = root;
  process.env.PATH = root;
  t.after(async () => {
    for (const [key, value] of saved) if (value !== undefined) process.env[key] = value;
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    if (savedPath === undefined) delete process.env.PATH;
    else process.env.PATH = savedPath;
    await rm(root, { recursive: true, force: true });
  });
  const script = (body: string) => `#!${process.execPath}\n${body}\n`;
  await writeFile(join(root, 'docker'), script(`
    const fs = require('node:fs');
    fs.appendFileSync(__filename + '.calls', 'docker');
    if (fs.existsSync(__filename + '.down') || process.argv[2] !== 'info') process.exit(1);
    if (fs.existsSync(__filename + '.observe')) {
      fs.writeFileSync(__filename + '.started', '');
      const timer = setInterval(() => {
        if (fs.existsSync(__filename + '.validated')) {
          clearInterval(timer);
          console.log('27.5.1');
        }
      }, 10);
    } else console.log('27.5.1');
  `), { mode: 0o700 });
  const installs = join(root, 'installs');
  const executable = script("if (process.env.LITELLM_LOCAL_MODEL_COST_MAP !== 'True') process.exit(1); console.log('0.31.2');");
  await writeFile(join(root, 'uv'), script(`
    const fs = require('node:fs'), path = require('node:path');
    const args = process.argv.slice(2);
    const tools = path.join(__dirname, 'uv tools');
    if (args.join(' ') === 'tool dir') console.log(tools);
    else if (args.join(' ') === 'tool install harbor --with harbor-atif2otel') {
      fs.writeFileSync(__filename + '.started', '');
      if (fs.existsSync(__filename + '.blocked')) process.exit(1);
      if (fs.existsSync(__filename + '.pause')) setInterval(() => {}, 100);
      else {
        const bin = path.join(tools, 'harbor', 'bin');
        fs.mkdirSync(bin, {recursive: true});
        for (const name of ['python', 'harbor']) fs.writeFileSync(path.join(bin, name), ${JSON.stringify(executable)}, { mode: 0o700 });
        fs.symlinkSync(path.join(bin, 'harbor'), path.join(__dirname, 'harbor'));
        fs.appendFileSync(${JSON.stringify(installs)}, 'install\\n');
      }
    } else process.exitCode = 1;
  `), { mode: 0o700 });
  const directory = join(root, 'managed');
  const legacy = join(root, 'legacy');
  const signal = AbortSignal.timeout(30_000);
  const setup = (directory: string, active = signal) => installHarbor({
    directory, legacyDirectory: legacy, origin: 'http://127.0.0.1', key: 'test', platform: 'macos', arch: 'arm64',
  }, active);
  assert.equal(await detectHarborRuntime(directory, legacy), undefined);
  assert.equal(await findNativePython(directory, signal, legacy), undefined);
  await assert.rejects(readFile(installs), { code: 'ENOENT' });
  const installed = await setup(directory);
  assert.equal(installed.binary, await realpath(join(root, 'uv tools/harbor/bin/harbor')));
  await assert.rejects(access(directory), { code: 'ENOENT' });
  await rename(join(root, 'harbor'), join(root, 'outside-path'));
  assert.deepEqual(await setup(join(root, 'another-platform')), installed);
  await rename(join(root, 'outside-path'), join(root, 'harbor'));
  assert.deepEqual(await setup(directory), installed);
  const prepare = await detectHarborRuntime(directory, legacy);
  assert.ok(prepare);
  await assert.rejects(prepare(signal, async () => { throw new Error('invalid selection'); }), /invalid selection/);
  await writeFile(join(root, 'docker.observe'), '');
  const [checked, native] = await Promise.all([
    prepare(signal, async () => {
      while (!await access(join(root, 'docker.started')).then(() => true, () => false)) await delay(10, undefined, { signal });
      await writeFile(join(root, 'docker.validated'), '');
    }),
    findNativePython(directory, signal, legacy),
  ]);
  assert.equal(native, installed.python);
  assert.deepEqual(checked, installed);
  const migrated = await detectHarborRuntime(join(root, 'new-device'), directory);
  assert.ok(migrated);
  assert.deepEqual(await migrated(signal), installed);
  assert.equal(await readFile(installs, 'utf8'), 'install\n');
  await writeFile(join(root, 'docker.down'), '');
  assert.equal(await detectHarborRuntime(directory, legacy), undefined);
  await assert.rejects(prepare(signal), /DEVICE_HARBOR_DOCKER_UNAVAILABLE/);
  const calls = await readFile(join(root, 'docker.calls'), 'utf8');
  const fresh = join(root, 'ordinary');
  assert.equal(await findNativePython(fresh, signal, directory), installed.python);
  await writeFile(installed.python, script(`
    if (process.argv.at(-1).includes('harbor_atif2otel')) process.exit(1);
    console.log('0.31.2');
  `));
  await assert.rejects(setup(fresh), /DEVICE_HARBOR_EXISTING_INCOMPATIBLE/);
  assert.equal(await findNativePython(fresh, signal), installed.python);
  assert.equal(await readFile(installs, 'utf8'), 'install\n');
  await rename(join(root, 'harbor'), join(root, 'old-harbor'));
  await assert.rejects(setup(fresh), /DEVICE_HARBOR_EXISTING_INCOMPATIBLE/);
  await rename(join(root, 'uv tools'), join(root, 'old-tools'));
  await rename(join(root, 'uv'), join(root, 'hidden'));
  await assert.rejects(setup(fresh), /DEVICE_HARBOR_BOOTSTRAP_UNAVAILABLE/);
  await rename(join(root, 'hidden'), join(root, 'uv'));
  await writeFile(join(root, 'uv.blocked'), '');
  // Use a tiny interpreter fixture so the offline path still extracts both real archives.
  const fixturePython = script(`
    const fs = require('node:fs'), path = require('node:path');
    if (process.argv.includes('venv')) {
      const bin = path.join(process.argv.at(-1), 'bin');
      fs.mkdirSync(bin);
      fs.copyFileSync(__filename, path.join(bin, 'python'));
    } else if (process.argv.includes('pip')) {
      if (!['--isolated', '--no-index', '--find-links', 'harbor', 'harbor-atif2otel']
          .every(arg => process.argv.includes(arg))) process.exit(1);
      fs.writeFileSync(path.join(__dirname, 'harbor'), ${JSON.stringify(executable)}, { mode: 0o700 });
    } else console.log('0.27.0');
  `);
  await mkdir(join(root, 'python/bin'), { recursive: true });
  await writeFile(join(root, 'python/bin/python3'), fixturePython, { mode: 0o700 });
  for (const command of ['tar', 'gzip']) await symlink('/usr/bin/' + command, join(root, command));
  const archive = (name: string) => execFileSync('tar', ['-czf', '-', '-C', root, name]);
  await writeFile(join(root, 'python.tar.gz'), archive('python'));
  const bundle = archive('python.tar.gz');
  const requests: string[] = [];
  let checksum = '0'.repeat(64);
  t.mock.method(globalThis, 'fetch', async (url: URL, options: RequestInit) => {
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer test');
    assert.equal(options.redirect, 'error');
    requests.push(url.href);
    return new Response(bundle, { headers: { 'x-checksum-sha256': checksum, 'content-length': String(bundle.length) } });
  });
  await assert.rejects(setup(fresh));
  assert.deepEqual(requests, []);
  const linux = (arch: string) => installHarbor({
    directory: join(root, 'offline'), legacyDirectory: legacy, origin: 'https://platform.example',
    key: 'test', platform: 'linux', arch,
  }, signal);
  await assert.rejects(linux('x64'), /DEVICE_HARBOR_PACKAGE_INVALID/);
  await assert.rejects(access(join(root, 'offline/bin/harbor')), { code: 'ENOENT' });
  checksum = createHash('sha256').update(bundle).digest('hex');
  const offline = await linux('arm64');
  assert.deepEqual(await linux('arm64'), offline);
  assert.deepEqual(requests, [
    'https://platform.example/v1/platform/install-assets/harbor-runtime?file=linux-amd64.tar.gz',
    'https://platform.example/v1/platform/install-assets/harbor-runtime?file=linux-arm64.tar.gz',
  ]);
  await rename(join(root, 'uv.blocked'), join(root, 'unblocked'));
  await rename(join(root, 'uv.started'), join(root, 'previous-attempt'));
  const controller = new AbortController();
  await writeFile(join(root, 'uv.pause'), '');
  const cancelled = assert.rejects(setup(fresh, controller.signal), { name: 'AbortError' });

  while (!await access(join(root, 'uv.started')).then(() => true, () => false)) await delay(5, undefined, { signal });
  controller.abort();
  await cancelled;
  await rename(join(root, 'uv.pause'), join(root, 'resumed'));
  const { python } = await setup(fresh);
  assert.equal(await findNativePython(fresh, signal, legacy), python);
  assert.equal(await readFile(join(root, 'docker.calls'), 'utf8'), calls);
  await rename(join(root, 'docker.down'), join(root, 'docker.up'));
  const fromNative = await detectHarborRuntime(fresh, legacy);
  assert.ok(fromNative);
  assert.equal((await fromNative(signal)).python, python);
  assert.equal(await readFile(installs, 'utf8'), 'install\ninstall\n');

  // A busy device can still run ordinary and team Trials when imports exceed five seconds.
  await writeFile(python, script(`
    if (!process.argv.at(-1).includes('from harbor.trial.trial import Trial')) process.exit(1);
    setTimeout(() => console.log('ok'), 5200);
  `));
  assert.equal(await findNativePython(fresh, AbortSignal.timeout(20_000), legacy), python);
  await assert.rejects(findNativePython(fresh, AbortSignal.timeout(100), legacy), { name: 'TimeoutError' });
  await writeFile(python, script('process.exit(1)'));
  assert.equal(await findNativePython(fresh, AbortSignal.timeout(5000), legacy), undefined);
});

test('cancelling enterprise preparation also stops the running Rail child', { skip: process.platform === 'win32' }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'harbor-rail-cancel-'));
  const controller = new AbortController();
  t.after(async () => { controller.abort(); await rm(root, { recursive: true, force: true }); });
  const heartbeat = join(root, 'child-heartbeat');
  const script = join(root, 'install-jiuwen-enterprise.py');
  await writeFile(script, `import subprocess, sys
subprocess.run([sys.executable, "-c", """import signal, time
from pathlib import Path
signal.signal(signal.SIGTERM, signal.SIG_IGN)
for i in range(400):
    Path(${JSON.stringify(heartbeat)}).write_text(str(i))
    time.sleep(0.025)
"""], check=True)
`);
  const operation = prepareHarborEnterprise('python3', script, 'jiuwenswarm-enterprise', controller.signal);
  try {
    let ready = false;
    for (let i = 0; i < 100 && !ready; i++) {
      await delay(25);
      ready = await readFile(heartbeat, 'utf8').then(value => Number(value) > 0, () => false);
    }
    assert(ready, 'the nested Rail process should be running before cancellation');
    controller.abort();
    await assert.rejects(operation, { name: 'AbortError' });
    const last = await readFile(heartbeat, 'utf8');
    await delay(150);
    assert.equal(await readFile(heartbeat, 'utf8'), last);
  } finally {
    controller.abort();
    await operation.catch(() => undefined);
  }
  await writeFile(script, 'import sys\nprint("JIUWEN_ADMIN: fixture", file=sys.stderr)\nsys.exit(1)\n');
  await assert.rejects(prepareHarborEnterprise('python3', script, 'jiuwenswarm-enterprise', AbortSignal.timeout(5000)),
    /DEVICE_HARBOR_ENTERPRISE_ADMIN_REQUIRED/);
});
