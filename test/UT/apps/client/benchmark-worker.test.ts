import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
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
    console.log('27.5.1');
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
  const installed = await prepare(signal);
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
