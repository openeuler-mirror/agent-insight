import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { prepareHarborEnterprise } from '../../../../apps/client/src/capabilities/execution/harbor-enterprise';
import { createBenchmarkRunner } from '../../../../apps/client/src/handlers/benchmark-execution';
import { detectHarborRuntime } from '../../../../apps/client/src/capabilities/execution/harbor-runtime';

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

test('detects Docker and a Harbor bootstrap, then prepares and reuses the pinned runtime', {
  skip: process.platform !== 'linux' && process.platform !== 'darwin',
}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'ai-harbor-runtime-'));
  const savedHome = process.env.HOME;
  const savedPath = process.env.PATH;
  process.env.HOME = root;
  process.env.PATH = root;
  t.after(async () => {
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    if (savedPath === undefined) delete process.env.PATH;
    else process.env.PATH = savedPath;
    await rm(root, { recursive: true, force: true });
  });
  const script = (body: string) => `#!${process.execPath}\n${body}\n`;
  await writeFile(join(root, 'docker'), script(`
    const fs = require('node:fs');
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
  const executable = script("if (process.env.LITELLM_LOCAL_MODEL_COST_MAP !== 'True') process.exit(1); console.log('0.27.0');");
  await writeFile(join(root, 'uv'), script(`
    const fs = require('node:fs'), path = require('node:path');
    const args = process.argv.slice(2);
    if (args[0] === '--version') console.log('uv 0.9.0');
    else if (args[0] === 'venv' && args[2] === '3.12') {
      const bin = path.join(args[3], 'bin');
      fs.mkdirSync(bin);
      fs.writeFileSync(path.join(bin, 'python'), ${JSON.stringify(executable)}, { mode: 0o700 });
    } else if (args[0] === 'pip' && args[4] === 'harbor==0.27.0') {
      fs.writeFileSync(path.join(path.dirname(args[3]), 'harbor'), ${JSON.stringify(executable)}, { mode: 0o700 });
      fs.appendFileSync(${JSON.stringify(installs)}, 'install\\n');
    } else process.exitCode = 1;
  `), { mode: 0o700 });
  const directory = join(root, 'managed');
  const legacy = join(root, 'legacy');
  const prepare = await detectHarborRuntime(directory, legacy);
  assert.ok(prepare);
  await assert.rejects(readFile(installs), { code: 'ENOENT' });
  const signal = AbortSignal.timeout(10_000);
  await assert.rejects(prepare(signal, async () => { throw new Error('invalid selection'); }), /invalid selection/);
  await assert.rejects(readFile(installs), { code: 'ENOENT' });
  await writeFile(join(root, 'docker.observe'), '');
  const [installed, concurrent] = await Promise.all([
    prepare(signal, async () => {
      while (!await access(join(root, 'docker.started')).then(() => true, () => false)) await delay(10, undefined, { signal });
      await writeFile(join(root, 'docker.validated'), '');
    }),
    prepare(signal),
  ]);
  assert.deepEqual(concurrent, installed);
  assert.equal(await readFile(installs, 'utf8'), 'install\n');
  const reused = await detectHarborRuntime(directory, legacy);
  assert.ok(reused);
  assert.deepEqual(await reused(signal), installed);
  const migrated = await detectHarborRuntime(join(root, 'new-device'), directory);
  assert.ok(migrated);
  assert.deepEqual(await migrated(signal), installed);
  assert.equal(await readFile(installs, 'utf8'), 'install\n');
  await writeFile(join(root, 'docker.down'), '');
  assert.equal(await detectHarborRuntime(directory, legacy), undefined);
  await assert.rejects(reused(signal), /DEVICE_HARBOR_DOCKER_UNAVAILABLE/);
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
